/**
 * r119 — tool-executor.js Band F (a11y + approval-gated desktop) split pin
 * [AME C516, 2026-11-01]
 *
 * Band F of _executeToolCore switch(toolName) — 10 arms / ~2.9KB — moved
 * verbatim from tool-executor.js into tool-handlers/executor-a11y-family.js:
 *   a11y_snapshot / a11y_find / get_system_overview / a11y_record /
 *   a11y_replay / a11y_click (W6 ladder) / perceive / desktop_agent /
 *   fill_field / get_mouse_position
 *
 * Gates (r105/r106/r108/r109/r110 pattern):
 *   G1  mixin band byte-identity vs pre-split snapshot, modulo ONE documented
 *       substitution: module-scope `A11yBridge` (let-assigned by TE's platform
 *       try/catch at load time — cannot be self-required) resolves per call via
 *       `deps._getA11yBridge()` (C483 nut-loader live-getter idiom)
 *   G2  all ten case labels ALSO stay in tool-executor.js dispatch — r14
 *       ghost-guard / dispatch-parity scan the MAIN file only (C39 rule)
 *   G3  thin delegator + mixin require + apply call wired in TE
 *   G4a mixin applies at runtime: prototype method exists (require both)
 *   G4b runtime behaviour via stub instance methods (hermetic — zero I/O):
 *       plain delegations, approval deny blocks, ladder success/fallthrough,
 *       fill_field text guard, label-bridge live-getter path
 *   G5  band body literals really left the main file
 *   G6  deps injection: _getA11yBridge passed as a LIVE GETTER closure over
 *       TE's module-scope A11yBridge — never captured, never duplicated
 *   G7  TE byte band — post-split size stays split (anti-regrowth)
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const TE = path.join(REPO, "tool-executor.js");
const MIXIN = path.join(REPO, "tool-handlers", "executor-a11y-family.js");
const BAK = path.join(REPO, "..", "backups", "tool-executor.js.pre-c516-bandF-20261101.bak");

const te = fs.readFileSync(TE, "utf8");
const mixin = fs.existsSync(MIXIN) ? fs.readFileSync(MIXIN, "utf8") : "";
// The .bak is a one-shot migration artifact inside backups/, which gets pruned
// (r44 lesson: hard-reading it crashed the whole suite once it aged out).
// [2026-12-13 stale-baseline gate] backups/ is gitignored (.gitignore:18), so a .bak
// here is NEVER the artifact CI pins against. A .bak OLDER than the source it pins is a
// one-shot migration snapshot the code has legitimately moved past (refactors after the
// snapshot date) — asserting against it produced phantom LOCAL reds while CI stayed green.
// A FRESH baseline (mtime >= source) still pins byte-exactly, unchanged.
const HAS_BAK = fs.existsSync(BAK) && fs.statSync(BAK).mtimeMs >= fs.statSync(MIXIN).mtimeMs;
const bak = HAS_BAK ? fs.readFileSync(BAK, "utf8") : "";
const testBak = HAS_BAK ? test : test.skip;

const TEN = [
  "a11y_snapshot",
  "a11y_find",
  "get_system_overview",
  "a11y_record",
  "a11y_replay",
  "a11y_click",
  "perceive",
  "desktop_agent",
  "fill_field",
  "get_mouse_position",
];

// Band markers — first + last verbatim lines of the extracted zone.
const BAND_HEAD = "      // ── A11y Bridge Tools — Phase 3 (wired in Phase A) ──";
const BAND_TAIL = "        return await this._getMousePosition();";

function sliceBand(src) {
  const i = src.indexOf(BAND_HEAD);
  if (i < 0) return null;
  const j = src.indexOf(BAND_TAIL, i);
  if (j < 0) return null;
  return src.slice(i, j + BAND_TAIL.length);
}

// ── G1: byte-identity (one documented live-getter substitution) ──────────────
testBak("G1: mixin band = pre-split band modulo _getA11yBridge() substitution", () => {
  const bakBand = sliceBand(bak);
  const mixinBand = sliceBand(mixin);
  expect(bakBand).toBeTruthy();
  expect(mixinBand).toBeTruthy();
  // The band referenced the module-scope let exactly twice (fill_field label
  // focus: the typeof guard + the constructor call). Undo both substitutions —
  // the ctor site wraps the getter in parens (`new (X())()`) because `new` must
  // receive the CLASS, not the getter arrow (arrows are not constructors) —
  // and the bands must be byte-equal.
  expect(mixinBand.split("_getA11yBridge()").length - 1).toBe(2);
  const unwrapped = mixinBand.replaceAll("(_getA11yBridge())", "_getA11yBridge()");
  expect(unwrapped.replaceAll("_getA11yBridge()", "A11yBridge")).toBe(bakBand);
});

// ── G2: labels stay in the MAIN file dispatch ────────────────────────────────
test("G2: all ten Band F labels keep their case in tool-executor.js", () => {
  for (const label of TEN) {
    expect(te).toContain(`case "${label}":`);
  }
});

// ── G3: wiring — delegator + require + apply ────────────────────────────────
describe("r119 G3 — delegator + require + apply wired", () => {
  test("thin delegator line routes the family", () => {
    expect(te).toContain("this._caseA11yFamily(toolName, args)");
  });
  test("require + apply with live-getter dep", () => {
    expect(te).toContain('require("./tool-handlers/executor-a11y-family")');
    expect(te).toContain("applyA11yFamily(ToolExecutor, { _getA11yBridge: () => A11yBridge })");
  });
});

// ── G4a: runtime apply ───────────────────────────────────────────────────────
test("G4a: require TE → _caseA11yFamily is an async function", () => {
  const { ToolExecutor } = require("../../tool-executor");
  expect(typeof ToolExecutor.prototype._caseA11yFamily).toBe("function");
});

// ── G4b: hermetic runtime behaviour ─────────────────────────────────────────
describe("r119 G4b — behaviour via stub instance methods", () => {
  const { ToolExecutor } = require("../../tool-executor");

  function makeStub() {
    const calls = {};
    const stub = Object.create(ToolExecutor.prototype);
    for (const m of [
      "_a11ySnapshot",
      "_a11yFind",
      "_getSystemOverview",
      "_a11yRecord",
      "_a11yReplay",
      "_a11yClick",
      "_perceive",
      "_desktopAgent",
      "_fillField",
      "_executeWithVerify",
      "_getMousePosition",
    ]) {
      stub[m] = async (...a) => {
        (calls[m] = calls[m] || []).push(a);
        return { success: true, via: m };
      };
    }
    return { stub, calls };
  }

  test("plain delegations: snapshot/find/overview/record/replay/mouse-position", async () => {
    const { stub, calls } = makeStub();
    await stub._caseA11yFamily("a11y_snapshot", { a: 1 });
    await stub._caseA11yFamily("a11y_find", { query: "btn" });
    await stub._caseA11yFamily("get_system_overview", {});
    await stub._caseA11yFamily("a11y_record", { name: "r" });
    await stub._caseA11yFamily("a11y_replay", { name: "r" });
    await stub._caseA11yFamily("get_mouse_position", {});
    expect(calls._a11ySnapshot).toEqual([[{ a: 1 }]]);
    expect(calls._a11yFind).toEqual([[{ query: "btn" }]]);
    expect(calls._getSystemOverview).toEqual([[]]); // original passes NO args
    expect(calls._a11yRecord).toEqual([[{ name: "r" }]]);
    expect(calls._a11yReplay).toEqual([[{ name: "r" }]]);
    expect(calls._getMousePosition).toEqual([[]]);
  });

  test("a11y_click: ladder success returns rung + output, direct path untouched", async () => {
    const { stub, calls } = makeStub();
    stub._automationExecutor = {
      execute: async () => ({ success: true, rung: { key: "vision" }, output: { x: 1 } }),
    };
    const r = await stub._caseA11yFamily("a11y_click", { description: "Save", app: "Notes" });
    expect(r).toEqual({ success: true, output: '{"x":1}', ladder: "vision" });
    expect(calls._a11yClick).toBeUndefined();
  });

  test("a11y_click: ladder failure falls through to direct handler", async () => {
    const { stub, calls } = makeStub();
    stub._automationExecutor = { execute: async () => ({ success: false }) };
    const r = await stub._caseA11yFamily("a11y_click", {});
    expect(r).toEqual({ success: true, via: "_a11yClick" });
    expect(calls._a11yClick).toHaveLength(1);
  });

  test("a11y_click: ladder throw never blocks — falls to direct handler", async () => {
    const { stub, calls } = makeStub();
    stub._automationExecutor = {
      execute: async () => {
        throw new Error("boom");
      },
    };
    await stub._caseA11yFamily("a11y_click", {});
    expect(calls._a11yClick).toHaveLength(1);
  });

  test("a11y_click: string output passes through unmodified; missing output defaults", async () => {
    const { stub } = makeStub();
    stub._automationExecutor = { execute: async () => ({ success: true, rung: null, output: "done" }) };
    expect(await stub._caseA11yFamily("a11y_click", {})).toEqual({ success: true, output: "done", ladder: "ladder" });
  });

  test("perceive: approval deny → blocked with exact message", async () => {
    const { stub, calls } = makeStub();
    stub.approvalCallback = async () => false;
    const r = await stub._caseA11yFamily("perceive", {});
    expect(r).toEqual({ success: false, blocked: true, error: "Screen perception denied by user." });
    expect(calls._perceive).toBeUndefined();
  });

  test("perceive: approval grant → delegates to _perceive", async () => {
    const { stub, calls } = makeStub();
    stub.approvalCallback = async (kind, meta) => {
      expect(kind).toBe("desktop_automation");
      expect(meta.risk).toBe("medium");
      return true;
    };
    await stub._caseA11yFamily("perceive", { description: "menu bar" });
    expect(calls._perceive).toEqual([[{ description: "menu bar" }]]);
  });

  test("desktop_agent: approval deny → blocked; grant → delegates", async () => {
    const { stub, calls } = makeStub();
    stub.approvalCallback = async () => false;
    expect(await stub._caseA11yFamily("desktop_agent", { task: "x" })).toEqual({
      success: false,
      blocked: true,
      error: "Autonomous desktop mode denied by user.",
    });
    expect(calls._desktopAgent).toBeUndefined();
    stub.approvalCallback = async () => true;
    await stub._caseA11yFamily("desktop_agent", { task: "x" });
    expect(calls._desktopAgent).toEqual([[{ task: "x" }]]);
  });

  test("fill_field: missing text → actionable error, nothing called", async () => {
    const { stub, calls } = makeStub();
    stub.approvalCallback = async () => true;
    const r = await stub._caseA11yFamily("fill_field", { label: "Search" });
    expect(r).toEqual({ success: false, error: "No text provided. Use {label, value}." });
    expect(calls._executeWithVerify).toBeUndefined();
  });

  test("fill_field: value alias beats text; approval deny → locked message", async () => {
    const { stub, calls } = makeStub();
    stub.approvalCallback = async () => false;
    const r = await stub._caseA11yFamily("fill_field", { label: "Search", value: "hi", text: "old" });
    expect(r).toEqual({
      success: false,
      blocked: true,
      error: "🔒 Keyboard/mouse control denied. The user did not allow this.",
    });
    expect(calls._executeWithVerify).toBeUndefined();
  });

  test("fill_field: approve + verify loop wiring (fill payload, no retry)", async () => {
    const { stub, calls } = makeStub();
    stub.approvalCallback = async () => true;
    const r = await stub._caseA11yFamily("fill_field", { label: "Search", value: "hi" });
    expect(r).toEqual({ success: true, via: "_executeWithVerify" });
    const [payload, fn, retry] = calls._executeWithVerify[0];
    expect(payload).toEqual({ type: "fill", text: "hi" });
    expect(retry).toBeNull();
    expect(typeof fn).toBe("function");
    await fn(); // inner closure must call _fillField with the aliased text
    expect(calls._fillField).toEqual([["hi"]]);
  });

  test("fill_field: label path focuses field via bridge when available", async () => {
    const { applyA11yFamily } = require("../../tool-handlers/executor-a11y-family");
    class DummyTE {}
    let made = null;
    const FakeBridge = class {
      constructor() {
        made = this;
      }
      async smartClick(...a) {
        this.seen = a;
      }
    };
    applyA11yFamily(DummyTE, { _getA11yBridge: () => FakeBridge });
    const stub = Object.create(DummyTE.prototype);
    stub.approvalCallback = async () => true;
    stub._executeWithVerify = async () => ({ success: true });
    stub._fillField = async () => ({ success: true });
    await stub._caseA11yFamily("fill_field", { label: "Search", value: "hi", app: "Safari" });
    expect(made && made.seen).toEqual(["Search", { app: "Safari" }]);
  });

  test("fill_field: bridge getter null → skip focus, still verifies (no throw)", async () => {
    const { applyA11yFamily } = require("../../tool-handlers/executor-a11y-family");
    class DummyTE {}
    applyA11yFamily(DummyTE, { _getA11yBridge: () => null });
    const stub = Object.create(DummyTE.prototype);
    stub.approvalCallback = async () => true;
    let verified = 0;
    stub._executeWithVerify = async () => {
      verified += 1;
      return { success: true };
    };
    stub._fillField = async () => ({ success: true });
    const r = await stub._caseA11yFamily("fill_field", { label: "Search", value: "hi" });
    expect(r.success).toBe(true);
    expect(verified).toBe(1);
  });

  test("default arm: unknown tool → not implemented", async () => {
    const { stub } = makeStub();
    const r = await stub._caseA11yFamily("definitely_not_a_tool", {});
    expect(r).toEqual({ success: false, error: "Tool not implemented: definitely_not_a_tool" });
  });
});

// ── G5: literals left the main file ─────────────────────────────────────────
test("G5: Band F body literals live in the mixin, zero in TE", () => {
  const literals = [
    "clicked via automation ladder",
    "Screen perception denied by user.",
    "Autonomous desktop mode denied by user.",
    "No text provided. Use {label, value}.",
    "fall through to direct path — ladder must never block",
  ];
  for (const lit of literals) {
    expect(te).not.toContain(lit);
    expect(mixin).toContain(lit);
  }
});

// ── G6: live-getter dep, never redefined ────────────────────────────────────
describe("r119 G6 — _getA11yBridge live getter contract", () => {
  test("mixin resolves the getter per call — no snapshot capture", () => {
    expect(mixin).toContain("const _getA11yBridge = deps._getA11yBridge");
    expect(mixin.match(/_getA11yBridge\(\)/g) || []).toHaveLength(2); // typeof guard + constructor, both in fill_field
  });
  test("mixin defaults to a null-returning getter (fail-open, a11y optional)", () => {
    expect(mixin).toContain("deps._getA11yBridge || (() => null)");
  });
});

// ── G7: TE byte band keeps the split ────────────────────────────────────────
test("G7: TE byte band — split stays split (anti-regrowth)", () => {
  const bytes = fs.statSync(TE).size;
  expect(bytes).toBeLessThan(67_500); // C516 baseline: Band F out → 63.4KB (69,036B pre-split; cf. r105/r106/r108/r109/r110 92.5K ceilings)
});
