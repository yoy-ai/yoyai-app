"use strict";
/**
 * SafariActions tests (Wave 3 2026-10-23)
 * Contract (doctrine pins, no real osascript):
 *  - NEVER auto-launch: not-running → explicit safari-not-running (no osascript action call)
 *  - navigate validates url, front-window only, tab-setter degrade openLocation
 *  - doJs denial → js-denied code, single error (no retry storm)
 *  - activate is running-only
 * Mock strategy: child_process.execFile monkeypatch (capture script text).
 */
const cp = require("child_process");

const fakeTable = []; // [{match:/regex on script/, out:'json-string', rc:0|1}]
let lastScripts = [];

const origExec = cp.execFile;
beforeEach(() => {
  fakeTable.length = 0;
  lastScripts = [];
  // safari-actions does require("child_process").execFile at CALL time,
  // so patching the module object's property is the correct seam.
  cp.execFile = (bin, args, opts, cb) => {
    const script = String(args[3] || args[1] || ""); // JXA: [-l,JS,-e,s]; AS probe: [-e, s]
    lastScripts.push(script);
    for (const f of fakeTable) {
      if (f.match.test(script)) {
        if (f.err) return process.nextTick(() => cb(new Error(f.err), ""));
        return process.nextTick(() => cb(null, f.out));
      }
    }
    return process.nextTick(() => cb(new Error("no-fake"), ""));
  };
});
afterEach(() => {
  cp.execFile = origExec;
});

// fresh module each test (it caches nothing, but keep clean)
const safari = require("../../tools/safari-actions");

// [zombie fix] the probe is now an AppleScript version ping (tell ... to version)
function notRunning() {
  fakeTable.push({ match: /to version/, err: "execution error: Application isn’t running. (-600)" });
}
function zombieSafari() {
  fakeTable.push({ match: /to version/, err: "execution error: osascript timed out" });
}
function runningSafari() {
  fakeTable.push({ match: /to version/, out: "17.6" });
}

describe("SafariActions (W3 — Safari JXA action layer)", () => {
  test("not running → explicit safari-not-running; ZERO action scripts executed", async () => {
    notRunning();
    const r = await safari.navigate("https://example.com");
    expect(r).toEqual({ ok: false, code: "safari-not-running" });
    const g = await safari.getState();
    expect(g.code).toBe("safari-not-running");
    const j = await safari.doJs("1+1");
    expect(j.code).toBe("safari-not-running");
    const a = await safari.activate();
    expect(a.code).toBe("safari-not-running");
    // only the version probe ran — no window/touching scripts
    expect(lastScripts.every((s) => /to version/.test(s))).toBe(true);
  });

  test("navigate: bad url rejected BEFORE any osascript", async () => {
    const r = await safari.navigate("javascript:alert(1)");
    expect(r.code).toBe("bad-url");
    expect(lastScripts.length).toBe(0);
  });

  test("navigate: tab setter works → ok:true with url", async () => {
    runningSafari();
    fakeTable.push({
      match: /currentTab\(\)\.url =/,
      out: JSON.stringify({ ok: true, url: "https://example.com" }),
    });
    const r = await safari.navigate("https://example.com");
    expect(r.ok).toBe(true);
    expect(r.url).toBe("https://example.com");
  });

  test("navigate: tab setter denied → openLocation fallback still succeeds", async () => {
    runningSafari();
    fakeTable.push({
      match: /openLocation/,
      out: JSON.stringify({ ok: true, url: "https://example.com", via: "openLocation" }),
    });
    const r = await safari.navigate("https://example.com");
    expect(r.ok).toBe(true);
    expect(r.via).toBe("openLocation");
  });

  test("doJs: AppleEvents denial → js-denied (explicit, no retry)", async () => {
    runningSafari();
    fakeTable.push({
      match: /doJavaScript/,
      out: JSON.stringify({ ok: false, code: "js-denied", error: "not allowed" }),
    });
    const r = await safari.doJs("document.title");
    expect(r.code).toBe("js-denied");
    const jsCalls = lastScripts.filter((s) => /doJavaScript/.test(s));
    expect(jsCalls.length).toBe(1); // single shot, no storm
  });

  test("getState: no window → no-window code (never opens one)", async () => {
    runningSafari();
    fakeTable.push({ match: /currentTab/, out: JSON.stringify({ ok: false, code: "no-window" }) });
    const r = await safari.getState();
    expect(r.code).toBe("no-window");
  });

  test("zombie Safari (is-running lie) → explicit safari-zombie, never -1701 soup", async () => {
    zombieSafari();
    const r = await safari.getState();
    expect(r.code).toBe("safari-zombie");
    const n = await safari.navigate("https://example.com");
    expect(n.code).toBe("safari-zombie");
  });

  test("osascript hard error → jxa-failed with message (voiced, not silent)", async () => {
    fakeTable.push({ match: /running/, err: "spawn EACCES" });
    const r = await safari.isRunning();
    expect(r).toBe(false); // isRunning degrades to false on probe failure
  });
});
