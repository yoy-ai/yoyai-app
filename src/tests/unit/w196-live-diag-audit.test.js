/**
 * w196-live-diag-audit.test.js — W196  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * THE DEFECT THIS FILE LOCKS DOWN
 * -------------------------------
 * W181 built `conn-diag-gate.js` so the phone's error card could prove it still
 * TELLS THE TRUTH about a failed connection. W182 wired it into `deploy.js`
 * before upload. Between them the pipeline looks honest — and it is, about the
 * REPO artifact:
 *
 *   conn-diag-gate.js --target=deploy/chat-web/chat.js  -> PASS 11 / FAIL 0 (exit 0)
 *
 * But measured 2026-10-27T03:1xZ against the artifact the phone actually
 * downloads:
 *
 *   conn-diag-gate.js --target=<live chat.js 235,104 B> -> PASS 2 / FAIL 8 (exit 1)
 *
 * The live bundle contains ZERO occurrences of `_DIAG_EXPECTED_ROWS`,
 * `_connAdvice`, `_noteConnectSuccess` and `diagnostics incomplete`. So the
 * entire W178–W181 diagnostic card has NEVER reached the phone — which is why
 * Boss reports "QR scan → no follow-up, connect fails with no useful message".
 *
 * Meanwhile deploy-gate.js C4 ("phone-side fix markers are LIVE") is GREEN,
 * because its only two needles ('[FIX R5-E2E', 'yoyControl') both exist in the
 * September build. That is the exact W177–W180 family bug: a check that stops
 * counting while the screen stays green — one layer up, where nobody looked.
 *
 * `live-diag-audit.js` closes it by running the SAME gate against the SHIPPED
 * bytes. This file locks the classification, because the dangerous failure mode
 * is not "the audit is red" — it is "the audit quietly says PASS".
 */

// NOTE: vitest.config.js sets `globals: true`, so describe/it/expect are global.
// Do NOT require('vitest') here — vitest/index.cjs throws
// "Vitest cannot be imported in a CommonJS module using require()".
// (Measured 2026-10-27: the first cut of this file did exactly that and the
// whole file failed to collect — locked in by convention, not by a test.)
const assert = require("node:assert");

const { summarise, SILENCE_PRIMITIVES } = require("../../../scripts/chat-link-rig/live-diag-audit.js");

// ── helpers ─────────────────────────────────────────────────────────────────
function passReport() {
  return { verdict: "PASS", exit: 0, tally: { PASS: 11, FAIL: 0 }, checks: [{ status: "PASS" }] };
}
function regressionReport() {
  return {
    verdict: "REGRESSION",
    exit: 1,
    tally: { PASS: 2, FAIL: 1 },
    checks: [{ status: "PASS" }, { status: "FAIL" }],
  };
}

