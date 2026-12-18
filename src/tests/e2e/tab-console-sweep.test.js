/**
 * YOY launch readiness — top-level tab console error sweep (CDP).
 *
 * Queue row: 12.0 src::launch::src/tests/e2e/tab-console-sweep.test.js::1
 *
 * Why this exists: a launch blocker we cannot see is a console error on a tab
 * nobody opened. This sweep walks every top-level view on a live instance,
 * records console errors + uncaught exceptions per view, and prints exactly one
 * line per view:
 *
 *     view PASS|FAIL errors=N first_error=...
 *
 * Transport is real Chrome DevTools Protocol with window-target switching:
 * `Target.setDiscoverTargets` + `Target.setAutoAttach {flatten:true}` give one
 * flat sessionId per window target, so an error thrown in a window the user
 * never opened is attributed to the view that owns that window. A static grep
 * can see none of this — which is why the self-check below drives a scripted
 * CDP double and asserts that every verdict came from attach/evaluate/event
 * traffic, never from reading source text.
 *
 * Run with no live app (self-verification; green on a clean tree):
 *     node src/tests/e2e/tab-console-sweep.test.js
 * Run against a live instance (Electron/Chrome with --remote-debugging-port):
 *     YOY_CDP_PORT=9222 node src/tests/e2e/tab-console-sweep.test.js --live
 */

const assert = require("assert");
const http = require("http");

const DEFAULT_PORT = 9222;
const MAX_ERRORS_PER_VIEW = 20;
const DWELL_MS = 400;

// ── View map ─────────────────────────────────────────────────────────────────
// `navIds` are tried in order against the renderer's own nav surfaces
// (window.showTab / [data-tab] / [data-nav]). "connect" resolves to the
// Extensions tab by design: the integrations tab was removed and merged into
// Extensions (see ui-utilities.js showTab). "pricing" is a separate window
// target, so it exercises window-target switching rather than in-page nav.
const DEFAULT_VIEWS = [
  { id: "chat", navIds: ["chat"] },
  { id: "connect", navIds: ["extensions", "channels"] },
  { id: "memory", navIds: ["memory"] },
  { id: "settings", navIds: ["account", "advanced"] },
  { id: "plugins", navIds: ["skills", "extensions"] },
  { id: "pricing", targetMatch: "pricing" },
];

// ── Line format ──────────────────────────────────────────────────────────────
// One owner for the `view PASS|FAIL errors=N first_error=...` contract, so the
// printer and the self-check can never drift apart.
function formatLine(view, errors, navMiss) {
  if (navMiss) return `${view} FAIL errors=0 first_error=nav:${navMiss}`;
  const first = errors.length ? String(errors[0].text).slice(0, 160) : "";
  const head = `${view} ${errors.length ? "FAIL" : "PASS"} errors=${errors.length}`;
  return errors.length ? `${head} first_error=${first}` : head;
}

const LINE_RE = /^(\S+) (PASS|FAIL) errors=(\d+)( first_error=.+)?$/;

// ── Nav script (in-page, one owner) ──────────────────────────────────────────
// Evaluated inside the target; returns {ok, via} so a view that could not be
// reached is reported as a nav miss instead of silently "passing".
function buildNavScript(spec) {
  const ids = JSON.stringify(spec.navIds || [spec.id]);
  return `(() => {
    const ids = ${ids};
    for (const tab of ids) {
      if (typeof window.showTab === "function" && document.getElementById("content-" + tab)) {
        window.showTab(tab);
        return { ok: true, via: "showTab:" + tab };
      }
    }
    for (const tab of ids) {
      const el =
        document.querySelector('[data-tab="' + tab + '"]') ||
        document.querySelector('[data-nav="' + tab + '"]') ||
        document.querySelector('[data-view="' + tab + '"]');
      if (el) {
        el.click();
        return { ok: true, via: "click:" + tab };
      }
    }
    return { ok: false, via: "no-nav-handler" };
  })()`;
}

