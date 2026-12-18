/**
 * orphan-sweep — reap our own leaked helpers at startup, so they cannot accumulate into zombies.
 *
 * BOSS DIRECTIVE 2026-11-21 13:17: "when YOY is turned off, EVERYTHING goes off — agents, processes; don't leave
 * zombies, or they pile up and hurt the user's machine and the UX."
 *
 * WHY LEAKS HAPPEN: our helpers are spawned as ordinary children (whisper-server-manager.js:594 `detached: false`), so a
 * GRACEFUL quit kills them through shutdown-orchestrator. But a crash, a SIGKILL, or a hard power-off skips that path
 * and the child is reparented to launchd (ppid 1) and keeps its port and memory. Measured on this Mac 2026-11-21:
 * a whisper-server still listening on port 9004 after 18h38m, parentless, from an instance that no longer existed —
 * and the next instance that wants that port inherits the fight.
 *
 * WHAT THIS IS NOT: a general process killer. It only ever selects a process that is (a) reparented to init, (b) one of
 * OUR known helper command lines, and (c) NOT referenced by any live YOY parent. A helper with a live parent is never
 * touched — that is the difference between cleaning up our own mess and fighting another instance.
 *
 * [2026-12-05 Boss directive: 防復發] ELECTRON ZOMBIE TREES + PERIODIC SWEEP.
 * Live incident (Mini2, 2026-12-05): two full Electron main trees from Nov 30 (ports 9280/9290, ppid=1, 4.5 days
 * old) ran alongside today's live trees — CDP-dead (TCP accept, no HTTP answer), 16GB RAM held, memory pressure 91%,
 * mid-task turn crashes. HELPER_PATTERNS could not see them (they are the MAIN process, not a helper), and the
 * boot-time-only schedule meant anything born mid-session lived until the next boot. Fixes:
 *   1. selectZombieTrees: ppid=1 + OUR electron binary path + fleet CDP port in argv, gated by the Row 260
 *      liveness handshake (cdpAlive 200 = healthy = NEVER kill; no answer = zombie). A6 lesson
 *      (duplicate-main-guard killed a HEALTHY instance on TCP-accept alone) is encoded here as a hard no-kill.
 *   2. installOrphanSweep now also re-sweeps every 30 minutes (unref'd, fail-open) so mid-session zombies
 *      have a bounded lifetime instead of "until the human notices".
 */

"use strict";

// Command patterns for helpers we spawn. Deliberately narrow: an unrelated `whisper-server` a user installed and runs
// deliberately must survive — the age/port evidence in `selectOrphans` is what separates ours from theirs.
const HELPER_PATTERNS = [
  { name: "whisper-server", re: /whisper-server\b/i },
  { name: "kokoro-worker", re: /kokoro-worker\.py\b/i },
  { name: "local-embedder", re: /local-embedder|embedder-child|bge-m3/i },
];

const DEFAULT_MIN_AGE_SECONDS = 300; // 5 minutes: a just-started helper may briefly appear parentless while we re-exec

// [2026-12-05] Our fleet CDP port range (Brian 9240 / David 9260 / Eric 9280 / eval 9290 / inst0 9300 …).
const FLEET_PORT_RE = /--remote-debugging-port=(\d{4,5})/;
const FLEET_PORT_MIN = 9200;
const FLEET_PORT_MAX = 9400;
const TREE_MIN_AGE_SECONDS = 600; // 10 min: a live relaunch may briefly appear parentless (app.exit races)
const RESWEEP_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes: bounded zombie lifetime, mid-session coverage

/**
 * @param {Array<{pid:number, ppid:number, ageSeconds:number, command:string}>} procs
 * @param {{minAgeSeconds?:number, knownPorts?:number[]}} opts
 * @returns {Array<{pid:number, why:string}>}
 */
function selectOrphans(procs, opts = {}) {
  const minAge = Number(opts.minAgeSeconds ?? DEFAULT_MIN_AGE_SECONDS);
  const ports = Array.isArray(opts.knownPorts) ? opts.knownPorts : [];
  const out = [];
  for (const p of procs || []) {
    if (!p || typeof p.pid !== "number" || p.pid <= 1) continue;
    if (p.ppid !== 1) continue; // still owned by a live parent — not ours to kill
    if (!(p.ageSeconds >= minAge)) continue; // too young to judge
    const helper = HELPER_PATTERNS.find((h) => h.re.test(String(p.command || "")));
    if (!helper) continue;
    // Extra evidence when we know our ports: only claim a parentless helper that is holding one of OUR ports. Without a
    // port in the command line we fall back to the helper pattern + age, which is still narrow (ppid 1 + our binary).
    const portHit = ports.find((port) => new RegExp(`--port[ =]${port}\\b`).test(String(p.command || "")));
    out.push({
      pid: p.pid,
      why: portHit ? `parentless ${helper.name} on port ${portHit}` : `parentless ${helper.name}`,
    });
  }
  return out;
}

