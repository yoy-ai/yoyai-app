"use strict";
/**
 * [W-RENDER 2026-10-24] Render-discipline verbs (cdp-render.js)
 * Covers: settle barrier pass-through, fresh-nav guards, atomic chain semantics
 * (fail-fast + rerun-whole-chain doctrine), never-throw contract.
 */
const path = require("path");
const RENDER = path.resolve(__dirname, "../../tools/cdp-render.js");
const INPUT = path.resolve(__dirname, "../../tools/cdp-input.js");
const render = require(RENDER);
const cdpInput = require(INPUT);

test("R1: chain runs every step in order and returns per-step results", async () => {
  const calls = [];
  const orig = { c: cdpInput.trustedClick, t: cdpInput.trustedType, k: cdpInput.trustedKeySeq };
  cdpInput.trustedClick = async (sel) => {
    calls.push("click:" + sel);
    return { ok: true };
  };
  cdpInput.trustedType = async (sel, txt) => {
    calls.push("type:" + sel + "=" + txt);
    return { ok: true };
  };
  cdpInput.trustedKeySeq = async (keys) => {
    calls.push("key:" + keys.join("+"));
    return { ok: true };
  };
  try {
    const r = await render.chain(
      [
        { action: "click", selector: "#open" },
        { action: "wait", ms: 1 },
        { action: "type", selector: "#q", text: "hello" },
        { action: "key_seq", keys: ["Enter"] },
      ],
      { gapMs: 0 },
    );
    expect(r.ok).toBe(true);
    expect(r.steps).toBe(4);
    expect(calls).toEqual(["click:#open", "type:#q=hello", "key:Enter"]);
  } finally {
    cdpInput.trustedClick = orig.c;
    cdpInput.trustedType = orig.t;
    cdpInput.trustedKeySeq = orig.k;
  }
});

test("R2: chain fails fast — stops at first failure and orders a WHOLE-chain rerun", async () => {
  const orig = cdpInput.trustedClick;
  let n = 0;
  cdpInput.trustedClick = async () => (++n === 2 ? { ok: false, reason: "not-found" } : { ok: true });
  try {
    const r = await render.chain(
      [
        { action: "click", selector: "a" },
        { action: "click", selector: "b" },
        { action: "click", selector: "c" },
      ],
      { gapMs: 0 },
    );
    expect(r.ok).toBe(false);
    expect(r.failedAt).toBe(1);
    expect(r.reason).toBe("not-found");
    expect(r.hint).toMatch(/WHOLE chain/);
    expect(r.results.length).toBe(2); // step c never ran
    expect(n).toBe(2);
  } finally {
    cdpInput.trustedClick = orig;
  }
});

test("R3: chain rejects empty / oversized / unknown steps with actionable reasons", async () => {
  expect((await render.chain([])).reason).toBe("steps-array-required");
  expect((await render.chain(new Array(13).fill({ action: "wait", ms: 0 }))).reason).toBe("max-12-steps");
  const bad = await render.chain([{ action: "teleport" }]);
  expect(bad.ok).toBe(false);
  expect(bad.reason).toMatch(/unknown-action:teleport/);
});

test("R4: freshNav guards the url (never throws)", async () => {
  expect((await render.freshNav()).ok).toBe(false);
  expect((await render.freshNav("javascript:alert(1)")).reason).toBe("url-required");
});

test("R5: waitSettled is fail-open with no CDP runtime (no throw, no hang)", async () => {
  const r = await render.waitSettled({ budgetMs: 1 });
  expect(r.ok).toBe(true);
  expect(r.budgetMs).toBe(500); // clamped to floor
});

test("R6: exactly three verbs exported (no accidental surface growth)", () => {
  expect(Object.keys(render).sort()).toEqual(["chain", "freshNav", "waitSettled"]);
});
