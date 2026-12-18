/**
 * lineage-common.js — shared helpers for the byte-verbatim split-lineage suite
 * (r23 / r96 / r97 / r99 / r144 / r146 ... index-inline split tests).
 *
 * [hugo debt-c3 2026-11-13] These helpers were byte-identical inline copies in
 * every split-guard test file (dup_name debt: _s4find 6x, seam8ReverseHead 7x,
 * u243Normalize 4x, pinnedSource 24x). Lifted VERBATIM from r99 (source of
 * truth); sibling guards migrate one file per debt tick. Contract unchanged:
 * content-anchored exact-string replaces — a future src edit in these regions
 * fails the byte-compare loudly instead of silently rewriting (56c7bf65
 * fixture-free standard).
 */
const { execFileSync } = require("child_process");

function _s4find(lines, sub, from) {
  for (let i = from || 0; i < lines.length; i++) if (lines[i].includes(sub)) return i;
  return -1;
}

// [hugo debt-c3 t7 2026-11-13] single owner: the "advance to the next line whose
// trimmed text equals the terminator" scan was copy-pasted 3x (applySeam7 inner
// loop, applySeam4, expandSeam4) with only the loop variable renamed.
function _terminatorAfter(lines, from, terminator) {
  for (let i = Math.max(from, 0); i < lines.length; i++) if (lines[i].trim() === terminator) return i;
  return -1;
}

// [hugo debt 2026-11-14] single owner: "trim a band's end back past trailing blank
// lines" was hand-copied byte-identically in r146 (pin zone end) and
// preload-parts-memory-account (END_ANCHOR band): `let e = end; while (e > floor &&
// lines[e - 1].trim() === "") e--;` — the `e > floor` bound is the whole point (drop it
// and an all-blank band runs to index 0) and had to stay correct in each copy.
// Returns the exclusive end index, never below `floor`.
function _trimBack(lines, from, floor) {
  let e = from;
  while (e > floor && lines[e - 1].trim() === "") e--;
  return e;
}

// [hugo debt-c3 t7 2026-11-13] single owner: the brace-depth block-end scan was
// byte-identical in applySeam4 (out/end) and expandSeam4 (pinLines/cbe).
function _braceBlockEnd(lines, from) {
  let depth = 0;
  for (let i = from; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (depth === 0) return i;
  }
  return -1;
}

function seam8ReverseHead(src) {
  return src
    .replace(
      "        } catch (_) { /* optional boot skeleton — best-effort visual polish, safe to ignore */ }",
      "        } catch (_) {}",
    )
    .replace(
      "                  /* single card restore failure is non-fatal — best-effort, must not kill boot */",
      "                  /* single card failure must not kill boot */",
    )
    .replace(
      "      /* legacy label purge is optional cleanup — non-fatal, safe to ignore */",
      "      /* non-critical */",
    )
    .replace(
      '  } catch (e) {\n    /* intentional top-level init guard — error is logged, non-fatal so partial UI still boots */\n    log("Init error: " + e.message);',
      '  } catch (e) {\n    log("Init error: " + e.message);',
    )
    .replace(
      "      } catch (_) { /* optional caret restore — best-effort UX polish, safe to ignore */ }",
      "      } catch (_) {}",
    );
}

// [2026-11-02 u243 seam-2 re-base] stream-chunk zone (typing-indicator reaper +
// onStreamChunk registration, guarded by r145) lifted to index-inline-stream-chunk.js.
// Reverse-map the two head edits (script-scope promo at head top; 6-line decl block
// collapsed to a 1-line note) back to pin-era form before byte-compare. Same contract
// as normalize07c3: content-anchored exact-string, fails loudly if absent.
function u243Normalize(src) {
  return src
    .replace(
      "// Initialize\n// [u243 seam-2] _pendingOnNewChatRenders promoted to script scope — the stream-chunk\n// zone now lives in index-inline-stream-chunk.js; resolves cross-file via the shared\n// global lexical scope (R99 contract).\nconst _pendingOnNewChatRenders = new Map();\n\n",
      "// Initialize\n",
    )
    .replace(
      "  // [u243 seam-2] _pendingOnNewChatRenders decl promoted to script scope (head top) — cross-file lexical (R99)\n",
      "  // Streaming-primary fix: map of responseId -> hold-timer for onNewChat full-text\n  // renders. When a broadcast (onNewChat) fires before stream-chunk, we hold the\n  // render briefly so the stream-chunk path can claim the responseId and give the\n  // user the thinking→streaming transition. If no stream arrives (remote/Telegram),\n  // the timer fires and renders the full text.\n  const _pendingOnNewChatRenders = new Map();\n",
    );
}

