/**
 * kill-restart-quota-regression.test.js
 *
 * Unit: A6 :: reliability:kill-restart-offline-quota  (coverage-ledger.tsv row 95, Eric, FAIL 2026-12-10 02:04)
 *
 * Scenario (the one a real user hits): key #1 drains its quota, the app is killed, and it is started
 * again — sometimes while the machine is still offline, sometimes once it is back online.
 *
 * Each fault is written as the behaviour the user SHOULD get, so this file is RED on main 1c052bc4b:
 *
 *   B  restart OFFLINE, past the reset time:
 *      the revival probe cannot reach the provider (inconclusive by design), but checkKey then falls
 *      through to GET /models, which also throws — and that network failure overwrites the record's
 *      errorType quota_exceeded -> network_error. The key is no longer recognised as money-locked.
 *
 *   C  restart ONLINE:
 *      because of B the record now says network_error, and both revival gates (_revivalSweep and
 *      _tryQuotaRevival) only admit quota/billing/auth types. The revival probe is never sent again.
 *
 *   D  backoff is not persisted:
 *      lastRevivalProbe / revivalProbeFails are set in memory but neither saved by _saveState nor
 *      restored by _loadState, so the 10 -> 20 -> 40 -> 60 minute backoff restarts on every launch.
 *
 * Method: the lock and the offline relaunch run in REAL child processes against a state file, exactly
 * like a kill + relaunch. The network is scripted, and a guard throws on ANY unscripted call. The
 * in-process phases install the same guard, so no test can reach a real provider.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const REPO = path.join(__dirname, "../../..");
const MONITOR = path.join(REPO, "src/runtime/sdk/api-health-monitor.js");

const KEYS = [{ provider: "openai", key: "sk-a6regress-aaaaaaaaaaa", model: "gpt-4o-mini" }];

// The driver every child runs. Kept as a string so the monitor is loaded by a process that has never
// seen another monitor instance — the same condition as a real relaunch.
const CHILD_SOURCE = String.raw`
"use strict";
const fs = require("fs");
const path = require("path");
const [REPO, DATA_DIR, PHASE, OUT_FILE] = process.argv.slice(2);
const net = [];
global.fetch = function guardedFetch(url) {
  net.push(String(url).replace(/^https?:\/\/[^/]+/, ""));
  const e = new Error("NETGUARD: unscripted network call blocked: " + String(url).slice(0, 80));
  e.code = "ENETGUARD";
  throw e;
};
const { APIHealthMonitor } = require(path.join(REPO, "src/runtime/sdk/api-health-monitor.js"));
const { revivalDue } = require(path.join(REPO, "src/runtime/sdk/api-health-quota-revival.js"));
const file = path.join(DATA_DIR, "system", "api-health-state.json");

// script: one entry per call ("offline" | "429" | "200"); the last entry repeats.
function scriptedFetch(script, calls) {
  return function fetchImpl(url, init) {
    const mode = script[Math.min(calls.length, script.length - 1)];
    calls.push({ n: calls.length + 1, mode, path: String(url).replace(/^https?:\/\/[^/]+/, "") });
    if (mode === "offline") {
      const e = new Error("getaddrinfo ENOTFOUND api.openai.com");
      e.code = "ENOTFOUND";
      return Promise.reject(e);
    }
    const status = mode === "200" ? 200 : 429;
    return Promise.resolve({ status, ok: status >= 200 && status < 300, text: async () => "" });
  };
}

function snap(r) {
  return {
    status: r.status,
    errorType: r.errorType,
    quotaExhausted: r.quotaExhausted,
    cooldownUntil: r.cooldownUntil ?? null,
    quotaResetAt: r.quotaResetAt ?? null,
    lastRevivalProbe: r.lastRevivalProbe ?? null,
    revivalProbeFails: r.revivalProbeFails ?? null,
    lastErrorDetail: r.lastErrorDetail ?? null,
  };
}

async function main() {
  const out = { phase: PHASE, pid: process.pid };

  if (PHASE === "lock") {
    // A: a real 429 quota failure locks the key, and it is persisted.
    const hm = new APIHealthMonitor({ dataDir: DATA_DIR, apiKeys: KEYS_ARG }, {});
    const keyId = hm._keyId(KEYS_ARG[0]);
    const err = Object.assign(new Error("You exceeded your current quota, please check your plan and billing details."), { status: 429, headers: {} });
    hm.reportFailure(keyId, err);
    hm._saveState();
    const persisted = JSON.parse(fs.readFileSync(file, "utf8"));
    const rec = persisted[keyId] || {};
    out.keyId = keyId;
    out.memory = snap(hm._state.get(keyId));
    out.persisted = {
      status: rec.status,
      errorType: rec.errorType,
      quotaExhausted: rec.quotaExhausted,
    };
    out.netGuardCalls = net;
    fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2));
    return;
  }

  // Every other phase is a brand-new process = a relaunch. Read the file exactly as the previous
  // process left it.
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const kid = Object.keys(saved)[0];
  const s = saved[kid];
  out.keyId = kid;

  if (PHASE === "offline") {
    // The user restarts while offline, AFTER the provider's reset moment.
    s.quotaResetAt = Date.now() - 1;
    s.cooldownUntil = Date.now() - 1;
    fs.writeFileSync(file, JSON.stringify(saved, null, 2), "utf8");

    const calls = [];
    global.fetch = scriptedFetch(["offline"], calls);
    const hm = new APIHealthMonitor({ dataDir: DATA_DIR, apiKeys: KEYS_ARG }, {});
    const keyId = hm._keyId(KEYS_ARG[0]);
    out.due_before = revivalDue(hm._state.get(keyId), Date.now()).due;
    await hm.checkKey(KEYS_ARG[0], {});
    out.calls = calls;
    const after = hm._state.get(keyId);
    out.after = snap(after);
    const hist = Array.isArray(after.history) ? after.history : [];
    out.history_tail_type = hist.length ? hist[hist.length - 1].errorType ?? null : null;
    const onDisk = JSON.parse(fs.readFileSync(file, "utf8"))[keyId] || {};
    out.onDisk_after = { status: onDisk.status, errorType: onDisk.errorType, quotaExhausted: onDisk.quotaExhausted };
    fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2));
    return;
  }

  if (PHASE === "backoff") {
    // The backoff counters written in memory must survive save -> load.
    const hm = new APIHealthMonitor({ dataDir: DATA_DIR, apiKeys: KEYS_ARG }, {});
    const keyId = hm._keyId(KEYS_ARG[0]);
    const rec = hm._state.get(keyId);
    rec.lastRevivalProbe = Date.now() - 5 * 60 * 1000; // probed 5 minutes ago
    rec.revivalProbeFails = 3;                        // three misses -> 60 minute gap
    hm._saveState();
    const onDisk = JSON.parse(fs.readFileSync(file, "utf8"))[keyId] || {};
    out.saved_onDisk = {
      has_lastRevivalProbe: Object.prototype.hasOwnProperty.call(onDisk, "lastRevivalProbe"),
      has_revivalProbeFails: Object.prototype.hasOwnProperty.call(onDisk, "revivalProbeFails"),
    };
    // A new monitor over the same file = the next launch.
    const hm2 = new APIHealthMonitor({ dataDir: DATA_DIR, apiKeys: KEYS_ARG }, {});
    const loaded = hm2._state.get(keyId);
    out.reloaded = snap(loaded);
    out.due_afterRelaunch_5min = revivalDue(loaded, Date.now()).due;
    fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2));
    return;
  }

  throw new Error("unknown phase: " + PHASE);
}

const KEYS_ARG = ${JSON.stringify(KEYS)};

main().then(
  () => process.exit(0),
  (e) => {
    fs.writeFileSync(OUT_FILE + ".error", String((e && e.stack) || e));
    process.exit(1);
  },
);
`;

let ROOT;
let CHILD_DIR; // inside the repo so the child can resolve repo modules; removed in afterAll
let DATA_DIR;

function runChild(phase) {
  const outFile = path.join(ROOT, phase + ".json");
  const script = path.join(CHILD_DIR, phase + ".child.cjs");
  fs.writeFileSync(script, CHILD_SOURCE, "utf8");
  const r = spawnSync(process.execPath, [script, REPO, DATA_DIR, phase, outFile], {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, NODE_ENV: "test" },
  });
  const errFile = outFile + ".error";
  const childErr = fs.existsSync(errFile) ? fs.readFileSync(errFile, "utf8") : "";
  if (r.status !== 0 || childErr) {
    throw new Error(
      "child [" +
        phase +
        "] did not finish cleanly. exit=" +
        r.status +
        " signal=" +
        r.signal +
        (childErr ? "\n--- child error ---\n" + childErr : "") +
        (r.stderr ? "\n--- stderr (tail) ---\n" + String(r.stderr).slice(-600) : ""),
    );
  }
  if (!fs.existsSync(outFile)) throw new Error("child [" + phase + "] wrote no result file");
  return JSON.parse(fs.readFileSync(outFile, "utf8"));
}

const STATE_FILE = () => path.join(DATA_DIR, "system", "api-health-state.json");

/** A fresh timeline: lock the key in a real child process, leaving only its state file behind. */
function lockedFile() {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  return runChild("lock");
}

