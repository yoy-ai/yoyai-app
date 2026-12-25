// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-executor.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * The ghost-tool class, closed by construction.
 *
 * A tool can exist in three places: implemented (tool-executor arm), declared (model-facing catalog), and injected
 * (a lazy group). Every combination except "all three" is a defect with a different flavour:
 *
 *   arm only          → the model can never call it (the 14 ghosts: challenge_decision, search_failures, …)
 *   declared only     → the model calls a name nothing answers
 *   injected, no arm  → the group advertises a tool the executor does not implement
 *   group not exported → makeInject* receives undefined and throws (automate_browser, fixed here)
 *
 * This test asserts the invariants across EVERY group, so the next group added is covered automatically.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const tier = require_(path.join(ROOT, "src/runtime/sdk/tools/tool-tables-tier.js"));
const facade = require_(path.join(ROOT, "src/runtime/sdk/tools.js"));
const executorSrc = readFileSync(path.join(ROOT, "src/tool-executor.js"), "utf8");
const execCases = new Set([...executorSrc.matchAll(/^\s*case "([a-z0-9_]+)":/gm)].map((m) => m[1]));

// Tool names implemented by an SDK-local definition (a `execute` in the group table), not by an executor arm.
const GROUP_NAMES = {
  BROWSER_AGENT_TOOLS: tier.BROWSER_AGENT_TOOLS,
  DESKTOP_AGENT_TOOLS: tier.DESKTOP_AGENT_TOOLS,
  EMAIL_AGENT_TOOLS: tier.EMAIL_AGENT_TOOLS,
  CALENDAR_AGENT_TOOLS: tier.CALENDAR_AGENT_TOOLS,
  CODING_ASSISTANT_TOOLS: tier.CODING_ASSISTANT_TOOLS,
  META_AGENT_TOOLS: tier.META_AGENT_TOOLS,
};

describe("every lazy group is exported and every member is answerable", () => {
  for (const [name, group] of Object.entries(GROUP_NAMES)) {
    it(`${name} is exported and non-empty`, () => {
      expect(group, `${name} missing from tool-tables-tier exports`).toBeTruthy();
      expect(Object.keys(group).length).toBeGreaterThan(0);
      // the facade re-exports it: this is the exact break that made automate_browser throw
      if (name !== "META_AGENT_TOOLS") expect(facade[name], `${name} not re-exported by tools.js`).toBeTruthy();
      else expect(facade.META_AGENT_TOOLS).toBeTruthy();
    });

    it(`${name}: every member has an executor arm or its own execute`, () => {
      const unanswerable = [];
      for (const [tool, def] of Object.entries(group)) {
        const hasArm = execCases.has(tool) || executorSrc.includes(`case "${tool}":`);
        const hasOwnExecute = typeof def?.execute === "function";
        if (!hasArm && !hasOwnExecute) unanswerable.push(tool);
      }
      expect(unanswerable, `${name} advertises tools nothing answers`).toEqual([]);
    });
  }
});

describe("the meta group (Boss directive: classify, then expose)", () => {
  it("contains exactly the three verified tools", () => {
    expect(Object.keys(tier.META_AGENT_TOOLS).sort()).toEqual([
      "challenge_decision",
      "list_action_recipes",
      "search_failures",
    ]);
  });

  it("each one routes to the executor under its own name", async () => {
    const calls = [];
    const { S } = require_(path.join(ROOT, "src/runtime/sdk/tool-state.js"));
    const prev = S._executor;
    // S is read-only in normal code; patch the instance property used by the group defs
    try {
      Object.defineProperty(S, "_executor", {
        configurable: true,
        get: () => ({ executeTool: async (name, args) => (calls.push({ name, args }), { success: true }) }),
      });
      await tier.META_AGENT_TOOLS.challenge_decision.execute({ decision: "ship it" });
      await tier.META_AGENT_TOOLS.search_failures.execute({ query: "ETIMEDOUT" });
      await tier.META_AGENT_TOOLS.list_action_recipes.execute({});
      expect(calls.map((c) => c.name)).toEqual(["challenge_decision", "search_failures", "list_action_recipes"]);
    } finally {
      Object.defineProperty(S, "_executor", { configurable: true, get: () => prev });
    }
  });

  it("meta_assistant injects the group and names the tools it got", async () => {
    const agents = require_(path.join(ROOT, "src/runtime/sdk/tools/tool-tables-agents.js"));
    const { S } = require_(path.join(ROOT, "src/runtime/sdk/tool-state.js"));
    const injectedArms = [];
    const prev = S._onDynamicInject;
    try {
      Object.defineProperty(S, "_onDynamicInject", {
        configurable: true,
        get: () => (arm) => injectedArms.push(arm),
      });
      const msg = await agents.TOOLS_CORE.meta_assistant.execute({ reason: "double-check a big call" });
      expect(injectedArms).toEqual(["meta"]);
      expect(msg).toMatch(/challenge_decision/);
      expect(msg).toMatch(/search_failures/);
      expect(msg).toMatch(/list_action_recipes/);
    } finally {
      Object.defineProperty(S, "_onDynamicInject", { configurable: true, get: () => prev });
    }
  });

  it("the browser injector runs with the real export (the exact call that used to throw)", () => {
    const { makeInjectBrowser } = require_(path.join(ROOT, "src/runtime/sdk/browser-inject.js"));
    const tools = {};
    const injected = [];
    expect(() => makeInjectBrowser(tools, injected, facade.BROWSER_AGENT_TOOLS, () => {})()).not.toThrow();
    expect(injected.length).toBeGreaterThan(0);
    expect(tools.web_get_page_representation).toBeTruthy();
  });

  it("web_get_page_representation is in the browser group (guidance already told the model to call it)", () => {
    expect(tier.BROWSER_AGENT_TOOLS.web_get_page_representation).toBeTruthy();
    expect(execCases.has("web_get_page_representation")).toBe(true);
  });
});

describe("classification of the tools that stay hidden", () => {
  // These are implemented but deliberately NOT declared: either a pure alias of a declared tool, or a legacy arm
  // superseded by the email_assistant group. Pinned so a future "cleanup" does not expose both paths at once.
  const ALIASES = ["run_command", "type_text", "write_file"];
  const LEGACY_EMAIL = [
    "email_submit_draft",
    "email_approve_draft",
    "email_reject_draft",
    "email_get_queued",
    "email_get_draft",
    "email_summary",
  ];

  it("aliases keep their arm but are absent from every injected group", () => {
    for (const name of ALIASES) {
      expect(execCases.has(name), `${name} arm must stay (internal callers use it)`).toBe(true);
      for (const [group, defs] of Object.entries(GROUP_NAMES)) {
        expect(defs[name], `${name} must not be advertised in ${group}`).toBeFalsy();
      }
    }
  });

  it("legacy email arms stay implemented but unexposed (email_assistant is the one path)", () => {
    for (const name of LEGACY_EMAIL) {
      expect(execCases.has(name), `${name} arm must stay (approval gateway path)`).toBe(true);
      for (const [group, defs] of Object.entries(GROUP_NAMES)) {
        expect(defs[name], `${name} must not be advertised in ${group}`).toBeFalsy();
      }
    }
  });
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/tool-executor.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.

// [guard-drift re-anchor 2026-12-19] src/tool-executor.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
