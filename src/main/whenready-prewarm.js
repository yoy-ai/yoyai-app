const logger = require("../runtime/logger.js");
"use strict";
// AME C198: extracted from main.js whenReady 簇A — oracle cache warm-up +
// Kokoro TTS worker 45s delayed pre-spawn (2026-09-15 comment body moved verbatim).
// deps modelProbe/aw are main.js module-level; function-ref DI (C190 idiom).
module.exports = function whenreadyPrewarm({ modelProbe, aw }) {
  modelProbe.warmupOracle();
  setTimeout(() => {
    try {
      if (!aw.isKokoroAlive()) {
        logger.debug("[TTS Pre-warm] Spawning Kokoro worker in background…");
        aw.startKokoroWorker();
      }
    } catch (e) {
      console.log("[TTS Pre-warm] Skipped:", e.message);
    }
  }, 45000);
};
