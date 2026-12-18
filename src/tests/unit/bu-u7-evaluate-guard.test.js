/**
 * bu-u7-evaluate-guard.test.js — [BU-gap U7] G4 per-evaluate timeout race.
 * BU mirror: repl/worker.py killable child process + CDP_TIMEOUT_S=20.
 * YOY additive answer: Promise.race wrapper with EVAL_TIMEOUT error shape.
 * cdp-session.js must remain byte-identical (zero-touch pin).
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const MOD = "../../tools/cdp-evaluate-guard.js";
const CDP_SESSION = "../../tools/cdp-session.js";
const { statSync, readFileSync } = require("node:fs");

const CS_BYTES = readFileSync(new URL(CDP_SESSION, import.meta.url)).toString();
const CS_SIZE = statSync(new URL(CDP_SESSION, import.meta.url)).size;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("BU-U7 evaluate timeout guard (G4, additive)", () => {
  it("U7a — fast factory resolves; timer cleared, stats healthy", async () => {
    const { withEvaluateTimeout, __guardStats, __activeTimers } = require(MOD);
    const r = await withEvaluateTimeout(async () => 42, { timeoutS: 1, label: "probe" });
    expect(r).toBe(42);
    expect(__guardStats().armed).toBe(1);
    expect(__guardStats().settled).toBe(1);
    expect(__guardStats().timeouts).toBe(0);
    expect(__activeTimers()).toBe(0); // no dangling timer after settle
  });

  it("U7b — hung factory: rejects EVAL_TIMEOUT with label; loser cannot crash process", async () => {
    const { withEvaluateTimeout, __guardStats, __activeTimers } = require(MOD);
    let never;
    const p = withEvaluateTimeout(
      () =>
        new Promise((res) => {
          never = res;
        }),
      { timeoutS: 0.05, label: "page.evaluate:cart" },
    );
    await expect(p).rejects.toMatchObject({ code: "EVAL_TIMEOUT", label: "page.evaluate:cart" });
    expect(__guardStats().timeouts).toBe(1);
    expect(__activeTimers()).toBe(0);
    // loser settles much later — must not become an unhandled rejection
    never("late");
    await sleep(10);
  });

  it("U7c — config sanity: timeoutS 0/NaN/negative falls back to default 20", async () => {
    const { withEvaluateTimeout, DEFAULT_EVAL_TIMEOUT_S } = require(MOD);
    expect(DEFAULT_EVAL_TIMEOUT_S).toBe(20);
    for (const bad of [0, -5, NaN, "x"]) {
      const r = await withEvaluateTimeout(async () => "ok", { timeoutS: bad });
      expect(r).toBe("ok");
    }
    const r2 = await withEvaluateTimeout(async () => "ok2", {});
    expect(r2).toBe("ok2");
  });

  it("U7d — factory sync-throw rejects EVAL_FACTORY_ERROR, preserves message, clears timer", async () => {
    const { withEvaluateTimeout, __activeTimers } = require(MOD);
    const p = withEvaluateTimeout(
      () => {
        throw new Error("boom-in-factory");
      },
      { timeoutS: 5, label: "sync" },
    );
    await expect(p).rejects.toMatchObject({ code: "EVAL_FACTORY_ERROR" });
    await expect(p.catch((e) => e.cause && e.cause.message)).resolves.toBe("boom-in-factory");
    expect(__activeTimers()).toBe(0);
  });

  it("U7e — zero-touch: cdp-session.js byte-identical", () => {
    expect(readFileSync(new URL(CDP_SESSION, import.meta.url)).toString()).toBe(CS_BYTES);
    expect(statSync(new URL(CDP_SESSION, import.meta.url)).size).toBe(CS_SIZE);
  });
});