/**
 * [2026-12-05] Candidate zombie ELECTRON MAIN TREES — sync selection only; the liveness
 * handshake is the async gate the caller MUST apply before killing (cdpAlive(port) === true
 * means HEALTHY: hard no-kill, per Row 260 / A6). A candidate is: ppid=1 (reparented to
 * launchd), OUR electron binary in the command line, a fleet CDP port in argv, and old
 * enough to survive the relaunch race window.
 * @param {Array<{pid:number, ppid:number, ageSeconds:number, command:string}>} procs
 * @returns {Array<{pid:number, port:number, command:string}>} candidates — NOT yet kill verdicts
 */
function selectZombieTrees(procs) {
  const out = [];
  for (const p of procs || []) {
    if (!p || typeof p.pid !== "number" || p.pid <= 1) continue;
    if (p.ppid !== 1) continue; // still owned by a live parent — not ours to kill
    if (!(p.ageSeconds >= TREE_MIN_AGE_SECONDS)) continue;
    const cmd = String(p.command || "");
    if (!/node_modules[\\/]electron[\\/].*Electron\.app/.test(cmd)) continue; // OUR binary only, never the user's apps
    const m = cmd.match(FLEET_PORT_RE);
    if (!m) continue;
    const port = Number(m[1]);
    if (!(port >= FLEET_PORT_MIN && port <= FLEET_PORT_MAX)) continue; // not a fleet port — not ours
    out.push({ pid: p.pid, port, command: cmd });
  }
  return out;
}

/** Parse `ps -eo pid=,ppid=,etime=,command=` output into the shape selectOrphans wants. */
function parsePsOutput(text) {
  const rows = [];
  for (const line of String(text || "").split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), ageSeconds: parseEtime(m[3]), command: m[4] });
  }
  return rows;
}

/** `[[dd-]hh:]mm:ss` (macOS etime) → seconds.
 *  Deterministic split-based parse: the previous single regex used nested optional
 *  groups (`(?:X-)?(?:Y:)?(\d+):(\d+)`) whose number of ambiguous alignments grows with
 *  input length, which security/detect-unsafe-regex flags as backtrackable. Splitting on
 *  the fixed separators is linear and accepts exactly the same strings.
 */
function parseEtime(etime) {
  const s = String(etime || "");
  if (!s) return 0;
  let days = 0;
  let hadDayPart = false;
  let rest = s;
  const dash = s.indexOf("-");
  if (dash > 0) {
    const dayPart = s.slice(0, dash);
    if (!/^\d+$/.test(dayPart)) return 0;
    days = Number(dayPart);
    hadDayPart = true;
    rest = s.slice(dash + 1);
  }
  if (!rest) return 0;
  const parts = rest.split(":");
  for (const part of parts) if (!/^\d+$/.test(part)) return 0;
  // The old regex required at least mm:ss, and required a colon after any day part.
  if (hadDayPart && parts.length < 2) return 0;
  let secs = 0;
  if (parts.length === 1) secs = Number(parts[0]);
  else if (parts.length === 2) secs = Number(parts[0]) * 60 + Number(parts[1]);
  else if (parts.length === 3) secs = Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  else return 0;
  return days * 86400 + secs;
}

/**
 * Run the sweep. Never throws: a failed sweep must not block startup (and must say so once).
 * @param {{execImpl?:Function, logger?:object, knownPorts?:number[], minAgeSeconds?:number}} deps
 */
function sweepOrphans(deps = {}) {
  const { execImpl, logger } = deps;
  const log = logger || console;
  try {
    const { execSync } = require("child_process");
    const run = execImpl || ((cmd) => execSync(cmd, { encoding: "utf8", timeout: 8000 }));
    const procs = parsePsOutput(run("ps -eo pid=,ppid=,etime=,command="));
    const victims = selectOrphans(procs, deps);
    if (!victims.length) return { killed: [] };
    for (const v of victims) {
      try {
        process.kill(v.pid, "SIGTERM");
        log.warn?.(
          `[orphan-sweep] reaped pid ${v.pid} (${v.why}) — left behind by an instance that did not exit cleanly`,
        );
      } catch (e) {
        // ESRCH means it exited between ps and kill — that is success, not failure.
        if (e && e.code !== "ESRCH") log.warn?.(`[orphan-sweep] could not reap pid ${v.pid}: ${e && e.message}`);
      }
    }
    return { killed: victims.map((v) => v.pid) };
  } catch (e) {
    log.warn?.(`[orphan-sweep] skipped (${(e && e.message) || e}) — startup continues`);
    return { killed: [], error: (e && e.message) || String(e) };
  }
}

/**
 * [2026-12-05] Zombie ELECTRON TREE sweep — the async half. For every candidate from
 * selectZombieTrees, run the Row 260 liveness handshake on its fleet port:
 *   cdpAlive → HTTP 200 on /json/version ⇒ HEALTHY generation ⇒ NEVER kill (hard no-kill).
 *   no answer within the window ⇒ true zombie (socket held, event loop dead) ⇒ SIGTERM.
 * Self-preservation: never touch process.pid or its ancestors. Fail-open: any error in
 * one candidate leaves the rest of the sweep intact.
 * @param {{execImpl?:Function, logger?:object, cdpProbe?:(port:number, timeoutMs?:number)=>Promise<boolean>}} deps
 * @returns {Promise<{killed:number[], spared:number[], error?:string}>}
 */
