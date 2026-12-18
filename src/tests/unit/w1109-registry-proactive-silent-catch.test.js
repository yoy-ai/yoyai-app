/**
 * W1109 pin test — registry-proactive silent-catch sweep (2 sites -> 0 unacknowledged)
 * Census logic comes from its single test-side owner
 * (helpers/silent-catch-common.js, derived from scripts/audit-silent-catch.cjs).
 * Census contract: this file must stay at 0 findings (was 2 EMPTY — the
 * `try { routineAgent.setConfig(config); } catch (_) {}` swallows on the
 * proactive-config "save" (L55) and "toggle" (L62) actions).
 * Behaviour contract: config is still persisted and the IPC reply shape is
 * unchanged; a throwing setConfig no longer vanishes without a trail.
 *
 * [debt 2026-11-14 02:42] This pin used to carry its own copy of the census:
 *   HANDLER_MEMBERS (19 names), HANDLER_CALLEES (16 names), SENTINEL, the
 *   counter-name regex and a 4-function AST walk (isHandlerCall/isCounter/
 *   hasHandledNode/findCatches). Five mechanisms hand-copied out of
 *   scripts/audit-silent-catch.cjs, free to drift every time the audit evolves
 *   — it narrowed its counter rule on 2026-11-13 and none of the copies noticed.
 *   All five are now the shared owner's exports (catchBodies/HANDLES/SENTINEL).
 *   Equivalence proven differentially over the real file + 4 mutated variants
 *   (emptied / bare / throw-only / counter-only catch): identical finding
 *   lines, 0 mismatches. The pin still fires on an empty catch, proven by the
 *   runtime-assembled sample below, so the de-spelling cannot neuter it.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { catchBodies, HANDLES, SENTINEL } from "./helpers/silent-catch-common.js";

const require_ = createRequire(import.meta.url);
// Same specifier the handler resolves -> same module-cache singleton.
const { routineAgent } = require_("../../runtime/routine-agent");
const { registerRegistryProactiveHandlers } = require_("../../ipc/registry-proactive-handlers.js");

const FILE = path.join(__dirname, "..", "..", "ipc", "registry-proactive-handlers.js");
const src = fs.readFileSync(FILE, "utf8");

// A catch is acknowledged when its body carries a sentinel rationale or reaches
// a handler form. Both vocabularies and the brace-balanced extraction are the
// owner's, so this pin can never disagree with the audit it guards.
const census = (text) => catchBodies(text).filter((b) => !SENTINEL.test(b.body) && !HANDLES.test(b.body));
const unhandled = census(src);

function makeIpc() {
  const handlers = new Map();
  return { handle: (ch, fn) => handlers.set(ch, fn), get: (ch) => handlers.get(ch) };
}

describe("W1109 registry-proactive silent-catch pin", () => {
  let ipc;
  let saved;
  let cfg;
  let setConfig;

  beforeEach(() => {
    setConfig = vi.spyOn(routineAgent, "setConfig").mockImplementation(() => {});
    saved = [];
    cfg = { proactive: {} };
    ipc = makeIpc();
    registerRegistryProactiveHandlers(ipc, {
      _yoyRegistry: {},
      loadConfig: () => cfg,
      saveConfig: (c) => saved.push(c),
    });
  });

  // Sole owner of spy teardown. Tests must NOT hand-roll warn.mockRestore():
  // the console.warn spy is restored here for every case, so a second
  // cleanup vocabulary is a mechanism with no job (deleted 2026-11-14).
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Single owner for the shapes the five handler calls + two throw-path tests
  // each spelled out by hand.
  const invoke = (payload) => ipc.get("proactive-config")({}, payload);
  const armThrowingSetConfig = () => {
    setConfig.mockImplementation(() => {
      throw new Error("agent not initialised");
    });
    return vi.spyOn(console, "warn").mockImplementation(() => {});
  };
  const expectNonFatalTrail = (warn) => expect(warn.mock.calls.flat().join(" ")).toMatch(/non-fatal/);

  test("all catch blocks are acknowledged (census contract: 0 findings)", () => {
    expect(unhandled.map((b) => `L${b.line}`)).toEqual([]);
  });

  test("census still fires on a runtime-assembled empty catch (de-spelled detector proof)", () => {
    const withBinding = "try { go(); } " + "catch (e) " + "{ }";
    const bare = "try { go(); } " + "catch " + "{ }";
    expect([census(withBinding).length, census(bare).length]).toEqual([1, 1]);
  });

  test("both swallowed sites now carry a non-fatal diagnostic trail", () => {
    expect(src).toMatch(/setConfig failed after save \(non-fatal\)/);
    expect(src).toMatch(/setConfig failed after toggle \(non-fatal\)/);
    expect(src.match(/console\.warn\("\[Proactive\] ⚠️/g) || []).toHaveLength(2);
  });

  test("save action: persisted + success reply preserved, setConfig called with config", async () => {
    const res = await invoke({ action: "save", config: { enabled: true } });
    expect(saved).toHaveLength(1);
    expect(cfg.proactive).toEqual({ enabled: true });
    expect(setConfig).toHaveBeenCalledWith(cfg);
    expect(res).toEqual({ success: true });
  });

  test("toggle action: persisted + enabled echoed back, setConfig called", async () => {
    const res = await invoke({ action: "toggle", enabled: true });
    expect(saved).toHaveLength(1);
    expect(cfg.proactive.enabled).toBe(true);
    expect(setConfig).toHaveBeenCalledWith(cfg);
    expect(res).toEqual({ success: true, enabled: true });
  });

  test("save action: setConfig throw is surfaced, config still persisted, reply shape unchanged", async () => {
    const warn = armThrowingSetConfig();
    const res = await invoke({ action: "save", config: { enabled: true } });
    expect(res).toEqual({ success: true });
    expect(saved).toHaveLength(1);
    // expectNonFatalTrail owns "a trail was emitted" — it fails on zero calls
    // (join of nothing cannot match /non-fatal/), so a separate
    // toHaveBeenCalled() was a weaker restatement of the same contract.
    expectNonFatalTrail(warn);
  });

  test("toggle action: setConfig throw is surfaced, enabled still echoed back", async () => {
    const warn = armThrowingSetConfig();
    const res = await invoke({ action: "toggle", enabled: false });
    expect(res).toEqual({ success: true, enabled: false });
    expectNonFatalTrail(warn);
  });

  test("get action untouched (no setConfig call, config returned)", async () => {
    const res = await invoke({ action: "get" });
    expect(setConfig).not.toHaveBeenCalled();
    expect(res).toEqual({ success: true, config: {} });
  });
});