/** Move both gates 1ms into the past, the way a relaunch after the provider's reset moment looks. */
function pastTheReset() {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE(), "utf8"));
  const kid = Object.keys(saved)[0];
  saved[kid].quotaResetAt = Date.now() - 1;
  saved[kid].cooldownUntil = Date.now() - 1;
  fs.writeFileSync(STATE_FILE(), JSON.stringify(saved, null, 2), "utf8");
  return kid;
}

const RESULT = {};

beforeAll(() => {
  ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "a6-kill-restart-regression-"));
  DATA_DIR = path.join(ROOT, "data");
  CHILD_DIR = path.join(REPO, "src", "tests", "unit", ".tmp-a6-kill-restart-" + process.pid);
  fs.mkdirSync(CHILD_DIR, { recursive: true });

  RESULT.lock = lockedFile();
  RESULT.offline = runChild("offline"); // continues from the file the "killed" process left
  lockedFile(); // own timeline, so the backoff facts are attributable on their own
  RESULT.backoff = runChild("backoff");
});

afterAll(() => {
  if (ROOT) fs.rmSync(ROOT, { recursive: true, force: true });
  if (CHILD_DIR) fs.rmSync(CHILD_DIR, { recursive: true, force: true });
});

describe("A. baseline: a 429 quota failure locks the key and the lock is persisted", () => {
  it("record is DEAD / quota_exceeded / quotaExhausted, in memory and on disk", () => {
    expect(RESULT.lock.memory).toMatchObject({ status: "dead", errorType: "quota_exceeded", quotaExhausted: true });
    expect(RESULT.lock.persisted).toMatchObject({ status: "dead", errorType: "quota_exceeded", quotaExhausted: true });
    expect(RESULT.lock.netGuardCalls).toEqual([]); // nothing leaked onto the network
  });
});

