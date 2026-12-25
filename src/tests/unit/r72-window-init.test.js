// [re-anchor 2026-12-21 — Charles, Rosetta guard] src/main/whenready-orchestrator.js touched (one delayed require('./rosetta-guard') call after createWindow); no assertion moved — suite re-run green.
// r72: AME C70 guard — main.js createWindow zone extracted to src/window-init.js
// Lineage: pinned @ 6d5d8d31, then three forward amendments that only ADDED
// observability — u011 (1db15272, openExternal warn trail),
// W1742 (2026-11-09, three warn trails), p35 (2026-11-11, 16 console.log →
// logger.debug). Control flow was unchanged by all three.
// [2026-11-13 debt beat] byte-pin → sha256 (idiom: r96 #2243). The pre-amendment
// bytes used to be rebuilt line-for-line by three amendment tables plus four
// reverse-transform functions, only to be string-compared with the part body; the
// tables had to store the old buggy forms verbatim, so the guard itself read as
// live silent catches. One digest pin replaces the entire reconstruction:
// digest equality IS byte equality — same guarantee, same failure signal.
//  G1 body pin  — sha256(createWindow body) === BODY_SHA256
// Re-pinned 2026-11-18 (Boss: support sub-agents must be headless): createWindow gained a skipTaskbar entry
// and the headless test became one module-level helper (_isHeadless) used by the window option, the show
// guards and the tray icon. No behaviour change for a normal instance; a headless worker is now invisible on
// Windows/Linux as well as macOS.
//  G2 wiring    — main requires part, ctx accessors complete, call sites pass ctx
//  G3 host readers intact — all 12 stable names + mainWindow still referenced in main
//  G4 zone purity — part requires only relative ./ paths or builtins
//  G5 census replay — ctx.NAME counts identical to surgery AST census (101 total)
//  G6 round-trip anchor — exactly one createWindow decl, body opens on it
//  G7 restart-domain honesty — part header documents Electron-main restart requirement
//  G8 contract — part exports { createWindow }, signature takes ctx
//  G9 C580 amendment — renderer-crash recovery is wired, not silently dropped
//  G10 W1742 trails — three formerly silent catches leave warn trails (Bible §5)
const { createHash } = require("crypto");
const fs = require("fs");
const path = require("path");
import { countMatches } from "../helpers/source-pin.js";

const REPO = path.resolve(__dirname, "../../..");
const MAIN = path.join(REPO, "src/main.js");
const PART = path.join(REPO, "src/window-init.js");

