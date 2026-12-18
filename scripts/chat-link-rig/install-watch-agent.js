'use strict';
/**
 * install-watch-agent.js — W32  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * Gives the verification rig an actual heartbeat on this Mac, and then refuses
 * to claim success from mere installation.
 *
 * THE DISTINCTION THIS FILE EXISTS FOR
 * ------------------------------------
 * "A plist exists" and "the job ran" are different claims, and the second one
 * is the only one that matters. Every prior unit in this mission was defeated
 * by a green-looking artifact that nothing executed (W11's 404 guard was dead
 * code in production; W16's watcher had no scheduler at all). So this installer
 * has a verification phase: it waits for a ledger row newer than the install
 * timestamp and FAILS LOUDLY if the job never fires. `--print-only` prints the
 * plist and asserts nothing — the honest mode for CI.
 *
 * WHY launchd AND NOT cron: crontab on this account is empty and macOS ships
 * launchd as the supported user-scheduler; StartInterval gives catch-up after
 * sleep without us writing a clock. Why not a long-lived `--watch` daemon: one
 * bounded run per tick, so a hang cannot become a permanently deaf supervisor.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LABEL = 'com.yoy.chatlink-watch';
const INTERVAL_SEC = 900; // must match liveness.DEFAULT_INTERVAL_SEC
const RUNNER = path.join(__dirname, 'watch-run.js');
const LEDGER = path.join(__dirname, 'evidence', 'watch-ledger.jsonl');
const LOG_DIR = path.join(__dirname, 'evidence', 'logs');

function arg(argv, name, fallback) {
  const flag = `--${name}=`;
  const hit = argv.find((a) => a.startsWith(flag));
  if (hit) return hit.slice(flag.length);
  const idx = argv.indexOf(`--${name}`);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) return argv[idx + 1];
  return fallback;
}

function plistPath(home = os.homedir()) {
  return path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
}

/**
 * Build the plist text. Absolute interpreter path on purpose: launchd runs with
 * a minimal PATH, and the `node: command not found` failures recorded in W30/W31
 * are exactly what a relative interpreter produces here.
 */
function buildPlist({ nodeBin, runner, ledger, logDir, intervalSec = INTERVAL_SEC }) {
  for (const [name, value] of Object.entries({ nodeBin, runner, ledger, logDir })) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) {
      throw new TypeError(`buildPlist needs an absolute ${name}, got ${JSON.stringify(value)}`);
    }
  }
  if (!Number.isFinite(intervalSec) || intervalSec < 60) {
    throw new TypeError(`intervalSec must be >= 60 (launchd throttles anyway), got ${JSON.stringify(intervalSec)}`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin}</string>
    <string>${runner}</string>
    <string>--ledger=${ledger}</string>
  </array>
  <!-- One bounded run per tick; the OS is the loop, not a node process. -->
  <key>StartInterval</key>
  <integer>${intervalSec}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>WorkingDirectory</key>
  <string>${path.dirname(runner)}</string>
  <key>StandardOutPath</key>
  <string>${path.join(logDir, 'watch.out.log')}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(logDir, 'watch.err.log')}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>ProcessType</key>
  <string>Background</string>
  <key>LowPriorityIO</key>
  <true/>
