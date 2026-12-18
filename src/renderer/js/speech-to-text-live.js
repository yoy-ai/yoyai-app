// Speech-to-Text live transcript (p25-U02) — carved from speech-to-text.js (AME C639)
// Byte-verbatim zone L438-620 from main d807597115; zone sha256 64324ce961df3ea89e8d944dc4dc71c27b13e052fae552cfbbf10193bf770cf3.
// Global-scope browser script; loads AFTER js/speech-to-text.js (see index.html).
// All _u02* helpers + the _u02Live state object live here; facade keeps call sites.

// -- p25-U02: live chunked transcript ---------------------------------------
// Telegram-style confidence (Boss directive 2026-11-05): while the user is
// still speaking, every ~2.5s we re-run inference on the audio accumulated
// SO FAR (warm whisper-server /inference) and paint the growing transcript
// into the typing field with replace-last-partial semantics. The final
// onstop transcript is authoritative and replaces the last partial; empty
// finals clear ghost partials. Opt out with localStorage yoy-stt-live=0.
var _u02Live = {
  active: false,
  stopped: true,
  disconnected: false,
  timer: null,
  input: null,
  langCode: null,
  langAlt: null,
  pre: "",
  post: "",
  startedAt: 0,
  lastFireMs: 0,
  intervalMs: 2500,
  minBytes: 8000,
  maxMs: 120000,
  hasPartial: false,
  inflight: false,
  seq: 0,
};

function _u02LiveEnabled() {
  try {
    return localStorage.getItem("yoy-stt-live") !== "0";
  } catch (_) {
    return true;
  }
}

// Pure decision (unit-tested): fire a partial inference only when the cadence
// elapsed, the snapshot has enough audio, nothing is in flight and the
// recording is still live and still anchored to the field we type into.
function _u02ShouldFirePartial(state, nowMs) {
  if (!state || state.stopped || state.disconnected || state.inflight) return false;
  if (!state.lastFireMs) state.lastFireMs = state.startedAt;
  if (nowMs - state.lastFireMs < state.intervalMs) return false;
  if (state.bytesSeen < state.minBytes) return false;
  if (nowMs - state.startedAt > state.maxMs) return false;
  return true;
}

