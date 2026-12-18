"use strict";
/**
 * [P3-112 2026-10-30 fleet audit] `safari_control do_js` was a dead action.
 *
 * Evidence (fleet failure-log, Fay / mini2, 2026-10-30T05:57Z — two rows 9s
 * apart, same payload):
 *   safari_control {action:"do_js"} → "Error: Named parameters must be passed
 *   as an object."
 * That string is the JXA bridge rejecting the ARGUMENT SHAPE of our own call,
 * not the agent's JavaScript. The old template sent the command to a tab
 * element (`w.currentTab().doJavaScript(<js>)`); a command that carries a direct
 * parameter must go to the APPLICATION as `cmd(direct, {named})`:
 *
 *   var a = Application.currentApplication(); a.includeStandardAdditions = true;
 *   a.doShellScript("echo hi", false)       → "Named parameters must be passed
 *                                             as an object."   ← reproduced
 *   a.doShellScript("pwd", {in:"/tmp"})     → "/tmp"            ← the shape
 *
 * Safari.sdef: `do JavaScript` = direct parameter <text> + optional named `in`
 * (document|tab) → `app.doJavaScript(code, {in: tab})`.
 *
 * Fail-first: on the pre-fix commit the doJs script source only ever mentions
 * `tab.doJavaScript(` and never `app.doJavaScript(`, and the governance layer
 * has no `jxa-args` guidance, so every test below fails there.
 */
const cp = require("child_process");

let scripts = [];
const origExec = cp.execFile;

beforeEach(() => {
  scripts = [];
  cp.execFile = (bin, args, opts, cb) => {
    const script = String(args[3] || args[1] || "");
    scripts.push(script);
    if (/to version/.test(script)) return process.nextTick(() => cb(null, "17.6", ""));
    if (/doJavaScript/.test(script))
      return process.nextTick(() => cb(null, JSON.stringify({ ok: true, result: "T", via: "app-in-tab" }), ""));
    return process.nextTick(() => cb(null, JSON.stringify({ ok: true }), ""));
  };
});
afterEach(() => {
  cp.execFile = origExec;
});

const safari = require("../../tools/safari-actions.js");

const doJsScript = () => scripts.filter((s) => /doJavaScript/.test(s)).pop() || "";

describe("P3-112 do_js sends a shape the JXA bridge accepts", () => {
  test("command goes to the APP with {in: tab}, not to a tab element", async () => {
    const r = await safari.doJs("document.title");
    expect(r.ok).toBe(true);
    const s = doJsScript();
    expect(s).toMatch(/app\.doJavaScript\(/);
    // the direct parameter stays positional, the target travels as named `in`
    expect(s).toMatch(/app\.doJavaScript\([^)]*,\s*\{in:tab\}\)/);
  });

  test("the legacy element-targeted call survives only as a fallback", async () => {
    await safari.doJs("1+1");
    const s = doJsScript();
    const appAt = s.indexOf("app.doJavaScript(");
    const tabAt = s.indexOf("tab.doJavaScript(");
    expect(appAt).toBeGreaterThan(-1);
    expect(tabAt).toBeGreaterThan(appAt); // fallback comes after the real attempt
    expect(s).toMatch(/named parameters/i); // and is gated on the shape error only
  });

  test("a shape rejection is not reported as a broken payload (code jxa-args)", async () => {
    await safari.doJs("1+1");
    const s = doJsScript();
    expect(s).toMatch(/'jxa-args'/);
    // classification order: shape first, denial second, js-failed last
    expect(s.indexOf("'jxa-args'")).toBeLessThan(s.indexOf("'js-denied'"));
  });

  test("still one osascript round-trip per call (no retry storm at the Node layer)", async () => {
    scripts = [];
    await safari.doJs("1+1");
    expect(scripts.filter((s) => /doJavaScript/.test(s))).toHaveLength(1);
  });

  test("payload is embedded exactly once per call shape and stays parseable", async () => {
    const js = 'var out=[];var t="x";out.push(t);out';
    await safari.doJs(js);
    const s = doJsScript();
    expect(() => new Function(`return ${s}`)).not.toThrow();
    expect(s.split(JSON.stringify(js)).length - 1).toBe(2); // primary + fallback
  });

  test("js-denied is still js-denied (denial must not be mistaken for a defect)", async () => {
    cp.execFile = (bin, args, opts, cb) => {
      const script = String(args[3] || args[1] || "");
      scripts.push(script);
      if (/to version/.test(script)) return process.nextTick(() => cb(null, "17.6", ""));
      return process.nextTick(() => cb(null, JSON.stringify({ ok: false, code: "js-denied", error: "not allowed" })));
    };
    const r = await safari.doJs("document.title");
    expect(r.code).toBe("js-denied");
  });
});

