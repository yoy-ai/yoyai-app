"use strict";
/**
 * block_run telemetry — blind-spot fix (2026-12-23)
 *
 * Root cause this pins: block_run is called straight from the SDK tool table
 * (TOOLS_TIER1.block_run.execute), so it never passes the app-level executeTool
 * wrapper — the ONLY caller of toolTelemetry.record(). Its invocations and
 * failures were therefore never counted (live tool-telemetry.json had 15 tool
 * keys and no "block_run"), which is why the recurring
 * "BLOCK RESULT: x/y actions OK (stopped at action N)" failures stayed
 * invisible and kept coming back.
 *
 * Contract:
 *   1. a real block_run run is recorded under the "block_run" key (1 call)
 *   2. a stop-at-action failure lands as a failure (success:false)
 *   3. dry_run is NOT recorded (structure probe, nothing executed)
 */
const path = require("path");

const TIER = path.join(__dirname, "../../runtime/sdk/tools/tool-tables-tier.js");
const TELEM = path.join(__dirname, "../../tool-telemetry.js");

describe("block_run telemetry (blind-spot fix)", () => {
  let telem;
  let origRecord;
  let calls;

  beforeEach(() => {
    telem = require(TELEM);
    origRecord = telem.record;
    calls = [];
    telem.record = (...a) => calls.push(a);
  });

  afterEach(() => {
    telem.record = origRecord;
  });

  it("is registered in TOOLS_TIER1 with a callable execute", () => {
    const { TOOLS_TIER1 } = require(TIER);
    expect(TOOLS_TIER1.block_run).toBeTruthy();
    expect(typeof TOOLS_TIER1.block_run.execute).toBe("function");
  });

  it("records a real run under the 'block_run' key", async () => {
    const { TOOLS_TIER1 } = require(TIER);
    await TOOLS_TIER1.block_run.execute(
      { purpose: "telemetry pin", actions: [{ tool: "read_file", args: { path: "/tmp/definitely-not-there.txt" } }] },
      {},
    );
    const hit = calls.filter((c) => c[0] === "block_run");
    expect(hit.length).toBe(1);
    expect(hit[0][1]).toBeTruthy();
    expect(typeof hit[0][2]).toBe("number"); // elapsedMs
  });

  it("a failed action is recorded as a failure, not silently dropped", async () => {
    const { TOOLS_TIER1 } = require(TIER);
    await TOOLS_TIER1.block_run.execute(
      {
        purpose: "telemetry failure pin",
        actions: [{ tool: "read_file", args: { path: "/tmp/definitely-not-there.txt" } }],
      },
      {},
    );
    const hit = calls.filter((c) => c[0] === "block_run")[0];
    expect(hit).toBeTruthy();
    expect(hit[1].success).toBe(false);
  });

  it("dry_run is NOT recorded (nothing executed, no stats pollution)", async () => {
    const { TOOLS_TIER1 } = require(TIER);
    await TOOLS_TIER1.block_run.execute(
      { purpose: "dry run probe", actions: [{ tool: "read_file", args: { path: "/tmp/x.txt" } }], dry_run: true },
      {},
    );
    expect(calls.filter((c) => c[0] === "block_run").length).toBe(0);
  });
});
