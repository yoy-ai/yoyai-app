/**
 * R141 — shell-exec-engine-family.js split lineage guard (AME Cycle 592, 2026-11-03)
 * 契約: tool-handlers/shell-run-command.js @ pinned ca4940e4a lines 33-566 (534 行)
 *       applyShellRunMixin 含 ToolExecutor.prototype._runCommand shell exec engine
 *       — 搬去 tool-handlers/shell-exec-engine-family.js（byte-verbatim 驗證於 split 時；
 *       2026-11-13 起 zone 以 ZONE_SHA256 內容針守護，唔再 git-show byte-freeze）。
 * 幾何: flat CJS band cut — closureDeps 照 C591 pattern 隨 band 遷移（deps block
 *       由 host L3-23 @ 同 pin 原樣複製）；host 轉純 re-export facade（6 鍵）。
 * Fixture-free (56c7bf65 標準): 血統來源 git history pinned SHA ca4940e4a (C591 head)。
 */
const { createHash } = require("crypto");
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const HOST = path.join(REPO, "tool-handlers/shell-run-command.js");
const FAM = path.join(REPO, "tool-handlers/shell-exec-engine-family.js");
const PIN = "ca4940e4a"; // C591 head — pre-split last-touch commit

// [2026-11-13 re-pin] G1 was a git-show byte-freeze vs pinned band L33-566 @ ca4940e4a.
// Debt beat legitimately changed the zone: 7 silent catch → bounded _logCatch (single
// owner), 1 silent hq-mode probe → bounded log, 6 resolved incident scar comments
// compressed, stale "534L byte-verbatim" header provenance retired. Narrowed to a
// ZONE_SHA256 content pin (r127/r149/#2058 precedent): the zone must still run between
// the same boundary markers and hash to the pinned value, so ANY undeclared byte change
// still trips. Split fidelity: verified byte-verbatim at split (2026-11-03) and at the
// 2026-11-07 relocation — provenance in git history.
// [2026-11-14 re-pin] single-owner transform: dup coercions hoisted, dead _ocPaths entry removed.
// [2026-11-16 re-pin] STALE PIN, verified not laundered: #2449 (3e0d21c66) set the pin, then
// #3166 (dafa9616b) legitimately added the T2-BA read-only inspection carve-out
// (`_isNodeCheck` / `_readOnlyInspection`) INSIDE this zone and never re-anchored it — so G1 has
// been red on origin/main since 2026-11-16, independent of this beat. Re-anchored 0a65844c ->
// 12c5c7ca after diffing 3e0d21c66..origin/main for this file: the only zone delta is that
// documented carve-out, nothing undeclared. (Same lineage as 7c12503c2, the biome re-pin.)
// [2026-11-16 re-pin #2] Caught by the beat's own pre-PR test run: the SAME commit that added the
// 12c5c7ca anchor above also changed this zone (the _logCatch always-log transform + the scar
// comment, plus one prettier line-collapse of the _isNodeCheck regex test at L177) — so it
// self-anchored to a stale value and G1 was red on its own branch. Re-anchored 12c5c7ca -> dab9a6a0
// after diffing 7f49269fd~1..7f49269fd for this file: the only zone delta is that declared
// transform, nothing undeclared. (Self-inflicted, unlike the #3166 case above: no third party.)
const ZONE_S = "function applyShellRunMixin(ToolExecutor) {";
// [2026-11-16 re-pin #3] T2-BC wave-43: added the 12-line SECURITY NOTE + scoped
// eslint-disable for security/detect-unsafe-regex on the _readOnlyInspection alternation.
// Re-anchored dab9a6a0 -> aec5b25e after proving the zone delta is +12/-0 with 0 non-comment
// added lines (difflib over the zone, not eyeballed): comment-only, zero behaviour change.
// Justification for the suppression is measured, not asserted — the alternation is a flat list
// of literals (star height 1, `\\s` vs `\\S` disjoint) and best-of-3 doubling 10k->160k across 6
// adversarial shapes stayed x2.00-x2.11 per step = O(n), where quadratic would be ~x4.
// [2026-11-16 re-pin #3] audited-fs boundary single-owners (#3181/#3185/#3189 precedent):
// 6 raw fs.* call sites in-zone -> _readSync/_existsSync/_readdirSync/_statSync/_mkdirSync/
// _writeFileSync owners (NUL-guarded, documented path classes, eslint-disable with reason
// on the same line). Behaviour identical; zone hash re-declared on top of the #3166 carve-out.
// [2026-11-18 re-pin #4] debt 0307: exec callback CC 85 -> cohesive single owners
// (_settleExecDiag/_deliverNewFiles/_spillStdout/_buildExecFailure/_buildTimeoutPayload).
// Zone delta diffed old-vs-new: the 212-line callback collapsed to 30 lines of pure
// orchestration; every extracted body moved verbatim into a module-scope helper that sits
// ABOVE the zone marker (so not covered here). Payload keys, op order and log sites unchanged;
// 6 pinned behaviour tests + 53 assertions green. Re-anchored 04ff2d5c -> 2fddafa1.
// [2026-11-18 re-pin #5] debt 2237: the "diagnostics must never break the command path"
// try/catch envelope was hand-copied at 8 sites in-zone -> one module-scope _diagSafe owner
// (ABOVE the zone marker, so not covered here). MEASURED zone delta, difflib not eyeballed:
// 414 -> 388 lines, +10/-36, and every one of the 10 added lines is a _diagSafe call site
// (diag-stdout/stderr/stdin/exit/hardstop/sigkill). No undeclared byte moved; log site keys,
// op order and the child.stdout/stderr null guards are unchanged. Re-anchored 2fddafa1 -> f8fbbc81.
// [2026-11-18 re-pin] debt 2248 (row 4.0, hit as src/tool-handlers/shell-exec-engine-family.js
// line 76): _runCommand CC 44 -> thin sequencer. The guard ladder (11 early-return guards) was
// lifted verbatim to module-scope single owners — _guardEmptyCommand / _guardBashSyntax /
// _guardDangerousCommand / _guardElectronSelfKill / _guardPidKill / _guardDiskFormat /
// _guardOpenClaw / _guardSourceWrite / _guardConfigSecurity / _guardSelfUpdate / _approvalGate —
// plus one _refuseRun owner for the refusal shape. The mixin now calls them in the SAME order and
// short-circuits identically; every refusal string, comment and the whole pre-spawn Promise body
// are byte-unchanged. Re-anchored f8fbbc81 -> e65829dc.
// Equivalence MEASURED, not asserted: a differential harness ran the pre-change origin/main blob
// and this branch's file side by side over 21 commands x 3 scenarios (devMode on/off, approval
// grant/deny) = 63/63 IDENTICAL, comparing the returned refusal object AND the audit-log entries,
// risk-classifier calls and approval-callback calls. eslint on the file: 1 warning (this CC 44) -> 0,
// with the baseline's four pre-existing no-unused-vars warnings untouched (no new warning).
// [2026-11-29 re-pin #6] Grace self-kill: `kill -TERM -68006` signalled the whole process
// group, and the exec child shares the app's group — GPU exit_code=15, main exit 143, the
// turn's work gone. _guardPidKill (in-zone, hence this re-anchor) now calls classifyGroupKill
// BEFORE the PID resolver. MEASURED zone delta: +13 lines, -0, 0 reordered — the new block,
// its refusal string and the import line only; the 7 existing guards, their order and every
// refusal string are byte-unchanged. Re-anchored e65829dc -> ceceeede.
// [2026-12-07 re-pin #7] formatting-only reformat of the WHOLE file (launch-backlog #192, option A,
// PR 1 of 2). The guard owners lifted in debt 2248 landed at column 0, so this file was not in the
// repo's own biome format, and the pre-commit hook (`biome format --write`) rewrites it end to end
// (+271/-235) the next time anyone touches it — which buried a 43-line fix in noise. This PR runs
// `npx biome format --write` on this one file and changes nothing by hand. MEASURED, not eyeballed:
// `git diff -w --numstat` is +0/-3 (three blank lines inside the zone removed); the acorn AST of
// origin/main's blob and the formatted blob is IDENTICAL (2525 nodes each — same node types,
// identifier names and literals in the same order); `biome check` exit 1 before, 0 after;
// eslint-disable directives 1 before, 1 after. No behaviour moved. Re-anchored ceceeede -> 5fe565bf.
// [2026-12-07 re-pin #8] launch-backlog #192: the user Denies `clipboard_read`, the model retries
// the same read through the shell, and the second modal only said "YOY wants to run a shell command."
// In-zone change: the `_isClipboardReadCommand` detector + its two regex constants (indented inside
// the mixin, so they ARE counted here) and, in `_approvalGate`, ONE call and a description ternary
// that names the read. MEASURED zone delta (diff of the zone text before and after, not eyeballed):
// 447 -> 486 lines, +41 / -2. Of the 41 added lines 13 are code (the detector's 8 lines, the one
// call and the 4 arms of the ternary) and 28 are comment/blank. The 2 removed lines are the old
// `description:` / `cmdRisk === "high"` pair, re-emitted as the first two arms of the new ternary.
// Risk classification, when the modal appears and Allow/Deny are untouched: pinned by
// w1207-192-clipboard-read-approval-notice.test.js. Re-anchored 5fe565bf -> 4237e66e.
// [2026-12-23 re-pin — fix/rootcause-exec-env-1223] shell-exec-engine-family.js zone changed by the
// exec-env root-cause fix (the 4 recurring failure classes blocked at the shell-exec layer).
// Declared re-pin: zone sha 4237e66e -> 6dc05bc8, computed from the branch's zone (s=254,e=756).
const ZONE_SHA256 = "6dc05bc8ae55f811995313d1b097d1b865d6f31f0e19872596c23fb415b89cc3";

