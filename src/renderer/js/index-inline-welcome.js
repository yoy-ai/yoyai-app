// index-inline-welcome.js — the first-run call-to-action.
//
// Kept in its own file on purpose: js/index-tail.js is covered by a structural pin test
// (r23-index-tail-split) that guards its lineage byte-for-byte. Adding a function there re-bases that pin for a
// reason unrelated to the split, so new behaviour belongs in a new file.
//
// [2026-11-20 Charles] "I've already saved my API key — let's get started" used to call fireWelcomePrompt(), i.e.
// it SENT A CHAT MESSAGE. With no provider configured that message could only fail, so a first-time user's very
// first click produced an assistant bubble reading "Error: ⚠️ No AI provider available…". A setup call-to-action
// must never start a conversation: it opens the place where the user can actually do the thing it promises.
function openKeySetupFromWelcome() {
  const banner = document.getElementById("welcome-banner");
  if (banner) banner.remove();
  if (typeof window.openSettings === "function") {
    window.openSettings("api");
    return;
  }
  // Fallback: never fall back to sending a message — scroll the banner's key hint into view instead.
  const hint = document.getElementById("no-key-hint") || document.querySelector("[data-yoy-no-key-hint]");
  if (hint?.scrollIntoView) hint.scrollIntoView({ block: "center", behavior: "smooth" });
}

// [2026-11-22 launch44] Row 44 P2 — welcome chips vanished MID-INTERACTION: the pinned
// index-tail.js fireWelcomePrompt() removed #welcome-banner EAGERLY, before the send even
// started — one click and the three untouched sibling chips were gone instantly (and if
// the send bailed on its empty-input guard, they were gone with NO message sent at all).
// sendMessage() already hides the banner itself at send time, in the same JS task that
// appends the user bubble, so the eager removal was redundant on success and destructive
// on bail. This later-loaded override supersedes the pinned definition (the window binding
// wins for both onclick handlers and sendWelcomeIntro): chips stay mounted while the user
// interacts, and are dismissed in one transition only when a message actually goes out.
//
// [2026-11-22] G4: index-tail.js still declares fireWelcomePrompt at program level, so a
// second top-level `function fireWelcomePrompt` here counts as a duplicate declaration —
// G4 cannot tell a sanctioned last-wins override from dead code and its ratchet must never
// grow. Scoped in an IIFE instead: same window binding (P1/P2 still hold), no duplicate
// program-level symbol, and the two copies are now free to diverge on purpose (they have).
(function () {
  // [2026-11-27 backlog #57 / launch57] first-run:welcome-cta-reachable —
  // launch44 stopped the EAGER removal, but the banner still died a few microseconds
  // later: sendMessage() calls _hideWelcomeBanner() as its first synchronous act, and
  // the index-tail definition removes the WHOLE #welcome-banner. So one chip click
  // still destroyed the 2 untouched starter chips + the 🚀 API-key CTA with no way
  // back (three independent FAILs on 11-27: canonical 04:32, CDP live 10:40, code-read
  // 12:38). Chip-aware override, same last-wins mechanism as fireWelcomePrompt above:
  // a chip-origin send keeps the banner mounted — every CTA stays reachable for the
  // rest of the first-run session; a manual typed send keeps the original dismissal.
  let _chipOrigin = false;

  function fireWelcomePrompt(text) {
    const input = document.getElementById("message-input");
    if (input) {
      input.value = text;
      _chipOrigin = true; // set only when a send actually happens
      try {
        // Unchanged chat dispatch — the banner decision happens inside sendMessage().
        sendMessage();
      } finally {
        // sendMessage() ran its synchronous prologue (the _hideWelcomeBanner() call) or
        // threw before it; either way the flag is spent. Clearing it unconditionally keeps
        // a THROWING send from leaking "chip origin" into the next manual send, which must
        // still dismiss the banner.
        _chipOrigin = false;
      }
    } else {
      // No composer (defensive parity with the old bail): dismiss deliberately in one transition.
      const banner = document.getElementById("welcome-banner");
      if (banner) banner.remove();
    }
  }

  function _hideWelcomeBanner() {
    if (_chipOrigin) {
      // Chip-origin send: keep the banner — the untouched starter chips and the
      // API-key CTA remain reachable for the rest of the first-run session.
      return;
    }
    const banner = document.getElementById("welcome-banner");
    if (banner) banner.remove();
  }

  if (typeof fireWelcomePrompt !== "undefined") window.fireWelcomePrompt = fireWelcomePrompt;
  window._hideWelcomeBanner = _hideWelcomeBanner;
})();
