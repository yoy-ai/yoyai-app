/**
 * [W1110 06:21 AME] Pin test — sdk telemetry silent-catch sentinels (2 files).
 *
 * Why: audit-silent-catch flagged 2 EMPTY sites:
 *   - src/runtime/sdk/step-boundary-telemetry.js:32 (handleStepBoundary —
 *     touchProgress beacon swallow; contract L7-9 preserves the original
 *     agent.js onStepFinish swallow exactly)
 *   - src/runtime/sdk/stream-timers-consume.js:287 (consumeStreamWithTimers —
 *     isStalled() diagnostic tag on the rethrow path)
 * Both are INTENTIONAL swallows that lacked auditor vocab. Fix is
 * comment-only sentinel keywords — ZERO behaviour change. This pin:
 *   A1: census must stay at ZERO findings for both files
 *   B1/B2: sentinel vocabulary must remain at both catch sites
 *   B3: the original-error rethrow in stream-timers-consume is preserved
 *   C1: handleStepBoundary keeps its never-throw beacon contract
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../../..");
const TEL = path.join(REPO, "src/runtime/sdk/step-boundary-telemetry.js");
const STC = path.join(REPO, "src/runtime/sdk/stream-timers-consume.js");
const TEL_SRC = fs.readFileSync(TEL, "utf8");
const STC_SRC = fs.readFileSync(STC, "utf8");

describe("W1110 A: census — both sdk files have zero EMPTY/SILENT findings", () => {
  it("A1: audit-silent-catch.cjs reports 0 findings for step-boundary-telemetry.js and stream-timers-consume.js", () => {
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

describe("W1110 B: sentinel comments present (anti-regression)", () => {
  it("B1: step-boundary touchProgress catch documents expected/non-fatal swallow INSIDE the braces", () => {
    expect(TEL_SRC).toMatch(
      /touchProgress\(\);\s*\}\s*catch\s*\(_\)\s*\{[\s\S]{0,400}?(expected|non-fatal)[\s\S]{0,400}?\}/,
    );
  });
  it("B2: stream-timers isStalled tag catch documents optional/best-effort INSIDE the braces", () => {
    expect(STC_SRC).toMatch(/catch\s*\(_ignored\)\s*\{[\s\S]{0,300}?(optional|best-effort)[\s\S]{0,300}?\}/);
  });
  it("B3: the rethrow of the ORIGINAL error is preserved (zero behaviour change)", () => {
    // [re-pin 2026-11-22] e2b0c39a0 (#4319, CC 35->30) moved the whole catch body
    // BYTE-VERBATIM into _reportStreamFailure so the consume function loses the
    // nested decisions. The contract is now two links, pinned separately: the
    // catch still throws the helper's return value, and the helper still clears
    // the idle timer and hands the ORIGINAL error back (never swallows it).
    expect(STC_SRC).toMatch(
      /}\s*catch\s*\(_e\)\s*\{[\s\S]{0,200}?throw _reportStreamFailure\(_e, \{[^}]*idleTimer: _idleTimer/,
    );
    expect(STC_SRC).toMatch(
      /function _reportStreamFailure\(_e, \{[^}]*\}\) \{\s*clearTimeout\(idleTimer\);[\s\S]{0,6000}?return _err;/,
    );
  });
});

describe("W1110 C: behaviour pins", () => {
  it("C1: handleStepBoundary swallows a throwing beacon and still returns the boundary result", async () => {
    const { handleStepBoundary } = await import(TEL);
    const r = handleStepBoundary({
      step: {
        stepNumber: 1,
        finishReason: "length",
        usage: { totalTokens: 42 },
        toolCalls: [{ toolName: "shell_exec" }],
      },
      touchProgress: () => {
        throw new Error("TDZ while request still being set up");
      },
    });
    expect(r).toEqual({
      stepTools: ["shell_exec"],
      tok: 42,
      lastFinishReason: "length",
      wasTruncated: true,
    });
  });
});
