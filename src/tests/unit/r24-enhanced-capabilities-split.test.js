/**
 * R24 — enhanced-capabilities.js split lineage guard (AME Cycle 17, 2026-10-18)
 * AMENDED AME C104 (2026-10-20): email-lang-lists.js head lost KB family L537-1106
 *   to email-lang-kb.js (see r103-email-lang-kb-split.test.js). G2/G7 re-based accordingly.
 * 契約: email-lang-lists.js 原檔（pinned commit d2c7f033）lines 1144-1605 係
 *       enhanced-capabilities.js 檔頭註釋之後嘅 byte-verbatim tail。
 * 幾何: tail-cut — banner「ENHANCED CAPABILITIES FUNCTIONS」起至 EOF（Cycle 14 式）。
 * 跨檔語義: 兩檔都係 defer classic script，enhanced-capabilities 緊跟
 *       email-lang-lists 載入 — tail 嘅 export riders 喺 load time 經 global
 *       lexical scope 綁 head 函數（順序 load-bearing，唔係 runtime 先至用）。
 * SKILL_PROVIDER_MODELS 消費者（enhancement-stt.js / api-keys.js）全部
 *       runtime（post-DCL）取值，api-keys 本身載得早 — defer 鏈全評級後不變語義。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA。
 *
 * [Charles 11:05 2026-11-13 pin-hardening 2/14] G2/G3 由 byte-equal 改為
 * sha256 內容快照（helpers/pin-snapshot.js）。合法重構可以喺同一 PR 用
 * YOY_PIN_UPDATE=1 re-pin；意外漂移照樣紅（bytes/lines/sha 三重比對）。
 * 結構斷言（G4-G7）無條件，唔受快照更新影響。
 */
import { describe, it, expect } from "vitest";
import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";
import { pinnedSource, tailBody } from "./helpers/lineage-common.js";

