// creative-media-methods.js — media generation family extracted from creative-tools.js (AME Cycle 10)
// Original methods: _generateImage, _imgGenOpenAI/Stability/Together/Fal/Replicate/Google/XAI/Ideogram/Leonardo
// AV family (_generateVideo/_editVideo/_generateMusic/_musicResultWithAttachment) extracted
// to creative-media-av-family.js (AME C547).
// _generateImage core (universal key chain + provider attempt loop + Pollinations free
// fallback) extracted verbatim to creative-media-imagegen-band.js (AME C549) — this file
// is now a pure delegation facade, campaign file COMPLETE.
// Applied from within applyCreativeMixin (facade-internal delegation, caller surface unchanged).

const { applyCreativeImageProviders } = require("./creative-media-image-providers");
const { applyCreativeMediaAvFamily } = require("./creative-media-av-family");

function applyCreativeMediaMethods(ToolExecutor, deps = {}) {
  // ── _generateImage core (key chain + attempt loop + Pollinations free fallback) —
  // verbatim moved to creative-media-imagegen-band.js (AME C549). Band used no `deps`.
  require("./creative-media-imagegen-band").applyCreativeImageGenBand(ToolExecutor);
  // ── Per-provider image adapters — verbatim moved to creative-media-image-providers.js (AME C510)
  applyCreativeImageProviders(ToolExecutor, deps);
  // ── AV family (_generateVideo/_editVideo/_generateMusic/_musicResultWithAttachment)
  // verbatim moved to creative-media-av-family.js (AME C547). Band used no `deps`.
  applyCreativeMediaAvFamily(ToolExecutor);
}

module.exports = { applyCreativeMediaMethods };
