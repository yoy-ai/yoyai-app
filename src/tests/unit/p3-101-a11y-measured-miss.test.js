/**
 * p3-101-a11y-measured-miss.test.js — [P3-101 2026-10-30]
 *
 * An a11y_find miss used to answer with the caller's own guess echoed back:
 *   Element not found: "Replace payment method"
 *   hint: "Try a11y_snapshot first to see all available elements."
 * …i.e. the agent had to spend an extra round-trip snapshotting the very screen
 * the failed match was already computed from, and in practice it just re-guessed
 * the name. Fleet failure-log evidence (GraceRoy, 2026-10-29T13:54Z → 13:56Z):
 *
 *   13:54:06  a11y_find  Element not found: "Replace payment method"
 *   13:54:06  a11y_find  Element not found: "Add payment method"
 *   13:54:30  a11y_find  Element not found: "payment method"
 *   13:56:02  a11y_find  Element not found: "Card number"
 *   13:56:02  a11y_find  Element not found: "Expiry"
 *
 * Five misses, five guesses, zero information returned. Now the miss is
 * MEASURED: the same tree is walked for the labels that really exist and the
 * nearest ones come back verbatim in the error + hint.
 */
const os = require("os");
const path = require("path");

const { A11yBridge } = require("../../tools/a11y-bridge");
const { ToolExecutor } = require("../../tool-executor");

// The payment form GraceRoy was actually staring at. Note there is no element
// whose label is "Replace payment method" — the real affordances are labelled
// "Payment method" / "Add payment method".
const PAYMENT_TREE = {
  role: "AXWindow",
  label: "Payment",
  children: [
    {
      role: "AXGroup",
      label: "",
      children: [
        { role: "AXStaticText", label: "Saved payment methods" },
        { role: "AXPopUpButton", label: "Payment method", value: "Visa ending 4242" },
        { role: "AXButton", label: "Add payment method" },
        { role: "AXButton", label: "Remove" },
        { role: "AXTextField", label: "Card number" },
        { role: "AXTextField", label: "Expiry" },
      ],
    },
  ],
};

function fakeBridge(tree = PAYMENT_TREE) {
  const bridge = new A11yBridge({ helperPath: "/bin/echo" });
  bridge.snapshotCalls = 0;
  bridge.snapshot = async () => {
    bridge.snapshotCalls++;
    return tree;
  };
  return bridge;
}

describe("P3-101 — query tokenizer keys on the distinctive words", () => {
  test("UI noise is dropped", () => {
    expect(A11yBridge._queryTokens("Save button on Partner Center packages page")).toEqual([
      "save",
      "partner",
      "center",
      "packages",
    ]);
  });

  test("CJK survives whole (no word boundaries to split on)", () => {
    const toks = A11yBridge._queryTokens("顯示方式 > 開啟");
    expect(toks.length).toBeGreaterThan(0);
    expect(toks.join("")).toContain("開啟");
  });

  test("stopword-only / empty query yields no tokens (no wasted snapshot)", () => {
    expect(A11yBridge._queryTokens("the button")).toEqual([]);
    expect(A11yBridge._queryTokens("")).toEqual([]);
    expect(A11yBridge._queryTokens(null)).toEqual([]);
  });
});

describe("P3-101 — bridge measures the live tree on a miss", () => {
  test("returns real on-screen labels, interactive first", async () => {
    const bridge = fakeBridge();
    const near = await bridge.suggestMatches("Replace payment method");
    const labels = near.map((n) => n.label);
    expect(labels).toContain("Payment method");
    expect(labels).toContain("Add payment method");
    // The pop-up ("Payment method") matches both tokens and is interactive.
    expect(labels[0]).toBe("Payment method");
    // Interactive affordances outrank static text that merely mentions the word.
    expect(labels.indexOf("Add payment method")).toBeLessThan(labels.indexOf("Saved payment methods"));
  });

  test("role is humanised for the agent, not raw AX", async () => {
    const near = await fakeBridge().suggestMatches("payment method");
    expect(near[0].role).toBe("pop up button");
  });

  test("label cap is respected (default 3, hard max 8)", async () => {
    expect((await fakeBridge().suggestMatches("payment")).length).toBeLessThanOrEqual(3);
    expect((await fakeBridge().suggestMatches("payment", { limit: 99 })).length).toBeLessThanOrEqual(8);
  });

  test("CJK normalisation hits the real label", async () => {
    const tree = { role: "AXWindow", label: "Prefs", children: [{ role: "AXButton", label: "顯示方式：開啟" }] };
    const near = await fakeBridge(tree).suggestMatches("顯示方式 > 開啟");
    expect(near.map((n) => n.label)).toContain("顯示方式：開啟");
  });

  test("no match at all -> empty list (never invents a label)", async () => {
    expect(await fakeBridge().suggestMatches("Hyperdrive warp core")).toEqual([]);
  });

  test("snapshot throwing does not throw out of diagnostics", async () => {
    const bridge = new A11yBridge({ helperPath: "/bin/echo" });
    bridge.snapshot = async () => {
      throw new Error("helper exploded");
    };
    await expect(bridge.suggestMatches("payment method")).resolves.toEqual([]);
    expect(await bridge.measuredMiss("payment method")).toEqual({ near: [], text: "", hint: "" });
  });

  test("measuredMiss composes the one-line measurement", async () => {
    const miss = await fakeBridge().measuredMiss("Replace payment method");
    expect(miss.text).toContain('pop up button "Payment method"');
    expect(miss.hint).toMatch(/MEASURED/);
  });
});

describe("P3-101 — a11y_find surfaces the measurement", () => {
  function executorWith(bridge) {
    const ex = new ToolExecutor({ dataDir: path.join(os.tmpdir(), "p3-101-a11y") });
    ex._a11yBridge = bridge;
    return ex;
  }

  test("miss error names what is on screen right now", async () => {
    const bridge = fakeBridge();
    bridge.findElement = async () => null;
    const res = await executorWith(bridge)._a11yFind({ description: "Replace payment method" });
    expect(res.success).toBe(false);
    expect(res.error).toContain('Element not found: "Replace payment method"');
    expect(res.error).toContain("On screen right now:");
    expect(res.error).toContain('pop up button "Payment method"');
    expect(res.hint).toMatch(/MEASURED/);
    // Still offers the vision escape hatch.
    expect(res.fallback).toBeTruthy();
  });

  test("waited-Nms reporting survives the new suffix", async () => {
    const bridge = fakeBridge();
    bridge.findElement = async () => null;
    const res = await executorWith(bridge)._a11yFind({ description: "ZZZ nope", timeoutMs: 300 });
    expect(res.error).toMatch(/\(waited \d+ms\)/);
  });

  test("legacy hint preserved when the bridge cannot measure", async () => {
    const ex = executorWith({ findElement: async () => null, tccBlocked: false });
    const res = await ex._a11yFind({ description: "Replace payment method" });
    expect(res.error).toBe('Element not found: "Replace payment method"');
    expect(res.hint).toBe("Try a11y_snapshot first to see all available elements.");
  });

  test("success path is untouched (no snapshot tax on a hit)", async () => {
    const bridge = fakeBridge();
    bridge.findElement = async () => ({ ref: "@e7", role: "AXButton", label: "Add payment method" });
    const res = await executorWith(bridge)._a11yFind({ description: "Add payment method" });
    expect(res.success).toBe(true);
    expect(res.ref).toBe("@e7");
    expect(bridge.snapshotCalls).toBe(0);
  });
});
