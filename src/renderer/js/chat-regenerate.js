// chat-regenerate.js — Regenerate affordance (row 83, Charles 2026-11-22).
//
// BEFORE this file the app had NO way to ask for a different answer: the chat
// DOM carried zero regenerate controls (source grep + live DOM sweep
// 2026-11-22 — regenerateLike = 0) and the only escape hatch was a slash
// command. This module adds a hover/focus on-message action (⟳, in the
// action row next to the message, TTS-button pattern) that:
//
//   1. re-sends the SAME preceding user message (bubble.dataset.rawText),
//   2. marks the old answer .superseded (dimmed, never deleted — history is
//      only ever flagged, not rewritten),
//   3. does NOT append a duplicate user bubble — it arms the existing
//      `_skipNextUserBubble` flag (index-inline-1.js, the same mechanism
//      merged/buffered sends use) before calling sendMessage(),
//   4. needs zero token-badge work: the new answer renders through the
//      normal stream-done path, whose _attachTokenBadge already self-dedups
//      (`if (msgDiv.querySelector(".yoy-token-badge")) return`) so the new
//      turn gets exactly ONE badge.
//
// ARCHITECTURE — why a MutationObserver in a brand-new file:
//   the addMessage zone in index-tail-message.js is byte-pinned by
//   r102-index-tail-message-split.test.js (sha256 snapshot) and MUST NOT be
//   touched. Observing #messages childList gives the same attach moment
//   without editing any pinned code. Pure core (findPrecedingUserMessage /
//   markSuperseded / shouldOffer) is exported for w83-regenerate.test.js.
//
// Load order: AFTER index-tail-message.js (needs the .message/.message-bubble
// DOM shape). All cross-file calls (sendMessage, _skipNextUserBubble) are
// call-time, never load-time.

// ── pure core (testable, no DOM writes) ─────────────────────────────────────

// Walk back from an assistant message wrapper to the nearest user bubble.
// Returns the .message-bubble element (which carries dataset.rawText) or null.
function findPrecedingUserMessage(msgDiv) {
  if (!msgDiv || !msgDiv.parentNode) return null;
  const sibs = msgDiv.parentNode.children || [];
  const idx = Array.prototype.indexOf.call(sibs, msgDiv);
  for (let i = idx - 1; i >= 0; i--) {
    const cls = String(sibs[i].className || "");
    if (cls.indexOf("message") !== -1 && cls.indexOf("user") !== -1) {
      return sibs[i].querySelector(".message-bubble") || sibs[i];
    }
  }
  return null;
}

// Flag the old answer as superseded. Idempotent, never deletes (history is
// rewritten by nobody). Also hides its own regen affordance so a superseded
// answer cannot be regenerated again.
function markSuperseded(msgDiv) {
  if (!msgDiv) return;
  if (msgDiv.classList) msgDiv.classList.add("superseded");
  const row = msgDiv.querySelector ? msgDiv.querySelector(".regen-row") : null;
  if (row && row.style) row.style.display = "none";
}

// Offer regenerate only when: no stream is in flight (typing indicator
// absent) AND the last assistant message has a preceding user message.
function shouldOffer(root) {
  if (typeof document !== "undefined" && document.getElementById) {
    if (document.getElementById("typing-indicator")) return false; // in flight
  }
  const container =
    root || (typeof document !== "undefined" && document.getElementById ? document.getElementById("messages") : null);
  if (!container || !container.children) return false;
  const kids = container.children;
  for (let i = kids.length - 1; i >= 0; i--) {
    const cls = String(kids[i].className || "");
    if (cls.indexOf("message") !== -1 && cls.indexOf("assistant") !== -1) {
      return !!findPrecedingUserMessage(kids[i]);
    }
  }
  return false;
}

// ── the action ──────────────────────────────────────────────────────────────