// Pure (unit-tested): collapse whisper whitespace/newline spam in a partial.
function _u02NormalizePartial(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

// Pure (unit-tested): capture the text before/after the caret once, with
// spacing normalised so partial + final composition is deterministic.
function _u02MakeAnchors(value, selStart, selEnd) {
  var v = String(value || "");
  var a = typeof selStart === "number" && selStart >= 0 ? Math.min(selStart, v.length) : v.length;
  var b = typeof selEnd === "number" && selEnd >= a ? Math.min(selEnd, v.length) : a;
  var pre = v.slice(0, a);
  var post = v.slice(b);
  if (pre && !/\s$/.test(pre)) pre += " ";
  if (post) post = " " + post.replace(/^\s+/, "");
  return { pre: pre, post: post };
}

// Pure (unit-tested): partial rendering is only safe while the user has not
// edited the field mid-recording (prefix/suffix integrity check).
function _u02AnchorsIntact(pre, post, value) {
  var v = String(value || "");
  if (pre && v.slice(0, pre.length) !== pre) return false;
  if (post && v.slice(v.length - post.length) !== post) return false;
  return true;
}

// Pure (unit-tested): compose the field value from anchors + current text.
function _u02ApplyPartial(pre, post, text) {
  return pre + text + post;
}

function _u02ResetLive() {
  if (_u02Live.timer) clearInterval(_u02Live.timer);
  _u02Live = {
    active: false,
    stopped: true,
    disconnected: false,
    timer: null,
    input: null,
    langCode: null,
    langAlt: null,
    pre: "",
    post: "",
    startedAt: 0,
    lastFireMs: 0,
    intervalMs: 2500,
    minBytes: 8000,
    maxMs: 120000,
    hasPartial: false,
    inflight: false,
    seq: 0,
  };
}

// Stop the cadence timer (called from stopSTT). Anchor data survives so the
// final transcript can still replace the on-screen partial.
function _u02StopLive() {
  if (_u02Live.timer) clearInterval(_u02Live.timer);
  _u02Live.timer = null;
  _u02Live.stopped = true; // in-flight partials discard themselves on landing
}

function _u02StartLive(input, langCode, langAlt) {
  _u02StopLive();
  if (!_u02LiveEnabled() || !input || !_mediaRecorder) return;
  var selStart = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
  var selEnd = typeof input.selectionEnd === "number" ? input.selectionEnd : selStart;
  var anc = _u02MakeAnchors(input.value, selStart, selEnd);
  _u02Live = {
    active: true,
    stopped: false,
    disconnected: false,
    timer: null,
    input: input,
    langCode: langCode || "en-AU",
    langAlt: langAlt || null,
    pre: anc.pre,
    post: anc.post,
    startedAt: Date.now(),
    lastFireMs: 0,
    intervalMs: 2500,
    minBytes: 8000,
    maxMs: 120000,
    hasPartial: false,
    inflight: false,
    seq: 0,
  };
  // 500ms tick; _u02ShouldFirePartial gates the real 2.5s inference cadence.
  _u02Live.timer = setInterval(_u02FirePartial, 500);
}

function _u02RenderPartial(text) {
  var st = _u02Live;
  var input = st.input;
  if (!input || !st.active || st.stopped || st.disconnected) return;
  if (!_u02AnchorsIntact(st.pre, st.post, input.value)) {
    // User typed/edited mid-recording: stop touching the field; final will
    // remove our partial and fall back to a normal cursor insert.
    st.disconnected = true;
    return;
  }
  input.value = _u02ApplyPartial(st.pre, st.post, text);
  var newPos = (st.pre + text).length;
  try {
    input.selectionStart = input.selectionEnd = newPos;
    input.focus();
  } catch (_) { /* best-effort: caret/focus positioning after partial paint — non-fatal */ }
  input.dispatchEvent(new Event("input", { bubbles: true }));
  st.hasPartial = true;
}

async function _u02FirePartial() {
  var st = _u02Live;
  if (!_sttActive || !st.active || st.stopped) return;
  var mime = (_mediaRecorder && _mediaRecorder.mimeType) || "audio/webm";
  var snapshot = null;
  try {
    snapshot = new Blob(_audioChunks.slice(), { type: mime });
  } catch (_) {
    return;
  }
  var now = Date.now();
  if (
    !_u02ShouldFirePartial(
      {
        stopped: st.stopped,
        disconnected: st.disconnected,
        startedAt: st.startedAt,
        lastFireMs: st.lastFireMs,
        intervalMs: st.intervalMs,
        minBytes: st.minBytes,
        maxMs: st.maxMs,
        inflight: st.inflight,
        bytesSeen: snapshot.size,
      },
      now,
    )
  )
    return;
  st.lastFireMs = now;
  st.inflight = true;
  var mySeq = ++st.seq;
  try {
    var ab = await snapshot.arrayBuffer();
    var result = await window.YOY.invoke("stt:transcribe-local", {
      audioBuffer: Array.from(new Uint8Array(ab)),
      lang: st.langCode,
      langAlt: st.langAlt,
    });
    // Late landing: recording stopped or a newer partial/final superseded us.
    if (!st.active || st.stopped || mySeq !== st.seq) return;
    if (result && result.success && result.transcript) {
      var t = _u02NormalizePartial(result.transcript);
      if (t) _u02RenderPartial(t); // empty partial keeps the previous text (mid-word pause)
    }
  } catch (e) {
    console.debug("[renderer:stt-live] partial inference failed", e);
  } finally {
    st.inflight = false;
  }
}

// Final authoritative transcript: replace the live partial in place, clear
// ghost partials when the final is empty, and fall back to legacy cursor
// insert when the anchors were disturbed. Returns true when handled.
function _u02FinalTranscript(input, finalText) {
  var st = _u02Live;
  var t = _u02NormalizePartial(finalText);
  if (!input || !st.active) {
    _u02ResetLive();
    return false;
  }
  if (st.disconnected || !_u02AnchorsIntact(st.pre, st.post, input.value)) {
    if (st.hasPartial && _u02AnchorsIntact(st.pre, st.post, input.value)) {
      input.value = _u02ApplyPartial(st.pre, st.post, "");
    } else if (st.hasPartial) {
      // Best effort: strip the known partial span via anchors is impossible;
      // leave the field to the user rather than corrupt their edit.
    }
    _u02ResetLive();
    return false;
  }
  input.value = _u02ApplyPartial(st.pre, st.post, t);
  var newPos = (st.pre + t).length;
  try {
    input.selectionStart = input.selectionEnd = newPos;
  } catch (_) { /* best-effort: caret positioning after final transcript — non-fatal */ }
  input.dispatchEvent(new Event("input", { bubbles: true }));
  _u02ResetLive();
  return true;
}