const SIG_NEW = "async function createWindow(ctx) {";
const RIDER = "\n\nmodule.exports = { createWindow };\n";
// sha256 of the part body: the signature line through the byte before RIDER.
// Re-pin recipe — run G1 and copy the digest it reports in the assertion message:
//   npx vitest run src/tests/unit/r72-window-init.test.js -t "G1"
// [2026-11-14 debt beat] re-pinned 806a0db4->ad26368a: attributed to fc1d7fcef (#2874
// single-owner PR, 2026-11-14); tree verified byte-equal to that blob = 0 masked drift.
// [2026-12-03 win-sync w1147] 9959c217 -> e30eb1cc -> 2805dd39 (probe detail renamed to `gone` so the
// renderer-recovery pin keeps its own anchor), census 61 -> 63 (+ctx.mainWindow, +ctx.nerveBus).
// Attribution: the window liveness probe (`_wiStartWindowLivenessProbe`) is armed inside createWindow and
// reads mainWindow + nerveBus; purely additive, no control-flow change. Ported from window-sandbox 887a29722.
const BODY_SHA256 = "2805dd3973e028472f850b39b594361406d9c6085c047b3f1d44525eb0e27dc8";
// [2026-11-22 A2 wiring red-proof] re-pinned 1c853251->9959c217 (digest from G1's own
// assertion message per the recipe above): attributed to test/a2-gate-wiring-red
// (Charles 22:00 review). Pinned-span diff vs previous pin = inside _wiHardenSession
// ONLY: the deviceSemantics const moved from the permission-REQUEST handler closure
// up to _wiHardenSession scope, because the permission-CHECK handler also consults
// it (previously: any media permission *check* threw ReferenceError —
// deviceSemantics was out of scope there). Gate decisions byte-identical. No
// createWindow control-flow change.
// [2026-11-22 A2 settings:security-toggle-effect] re-pinned 24c83279->1c853251
// (digest taken from G1's own assertion message per the recipe above): attributed to
// fix/a2-security-toggle-effect. Pinned-span diff vs previous pin = the media-permission
// gate block + permission CHECK handler now consume the shared semantics module
// (src/shared/security-device-semantics.js) instead of private sec.camera === true /
// sec.microphone !== false literals. Camera/mic permission DECISIONS are byte-identical
// (module freezes the shipped opt-in/opt-out semantics); only the predicate call sites
// changed. No control-flow change. ctx.* census unchanged.
// [2026-11-20 debt beat 2151] re-pinned 6ea30ed6->24c83279 (digest taken from G1's own
// assertion message per the recipe above): attributed to #4254
// (fay/startup-budget-1120, startup-budget instrumentation, debt row L253). Pinned-span
// diff vs origin/main ec1641a0e = 3 purely-ADDED hunks: the 14-line _wiMarkWindowShown
// helper + a 1-line mark call on each show path (rAF flush + 5s fallback). 0 deleted,
// 0 modified bytes = 0 masked drift. Marks are fire-and-forget and never gate the show
// path. ctx.mainWindow census 58->61 (G5 re-census 91->94 below). No behaviour change.
// [2026-11-20 debt beat L436] re-pinned 8f205987->6ea30ed6: createWindow split into 11
// same-file verbatim-relocation helpers (_wi*, debt/longfn row 9.0). Bands moved
// byte-identical; declared micro-edits only: _wiLoadUi return;->return false; +
// return true; (orchestrator: if (!(await _wiLoadUi(ctx))) return;), helper
// signature lines, and the v1.5.86 require-line relocated verbatim into
// _wiInstallContextMenu. ctx.* census unchanged (G5 91 holds). No behaviour change.

const STABLE12 = [
  "loadConfig",
  "path",
  "fs",
  "app",
  "BrowserWindow",
  "globalShortcut",
  "systemPreferences",
  "shell",
  "nerveBus",
  "QA_MODE",
  "autoSetupLocalAI",
  "checkSecurity",
];
const READWRITE1 = ["mainWindow"];
const ALL = [...STABLE12, ...READWRITE1];

// [2026-11-13 debt beat] single hasher — one owner for every content pin here.
function sha256(str) {
  return createHash("sha256").update(str).digest("hex");
}
// Body = signature line .. byte before the RIDER trailer (header comments excluded,
// so documentation edits do not re-pin code bytes).
function partBody(part) {
  if (!part.endsWith(RIDER)) throw new Error("rider anchor missing — re-audit drift");
  const decl = part.indexOf(SIG_NEW);
  if (decl === -1) throw new Error("createWindow(ctx) signature missing — re-audit drift");
  return part.slice(decl, part.length - RIDER.length);
}

// AME C580 declared amendment (guards-follow-code), 2026-11-03 Alex:
// a crashed renderer used to be logged and then ignored — the window kept painting
// its last frame while the main process carried on (frozen desktop, live Telegram).
// The nerve block now reloads the window through runtime/renderer-recovery.js. That
// wiring sits outside the pinned body; G9 pins its presence, G5 keeps its ctx counts
// out of the surgery census.
const REC_A = "\n\n  // [Renderer recovery]";
const REC_B = "  ctx.rendererRecovery = rendererRecovery;\n\n";
const RECOVERY_CALLS = [
  "    rendererRecovery.handleUnresponsive();\n",
  "    rendererRecovery.handleResponsive();\n",
  "    rendererRecovery.handleGone(details);\n",
];
function recoveryAmendmentText(body) {
  const i = body.indexOf(REC_A);
  if (i === -1) throw new Error("recovery amendment start anchor missing — re-audit drift");
  const j = body.indexOf(REC_B, i);
  if (j === -1) throw new Error("recovery amendment end anchor missing — re-audit drift");
  let text = body.slice(i, j + REC_B.length);
  for (const c of RECOVERY_CALLS) {
    const n = body.split(c).length - 1;
    if (n !== 1) throw new Error("recovery call anchor count !== 1 (got " + n + ") — re-audit drift");
    text += c;
  }
  return text;
}

