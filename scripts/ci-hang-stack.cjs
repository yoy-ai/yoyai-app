/* scripts/ci-hang-stack.cjs — print WHERE a hung vitest file is frozen.
 *
 * Called by scripts/ci-shard-runner.cjs the moment its sweep catches a file.
 * Pure diagnostics: it never changes how a test runs and never touches src/.
 *
 * WHAT IT DOES (for one hung test file)
 *   1. Re-runs that single file under vitest with its own short timeout.
 *   2. While it runs, walks the process tree under the vitest main process
 *      and prints OS facts for every worker: state, cpu, elapsed, children.
 *      A worker at ~100% cpu with no children is a JS busy-loop; a worker at
 *      ~0% with a child is waiting on something native.
 *   3. Sends SIGUSR1 to each worker (activates that process's own inspector)
 *      and asks it to pause. If the pause lands, every frame is resolved to its
 *      real file + line via scriptParsed, the top frame's source line is
 *      printed, and frames that point at the test file are flagged.
 *      PORT COLLISION — measured on node v24.20.0, not assumed: when :9229 is
 *      already taken, a worker sent SIGUSR1 starts NO inspector at all (nothing
 *      on stderr, nothing listening on 9229-9232) and the tool would silently
 *      print no stack. --inspect-port=<n> does not help. What does work is
 *      --inspect=0 in NODE_OPTIONS before the worker boots: every process then
 *      opens its inspector on a free ephemeral port of its own choosing and
 *      announces it on stderr ("Debugger listening on ws://127.0.0.1:<port>/").
 *      The tool parses those lines and asks every announced port, so it works
 *      whether or not :9229 is free.
 *   4. Kills the whole tree it started. Nothing is left behind.
 *
 * WHAT WAS MEASURED (vitest 4.1.5, node 24, forks pool — macOS)
 *   - The frozen code is in a WORKER process, a child of the vitest main.
 *     An inspector opened on the main process never sees it.
 *   - SIGUSR1 -> worker, then Debugger.pause, lands in a JS busy-loop and the
 *     top frame is the real test file + line.
 *   - A block inside a native call may never answer the pause. That is
 *     reported as "no JS stack"; the OS facts are still printed.
 *
 * LIMIT — READ BEFORE TRUSTING A STACK FROM CI
 *   The Linux-only freeze this exists for has NOT been reproduced on a
 *   developer machine. Treat the first real stack as a lead, not a verdict,
 *   and read it next to the OS facts.
 *
 * Usage: node scripts/ci-hang-stack.cjs <test-file> [timeoutSeconds]
 *   env CI_STACK_TIMEOUT_MS  how long to wait for a JS stack (default 6000)
 */
"use strict";

const { spawn, spawnSync } = require("child_process");
const http = require("http");
const path = require("path");

const TEST_FILE = process.argv[2];
const RUN_SECONDS = Number(process.argv[3] || 45);
const STACK_TIMEOUT_MS = Number(process.env.CI_STACK_TIMEOUT_MS || 6000);
// window for the self-measured cpu % (see cpuNow)
const CPU_SAMPLE_MS = 700;
const INSPECTOR_PORT = 9229;

