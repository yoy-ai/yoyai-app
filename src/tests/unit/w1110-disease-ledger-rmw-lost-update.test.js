/**
 * [W1110-A29 2026-11-10] disease-ledger upsert — cross-process RMW lost-update.
 *
 * CONTRACT (file header, Wave 2.3): the disease ledger is the known-defect
 * index — "improvement steps become TABLE LOOKUPS against this ledger, never
 * re-archaeology". That promise only holds if *every* confirmed disease
 * survives being written. Two AME ticks can run concurrently (two Electron
 * mains / two heartbeat lanes) against the SAME missionsDir.
 *
 * PRE-FIX BEHAVIOUR (real defect, not style):
 *   upsert() = _load() → mutate → _save(). _save is atomic per writer
 *   (pid-suffixed scratch + rename, the H2 fix), so no torn file — but the
 *   read→mutate→write WINDOW is unserialised. Both writers read the same base
 *   and the LAST writer wins the whole document: the other tick's freshly
 *   confirmed disease silently vanishes. That is exactly the C774 family
 *   (atomic write ≠ serialised RMW).
 *
 * This suite proves it with two REAL child processes (not two in-process calls,
 * which share the same module instance and would hide the race), and pins the
 * fix: upsert must run its read INSIDE withRmwLockSync, so the second writer
 * re-reads the first writer's result.
 */

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { describe, it } from "vitest";
import { mkTmpDir } from "../helpers/tmp-dir.js";

const LEDGER = "disease-ledger.json";
const MODULE_PATH = path.resolve("src/runtime/ame/disease-ledger.js");

const tmpDir = (p) => mkTmpDir(p);

function readLedger(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, LEDGER), "utf-8"));
}

/**
 * Child script: patch fs so the ledger READ is followed by a fixed sleep,
 * BEFORE upsert writes. Two children released at the same wall-clock instant
 * therefore both read the same base document deterministically — a controlled
 * lost-update window, no flaky timing prayer.
 */
function writeChildScript(dir) {
  const p = path.join(dir, "_writer.js");
  fs.writeFileSync(
    p,
    `"use strict";
const fs = require("fs");
const MOD = process.env.DL_MOD;
const DIR = process.env.DL_DIR;
const KEY = process.env.DL_KEY;
const START_AT = Number(process.env.DL_START_AT);
const DELAY = Number(process.env.DL_DELAY_MS);

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const origRead = fs.readFileSync;
fs.readFileSync = function patchedRead(...args) {
  const value = origRead.apply(fs, args);
  // only widen the window on the ledger document itself
  if (String(args[0]).includes("disease-ledger.json")) sleepSync(DELAY);
  return value;
};

while (Date.now() < START_AT) sleepSync(4);

const ledger = require(MOD);
const r = ledger.upsert(DIR, { key: KEY, status: "open", note: "from " + process.pid });
process.stdout.write(JSON.stringify({ ok: r.ok, created: r.created }) + "\\n");
`,
    "utf-8",
  );
  return p;
}

function runChild(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, out, err }));
  });
}

describe("W1110 disease-ledger upsert — cross-process RMW", () => {
  it("both concurrent writers' diseases survive (no lost update)", async () => {
    const dir = tmpDir("dl-rmw-");
    // prior state must also survive the concurrent window
    fs.writeFileSync(
      path.join(dir, LEDGER),
      JSON.stringify(
        {
          entries: {
            "src/base/pre-existing.js:7": {
              status: "rowed",
              ref: "aaaaaaa11",
              note: "base",
              firstSeen: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          },
        },
        null,
        2,
      ),
      "utf-8",
    );
    const script = writeChildScript(dir);
    const startAt = Date.now() + 900; // both children released together
    const base = { DL_MOD: MODULE_PATH, DL_DIR: dir, DL_START_AT: String(startAt), DL_DELAY_MS: "180" };

    const [a, b] = await Promise.all([
      runChild(script, { ...base, DL_KEY: "src/chatroom/relay-slash-stats.js:91" }),
      runChild(script, { ...base, DL_KEY: "src/ai/failover.js:708" }),
    ]);

    assert.equal(a.code, 0, `writer A failed: ${a.err}`);
    assert.equal(b.code, 0, `writer B failed: ${b.err}`);
    assert.match(a.out, /"ok":true/, `writer A reported failure: ${a.out}`);
    assert.match(b.out, /"ok":true/, `writer B reported failure: ${b.out}`);

    const got = Object.keys(readLedger(dir).entries).sort();
    assert.deepEqual(
      got,
      ["src/ai/failover.js:708", "src/base/pre-existing.js:7", "src/chatroom/relay-slash-stats.js:91"],
      `lost update: ledger kept only [${got.join(", ")}]`,
    );
  }, 20000);

  it("lock file is released — no residue beside the ledger", async () => {
    const dir = tmpDir("dl-lock-");
    const ledger = (await import("../../runtime/ame/disease-ledger.js")).default;
    ledger.upsert(dir, { key: "src/x.js:1", status: "open" });
    const residue = fs.readdirSync(dir).filter((f) => f.includes(".rmw.lock"));
    assert.deepEqual(residue, [], `lock residue: ${residue.join(", ")}`);
  }, 10000);

  it("sequential semantics unchanged (created flag + update path)", async () => {
    const dir = tmpDir("dl-seq-");
    const ledger = (await import("../../runtime/ame/disease-ledger.js")).default;
    const first = ledger.upsert(dir, { key: "src/ai/failover.js:708", status: "open", note: "n1" });
    assert.equal(first.ok, true);
    assert.equal(first.created, true);
    const second = ledger.upsert(dir, { key: "src/ai/failover.js:708", status: "rowed", ref: "aa98ca1e6" });
    assert.equal(second.ok, true);
    assert.equal(second.created, false, "second upsert must not report created");
    assert.equal(second.entry.status, "rowed");
    assert.equal(second.entry.note, "n1", "note preserved when omitted");
    assert.equal(second.entry.ref, "aa98ca1e6");
    assert.equal(ledger.counts(dir).total, 1);
  }, 10000);
});
