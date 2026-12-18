/**
 * security-device-semantics — SINGLE SOURCE OF TRUTH for camera/microphone
 * permission semantics, shared by the Electron permission gate (main),
 * the Settings → Security UI (renderer) and unit tests.
 *
 * Ownership: A2 settings:security-toggle-effect fix (2026-11-22).
 * Semantics are FROZEN — they mirror the shipped permission gate:
 *   camera:     default OFF — allowed only when sec.camera === true
 *   microphone: default ON  — blocked only when sec.microphone === false
 *
 * Both sides MUST consume these predicates. A UI that renders a different
 * direction than the gate enforces is a security defect, so tests pin the
 * exact expressions used in window-init.js and security-safety.js.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    // Renderer (file:// script tag, no bundler)
    root.YOYDeviceSemantics = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** Camera is opt-in: allowed ONLY when explicitly enabled in Security. */
  function cameraAllowed(sec) {
    return !!(sec && sec.camera === true);
  }

  /** Microphone is opt-out: ON by default, blocked only by explicit false. */
  function micAllowed(sec) {
    return !(sec && sec.microphone === false);
  }

  /** What the Settings UI checkbox should SHOW for a given saved config. */
  function cameraChecked(sec) {
    return cameraAllowed(sec) === true;
  }

  function micChecked(sec) {
    return micAllowed(sec) === true; // undefined → ON (matches gate direction)
  }

  return { cameraAllowed: cameraAllowed, micAllowed: micAllowed, cameraChecked: cameraChecked, micChecked: micChecked };
});
