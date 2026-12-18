"use strict";
/**
 * called-without-binding.test.js — permanent ratchet for the highest-frequency
 * P0 class of Oct 2026.
 *
 * THE CLASS: a bare `foo()` / `new Foo()` where `foo` is bound NOWHERE in the file.
 *   - 803aa38a  buildTopicCardsBlock()  -> every qa runtime run died on turn 1
 *   - 2bf1defa  offloadOversizeMessage() -> same class
 *   - 38e4db04  acoProcess               -> ReferenceError killed the qa route every turn
 *   - W48 (this file)  PlaybookEngine     -> Procedural Memory silently dead for a month
 *   - W48 (this file)  readConfig         -> feedback router ran on an always-{} config
 *
 * Why no existing gate caught these:
 *   - `node --check` passes: a missing binding is not a syntax error.
 *   - Unit tests pass: they never execute the offending branch.
 *   - The last two were also wrapped in `catch (_) {}` ("silent by design"),
 *     so even at runtime there was NO signal — silent death, not a crash.
 *
 * SCOPE: `src/runtime/**` only. Module-scoped CommonJS: a name is either bound in
 * the file or it is a genuine ReferenceError. The renderer is deliberately
 * EXCLUDED because it is a set of classic <script> files sharing one global scope,
 * so legitimately calling another file's function (e.g. showToast) looks identical
 * to this bug — sweeping it produces ~900 false positives. That trade is documented
 * in the audit script rather than hidden.
 *
 * Honesty guards (the 6a110d59 lesson — never let a scanner rot into a vacuous pass):
 *   - FLOOR assertions on files scanned and callees parsed.
 *   - A RED test: a synthetic unbound call MUST be reported, proving the detector
 *     can still fail.
 */

// describe/it/expect are globals (vitest.config globals: true) — vitest cannot be require()d.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(REPO_ROOT, "scripts/audit-called-without-binding.cjs");

/** Read a repo-relative source file. Single owner: every path in this test is repo-rooted. */
function readRepo(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

/** Run the audit script; returns { code, stdout } without throwing on exit 1. */
function runAudit(args) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      timeout: 120000,
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    return { code: 0, stdout };
  } catch (e) {
    return { code: e.status == null ? -1 : e.status, stdout: String(e.stdout || "") };
  }
}

function num(stdout, label) {
  const m = stdout.match(new RegExp(`${label}\\s*:\\s*(\\d+)`));
  return m ? Number(m[1]) : -1;
}

/**
 * Single owner: "src reaches `spec` only through a real require()".
 * This shape had been hand-spelled four times below, and the copies drifted:
 * two byte-identical regex literals whose unescaped `.` matched ANY character
 * (so ./memoryXplaybook-engine satisfied the pin), a toContain() with no path
 * pin at all, and a suffix-only `runtime-config-reader["']).readConfig()` clause.
 * One builder, one escape, optional trailing call clause.
 */
function requireOf(src, spec, call) {
  const esc = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`require\\(\\s*["']${esc}["']\\s*\\)${call ? `\\.${call}\\(\\)` : ""}`).test(src);
}

describe("called-without-binding guard (P0 ReferenceError class)", () => {
  it("repo satisfies the contract: src/runtime has ZERO unbound callees", () => {
    const { code, stdout } = runAudit(["src/runtime"]);

    // Anti-vacuity: prove the scan actually saw a real codebase.
    const files = num(stdout, "files scanned");
    const callees = num(stdout, "bare callees parsed");
    expect(files, "scanner must have walked the runtime tree").toBeGreaterThan(150);
    expect(callees, "scanner must have parsed real call sites").toBeGreaterThan(3000);

    // A file the scanner cannot parse is NOT audited at all, and the audit still
    // exits 0 (proven: one unparseable fixture => "parse errors: 1", "RESULT: 0
    // suspects", exit 0). Without this floor a syntax error inside src/runtime
    // silently shrinks the sweep while this gate stays green — the exact
    // vacuous-pass rot the header warns about. Asserted before `code`, so a
    // skipped file is reported as a skipped file, not as a phantom pass.
    const unparsed = num(stdout, "parse errors");
    expect(unparsed, "scanner must report a 'parse errors' count").toBeGreaterThanOrEqual(0);
    expect(unparsed, `scanner could not parse file(s), so they were not audited:\n${stdout.slice(0, 600)}`).toBe(0);

    expect(code, `unbound callee(s) found:\n${stdout}`).toBe(0);
  });

  it("detector can still FAIL (RED proof: synthetic unbound call is caught)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cwb-red-"));
    try {
      const fixture = path.join(dir, "fixture.js");
      fs.writeFileSync(
        fixture,
        [
          '"use strict";',
          'const good = require("node:path");', // legitimately bound
          "function realFn() { return good.sep; }", // declared here
          "function broken() {",
          "  try {",
          "    realFn();", // bound call site — the false-positive check needs a subject
          "    return totallyMissingHelper(1);", // <- the bug: bound nowhere
          "  } catch (_) { return null; }", // <- and swallowed, like the real ones
          "}",
          "module.exports = { realFn, broken };",
          "",
        ].join("\n"),
        "utf8",
      );

      const { code, stdout } = runAudit([dir]);
      expect(code, "audit must exit non-zero on an unbound callee").toBe(1);
      expect(stdout).toContain("totallyMissingHelper");
      // No false positives: realFn is now genuinely CALLED above, so this line can
      // actually fail — before that call site existed it only ever matched the
      // fixture's own declaration text, and could not have caught a widening detector.
      expect(stdout).not.toContain("realFn(");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the two W48 defects stay fixed (import-level assertions, not prose)", () => {
    // [AME C324] PlaybookEngine construction moved to playbook-capture.js
    // (W48 single-owner rule). Guards-follow-code (r62/r65 precedent): the
    // import-level pins live on the new module; agent.js reaches the engine
    // ONLY through the playbook-capture seam.
    const pbSrc = readRepo("src/runtime/sdk/playbook-capture.js");
    expect(requireOf(pbSrc, "./memory/playbook-engine"), "engine must arrive via require").toBe(true);
    expect(pbSrc).toContain("const { PlaybookEngine } = require");
    const agentSrc = readRepo("src/runtime/sdk/agent.js");
    expect(requireOf(agentSrc, "./playbook-capture"), "agent.js may only reach the seam").toBe(true);

    const mainSrc = readRepo("src/main.js");
    // AME C160 declared amendment: initAccountSystem extraction moved the runtime-config-reader
    // require + readConfig() call into src/ipc/account-system.js — assert the union.
    const acctSrc = readRepo("src/ipc/account-system.js");
    const unionSrc = mainSrc + "\n" + acctSrc;
    // readConfig must be reached through a real require, never a bare call.
    expect(unionSrc).not.toMatch(/(^|[^.\w])return readConfig\(\);/);
    expect(requireOf(unionSrc, "../runtime/runtime-config-reader", "readConfig")).toBe(true);
  });
});
