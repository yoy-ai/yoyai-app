/**
 * r40 — nerve-endpoints.js Wave 2/3/4 resilience split (AME Cycle 34, 2026-10-18)
 *
 * Geometry: nerve-endpoints.js is a FLAT wire-family module (not a class), so
 * this is a TAIL-CUT, not a proto split. The Wave 2/3/4 zone (self-healing
 * watchdog + resource-guard/quota-watch + degradation chain + chaos/predictive,
 * original lines 702–1189) moved BYTE-VERBATIM to nerve-resilience.js. The head
 * re-imports the six moved symbols via one require-destructure right after the
 * nerve-bus require.
 *
 * Guards:
 *   G1 blood-lineage head  : carve shape + CANDIDATE_SHA256 content pin (r96 style)
 *   G2 blood-lineage part  : part zone + .bak zone ZONE_SHA256-pinned
 *   G3 contract exports    : part exports the 6 symbols; head public API intact
 *   G4 text contracts      : embedder-unload + quota/resource-guard registers
 *                            live in the part (dual-file readers rely on them)
 *   G5 head wiring         : dispatcher calls + stream latency hook + 1 require
 *
 * G1/G2 read the gitignored backup (backups/nerve-endpoints.js.pre-split-20261018.bak)
 * — local-run guards by design (same policy as r18/r19/r38/r39; CI has no vitest).
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const nodeRequire = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHAT = path.resolve(__dirname, "../../chatroom");
const HEAD_F = path.join(CHAT, "nerve-endpoints.js");
const PART_F = path.join(CHAT, "nerve-resilience.js");
const BAK_F = path.resolve(__dirname, "../../../backups/nerve-endpoints.js.pre-split-20261018.bak");

const head = fs.readFileSync(HEAD_F, "utf8");
const part = fs.readFileSync(PART_F, "utf8");
const backup = fs.existsSync(BAK_F) ? fs.readFileSync(BAK_F, "utf8") : null;

// ZONE_SHA256 content pins (r96/r127/r149 precedent, 2026-11-13 debt purge).
// The G1/G2 replay corpora (~1230 lines of embedded .bak text, re-pinned 4x)
// are gone: each carve is pinned by one hash — any undeclared byte trips,
// sanctioned changes re-pin one constant.
// [2026-11-13 sanctioned re-pin] debt beat: stream wrappers -> ONE
// _wrapStreamCall owner, plus the 19-line versioned changelog header deleted.
// Head-body edits => head lineage pin recomputed; previous 3f8df22a…4ceb.
const CANDIDATE_SHA256 = "50b6debbc87ffeded201936839d91a0ab21bb302da4ae4bb5343ef311d594ae9";
const BAK_ZONE_SHA256 = "7a74184a10ee1d2290bf8e7ce6b1aa66e182df67fdf2bc9a2b30c093b9952719";
// [2026-11-13 sanctioned re-pin] debt beat: 3 silent catches in the part zone now
// emit ONE bounded logger.debug each (existing runtime/logger owner, no new
// mechanism), plus 9 lines of dead "Implementation below" scaffolding deleted.
// Body-only edit — G1 head lineage/CANDIDATE_SHA256 and BAK_ZONE_SHA256 unchanged.
const PART_ZONE_SHA256 = "0869c0e13c19f0e2059776f46a64a834b97c06fce37c612525798731e51c9e8b";

const W2_BANNER = "// ── Wave 2: Health State Persistence";
const ZONE_END = "module.exports = {";
const INSERT_MARK = "// [AME C34]";
const INSERT_END = '} = require("./nerve-resilience");';

function sliceZone(text) {
  const a = text.indexOf(W2_BANNER);
  const b = text.indexOf(ZONE_END);
  expect(a).toBeGreaterThan(-1);
  expect(b).toBeGreaterThan(a);
  return { zone: text.slice(a, b), a, b };
}

describe("r40 — nerve-endpoints resilience tail-cut (C34)", () => {
  it("G1: head lineage — carve shape + CANDIDATE_SHA256 pin (2026-11-13 debt purge)", () => {
    if (!backup) return;
    const { zone } = sliceZone(backup);
    const a = head.indexOf("\n" + INSERT_MARK);
    const b = head.indexOf(INSERT_END);
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
    expect(head[b + INSERT_END.length]).toBe("\n");
    let headNoInsert = head.slice(0, a) + head.slice(b + INSERT_END.length + 1);
    // [AME C35 declared amendment] getFormattedStatus restoration strip
    const j = headNoInsert.indexOf("/**\n * Get formatted status for /status command.\n */");
    const m = headNoInsert.indexOf("\nmodule.exports = {");
    if (j > -1 && m > j) {
      headNoInsert = headNoInsert.slice(0, j - 1) + headNoInsert.slice(m);
      expect(headNoInsert.includes("  getFormattedStatus,\n")).toBe(true);
      headNoInsert = headNoInsert.replace("  getFormattedStatus,\n", "");
    }
    const zoneAt = backup.indexOf(W2_BANNER);
    expect(zoneAt).toBeGreaterThan(-1);
    const candidate = headNoInsert.slice(0, zoneAt) + zone + headNoInsert.slice(zoneAt);
    // [2026-11-13 debt purge] The C474 KEEP/DROP/INSERT replay program (~800
    // lines of embedded .bak text) was re-pinned 4x (C474→C640→C644→C762) as
    // sanctioned head edits landed; each re-pin re-embedded more corpus. One
    // CANDIDATE_SHA256 pin (r96/r127/r149 precedent) trips on ANY undeclared
    // byte of the carve without carrying the corpus. Sanctioned change →
    // recompute the hash, re-pin one constant.
    expect(head.split("// [AME C34]").length - 1).toBe(1); // single declared insert
    expect(createHash("sha256").update(candidate).digest("hex")).toBe(CANDIDATE_SHA256);
  });

  it("G2: part zone ZONE_SHA256 pin + .bak zone anchor (2026-11-13 debt purge)", () => {
    if (!backup) return;
    const { zone } = sliceZone(backup);
    const pa = part.indexOf(W2_BANNER);
    const pb = part.indexOf(ZONE_END);
    expect(pa).toBeGreaterThan(-1);
    expect(pb).toBeGreaterThan(pa);
    // [2026-11-13 debt purge] The C644 splice-delta reverse-replay (~440 lines
    // of embedded .bak text) replaced by per-zone content hashes (r96
    // precedent): .bak zone anchored by hash, live part zone pinned — any
    // undeclared edit to either trips; sanctioned edits re-pin one constant.
    expect(createHash("sha256").update(zone).digest("hex")).toBe(BAK_ZONE_SHA256);
    expect(createHash("sha256").update(part.slice(pa, pb)).digest("hex")).toBe(PART_ZONE_SHA256);
  });

  it("G3: contract exports — part symbols + head public API intact", () => {
    const P = nodeRequire("../../chatroom/nerve-resilience.js");
    for (const fn of [
      "wireResourceGuard",
      "wireQuotaWatch",
      "wireSelfHealingWatchdog",
      "wireGracefulDegradation",
      "wireChaosAndPredictive",
      "_recordLatency",
    ]) {
      expect(typeof P[fn], `part export ${fn}`).toBe("function");
    }
    const H = nodeRequire("../../chatroom/nerve-endpoints.js");
    expect(typeof H.wireNerveEndpoints).toBe("function");
    expect(typeof H.getHealthPromptInjection).toBe("function");
    expect(H.nerveBus).toBeTruthy();
    expect(H.STATUS).toBeTruthy();
    // moved decls must NOT still be declared at top level of head
    for (const fn of ["wireResourceGuard", "wireSelfHealingWatchdog", "_recordLatency"]) {
      expect(new RegExp(`^function ${fn}\\(`, "m").test(head)).toBe(false);
    }
  });

  it("G4: text contracts the dual-file readers depend on live in the part", () => {
    for (const s of [
      'require("../memory/local-embedder")',
      "LocalEmbedder.shutdown()",
      "embedder-unloaded-critical",
      'register("quota-watch"',
      'register("resource-guard"',
    ]) {
      expect(part).toContain(s);
    }
  });

  it("G5: head wiring — dispatcher calls, stream hook, single part require", () => {
    for (const call of [
      "wireSelfHealingWatchdog(relay)",
      "wireResourceGuard(relay)",
      "wireQuotaWatch(relay)",
      "wireGracefulDegradation(relay)",
      "wireChaosAndPredictive(relay)",
      '_recordLatency("stream", ms)',
      "_touchStreamActivity();",
    ]) {
      expect(head).toContain(call);
    }
    // [2026-11-13 debt beat] Assertion moved to the new shape (W1109 precedent):
    // stream latency + activity used to be inline inside the yar.run wrapper
    // (literal `_recordLatency("stream", Date.now() - _t0)`); they now ride the
    // single _wrapStreamCall owner's onSuccess hook. The INVARIANT is unchanged
    // — latency and activity are still recorded on the stream completion path —
    // and is now stated directly: both wrappers route through the one owner and
    // the heartbeat payload exists in exactly one place.
    expect(head.split('_wrapStreamCall(relay, "_processMessage"').length - 1).toBe(1);
    expect(head.split('_wrapStreamCall(relay, "yar.run"').length - 1).toBe(1);
    expect(head.split('nerveBus.heartbeat("stream"').length - 1).toBe(1);
    expect(head.split('require("./nerve-resilience")').length - 1).toBe(1);
    expect(head).toContain('const { nerveBus, STATUS, THRESHOLDS } = require("./nerve-bus");');
  });
});
