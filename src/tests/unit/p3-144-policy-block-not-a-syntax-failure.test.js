/**
 * p3-144-policy-block-not-a-syntax-failure.test.js
 *
 * [P3-144 2026-11-01] A refusal that fires BEFORE the shell starts must not wear
 * a shell-shape hint, and must say enough for the model to stop retrying.
 *
 * Fleet evidence (14 h window to 2026-11-01T07:00Z, 383 failure rows):
 *   Brian probed ~/.openclaw six times in 23 minutes (13:29:32Z → 13:52:53Z)
 *   through five spellings (ls, find, `~`, absolute, a grep of openclaw.json);
 *   DavidParker did it once at 17:37:42Z. THREE of those seven rows carried
 *   "💡 shell preflight: `;` multi-statement lines are unreliable in this shell
 *   wrapper" attached to a command that had never run — advice about line SHAPE
 *   for a path problem, which sends the model to re-split the line and keep the
 *   blocked path. Brian retried with the same path in a new shape, twice.
 *
 * Two contracts, both pinned here:
 *   A. the PROTECTED ZONE refusal keeps its exact width (nothing newly allowed)
 *      and now states: nothing ran / every spelling is matched / what to do next
 *   B. attachShellHints() adds NOTHING to any pre-execution refusal, while every
 *      real failure keeps the hints it always had (negative controls below)
 */

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { applyShellRunMixin } = require("../../tool-handlers/shell-run-command.js");
const { attachShellHints } = require("../../runtime/loop-engine/shell-preflight.js");
const { isPolicyBlockText, isPolicyBlockResult } = require("../../runtime/loop-engine/shell-preflight/policy-block.js");

/** A ToolExecutor carrying only what the guard path touches. */
function makeExecutor() {
  class Fake {}
  applyShellRunMixin(Fake);
  const f = new Fake();
  const audits = [];
  f.devMode = false;
  f._auditLogEntry = (kind, cmd) => audits.push({ kind, cmd });
  f._classifyCommandRisk = () => "low"; // no approval dialog in unit tests
  f._activePids = new Set();
  return { f, audits };
}

// ── the six real rows (byte-verbatim commands, minus home-dir spelling noise) ─
const FLEET_PROTECTED = [
  "ls ~/.openclaw 2>/dev/null | head -30; echo '---LOGS---'; tail -30 ~/.openclaw/logs/*.log",
  "ls -la ~/.openclaw/ 2>/dev/null | head -25",
  "find ~/.openclaw -name '*.log' 2>/dev/null | head -5; echo ---END---",
  "ls -dt /Users/andyliteco.com.au/.openclaw* 2>/dev/null | head -3; echo done",
  "grep -n 'token' /Users/andyliteco.com.au/.openclaw/openclaw.json 2>/dev/null | head -5",
  "ls /Users/andyliteco.com.au/.openclaw/workspace/projects 2>/dev/null | head -20",
];

describe("P3-144 A — the refusal says three things it can act on", () => {
  it("A1: names the boundary, states nothing ran, kills the retry-in-another-form loop", async () => {
    const { f } = makeExecutor();
    const r = await f._runCommand("ls -la ~/.openclaw/ 2>/dev/null | head -25");
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/^🛡️ PROTECTED ZONE: This path is off-limits\./); // first line unchanged
    expect(r.error).toContain("NOTHING RAN");
    expect(r.error).toMatch(/`;` chaining are irrelevant/);
    expect(r.error).toMatch(/MATCHED: `\.openclaw`/);
    expect(r.error).toMatch(/re-sending it in another form will be blocked again/);
    expect(r.error).toMatch(/ask\s+the user to paste it/);
  });

  it("A2: every real fleet spelling is still refused, and each is audited", async () => {
    const { f, audits } = makeExecutor();
    for (const cmd of FLEET_PROTECTED) {
      const r = await f._runCommand(cmd);
      expect(r.success, cmd).toBe(false);
      expect(r.error, cmd).toMatch(/^🛡️ PROTECTED ZONE/);
    }
    expect(audits.filter((a) => a.kind === "BLOCKED_OPENCLAW_ACCESS")).toHaveLength(FLEET_PROTECTED.length);
  });

  it("A3: the guard did not narrow — $HOME, quotes, globs and the gateway dir all still match", async () => {
    const { f } = makeExecutor();
    const variants = [
      "ls $HOME/.openclaw",
      'cat "$HOME/.openclaw/openclaw.json"',
      "ls /Users/x/.openclaw*",
      "ls ~/yoy/openclaw-gateway",
      "tail -5 ~/.openclaw/logs/gateway.log",
    ];
    for (const cmd of variants) {
      const r = await f._runCommand(cmd);
      expect(r.success, cmd).toBe(false);
      expect(r.error, cmd).toMatch(/^🛡️ PROTECTED ZONE/);
    }
  });

  it("A4: the guard did not widen — ordinary openclaw-adjacent commands still run", async () => {
    const { f } = makeExecutor();
    for (const cmd of ["echo p3144-ok", "ls -la /tmp"]) {
      const r = await f._runCommand(cmd);
      expect(String(r.error || ""), cmd).not.toMatch(/PROTECTED ZONE/);
    }
  });
});

