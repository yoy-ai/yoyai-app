"use strict";

/**
 * W1110-A30 — context-cap-registry cross-process lost update (C774 family).
 *
 * CONTRACT (module header, 2026-09-25b): the learned-context-cap table lives in
 * `<dataDir>/system/context-caps.json` and is shared by BOTH the runtime SDK
 * (agent.js) and the chatroom relay. Its whole reason to exist: once a provider
 * hard-rejects a request as context_length_exceeded we learn the real ceiling
 * and "never let a larger number win again" — so the first overflow turn is
 * paid at most once, across restarts AND across processes.
 *
 * OLD IMPLEMENTATION broke that in two ways:
 *   (a) `_save()` used a FIXED scratch name (`f + ".tmp"`) — two processes
 *       colliding on the shared scratch left the peer's rename throwing ENOENT
 *       inside a catch that swallowed it → a learned cap silently vanished.
 *   (b) `learnCap()` wrote the process-local in-memory map wholesale, with no
 *       cross-process serialisation and no authoritative re-read → the last
 *       writer replaced the whole table (classic lost update, C774 family).
 *
 * These pins are cross-PROCESS on purpose: two `node` children, no shared
 * module instance, so an in-process shortcut cannot mask the race.
 */

// `globals: true` in vitest.config.js — describe/it/expect come from the runner
// (see the "Vitest cannot be imported in a CommonJS module using require()" wall:
// requiring "vitest" from a CJS test file is a hard startup error, not a warning).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const MOD = path.resolve(__dirname, "../../runtime/sdk/context-cap-registry.js");

function freshDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ccap-rmw-"));
}

function ledgerPath(dataDir) {
  return path.join(dataDir, "system", "context-caps.json");
}

function readLedger(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(ledgerPath(dataDir), "utf8"));
  } catch (_) {
    return null;
  }
}

/**
 * Spawn one child that (1) forces `_load()` BEFORE either peer writes, then
 * (2) waits `settleMs` so both children reach the write window together.
 */
function spawnLearner({ dataDir, provider, model, tokens, settleMs = 220 }) {
  const code = `
const reg = require(${JSON.stringify(MOD)});
reg.getCap("prime", "prime");                    // force _load() pre-window
setTimeout(function () {
  const v = reg.learnCap(process.argv[1], process.argv[2], Number(process.argv[3]));
  process.stdout.write(String(v));
}, ${settleMs});
`;
  const child = spawn(process.execPath, ["-e", code, provider, model, String(tokens)], {
    env: { ...process.env, YOY_DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => {
    out += d;
  });
  child.stderr.on("data", (d) => {
    err += d;
  });
  const done = new Promise((resolve) => {
    child.on("exit", (code) => resolve({ code, out, err }));
  });
  return done;
}

describe("context-cap-registry — cross-process RMW", () => {
  it("P1: two concurrent processes keep BOTH learned entries (lost-update pin)", async () => {
    const dataDir = freshDataDir();
    const results = await Promise.all([
      spawnLearner({ dataDir, provider: "provA", model: "model-A", tokens: 100000 }),
      spawnLearner({ dataDir, provider: "provB", model: "model-B", tokens: 200000 }),
    ]);

    for (const r of results) expect(r.code, r.err).toBe(0);

    const table = readLedger(dataDir);
    expect(table).toBeTruthy();
    // Both peers learned a real ceiling → both must survive on disk.
    expect(Object.keys(table).sort()).toEqual(["provA/model-A", "provB/model-B"]);
    expect(table["provA/model-A"]).toBe(90000); // 90% of 100k
    expect(table["provB/model-B"]).toBe(180000); // 90% of 200k
  }, 30000);

  it("P2: a stale peer can never RAISE a learned cap (min-wins across processes)", async () => {
    const dataDir = freshDataDir();

    // Sequential first so the lower ceiling is authoritative on disk.
    const lowFirst = await spawnLearner({
      dataDir,
      provider: "provA",
      model: "model-A",
      tokens: 100000,
      settleMs: 0,
    });
    expect(lowFirst.code, lowFirst.err).toBe(0);
    expect(readLedger(dataDir)["provA/model-A"]).toBe(90000);

    // A second process whose in-memory view predates that write tries a LARGER
    // request. Registry semantics: the learned (lower) ceiling must win.
    const staleBigger = await spawnLearner({
      dataDir,
      provider: "provA",
      model: "model-A",
      tokens: 900000,
      settleMs: 0,
    });
    expect(staleBigger.code, staleBigger.err).toBe(0);

    const table = readLedger(dataDir);
    expect(table["provA/model-A"]).toBe(90000); // never raised
  }, 30000);

  it("P3: no scratch / lock residue after the race (fixed-.tmp collision cure)", async () => {
    const dataDir = freshDataDir();
    const results = await Promise.all([
      spawnLearner({ dataDir, provider: "provC", model: "m1", tokens: 50000 }),
      spawnLearner({ dataDir, provider: "provC", model: "m2", tokens: 60000 }),
      spawnLearner({ dataDir, provider: "provC", model: "m3", tokens: 70000 }),
    ]);
    for (const r of results) expect(r.code, r.err).toBe(0);

    const dir = path.join(dataDir, "system");
    const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith(".tmp") || f.endsWith(".rmw.lock"));
    expect(leftovers).toEqual([]);

    const table = readLedger(dataDir);
    expect(Object.keys(table).sort()).toEqual(["provC/m1", "provC/m2", "provC/m3"]);
  }, 30000);

  it("P4: in-process semantics unchanged (90% learn, 8k floor, getCap round-trip)", () => {
    const dataDir = freshDataDir();
    const prev = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dataDir;
    try {
      const reg = require(MOD);
      reg._reset();
      expect(reg.learnCap("p", "m", 100000)).toBe(90000);
      expect(reg.getCap("p", "m")).toBe(90000);
      expect(reg.learnCap("p", "tiny", 100)).toBe(8000); // floor
      expect(reg.learnCap("p", "m", 200000)).toBe(90000); // never raised
      expect(reg.learnCap("p", "m", 50000)).toBe(45000); // lower wins
      expect(reg.learnCap("", "m", 1000)).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.YOY_DATA_DIR;
      else process.env.YOY_DATA_DIR = prev;
    }
  });
});
