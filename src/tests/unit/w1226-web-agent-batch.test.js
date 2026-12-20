"use strict";
// [w1225 2026-12-19] web_agent_batch — Phase 2 of the cell-loop plan (bounded
// declarative sequence). Pins the SAFETY contract, not just the happy path:
//   T1 web_agent_batch is a real member of AGENT_TOOLS
//   T2 no session -> NO_AGENT_SESSION (does not run anything)
//   T3 click is REFUSED and NOTHING runs (HITL never bypassed, pass-1 abort)
//   T4 a valid plan runs every step in order and reports them
//   T5 stops at the first failed step; later steps never run
//   T6 a thrown step is caught, reported, and stops the batch
//   T7 bounds — empty, malformed, unknown, too many, bad args
//   T8 session/control tools are refused too (confirm, start, status, batch)
//   T9 a whitelisted name missing from this build is refused, not crashed
//  T10 the whitelist only advertises tools that really exist
// Session seam mirrors w1223-web-agent-extract.test.js: session.S from
// web-browser-agent-session.js (NOT browser-session.js, which does not exist).
const test = require("node:test");
const assert = require("node:assert/strict");

const toolsMod = require("../../tools/web-browser-agent-tools.js");
const session = require("../../tools/web-browser-agent-session.js");
const AGENT_TOOLS = toolsMod.AGENT_TOOLS;
const S = session.S;

// Swap individual AGENT_TOOLS methods: the batch dispatches through
// AGENT_TOOLS[name], which is exactly the seam it uses in production.
function withSession(ctx, impls) {
  const prevPage = S._agentPage;
  S._agentPage = { url: () => "https://example.test/", evaluate: async () => ({}) };
  const saved = {};
  for (const [name, fn] of Object.entries(impls)) {
    saved[name] = AGENT_TOOLS[name];
    AGENT_TOOLS[name] = fn;
  }
  ctx.after(() => {
    S._agentPage = prevPage;
    for (const [name, fn] of Object.entries(saved)) AGENT_TOOLS[name] = fn;
  });
  return AGENT_TOOLS;
}

const track = () => {
  const calls = [];
  const rec = (name) => async (args) => {
    calls.push([name, args]);
    return { ok: true, tool: name };
  };
  return { calls, rec };
};

test("w1225 T1: web_agent_batch is a real member of AGENT_TOOLS", () => {
  assert.equal(typeof AGENT_TOOLS.web_agent_batch, "function");
});

test("w1225 T2: no session -> NO_AGENT_SESSION (does not run anything)", async (t) => {
  const { calls, rec } = track();
  const prev = S._agentPage;
  S._agentPage = null;
  t.after(() => {
    S._agentPage = prev;
  });
  const savedNav = AGENT_TOOLS.web_agent_navigate;
  AGENT_TOOLS.web_agent_navigate = rec("web_agent_navigate");
  t.after(() => {
    AGENT_TOOLS.web_agent_navigate = savedNav;
  });
  const res = await AGENT_TOOLS.web_agent_batch({
    steps: [{ tool: "web_agent_navigate", args: { url: "https://example.test/" } }],
  });
  assert.equal(res.ok, false);
  assert.equal(calls.length, 0);
});

test("w1225 T3: click is REFUSED and nothing before it runs (HITL never bypassed)", async (t) => {
  const { calls, rec } = track();
  const T = withSession(t, {
    web_agent_navigate: rec("web_agent_navigate"),
    web_agent_extract: rec("web_agent_extract"),
  });
  const res = await T.web_agent_batch({
    steps: [
      { tool: "web_agent_navigate", args: { url: "https://example.test/a" } },
      { tool: "web_agent_click", args: { selector: "#buy" } },
      { tool: "web_agent_extract", args: { selector: "tr" } },
    ],
  });
  assert.equal(res.ok, false);
  assert.equal(res.needs_confirm, true);
  assert.equal(res.stopReason, "refused_step");
  assert.equal(res.stoppedAt, 2);
  // Pass-1 validation runs BEFORE any step: even step 1 must not have run.
  assert.equal(calls.length, 0);
  assert.match(res.error, /web_agent_confirm/);
});

