/**
 * bu-u3-hidden-tab-capture.test.js — [BU-gap U3] G6 hidden-tab capture fallback.
 * BU mirror: capture.py — visibilityState probe → bounded 10s hidden try →
 * activate tab → retry. YOY background-tab screenshot hangs are a real failure
 * class (browser-4). Additive module ONLY; capture owners (cdp-registry.js /
 * cdp-session.js) must remain byte-identical (zero-touch pins).
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const MOD = "../../tools/hidden-tab-capture.js";
const REG = "../../tools/cdp-registry.js";
const CS = "../../tools/cdp-session.js";
const { statSync, readFileSync } = require("node:fs");

const REG_BYTES = readFileSync(new URL(REG, import.meta.url)).toString();
const REG_SIZE = statSync(new URL(REG, import.meta.url)).size;
const CS_BYTES = readFileSync(new URL(CS, import.meta.url)).toString();
const CS_SIZE = statSync(new URL(CS, import.meta.url)).size;

function fakePage(visibility, { probeThrows = false, activateFails = false } = {}) {
  const calls = { probes: 0, activations: 0 };
  return {
    calls,
    page: {
      async evaluate() {
        calls.probes += 1;
        if (probeThrows) throw new Error("probe exploded");
        return visibility;
      },
      async bringToFront() {
        calls.activations += 1;
        if (activateFails) throw new Error("activate refused");
        return undefined;
      },
    },
  };
}

describe("BU-U3 hidden-tab capture guard (G6, additive)", () => {
  it("V1 — visible page: single capture, no activation", async () => {
    const { captureWithVisibilityGuard, __captureStats } = require(MOD);
    const { page, calls } = fakePage("visible");
    let n = 0;
    const r = await captureWithVisibilityGuard(page, async () => { n += 1; return "shot"; }, { label: "evidence" });
    expect(r.ok).toBe(true);
    expect(r.activated).toBe(false);
    expect(n).toBe(1);
    expect(calls.activations).toBe(0);
    expect(__captureStats().runs).toBeGreaterThanOrEqual(1);
  });

  it("V2 — hidden page, capture completes inside hidden-try window: no activation", async () => {
    const { captureWithVisibilityGuard } = require(MOD);
    const { page, calls } = fakePage("hidden");
    const r = await captureWithVisibilityGuard(page, async () => "fast-shot", { hiddenTryS: 0.2 });
    expect(r.ok).toBe(true);
    expect(r.activated).toBe(false);
    expect(calls.activations).toBe(0);
  });

  it("V3 — hidden page, capture hangs: activate then retry succeeds", async () => {
    const { captureWithVisibilityGuard } = require(MOD);
    const { page, calls } = fakePage("hidden");
    let n = 0;
    const r = await captureWithVisibilityGuard(page, async () => {
      n += 1;
      if (n === 1) await new Promise(() => {}); // hang the hidden try
      return "post-activate-shot";
    }, { hiddenTryS: 0.1 });
    expect(r.ok).toBe(true);
    expect(r.activated).toBe(true);
    expect(n).toBe(2);
    expect(calls.activations).toBe(1);
    expect(r.result).toBe("post-activate-shot");
  });

  it("V4 — probe fails: fail-open to plain capture (visible assumption)", async () => {
    const { captureWithVisibilityGuard } = require(MOD);
    const { page, calls } = fakePage("hidden", { probeThrows: true });
    const r = await captureWithVisibilityGuard(page, async () => "still-shot", {});
    expect(r.ok).toBe(true);
    expect(r.activated).toBe(false);
    expect(calls.activations).toBe(0);
    expect(calls.probes).toBe(1);
  });

  it("V5 — activate refuses: honest final failure, no phantom success", async () => {
    const { captureWithVisibilityGuard } = require(MOD);
    const { page } = fakePage("hidden", { activateFails: true });
    const r = await captureWithVisibilityGuard(page, async () => new Promise(() => {}), { hiddenTryS: 0.05 });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/activate|hidden/);
  });

  it("V6 — zero-touch: cdp-registry.js + cdp-session.js byte-identical", () => {
    expect(readFileSync(new URL(REG, import.meta.url)).toString()).toBe(REG_BYTES);
    expect(statSync(new URL(REG, import.meta.url)).size).toBe(REG_SIZE);
    expect(readFileSync(new URL(CS, import.meta.url)).toString()).toBe(CS_BYTES);
    expect(statSync(new URL(CS, import.meta.url)).size).toBe(CS_SIZE);
  });
});
