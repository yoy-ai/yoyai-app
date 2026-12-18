/**
 * [W1110 06:21 AME] Pin test — sdk step-boundary-telemetry + stream-timers-consume
 * silent-catch sentinels.
 *
 * Why: audit-silent-catch flagged 2 EMPTY sites:
 *  - src/runtime/sdk/step-boundary-telemetry.js L32 (now ~L32-37) — beacon
 *    swallow, INTENTIONAL per file-header contract L6-10 ("is swallowed
 *    exactly as before": a throwing touchProgress, e.g. TDZ ReferenceError,
 *    must never fail the step boundary).
 *  - src/runtime/sdk/stream-timers-consume.js L287 (now ~L287-292) — error
 *    enrichment swallow on the throw path; the ORIGINAL throw must win, an
 *    isStalled() failure must never mask it.
 * Both lacked auditor vocabulary; fix is comment-only sentinel keywords —
 * ZERO behaviour change. This pin:
 *   A1: census must stay at ZERO findings for both files
 *   B1-B2: sentinel vocabulary must remain inside the catch braces
 *   C1: never-throw beacon contract (subprocess isolation)
 *   C2: throw-path enrichment contract — original error wins, clean exit
 */
import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../../..");
const SBT = path.join(REPO, "src/runtime/sdk/step-boundary-telemetry.js");
const STC = path.join(REPO, "src/runtime/sdk/stream-timers-consume.js");
const SBT_SRC = fs.readFileSync(SBT, "utf8");
const STC_SRC = fs.readFileSync(STC, "utf8");
const SENTINEL_RE = /best-effort|optional|expected|safe to ignore|non-fatal/i;

describe("W1110 06:21 A: census — both sdk files have zero EMPTY/SILENT findings", () => {
  it("A1: audit-silent-catch.cjs reports 0 findings for both files", () => {
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: REPO,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const hits = out
      .split("\n")
      .filter((l) => l.includes("step-boundary-telemetry.js") || l.includes("stream-timers-consume.js"));
    expect(hits.length).toBe(0);
  });
});

describe("W1110 06:21 B: sentinel comments present inside catch braces (anti-regression)", () => {
  it("B1: beacon swallow carries sentinel vocabulary inside the catch", () => {
    const m = SBT_SRC.match(/\} catch \(_\) \{([\s\S]{0,400}?)\}/);
    expect(m).not.toBeNull();
    expect(SENTINEL_RE.test(m[1])).toBe(true);
    // the contract wording survives: swallow is tied to the watchdog beacon
    expect(m[1]).toMatch(/watchdog beat/);
  });
  it("B2: enrichment swallow carries sentinel vocabulary inside the catch", () => {
    const m = STC_SRC.match(/catch \(_ignored\) \{([\s\S]{0,400}?)\}/);
    expect(m).not.toBeNull();
    expect(SENTINEL_RE.test(m[1])).toBe(true);
    // the contract wording survives: original throw wins
    expect(m[1]).toMatch(/original throw wins/);
  });
});

describe("W1110 06:21 C: behaviour contracts (subprocess isolation)", () => {
  it("C1: handleStepBoundary never throws when the beacon throws (TDZ case)", () => {
    const code = `
      const m = require(${JSON.stringify(SBT)});
      const r = m.handleStepBoundary({
        step: { stepNumber: 2, finishReason: "length", usage: { totalTokens: 7 }, toolCalls: [] },
        touchProgress: () => { throw new ReferenceError("TDZ while request is being set up"); },
      });
      if (r.wasTruncated !== true) { throw new Error("FAIL: truncation latch"); }
      if (r.lastFinishReason !== "length") { throw new Error("FAIL: finishReason"); }
      console.log("OK");
    `;
    // [C979 env-hermetic 2026-11-13] The child's exact-stdout contract ("OK"
    // and nothing else) breaks when the parent shell exports YOY_DEBUG/VERBOSE:
    // logger.debug then writes "[SDK:Agent] Step N …" to stdout (CI never sets
    // these, dev shells do). Pin the child to a debug-off environment so the
    // subprocess measures the NEVER-THROW contract, not the ambient log level.
    const CHILD_ENV = { ...process.env };
    delete CHILD_ENV.YOY_DEBUG;
    delete CHILD_ENV.VERBOSE;
    const r = spawnSync("node", ["-e", code], {
      encoding: "utf8",
      timeout: 15000,
      env: CHILD_ENV,
    });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("OK");
  });
  it("C2: consumeStreamWithTimers throw path — original error wins, no lingering timers", () => {
    const code = `
      const { consumeStreamWithTimers } = require(${JSON.stringify(STC)});
      const logger = { warn: () => {}, debug: () => {}, info: () => {}, error: () => {} };
      (async () => {
        try {
          await consumeStreamWithTimers({
            logger,
            taskAbort: { abort: () => {} },
            stageT: {},
            streamArgs: {},
            streamText: () => { throw new Error("orig-boom"); },
          });
          throw new Error("FAIL: no throw");
        } catch (e) {
          if (e.message === "orig-boom") { console.log("OK " + String(e.streamWatchdogStalled)); }
          else { throw new Error("FAIL: masked or no-throw: " + e.message); }
        }
        // [exit-vitest 2026-11-13] this timer used to force an exit-0: the
        // child now drains naturally. If a watchdog timer lingers, the child
        // hangs and spawnSync times out red — STRICTER than the old forced
        // exit, which could mask a lingering timer.
        setTimeout(() => { console.log("EXIT-CLEAN"); }, 300);
      })();
    `;
    const r = spawnSync("node", ["-e", code], { encoding: "utf8", timeout: 15000 });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("OK");
    expect(r.stdout).toContain("EXIT-CLEAN");
  });
});
