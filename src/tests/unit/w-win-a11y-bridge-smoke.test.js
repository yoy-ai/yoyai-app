// [re-anchor 2026-12-25 brian] desktop_verify added to permissionMap (desktopAutomation) -> smartClick/measuredMiss call-site lines 383->387, 415->422.
// w-win-a11y-bridge-smoke.test.js — Windows executor smoke row (orchestration audit 2026-12-05, item 3).
//
// WHY: src/tool-executor.js:157-159 wires the Windows path to WindowsA11yBridge
// (src/tools/a11y-bridge-windows.js, 644 lines: PowerShell + UIAutomation). Measured
// coverage before this file: the 5 tests that import the Windows bridge only touch
// isAvailable() / prewarm() / _diagnoseTree(). a11y-bridge.test.js:123 calls
// listWindows() on the MACOS bridge, not this one. So snapshot / find / click /
// type / getFocused / listWindows / findElement / dispose had ZERO runtime coverage,
// and nothing pinned that a non-Windows host fails CLOSED (never spawns powershell).
//
// What this pins (runs on every OS, never spawns a process):
//   W1 non-Windows host is fail-closed: every public call returns its empty answer
//      and zero PowerShell is ever spawned (macOS/CI must stay powershell-free)
//   W2 interface parity with the macOS bridge — scoped to what production consumers
//      actually call, plus an explicit, reviewable list of the mac-only divergence
//   W3 click/type without a snapshot return {success:false} — never throw, never click
//   W4 _flattenTree ref walk is the single owner for ref lookup (flat + nested)
//   W5 findElement: label match returns the element; no match returns null
//   W6 _psJson is the single fail-open owner: bad JSON -> fallback, never throws
//   W7 _runPowerShell worker failure with a non-timeout error falls back to spawn-per-call
//   W8 _runPowerShell worker TIMEOUT rethrows (busy != dead is decided by the caller)
//   W9 dispose() kills the worker and is idempotent
//   W10 executor source pin — the win32 branch binds WindowsA11yBridge (owner drift)
//
// RED on parent: this file does not exist.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WindowsA11yBridge = require("../../tools/a11y-bridge-windows");
const { A11yBridge: MacA11yBridge } = require("../../tools/a11y-bridge");

const EXECUTOR = path.resolve(__dirname, "..", "..", "tool-executor.js");
const A11Y_TOOLS = path.resolve(__dirname, "..", "..", "tool-handlers", "a11y-tools.js");
const NON_WINDOWS = process.platform !== "win32";

/** Build a bridge whose PowerShell transport is replaced by a recorder. */
function bridgeWithTransport(reply) {
  const b = new WindowsA11yBridge({ useWorker: false });
  const calls = [];
  b._spawnRun = async (script) => {
    calls.push(script);
    return typeof reply === "function" ? reply(script) : reply;
  };
  b._workerExec = async (script) => {
    calls.push(script);
    return typeof reply === "function" ? reply(script) : reply;
  };
  return { b, calls };
}

function publicMethods(proto) {
  return Object.getOwnPropertyNames(proto).filter(
    (n) => n !== "constructor" && !n.startsWith("_") && typeof proto[n] === "function",
  );
}

const SAMPLE_TREE = [
  {
    ref: "@e1",
    role: "Window",
    label: "Untitled - Notepad",
    position: [0, 0],
    size: [800, 600],
    children: [
      { ref: "@e5", role: "Edit", label: "Text Editor", position: [10, 10], size: [780, 500] },
      { ref: "@e9", role: "Button", label: "Save", position: [700, 560], size: [80, 30] },
    ],
  },
];

