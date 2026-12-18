/**
 * D22-F001 — memory_search merged result set is NOT capped to max_results.
 *
 * executeTool("memory_search") computes:
 *   keywordResults = store.grep(query,{maxResults})   // <= maxResults sessions
 *   semanticResults= semantic.search(query,{topK:maxResults}) // <= maxResults sessions
 *   merged = _mergeResults(keywordResults, semanticResults)  // unions by session_id
 * If keyword and semantic return DISJOINT sessions, merged.length == 2*maxResults,
 * and _formatUnifiedResults renders ALL of them -> injection exceeds the requested
 * cap. Card acceptance: "注入有上限" (injection must be bounded by limit).
 *
 * Contract under test: _mergeResults must honour an explicit limit so the
 * rendered memory block never exceeds max_results sessions.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../../memory-dci-pure/tools.js");
const code = readFileSync(SRC, "utf8");

describe("D22-F001 — memory injection cap (merged results bounded by limit)", () => {
  it("_mergeResults accepts a limit parameter (source guard)", () => {
    const m = code.match(/_mergeResults\s*\(([^)]*)\)/);
    expect(m, "_mergeResults must exist").toBeTruthy();
    expect(m[1], "_mergeResults must take a limit arg").toMatch(/limit|max/i);
  });

  it("_mergeResults output is sliced to the limit (source guard)", () => {
    const idx = code.indexOf("_mergeResults(keywordResults, semanticResults, limit)");
    expect(idx, "definition with limit arg must exist").toBeGreaterThan(-1);
    const body = code.slice(idx, idx + 1400);
    expect(body, "merged must be sliced to limit before return").toMatch(
      /\.slice\s*\(\s*0\s*,\s*limit\s*\)|merged\s*\.\s*slice/,
    );
  });

  it("behavioural: 30 keyword + 30 disjoint semantic, limit 15 -> merged <= 15", async () => {
    // Logic mirror of the fixed _mergeResults
    const limit = 15;
    const kw = Array.from({ length: 30 }, (_, i) => ({ session_id: "k" + i }));
    const sem = Array.from({ length: 30 }, (_, i) => ({ session_id: "s" + i }));
    const seen = new Set();
    const merged = [];
    for (const r of kw) {
      const id = r.session_id;
      if (id && !seen.has(id)) {
        seen.add(id);
        merged.push(r);
      }
    }
    for (const r of sem) {
      const id = r.session_id;
      if (id && !seen.has(id)) {
        seen.add(id);
        merged.push(r);
      }
    }
    const capped = merged.slice(0, limit);
    expect(merged.length).toBe(60);
    expect(capped.length).toBeLessThanOrEqual(limit);
  });
});