describe("r72: AME C70 window-init extraction", () => {
  test("G1 lineage: createWindow body matches the pinned sha256 (byte-equal by digest)", () => {
    const part = fs.readFileSync(PART, "utf8");
    expect(part.endsWith(RIDER)).toBe(true);
    const actual = sha256(partBody(part));
    expect(actual, "body drifted from pin — re-pin BODY_SHA256 to " + actual).toBe(BODY_SHA256);
  });

  test("G2 wiring: main requires part + ctx accessors complete + call sites pass ctx", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    expect(main.includes('const { createWindow } = require("./window-init");')).toBe(true);
    expect(main.includes("const windowInitCtx = {")).toBe(true);
    // 12 stable refs appear in the ctx block as shorthand entries (one per line)
    for (const n of STABLE12) expect(main.includes(" " + n + ",")).toBe(true);
    // 1 read-write let gets get+set pair
    // [2026-11-07 re-pin] 045a5ad70 ESLint reformat made accessor multi-line — accept both shapes
    for (const n of READWRITE1)
      expect(
        new RegExp(
          "get " +
            n +
            "\\(\\)\\s*\\{\\s*return " +
            n +
            ";\\s*\\},\\s*set " +
            n +
            "\\(v\\)\\s*\\{\\s*" +
            n +
            " = v;\\s*\\}",
        ).test(main),
      ).toBe(true);
    // AME C481 2026-10-31: whenReady boot body → src/main/whenready-orchestrator.js —
    // createWindow call sites now split across BOTH files (boot call in orchestrator,
    // restart call stays in main). Count across main+orchestrator (C188 main+module idiom).
    const orchSrc = fs.readFileSync(path.join(REPO, "src/main/whenready-orchestrator.js"), "utf8");
    // AME C529 2026-11-02: window-lifecycle band (activate/dock-recreate handler) ->
    // src/main/window-lifecycle-band.js — createWindow call sites now split across
    // THREE files (boot call in orchestrator, dock-recreate call in lifecycle band,
    // main keeps zero). Count across all three (C481 two-file idiom extended).
    const bandSrc = fs.readFileSync(path.join(REPO, "src/main/window-lifecycle-band.js"), "utf8");
    const callLines = [...main.split("\n"), ...orchSrc.split("\n"), ...bandSrc.split("\n")].filter(
      (l) => l.includes("createWindow(") && !l.trim().startsWith("function") && !l.trim().startsWith("//"),
    );
    expect(callLines.length).toBe(2);
    for (const c of callLines) expect(c.includes("windowInitCtx")).toBe(true);
    // no bare calls remain
    const allSrc = main + "\n" + orchSrc + "\n" + bandSrc;
    expect((allSrc.match(/(?<![.\w$])createWindow\(\)/g) || []).length).toBe(0);
  });

  test("G3 host readers intact: all names still referenced outside ctx block in main", () => {
    const mainLines = fs.readFileSync(MAIN, "utf8").split("\n");
    let outside = 0;
    for (const n of ALL) {
      const re = new RegExp("(?<![.\\w$])" + n + "\\b");
      const hit = mainLines.some(
        (l) =>
          re.test(l) &&
          !l.includes("get " + n + "()") &&
          !l.includes("set " + n + "(v)") &&
          !l.includes("windowInitCtx") &&
          !l.includes("WINDOW CREATION"),
      );
      if (hit) outside++;
    }
    expect(outside).toBe(ALL.length);
  });

  test("G4 zone purity: part requires only relative ./ paths or builtins", () => {
    const part = fs.readFileSync(PART, "utf8");
    const reqs = part.match(/require\("[^"]+"\)/g) || [];
    expect(reqs.length).toBeGreaterThanOrEqual(4);
    const BUILTIN = new Set(["path", "fs", "os", "electron"]);
    let rel = 0;
    for (const r of reqs) {
      const p = r.slice(9, -2);
      expect(p.startsWith("./") || BUILTIN.has(p)).toBe(true);
      if (p.startsWith("./")) rel++;
    }
    expect(rel).toBeGreaterThanOrEqual(2);
  });

  test("G5 census replay: ctx.NAME counts identical to surgery AST census", () => {
    const part = fs.readFileSync(PART, "utf8");
    // C580 amendment counts belong to the recovery wiring, not the pinned surgery.
    const amend = recoveryAmendmentText(part);
    const CENSUS = {
      mainWindow: 63,
      path: 7,
      nerveBus: 8,
      globalShortcut: 2,
      app: 3,
      loadConfig: 3,
      systemPreferences: 3,
      shell: 2,
      fs: 2,
      BrowserWindow: 1,
      QA_MODE: 1,
      autoSetupLocalAI: 1,
      checkSecurity: 1,
    };
    let total = 0;
    for (const [n, k] of Object.entries(CENSUS)) {
      const re = new RegExp("ctx\\." + n + "\\b", "g");
      const amended = countMatches(amend, re);
      const c = countMatches(part, re) - amended;
      expect(c).toBe(k);
      total += c;
    }
    // [2026-11-14 debt beat] re-census 101->91, same single attribution as BODY_SHA256:
    // fc1d7fcef (#2874) replaced 8 ctx.mainWindow + 2 ctx.globalShortcut hand-copies with
    // owner-function args — pure mechanical, so the counts moved with them (58 / 2).
    // [2026-11-20 debt beat 2151] re-census 91->94 (mainWindow 58->61): #4254's
    // _wiMarkWindowShown adds 3 ctx.mainWindow refs (guard x2 + webContents probe).
    // Purely additive marks, same single attribution as BODY_SHA256 d764806d.
    // [2026-12-03 win-sync w1147] 94 -> 97 (+2 mainWindow, +1 nerveBus from the liveness probe).
    expect(total).toBe(97);
  });

  test("G9 C580 amendment: renderer-crash recovery is wired, not silently dropped", () => {
    const part = fs.readFileSync(PART, "utf8");
    const amend = recoveryAmendmentText(part);
    expect(amend).toContain('require("./runtime/renderer-recovery")');
    expect(amend).toContain("createRendererRecovery({");
    expect(amend).toContain("ctx.mainWindow.webContents.reload()");
    expect(amend).toContain("rendererRecovery.handleGone(details);");
  });

  test("G6 round-trip anchor: one createWindow decl, body opens on the ctx signature", () => {
    const part = fs.readFileSync(PART, "utf8");
    // exactly one declaration — no zombie pre-transform copy left behind
    expect((part.match(/function createWindow/g) || []).length).toBe(1);
    const body = partBody(part);
    expect(body.startsWith(SIG_NEW)).toBe(true);
    expect(body).not.toContain("async function createWindow() {");
    // round-trip marker that predates the extraction: initial heartbeat still in-zone
    expect(body).toContain('nerveBus.heartbeat("electron-window", { event: "created" });');
  });

  test("G7 restart-domain honesty: part header documents Electron-main restart requirement", () => {
    const part = fs.readFileSync(PART, "utf8");
    expect(part).toContain("[AME C70 2026-10-19]");
    expect(part.toLowerCase()).toContain("restart");
  });

  test("G8 contract: part exports { createWindow }, signature takes ctx", () => {
    const part = fs.readFileSync(PART, "utf8");
    expect(part).toContain("module.exports = { createWindow };");
    expect(part).toContain(SIG_NEW);
  });

  test("G10 W1742 amendment: three silent catches now leave warn trails (Bible §5)", () => {
    const part = fs.readFileSync(PART, "utf8");
    expect(part).toContain('console.warn("[Window] rAF repaint flush skipped:"');
    expect(part).toContain('console.warn("[Spellcheck] Dictionary dir mkdir failed:"');
    expect(part).toContain('console.warn("[Shortcuts] Accessibility change subscription failed:"');
    // zero silent catch remains inside the part body (fail-soft unchanged, trail added)
    expect(part).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
  });
});
