/**
 * W1110-A53 — connect-email-memory.js silent-catch pins (4 sites -> documented)
 *
 * The renderer email-memory family kept four degrade-and-continue catches
 * wordless (census: SILENT L126/L158/L450 + EMPTY L233):
 *
 *   L126  loadEmailFolders()        folder list fetch death -> red inline error
 *   L159  refreshEmailEstimate()    estimate fetch death    -> box hidden
 *   L235  loadEmailMemoryState()    no state yet            -> setup panel shown
 *   L452  pollEmailMemoryProgress() transient getState fail -> 2s backoff retry
 *
 * These ARE the right shapes for a renderer panel (sync UI must not die), the
 * fix is vocabulary alignment only — each catch documents WHY continuing is
 * correct so the census separates "audited degrade" from "nobody looked".
 *
 * Contract pinned here:
 *   A53-1  anti-neutering: no catch without a handler call may lack a sentinel
 *          (handler vocabulary mirrors audit-silent-catch.cjs HANDLER sets)
 *   A53-2  census-zero: all four formerly-silent sites carry expected-sentinels
 *   A53-3  L126 contract: picker surfaces e.message inline (red box), not just a comment
 *   A53-4  L159 contract: estimate degrade hides the box (degrade action intact)
 *   A53-5  L235 contract: first-run catch stays EMPTY — setup panel is the handler
 *   A53-6  L452 contract: transient poll failure re-arms setTimeout(poll, 2000)
 *   A53-7  comment-only shape: 4 sentinels, 4 showToast handlers, 8 catches total
 *          (structure identical to pre-fix file + 4 comment lines / 1 reword)
 *
 * Flat classic script (global-lexical refs) — pinned structurally, no runtime.
 */
import { describe, it, expect } from "vitest";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOD = path.resolve(__dirname, "../../renderer/js/connect-email-memory.js");
const SRC = fs.readFileSync(MOD, "utf-8");

// Split into catch blocks: from "} catch (" to the matching closing brace at
// equal indent. Flat-script bodies are shallow; match conservatively by line.
const CATCH_RE = /catch \((?:e|err|error)\) \{\n([\s\S]*?)\n(\s*)\}/g;
const catches = [];
{
  const lines = SRC.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/catch \(e(rror)?\) \{/.test(lines[i])) {
      const indent = lines[i].match(/^(\s*)/)[1];
      let body = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j] === indent + "}") break;
        body.push(lines[j]);
        if (j - i > 30) break; // runaway guard
      }
      catches.push({ line: i + 1, body: body.join("\n") });
    }
  }
}

const SENTINEL_RE = /expected:|optional:|best-effort|intentional|rethrow:|non-fatal|safe to ignore/i;
// Handler vocabulary mirrors audit-silent-catch.cjs (HANDLER_MEMBERS/_CALLEES)
const HANDLER_RE = /showToast|console\.|\.log\(|\.warn\(|\.error\(|throw |return |\.emit\(|reject\(|report\(|notify\(/;

describe("W1110-A53 — connect-email-memory.js silent-catch pins", () => {
  it("A53-1 anti-neutering: every catch has a handler call OR an expected-sentinel", () => {
    expect(catches.length).toBeGreaterThanOrEqual(8);
    const bare = catches.filter((c) => !HANDLER_RE.test(c.body) && !SENTINEL_RE.test(c.body));
    expect(bare.map((b) => `L${b.line}: ${b.body.slice(0, 50)}`)).toEqual([]);
  });

  it("A53-2 census-zero: the four formerly-silent sites all carry sentinels", () => {
    const sentinelCount = catches.filter((c) => SENTINEL_RE.test(c.body)).length;
    expect(sentinelCount).toBe(4);
  });

  it("A53-3 folder-picker catch surfaces e.message inline (not comment-only)", () => {
    const c = catches.find((x) => x.body.includes("folder list unavailable"));
    expect(c).toBeTruthy();
    expect(c.body).toMatch(/e\.message/);
    expect(c.body).toMatch(/listDiv\.innerHTML/);
  });

  it("A53-4 estimate catch degrades by hiding the box (action intact)", () => {
    const c = catches.find((x) => x.body.includes("best-effort decoration"));
    expect(c).toBeTruthy();
    expect(c.body).toMatch(/estDiv\.style\.display = 'none'/);
  });

  it("A53-5 first-run catch stays EMPTY — setup panel is the handler", () => {
    const c = catches.find((x) => x.body.includes("no state yet"));
    expect(c).toBeTruthy();
    const stripped = c.body.replace(/\/\*[\s\S]*?\*\//, "").trim();
    expect(stripped).toBe("");
  });

  it("A53-6 poll catch re-arms the 2s backoff retry", () => {
    const c = catches.find((x) => x.body.includes("transient getState failure"));
    expect(c).toBeTruthy();
    expect(c.body).toMatch(/setTimeout\(poll, 2000\)/);
  });

  it("A53-7 structure: 8 catches = 4 showToast handlers + 4 sentinel documents", () => {
    expect(catches.length).toBe(8);
    const handlers = catches.filter((c) => HANDLER_RE.test(c.body));
    const sentinels = catches.filter((c) => SENTINEL_RE.test(c.body));
    expect(handlers.length).toBe(4);
    expect(sentinels.length).toBe(4);
    expect(handlers.every((h) => h.body.includes("showToast"))).toBe(true);
  });
});
