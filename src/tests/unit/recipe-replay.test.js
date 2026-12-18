/**
 * recipe-replay.test.js — hermetic tests for the compiled-recipe v2 replay
 * executor (AM-024, scripts/recipes/replay.js). No network, no real helper:
 * the helper client is built with a fetchImpl mock. Design contract:
 * internal-docs reports/2026-10-23_Recipe_Auto-Compile_Design.md.
 */

"use strict";

const path = require("path");
const vfs = {};

// route -> handler mock helper (loopback conventions, AM-033 error style)
function mockFetch(routes, log) {
  return async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname;
    const meth = init.method || "GET";
    if (log) log.push(`${meth} ${p}`);
    const key = `${meth} ${p}`;
    const h = routes[key] || routes[p];
    if (!h) return { ok: false, status: 404, json: async () => ({ ok: false, error: `no route ${key}` }) };
    const body = init.body ? JSON.parse(init.body) : {};
    const out = typeof h === "function" ? h(body, u) : h;
    if (out && out.__httpStatus) {
      const st = out.__httpStatus;
      const rest = { ...out };
      delete rest.__httpStatus;
      return { ok: st < 400, status: st, json: async () => rest };
    }
    // helper convention: HTTP 200 + {ok:false,error}
    return { ok: true, status: 200, json: async () => out };
  };
}

const R = require(path.join(__dirname, "..", "..", "..", "scripts", "recipes", "replay.js"));

// ---------- fixtures ----------

function goodRecipe() {
  return {
    meta: {
      id: "rcp_test_1",
      createdAt: "1761165000000",
      app: { exe: "Notepad.exe", titlePattern: "Notepad", dpi: 96 },
      source: "verify-loop",
      steps: 3,
    },
    params: { text1: { type: "string", desc: "text to type", default: "" } },
    steps: [
      {
        op: "set-value",
        target: {
          semantic: { titleMatch: "Notepad", ref: "e5", role: "Edit", label: "Text Area" },
          fallback: { x: 400, y: 300, dpi: 96 },
        },
        args: { value: "{{text1}}" },
        verify: { kind: "readback" },
      },
      {
        op: "invoke",
        target: { semantic: { ref: "e12", role: "MenuItem", label: "File" } },
        args: { pattern: "invoke" },
        verify: { kind: "none" },
      },
      {
        op: "press",
        args: { keys: "ctrl+s" },
        verify: { kind: "none" },
      },
    ],
  };
}

function flatRows() {
  return [
    { ref: "e1", role: "Window", label: "Notepad", rect: [10, 10, 800, 600] },
    { ref: "e2", role: "MenuBar", label: "", rect: [10, 10, 780, 20] },
    { ref: "e11", role: "MenuItem", label: "File", rect: [14, 12, 40, 18] },
    { ref: "e5", role: "Edit", label: "Text Area", rect: [20, 40, 760, 540] },
    { ref: "e6", role: "Edit", label: "Other Edit", rect: [20, 40, 100, 30] },
  ];
}

function stdRoutes(overrides = {}) {
  return Object.assign(
    {
      "GET /health": { ok: true, version: "test", uia: true, dpiAware: true },
      "GET /windows": { ok: true, count: 1, windows: [{ hwnd: 111, title: "Untitled - Notepad", dpi: 96, focused: true }] },
      "GET /snapshot": (b, u) => ({
        ok: true,
        root: { role: "Window", label: "Notepad" },
        flat: flatRows(),
        stats: { nodes: 5 },
      }),
      "GET /focused": { ok: true, role: "Edit", name: "Text Area" },
      "POST /set-value": (b) => ({ ok: true, method: "ValuePattern.SetValue", verified: b.value !== "MISMATCH", actual: b.value, resolvedBy: b.ref ? "ref" : "point", ms: 5 }),
      "POST /invoke": (b) => ({ ok: true, method: b.pattern === "focus" ? "SetFocus" : "Invoke", resolvedBy: b.ref ? "ref" : "point", ms: 4 }),
      "POST /click": (b) => ({ ok: true, x: b.x, y: b.y }),
      "POST /type": (b) => ({ ok: true, chars: b.text.length }),
      "POST /press": (b) => ({ ok: true, keys: b.keys }),
      "POST /scroll": (b) => ({ ok: true, dy: b.dy || 0, dx: b.dx || 0 }),
    },
    overrides,
  );
}

