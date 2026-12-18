// r70: AME C68 guard — main.js initChatroomRelay zone extracted to src/chatroom-init.js
// Lineage: pinned @ f856bc89. Eight guards (C63 r65 playbook):
//  G1 lineage replay — reverse-transform part body === pinned zone bytes
//  G2 wiring — main requires part, ctx accessors complete, call sites pass ctx
//  G3 host readers intact — 18 names still referenced outside ctx block in main
//  G4 zone purity — part requires only relative ./ paths (+ builtin path/fs/os)
//  G5 census replay — ctx.NAME counts identical to surgery AST census (111 total)
//  G6 round-trip anchors — pinned zone contains the 3 pre-transform anchor lines
//  G7 restart-domain honesty — part header documents Electron-main restart requirement
//  G8 contract — part exports { initChatroomRelay }, signature takes ctx
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const PIN = "b2b632829"; // [2026-12-08 re-pin, David] Chat Link OFF for launch (Boss directive 2026-12-07). PIN is UNCHANGED: b2b632829 is still a sha on main and its src/chatroom-init.js is still byte-identical (sha256 163af9940b5b2fe4) to base 78848731e and to origin/main. What moved is the LIVE part: the single line `const YOY_LINK_ENABLED = true; // [REENABLE 2026-09-17] ...` became 6 comment lines + `const YOY_LINK_ENABLED = false;` inside function initYoyLink — exactly the OFF_FOR_LAUNCH_DELTA declared below. G1 now reverse-applies that one declared delta before the byte-equal compare, so any UNDECLARED edit to chatroom-init.js still trips it. No ctx.NAME literal was added (G5 census unchanged, re-run not guessed). Declared, not dodged. Previous note: [2026-11-24 15:55 Hugo re-pin] 98dd436a8 was a PR-BRANCH sha: #4505 was squash-merged, so that object never existed on main and `git show 98dd436a8:src/chatroom-init.js` died with "fatal: Not a valid object name" — the pin could not run at all (r70 RED for 2 tests, reproduced on pristine main cbb2e5319 and on its ancestor 772fcd445, so it was not a #4589 artefact). The squash commit for the same change is b2b632829 ("fix(chatroom): disconnect-all must not answer success when a device throws (#4505)"), whose src/chatroom-init.js is BYTE-IDENTICAL to live (sha256 163af9940b5b2fe4 both sides, `git diff b2b632829 HEAD -- src/chatroom-init.js` empty). Rule: pin the SQUASH sha that landed on main, never the PR-branch sha. Previous note: [2026-11-23 20:41 Fay re-pin] 98dd436a8 = chatroom-init.js disconnect-all success-after-catch fix (catch no longer falls through to success:true). Byte move is confined to that one branch: +9 comment/log lines, +failed[] bookkeeping, +the success:false return. No ctx.NAME delta, no shape change to any other channel handler — the rest of the part is byte-identical. Declared, not dodged. // [2026-11-22 23:50 Charles re-pin] 2937682ac (#4389 desktop/webhook port) is the last commit to
// touch chatroom-init.js: resolveWebhookPort replaced three inline `ctx.HQ_CONFIG?.ports?.webhook ?? 3847` reads, so the part
// bytes moved legitimately (+3 require/log lines, -3 duplicated expressions). G5 census also re-measured: the ctx.NAME
// literal count drops by 3 because those three expressions each named ctx twice. Declared, not dodged. // [2026-11-18 re-pin] queue row 5.0 complexity: CC75 -> thin orchestrator + single-owner helpers; 11 uniform channel blocks now registerChannelHandler + spec list (ctx[spec.key] dynamic owner), so per-name literal counts dropped (below) and the part bytes legitimately moved; a4762f33e lineage retired
const MAIN = path.join(REPO, "src/main.js");
const PART = path.join(REPO, "src/chatroom-init.js");
// ZS/ZE retired 2026-11-07: main.js zone fully extracted, guard now pins the part

