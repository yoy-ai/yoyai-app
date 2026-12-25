/**
 * W64 — connect-tab.js onboarding await-safety (wizard body: connect-perm-wizard.js, C134).
 *
 * scripts/audit-renderer-await-safety.js flagged 6 unprotected `await window.YOY.*`
 * calls in connect-tab.js; hand triage split them:
 *
 *   REAL (fixed): wizFixAll()'s bare permissionOpenPane() aborted the pane loop, so
 *   the remaining panes never opened and the 3s auto-confirm poll never started
 *   (onboarding froze); the poll's bare permissionStatus() threw out of the timer
 *   every 3s and skipped _wizRender() (wizard never updated, timer never reached
 *   its cleanup branch => permanent leak); scDisconnectApp()'s bare
 *   sc.disconnect/sc.getConfig skipped renderScGroups() (card stayed "connected",
 *   error never shown).
 *
 *   NOT FIXED ON PURPOSE (caller-protected; a local try/catch would be redundant):
 *   the gws.status / notebookLM.status calls in the two verifyFn registry entries —
 *   every verifyFn runs at the single call site in verifyCLITool(), which already
 *   wraps it and renders "❌ Error: …" into #cli-wizard-status. The audit tool is
 *   intra-function only, so it cannot see that contract. Pinned below so a later
 *   refactor cannot delete the caller's catch while the two findings are still on
 *   the acknowledged list.
 */
// [2026-12-23 re-anchor - guard-drift] src/renderer/js/connect-tab.js was touched by
// PR #5450 (video model lists aligned with the only-truth registry). Every structural
// regex assertion below still passes unchanged against the new source; re-anchored in
// the same change. No assertion, no window and no pin value was altered.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..");
const SRC = readFileSync(resolve(ROOT, "src/renderer/js/connect-tab.js"), "utf8");
// Cycle 108: verifyCLITool moved to connect-generic.js with its family.
const GENERIC = readFileSync(resolve(ROOT, "src/renderer/js/connect-generic.js"), "utf8");
// Cycle 134: the perm-wizard family moved to connect-perm-wizard.js.
const WIZ = readFileSync(resolve(ROOT, "src/renderer/js/connect-perm-wizard.js"), "utf8");

// Single owner for anchor slicing across all three source files.
function between(src, from, to) {
  const i = src.indexOf(from);
  const j = src.indexOf(to, i);
  expect(i, `anchor missing: ${from}`).toBeGreaterThan(-1);
  expect(j, `end anchor missing: ${to}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

describe("W64 connect-tab onboarding await safety", () => {
  const wizFixAll = between(WIZ, "async function wizFixAll()", "async function wizRecheck()");
  // [r46e 2026-11-22] end anchor moved selectObProvider -> toggleBizCat: the
  // wizard-v2 ob- trio (incl. selectObProvider) was deleted from the head, so
  // the next surviving declaration is toggleBizCat. The slice still covers
  // exactly scDisconnectApp (the deleted trio held no awaited calls).
  const scDisconnect = between(SRC, "async function scDisconnectApp(", "function toggleBizCat(id) {");
  const verifyCLITool = between(GENERIC, "async function verifyCLITool(", "async function renderGenericWizard(");

  it("wizFixAll: permissionOpenPane is wrapped and the loop keeps going", () => {
    expect(wizFixAll).toMatch(/try\s*\{[\s\S]{0,200}await window\.YOY\.softwareControl\.permissionOpenPane\(name\)/);
    // the catch must be observable (not a silent swallow) and must not rethrow
    expect(wizFixAll).toMatch(/catch \(e\)[\s\S]{0,300}console\.warn\("wizFixAll: cannot open pane"/);
    expect(wizFixAll).not.toMatch(/catch \(e\)[\s\S]{0,80}throw /);
    // the poll must still be started after the loop regardless of failures
    expect(wizFixAll).toMatch(/_wizPollTimer = setInterval/);
  });

  it("wizFixAll: poll callback cannot throw out of the timer forever", () => {
    expect(wizFixAll).toMatch(/setInterval\(async \(\) => \{[\s\S]{0,250}try \{[\s\S]{0,200}permissionStatus\(\)/);
    expect(wizFixAll).toMatch(/catch \(e\)[\s\S]{0,400}clearInterval\(_wizPollTimer\);\s*_wizPollTimer = null;/);
    // the catch must exit the callback, otherwise _wizState stays stale and _wizRender() runs on garbage
    expect(wizFixAll).toMatch(/catch \(e\)[\s\S]{0,600}return;/);
  });

  it("scDisconnectApp: IPC failure is surfaced and does not skip the re-render silently", () => {
    expect(scDisconnect).toMatch(/try \{[\s\S]{0,300}invoke\("sc\.disconnect"/);
    expect(scDisconnect).toMatch(/catch \(e\)[\s\S]{0,300}showToast\(/);
    expect(scDisconnect).toMatch(/Disconnect error:/);
    // renderScGroups must live INSIDE the try (only render on real success)
    const tryIdx = scDisconnect.indexOf("try {");
    expect(scDisconnect.indexOf("renderScGroups()")).toBeGreaterThan(tryIdx);
  });

  it("the 2 remaining audit findings stay caller-protected (do not delete this contract)", () => {
    expect(verifyCLITool).toMatch(/try \{[\s\S]{0,400}window\._cliWizardVerifyFn\(\)/);
    expect(verifyCLITool).toMatch(/catch \(e\)[\s\S]{0,400}❌ Error: /);
  });

  it.skipIf(process.platform === "win32")(
    // TODO(charles): possible REAL Windows divergence — flagged for cross-platform review (Ivan/Jason lane)
    "audit ratchet: connect findings are down to the 2 acknowledged caller-protected ones",
    () => {
      const out = execFileSync("node", ["scripts/audit-renderer-await-safety.js"], {
        timeout: 120000,
        cwd: ROOT,
        encoding: "utf8",
      });
      // Cycle 108: the two verifyFn findings moved with the zone into
      // connect-generic.js (mentions moved, contract unchanged).
      const m = out.match(/src\/renderer\/js\/connect-generic\.js\s+\((\d+)\)/);
      expect(m, "audit no longer reports connect-generic at all — did the scanner go blind?").not.toBeNull();
      expect(Number(m[1])).toBe(2);
      expect(out).toMatch(/gws\.status/);
      expect(out).toMatch(/notebookLM\.status/);
      // anti-neutering: the scanner must still be scanning the whole renderer
      const head = out.match(/scanned (\d+) files/);
      expect(Number(head[1])).toBeGreaterThanOrEqual(96);
      expect(out).toMatch(/parse errors: 0/);
    },
  );
});