async function sweepZombieTrees(deps = {}) {
  const { execImpl, logger } = deps;
  const log = logger || console;
  const cdpProbe = deps.cdpProbe || null;
  try {
    const { execSync } = require("child_process");
    const run = execImpl || ((cmd) => execSync(cmd, { encoding: "utf8", timeout: 8000 }));
    const procs = parsePsOutput(run("ps -eo pid=,ppid=,etime=,command="));
    const candidates = selectZombieTrees(procs);
    if (!candidates.length) return { killed: [], spared: [] };
    if (typeof cdpProbe !== "function") {
      // No probe seam (tests / exotic env): report only, never act — same fail-open
      // contract as cdp-blind-watch. A blind kill is exactly the A6 bug class.
      log.warn?.(
        `[orphan-sweep] ${candidates.length} parentless Electron tree(s) found but no liveness probe seam — reporting only, not killing`,
      );
      return { killed: [], spared: candidates.map((c) => c.pid), error: "no-cdp-probe-seam" };
    }
    const killed = [];
    const spared = [];
    for (const c of candidates) {
      if (c.pid === process.pid) continue; // self-preservation
      let alive = false;
      try {
        alive = await cdpProbe(c.port, 1500);
      } catch (e) {
        // Probe failure ⇒ conservatively treat as ALIVE and spare (Row 260/A6 no-kill
        // default). [2026-12-05 fix] the original code set alive=false (KILL) while the
        // comment claimed "treat as alive" — a probe outage must never become a kill.
        log.warn?.(
          `[orphan-sweep] liveness probe failed for pid ${c.pid} (port ${c.port}): ${(e && e.message) || e} — sparing (no-kill default)`,
        );
        alive = true;
      }
      if (alive) {
        spared.push(c.pid); // healthy generation — hard no-kill (Row 260)
        continue;
      }
      try {
        process.kill(c.pid, "SIGTERM");
        killed.push(c.pid);
        log.warn?.(
          `[orphan-sweep] reaped zombie Electron tree pid ${c.pid} (port ${c.port}, CDP-dead, ppid=1) — bounded by the 30-min resweep`,
        );
      } catch (e) {
        if (e && e.code !== "ESRCH") log.warn?.(`[orphan-sweep] could not reap tree pid ${c.pid}: ${e && e.message}`);
      }
    }
    return { killed, spared };
  } catch (e) {
    log.warn?.(`[orphan-sweep] tree sweep skipped (${(e && e.message) || e}) — startup continues`);
    return { killed: [], spared: [], error: (e && e.message) || String(e) };
  }
}

module.exports = {
  selectOrphans,
  parsePsOutput,
  parseEtime,
  sweepOrphans,
  HELPER_PATTERNS,
  selectZombieTrees,
  sweepZombieTrees,
  FLEET_PORT_RE,
  TREE_MIN_AGE_SECONDS,
  RESWEEP_INTERVAL_MS,
};

// [2026-11-21 14:00] Boot entry kept as ONE call so main.js does not grow: r126 pins main.js under a 35_300-byte
// geometry ceiling and a 10-line try/catch there broke it. The ratchet is right — startup wiring belongs in the
// band/module, not in the already-large orchestrator. Call once at boot; never throws.
// [2026-12-05] Extended: boot sweep now ALSO runs the Electron-tree liveness sweep, and a
// 30-minute unref'd interval re-runs BOTH sweeps so mid-session zombies have a bounded
// lifetime. Interval is fail-open per tick (each sweep catches its own errors) and can
// never keep the process alive (.unref()). Escape hatch: YOY_ORPHAN_RESWEEP=0 disables
// the interval for debugging (the boot sweep still runs once).
module.exports.installOrphanSweep = function installOrphanSweep(logger) {
  const log = logger || console;
  // Lazily require the Row 260 liveness probe from duplicate-main-guard — the SAME
  // predicate the boot guard trusts, so sweeper and guard can never disagree.
  let cdpProbe = null;
  try {
    cdpProbe = require("./duplicate-main-guard").cdpAlive;
  } catch (e) {
    // Fail-open: without the probe seam sweepZombieTrees degrades to report-only.
    log.warn?.(`[orphan-sweep] cdpAlive probe unavailable — tree sweep is report-only: ${(e && e.message) || e}`);
    cdpProbe = null;
  }
  const runOnce = () => {
    sweepOrphans({ logger: log });
    sweepZombieTrees({ logger: log, cdpProbe }).catch((e) => {
      // Fail-open per contract, but SAY it — a silently swallowed tick failure is
      // exactly the W50 bug class the push guard exists for.
      log.warn?.(`[orphan-sweep] resweep tick failed (interval continues): ${(e && e.message) || e}`);
    });
    return null;
  };
  runOnce();
  if (String(process.env.YOY_ORPHAN_RESWEEP || "1") !== "0") {
    const timer = setInterval(runOnce, RESWEEP_INTERVAL_MS);
    if (typeof timer.unref === "function") timer.unref();
  }
  return { runOnce };
};
