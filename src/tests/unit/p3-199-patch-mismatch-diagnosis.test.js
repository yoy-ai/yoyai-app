/**
 * p3-199 — "oldText not found" must say WHY, with a measurement.
 *
 * Bug: `patch_source_file` (exact match, no fuzzy by design) answered a miss with
 * one sentence — `oldText not found in <rel>. Read the file again with
 * read_file_chunk to get the exact current text.` No numbers, no cause. Measured
 * on the fleet logs before the fix: 7 rows / 6 days / 3 agents. DavidParker hit it
 * twice on the same 18KB mission ledger 75 minutes apart (2026-11-01T18:59Z and
 * 20:14Z) and both times the answer was already in the bytes he had sent:
 *
 *   20:14Z  oldText was the W307 row CUT MID-LINE, followed by "\n". The file
 *           continues "/persist key/一次性 guard/triggerInstall 接線" on the same
 *           line, so no re-read of any size can ever make it match.
 *   18:59Z  oldText was a stale W308-u2 row that diverged at char 225 — the file
 *           has 連 where the sent text has 连 (retyped, not copied).
 *
 * Contract:
 *   G1  premise — patch_source_file is still exact-match (the diagnosis is not a
 *       fuzzy matcher) and the dead-end sentence only survives when nothing can
 *       be measured
 *   G2  near miss — CRLF / NFC-NFD / NBSP / trailing whitespace / indentation are
 *       named as the single difference, with the line number
 *   G3  mid-line cut — the real 20:14Z shape names the cut, the continuation, and
 *       a measured read window
 *   G4  divergence — how many lines are still current, the file line, and (when it
 *       re-syncs) the exact characters that differ
 *   G5  the SDK caps tool errors at 600 chars, so the whole message stays under it
 *   G6  nothing measurable → "" (caller keeps the legacy sentence; no regression)
 *   G7  runtime — a real patch_source_file miss returns base + diagnosis and
 *       leaves the file byte-identical
 *   G8  never throws on junk input, and skips multi-MB files
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const { describePatchMismatch, _align, TRAILER } = require(path.join(REPO, "tool-handlers", "patch-mismatch"));
const { ToolExecutor } = require(path.join(REPO, "tool-executor"));

const SDK_ERROR_CAP = 600; // src/runtime/sdk/tools/tool-composition.js ERROR_CAP

// ── the real ledger shape (mission m-chatlink-rnd-20261024, 2026-11-01) ──────
const LEDGER = [
  "# PLAN-V2-REDESIGN",
  "",
  "| wave | state | commit | note |",
  "| --- | --- | --- | --- |",
  "| W305 | 🟡 code+test 完成 8/8，deploy ⛔ HITL | c72ce66d9（w305 branch） | 02:40 PASS |",
  "| W307 | 🟡 code+test 完成 21/21，deploy ⛔ HITL | c47479eb6（w307-install-gate branch，基於 d8cfcc468） | 2026-11-02 03:58 w307-install-gate.test.js 21/21 PASS（A1-A8 source 斷言含 desktop-arm reachability；B1-B6 stub DOM chooser：三掣/persist key/一次性 guard/triggerInstall 接線 |",
  "| W308-u1 | 🟡 code+test 完成 14/14，deploy ⛔ HITL | e39152dd5（w308-eye-view branch） | 04:28 PASS |",
  "| W308-u2 | 🟡 code+test 完成 11/11，deploy ⛔ HITL | 51dcb77a0（w308-eye-view branch） | 04:35 w308-auto-push.test.js 11/11 PASS（A1-A6 fake-timer 純邏輯、連敗 disarm＋誠實 error、fail-counter reset |",
  "| W309 | 🟢 完 wave | f6c5e4356 | 05:25 done |",
  "",
].join("\n");

const base = (rel) => `oldText not found in ${rel}. `;

describe("p3-199: a missed oldText gets a diagnosis, not a re-read order", () => {
  test("G1: still exact-match, and the dead-end sentence only survives when nothing is measurable", () => {
    const src = fs.readFileSync(path.join(REPO, "tool-handlers", "source-file-tools.js"), "utf8");
    // the matcher itself is untouched — this is a message change, not fuzzy patching
    expect(src).toContain("if (!currentContent.includes(oldText)) {");
    expect(src).toContain("const _diag = describePatchMismatch(currentContent, oldText);");
    // the old sentence is the fallback branch, not the only branch
    expect(src).toMatch(/\? `oldText not found in \$\{_rel\}\. \$\{_diag\}`/);
    // a near miss is still a miss: nothing is written on the diagnostic path
    expect(src).toContain("occurrences");
    expect(describePatchMismatch(LEDGER, "definitely not in this file at all")).toBe("");
  });

  test("G2: near misses are named — CRLF, NFC/NFD, NBSP, trailing space, indentation", () => {
    const crlf = "alpha\r\nbeta\r\ngamma\r\n";
    expect(describePatchMismatch(crlf, "beta\ngamma")).toContain("CRLF");

    const nfc = "caf\u00e9 au lait\nnext line here\n";
    expect(describePatchMismatch(nfc, "cafe\u0301 au lait")).toContain("Unicode normalisation");

    const nbsp = "step\u00a0one takes time\n";
    expect(describePatchMismatch(nbsp, "step one takes time")).toContain("invisible characters");

    const trail = "line one\nline two   \nline three\n";
    const trailMsg = describePatchMismatch(trail, "line one\nline two\nline three");
    expect(trailMsg).toContain("TRAILING whitespace");
    expect(trailMsg).toContain("line 1 of 4");

    const indent = "function f() {\n    const a = 1;\n}\n";
    expect(describePatchMismatch(indent, "function f() {\n  const a = 1;\n}")).toContain("INDENTATION");
  });

  test("G3: the real 20:14Z shape — a mid-line cut names the continuation", () => {
    // verbatim tail of the row DavidParker sent, cut at 「三掣」 + "\n"
    const sent =
      "| W307 | 🟡 code+test 完成 21/21，deploy ⛔ HITL | c47479eb6（w307-install-gate branch，基於 d8cfcc468） | 2026-11-02 03:58 w307-install-gate.test.js 21/21 PASS（A1-A8 source 斷言含 desktop-arm reachability；B1-B6 stub DOM chooser：三掣\n";
    const msg = describePatchMismatch(LEDGER, sent);
    expect(msg).toContain("stops MID-LINE at line 6");
    expect(msg).toContain("persist key");
    expect(msg).toContain("read_file_chunk { startLine:");
    expect(msg).toContain(TRAILER);
    // and it must not fall back to "read the file again"
    expect(msg).not.toContain("Read the file again");
  });

  test("G4: the real 18:59Z shape — names how much is still good and the exact char that differs", () => {
    const sent =
      "| W308-u2 | 🟡 code+test 完成 11/11，deploy ⛔ HITL | 51dcb77a0（w308-eye-view branch） | 04:35 w308-auto-push.test.js 11/11 PASS（A1-A6 fake-timer 純邏輯、连敗 disarm＋誠實 error、fail-counter reset |";
    const msg = describePatchMismatch(LEDGER, sent);
    expect(msg).toContain("It matched the file for");
    expect(msg).toContain("1 of your 1 line is still current");
    expect(msg).toContain("through line 8 of 10");
    expect(msg).toContain('diverged by 1 char: the file has "連" where your oldText has "连"');
    expect(msg).toContain("Patch against what is current");
    // a multi-line stale block reports how many lines survived
    const multi =
      "| W305 | 🟡 code+test 完成 8/8，deploy ⛔ HITL | c72ce66d9（w305 branch） | 02:40 PASS |\n| W999 | gone |";
    const multiMsg = describePatchMismatch(LEDGER, multi);
    expect(multiMsg).toContain("2 of your 2 lines are still current");
  });

  test("G5: the whole message fits the 600-char SDK error cap", () => {
    const sent = `${"x".repeat(300)}${"連敗 ".repeat(200)}`;
    const msg = describePatchMismatch(LEDGER, sent);
    expect(base("p.js").length + msg.length).toBeLessThan(SDK_ERROR_CAP);
    expect(describePatchMismatch(LEDGER, "連敗 ".repeat(400)).length).toBeLessThanOrEqual(470);
    // an over-budget diagnosis is clipped, but keeps the repeat warning
    const long = describePatchMismatch(LEDGER, `${LEDGER.slice(0, 120)}oops${"y".repeat(900)}`);
    expect(long.endsWith(TRAILER)).toBe(true);
  });

  test("G6: nothing measurable → empty string, so the caller keeps its old sentence", () => {
    expect(describePatchMismatch(LEDGER, "nope")).toBe("");
    expect(describePatchMismatch("", "anything at all here")).toBe("");
  });

  test("G7: runtime — a real miss returns base + diagnosis and touches nothing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3199-"));
    const target = path.join(dir, "PLAN.md");
    fs.writeFileSync(target, LEDGER, "utf8");
    const ex = new ToolExecutor({ dataDir: path.join(dir, "data"), projectRoot: dir });
    ex.devMode = true;

    const sent = "| W308-u2 | 🟡 code+test 完成 11/11，deploy ⛔ HITL | 51dcb77a0 | 连敗 disarm＋誠實 error |";
    const r = await ex._patchSourceFile(target, sent, "| W308-u2 | done |", "ledger update");
    expect(r.success).toBe(false);
    expect(r.error.startsWith("oldText not found in PLAN.md. ")).toBe(true);
    expect(r.error).toContain("It matched the file for");
    expect(r.error).toContain("then diverged");
    expect(r.error).toContain("read_file_chunk { startLine:");
    expect(r.error).not.toContain("Read the file again");
    expect(r.error.length).toBeLessThan(SDK_ERROR_CAP);
    expect(fs.readFileSync(target, "utf8")).toBe(LEDGER); // nothing written

    // near miss through the same arm: trailing whitespace is named, still no write
    const trail = "line one\nline two   \n";
    fs.writeFileSync(target, trail, "utf8");
    const r2 = await ex._patchSourceFile(target, "line one\nline two\n", "replaced\n", "trim");
    expect(r2.success).toBe(false);
    expect(r2.error).toContain("TRAILING whitespace");
    expect(fs.readFileSync(target, "utf8")).toBe(trail);

    // and the unmeasurable case keeps the legacy sentence (no regression)
    const r3 = await ex._patchSourceFile(target, "nope", "x", "nope");
    expect(r3.success).toBe(false);
    expect(r3.error).toContain("Read the file again with read_file_chunk");

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("G8: junk in, no throw; multi-MB files are skipped", () => {
    for (const bad of [undefined, null, 42, {}, [], "", "ok"]) {
      expect(() => describePatchMismatch(bad, bad)).not.toThrow();
      expect(describePatchMismatch(LEDGER, bad)).toBe("");
    }
    const huge = "z".repeat(4 * 1000 * 1000 + 10);
    expect(describePatchMismatch(huge, "not there")).toBe("");
    // alignment helper is exported for the divergence maths and stays O(n)
    expect(_align(LEDGER, "| W305 | 🟡 code+test 完成 8/8").prefix).toBeGreaterThan(0);
  });
});
