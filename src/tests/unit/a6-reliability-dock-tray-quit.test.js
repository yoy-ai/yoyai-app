/**
 * A6 reliability:dock-tray-quit — the quit path must complete when the audio-worker
 * binding is not ready yet.
 *
 * Why this is a real path, not a theory (main.js @ de3adc825):
 *   L201  createInstanceBoot(...) runs at MODULE LOAD and calls app.quit() when this is
 *         the second instance (src/main/instance-boot.js L52).
 *   L548  `const { aw } = require(...).registerQaZone(...)` — the ONLY binding of aw —
 *         runs later in the same module body.
 *   L835  createShutdownOrchestrator({ getAw: () => aw, ... }) — the before-quit handler
 *         is registered here, also at module load.
 * So a quit that starts before L548 runs emits "before-quit" while aw is still null.
 *
 * shutdown-orchestrator.js called getAw().shutdownAudioWorkers() BARE, twice (inside
 * cleanupAllChildProcesses and in the handler body). Every other step in the sequence is
 * try/catch or null-safe.
 * Before the fix: null deref -> TypeError -> everything AFTER it in the handler is skipped
 * (13 channel handler stops, history save, .clean-exit flag, webhook/tunnel stop, KB flush,
 * watcher stop, nerve stop). A skipped flag makes the next boot run crash-recovery on a
 * clean quit; skipped channel stops leave pollers alive until the process dies.
 *
 * Every pre-existing test on this file stubs getAw with a live object, so none of them
 * could ever reach this branch.
 *
 * describe/it/expect come from vitest globals (vitest.config: globals: true) — the project
 * idiom; require("vitest") cannot load from CommonJS.
 *
 * Every orchestrator here gets a REAL temp data dir. A null one makes the flag writer fall
 * back to cwd = the checkout root, which is exactly the pollution w1210 C6 guards against.
 */
const Module = require("module");
const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return { app: { on: () => {} } };
  return __origLoad.apply(this, arguments);
};

const path = require("path");
const fs = require("fs");
const os = require("os");

const relayState = require("../../main/chatroom-relay-state");
const { createShutdownOrchestrator } = require("../../main/shutdown-orchestrator.js");

const CHANNELS = [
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
];

const WARN_RE = /\[Cleanup\] audio worker shutdown error \(non-fatal\)/;
const NULL_DEREF_RE = /Cannot read propert/;

function makeApp() {
  const handlers = {};
  return {
    handlers,
    on(evt, fn) {
      handlers[evt] = fn;
    },
  };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "a6-dtq-"));
}

function readFlag(dataDir) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, ".clean-exit"), "utf8"));
}

function cwdMarkerSignature() {
  try {
    const s = fs.statSync(path.join(process.cwd(), ".clean-exit"));
    return `${s.mtimeMs}|${s.size}`;
  } catch {
    return null;
  }
}

describe("A6 reliability:dock-tray-quit — before-quit survives a not-yet-bound audio worker", () => {
  let originals;
  let warnings;
  let origWarn;

  beforeEach(() => {
    originals = {};
    warnings = [];
    origWarn = console.warn;
    console.warn = (...a) => warnings.push(a.map(String).join(" "));
    for (const key of CHANNELS) {
      originals[key] = relayState[key];
    }
  });

  afterEach(() => {
    console.warn = origWarn;
    for (const k of Object.keys(originals)) relayState[k] = originals[k];
  });

  function installRecordingHandlers(bucket) {
    for (const key of CHANNELS) {
      relayState[key] = {
        stop() {
          bucket.push(key);
        },
      };
    }
  }

  it("R1 (red before fix): aw is null -> before-quit completes, stops every channel handler, writes the flag", () => {
    const app = makeApp();
    const dataDir = tempDir();
    // This is the production binding at the moment of an early quit: aw is still null.
    createShutdownOrchestrator({ app, getAw: () => null, getDataDir: () => dataDir });
    const stops = [];
    installRecordingHandlers(stops);
    const cwdBefore = cwdMarkerSignature();

    let threw = null;
    try {
      app.handlers["before-quit"]();
    } catch (e) {
      threw = e;
    }

    expect(threw).toBe(null);
    expect(stops.sort()).toEqual(CHANNELS.slice().sort());
    expect(readFlag(dataDir)).toMatchObject({ clean: true, reason: "before-quit" });
    expect(cwdMarkerSignature()).toBe(cwdBefore);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("R2: aw is null -> the audio step is a no-op (no throw, no audio warning); the sequence still reaches the end", () => {
    const app = makeApp();
    const dataDir = tempDir();
    // getNerveBus is left at its default (() => null) on purpose: its bare .stop() sits in a
    // try/catch at the END of the sequence, so its warn trail proves the emit got there.
    const cleanup = createShutdownOrchestrator({ app, getAw: () => null, getDataDir: () => dataDir });
    const before = warnings.length;
    let threw = null;
    try {
      cleanup.cleanupAllChildProcesses();
      app.handlers["before-quit"]();
    } catch (e) {
      threw = e;
    }
    const emitted = warnings.slice(before);

    expect(threw).toBe(null);
    expect(emitted.filter((w) => WARN_RE.test(w))).toEqual([]);
    expect(emitted.some((w) => /\[Shutdown\] nerve stop error \(non-fatal\)/.test(w))).toBe(true);
    expect(readFlag(dataDir).clean).toBe(true);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("R3: aw is bound -> shutdownAudioWorkers is still called on every path that called it before", () => {
    const app = makeApp();
    const dataDir = tempDir();
    let calls = 0;
    const cleanup = createShutdownOrchestrator({
      app,
      getAw: () => ({
        shutdownAudioWorkers() {
          calls += 1;
        },
      }),
      getNerveBus: () => ({ stop() {} }),
      getDataDir: () => dataDir,
    });
    installRecordingHandlers([]);
    cleanup.cleanupAllChildProcesses();
    app.handlers["before-quit"]();
    // 1 (explicit cleanupAllChildProcesses) + 2 (the handler calls cleanupAllChildProcesses, then its own step)
    expect(calls).toBe(3);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("R4: aw is bound but shutdownAudioWorkers throws -> fall-open with a warn trail at every call site, never rethrown", () => {
    const app = makeApp();
    const dataDir = tempDir();
    const cleanup = createShutdownOrchestrator({
      app,
      getAw: () => ({
        shutdownAudioWorkers() {
          throw new Error("audio worker already dead");
        },
      }),
      getNerveBus: () => ({ stop() {} }),
      getDataDir: () => dataDir,
    });
    installRecordingHandlers([]);
    const before = warnings.length;
    let threw = null;
    try {
      cleanup.cleanupAllChildProcesses();
      app.handlers["before-quit"]();
    } catch (e) {
      threw = e;
    }
    const emitted = warnings.slice(before);

    expect(threw).toBe(null);
    expect(emitted.filter((w) => WARN_RE.test(w)).length).toBe(3); // same 3 call sites as R3
    expect(emitted.some((w) => /audio worker already dead/.test(w))).toBe(true);
    expect(readFlag(dataDir).clean).toBe(true);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("R5: an unbound getter can never throw a TypeError out of the audio step (self-proof of the regex above)", () => {
    const app = makeApp();
    const dataDir = tempDir();
    createShutdownOrchestrator({ app, getAw: () => null, getDataDir: () => dataDir });
    const before = warnings.length;
    try {
      app.handlers["before-quit"]();
      app.handlers["before-quit"]();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
    expect(warnings.slice(before).filter((w) => NULL_DEREF_RE.test(w) && /shutdownAudioWorkers/.test(w))).toEqual([]);
  });
});
