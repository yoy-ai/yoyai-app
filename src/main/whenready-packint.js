// ── Pack integrity — extracted from src/main.js whenReady (AME C189, verbatim) ──
// Zero ctx deps; lazy require ../runtime (module now lives in src/main/).
module.exports = function () {
  // Pack integrity: if a MANIFEST.json ships with the build, verify T1/T2
  // file hashes at boot — catches tampered/corrupt encrypted builds early.
  try {
    require("../runtime/pack-integrity").verifyAtBoot();
  } catch (_e) {
    /* never block boot on integrity verification */
  }
};