describe("P3-144 B — a refusal carries no shell-shape hint", () => {
  it("B1: Brian's 13:29:32Z row — the `;` hint is gone, the result is untouched", () => {
    const res = {
      success: false,
      error:
        "🛡️ PROTECTED ZONE: This path is off-limits.\n\nNOTHING RAN — this command was refused before the shell started",
    };
    const out = attachShellHints(res, FLEET_PROTECTED[0]);
    expect(out).toBe(res); // same object: nothing appended, nothing cloned
    expect(String(out.error)).not.toMatch(/multi-statement lines are unreliable/);
    expect(String(out.error)).not.toMatch(/shell preflight/);
  });

  it("B2: the whole pre-execution family stands down (self-kill, source, config, self-update)", () => {
    const family = [
      "🛡️ SELF-KILL BLOCKED: Commands that kill Electron processes are not allowed — use a scoped target.",
      "🛡️ SOURCE PROTECTION: Commands that modify YOY's own source code are blocked.",
      "🛡️ CONFIG PROTECTION: Commands that modify security settings in config.json are blocked.",
      "🛡️ SELF-UPDATE PROTECTION: AI cannot download, install, or update its own packages or binaries.",
      'Dangerous command blocked: contains "rm -rf"',
    ];
    for (const error of family) {
      const res = { success: false, error };
      expect(attachShellHints(res, "pkill -f Electron; echo done"), error).toBe(res);
    }
  });

  it("B3: refusal arriving on the output channel is treated identically", () => {
    const res = { success: false, output: "🛡️ PROTECTED ZONE: This path is off-limits." };
    expect(attachShellHints(res, "ls ~/.openclaw; echo hi")).toBe(res);
  });

  it.skipIf(process.platform === "win32")("B4: NEGATIVE CONTROL — a real failure with `;` still gets the `;` hint", () => {
    const res = { success: false, error: "ls: /nope/xyz: No such file or directory" };
    const out = attachShellHints(res, "ls /nope/xyz; echo hi");
    expect(out).not.toBe(res);
    expect(String(out.error)).toMatch(/multi-statement lines are unreliable/);
  });

  it.skipIf(process.platform === "win32")("B5: NEGATIVE CONTROL — a real error that merely QUOTES a block message keeps its hints", () => {
    const res = {
      success: false,
      error:
        "grep: /tmp/p3144.txt: No such file or directory\n" +
        "(a previous stderr line said: 🛡️ PROTECTED ZONE: This path is off-limits.)",
    };
    const out = attachShellHints(res, "grep -n x /tmp/p3144.txt; echo hi");
    expect(String(out.error)).toMatch(/multi-statement lines are unreliable/);
  });

  it("B6: a successful result is never touched, whatever it printed", () => {
    const res = { success: true, output: "🛡️ PROTECTED ZONE appears in this text" };
    expect(attachShellHints(res, "echo x; echo y")).toBe(res);
  });
});

describe("P3-144 C — detector contract", () => {
  it("C1: recognises the executor's refusals", () => {
    expect(isPolicyBlockText("🛡️ PROTECTED ZONE: x")).toBe(true);
    expect(isPolicyBlockText("\n  🛡️ SELF-KILL BLOCKED: x")).toBe(true);
    expect(isPolicyBlockText('Dangerous command blocked: contains "rm -rf"')).toBe(true);
  });

  it("C2: refuses to guess — real errors, prose and junk are all 'not a block'", () => {
    expect(isPolicyBlockText("ls: /nope: No such file or directory")).toBe(false);
    // a block marker quoted FURTHER DOWN must not switch the hints off
    expect(isPolicyBlockText("ls: /nope: No such file or directory\n  🛡️ PROTECTED ZONE: x")).toBe(false);
    expect(isPolicyBlockText("")).toBe(false);
    expect(isPolicyBlockText(null)).toBe(false);
    expect(isPolicyBlockText(42)).toBe(false);
  });

  it("C3: only failed results qualify", () => {
    expect(isPolicyBlockResult({ success: false, error: "🛡️ PROTECTED ZONE: x" })).toBe(true);
    expect(isPolicyBlockResult({ success: true, output: "🛡️ PROTECTED ZONE: x" })).toBe(false);
    expect(isPolicyBlockResult({ success: false, error: "boom" })).toBe(false);
    expect(isPolicyBlockResult({})).toBe(false);
    expect(isPolicyBlockResult(null)).toBe(false);
  });
});
