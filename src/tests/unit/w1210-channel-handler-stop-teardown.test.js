/**
 * W1210 channel-handler stop() teardown pin — src/chatroom/{dingtalk,line,lark,wecom,qq}.js
 *
 * Measured 2026-12-10 on isolated bed (ledger row 1436): every before-quit logged
 *   [main:4579] [main:4582] [main:4588] [main:4591] TypeError: handler.stop is not a function
 *   [main:4597]  (same TypeError from relayState.qqHandler.stop())
 * because the shutdown orchestrator's stopChannelHandler() only ever calls `.stop()`,
 * while those classes named their teardown `disconnect()` (LINE had none at all).
 *
 * Why this is a real defect and not log noise:
 *  - registerChannelHandler() constructs a handler for EVERY channel, configured or not,
 *    so all of them sit truthy in relayState at quit time and every quit throws.
 *  - qq + weixin share ONE try-block in shutdown-orchestrator.js: once qqHandler.stop()
 *    throws, weixinHandler.stop() on the next line is unreachable, so a configured Weixin
 *    channel was never stopped on quit.
 *  - LINE owns an http.Server (its webhook listener). With no teardown, that handle was
 *    left open and could hold the event loop / port 3101 through the quit path.
 *
 * Contract pinned here (uses the REAL classes, no mocks):
 *  C1 every channel handler class exposes a `stop` function
 *  C2 stop() on an unconfigured (never-initialised) instance does not throw
 *  C3 stop() delegates to the class's own teardown (disconnect), i.e. stop === disconnect's work
 *  C4 LINE.stop() closes a webhook server it owns and clears the reference
 *  C5 the shutdown orchestrator can call stop() on real handlers for every relay channel
 *  C6 the quit path writes no .clean-exit marker into the checkout (the test owns a temp
 *     data dir; measured as a change during the emit, so a stray marker already in the
 *     checkout cannot fail the guard)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const CHATROOM = path.join(__dirname, "..", "..", "chatroom");

const load = (file, name) => {
  const mod = require(path.join(CHATROOM, file));
  const Ctor = mod[name];
  if (typeof Ctor !== "function") throw new Error(`${file} does not export ${name}`);
  return Ctor;
};

// Every handler the orchestrator stops through stopChannelHandler(), keyed by the
// relayState property name it reads (shutdown-orchestrator.js stopChannelHandler calls).
const CHANNELS = [
  { key: "telegramHandler", file: "telegram.js", name: "TelegramHandler" },
  { key: "discordHandler", file: "discord.js", name: "DiscordHandler" },
  { key: "whatsappHandler", file: "whatsapp.js", name: "WhatsAppHandler" },
  { key: "slackHandler", file: "slack.js", name: "SlackHandler" },
  { key: "matrixHandler", file: "matrix.js", name: "MatrixHandler" },
  { key: "dingtalkHandler", file: "dingtalk.js", name: "DingTalkHandler" },
  { key: "lineHandler", file: "line.js", name: "LINEHandler" },
  { key: "messengerHandler", file: "messenger.js", name: "MessengerHandler" },
  { key: "larkHandler", file: "lark.js", name: "LarkHandler" },
  { key: "wecomHandler", file: "wecom.js", name: "WeComHandler" },
  { key: "zaloHandler", file: "zalo.js", name: "ZaloHandler" },
  { key: "qqHandler", file: "qq.js", name: "QQHandler" },
  { key: "weixinHandler", file: "weixin.js", name: "WeixinHandler" },
];

// The classes this fix touches — the ones the bed proved to be missing stop().
const FIXED = new Set(["dingtalkHandler", "lineHandler", "larkHandler", "wecomHandler", "qqHandler"]);

describe("channel-handler stop() teardown (W1210)", () => {
  it("C1: every relay channel handler class exposes a stop function", () => {
    const missing = [];
    for (const c of CHANNELS) {
      const proto = load(c.file, c.name).prototype;
      if (typeof proto.stop !== "function") missing.push(c.key);
    }
    expect(missing).toEqual([]);
  });

  it("C1 regression guard: the five classes the bed proved broken are in the census", () => {
    const keys = new Set(CHANNELS.map((c) => c.key));
    for (const k of FIXED) expect(keys.has(k)).toBe(true);
    expect(FIXED.size).toBe(5);
  });

  it("C2: stop() on a never-initialised instance does not throw (the exact quit-time state)", () => {
    for (const c of CHANNELS) {
      if (!FIXED.has(c.key)) continue;
      const Ctor = load(c.file, c.name);
      const h = new Ctor();
      expect(() => h.stop()).not.toThrow();
    }
  });

  it("C3: stop() runs the class's own disconnect teardown", () => {
    for (const c of CHANNELS) {
      if (!FIXED.has(c.key)) continue;
      const Ctor = load(c.file, c.name);
      if (c.key === "lineHandler") continue; // LINE has no disconnect(); covered by C4
      const h = new Ctor();
      const spy = jestFn(h, "disconnect");
      h.stop();
      expect(spy.calls).toBe(1);
    }
  });

  it("C4: LINE.stop() closes the webhook server it owns and clears the reference", async () => {
    const LINEHandler = load("line.js", "LINEHandler");
    const h = new LINEHandler();
    const server = http.createServer((req, res) => res.end("ok"));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    h.webhookServer = server;

    expect(() => h.stop()).not.toThrow();

    expect(h.webhookServer).toBeNull();
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("server did not close")), 2000);
      server.close(() => {
        clearTimeout(t);
        resolve();
      });
    });
    // The port really is released: a new listener can bind it.
    const probe = http.createServer();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", () => {
        probe.close(() => resolve());
      });
    });
  });

  it("C4: LINE.stop() is idempotent and safe when no server was ever started", () => {
    const LINEHandler = load("line.js", "LINEHandler");
    const h = new LINEHandler();
    expect(h.webhookServer).toBeNull();
    expect(() => h.stop()).not.toThrow();
    expect(() => h.stop()).not.toThrow();
  });

  it("C5: the shutdown orchestrator's quit path calls stop() on real handlers without warning", () => {
    const relayState = require(path.join(__dirname, "..", "..", "main", "chatroom-relay-state"));
    const { createShutdownOrchestrator } = require(path.join(__dirname, "..", "..", "main", "shutdown-orchestrator"));

    // One real instance per channel, exactly the state registerChannelHandler leaves
    // behind for channels that were never configured.
    const handlers = {};
    for (const c of CHANNELS) handlers[c.key] = new (load(c.file, c.name))();
    const originals = {};
    for (const k of Object.keys(handlers)) {
      originals[k] = relayState[k];
      relayState[k] = handlers[k];
    }

    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...a) => warnings.push(a.map(String).join(" "));

    const stops = [];
    const flagWritten = { toDataDir: false, toCwd: false };
    // before-quit writes <dataDir>/.clean-exit (shutdown-orchestrator.js) and falls
    // back to process.cwd() when the data dir is null. Owning a real temp dir here
    // stops every run from dropping an untracked .clean-exit into the checkout root.
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1210-quit-"));
    const flagName = ".clean-exit";
    // The cwd is the checkout root, and it may ALREADY hold a stray .clean-exit left
    // by an earlier run or a real desktop quit. So "does the file exist" proves
    // nothing about this run — only "did it change during the emit" does.
    const cwdFlag = path.join(process.cwd(), flagName);
    const cwdFlagBefore = statSignature(cwdFlag);
    try {
      const app = {
        handlers: {},
        on(evt, fn) {
          this.handlers[evt] = fn;
        },
        quit() {},
      };
      const orch = createShutdownOrchestrator({
        app,
        getAw: () => ({ shutdownAudioWorkers() {} }),
        getDataDir: () => dataDir,
      });
      for (const k of Object.keys(handlers)) {
        const h = handlers[k];
        const orig = h.stop.bind(h);
        h.stop = function patchedStop() {
          stops.push(k);
          return orig();
        };
      }
      app.handlers["before-quit"]();
      // Capture where the graceful-quit flag landed BEFORE the temp dir is removed.
      flagWritten.toDataDir = fs.existsSync(path.join(dataDir, flagName));
      flagWritten.toCwd = statSignature(cwdFlag) !== cwdFlagBefore;
    } finally {
      console.warn = origWarn;
      for (const k of Object.keys(originals)) relayState[k] = originals[k];
      fs.rmSync(dataDir, { recursive: true, force: true });
    }

    // Every channel got its stop, including weixin which sits after qq in a shared try.
    expect(stops.sort()).toEqual(Object.keys(handlers).sort());
    // And nothing surfaced as "handler.stop is not a function".
    const stopTypeErrors = warnings.filter((w) => /handler\.stop is not a function/.test(w));
    expect(stopTypeErrors).toEqual([]);
    // C6: the graceful-quit flag went to the test-owned data dir, never the checkout.
    expect(flagWritten).toEqual({ toDataDir: true, toCwd: false });
  });

  it("C6: a stray .clean-exit already sitting in the checkout does not fail the guard", () => {
    // Self-proof of the measurement above: plant a decoy marker in the cwd, run the
    // same emit, and the guard must stay green AND leave the decoy byte-identical.
    const relayState = require(path.join(__dirname, "..", "..", "main", "chatroom-relay-state"));
    const { createShutdownOrchestrator } = require(path.join(__dirname, "..", "..", "main", "shutdown-orchestrator"));
    const originals = {};
    for (const c of CHANNELS) {
      originals[c.key] = relayState[c.key];
      relayState[c.key] = { stop() {} };
    }
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1210-decoy-"));
    const cwdFlag = path.join(process.cwd(), ".clean-exit");
    const decoy = JSON.stringify({ timestamp: 1, clean: true, reason: "w1210-decoy" });
    const planted = !fs.existsSync(cwdFlag);
    if (planted) fs.writeFileSync(cwdFlag, decoy);
    try {
      const before = statSignature(cwdFlag);
      expect(before).not.toBe(null);
      const app = {
        handlers: {},
        on(evt, fn) {
          this.handlers[evt] = fn;
        },
        quit() {},
      };
      const orch = createShutdownOrchestrator({
        app,
        getAw: () => ({ shutdownAudioWorkers() {} }),
        getDataDir: () => dataDir,
      });
      app.handlers["before-quit"]();
      expect(statSignature(cwdFlag)).toBe(before);
      expect(fs.existsSync(path.join(dataDir, ".clean-exit"))).toBe(true);
    } finally {
      for (const k of Object.keys(originals)) relayState[k] = originals[k];
      fs.rmSync(dataDir, { recursive: true, force: true });
      if (planted) fs.rmSync(cwdFlag, { force: true });
    }
  });
});

// "<mtimeMs>|<size>" for an existing file, null when it does not exist. Any write to
// the flag changes one of the two, so a before/after pair answers "was it written".
function statSignature(file) {
  try {
    const s = fs.statSync(file);
    return `${s.mtimeMs}|${s.size}`;
  } catch {
    return null;
  }
}

// Minimal spy helper (no jest globals needed under vitest's `describe`/`it`).
function jestFn(obj, method) {
  const calls = { n: 0 };
  const orig = obj[method];
  expect(typeof orig).toBe("function");
  obj[method] = function spied() {
    calls.n += 1;
    return orig.apply(this, arguments);
  };
  return {
    get calls() {
      return calls.n;
    },
  };
}
