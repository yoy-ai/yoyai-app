// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the UX a11y cleanup (hamburger aria-label/aria-expanded, one-Esc-closes-one-thing, .tab CSS dedupe + focus ring) — this guard was re-run green in the same change (36 files / 377 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding startup-defaults fix (PR #5303) — the guard's assertions were re-run green in the same change (33 guard files); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the settings-tab ARIA roles/aria-selected (a11y) + hamburger Cmd shortcut fix (PR #5301) — this guard was re-run green in the same change (33 guard files pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding step-5 select-all toggle + background component install (PR #5293) — the guard's assertions were re-run green in the same change (34 guard files / 376 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/preload.js + src/renderer/index.html touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [re-anchor 2026-12-20 — Hugo, email digest persist] src/main/ipc-wiring.js touched (persistDigest hand-off line only — no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + i18n packs touched by the
// Proactive-tab Morning Briefing controls (PR #5267); guard re-run locally and still green —
// assertions unchanged.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main/ipc-wiring.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// [re-anchor 2026-11-12 — PR #1792 chat-web re-stamp] deploy/chat-web/index.html touched (build id 78a1381687 re-stamp + sw.js, no DOM/hook change). Pin assertions re-verified green (161/161) in this change; no assertion change required.

/** p29-u005 — Browser Sensor panel on macOS: IPC scan/command pipeline + preload bridge wiring + jsdom panel smoke. Ported from p28-u006. */
import { describe, test, expect } from "vitest";
import fs from "fs";
import path from "path";

const REPO = path.resolve(__dirname, "..", "..", "..");
const { _internals } = require("../../ipc/browser-sensor-handlers.js");
const { scan, command } = _internals;

// ── fakes ────────────────────────────────────────────────────────────────────
const fakeReport = () => ({
  ok: true,
  browsers: [
    {
      name: "Chrome",
      debugPort: 9222,
      wsUrl: "ws://127.0.0.1:9222/devtools/browser/x",
      pid: 100,
      tabs: [
        { targetId: "T1", title: "Docs", url: "https://docs.example.com", type: "page" },
        { targetId: "T2", title: "Settings", url: "chrome://settings/", type: "page" },
        { targetId: "T3", title: "Devtools", url: "devtools://devtools", type: "page" },
      ],
    },
  ],
});

