/**
 * cdp-state.js — AME Cycle 45 accessor seam for cdp-browser.js mutable state
 * (specs/cdp-browser-accessor-spec.md). 12 module-scope mutable lets live here
 * behind get/set/reset so cdp-browser.js has ZERO top-level mutable state and
 * becomes verbatim-splittable (cdp-launch/cdp-session/cdp-nav blueprint).
 * Semantics: same object references, no closure-snapshot risk.
 */
const _S = {
  CDP: null,                // chrome-remote-interface module ref (lazy)
  _chromeProcess: null,     // detached Chrome child process
  _launchPromise: null,     // single-flight launch lock
  _launchFailedAt: 0,       // launch failure timestamp (cooldown)
  _client: null,            // CDP websocket client singleton
  _activeTargetId: null,    // tab targeting — pinned page target
  _profileModeOverride: null, // config override (login escalation)
  _loginEscalated: false,   // one-shot guard per session — never loop
  _cdpPage: null,           // CDP Page domain session
  _cdpRuntime: null,        // CDP Runtime domain session
  _cdpDOM: null,            // CDP DOM domain session
  _cdpInput: null,          // CDP Input domain session
  _elementRegistry: [],     // a11y element registry (ref-based targeting)
  _popupGuardian: null,     // [P1 Popup Guardian 2026-10-19] browser-level watcher session
  _laneBWindowWarned: false, // [C870 R50 G1] warn-once flag moved out of the head
                            // — a top-level `let` here re-breaks the split-unlock invariant
};

module.exports = {
  get: (k) => _S[k],
  set: (k, v) => { _S[k] = v; },
  reset: () => { for (const k of Object.keys(_S)) _S[k] = k === "_elementRegistry" ? [] : (k === "_launchFailedAt" ? 0 : (k === "_loginEscalated" ? false : null)); },
};