// ---------- parseArgs ----------

describe("parseArgs", () => {
  it("parses positional, flags, params and clamps settle", () => {
    const a = R.parseArgs(["r.json", "--params", "text1=hi,text2=yo", "--dry-run", "--settle-ms", "9999"]);
    expect(a.error).toBeNull();
    expect(a.recipePath).toBe("r.json");
    expect(a.params).toEqual({ text1: "hi", text2: "yo" });
    expect(a.dryRun).toBe(true);
    expect(a.settleMs).toBe(R.SETTLE_MAX_MS); // clamped
  });
  it("rejects unknown flags, missing values, multiple positionals", () => {
    expect(R.parseArgs(["--wat"]).error).toBeTruthy();
    expect(R.parseArgs([]).error).toBeTruthy();
    expect(R.parseArgs(["a.json", "b.json"]).error).toBeTruthy();
    expect(R.parseArgs(["a.json", "--params", "novalue"]).error).toBeTruthy();
  });
});

// ---------- validation ----------

describe("validateRecipe", () => {
  it("accepts the reference recipe", () => {
    expect(R.validateRecipe(goodRecipe()).ok).toBe(true);
  });
  it("rejects unknown ops, missing targets/args, empty steps", () => {
    const d = goodRecipe();
    d.steps[0].op = "teleport";
    expect(R.validateRecipe(d).ok).toBe(false);
    const d2 = goodRecipe();
    delete d2.steps[1].target;
    expect(R.validateRecipe(d2).ok).toBe(false);
    const d3 = goodRecipe();
    delete d3.steps[2].args.keys;
    expect(R.validateRecipe(d3).ok).toBe(false);
    const d4 = goodRecipe();
    d4.steps = [];
    expect(R.validateRecipe(d4).ok).toBe(false);
  });
  it("clamps steps at MAX_STEPS", () => {
    const d = goodRecipe();
    d.steps = Array.from({ length: R.MAX_STEPS + 1 }, () => ({ op: "press", args: { keys: "a" } }));
    expect(R.validateRecipe(d).ok).toBe(false);
  });
  it("rejects undeclared placeholders and non-string param types", () => {
    const d = goodRecipe();
    d.steps[0].args.value = "{{secret}}";
    expect(R.validateRecipe(d).ok).toBe(false);
    const d2 = goodRecipe();
    d2.params.text1.type = "number";
    expect(R.validateRecipe(d2).ok).toBe(false);
  });
});

// ---------- interpolation ----------

describe("interpolate / resolveParams", () => {
  it("replaces placeholders recursively and enforces declared keys", () => {
    const out = R.interpolate({ a: "x={{k1}}", b: ["{{k2}}", 7] }, { k1: "A", k2: "B" });
    expect(out).toEqual({ a: "x=A", b: ["B", 7] });
    expect(() => R.interpolate({ a: "{{nope}}" }, {})).toThrow(/missing param/);
    expect([...R.collectPlaceholders({ a: "{{x}} {{y}}", c: { d: "{{z}}" } })].sort()).toEqual(["x", "y", "z"]);
  });
  it("resolveParams: defaults then CLI override", () => {
    const d = goodRecipe();
    d.params.text1.default = "fallback";
    expect(R.resolveParams(d, {}).text1).toBe("fallback");
    expect(R.resolveParams(d, { text1: "cli" }).text1).toBe("cli");
  });
});

// ---------- semantic matching ----------

