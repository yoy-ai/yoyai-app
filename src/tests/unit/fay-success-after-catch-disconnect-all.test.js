"use strict";
/**
 * [code-review:success-after-catch 2026-11-23] /manage/link {action:"disconnect-all"}
 *
 * BUG (origin/main @ e4c1035f1, src/chatroom-init.js:406-413):
 *
 *   for (const d of devices) {
 *     try { ctx.yoyLinkHandler.disconnectDevice(d.id || d); }
 *     catch (e) { console.warn("[main:3413]", e); }   // <-- swallowed
 *   }
 *   return { success: true, disconnected: devices.length };   // <-- over-report
 *
 * A throw from disconnectDevice means that phone is STILL CONNECTED, yet the
 * handler counted it as disconnected and answered success:true. A caller that
 * pressed “disconnect all phones” was told every device was cut off while the
 * thrower stayed live — a user-feelable lie, not a cosmetic one.
 *
 * CONTRACT PINNED HERE (executes the SHIPPED bytes, not a copy):
 *   1. every device disconnects            -> success:true, disconnected === total
 *   2. one device throws                   -> success:false, disconnected = the
 *                                             devices that really did disconnect,
 *                                             `failed` names them, error non-empty
 *   3. zero devices                        -> success:true, disconnected:0
 *   4. the reporting shape never claims a
 *      disconnect it did not perform
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const PART = path.resolve(__dirname, "../../chatroom-init.js");
const SRC = fs.readFileSync(PART, "utf8");

// Pull the real disconnect-all branch out of the shipped file.
function extractBranch() {
  const start = SRC.indexOf('if (action === "disconnect-all") {');
  if (start < 0) throw new Error("disconnect-all branch not found in chatroom-init.js");
  let depth = 0;
  let i = SRC.indexOf("{", start);
  const from = i;
  for (; i < SRC.length; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}") {
      depth--;
      if (depth === 0) return SRC.slice(from, i + 1);
    }
  }
  throw new Error("unbalanced braces in disconnect-all branch");
}

const BRANCH = extractBranch();

function runBranch(devices, { throwing = [] } = {}) {
  const calls = [];
  const ctx = {
    yoyLinkHandler: {
      connectedDevices: devices,
      disconnectDevice(id) {
        if (throwing.includes(id)) throw new Error("socket hangup for " + id);
        calls.push(id);
      },
    },
  };
  const body = `(function(ctx, action){\n${BRANCH}\n})`;
  const fn = vm.runInNewContext(body, { console });
  return { result: fn(ctx, "disconnect-all"), calls };
}

describe("chatroom-init /manage/link disconnect-all — no success-after-catch", () => {
  test("all devices disconnect -> success:true with a true count", () => {
    const { result, calls } = runBranch([{ id: "a" }, { id: "b" }, { id: "c" }]);
    expect(result.success).toBe(true);
    expect(result.disconnected).toBe(3);
    expect(result.total).toBe(3);
    expect(calls).toEqual(["a", "b", "c"]);
  });

  test("a throwing device is NOT counted and the call does not claim success", () => {
    const { result, calls } = runBranch([{ id: "a" }, { id: "b" }, { id: "c" }], {
      throwing: ["b"],
    });
    // the regression: origin/main answered success:true, disconnected:3
    expect(result.success).toBe(false);
    expect(result.disconnected).toBe(2);
    expect(result.total).toBe(3);
    expect(result.failed).toEqual(["b"]);
    expect(typeof result.error).toBe("string");
    expect(result.error.length).toBeGreaterThan(0);
    expect(calls).toEqual(["a", "c"]);
  });

  test("every device throws -> success:false, disconnected:0 (never devices.length)", () => {
    const { result } = runBranch([{ id: "a" }, { id: "b" }], { throwing: ["a", "b"] });
    expect(result.success).toBe(false);
    expect(result.disconnected).toBe(0);
    expect(result.failed).toEqual(["a", "b"]);
  });

  test("zero devices -> success:true, disconnected:0", () => {
    const { result } = runBranch([]);
    expect(result.success).toBe(true);
    expect(result.disconnected).toBe(0);
    expect(result.total).toBe(0);
  });

  test("the shipped branch no longer returns success:true straight after the catch", () => {
    const catchIdx = BRANCH.indexOf("catch (e)");
    expect(catchIdx).toBeGreaterThan(-1);
    const afterCatch = BRANCH.slice(catchIdx);
    // the literal over-report pattern must be gone
    expect(afterCatch).not.toMatch(
      /catch[\s\S]*?\}\s*\}\s*return\s*\{\s*success:\s*true,\s*disconnected:\s*devices\.length/,
    );
    expect(BRANCH).toMatch(/if \(failed\.length\)/);
  });
});
