/**
 * pack-integrity.js — boot-time manifest verification (release plan Part D, guard #2)
 * If a MANIFEST.json ships next to the app resources, verify every T1/T2 file
 * hash at startup. Any mismatch = tampered/corrupt build → log + report once.
 * T3 (open runtime data) is intentionally NOT hash-locked — it's mutable by design.
 *
 * Usage (main.js, after app ready):
 *   require("./runtime/pack-integrity").verifyAtBoot();
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

let _reported = false;

function _resourcesRoot() {
  if (process.resourcesPath) return process.resourcesPath;
  return path.join(__dirname, "..", ".."); // dev fallback (repo root)
}

function verifyAtBoot() {
  if (_reported) return { checked: 0, mismatches: [] };
  const root = _resourcesRoot();
  const manifestPath = path.join(root, "MANIFEST.json");
  if (!fs.existsSync(manifestPath)) {
    // Dev mode or manifest not shipped — nothing to verify
    return { checked: 0, mismatches: [], skipped: "no-manifest" };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (e) {
    console.warn("[PackIntegrity] MANIFEST.json unreadable:", e.message);
    return { checked: 0, mismatches: [], skipped: "unreadable-manifest" };
  }

  const mismatches = [];
  let checked = 0;
  for (const entry of manifest.files || []) {
    if (entry.tier === "T3") continue; // open runtime data — mutable
    const full = path.join(root, entry.file);
    if (!fs.existsSync(full)) {
      mismatches.push({ file: entry.file, reason: "missing" });
      continue;
    }
    // FIX DEEP-138: a locked/unreadable file (EBUSY/EPERM on Windows) used to
    // throw straight out of verifyAtBoot() and abort app boot.
    let data;
    try {
      data = fs.readFileSync(full);
    } catch (e) {
      console.warn("[PackIntegrity] unreadable entry:", entry.file, e.message);
      mismatches.push({ file: entry.file, reason: "unreadable", error: e.message });
      continue;
    }
    const h = crypto.createHash("sha256");
    h.update(data);
    if (h.digest("hex") !== entry.sha256) {
      mismatches.push({ file: entry.file, reason: "hash-mismatch" });
    }
    checked++;
  }

  if (mismatches.length && !_reported) {
    _reported = true;
    console.error(`[PackIntegrity] ${mismatches.length} integrity failure(s) — build may be tampered/corrupt`);
    for (const m of mismatches.slice(0, 10)) console.error("  ✗", m.file, "—", m.reason);
    // Hook point: POST summary to HQ telemetry endpoint (non-blocking, fire-and-forget)
  } else if (checked > 0) {
    console.log(`[PackIntegrity] OK — ${checked} protected files verified`);
  }
  return { checked, mismatches };
}

module.exports = { verifyAtBoot };