/**
 * Run the JXA we generate against a FAKE Safari bridge. This is the only way to
 * prove the branch logic without a live Safari: the bridge behaviour it models
 * ("Named parameters must be passed as an object.") was reproduced on the audit
 * host with StandardAdditions doShellScript, see the header.
 */
function runJxa(script, app) {
  // biome-ignore lint: executing our own generated JXA in a sandboxed fake
  return JSON.parse(new Function("Application", `return ${script}`)(() => app));
}

function fakeSafari({ appJs, tabJs }) {
  const calls = { app: 0, tab: 0 };
  const tab = {
    doJavaScript: (...a) => {
      calls.tab += 1;
      return tabJs(...a);
    },
  };
  const win = { currentTab: () => tab };
  const app = {
    windows: () => [win],
    doJavaScript: (...a) => {
      calls.app += 1;
      return appJs(...a);
    },
  };
  return { app, calls };
}

const NAMED = () => {
  throw new Error("Named parameters must be passed as an object.");
};

describe("P3-112 the generated JXA actually behaves (fake Safari bridge)", () => {
  const scriptFor = async (js = "document.title") => {
    scripts = [];
    await safari.doJs(js);
    return doJsScript();
  };

  test("bridge accepts {in:tab} → one call to the app, no fallback spike", async () => {
    const s = await scriptFor();
    const f = fakeSafari({ appJs: (code, opts) => (opts && opts.in ? 42 : NAMED()), tabJs: NAMED });
    const out = runJxa(s, f.app);
    expect(out).toEqual({ ok: true, result: 42, via: "app-in-tab" });
    expect(f.calls).toEqual({ app: 1, tab: 0 });
  });

  test("shape rejected → falls back to the legacy call instead of dying", async () => {
    const s = await scriptFor();
    const f = fakeSafari({ appJs: NAMED, tabJs: () => 7 });
    const out = runJxa(s, f.app);
    expect(out).toMatchObject({ ok: true, result: 7, via: "tab-command" });
    expect(f.calls).toEqual({ app: 1, tab: 1 });
  });

  test("both shapes rejected → code jxa-args quoting both messages (was js-failed)", async () => {
    const s = await scriptFor();
    const f = fakeSafari({ appJs: NAMED, tabJs: NAMED });
    const out = runJxa(s, f.app);
    expect(out.ok).toBe(false);
    expect(out.code).toBe("jxa-args");
    expect(out.error.match(/Named parameters/g)).toHaveLength(2);
  });

  test("AppleEvents denial is NOT retried through the fallback, and stays js-denied", async () => {
    const s = await scriptFor();
    const f = fakeSafari({
      appJs: () => {
        throw new Error("Not allowed to use JavaScript from Apple Events.");
      },
      tabJs: () => 1,
    });
    const out = runJxa(s, f.app);
    expect(out.code).toBe("js-denied");
    expect(f.calls).toEqual({ app: 1, tab: 0 });
  });

  test("a page-level JS error still reads as js-failed", async () => {
    const s = await scriptFor();
    const f = fakeSafari({
      appJs: () => {
        throw new Error("SyntaxError: Unexpected token '}'");
      },
      tabJs: NAMED,
    });
    const out = runJxa(s, f.app);
    expect(out.code).toBe("js-failed");
    expect(f.calls).toEqual({ app: 1, tab: 0 });
  });
});

describe("P3-112 guidance: a bridge-shape bug must stop the retry loop", () => {
  const ex$ = () => new (require("../../tool-executor.js").ToolExecutor)();
  const orig = {};
  beforeEach(() => {
    for (const k of ["navigate", "getState", "doJs", "activate"]) orig[k] = safari[k];
  });
  afterEach(() => {
    for (const k of Object.keys(orig)) safari[k] = orig[k];
  });

  test("jxa-args names the owner, forbids the retry and offers another route", async () => {
    safari.doJs = async () => ({
      ok: false,
      code: "jxa-args",
      error:
        "Error: Named parameters must be passed as an object. | Error: Named parameters must be passed as an object.",
    });
    const r = await ex$()._browserGovernance("safari_control", { action: "do_js", js: "document.title" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("jxa-args");
    expect(r.message).toMatch(/safari-actions\.js/);
    expect(r.message).toMatch(/never reached the page/i);
    expect(r.message).toMatch(/cannot\s+change the result/i);
    expect(r.message).toMatch(/web_get_page_representation|web_\*/);
  });
});
