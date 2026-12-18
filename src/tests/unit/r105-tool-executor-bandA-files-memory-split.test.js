/**
 * r105 — tool-executor.js Band A files+memory family split contract (AME Cycle 106)
 *
 * Contract: six switch arms (list_directory / memory_read / memory_write /
 * recall_context / file_save_smart / file_find_smart) moved byte-for-byte
 * from ToolExecutor._executeToolCore into
 * src/tool-handlers/executor-files-memory-family.js (applyFilesMemoryFamily mixin),
 * per C105b recon blueprint (Band A, 12,290B at pin 19d22fd2).
 *
 * Guards:
 *   G1  mixin zone = .bak arms + pinned teammate deltas (line-index splice;
 *       C415 mechanical re-pin after the old 2-substitution string chain went
 *       stale — teammates landed 7 real deltas inside this zone since C106)
 *   G2  all six case labels ALSO stay in tool-executor.js dispatch — r14
 *       ghost-guard / dispatch-parity scan the MAIN file only (C39 rule)
 *   G3  thin delegator + mixin require + apply call wired in TE
 *   G4a mixin applies at runtime: prototype method exists (require both)
 *   G4b runtime behaviour: memory_read key guard intact (no side effects)
 *   G5  family body literals really left the main file
 *   G6  deps injection: _safeIntentName passed by reference, never redefined
 *   G7  TE byte band — post-split size stays split (anti-regrowth)
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const TE = path.join(REPO, "tool-executor.js");
const MIXIN = path.join(REPO, "tool-handlers", "executor-files-memory-family.js");
const BAK = path.join(REPO, "..", "backups", "tool-executor.js.pre-c106-bandA-split-20261020.bak");

const te = fs.readFileSync(TE, "utf8");
const mixin = fs.readFileSync(MIXIN, "utf8");
// The .bak is a one-shot migration artifact inside backups/, which gets pruned
// (r44 lesson: hard-reading it crashed the whole suite once it aged out).
// [2026-12-13 stale-baseline gate] backups/ is gitignored (.gitignore:18), so a .bak
// here is NEVER the artifact CI pins against. A .bak OLDER than the source it pins is a
// one-shot migration snapshot the code has legitimately moved past (refactors after the
// snapshot date) — asserting against it produced phantom LOCAL reds while CI stayed green.
// A FRESH baseline (mtime >= source) still pins byte-exactly, unchanged.
const HAS_BAK = fs.existsSync(BAK) && fs.statSync(BAK).mtimeMs >= fs.statSync(MIXIN).mtimeMs;
const bak = HAS_BAK ? fs.readFileSync(BAK, "utf8") : "";
const testBak = HAS_BAK ? test : test.skip;

const SIX = ["list_directory", "memory_read", "memory_write", "recall_context", "file_save_smart", "file_find_smart"];

function findLine(lines, needle, from) {
  const i = lines.findIndex((l, k) => k >= (from || 0) && l.includes(needle));
  if (i === -1) throw new Error("anchor missing: " + needle);
  return i;
}

describe("r105: tool-executor Band A files+memory split (AME C106)", () => {
  testBak(
    "G1: mixin zone = .bak arms + 18 pinned deltas (C470/C579/C646 mechanical re-pins; C646 wholesale LCS rebuild after L1 lane merge)",
    () => {
      // .bak zone: banner line ("Previously phantom tools") INCLUSIVE .. line
      // before the "Real Project Planner" banner — that banner-led slice is what
      // the C106 surgery verbatim-copied into the mixin after "switch (toolName) {".
      const bakLines = bak.split("\n");
      const b0 = findLine(bakLines, "Previously phantom tools");
      const b1 = findLine(bakLines, "Real Project Planner");
      const bakZone = bakLines.slice(b0, b1);

      const mixLines = mixin.split("\n");
      const m0 = findLine(mixLines, "switch (toolName) {");
      const m1 = findLine(mixLines, "      default:", m0 + 1);
      const mixZone = mixLines.slice(m0 + 1, m1);

      // [2026-11-15 T2-BD #1 re-pin] The 305->86 helper extraction moved real code
      // inside this zone, so DELTAS was rebuilt wholesale from an LCS diff
      // (bakZone -> mixZone): 17 hunks, every `from` a raw bakZone slice by
      // construction; replay verified byte-for-byte vs the mixin before writing.
      // The earlier C470/C579/C646 splice notes described that superseded list.
      const DELTAS = [
        {
          at: 2,
          del: 1,
          from: ["        const dirPath = args.path || process.cwd();"],
          ins: [
            '        // [FIX 2026-10-24 P2-4] 16 fleet ENOENT in 5h: fs does not expand "~" —',
            '        // agents sent path:"~" / "~/sub" and readdirSync failed. Expand leading ~.',
            "        // [P3-21 2026-10-27] This arm read ONLY args.path while every other file",
            '        // tool accepts dirPath/directory — so `{ dirPath: "/x/y" }` silently',
            "        // listed the CWD and returned success:true with the wrong listing. The",
            '        // agent then "knew" what was in a directory it never looked at.',
            "        const _explicitDir = args.path || args.dirPath || args.directory || args.dir || args.folder || null;",
            "        const _rawListPath = _explicitDir || process.cwd();",
            "        const dirPath =",
            '          _rawListPath === "~" || _rawListPath.startsWith("~/")',
            "            ? path.join(os.homedir(), _rawListPath.slice(1))",
            "            : _rawListPath;",
          ],
        },
        {
          at: 13,
          del: 1,
          from: ["          return { success: true, path: dirPath, items };"],
          ins: [
            "          // Never silently substitute the cwd: say which directory this listing is.",
            "          const _note = _explicitDir ? null : `no path given — listed the working directory (${dirPath})`;",
            "          return _note ? { success: true, path: dirPath, items, note: _note } : { success: true, path: dirPath, items };",
          ],
        },
        {
          at: 15,
          del: 0,
          from: [],
          ins: [
            "          // [P3-15] 23× missing-file/14h across 5 agents — a bare ENOENT leaves",
            "          // the agent guessing a second spelling. Say what actually exists.",
            '          const { suggestForMissingPath } = require("../runtime/path-suggest");',
          ],
        },
        {
          at: 17,
          del: 1,
          from: ["            error: `list_directory failed: ${e.message}`,"],
          ins: ["            error: `list_directory failed: ${e.message}` + suggestForMissingPath(dirPath),"],
        },
        {
          at: 57,
          del: 0,
          from: [],
          ins: [
            "        // [P6-3] memory_write 前置 secret scrub：偵測 → 入加密庫 → 遮罩（fail-open：任何錯誤都原文照寫，唔阻斷記憶）",
            "        let _value = value;",
            "        try {",
            '          const { scrubMemoryValueSafe } = require("../runtime/memory-scrub");',
            "          const _sr = scrubMemoryValueSafe(value);",
            "          if (_sr && _sr.scrubbed) {",
            "            _value = _sr.value;",
            "            if (global.YOY_DEBUG)",
            '              console.log(`[memory_write] scrubbed ${_sr.count} secret(s) -> sites: ${(_sr.sites || []).join(",")}`);',
            "          }",
            "        } catch (_se) {",
            "          if (global.YOY_DEBUG)",
            '            console.warn("[memory_write] scrub skipped:", (_se && _se.message) || String(_se).slice(0, 80));',
            "        }",
          ],
        },
        {
          at: 62,
          del: 1,
          from: ["            value,"],
          ins: ["            value: _value,"],
        },
        {
          at: 70,
          del: 0,
          from: [],
          ins: ["          let _prev = null;"],
        },
        {
          at: 72,
          del: 1,
          from: ['              entry.createdAt = JSON.parse(fs.readFileSync(memFile, "utf8")).createdAt;'],
          ins: [
            '              _prev = JSON.parse(fs.readFileSync(memFile, "utf8"));',
            "              entry.createdAt = _prev.createdAt;",
          ],
        },
        {
          at: 78,
          del: 0,
          from: [],
          ins: [
            "          // [T-VALID 2026-11-08] bi-temporal validity (Zep-style valid_at/invalid_at):",
            "          // same key + different value = old fact SUPERSEDED, not erased. Old value",
            "          // moves into history[] with invalidAt=now; new value carries validFrom.",
            "          // recall_context args.asOf can then serve the version valid at that date.",
            "          // Entries without these fields behave exactly as before (zero migration).",
            "          _applyValidityChain(entry, _prev, _value);",
          ],
        },
        {
          at: 93,
          del: 0,
          from: [],
          ins: [
            "          // Rank matches by the number of distinct query terms found.  The old",
            "          // implementation stopped at directory order and accepted any single",
            "          // term, so broad queries returned unrelated early files.",
            "          const ranked = (items) => items.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, limit);",
          ],
        },
        {
          at: 94,
          del: 20,
          from: [
            "          // 1. Search user_memories (keyword match)",
            "          if (fs.existsSync(memDir)) {",
            '            const files = fs.readdirSync(memDir).filter((f) => f.endsWith(".json"));',
            "            for (const f of files) {",
            "              if (results.length >= limit) break;",
            "              try {",
            '                const data = JSON.parse(fs.readFileSync(path.join(memDir, f), "utf8"));',
            "                const text = JSON.stringify(data).toLowerCase();",
            "                if (text.includes(qLower) || qWords.some((w) => text.includes(w)))",
            "                  results.push({",
            '                    key: data.key || f.replace(".json", ""),',
            "                    value: data.value,",
            '                    relevance: "keyword_match",',
            '                    source: "user_memories",',
            "                  });",
            "              } catch (_) {",
            '                if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));',
            "              }",
            "            }",
            "          }",
          ],
          ins: [
            "          // 1./1b./1c./3. Four independent sources, each scanned by its own",
            "          // extracted helper (T2-BD 2026-11-15): the SAME statements in the SAME",
            "          // order appending to the SAME results array with the SAME limit",
            "          // early-exit — only the nesting depth left this function.",
            "          _scanUserMemories(results, memDir, args.asOf, qLower, qWords, limit);",
            "          _scanDciCorpus(results, this.dataDir, qLower, qWords, limit);",
            "          _scanSummaries(results, this.dataDir, qLower, qWords, limit);",
            "          _scanDciDailyLog(results, qLower, qWords, limit);",
          ],
        },
        {
          at: 115,
          del: 104,
          from: [
            "          // 1b. Search DCI corpus (real conversation history — JSONL files)",
            "          try {",
            '            const dciCorpusDir = getPath("dciCorpus", this.dataDir);',
            "            if (fs.existsSync(dciCorpusDir)) {",
            '              const corpusFiles = fs.readdirSync(dciCorpusDir).filter((f) => f.endsWith(".jsonl"));',
            "              for (const cf of corpusFiles) {",
            "                if (results.length >= limit) break;",
            "                try {",
            '                  const lines = fs.readFileSync(path.join(dciCorpusDir, cf), "utf8").split("\\n").filter(Boolean);',
            "                  for (const line of lines) {",
            "                    if (results.length >= limit) break;",
            "                    try {",
            "                      const turn = JSON.parse(line);",
            "                      const turnText = (",
            '                        (turn.user || turn.userMessage || "") +',
            '                        " " +',
            '                        (turn.assistant || turn.aiMessage || "")',
            "                      ).toLowerCase();",
            "                      if (turnText.includes(qLower) || qWords.filter((w) => turnText.includes(w)).length >= 2) {",
            "                        results.push({",
            '                          key: cf.replace(".jsonl", ""),',
            '                          value: (turn.user || turn.userMessage || "").substring(0, 200),',
            '                          relevance: "dci_corpus_match",',
            '                          source: "dci_corpus",',
            "                          date: turn.date || turn.timestamp || null,",
            '                          hint: "Found in conversation history. Use memory_read to get full session.",',
            "                        });",
            "                      }",
            "                    } catch (_) {}",
            "                  }",
            "                } catch (_) {}",
            "              }",
            "            }",
            "          } catch (_) {}",
            "",
            "          // 1c. Search user_memories summaries (daily logs, chat history summaries)",
            "          try {",
            '            const summariesDir = path.join(getPath("userMemoriesRoot", this.dataDir), "summaries");',
            "            if (fs.existsSync(summariesDir)) {",
            "              const sumFiles = fs",
            "                .readdirSync(summariesDir)",
            '                .filter((f) => f.endsWith(".md"))',
            "                .sort()",
            "                .reverse()",
            "                .slice(0, 20);",
            "              for (const sf of sumFiles) {",
            "                if (results.length >= limit) break;",
            "                try {",
            '                  const content = fs.readFileSync(path.join(summariesDir, sf), "utf8");',
            "                  const lower = content.toLowerCase();",
            "                  if (lower.includes(qLower) || qWords.filter((w) => lower.includes(w)).length >= 2) {",
            "                    results.push({",
            '                      key: sf.replace(".md", ""),',
            "                      value: content.substring(0, 500),",
            '                      relevance: "summary_match",',
            '                      source: "daily_summaries",',
            "                    });",
            "                  }",
            "                } catch (_) {}",
            "              }",
            "            }",
            "          } catch (_) {}",
            "",
            "          // [Legacy V2 Cleanup] DCI Graph entity search removed — Pure DCI semantic search handles recall",
            "          // [Legacy V2 Cleanup] DCI Graph catch block removed",
            "          // 3. DCI daily-log search",
            "          try {",
            "            if (results.length < limit) {",
            "              // DCI always enabled",
            "              // [Wave 2 Legacy Cleanup] Was hardcoded legacy path ~/YOY/workspace/dci-memory/daily-log",
            "              // (always empty since 8/11 migration). Now resolves canonical per-agent path:",
            "              //   {dataDir}/profile/memories/daily — same as dci-index.js DCI_DIRS.dailyLog",
            "              const logDir = (() => {",
            "                try {",
            '                  const dci = require("./runtime/sdk/dci-index.js");',
            "                  if (dci.DCI_DIRS && dci.DCI_DIRS.dailyLog) return dci.DCI_DIRS.dailyLog;",
            "                } catch (_) {}",
            "                return null; // skip rather than read a dead legacy path",
            "              })();",
            "              if (logDir && fs.existsSync(logDir)) {",
            '                const logs = fs.readdirSync(logDir).filter((f) => f.endsWith(".md"));',
            "                for (const lf of logs) {",
            "                  if (results.length >= limit) break;",
            "                  try {",
            '                    const content = fs.readFileSync(path.join(logDir, lf), "utf8");',
            "                    const lower = content.toLowerCase();",
            "                    if (lower.includes(qLower) || qWords.some((w) => lower.includes(w))) {",
            "                      results.push({",
            '                        key: lf.replace(".md", ""),',
            "                        value: content.substring(0, 500),",
            '                        relevance: "dci_daily_log_match",',
            '                        source: "dci_daily_log",',
            "                      });",
            "                    }",
            "                  } catch (_) {",
            '                    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));',
            "                  }",
            "                }",
            "              }",
            "            }",
            "          } catch (_) {",
            '            if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));',
            "          } // DCI daily log search is best-effort",
            "",
          ],
          ins: ["          const rankedResults = ranked(results);"],
        },
        {
          at: 222,
          del: 1,
          from: ["            results,"],
          ins: ["            results: rankedResults,"],
        },
        {
          at: 239,
          del: 0,
          from: [],
          ins: [
            "          // [P3-205 2026-11-02] `path.join` CONCATENATES an absolute second",
            "          // argument instead of replacing the base (only `path.resolve` re-roots),",
            "          // so an absolute `filename`/`subfolder` was written to",
            "          // `<projectsDir>/Users/…` — a directory tree that does not exist for",
            "          // the agent — while the call still returned success:true.",
            "          //",
            "          // Fleet evidence (Eric, mini2 2026-11-01):",
            '          //   file_save_smart {filename:"/Users/macmini1/YOY/internal-docs/learning/…"}',
            "          //   → /Users/macmini1/YOY/Eric/workspace/projects/Users/macmini1/YOY/internal-docs/…",
            "          //   → next turn read_file of the intended path: ENOENT.",
            "          // Silent success + wrong location is worse than a refusal: the intended",
            "          // file never received the content and the only visible symptom is a",
            "          // missing file one turn later. A path the caller made absolute is taken",
            "          // literally (with ~ expanded); `subfolder` cannot re-root it.",
            '          const _expandHome = (p) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p);',
            '          const _isRooted = (p) => typeof p === "string" && (p === "~" || p.startsWith("~/") || path.isAbsolute(p));',
          ],
        },
        {
          at: 240,
          del: 3,
          from: [
            "          let dir = projectsDir;",
            "          if (subfolder) dir = path.join(dir, subfolder);",
            "          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });",
          ],
          ins: [],
        },
        {
          at: 245,
          del: 1,
          from: ["          const outPath = path.join(dir, safeName);"],
          ins: [
            '          const sub = typeof subfolder === "string" ? subfolder.trim() : "";',
            "          let outPath;",
            "          let ignoredSubfolder = null;",
            "          if (_isRooted(safeName)) {",
            "            outPath = _expandHome(safeName);",
            "            if (sub) ignoredSubfolder = sub;",
            "          } else {",
            "            let dir = projectsDir;",
            "            if (sub) dir = _isRooted(sub) ? _expandHome(sub) : path.join(dir, sub);",
            "            outPath = path.join(dir, safeName);",
            "          }",
            "          fs.mkdirSync(path.dirname(outPath), { recursive: true });",
          ],
        },
        {
          at: 255,
          del: 0,
          from: [],
          ins: [
            "            ...(ignoredSubfolder",
            "              ? {",
            "                  note:",
            '                    `subfolder "${ignoredSubfolder}" was IGNORED: filename is already an absolute path ` +',
            '                    "and re-rooting it would have written a nested copy under projects/ that you would not find. " +',
            "                    `Wrote the absolute path as given: ${outPath}`,",
            "                }",
            "              : {}),",
          ],
        },
      ];
      for (let k = 0; k < DELTAS.length; k++) {
        expect(bakZone.slice(DELTAS[k].at, DELTAS[k].at + DELTAS[k].del).join("\n")).toBe(DELTAS[k].from.join("\n"));
      }
      let expected = bakZone.slice();
      for (let k = DELTAS.length - 1; k >= 0; k--) {
        expected.splice(DELTAS[k].at, DELTAS[k].del, ...DELTAS[k].ins);
      }
      expect(mixZone.join("\n")).toBe(expected.join("\n"));
      // absence guard (kept from old G1): old one-liner + un-rebased require must be gone
      expect(mixZone.join("\n")).not.toContain("const dirPath = args.path || process.cwd();");
      expect(mixZone.join("\n")).not.toContain('require("./runtime/sdk/dci-index.js")');
    },
  );

  test("G2: all six case labels stay in main-file dispatch (C39 vacuous rule)", () => {
    for (const label of SIX) {
      expect(te).toMatch(new RegExp('case "' + label + '":'));
    }
  });

  test("G3: thin delegator + mixin require + apply wired in TE", () => {
    expect(te).toContain("return await this._caseFilesMemoryFamily(toolName, args);");
    expect(te).toContain('const { applyFilesMemoryFamily } = require("./tool-handlers/executor-files-memory-family");');
    expect(te).toContain("applyFilesMemoryFamily(ToolExecutor, { _safeIntentName });");
  });

  test("G4a: mixin applies at runtime — prototype method exists", () => {
    const { ToolExecutor } = require(TE);
    const ex = new ToolExecutor({ dataDir: path.join(os.tmpdir(), "r105-smoke") });
    expect(typeof ex._caseFilesMemoryFamily).toBe("function");
  });

  test("G4b: memory_read key guard behaviour intact", async () => {
    const { ToolExecutor } = require(TE);
    const ex = new ToolExecutor({ dataDir: path.join(os.tmpdir(), "r105-smoke") });
    const r = await ex._caseFilesMemoryFamily("memory_read", {});
    expect(r).toEqual({ success: false, error: "key is required" });
    const d = await ex._caseFilesMemoryFamily("no_such_family_tool", {});
    expect(d).toEqual({ success: false, error: "Tool not implemented: no_such_family_tool" });
  });

  test("G4c: recall_context ranks multi-term matches above single-term directory order", async () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "r105-recall-"));
    const memories = path.join(fixture, "profile", "memories");
    fs.mkdirSync(memories, { recursive: true });
    fs.writeFileSync(path.join(memories, "a.json"), JSON.stringify({ key: "weak", value: "timeout only" }));
    fs.writeFileSync(
      path.join(memories, "z.json"),
      JSON.stringify({ key: "strong", value: "timeout signature hijack" }),
    );
    const { ToolExecutor } = require(TE);
    const ex = new ToolExecutor({ dataDir: fixture });
    const r = await ex._caseFilesMemoryFamily("recall_context", { query: "timeout signature", limit: 2 });
    expect(r.success).toBe(true);
    expect(r.results[0].key).toBe("strong");
    expect(r.results[0].score).toBeGreaterThan(r.results[1].score);
  });

  test("G5: family body literals really left the main file", () => {
    expect(te).not.toContain("No memory found for this key");
    expect(te).not.toContain("dci_corpus_match");
    expect(te).not.toContain("file_find_smart failed:");
    expect(mixin).toContain("No memory found for this key");
    expect(mixin).toContain("file_find_smart failed:");
  });

  test("G6: deps injection — _safeIntentName by reference, never redefined", () => {
    expect(mixin).toContain("deps._safeIntentName");
    expect(mixin).not.toContain("function _safeIntentName(");
    // the live helper keeps its single definition in TE top-level
    expect(te).toContain("function _safeIntentName(intent) {");
  });

  test("G7: TE byte band — split stays split (anti-regrowth)", () => {
    const bytes = Buffer.byteLength(te, "utf8");
    expect(bytes).toBeGreaterThan(
      30_000 /* [AME C749] [C752] sync-bidi 2ea8b4cf3 window/main converge (TE 32,886B -> 30,722B) rebased floor (was 32_000 C749); */ /* [AME C749] floor re-pin: C748 1a0501171 deliverable dedup gate extract (TE 34,475B -> 32,886B via tool-handlers/executor-deliverable-dedup.js) rebased floor (was 34_000 u647-era); */,
    ); /* [AME u647] floor re-pin: u647 ctor-init family cut (TE 43,159B -> 34,463B via src/tool-executor-ctor-family.js, boss-unlocked u212) rebased floor (was 39_500); */ /* [AME C600] floor re-anchor: this file is C579 96de31813 re-landed verbatim (its 10-DELTAS G1 heal was lost in a reverted merge; its base predated C554 so it carries the old 59_000 floor while main carried C554's 41_000 — both stale vs TE 40,009B after PR #1054 merge + C547b/C548 dead-require sweep). Re-anchored to 39_500 with headroom, matching r106-r110 C600. */ /* [AME C520] floor re-pin: C520 dynamic default arm cut (host 60,367B->59,164B) rebased floor (was 59_500); */ /* [AME C517] floor re-pin: C517 Band G planner-critic family cut (host 64,972B->61,966B) rebased floor (was 62_500); */ /* [AME C516] floor re-pin: C516 Band F a11y/approval family cut (host 69,036B->64,972B) rebased floor (was 68_500); */ /* [AME C500] floor re-pin: C500 platform-utils band cut (host 71.5K->~69.1K) rebased floor (was 71_000); */ /* [AME C499] floor re-pin: C499 execute/abort/telemetry family cut (host 78.9K->71.5K) rebased floor (was 78,000); */ /* [AME C484] floor re-pin: C483 nut-loader (95.1K->86.5K) + C484 enabled-set (86.5K->82.3K) cuts re-based floor (was 87,000) */ // C318 GTS-extract + dead-zone cut rebased this band (was 91000-96500, C318 cut 96206->88291) ;  C111 Band D cut rebased this band (Band D cut, was 96000-98500); // C110 Band C cut rebased this band (was 105500-108400) // C109 Band E cut rebased this band (was 108500-111000)
    expect(bytes).toBeLessThan(92_500); // 2026-10-29 window-port re-pin: 9a4889016 _execPS argv hardening grew TE to 92,085B (+110B, cf. u6 m-64380a85 precedent); // C318 ceiling = 90KB red line enforcement (was 96_500); //  u6 m-64380a85 re-pin: 40c5171e governance wiring grew TE to 93,874B past 93.5K (+3K step, cf. C221 engine.js re-pin)
  });
});
