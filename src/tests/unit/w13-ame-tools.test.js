// [W13 2026-10-17] AME tools exposure — contract tests
// Verifies: 3 tools registered in TOOLS_TIER1, safe-subset only (no execution
// tools leaked), AME facade lazy-binds, module loads without a dataDir.
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const path = require("path");
const fs = require("fs");

const TOOLS_PATH = path.resolve(__dirname, "../../runtime/sdk/tools.js");
// AME Cycle 6 (2026-10-17): tools.js split into facade + tool-defs.js + tool-state.js.
// Source-text assertions scan the concatenation; runtime assertions still load the facade.
const src =
  fs.readFileSync(TOOLS_PATH, "utf8") +
  fs.readFileSync(path.resolve(__dirname, "../../runtime/sdk/tool-defs.js"), "utf8") +
  // AME Cycle 15 (2026-10-18): defs split into 7 family packs — concat all
  ["core", "perception", "browser", "desktop", "documents", "knowledge", "platform"]
    .map((n) => fs.readFileSync(path.resolve(__dirname, "../../runtime/sdk/tool-defs-" + n + ".js"), "utf8"))
    .join("") +
  // AME u211: wiring tables + composition lifted into ./tools/ catalog — scan those too
  ["tool-composition", "tool-groups", "tool-tables-agents", "tool-tables-tier"]
    .map((n) => fs.readFileSync(path.resolve(__dirname, "../../runtime/sdk/tools/" + n + ".js"), "utf8"))
    .join("") +
  fs.readFileSync(path.resolve(__dirname, "../../runtime/sdk/tool-state.js"), "utf8");

describe("W13 — AME mission tools exposure", () => {
  test("module loads (no dataDir required at import time)", () => {
    expect(() => require(TOOLS_PATH)).not.toThrow();
  });

  test("W16 — toolsForTier actually DISPATCHES the AME tools (registration alone is not enough)", () => {
    const mod = require(TOOLS_PATH);
    const tier1 = mod.toolsForTier ? mod.toolsForTier(1) : mod.TOOLS_TIER1;
    const names = Object.keys(tier1);
    expect(names).toContain("mission_plan");
    expect(names).toContain("mission_list");
    expect(names).toContain("mission_status");
  });

  test("mission_plan / mission_list / mission_status registered in TOOLS_TIER1", () => {
    expect(src).toMatch(/mission_plan:\s*missionPlan/);
    expect(src).toMatch(/mission_list:\s*missionList/);
    expect(src).toMatch(/mission_status:\s*missionStatus/);
  });

  test("tools are described as READ-ONLY (planning/status, not execution)", () => {
    expect(src).toMatch(/missionPlan[\s\S]{0,600}READ-ONLY/);
    expect(src).toMatch(/missionList[\s\S]{0,400}READ-ONLY/);
    expect(src).toMatch(/missionStatus[\s\S]{0,500}READ-ONLY/);
  });

  test("SAFE SUBSET: no runMission / attachMissions / scheduleMission exposed to the LLM", () => {
    // The facade object itself may reference them internally, but they must NOT
    // be registered as tools:
    expect(src).not.toMatch(/run_?[Mm]ission\s*:/);
    expect(src).not.toMatch(/attach_?[Mm]issions\s*:/);
    expect(src).not.toMatch(/schedule_?[Mm]ission\s*:/);
  });

  test("AME facade require is defensive (builds without AME present)", () => {
    // [AME 17:55 tick] Re-anchored to the require's CURRENT home.
    // AME u211 lifted the wiring out of the tools.js facade; the defensive
    // require now lives in runtime/sdk/tool-state.js -> rebindAmeFacade().
    // The old assertion matched these two anchors across a raw 400-char window
    // of the concatenated sources, which LaneB b22 (2026-11-09, silent-catch
    // observability) blew past by inserting the §5 comment block — a pure
    // window-length failure, not a wiring regression. Structural scoping below
    // is immune to comment growth AND additionally pins the fail-open contract.
    const stateSrc = fs.readFileSync(path.resolve(__dirname, "../../runtime/sdk/tool-state.js"), "utf8");
    const mark = stateSrc.indexOf("[W13 2026-10-17 AME-TOOLS]");
    expect(mark).toBeGreaterThan(-1);
    const fnAt = stateSrc.indexOf("function rebindAmeFacade()", mark);
    expect(fnAt).toBeGreaterThan(-1);
    const endAt = stateSrc.indexOf("\nrebindAmeFacade();", fnAt);
    expect(endAt).toBeGreaterThan(fnAt);
    const body = stateSrc.slice(fnAt, endAt);
    // lazy try/catch around the require — engine absent => tools degrade gracefully
    expect(body).toMatch(/try\s*\{[\s\S]{0,300}Pro module stripped from the free release tree/);
    expect(body).toMatch(/\}\s*catch[\s\S]{0,600}_ameFacade\s*=\s*null/);
  });

  test("mission_plan requires an objective (inputSchema)", () => {
    // window between missionPlan definition and the next tool (missionList)
    const i = src.indexOf("const missionPlan =");
    const j = src.indexOf("const missionList =");
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    const seg = src.slice(i, j);
    expect(seg).toMatch(/required:\s*\["objective"\]/);
  });
});