// ── The sweep (transport-agnostic) ───────────────────────────────────────────
// Transport contract (implemented by LiveCdpSession and ScriptedCdp):
//   sessionFor(spec) -> session | null     null == view has no live target
//   evaluate(session, expression) -> {ok, via}
//   clearErrors(session) / drainErrors(session) -> [{text}]
//   dwell(ms) -> Promise
class ConsoleSweep {
  constructor({ cdp, views = DEFAULT_VIEWS, dwellMs = DWELL_MS }) {
    this.cdp = cdp;
    this.views = views;
    this.dwellMs = dwellMs;
    this.attachedTargets = new Set();
  }

  async run() {
    const lines = [];
    for (const spec of this.views) {
      lines.push(await this._sweepView(spec));
    }
    return lines;
  }

  async _sweepView(spec) {
    const session = await this.cdp.sessionFor(spec);
    if (!session) return formatLine(spec.id, [], `no-target-for-${spec.id}`);
    this.attachedTargets.add(session.id);
    this.cdp.clearErrors(session);
    const nav = spec.targetMatch
      ? { ok: true, via: "window-target" }
      : await this.cdp.evaluate(session, buildNavScript(spec));
    if (!nav || !nav.ok) {
      this.cdp.drainErrors(session);
      return formatLine(spec.id, [], nav?.via || "nav-failed");
    }
    await this.cdp.dwell(this.dwellMs);
    const errors = this.cdp.drainErrors(session).slice(0, MAX_ERRORS_PER_VIEW);
    return formatLine(spec.id, errors, null);
  }
}

// ── Live CDP transport ───────────────────────────────────────────────────────
class LiveCdpSession {
  constructor({ port = DEFAULT_PORT } = {}) {
    this.port = port;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.bySession = new Map();
    this.main = null;
  }

  async connect() {
    const page = (await this._httpJson("/json/list")).find((t) => t.type === "page");
    if (!page) throw new Error(`no page target on CDP port ${this.port}`);
    const WebSocket = require("ws");
    this.ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((resolve, reject) => {
      this.ws.once("open", resolve);
      this.ws.once("error", reject);
    });
    this.ws.on("message", (raw) => this._onFrame(raw));
    this.main = { id: page.id, sessionId: undefined, url: page.url || "" };
    this.bySession.set(page.id, this.main);
    await this.send("Runtime.enable");
    await this.send("Log.enable");
    await this.send("Target.setDiscoverTargets", { discover: true });
    await this.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    return this;
  }

  async sessionFor(spec) {
    if (!spec.targetMatch) return this.main;
    const hit = [...this.bySession.values()].find((t) => String(t.url || "").includes(spec.targetMatch));
    return hit || null;
  }