describe("resolveSemanticTarget", () => {
  it("prefers exact role+label over partial; ref is only a tie-breaker", () => {
    const rows = flatRows();
    const hit = R.resolveSemanticTarget(rows, { ref: "e5", role: "Edit", label: "Text Area" });
    expect(hit.row.ref).toBe("e5"); // exact beats sibling "Other Edit"
    const hinted = R.resolveSemanticTarget(rows, { ref: "e6", role: "Edit", label: "Text Area" });
    expect(hinted.row.ref).toBe("e5"); // label truth wins over stale ref hint
  });
  it("disqualifies role mismatches and unrelated labels; null when nothing matches", () => {
    expect(R.resolveSemanticTarget(flatRows(), { role: "Edit", label: "File" })).toBeNull();
    expect(R.resolveSemanticTarget(flatRows(), { role: "Button", label: "Text Area" })).toBeNull();
    expect(R.resolveSemanticTarget(flatRows(), { role: "Edit", label: "Nothing Real" })).toBeNull();
    expect(R.resolveSemanticTarget(null, { role: "Edit" })).toBeNull();
  });
  it("normalizes labels (case, ws, trailing ellipsis)", () => {
    expect(R.normalizeLabel("  Write a message… ")).toBe("write a message");
    const rows = [{ ref: "e9", role: "Edit", label: "Write a message…", rect: [1, 1, 2, 2] }];
    expect(R.resolveSemanticTarget(rows, { role: "edit", label: "write a message" }).row.ref).toBe("e9");
  });
});

// ---------- geometry / forbidden ----------

describe("dpiCorrectPoint / rectCenter / isForbiddenZone", () => {
  it("scales points by target/record dpi and guards inputs", () => {
    expect(R.dpiCorrectPoint({ x: 100, y: 50 }, 96, 144)).toEqual({ x: 150, y: 75 });
    expect(R.dpiCorrectPoint({ x: 100, y: 50 }, 96, 96)).toEqual({ x: 100, y: 50 });
    expect(() => R.dpiCorrectPoint({ x: "a", y: 1 }, 96, 96)).toThrow();
    expect(() => R.dpiCorrectPoint({ x: 1, y: 1 }, 0, 96)).toThrow();
  });
  it("rectCenter computes integral centers", () => {
    expect(R.rectCenter([10, 20, 20, 40])).toEqual({ x: 20, y: 40 });
    expect(() => R.rectCenter([1, 2])).toThrow();
  });
  it("flags credential-looking targets only", () => {
    expect(R.isForbiddenZone({ target: { semantic: { role: "Edit", label: "Password" } } })).toBe(true);
    expect(R.isForbiddenZone({ target: { semantic: { role: "Edit", label: "Windows Security - Credentials" } } })).toBe(true);
    expect(R.isForbiddenZone({ target: { semantic: { role: "Edit", label: "Write a message" } } })).toBe(false);
    expect(R.isForbiddenZone({})).toBe(false);
  });
});

// ---------- helper client ----------

describe("makeHelper", () => {
  it("sends X-Helper-Token, decodes {ok:false} convention as errors, stubs POSTs in dry-run", async () => {
    const seen = [];
    const h = R.makeHelper({
      helperUrl: "http://127.0.0.1:8932/",
      token: "tok1",
      fetchImpl: mockFetch(stdRoutes({ "POST /click": { ok: false, error: "nope" } })),
    });
    const r = await h.health();
    expect(r.ok).toBe(true);
    await expect(h.click({ x: 1, y: 2 })).rejects.toThrow("nope");

    const dry = R.makeHelper({ token: "tok1", dryRun: true, fetchImpl: mockFetch(stdRoutes(), seen) });
    const stub = await dry.click({ x: 1, y: 2 });
    expect(stub.dryRun).toBe(true);
    expect(seen).toEqual([]); // no fetch at all for POSTs in dry-run
    await dry.health(); // reads pass through
    expect(seen).toEqual(["GET /health"]);
  });
});

// ---------- ladder + verify + run (hermetic) ----------

function mkHelper(routes, log) {
  return R.makeHelper({ token: "t", fetchImpl: mockFetch(routes, log) });
}