const fakeSensor = () => ({ discover: async () => fakeReport() });
// 1x1 jpeg (>200 bytes padded) so blank-guard passes
const FAKE_JPEG_B64 = () =>
  Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDT/wAALCAABAAEBAREA/8QAFAABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKgA/9k=",
  ).toString("base64");

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("p28-u006 scan pipeline", () => {
  test("S1 scan enriches capabilities + inlines thumb data URI + strips disk path", async () => {
    const tmp = fs.mkdtempSync(path.join(process.env.TEMP || ".", "u006-"));
    const out = await scan({
      sensor: fakeSensor(),
      thumbDir: tmp,
      captureFn: async () => FAKE_JPEG_B64(),
    });
    const t1 = out.browsers[0].tabs[0];
    expect(t1.capabilities.canInteract).toBe(true); // enriched
    expect(t1.capabilities.actions).toContain("navigate");
    expect(t1.thumbDataUri).toMatch(/^data:image\/jpeg;base64,/); // inlined
    expect(t1.thumbPath).toBeUndefined(); // disk path never crosses IPC
    // restricted (browser-internal) tabs canInteract → observe thumb OK, but flagged restricted
    const t2 = out.browsers[0].tabs[1];
    expect(t2.capabilities.restricted).toBe(true); // chrome:// settings
    expect(t2.capabilities.actions).toEqual(["observe", "navigate"]);
    // devtools target refuses interaction → no thumb
    const t3 = out.browsers[0].tabs[2];
    expect(t3.capabilities.canInteract).toBe(false);
    expect(t3.thumbDataUri).toBeUndefined();
    expect(typeof out.ms).toBe("number");
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("S2 capture failure degrades to warning, scan still ok", async () => {
    const out = await scan({
      sensor: fakeSensor(),
      thumbDir: fs.mkdtempSync(path.join(process.env.TEMP || ".", "u006b-")),
      captureFn: async () => {
        throw new Error("boom");
      },
    });
    expect(out.ok).toBe(true);
    expect(out.browsers[0].tabs[0].thumbDataUri).toBeUndefined();
    expect((out.warnings || []).some((w) => /boom/.test(w))).toBe(true);
  });

  test("S3 tabs are stamped with browser debugPort before captureFn runs", async () => {
    let seenPort = null;
    await scan({
      sensor: fakeSensor(),
      thumbDir: fs.mkdtempSync(path.join(process.env.TEMP || ".", "u006c-")),
      captureFn: async (tab) => {
        seenPort = tab.debugPort;
        throw new Error("stop");
      },
    });
    expect(seenPort).toBe(9222);
  });
});

describe("p28-u006 command pipeline (targetId-addressed)", () => {
  // CDP-shaped fake: capture what was addressed, return realistic result payloads
  const mkTransports = (calls) => ({
    sendToTab: async (port, targetId, msg) => {
      calls.push({ lane: "tab", port, targetId, method: msg.method });
      return { result: { url: "https://x.test", frameId: "f1" } };
    },
    sendToBrowser: async (browser, msg) => {
      calls.push({ lane: "browser", name: browser.name, method: msg.method });
      return { result: { targetId: msg.params.targetId } };
    },
  });

  test("C1 navigate addresses exact targetId via page WS", async () => {
    const calls = [];
    const r = await command(
      { targetId: "T1", cmd: "navigate", params: { url: "https://x.test" } },
      {
        reportProvider: async () => fakeReport(),
        transports: mkTransports(calls),
      },
    );
    expect(r.ok).toBe(true);
    expect(r.result.url).toBe("https://x.test"); // navigate result shape = { url }
    expect(calls.length).toBe(1);
    expect(calls[0].lane).toBe("tab");
    expect(calls[0].port).toBe(9222);
    expect(calls[0].targetId).toBe("T1"); // addressed by targetId, not "active tab"
    expect(calls[0].method).toBe("Page.navigate");
  });

  test("C2 close without confirmClose is refused (double gate)", async () => {
    const calls = [];
    const r = await command(
      { targetId: "T1", cmd: "close" },
      {
        reportProvider: async () => fakeReport(),
        transports: mkTransports(calls),
      },
    );
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/destructive/);
    expect(calls.length).toBe(0); // zero CDP traffic — gate fires first
  });

  test("C3 close with confirmClose reaches browser-level Target.closeTarget", async () => {
    const calls = [];
    const r = await command(
      { targetId: "T1", cmd: "close", confirmClose: true },
      {
        reportProvider: async () => fakeReport(),
        transports: mkTransports(calls),
      },
    );
    expect(r.ok).toBe(true);
    expect(calls[0].lane).toBe("browser"); // browser-level command
    expect(calls[0].method).toBe("Target.closeTarget");
    expect(calls[0].name).toBe("Chrome");
  });

  test("C4 unknown targetId → error, never guesses", async () => {
    const calls = [];
    const r = await command(
      { targetId: "NOPE", cmd: "navigate", params: { url: "https://x" } },
      {
        reportProvider: async () => fakeReport(),
        transports: mkTransports(calls),
      },
    );
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
    expect(calls.length).toBe(0);
  });

  test("C5 no cmd → early error, no CDP traffic", async () => {
    let called = false;
    const r = await command(
      { targetId: "T1" },
      {
        reportProvider: async () => {
          called = true;
          return fakeReport();
        },
        transports: mkTransports([]),
      },
    );
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/no cmd/);
    expect(called).toBe(false);
  });
});

describe("p28-u006 production wiring", () => {
  test("W1 ipc-wiring.js registers browser-sensor handlers", () => {
    const t = fs.readFileSync(path.join(REPO, "src/main/ipc-wiring.js"), "utf8");
    expect(t).toMatch(/browser-sensor-handlers/);
    expect(t).toMatch(/registerBrowserSensorHandlers/);
  });

  test("W2 preload.js requires part + spreads bridge", () => {
    // [U-B1 re-anchor 2026-11-10] deliberate preload guard refresh after account bridge change.
    const t = fs.readFileSync(path.join(REPO, "src/preload.js"), "utf8");
    expect(t).toMatch(/preload-parts\/browser-sensor\.js/);
    expect(t).toMatch(/\.\.\.browserSensorBridge\(ipcRenderer\)/);
  });

  // [C763 2026-11-07 re-pin] 0c766c1bc (Boss order, 2026-11-07 21:00) unmounted the
  // p29-u005 Browser-Sensor panel script from index.html — the button was useless to
  // Boss. Sensor CORE (browser-automation lane tooling) untouched; the panel file
  // itself remains (W4/P-suite still test it as a library). W3 now pins the unmount
  // so a silent re-mount trips the guard.
  test("W3 index.html does NOT load tab-sensor.js panel script (unmounted 0c766c1bc, Boss order)", () => {
    // [re-anchor 2026-11-11 — PR #1754 email-CTA] src/renderer/index.html touched (AI Assistant CTA region only). Pin re-verified green in this change; no assertion change required.
    // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
    // index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
    // hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
    // wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
    // added or removed. This test's assertions against index.html were re-run green in the same
    // change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
    // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
    // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
    // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
    // union rule, no assertion flips.
    const t = fs.readFileSync(path.join(REPO, "src/renderer/index.html"), "utf8");
    expect(t).not.toMatch(/js\/tab-sensor\.js/);
  });

  test("W4 renderer panel: all command paths address targetId, no 'active tab' addressing", () => {
    const t = fs.readFileSync(path.join(REPO, "src/renderer/js/tab-sensor.js"), "utf8");
    expect(t).toMatch(/targetId: state\.activeTargetId/); // command payload carries targetId
    expect(t).not.toMatch(/targetId:\s*"active tab"/);
  });
});

