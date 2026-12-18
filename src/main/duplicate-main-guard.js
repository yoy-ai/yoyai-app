/**
 * duplicate-main-guard.js — [P3-68 2026-10-29] one agent, one generation.
 *
 * Live incident (Mini2, 2026-10-29, Boss-reported "RAM exploded to tens of GB"):
 * auto-restart.js self-relaunch (app.relaunch + app.exit(0) after 800ms) left
 * the OLD main process alive under swap-thrash — exit(0) never completed. The
 * NEW main could not bind its --remote-debugging-port (Chromium silently
 * continues without the debug server), so BOTH generations ran side by side.
 * Every teammate push (10+ today) stacked another generation; each generation's
 * LocalEmbedder spawned its own ~1.3GB ONNX children — 35 children / ~45GB
 * / swap 22.4-of-23.5GB before the human noticed. Same failure shape as the
 * Windows ghost-listener incident (2026-10-24) but on macOS.
 *
 * GUARD: at boot, BEFORE electron finishes init, find our --remote-debugging-port
 * in process.argv. If another process already LISTENs on it, decide what that
 * holder IS before acting on it, then either preserve it or retire it.
 *
 * [Row 260 2026-11-21] A6/DUP-MAIN-GUARD-KILLS-LIVE-INSTANCE — the original
 * guard treated "port held" + "TCP accept" as sufficient proof of staleness and
 * SIGTERMed the holder. Reproduced live on Eric inst0:9300 (PID 1722, uptime
 * 2h37m, CDP healthy): a second launch with an identical build config killed the
 * HEALTHY running main, and because the successor had already failed its
 * devtools bind, the agent was left dead-but-not-restarted. Root cause: no
 * liveness handshake before the kill. Fix: probe the holder's CDP HTTP endpoint
 * (GET /json/version). 200 => ALIVE, refuse to kill, leave it serving. No answer
 * within the window => true zombie, keep P3-68 RAM-storm protection and kill it.
 * Fail-open (log + continue) so a guard bug can never brick booting.
 */
"use strict";

const { spawn } = require("child_process");
const http = require("http");
const net = require("net");

function debugPortFromArgv(argv) {
  const m = String(argv && argv.join ? argv.join(" ") : "").match(/--remote-debugging-port=(\d{4,5})/);
  return m ? Number(m[1]) : null;
}

function tryConnect(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    const done = (ok) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

/**
 * LIVENESS HANDSHAKE [Row 260]. A live Chromium/Electron main answers the
 * DevTools HTTP endpoint with 200. A process that accepts TCP but never answers
 * is a zombie generation (socket held, event loop dead) and is safe to retire.
 * @param {number} port
 * @param {number} timeoutMs budget for the probe before declaring "no answer"
 * @returns {Promise<boolean>} true = holder is alive, do not kill
 */
function cdpAlive(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/json/version", timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
  });
}

/**
 * Resolve an external tool to a spawnable path on EVERY supported platform.
 *
 * [2026-12-06] The two call sites below used to spawn hardcoded macOS paths
 * ("/usr/sbin/lsof", "/usr/bin/pkill"). On Linux/WSL lsof lives at /usr/bin/lsof,
 * so spawn() raised ENOENT, listenerPids() returned [] and
 * guardDuplicateMain() answered { guarded:false } for every port — the P3-68
 * RAM-storm protection was silently dead off macOS. Fail-open in the worst
 * direction: it only ever failed when a real duplicate existed.
 *
 * Order: PATH lookup first (what the user's machine actually exposes), then the
 * known absolute locations. A GUI-launched Electron app on macOS has a minimal
 * PATH without /usr/sbin, which is why the absolute candidates are kept.
 * Nothing found → the bare name, so spawn() surfaces the real ENOENT to the
 * caller's 'error' handler and the guard stays fail-open. Never returns null.
 *
 * @param {"lsof"|"pkill"} tool
 * @returns {string}
 */
const TOOL_CANDIDATES = {
  lsof: ["/usr/sbin/lsof", "/usr/bin/lsof", "/bin/lsof", "/sbin/lsof"],
  pkill: ["/usr/bin/pkill", "/sbin/pkill", "/usr/sbin/pkill"],
};
const _toolPathCache = new Map();

function resolveToolPath(tool, deps = {}) {
  if (_toolPathCache.has(tool)) return _toolPathCache.get(tool);
  let resolved = tool;
  try {
    // `deps` is optional and only for tests that simulate another platform's
    // filesystem layout; production never passes it.
    const pathMod = require("path");
    const fsMod = deps.fs || require("fs");
    const envPath = String((deps.env && deps.env.PATH) || process.env.PATH || "");
    const dirs = envPath.split(pathMod.delimiter).filter(Boolean);
    const onPath = dirs.find((d) => {
      const c = pathMod.join(d, tool);
      try {
        return fsMod.existsSync(c) && fsMod.statSync(c).isFile();
      } catch (_e) {
        // best-effort: unreadable PATH entry — expected, skip to next candidate
        return false;
      }
    });
    const absolute = (TOOL_CANDIDATES[tool] || []).find((c) => {
      try {
        return fsMod.existsSync(c);
      } catch (_e) {
        // best-effort: unreadable candidate — expected, skip to next candidate
        return false;
      }
    });
    resolved = (onPath && pathMod.join(onPath, tool)) || absolute || tool;
  } catch (_e) {
    // optional diagnostics only — resolution failing must never break the guard
    resolved = tool;
  }
  // Only the real (non-injected) lookup is memoised — a simulated layout must
  // not poison the cache for the next test case.
  if (!deps.fs && !deps.env) _toolPathCache.set(tool, resolved);
  return resolved;
}

