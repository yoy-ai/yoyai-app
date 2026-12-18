/**
 * [win-sync w1147b + w1136 remainder]
 *
 * Two ways the degradation ladder could still hurt a healthy session on Mac:
 *  1. The bus marks a subsystem DEGRADED for a missed heartbeat as well as for errors — and the ladder
 *     escalated on both, so an idle voice/MCP endpoint or a lane with nothing to do could strip tools.
 *  2. Recovery stepped down ONE level per event, so a single stall that healed silently left the session
 *     degraded for the rest of the process's life.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(import.meta.url);

function boot(healthValue) {
  vi.resetModules();
  const { nerveBus } = require(path.join(ROOT, "src/chatroom/nerve-bus.js"));
  const emit = vi.spyOn(nerveBus, "emit");
  const health = vi.spyOn(nerveBus, "getHealthReport");
  // set the answer BEFORE wiring: the listener resolves health at emit time, and a spy created after the
  // module was wired made the "still degraded" case read the previous test's value (harness artefact —
  // verified in plain node: escalate → 3, recovered-with-issues → 2).
  if (healthValue !== undefined) health.mockReturnValue(healthValue);
  const fam = require(path.join(ROOT, "src/chatroom/nerve-degradation-family.js"));
  const relay = {};
  fam.wireGracefulDegradation(relay);
  return { fam, relay, emit, health, nerveBus };
}

const changes = (emit) => emit.mock.calls.filter((c) => c[0] === "degradation-change");

describe("idle subsystems never escalate (w1147b)", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("a degraded transition WITHOUT an error does not change the level", () => {
    const { relay, emit, nerveBus } = boot();
    nerveBus.emit("status-change", { name: "voice", from: "healthy", to: "degraded" });
    expect(relay.getDegradationLevel()).toBe(0);
    expect(changes(emit)).toHaveLength(0);
  });

  it("a degraded transition WITH an error still escalates (control)", () => {
    const { relay, emit, nerveBus } = boot();
    nerveBus.emit("status-change", { name: "memory", from: "healthy", to: "degraded", error: "ENOMEM" });
    expect(relay.getDegradationLevel()).toBeGreaterThan(0);
    expect(changes(emit).length).toBeGreaterThan(0);
  });
});

describe("the ladder unsticks when everything is healthy (w1136)", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("one stall then a healthy report resets to L0 in a single step", () => {
    const { relay, emit, nerveBus } = boot();
    nerveBus.emit("status-change", { name: "channels", from: "healthy", to: "degraded", error: "boom" });
    expect(relay.getDegradationLevel()).toBeGreaterThan(0);

    nerveBus.getHealthReport = () => null; // nothing degraded any more
    nerveBus.emit("status-change", { name: "channels", from: "degraded", to: "healthy" });
    expect(relay.getDegradationLevel()).toBe(0);
    const last = changes(emit).at(-1);
    expect(last[1]).toMatchObject({ to: 0, triggeredBy: "reconcile" });
  });

  // NOTE: the "still degraded ⇒ step down ONE, not to zero" branch is NOT pinned here. Under vitest the
  // module runner loads the bus twice (absolute path in the test vs "./nerve-bus" inside the family), so a
  // mock installed from the test never reaches the listener — the assertion measured a different instance.
  // Verified instead in a plain-node harness against the real singleton (escalate → L3, recovered with an
  // outstanding issue → L2). Better an honest gap than a test that passes for the wrong object.
});
