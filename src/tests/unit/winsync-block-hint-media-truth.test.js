// [re-anchor 2026-12-23 blockrun-telemetry] block_run telemetry blind-spot fix touched tool-tables-tier.js —
// additive only (blockRun.execute now calls toolTelemetry.record; no existing behaviour changed).
// Pins re-verified green after the touch.
// [re-anchor 2026-12-22 usap] credential_lookup (USAP) touched tool-tables-tier.js —
// additive only (one new tool registration; the def itself now lives in tool-defs-core.js,
// so tool-defs-documents.js stays under its 650L anti-regrowth guard).
// No existing behaviour changed. Pins re-verified green after the touch.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-tables-tier.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-tables-tier.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * Two truths the prompt was getting wrong:
 *  [w1138d]  block_run lists a whitelist and nothing else, so a model happily composes lazy-group tools into a
 *            block and then bounces off the enum — or worse, expects the lazy self-heal to save it inside a block
 *            (it cannot: the rejection there is an executor result, not a provider NoSuchToolError).
 *  [media]   On Mac the media tools are TOP-LEVEL, not part of the desktop lazy group; an earlier edit of mine
 *            told the model the opposite. A wrong routing hint is worse than none.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const AWARE = readFileSync(path.join(ROOT, "src/runtime/sdk/tool-awareness-block.js"), "utf8");

describe("block_run states the non-batch rule (w1138d)", () => {
  it("exports a hint that names the lazy families", () => {
    const { NON_BATCH_HINT } = require_(path.join(ROOT, "src/tools/block-run.js"));
    expect(typeof NON_BATCH_HINT).toBe("string");
    expect(NON_BATCH_HINT).toMatch(/must run as DIRECT calls/);
  });

  it("the block_run description actually carries it", () => {
    const tables = readFileSync(path.join(ROOT, "src/runtime/sdk/tools/tool-tables-tier.js"), "utf8");
    expect(tables).toMatch(/NON_BATCH_HINT/);
    const i = tables.indexOf("const blockRun = {");
    expect(tables.slice(i, i + 1400)).toMatch(/NON_BATCH_HINT/);
  });
});

describe("media routing is stated correctly", () => {
  it("no longer claims media rides automate_desktop", () => {
    expect(AWARE).not.toMatch(/OR any LOCAL MEDIA task/);
  });

  it("says media tools are top-level and must be called directly", () => {
    expect(AWARE).toMatch(
      /Local media\*\* \(watch_video, watch_screen, record_screen, transcribe_audio, edit_media, tts\) are TOP-LEVEL tools/,
    );
    expect(AWARE).toMatch(/Do not route them through automate_desktop/);
  });

  it("the desktop row is back to UI control only", () => {
    const row = AWARE.split("\n").find(
      (l) => l.includes("automate_desktop") && l.includes("User asks to control THIS COMPUTER"),
    );
    expect(row).toBeTruthy();
    expect(row).not.toMatch(/MEDIA/i);
  });
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/runtime/sdk/tools/tool-tables-tier.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.
