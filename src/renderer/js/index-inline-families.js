// index-inline-families.js — extracted from index-inline-1.js by AME C96 (2026-10-20)
// Z3-BUBBLE + Z1-AUTOLOOP zones (split fidelity vs pinned 681c3437 proven at C96 extraction, git history; content-pinned ZONE_SHA256 since the 2026-11-13 debt purge). Pure top-level declarations — NO IIFE.
// Global lexical bindings resolved by head callbacks at call-time (part loads after index-tail, before index-inline-2).
  const BUBBLE_SPLIT_THRESHOLD = Infinity; // disabled — post-stream split provides no UX benefit
  const BUBBLE_MAX_CHARS = Infinity; // disabled — keep responses as single bubble

  function splitIntoBubbles(text) {
    if (!text || text.length <= BUBBLE_SPLIT_THRESHOLD) return [text];

    const segments = [];

    // Strategy 1: heading-based (## or ### marks a new logical section)
    const headingParts = text.split(/(?=\n#{2,3} )/);
    if (headingParts.length >= 2) {
      let buf = "";
      for (const part of headingParts) {
        if (!part.trim()) continue;
        if (buf && buf.length + part.length > BUBBLE_MAX_CHARS * 1.8) {
          segments.push(buf.trim());
          buf = part;
        } else {
          buf += part;
        }
      }
      if (buf.trim()) segments.push(buf.trim());
      const valid = segments.filter((s) => s.trim().length >= 10);
      if (valid.length >= 2) return valid;
    }

    // Strategy 2: paragraph-break grouping
    // Each \n\n break creates a new bubble segment.
    // Paragraphs are NOT grouped — the split is intentional for readability.
    segments.length = 0;
    const paras = text.split(/\n\n+/);
    for (const para of paras) {
      if (!para.trim()) continue;
      segments.push(para.trim());
    }

    const valid = segments.filter((s) => s.trim().length >= 10);
    return valid.length >= 2 ? valid : [text];
  }

  // ── Create a plain assistant bubble without dedup or auto-TTS ─────────────
  // Used for segments 2..n of a split long response.
  function _createAssistantBubble(text) {
    const messages = window._yoyChatTarget ? window._yoyChatTarget() : document.getElementById("messages");
    const div = document.createElement("div");
    div.className = "message assistant";
    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.dataset.rawText = text;
    try {
      bubble.innerHTML =
        typeof marked !== "undefined" && marked.parse ? marked.parse(text) : text.replace(/\n/g, "<br>");
    } catch (_e) {
      bubble.textContent = text;
    }
    div.appendChild(bubble);
    _applyMsgTime(div, 0);
    messages.appendChild(div);
    messages.scrollTop = messages.scrollHeight;
    // TTS speaker button — both render paths (addMessage + stream-done) carry the 🔊 replay button.
    if (text && text.trim().length > 0 && typeof addTTSButton === "function") {
      try {
        addTTSButton(div, text.trim());
      } catch (_e) {
        console.warn("_createAssistantBubble: TTS button attach failed — bubble stays without replay:", _e?.message || _e);
      }
    }
    return div;
  }

  // ── Attach token badge to a message wrapper (.message.assistant div) ──────
  // Extracted from stream-done inline code so both split and single-bubble paths use it.
  function _attachTokenBadge(msgDiv, usage, latencyMs, model, isSmartRouted, routeComplexity) {
    if (!msgDiv || msgDiv.querySelector(".yoy-token-badge")) return;
    const parts = _usageSpans(
      usage || null,
      {
        model: (model || "").split("/").pop().split(":")[0] || null,
        secs: latencyMs ? Number((latencyMs / 1000).toFixed(1)) : null,
        isSmartRouted,
        routeComplexity,
      },
    );
    if (parts.length > 0) {
      const badge = document.createElement("div");
      badge.className = "yoy-token-badge";
      badge.innerHTML = parts.join("");
      msgDiv.appendChild(badge);
    } else {
      // No sync data — async fallback via getLastUsage() (legacy engine path)
      (async () => {
        try {
          const lu = await window.YOY.getLastUsage?.();
          if (lu && (lu.input || lu.output) && msgDiv.isConnected) {
            const bp = _usageSpans(lu, null);
            if (bp.length > 0) {
              const badge = document.createElement("div");
              badge.className = "yoy-token-badge";
              badge.innerHTML = bp.join("");
              msgDiv.appendChild(badge);
            }
          }
        } catch (_e) {
          console.warn("_attachTokenBadge: getLastUsage unavailable — badge omitted:", _e?.message || _e);
        }
      })();
    }
  }

  // ── Usage-badge span builder — SINGLE OWNER (sync + async fallback share it) ──
  // Cache-aware headline: FRESH tokens (input minus cached) so the badge shows
  // real new work instead of a scary raw total. Raw totals stay in tooltips.
  function _usageSpans(u, o) {
    const p = [];
    if (o?.model) p.push(`<span class="tb-out">${o.model}</span>`);
    // Smart Route indicator — shows which complexity tier was used
    if (o?.isSmartRouted && o?.routeComplexity) {
      const complexityIcon = { simple: "💬", medium: "📋", complex: "🧠" }[o.routeComplexity] || "⚡";
      p.push(
        `<span class="tb-sep"> · </span><span style="color:#2563EB;font-weight:700;" title="Smart Route: ${o.routeComplexity} task">⚡${complexityIcon}</span>`,
      );
    }
    if (o?.secs) p.push(`<span class="tb-sep"> · </span><span class="tb-in">${o.secs}s</span>`);
    const hasCache = u?.cached > 0 && Number.isFinite(u.input) && u.input > 0 && u.cached <= u.input;
    const freshIn = hasCache ? Math.max(0, u.input - u.cached) : u?.input;
    const pct = hasCache ? Math.round((u.cached / u.input) * 100) : null;
    if (freshIn)
      p.push(
        `<span class="tb-sep"> · </span><span class="tb-in"${hasCache ? ` title="Fresh input ${freshIn.toLocaleString()} · cached ${u.cached.toLocaleString()} (${pct}%) · raw input ${u.input.toLocaleString()}. Cache reads are billed at a steep discount by most providers."` : ""}>↑${freshIn.toLocaleString()}</span>`,
      );
    if (u?.output) p.push(`<span class="tb-sep"> · </span><span class="tb-out">↓${u.output.toLocaleString()}</span>`);
    if (u?.total) {
      const freshTotal = hasCache ? freshIn + (u.output || 0) : u.total;
      p.push(
        `<span class="tb-sep"> · </span><span class="tb-total"${hasCache ? ` title="Fresh-processed ${freshTotal.toLocaleString()} (fresh input + output) · raw total incl. cached ${u.total.toLocaleString()}."` : ""}>🪙${freshTotal.toLocaleString()}</span>`,
      );
    }
    if (u?.cached > 0) {
      const cp = u.input;
      const cpct = Number.isFinite(cp) && cp > 0 && u.cached <= cp ? Math.round((u.cached / cp) * 100) : null;
      p.push(
        `<span class="tb-sep"> · </span><span class="tb-cached" title="Cached input: ${u.cached.toLocaleString()} of ${(u.input || 0).toLocaleString()} input tokens served from cache. Cache reuse is billed at a steep discount by most providers — it does not remove tokens from usage.">⚡${cpct === null ? u.cached.toLocaleString() : cpct + "%"} cached</span>`,
      );
    }
    return p;
  }

  let _autoloopCard = null; // DOM reference to the live card
  let _autoloopSessionId = null; // track current session for reset detection

  let _autoloopClock = null;

  function _stopAutoLoopClock() {
    clearInterval(_autoloopClock);
    _autoloopClock = null;
  }

  // Presentation only: elapsed waiting time is NOT evidence of worker progress.
  // Never send heartbeat events or extend a backend deadline from this clock.
  function _syncAutoLoopClock(data) {
    _stopAutoLoopClock();
    const baseMs = Math.max(0, Number(data.elapsedMs) || 0);
    const receivedAt = performance.now();
    const tick = () => {
      const el = _autoloopCard?.querySelector(".autoloop-elapsed");
      if (!el) return;
      const seconds = Math.floor((baseMs + Math.max(0, performance.now() - receivedAt)) / 1000);
      el.textContent = seconds >= 60 ? Math.floor(seconds / 60) + "m " + (seconds % 60) + "s" : seconds + "s";
    };
    tick();
    if (["scanning", "fixing", "verifying"].includes(data.state || "scanning")) {
      _autoloopClock = setInterval(tick, 1000);
    }
  }

  function _renderAutoLoopCard(data) {
    const messages = window._yoyChatTarget ? window._yoyChatTarget() : document.getElementById("messages");
    // Session switch — drop the old card and start fresh.
    const incomingSession = data.sessionId || "default";
    if (_autoloopSessionId && _autoloopSessionId !== incomingSession && _autoloopCard) {
      _autoloopCard.closest(".message")?.remove();
      _autoloopCard = null;
    }
    _autoloopSessionId = incomingSession;
    if (!_autoloopCard) {
      // First event — create the card
      // Remove typing indicator if present
      document.getElementById("typing-indicator")?.remove();
      clearProgressHeartbeat();

      const wrapper = document.createElement("div");
      wrapper.className = "message assistant";
      wrapper.id = "autoloop-msg-" + (data.sessionId || "default");

      const card = document.createElement("div");
      card.className = "autoloop-card";
      card.dataset.state = data.state || "scanning";
      card.dataset.mode = data.mode || "test";
      card.innerHTML = _buildAutoLoopHTML(data);

      wrapper.appendChild(card);
      _applyMsgTime(wrapper, 0);
      messages.appendChild(wrapper);
      _autoloopCard = card;
      messages.scrollTop = messages.scrollHeight;
    } else {
      // Subsequent events — update in-place
      _autoloopCard.dataset.state = data.state || "scanning";
      _autoloopCard.innerHTML = _buildAutoLoopHTML(data);
      messages.scrollTop = messages.scrollHeight;
    }
    _syncAutoLoopClock(data);
  }

  function _buildAutoLoopHTML(data) {
    const mode = (data.mode || "test").replace("auto-", "");
    const state = data.state || "scanning";
    const iteration = data.iteration || 1;
    const maxIterations = data.maxIterations || 10;
    const elapsedMs = data.elapsedMs || 0;
    const budgetMs = data.budgetMs || 900000;
    const tokensUsed = data.tokensUsed || 0;
    const phase = data.phase || "Initializing...";
    const converged = state === "converged";
    const aborted = state === "aborted";
    const errored = state === "error";

    // [::226] findings/changes dual-format normalize — single owner _autoloopTotals (was open-coded x2)
    const { total: findingsTotal, recent: findingsRecent } = _autoloopTotals(data.findings || {});
    const { total: changesTotal, recent: changesRecent } = _autoloopTotals(data.changes || {});
    const { icon: modeIcon, label: modeLabel } = _autoloopModeBadge(mode);
    const progressPct = _autoloopProgress(converged, aborted, iteration, maxIterations, findingsRecent.length === 0);
    const mixedItems = _autoloopItems(findingsRecent, changesRecent);
    const findingsHTML = _autoloopFindingsHTML(mixedItems, findingsTotal, changesTotal);
    const elapsedDisp = _autoloopElapsed(elapsedMs);
    const budgetMin = Math.floor(budgetMs / 60000);
    // Stop button (only shown during active states)
    const isActive = !converged && !aborted && !errored;
    const stopBtn = _autoloopStopBtn(isActive, data.sessionId);
    const footerHTML = _autoloopFooter(
      converged,
      aborted,
      errored,
      data,
      findingsTotal,
      changesTotal,
      iteration,
      maxIterations,
      elapsedDisp,
      budgetMin,
    );
    const phaseLabel = _autoloopPhaseLabel(isActive, phase);

    return _autoloopCardHTML(
      data,
      modeIcon,
      mode,
      modeLabel,
      stopBtn,
      iteration,
      maxIterations,
      elapsedDisp,
      tokensUsed,
      progressPct,
      phaseLabel,
      findingsHTML,
      footerHTML,
    );
  }

  // [::226] lifted from _buildAutoLoopHTML (185L -> thin orchestrator): one owner each, no second
  // copies. Duplicate mechanisms deleted: dual-format normalize x2 -> _autoloopTotals; "[file] text"
  // escaped prefix x2 -> _autoloopItemLabel. Helper bodies are byte-verbatim lifts (r96 house style).
  function _autoloopTotals(d) {
    if (Array.isArray(d)) return { total: d.length, recent: d };
    return { total: d.total || 0, recent: d.recent || [] };
  }

  function _autoloopModeBadge(mode) {
    const modeIcons = { test: "🔍", research: "📚", debug: "🔧", deep_work: "⚡", "deep-work": "⚡" };
    const modeLabels = {
      test: "Auto Test",
      research: "Auto Research",
      debug: "Auto Debug",
      deep_work: "DEEP WORK",
      "deep-work": "DEEP WORK",
    };
    return { icon: modeIcons[mode] || "🔄", label: modeLabels[mode] || "Auto Loop" };
  }

  function _autoloopProgress(converged, aborted, iteration, maxIterations, noRecent) {
    return converged
      ? 100
      : aborted
        ? Math.round((iteration / maxIterations) * 100)
        : Math.min(95, Math.round(((iteration - 1) / maxIterations) * 100 + (noRecent ? 5 : 0)));
  }

  // single owner of the "[file] text" escaped format — was duplicated in findings + changes mappers
  function _autoloopItemLabel(file, text) {
    return (file ? "[" + _escapeHTML(file.split("/").pop()) + "] " : "") + _escapeHTML(text);
  }

  // Build findings + changes list (last 8 items, mixed)
  function _autoloopItems(findingsRecent, changesRecent) {
    return [
      ...findingsRecent.map((f) => ({
        icon:
          f.severity === "P1" || f.severity === "critical"
            ? "🔴"
            : f.severity === "P2" || f.severity === "warning"
              ? "🟡"
              : f.severity === "P3"
                ? "🟢"
                : "ℹ️",
        text: _autoloopItemLabel(f.file, f.text || f.description || String(f)),
      })),
      ...changesRecent.map((c) => ({
        icon: "✏️",
        text: _autoloopItemLabel(c.file, c.description || c.type || "change"),
      })),
    ].slice(-8);
  }

  function _autoloopFindingsHTML(mixedItems, findingsTotal, changesTotal) {
    let findingsHTML = "";
    if (mixedItems.length > 0) {
      findingsHTML = '<div class="autoloop-findings">';
      for (const item of mixedItems) {
        findingsHTML +=
          '<div class="autoloop-finding-item"><span class="autoloop-finding-icon">' +
          item.icon +
          '</span><span class="autoloop-finding-text">' +
          item.text +
          "</span></div>";
      }
      const totalCount = findingsTotal + changesTotal;
      if (totalCount > 8) {
        findingsHTML +=
          '<div class="autoloop-finding-item" style="color:var(--gray);font-style:italic;">...and ' +
          (totalCount - 8) +
          " more</div>";
      }
      findingsHTML += "</div>";
    }
    return findingsHTML;
  }

  // Stats row — elapsed from ms
  function _autoloopElapsed(elapsedMs) {
    const elapsedSec = Math.floor(elapsedMs / 1000);
    const elapsedMin = Math.floor(elapsedSec / 60);
    return elapsedMin > 0 ? elapsedMin + "m " + (elapsedSec % 60) + "s" : elapsedSec + "s";
  }

  function _autoloopStopBtn(isActive, sessionId) {
    const stopBtn = isActive
      ? '<button class="autoloop-stop-btn" onclick="_abortAutoLoop(\'' + (sessionId || "") + "')\">⏹ Stop</button>"
      : "";
    return stopBtn;
  }

  function _autoloopFooter(converged, aborted, errored, data, findingsTotal, changesTotal, iteration, maxIterations, elapsedDisp, budgetMin) {
    // Footer
    let footerHTML = "";
    if (converged) {
      footerHTML =
        '<div class="autoloop-footer"><span class="autoloop-converged-label">✅ Converged — all checks passed</span><span>' +
        findingsTotal +
        " findings · " +
        changesTotal +
        " changes · " +
        elapsedDisp +
        "</span></div>";
    } else if (aborted) {
      footerHTML =
        '<div class="autoloop-footer"><span class="autoloop-aborted-label">⏹ Stopped by user</span><span>' +
        iteration +
        "/" +
        maxIterations +
        " iterations · " +
        changesTotal +
        " changes applied · " +
        elapsedDisp +
        "</span></div>";
    } else if (errored) {
      footerHTML =
        '<div class="autoloop-footer"><span style="color:#ef4444;font-weight:700;">❌ Error</span><span>' +
        _escapeHTML(data.error || "Unknown error") +
        "</span></div>";
    } else {
      footerHTML =
        '<div class="autoloop-footer"><span>' +
        findingsTotal +
        " found · " +
        changesTotal +
        " fixed</span><span>" +
        elapsedDisp +
        " / " +
        budgetMin +
        "min budget</span></div>";
    }
    return footerHTML;
  }

  // Phase label with dots (active animation)
  function _autoloopPhaseLabel(isActive, phase) {
    const phaseLabel = isActive
      ? '<div class="autoloop-phase"><div class="autoloop-phase-dots"><span></span><span></span><span></span></div><span>' +
        _escapeHTML(phase) +
        "</span></div>"
      : "";
    return phaseLabel;
  }

  function _autoloopCardHTML(
    data,
    modeIcon,
    mode,
    modeLabel,
    stopBtn,
    iteration,
    maxIterations,
    elapsedDisp,
    tokensUsed,
    progressPct,
    phaseLabel,
    findingsHTML,
    footerHTML,
  ) {
    return (
      "" +
      '<div class="autoloop-header">' +
      '<span class="autoloop-icon">' +
      modeIcon +
      "</span>" +
      '<span class="autoloop-title">' +
      _escapeHTML(data.label || modeLabel) +
      "</span>" +
      '<span class="autoloop-mode-badge ' +
      mode +
      '">' +
      modeLabel +
      "</span>" +
      stopBtn +
      "</div>" +
      '<div class="autoloop-body">' +
      '<div class="autoloop-stats">' +
      '<span class="autoloop-stat">🔄 <span class="autoloop-stat-val">' +
      iteration +
      "/" +
      maxIterations +
      "</span></span>" +
      '<span class="autoloop-stat">⏱️ <span class="autoloop-stat-val autoloop-elapsed" title="Elapsed time only; not proof of task progress">' +
      elapsedDisp +
      "</span></span>" +
      (tokensUsed > 0
        ? '<span class="autoloop-stat">🪙 <span class="autoloop-stat-val">' +
          tokensUsed.toLocaleString() +
          "</span></span>"
        : "") +
      "</div>" +
      '<div class="autoloop-progress-wrap"><div class="autoloop-progress-bar" style="width:' +
      progressPct +
      '%"></div></div>' +
      phaseLabel +
      findingsHTML +
      "</div>" +
      footerHTML
    );
  }
  function _escapeHTML(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }
  function _escapeAttr(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;")
      .replace(/</g, "&lt;");
  }

  let _autoloopAborting = false; // prevent double-abort race condition
  function _abortAutoLoop(sessionId) {
    if (_autoloopAborting) return; // double-abort race guard (single owner)
    _autoloopAborting = true;
    // autoloopAbort always ships (ipc-events.js:257 (L257 split 2026-11-20), spread unconditionally at the
    // preload seam) — a same-build miss is impossible; dead branch deleted. RENDER-03 attr-escape: owner _escapeAttr.
    window.YOY.autoloopAbort(sessionId || null);
    if (_autoloopCard) {
      _autoloopCard.dataset.state = "aborted";
      // Disable stop button immediately
      _autoloopCard.querySelectorAll(".autoloop-stop-btn").forEach((b) => {
        b.disabled = true;
        b.textContent = "⏹ Stopping...";
      });
      // The relay will send a final progress event with state=aborted
      // which will update the card properly
    }
    showToast("AutoLoop stopping...", "info");
    setTimeout(() => {
      _autoloopAborting = false;
    }, 3000);
  }

  function _resetAutoLoopCard() {
    _stopAutoLoopClock();
    _autoloopCard = null;
  }