const REPO = path.join(__dirname, "..", "..");
const HEAD_FILE = path.join(REPO, "renderer/js/email-lang-lists.js");
const TAIL = path.join(REPO, "renderer/js/enhanced-capabilities.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "d2c7f03396a11e376b3419e6428afadd9a466d62"; // pre-split last-touch commit

const CUT_START = 1144; // banner line (pinned numbering)
const CUT_END = 1605; // last line of pinned file

describe("R24 enhanced-capabilities split lineage (Cycle 17)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/renderer/js/email-lang-lists.js");
  const pinnedLines = pinned.split("\n");
  const head = fs.readFileSync(HEAD_FILE, "utf8");
  const tail = fs.readFileSync(TAIL, "utf8");

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: head matches the sha256 pin (C104 KB zone-cut L537-1106 → email-lang-kb.js; C751 baseline 9eb373ffa)", () => {
    // AME C104 (2026-10-20): KB family moved to email-lang-kb.js.
    // head = pinned lines 1-536 + lines 1107-1143 (post-zone riders kept).
    // [C751 2026-11-07] 9eb373ffa (I68 Ivan, whisper CJK anti-hallucination U03) drifted the
    // head post-PIN: _CJK_RE single→two-line (kana/hangul ranges) + 2 blank-line removals.
    // Baseline for the pin is that sanctioned blob.
    // [Charles 11:05 2026-11-13] Content pin is now a sha256 snapshot so a reviewed
    // refactor of the head re-pins in the SAME PR instead of redding main.
    // [2026-11-14 single-owner] the extra `git show 9eb373ffa` baseline exec +
    // hand-rolled line-count guard were a duplicate of the snapshot's own
    // lines/sha256 fields (bytes/lines/sha triple) — retired, not re-encoded.
    // [2026-11-23 20:05 re-pin] email-lang-lists.js 22,026 -> 22,031B (-3L). #4452 (ebd3ebed9) wrapped the email
    // saveChannel call in assertIpcOk() and joined a prettier-split console.warn onto one line. Declared, inspected
    // line-by-line: no behaviour change beyond surfacing {success:false}. Twin pin r103 re-pinned in the same commit.
    // [2026-11-23 21:05 re-pin audit, row OPS lineage-pins-r24-repin] re-measured at origin/main b2b632829:
    //   head 22,026B/594L/2dbefce7… -> 22,031B/591L/e4eb226a…  (+5B, -3L).
    //   Attribution (git log 9eb373ffa..HEAD -- src/renderer/js/email-lang-lists.js): exactly ONE commit,
    //   #4452 ebd3ebed9, numstat 2/5. Hunk bytes: +36 (saveChannel -> assertIpcOk wrap) -31 (console.warn
    //   line-join) = +5B; lines -3. Nothing else touched the head after the ff2840be4 pin -> arithmetic closes,
    //   zero amendments declared.
    expectPinSnapshot("r24-enhanced-capabilities-head", snapshotOf(head), {
      context: {
        baseline_commit: "9eb373ffa",
        pin_commit: PIN,
        note: "head of email-lang-lists.js after C104 zone-cut; baseline blob 9eb373ffa",
      },
    });
  });

  test("G3: tail body matches the sha256 pin (lineage: pinned lines 1144-1605)", () => {
    const pinnedTail = pinnedLines.slice(CUT_START - 1, CUT_END).join("\n") + "\n";
    const body = tailBody(tail);
    expectPinSnapshot("r24-enhanced-capabilities-tail", snapshotOf(body), {
      context: {
        pin_commit: PIN,
        pinned_lines: "1144-1605",
        note: "enhanced-capabilities.js body after header banner",
      },
    });
    // [2026-11-23 21:05 re-pin audit, row OPS lineage-pins-r24-repin] tail pin 15,606B/462L/9d4ab468…
    // verified unchanged since #4212. Dump-and-diff (pinned slice d2c7f033 L1144-1605 vs live body):
    // 3 hunks, all inside SKILL_PROVIDER_MODELS, bytes only. Attribution (166ca116d..HEAD):
    // #4212 db6efdd32 7/7 + 954dba568 2/2 = +9/-9 -> +347B, 0L. Both already re-pinned at their own commit;
    // no new amendment here.
    // Structural drift guard stays unconditional: same line count as the pinned slice.
    expect(body.split("\n").length).toBe(pinnedTail.split("\n").length);
  });

  test("G4: index.html defer chain — email-lang-lists < enhanced-capabilities < enhancement-stt", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const iHead = html.indexOf('<script defer src="js/email-lang-lists.js"></script>');
    const iTail = html.indexOf('<script defer src="js/enhanced-capabilities.js"></script>');
    const iStt = html.indexOf('<script defer src="js/enhancement-stt.js"></script>');
    expect(iHead).toBeGreaterThan(-1);
    expect(iTail).toBeGreaterThan(iHead);
    expect(iStt).toBeGreaterThan(iTail);
  });

  test("G5: knip registers enhanced-capabilities.js as an entry", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/enhanced-capabilities.js");
  });

  test("G6: tail families moved whole — gone from head", () => {
    const family = [
      "function openExternal(url) {",
      "function filterModelsForCapability(capabilityId, models) {",
      "const SKILL_PROVIDER_MODELS = {",
      "async function _enhanceSkillsFromRegistry() {",
      "// ── Window exports for HTML onclick access ──",
      "// ── Auto-export to window (for cross-file scope sharing) ──",
    ];
    for (const anchor of family) {
      expect(tail).toContain(anchor);
      expect(head).not.toContain(anchor);
    }
  });

  test("G7: head keeps core families + riders bind head symbols from tail (load-order contract)", () => {
    // core email/memory/kb/speech families stay in head
    const kbPart = fs.readFileSync(path.join(REPO, "renderer/js/email-lang-kb.js"), "utf8");
    for (const anchor of [
      "async function saveEmail() {",
      "function stripForSpeech(raw) {",
      "function _sanitizeTTSText(text, lang) {",
      // kbScanNow moved to email-lang-kb.js in AME C104 — asserted below
      "async function loadMemoryStats() {",
      "window.showTab = (tab) => {",
      "const originalLog = console.log;",
    ]) {
      expect(head).toContain(anchor);
      expect(tail).not.toContain(anchor);
    }
    // C104 migration: KB family lives in email-lang-kb.js (loads between head and tail)
    expect(kbPart).toContain("async function kbScanNow() {");
    expect(head).not.toContain("async function kbScanNow() {");
    // export riders now live in tail and reference head functions at load time
    for (const rider of [
      "window.saveEmail = saveEmail;",
      "window.stripForSpeech = stripForSpeech;",
      "window.kbScanSource = kbScanSource;",
    ]) {
      expect(tail).toContain(rider);
      expect(head).not.toContain(rider);
    }
  });
});
