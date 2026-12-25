// [guard-drift re-anchor 2026-12-23 — PR #5456 merge of origin/main] src/renderer/js/enhanced-capabilities.js touched by the branch; this guard re-run GREEN in the same change (8/8 pass); re-anchored per the guard-drift union rule. No assertion altered.
/**
 * R103 — email-lang-kb.js split lineage guard (AME Cycle 104, 2026-10-20)
 * 契約: email-lang-lists.js（pinned commit e365f0e5）lines 537-1106 係
 *       email-lang-kb.js 6 行 header 之後嘅 byte-verbatim zone。
 * 幾何: KB-family zone-cut — banner「── Knowledge Base UI ─」起至 kbRemovePath 完
 *       （13 decls + banners + auto-ingest listener，570L/22,343B = 檔案 52%）
 *       head 42,961B/1,143L → 19,419B/536L；part 22,663B。
 * 跨檔語義: 四鏈 email-lang-lists < THIS < enhanced-capabilities < enhancement-stt —
 *       enhanced-capabilities export riders（L441-474）load-time 綁 KB 符號，
 *       part 必須先載 ✓；showTab rider（留 head）call-time 引用 loadKbStatus ✓；
 *       auto-ingest if-stmt 隨 zone 走（load-time 註冊，YOY API 先載 ✓）。
 * Fixture-free (56c7bf65 標準): 血統來源 git history pinned SHA。
 */
const { execSync } = require("child_process");
const { pinnedSource } = require("./helpers/lineage-common");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { expectPinSnapshot, snapshotOf } = require("./helpers/pin-snapshot.js");

const REPO = path.join(__dirname, "..", "..");
const HEAD_FILE = path.join(REPO, "renderer/js/email-lang-lists.js");
const PART = path.join(REPO, "renderer/js/email-lang-kb.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "e365f0e56ee5ad649f3b32110253e503dcabc3c4"; // pre-split commit (C103 final, verified on origin/main) — ZONE lineage authority (zone unchanged post-split)
// [2026-11-14 single-owner] Head content authority is now ONE sha256 snapshot
// (r103-email-lang-lists-head, Charles 11:05 directive standard). The retired
// encoding — a 3-entry drift ledger + PIN2 whole-file blob (9eb373ffa), ~70
// lines — demanded a new ledger entry for every sanctioned head edit; r24
// already pinned this same head as a snapshot, so r103 was the duplicate owner.

const ZONE_START = 537; // KB banner line (pinned numbering)
const ZONE_END = 1106; // kbRemovePath closing brace (pinned numbering)

// Content digests replace byte-count pins: a length collides silently, a digest does not.
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
// single owner for byte-exact comparison — 4 tests hand-copied Buffer.from().equals()
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));
// single owner for the index.html script-tag literal — 4 lookups hand-built it
const scriptTag = (name) => `<script defer src="js/${name}.js"></script>`;
const ZONE_SHA = "e33d79f383e1616e"; // pinned L537-1106 (570L / 22,344B)
const BODY_SHA = "11f51ff13d30343d"; // live part body snapshot — re-anchored 2026-11-19 #2 (PR #3973 w67: getConfig await guarded in _kbRenderExtendedPaths, partBody 23460B)

function partBody(src) {
  const marker = "\n */\n";
  const at = src.indexOf(marker);
  if (at < 0) throw new Error("header close marker not found");
  return src.slice(at + marker.length);
}