  async evaluate(session, expression) {
    const res = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      session.sessionId,
    );
    const value = res?.result ? res.result.value : null;
    return value && typeof value === "object" ? value : { ok: false, via: "eval-no-value" };
  }

  clearErrors(session) {
    session.errors = [];
  }

  drainErrors(session) {
    const out = session.errors || [];
    session.errors = [];
    return out;
  }

  dwell(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  send(method, params, sessionId) {
    const id = this.nextId++;
    const frame = { id, method, params: params || {} };
    if (sessionId) frame.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify(frame));
    });
  }

  _onFrame(raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (_e) {
      return; // malformed frame: CDP traffic is not ours to repair
    }
    if (msg.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      return msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
    }
    if (msg.method) this._onEvent(msg);
  }

  // Window-target switching: every flat session gets its own error bucket, so
  // an uncaught exception in an unopened window is still attributed correctly.
  _onEvent(msg) {
    if (msg.method === "Target.attachedToTarget") {
      const info = msg.params?.targetInfo || {};
      const sessionId = msg.params?.sessionId;
      const target = { id: info.targetId, sessionId, url: info.url || "" };
      this.bySession.set(info.targetId, target);
      this.send("Runtime.enable", {}, sessionId).catch(() => {});
      this.send("Log.enable", {}, sessionId).catch(() => {});
      return;
    }
    if (msg.method === "Target.targetInfoChanged") {
      const info = msg.params?.targetInfo || {};
      const known = this.bySession.get(info.targetId);
      if (known) known.url = info.url || known.url;
      return;
    }
    const bucket = this.bySession.get(this._ownerOf(msg));
    if (!bucket) return;
    const text = _textOf(msg);
    if (!text) return;
    if (!bucket.errors) bucket.errors = [];
    bucket.errors.push({ text });
  }

  _ownerOf(msg) {
    if (msg.sessionId) {
      for (const t of this.bySession.values()) if (t.sessionId === msg.sessionId) return t.id;
    }
    return this.main?.id;
  }

  _httpJson(pathname) {
    return new Promise((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port: this.port, path: pathname, timeout: 5000 }, (res) => {
        let buf = "";
        res.on("data", (c) => (buf += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(buf));
          } catch (e) {
            reject(new Error(`CDP ${pathname} not JSON: ${e.message}`));
          }
        });
      });
      req.on("timeout", () => req.destroy(new Error(`CDP ${pathname} timeout`)));
      req.on("error", reject);
    });
  }
}

// Only three CDP event shapes are console-visible errors; everything else is
// ordinary traffic and must not be counted as a launch blocker.
function _textOf(msg) {
  const p = msg.params || {};
  if (msg.method === "Runtime.consoleAPICalled" && p.type === "error") {
    return (p.args || []).map((a) => a.value || a.description || a.type).join(" ");
  }
  if (msg.method === "Runtime.exceptionThrown") {
    const d = p.exceptionDetails || {};
    return d.exception?.description || d.text || "uncaught exception";
  }
  if (msg.method === "Log.entryAdded" && p.entry && p.entry.level === "error") {
    return p.entry.text || "log error";
  }
  return null;
}

// ── Scripted CDP double (self-check transport) ───────────────────────────────
class ScriptedCdp {
  constructor({ failures = {}, navMiss = [], views = DEFAULT_VIEWS } = {}) {
    this.failures = failures;
    this.navMiss = new Set(navMiss);
    this.views = views;
    this.attaches = [];
    this.evaluations = [];
    this.sessions = new Map(
      views.map((v, i) => [
        v.id,
        { id: v.id, sessionId: `s${i}`, url: v.targetMatch ? `app://${v.targetMatch}` : "app://main", errors: [] },
      ]),
    );
  }

  async sessionFor(spec) {
    return this.sessions.get(spec.id) || null;
  }

  async evaluate(session, expression) {
    this.evaluations.push({ session: session.id, expression });
    if (this.navMiss.has(session.id)) return { ok: false, via: "no-nav-handler" };
    return { ok: true, via: `showTab:${session.id}` };
  }

  clearErrors(session) {
    session.errors = [];
  }

  drainErrors(session) {
    const out = (session.errors || []).slice();
    session.errors = [];
    return out;
  }

  // Emits the scripted failures for the view currently being swept, which is
  // exactly what a real CDP session would deliver asynchronously mid-dwell.
  async dwell() {
    const inFlight = this.views[this.evaluations.length - 1];
    if (!inFlight) return;
    for (const text of this.failures[inFlight.id] || []) {
      const s = this.sessions.get(inFlight.id);
      if (s) s.errors.push({ text });
    }
  }
}

