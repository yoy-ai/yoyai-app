/**
 * R55 - cdp-browser.js blueprint completion guards (AME Cycle 53)
 *
 * Contract: the 4-part blueprint (specs/cdp-browser-accessor-spec.md v2)
 * is COMPLETE as of pin a08e722a (C52 final). The original 96KB megafile
 * is now a 9,488B facade over a one-way family DAG:
 *
 *   cdp-chrome-finder.js  (C44b, pure discovery)
 *   cdp-state.js          (C45, accessor seam: all mutable state)
 *   cdp-launch.js         (C50, part 1/4: port + launch family)
 *   cdp-session.js        (C51, part 2/4: CRI connect + teardown)
 *   cdp-nav.js            (C52, part 3/4: nav/content/modal/login/tabs)
 *   cdp-browser.js        (head, part 4/4: availability/newTab/clickAt/
 *                          window family + 30-export facade)
 *
 * These guards lock the WRAP-UP state: family inventory, facade surface,
 * arity closed form, one-way requires, lazy CRI, module-scope state policy,
 * size bands. Any future surgery on this family must evolve these guards
 * (guards-follow-code, C50 precedent).
 *
 * [C938 re-pin 2026-11-12, base c123ef981] Guards re-pinned to the
 * post-G13/G15/lane-B family shape. All drift has merged-PR provenance:
 *  - #1738/#1739 (G13, 80f10c591/5f07d4066): upload/drag-drop/scroll/
 *    beforeunload modules wired into the facade (+6 exports, head +~3.3KB)
 *  - 7c6fe58c8 (G15): hoverPage trusted-hover primitive (+1 export)
 *  - f42bd4a14/df0e067914/6959856410 (Lane B observability): __laneBCounters
 *    + __laneBResetForTests observers, 7 named warn-once/single-flight
 *    counters in nav/launch/session/finder (blamed individually in G7)
 *  - 217e1993c (G14): cdp-dialog-policy.js joins the family (15th file)
 *  - PR#868 R1/R2 (56ab5bd97) + #1698 sweep (55dbee965): nav zone growth
 *    17,262 -> 20,102B
 * Predecessor 06a53a8df already declared this band "separate band" red.
 */

const fs = require("fs");
const path = require("path");
import { countMatches } from "../helpers/source-pin.js";

const REPO = path.resolve(__dirname, "../../..");
const TOOLS = path.join(REPO, "src/tools");
const HEAD = path.join(TOOLS, "cdp-browser.js");
const PIN = "a08e722a";

const FACADE_NAMES = [
  "navigate",
  "clickLoginButtonViaAX",
  "getText",
  "getHTML",
  "executeJS",
  "screenshot",
  "quickCapture",
  "cdpPipe",
  "click",
  "type",
  "getPageRepresentation",
  "clickByRef",
  "typeByRef",
  "getActiveUrl",
  "getTitle",
  "newTab",
  "clickAt",
  "listWindows",
  "handleModal",
  "_groupTabsByWindow",
  "_suggestLoggedInTabs",
  "captureFailureEvidence",
  "listTabs",
  "setActiveTab",
  "disconnect",
  "closeCDP",
  "isAvailable",
  "isCDPPortOpen",
  "ensureChromeWithDebug",
  "_resetClient",
  // [C938 / G13 #1738-#1739] UI-gap modules wired into the facade
  "uploadFileToInput",
  "dragDropTo",
  "scrollPage",
  "guardUnloadDialog",
  "selectDropdownOption",
  // [C938 / G15 7c6fe58c8] trusted hover primitive
  "hoverPage",
  // [C938 / G13 80f10c591] internal helper surfaced for guards
  "_resolveWindowMap",
  // [C938 / Lane B f42bd4a14] observability observers (arrow-form exports)
  "__laneBCounters",
  "__laneBResetForTests",
];

function src(f) {
  return fs.readFileSync(path.join(TOOLS, f), "utf8");
}

function exportNames(text) {
  // [C938] line-based parser: handles `name,`, `name: fn,` and multi-line
  // arrow entries (`__laneBCounters: () => ...`) the old comma-split regex
  // could not (it produced phantom entries like "false);").
  const m = text.match(/module\.exports\s*=\s*\{([\s\S]*?)\n\};/);
  if (!m) return [];
  const names = [];
  for (let line of m[1].split("\n")) {
    line = line.trim().replace(/,$/, "");
    const id = line.match(/^([A-Za-z_$][\w$]*)\s*(?::|$)/);
    if (id) names.push(id[1]);
  }
  return names;
}

