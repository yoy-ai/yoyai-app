/**
 * D27 — block_run return-contract hardening (fail-first)
 *
 * Finding D27-F001 (P2): _preview() called JSON.stringify() UNGUARDED on every
 * SUCCESSFUL step result inside executeBlock(). A non-JSON-serializable result
 * (circular reference, BigInt) made executeBlock() REJECT its promise instead of
 * returning the documented {success, summary, results} contract — and it did so
 * AFTER earlier steps had already executed, so the honest partial report was
 * lost entirely. Observed (pre-fix): both cases threw
 *   TypeError: Converting circular structure to JSON
 *   TypeError: Do not know how to serialize a BigInt
 */
"use strict";

const path = require("path");
const { executeBlock } = require(path.join(__dirname, "..", "..", "tools", "block-run.js"));

const A = (tool, args = {}) => ({ tool, args });

describe("D27 block_run preview / return contract", () => {
  test("D27-F001a: circular-reference result must NOT reject — contract returned, step ok", async () => {
    const circ = { success: true, name: "session" };
    circ.self = circ;

    const r = await executeBlock({ purpose: "t", actions: [A("read_file", { path: "/x" })] }, async () => circ);

    expect(r).toBeTruthy();
    expect(r.success).toBe(true);
    expect(r.results[0].status).toBe("ok");
    expect(typeof r.summary).toBe("string");
  });

  test("D27-F001b: BigInt result must NOT reject (serialized safely)", async () => {
    const r = await executeBlock({ purpose: "t", actions: [A("read_file", { path: "/x" })] }, async () => ({
      success: true,
      bytes: 9007199254740993n,
    }));

    expect(r).toBeTruthy();
    expect(r.success).toBe(true);
    expect(r.results[0].status).toBe("ok");
  });

  test("D27-F001c: honest partial report survives a later non-serializable result", async () => {
    const circ = { success: true };
    circ.me = circ;
    const ran = [];

    const r = await executeBlock(
      {
        purpose: "t",
        on_fail: "continue",
        actions: [A("save_file", { path: "/tmp/a" }), A("read_file", { path: "/x" })],
      },
      async (t) => {
        ran.push(t);
        return t === "read_file" ? circ : { success: true };
      },
    );

    expect(ran).toEqual(["save_file", "read_file"]);
    expect(r.success).toBe(true); // both steps genuinely succeeded
    expect(r.results.map((x) => x.status)).toEqual(["ok", "ok"]);
    expect(r.summary).toMatch(/2\/2/);
  });

  test("D27-F001d: serializable previews are unchanged (no behaviour drift)", async () => {
    const r = await executeBlock({ purpose: "t", actions: [A("read_file", { path: "/x" })] }, async () => ({
      success: true,
      content: "hello",
    }));
    expect(r.results[0].note).toBe('{"success":true,"content":"hello"}');
  });
});
