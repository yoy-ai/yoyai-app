/**
 * orphan-sweep.test.js — pins the exact boundary Boss asked for: turning YOY off must leave nothing behind, but a
 * cleanup must never kill something it does not own.
 *
 * Real leak this was written from (measured on the Mac, 2026-11-21 13:30): a parentless whisper-server still listening
 * on port 9004 after 18h38m, from an instance that no longer existed.
 *
 * [2026-12-05] Z-series: Electron zombie TREE sweep (Boss 防復發 directive). Real incident (Mini2): two Nov-30
 * Electron main trees (ports 9280/9290, ppid=1, 4.5 days) ran alongside today's live trees — CDP-dead, 16GB RAM
 * held, memory pressure 91%, mid-task turn crashes. Z-series pins: OUR-binary+fleet-port+ppid=1+age selection,
 * the Row 260 liveness handshake (alive ⇒ hard no-kill), report-only without a probe seam, and self-preservation.
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

const MOD = path.resolve(__dirname, "../../main/orphan-sweep.js");
const { selectOrphans, parseEtime, parsePsOutput, selectZombieTrees, sweepZombieTrees } = require(MOD);

const P = (pid, ppid, ageSeconds, command) => ({ pid, ppid, ageSeconds, command });

test("O1: a parentless helper older than the floor is selected (the real leak)", () => {
  const procs = [P(653, 1, 18 * 3600, "/opt/homebrew/bin/whisper-server -m model.bin --port 9004 -t 10")];
  const victims = selectOrphans(procs, { minAgeSeconds: 300 });
  assert.equal(victims.length, 1);
  assert.equal(victims[0].pid, 653);
});

test("O2: a helper with a LIVE parent is never touched", () => {
  const procs = [P(700, 12345, 9000, "node local-embedder child bge-m3")];
  assert.deepEqual(selectOrphans(procs, { minAgeSeconds: 300 }), []);
});

test("O3: a young parentless helper is given the benefit of the doubt", () => {
  const procs = [P(701, 1, 20, "kokoro-worker.py --port 9100")];
  assert.deepEqual(selectOrphans(procs, { minAgeSeconds: 300 }), []);
});

test("O4: unrelated processes are never selected, parentless or not", () => {
  const procs = [
    P(800, 1, 100000, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    P(801, 1, 100000, "/usr/sbin/cfprefsd"),
    P(802, 1, 100000, "node /Users/someone/other-app/server.js"),
  ];
  assert.deepEqual(selectOrphans(procs, { minAgeSeconds: 300 }), []);
});

test("O5: pid 1 and pid 0 are never candidates", () => {
  const procs = [P(1, 1, 99999, "whisper-server --port 9004"), P(0, 1, 99999, "whisper-server")];
  assert.deepEqual(selectOrphans(procs, { minAgeSeconds: 0 }), []);
});

test("O6: when our ports are known, the reason string names the port it was holding", () => {
  const procs = [P(653, 1, 70000, "whisper-server -m m.bin --port 9004")];
  const [v] = selectOrphans(procs, { minAgeSeconds: 300, knownPorts: [9004] });
  assert.match(v.why, /port 9004/);
});

test("O7: etime parsing handles the macOS shapes", () => {
  assert.equal(parseEtime("05:22"), 322);
  assert.equal(parseEtime("18:38:45"), 18 * 3600 + 38 * 60 + 45);
  assert.equal(parseEtime("1-02:03:04"), 86400 + 2 * 3600 + 3 * 60 + 4);
  assert.equal(parseEtime(""), 0);
});

test("O8: ps output round-trips into the shape the selector expects", () => {
  const text = [
    "  653     1 18:38:45 /opt/homebrew/bin/whisper-server -m m.bin --port 9004",
    " 1234   999    05:00 node local-embedder",
  ].join("\n");
  const rows = parsePsOutput(text);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].pid, 653);
  assert.equal(rows[0].ppid, 1);
  assert.equal(rows[0].ageSeconds, 18 * 3600 + 38 * 60 + 45);
});

// ── [2026-12-05] Z-series: Electron zombie TREE sweep (Boss 防復發 directive) ──
// The exact incident shape: ppid=1 (reparented to launchd), OUR electron binary, a fleet
// CDP port in argv, old enough to survive the relaunch race window, CDP-dead.

const TREE_PID = 721;
const TREE_CMD =
  "/Users/macmini1/YOY/source/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --remote-debugging-port=9280";
const TREE_PS_LINE = `${TREE_PID}     1 4-04:26:59 ${TREE_CMD}`;

test("Z1: a parentless Electron tree (our binary + fleet port + old enough) is a candidate", () => {
  const candidates = selectZombieTrees([P(TREE_PID, 1, 4.5 * 86400, TREE_CMD)]);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].pid, TREE_PID);
  assert.equal(candidates[0].port, 9280);
});

test("Z2: a tree with a LIVE parent is never a candidate (live generation)", () => {
  assert.deepEqual(selectZombieTrees([P(730, 95316, 4.5 * 86400, TREE_CMD)]), []);
});

test("Z3: a young parentless tree is given the benefit of the relaunch race window", () => {
  assert.deepEqual(selectZombieTrees([P(731, 1, 120, TREE_CMD)]), []);
});

test("Z4: the user's own apps are never candidates (binary path must be OURS)", () => {
  const procs = [
    P(800, 1, 100000, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    P(801, 1, 100000, "/Applications/SomeApp.app/Contents/MacOS/SomeApp --remote-debugging-port=9285"),
  ];
  assert.deepEqual(selectZombieTrees(procs), []);
});

test("Z5: a port outside the fleet range is not ours to judge", () => {
  const cmd = TREE_CMD.replace("9280", "40000");
  assert.deepEqual(selectZombieTrees([P(802, 1, 4.5 * 86400, cmd)]), []);
});

/** Patch process.kill to record signals instead of delivering them; restores on exit. */
function withKillRecorder(fn) {
  const fired = [];
  const orig = process.kill;
  process.kill = (pid, sig) => fired.push([pid, sig]);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      process.kill = orig;
    })
    .then(() => fired);
}