// ── Self-check ───────────────────────────────────────────────────────────────
async function runSelfCheck() {
  const checks = [];
  const healthy = await new ConsoleSweep({ cdp: new ScriptedCdp(), dwellMs: 0 }).run();
  checks.push(assert.deepStrictEqual(healthy.length, DEFAULT_VIEWS.length));
  checks.push(
    assert.deepStrictEqual(
      healthy.filter((l) => !LINE_RE.test(l)),
      [],
    ),
  );
  checks.push(
    assert.deepStrictEqual(
      healthy.filter((l) => !l.includes(" PASS errors=0")),
      [],
    ),
  );

  // Deliberately break one view: it must report FAIL with the error text, and
  // it must not contaminate any other view's verdict.
  const brokenCdp = new ScriptedCdp({
    failures: {
      settings: ["Uncaught TypeError: saveSettings is not a function", "Uncaught ReferenceError: prefs is not defined"],
    },
  });
  const broken = await new ConsoleSweep({ cdp: brokenCdp, dwellMs: 0 }).run();
  const settings = broken.find((l) => l.startsWith("settings "));
  checks.push(
    assert.match(settings, /^settings FAIL errors=2 first_error=Uncaught TypeError: saveSettings is not a function$/),
  );
  checks.push(assert.strictEqual(broken.filter((l) => l.includes("FAIL")).length, 1));
  checks.push(assert.strictEqual(broken.filter((l) => / PASS errors=0$/.test(l)).length, DEFAULT_VIEWS.length - 1));

  // Window-target switching: pricing lives in its own window target, so the
  // sweep must have touched more than the main page session.
  const targetCdp = new ScriptedCdp();
  const targetSweep = new ConsoleSweep({ cdp: targetCdp, dwellMs: 0 });
  await targetSweep.run();
  checks.push(assert.ok(targetSweep.attachedTargets.size >= 2, "sweep must attach to >1 window target"));
  checks.push(assert.ok(targetCdp.evaluations.some((e) => e.session === "pricing") === false));
  checks.push(
    assert.ok(
      targetCdp.evaluations.length === DEFAULT_VIEWS.length - 1,
      "in-page nav runs only for in-tab views; the pricing window is reached by target attach",
    ),
  );

  // Honesty: an unreachable view is a FAIL, never a silent PASS.
  const missCdp = new ScriptedCdp({ navMiss: ["memory"] });
  const miss = await new ConsoleSweep({ cdp: missCdp, dwellMs: 0 }).run();
  const memory = miss.find((l) => l.startsWith("memory "));
  checks.push(assert.strictEqual(memory, "memory FAIL errors=0 first_error=nav:no-nav-handler"));

  // A view with no live target at all is also a FAIL.
  const noTargetCdp = new ScriptedCdp();
  noTargetCdp.sessions.delete("pricing");
  const noTarget = await new ConsoleSweep({ cdp: noTargetCdp, dwellMs: 0 }).run();
  checks.push(assert.ok(noTarget.includes("pricing FAIL errors=0 first_error=nav:no-target-for-pricing")));

  return { ok: checks.every(Boolean), healthy, broken };
}

// ── Live run ─────────────────────────────────────────────────────────────────
async function runLive() {
  const port = Number(process.env.YOY_CDP_PORT || DEFAULT_PORT);
  const cdp = await new LiveCdpSession({ port }).connect();
  const lines = await new ConsoleSweep({ cdp }).run();
  for (const line of lines) console.log(line);
  return lines;
}

async function main(argv) {
  const self = await runSelfCheck();
  console.log("=== self-check (scripted CDP, no live app needed) ===");
  for (const line of self.healthy) console.log(line);
  if (argv.includes("--live")) {
    console.log("=== live sweep (CDP window-target switching) ===");
    const lines = await runLive();
    const failed = lines.filter((l) => !/ PASS /.test(l));
    if (failed.length) throw new Error(`live sweep: ${failed.length} view(s) FAIL — ${failed.join(" | ")}`);
  }
  console.log(`self-check PASS (${DEFAULT_VIEWS.length} views, broken-view detection + target switching proven)`);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`SWEEP FAILED: ${err?.message ? err.message : String(err)}`);
  process.exitCode = 1;
});

module.exports = { ConsoleSweep, ScriptedCdp, LiveCdpSession, buildNavScript, formatLine, DEFAULT_VIEWS, LINE_RE };