</dict>
</plist>
`;
}

/** Newest ledger timestamp (ms) or null — used to prove a run happened AFTER install. */
function newestRowMs(ledger) {
  try {
    const text = fs.readFileSync(ledger, 'utf8');
    let newest = null;
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try {
        const row = JSON.parse(t);
        if (row && typeof row.ms === 'number' && (newest === null || row.ms > newest)) newest = row.ms;
      } catch {
        /* a corrupt row must not mask a newer good one */
      }
    }
    return newest;
  } catch {
    return null;
  }
}

/**
 * Wait for evidence that the job actually ran.
 * Silence here is a FAILURE: the whole point is that an installed-but-never-fired
 * agent looks exactly like a working one until someone checks.
 */
function awaitFirstRun({ ledger, sinceMs, timeoutMs = 90000, pollMs = 2000, clock = () => Date.now(), sleep }) {
  const wait = typeof sleep === 'function' ? sleep : (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const deadline = clock() + timeoutMs;
  // An iteration cap, not decoration: the deadline above is computed from the SAME
  // injectable clock the loop tests, so a frozen clock makes `clock() < deadline` true
  // forever. That is W31's bug in mirror image (deadline on Date.now() while the loop
  // read an injected clock) and it hung the first W32 test run at 100% CPU for minutes.
  // A bounded wait must stay bounded even when the clock lies.
  const maxPolls = Math.max(1, Math.ceil(timeoutMs / Math.max(1, pollMs)) + 1);
  let polls = 0;
  while (clock() < deadline && polls < maxPolls) {
    polls += 1;
    const newest = newestRowMs(ledger);
    if (newest !== null && newest >= sinceMs) return { ran: true, newest, polls };
    if (polls >= maxPolls) break;
    wait(pollMs);
  }
  const newest = newestRowMs(ledger);
  return { ran: false, newest, polls };
}

function launchctl(args, runner = spawnSync) {
  return runner('launchctl', args, { encoding: 'utf8' });
}

function main(argv = process.argv.slice(2), deps = {}) {
  const home = deps.home || os.homedir();
  const file = plistPath(home);
  const nodeBin = arg(argv, 'node', deps.nodeBin || process.execPath);
  const ledger = arg(argv, 'ledger', LEDGER) || LEDGER;
  const intervalRaw = arg(argv, 'interval', String(INTERVAL_SEC));
  const intervalSec = Number(intervalRaw);
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  const say = (m) => process.stdout.write(`${m}\n`);

  if (argv.includes('--uninstall')) {
    launchctl(['bootout', `gui/${uid}/${LABEL}`], deps.launchctl);
    try {
      fs.unlinkSync(file);
      say(`removed ${file}`);
    } catch {
      say(`no plist at ${file}`);
    }
    return 0;
  }

  let plist;
  try {
    plist = buildPlist({ nodeBin, runner: RUNNER, ledger, logDir: LOG_DIR, intervalSec });
  } catch (err) {
    process.stderr.write(`refusing to build a broken agent: ${err.message}\n`);
    return 2;
  }

  if (argv.includes('--print-only')) {
    process.stdout.write(plist);
    return 0;
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.writeFileSync(file, plist);
  say(`wrote ${file} (every ${intervalSec}s, RunAtLoad)`);

  // Replace any previous instance so StartInterval/args take effect.
  launchctl(['bootout', `gui/${uid}/${LABEL}`], deps.launchctl);
  const boot = launchctl(['bootstrap', `gui/${uid}`, file], deps.launchctl);
  if (boot.status !== 0) {
    process.stderr.write(`launchctl bootstrap failed (${boot.status}): ${(boot.stderr || '').trim()}\n`);
    return 1;
  }
  say(`bootstrapped gui/${uid}/${LABEL}`);

  // ── the only claim that matters: it RAN ──
  const sinceMs = Date.now() - 1000;
  const res = awaitFirstRun({
    ledger,
    sinceMs,
    timeoutMs: Number(arg(argv, 'wait-ms', '90000')) || 90000,
    sleep: deps.sleep,
    clock: deps.clock,
  });
  if (!res.ran) {
    process.stderr.write(
      `ALARM: agent installed but produced NO ledger row within the wait window ` +
        `(ledger=${ledger}, newest=${res.newest || 'none'}).\n` +
        `That is exactly the dead-code state W32 exists to end — check ${path.join(LOG_DIR, 'watch.err.log')}\n`,
    );
    return 1;
  }
  say(`PROVEN RAN: ledger row at ${new Date(res.newest).toISOString()} (>= install time)`);
  say(`check health any time with: node scripts/chat-link-rig/watch-liveness.js check`);
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  LABEL,
  INTERVAL_SEC,
  RUNNER,
  LEDGER,
  LOG_DIR,
  plistPath,
  buildPlist,
  newestRowMs,
  awaitFirstRun,
  main,
};