// [debt-c3] pinned source of a split guard — parameterised (repo, pin) because each
// guard pins a different pre-split commit (r23 cd4b544c, r96 681c3437, r97 f5f2339b,
// r99 7e7dfe02, r144 23d9fa9e, r146 53ca7a20).
// [hugo debt-pin-fold 2026-11-20] the pinned file path was hardcoded to
// index-inline-1.js, so every split-lineage guard had to hand-copy this
// mechanism just to point at a different file — 12 copies accumulated, in
// three different shell-quoting styles (execSync template / string concat /
// JSON.stringify(REPO)). The path is now a parameter (default keeps the six
// existing index-inline callers byte-identical).
function pinnedSource(repo, pin, filePath = "src/renderer/js/index-inline-1.js") {
  return execFileSync("git", ["-C", repo, "show", `${pin}:${filePath}`], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

// [hugo debt-c3 t2 2026-11-13] SEAM4_STUB + applySeam4/applySeam7 lifted VERBATIM from r99
// (byte-identical in r99/r146 today; r23/r96/r97/r144 carry older variants — they keep
// local copies until their own tick). applySeam4 closes over _s4find + SEAM4_STUB (module scope).

// ── [u243 seam-4 re-base] content-anchored collapse of the seam-4 head edits ──
// seam-4 (commit a0b03c789) lifted WD (stream-silence watchdog) + CS (config-saved
// model refresh) + UC (updateClock) + KB (keyboard shortcuts) into
// index-inline-stream-watchdog.js and bridged the watchdog call via window.
// This reverse-applies those edits to a pin-era line array so guards can still
// byte-compare against the live head. Idempotent: absent anchors = no-op.
const SEAM4_STUB = "  _yoyRegisterStreamWatchdog(); // [u243 seam-4] WD+CS+UC+KB lifted";

// [debt t8 2026-11-14] single owner per seam-4 band: each bound was hand-derived twice
// (applySeam4 scans the live head, expandSeam4 scans the pin array) — 6 scans kept in sync
// by luck; anchor drift meant a phantom lineage gap. null = band absent (old no-op path).
const _band = (start, end) => (start > -1 && end > start ? { start, end } : null);
// [hugo debt 2026-11-14] single owner for guard-then-band: the `s < 0 ? -1` short-circuit
// (drop it and an absent anchor silently scans from 0) was hand-copied in all three bounds
// fns. endFinder stays a parameter — each band ends by a different mechanism.
function _bandFrom(lines, anchor, endFinder) {
  const s = _s4find(lines, anchor);
  return _band(s, s < 0 ? -1 : endFinder(lines, s));
}
const _wdZoneBounds = (lines) =>
  _bandFrom(lines, "\u2500\u2500 Stream Silence Watchdog (2026-09-28)", (L, s) =>
    _s4find(L, "\u2500\u2500 End Stream Silence Watchdog", s),
  );
const _csBlockBounds = (lines) =>
  _bandFrom(lines, "v1.5.213: settings saved", (L, s) => {
    const o = _s4find(L, "if (window.YOY && window.YOY.onConfigSaved) {", s);
    return o < 0 ? -1 : _braceBlockEnd(L, o);
  });
const _ucKbBlockBounds = (lines) =>
  _bandFrom(lines, "function updateClock() {", (L, s) => {
    const k = _s4find(L, "// Keyboard shortcuts", s);
    return k < 0 ? -1 : _terminatorAfter(L, k + 1, "});");
  });

function applySeam7(lines) {
  // [AME C731 seam-7 re-base 2026-11-06] relay onNewChat + streaming/auto-save/window-controls
  // tail moved byte-verbatim to js/index-inline-onnewchat.js (registrar pattern). Reverse the
  // excision: band "// Listen for incoming messages from relay" .. btnClose listener close ->
  // the 4-line registrar stub exactly as index-inline-1.js now carries it. Content-anchored so
  // it works in any pin frame; no-op if the band is absent (pre-split era).
  const s = _s4find(lines, "// Listen for incoming messages from relay");
  // [hugo debt 2026-11-14] was a hand-rolled includes() scan; _s4find/_terminatorAfter
  // already own "find the line, then find its terminator" in this module.
  const close = s < 0 ? -1 : _s4find(lines, "if (btnClose)", s + 1);
  const e = close < 0 ? -1 : _terminatorAfter(lines, close + 1, "});");
  if (!(s > -1 && e > s)) return lines; // band absent (pre-split pin) — no-op
  return lines
    .slice(0, s)
    .concat(
      [
        "  _yoyRegisterOnNewChatTail(); // [AME C731 seam] relay onNewChat listener + streaming/",
        "  // auto-save/window-controls tail lifted to js/index-inline-onnewchat.js — byte-verbatim;",
        "  // registrar called at original position (registration-time preserved, u243/C100 pattern),",
        "  // shared state stays on script scope + window bridges (R99 contract).",
      ],
      lines.slice(e + 1),
    );
}
function applySeam4(lines) {
  let out = lines.slice();
  const uckb = _ucKbBlockBounds(out);
  if (uckb) out.splice(uckb.start, uckb.end - uckb.start + 1, "");
  const xi = out.findIndex((l) => /^\s+_streamSilenceWatchdog\(data\.responseId\);/.test(l));
  if (xi > -1) {
    out[xi] = out[xi].replace(
      "_streamSilenceWatchdog(data.responseId)",
      "window._streamSilenceWatchdog && window._streamSilenceWatchdog(data.responseId)",
    );
  }
  const wd = _wdZoneBounds(out);
  if (wd) out.splice(wd.start, wd.end - wd.start + 1, SEAM4_STUB);
  const cs = _csBlockBounds(out);
  if (cs) {
    out.splice(cs.start, cs.end - cs.start + 1);
    if (cs.start > 0 && out[cs.start - 1] !== undefined && out[cs.start - 1].trim() === "") {
      out.splice(cs.start - 1, 1);
    }
  }
  return out;
}
// ── end seam-4 re-base helper ──

// [hugo debt-c3 t3 2026-11-13] expandSeam4 lifted VERBATIM from r99 — G3b reverse-expansion
// (live head -> pin-era form). r97 carries an older minified variant (local `f` finder);
// migrates on its own tick. Closes over module-scope _s4find; signature (src, pinLines) -> string.
// ── [u243 seam-4 G3b re-base] reverse expansion: live head -> pin-era form ──
// Expands the seam-4 stub back into the pinned WD zone, re-inserts the UC/KB
// block and the CS (config-saved) block, and de-bridges the watchdog call.
// Content-anchored; missing anchors = no-op (older pins simply don't have them).
function expandSeam4(src, pinLines) {
  let L = src.split("\n");
  const si = _s4find(L, "_yoyRegisterStreamWatchdog();");
  const wd = si > -1 ? _wdZoneBounds(pinLines) : null;
  if (wd) L.splice(si, 1, ...pinLines.slice(wd.start, wd.end + 1));
  let s = L.join("\n");

  const uckb = _ucKbBlockBounds(pinLines);
  if (uckb) {
    const block = pinLines.slice(uckb.start, uckb.end + 1).join("\n");
    const anchor = "  ];\n\n\n\n  // Listen for incoming messages from relay";
    if (s.includes(anchor)) {
      s = s.replace(anchor, "  ];\n\n" + block + "\n\n  // Listen for incoming messages from relay");
    }
  }

  s = s.replace(
    /window\._streamSilenceWatchdog && window\._streamSilenceWatchdog\(data\.responseId\)/g,
    "_streamSilenceWatchdog(data.responseId)",
  );

  const csb = _csBlockBounds(pinLines);
  if (csb) {
    const blk = pinLines.slice(csb.start, csb.end + 1).join("\n");
    const anchor2 = "  _yoyRegisterStreamChunk();\n";
    if (s.includes(anchor2)) {
      s = s.replace(anchor2, "  _yoyRegisterStreamChunk();\n\n" + blk + "\n");
    }
  }
  return s;
}
// ── end seam-4 reverse-expansion helper ──

// ── C157b bridge + 07c3 echo reverse-maps (lifted 2026-11-13 debt-c4) ──
// Byte-verbatim from r99-index-inline-stream-done-split.test.js (r99/r23 variant).
// r97/r96 carry semantically identical, differently-quoted variants — kept local
// there until their own migration ticks decide converge-vs-second-variant.
function bridgeNormalize(src) {
  return src
    .replace(
      / {2}\/\/ C157: shared via window[^\n]*\n(?: {2}\/\/[^\n]*\n)+ {2}let _recentMsgDedup = window\._recentMsgDedup;\n {2}if \(!_recentMsgDedup\) window\._recentMsgDedup = _recentMsgDedup = new Set\(\);\n/,
      "  const _recentMsgDedup = new Set();\n",
    )
    .replace(
      / {2}\/\/ C157: shared via window[^\n]*\n(?: {2}\/\/[^\n]*\n)+ {2}let _seenResponseIds = window\._seenResponseIds;\n {2}if \(!_seenResponseIds\) window\._seenResponseIds = _seenResponseIds = new Set\(\); \/\/ Guard:[^\n]*\n/,
      "  const _seenResponseIds = new Set(); // Guard: track responseIds from stream-done so onNewChat deduplicates AI turns\n",
    );
}

function normalize07c3(src) {
  return (
    src
      // [1] block delete
      .replace(
        '// [P0 2026-10-28] Channel-echo bubbles rendered EMPTY for one-word messages.\n// Reported on Windows: sending "test" from Telegram produced a blue user bubble\n// with no text. The DOM proved the text arrived —\n// <div class="message-bubble" data-raw-text="[telegram]: Test"></div> — so the\n// loss happened at render time, not in transport.\n// Cause: the echo label is composed as "[channel]: text", and a line starting\n// with "[label]: url" is a Markdown LINK REFERENCE DEFINITION. marked.parse()\n// returns "" for it, so the bubble rendered with zero content. Any single-token\n// first word ("test", "hi", "ok") parsed as the URL; "[discord]: hello world"\n// survived only because the space made it an invalid destination. Verified:\n//   "[telegram]: Test"  -> ""\n//   "[telegram] · Test" -> "<p>[telegram] · Test</p>"\n// Fix: keep the "[telegram]" tag look but use a middot separator, so no message\n// can ever be swallowed by reference-definition parsing. No escape backslash is\n// used because data-raw-text (copy / quote / context menu) must stay clean.\nfunction _channelEchoText(label, text) {\n  const name = String(label == null ? "" : label).trim() || "[channel]";\n  const body = text == null ? "" : String(text);\n  return name + " · " + body;\n}\n\n',
        "",
      )

      // [2] reverse-map to pin-era form
      .replace(
        '        addMessage(_channelEchoText(`[${data.sender || "QA Self-Chat"}]`, data.text), "user", data.attachments);\n',
        '        addMessage(`[${data.sender || "QA Self-Chat"}]: ${data.text}`, "user", data.attachments);\n',
      )

      // [3] reverse-map to pin-era form
      .replace(
        '        addMessage(_channelEchoText(data.sender || `[${data.channel}]`, data.text), "user", data.attachments);\n',
        '        addMessage(`${data.sender || data.channel}: ${data.text}`, "user", data.attachments);\n',
      )

      // [4] reverse-map to pin-era form
      .replace(
        '              _cfg =\n                (function () {\n                  try {\n                    return JSON.parse(localStorage.getItem("yoy-personality") || "{}") || {};\n                  } catch (_) {\n                    return {};\n                  }\n                })() || {};\n',
        '              _cfg = (function(){try{return JSON.parse(localStorage.getItem("yoy-personality")||"{}")||{}}catch(_){return {}}})() || {};\n',
      )

      // [5] reverse-map to pin-era form
      .replace(
        '            const _routing =\n              _cfg?.routing ||\n              (function () {\n                try {\n                  return JSON.parse(localStorage.getItem("YOY-routing") || "{}") || {};\n                } catch (_) {\n                  return {};\n                }\n              })();\n',
        '            const _routing = _cfg?.routing || (function(){try{return JSON.parse(localStorage.getItem("YOY-routing")||"{}")||{}}catch(_){return {}}})();\n',
      )
  );
}

// tail body = everything after the header block-comment close marker
// [hugo debt-c3 t6 2026-11-13] single owner: was a 3-file byte-identical local
// copy in r23/r24/r102 (line-level diff verified before lift); lifted here.
function tailBody(src) {
  const marker = "\n */\n";
  const at = src.indexOf(marker);
  if (at < 0) throw new Error("header close marker not found");
  return src.slice(at + marker.length);
}

// byte-pin digest — single owner (was 4 byte-identical copies: r23/r210/w230/w234).
// Buffer.equals says only "expected false to be true"; a digest names the drift.
function sha256(s) {
  return require("crypto").createHash("sha256").update(s, "utf8").digest("hex");
}

// byte-compare — single owner (was an inline `Buffer.from(a).equals(Buffer.from(b))`
// at every guard site: 4 in r97, 1 local copy in r103 still to adopt on its tick).
// Same predicate, one spelling: whole-file byte equality, not string/length equality.
function same(a, b) {
  return Buffer.from(a).equals(Buffer.from(b));
}

// [debt r97 t1 2026-11-13] single owner for the live->pin reverse-map ORDER.
// The chain bridgeNormalize -> normalize07c3 -> u243Normalize was spelled out at 6
// call sites across r23/r96/r97/r99; spelling it per-site let the order drift between
// two compares in the SAME file. One owner now; sibling guards adopt it on their tick.
function pinEra(src) {
  return u243Normalize(normalize07c3(bridgeNormalize(src)));
}

// [debt 2026-11-14 beat 13:30] #2746 (merge e6effe808) swept 6 comment-only "safe to
// ignore" catches in the pinned head into one bounded _bestEffort(site, task) owner.
// That sweep is sanctioned, but it landed WITHOUT re-pinning the lineage suite, so
// r23/r96/r97/r99 went red on main ITSELF and gate rule 4 (canary 124/124) became
// unpassable for every open PR. Same contract as normalize07c3 / w281Normalize /
// a38ReversePart: content-anchored exact-string, generated mechanically from the merge
// diff (never hand-copied), so a future edit to these blocks fails the byte-compare
// loudly instead of silently normalizing.
// ANCHORING IS LOAD-BEARING: each pair carries surrounding context lines, and pairs
// that were bare 1-liners (`      });`) matched the wrong first occurrence when
// unanchored — that transposed two blocks instead of reversing them. Every anchor is
// asserted unique in the live file by the generator.
// Absence is EXPECTED (the four guards pin different slices of the head), so a replace
// is a no-op when its block is outside that slice; a PRESENT-but-different block still
// fails the byte-compare — the loud path is intact.
function reverseBestEffortSweep(src) {
  return (
    src
      // [debt beat 2026-11-14] scar settle amendment (fallback-badge apiKeys seeding, #2922 A3
      // playbook): the 2-line FIX(fallback-badge) narrative above the seeding block is the live
      // head's last pin-era patch_scar — root cause is fixed by the block itself and failures
      // now leave evidence via _bestEffort, so the live pair is settled (deleted). Reverse
      // restores the pair byte-exactly so G1 keeps measuring split lineage, not this settle.
      // Content-anchored exactly-once: `let apiKeys = [];` and the loadApiKeys guard line are
      // each unique in live and in the pin (verified); absent pair = no-op, drifted = red.
      .replace(
        "let apiKeys = [];\nif (window.YOY && window.YOY.loadApiKeys) {",
        "let apiKeys = [];\n// FIX(fallback-badge): populate apiKeys so primary-preference comparisons work\n// (the old scope was declared but never assigned — Eric's fix was dead code)\nif (window.YOY && window.YOY.loadApiKeys) {",
      )
      .replace(
        '    })\n    .catch((e) => _bestEffort("apiKeys seeding (FIX fallback-badge)", e));\n}',
        "    })\n    .catch(() => {});\n}",
      )
      .replace(
        '\n// Single owner for this file\'s 6 best-effort lanes: each used a comment-only\n// catch, so "skipped" and "broken" left identical evidence (none). Detail is\n// bounded to 160 chars; log() cannot throw, so callers need no guard.\nfunction _bestEffort(site, task) {\n  const fail = (e) => log(site + " skipped: " + String((e && e.message) || e || "unknown").slice(0, 160));\n  if (typeof task !== "function") return fail(task);\n  try { return task(); } catch (e) { fail(e); }\n}\n\n// -- Textarea Resize via drag handle --',
        "\n// -- Textarea Resize via drag handle --",
      )
      .replace(
        '    updateApiStatus();\n    loadTrialStatus().catch((e) => _bestEffort("FREE TRIAL header badge", e)); // show FREE TRIAL badge in header if on trial\n    loadFontSize(); // Load saved font size',
        "    updateApiStatus();\n    loadTrialStatus().catch(() => {}); // show FREE TRIAL badge in header if on trial\n    loadFontSize(); // Load saved font size",
      )
      .replace(
        "    loadFontSize(); // Load saved font size\n    loadInputHeight(); // Load saved input height (dup call of the same loader removed)\n    loadPersonalitySettings(); // Load personality settings",
        "    loadFontSize(); // Load saved font size\n    loadInputHeight(); // Load saved input height\n    loadInputHeight(); // Load saved input box height\n    loadPersonalitySettings(); // Load personality settings",
      )
      .replace(
        '        // Show loading shimmer (only if still blank) while we fetch\n        _bestEffort("optional boot skeleton — best-effort visual polish, safe to ignore", () => {\n          const _mc = document.getElementById("messages");',
        '        // Show loading shimmer (only if still blank) while we fetch\n        try {\n          const _mc = document.getElementById("messages");',
      )
      .replace(
        '          const _mc = document.getElementById("messages");\n          if (_mc?.childElementCount === 0 && typeof window._yoyShowBootSkeleton === "function") window._yoyShowBootSkeleton();\n        });\n        const _histStart = performance.now();',
        '          const _mc = document.getElementById("messages");\n          if (_mc && _mc.childElementCount === 0 && typeof window._yoyShowBootSkeleton === "function")\n            window._yoyShowBootSkeleton();\n        } catch (_) { /* optional boot skeleton — best-effort visual polish, safe to ignore */ }\n        const _histStart = performance.now();',
      )
      .replace(
        '            if (msg.richCards && msg.richCards.length) {\n              msg.richCards.forEach((rc) =>\n                _bestEffort("single card restore failure is non-fatal — best-effort, must not kill boot", () => {\n                  if (typeof window.addRichCard === "function") window.addRichCard({ ...rc, restoreOnly: true, anchorEl: _anchorEl });\n                }),\n              );\n            }',
        '            if (msg.richCards && msg.richCards.length) {\n              msg.richCards.forEach((rc) => {\n                try {\n                  if (typeof window.addRichCard === "function") {\n                    window.addRichCard({ ...rc, restoreOnly: true, anchorEl: _anchorEl });\n                  }\n                } catch (e2) {\n                  /* single card restore failure is non-fatal — best-effort, must not kill boot */\n                }\n              });\n            }',
      )
      .replace(
        '    // build left it in the DOM.\n    _bestEffort("legacy label purge is optional cleanup — non-fatal, safe to ignore", () =>\n      document.getElementById("hq-instance-label")?.remove());\n',
        '    // build left it in the DOM.\n    try {\n      const legacyLabel = document.getElementById("hq-instance-label");\n      if (legacyLabel && legacyLabel.parentNode) legacyLabel.parentNode.removeChild(legacyLabel);\n    } catch (e) {\n      /* legacy label purge is optional cleanup — non-fatal, safe to ignore */\n    }\n',
      )
      .replace(
        '      if (e.button !== 0 || e.detail !== 1) return;\n      _bestEffort("optional caret restore — best-effort UX polish, safe to ignore", () => {\n        const s0 = msgInput.selectionStart, s1 = msgInput.selectionEnd;\n        // v1.5.217 FIX (Boss 2026-10-09): distance-based drift guard.',
        "      if (e.button !== 0 || e.detail !== 1) return;\n      try {\n        const s0 = msgInput.selectionStart,\n          s1 = msgInput.selectionEnd;\n        // v1.5.217 FIX (Boss 2026-10-09): distance-based drift guard.",
      )
      .replace(
        "        // detail===2 — both untouched.\n        const dx = e.clientX - _mdX, dy = e.clientY - _mdY;\n        const driftedTiny = Math.hypot(dx, dy) < 5;",
        "        // detail===2 — both untouched.\n        const dx = e.clientX - _mdX,\n          dy = e.clientY - _mdY;\n        const driftedTiny = Math.hypot(dx, dy) < 5;",
      )
      .replace(
        "        }\n      });\n    });",
        "        }\n      } catch (_) { /* optional caret restore — best-effort UX polish, safe to ignore */ }\n    });",
      )
  );
}

// ── [cc59 split re-base 2026-11-18] four-band DCL lift (1423341a5, redo of #3718
// pattern) reverse-map — AUTO-GENERATED by gen-cc59-unlift.cjs (round-trip verified
// byte-exact vs 82a3f7915). Applied INNERMOST in every reverse chain, before
// reverseBestEffortSweep/reverseHead, so the u243 anchors see pre-split geometry.
// Contract: content-anchored exactly-once; a future edit in these bands fails loudly.
const CC59_SWAPS = [
    {
      from: [
        "",
        "// [debt cc59 2026-11-18] DOMContentLoaded CC59→≤30 — four bands lifted byte-verbatim",
        "// (try-body bands dedented -2; zero logic edits). Single-owner helpers, #3718 pattern.",
        "// Owner: live registry model overlay into discoveredModelCache (fire-and-forget).",
        "function _loadRegistryModelOverlay() {",
        "  // Registry overlay — load live trusted models into discoveredModelCache.",
        "  // v2 (2026-07-27): Rich data — price, context, capabilities. Always overrides DEFAULT_MODELS.",
        "  if (window.YOY?.registry?.getAllVisible) {",
        "    window.YOY.registry",
        "      .getAllVisible()",
        "      .then((liveModels) => {",
        "        if (!Array.isArray(liveModels) || liveModels.length === 0) return;",
        "        const grouped = {};",
        "        for (const m of liveModels) {",
        "          const parts = (m.id || \"\").split(\"/\");",
        "          const prov = parts.length > 1 ? parts[0] : m.provider || \"unknown\";",
        "          // Extract bare model ID (after provider prefix)",
        "          const bareId = parts.length > 1 ? parts.slice(1).join(\"/\") : m.id;",
        "          if (!grouped[prov]) grouped[prov] = [];",
        "          // Build rich label with context + price tier",
        "          const ctxK = m.contextWindow ? Math.round(m.contextWindow / 1000) + \"K\" : \"\";",
        "          const tier = m.costTier ? \" \\u00b7 \" + m.costTier : \"\";",
        "          const ctxLabel = ctxK ? \" (\" + ctxK + \" ctx)\" : \"\";",
        "          const label = (m.label || m.name || bareId) + ctxLabel + tier;",
        "          grouped[prov].push({",
        "            id: bareId,",
        "            label: label,",
        "            categories: m.categories || [\"chat\"],",
        "            uiPlacement: m.uiPlacement || { mainApiSelectable: true },",
        "            contextWindow: m.contextWindow || null,",
        "            costTier: m.costTier || null,",
        "            capabilities: m.capabilities || {},",
        "          });",
        "        }",
        "        for (const [prov, models] of Object.entries(grouped)) {",
        "          discoveredModelCache[prov] = {",
        "            buckets: {",
        "              mainApi: models,",
        "              imggen: [],",
        "              videogen: [],",
        "              musicgen: [],",
        "              tts: [],",
        "              stt: [],",
        "              vision: [],",
        "            },",
        "            source: \"registry\",",
        "          };",
        "        }",
        "        console.log(",
        "          \"[Registry] Live model overlay loaded: \" +",
        "            liveModels.length +",
        "            \" models across \" +",
        "            Object.keys(grouped).length +",
        "            \" providers\",",
        "        );",
        "        // Re-render any open model dropdowns",
        "        if (typeof refreshModelDropdowns === \"function\") refreshModelDropdowns();",
        "      })",
        "      .catch((e) => console.log(\"[Registry] Live overlay failed (using defaults): \" + e.message));",
        "  }",
        "}",
        "// Owner: legacy relay-history boot render + mutex (v1.5.218 contract, comments verbatim).",
        "async function _bootRestoreHistoryFromRelay() {",
        "  // Load chat history from relay",
        "  // v1.5.218 HISTORY BOOT UX + TOPIC MUTEX:",
        "  //  (a) render into a detached container, then swap in one reflow",
        "  //  (b) MUTEX: TopicSidebar.boot-history owns the boot render when it",
        "  //      succeeds — this legacy relay-history path must NEVER double-render",
        "  //      the same messages on top of the topic render (root cause of the",
        "  //      \"duplicated history bubbles after restart\" class of bugs).",
        "  //  (c) SKELETON: if the sidebar's topic load hasn't finished within the",
        "  //      wait window, show a loading shimmer instead of a silent blank.",
        "  try {",
        "    // Wait briefly for the topic system to claim the boot render",
        "    let _topicWon = false;",
        "    let _bootWeClaimedMutex = false; // 2026-11-08: set when THIS path claims the boot mutex",
        "    for (let _w = 0; _w < 20 && !_topicWon; _w++) {",
        "      await new Promise((r) => setTimeout(r, 100));",
        "      _topicWon = window._yoyBootHistoryRendered === true;",
        "    }",
        "    if (_topicWon) {",
        "      console.log(\"[History Boot] Topic system already rendered boot history — legacy path skipped (mutex)\");",
        "    } else {",
        "      // Show loading shimmer (only if still blank) while we fetch",
        "      _bestEffort(\"optional boot skeleton — best-effort visual polish, safe to ignore\", () => {",
        "        const _mc = document.getElementById(\"messages\");",
        "        if (_mc?.childElementCount === 0 && typeof window._yoyShowBootSkeleton === \"function\") window._yoyShowBootSkeleton();",
        "      });",
        "      const _histStart = performance.now();",
        "      const history = await window.YOY.getChatHistory();",
        "      if (history && history.length > 0) {",
        "        // 2026-10-15: claim the boot-render flag so the topic path cannot",
        "        // double-render on top. getChatHistory() is now disk-deterministic",
        "        // (never serves the stale legacy array), so whichever path wins the",
        "        // 2s race produces the correct history — we just need exactly one.",
        "        _renderBootHistoryBatch(history, (v) => (_bootWeClaimedMutex = v)); // [debt cc59 pass-2] batch body lifted verbatim below; mutex flag via callback keeps catch-release semantics",
        "            } // close if (history...) — v1.5.218 mutex restructure",
        "    }",
        "  } catch (e) {",
        "    console.log(\"History load error:\", e);",
        "    // 2026-11-08 (Boss blocker): if THIS path claimed the boot mutex but died",
        "    // mid-render, RELEASE it so the topic-sidebar retry loop / C770 watchdog",
        "    // can still paint the history. Pre-fix: the mutex stayed claimed -> both",
        "    // boot paths skipped -> blank chatroom with healthy disk history (the",
        "    // \"chat history disappeared after restart\" signature).",
        "    if (typeof _bootWeClaimedMutex !== \"undefined\" && _bootWeClaimedMutex) {",
        "      window._yoyBootHistoryRendered = false;",
        "      _bootWeClaimedMutex = false;",
        "      console.log(\"[History Boot] mutex released after render failure — recovery paths may proceed\");",
        "    }",
        "  }",
        "}",
        "// Owner: boot-history batch render — staging container, message loop, single-reflow merge.",
        "// Pass-2 split of _bootRestoreHistoryFromRelay (CC 38→≤30); body byte-verbatim (dedent -4),",
        "// mutex claim routed via claimMutex callback so the caller catch still releases it.",
        "function _renderBootHistoryBatch(history, claimMutex) {",
        "    window._yoyBootHistoryRendered = true;",
        "    claimMutex(true); // 2026-11-08: this path owns the mutex now",
        "    // Hide static welcome banner — real history exists",
        "    _hideWelcomeBanner();",
        "    if (typeof window._setSuppressTTS === \"function\") window._setSuppressTTS(true);",
        "    else window._suppressTTS = true; // v1.5.199: Don't speak history messages on startup",
        "    // ── Detached batch render (v1.5.214) ─────────────────────────────",
        "    const _realContainer = document.getElementById(\"messages\");",
        "    const _stage = document.createElement(\"div\");",
        "    // [P3-170] remember how many children the real container had when",
        "    // staging began — anything appended DIRECTLY to it during staging",
        "    // (a bypass path) is a \"live arrival\" that must stay BELOW history.",
        "    let _preStageCount = 0;",
        "    if (_realContainer) {",
        "      _preStageCount = _realContainer.children.length;",
        "      _realContainer.style.display = \"none\";",
        "      _realContainer.parentElement.insertBefore(_stage, _realContainer);",
        "      // v1.5.214: point addMessage() at the detached staging container",
        "      _historyStaging = _stage;",
        "    }",
        "    // Filter out system error messages saved from previous sessions (e.g. \"[AI error: OpenAI timeout]\")",
        "    const _isSystemError = (t) => {",
        "      if (!t) return false;",
        "      return (",
        "        t.startsWith(\"[AI error:\") ||",
        "        t.startsWith(\"❌ Error:\") ||",
        "        t.startsWith(\"❌ No response\") ||",
        "        t.startsWith(\"⚠️ Error processing\")",
        "      );",
        "    };",
        "    // v1.5.214: temporarily point #messages at the staging container so",
        "    // addMessage() (and any card renderers) append into the detached DOM.",
        "    let _rendered = 0;",
        "    history.forEach((msg) => {",
        "      const _msgText = msg.text || msg.content || \"\"; // Handle both YOY format {text} and SDK format {content}",
        "      if (_isSystemError(_msgText)) return; // skip stale system errors",
        "      // Strip __YOY_THINK__ prefix from user messages — legacy entries stored the raw prefix",
        "      const _histText =",
        "        msg.role === \"user\" && _msgText",
        "          ? _msgText",
        "              .replace(/^__YOY_THINK__\\s*/i, \"\")",
        "              .replace(/\\[\\[INTERNAL-MEMORY-CONTEXT\\]\\][\\s\\S]*?\\[\\[\\/INTERNAL-MEMORY-CONTEXT\\]\\]\\s*/g, \"\")",
        "              .replace(/\\[\\[INTERNAL-MEMORY-CONTEXT\\]\\][\\s\\S]*$/g, \"\")",
        "              .replace(/\\[\\[\\/INTERNAL-MEMORY-CONTEXT\\]\\]/g, \"\")",
        "          : _msgText;",
        "      // 2026-11-08: per-message guard — one poisoned history message can",
        "      // never abort the whole boot render (belt-and-suspenders on top of",
        "      // the addMessage-never-throws wrapper).",
        "      let _anchorEl = null;",
        "      try {",
        "        _anchorEl = addMessage(_histText, msg.role === \"user\" ? \"user\" : \"assistant\", false, msg.timestamp);",
        "      } catch (_mErr) {",
        "        console.log(\"[History Boot] msg render failed — skipped:\", (_mErr && _mErr.message) || _mErr);",
        "      }",
        "      _rendered++;",
        "      // ── v1.5.214 RICH CARD RESTORE ────────────────────────────────",
        "      // v1.5.215: pass _anchorEl so each card re-hydrates directly after",
        "      // its OWN message instead of piling at the chat bottom.",
        "      if (msg.richCards && msg.richCards.length) {",
        "        msg.richCards.forEach((rc) =>",
        "          _bestEffort(\"single card restore failure is non-fatal — best-effort, must not kill boot\", () => {",
        "            if (typeof window.addRichCard === \"function\") window.addRichCard({ ...rc, restoreOnly: true, anchorEl: _anchorEl });",
        "          }),",
        "        );",
        "      }",
        "    });",
        "    // ── Swap staged DOM in with ONE reflow ─────────────────────────",
        "    if (_realContainer) {",
        "      _historyStaging = null; // restore live container first (avoid races)",
        "      // [P3-170] single merge point with live-arrival relocation: history",
        "      // lands first, any bubbles appended directly during staging move to",
        "      // the bottom — the AI reply can never end up ABOVE the user message.",
        "      if (window._yoyMergeStagedIntoReal) {",
        "        window._yoyMergeStagedIntoReal(_realContainer, _stage, _preStageCount);",
        "      } else {",
        "      while (_stage.firstChild) _realContainer.appendChild(_stage.firstChild);",
        "      }",
        "      _stage.remove();",
        "      _realContainer.style.display = \"\";",
        "    }",
        "    if (typeof window._setSuppressTTS === \"function\") window._setSuppressTTS(false);",
        "    else window._suppressTTS = false;",
        "    const messages = document.getElementById(\"messages\");",
        "    if (messages) messages.scrollTop = messages.scrollHeight;",
        "    console.log(",
        "      \"[History Boot] \" +",
        "        _rendered +",
        "        \" msgs restored in \" +",
        "        Math.round(performance.now() - _histStart) +",
        "        \"ms (single reflow)\",",
        "    );",
        "    window._yoyBootHistoryRendered = true; // claim mutex: sidebar boot path must skip",
        "",
        "}",
        "",
        "// Owner: C770 boot watchdog — disk recovery when both boot paths lose the race.",
        "function _bootWatchdogC770() {",
        "  // [C770-BOOT-WATCHDOG 2026-11-08] Both boot paths can silently lose the",
        "  // race on a slow boot (topic retry loop exhausts ~15s, legacy path then",
        "  // sees an empty/missing history array, or its own throw lands in the",
        "  // catch above) -> chatroom stays BLANK until the next live message",
        "  // forces a full re-render. User-visible as \"history vanished after",
        "  // restart\" (2026-08-25 + 2026-11-08, twice). One-time watchdog: after",
        "  // both paths had their chance, if #messages is still empty, render the",
        "  // topic history from disk directly. Idempotent + fail-safe.",
        "  try {",
        "    setTimeout(async () => {",
        "      try {",
        "        const _mc = document.getElementById(\"messages\");",
        "        if (!_mc || _mc.childElementCount > 0 || window._yoyBootHistoryRendered === true) return;",
        "        console.warn(\"[History Boot][C770] watchdog: container still empty after both boot paths — recovering from disk\");",
        "        const _sync = await window.electronAPI.invoke(\"topic:list\").catch(() => null);",
        "        const _tid = (_sync && _sync.activeTopicId) || \"home\";",
        "        const _hist = await window.electronAPI.invoke(\"topic:history\", _tid);",
        "        const _arr = _hist && Array.isArray(_hist.history) ? _hist.history : [];",
        "        if (!_arr.length) return;",
        "        if (typeof window._setSuppressTTS === \"function\") window._setSuppressTTS(true);",
        "        else window._suppressTTS = true;",
        "        for (const _m of _arr) {",
        "          const _t = _m.text || _m.content || \"\";",
        "          if (_t.startsWith(\"[AI error:\") || _t.startsWith(\"❌ Error:\") || _t.startsWith(\"⚠️ Error processing\")) continue;",
        "          addMessage(_t, _m.role === \"user\" ? \"user\" : \"assistant\", false, _m.timestamp);",
        "        }",
        "        if (typeof window._setSuppressTTS === \"function\") window._setSuppressTTS(false);",
        "        else window._suppressTTS = false;",
        "        window._yoyBootHistoryRendered = true;",
        "        _mc.scrollTop = _mc.scrollHeight;",
        "        console.log(\"[History Boot][C770] watchdog restored\", _arr.length, \"messages\");",
        "      } catch (e) { console.error(\"[History Boot][C770] watchdog restore failed:\", e && e.message ? e.message : e); }",
        "    }, 12000);",
        "  } catch (e) { console.error(\"[History Boot][C770] watchdog setup failed:\", e && e.message ? e.message : e); }",
        "}",
        "// Owner: message-input UX — keydown send, click/drift caret guards, focus restore.",
        "function _wireMessageInputUx() {",
        "  document.getElementById(\"message-input\").addEventListener(\"keydown\", (e) => {",
        "    if (e.key === \"Enter\" && !e.shiftKey) {",
      ],
      to: [
        "",
        "document.addEventListener(\"DOMContentLoaded\", async () => {",
        "  log(\"Starting YOY...\");",
        "  try {",
        "    currentSessionId = await window.YOY.createSession();",
        "",
        "    // ── Cross-scope exports for functions called from external JS files ──",
        "    window._callIfReady = typeof _callIfReady !== \"undefined\" ? _callIfReady : null;",
        "    window._removeStreamFooter = typeof _removeStreamFooter !== \"undefined\" ? _removeStreamFooter : null;",
        "    window.addMessage = typeof addMessage !== \"undefined\" ? addMessage : null;",
        "    window.applyTheme = typeof applyTheme !== \"undefined\" ? applyTheme : null;",
        "    window.flashSaveButton = typeof flashSaveButton !== \"undefined\" ? flashSaveButton : null;",
        "    window.log = typeof log !== \"undefined\" ? log : console.log;",
        "    window.saveAppBehaviour = typeof saveAppBehaviour !== \"undefined\" ? saveAppBehaviour : null;",
        "    window.saveLanguagePreference = typeof saveLanguagePreference !== \"undefined\" ? saveLanguagePreference : null;",
        "",
        "    log(\"Session created: \" + currentSessionId);",
        "    await loadApiKeys();",
        "    updateApiStatus();",
        "    loadTrialStatus().catch((e) => _bestEffort(\"FREE TRIAL header badge\", e)); // show FREE TRIAL badge in header if on trial",
        "    loadFontSize(); // Load saved font size",
        "    loadInputHeight(); // Load saved input height (dup call of the same loader removed)",
        "    loadPersonalitySettings(); // Load personality settings",
        "    loadAccount(); // Load account settings",
        "    const savedLang = localStorage.getItem(\"YOY-ui-lang\");",
        "    if (savedLang) {",
        "      document.getElementById(\"ui-language\").value = savedLang;",
        "      applyUILanguage(savedLang);",
        "    }",
        "    await loadSecuritySettings(); // Load security toggle states",
        "",
        "    // Registry overlay — load live trusted models into discoveredModelCache.",
        "    // v2 (2026-07-27): Rich data — price, context, capabilities. Always overrides DEFAULT_MODELS.",
        "    if (window.YOY?.registry?.getAllVisible) {",
        "      window.YOY.registry",
        "        .getAllVisible()",
        "        .then((liveModels) => {",
        "          if (!Array.isArray(liveModels) || liveModels.length === 0) return;",
        "          const grouped = {};",
        "          for (const m of liveModels) {",
        "            const parts = (m.id || \"\").split(\"/\");",
        "            const prov = parts.length > 1 ? parts[0] : m.provider || \"unknown\";",
        "            // Extract bare model ID (after provider prefix)",
        "            const bareId = parts.length > 1 ? parts.slice(1).join(\"/\") : m.id;",
        "            if (!grouped[prov]) grouped[prov] = [];",
        "            // Build rich label with context + price tier",
        "            const ctxK = m.contextWindow ? Math.round(m.contextWindow / 1000) + \"K\" : \"\";",
        "            const tier = m.costTier ? \" \\u00b7 \" + m.costTier : \"\";",
        "            const ctxLabel = ctxK ? \" (\" + ctxK + \" ctx)\" : \"\";",
        "            const label = (m.label || m.name || bareId) + ctxLabel + tier;",
        "            grouped[prov].push({",
        "              id: bareId,",
        "              label: label,",
        "              categories: m.categories || [\"chat\"],",
        "              uiPlacement: m.uiPlacement || { mainApiSelectable: true },",
        "              contextWindow: m.contextWindow || null,",
        "              costTier: m.costTier || null,",
        "              capabilities: m.capabilities || {},",
        "            });",
        "          }",
        "          for (const [prov, models] of Object.entries(grouped)) {",
        "            discoveredModelCache[prov] = {",
        "              buckets: {",
        "                mainApi: models,",
        "                imggen: [],",
        "                videogen: [],",
        "                musicgen: [],",
        "                tts: [],",
        "                stt: [],",
        "                vision: [],",
        "              },",
        "              source: \"registry\",",
        "            };",
        "          }",
        "          console.log(",
        "            \"[Registry] Live model overlay loaded: \" +",
        "              liveModels.length +",
        "              \" models across \" +",
        "              Object.keys(grouped).length +",
        "              \" providers\",",
        "          );",
        "          // Re-render any open model dropdowns",
        "          if (typeof refreshModelDropdowns === \"function\") refreshModelDropdowns();",
        "        })",
        "        .catch((e) => console.log(\"[Registry] Live overlay failed (using defaults): \" + e.message));",
        "    }",
        "",
        "    // Load data path for Memory tab",
        "    try {",
        "      const dataPathResult = await window.YOY.getDataPath();",
        "      // Handle both string and object formats",
        "      const dataPath = typeof dataPathResult === \"string\" ? dataPathResult : dataPathResult?.path || \"Default location\";",
        "      const pathEl = document.getElementById(\"data-path\");",
        "      if (pathEl) pathEl.textContent = dataPath || \"Default location\";",
        "    } catch (e) {",
        "      console.log(\"Data path load error:\", e);",
        "    }",
        "",
        "    // Load chat history from relay",
        "    // v1.5.218 HISTORY BOOT UX + TOPIC MUTEX:",
        "    //  (a) render into a detached container, then swap in one reflow",
        "    //  (b) MUTEX: TopicSidebar.boot-history owns the boot render when it",
        "    //      succeeds — this legacy relay-history path must NEVER double-render",
        "    //      the same messages on top of the topic render (root cause of the",
        "    //      \"duplicated history bubbles after restart\" class of bugs).",
        "    //  (c) SKELETON: if the sidebar's topic load hasn't finished within the",
        "    //      wait window, show a loading shimmer instead of a silent blank.",
        "    try {",
        "      // Wait briefly for the topic system to claim the boot render",
        "      let _topicWon = false;",
        "      let _bootWeClaimedMutex = false; // 2026-11-08: set when THIS path claims the boot mutex",
        "      for (let _w = 0; _w < 20 && !_topicWon; _w++) {",
        "        await new Promise((r) => setTimeout(r, 100));",
        "        _topicWon = window._yoyBootHistoryRendered === true;",
        "      }",
        "      if (_topicWon) {",
        "        console.log(\"[History Boot] Topic system already rendered boot history — legacy path skipped (mutex)\");",
        "      } else {",
        "        // Show loading shimmer (only if still blank) while we fetch",
        "        _bestEffort(\"optional boot skeleton — best-effort visual polish, safe to ignore\", () => {",
        "          const _mc = document.getElementById(\"messages\");",
        "          if (_mc?.childElementCount === 0 && typeof window._yoyShowBootSkeleton === \"function\") window._yoyShowBootSkeleton();",
        "        });",
        "        const _histStart = performance.now();",
        "        const history = await window.YOY.getChatHistory();",
        "        if (history && history.length > 0) {",
        "          // 2026-10-15: claim the boot-render flag so the topic path cannot",
        "          // double-render on top. getChatHistory() is now disk-deterministic",
        "          // (never serves the stale legacy array), so whichever path wins the",
        "          // 2s race produces the correct history — we just need exactly one.",
        "          window._yoyBootHistoryRendered = true;",
        "          _bootWeClaimedMutex = true; // 2026-11-08: this path owns the mutex now",
        "          // Hide static welcome banner — real history exists",
        "          _hideWelcomeBanner();",
        "          if (typeof window._setSuppressTTS === \"function\") window._setSuppressTTS(true);",
        "          else window._suppressTTS = true; // v1.5.199: Don't speak history messages on startup",
        "          // ── Detached batch render (v1.5.214) ─────────────────────────────",
        "          const _realContainer = document.getElementById(\"messages\");",
        "          const _stage = document.createElement(\"div\");",
        "          // [P3-170] remember how many children the real container had when",
        "          // staging began — anything appended DIRECTLY to it during staging",
        "          // (a bypass path) is a \"live arrival\" that must stay BELOW history.",
        "          let _preStageCount = 0;",
        "          if (_realContainer) {",
        "            _preStageCount = _realContainer.children.length;",
        "            _realContainer.style.display = \"none\";",
        "            _realContainer.parentElement.insertBefore(_stage, _realContainer);",
        "            // v1.5.214: point addMessage() at the detached staging container",
        "            _historyStaging = _stage;",
        "          }",
        "          // Filter out system error messages saved from previous sessions (e.g. \"[AI error: OpenAI timeout]\")",
        "          const _isSystemError = (t) => {",
        "            if (!t) return false;",
        "            return (",
        "              t.startsWith(\"[AI error:\") ||",
        "              t.startsWith(\"❌ Error:\") ||",
        "              t.startsWith(\"❌ No response\") ||",
        "              t.startsWith(\"⚠️ Error processing\")",
        "            );",
        "          };",
        "          // v1.5.214: temporarily point #messages at the staging container so",
        "          // addMessage() (and any card renderers) append into the detached DOM.",
        "          let _rendered = 0;",
        "          history.forEach((msg) => {",
        "            const _msgText = msg.text || msg.content || \"\"; // Handle both YOY format {text} and SDK format {content}",
        "            if (_isSystemError(_msgText)) return; // skip stale system errors",
        "            // Strip __YOY_THINK__ prefix from user messages — legacy entries stored the raw prefix",
        "            const _histText =",
        "              msg.role === \"user\" && _msgText",
        "                ? _msgText",
        "                    .replace(/^__YOY_THINK__\\s*/i, \"\")",
        "                    .replace(/\\[\\[INTERNAL-MEMORY-CONTEXT\\]\\][\\s\\S]*?\\[\\[\\/INTERNAL-MEMORY-CONTEXT\\]\\]\\s*/g, \"\")",
        "                    .replace(/\\[\\[INTERNAL-MEMORY-CONTEXT\\]\\][\\s\\S]*$/g, \"\")",
        "                    .replace(/\\[\\[\\/INTERNAL-MEMORY-CONTEXT\\]\\]/g, \"\")",
        "                : _msgText;",
        "            // 2026-11-08: per-message guard — one poisoned history message can",
        "            // never abort the whole boot render (belt-and-suspenders on top of",
        "            // the addMessage-never-throws wrapper).",
        "            let _anchorEl = null;",
        "            try {",
        "              _anchorEl = addMessage(_histText, msg.role === \"user\" ? \"user\" : \"assistant\", false, msg.timestamp);",
        "            } catch (_mErr) {",
        "              console.log(\"[History Boot] msg render failed — skipped:\", (_mErr && _mErr.message) || _mErr);",
        "            }",
        "            _rendered++;",
        "            // ── v1.5.214 RICH CARD RESTORE ────────────────────────────────",
        "            // v1.5.215: pass _anchorEl so each card re-hydrates directly after",
        "            // its OWN message instead of piling at the chat bottom.",
        "            if (msg.richCards && msg.richCards.length) {",
        "              msg.richCards.forEach((rc) =>",
        "                _bestEffort(\"single card restore failure is non-fatal — best-effort, must not kill boot\", () => {",
        "                  if (typeof window.addRichCard === \"function\") window.addRichCard({ ...rc, restoreOnly: true, anchorEl: _anchorEl });",
        "                }),",
        "              );",
        "            }",
        "          });",
        "          // ── Swap staged DOM in with ONE reflow ─────────────────────────",
        "          if (_realContainer) {",
        "            _historyStaging = null; // restore live container first (avoid races)",
        "            // [P3-170] single merge point with live-arrival relocation: history",
        "            // lands first, any bubbles appended directly during staging move to",
        "            // the bottom — the AI reply can never end up ABOVE the user message.",
        "            if (window._yoyMergeStagedIntoReal) {",
        "              window._yoyMergeStagedIntoReal(_realContainer, _stage, _preStageCount);",
        "            } else {",
        "            while (_stage.firstChild) _realContainer.appendChild(_stage.firstChild);",
        "            }",
        "            _stage.remove();",
        "            _realContainer.style.display = \"\";",
        "          }",
        "          if (typeof window._setSuppressTTS === \"function\") window._setSuppressTTS(false);",
        "          else window._suppressTTS = false;",
        "          const messages = document.getElementById(\"messages\");",
        "          if (messages) messages.scrollTop = messages.scrollHeight;",
        "          console.log(",
        "            \"[History Boot] \" +",
        "              _rendered +",
        "              \" msgs restored in \" +",
        "              Math.round(performance.now() - _histStart) +",
        "              \"ms (single reflow)\",",
        "          );",
        "          window._yoyBootHistoryRendered = true; // claim mutex: sidebar boot path must skip",
        "        } // close if (history...) — v1.5.218 mutex restructure",
        "      }",
        "    } catch (e) {",
        "      console.log(\"History load error:\", e);",
        "      // 2026-11-08 (Boss blocker): if THIS path claimed the boot mutex but died",
        "      // mid-render, RELEASE it so the topic-sidebar retry loop / C770 watchdog",
        "      // can still paint the history. Pre-fix: the mutex stayed claimed -> both",
        "      // boot paths skipped -> blank chatroom with healthy disk history (the",
        "      // \"chat history disappeared after restart\" signature).",
        "      if (typeof _bootWeClaimedMutex !== \"undefined\" && _bootWeClaimedMutex) {",
        "        window._yoyBootHistoryRendered = false;",
        "        _bootWeClaimedMutex = false;",
        "        console.log(\"[History Boot] mutex released after render failure — recovery paths may proceed\");",
        "      }",
        "    }",
        "",
        "    // [C770-BOOT-WATCHDOG 2026-11-08] Both boot paths can silently lose the",
        "    // race on a slow boot (topic retry loop exhausts ~15s, legacy path then",
        "    // sees an empty/missing history array, or its own throw lands in the",
        "    // catch above) -> chatroom stays BLANK until the next live message",
        "    // forces a full re-render. User-visible as \"history vanished after",
        "    // restart\" (2026-08-25 + 2026-11-08, twice). One-time watchdog: after",
        "    // both paths had their chance, if #messages is still empty, render the",
        "    // topic history from disk directly. Idempotent + fail-safe.",
        "    try {",
        "      setTimeout(async () => {",
        "        try {",
        "          const _mc = document.getElementById(\"messages\");",
        "          if (!_mc || _mc.childElementCount > 0 || window._yoyBootHistoryRendered === true) return;",
        "          console.warn(\"[History Boot][C770] watchdog: container still empty after both boot paths — recovering from disk\");",
        "          const _sync = await window.electronAPI.invoke(\"topic:list\").catch(() => null);",
        "          const _tid = (_sync && _sync.activeTopicId) || \"home\";",
        "          const _hist = await window.electronAPI.invoke(\"topic:history\", _tid);",
        "          const _arr = _hist && Array.isArray(_hist.history) ? _hist.history : [];",
        "          if (!_arr.length) return;",
        "          if (typeof window._setSuppressTTS === \"function\") window._setSuppressTTS(true);",
        "          else window._suppressTTS = true;",
        "          for (const _m of _arr) {",
        "            const _t = _m.text || _m.content || \"\";",
        "            if (_t.startsWith(\"[AI error:\") || _t.startsWith(\"❌ Error:\") || _t.startsWith(\"⚠️ Error processing\")) continue;",
        "            addMessage(_t, _m.role === \"user\" ? \"user\" : \"assistant\", false, _m.timestamp);",
        "          }",
        "          if (typeof window._setSuppressTTS === \"function\") window._setSuppressTTS(false);",
        "          else window._suppressTTS = false;",
        "          window._yoyBootHistoryRendered = true;",
        "          _mc.scrollTop = _mc.scrollHeight;",
        "          console.log(\"[History Boot][C770] watchdog restored\", _arr.length, \"messages\");",
        "        } catch (e) { console.error(\"[History Boot][C770] watchdog restore failed:\", e && e.message ? e.message : e); }",
        "      }, 12000);",
        "    } catch (e) { console.error(\"[History Boot][C770] watchdog setup failed:\", e && e.message ? e.message : e); }",
        "",
        "    log(\"Initialization complete\");",
        "",
        "    // Agent name label is owned by brand-runtime.js — ONE single dynamic",
        "    // source (header-right, follows Personality). Purge the legacy",
        "    // hardcoded wordmark label (\"HQ DAVID PARKER\" nameMap) if a previous",
        "    // build left it in the DOM.",
        "    _bestEffort(\"legacy label purge is optional cleanup — non-fatal, safe to ignore\", () =>",
        "      document.getElementById(\"hq-instance-label\")?.remove());",
        "",
        "    // Init YOY Chat Link (QR code + phone status)",
        "    // DISABLED FOR LAUNCH (Option A) — UI hidden + backend off (YOY_LINK_ENABLED=false in main.js)",
        "    // Re-enable: set YOY_LINK_ENABLED=true in main.js, unhide #yoy-link-hidden-wrapper & #phone-chat-btn",
        "    initYOYLink();",
        "  } catch (e) {",
        "    /* intentional top-level init guard — error is logged, non-fatal so partial UI still boots */",
        "    log(\"Init error: \" + e.message);",
        "  }",
        "",
        "  document.getElementById(\"message-input\").addEventListener(\"keydown\", (e) => {",
        "    if (e.key === \"Enter\" && !e.shiftKey) {",
      ],
      label: "cc59#1",
    },
    {
      from: [
        "  }",
        "}",
        "",
        "document.addEventListener(\"DOMContentLoaded\", async () => {",
        "  log(\"Starting YOY...\");",
        "  try {",
        "    currentSessionId = await window.YOY.createSession();",
        "",
        "    // ── Cross-scope exports for functions called from external JS files ──",
        "    window._callIfReady = typeof _callIfReady !== \"undefined\" ? _callIfReady : null;",
        "    window._removeStreamFooter = typeof _removeStreamFooter !== \"undefined\" ? _removeStreamFooter : null;",
        "    window.addMessage = typeof addMessage !== \"undefined\" ? addMessage : null;",
        "    window.applyTheme = typeof applyTheme !== \"undefined\" ? applyTheme : null;",
        "    window.flashSaveButton = typeof flashSaveButton !== \"undefined\" ? flashSaveButton : null;",
        "    window.log = typeof log !== \"undefined\" ? log : console.log;",
        "    window.saveAppBehaviour = typeof saveAppBehaviour !== \"undefined\" ? saveAppBehaviour : null;",
        "    window.saveLanguagePreference = typeof saveLanguagePreference !== \"undefined\" ? saveLanguagePreference : null;",
        "",
        "    log(\"Session created: \" + currentSessionId);",
        "    await loadApiKeys();",
        "    updateApiStatus();",
        "    loadTrialStatus().catch((e) => _bestEffort(\"FREE TRIAL header badge\", e)); // show FREE TRIAL badge in header if on trial",
        "    loadFontSize(); // Load saved font size",
        "    loadInputHeight(); // Load saved input height (dup call of the same loader removed)",
        "    loadPersonalitySettings(); // Load personality settings",
        "    loadAccount(); // Load account settings",
        "    const savedLang = localStorage.getItem(\"YOY-ui-lang\");",
        "    if (savedLang) {",
        "      document.getElementById(\"ui-language\").value = savedLang;",
        "      applyUILanguage(savedLang);",
        "    }",
        "    await loadSecuritySettings(); // Load security toggle states",
        "",
        "    _loadRegistryModelOverlay(); // [debt cc59 2026-11-18] registry overlay band lifted verbatim to single-owner helper below (fire-and-forget, as before)",
        "",
        "    // Load data path for Memory tab",
        "    try {",
        "      const dataPathResult = await window.YOY.getDataPath();",
        "      // Handle both string and object formats",
        "      const dataPath = typeof dataPathResult === \"string\" ? dataPathResult : dataPathResult?.path || \"Default location\";",
        "      const pathEl = document.getElementById(\"data-path\");",
        "      if (pathEl) pathEl.textContent = dataPath || \"Default location\";",
        "    } catch (e) {",
        "      console.log(\"Data path load error:\", e);",
        "    }",
        "",
        "    await _bootRestoreHistoryFromRelay(); // [debt cc59 2026-11-18] history-boot band lifted verbatim below — await keeps boot sequencing identical",
        "    _bootWatchdogC770(); // [debt cc59 2026-11-18] C770 watchdog band lifted verbatim below (sync setup, as before)",
        "",
        "",
        "    log(\"Initialization complete\");",
        "",
        "    // Agent name label is owned by brand-runtime.js — ONE single dynamic",
        "    // source (header-right, follows Personality). Purge the legacy",
        "    // hardcoded wordmark label (\"HQ DAVID PARKER\" nameMap) if a previous",
        "    // build left it in the DOM.",
        "    _bestEffort(\"legacy label purge is optional cleanup — non-fatal, safe to ignore\", () =>",
        "      document.getElementById(\"hq-instance-label\")?.remove());",
        "",
        "    // Init YOY Chat Link (QR code + phone status)",
        "    // OFF FOR LAUNCH (Boss directive 2026-12-07) — backend off (YOY_LINK_ENABLED=false in",
        "    // src/chatroom-init.js — NOT main.js, that zone moved). Kept as a call on purpose: the",
        "    // UI block is hidden (not deleted) in index.html, so the renderer-side init still has to",
        "    // run for the day it is un-hidden. Re-enable: flip the flag, drop `hidden` from",
        "    // #yoy-link-hidden-wrapper and the hero card. Guard: chatlink-off-for-launch.test.js",
        "    initYOYLink();",
        "  } catch (e) {",
        "    /* intentional top-level init guard — error is logged, non-fatal so partial UI still boots */",
        "    log(\"Init error: \" + e.message);",
        "  }",
        "",
        "  _wireMessageInputUx(); // [debt cc59 2026-11-18] input-UX band lifted verbatim to single-owner helper below",
        "",
        "  // Update routing dropdowns with saved API keys",
        "  updateRoutingDropdowns();",
      ],
      to: [
        "  }",
        "",
        "  // Update routing dropdowns with saved API keys",
        "  updateRoutingDropdowns();",
      ],
      label: "cc59#2",
    },
];
function cc59Unlift(src) {
  let lines = src.split("\n");
  for (const s of CC59_SWAPS) {
    const hits = [];
    for (let i = 0; i + s.from.length <= lines.length; i++) {
      let same = true;
      for (let j = 0; j < s.from.length; j++) if (lines[i + j] !== s.from[j]) { same = false; break; }
      if (same) hits.push(i);
    }
    if (hits.length !== 1)
      throw new Error("[cc59Unlift] " + (s.label || "swap") + " anchor matched " + hits.length + " times (want exactly 1) — cc59 band geometry changed; re-base this guard deliberately.");
    const i = hits[0];
    lines = lines.slice(0, i).concat(s.to, lines.slice(i + s.from.length));
  }
  return lines.join("\n");
}

// [hugo debt 2026-11-20] single owner: occ() (count non-overlapping substring
// occurrences) was byte-identical hand-copy x6 across the split-lineage suite
// (r215/r216/c663/c664/r211/r212 — diff-verified). All six call sites now
// require this owner; the copy class is gone, contract unchanged.
function occ(s, needle) {
  let n = 0,
    i = 0;
  while ((i = s.indexOf(needle, i)) >= 0) {
    n++;
    i += needle.length;
  }
  return n;
}

module.exports = {
  _s4find,
  _trimBack,
  occ,
  // [debt t9 2026-11-14] seam-4 band bounds promoted to shared owners: r147 carried
  // byte-identical local copies (findIdx/braceClose + zone slicing) — migrated per
  // the debt-c3 note "sibling guards migrate one file per debt tick".
  _wdZoneBounds,
  _csBlockBounds,
  _ucKbBlockBounds,
  sha256,
  same,
  seam8ReverseHead,
  reverseBestEffortSweep,
  u243Normalize,
  pinnedSource,
  SEAM4_STUB,
  applySeam7,
  applySeam4,
  expandSeam4,
  bridgeNormalize,
  normalize07c3,
  pinEra,
  cc59Unlift,
  tailBody,
};
