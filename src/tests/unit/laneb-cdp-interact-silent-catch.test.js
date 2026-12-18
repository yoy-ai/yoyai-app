/**
 * [LaneB 2026-11-10] Pin tests — cdp-interact W8 insertText fast-path verify silent catch (Bible §5).
 *
 * Pins the fix against regression (someone re-silencing the catch at :191):
 *   - verify failure counts + warn-once (degradation visible)
 *
 * Fail-open semantics pinned EXACTLY (zero change):
 *   - verify throw still falls back to per-char keystrokes (typing guaranteed)
 *   - even if EVERY keystroke also fails, function returns a result — never throws
 *   - result shape unchanged ({...base, combobox:true, ...})
 *   - happy path pays zero visibility tax (accepted fast path → no warn)
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require_ = createRequire(import.meta.url);
const CDP_INTERACT = "../../tools/cdp-interact";

function freshModule() {
  delete require_.cache[require_.resolve(CDP_INTERACT)];
  delete require_.cache[require_.resolve("../../tools/cdp-state")];
  const cdpState = require_("../../tools/cdp-state");
  const mod = require_(CDP_INTERACT);
  return { cdpState, mod };
}

function makeStubs({ insertTextThrows = false, keyEventsThrow = false, acceptedValue = null } = {}) {
  const inputCalls = [];
  const inputStub = {
    insertText: async () => {
      if (insertTextThrows) throw new Error("Input.insertText rejected");
    },
    dispatchKeyEvent: async (ev) => {
      inputCalls.push(ev.type);
      if (keyEventsThrow) throw new Error("key event lost");
    },
  };
  const runtimeStub = {
    evaluate: async ({ expression }) => {
      if (expression.includes("el.value != null")) {
        return { result: { value: acceptedValue != null ? acceptedValue : "" } };
      }
      if (expression.includes("MutationObserver")) {
        return { result: { value: "[]" } }; // no suggestion list
      }
      return { result: { value: "null" } };
    },
  };
  return { inputStub, runtimeStub, inputCalls };
}

async function captureWarn(fn) {
  const orig = console.warn;
  const calls = [];
  console.warn = (...a) => calls.push(a.join(" "));
  try {
    return { calls, result: await fn() };
  } finally {
    console.warn = orig;
  }
}

describe("[LaneB] cdp-interact insertText fast-path verify visibility", () => {
  it("verify failure → per-char fallback engaged, counted, warned once (fail-open return shape)", async () => {
    const { cdpState, mod } = freshModule();
    const { inputStub, runtimeStub, inputCalls } = makeStubs({ insertTextThrows: true });
    cdpState.set("_cdpRuntime", runtimeStub);
    cdpState.set("_cdpInput", inputStub);

    const { calls, result } = await captureWarn(() =>
      mod._typeRealAndSelect("#origin", "AB", { ok: true, value: "AB" }),
    );

    // fail-open: typing path completed, structured result, never threw
    expect(result.combobox).toBe(true);
    expect(result.comboboxOptions).toBe(0);
    expect(result.warning).toContain("no suggestion list");

    // degradation visible: counter + warn-once, message names the fallback
    expect(mod.__laneBCounters().insertVerifyErrors).toBe(1);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("per-char fallback");

    // per-char fallback genuinely engaged (keydown/keyup pairs)
    expect(inputCalls.filter((t) => t === "keyDown").length).toBeGreaterThanOrEqual(2);

    // SECOND failure: counter keeps counting, warn stays once-per-process
    const second = await captureWarn(() => mod._typeRealAndSelect("#origin", "AB", { ok: true, value: "AB" }));
    expect(mod.__laneBCounters().insertVerifyErrors).toBe(2);
    expect(second.calls.length).toBe(0);
    expect(second.result.combobox).toBe(true); // still fail-open
  });

  it("fail-open hard pin: verify AND every keystroke failing still returns — never throws", async () => {
    const { cdpState, mod } = freshModule();
    const { inputStub, runtimeStub } = makeStubs({ insertTextThrows: true, keyEventsThrow: true });
    cdpState.set("_cdpRuntime", runtimeStub);
    cdpState.set("_cdpInput", inputStub);

    const { result } = await captureWarn(() => mod._typeRealAndSelect("#q", "AB", { ok: true, value: "AB" }));
    expect(result.combobox).toBe(true);
    expect(mod.__laneBCounters().insertVerifyErrors).toBe(1);
  });

  it("happy path (fast path accepted) → zero visibility tax: no warn, counter 0", async () => {
    const { cdpState, mod } = freshModule();
    const { inputStub, runtimeStub, inputCalls } = makeStubs({ acceptedValue: "AB" });
    cdpState.set("_cdpRuntime", runtimeStub);
    cdpState.set("_cdpInput", inputStub);

    const { calls, result } = await captureWarn(() =>
      mod._typeRealAndSelect("#origin", "AB", { ok: true, value: "AB" }),
    );
    expect(calls.length).toBe(0);
    expect(mod.__laneBCounters().insertVerifyErrors).toBe(0);
    expect(inputCalls.length).toBe(0); // per-char loop never engaged
    expect(result.combobox).toBe(true); // source-level warning about empty list is pre-existing behavior
  });
});
