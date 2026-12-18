// C100: index-inline-stream-done.js — extracted from index-inline-1.js Z6-DONE (L1100-1685) + L729
// content: sha256 snapshot pinned by r99 G2 (byte-verbatim claim retired 2026-11-14 — owned edits since split);
// seam = function wrapper（註冊時刻保持：head DCL wrapper 內 call）
// load order: index-inline-1.js < THIS < index-tail.js（跨檔 call-time deps + head module decls）
  const _streamDoneSeenIds = new Set(); // Guard: track finalised streamIds to skip double stream-done
// [W1110-A38] Once-per-key visibility guard for degraded stream-done paths. These
// paths used to swallow failures entirely: the user saw a dead bubble / a click
// that did nothing, and there was zero signal in devtools or logs. One warn per
// key per app session keeps the signal without flooding a per-response hot path.
const _sdWarnedKeys = new Set();
// Single owner for tool-image creation + insertion (was 2 verbatim copies whose
// alt-default had already drifted "Generated Image" vs "Image"). Returns the img
// so the stream path can attach its file-card action bar underneath.
function _injectToolImage(bubble, qi, altDefault) {
  const img = document.createElement("img");
  img.src = qi.dataUri;
  img.alt = qi.fileName || altDefault;
  img.style.cssText =
    "max-width:100%;max-height:400px;border-radius:8px;cursor:pointer;display:block;margin:8px 0 4px 0;";
  img.onerror = () => {
    img.style.display = "none";
  };
  img.onclick = () => {
    if (typeof openMediaViewer === "function") openMediaViewer(qi.dataUri, "image");
  };
  bubble.insertBefore(img, bubble.firstChild);
  return img;
}
// ── [backlog :303 / T13-F] FOREIGN-TOPIC stream-done handoff ─────────────────
// WHY THIS EXISTS (hostility proof, live 2026-11-29 00:41, verdict
// workspace/verdicts/2026-11-29-t13-multi-window-verdict.md):
//   data.topicId carries the RECEIVE-time bound ORIGIN topic, not the live view.
//   Proof chain: relay-receivemessage-methods.js:279-280 stamps
//   `messageData._boundTopicId = _receiveTopicId` at intake, and
//   relay-pm-routing.js:47 resolves `ctx._requestTopicId = (messageData._boundTopicId
//   || messageData.topicId) || this._activeTopicId || "home"`. The same field is what
//   the chunk path already guards on (index-inline-stream-chunk.js:259-262, live log
//   `stream-chunk buffered for other topic {chunkTopic:"home", activeTopic:"topic_…"}`).
//   So the field is authoritative for ORIGIN; it must never be re-derived from the
//   active view at render time.
//   Without this guard, _sdResolveActiveBubble's positional fallback
//   (`#messages .message.assistant:last-child .message-bubble`) resolves to the
//   FOREIGN view's last bubble, so _sdFinalizeStreamBubble / _sdRenderSplitBubbles
//   wrote a HOME answer into topic A's bubble and the turn appeared in the wrong chat.
// WHAT IT DOES: no DOM mutation of the current view; the final text is buffered into
// the SAME per-topic buffer the chunk path uses, so topic-sidebar._onTopicSwitched
// (topic-sidebar.js:214-232) flushes it into a live continuation bubble when the user
// switches back. Persistence is deliberately NOT re-done here — the pipeline already
// writes the ORIGIN topic's history (relay-pm-pipeline.js:292-302 pushes to
// _requestHistoryRef then calls saveTopicHistory(_requestTopicId) whenever the user
// switched mid-flight); appending here as well would double-write the same turn.
function _sdHandoffForeignTopicDone(data, _originTopic, _activeTopic) {
  const _text = typeof data.fullText === "string" && data.fullText ? data.fullText : _streamText || "";
  try {
    if (!window._topicStreamBuffers) window._topicStreamBuffers = {};
    const _buf = (window._topicStreamBuffers[_originTopic] = window._topicStreamBuffers[_originTopic] || {
      streamId: data.streamId,
      text: "",
      done: false,
    });
    if (_buf.streamId !== data.streamId) {
      _buf.streamId = data.streamId;
      _buf.text = "";
    }
    if (typeof _text === "string" && _text.trim()) _buf.text = _text;
    _buf.done = true;
  } catch (_bufErr) {
    // Buffer loss must never break delivery — bounded once-per-key trail.
    if (!_sdWarnedKeys.has("foreign-topic-buffer")) {
      _sdWarnedKeys.add("foreign-topic-buffer");
      console.warn(
        "[YOY stream-done] foreign-topic buffer failed (turn still persisted by the pipeline):",
        _bufErr && _bufErr.message,
      );
    }
  }
  console.warn("[TYPING-DEBUG] stream-done handed off to its origin topic (not the active view)", {
    streamId: data.streamId,
    originTopic: _originTopic,
    activeTopic: _activeTopic,
    len: (_text || "").length,
  });
}
function _sdRescueNoBubble(_activeBubble, _finalText, data) {
  if (!_activeBubble && _finalText && _finalText.trim()) {
    console.warn(
      "[TYPING-DEBUG] stream-done: rescue render — text arrived but no bubble existed (first-msg cold path)",
      { streamId: data.streamId, len: _finalText.length },
    );
    const _rescueDiv = _createAssistantBubble(_finalText);
    _attachTokenBadge(_rescueDiv, data.usage, data.latencyMs, data.model, data.isSmartRouted, data.routeComplexity);
    document.getElementById("typing-indicator")?.remove();
    // A rescue render is TERMINAL for this turn and this path never emits
    // stream-done, so nothing else would ever hide the Stop button.
    // Stop's visual state has ONE owner: src/renderer/js/stop-control.js.
    if (typeof applyStopState === "function") {
      applyStopState(document.getElementById("stop-btn"), { phase: "stopped" });
    }
    clearProgressHeartbeat();
    // [ROW54 2026-11-21] A rescue-rendered turn previously existed ONLY in the DOM:
    // normal-path persistence lives in relay-pm-pipeline.js (push + saveTopicHistory/
    // saveHistory), which never sees a rescue render, so the answer vanished from
    // topics/<id>/history.json on reload (Grace's live signature; RED test
    // turn-persists-without-bubble.test.js). Persist through the single renderer->main
    // seam; failure carries the same bounded once-per-key warn trail as every other
    // degraded path in this file.
    // [backlog :303+G 2026-11-29] DELETE-TOPIC ZOMBIE GUARD — mirrors the chunk-path
    // topic isolation (index-inline-stream-chunk.js:255-264). If this turn's origin
    // topic was DELETED mid-retry, persisting here resurrects the disk folder
    // (topics/<id>/ + history.json) via TopicManager's mkdirp while meta.json no
    // longer lists it — the zombie observed live. A topic the sidebar no longer
    // knows (and not the special-cased HOME) must NOT receive a rescue-rendered
    // turn: a deleted topic stays deleted. Bounded once-per-key warn so the skip
    // is observable, matching every other degraded path in this file.
    {
      const _rescueTopic = data.topicId || "home";
      const _sidebarTopics = (window.TopicSidebar && Array.isArray(window.TopicSidebar._topics))
        ? window.TopicSidebar._topics
        : null;
      const _topicStillAlive =
        _rescueTopic === "home" ||
        (_sidebarTopics ? _sidebarTopics.some((t) => t && t.id === _rescueTopic) : true);
      if (!_topicStillAlive) {
        if (!_sdWarnedKeys.has("p303g-deleted-topic")) {
          _sdWarnedKeys.add("p303g-deleted-topic");
          console.warn(
            "[YOY stream-done] rescue render skipped: topic was deleted mid-retry — not resurrecting",
            { topicId: _rescueTopic, streamId: data.streamId },
          );
        }
        return;
      }
    }
    if (window.electronAPI && typeof window.electronAPI.invoke === "function") {
      window.electronAPI
        .invoke("topic:append-turn", data.topicId || "home", {
          role: "assistant",
          channel: "ai",
          text: _finalText,
          timestamp: Date.now(),
        })
        .catch((_persistErr) => {
          if (!_sdWarnedKeys.has("row54-persist")) {
            _sdWarnedKeys.add("row54-persist");
            console.warn("[YOY stream-done] rescue-rendered turn could not be persisted:", _persistErr && _persistErr.message);
          }
        });
    } else if (!_sdWarnedKeys.has("row54-persist")) {
      _sdWarnedKeys.add("row54-persist");
      console.warn("[YOY stream-done] electronAPI unavailable — rescue-rendered turn not persisted");
    }
  }
}
// [T2-CC] single owners for the two last-segment-only paints (were 2 inline
// copies each — split path vs callback tail — free to drift). Verbatim bodies.
function _sdRememberLastModel(data) {
  if (data.model) {
    const _mShort = (data.model || "").split("/").pop().split(":")[0];
    if (_mShort) _stepModelName = _mShort;
  }
}
function _sdPaintContextFill(data) {
  // P6: Update context bar with real ACO token utilization
  if (data.contextUtilization != null) updateContextFill(data.contextUtilization);
}
function _sdRenderSplitBubbles(_doSplit, _activeBubble, _segments, data) {
  if (_doSplit && _activeBubble) {
    // Re-render first bubble with just the first segment
    try {
      _activeBubble.innerHTML =
        typeof marked !== "undefined" && marked.parse
          ? marked.parse(_segments[0])
          : _segments[0].replace(/\n/g, "<br>");
    } catch (_e) {
      // Fallback render is correct, but a markdown parse failure should be
      // visible once — otherwise formatting silently degrades forever.
      if (!_sdWarnedKeys.has("split-markdown")) {
        _sdWarnedKeys.add("split-markdown");
        console.warn("[YOY stream-done] markdown render fell back to plain text:", _e && _e.message);
      }
      _activeBubble.textContent = _segments[0];
    }
    _activeBubble.dataset.rawText = _segments[0];
    // Create bubbles for segments 2..n — token badge on the last one only
    for (let _si = 1; _si < _segments.length; _si++) {
      const _segDiv = _createAssistantBubble(_segments[_si]);
      if (_si === _segments.length - 1) {
        _attachTokenBadge(
          _segDiv,
          data.usage,
          data.latencyMs,
          data.model,
          data.isSmartRouted,
          data.routeComplexity,
        );
        // ── W2: Save model name for next message's status display ──
        _sdRememberLastModel(data);
        _sdPaintContextFill(data);
      }
    }
  } else {
    // Single bubble — attach badge to the existing wrapper as before
    const _badgeMsgWrapper = _activeBubble ? _activeBubble.parentElement : null;
    _attachTokenBadge(
      _badgeMsgWrapper,
      data.usage,
      data.latencyMs,
      data.model,
      data.isSmartRouted,
      data.routeComplexity,
    );
  }
}
function _sdTeardownStreamState() {
  if (typeof _removeStreamFooter === "function") _removeStreamFooter();
  // ── Safety net: if the stream bubble ended up EMPTY (no real text),
  // remove it so the user never sees a white/empty dead bubble. ──
  // NOTE: _streamContent is nulled by _removeStreamFooter() above, so we
  // MUST query the DOM directly (#stream-content) instead of relying on
  // the now-null variable — otherwise empty bubbles are never removed.
  if (_streamBubble) {
    const _contentEl = _streamBubble.querySelector(".stream-content");
    const _realText = _contentEl ? (_contentEl.textContent || "").trim() : (_streamBubble.textContent || "").trim();
    if (_realText.length === 0) {
      try {
        _streamBubble.closest(".message")?.remove();
      } catch (_bubbleErr) {
        // If this fails the user is left with exactly the dead white bubble
        // the safety net exists to remove. Must not be silent.
        if (!_sdWarnedKeys.has("dead-bubble-remove")) {
          _sdWarnedKeys.add("dead-bubble-remove");
          console.warn("[YOY stream-done] dead empty bubble could not be removed:", _bubbleErr && _bubbleErr.message);
        }
      }
    }
  }
  _streamBubble = null;
  _streamContent = null;
  // Remove animation header on completion
  const _animHdr = document.getElementById("stream-anim-header");
  if (_animHdr) _animHdr.remove();
  _streamText = "";
  _streamId = null;
  _streamTTSActive = false;
  _streamTTSBuffer = "";
  // A stream-done error is terminal for this turn: release the main chat controls.
  // Stop's visual state has ONE owner: src/renderer/js/stop-control.js.
  if (typeof applyStopState === "function") {
    applyStopState(document.getElementById("stop-btn"), { phase: "stopped" });
  }
  const _sendBtn = document.getElementById("send-btn");
  if (_sendBtn) _sendBtn.disabled = false;
  _stopStreamTimer();
  document.getElementById("typing-indicator")?.remove();
  clearProgressHeartbeat();
  updateContextFill();
  // ── Scroll-to-bottom on completion ────────────────────────────────
  // Force snap to bottom when a response finishes so the full answer is
  // always visible (streaming's per-chunk scroll only fires when within
  // 120px of the bottom; on completion we always bring the answer into view).
  try {
    const _msgEl = document.getElementById("messages");
    if (_msgEl) _msgEl.scrollTop = _msgEl.scrollHeight;
  } catch (_scrollErr) {
    if (!_sdWarnedKeys.has("scroll-bottom")) {
      _sdWarnedKeys.add("scroll-bottom");
      console.warn("[YOY stream-done] scroll-to-bottom failed:", _scrollErr && _scrollErr.message);
    }
  }
}
// ── T2-BD (score 4.75): helpers extracted VERBATIM from the stream-done callback.
// Each one is a pure relocation of an inline block — no branch, comparison,
// ordering or return shape changed, and the callback keeps the same statement
// order, so nothing observable moves (behaviour-identical extract-function).
function _sdExtractMediaItems(text) {
  // [2026-11-20 Charles] Same contract as _extractInlineMedia: a body may be an object/array, and every branch
  // below calls cleanText.replace(...). Coerce at the boundary so one poisoned payload cannot throw inside the
  // stream-done callback (uncaught, mid-render, user sees a broken bubble).
  if (typeof text !== "string") {
    try {
      text = text == null ? "" : typeof text === "object" ? JSON.stringify(text) : String(text);
    } catch (_coerceErr) {
      // mitigation; root cause is row 1 (producer boundary, owner: src/chatroom/stream-done-text.js).
      // [2026-11-21 night repair] #4278 landed this guard with a swallowing catch —
      // census flagged SILENT at :162 and w1110-a38 + w1110-stream-done-silent-catch
      // went red. Coercion failing is itself the interesting fact: trail it once per
      // key (same _sdWarnedKeys bounded-trail discipline as every other site here).
      if (!_sdWarnedKeys.has("media-text-coerce")) {
        _sdWarnedKeys.add("media-text-coerce");
        console.warn("[YOY stream-done] media text coercion failed:", _coerceErr && _coerceErr.message);
      }
      text = "";
    }
  }
  let cleanText = text;
  const streamImages = [];
  // v1.5.86: Detect and extract inline images (same logic as addMessage)
  // 1. Base64 images: ![alt](data:image/...)
  cleanText = cleanText.replace(/!\[([^\]]*)\]\((data:image\/[^)]+)\)/g, (m, alt, url) => {
    streamImages.push({ url, alt });
    return "";
  });
  // 2. Markdown images: ![alt](https://...)
  cleanText = cleanText.replace(/!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g, (m, alt, url) => {
    streamImages.push({ url, alt });
    return "";
  });
  // 3. DALL-E / OpenAI image URLs (no file extension)
  const dalleRx = /(https?:\/\/oai[^\s\)"'<>]+)/gi;
  let dm;
  while ((dm = dalleRx.exec(cleanText)) !== null) {
    if (!streamImages.find((i) => i.url === dm[1])) streamImages.push({ url: dm[1] });
  }
  // 4. Image URLs with extensions
  // [T2-BC wave-29] The trailing "(?:\?[...]* )?" optional group wrapped a second
  // unbounded run, i.e. star-height 2 — the exact shape security/detect-unsafe-regex
  // flags (nested quantifier => worst case quadratic backtracking on crafted text).
  // Flattened: one bounded run for the URL, then a linear scan for the ?query tail.
  const extRx = /(https?:\/\/[^\s\)"'<>]{1,2048}\.(?:png|jpg|jpeg|gif|webp|svg|bmp))/gi;
  let em;
  while ((em = extRx.exec(cleanText)) !== null) {
    const extUrl = _sdAppendQueryTail(cleanText, em[1], em.index);
    if (!streamImages.find((i) => i.url === extUrl)) streamImages.push({ url: extUrl });
  }

  // v1.5.202: 5. Local Windows video paths
  const localVidRx = /((?:[A-Z]:\\[^\s"'<>]+|\/Users\/[^\s"'<>]+)\.(?:mp4|webm|mov))/gi;
  let lvm;
  while ((lvm = localVidRx.exec(cleanText)) !== null) {
    const fSrc = "file:///" + (lvm[1] || lvm[2]).replace(/\\/g, "/");
    if (!streamImages.find((i) => i.url === fSrc)) streamImages.push({ type: "video", url: fSrc });
    cleanText = cleanText.replace(lvm[0], "");
  }
  // v1.5.202: 6. Remote video URLs (.mp4/.webm/.mov)
  // [T2-BC wave-29] Same flattening as site 4 above (star-height 2 -> 2 linear passes).
  const remoteVidRx = /(https?:\/\/[^\s\)"'<>]{1,2048}\.(?:mp4|webm|mov))/gi;
  let rvm;
  while ((rvm = remoteVidRx.exec(cleanText)) !== null) {
    const vidUrl = _sdAppendQueryTail(cleanText, rvm[1], rvm.index);
    if (!streamImages.find((i) => i.url === vidUrl)) streamImages.push({ type: "video", url: vidUrl });
  }
  // v1.5.202: 7. Markdown video links [🎬 ...](url)
  const mdVidRx = /\[🎬[^\]]*\]\(([^)]+)\)/g;
  let mvm;
  while ((mvm = mdVidRx.exec(cleanText)) !== null) {
    if (!streamImages.find((i) => i.url === mvm[1])) streamImages.push({ type: "video", url: mvm[1] });
    cleanText = cleanText.replace(mvm[0], "");
  }
  return { cleanText, streamImages };
}
// [T2-BC wave-29] Consume a trailing ?query without a second unbounded quantifier.
// Linear by construction: one index walk, hard cap 1024 chars, stops on the first
// character that cannot appear in a URL. Replaces the old "(?:\?[^\s)"'<>]*)?"
// group that made the enclosing pattern star-height 2.
function _sdAppendQueryTail(text, head, headIndex) {
  const at = headIndex + head.length;
  if (text[at] !== "?") return head;
  const limit = Math.min(text.length, at + 1024);
  let end = at;
  while (end < limit) {
    const ch = text[end];
    if (!ch || /\s/.test(ch) || ch === ")" || ch === '"' || ch === "'" || ch === "<" || ch === ">") break;
    end++;
  }
  return end > at ? head + text.slice(at, end) : head;
}

// [2026-11-22 a5 chat:shapes-math-rtl-emoji] KaTeX math — vendored locally (src/renderer/vendor, no CDN).
// $...$ inline / $$...$$ + \[...\] display / \(...\) inline render via katex.renderToString.
// Code spans are tokenised FIRST so their contents can never become math; a missing katex or
// malformed TeX degrades to the ORIGINAL literal text (never throws). $...$ needs no edge spaces
// and a mathy char (\\ ^ _ = + - * / < >) so prose like "$5 and $" stays literal.
function _sdKatex(tex, displayMode) {
  try {
    if (typeof katex === "undefined" || !katex || typeof katex.renderToString !== "function") return null;
    const html = katex.renderToString(tex, { displayMode: !!displayMode, throwOnError: false, output: "html", strict: false });
    return displayMode ? '<span class="yoy-math-display">' + html + "</span>" : html;
  } catch (e) {
    return null;
  }
}
function _sdExtractMath(text) {
  const slots = [];
  const stash = (html) => {
    slots.push(html);
    return "\u0000M" + slots.length + "\u0000";
  };
  let out = String(text || "").replace(/(`+[^`]*`+)/g, stash);
  const put = (r) => (r == null ? null : stash(r));
  out = out.replace(/\$\$([^$]+?)\$\$/g, (_, t) => put(_sdKatex(t, true)) || _);
  out = out.replace(/\\\((.+?)\\\)/g, (_, t) => put(_sdKatex(t, false)) || _);
  out = out.replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => put(_sdKatex(t, true)) || _);
  out = out.replace(/\$([^$\n]+?)\$/g, (_, t) => {
    if (/^\s|\s$/.test(t)) return _;
    if (!/[\\^_=+\-*/<>]/.test(t)) return _;
    return put(_sdKatex(t, false)) || _;
  });
  return out.replace(/\u0000M(\d+)\u0000/g, (_, i) => slots[Number(i) - 1]);
}
function _sdRenderMath(html) {
  try {
    return _sdExtractMath(html);
  } catch (e) {
    return html;
  }
}
function _sdRenderStreamBody(cleanText, streamImages) {
  // [2026-11-22 12:05 row 77] marked.parse() throws on a non-string ("input parameter is of type ...") and the catch
  // below then falls back to the plain-text branch, which emits pipes joined by <br>. Measured live on :9240 at
  // 2026-11-22T00:59:51Z: `[stream-done] marked.parse failed, using plain fallback: marked(): input parameter is of
  // type ...` and the user's table stayed raw text. The media extractor already coerces at its boundary; this renderer
  // is a second door onto the same value and was left unguarded, so one non-string payload silently downgraded every
  // table/list/codeblock in that reply.
  if (typeof cleanText !== "string") {
    try {
      cleanText = cleanText == null ? "" : typeof cleanText === "object" ? JSON.stringify(cleanText) : String(cleanText);
    } catch (_renderCoerceErr) {
      if (typeof _sdWarnedKeys !== "undefined" && !_sdWarnedKeys.has("render-body-coerce")) {
        _sdWarnedKeys.add("render-body-coerce");
        console.warn("[YOY stream-done] render body coercion failed:", _renderCoerceErr && _renderCoerceErr.message);
      }
      cleanText = "";
    }
  }
  // [2026-11-21 14:12 launch-backlog row 326] ONE markdown owner. This function used to be a hand-rolled mini-markdown
  // that knew fenced code, bold, italic, inline code and newlines — and nothing else. Tables, lists and headings were
  // therefore printed as literal pipes, dashes and hashes, which is what a user sees on most technical answers
  // (measured live: a table reply landed with tdCount 0 and 24 literal '|' characters). The non-streamed path already
  // used marked, so the quality of an answer depended on which path happened to deliver it — and streaming is the
  // normal path. marked now renders the body; the regex chain stays only as a fallback for environments where the
  // library is missing, so a packaged build without it degrades instead of throwing.
  const _hasMarked = typeof marked !== "undefined" && marked && typeof marked.parse === "function";
  let formatted;
  if (_hasMarked) {
    try {
      formatted = _sdRenderMath(marked.parse(cleanText, { gfm: true, breaks: true }));
    } catch (e) {
      console.warn("[stream-done] marked.parse failed, using plain fallback:", e && e.message ? e.message : e);
      formatted = null;
    }
  }
  if (formatted == null) {
    formatted = cleanText
      .replace(
        /```(\w*)\n?([\s\S]*?)```/g,
        '<pre style="background:var(--primary-light);color:#1e4a7a;padding:12px;border-radius:8px;overflow-x:auto;font-size:13px;border:1px solid #BFDBFE;"><code>$2</code></pre>',
      )
      .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*(.*?)\*/g, "<em>$1</em>")
      .replace(/`(.*?)`/g, '<code style="background:#f3f4f6;padding:2px 4px;border-radius:3px;">$1</code>')
      .replace(/\n/g, "<br>");
  }

  // Make URLs clickable (skip image URLs) — only the fallback needs this; marked already emits anchors.
  if (!_hasMarked) formatted = formatted.replace(
    /(https?:\/\/[A-Za-z0-9._~:\/?#\[\]@!$&*+,;=%'-]+)/g, // whitelist: no backtick/CJK bleed
    (match) => {
      if (streamImages.find((i) => i.url === match)) return "";
      return (
        '<a href="#" onclick="event.preventDefault();window.YOY?.openExternal?.(\'' +
        match.replace(/'/g, "\\'") +
        '\')" style="color:var(--primary);text-decoration:underline;word-break:break-all;">' +
        match +
        "</a>"
      );
    },
  );

  // Render images and videos above text
  let mediaHtml = "";
  if (streamImages.length > 0) {
    for (const item of streamImages) {
      if (item.type === "video") {
        mediaHtml +=
          '<video controls src="' +
          item.url +
          '" style="max-width:100%;max-height:300px;border-radius:8px;display:block;margin:4px 0;"></video>';
      } else {
        mediaHtml +=
          '<img src="' +
          item.url +
          '" alt="' +
          (item.alt || "Generated Image") +
          '" style="max-width:100%;max-height:400px;border-radius:8px;cursor:pointer;display:block;margin:4px 0;" onerror="this.style.display=\'none\'" onclick="event.stopPropagation();if(typeof openMediaViewer===\'function\')openMediaViewer(this.src,\'image\')">';
      }
    }
  }
  return { mediaHtml, formatted };
}
async function _sdPaintLiveProviderStatus(data) {
  // TRACK ACTUAL MODEL for fallback detection
  if (typeof _lastActualProvider !== "undefined") {
    _lastActualProvider = data.provider;
  }
  if (typeof _lastActualModel !== "undefined") {
    _lastActualModel = data.model;
  }
  // ── Real-time provider indicator update ──────────────────────
  // After each successful AI response, update the status bar to show
  // the ACTUAL provider/model used (may differ from preferred after failover).
  const _liveDot = document.getElementById("api-dot");
  const _liveText = document.getElementById("api-text");
  if (_liveDot && _liveText) {
    const _liveLabel = _formatModelLabel(data.model);
    // Single owner for the connected-badge paint (was 3 verbatim copies drifting).
    // Failover = provider-level comparison ONLY — model-string differences (Smart
    // Route tiers, wire-ID normalization, same-provider key rotation) are NOT
    // failover. Mirrors the relay-path fallback-badge behaviour.
    const _paintLive = (fallback) => {
      _liveDot.className = "api-dot connected";
      _liveText.innerHTML = fallback
        ? `<span style="cursor:pointer;" onclick="openSettings('api');">${_escapeHTML(_liveLabel)} <span style="font-size:9px;color:#D97706;">(fallback)</span></span>`
        : `<span style="cursor:pointer;" onclick="openSettings('api');">${_escapeHTML(_liveLabel)}</span>`;
    };
    try {
      const _cfg = window.YOY ? await window.YOY.loadConfig?.() : {};
      const _routing = _cfg?.routing || (function(){try{return JSON.parse(localStorage.getItem("YOY-routing")||"{}")||{}}catch(_){return {}}})();
      const _pList = _routing.priorityList || [];
      if (_pList.length > 0) {
        // Primary = first VALID key in priorityList (same resolution as updateApiStatus).
        let _pKey = null;
        for (const _entry of _pList) {
          const _parts = _entry.split(":");
          const _idx = parseInt(_parts[_parts.length - 1], 10);
          if (!isNaN(_idx) && apiKeys[_idx] && apiKeys[_idx].key) {
            _pKey = apiKeys[_idx];
            break;
          }
        }
        const _isFallback = !!(
          _pKey &&
          _pKey.provider &&
          data.provider &&
          String(_pKey.provider).trim().toLowerCase() !== String(data.provider).trim().toLowerCase()
        );
        _paintLive(_isFallback);
      } else {
        _paintLive(false);
      }
    } catch (_liveErr) {
      // Degraded path: still paint the plain label; warn once per session.
      if (!_sdWarnedKeys.has("live-dot")) {
        _sdWarnedKeys.add("live-dot");
        console.warn("[YOY stream-done] live provider label fell back:", _liveErr && _liveErr.message);
      }
      _paintLive(false);
    }
  }
}
function _sdInjectStreamToolImages(_sb) {
  const _pendingImgs2 = _takeQueuedImagesForActiveTopic();
  if (_pendingImgs2.length > 0) {
    for (const qi of _pendingImgs2) {
      const img = _injectToolImage(_sb, qi, "Generated Image");
      // [Universal File Card — Phase 1, Sep 2026]
      // Action bar under every injected tool image: Open + Show in
      // Folder, so users can reach the file on disk in one click.
      try {
        if (qi.filePath) {
          const _bar = document.createElement("div");
          _bar.style.cssText = "display:flex;gap:8px;margin:0 0 8px 0;font-size:12px;align-items:center;";
          const _mkBtn = (label, fn) => {
            const b = document.createElement("button");
            b.textContent = label;
            b.style.cssText =
              "padding:3px 10px;border:1px solid var(--border,#e2e8f0);border-radius:6px;background:transparent;cursor:pointer;color:var(--text,#1e293b);";
            b.onclick = (ev) => {
              ev.stopPropagation();
              try {
                fn();
              } catch (_actErr) {
                // A dead button is the worst UX: click does nothing, no toast.
                if (!_sdWarnedKeys.has("file-card:" + label)) {
                  _sdWarnedKeys.add("file-card:" + label);
                  console.warn("[YOY stream-done] file action failed:", label, _actErr && _actErr.message);
                }
                if (typeof showToast === "function") showToast(label + " failed", "warning");
              }
            };
            return b;
          };
          if (window.YOY && window.YOY.openFile)
            _bar.appendChild(_mkBtn("\u2197 Open", () => window.YOY.openFile(qi.filePath)));
          if (window.YOY && window.YOY.showItemInFolder)
            _bar.appendChild(
              _mkBtn("\uD83D\uDCC1 Show in Folder", () => window.YOY.showItemInFolder(qi.filePath)),
            );
          _bar.appendChild(
            _mkBtn("\u{1F517} Link", async () => {
              try {
                const r = await window.YOY?.getFileLink?.(qi.filePath);
                if (r && r.success && r.url) {
                  await navigator.clipboard.writeText(r.url);
                  if (typeof showToast === "function") showToast("Link copied", "success");
                } else if (typeof showToast === "function") {
                  showToast("No link: " + ((r && r.error) || "unknown"), "warning");
                }
              } catch (err) {
                if (typeof showToast === "function") showToast("Link failed: " + err.message, "warning");
              }
            }),
          );
          if (_bar.children.length > 0) _sb.insertBefore(_bar, img.nextSibling);
        }
      } catch (_) {
        // Cosmetic path, but a throw here used to make the tool image card
        // vanish with zero signal. Warn once per session (W1110-A38 owner).
        if (!_sdWarnedKeys.has("tool-image-inject")) {
          _sdWarnedKeys.add("tool-image-inject");
          console.warn("[YOY stream-done] tool image inject failed:", _ && _.message);
        }
      }
      log("Tool image injected into stream bubble: " + qi.fileName);
    }
    // (array already filtered by _takeQueuedImagesForActiveTopic)
  }
}
function _sdSpeakStreamSegments(_segments, _finalText, data) {
  function _stripTTSMarkdown(t) {
    return (t || "")
      .replace(/!\[.*?\]\(.*?\)/g, "")
      .replace(/\*\*(.*?)\*\*/g, "$1")
      .replace(/\*(.*?)\*/g, "$1")
      .replace(/#+\s/g, "")
      .replace(/\x60{1,3}[^\x60]*\x60{1,3}/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim();
  }
  if (
    _ttsEnabled &&
    !window._suppressTTS &&
    _finalText &&
    (!data.topicId || !window.TopicSidebar || data.topicId === window.TopicSidebar._activeTopicId)
  ) {
    // If progressive TTS was active, flush remaining buffer (partial sentence)
    if (_streamTTSActive && _streamTTSBuffer.trim()) {
      const remaining = _sanitizeTTSText(stripForSpeech(_streamTTSBuffer.trim()), _streamTTSLang);
      if (remaining) _ttsEnqueue(remaining);
      _streamTTSBuffer = "";
    }
    // If progressive TTS already queued segments, DON'T re-queue everything
    // Just enqueue any segments that weren't covered by progressive TTS
    if (!_streamTTSActive) {
      // No progressive TTS ran — use original full-queue approach
      _ttsClearQueue();
      _segments.forEach((seg) => {
        const plain = _stripTTSMarkdown(seg);
        if (!plain) return;
        // Sanitize foreign chars before enqueueing
        const sanitized = _sanitizeTTSText(plain, _streamTTSLang || "en");
        if (!sanitized) return;
        const chunks = typeof _splitForSpeech === "function" ? _splitForSpeech(sanitized) : [sanitized];
        chunks.forEach((chunk) => {
          if (chunk.trim()) _ttsEnqueue(chunk.trim());
        });
      });
    }
    // Guard: track first segment so addMessage dedup skips the duplicate TTS call
    _lastSpokenText = _finalText.trim().substring(0, 200);
    _lastSpokenAt = Date.now();
    if (typeof _ttsDequeueNext === "function") _ttsDequeueNext();
  }
}
// [T2-CC 2026-11-18] single-owner arms for the CC103 stream-done callback (debt
// beat, row 5.5 isdone444). VERBATIM relocations of inline blocks — statement
// order, branches, catch shapes and warn gates unchanged (w1110-a38/w281/
// w1110-silent-catch guards stay green). _liveBubble also promoted to module
// scope: the retry arm and the resolve arm shared one #1905 owner already.
function _liveBubble(el) {
  return el && !el.closest("#typing-indicator") ? el : null;
}
function _sdFinalizeStreamBubble(data) {
  // [launch-backlog #225 2026-12-07] RESILIENT TARGET + RESILIENT TEXT.
  // Live evidence (keyed instance @ 160aa783a): a reply that was ONE fenced ```js block came
  // back as `<div class="message-bubble" data-stream-id="…" style="white-space: pre-wrap;"
  // data-raw-text="```js …">` — NO <pre>, NO <code> anywhere in the bubble.
  // WHY: this guard was `if (_streamBubble && data.fullText)`. Both halves can fail while the
  // DOM bubble is alive and already holds the streamed text:
  //   (a) `_streamBubble` is nulled by index-tail.js:79 / :377 / :606 (topic switch,
  //       abort-for-merge, Stop) — those paths only remove EMPTY bubbles, so a bubble with
  //       text stays in the DOM while its handle is gone;
  //   (b) `fullText` is null/"" at stream-done (the producer's documented "nothing to render"
  //       signal, src/chatroom/stream-done-text.js) while chunks already painted the text —
  //       every OTHER owner in this callback reads `data.fullText || _streamText`.
  // Either way the whole finalise was skipped; `_sdResolveActiveBubble` then stamped only
  // `data-raw-text` and nothing ever rendered the markdown (RED: r225-fenced-code-finalize).
  // FIX: resolve the target by the stream's stable `data-stream-id` when the handle is gone,
  // and use the same text fallback as the rest of the callback. Both are read-only lookups on
  // state the stream already owns — no new writers, no ordering change on the happy path.
  const _sdFinalText = data.fullText || (typeof _streamText === "string" ? _streamText : "") || "";
  let _sdFinalizeBubble = _streamBubble || null;
  if (!_sdFinalizeBubble && data.streamId) {
    // Resolve by the stream's STABLE handle. `_sdResolveActiveBubble` owns typing-indicator
    // rejection for its own result; this lookup is scoped to `.message-bubble` inside
    // `#messages`, which the indicator never carries (it is `#typing-indicator`), so no
    // extra guard is needed here and no new cross-function dependency is introduced.
    // The selector is a CONSTANT and the id is compared as an attribute value — it is
    // never interpolated into the selector — so no payload shape can make this throw.
    // That is why there is no try/catch: an unreachable catch would only inflate the
    // silent-catch census (w1110-a38 pins the counts).
    const _sdWantId = String(data.streamId);
    for (const _cand of document.querySelectorAll("#messages .message-bubble[data-stream-id]")) {
      if (_cand.getAttribute("data-stream-id") === _sdWantId) {
        _sdFinalizeBubble = _cand;
        break;
      }
    }
  }
  if (_sdFinalizeBubble && _sdFinalText) {
    // [2026-11-22 12:07 row 77 ROOT CAUSE] _sdExtractMediaItems returns {cleanText, streamImages}, but this call
    // passed that OBJECT as _sdRenderStreamBody's first parameter (and nothing as the second). marked.parse() then
    // threw "input parameter is of type object", the catch fell back to the plain-text branch, and every table, list
    // and code block in the reply rendered as raw text joined by <br>. Destructure before calling — the coercion added
    // inside _sdRenderStreamBody is a second line of defence, not the fix.
    const _media = _sdExtractMediaItems(_sdFinalText);
    const _body = _sdRenderStreamBody(_media.cleanText, _media.streamImages);
    _sdFinalizeBubble.innerHTML = _body.mediaHtml + _body.formatted;
    // [launch-backlog #225] BYTE-EXACT fenced code. marked's contract appends one "\n" to
    // every fenced block's content, so `code.textContent` was `…}\n` for a source block
    // that ended in `}`. Remove exactly that one newline from each <pre><code>'s last text
    // node. Pure DOM text fix, kept INSIDE this owner on purpose (no new cross-function
    // dependency): the markdown source, `data-raw-text` and the fallback branch are
    // untouched, and a code element whose last child is not a text node is left alone.
    for (const _code of _sdFinalizeBubble.querySelectorAll("pre > code")) {
      const _last = _code.lastChild;
      if (_last && _last.nodeType === 3 && _last.nodeValue && _last.nodeValue.endsWith("\n")) {
        _last.nodeValue = _last.nodeValue.slice(0, -1);
      }
    }
    // STABILITY: Re-apply user's chosen font size after innerHTML replacement
    // innerHTML = destroys any inline styles, CSS default (14px) takes over
    const _userFontSize = localStorage.getItem("YOY-font-size") || "16px";
    _sdFinalizeBubble.style.fontSize = _userFontSize;
    // Wire right-click context menu on completed stream bubble (capture refs before null-out)
    const _sb = _sdFinalizeBubble,
      _ft = _sdFinalText;
    _sb.dataset.rawText = _ft;
    _sb.dataset.role = "assistant";
    _sb.dir = "auto"; // [2026-11-22 a5] RTL: Arabic-first bubble flows right-to-left without flipping the whole UI
    _sb.oncontextmenu = (ev) => _showDeskCtxMenu(ev, _sb, _ft, "assistant");
    // ── Inject queued tool images (tool-file-ready arrived before stream-done) ──
    _sdInjectStreamToolImages(_sb);
    // [2026-11-24 row assistant-stream-bubble-never-finalizes] Release the TRANSIENT
    // in-progress handle. chunk.js stamps `div.id = "stream-msg-" + streamId` while the
    // stream is live and the chunk-reuse path queries it by name; nothing ever cleared it,
    // so every completed turn left a permanent `[id^=stream-msg]` node in #messages and the
    // UI looked permanently mid-stream (live RED on :9260 — 3 stale nodes, oldest 13:34).
    // Only the id goes: `data-stream-id` on .message-bubble is the stable handle resolved by
    // _sdResolveActiveBubble, and it must survive topic switches and dedup.
    // _streamBubble is the INNER .message-bubble (chunk.js:161); the transient id lives on
    // the OUTER div.message.assistant (chunk.js:148), so walk to the node that owns it.
    const _sdMsgNode = _sb.closest ? _sb.closest(".message.assistant") : null;
    if (_sdMsgNode && _sdMsgNode.id && _sdMsgNode.id.indexOf("stream-msg-") === 0) {
      _sdMsgNode.removeAttribute("id");
    }
  }
}
function _sdResolveActiveBubble(_finalText, data) {
  // [2026-11-22 12:35 row 80] Resolve by STREAM ID first. The positional selector below returns whatever assistant
  // bubble happens to be last in the list, and in the live app that is frequently the typing indicator — the renderer
  // logs "selector matched TYPING INDICATOR bubble — guarded" and the finalise then has no bubble to write into, so
  // the user keeps a raw-text streaming bubble that never becomes rendered markdown. The stream owns a stable id
  // (`data-stream-id`), so ask for that bubble by name and only fall back to position when it is absent.
  const _byStreamId =
    (data && data.streamId && document.querySelector('#messages .message-bubble[data-stream-id="' + data.streamId + '"]')) ||
    document.querySelector('#messages [data-stream-id="' + ((data && data.streamId) || "") + '"]');
  const _activeBubbleRaw = _byStreamId || document.querySelector("#messages .message.assistant:last-child .message-bubble");
  const _activeBubble = _liveBubble(_activeBubbleRaw);
  if (!_activeBubbleRaw && _finalText) {
    // [2026-11-30 port of win c3c282495] The completed reply used to be DROPPED here. The
    // stream id is already marked seen a few lines up, so the onNewChat broadcast is then
    // deduped away and the silence watchdog is disarmed as "already rendered" — three
    // guards deadlock and a finished turn renders NOWHERE (the "UI looks silent while the
    // turn succeeded" report). Render the final text into a fresh assistant bubble, the
    // same recovery path the stream-silence watchdog uses.
    try {
      const _rescued = (typeof _createAssistantBubble === "function")
        ? _createAssistantBubble(_finalText)
        : null;
      if (typeof hideTypingIndicator === "function") hideTypingIndicator();
      if (_rescued) {
        _rescued.dataset.rawText = _finalText;
        return _liveBubble(_rescued) || _rescued;
      }
      console.warn("[TYPING-DEBUG] stream-done: no bubble and no bubble factory — text not rendered", {
        streamId: data.streamId,
        textLen: _finalText.length,
      });
    } catch (e) {
      console.error("[TYPING-DEBUG] orphan-reply recovery failed:", e && e.message);
    }
  } else if (_activeBubbleRaw && _activeBubbleRaw.closest("#typing-indicator")) {
    console.warn(
      "[TYPING-DEBUG] stream-done: selector matched TYPING INDICATOR bubble — guarded, would have gutted thinking UI",
    );
  }
  if (_activeBubble && _finalText && !_activeBubble.dataset.rawText) {
    _activeBubble.dataset.rawText = _finalText;
  }
  return _activeBubble;
}
// Retry budget: max 1 per send AND 1 per message-text per session (the
// text-level cap stops a network-outage loop re-firing the same message).
// Returns true exactly once per (send, message-text) pair.
function _sdConsumeRetryBudget(_lastMsg) {
  if (!window._yoyAutoRetriedTexts) window._yoyAutoRetriedTexts = new Set();
  const _retryKey = (_lastMsg || "").substring(0, 200);
  const _alreadyAutoRetried = window._yoyAutoRetriedTexts.has(_retryKey);
  if (_alreadyAutoRetried || window._yoyEmptyRetried) return false;
  window._yoyEmptyRetried = true;
  window._yoyAutoRetriedTexts.add(_retryKey);
  if (window._yoyAutoRetriedTexts.size > 50) {
    const _arr = Array.from(window._yoyAutoRetriedTexts);
    window._yoyAutoRetriedTexts = new Set(_arr.slice(-25));
  }
  setTimeout(() => {
    window._yoyEmptyRetried = false;
  }, 10000);
  return true;
}
// Fire the one-shot empty-response retry (input-busy path vs idle re-send path).
function _sdFireEmptyRetry(_lastMsg) {
  if (!_lastMsg) return;
  const _inp = document.getElementById("message-input");
  // Never clobber input the user is typing into — re-send untouched.
  if (_inp && _inp.value.trim()) {
    try {
      window.sendMessage(_lastMsg);
    } catch (_e2) {
      // Retry died AND we return below: without this the user is left
      // staring at an empty bubble with no explanation (silent data loss).
      if (!_sdWarnedKeys.has("empty-retry-input-busy")) {
        _sdWarnedKeys.add("empty-retry-input-busy");
        console.warn("[YOY stream-done] empty-response retry failed (input busy path):", _e2 && _e2.message);
      }
      if (typeof showToast === "function") showToast("Retry failed — please send again", "warning");
    }
    return;
  }
  if (_inp) {
    _inp.value = _lastMsg;
  }
  // Re-send via the same path, skipping the welcome banner
  try {
    sendMessage();
  } catch (_e) {
    log("Empty-retry send failed: " + _e.message);
    if (!_sdWarnedKeys.has("empty-retry-send")) {
      _sdWarnedKeys.add("empty-retry-send");
      console.warn("[YOY stream-done] empty-response retry send failed:", _e && _e.message);
    }
    if (typeof showToast === "function") showToast("Retry failed — please send again", "warning");
  }
}
// Returns true when the handler must return early (retry consumed this event).
function _sdMaybeAutoRetryEmpty(_liveBubbleFn, _finalText, data) {
  if (!_finalText && (!data.error || data.error === "stream")) {
    const _emptyBubble = _liveBubbleFn(document.querySelector("#messages .message.assistant:last-child"));
    // Only auto-retry if this bubble is genuinely empty (no images, no content)
    const _isEmptyDead = _emptyBubble && !_emptyBubble.querySelector("img");
    const _wasJustAborted = !!window._lastAbortWasUserStop;
    // Consume-once: only the first stream-done after a user Stop is protected. Written by
    // abortCurrentMission (index-tail.js); without that writer this guard never fired.
    if (_wasJustAborted) {
      window._lastAbortWasUserStop = false;
      clearTimeout(window._lastAbortWasUserStopTimer);
    }
    if (_isEmptyDead && !_wasJustAborted) {
      log("Empty response detected on cold start — auto-retrying once");
      _emptyBubble.remove();
      if (typeof hideTypingIndicator === "function") hideTypingIndicator();
      const _lastMsg = _lastUserMessageText || ""; // hoisted above first use (W281 TDZ)
      if (_sdConsumeRetryBudget(_lastMsg)) {
        _sdFireEmptyRetry(_lastMsg);
      }
      return true;
    }
  }
  return false;
}
// Interrupted-stream suffix + double-fire guard + responseId dedup (verbatim).
// Returns true when this stream-done is a duplicate and the handler must return.
function _sdSuppressDuplicateDone(data) {
  const _streamWasInterrupted = data.streamStatus === "incomplete" || data.streamComplete === false;
  if (_streamWasInterrupted && typeof data.fullText === "string" && data.fullText.trim()) {
    data.fullText += "\n\n*…response interrupted — ask me to continue.*";
  }
  const _sdKey = data.streamId || (data.fullText || "").substring(0, 80);
  if (_sdKey && _streamDoneSeenIds.has(_sdKey)) {
    log("stream-done: duplicate suppressed (key=" + _sdKey.substring(0, 30) + ")");
    return true;
  }
  if (_sdKey) {
    _streamDoneSeenIds.add(_sdKey);
    setTimeout(() => _streamDoneSeenIds.delete(_sdKey), 8000); // 8s window
  }
  if (data.responseId) {
    _seenResponseIds.add(data.responseId); // permanent — unique per AI turn, no expiry needed
  }
  return false;
}
// API Error detection — flash status bar red on errors, else paint live provider (verbatim).
async function _sdPaintPostDoneStatus(data) {
  const _errorText = (data.fullText || "").substring(0, 100);
  const _isApiError =
    /⚠️.*API key|⚠️.*quota|⚠️.*limit|⚠️.*provider|⚠️.*unavailable|⚠️.*connection failed|No AI provider/i.test(_errorText);
  if (_isApiError) {
    const _errDot = document.getElementById("api-dot");
    const _errText = document.getElementById("api-text");
    if (_errDot) _errDot.className = "api-dot disconnected";
    if (_errText)
      _errText.innerHTML = `<span style="cursor:pointer;color:#ef4444;" onclick="openSettings('api');">⚠️ API Error — Click to fix</span>`;
    // Auto-restore after 10s (user may fix key in settings)
    setTimeout(() => updateApiStatus(), 10000);
  } else if (data.provider && data.model) {
    await _sdPaintLiveProviderStatus(data);
  }
}
// Dedup-key register + queued tool-image flush + finalised-text save (verbatim).
function _sdRegisterDedupAndFlushQueuedImages(data) {
  const _dedupText = data.fullText || _streamText;
  if (_dedupText) {
    const _sk = _dedupText.substring(0, 100) + "||ai";
    _recentMsgDedup.add(_sk);
    setTimeout(() => _recentMsgDedup.delete(_sk), 4000); // 4s window (was 3s) for slow relays
  }
  const _pendingImgs3 = _takeQueuedImagesForActiveTopic();
  if (_pendingImgs3.length > 0 && _streamBubble) {
    for (const qi of _pendingImgs3) {
      _injectToolImage(_streamBubble, qi, "Image");
    }
    // (array already filtered by _takeQueuedImagesForActiveTopic)
    log("Tool images flushed into stream bubble (reset path)");
  }
  const _finalText = data.fullText || _streamText;
  if (_finalText) {
    _lastStreamedText = _finalText;
    _lastStreamedAt = Date.now();
  }
}
function _yoyRegisterStreamDone() {
  if (window.YOY && window.YOY.onStreamDone) {
    window.YOY.onStreamDone(async (data) => {
      if (window.__yoyDebugStream)
        console.warn("[TYPING-DEBUG] stream-done fired", {
          streamId: data.streamId,
          hasFullText: !!data.fullText,
          fullTextLen: (data.fullText || "").length,
          model: data.model,
          topicId: data.topicId,
          error: data.error,
        });
      // ── Interrupted-stream suffix + double-fire guard + responseId dedup ──
      if (_sdSuppressDuplicateDone(data)) return;

      // ── API Error detection — flash status bar red on errors ──────────
      await _sdPaintPostDoneStatus(data);

      // ── TOPIC ISOLATION (backlog :303 / T13-F) ──────────────────────────
      // Mirror the chunk-path guard (index-inline-stream-chunk.js:259-262): when this
      // stream's ORIGIN topic is not the view the user is looking at, do not finalize,
      // rescue, split-render or speak into THIS view — hand the text off to the origin
      // topic's buffer instead. See _sdHandoffForeignTopicDone for the field-origin proof.
      const _sdActiveTopic = (window.TopicSidebar && window.TopicSidebar._activeTopicId) || "home";
      const _sdOriginTopic = data.topicId || null;
      if (_sdOriginTopic && _sdOriginTopic !== _sdActiveTopic) {
        _sdHandoffForeignTopicDone(data, _sdOriginTopic, _sdActiveTopic);
        return;
      }

      // Stream complete - finalize the message with full markdown + IMAGE rendering
      _sdFinalizeStreamBubble(data);
      // stream-done and broadcastToDesktop(new-chat) both fire per AI response: register the
      // dedup key BEFORE reset, flush queued tool images, save finalised text for DOM dedup.
      _sdRegisterDedupAndFlushQueuedImages(data);
      // Save finalised text for DOM dedup in addMessage (catches stream+addMessage race)
      const _finalText = data.fullText || _streamText;
      // Ensure dataset.rawText is always set; _liveBubble() is the one typing-indicator rejector.
      const _activeBubble = _sdResolveActiveBubble(_finalText, data);

      // ── Bubble split: long responses → multiple digestible bubbles ──────────
      // splitIntoBubbles() returns 1 segment for short replies (no-op),
      // or multiple segments split at headings / paragraph breaks for long ones.
      const _segments = splitIntoBubbles(_finalText || "");
      const _doSplit = _segments.length > 1;

      // Cold-start (v1.5.203): AI completed but empty (relay not initialized) —
      // remove the dead bubble and auto-retry ONCE instead of leaving it.
      if (_sdMaybeAutoRetryEmpty(_liveBubble, _finalText, data)) return;
      // No-bubble rescue (2026-08-23): text arrived but no stream bubble ever
      // existed — render it now or the response is lost (dedup may suppress broadcast).
      _sdRescueNoBubble(_activeBubble, _finalText, data);

      _sdRenderSplitBubbles(_doSplit, _activeBubble, _segments, data);
      // P6: Update context bar with real ACO token utilization
      if (data.contextUtilization != null) updateContextFill(data.contextUtilization);

      // ── TTS: speak all segments sequentially via queue ────────────────────
      // addMessage() handles TTS for non-streamed responses; stream-done fires here
      // for all streamed responses — addMessage's TTS is suppressed by _lastSpokenText guard.
      // For split responses: segments are enqueued and played one after the other.
      _sdSpeakStreamSegments(_segments, _finalText, data);

      // ── Remove persistent streaming footer — stream is complete ──
      _sdTeardownStreamState();
      log(
        "Stream complete: " +
          (data.provider || "?") +
          "/" +
          (data.model || "?") +
          " in " +
          (data.latencyMs || "?") +
          "ms",
      );
    });
    log("Registered stream-done listener");
  }
}
