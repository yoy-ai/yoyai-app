// workers/cad.js
// CAD / BIM / Archive worker for knowledge-base ingestion.
// Handles: .zip (recursive scan), .dxf, .step/.stp, .igs/.iges, .ifc,
// plus guidance records for closed formats (.rvt/.rfa/.dwg/.rar/.7z).
//
// Returns worker-protocol shape: { text, kind, status? } or { skip: true, reason }.

const ae = require("../../../ai/archive-extractor");
const path = require("path");
const boundary = require("../../util/boundary-fs");

const SUPPORTED_EXTS = [".zip", ".dxf", ".dwg", ".step", ".stp", ".igs", ".iges", ".ifc", ".rvt", ".rfa", ".rar", ".7z"];

function supports(filePath) {
  if (!filePath) return false;
  const lower = String(filePath).toLowerCase();
  return SUPPORTED_EXTS.some((e) => lower.endsWith(e));
}

async function processFile(filePath) {
  if (!supports(filePath)) return { skip: true, reason: "not-cad-archive" };

  let buffer;
  try {
    buffer = boundary.read(filePath);
  } catch (e) {
    return { text: "", kind: "cad", error: "read-failed: " + e.message };
  }

  const name = path.basename(filePath) || filePath; // [RUNTIM-19 F1] posix split broke on win32 backslash paths
  const result = ae.routeSpecialBuffer(buffer, name);

  if (!result) return { skip: true, reason: "no-extractor" };
  if (result.error) return { text: "", kind: result.kind || "cad", error: result.error };

  return { text: result.text, kind: result.kind || "cad" };
}

module.exports = { supports, processFile };
