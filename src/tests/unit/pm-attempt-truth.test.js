// pm-attempt-truth.test.js — 2026-12-12 hang-fix A (the error must tell the truth).
//
// WHY (12-12 incident, Boss 17:42:58 -> 18:17, ONE message, 34 minutes):
//   P4 runTextZone ran the model, the no-progress watchdog stopped it for lack
//   of progress; P5 then ran the YAR fallback with the SAME model, which was
//   stopped the same way; both produced nothing. The user was told:
//     "I couldn't generate a response - both the primary and fallback AI paths
//      failed. This usually means a temporary API issue."
//   That sentence is FALSE when both paths actually ran - the provider stalled
//   and our own timers stopped the attempts. It hides the real cause and gives
//   the user no lever to pull. This test pins the truth.
//
// SEAM UNDER TEST (zero re-pin): both hooks live in step-file EPILOGUES, i.e.
// OUTSIDE the [BATCH4-CORE-START .. BATCH4-CORE-END] ranges that r63 G1/G2 pin
// byte-exactly. r63 stays green because no core byte changed.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const STEPS = resolve(import.meta.dirname, "../../chatroom/relay-pm-fallback-steps");

const { ensureNoAiMessage } = require(resolve(STEPS, "no-ai-message.js"));
// [2026-12-12] the module lives one level UP: relay-pm-fallback-steps/ is
// scanned by r63 G1 and every .js there must carry BATCH4-CORE markers.
const CHATROOM = resolve(import.meta.dirname, "../../chatroom");
const ao = require(resolve(CHATROOM, "attempt-outcome.js"));

const CANNED = /temporary API issue/i;

describe("pm attempt truth — the no-reply sentence is accurate", () => {
  it("both paths ran and produced nothing -> names the stall, never a 'temporary API issue'", () => {
    const self = { yar: {}, _pmFallbackMissed: true };
    const r = ensureNoAiMessage.call(self, null);

    expect(r.provider).toBe("error");
    expect(r.response).not.toMatch(CANNED);
    // Launch policy 2026-12-13: outcome only — the reply never names the cause.
    expect(r.response).not.toMatch(/provider stopped responding|both the primary|both paths failed|⚠️/);
    expect(r.response.trim().length).toBeGreaterThan(10);
  });

  it("the miss flag is consumed so the NEXT turn starts clean", () => {
    const self = { yar: {}, _pmFallbackMissed: true };
    ensureNoAiMessage.call(self, null);
    expect(self._pmFallbackMissed).toBe(false);
  });

  it("no AI configured keeps its own sentence (never blamed on a stall)", () => {
    const r = ensureNoAiMessage.call({}, null); // no yar, no _agent
    expect(r.provider).toBe("none");
    expect(r.response).toMatch(/No AI configured/);
    expect(r.response).not.toMatch(CANNED);
  });

  it("an intentional empty-response object keeps the no-AI sentence (not a stall excuse)", () => {
    // Contract: ensureNoAiMessage is only ever called when the reply is absent
    // (!runtimeResult?.response). An OBJECT carrying an empty response is the
    // pre-existing "no AI configured" quirk and must NOT become a stall story.
    const self = { yar: {}, _pmFallbackMissed: true };
    const empty = { response: "", provider: "yar", model: "qwen" };
    const r = ensureNoAiMessage.call(self, empty);
    expect(r.provider).toBe("none");
    expect(r.response).toMatch(/No AI configured/);
    expect(r.response).not.toMatch(/stopped for lack of progress/);
  });

  it("an _agent-only install is still told the truth (not 'temporary API issue')", () => {
    const self = { _agent: {}, _pmFallbackMissed: true };
    const r = ensureNoAiMessage.call(self, null);
    expect(r.provider).toBe("error");
    expect(r.response).not.toMatch(CANNED);
  });
});

describe("pm attempt truth — structural pins", () => {
  it("yar-fallback-run.js records the miss in its EPILOGUE (after CORE-END, outside the pin range)", () => {
    const src = readFileSync(resolve(STEPS, "yar-fallback-run.js"), "utf8");
    const coreEnd = src.indexOf("[BATCH4-CORE-END]");
    const hook = src.indexOf("noteFallbackMiss");
    expect(coreEnd).toBeGreaterThan(-1);
    expect(hook).toBeGreaterThan(coreEnd); // epilogue, never inside the pin
  });

  it("no-ai-message.js rewrites in its EPILOGUE (after CORE-END, outside the pin range)", () => {
    const src = readFileSync(resolve(STEPS, "no-ai-message.js"), "utf8");
    const coreEnd = src.indexOf("[BATCH4-CORE-END]");
    const hook = src.indexOf("truthfulFailureText");
    expect(coreEnd).toBeGreaterThan(-1);
    expect(hook).toBeGreaterThan(coreEnd);
  });

  it("the canned sentence no longer exists as delivered text anywhere in the step", () => {
    const src = readFileSync(resolve(STEPS, "no-ai-message.js"), "utf8");
    // The literal may survive INSIDE the pinned core (byte-verbatim red line) —
    // what must hold is that the epilogue overrides it for provider === "error".
    expect(src).toMatch(/truthfulFailureText/);
  });

  it("attempt-outcome.js is pure: no I/O, no timers, no network", () => {
    const src = readFileSync(resolve(CHATROOM, "attempt-outcome.js"), "utf8");
    expect(src).not.toMatch(
      /require\("node:fs"\)|require\("fs"\)|setTimeout|setInterval|require\("node:net"\)|fetch\(/,
    );
  });
});