describe.skipIf(!NON_WINDOWS)("W1 non-Windows host — fail closed, never spawns PowerShell", () => {
  it("snapshot / getFocused return null and listWindows returns [] without a transport call", async () => {
    const { b, calls } = bridgeWithTransport('"SHOULD_NOT_BE_USED"');
    expect(await b.snapshot({ depth: 3 })).toBeNull();
    expect(await b.getFocused()).toBeNull();
    expect(await b.listWindows()).toEqual([]);
    expect(await b.findElement("anything")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("isAvailable() resolves false without probing", async () => {
    const { b, calls } = bridgeWithTransport("UIAutomation OK");
    expect(await b.isAvailable()).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("prewarm() resolves to a no-op and startKeepAlive() arms no timer", async () => {
    // prewarm() is `async` (a11y-bridge-windows.js:64) — it returns a Promise, so it must be awaited.
    const { b, calls } = bridgeWithTransport("PREWARM_OK");
    expect(await b.prewarm()).toEqual({ ok: false, reason: "worker-disabled" });
    expect(calls).toHaveLength(0);
    expect(b.startKeepAlive(30000)).toBe(false);
    expect(b._keepAliveTimer).toBeFalsy();
    b.stopKeepAlive();
  });
});

describe("W2 interface parity with the macOS bridge", () => {
  it("every bridge method a production consumer calls exists on the Windows bridge", () => {
    // Measured 2026-12-06 with `git grep` over non-test src. Row = method <- call sites.
    const REQUIRED = [
      "snapshot", // a11y-tools.js / executor-a11y-family.js / tool-executor.js
      "click", // a11y-tools.js / executor-a11y-family.js
      "type", // a11y-tools.js / executor-a11y-family.js
      "find", // a11y-tools.js
      "getFocused", // executor-a11y-family.js
      "listWindows", // a11y-tools.js
      "findElement", // a11y-tools.js
      "isAvailable", // a11y-tools.js / executor-a11y-family.js
      "dispose", // executor-a11y-family.js
    ];
    const winProto = WindowsA11yBridge.prototype;
    const missing = REQUIRED.filter((m) => typeof winProto[m] !== "function");
    expect(missing, `Windows bridge is missing consumer-called methods: ${missing.join(", ")}`).toEqual([]);
  });

  it("KNOWN GAP (documented, not yet fixed) — the exact set of macOS-only bridge methods", () => {
    // This pin makes the divergence VISIBLE and REVIEWABLE. It is a true statement about
    // the code today. Whoever closes the gap must move the method out of this list — the
    // test fails on both an accidental ADD and an accidental REMOVE.
    const macMethods = publicMethods(MacA11yBridge.prototype);
    const winMethods = new Set(publicMethods(WindowsA11yBridge.prototype));
    const macOnly = macMethods.filter((m) => !winMethods.has(m));
    expect(macOnly.sort()).toEqual([
      "getCacheStats",
      "getPermissionHint",
      "measuredMiss",
      "record",
      "replay",
      "smartClick",
      "suggestMatches",
    ]);
  });

  it("unguarded smartClick / measuredMiss call sites are counted exactly (the Windows bridge has neither)", () => {
    // a11y-tools.js calls smartClick (L415) and measuredMiss (L383) straight on
    // `this._a11yBridge` with no `typeof` guard. On win32 that object is WindowsA11yBridge,
    // so those calls are a TypeError. Pin the CURRENT number so a fix (adding a guard or
    // adding the method) is a deliberate, reviewed change.
    const src = fs.readFileSync(A11Y_TOOLS, "utf8");
    const lines = src.split("\n");
    const unguarded = [];
    lines.forEach((line, i) => {
      const m = line.match(/this\._a11yBridge\.(smartClick|measuredMiss|suggestMatches)\(/);
      if (!m) return;
      if (/typeof\s+this\._a11yBridge\.\w+\s*===?\s*["']function["']/.test(line)) return;
      unguarded.push(`${i + 1}:${m[1]}`);
    });
    expect(unguarded.sort()).toEqual(["387:measuredMiss", "422:smartClick"]);
  });
});

describe("W3 click / type without a snapshot fail closed", () => {
  it("both return {success:false} and never reach the transport", async () => {
    const { b, calls } = bridgeWithTransport("CLICKED 0 0");
    const c = await b.click("@e5");
    const t = await b.type("@e5", "hello");
    expect(c.success).toBe(false);
    expect(c.error).toMatch(/snapshot/i);
    expect(t.success).toBe(false);
    expect(t.error).toMatch(/snapshot/i);
    expect(calls).toHaveLength(0);
  });
});

describe("W4 _flattenTree — single owner for ref lookup", () => {
  it("flattens nested refs in document order and ignores ref-less nodes", () => {
    const b = new WindowsA11yBridge({ useWorker: false });
    const flat = b._flattenTree(SAMPLE_TREE);
    expect(flat.map((e) => e.ref)).toEqual(["@e1", "@e5", "@e9"]);
  });

  it("handles null / empty input without throwing", () => {
    const b = new WindowsA11yBridge({ useWorker: false });
    expect(b._flattenTree(null)).toEqual([]);
    expect(b._flattenTree([])).toEqual([]);
    expect(b._flattenTree([{ label: "no ref here" }])).toEqual([]);
  });
});

describe("W5 findElement — label match", () => {
  it("returns the matching element for a case-insensitive label substring", async () => {
    const { b } = bridgeWithTransport(JSON.stringify(SAMPLE_TREE));
    b._isWindows = true; // snapshot() returns null unless the bridge thinks it is on Windows (L315)
    const el = await b.findElement("save");
    expect(el).toMatchObject({ ref: "@e9", role: "Button", label: "Save" });
  });

  it("returns null when nothing matches", async () => {
    const { b } = bridgeWithTransport(JSON.stringify(SAMPLE_TREE));
    b._isWindows = true;
    expect(await b.findElement("does-not-exist")).toBeNull();
  });
});

describe("W6 _psJson — single fail-open owner", () => {
  it("parses valid JSON", async () => {
    const { b } = bridgeWithTransport('{"role":"Edit","label":"x"}');
    expect(await b._psJson("x", "site", "FALLBACK")).toEqual({ role: "Edit", label: "x" });
  });

  it("returns the fallback on bad JSON and records the swallow", async () => {
    const { b } = bridgeWithTransport("not json at all");
    const before = b._swallowedCount || 0;
    expect(await b._psJson("x", "list-windows", [])).toEqual([]);
    expect(b._swallowedCount).toBe(before + 1);
    expect(b._swallowedLast).toContain("list-windows");
  });

  it("returns the fallback when the transport throws", async () => {
    const { b } = bridgeWithTransport(() => {
      throw new Error("powershell exploded");
    });
    expect(await b._psJson("x", "get-focused", null)).toBeNull();
  });
});

describe("W7 / W8 _runPowerShell — worker failure ladder", () => {
  it("W7 non-timeout worker error falls back to spawn-per-call", async () => {
    const { b } = bridgeWithTransport("FALLBACK_OK");
    b._isWindows = true;
    b._useWorker = true;
    b._workerExec = async () => {
      throw new Error("worker pipe closed");
    };
    expect(await b._runPowerShell("Write-Output 1")).toBe("FALLBACK_OK");
  });

  it("W8 worker TIMEOUT rethrows — never masked by the fallback", async () => {
    const { b } = bridgeWithTransport("FALLBACK_OK");
    b._isWindows = true;
    b._useWorker = true;
    b._workerExec = async () => {
      const e = new Error("a11y worker timeout after 8000ms");
      e.yoyTimeout = true;
      throw e;
    };
    await expect(b._runPowerShell("Write-Output 1")).rejects.toThrow(/timeout/i);
  });
});

describe("W9 dispose — kills the worker, idempotent", () => {
  it("clears the worker slot and is safe to call twice", () => {
    const b = new WindowsA11yBridge({ useWorker: false });
    let killed = 0;
    b._worker = {
      proc: {
        kill: () => {
          killed += 1;
        },
        exitCode: null,
      },
      busy: false,
    };
    b.dispose();
    b.dispose();
    expect(b._worker).toBeNull();
    expect(killed).toBe(1);
  });

  it("a worker whose kill() throws is still cleared", () => {
    const b = new WindowsA11yBridge({ useWorker: false });
    b._worker = {
      proc: {
        kill: () => {
          throw new Error("ESRCH");
        },
        exitCode: null,
      },
      busy: false,
    };
    expect(() => b.dispose()).not.toThrow();
    expect(b._worker).toBeNull();
  });
});

describe("W10 executor source pin — win32 branch binds WindowsA11yBridge", () => {
  it("tool-executor.js requires a11y-bridge-windows on win32 and a11y-bridge elsewhere", () => {
    const src = fs.readFileSync(EXECUTOR, "utf8");
    expect(src).toMatch(/process\.platform === "win32"[\s\S]{0,200}require\("\.\/tools\/a11y-bridge-windows"\)/);
    expect(src).toMatch(/require\("\.\/tools\/a11y-bridge"\)\.A11yBridge/);
  });
});