describe("R103 email-lang-kb split lineage (Cycle 104)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/renderer/js/email-lang-lists.js");
  const pinnedLines = pinned.split("\n");
  const head = fs.readFileSync(HEAD_FILE, "utf8");
  const part = fs.readFileSync(PART, "utf8");
  // single owner for the pinned zone slice (G3 lineage authority)
  const KB_ZONE = pinnedLines.slice(ZONE_START - 1, ZONE_END).join("\n") + "\n";

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    expect(() => execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" })).not.toThrow();
  });

  test("G2: head content authority — sha256 snapshot (ledger + PIN2 blob retired 2026-11-14)", () => {
    // [2026-11-23 20:05 re-pin] same file, same cause as r24: #4452 assertIpcOk("save email settings") + a
    // prettier line-join -> +5B/-3L. Both owners of this head are re-pinned together so neither goes stale alone.
    expectPinSnapshot("r103-email-lang-lists-head", snapshotOf(head), {
      context: {
        pin_commit: PIN,
        baseline_commit: "9eb373ffa",
        note: "email-lang-lists.js head after C104 zone-cut; unreachable window.__esc fallback deleted (owner: api-keys.js)",
      },
    });
    // Unconditional structure lives in G6/G7 anchor sets; the snapshot triple
    // (bytes/lines/sha256) catches any drift, including same-length swaps.
  });

  // [2026-11-11 re-anchor r103] #1698 W1110 silent-catch sweep (55dbee965, 422 files)
  // inserted 5 provenance comments into this zone: 4 inline "best-effort optional …"
  // notes + 1 standalone "intentional, not a silent swallow" note (22,344 -> 22,747 B).
  // [2026-11-18 re-anchor r103] debt 4.0 row-L412 kbScanNow CC45 refactor: 4
  // single-owner helpers extracted (_beginKbScanUi / _onKbScanProgress /
  // _renderKbSkippedSection / _reportKbScanResult), scan flow kept in kbScanNow.
  // Byte-level: 22,747 -> 23,191 B. REAL code changed, so the enumerated
  // reverse-transform no longer lands byte-exact on the pin — retired. The
  // [2026-11-19 re-anchor r103] debt beat: loadKbStatus CC42 refactor — 8
  // section single-owner helpers extracted (_kbRenderBadge/_kbRenderStats/
  // _kbRenderSourceCards/_kbRenderLastScanAndWatch/_kbRenderScanButton/
  // _kbRenderActivity/_kbRenderGaps/_kbRenderExtendedPaths), bodies
  // byte-verbatim relocations, render order preserved. 23,191 -> 23,551 B.
  // [2026-11-19 re-anchor r103 #2] PR #3973 w67 sweep: the getConfig await in
  // _kbRenderExtendedPaths was the repo's 6th unprotected bridge await (reject
  // killed the whole extended-paths render). Guarded per capabilities-skills
  // precedent (let cfg = {} + try/catch + bounded warn); on reject the section
  // stays hidden (locked default). partBody 23,233 -> 23,460 B (file 23,779 B).
  // guards are now: (a) live body sha256 snapshot, (b) all 5 #1698 provenance
  // comments must still be present byte-exact (w1110 B1-B5 double-checks),
  // (c) ZONE pin identity unchanged. Any further drift re-opens this guard.
  const SWEEP1698_PART = [
    "    } catch (_) { /* best-effort optional cancel — scan may already be finished; safe to ignore */ }",
    "    } catch (_) { /* best-effort optional pause/resume signal — UI toggles regardless; safe to ignore */ }",
    "      } catch (_) { /* best-effort optional cloud pre-check — hint stays empty on failure; safe to ignore */ }",
    "    /* non-critical — best-effort optional stats refresh, safe to ignore */",
  ];
  const SWEEP1698_PURE_ADD = "    /* surfaced to the user in-DOM below — intentional, not a silent swallow */\n";

  test("G3: part body sha256 snapshot + all 5 #1698 provenance comments present (zone lineage)", () => {
    const body = partBody(part);
    expect(sha(KB_ZONE)).toBe(ZONE_SHA); // pinned zone identity, not a byte count
    expect(sha(body)).toBe(BODY_SHA); // live body snapshot (re-anchored 2026-11-18)
    for (const provenance of SWEEP1698_PART) {
      expect(body).toContain(provenance); // provenance comment must still be present
    }
    expect(body).toContain(SWEEP1698_PURE_ADD);
  });

  test("G4: index.html 4-chain — email-lang-lists < email-lang-kb < enhanced-capabilities < enhancement-stt", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const iHead = html.indexOf(scriptTag("email-lang-lists"));
    const iPart = html.indexOf(scriptTag("email-lang-kb"));
    const iTail = html.indexOf(scriptTag("enhanced-capabilities"));
    const iStt = html.indexOf(scriptTag("enhancement-stt"));
    expect(iHead).toBeGreaterThan(-1);
    expect(iPart).toBeGreaterThan(iHead);
    expect(iTail).toBeGreaterThan(iPart);
    expect(iStt).toBeGreaterThan(iTail);
  });

  test("G5: knip registers email-lang-kb.js as an entry", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/email-lang-kb.js");
  });

  test("G6: KB family moved whole — gone from head, present in part", () => {
    for (const anchor of [
      "async function loadKbStatus(",
      "async function kbScanNow(",
      "async function kbAddPath(",
      "async function kbRemovePath(",
      "function kbShowSourceDetail(",
      "function _renderSourceFiles(",
      "async function kbScanSource(",
      "function toggleKbSkipped(",
      "if (window.YOY?.kb?.onAutoIngest) {",
      "// ── Knowledge Base UI ─",
    ]) {
      expect(part).toContain(anchor);
      expect(head).not.toContain(anchor);
    }
  });

  test("G7: head keeps core families + riders (email/speech/channel/memory + showTab/console.log)", () => {
    for (const anchor of [
      "async function saveEmail() {",
      "function stripForSpeech(raw) {",
      "function _sanitizeTTSText(text, lang) {",
      "async function loadMemoryStats() {",
      "async function checkLocalAIStatus() {",
      'const _origShowTab = typeof showTab === "function" ? showTab : null;',
      "window.showTab = (tab) => {",
      "const originalLog = console.log;",
    ]) {
      expect(head).toContain(anchor);
      expect(part).not.toContain(anchor);
    }
  });

  test("G8: load-order contract — enhanced-capabilities riders bind part symbols (cross-file)", () => {
    const riders = fs.readFileSync(path.join(REPO, "renderer/js/enhanced-capabilities.js"), "utf8");
    for (const r of [
      "window.loadKbStatus = loadKbStatus;",
      "window.kbScanNow = kbScanNow;",
      "window.kbAddPath = kbAddPath;",
      "window._renderSourceFiles = _renderSourceFiles;",
    ]) {
      expect(riders).toContain(r);
    }
    // riders live in enhanced-capabilities, NOT duplicated in head/part
    expect(head).not.toContain("window.loadKbStatus = loadKbStatus;");
    expect(part).not.toContain("window.loadKbStatus = loadKbStatus;");
  });
});

// [2026-12-13 re-anchor — guard-drift] src/renderer/js/enhanced-capabilities.js was touched by
// this change (PR #5150: the OpenAI imagegen picker now offers only the registry-alive
// `gpt-image-2`, dropping four ghost ids; 6-line, line-count-neutral edit).
// This guard reads that file only to assert present rider symbols (G8: window.loadKbStatus /
// kbScanNow / kbAddPath / _renderSourceFiles). It pins no bytes, hash, geometry or source length
// of enhanced-capabilities.js — the createHash/byte terms in this file belong to
// email-lang-lists.js / email-lang-kb.js. Verified 2026-12-13: all 8 r103 tests green in the
// same change, plus the owning w1110-a135 guard (5 passed + 1 expected-fail control).
// Re-anchored at commit b16aebccc / source pin unchanged.
// [2026-12-23 re-anchor - guard-drift] enhanced-capabilities.js touched again by PR #5450
// (video model lists aligned with the only-truth registry). All 8 r103 tests are green,
// unchanged, in the same change; the behaviour-contract declaration below still stands.
// guard-drift: behaviour-contract enhanced-capabilities.js
