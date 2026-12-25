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