describe("W196 live-diag-audit — verdict mapping", () => {
  // T1 — the only case that may ever be reported as healthy
  it("T1: gate PASS -> EXPLAINABLE / exit 0", () => {
    const r = summarise(passReport(), { origin: "https://chat.yoyai.io" });
    assert.strictEqual(r.verdict, "EXPLAINABLE");
    assert.strictEqual(r.exit, 0);
  });

  // T2 — the state the live site is actually in
  it("T2: gate REGRESSION -> SILENT / exit 1 (never softened)", () => {
    const r = summarise(regressionReport(), {});
    assert.strictEqual(r.verdict, "SILENT");
    assert.strictEqual(r.exit, 1);
  });

  // T3 — an unreadable report must never be laundered into a PASS
  it("T3: null report -> UNAVAILABLE / exit 2 (not PASS)", () => {
    const r = summarise(null, {});
    assert.strictEqual(r.verdict, "UNAVAILABLE");
    assert.strictEqual(r.exit, 2);
    assert.match(r.reason, /CONTRACT_VIOLATION/);
  });

  // T4 — same rule for a non-object payload
  it("T4: string payload -> UNAVAILABLE / exit 2", () => {
    const r = summarise("PASS", {});
    assert.strictEqual(r.verdict, "UNAVAILABLE");
    assert.strictEqual(r.exit, 2);
  });

  // T5 — a report with no verdict string cannot be trusted
  it("T5: missing verdict field -> UNAVAILABLE / exit 2", () => {
    const r = summarise({ exit: 0, tally: { PASS: 11, FAIL: 0 } }, {});
    assert.strictEqual(r.verdict, "UNAVAILABLE");
    assert.strictEqual(r.exit, 2);
  });

  // T6 — an unknown verdict is a contract break, not a rounded PASS
  it('T6: unknown verdict "MAYBE" -> UNAVAILABLE / exit 2', () => {
    const r = summarise({ verdict: "MAYBE", exit: 0 }, {});
    assert.strictEqual(r.verdict, "UNAVAILABLE");
    assert.strictEqual(r.exit, 2);
    assert.match(r.reason, /unknown verdict/);
  });

  // T7 — THE W180 BUG, one level up: a gate that declares FAIL=0 while checks
  //      are literally FAILing must not be believed. This is the whole reason
  //      the audit exists, so it must be mechanically impossible to ignore.
  it("T7: declared tally contradicts recounted checks -> UNAVAILABLE / exit 2", () => {
    const r = summarise({ verdict: "PASS", exit: 0, tally: { PASS: 11, FAIL: 0 }, checks: [{ status: "FAIL" }] }, {});
    assert.strictEqual(r.verdict, "UNAVAILABLE");
    assert.strictEqual(r.exit, 2);
    assert.match(r.reason, /INCONSISTENT_TALLY/);
  });

  // T8 — and it must not fire when the tally genuinely agrees
  it("T8: consistent tally is accepted (no false alarm)", () => {
    const r = summarise(regressionReport(), {});
    assert.strictEqual(r.verdict, "SILENT");
  });

  // T9 — no tally / no checks array: shape is incomplete but a verdict exists.
  //      We do NOT invent a contradiction we cannot measure.
  it("T9: absent tally+checks does not fabricate a violation", () => {
    const r = summarise({ verdict: "PASS", exit: 0 }, {});
    assert.strictEqual(r.verdict, "EXPLAINABLE");
  });

  // T10 — provenance must survive into the report so a green claim names bytes
  it("T10: bytes/sha256/target are carried through", () => {
    const r = summarise(passReport(), {
      origin: "https://chat.yoyai.io",
      target: "/tmp/x.js",
      bytes: 235104,
      sha256: "abc123",
    });
    assert.strictEqual(r.bytes, 235104);
    assert.strictEqual(r.sha256, "abc123");
    assert.strictEqual(r.target, "/tmp/x.js");
    assert.strictEqual(r.origin, "https://chat.yoyai.io");
  });

  // T11 — source verdict/exit are preserved for cross-checking against the gate
  it("T11: sourceVerdict/sourceExit are recorded verbatim", () => {
    const r = summarise(regressionReport(), {});
    assert.strictEqual(r.sourceVerdict, "REGRESSION");
    assert.strictEqual(r.sourceExit, 1);
  });

  // T12 — unknown shapes default to exit 2, never 0
  it("T12: default exit is 2 before any decision", () => {
    const r = summarise({}, {});
    assert.strictEqual(r.exit, 2);
  });
});

describe("W196 live-diag-audit — the silence primitives", () => {
  // T13 — the four primitives the live bundle is missing must stay in the list,
  //       otherwise the human report silently stops naming the gap.
  it("T13: SILENCE_PRIMITIVES names all four W178-W181 primitives", () => {
    assert.deepStrictEqual(SILENCE_PRIMITIVES.slice().sort(), [
      "_DIAG_EXPECTED_ROWS",
      "_connAdvice",
      "_noteConnectSuccess",
      "diagnostics incomplete",
    ]);
  });

  // T14 — the list must be non-trivial: an empty list would render a clean-looking
  //       report while everything is missing (the exact bug class we fight)
  it("T14: SILENCE_PRIMITIVES is non-empty", () => {
    assert.ok(SILENCE_PRIMITIVES.length >= 4);
  });
});
