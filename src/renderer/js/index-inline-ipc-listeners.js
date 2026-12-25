// ── YOY IPC listener registrations — lifted from index-inline-1.js (AME u243 seam-1, 2026-11-02) ──
// Contract: this zone was registered inline at the tail of index-inline-1.js's
// DOMContentLoaded callback. Registration timing is preserved exactly: the head
// calls _yoyRegisterIpcListeners() at the original call-site position (R99
// wrapper+stub pattern). Cross-file bindings (log, _queuedToolImages,
// addRichCard, showToast, updateApiStatus) resolve through the shared global
// lexical scope under index.html script-order loading — same contract as
// index-inline-stream-done.js (R99) and index-inline-families/footer (R96/R97).
function _yoyRegisterIpcListeners() {
  // ── [AME W1109 silent-catch sweep] Bounded warn-once for this zone's catch sites ──
  // 6 個站點原本只經 log()（= console.log，devtools 普通級別、易被雜訊淹沒）或完全靜音。
  // handler 對每個 IPC 事件都可能 throw，直接 warn 會 flood，所以用 bounded warn-once
  // （上限 12 個 key）。回傳字串而唔直接印，係刻意嘅：console.warn 喺 catch 站點本身呼叫，
  // devtools 嘅 stack 就直接指去出事嗰個 handler，而唔係指去呢個 helper。
  const _ipcWarnSeen = new Set();
  function _ipcWarnOnce(where, err) {
    const key = String(where || "ipc");
    if (_ipcWarnSeen.has(key) || _ipcWarnSeen.size >= 12) return "";
    _ipcWarnSeen.add(key);
    const code = (err && (err.code || err.name)) || "Error";
    const detail = (err && err.message) || String(err);
    const frame = err && err.stack ? String(err.stack).split("\n")[1] : "";
    return "[YOY UI] " + key + " failed: " + code + ": " + detail + (frame ? " |" + frame.trim() : "");
  }

  // ── Tool file delivery — queue images, inject on stream-done ───────────────
  // FIX: tool-file-ready fires BEFORE stream-done (bubble doesn't exist yet).
  // Solution: queue here, inject into finalized bubble when stream-done fires.
  if (window.YOY && window.YOY.onToolFileReady) {
    window.YOY.onToolFileReady((data) => {
      try {
        const { fileName, isImage, dataUri, filePath, size } = data;
        // Use dataUri when available; fall back to file:// path for images > 2MB
        const imgSrc = dataUri || (isImage && filePath ? "file://" + filePath : null);
        if (isImage && imgSrc) {
          _queuedToolImages.push({
            dataUri: imgSrc,
            fileName,
            filePath: filePath || null,
            topicId: data.topicId || (window.TopicSidebar && window.TopicSidebar._activeTopicId) || "home",
          });
          const note = dataUri ? "" : " (filePath fallback — large image)";
          log("Tool image queued: " + fileName + " (" + (size ? Math.round(size / 1024) + "KB" : "?") + ")" + note);
        } else if (!isImage && filePath) {
          // [Universal File Card — Phase 1, Sep 2026]
          // Non-image tool files with NO rich card (ext outside relay's
          // _richDocExts, or extractor returned null) previously vanished:
          // tool-file-ready fired but this handler ignored them, and
          // rich-card-ready never came. Render a universal chip card with
          // Open / Show in Folder after a short delay; if a full rich card
          // for the same path lands first (docx/pdf/etc.), DOM check
          // suppresses this duplicate.
          setTimeout(() => {
            try {
              const _dupe = document.querySelector('.rich-card[data-file-path="' + CSS.escape(filePath) + '"]');
              if (_dupe) return; // full rich card already rendered
              if (typeof addRichCard === "function") {
                addRichCard({
                  fileName,
                  filePath,
                  ext: (fileName.match(/\.[a-z0-9]+$/i) || [""])[0],
                  size: size || 0,
                  text: "",
                  html: "",
                  title: fileName,
                });
                log("Universal file chip rendered: " + fileName);
              }
            } catch (e) {
              // [debt beat 2026-11-14] W1109 漏網：呢個 inner catch 原本 /* non-fatal */
              // 全靜音。universal chip 渲染失敗時零軌跡（用家以為檔案冇產出）。
              // 駁入同一個 bounded warn-once owner，極性不變（唔渲染，唔重試）。
              const _w = _ipcWarnOnce("universal-chip-render", e);
              if (_w) console.warn(_w);
            }
          }, 800);
        }
      } catch (e) {
        const _w = _ipcWarnOnce("tool-file-ready", e);
        if (_w) console.warn(_w);
      }
    });
    log("Registered tool-file-ready listener");
  }

  // Rich card listener — renders document/spreadsheet/text files inline in chatroom
  if (window.YOY && window.YOY.onRichCardReady) {
    window.YOY.onRichCardReady((data) => {
      try {
        // [2026-12-24] kind-carrying cards (browser-live / browser-login-ask /
        // interactive) carry NO html/text/filePath. The old gate dropped them
        // silently, which is why the backend-browser live card never reached
        // the chatroom (Boss: "website never opens inside the chatroom").
        if (data && (data.kind || data.html || data.text || data.filePath)) {
          addRichCard(data);
          log("Rich card rendered: " + (data.fileName || data.kind || ""));
        }
      } catch (e) {
        const _w = _ipcWarnOnce("rich-card-ready", e);
        if (_w) console.warn(_w);
      }
    });
    log("Registered rich-card-ready listener");
  }

  // ── Loop Engine: RefineLoop stream replacement + status ──────────────
  // When RefineLoop improves a response, replace the streamed content
  // with the refined version silently.
  if (window.YOY && window.YOY.onStreamReplace) {
    window.YOY.onStreamReplace((data) => {
      try {
        if (data && data.content) {
          // Find the last assistant message bubble and replace its content
          const messages = document.getElementById("messages");
          if (!messages) return;
          const assistantBubbles = messages.querySelectorAll(".message.assistant");
          if (assistantBubbles.length > 0) {
            const lastBubble = assistantBubbles[assistantBubbles.length - 1];
            // Update the bubble content with the refined response
            const contentEl = lastBubble.querySelector(".message-content, .bubble-content, .text");
            if (contentEl) {
              contentEl.innerHTML = window.YOY.renderMarkdown
                ? window.YOY.renderMarkdown(data.content)
                : data.content.replace(/\n/g, "<br>");
            }
            // Add a subtle "refined" indicator
            const refinedBadge = document.createElement("span");
            refinedBadge.style.cssText = "font-size:10px;color:#888;margin-top:4px;display:block;";
            refinedBadge.textContent = data.passes > 1 ? "Refined (" + data.passes + " passes)" : "Refined";
            lastBubble.appendChild(refinedBadge);
          }
          log("Stream replaced with refined content (passes=" + data.passes + ", score=" + (data.score || "n/a") + ")");
        }
      } catch (e) {
        const _w = _ipcWarnOnce("stream-replace", e);
        if (_w) console.warn(_w);
      }
    });
    log("Registered stream-replace listener");
  }

  // RefineLoop status updates (optional: show "refining..." indicator)
  if (window.YOY && window.YOY.onRefineStatus) {
    window.YOY.onRefineStatus((data) => {
      try {
        if (data && data.status === "refining") {
          log("RefineLoop: pass " + data.pass + " - " + (data.issues || []).length + " issues found");
        }
      } catch (e) {
        const _w = _ipcWarnOnce("refine-status", e);
        if (_w) console.warn(_w);
      }
    });
    log("Registered refine-status listener");
  }

  // ── AI Engine Event listener — shows errors/failover in chatroom ──────────
  // Enhanced: Rich failover notifications with chain visibility
  let _failoverChain = []; // tracks current message's failover chain
  let _failoverResetTimer = null;

  // ── [debt beat 2026-11-18] CC79→拆臂：ai-engine-event 兩臂 lifted verbatim ──
  // 到 zone-local 單一 owner（_aiOnFailover / _resolvePrimaryProvider /
  // _aiOnProviderInfo），handler 變 thin dispatch；行為、閉包、fail-safe 極性
  // 零改變（sonarjs cognitive-complexity 79 vs 30 limit）。
  // r144 G1 用 reverseCxSplit() 將本 delta 反向剝走先對 pin（W1109 同款工序）。
  // [row 258 A6/FAILOVER-TOAST-LEAKS-INTERNAL-SENTINEL] The failover engine can
  // report a DESTINATION that is not a provider at all: "error" / "none" /
  // "all-failed" / "null" are internal sentinels meaning "there is no next
  // provider". Rendering them as if they were a provider name names a
  // destination that does not exist and tells the user nothing actionable
  // (observed verbatim: "mock-model unavailable - switching to error").
  // ONE gate for every arm below: sentinel => terminal, actionable copy.
  const _FAILOVER_SENTINEL_TARGETS = ["error", "none", "null", "undefined", "unknown", "all-failed", "false", "0"];
  function _isTerminalFailoverTarget(v) {
    if (v === null || v === undefined) return true;
    if (typeof v !== "string") return true; // objects/arrays are not labels
    const t = v.trim().toLowerCase();
    if (!t) return true;
    return _FAILOVER_SENTINEL_TARGETS.indexOf(t) !== -1;
  }

  // [row 252] Failover banner target label MUST name a real provider/model.
  // The emit side can hand the renderer a non-label value (a stringified
  // Error arriving as "error", "undefined", "[object Object]"). Rendering it
  // verbatim produced the nonsensical banner "\u26a1 Switched to error".
  // Anything that is not a plausible provider/model label is "unresolved".
  function _failoverTargetLabel(data) {
    const raw = data && data.to;
    if (raw === "all-failed") return "all-failed";
    const s = typeof raw === "string" ? raw.trim() : "";
    if (!s) return "";
    if (/^(error|err|undefined|null|true|false|object|\[object object\])$/i.test(s)) return "";
    return s;
  }

  function _aiOnFailover(data, _dot, _text) {
    const _toLabel = _failoverTargetLabel(data);
    // Track chain
    _failoverChain.push({ from: data.from, to: _toLabel, time: Date.now() });
    if (_failoverResetTimer) clearTimeout(_failoverResetTimer);
    _failoverResetTimer = setTimeout(() => {
      _failoverChain = [];
    }, 30000);

    // Rich toast: show failover with chain depth
    const chainDepth = _failoverChain.length;
    let toastMsg, toastType;

    if (_isTerminalFailoverTarget(data.to)) { _toLabel = ""; } // row 258 sentinel guard + row 252 non-label garbage
    if (!_toLabel) {
      // ALL providers failed
      toastMsg = `❌ All AI providers failed. ${data.from || "Primary"} was the last attempt. Check Settings → API to add or fix keys.`;
      toastType = "failover-all-failed";
      if (_dot) _dot.className = "api-dot all-failed";
      if (_text)
        _text.innerHTML = `<span style="cursor:pointer;color:#ef4444;" onclick="openSettings('api');">⚠️ All providers failed</span>`;
    } else if (chainDepth > 1) {
      // Multi-hop failover (2nd+ fallback)
      toastMsg = `⚡ ${_escapeHTML(String(data.from || "Primary"))} also failed — trying ${_escapeHTML(_toLabel)} (fallback #${chainDepth})`;
      toastType = "failover";
      if (_dot) _dot.className = "api-dot fallback";
      if (_text)
        _text.innerHTML = `<span style="cursor:pointer;color:#f59e0b;" onclick="openSettings('api');">⚡ On fallback: ${_escapeHTML(_toLabel)}</span>`;
    } else {
      // First failover
      toastMsg = `⚡ ${data.from || "Primary AI"} unavailable — switching to ${_toLabel || "an alternative"}`;
      toastType = "failover";
      if (_dot) _dot.className = "api-dot fallback";
      if (_text)
        _text.innerHTML = `<span style="cursor:pointer;color:#f59e0b;" onclick="openSettings('api');">⚡ Switched to ${_escapeHTML(_toLabel)}</span>`;
    }

    showToast(toastMsg, toastType);

    // After 5s, let updateApiStatus restore the correct state
    setTimeout(() => updateApiStatus(), 5000);
  }

  async function _resolvePrimaryProvider() {
    let _primProv = null;
    try {
      const _cfg = window.YOY ? await window.YOY.loadConfig?.() : null;
      const _routing =
        _cfg?.routing ||
        (function () {
          try {
            return JSON.parse(localStorage.getItem("YOY-routing") || "{}") || {};
          } catch (e) {
            // [debt beat 2026-11-14] W1109 漏網：routing cache JSON.parse 失敗原本
            // 全靜音。駁入 bounded warn-once owner，極性不變（照舊 return {}）。
            const _w = _ipcWarnOnce("routing-cache-parse", e);
            if (_w) console.warn(_w);
            return {};
          }
        })();
      const _kArr = Array.isArray(_cfg?.apiKeys) ? _cfg.apiKeys : apiKeys;
      const _pList = _routing?.priorityList || [];
      // Fall back to key order if no priorityList — key[0] is the user's #1 preference
      const _ordered = _pList.length ? _pList : _kArr.map((_, i) => `${_kArr[i]?.provider || ""}:${i}`);
      // [2026-12-07 Grace] Digits are not an index until the LIST's format says so (global vs provider
      // ordinal). The shared resolver decides once for the whole list; the old digits-only loop picked
      // the wrong key whenever a provider's keys did not start at index 0.
      const _PLr = globalThis.YoyPriorityList;
      if (_PLr && typeof _PLr.resolveList === "function") {
        const _firstHit = _PLr.resolveList(_ordered, _kArr)[0];
        if (_firstHit && _firstHit.key && _firstHit.key.key) _primProv = _firstHit.key.provider || null;
      } else {
        for (const _entry of _ordered) {
          const _parts = String(_entry).split(":");
          const _idx = parseInt(_parts[_parts.length - 1], 10);
          if (!isNaN(_idx) && _kArr[_idx] && _kArr[_idx].key) {
            _primProv = _kArr[_idx].provider || null;
            break;
          }
        }
      }
    } catch (e) {
      // [AME W1109] 原本完全靜音：config 讀取失敗 → _primProv = null → 明明跑緊
      // fallback provider，badge 卻顯示「乾淨狀態」冇 fallback 提示（唔誠實且無法
      // 診斷）。保留原本 fail-safe 極性（當 primary 不明），只加可觀測軌跡。
      const _w = _ipcWarnOnce("primary-provider-resolve", e);
      if (_w) console.warn(_w);
      _primProv = null;
    }
    return _primProv;
  }

  async function _aiOnProviderInfo(data, _dot, _text) {
    // TRACK ACTUAL MODEL for fallback detection
    if (typeof _lastActualProvider !== "undefined") {
      _lastActualProvider = data.provider;
    }
    if (typeof _lastActualModel !== "undefined") {
      _lastActualModel = data.model;
    }
    // Successful response — show actual model used
    const _liveLabel = _formatModelLabel ? _formatModelLabel(data.model) : data.model;
    // Badge 極性:primary 一律由單一同步 config 讀取判定 — 非同步全域 apiKeys
    // (race)永遠唔會拉動 badge 極性。
    const _primProv = await _resolvePrimaryProvider();
    const _curProv = String(data.provider || "").toLowerCase();
    const _isPrimary = !!(_primProv && _curProv === String(_primProv).toLowerCase());
    if (_isPrimary) {
      // We are on the user's #1 preferred provider — NEVER show a fallback badge.
      // Clear any stale failover chain so the badge can't linger.
      _failoverChain = [];
      if (_failoverResetTimer) {
        clearTimeout(_failoverResetTimer);
        _failoverResetTimer = null;
      }
      if (_dot) _dot.className = "api-dot connected";
      if (_text)
        _text.innerHTML = `<span style="cursor:pointer;" onclick="openSettings('api');">${_escapeHTML(_liveLabel)}</span>`;
    } else if (_primProv) {
      // On a NON-primary provider — real fallback. Show badge with chain detail.
      if (_dot) _dot.className = "api-dot fallback";
      if (_text)
        _text.innerHTML = `<span style="cursor:pointer;color:#f59e0b;" onclick="openSettings('api');" title="Failover chain: ${_escapeHTML(_failoverChain.map((c) => _escapeHTML(c.from) + "→" + _escapeHTML(c.to)).join(", "))}">⚡ ${_liveLabel} (fallback)</span>`;
    } else {
      // Could not resolve primary — show clean state, no badge.
      if (_dot) _dot.className = "api-dot connected";
      if (_text)
        _text.innerHTML = `<span style="cursor:pointer;" onclick="openSettings('api');">${_escapeHTML(_liveLabel)}</span>`;
    }
  }

  if (window.YOY && window.YOY.onAiEngineEvent) {
    window.YOY.onAiEngineEvent(async (data) => {
      try {
        const _dot = document.getElementById("api-dot");
        const _text = document.getElementById("api-text");

        if (data?.event === "failover") {
          _aiOnFailover(data, _dot, _text);
        } else if (data?.event === "provider-info" && data.provider && data.model) {
          await _aiOnProviderInfo(data, _dot, _text);
        }
      } catch (e) {
        const _w = _ipcWarnOnce("ai-engine-event", e);
        if (_w) console.warn(_w);
      }
    });
    log("Registered ai-engine-event listener (enhanced failover)");
  }
}