const WRITES18 = [
  "chatroomRelayInitialized",
  "chatroomRelay",
  "_yoyLastUsage",
  "telegramHandler",
  "discordHandler",
  "whatsappHandler",
  "slackHandler",
  "matrixHandler",
  "dingtalkHandler",
  "lineHandler",
  "messengerHandler",
  "larkHandler",
  "wecomHandler",
  "zaloHandler",
  "qqHandler",
  "weixinHandler",
  "yoyLinkHandler",
  "webhookServer",
];
const READLETS = [
  "DATA_DIR",
  "HQ_CONFIG",
  "mainWindow",
  "memorySystem",
  "toolExecutor",
  "agentRuntime",
  "sessionManager",
  "betaFeedback",
];
const STABLE = ["loadConfig", "path", "fs", "os"];
const ALL = [...WRITES18, ...READLETS, ...STABLE];

const SH1_OLD = "relay.init(config, DATA_DIR, { memorySystem, toolExecutor, agentRuntime, sessionManager });";
const SH2_OLD = "setSpecialists({ betaFeedback });";
const SH1_NEW =
  "relay.init(config, ctx.DATA_DIR, { memorySystem: ctx.memorySystem, toolExecutor: ctx.toolExecutor, agentRuntime: ctx.agentRuntime, sessionManager: ctx.sessionManager });";
const SH2_NEW = "setSpecialists({ betaFeedback: ctx.betaFeedback });";
const RIDER = "\n\nmodule.exports = { initChatroomRelay };\n";

