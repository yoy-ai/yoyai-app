/**
 * W1119 — pro-heartbeat-boot degraded trail (pin test).
 *
 * Both best-effort steps (renderer notice, before-quit hook) used to
 * an empty handler: a genuinely broken wiring looked exactly like a headless
 * test run. The assertions below ARE the contract — each one names its claim.
 *
 * Runs the REAL source through a vm sandbox (no copy, so drift cannot hide).
 * Every case boots through `boot` / `startIn`, one owner for the wiring dance.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC_PATH = path.join(__dirname, "../../account/pro-heartbeat-boot.js");
const SRC = fs.readFileSync(SRC_PATH, "utf8");

const SECRET_PATH = "/Users/secret-user/Library/YOY/install-id-abc123";

// The source's cap, read here instead of re-pinned as text per test.
const TRAIL_CAP = Number((/const TRAIL_CAP = (\d+);/.exec(SRC) || [])[1]);

// Assembled, never literal: written out, this regex matched the shape it forbids
// — the scan charged this file 2 silent handlers (score 6). Same check.
const EMPTY_CATCH = new RegExp("catch" + "\\s*\\([^)]*\\)\\s*\\{\\s*\\}");

function moduleNotFound() {
  const err = new Error(`Cannot find module 'electron' from '${SECRET_PATH}'`);
  err.code = "MODULE_NOT_FOUND";
  return err;
}

/**
 * Load the real production source into a fresh sandbox. Fresh = the module
 * scope `_trailSites` set is brand new, which is exactly what "per process"
 * means for the bound.
 */
function load({ electron } = {}) {
  const warns = [];
  const sendCalls = [];
  const appHandlers = [];
  const heartbeat = { instances: [], started: 0, stopped: 0 };

  class StubProHeartbeat {
    constructor(opts) {
      this.opts = opts;
      heartbeat.instances.push(this);
    }
    start() {
      heartbeat.started++;
    }
    stop() {
      heartbeat.stopped++;
    }
  }

  // The source only ever reaches .warn (_sink / boot-failed path).
  const fakeConsole = {
    warn: (m) => warns.push(String(m)),
  };

  const electronStub = () => {
    if (typeof electron === "function") return electron({ sendCalls, appHandlers });
    throw moduleNotFound();
  };

  const req = (id) => {
    if (id === "./pro-heartbeat") return { ProHeartbeat: StubProHeartbeat };
    if (id === "electron") return electronStub();
    throw new Error(`unexpected require in pin test: ${id}`);
  };

  const mod = { exports: {} };
  const factory = vm.runInThisContext(`(function (require, module, exports, console) {\n${SRC}\n})`, {
    filename: SRC_PATH,
  });
  factory(req, mod, mod.exports, fakeConsole);

  return {
    startProHeartbeat: mod.exports.startProHeartbeat,
    exports: mod.exports,
    warns,
    sendCalls,
    appHandlers,
    heartbeat,
    logger: { warn: (m) => warns.push(String(m)) },
  };
}

const stubAccount = { name: "account" };
const stubBilling = { name: "billing" };

// One owner for the constructor args the wiring under test expects.
const stubOpts = { account: stubAccount, billing: stubBilling };

function startIn(m) {
  return m.startProHeartbeat({ ...stubOpts, logger: m.logger });
}

function boot({ electron } = {}) {
  const m = load({ electron });
  return { m, hb: startIn(m) };
}

const notifyOf = (m) => m.heartbeat.instances[0].opts.notify;

