"use strict";
/**
 * [W-INPUT 2026-10-23] cdp-input.js — trusted input engine unit tests
 * WEAPONS-ARSENAL-v2 P0-W1. Mocks the cdp-state seam; verifies:
 *  - trustedClick: shadow-piercing resolve → move/press/release at center
 *  - trustedClickCoords: raw coords + double-click sequence
 *  - trustedType: insertText path + React native-setter rescue
 *  - trustedKeySeq: ordered keyDown/keyUp
 *  - fail-open: no input session → {ok:false, fallback:"dom"}
 */
const path = require("path");
// vitest globals mode (same as browser-governance-tools.test.js)

const SRC = path.resolve(__dirname, "../../tools");
const cdpState = require(path.join(SRC, "cdp-state.js"));

function mockPage(rect) {
  // element center returned by _resolveCenter's page eval (CDP envelope shape)
  const val = (expression) => {
    if (expression.includes("deepQuery")) {
      if (expression.includes("scrollIntoView")) return JSON.stringify(rect);
      if (expression.includes(".value") && expression.includes("slice(0,200)")) return "landed";
      return JSON.stringify(rect);
    }
    return "ok";
  };
  return { evaluate: async ({ expression }) => ({ result: { value: val(expression) } }) };
}

function mockInput() {
  const calls = [];
  return {
    calls,
    dispatchMouseEvent: async (p) => {
      calls.push(["mouse", p.type, p.x, p.y, p.clickCount, p.button]);
    },
    dispatchKeyEvent: async (p) => {
      calls.push(["key", p.type, p.key]);
    },
    insertText: async (p) => {
      calls.push(["insert", p.text]);
    },
  };
}

function loadEngine(page, input) {
  cdpState.set("_cdpRuntime", page);
  cdpState.set("_cdpInput", input);
  delete require.cache[require.resolve(path.join(SRC, "cdp-input.js"))];
  return require(path.join(SRC, "cdp-input.js"));
}

test("W1: trustedClick — hover→press→release at element center (isTrusted pipeline)", async () => {
  const input = mockInput();
  const engine = loadEngine(
    mockPage({ ok: true, x: 320, y: 240, w: 100, h: 40, tag: "button", text: "Add domain" }),
    input,
  );
  const r = await engine.trustedClick("button.add-domain");
  expect(r.ok).toBe(true);
  expect(r.trusted).toBe(true);
  const seq = input.calls.filter((c) => c[0] === "mouse").map((c) => c[1]);
  expect(seq).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
  const press = input.calls.find((c) => c[1] === "mousePressed");
  expect(press[2]).toBe(320); // center X
  expect(press[3]).toBe(240); // center Y
});

test("W2: trustedClick — element resolution pierces shadow roots", async () => {
  let sawExpression = "";
  const page = {
    evaluate: async ({ expression }) => {
      sawExpression = expression;
      return JSON.stringify({ ok: true, x: 10, y: 10, w: 10, h: 10, tag: "div", text: "" });
    },
  };
  const engine = loadEngine(page, mockInput());
  await engine.trustedClick("#in-shadow");
  expect(sawExpression).toContain("shadowRoot"); // deep-query walk included
});

test("W3: trustedClickCoords — double click sends clickCount 2 pair", async () => {
  const input = mockInput();
  const engine = loadEngine(mockPage({ ok: true }), input);
  const r = await engine.trustedClickCoords(500, 700, { double: true });
  expect(r.ok).toBe(true);
  const presses = input.calls.filter((c) => c[1] === "mousePressed");
  expect(presses.length).toBe(2);
  expect(presses.every((p) => p[4] === 2)).toBe(true);
});

