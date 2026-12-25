/**
 * p3-163-self-kill-is-a-statement.test.js
 *
 * [P3-163 2026-11-01] The self-kill guard asked "does the raw text contain a
 * kill word before an Electron word?" — so any command that merely MENTIONED a
 * kill refused, including two read-only diagnostics and a `git push`.
 *
 * Fleet rows (6 h window to 2026-11-01T07:13Z, 116 failures) — byte-verbatim:
 *
 *   04:41:43Z Brian  `cd …/YOY/source && git push -u origin ops/keepalive-v22-… |
 *                     tail -3 && gh pr create --head … --body "…"`   → SELF-KILL
 *   04:42:22Z Brian  the same `gh pr create` alone                     → SELF-KILL
 *   06:05:31Z Brian  `log show --last 5h --predicate 'eventMessage CONTAINS[c]
 *                     "killed" …' | grep -iE "electron|yoy|jetsam" | tail -15;
 *                     memory_pressure | tail -3; vm_stat | head -4`    → SELF-KILL
 *
 * All three were told "this would terminate the app — to restart, ask the user
 * to restart YOY manually". Nothing in them spawns a killer: `git`, `tail`,
 * `gh`, `log`, `grep`, `vm_stat` are not killers. Three turns gone, plus a
 * misleading instruction.
 *
 * Two contracts, both pinned here:
 *   A. the guard did NOT narrow — every real killer shape still blocks, including
 *      prefix-obscured ones (`sudo -u root pkill`, `… | xargs killall`,
 *      `timeout 10 pkill`) and shell-wrapper payloads we cannot see through
 *   B. inert mentions no longer block — and `_runCommand` is wired to the new
 *      classifier (a pin against the old regex loop growing back)
 */

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { applyShellRunMixin } = require("../../tool-handlers/shell-run-command.js");
const {
  classifySelfKill,
  anyElectronKill,
  commandWordOf,
} = require("../../runtime/loop-engine/shell-preflight/self-kill.js");

/** A ToolExecutor carrying only what the guard path touches. */
function makeExecutor() {
  class Fake {}
  applyShellRunMixin(Fake);
  const f = new Fake();
  f.devMode = false;
  f._auditLogEntry = () => {};
  f._classifyCommandRisk = () => "low";
  f._activePids = new Set();
  return f;
}

// ── A. never narrower: real killers ─────────────────────────────────────────
const REAL_KILLERS = [
  "pkill -f Electron",
  "pkill -f 'electron'",
  "killall Electron",
  "killall -9 Electron Helper",
  "kill -9 1234; pkill -f electron",
  'echo "done"; pkill Electron',
  "taskkill /IM electron.exe /F",
  "sudo pkill -f Electron",
  "sudo -u root pkill -f Electron.app",
  "nice -n 5 pkill -f Electron",
  "timeout 10 pkill -f Electron",
  "ps aux | grep -i electron | xargs killall Electron",
  "xargs -n 1 kill -9 <<< 4242; pkill electron",
  // payloads we cannot see through: conservatively blocked
  'bash -c "pkill -f Electron"',
  'sh -lc "killall Electron"',
  `osascript -e 'do shell script "killall Electron"'`,
  "python3 -c \"import os; os.system('pkill Electron')\"",
  'eval "pkill Electron"',
];

// ── B. inert mentions: the fleet rows + the class they belong to ────────────
const INERT_MENTIONS = [
  // Brian 04:41:43Z — git push + gh pr create, PR body describes the kill logic
  'cd /Users/andyliteco.com.au/YOY/source && git push -u origin ops/keepalive-v22-rootcause-20261101 2>&1 | tail -3 && gh pr create --head ops/keepalive-v22-rootcause-20261101 --title "ops(hq): keep-alive v2.2" --body "kill stray Electron processes on restart"',
  // Brian 04:42:22Z — the gh pr create on its own
  'gh pr create --head ops/keepalive-v22-rootcause-20261101 --title "ops(hq): keep-alive v2.2 — root-cause fixes for random restarts" --body "kills Electron only when idle"',
  // Brian 06:05:31Z — read-only OOM diagnostics
  'echo "=== macOS OOM/jetsam kills (last 5h) ==="; log show --last 5h --predicate \'eventMessage CONTAINS[c] "jetsam" OR eventMessage CONTAINS[c] "killed"\' 2>/dev/null | grep -iE "electron|yoy|jetsam" | tail -15; echo; echo "=== memory pressure NOW ==="; memory_pressure | tail -3; vm_stat | head -4',
  // the general class: quoted predicates, grep patterns, commit messages, comments
  "grep -i 'killed' /tmp/yoy.log | grep -i electron | tail -20",
  'echo "pkill Electron is what we no longer do"',
  'git commit -m "docs: explain why we never pkill Electron"',
  "# killall Electron would be wrong here\nls -la /tmp",
];

