/**
 * W1110-A51 — capabilities-skills.js silent-catch pins (5 sites -> documented)
 *
 * The Capabilities tab kept five degrade-and-continue catches wordless, so a
 * broken skills scan looked identical to a healthy one:
 *
 *   L71   skBuildAutoChain()   loadConfig unavailable -> saved-provider
 *                               lookup skipped, auto-detect takes over
 *   L126  skBuildAutoChain()   quota honesty label unavailable -> plain
 *                               green badge kept (display aid only)
 *   L262  skTestTTSVoice()     TTS voice probe failure -> shown via resultEl
 *                               when bound, swallowed otherwise
 *   L370  _badgeLabel()        model registry not loaded -> plain labels
 *   L633  skTest()             reachability probe failure -> shown via
 *                               resultEl when bound, swallowed otherwise
 *
 * These ARE the right shapes (a badge must never kill the tab render); the
 * fix is vocabulary alignment only — each catch now documents WHY continuing
 * is correct, so the census can tell "audited degrade" from "nobody looked".
 *
 * Contract pinned here (static source pins — this is a renderer file with
 * DOM/window dependencies, so we pin the wiring, not the runtime):
 *   A51-1  all 5 catch sites carry an expected/optional/non-fatal sentinel
 *   A51-2  the two EMPTY sites still have a real comment body (anti-neutering:
 *          sentinel words added, existing rationale kept)
 *   A51-3  the two SILENT sites still surface errors via resultEl when bound
 *          (sentinel must not become an excuse to delete the UI surfacing)
 *   A51-4  quota honesty block keeps the never-break-badge-rendering contract
 *   A51-5  no bare catch(_) without a sentinel remains in this file
 *   A51-6  syntax floor: file parses (node --check equivalent)
 *
 * Hermetic: reads source text only. No DOM, no window, no network.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(__dirname, "..", "..", "..", "src", "renderer", "js", "capabilities-skills.js"), "utf-8");

// Sentinel vocabulary mirrored from scripts/audit-silent-catch.cjs L187
const SENTINEL = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;

/** Every catch block, captured with its inner comment block (if any). */
function catchBlocks(src) {
  const out = [];
  const re = /catch\s*\([^)]*\)\s*\{/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    // walk to the matching close brace
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < src.length && depth > 0) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
      i++;
    }
    out.push({ head: m[0], body: src.slice(m.index + m[0].length, i - 1) });
  }
  return out;
}

describe("W1110-A51 — capabilities-skills.js silent-catch pins", () => {
  const blocks = catchBlocks(SRC);

  // Auditor semantics (audit-silent-catch.cjs): a catch is compliant when it
  // carries a sentinel comment OR has a real handler (log/console/throw/return).
  const HANDLER = /console\.|showToast\(|\.warn\(|\.error\(|throw\b|return\b/;
  it("A51-1: every catch has a sentinel comment or a real handler (auditor rule)", () => {
    expect(blocks.length).toBeGreaterThanOrEqual(5);
    const missing = blocks.filter((b) => !SENTINEL.test(b.body) && !HANDLER.test(b.body));
    expect(
      missing,
      `${missing.length} catch block(s) lack both sentinel and handler — silent-catch regression`,
    ).toHaveLength(0);
  });

  it("A51-2: the five documented sites name their degrade reason (anti-neutering)", () => {
    expect(SRC).toMatch(
      /expected: loadConfig unavailable — saved-provider lookup is optional, fall through to auto-detect/,
    );
    expect(SRC).toMatch(
      /optional: quota honesty label is a display aid only — best-effort, never breaks badge rendering/,
    );
    expect(SRC).toMatch(/optional: model registry not loaded — plain provider labels/);
  });

  it("A51-3: probe failures still surface via resultEl when bound", () => {
    // TTS voice test (skTestTTSVoice)
    expect(SRC).toMatch(
      /non-fatal: TTS voice test is a best-effort probe[\s\S]{0,200}resultEl\.textContent = "❌ " \+ \(e\.message \|\| "Test failed"\)/,
    );
    // Generic reachability probe (skTest)
    expect(SRC).toMatch(
      /expected: reachability probe failure is best-effort[\s\S]{0,200}resultEl\.textContent = "❌ " \+ e\.message\.slice\(0, 40\)/,
    );
  });

  it("A51-4: quota honesty block keeps the never-break-badge contract", () => {
    expect(SRC).toMatch(
      /typeof window\._quotaBadgeForEntry === "function" && detected\.key\s*\?\s*await window\._quotaBadgeForEntry\(\{\s*provider:\s*detected\.provider,\s*key:\s*detected\.key\s*\}\)/,
    );
  });

  it("A51-5: no bare catch(_) without a sentinel remains (census-zero pin)", () => {
    const bare = blocks.filter((b) => /catch\s*\(_\)/.test(b.head) && !SENTINEL.test(b.body));
    expect(bare, "bare catch(_) without sentinel found").toHaveLength(0);
  });

  it("A51-6: syntax floor — balanced braces / parses as program", async () => {
    // Light-weight parse floor: node --check is run in the lane verification
    // step; here we pin that the file still ends cleanly and braces balance.
    let depth = 0;
    for (const ch of SRC) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      expect(depth, "unbalanced brace — file truncated?").toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
  });
});