function out(msg) {
  process.stdout.write(`[ci-hang-stack] ${msg}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---- process tree -------------------------------------------------------

function childPids(pid) {
  const r = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim().split("\n").filter(Boolean).map(Number) : [];
}

function psRow(pid) {
  const r = spawnSync(
    "ps",
    ["-o", "pid=,ppid=,stat=,pcpu=,etime=,time=,args=", "-p", String(pid)],
    { encoding: "utf8" }
  );
  // Guard: a ps that failed, printed nothing, or printed an unexpected shape
  // must yield null (the caller skips it), never a crash or a NaN row.
  const line = r.status === 0 ? String(r.stdout || "").trim() : "";
  if (!line) return null;
  const parts = line.split(/\s+/);
  if (parts.length < 7 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) {
    out(`WARN ps row unparsable: ${JSON.stringify(line.slice(0, 120))}`);
    return null;
  }
  const args = parts.slice(6).join(" ");
  return {
    pid: Number(parts[0]),
    ppid: Number(parts[1]),
    stat: parts[2],
    // ps "pcpu" is an AVERAGE over process lifetime on Linux but a recent
    // sample on macOS. Keep it for reference; the number used for decisions
    // is "cpuNow", measured by us (see cpuNow()). Fields: pid ppid stat pcpu etime time.
    cpu: parts[3],
    etime: parts[4],
    cpuTime: parts[5],
    args: args.slice(0, 160),
    // full command line, untruncated — the forks.js path sits well past 160 chars
    full: args,
  };
}

// Cumulative cpu seconds from a ps TIME value ("MM:SS.ss", "HH:MM:SS" or
// "D-HH:MM:SS"). Returns NaN when the shape is not recognised.
function cpuSeconds(t) {
  if (typeof t !== "string") return NaN;
  let days = 0;
  let rest = t;
  const d = /^(\d+)-(.*)$/.exec(t);
  if (d) {
    days = Number(d[1]);
    rest = d[2];
  }
  const seg = rest.split(":").map(Number);
  if (seg.length < 2 || seg.length > 3 || seg.some((x) => !Number.isFinite(x))) return NaN;
  let sec = 0;
  for (const x of seg) sec = sec * 60 + x;
  return days * 86400 + sec;
}

// Instantaneous cpu % for a pid, measured over a short interval: the change in
// cumulative cpu time divided by wall time. Independent of how each platform
// computes "pcpu", so the same number means the same thing on Linux and macOS.
async function cpuNow(pid, ms) {
  const r1 = spawnSync(
    "ps",
    ["-o", "pid=,time=", "-p", String(pid)],
    { encoding: "utf8" }
  );
  const t1 = cpuSeconds(String((r1.stdout || "").trim()).split(/\s+/).pop());
  await sleep(ms);
  const r2 = spawnSync(
    "ps",
    ["-o", "pid=,time=", "-p", String(pid)],
    { encoding: "utf8" }
  );
  const t2 = cpuSeconds(String((r2.stdout || "").trim()).split(/\s+/).pop());
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return NaN;
  return Math.round(((t2 - t1) * 1000 * 100) / ms);
}

function descendants(rootPid) {
  const found = [];
  let frontier = [rootPid];
  for (let depth = 0; depth < 6 && frontier.length; depth++) {
    const next = [];
    for (const pid of frontier) {
      for (const c of childPids(pid)) {
        if (c !== rootPid && !found.some((f) => f.pid === c)) {
          const row = psRow(c);
          if (row) found.push(row);
          next.push(c);
        }
      }
    }
    frontier = next;
  }
  return found;
}

async function printTree(rootPid) {
  const rows = descendants(rootPid);
  // one measurement window for every process, so the rows are comparable
  const snap = new Map();
  for (const r of rows) snap.set(r.pid, cpuSeconds(r.cpuTime));
  await sleep(CPU_SAMPLE_MS);
  for (const r of rows) {
    const t2 = cpuSeconds(psRow(r.pid)?.cpuTime);
    const d = t2 - snap.get(r.pid);
    r.cpuNow =
      Number.isFinite(d) ? Math.round((d * 1000 * 100) / CPU_SAMPLE_MS) : NaN;
  }
  for (const r of rows) {
    const kids = childPids(r.pid)
      .map((k) => {
        const kr = psRow(k);
        return kr ? `${k}:${path.basename(kr.args.split(" ")[0] || "?")}` : String(k);
      })
      .join(",");
    const now = Number.isFinite(r.cpuNow) ? `${r.cpuNow}%` : "n/a";
    out(
      `  proc pid=${r.pid} ppid=${r.ppid} stat=${r.stat} cpuNow=${now} (ps pcpu=${r.cpu}) etime=${r.etime} kids=[${kids}]`
    );
  }
  return rows;
}

function killTree(pid) {
  for (const c of childPids(pid)) killTree(c);
  try {
    process.kill(pid, "SIGKILL");
  } catch (e) {
    if (e.code !== "ESRCH") out(`WARN kill ${pid}: ${e.code}`);
  }
}

// ---- inspector ----------------------------------------------------------

// Worker stderr, kept in one string so the real inspector port can be parsed
// out of the "Debugger listening on ws://127.0.0.1:<port>/" line.
let workerStderr = "";

function inspectorTargets(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port, path: "/json/list" },
      (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(d));
          } catch (e) {
            out(`WARN inspector list unreadable: ${e.message}`);
            resolve([]);
          }
        });
      }
    );
    req.on("error", () => resolve([]));
    req.setTimeout(3000, () => {
      req.destroy(new Error("timeout"));
      resolve([]);
    });
  });
}

async function dumpStack(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const opened = await Promise.race([
    new Promise((resolve) => {
      ws.addEventListener("open", () => resolve(true));
      ws.addEventListener("error", () => resolve(false));
    }),
    sleep(STACK_TIMEOUT_MS).then(() => false),
  ]);
  if (!opened) {
    ws.close();
    return { ok: false, why: "socket did not open" };
  }

  const scripts = new Map();
  const pending = new Map();
  let nextId = 0;
  let onPaused = null;
  ws.addEventListener("message", (ev) => {
    let m;
    try {
      m = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
    } catch (e) {
      return;
    }
    if (m.method === "Debugger.scriptParsed" && m.params.url) {
      scripts.set(m.params.scriptId, m.params.url);
    }
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
    if (m.method === "Debugger.paused" && onPaused) {
      const f = onPaused;
      onPaused = null;
      f(m.params);
    }
  });

  const send = (method, params) =>
    Promise.race([
      new Promise((resolve) => {
        const id = ++nextId;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params: params || {} }));
      }),
      sleep(STACK_TIMEOUT_MS).then(() => null),
    ]);

  const enabled = await send("Debugger.enable");
  if (!enabled) {
    ws.close();
    return { ok: false, why: "Debugger.enable unanswered (blocked outside JS)" };
  }
  send("Debugger.pause"); // its reply may only arrive after the pause
  const p = await Promise.race([
    new Promise((resolve) => (onPaused = resolve)),
    sleep(STACK_TIMEOUT_MS).then(() => null),
  ]);
  if (!p) {
    ws.close();
    return { ok: false, why: "pause did not land" };
  }

  const frames = [];
  for (const f of p.callFrames) {
    const url = scripts.get(f.location.scriptId) || "";
    frames.push({
      fn: f.functionName || "(anonymous)",
      url,
      line: f.location.lineNumber + 1,
      col: f.location.columnNumber + 1,
      scriptId: f.location.scriptId,
    });
  }
  let topSource = "";
  if (frames.length) {
    const src = await send("Debugger.getScriptSource", { scriptId: frames[0].scriptId });
    if (src && src.result && src.result.scriptSource) {
      topSource = (src.result.scriptSource.split("\n")[frames[0].line - 1] || "").trim();
    }
  }
  ws.close();
  return { ok: true, frames, topSource };
}

// Real inspector port(s) from the worker's stderr. Node prints
// "Debugger listening on ws://127.0.0.1:9230/<uuid>" when SIGUSR1 activates
// the inspector. Order: announced ports first, then the default as fallback.
function parseInspectorPorts(stderrText, fallback) {
  const found = [];
  const re = /Debugger listening on ws:\/\/127\.0\.0\.1:(\d+)\//g;
  let m;
  while ((m = re.exec(stderrText)) !== null) {
    const p = Number(m[1]);
    if (p && !found.includes(p)) found.push(p);
  }
  if (!found.includes(fallback)) found.push(fallback);
  return found;
}

// ---- main ---------------------------------------------------------------

(async () => {
  if (!TEST_FILE) {
    out("usage: node scripts/ci-hang-stack.cjs <test-file> [timeoutSeconds]");
    process.exit(2);
  }
  out(`target: ${TEST_FILE}`);

  const child = spawn("npx", ["vitest", "run", TEST_FILE, "--reporter=dot"], {
    // stdout ignored, stderr KEPT: the inspector ports are only announced there
    stdio: ["ignore", "ignore", "pipe"],
    // --inspect=0: each process opens its inspector on a FREE port it picks
    // itself, instead of all fighting over :9229 (where the loser gets none).
    // Inspector activation is still by SIGUSR1 below; this only chooses the port.
    env: Object.assign({}, process.env, { NODE_OPTIONS: (process.env.NODE_OPTIONS || "") + " --inspect=0" }),
  });
  child.stderr.on("data", (c) => {
    workerStderr += c;
    if (workerStderr.length > 400000) workerStderr = workerStderr.slice(-200000);
  });
  const killer = setTimeout(() => killTree(child.pid), RUN_SECONDS * 1000);
  const exited = new Promise((resolve) => child.on("exit", resolve));

  // let vitest boot, collect, import and reach the test body
  await sleep(Math.min(RUN_SECONDS - 10, 12) * 1000);
  if (child.exitCode !== null) {
    clearTimeout(killer);
    out("file finished before the stack was requested — nothing is frozen now");
    process.exit(0);
  }

  out(`process tree under vitest main pid=${child.pid}:`);
  const rows = await printTree(child.pid);
  const workers = rows.filter((r) => /workers[/\\]forks\.js/.test(r.full));
  out(`workers found: ${workers.length}`);

  for (const w of workers) {
    try {
      process.kill(w.pid, "SIGUSR1");
      out(`SIGUSR1 -> worker pid=${w.pid}`);
    } catch (e) {
      out(`WARN SIGUSR1 -> ${w.pid}: ${e.code}`);
    }
  }
  await sleep(1500);

  // The inspector may NOT be on INSPECTOR_PORT: when that port is taken the
  // worker's inspector lands on the next free one. Parse the real port from
  // the worker's own announcement instead of assuming.
  const ports = parseInspectorPorts(workerStderr, INSPECTOR_PORT);
  let targets = [];
  const seen = new Set();
  for (const p of ports) {
    const found = await inspectorTargets(p);
    for (const t of found) {
      if (!seen.has(t.webSocketDebuggerUrl)) {
        seen.add(t.webSocketDebuggerUrl);
        targets.push(t);
      }
    }
    // ask every announced port: the vitest main process and the npx wrapper
    // have inspectors too, and they are not the frozen worker
  }
  out(
    `inspector ports tried: [${ports.join(", ")}] -> ${targets.length} target(s)`
  );
  let printed = 0;
  for (const t of targets) {
    const r = await dumpStack(t.webSocketDebuggerUrl);
    if (!r.ok) {
      out(`no JS stack (${t.title || "unknown"}): ${r.why}`);
      continue;
    }
    const testUrl = "file://" + path.resolve(TEST_FILE);
    const inTest = r.frames.filter((f) => f.url === testUrl).length;
    out(`JS stack — frames=${r.frames.length} in_test_file=${inTest}`);
    if (r.topSource) out(`  frozen line: ${r.topSource.slice(0, 160)}`);
    for (const f of r.frames.slice(0, 12)) {
      out(`  ${inTest && f.url === testUrl ? ">" : " "} ${f.fn} @ ${f.url}:${f.line}:${f.col}`);
    }
    if (r.frames.length > 12) out(`  … ${r.frames.length - 12} more frames`);
    printed++;
  }
  if (printed === 0) {
    out("=== no JS stack could be taken — read the process tree above instead ===");
  }

  clearTimeout(killer);
  killTree(child.pid);
  await Promise.race([exited, sleep(3000)]);
  out("done");
  process.exit(0);
})().catch((e) => {
  out(`FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
});
