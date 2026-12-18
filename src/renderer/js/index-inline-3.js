// ─── API Region Toggle (International / China) ───
function setApiRegion(region) {
  if (window.YOY && window.YOY.setApiRegion) {
    window.YOY.setApiRegion(region)
      .then(() => {
        const btnIntl = document.getElementById("region-btn-international");
        const btnChina = document.getElementById("region-btn-china");
        if (btnIntl && btnChina) {
          if (region === "china") {
            btnIntl.style.background = "white";
            btnIntl.style.color = "#0369a1";
            btnChina.style.background = "#0284c7";
            btnChina.style.color = "white";
          } else {
            btnIntl.style.background = "#0284c7";
            btnIntl.style.color = "white";
            btnChina.style.background = "white";
            btnChina.style.color = "#0369a1";
          }
        }
        showToast(
          "API region set to: " +
            (region === "china" ? "China" : "International") +
            ". China-based providers will use faster local endpoints.",
          "success",
        );
      })
      .catch((err) => {
        showToast("Could not set region: " + err.message, "error");
      });
  }
}
// Export to window scope for onclick bindings
window.setApiRegion = setApiRegion;

// [2026-11-30] The boot block that used to live here was removed, not migrated.
// It read config.json via Node builtins (path/os/fs) from the RENDERER, where
// nodeIntegration is off — so it threw "require is not defined" on every boot
// ([renderer:api-region] saved region load failed) and never applied anything.
// It was doubly dead: the #region-btn-* buttons it painted were removed from
// index.html in 064c321b4 ("Region selector removed — China providers now
// listed as separate entries in the dropdown"), and even a working block would
// only have re-invoked the set-api-region IPC (a boot toast) to paint nodes
// that no longer exist.
//
// Region application on boot is owned by the MAIN process:
// src/chatroom/relay-core-wiring.js reads cfg.apiRegion at chatroom init and
// calls engine.setApiRegion() — no renderer participation, no boot toast,
// no 2s timer. This file only owns the click path (window.setApiRegion),
// which the buttons-in-UI consumers bind to. RED pin:
// src/tests/unit/renderer-api-region-boot-no-require.test.js.
