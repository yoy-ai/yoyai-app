#!/usr/bin/env node
/**
 * YOY Embedder Backfill Supervisor — CROSS-PLATFORM (macOS + Windows).
 * ─────────────────────────────────────────────────────────────────────────────
 * Boss directive 2026-11-06: the embedder path must be bulletproof on BOTH
 * platforms. The old supervisor was a bash script that:
 *
 *   1. Spawned a fresh worker every 120 rows via `timeout 420` → BGE-M3 model
 *      re-loaded each round (measured 2.6 → 4.0 GB RSS, 491% CPU, 16 GB Mac).
 *   2. Ran `pkill -9 -f dci-conversation-backfill`, which NEVER matched the
 *      BGE-M3 child cmd string (`local-embedder-child.js`) → ~4 GB orphans
 *      (Aug 17 incident pattern recurrence).
 *   3. Had no RAM awareness — could push the machine into swap.
 *
 * This supervisor replaces it with NO bash, NO `timeout`, NO `pkill`:
 *
 *   • ONE worker handles `--limit 600` rows → one model load per ~5 rounds
 *     instead of one per 120 rows.
 *   • Tree-kill is process-handle based (child.kill + platform tree kill),
 *     so the embedder child can never be orphaned.
 *   • RAM gate before every round via src/memory/embedder-hygiene.js.
 *   • Exactly the same file/API on win32 and darwin.
 *
 * Usage:
 *   node scripts/embedder-backfill-supervisor.js \
 *     --script "/path/to/dci-conversation-backfill.cjs" \
 *     [--count-script "/path/to/count-rows.cjs"] \
 *     [--rounds 20] [--limit 600] [--target 2720] [--ram-floor-mb 400]
 *
 * Exit codes: 0 = target reached / no-progress stop / rounds exhausted (normal),
 *             1 = fatal (bad args, script missing).
 */

"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

// ── Args ────────────────────────────────────────────────────────────────────
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const BACKFILL_SCRIPT = arg("script", "");
const COUNT_SCRIPT = arg("count-script", "");
const ROUNDS = parseInt(arg("rounds", "20"), 10);
const LIMIT = parseInt(arg("limit", "600"), 10);
const TARGET = parseInt(arg("target", "2720"), 10);
const RAM_FLOOR_MB = parseInt(arg("ram-floor-mb", "128"), 10); // advisory only — macOS freemem runs low by design
const IS_WIN = process.platform === "win32";

if (!BACKFILL_SCRIPT || !fs.existsSync(BACKFILL_SCRIPT)) {
  console.error(`FATAL: --script not found: ${BACKFILL_SCRIPT || "(missing)"}`);
  process.exit(1);
}

// ── Hygiene (RAM gate) — reuse the production module, never re-implement ────
let hygiene = null;
try {
  hygiene = require(path.join(__dirname, "..", "src", "memory", "embedder-hygiene.js"));
} catch (e) {
  console.warn(`[supervisor] hygiene module unavailable (${e.message}) — RAM gate off`);
}

const stamp = () => new Date().toTimeString().slice(0, 8);
const log = (msg) => console.log(`[${stamp()}] ${msg}`);

// ── Cross-platform tree kill (fix 2: never orphan the embedder child) ───────
function killTree(child) {
  if (!child || child.killed) return;
  const pid = child.pid;
  try {
    if (IS_WIN) {
      // Windows: /T kills the whole tree, /F forces it
      spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      // POSIX: negative pid signals the process group (spawned detached below)
      try { process.kill(-pid, "SIGKILL"); } catch (_) { try { child.kill("SIGKILL"); } catch (_) {} }
    }
  } catch (_) { /* already gone */ }
}

// ── One worker round: exactly ONE model load ────────────────────────────────
function runWorker() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BACKFILL_SCRIPT, "--apply", "--limit", String(LIMIT)], {
      cwd: path.dirname(BACKFILL_SCRIPT),
      stdio: ["ignore", "inherit", "inherit"],
      detached: !IS_WIN, // POSIX: own process group so killTree reaches the child
      windowsHide: true,
    });
    child.on("exit", (code, signal) => {
      log(`worker exited code=${code} signal=${signal || "-"}`);
      killTree(child); // belt & braces: sweep any surviving embedder child
      resolve(code);
    });
    child.on("error", (err) => {
      console.error(`[supervisor] worker spawn error: ${err.message}`);
      resolve(-1);
    });
  });
}

// ── Row count probe (optional) ──────────────────────────────────────────────
function countRows() {
  return new Promise((resolve) => {
    if (!COUNT_SCRIPT || !fs.existsSync(COUNT_SCRIPT)) return resolve(null);
    const p = spawn(process.execPath, [COUNT_SCRIPT], { cwd: path.dirname(COUNT_SCRIPT), windowsHide: true });
    let out = "";
    p.stdout.on("data", (d) => (out += d.toString()));
    p.on("exit", () => {
      const n = parseInt(out.trim(), 10);
      resolve(Number.isFinite(n) ? n : null);
    });
    p.on("error", () => resolve(null));
  });
}

// ── Main loop ───────────────────────────────────────────────────────────────
(async () => {
  log(`supervisor start · platform=${process.platform} · rounds=${ROUNDS} · limit=${LIMIT} · target=${TARGET}`);
  let prev = null;
  let same = 0;

  for (let i = 1; i <= ROUNDS; i++) {
    const rows = await countRows();
    if (rows === null) {
      log(`round=${i} COUNT_UNAVAILABLE — continuing`);
    } else {
      log(`round=${i} rows=${rows}`);
      if (rows >= TARGET) { log(`TARGET ${TARGET} REACHED (rows=${rows})`); break; }
      if (rows === prev) same++; else same = 0;
      if (same >= 4) { log(`NO PROGRESS 4 rounds at ${rows} — stop`); break; }
      prev = rows;
    }

    // RAM gate — advisory, never a hard block.
    // macOS `os.freemem()` routinely reports 100-500MB (file cache), so a hard
    // floor would wedge the loop forever. Policy: warn, wait 60s once, then
    // proceed loudly. The embedder-hygiene lobby still enforces the hard guard
    // for the actual BGE-M3 spawn.
    if (hygiene && typeof hygiene.freeMemoryMB === "function") {
      let free = hygiene.freeMemoryMB();
      if (free < RAM_FLOOR_MB) {
        log(`round=${i} RAM_GATE free=${free}MB < ${RAM_FLOOR_MB}MB — waiting 60s`);
        await new Promise((r) => setTimeout(r, 60000));
        free = hygiene.freeMemoryMB();
        if (free < RAM_FLOOR_MB) {
          log(`round=${i} RAM still low (free=${free}MB) — proceeding anyway (advisory gate)`);
        }
      }
      if (free >= RAM_FLOOR_MB) log(`round=${i} RAM ok (free=${free}MB) — starting worker`);
    }

    await runWorker();
    await new Promise((r) => setTimeout(r, 2000));
  }

  const finalRows = await countRows();
  log(`SUPERVISOR DONE final=${finalRows === null ? "unknown" : finalRows}`);
  process.exit(0);
})().catch((e) => {
  console.error(`[supervisor] FATAL: ${e && e.message}`);
  process.exit(1);
});