test("Z6: a CDP-dead tree is killed (the real Mini2 incident shape)", async () => {
  const fired = await withKillRecorder(() =>
    sweepZombieTrees({ execImpl: () => TREE_PS_LINE, logger: { warn() {} }, cdpProbe: async () => false }),
  );
  assert.deepEqual(fired, [[TREE_PID, "SIGTERM"]]);
});

test("Z7: a CDP-ALIVE tree is SPARED — Row 260 hard no-kill (A6 lesson)", async () => {
  const fired = await withKillRecorder(() =>
    sweepZombieTrees({ execImpl: () => TREE_PS_LINE, logger: { warn() {} }, cdpProbe: async () => true }),
  );
  assert.deepEqual(fired, []); // never even signalled
});

test("Z8: no liveness-probe seam ⇒ report-only, never a blind kill", async () => {
  const fired = await withKillRecorder(() => sweepZombieTrees({ execImpl: () => TREE_PS_LINE, logger: { warn() {} } }));
  assert.deepEqual(fired, []);
});

test("Z9: self-preservation — the sweeper's own pid is never signalled", async () => {
  const selfLine = `${process.pid}     1 4-04:26:59 ${TREE_CMD}`;
  const fired = await withKillRecorder(() =>
    sweepZombieTrees({ execImpl: () => selfLine, logger: { warn() {} }, cdpProbe: async () => false }),
  );
  assert.deepEqual(fired, []);
});

test("Z10: a THROWING liveness probe spares the tree (probe outage is never a kill verdict)", async () => {
  const fired = await withKillRecorder(() =>
    sweepZombieTrees({
      execImpl: () => TREE_PS_LINE,
      logger: { warn() {} },
      cdpProbe: async () => {
        throw new Error("probe down");
      },
    }),
  );
  assert.deepEqual(fired, []); // probe failure = spare, not kill — the 2026-12-05 A6 fix
});