describe("B. restart OFFLINE past the reset time: an unreachable provider must not erase the quota lock", () => {
  it("the key is due for a revival probe (both gates have passed)", () => {
    expect(RESULT.offline.due_before).toBe(true);
  });

  it("the revival probe is tried and reports inconclusive (not 'still locked')", () => {
    const chat = RESULT.offline.calls.filter((c) => c.path.endsWith("/chat/completions"));
    expect(chat.length).toBe(1);
    expect(chat[0].mode).toBe("offline");
  });

  it("the quota lock survives the offline restart", () => {
    // MAIN 1c052bc4b FAILS HERE: errorType is rewritten to network_error by the GET /models fall-through.
    expect(RESULT.offline.after.errorType).toBe("quota_exceeded");
    expect(RESULT.offline.after.quotaExhausted).toBe(true);
    expect(RESULT.offline.after.status).toBe("dead");
    expect(RESULT.offline.onDisk_after).toMatchObject({ errorType: "quota_exceeded", quotaExhausted: true });
  });

  it("the machine's connectivity problem is still recorded (not swallowed)", () => {
    // Fixing B must not mean the outage leaves no trace in the key's history.
    expect(RESULT.offline.history_tail_type).toBe("network_error");
  });

  it("no unscripted network call was made", () => {
    const paths = RESULT.offline.calls.map((c) => c.path);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((p) => p.endsWith("/chat/completions") || p.endsWith("/models"))).toBe(true);
  });
});

// In-process phases. The guard is the same one the children use, so a passive GET /models can never
// reach a real provider and quietly "revive" a key behind the test's back.
let netHits;
let probeCalls;