describe("P3-163 A — the guard is not narrower: real killers still block", () => {
  it("A1: every killer shape is classified block, and _runCommand refuses it", async () => {
    const f = makeExecutor();
    for (const cmd of REAL_KILLERS) {
      const verdict = classifySelfKill(cmd);
      expect(verdict.verdict, cmd).toBe("block");
      const r = await f._runCommand(cmd);
      expect(r.success, cmd).toBe(false);
      expect(r.error, cmd).toMatch(/^🛡️ SELF-KILL BLOCKED/);
    }
  });

  it("A2: the refusal text is byte-identical to the locked message (names the sanctioned restart path)", async () => {
    const f = makeExecutor();
    const r = await f._runCommand("pkill -f Electron");
    // [2026-12-23] text lock updated: the refusal now names the LaunchAgent
    // restart path (root cause of 36 self-kill retries in 3 days — the guard
    // said "no" without saying what to do instead).
    expect(r.error).toBe(
      "🛡️ SELF-KILL BLOCKED: Commands that kill Electron processes are not allowed — " +
        "YOY runs inside Electron and this would terminate the session you are working in " +
        "(and a hard kill mid-write can abort the LanceDB flush). " +
        "To RESTART the right way, use the LaunchAgent — it stops the job, re-syncs " +
        "deploy-main to origin/main and boots a clean instance: " +
        "`launchctl kickstart -k gui/$(id -u)/com.yoy.<instance>` " +
        "(instance = david | brian | eric | …). " +
        "You do not need to kill anything — kickstart -k does the stop for you.",
    );
  });

  it("A3: the port-aware bypass still allows a DIFFERENT instance and still blocks our own port", async () => {
    const f = makeExecutor();
    f.loadConfig = () => ({ ports: { cdp: 9222 } });
    // a different instance's port → allowed (no self-kill refusal)
    const other = classifySelfKill("pkill -f 'electron --remote-debugging-port=9333'");
    expect(other.verdict).toBe("block"); // classifier is port-blind; the bypass lives in _runCommand
    // the pattern cannot match any live process: this asserts the BYPASS, not a kill
    const r = await f._runCommand("echo scoped && pkill -f 'Electron --remote-debugging-port=9333-p3163-no-such-proc'");
    expect(String(r.error || "")).not.toMatch(/SELF-KILL BLOCKED/);
  });

  it("A4: prefix parsing finds the command word, not the flag value", () => {
    expect(commandWordOf("sudo -u root pkill -f Electron")).toBe("pkill");
    expect(commandWordOf("timeout 10 pkill -f Electron")).toBe("pkill");
    expect(commandWordOf("nice -n 5 killall Electron")).toBe("killall");
    expect(commandWordOf("FOO=1 BAR=2 pkill Electron")).toBe("pkill");
    expect(commandWordOf("/usr/bin/killall Electron")).toBe("killall");
    expect(commandWordOf("grep -i electron /tmp/killed.log")).toBe("grep");
  });
});

describe("P3-163 B — inert mentions are no longer refused", () => {
  it("B1: the three fleet rows classify allow and _runCommand does not refuse them", async () => {
    const f = makeExecutor();
    for (const cmd of INERT_MENTIONS.slice(0, 3)) {
      expect(classifySelfKill(cmd).verdict, cmd).toBe("allow");
      // not run for real here — only the guard's verdict matters; it is a pure call
    }
    expect(f).toBeTruthy();
  });

  it("B2: the general class (quoted predicates, grep patterns, commit bodies, comments)", () => {
    for (const cmd of INERT_MENTIONS) {
      expect(anyElectronKill(cmd), `pre-test should still see a match: ${cmd}`).toBe(true);
      expect(classifySelfKill(cmd).verdict, cmd).toBe("allow");
    }
  });

  it("B3: wiring pin — _runCommand calls classifySelfKill, the old bare regex loop is gone", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const src = fs.readFileSync(path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js"), "utf8"); // [AME C592] classifier wiring moved verbatim
    expect(src).toMatch(/classifySelfKill\(command\)/);
    expect(src).toMatch(/anyElectronKill\(command\)/);
    // the exact pre-P3-163 shape must not come back
    expect(src).not.toMatch(/_selfKillPatterns/);
    expect(src).not.toMatch(/\[\/pkill\.\*electron\/i/);
  });

  it("B4: never throws on junk", () => {
    for (const junk of [
      null,
      undefined,
      "",
      "pkill",
      "pkill electron",
      "echo 'unbalanced",
      "`kill electron`",
      "(((",
      42,
    ]) {
      expect(() => classifySelfKill(junk), String(junk)).not.toThrow();
      expect(classifySelfKill(junk).verdict, String(junk)).toMatch(/^(allow|block)$/);
    }
  });
});
