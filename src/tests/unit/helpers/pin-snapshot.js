/**
 * pin-snapshot.js — sha256 content snapshots for split-lineage byte pins.
 *
 * Why (Charles 11:05 directive, 2026-11-13): lineage guards like r20/r24/…
 * reassemble pre-split bytes from spliced part-files and demanded byte-equal
 * equality. Any SANCTIONED refactor of a part file legitimately drifts the
 * reassembly and redded main (34 min on 2026-11-13). A pin must catch
 * UNEXPECTED drift, not forbid reviewed refactors.
 *
 * Semantics (vitest-snapshot style, deliberately simple):
 *  - Normal mode: bytes / lines / sha256 must match the JSON snapshot exactly.
 *    Failures print a drift report (Δbytes/Δlines) plus the ONE-LINE re-pin
 *    command to run in the SAME PR as a sanctioned change.
 *  - YOY_PIN_UPDATE=1: writes the fresh snapshot and PASSES, so CI stays
 *    green while the snapshot diff lands in the PR for review. Structural
 *    assertions (anchors, amendment ledger) live in the tests themselves and
 *    are UNCONDITIONAL — updating a snapshot can never silence them.
 *
 * Snapshot files: src/tests/unit/__pins__/<name>.json (human-diffable).
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PINS_DIR = path.join(__dirname, "..", "__pins__");

const NOTE =
  "sha256 content snapshot (Charles 11:05 directive 2026-11-13). " +
  "Update ONLY via YOY_PIN_UPDATE=1 in the SAME PR as the sanctioned refactor; " +
  "structural assertions stay unconditional.";

function pinPath(name) {
  return path.join(PINS_DIR, `${name}.json`);
}

function readPin(name) {
  const file = pinPath(name);
  if (!fs.existsSync(file)) {
    throw new Error(
      `[pin-snapshot] ${name}: snapshot file missing (${path.relative(process.cwd(), file)}).\n` +
        `  Seed it once: YOY_PIN_UPDATE=1 npx vitest run <this test>`,
    );
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writePin(name, actual, extra = {}) {
  const prev = fs.existsSync(pinPath(name)) ? JSON.parse(fs.readFileSync(pinPath(name), "utf8")) : null;
  const payload = {
    _note: NOTE,
    ...extra,
    bytes: actual.bytes,
    lines: actual.lines,
    sha256: actual.sha256,
  };
  fs.mkdirSync(PINS_DIR, { recursive: true });
  fs.writeFileSync(pinPath(name), JSON.stringify(payload, null, 2) + "\n");
  if (prev && prev.sha256 !== actual.sha256) {
    process.stdout.write(
      `[pin-snapshot] ${name}: re-pinned ` +
        `${prev.sha256.slice(0, 8)}… → ${actual.sha256.slice(0, 8)}… ` +
        `(bytes ${prev.bytes} → ${actual.bytes}, lines ${prev.lines} → ${actual.lines}). ` +
        `Commit this snapshot IN THE SAME PR as the sanctioned change.\n`,
    );
  }
}

/**
 * Build the {bytes, lines, sha256} triple the pins compare on.
 *
 * [hugo debt r102 2026-11-13] Single owner. This was a byte-identical local
 * `snapshotOf` in 11 split-guard tests (r24/r26/r27/r39/r64/r90/r102/r104/
 * r120/r144/r145) — dup_name debt: one drift in the hashing rule would have
 * to be re-applied 11×. Lifted VERBATIM from r102 (md5-verified identical to
 * r24/r120/r144 variants); siblings migrate one file per debt tick, same
 * policy as lineage-common.js.
 */
export function snapshotOf(str) {
  return {
    bytes: Buffer.byteLength(str, "utf8"),
    lines: (str.match(/\n/g) || []).length,
    sha256: crypto.createHash("sha256").update(str, "utf8").digest("hex"),
  };
}

/**
 * Assert content-equality against the pinned snapshot.
 * @param {string} name snapshot stem, e.g. "r20-connect-email-memory"
 * @param {{bytes:number, lines:number, sha256:string}} actual
 * @param {{context?: Record<string, number|string>}} opts extra context persisted with the pin
 */
export function expectPinSnapshot(name, actual, opts = {}) {
  if (process.env.YOY_PIN_UPDATE === "1") {
    writePin(name, actual, opts.context);
    return;
  }
  const pinned = readPin(name);
  const rePin = `Sanctioned refactor? Re-pin in the SAME PR:\n  YOY_PIN_UPDATE=1 npx vitest run <this test>\nUnexpected drift? Investigate the Δ BEFORE updating.`;
  if (actual.bytes !== pinned.bytes) {
    throw new Error(
      `[pin-snapshot] ${name}: BYTE drift ${pinned.bytes} → ${actual.bytes} (Δ${actual.bytes - pinned.bytes})\n${rePin}`,
    );
  }
  if (actual.lines !== pinned.lines) {
    throw new Error(
      `[pin-snapshot] ${name}: LINE drift ${pinned.lines} → ${actual.lines} (Δ${actual.lines - pinned.lines})\n${rePin}`,
    );
  }
  if (actual.sha256 !== pinned.sha256) {
    throw new Error(
      `[pin-snapshot] ${name}: sha256 mismatch with identical size (${actual.bytes} B) — bytes changed without size moving (same-length substitution).\n${rePin}`,
    );
  }
}
