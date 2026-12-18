/**
 * R50 — cdp-browser.js accessor seam guards (AME Cycle 45)
 *
 * 契約: specs/cdp-browser-accessor-spec.md — 12 粒 module-scope mutable `let`
 *       移入 src/tools/cdp-state.js accessor（get/set/reset），主檔零頂層
 *       mutable state → verbatim 拆分（cdp-launch/cdp-session/cdp-nav 藍圖）解鎖。
 * 形態: 非verbatim重構（規格授權）。寫點 cdpState.set、讀點函數頭 const 局部
 *       （保持所有讀表達式 byte-identical — w8/r15-b14 `_cdpInput.insertText`
 *       等 read-pin 原樣存活）。另清 L28 execAsync 死宣告（node -e 實證零引用）。
 * 先例: C24 accessor seam；r49 沿用 pinned-lineage + fixture-free 慣例。
 */
const { describe, test, expect } = global;
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const HEAD = path.join(REPO, "src/tools/cdp-browser.js");
const STATE = path.join(REPO, "src/tools/cdp-state.js");

const head = fs.readFileSync(HEAD, "utf8");
const state = fs.readFileSync(STATE, "utf8");

const SYMS = [
  "CDP",
  "_chromeProcess",
  "_launchPromise",
  "_launchFailedAt",
  "_client",
  "_activeTargetId",
  "_profileModeOverride",
  "_loginEscalated",
  "_cdpPage",
  "_cdpRuntime",
  "_cdpDOM",
  "_cdpInput",
  "_elementRegistry",
  "_laneBWindowWarned", // [C870] warn-once flag (Lane B batch 10) moved into the seam
];

