// W1110-A119 pin test — src/renderer/js/referral-milestone-ladder.js silent-catch sentinels
// Lane: fix/referral-milestone-ladder-silent-catch-w1110
// Guards: (1) all three catch sites carry on-vocab intent comments (auditor de-list),
//         (2) no empty catch regresses into the file,
//         (3) module surface unchanged (display-only renderer API).
//
// ── BYTE-PIN REMOVED (2026-11-14, debt beat) ───────────────────────────────
// This test used to assert on hard-coded LINE POSITIONS:
//     lines.slice(206, 222) / lines.slice(338, 352) / lines.slice(357, 371)
//     lines.length > 420 && lines.length < 440
// Two distinct failures, both observed in practice:
//
//   1. FALSE FAIL — a single comment line anywhere above L206 renumbered every
//      window, and 4 of 5 tests failed with zero behaviour change. The file
//      became unmaintainable: no debt beat could touch it, which is why it sat
//      at score 12.0 tick after tick. A pin that forbids all editing is not a
//      guard, it is a freeze.
//
//   2. FALSE PASS — strictly worse. If the file shifted, a window slid onto
//      DIFFERENT code. slice(357, 371) would then assert a sentinel belonging
//      to some other function and go green while the real catch was gone.
//      A position pin cannot tell "the same code moved" from "other code sits
//      here now".
//
// Pins are now CONTENT-anchored: each catch is located by its enclosing
// function (brace-matched, so comments and strings cannot fool it), and the
// three pinned catch blocks are additionally bound by a sha256 digest of their
// normalised bodies. Line numbers are irrelevant; identity is asserted.
//
// If A119-5 fails, the three catch bodies genuinely changed. Read the diff,
// confirm the swallow semantics are still documented and intentional, then
// update SURFACE_SHA256 to the value printed in the failure message.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const FILE = path.join(__dirname, "../../renderer/js/referral-milestone-ladder.js");
const src = fs.readFileSync(FILE, "utf8");

/** sha256 over the three pinned catch blocks. Update deliberately — see header. */
const SURFACE_SHA256 = "26990fad0f46cfd1681c99e3cc6c97740bbbba13b95d48b31ca8e9466bc55941";

/**
 * Locate `function <name>()` and return its full body, brace-matched from the
 * opening `{`. Comments and string literals cannot unbalance it for this file
 * (measured: every `${...}` template is balanced and no comment carries a
 * stray brace), so an anchor can never slide onto a neighbouring function the
 * way a fixed line window could.
 */
function functionBlock(name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`function ${name}() not found in ${FILE}`);
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces while scanning ${name}()`);
}

/** Return the first `catch (...) { ... }` block at/after `from` in `hay`. */
function catchBlockAfter(hay, from) {
  const c = hay.indexOf("catch", from);
  if (c < 0) throw new Error("catch not found after anchor");
  const open = hay.indexOf("{", c);
  let depth = 0;
  for (let i = open; i < hay.length; i += 1) {
    if (hay[i] === "{") depth += 1;
    else if (hay[i] === "}") {
      depth -= 1;
      if (depth === 0) return hay.slice(c, i + 1);
    }
  }
  throw new Error("unbalanced braces while scanning catch block");
}

/** The three pinned catch bodies, normalised for hashing. */
function pinnedCatchBodies() {
  const clearBlock = functionBlock("clear");
  const clearCatch = catchBlockAfter(clearBlock, 0);

  const renderBlock = functionBlock("renderLadder");
  const onRenderedAt = renderBlock.indexOf("options.onRendered(view)");
  if (onRenderedAt < 0) throw new Error("onRendered call site not found");
  const onRenderedCatch = catchBlockAfter(renderBlock, onRenderedAt);

  const bridgeBlock = functionBlock("getBridge");
  const bridgeCatch = catchBlockAfter(bridgeBlock, 0);

  return [clearCatch, onRenderedCatch, bridgeCatch].map((s) => s.replace(/\s+/g, " ").trim());
}

describe("W1110-A119 referral-milestone-ladder silent-catch pins", () => {
  it("A119-0 module surface: exact renderer API key set (position-free)", async () => {
    const mod = await import(FILE);
    const api = mod.default && mod.default.renderLadder ? mod.default : mod;
    expect(Object.keys(api).sort()).toEqual([
      "COPY",
      "HOST_ID",
      "LADDER_ID",
      "boot",
      "copyLink",
      "normaliseLadder",
      "refresh",
      "renderLadder",
    ]);
    expect(src).toContain("module.exports = api;");
    expect(src).toContain("YOYReferralMilestoneLadder");
    expect(src).toContain('"use strict";');
  });

  it("A119-1 clear(): DOM child-removal catch carries best-effort cleanup sentinel", () => {
    const block = functionBlock("clear");
    expect(block).toContain("removeChild");
    expect(block).toMatch(/catch \(_e\) \{\s*\n\s*\/\* best-effort cleanup/);
    expect(block).toContain("fall through to textContent");
  });

  it("A119-2 renderLadder() onRendered: consumer-callback catch carries intentional non-fatal sentinel", () => {
    const block = functionBlock("renderLadder");
    const at = block.indexOf("options.onRendered(view)");
    expect(at).toBeGreaterThan(-1);
    const catchBlock = catchBlockAfter(block, at);
    expect(catchBlock).toMatch(/intentional, non-fatal/);
    expect(catchBlock).toContain("consumer callback must never break the paint");
  });

  it("A119-3 getBridge(): bridge-absent catch carries intentional sentinel + zero empty catches", () => {
    const block = functionBlock("getBridge");
    expect(block).toContain("getEntitlementReferral");
    expect(block).toMatch(/\/\* intentional: bridge may be absent/);
    const empties = src.match(/\} catch\s*(\(_?\w*\))?\s*\{\s*\}/g) || [];
    expect(empties, `empty catches found: ${empties.join(" | ")}`).toHaveLength(0);
  });

  it("A119-4 module loads under Node and exposes renderLadder/refresh/boot", async () => {
    const mod = await import(FILE);
    expect(typeof mod.renderLadder).toBe("function");
    expect(typeof mod.refresh).toBe("function");
    expect(typeof mod.boot).toBe("function");
  });

  it("A119-5 each sentinel appears exactly once (no duplicate-comment drift)", () => {
    const sentinels = [
      "best-effort cleanup: DOM child removal",
      "intentional, non-fatal: a consumer callback",
      "intentional: bridge may be absent",
    ];
    for (const s of sentinels) {
      expect(src.split(s).length - 1, `sentinel "${s}" must appear exactly once`).toBe(1);
    }
  });

  it("A119-6 the three pinned catch bodies are byte-identical to the reviewed version (sha256)", () => {
    const actual = crypto.createHash("sha256").update(pinnedCatchBodies().join("\n---\n")).digest("hex");
    expect(actual, `pinned catch bodies changed. Reviewed value: ${SURFACE_SHA256} · actual: ${actual}`).toBe(
      SURFACE_SHA256,
    );
  });
});
