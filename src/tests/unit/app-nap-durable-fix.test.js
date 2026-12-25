// [re-anchor 2026-12-21 — Charles, Rosetta guard] src/main/whenready-orchestrator.js touched (one delayed require('./rosetta-guard') call after createWindow); no assertion moved — suite re-run green.
// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// app-nap-durable-fix.test.js — [2026-11-26] Charles row: src::main::app-nap-durable-fix
//
// WHY THIS EXISTS (real regression, not hypothetical):
//   Mini2 froze twice this morning (09:51 / 10:15). Kernel-level root cause:
//   macOS App Nap suspends idle agent processes — full-fleet catatonia, ports
//   listen but never accept. Machine-level mitigation (NSAppSleepDisabled) is
//   per-host; the durable fix belongs in app code: start an Electron
//   powerSaveBlocker(type 'prevent-app-suspension') in the app-ready region.
//   W329 (2026-11-06) added commandLine switches only — grep-verified that
//   powerSaveBlocker.start was never called anywhere in src/.
//
// WHAT THIS GUARDS:
//   1. start('prevent-app-suspension') actually FIRES on app-ready (real module,
//      hermetic fake app — C181 double-mock idiom: vi.mock('electron') for the
//      vite graph + native require.cache pre-seed for the lazy require inside
//      the module body).
//   2. Idempotent — double invocation starts ONE blocker, logs ONE line.
//   3. Fail-open — malformed ctx never throws (boot must never die here).
//   4. WIRED, not just extracted (G1 idiom): the whenready-orchestrator app-ready
//      body actually calls the module — a module that exists but is never
//      called is a dead feature, not dead code.
//
// RED (pre-fix, captured 2026-11-26): Cannot find module '../../main/whenready-appnap'
// + wiring test fails (orchestrator has no require("./whenready-appnap")).

import { describe, it, expect, vi, beforeEach } from "vitest";
const fs = require("fs");
const path = require("path");
const { createRequire } = require("module");

const REPO = path.resolve(__dirname, "../../..");
const MAIN = fs.readFileSync(path.join(REPO, "src/main.js"), "utf8");
const ORCH = fs.readFileSync(path.join(REPO, "src/main/whenready-orchestrator.js"), "utf8");

// ── Hermetic electron stub (C181 idiom — ONE hoisted state object) ──────────
const h = vi.hoisted(() => {
  const state = {
    startCalls: [], // [{ type, id }] — exactly what powerSaveBlocker.start saw
    nextId: 42,
  };
  const powerSaveBlocker = {
    start(type) {
      const rec = { type, id: state.nextId++ };
      state.startCalls.push(rec);
      return rec.id;
    },
  };
  return { state, powerSaveBlocker };
});

vi.mock("electron", () => ({ powerSaveBlocker: h.powerSaveBlocker }));

// Native require.cache pre-seed (lazy require('electron') inside the module body)
const nativeReq = createRequire(import.meta.url);
const electronPath = nativeReq.resolve("electron");
nativeReq.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: { powerSaveBlocker: h.powerSaveBlocker },
};

const createWhenreadyAppNap = require("../../main/whenready-appnap");

const mkApp = () => ({ whenReady: () => Promise.resolve() });
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  delete global.__YOY_APPNAP_PSB_ID; // module guard slot — reset per test
  h.state.startCalls.length = 0;
  h.state.nextId = 42;
});

describe("App Nap durable fix — powerSaveBlocker at app-ready", () => {
  it("fires start('prevent-app-suspension') exactly once on app-ready", async () => {
    createWhenreadyAppNap({ app: mkApp() });
    await tick();
    expect(h.state.startCalls).toEqual([{ type: "prevent-app-suspension", id: 42 }]);
  });

  it("is idempotent — double invocation starts ONE blocker, ONE log line", async () => {
    const logs = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
    try {
      createWhenreadyAppNap({ app: mkApp() });
      createWhenreadyAppNap({ app: mkApp() }); // second boot path / re-invocation
      await tick();
      expect(h.state.startCalls.length).toBe(1);
      const startLines = logs.filter((l) => l.includes("[AppNap]") && l.includes("prevent-app-suspension"));
      expect(startLines.length).toBe(1); // one log line on start — not two
    } finally {
      logSpy.mockRestore();
    }
  });

  it("is fail-open — malformed ctx never throws, never blocks boot", () => {
    expect(() => createWhenreadyAppNap(null)).not.toThrow();
    expect(() => createWhenreadyAppNap({})).not.toThrow();
    expect(() => createWhenreadyAppNap({ app: { whenReady: "not-a-fn" } })).not.toThrow();
    expect(h.state.startCalls.length).toBe(0);
  });
});

describe("App Nap durable fix — wired, not just extracted (G1 idiom)", () => {
  it("whenready-orchestrator app-ready body actually calls whenready-appnap", () => {
    const wired = ORCH.includes('require("./whenready-appnap")') || MAIN.includes('require("./main/whenready-appnap")');
    expect(wired).toBe(true);
  });
});