test("W4: trustedType — insertText fires after trusted focus", async () => {
  const input = mockInput();
  // value check returns the typed text → landed
  const page = {
    evaluate: async ({ expression }) => ({
      result: {
        value:
          expression.includes(".value") && expression.includes("slice(0,200)")
            ? "你好 world"
            : expression.includes("scrollIntoView")
              ? JSON.stringify({ ok: true, x: 5, y: 5, w: 50, h: 20, tag: "input", text: "" })
              : "ok",
      },
    }),
  };
  const engine = loadEngine(page, input);
  const r = await engine.trustedType("input[name=q]", "你好 world");
  expect(r.ok).toBe(true);
  expect(r.method).toBe("insertText");
  expect(input.calls.some((c) => c[0] === "insert" && c[1] === "你好 world")).toBe(true);
});

test("W5: trustedKeySeq — ordered keyDown/keyUp per key", async () => {
  const input = mockInput();
  const engine = loadEngine(mockPage({ ok: true }), input);
  const r = await engine.trustedKeySeq(["Enter", "Tab"]);
  expect(r.ok).toBe(true);
  expect(r.sent).toBe(2);
  const keys = input.calls.filter((c) => c[0] === "key").map((c) => c[2]);
  expect(keys).toEqual(["Enter", "Enter", "Tab", "Tab"]);
});

test("W6: fail-open — no input session returns fallback dom, never throws", async () => {
  const engine = loadEngine(mockPage({ ok: true, x: 1, y: 1, w: 5, h: 5 }), null);
  cdpState.set("_cdpInput", null);
  const r = await engine.trustedClick("button");
  expect(r.ok).toBe(false);
  expect(r.fallback).toBe("dom");
});

test("W7: not-found selector returns actionable reason", async () => {
  const page = {
    evaluate: async () => ({ result: { value: JSON.stringify({ ok: false, reason: "not-found" }) } }),
  };
  const engine = loadEngine(page, mockInput());
  const r = await engine.trustedClick(".does-not-exist");
  expect(r.ok).toBe(false);
  expect(r.reason).toBe("not-found");
});

// ── [W-VERIFY 2026-10-24] state-diff verification ────────
function snapshotPage(seq) {
  // seq: array of snapshots returned in order (before, after)
  let i = 0;
  return {
    evaluate: async ({ expression }) => {
      if (expression.includes('querySelectorAll("*")')) {
        const s = seq[Math.min(i++, seq.length - 1)];
        return { result: { value: JSON.stringify(s) } };
      }
      return {
        result: { value: JSON.stringify({ ok: true, x: 100, y: 100, w: 20, h: 20, tag: "button", text: "Go" }) },
      };
    },
  };
}

test("W8: verify:true — no state change ⇒ MISS warning (never silent success)", async () => {
  const same = { u: "https://a.test/x", t: "hello", n: 100 };
  const engine = loadEngine(snapshotPage([same, same]), mockInput());
  const r = await engine.trustedClick("button", { verify: true, verifySettleMs: 1 });
  expect(r.ok).toBe(true);
  expect(r.verify.verified).toBe(false);
  expect(r.warning).toMatch(/MISS/);
});

test("W9: verify:true — URL change ⇒ verified", async () => {
  const before = { u: "https://a.test/x", t: "hello", n: 100 };
  const after = { u: "https://a.test/y", t: "hello", n: 100 };
  const engine = loadEngine(snapshotPage([before, after]), mockInput());
  const r = await engine.trustedClick("button", { verify: true, verifySettleMs: 1 });
  expect(r.verify.verified).toBe(true);
  expect(r.verify.urlChanged).toBe(true);
  expect(r.warning).toBeUndefined();
});

test("W10: verify:true — coords click gains verify too", async () => {
  const before = { u: "https://a.test/x", t: "a", n: 50 };
  const after = { u: "https://a.test/x", t: "a", n: 50 };
  const engine = loadEngine(snapshotPage([before, after]), mockInput());
  const r = await engine.trustedClickCoords(10, 20, { verify: true, verifySettleMs: 1 });
  expect(r.ok).toBe(true);
  expect(r.verify.verified).toBe(false);
  expect(r.warning).toMatch(/coordinates/);
});