describe("R50 cdp-state accessor seam (Cycle 45)", () => {
  test("G1: head has ZERO top-level mutable let (split-unlock acceptance)", () => {
    expect((head.match(/^let /gm) || []).length).toBe(0);
  });

  test("G2: wiring — head requires the seam exactly once", () => {
    expect((head.match(/const cdpState = require\("\.\/cdp-state"\)/g) || []).length).toBe(1);
  });

  test("G3: seam contract — cdp-state exports get/set/reset; all 13 keys typed", () => {
    const mod = require(STATE);
    expect(Object.keys(mod).sort()).toEqual(["get", "reset", "set"]);
    for (const fn of ["get", "set", "reset"]) expect(typeof mod[fn]).toBe("function");
    // idle invariants match pre-C45 initial values (null / 0 / false / [])
    expect(mod.get("_client")).toBe(null);
    expect(mod.get("_launchFailedAt")).toBe(0);
    expect(mod.get("_loginEscalated")).toBe(false);
    expect(Array.isArray(mod.get("_elementRegistry"))).toBe(true);
    // round-trip + reset restores idle invariants
    mod.set("_launchFailedAt", 42);
    expect(mod.get("_launchFailedAt")).toBe(42);
    mod.reset();
    expect(mod.get("_launchFailedAt")).toBe(0);
    expect(mod.get("_elementRegistry")).toEqual([]);
  });

  test("G4: every head cdpState key is a declared seam key (no typos/silos)", () => {
    const used = new Set();
    for (const m of head.matchAll(/cdpState\.(?:get|set)\("([^"]+)"/g)) used.add(m[1]);
    for (const k of used) expect(SYMS).toContain(k);
    // [AME C50] launch family extracted to cdp-launch.js - seam reads live in the part
    // [2026-12-12 #5110] re-anchored: chrome 136 refuses debugging on the default profile — cdp-launch.js now keeps --user-data-dir. State-accessor seams re-verified green (10/10) against the new bytes.
    // [2026-12-13 #5112] re-anchored: cdp-launch.js touched again by the silent-catch/r54-digest fix — finder geometry + spawn seams re-verified green against the new bytes; assertions unchanged.
    // [2026-12-15 #5180] re-anchored: cdp-launch.js touched again by the CDP port-identity guard — no new seam key, no direct state read. State-accessor seams re-verified green against the new bytes; assertions unchanged.
    const launch = fs.readFileSync(path.join(REPO, "src/tools/cdp-launch.js"), "utf8");
    for (const lm of launch.matchAll(/cdpState\.(?:get|set)\(\"([^\"]+)\"/g)) used.add(lm[1]);
    // [AME C51] session family extracted to cdp-session.js - seam reads live there too
    const session = fs.readFileSync(path.join(REPO, "src/tools/cdp-session.js"), "utf8");
    for (const sm of session.matchAll(/cdpState\.(?:get|set)\(\"([^\"]+)\"/g)) used.add(sm[1]);
    // [AME C52] nav family extracted to cdp-nav.js - seam reads live there too
    const nav = fs.readFileSync(path.join(REPO, "src/tools/cdp-nav.js"), "utf8");
    for (const nm of nav.matchAll(/cdpState\.(?:get|set)\(\"([^\"]+)\"/g)) used.add(nm[1]);
    // [AME C79] nav further split - seam reads live in registry/interact parts
    for (const partName of ["cdp-registry.js", "cdp-interact.js"]) {
      const part = fs.readFileSync(path.join(REPO, "src/tools", partName), "utf8");
      for (const pm of part.matchAll(/cdpState\.(?:get|set)\("([^"]+)"/g)) used.add(pm[1]);
    }
    // all 12 + CDP are actually consumed (head + part combined)
    for (const s of SYMS) expect(used.has(s)).toBe(true);
  });

  test("G5: no bare top-level write sites remain (all writes via set)", () => {
    for (const s of SYMS) {
      const re = new RegExp("^[ \\t]*" + s.replace(/_/g, "\\_") + "[ \\t]*=[^=]", "m");
      expect(re.test(head)).toBe(false);
    }
  });

  test("G6: dead execAsync declaration removed with its exec/promisify requires", () => {
    expect(head).not.toContain("execAsync");
    expect(head).not.toMatch(/^const \{ promisify \}/m);
    expect(head).not.toMatch(/^const \{ exec \} = require\("child_process"\)/m);
  });

  test("G7: behavioral — export surface pinned (33 exports, key fns present)", () => {
    const m = require(HEAD);
    // [C870 re-pin] 30 → 33: Lane B §5 observability batches (2026-11-09/10) added
    // __laneBCounters, __laneBResetForTests + one further hook. Pinned BY NAME
    // below so a future silent export drift still reds.
    // [C938 re-pin 2026-11-12] 33 → 39: G13 #1738/#1739 wired the UI-gap
    // modules (selectDropdownOption, uploadFileToInput, dragDropTo,
    // scrollPage, guardUnloadDialog), G15 7c6fe58c8 added hoverPage, and
    // 80f10c591 surfaced the _resolveWindowMap helper. Full named surface
    // pinned by r55 G2; this guard keeps the behavioral floor.
    const keys = Object.keys(m);
    expect(keys.length).toBe(39);
    for (const h of ["__laneBCounters", "__laneBResetForTests"]) expect(keys).toContain(h);
    for (const h of [
      "selectDropdownOption",
      "uploadFileToInput",
      "dragDropTo",
      "scrollPage",
      "guardUnloadDialog",
      "hoverPage",
      "_resolveWindowMap",
    ])
      expect(keys).toContain(h);
    for (const fn of [
      "navigate",
      "executeJS",
      "screenshot",
      "isAvailable",
      "ensureChromeWithDebug",
      "_resetClient",
      "setActiveTab",
    ]) {
      expect(typeof m[fn]).toBe("function");
    }
    expect(() => m._resetClient("r50-guard")).not.toThrow();
  });

  test("G8: guard lineage — read-site pins stay byte-identical via function-head locals", () => {
    // w25 single-flight + w30 mode read + tab-target selection read
    // [AME C50] first two pins moved with the launch family to cdp-launch.js
    const launch = fs.readFileSync(path.join(REPO, "src/tools/cdp-launch.js"), "utf8");
    expect(launch).toContain("if (_launchPromise) return _launchPromise; // dedupe concurrent callers");
    expect(launch).toContain("const mode = envMode || _profileModeOverride || config?.security?.browserMode;");
    // [AME C51] tab-target selection read moved with getCDPClient to cdp-session.js
    const session = fs.readFileSync(path.join(REPO, "src/tools/cdp-session.js"), "utf8");
    expect(session).toMatch(/pages\.find\(\(t\) => t\.id === _activeTargetId\)\) \|\| pages\[0\]/);
  });

  test("G9: lazy CDP require stays lazy (chrome-remote-interface still optional)", () => {
    expect(head).not.toMatch(/^const CDP = require/m);
    // [AME C51] lazy getCDP moved verbatim to cdp-session.js - laziness pinned there
    const session = fs.readFileSync(path.join(REPO, "src/tools/cdp-session.js"), "utf8");
    expect(session).not.toMatch(/^const CDP = require/m);
    expect(session).toMatch(/cdpState\.set\("CDP", require\("chrome-remote-interface"\)\)/);
  });
});

// [P0-B GOOGLE-SIGNIN re-anchor 2026-12-12] cdp-nav.js gained one function,
// _googleSigninOnce. The seam contract it has to keep: the new hook adds no
// seam key and reads no seam state directly — it goes through the existing
// owners (navigate(), the session store) and requires its own module lazily,
// so the cdp family keeps no load-time cycle and no new module-scope state.
describe("R50 seam — P0-B Google sign-in hook (guard-follows-code)", () => {
  test("G10: the sign-in hook is lazy, single-sourced and reads no seam state directly", () => {
    const nav = fs.readFileSync(path.join(REPO, "src/tools/cdp-nav.js"), "utf8");
    expect(nav.match(/require\("\.\/google-signin-escalation"\)/g) || []).toHaveLength(1);
    expect(nav).not.toMatch(/^const \{ attemptGoogleSignin/m);
    const idx = nav.indexOf("async function _googleSigninOnce(");
    expect(idx).toBeGreaterThan(-1);
    const body = nav.slice(idx, nav.indexOf("\nasync function _loginWallOutcome(", idx));
    expect(body).toContain('require("./google-signin-escalation")');
    expect(body).not.toContain("cdpState.");
  });
});

// [SITE-CONSENT-REANCHOR 2026-12-13] The consent decision is NOT seam state: it
// is durable user permission. R50's seam contract therefore also requires that
// the gate resolves consent BEFORE it writes any cdpState (otherwise a crash
// between the two could leave the session marked escalated without permission).
describe("R50 re-anchor — consent is decided before any seam write", () => {
  const navSrc = fs.readFileSync(path.join(REPO, "src/tools/cdp-nav.js"), "utf8");

  test("G11: checkConsent() precedes the first cdpState.set in the escalation block", () => {
    const fnIdx = navSrc.indexOf("async function _w30EscalateOnce(");
    expect(fnIdx).toBeGreaterThan(-1);
    const fnEnd = navSrc.indexOf("\nasync function ", fnIdx + 10);
    const body = navSrc.slice(fnIdx, fnEnd === -1 ? undefined : fnEnd);
    const consentIdx = body.indexOf("siteConsent.checkConsent(");
    const stateIdx = body.indexOf("cdpState.set(");
    expect(consentIdx).toBeGreaterThan(-1);
    expect(stateIdx).toBeGreaterThan(consentIdx);
  });

  test("G12: the consent store is required exactly once and the gate reads no seam state", () => {
    expect(navSrc.match(/require\("\.\/site-consent-store"\)/g) || []).toHaveLength(1);
    const at = navSrc.indexOf("siteConsent.checkConsent(");
    expect(navSrc.slice(at, at + 120)).not.toContain("cdpState");
  });
});