test("w1225 T4: a valid plan runs every step in order and reports them", async (t) => {
  const { calls, rec } = track();
  const T = withSession(t, {
    web_agent_navigate: rec("web_agent_navigate"),
    web_agent_type: rec("web_agent_type"),
    web_agent_extract: rec("web_agent_extract"),
  });
  const res = await T.web_agent_batch({
    steps: [
      { tool: "web_agent_navigate", args: { url: "https://example.test/form" } },
      { tool: "web_agent_type", args: { selector: "#name", text: "Ada" } },
      { tool: "web_agent_extract", args: { selector: "table tbody tr" } },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.completed, true);
  assert.equal(res.ran, 3);
  assert.equal(res.total, 3);
  assert.equal(res.stopReason, null);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["web_agent_navigate", "web_agent_type", "web_agent_extract"]
  );
  // args are forwarded untouched
  assert.deepEqual(calls[1][1], { selector: "#name", text: "Ada" });
  assert.equal(res.last.tool, "web_agent_extract");
  assert.equal(res.results.length, 3);
  assert.equal(res.results.every((r) => r.ok === true), true);
});

test("w1225 T5: stops at the first failed step; later steps never run", async (t) => {
  const { calls, rec } = track();
  const T = withSession(t, {
    web_agent_navigate: rec("web_agent_navigate"),
    web_agent_type: async () => {
      calls.push(["web_agent_type"]);
      return { ok: false, error: 'Type failed on "#x": not found' };
    },
    web_agent_extract: rec("web_agent_extract"),
  });
  const res = await T.web_agent_batch({
    steps: [
      { tool: "web_agent_navigate", args: { url: "https://example.test/" } },
      { tool: "web_agent_type", args: { selector: "#x", text: "y" } },
      { tool: "web_agent_extract", args: { selector: "tr" } },
    ],
  });
  assert.equal(res.ok, false);
  assert.equal(res.completed, false);
  assert.equal(res.stopReason, "step_failed");
  assert.equal(res.ran, 2);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["web_agent_navigate", "web_agent_type"]
  );
  assert.match(String(res.results[1].result.error), /Type failed/);
});

test("w1225 T6: a thrown step is caught, reported as a failure, and stops the batch", async (t) => {
  const { calls, rec } = track();
  const T = withSession(t, {
    web_agent_extract: async () => {
      calls.push(["web_agent_extract"]);
      throw new Error("Execution context destroyed");
    },
    web_agent_screenshot: rec("web_agent_screenshot"),
  });
  const res = await T.web_agent_batch({
    steps: [
      { tool: "web_agent_extract", args: { selector: "tr" } },
      { tool: "web_agent_screenshot", args: {} },
    ],
  });
  assert.equal(res.ok, false);
  assert.equal(res.stopReason, "step_failed");
  assert.equal(res.ran, 1);
  assert.match(String(res.results[0].result.error), /Execution context destroyed/);
  assert.equal(calls.length, 1);
});

test("w1225 T7: bounds — empty, malformed, unknown, too many, bad args", async (t) => {
  const T = withSession(t, {});
  const empty = await T.web_agent_batch({});
  assert.equal(empty.ok, false);
  assert.match(empty.error, /steps is required/);
  assert.ok(Array.isArray(empty.batchable), "lists the batchable tools so the model can self-correct");

  const malformed = await T.web_agent_batch({ steps: ["navigate"] });
  assert.equal(malformed.ok, false);
  assert.match(malformed.error, /malformed/);

  const unknown = await T.web_agent_batch({ steps: [{ tool: "web_agent_run_script", args: {} }] });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.stopReason, "unknown_step");

  const tooMany = await T.web_agent_batch({
    steps: Array.from({ length: 13 }, () => ({ tool: "web_agent_screenshot" })),
  });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.error, /too many steps: 13/);

  const badArgs = await T.web_agent_batch({
    steps: [{ tool: "web_agent_screenshot", args: ["not", "an", "object"] }],
  });
  assert.equal(badArgs.ok, false);
  assert.match(badArgs.error, /args must be an object/);
});

test("w1225 T8: session/control tools are refused too (confirm, start, status, batch-in-batch)", async (t) => {
  const T = withSession(t, {});
  for (const name of ["web_agent_confirm", "web_agent_start", "web_agent_status", "web_agent_batch"]) {
    const res = await T.web_agent_batch({ steps: [{ tool: name, args: {} }] });
    assert.equal(res.ok, false, name);
    assert.equal(res.stopReason, "refused_step", name);
    assert.equal(res.needs_confirm, false, name + " must not be flagged needs_confirm");
  }
});

test("w1225 T9: a batchable name that is not implemented in this build is refused, not crashed", async (t) => {
  // Simulate a future build where a whitelisted tool was removed: pass 1 must
  // catch it and abort with ZERO side effects (the screenshot must not run).
  const { calls, rec } = track();
  const T = withSession(t, { web_agent_screenshot: rec("web_agent_screenshot") });
  const prev = T.web_agent_downloads;
  T.web_agent_downloads = undefined;
  t.after(() => {
    T.web_agent_downloads = prev;
  });
  const res = await T.web_agent_batch({
    steps: [
      { tool: "web_agent_screenshot", args: {} },
      { tool: "web_agent_downloads", args: {} },
    ],
  });
  assert.equal(res.ok, false);
  assert.equal(res.stopReason, "unknown_step");
  assert.equal(res.stoppedAt, 2);
  assert.equal(calls.length, 0);
});

test("w1225 T10: whitelist only advertises tools that really exist in AGENT_TOOLS", () => {
  const whitelisted = [
    "web_agent_navigate",
    "web_agent_screenshot",
    "web_agent_type",
    "web_agent_autofill",
    "web_agent_select",
    "web_agent_extract",
    "web_agent_scroll",
    "web_agent_downloads",
  ];
  for (const n of whitelisted) {
    assert.equal(typeof AGENT_TOOLS[n], "function", "whitelisted but missing: " + n);
  }
  // and the HITL boundary is a real tool that the batch must be able to refuse
  for (const n of ["web_agent_click", "web_agent_confirm"]) {
    assert.equal(typeof AGENT_TOOLS[n], "function", "refused tool missing: " + n);
  }
});