describe("r141: shell-run-command exec engine split (C592)", () => {
  test("G1 lineage: mixin zone ZONE_SHA256-pinned between boundary markers", () => {
    const lines = fs.readFileSync(FAM, "utf8").split("\n");
    const s = lines.findIndex((l) => l === ZONE_S);
    expect(s).toBeGreaterThan(0);
    const me = lines.findIndex((l) => l.startsWith("module.exports"));
    expect(me).toBeGreaterThan(s);
    let e = -1;
    for (let i = me - 1; i > s; i--) {
      if (lines[i] === "}") {
        e = i;
        break;
      }
    }
    expect(e).toBeGreaterThan(s);
    const zone = lines.slice(s, e + 1).join("\n");
    const sha = createHash("sha256").update(zone).digest("hex");
    expect(sha).toBe(ZONE_SHA256);
  });

  test("G2 host zero-residue: engine band left the facade", () => {
    const host = fs.readFileSync(HOST, "utf8");
    expect(host).not.toContain("async function (command, opts");
    expect(host).not.toContain("function applyShellRunMixin(ToolExecutor) {");
    expect(host).not.toContain("_SHELL_TIMEOUT_MS");
  });

  test("G3 facade re-export parity: six keys still exported from host", () => {
    const host = require(HOST);
    for (const k of [
      "applyShellRunMixin",
      "_normalizeTimedCmd",
      "_noteShellTimeout",
      "_buildShellTimeoutMessage",
      "_clampDiag",
      "_cmdSignature",
    ]) {
      expect(typeof host[k]).toBe("function");
    }
    const fam = require(FAM);
    expect(host.applyShellRunMixin).toBe(fam.applyShellRunMixin); // pure delegation, no copy
  });

  test("G4 require-chain: family standalone + mixin wiring end-to-end", () => {
    const host = require(HOST);
    class Dummy {}
    host.applyShellRunMixin(Dummy);
    expect(typeof Dummy.prototype._runCommand).toBe("function");
    // engine must resolve its timeout helpers through the C591 family
    const famSrc = fs.readFileSync(FAM, "utf8");
    expect(famSrc).toContain('require("./shell-timeout-diag-family")');
  });

  test("G5 family header pins provenance and geometry", () => {
    const head = fs.readFileSync(FAM, "utf8").split("\n").slice(0, 10).join("\n");
    expect(head).toContain("AME C592");
    expect(head).toContain(PIN);
    expect(head).toContain("shell-run-command.js");
  });
});