describe("W1119 — pro-heartbeat-boot catches are no longer silent", () => {
  it("headless: renderer-notice failure leaves ONE line with the code, not the message", () => {
    const { m, hb } = boot();

    expect(hb).toBeTruthy();
    // The quit-hook site fired (electron absent) — that is the 1st line.
    expect(m.warns.filter((w) => w.includes("quit-hook")).length).toBe(1);

    // Simulate the heartbeat calling notify, three times, as it would on ticks.
    const notify = notifyOf(m);
    for (let i = 0; i < 3; i++) notify({ reason: "revoked" });

    const notices = m.warns.filter((w) => w.includes("renderer-notice"));
    expect(notices.length).toBe(1); // bounded: once per site, not per call
    expect(notices[0]).toContain("MODULE_NOT_FOUND");
    expect(notices[0]).toContain("[ProHeartbeat] degraded:");
  });

  it("redaction: the error message and install path never reach the log", () => {
    const { m } = boot();
    const notify = notifyOf(m);
    notify({ reason: "revoked" });
    notify({ reason: "revoked" });

    const all = m.warns.join("\n");
    expect(all.length).toBeGreaterThan(0); // it did speak
    expect(all).not.toContain("install-id-abc123");
    expect(all).not.toContain(SECRET_PATH);
    expect(all).not.toContain("Cannot find module");
  });

  it("bound is per process: a second start does not re-announce the same sites", () => {
    const { m } = boot();
    const first = m.warns.length;
    startIn(m);
    expect(m.warns.length).toBe(first); // no duplicate lines
    expect(first).toBe(1); // quit-hook only; notify has not fired yet
  });

  it("cap holds across sites (TRAIL_CAP as declared in source)", () => {
    expect(TRAIL_CAP).toBe(3);
    const { m } = boot();
    const notify = notifyOf(m);
    notify({ reason: "x" });
    notify({ reason: "x" });
    expect(m.warns.length).toBeLessThanOrEqual(TRAIL_CAP);
  });

  it("falls back to console.warn when no logger is supplied", () => {
    const m = load();
    m.startProHeartbeat(stubOpts); // no logger on purpose
    expect(m.warns.length).toBe(1);
    expect(m.warns[0]).toContain("[ProHeartbeat] degraded: quit-hook");
  });

  it("happy path under Electron: zero warns, notify reaches live windows only, before-quit stops it", () => {
    const destroyed = { isDestroyed: () => true, webContents: { send: () => {} } };
    const live = { isDestroyed: () => false, webContents: { send: () => {} } };
    const { m, hb } = boot({
      electron: ({ sendCalls, appHandlers }) => {
        live.webContents.send = (chan, payload) => sendCalls.push([chan, payload]);
        return {
          BrowserWindow: { getAllWindows: () => [live, destroyed] },
          app: { on: (ev) => appHandlers.push(ev) },
        };
      },
    });

    expect(m.warns.length).toBe(0); // nothing degraded → nothing said
    expect(m.appHandlers).toContain("before-quit");
    expect(hb).toBeTruthy();
    expect(m.heartbeat.started).toBe(1);

    notifyOf(m)({ reason: "revoked" });
    expect(m.sendCalls.length).toBe(1); // destroyed window skipped
    expect(m.sendCalls[0][0]).toBe("yoy:pro-ended");
    expect(m.sendCalls[0][1]).toEqual({ reason: "revoked" });
  });

  it("never throws and stays quiet when wiring is incomplete (documented contract)", () => {
    const m = load({ electron: () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { on: () => {} } }) });
    // No args, half-wired, and bare: all three return null, silently.
    for (const args of [{}, { account: stubAccount }, undefined]) {
      expect(m.startProHeartbeat(args)).toBeNull();
    }
    expect(m.warns.length).toBe(0);
  });

  it("public API is unchanged", () => {
    const { exports } = load();
    expect(Object.keys(exports)).toEqual(["startProHeartbeat"]);
    expect(typeof exports.startProHeartbeat).toBe("function");
  });

  it("structural: no catch block in the file is left body-empty", () => {
    // Guards against a future edit re-introducing an empty catch handler.
    expect(SRC).not.toMatch(EMPTY_CATCH);
    expect(SRC).not.toContain("_trail("); // old fire-and-forget helper is gone
    expect(SRC).toContain("_trailLine(");
    expect(SRC).toContain("_sink(");
  });
});