describe("R55 cdp blueprint completion (Cycle 53)", () => {
  const head = src("cdp-browser.js");
  const nav = src("cdp-nav.js");
  const launch = src("cdp-launch.js");
  const session = src("cdp-session.js");
  const finder = src("cdp-chrome-finder.js");
  const state = src("cdp-state.js");

  const familyFiles = fs
    .readdirSync(TOOLS)
    .filter((f) => /^cdp-.*\.js$/.test(f))
    .sort();

  const facade = exportNames(head);
  const navExports = exportNames(nav);
  const launchExports = exportNames(launch);
  const sessionExports = exportNames(session);

  test("G1 family inventory: exactly 18 cdp files (blueprint + C75/G14 + BU-gap sentinels)", () => {
    // [AME C75] cdp-cookie-banner.js added (P0 Cookie/Consent Banner
    // auto-dismiss, BOSS DIRECTIVE 2026-10-19) — same family naming
    // convention, wired in-function from getCDPClient (cdp-session.js).
    // [AME C79] cdp-interact.js + cdp-registry.js added (nav monolith split:
    // interact = click/type/modal family; registry = capture/evidence/ref/
    // login-AX/tabs/conn-recovery family).
    expect(familyFiles).toEqual([
      "cdp-browser.js",
      "cdp-chrome-finder.js",
      "cdp-cookie-banner.js",
      // [G14 217e1993c 2026-11-11] cdp-dialog-policy.js — tiered native
      // dialog decisions (beforeunload no longer blanket accept:true).
      "cdp-dialog-policy.js",
      // [BU-gap U8 2026-11-29] cdp-domain-guard.js — opt-in block/allow domain
      // guard armed non-blocking from cdp-session connect (default OFF).
      "cdp-domain-guard.js",
      // [BU-gap U7 2026-11-29] cdp-evaluate-guard.js — cdp-evaluate hardening
      // (return-shape guard family).
      "cdp-evaluate-guard.js",
      // [W-INPUT 2026-10-23] cdp-input.js added — trusted isTrusted=true input
      // engine (CDP Input domain: click/click_coords/type/key_seq, shadow-piercing).
      "cdp-input.js",
      "cdp-interact.js",
      "cdp-launch.js",
      // [DEBT 2026-11-17 COMPLEXITY BATCH 3] cdp-nav-settle.js added — settle
      // detection predicates (load/network/url) extracted from cdp-nav.js
      // navigate() so it keeps only loop + timeout policy.
      "cdp-nav-settle.js",
      "cdp-nav.js",
      "cdp-registry.js",
      // [P2-4 2026-11-07] cdp-render-recovery.js — bounded render recovery
      // ladder (verify-gated settle->fresh_nav, anti-blind-retry by shape),
      // CDP counterpart of the desktop focus-recovery ladder (#1262/#1267).
      "cdp-render-recovery.js",
      // [W-RENDER 2026-10-24] cdp-render.js — render discipline verbs
      // (waitSettled / freshNav / chain) for zombie-render SPAs.
      "cdp-render.js",
      // [R1/R2 PORT 2026-10-20] two intentional single-source modules:
      //   cdp-settle.js        -> shared page-readiness barrier (PR #868 R1)
      //   cdp-session-store.js -> per-origin login + attach memory (PR #868 R2)
      "cdp-session-store.js",
      "cdp-session.js",
      "cdp-settle.js",
      "cdp-state.js",
    ]);
  });

  test("G2 facade surface: 39 exports, exact legacy-compatible list", () => {
    // [C938] 30 -> 37 static + 2 arrow-form observers = 39 (provenance in
    // FACADE_NAMES comments). Pinned BY NAME so silent drift still reds.
    expect(facade.length).toBe(39);
    expect([...facade].sort()).toEqual([...FACADE_NAMES].sort());
  });

  test("G3 facade arity closed form: 12 head + 22 nav + 4 launch + 3 session (lane-B observer shared)", () => {
    const headDefined = facade.filter((n) => new RegExp(`^(async )?function ${n}\\(`, "m").test(head));
    const navDestructure = (() => {
      const m = head.match(/const\s*\{([^{}]*)\}\s*=\s*require\("\.\/cdp-nav"\)/);
      return m
        ? m[1]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    })();
    const viaNav = facade.filter((n) => navDestructure.includes(n) && navExports.includes(n));
    const viaLaunch = facade.filter(
      (n) => launchExports.includes(n) && n !== "CDP_PORT" && n !== "LAUNCH_FAIL_COOLDOWN_MS",
    );
    const viaSession = facade.filter((n) => sessionExports.includes(n));
    // [C938] 5 -> 12: G13 selectDropdownOption/uploadFileToInput/
    // dragDropTo/scrollPage/guardUnloadDialog/_resolveWindowMap + G15
    // hoverPage now defined in the head itself.
    expect(headDefined.length).toBe(12);
    expect(navDestructure.length).toBe(22);
    expect(viaNav.length).toBe(21);
    // [C938] viaLaunch 2 -> 4: lane-B observer names pass through the
    // facade (head re-exports its own arrow observers under the same names
    // the launch zone exports).
    expect(viaLaunch.length).toBe(4);
    // [C938] viaSession 2 -> 3: the session zone also exports a
    // __laneBCounters observer (6959856410, Lane B teardown counters).
    // __laneBCounters therefore appears in BOTH the launch and session
    // groups; the accounted Set below dedupes it, keeping the 39-name
    // closed form exact (12+21+4+3 = 40 raw, 39 unique).
    expect(viaSession.length).toBe(3);
    // [C938] nav exports 23 -> 26 (Lane B test hooks + counter exports):
    //  - _typeRealAndSelect: nav-internal type() helper (never destructured)
    //  - _isConnError: destructured by head for internal use, not re-exported
    //  - __laneBEscalationWarnOnceForTest: lane-B test hook, facade-invisible
    // [2026-12-04 win-sync w1138a] 26 -> 27: __tabReuseMatchForTests (test hook for the opaque-origin
    // matcher; hidden from the facade like the other __laneB hooks).
    expect(navExports.length).toBe(27);
    expect(navExports).toContain("_typeRealAndSelect");
    expect(navDestructure).not.toContain("_typeRealAndSelect");
    expect(navExports).toContain("_isConnError");
    expect(navExports).toContain("__laneBEscalationWarnOnceForTest");
    expect(facade).not.toContain("__laneBEscalationWarnOnceForTest");
    // every facade name accounted for exactly once across the four groups
    const accounted = new Set([...headDefined, ...viaNav, ...viaLaunch, ...viaSession]);
    expect(accounted.size).toBe(39);
    expect([...accounted].sort()).toEqual([...facade].sort());
  });

  test("G4 head requires each family part exactly once", () => {
    for (const part of ["cdp-chrome-finder", "cdp-state", "cdp-launch", "cdp-session", "cdp-nav"]) {
      const re = new RegExp(`require\\("\\.\\/${part}"\\)`, "g");
      expect(countMatches(head, re)).toBe(1);
    }
  });

  test("G5 one-way DAG: no part requires cdp-browser; head requires all parts", () => {
    for (const [name, text] of [
      ["cdp-nav.js", nav],
      ["cdp-launch.js", launch],
      ["cdp-session.js", session],
      ["cdp-chrome-finder.js", finder],
      ["cdp-state.js", state],
    ]) {
      expect(text.includes('require("./cdp-browser")')).toBe(false);
    }
    expect(head.includes('require("./cdp-nav")')).toBe(true);
    expect(head.includes('require("./cdp-session")')).toBe(true);
    expect(head.includes('require("./cdp-launch")')).toBe(true);
  });

  test("G6 chrome-remote-interface stays lazy: no top-level CRI require", () => {
    for (const [name, text] of [
      ["cdp-browser.js", head],
      ["cdp-nav.js", nav],
      ["cdp-launch.js", launch],
      ["cdp-session.js", session],
      ["cdp-chrome-finder.js", finder],
    ]) {
      const topLevel = text.match(/^const\s+\w+\s*=\s*require\("chrome-remote-interface"\)/m);
      expect(topLevel).toBeNull();
    }
    // the single lazy require lives inside getCDP in cdp-session
    expect(session).toMatch(/require\("chrome-remote-interface"\)/);
  });

  test("G7 module-scope state policy: head stays ZERO let; parts hold exactly the 7 named counters (C45 seam, Lane B amendment)", () => {
    // [C938 amendment] The C45 "zero lets across the family" invariant was
    // superseded by Lane B observability (06a53a8df set the precedent on
    // the HEAD: mutable state must live in cdp-state — head keeps ZERO).
    // Parts may hold ONLY named warn-once / single-flight counters, every
    // one blamed below. Any NEW module-scope let still reds this guard.
    expect((head.match(/^let /gm) || []).length).toBe(0);
    const namedLets = {
      // f42bd4a14 (Lane B §5 batch 10, 2026-11-09): nav escalation warn-once
      "cdp-nav.js": ["_laneBEscalationWarned"],
      // df0e067914 (Lane B §5): warn-once now owned by noteIssue — ZERO module let here.
      "cdp-launch.js": [],
      // 6959856410 (Lane B §5, 2026-11-10): session teardown error/warn pairs
      "cdp-session.js": [
        "_disconnectCloseErrors",
        "_disconnectCloseWarned",
        "_killGroupFallbackErrors",
        "_killGroupFallbackWarned",
      ],
      // df0e067914 (Lane B §5, 2026-11-10): finder registry lookup warn-once
      "cdp-chrome-finder.js": ["_registryLookupWarned"],
    };
    const texts = {
      "cdp-nav.js": nav,
      "cdp-launch.js": launch,
      "cdp-session.js": session,
      "cdp-chrome-finder.js": finder,
    };
    for (const [name, allowed] of Object.entries(namedLets)) {
      const found = (texts[name].match(/^let ([A-Za-z_$][\w$]*)/gm) || []).map((l) => l.replace(/^let /, ""));
      expect(found.sort()).toEqual([...allowed].sort());
    }
  });

  test("G8 head weight band: 15,000-19,000 bytes / 400-480 lines (statSync bytes)", () => {
    // [2026-10-23 re-base] TabGovernor gate in newTab() added ~24 lines / ~230B.
    // [C938 re-base] G13 #1738/#1739 (+~3.3KB wiring) + G15 hoverPage +
    // Lane B observers: 9,488B -> 17,571B / 458 lines at pin c123ef981.
    const bytes = fs.statSync(HEAD).size;
    const lines = head.split("\n").length;
    expect(bytes).toBeGreaterThanOrEqual(15000);
    expect(bytes).toBeLessThanOrEqual(19000);
    expect(lines).toBeGreaterThanOrEqual(400);
    expect(lines).toBeLessThanOrEqual(480);
  });

  test("G9 launch zone: 4+ exports incl. port probe, ensure, cooldown consts", () => {
    for (const n of ["isCDPPortOpen", "ensureChromeWithDebug", "CDP_PORT", "LAUNCH_FAIL_COOLDOWN_MS"]) {
      expect(launchExports).toContain(n);
    }
    expect(launchExports.length).toBeGreaterThanOrEqual(4);
  });

  test("G10 session zone: connect + teardown quartet; head re-exports both public", () => {
    for (const n of ["getCDP", "getCDPClient", "disconnect", "closeCDP"]) {
      expect(sessionExports).toContain(n);
    }
    expect(facade).toContain("disconnect");
    expect(facade).toContain("closeCDP");
    expect(facade).not.toContain("getCDP");
    expect(facade).not.toContain("getCDPClient");
  });

  test("G11 nav zone: [C79/C938] 17-21.5KB head zone, auth-guard nav+registry only", () => {
    const bytes = fs.statSync(path.join(TOOLS, "cdp-nav.js")).size;
    expect(bytes).toBeGreaterThanOrEqual(17000); // [AME C79] 72,723B -> ~17KB
    // [C938] 17,262 -> 20,102B: PR#868 R1/R2 (56ab5bd97) + Lane B
    // (f42bd4a14) + #1698 sweep (55dbee965). Band widened, not removed.
    // [2026-12-04 win-sync w1138a] 21,500 -> 21,800: +~250B for the opaque-origin matcher owner
    // (_tabReuseMatch). Band widened by the measured delta, not removed.
    // [2026-12-12 P0-B] 21,800 -> 24,200: +~2.3KB for the _googleSigninOnce hook (measured 24,057).
    // The behaviour lives in the single owner google-signin-escalation.js; cdp-nav keeps only the
    // ~56-line call site so the login chain stays in one place.
    // [2026-12-13 SITE-CONSENT] 24,200 -> 26,200: +1,787B measured (24,057 -> 25,844) for the
    // per-site consent gate: the checkConsent() precondition in _w30EscalateOnce plus the
    // consentRequired ask attached to the wall report. The permission logic itself lives in the
    // single owner site-consent-store.js; cdp-nav keeps only the two call sites. Band widened by
    // the measured delta, not removed.
    expect(bytes).toBeLessThanOrEqual(26200);
    expect(nav.includes('require("./auth-guard")')).toBe(true);
    const registry = fs.readFileSync(path.join(TOOLS, "cdp-registry.js"), "utf8");
    expect(registry.includes('require("./auth-guard")')).toBe(true); // [C79] _suggestLoggedInTabs dep
    expect(head.includes('require("./auth-guard")')).toBe(false);
    expect(launch.includes('require("./auth-guard")')).toBe(false);
    expect(session.includes('require("./auth-guard")')).toBe(false);
  });

  test("G12 blueprint target retired: head far under megafile line; nav seam locked", () => {
    // the blueprint's original target is done: 96,079B megafile -> facade
    const bytes = fs.statSync(HEAD).size;
    expect(bytes).toBeLessThan(40960);
    // cdp-nav itself remains a P1 megafile (72,723B) - any future second
    // cut must keep the 26-export surface and the head 22-destructure
    // [C938] 23 -> 26: __laneBCounters / __laneBResetForTests /
    // __laneBEscalationWarnOnceForTest (Lane B observability, f42bd4a14).
    expect(navExports.length).toBe(27);
    const m = head.match(/const\s*\{([^{}]*)\}\s*=\s*require\("\.\/cdp-nav"\)/);
    const destructure = m
      ? m[1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    expect(destructure.length).toBe(22);
  });
});
