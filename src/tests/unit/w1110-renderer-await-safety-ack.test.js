/**
 * W1110 — renderer await-safety: pin the ACKNOWLEDGED (caller-protected) list + PII ratchet.
 *
 * `scripts/audit-renderer-await-safety.js` is an INTRA-FUNCTION analyser: it only
 * looks for a try/catch *inside* the function that contains the `await
 * window.YOY.*`. Five findings remain on its report, and hand triage (W1110
 * heartbeat, 2026-11-10) confirmed all five are CALLER-protected, so adding a
 * local try/catch would be a redundant guard that additionally *swallows* the
 * error the caller is designed to render:
 *
 *   1-3. src/renderer/js/qa-behavioral-packs.js — the `ask()` helper used by
 *        runMemoryBehavioralPackV1 (local) and V2/V3 (single owner _qaAsk,
 *        folded from byte-identical twins by 3023bdd31). Every call site sits
 *        inside the pack's `try { … } catch (e) { showToast("Memory QA Vn
 *        error: " + e.message, "error") }`, so a rejected sendMessage surfaces
 *        to the user instead of escaping the click handler.
 *   4-5. src/renderer/js/connect-generic.js — the gws.status / notebookLM.status
 *        calls inside the two `verifyFn` registry entries. Every verifyFn is
 *        invoked at exactly one place, verifyCLITool(), which wraps it in
 *        try/catch and renders "❌ Error: …" into #cli-wizard-status (the W64
 *        pin already covers this half; asserted again here so the two halves of
 *        the acknowledged list cannot drift apart).
 *
 * This pin makes the acknowledged list EXPLICIT: a future refactor that deletes
 * a caller's catch (or moves an `await ask(...)` out of the try) fails here
 * instead of silently turning a 5-finding noise floor into a real leak.
 *
 * It also ratchets the PII scrub: Boss ordered Liteco / Pure Marble / Maze
 * Karaoke / Andy out of the standard YOY distribution, and those names had crept
 * back into shipped comments in these two production modules.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..");
const read = (rel) => readFileSync(resolve(ROOT, rel), "utf8");

const QA_PACKS = read("src/renderer/js/qa-behavioral-packs.js");
const CONNECT_GENERIC = read("src/renderer/js/connect-generic.js");
const WINDOW_MATCH = read("src/tools/window-match.js");
const AGENT_HANDOFF = read("src/runtime/ame/agent-handoff.js");

/** Slice one pack function out of qa-behavioral-packs.js. */
function packBody(name) {
  const start = QA_PACKS.indexOf(`async function ${name}(`);
  expect(start, `pack function missing: ${name}`).toBeGreaterThan(-1);
  const nextIdx = QA_PACKS.indexOf("\nasync function runMemoryBehavioralPack", start + 1);
  return QA_PACKS.slice(start, nextIdx === -1 ? QA_PACKS.length : nextIdx);
}

describe("W1110 · qa-behavioral-packs ask() — every call site stays inside the pack try/catch", () => {
  for (const name of ["runMemoryBehavioralPackV1", "runMemoryBehavioralPackV2", "runMemoryBehavioralPackV3"]) {
    it(`${name}: all await ask( ) calls are inside try { … } catch`, () => {
      const body = packBody(name);
      const tryAt = body.indexOf("try {");
      const catchAt = body.lastIndexOf("} catch");
      const firstAwait = body.indexOf("await ask(");
      const lastAwait = body.lastIndexOf("await ask(");

      expect(tryAt, `${name}: no try block`).toBeGreaterThan(-1);
      expect(catchAt, `${name}: no catch block`).toBeGreaterThan(-1);
      expect(firstAwait, `${name}: no ask() call sites`).toBeGreaterThan(-1);

      // The audited bridge call is the one inside ask(); its callers must all be
      // within the guarding region, otherwise a rejection escapes the handler.
      expect(tryAt).toBeLessThan(firstAwait);
      expect(lastAwait).toBeLessThan(catchAt);
    });

    it(`${name}: rejection is surfaced to the user, not swallowed`, () => {
      const body = packBody(name);
      const catchAt = body.lastIndexOf("} catch");
      const catchTail = body.slice(catchAt, catchAt + 200);
      expect(catchTail).toMatch(/showToast\(/);
    });
  }

  it("ask() still reaches the YOY bridge (the audited call itself is intact)", () => {
    // Re-anchored 2026-11-20 after 3023bdd31 folded the V2/V3 ask twins into
    // single owner _qaAsk: those runners' bridge call is now the .sendMessage
    // inside _qaAsk, not an inline `await window.YOY.sendMessage(`. V1 keeps
    // its local helper, so inline count is 1 (matches w67:219 pin). Same
    // re-anchor shape as the r28 G5 amendment (#4133).
    const inline = (QA_PACKS.match(/await window\.YOY\.sendMessage\(/g) || []).length;
    expect(inline).toBe(1); // V1's local helper only
    // The owner: exactly one _qaAsk, one bridge call, same settle contract.
    expect((QA_PACKS.match(/function _qaAsk\(/g) || []).length).toBe(1);
    expect(QA_PACKS).toContain("const _QA_SETTLE_MS = 700;");
    // V2/V3 deref the owner — no private copies survive.
    expect((QA_PACKS.match(/const ask = _qaAsk;/g) || []).length).toBe(2);
  });
});

describe("W1110 · connect-generic verifyFn — caller verifyCLITool keeps its try/catch", () => {
  it("verifyCLITool wraps the verifyFn invocation in try/catch", () => {
    const start = CONNECT_GENERIC.indexOf("async function verifyCLITool(");
    expect(start).toBeGreaterThan(-1);
    const body = CONNECT_GENERIC.slice(start, start + 6000);
    const tryAt = body.indexOf("try {");
    const callAt = body.indexOf("_cliWizardVerifyFn");
    const catchAt = body.indexOf("} catch");
    expect(tryAt).toBeGreaterThan(-1);
    expect(callAt).toBeGreaterThan(tryAt);
    expect(catchAt).toBeGreaterThan(callAt);
  });

  it("the two acknowledged verifyFn entries still exist", () => {
    expect(CONNECT_GENERIC).toContain("await window.YOY.gws.status()");
    expect(CONNECT_GENERIC).toContain("await window.YOY.notebookLM.status()");
  });
});

describe("W1110 · PII ratchet — scrubbed production modules stay clean", () => {
  const PII_RE = /Liteco|Pure Marble|Maze Karaoke|\bAndy\b/;

  it("window-match.js carries no customer/owner identifiers", () => {
    expect(WINDOW_MATCH).not.toMatch(PII_RE);
  });

  it("agent-handoff.js carries no customer/owner identifiers", () => {
    expect(AGENT_HANDOFF).not.toMatch(PII_RE);
  });

  it("the -1719 evidence block survives the rename (doc still explains the bug)", () => {
    expect(WINDOW_MATCH).toContain("Aurora Stone Australia · Translate & Adapt");
    expect(WINDOW_MATCH).toContain("-1719");
  });
});