function _regenerate(msgDiv) {
  if (typeof document === "undefined" || !document.getElementById) return;
  if (document.getElementById("typing-indicator")) return; // stream in flight

  const userBubble = findPrecedingUserMessage(msgDiv);
  if (!userBubble) return;

  const raw =
    userBubble.dataset && userBubble.dataset.rawText ? userBubble.dataset.rawText : userBubble.textContent || "";
  if (!raw || !raw.trim()) return;

  markSuperseded(msgDiv);

  const input = document.getElementById("message-input");
  if (!input || typeof sendMessage !== "function") return;

  // Re-send the SAME text but skip the user bubble render — the flag is the
  // exact mechanism index-tail.js merged sends use (_queueUserBubble checks
  // it, then resets it, so the arm is one-shot by construction).
  try {
    if (typeof _skipNextUserBubble !== "undefined") _skipNextUserBubble = true;
  } catch (_e) {
    // lexical binding unavailable — bubble may duplicate; never break the click.
    // Bounded diagnostic instead of a silent swallow: if this ever fires, the duplicate bubble is traceable.
    if (typeof console !== "undefined" && console.debug) {
      console.debug("[chat-regenerate] skip-flag unavailable; user bubble may duplicate");
    }
  }
  input.value = raw;
  sendMessage();
}

// ── affordance attach (TTS-button pattern: own row below the bubble) ───────

function attachRegenerateButton(msgDiv) {
  if (!msgDiv || msgDiv.nodeType !== 1) return;
  const cls = String(msgDiv.className || "");
  if (cls.indexOf("message") === -1 || cls.indexOf("assistant") === -1) return;
  if (cls.indexOf("superseded") !== -1) return;
  if (msgDiv.querySelector(".regen-btn")) return; // one per message

  const bubble = msgDiv.querySelector(".message-bubble") || msgDiv;
  if (!bubble.parentNode) return;

  const btn = document.createElement("button");
  btn.className = "regen-btn";
  btn.type = "button";
  btn.title = "Regenerate";
  btn.setAttribute("aria-label", "Regenerate this answer");
  btn.textContent = "⟳";
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    _regenerate(msgDiv);
  });

  const row = document.createElement("div");
  row.className = "regen-row";
  row.appendChild(btn);
  bubble.parentNode.insertBefore(row, bubble.nextSibling);
}

// ── styles (injected once; hover/focus reveals the affordance) ─────────────

function _injectStyles() {
  if (typeof document === "undefined" || !document.getElementById) return;
  if (document.getElementById("regen-styles")) return;
  const style = document.createElement("style");
  style.id = "regen-styles";
  style.textContent = [
    ".regen-row{display:flex;justify-content:flex-start;margin-top:2px;opacity:0;transition:opacity .15s ease}",
    ".message.assistant:hover .regen-row,.message.assistant:focus-within .regen-row{opacity:1}",
    ".regen-btn{background:none;border:none;cursor:pointer;font-size:14px;line-height:1;padding:4px 6px;opacity:.6;color:inherit}",
    ".regen-btn:hover,.regen-btn:focus-visible{opacity:1}",
    ".message.superseded .message-bubble{opacity:.45}",
  ].join("\n");
  (document.head || document.documentElement).appendChild(style);
}

// ── boot: observe #messages and attach to every assistant message ─────────

(function _bootRegenerate() {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  let _started = false;
  function _start() {
    if (_started) return;
    const msgs = document.getElementById("messages");
    if (!msgs) {
      setTimeout(_start, 500); // chat container mounts late in boot
      return;
    }
    _started = true;
    _injectStyles();
    Array.prototype.forEach.call(msgs.querySelectorAll(".message.assistant"), attachRegenerateButton);
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        const added = m.addedNodes || [];
        for (let j = 0; j < added.length; j++) {
          attachRegenerateButton(added[j]); // guards non-matching nodes itself
        }
      }
    });
    obs.observe(msgs, { childList: true });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", _start);
  } else {
    _start();
  }
})();

// ── exports: browser globals + CJS (w83-regenerate.test.js requires this) ──
if (typeof window !== "undefined") {
  window.findPrecedingUserMessage = findPrecedingUserMessage;
  window.markSuperseded = markSuperseded;
  window.shouldOffer = shouldOffer;
  window.attachRegenerateButton = attachRegenerateButton;
  window._regenerate = _regenerate;
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = { findPrecedingUserMessage, markSuperseded, shouldOffer, attachRegenerateButton };
}