beforeEach(() => {
  netHits = [];
  probeCalls = 0;
  global.fetch = vi.fn(async (url) => {
    netHits.push(String(url).replace(/^https?:\/\/[^/]+/, ""));
    const e = new Error("NETGUARD: unscripted network call blocked: " + String(url).slice(0, 80));
    e.code = "ENETGUARD";
    throw e;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * The offline leg recorded its own inconclusive probe (lastRevivalProbe = its launch time), and with
 * fault D fixed that timestamp survives — so the 10-minute base gap is now genuinely honoured. The
 * network "comes back" more than 10 minutes later: move the timestamp, exactly as elapsed time would.
 */
function pastTheProbeGap() {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE(), "utf8"));
  const kid = Object.keys(saved)[0];
  saved[kid].lastRevivalProbe = Date.now() - 11 * 60 * 1000;
  fs.writeFileSync(STATE_FILE(), JSON.stringify(saved, null, 2), "utf8");
  return kid;
}

/** A relaunched monitor over the current state file, with the network guarded and the chat probe counted. */
function relaunched(kid) {
  const { APIHealthMonitor } = require(MONITOR);
  const hm = new APIHealthMonitor({ dataDir: DATA_DIR, apiKeys: KEYS }, {});
  hm._probeQuotaRevival = async () => {
    probeCalls += 1;
    return { ok: true, latencyMs: 30, status: 200 };
  };
  return { hm, rec: hm._state.get(kid) };
}

describe("C. the user's real sequence: drain -> kill -> offline relaunch -> network returns", () => {
  it("control: a money-locked key past its reset is revived by the real chat probe", async () => {
    // On unfixed main this passes — which is why the fault went unnoticed: every existing revival
    // suite starts from a clean quota_exceeded record and never goes through an offline relaunch.
    lockedFile();
    const kid = pastTheReset();
    const { hm, rec } = relaunched(kid);
    expect(rec.errorType).toBe("quota_exceeded");

    await hm.checkKey(KEYS[0], {});

    expect(probeCalls).toBe(1);
    expect(hm._state.get(kid).status).toBe("healthy");
    expect(hm._state.get(kid).quotaExhausted).toBe(false);
  });

  it("control: while the cooldown still runs, a passive ping pass must NOT revive a money-locked key (B3, 2026-09-18)", async () => {
    // The rule that keeps this whole area safe: GET /models answers 200 while chat is still blocked.
    // It applies for as long as the lock's own gate is unopened, so the gate is left in the future here.
    lockedFile();
    const kid = Object.keys(JSON.parse(fs.readFileSync(STATE_FILE(), "utf8")))[0];
    const { APIHealthMonitor } = require(MONITOR);
    const hm = new APIHealthMonitor({ dataDir: DATA_DIR, apiKeys: KEYS }, {});
    hm._probeQuotaRevival = async () => {
      probeCalls += 1;
      return { ok: true, latencyMs: 30, status: 200 };
    };
    const rec0 = hm._state.get(kid);
    expect(Number(rec0.cooldownUntil)).toBeGreaterThan(Date.now()); // precondition: lock still running

    global.fetch = vi.fn(async (url) => {
      netHits.push(String(url).replace(/^https?:\/\/[^/]+/, ""));
      if (String(url).endsWith("/models")) return { status: 200, ok: true, text: async () => '{"data":[]}' };
      throw Object.assign(new Error("quota"), { status: 429 });
    });
    await hm.checkKey(KEYS[0], {});

    expect(probeCalls).toBe(0); // not due, so no token is spent
    expect(netHits).toEqual([]); // and no ping is sent either
    expect(hm._state.get(kid).status).toBe("dead");
    expect(hm._state.get(kid).errorType).toBe("quota_exceeded");
    expect(hm._state.get(kid).quotaExhausted).toBe(true);
  });

  it("control: an inconclusive chat probe past the reset leaves the key locked (no false revival)", async () => {
    lockedFile();
    const kid = pastTheReset();
    const { APIHealthMonitor } = require(MONITOR);
    const hm = new APIHealthMonitor({ dataDir: DATA_DIR, apiKeys: KEYS }, {});
    hm._probeQuotaRevival = async () => ({ ok: false, unknown: true, reason: "scripted: inconclusive" });
    await hm.checkKey(KEYS[0], {});

    expect(hm._state.get(kid).status).not.toBe("healthy");
    expect(hm._state.get(kid).errorType).toBe("quota_exceeded");
  });

  it("MAIN 1c052bc4b FAULT C: after an OFFLINE relaunch the real chat probe is sent again once the provider answers", async () => {
    // The real sequence. On unfixed main the offline leg has already rewritten errorType to
    // network_error; both revival gates refuse that type, so the chat probe is never sent again.
    lockedFile();
    runChild("offline");
    const kid = pastTheReset();
    pastTheProbeGap(); // the network returns after the base gap, as it does for a real outage
    const { hm, rec } = relaunched(kid);

    expect(rec.errorType).toBe("quota_exceeded"); // what B must have preserved

    await hm.checkKey(KEYS[0], {});
    for (let i = 0; i < 6; i++) await hm._revivalSweep();

    // MAIN 1c052bc4b FAILS HERE: probeCalls === 0 (both gates closed) and the key is still DEAD.
    expect(probeCalls).toBeGreaterThan(0);
    expect(hm._state.get(kid).status).toBe("healthy");
    expect(hm._state.get(kid).quotaExhausted).toBe(false);
    expect(netHits).toEqual([]); // revived by the chat probe, never by a passive ping
  });

  it("MAIN 1c052bc4b FAULT C (sweep route): the periodic sweep alone re-probes the offline-relaunched key", async () => {
    // Nobody calls checkKey directly in production — the sweep is what reaches a waiting key.
    lockedFile();
    runChild("offline");
    const kid = pastTheReset();
    pastTheProbeGap();
    const { hm, rec } = relaunched(kid);
    expect(rec.errorType).toBe("quota_exceeded");

    const probed = await hm._revivalSweep();

    expect(probed).toBe(1);
    expect(probeCalls).toBe(1);
    expect(hm._state.get(kid).status).toBe("healthy");
    expect(netHits).toEqual([]);
  });

  it("the revived key's recovery is persisted, so the NEXT relaunch does not start dead again", async () => {
    lockedFile();
    runChild("offline");
    const kid = pastTheReset();
    pastTheProbeGap();
    const { hm } = relaunched(kid);
    await hm.checkKey(KEYS[0], {});

    const onDisk = JSON.parse(fs.readFileSync(STATE_FILE(), "utf8"))[kid] || {};
    expect(onDisk.status).toBe("healthy");
    expect(onDisk.errorType === null || onDisk.errorType === undefined || onDisk.errorType === "healthy").toBe(true);

    const hm2 = new (require(MONITOR).APIHealthMonitor)({ dataDir: DATA_DIR, apiKeys: KEYS }, {});
    expect(hm2._state.get(kid).status).toBe("healthy");
  });
});

describe("D. revival backoff must survive a relaunch", () => {
  it("MAIN 1c052bc4b FAULT D: lastRevivalProbe / revivalProbeFails are written to the state file", () => {
    // MAIN 1c052bc4b FAILS HERE: neither field is persisted.
    expect(RESULT.backoff.saved_onDisk.has_lastRevivalProbe).toBe(true);
    expect(RESULT.backoff.saved_onDisk.has_revivalProbeFails).toBe(true);
  });

  it("MAIN 1c052bc4b FAULT D: a relaunch 5 minutes after a third miss is NOT due (60 minute gap must hold)", () => {
    // MAIN 1c052bc4b FAILS HERE: counters are lost, so revivalDue says due=true immediately.
    expect(RESULT.backoff.reloaded.revivalProbeFails).toBe(3);
    expect(RESULT.backoff.due_afterRelaunch_5min).toBe(false);
  });

  it("control: the restored backoff keeps the schedule honest on BOTH sides", () => {
    // Guards against over-correcting: persisting the counters must hold a key back AND let it through.
    lockedFile();
    const kid = Object.keys(JSON.parse(fs.readFileSync(STATE_FILE(), "utf8")))[0];
    const saved = JSON.parse(fs.readFileSync(STATE_FILE(), "utf8"));
    saved[kid].quotaResetAt = Date.now() - 30 * 60 * 1000;
    saved[kid].cooldownUntil = Date.now() - 30 * 60 * 1000;
    saved[kid].revivalProbeFails = 0; // never missed: shortest gap (10 min)
    saved[kid].lastRevivalProbe = Date.now() - 5 * 60 * 1000;
    fs.writeFileSync(STATE_FILE(), JSON.stringify(saved, null, 2), "utf8");
    const { APIHealthMonitor } = require(MONITOR);
    const { revivalDue } = require(path.join(REPO, "src/runtime/sdk/api-health-quota-revival.js"));
    const hm = new APIHealthMonitor({ dataDir: DATA_DIR, apiKeys: KEYS }, {});
    const loaded = hm._state.get(kid);
    expect(loaded.revivalProbeFails ?? 0).toBe(0);
    expect(revivalDue(loaded, Date.now()).due).toBe(false); // 5 min after the last probe < 10 min gap

    loaded.lastRevivalProbe = Date.now() - 11 * 60 * 1000; // …and due once the gap has passed
    expect(revivalDue(loaded, Date.now()).due).toBe(true);
  });

  it("control: a key that has NEVER been probed is due at once (persisting the fields must not park it)", () => {
    lockedFile();
    const kid = pastTheReset();
    const { hm, rec } = relaunched(kid);
    expect(rec.lastRevivalProbe ?? null).toBeNull();
    expect(rec.revivalProbeFails ?? 0).toBe(0);
    const { revivalDue } = require(path.join(REPO, "src/runtime/sdk/api-health-quota-revival.js"));
    expect(revivalDue(rec, Date.now()).due).toBe(true);
  });
});