describe("run (hermetic ladder)", () => {
  it("runs the reference recipe green: semantic set-value verified readback", async () => {
    const log = [];
    const doc = goodRecipe();
    doc.steps = doc.steps.slice(0, 1);
    const rl = await R.run(doc, { text1: "hello" }, { helper: mkHelper(stdRoutes(), log), settleMs: R.SETTLE_MIN_MS });
    expect(rl.exitCode).toBe(R.EXIT.OK);
    expect(rl.steps[0].via).toBe("semantic");
    expect(rl.steps[0].verify.pass).toBe(true);
    expect(log).toContain("POST /set-value");
  });

  it("stops on readback mismatch (exit 2, no later steps actuated)", async () => {
    const log = [];
    const doc = goodRecipe();
    const rl = await R.run(doc, { text1: "MISMATCH" }, { helper: mkHelper(stdRoutes(), log), settleMs: R.SETTLE_MIN_MS });
    expect(rl.exitCode).toBe(R.EXIT.STEP_FAIL);
    expect(rl.outcome).toMatch(/verify mismatch/);
    expect(rl.steps).toHaveLength(1); // stopped at step 0
    expect(log).not.toContain("POST /press"); // step 2 never ran
  });

  it("falls through the set-value ladder: semantic fail -> focus+type -> point", async () => {
    // semantic set-value errors (ValuePattern unavailable) -> focus+type rung
    const doc = goodRecipe();
    doc.steps = doc.steps.slice(0, 1);
    const rl = await R.run(doc, { text1: "hi" }, {
      helper: mkHelper(stdRoutes({ "POST /set-value": { ok: false, error: "pattern not supported" } })),
      settleMs: R.SETTLE_MIN_MS,
    });
    expect(rl.exitCode).toBe(R.EXIT.OK);
    expect(rl.steps[0].via).toBe("focus-type");

    // semantic unresolved (empty flat) + focus rung impossible -> point fallback w/ dpi identity
    const log = [];
    const rl2 = await R.run(doc, { text1: "hi" }, {
      helper: mkHelper(stdRoutes({ "GET /snapshot": { ok: true, root: {}, flat: [], stats: { nodes: 0 } } }), log),
      settleMs: R.SETTLE_MIN_MS,
    });
    expect(rl2.steps[0].via).toBe("point");
    expect(rl2.steps[0].request).toEqual({ x: 400, y: 300, value: "hi" });
    expect(rl2.exitCode).toBe(R.EXIT.OK); // point set-value verified readback
  });

  it("click-ref resolves semantic row -> click at rect center; falls back to dpi-corrected point", async () => {
    const log = [];
    const doc = goodRecipe();
    doc.steps = [{ op: "click-ref", target: { semantic: { ref: "e11", role: "MenuItem", label: "File" }, fallback: { x: 480, y: 15, dpi: 96 } }, verify: { kind: "none" } }];
    const rl = await R.run(doc, {}, { helper: mkHelper(stdRoutes(), log), settleMs: R.SETTLE_MIN_MS });
    expect(rl.exitCode).toBe(R.EXIT.OK);
    expect(rl.steps[0].request).toEqual({ x: 34, y: 21 }); // center of e11 rect

    const rl2 = await R.run(doc, {}, {
      helper: mkHelper(stdRoutes({ "GET /snapshot": { ok: true, root: {}, flat: [], stats: { nodes: 0 } } }), log),
      settleMs: R.SETTLE_MIN_MS,
      // no window probe dpi -> identity correction
    });
    expect(rl2.steps[0].via).toBe("point");
    expect(rl2.steps[0].request).toEqual({ x: 480, y: 15 });
  });

  it("manual-gate and forbidden-zone stop with exit 3 and NEVER actuate", async () => {
    const log = [];
    const doc = goodRecipe();
    doc.steps = [
      { op: "set-value", target: { semantic: { role: "Edit", label: "Password" } }, args: { value: "x" } },
      { op: "manual-gate", args: { note: "approve payment" } },
    ];
    const rl = await R.run(doc, {}, { helper: mkHelper(stdRoutes(), log), settleMs: R.SETTLE_MIN_MS });
    expect(rl.exitCode).toBe(R.EXIT.GATE);
    expect(rl.outcome).toBe("forbidden-zone");
    expect(log).toEqual([]); // hard stop before ANY helper call (windows probe runs first — see below)

    const doc2 = goodRecipe();
    doc2.steps = [{ op: "manual-gate", args: { note: "approve" } }];
    const rl2 = await R.run(doc2, {}, { helper: mkHelper(stdRoutes(), log), settleMs: R.SETTLE_MIN_MS });
    expect(rl2.exitCode).toBe(R.EXIT.GATE);
    expect(rl2.outcome).toBe("manual-gate");
  });

  it("dry-run resolves and prints plans with ZERO actuation fetches", async () => {
    const log = [];
    const doc = goodRecipe();
    const dryHelper = R.makeHelper({ token: "t", dryRun: true, fetchImpl: mockFetch(stdRoutes(), log) });
    const rl = await R.run(doc, { text1: "hi" }, { helper: dryHelper, dryRun: true, settleMs: R.SETTLE_MIN_MS });
    expect(rl.exitCode).toBe(R.EXIT.OK);
    expect(rl.outcome).toBe("dry-run plan complete");
    expect(rl.steps.every((s) => s.status === "planned")).toBe(true);
    expect(log.every((l) => l.startsWith("GET"))).toBe(true); // reads only
  });

  it("press/scroll pass through arg shapes; scroll needs dy|dx or a resolvable target", async () => {
    const doc = goodRecipe();
    doc.steps = [
      { op: "press", args: { keys: "ctrl+s", holdMs: 100 }, verify: { kind: "none" } },
      { op: "scroll", target: { fallback: { x: 100, y: 100, dpi: 96 } }, args: { dy: -3 }, verify: { kind: "none" } },
    ];
    const rl = await R.run(doc, {}, { helper: mkHelper(stdRoutes()), settleMs: R.SETTLE_MIN_MS });
    expect(rl.exitCode).toBe(R.EXIT.OK);
    expect(rl.steps[0].request).toEqual({ keys: "ctrl+s", holdMs: 100 });
    expect(rl.steps[1].request.dy).toBe(-3);
    expect(rl.steps[1].request.x).toBe(100);
  });

  it("focused verify probes /focused and matches role/label", async () => {
    const doc = goodRecipe();
    doc.steps = [{ op: "focus", target: { semantic: { ref: "e5", role: "Edit", label: "Text Area" } }, verify: { kind: "focused" } }];
    const rl = await R.run(doc, {}, { helper: mkHelper(stdRoutes()), settleMs: R.SETTLE_MIN_MS });
    expect(rl.exitCode).toBe(R.EXIT.OK);
    expect(rl.steps[0].verify.pass).toBe(true);
  });

  it("screen-diff verify is skipped-with-pass in v1, never a failure", async () => {
    const doc = goodRecipe();
    doc.steps = [{ op: "press", args: { keys: "enter" }, verify: { kind: "screen-diff" } }];
    const rl = await R.run(doc, {}, { helper: mkHelper(stdRoutes()), settleMs: R.SETTLE_MIN_MS });
    expect(rl.exitCode).toBe(R.EXIT.OK);
    expect(rl.steps[0].verify.pass).toBe(true);
    expect(rl.steps[0].verify.detail).toMatch(/unsupported in v1/);
  });
});

// ---------- loadRecipe via real fs ----------

describe("loadRecipe", () => {
  it("loads + validates from disk (happy + invalid)", () => {
    const os = require("os");
    const f = path.join(os.tmpdir(), `rcp-test-${Date.now()}.json`);
    require("fs").writeFileSync(f, JSON.stringify(goodRecipe()));
    expect(R.loadRecipe(f).meta.id).toBe("rcp_test_1");
    require("fs").writeFileSync(f, JSON.stringify({ meta: {}, steps: "nope" }));
    expect(() => R.loadRecipe(f)).toThrow(/invalid recipe/);
    require("fs").unlinkSync(f);
  });
});
