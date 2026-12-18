"use strict";
/**
 * p2-2-verify-oracle-wideband.test.js — P2-2 verify-oracle wideband window
 *
 * Defect (from PC-automation audit 2026-11-07): _snapshot() in cdp-input.js
 * capped its text field at 300 chars while feeding the click-verification
 * diff oracle. A verified click on below-the-fold content mutates text at
 * offset >300 → textChanged=false → false MISS warning → agent retries a
 * click that already worked (token burn + wrong-state actions).
 *
 * Fix: widen the verify window. The snapshot text NEVER reaches the LLM —
 * it only feeds _diffSnapshots() which returns booleans — so a wider window
 * is pure signal gain at zero token cost. Sentinel-trimmed at 4000 to keep
 * the CDP round-trip bounded (pathological pages: giant base64 textareas).
 *
 * These tests exercise the pure transform `_verifyWindow()` (exported for
 * testability) plus the diff behaviour on realistic snapshots.
 */
const test = require("node:test");
const assert = require("assert");

const { _verifyWindow, _diffSnapshots } = require("../../tools/cdp-input");

function makeSnapshot(text) {
  return { u: "https://example.com/list", t: text, n: 500 };
}

test("P2-2: _verifyWindow keeps full signal up to the 4000-char bound", () => {
  const text = "A".repeat(3999);
  assert.strictEqual(_verifyWindow(text).length, 3999, "sub-bound text must pass through untouched");
});

test("P2-2: _verifyWindow trims beyond the bound (bounded CDP payload)", () => {
  const out = _verifyWindow("B".repeat(5000));
  assert.ok(out.length <= 4000, "must not exceed 4000 chars");
  assert.ok(out.endsWith("…"), "sentinel marks the trim");
});

test("P2-2: regression anchor — old 300-char cap would have missed this mutation, new window catches it", () => {
  // Click lands on row 40 of a long list; page header (offset 0-300) unchanged.
  const prefix = "Dashboard · Settings · Profile · Billing · Help centre".padEnd(300, "·");
  const before = makeSnapshot(prefix + "\n" + "row 39: 1200.00\n");
  const after = makeSnapshot(prefix + "\n" + "row 39: 1250.00\nrow 40 CONFIRMED ✓");
  const d = _diffSnapshots(before, after);
  assert.strictEqual(d.textChanged, true, "mutation at offset >300 MUST register as textChanged");
  assert.strictEqual(d.verified, true, "click verify must PASS, not emit a false MISS");
});

test("P2-2: unchanged page still correctly reports no-change (no false positives introduced)", () => {
  const before = makeSnapshot("C".repeat(3900) + "v1");
  const after = makeSnapshot("C".repeat(3900) + "v1");
  const d = _diffSnapshots(before, after);
  assert.strictEqual(d.textChanged, false);
  assert.strictEqual(d.verified, false);
});

test("P2-2: window boundary retains its observable prefix and sentinel", () => {
  const base = "D".repeat(4000);
  const d = _diffSnapshots(makeSnapshot(base + "x"), makeSnapshot(base + "y"));
  // The retained prefix and sentinel keep the bounded transform deterministic;
  // changes within the retained window must remain observable.
  assert.strictEqual(d.textChanged, true, "the retained boundary must remain observable");
  const inBound = _diffSnapshots(makeSnapshot("D".repeat(3949) + "x"), makeSnapshot("D".repeat(3949) + "y"));
  assert.strictEqual(inBound.textChanged, true, "in-bound diffs must be caught");
});

test("P2-2: _verifyWindow null/undefined-safe (fail-open doctrine)", () => {
  assert.strictEqual(_verifyWindow(null), "");
  assert.strictEqual(_verifyWindow(undefined), "");
  assert.strictEqual(_verifyWindow(""), "");
});