function pinnedPart() {
  return execSync(`git show ${PIN}:src/chatroom-init.js`, { cwd: REPO, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
}

// [2026-12-08 re-pin, David] OFF_FOR_LAUNCH_DELTA — the ONE declared byte move between PIN and live.
// live (from) -> pinned (to). Reverse-applied to the live part before G1 compares, so the pin still
// guards everything except this exact, declared change. Guarded end-to-end by
// src/tests/unit/chatlink-off-for-launch.test.js (flag value + hidden attributes + re-enable path).
const OFF_FOR_LAUNCH_DELTA = {
  from: [
    "  // [OFF FOR LAUNCH 2026-12-07 — Boss directive] Chat Link (QR pairing → phone web app) is",
    "  // not ready to ship. UI is hidden behind #yoy-link-hidden-wrapper[hidden] in index.html;",
    "  // this flag keeps the relay channel unregistered so no phone can connect either.",
    "  // RE-ENABLE: flip to true, drop the `hidden` attribute, restore the hero copy — guarded by",
    "  // src/tests/unit/chatlink-off-for-launch.test.js. History: 2026-08-06 off → 2026-09-17",
    "  // Boss re-approved R&D (root causes fixed in d0867eb1) → 2026-12-07 off again for launch.",
    "  const YOY_LINK_ENABLED = false;",
  ],
  to: [
    "  const YOY_LINK_ENABLED = true; // [REENABLE 2026-09-17] Boss re-approved R&D. Root causes fixed in d0867eb1 (stale-device prune + churn fix) — verified present before flip.",
  ],
};

// Reverse-apply OFF_FOR_LAUNCH_DELTA: live lines -> pre-change lines. Throws unless the
// from-array matches EXACTLY once (same contract as cc59Unlift), so a second copy, or a
// silently reworded comment, is a red test rather than a silent pass.
function reverseOffForLaunch(src) {
  const lines = src.split("\n");
  const f = OFF_FOR_LAUNCH_DELTA.from;
  const hits = [];
  for (let i = 0; i + f.length <= lines.length; i++) {
    let same = true;
    for (let j = 0; j < f.length; j++)
      if (lines[i + j] !== f[j]) {
        same = false;
        break;
      }
    if (same) hits.push(i);
  }
  if (hits.length !== 1)
    throw new Error(
      "[r70 G1] OFF_FOR_LAUNCH_DELTA matched " +
        hits.length +
        " times (want exactly 1) — " +
        "the launch-off block in chatroom-init.js changed shape; re-declare the delta deliberately.",
    );
  const i = hits[0];
  return lines
    .slice(0, i)
    .concat(OFF_FOR_LAUNCH_DELTA.to, lines.slice(i + f.length))
    .join("\n");
}

describe("r70: AME C68 chatroom-init extraction", () => {
  test("G1 lineage: live part byte-equal vs pinned part commit (drift guard)", () => {
    // [2026-11-07 re-pin] main.js zone no longer exists (extraction complete); the
    // part itself is the lineage artifact. Any unexplained edit to chatroom-init.js
    // trips this byte-equal comparison against its last-legit commit.
    // [2026-12-08 re-pin] the live part now carries one declared delta (Chat Link OFF for
    // launch); reverse-apply it first, then byte-compare against the UNCHANGED pin.
    const live = fs.readFileSync(PART, "utf8");
    expect(reverseOffForLaunch(live)).toBe(pinnedPart());
  });

  test("G2 wiring: main requires part + ctx accessors complete + call sites pass ctx", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    expect(main.includes('const { initChatroomRelay } = require("./chatroom-init");')).toBe(true);
    expect(main.includes("const chatroomInitCtx = {")).toBe(true);
    for (const n of STABLE) expect(main.includes("  " + n + ",")).toBe(true);
    // [2026-11-07 re-pin] 045a5ad70 ESLint reformat made accessors multi-line — accept both shapes
    for (const n of READLETS)
      expect(new RegExp("get " + n + "\\(\\) \\{\\s*return " + n + ";\\s*\\}").test(main)).toBe(true);
    // C224 re-pin (cluster-R knife-B): 18 live getter/setter pairs forwarded verbatim from src/main/chatroom-relay-state.js
    expect(
      main.includes("Object.defineProperties(chatroomInitCtx, Object.getOwnPropertyDescriptors(relayState));"),
    ).toBe(true);
    const stateMod = fs.readFileSync(path.join(REPO, "src/main/chatroom-relay-state.js"), "utf8");
    for (const n of WRITES18)
      expect(
        stateMod.includes("get " + n + "() { return state." + n + "; }, set " + n + "(v) { state." + n + " = v; },"),
      ).toBe(true);
    const calls = main
      .split("\n")
      .filter(
        (l) =>
          l.includes("initChatroomRelay(") &&
          !l.startsWith("function") &&
          !l.startsWith("//") &&
          !l.includes("get initChatroomRelay"),
      );
    expect(calls.length).toBe(0); // C179 re-pin: both real initChatroomRelay(chatroomInitCtx) call sites moved verbatim into src/main/whenready-comm.js (COMM PHASE 1 extraction); main.js retains only the require + C179 wiring getter
    // G2 ctx-passing contract now lives in src/main/whenready-comm.js (node --check + W55 floor + r74 G8 jointly guard it)
  });

  test("G3 host readers intact: all 18 names still reachable via relayState + live module accessors (C224 re-pin)", () => {
    // C224 re-pin (cluster-R knife-B): the 18 live names moved to src/main/chatroom-relay-state.js;
    // main.js now reads them via relayState.* and the state module retains each live getter/setter pair.
    const mainLines = fs
      .readFileSync(MAIN, "utf8")
      .split("\n")
      // C424 re-pin: before-quit zone moved to src/main/shutdown-orchestrator.js (requires the SAME relayState singleton at its L16), so weixinHandler + webhookServer references live there now
      // 2026-12-10 A6 re-pin (reliability:dock-tray-quit, PR #5072 = c56a25d32): shutdown-orchestrator.js changed — the two bare getAw().shutdownAudioWorkers() call sites (before-quit L35 + force-quit guard L78) became null-safe via callAudioWorkerShutdown(). This pin reads that file only for relayState.<name> references (weixinHandler + webhookServer), which that change did not touch; G3 assertions below are unchanged and were re-run green on main ee821c4f2 (8/8).
      .concat(fs.readFileSync(path.join(REPO, "src/main/shutdown-orchestrator.js"), "utf8").split("\n"))
      // C426 re-pin: channel handlers block moved to src/main/ipc-wiring.js (ctx DI, channel register reads ctx.relayState.<name>), so the 12 relayState.WRITES18 references live there now
      // C525 re-pin: startup IPC registration band moved to src/main/startup-ipc-band.js (ctx DI); the yoyLinkHandler getter forwards via ctx.relayState there now
      .concat(fs.readFileSync(path.join(REPO, "src/main/startup-ipc-band.js"), "utf8").split("\n"));
    const stateMod = fs.readFileSync(path.join(REPO, "src/main/chatroom-relay-state.js"), "utf8");
    let viaState = 0;
    for (const n of WRITES18) {
      const re = new RegExp("relayState\\." + n + "\\b");
      const live = stateMod.includes(
        "get " + n + "() { return state." + n + "; }, set " + n + "(v) { state." + n + " = v; },",
      );
      if (mainLines.some((l) => re.test(l)) && live) viaState++;
    }
    expect(viaState).toBe(WRITES18.length);
  });

  test("G4 zone purity: part requires only relative ./ paths or builtins", () => {
    const part = fs.readFileSync(PART, "utf8");
    const reqs = part.match(/require\("[^"]+"\)/g) || [];
    expect(reqs.length).toBeGreaterThanOrEqual(20);
    const BUILTIN = new Set(["path", "fs", "os", "electron"]);
    let rel = 0;
    for (const r of reqs) {
      const p = r.slice(9, -2);
      expect(p.startsWith("./") || BUILTIN.has(p)).toBe(true);
      if (p.startsWith("./")) rel++;
    }
    expect(rel).toBeGreaterThanOrEqual(20);
  });

  test("G5 census replay: ctx.NAME counts identical to surgery AST census", () => {
    const part = fs.readFileSync(PART, "utf8");
    const CENSUS = {
      chatroomRelayInitialized: 3,
      chatroomRelay: 9,
      // [2026-11-22 23:52 Charles] resolveWebhookPort collapsed three inline
      // `ctx.HQ_CONFIG?.ports?.webhook ?? ctx.loadConfig()?.ports?.webhook ?? 3847` reads into ONE call that receives
      // ctx.getHQ_CONFIG and ctx.loadConfig by reference, so both literal counts drop by 1 (loadConfig 4->3, HQ_CONFIG 5->4).
      // Re-measured against the live part, not guessed.
      loadConfig: 3,
      HQ_CONFIG: 4,
      webhookServer: 6,
      yoyLinkHandler: 16,
      messengerHandler: 2,
      lineHandler: 2,
      whatsappHandler: 9,
      DATA_DIR: 6,
      mainWindow: 5,
      weixinHandler: 0,
      qqHandler: 0,
      zaloHandler: 0,
      wecomHandler: 0,
      larkHandler: 0,
      dingtalkHandler: 0,
      matrixHandler: 0,
      slackHandler: 0,
      discordHandler: 0,
      telegramHandler: 4,
      _yoyLastUsage: 2,
      betaFeedback: 2,
      memorySystem: 1,
      toolExecutor: 1,
      agentRuntime: 1,
      sessionManager: 1,
    };
    let total = 0;
    for (const [n, k] of Object.entries(CENSUS)) {
      const c = (part.match(new RegExp("ctx\\." + n + "\\b", "g")) || []).length;
      expect(c).toBe(k);
      total += c;
    }
    // [2026-11-18 re-pin] uniform-channel owner (registerChannelHandler) writes ctx[spec.key]
    // dynamically, so the 11 handler-name literal counts above dropped to 0 (messenger/line
    // keep 2: their webhook-registration reads). Ownership is intact — one spec list, one owner.
    // 111 AST swaps were measured at extraction; 38 literals now flow through spec.key.
    // [2026-11-22 23:53 Charles] 79 -> 77: the same resolveWebhookPort change removed one ctx.loadConfig and one
    // ctx.HQ_CONFIG literal (each counted once in the loop above), so the census total drops by exactly two. Verified by
    // re-running the loop, not by arithmetic on the ceiling.
    expect(total).toBe(77);
  });

  test("G6 round-trip anchors: pinned part contains the ctx-transform anchors", () => {
    const part = pinnedPart();
    expect(part).toContain("function initChatroomRelay(ctx) {");
    // [2026-11-07 re-pin] relay.init became multi-line (045a5ad70 ESLint); anchor on the opening form
    expect(part).toContain("relay.init(config, ctx.DATA_DIR, {");
    expect(part).toContain(SH2_NEW);
  });

  test("G7 restart-domain honesty: part header documents Electron-main restart requirement", () => {
    const part = fs.readFileSync(PART, "utf8");
    expect(part).toContain("[AME C68 2026-10-19]");
    expect(part.toLowerCase()).toContain("restart");
  });

  test("G8 contract: part exports { initChatroomRelay }, signature takes ctx", () => {
    const part = fs.readFileSync(PART, "utf8");
    expect(part).toContain("module.exports = { initChatroomRelay };");
    expect(part).toContain("function initChatroomRelay(ctx) {");
  });
});