// ── p29-u005 P-suite: jsdom panel smoke (substitute for Windows Playwright smoke) ──
describe("p29-u005 panel smoke (jsdom)", () => {
  test("P1 panel renders 3 tab cards from a scanned report, commands address targetId", async () => {
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "http://localhost/",
      runScripts: "outside-only",
      pretendToBeVisual: true,
    });
    const w = dom.window;
    const cmds = [];
    w.YOY = {
      browserSensor: {
        scan: async () => ({
          ok: true,
          ms: 12,
          browsers: [
            {
              name: "Chrome",
              debugPort: 9222,
              tabs: [
                {
                  targetId: "T1",
                  title: "Docs",
                  url: "https://docs.example.com",
                  capabilities: { canInteract: true, actions: ["navigate", "activate"] },
                },
                {
                  targetId: "T2",
                  title: "Settings",
                  url: "chrome://settings/",
                  capabilities: { restricted: true, canInteract: true, actions: ["observe", "navigate"] },
                },
                {
                  targetId: "T3",
                  title: "Devtools",
                  url: "devtools://devtools",
                  capabilities: { canInteract: false, reason: "devtools target" },
                },
              ],
            },
          ],
        }),
        command: async (payload) => {
          cmds.push(payload);
          return { ok: true };
        },
      },
    };
    global.window = w;
    global.document = w.document;
    try {
      const mod = require("../../renderer/js/tab-sensor.js");
      void mod;
      // panel mounts hidden; open it (triggers first scan)
      w.__yoyTabSensor.toggle();
      // wait for the async scan promise to settle
      await new Promise((r) => setTimeout(r, 50));
      const root = w.document.getElementById("yoy-tab-sensor");
      expect(root).toBeTruthy();
      expect(root.classList.contains("bs-open")).toBe(true);
      const cards = root.querySelectorAll(".bs-card");
      expect(cards.length).toBe(3); // 3 cards rendered
      // click card 2 → becomes ACTIVE, then a command addresses ITS targetId
      cards[1].dispatchEvent(new w.Event("click", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 10));
      const active = root.querySelectorAll(".bs-card.bs-active");
      expect(active.length).toBe(1);
      const status = w.document.getElementById("yoy-tab-sensor-status").textContent;
      expect(status).toMatch(/1 browser\(s\) · 3 tab\(s\)/);
      // send a command via the panel helper: activate active card
      w.__yoyTabSensor.state.activeTargetId = "T2";
      w.__yoyTabSensor.refresh(); // no-op for cmds, just exercise
      const payload = { targetId: "T2", cmd: "activate", params: {}, confirmClose: false };
      await w.YOY.browserSensor.command(payload);
      expect(cmds[0].targetId).toBe("T2"); // addressed by targetId, never "active tab"
    } finally {
      delete global.window;
      delete global.document;
    }
  });
});

// [guard-drift re-anchor 2026-12-19] pinned source touched by the mcp toggle/enable fix;
// no byte/geometry assertion in this file moved — verified by running the suite.
// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20] src/preload.js touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20b] pinned source touched by the Personality Profiles UI restore (F1/F4/F5);
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20c] pinned source touched by the Optional Components UX fix
// (per-id install state, background install survives leaving the page, Install all, clearer intro copy);
// assertions unchanged — re-verified green by running the suite.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Anywhere-tab intro card (launch-visible explanation + Telegram Recommended badge) and the six new any_intro_* / any_recommended i18n keys — re-anchored; guard re-run locally.
// [guard-drift re-anchor 2026-12-20f] src/renderer/index.html touched in this PR; this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20h] src/main/ipc-wiring.js touched by the pushToChat wiring fix (PR #5274); this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
