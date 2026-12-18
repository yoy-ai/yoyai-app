/**
 * [win-sync w1137h] A tool that lives in an unarmed lazy group is still a real tool. The provider answers
 * "unavailable tool", and without this the model improvises (curl, another app) or gives up — the user sees a
 * missing capability. Arming on demand and telling the model to retry fixes it inside the same turn.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const boot = require_(path.join(ROOT, "src/runtime/sdk/toolset-bootstrap.js"));

const OPTS = {
  tier: "standard",
  security: { locked: false },
  skills: [],
  apiKeys: {},
  devMode: false,
  text: "",
  logger: { debug() {}, info() {}, warn() {} },
  toolName: "none",
};

describe("auto-arm on 'unavailable tool'", () => {
  it("is exported and safe with a bogus name", () => {
    boot.bootstrapToolset(OPTS);
    expect(typeof boot.maybeAutoInjectForUnavailableTool).toBe("function");
    expect(boot.maybeAutoInjectForUnavailableTool("does_not_exist", "unavailable tool")).toBeNull();
  });

  it("ignores errors that are NOT availability errors", () => {
    const tools = boot.bootstrapToolset(OPTS);
    expect(tools).toBeTruthy();
    expect(boot.maybeAutoInjectForUnavailableTool("take_screenshot", "EACCES: permission denied")).toBeNull();
  });

  it("arms the owning group and returns what it added", () => {
    const tools = boot.bootstrapToolset(OPTS);
    const before = Object.keys(tools).length;
    const added = boot.maybeAutoInjectForUnavailableTool(
      "take_screenshot",
      "Model tried to call unavailable tool 'take_screenshot'",
    );
    expect(Array.isArray(added)).toBe(true);
    expect(added.length).toBeGreaterThan(0);
    expect(Object.keys(tools).length).toBe(before + added.length);
    for (const n of added) expect(tools[n], `${n} must be callable after the heal`).toBeTruthy();
  });

  it("is idempotent — a second heal adds nothing", () => {
    boot.bootstrapToolset(OPTS);
    expect(boot.maybeAutoInjectForUnavailableTool("take_screenshot", "unavailable tool")).toBeTruthy();
    expect(boot.maybeAutoInjectForUnavailableTool("take_screenshot", "unavailable tool")).toBeNull();
  });
});

describe("the stream loop asks for the heal and says so", () => {
  // [RE-ANCHOR 2026-12-12 David — hang fix D (provider-request heartbeat)] winsync-lazy-arm-self-heal.test.js
  // reads src/runtime/sdk/stream-timers-consume.js to assert BEHAVIOUR and text contracts, not to pin its bytes or geometry.
  // Fix D adds a per-request ticket in resilient-fetch, a run-scoped provider-event subscription in
  // stream-timers-consume, and routes two OpenAI factories / the compat branch through resilient-fetch.
  // It changes no line these contracts read; this guard was re-run green on the D tree (26/26 owning tests).
  // guard-drift: behaviour-contract src/runtime/sdk/stream-timers-consume.js
  const src = readFileSync(path.join(ROOT, "src/runtime/sdk/stream-timers-consume.js"), "utf8");
  // [#960-d re-anchor 2026-12-09] stream-timers-consume.js +13L — the stall watchdog
  // abort now names its tier (no_progress_watchdog_busy when a tool is in flight).
  // One new `_stallPhase` const is hoisted into the loop scope; nothing is renamed
  // or removed. Anchors below re-verified green in the same change per C771 刀3; no flips.

  it("calls the healer in the tool-error branch", () => {
    expect(src).toMatch(/maybeAutoInjectForUnavailableTool\(_te\.toolName, _te\.message\)/);
  });

  it("tells the model to retry instead of leaving 'unavailable' as the last word", () => {
    expect(src).toMatch(/its group is now active/);
    expect(src).toMatch(/Retry the same call/);
  });
});
