"use strict";
/**
 * [P3-111 2026-10-30 fleet audit] `safari_control` was dead *and* mute.
 *
 * Evidence (24h failure-log, 6 agents): 6 rows across Brian, Fay and GraceRoy —
 *   safari_control navigate → "Command failed: osascript -l JavaScript -e
 *   JSON.stringify((function(){ try { var app=Application('Safari'); …
 * i.e. the agent got 2KB of its own request back and no reason at all. Two
 * separate defects, both proven:
 *
 *   1. the navigate() JXA template closed an object literal with `;`
 *      (`return {ok:true,url:"…"; }`) — a hard SyntaxError, so osascript
 *      rejected the script before Safari was ever touched. That action could
 *      not have worked for anyone, ever.
 *   2. `_jxa` read only `err.message`, which for execFile is the command echo
 *      ("Command failed: osascript …"); the real diagnosis lives on stderr:
 *      "0:496: syntax error: Error on line 1: SyntaxError: Unexpected token
 *       ';'. Expected '}' to end an object literal. (-2700)"
 *
 * The tests below are the fail-first ones: on the pre-fix commit each of the
 * "compiles" cases throws Unexpected token ';', and each stderr case returns
 * the echoed command instead of the reason.
 */
const cp = require("child_process");

let scripts = [];
let fake = null; // (script) => {out} | {err, stderr}
const origExec = cp.execFile;

beforeEach(() => {
  scripts = [];
  fake = null;
  cp.execFile = (bin, args, opts, cb) => {
    const script = String(args[3] || args[1] || "");
    scripts.push(script);
    // the AppleScript responsiveness probe: report a healthy Safari
    if (/to version/.test(script)) return process.nextTick(() => cb(null, "17.6", ""));
    const r = (fake && fake(script)) || { out: '{"ok":true}' };
    if (r.err) {
      const e = new Error(r.err);
      return process.nextTick(() => cb(e, "", r.stderr || ""));
    }
    return process.nextTick(() => cb(null, r.out, ""));
  };
});
afterEach(() => {
  cp.execFile = origExec;
});

const safari = require("../../tools/safari-actions.js");

/** Every JXA string this module hands to osascript must at least parse. */
function compileAll() {
  return scripts
    .filter((s) => s.includes("Application('Safari')"))
    .map((s) => {
      expect(() => new Function(`return ${s}`)).not.toThrow();
      return s;
    });
}

describe("P3-111 safari_control JXA is executable and its failures are voiced", () => {
  test("navigate sends a script osascript can actually parse (was: Unexpected token ';')", async () => {
    fake = () => ({ out: '{"ok":true,"url":"https://example.com"}' });
    const r = await safari.navigate("https://example.com");
    expect(r.ok).toBe(true);
    expect(r.url).toBe("https://example.com");
    const jxa = compileAll(); // throws on the pre-fix template
    // [Gap-3 re-anchor 2026-11-11] navigate() now ALSO sends a listing script
    // first (LaneGovernor arbitration needs the live window/tab picture), so
    // the count is no longer 1. The pinned intent is unchanged: EVERY script
    // this action emits must parse, and the navigate template specifically
    // must never close an object literal with ';'.
    expect(jxa.length).toBeGreaterThanOrEqual(1);
    const navScript = jxa.find((s) => /currentTab\(\)\.url|openLocation/.test(s));
    expect(navScript).toBeTruthy();
    // the specific defect, spelled out: an object literal is never closed by ';'
    for (const s of jxa) expect(s).not.toMatch(/url:"[^"]*";\s*\}/);
  });

  test("getState / doJs / activate are parseable too (whole surface, not one action)", async () => {
    fake = () => ({ out: '{"ok":true}' });
    await safari.getState();
    await safari.doJs("1+1");
    await safari.activate();
    expect(compileAll().length).toBe(3);
  });

  test("stderr is the diagnosis: SyntaxError → code jxa-syntax, never the command echo", async () => {
    fake = () => ({
      err: "Command failed: osascript -l JavaScript -e JSON.stringify((function(){ try { var app=Application('Safari');",
      stderr:
        "0:496: syntax error: Error on line 1: SyntaxError: Unexpected token ';'. Expected '}' to end an object literal. (-2700)\n",
    });
    const r = await safari.getState();
    expect(r.ok).toBe(false);
    expect(r.code).toBe("jxa-syntax");
    expect(r.error).toMatch(/SyntaxError: Unexpected token ';'/);
    expect(r.error).toMatch(/-2700/);
    // the old answer was the agent's own script handed back
    expect(r.error).not.toMatch(/Command failed/);
    expect(r.error).not.toMatch(/Application\('Safari'\)/);
    // …but the full text is still retrievable for a human
    expect(r.debug).toMatch(/Command failed/);
    expect(r.detail).toMatch(/0:496/);
  });

  test("navigate inherits the same voiced failure (not a bare jxa-failed)", async () => {
    fake = () => ({
      err: "Command failed: osascript -l JavaScript -e JSON.stringify(",
      stderr: "12:40: execution error: Safari got an error: A privilege violation occurred. (-10004)",
    });
    const r = await safari.navigate("https://example.com");
    expect(r.code).toBe("jxa-failed");
    expect(r.error).toMatch(/privilege violation/i);
    expect(r.error).not.toMatch(/Command failed/);
  });

  test("a failure with no stderr says so instead of replaying the script", async () => {
    fake = () => ({ err: "Command failed: osascript -l JavaScript -e JSON.stringify((function(){})())" });
    const r = await safari.getState();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/osascript exited before running the script/i);
    expect(r.error).not.toMatch(/JSON\.stringify/);
  });
});

describe("P3-111 guidance: a YOY-side compile bug must stop the retry loop", () => {
  const ex$ = () => new (require("../../tool-executor.js").ToolExecutor)();
  const orig = {};
  beforeEach(() => {
    for (const k of ["navigate", "getState", "doJs", "activate"]) orig[k] = safari[k];
  });
  afterEach(() => {
    for (const k of Object.keys(orig)) safari[k] = orig[k];
  });

  test("jxa-syntax names the owner, forbids the retry and offers another route", async () => {
    safari.navigate = async () => ({
      ok: false,
      code: "jxa-syntax",
      error: "0:496: syntax error: SyntaxError: Unexpected token ';' (-2700)",
      detail: "0:496: syntax error: SyntaxError: Unexpected token ';' (-2700)",
    });
    const r = await ex$()._browserGovernance("safari_control", { action: "navigate", url: "https://x.test" });
    expect(r.code).toBe("jxa-syntax");
    expect(r.message).toMatch(/safari-actions\.js/);
    expect(r.message).toMatch(/cannot change the result|do not retry/i);
    expect(r.message).toMatch(/browser_\*|web_\*|CDP/);
  });

  test("jxa-failed quotes what osascript actually said", async () => {
    safari.getState = async () => ({
      ok: false,
      code: "jxa-failed",
      error: "A privilege violation occurred. (-10004)",
      detail: "12:40: execution error: A privilege violation occurred. (-10004)",
    });
    const r = await ex$()._browserGovernance("safari_control", { action: "get_state" });
    expect(r.message).toMatch(/osascript said: .*privilege violation/i);
  });
});