/**
 * lsof -ti :PORT — pids holding the LISTEN socket (best-effort, [] on failure).
 */
function listenerPids(port) {
  return new Promise((resolve) => {
    const p = spawn(resolveToolPath("lsof"), ["-ti", `:${port}`, "-sTCP:LISTEN", "-n", "-P"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", () => resolve([]));
    p.on("close", () => {
      resolve(
        out
          .split("\n")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid),
      );
    });
  });
}

/**
 * @param {number} pid
 * @param {(msg:string)=>void} log
 */
function killTree(pid, log = () => {}) {
  try {
    process.kill(pid, "SIGTERM");
  } catch (e) {
    // best-effort: the pid is a stale generation we are trying to retire; if the
    // signal cannot be delivered, the SIGKILL escalation below is the backstop.
    // ESRCH = already gone (the common, healthy case); anything else is real.
    if (e && e.code !== "ESRCH") log(`[DupMainGuard] SIGTERM ${pid} failed: ${e.code || e.message}`);
  }
  // pkill -P kills direct children too (renderer/gpu/helpers of the stale main).
  // [P3-69 2026-10-29] spawn() fails ASYNCHRONOUSLY via 'error' (missing binary on
  // Linux/WSL, EAGAIN under swap-thrash). A bare try/catch sees none of it and an
  // unhandled 'error' event would crash main — listen instead.
  try {
    const p = spawn(resolveToolPath("pkill"), ["-P", String(pid)], { stdio: "ignore" });
    p.on("error", (e) => log(`[DupMainGuard] pkill -P ${pid} unavailable: ${e && e.message}`));
    p.unref();
  } catch (e) {
    // best-effort: pkill is an accelerator for child cleanup, not a requirement —
    // SIGTERM above already targeted the parent, and the caller logs the outcome.
    log(`[DupMainGuard] pkill -P ${pid} setup threw: ${e && e.message}`);
  }
}

/**
 * @param {string[]} argv  process.argv (or a test double)
 * @param {(msg:string)=>void} log
 * @returns {Promise<{guarded:boolean, killed:number[], liveInstance?:boolean, action?:string}>}
 */
async function guardDuplicateMain(argv = process.argv, log = () => {}) {
  const port = debugPortFromArgv(argv);
  if (!port) return { guarded: false, killed: [] };
  const busy = await tryConnect(port);
  if (!busy) return { guarded: false, killed: [] };
  const pids = await listenerPids(port);
  if (pids.length === 0) {
    // socket held but lsof blind (race) — wait briefly; fail-open either way
    await new Promise((r) => setTimeout(r, 1500));
    return { guarded: false, killed: [] };
  }

  // [Row 260 2026-11-21] LIVENESS HANDSHAKE — ask the holder what it is before
  // deciding its fate. "Port held" + "TCP accept" is NOT evidence of staleness:
  // a healthy main accepts TCP and serves CDP. Killing it destroys a working
  // instance on behalf of a successor that already failed its own devtools bind.
  if (await cdpAlive(port)) {
    log(
      `[DupMainGuard] port ${port} held by a HEALTHY live instance pids=[${pids}] — refusing to kill; existing instance preserved, this second launch should exit/focus it`,
    );
    return { guarded: false, killed: [], liveInstance: true, action: "refused" };
  }

  log(`[DupMainGuard] port ${port} held by stale generation pids=[${pids}] — killing`);
  for (const pid of pids) killTree(pid, log);
  // wait up to 5s for the LISTEN socket to clear, then SIGKILL leftovers
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (!(await tryConnect(port))) {
      log(`[DupMainGuard] port ${port} cleared after ${((i + 1) * 500) / 1000}s`);
      return { guarded: true, killed: pids };
    }
  }
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (e) {
      // best-effort: we may have lost the right to signal it, but the caller is
      // told either way (log) and the boot continues fail-open.
      if (e && e.code !== "ESRCH") log(`[DupMainGuard] SIGKILL ${pid} failed: ${e.code || e.message}`);
    }
  }
  await new Promise((r) => setTimeout(r, 800));
  log(`[DupMainGuard] SIGKILL escalation done for pids=[${pids}]`);
  return { guarded: true, killed: pids };
}

module.exports = { guardDuplicateMain, debugPortFromArgv, tryConnect, listenerPids, cdpAlive, resolveToolPath };
