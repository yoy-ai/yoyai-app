import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

/**
 * W84 — Deep Task turn wiring (Launch Bible v2.0 §4)
 *
 * The entitlement gate only counts correctly if the CHAT LAYER tells it where a
 * user instruction begins. Without `beginUserTurn()`, every tool call in a
 * session shares one task key, so a Free user is charged once and then runs
 * free forever (silently wrong billing).
 *
 * These tests pin the wiring in both directions:
 *   1. Behavioural  — SDKAgent.run() calls toolExecutor.beginUserTurn() exactly
 *                     once per TOP-LEVEL turn, with a fresh key each time.
 *   2. Structural   — the call sits inside run() before the inner turn starts,
 *                     and is not duplicated anywhere else in the SDK agent.
 */

const AGENT_F = path.join(__dirname, "../../runtime/sdk/agent.js");
const { SDKAgent } = require("../../runtime/sdk/agent.js");

/** Minimal agent whose inner turn never touches providers/network/disk. */
class StubAgent extends SDKAgent {
  async _runInner() {
    return { content: "stub" };
  }
}

function makeFakeExecutor() {
  const calls = [];
  return {
    calls,
    beginUserTurn(key) {
      calls.push(key);
      return key;
    },
  };
}

describe("W84 deep-task turn wiring", () => {
  describe("behavioural: one user instruction = one Deep Task key", () => {
    it("calls beginUserTurn once per top-level run", async () => {
      const exec = makeFakeExecutor();
      const agent = new StubAgent({ toolExecutor: exec });

      await agent.run({ text: "first instruction" });

      expect(exec.calls).toHaveLength(1);
      expect(typeof exec.calls[0]).toBe("string");
      expect(exec.calls[0].length).toBeGreaterThan(0);
    });

    it("uses a DIFFERENT key for each new instruction", async () => {
      const exec = makeFakeExecutor();
      const agent = new StubAgent({ toolExecutor: exec });

      await agent.run({ text: "instruction one" });
      await agent.run({ text: "instruction two" });
      await agent.run({ text: "instruction three" });

      expect(exec.calls).toHaveLength(3);
      expect(new Set(exec.calls).size).toBe(3); // all distinct → all billable
    });

    it("never breaks a turn when the executor has no beginUserTurn", async () => {
      const agent = new StubAgent({ toolExecutor: {} });
      const res = await agent.run({ text: "hi" });
      expect(res).toEqual({ content: "stub" });
    });

    it("never breaks a turn when beginUserTurn throws", async () => {
      const agent = new StubAgent({
        toolExecutor: {
          beginUserTurn() {
            throw new Error("ledger exploded");
          },
        },
      });
      const res = await agent.run({ text: "hi" });
      expect(res).toEqual({ content: "stub" }); // fail-open
    });

    it("survives having no toolExecutor at all", async () => {
      const agent = new StubAgent({});
      const res = await agent.run({ text: "hi" });
      expect(res).toEqual({ content: "stub" });
    });
  });

  describe("structural: the wiring lives in run(), once, before the inner turn", () => {
    // [AME C392] The settlement body moved verbatim from agent.js run() into
    // ./turn-settlement.js. Structural guards follow the code to its new home;
    // the routing guard below keeps run() attached to it.
    const MOD_F = path.join(__dirname, "../../runtime/sdk/turn-settlement.js");
    const src = fs.readFileSync(MOD_F, "utf8");

    it("run() still routes through settleTurn (require + single call)", () => {
      const agentSrc = fs.readFileSync(AGENT_F, "utf8");
      expect(agentSrc).toContain('require("./turn-settlement")');
      expect((agentSrc.match(/settleTurn\(/g) || []).length).toBe(1);
    });

    it("settlement module CALLS beginUserTurn exactly once", () => {
      // Match the call site only — comments mention the name too.
      const hits = (src.match(/agent\.toolExecutor\.beginUserTurn\(/g) || []).length;
      expect(hits).toBe(1);
    });

    it("beginUserTurn is called on agent.toolExecutor with a typeof guard", () => {
      expect(src).toContain('typeof agent.toolExecutor.beginUserTurn === "function"');
    });

    it("the call sits before `let _turnTaskId = null;` (i.e. at turn start)", () => {
      const callIdx = src.indexOf("agent.toolExecutor.beginUserTurn(");
      const turnIdx = src.indexOf("let _turnTaskId = null;");
      expect(callIdx).toBeGreaterThan(0);
      expect(turnIdx).toBeGreaterThan(0);
      expect(callIdx).toBeLessThan(turnIdx);
    });

    it("the call is inside an error boundary (fail-open doctrine)", () => {
      // [2026-11-09 02:50 tick] Re-anchored: structural, not a 900-char slice.
      // The old `src.slice(callIdx - 900, callIdx + 400)` probe only worked
      // while the try/catch happened to sit within ~900 chars above the call.
      // W348 fail-open logging added ~427 chars above it (the breaker's two
      // `logger.debug` lines) and the window slid past `try {` entirely — a
      // RED that proved nothing about fail-open behaviour. Brace-matching is
      // strictly stronger: it proves the call is literally INSIDE a try block
      // and that the block's own closing brace is followed by its catch.
      const callIdx = src.indexOf("agent.toolExecutor.beginUserTurn(");
      expect(callIdx).toBeGreaterThan(-1);

      const start = src.lastIndexOf("try {", callIdx);
      expect(start).toBeGreaterThan(-1);

      let depth = 0;
      let end = -1;
      for (let i = src.indexOf("{", start); i < src.length; i++) {
        if (src[i] === "{") depth += 1;
        else if (src[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      expect(end).toBeGreaterThan(callIdx); // the call really is inside the block
      // …and the block is caught. The param name is free: this guard's catch is
      // `(e)` because it logs e.message. The old `catch\s*\(_\w*\)` regex only
      // ever matched some OTHER `catch (_)` that happened to sit in the same
      // 900-char window, so this assertion never actually proved THIS boundary.
      expect(src.slice(end, end + 200)).toMatch(/^\}\s*catch\s*\(\s*[A-Za-z_$][\w$]*\s*\)/);
    });
  });
});
