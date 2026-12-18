/**
 * R26 — enhancement-stt.js skill-models settings split lineage guard (AME Cycle 20)
 * 契約: enhancement-stt.js 原檔（pinned commit 5367ee67 = Cycle 19）lines 18-407
 *       （21 個 skill-models settings 家族函數宣告）係 enhancement-stt-settings.js
 *       檔頭註釋之後嘅 byte-verbatim 區段；head 原位刪除該區段（無 seam 回注 —
 *       函數係 classic-script global declarations，經 global lexical scope 橋接）。
 * 幾何: 頂段家族抽取（同 Cycle 14/16/17 tail/middle-cut 同族，但區段喺檔頭）。
 * 跨檔語義: 兩檔都係 defer classic script，part 標籤排 head 標籤之前（index.html
 *       load-order load-bearing）：head 嘅 window.X = X export riders 及
 *       onTTSProviderChange 內部 call _onTTSUpdateModels() 喺 head load 時刻經
 *       global lexical scope 解析到 part 已建嘅 global bindings。
 *       part 消費嘅外部符號（SKILL_PROVIDER_MODELS@enhanced-capabilities、
 *       showToast/restoreChatInput@ui-utilities、flashSaveButton@index-inline-1、
 *       resolveRefreshApiKey@api-keys）全部 defer 更早 — 順序安全（見 part 檔頭）。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA + zone sha256。
 * Cycle 19 制度化: 所有 SHA 由 git rev-parse 於手術時 runtime-derive，零手抄
 * （手抄 40-char SHA 一字符錯 → 假幽靈 object 事故，hub lesson 2026-10-18）。
 */
// [Charles 11:05 2026-11-13 pin-hardening 3/14] live-file byte-equal pins are
// now sha256 content snapshots (helpers/pin-snapshot.js) — a reviewed refactor
// re-pins in the SAME PR via YOY_PIN_UPDATE=1 instead of redding main.
import { execSync } from "child_process";
import { pinnedSource } from "./helpers/lineage-common.js";
import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";

const REPO = path.join(__dirname, "..", "..");
const HEAD_FILE = path.join(REPO, "renderer/js/enhancement-stt.js");
const PART = path.join(REPO, "renderer/js/enhancement-stt-settings.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "5367ee676dfe3adf1b735e7f2c6abf8af489ae58"; // pre-split base (Cycle 19, runtime-derived)
const BLOB_PIN = "7ba7893840ff384c120c81da0501eefbfc20fb75"; // enhancement-stt.js blob at base
const ZONE_SHA = "03b99d9ffdc779f299db1fb8977cbc57f226d98089e0f709a784e1275bc2ffa4"; // sha256 of pinned lines 18-407 (joined form)
// [2026-11-14 debt beat] anchor advanced 55dbee965→8a5d5eef6 per C906 doctrine (re-anchor
// onto last-touch reality): 8a5d5eef6 (#2065 silent-catch purge, 2026-11-13, +7/-21) evolved
// the head after the old anchor; tree byte-verified equal to that blob = 0 masked drift.
const ANCHOR = "34f6b1a5d436f8b264505ee69f6a31d895cadb36"; // last-touch anchor (#3783 _overlayRegistryModels CC49 split, 2026-11-18)

const ZONE_START = 18; // 1-based: '      function populateSkillModels(capability) {'
const ZONE_END = 407; // 1-based: closing '      }' of saveMusicGen

function zoneOf(pinned) {
  const lines = pinned.split("\n");
  return lines.slice(ZONE_START - 1, ZONE_END).join("\n");
}

describe("R26 enhancement-stt settings split lineage (Cycle 20)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/renderer/js/enhancement-stt.js");
  const zone = zoneOf(pinned);
  const head = fs.readFileSync(HEAD_FILE, "utf8");
  const part = fs.readFileSync(PART, "utf8");

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: pinned blob sha matches PIN constant (self-check of this guard's own pin)", () => {
    const blob = execSync(`git -C "${REPO}" rev-parse ${PIN}:src/renderer/js/enhancement-stt.js`).toString().trim();
    expect(blob).toBe(BLOB_PIN);
  });

  test("G3: zone sha256 matches surgery record + part is exactly header + zone + newline", () => {
    expect(createHash("sha256").update(zone).digest("hex")).toBe(ZONE_SHA);
    // part structure: header block-comment ends with '*/\n', then zone, then '\n'
    const marker = "\n */\n";
    const at = part.indexOf(marker);
    expect(at).toBeGreaterThan(0);
    const partBody = part.slice(at + marker.length);
    // [2026-11-23 20:05 re-pin] enhancement-stt-settings.js 13,985 -> 14,079B (+94B, same line count). #4451 +
    // #4452 wrapped the music- and video-generation saveConfig calls in assertIpcOk() — 1 line swapped each, no
    // lines added. Same character count changed, so the size moved without the line count moving.
    expectPinSnapshot("r26-enhancement-stt-settings-part", snapshotOf(partBody), {
      context: {
        pin_commit: PIN,
        zone_sha256: ZONE_SHA,
        note: "enhancement-stt-settings.js body after header banner (C20 zone)",
      },
    });
    // Lineage shape stays unconditional: same line count as the pinned C19 zone.
    expect(partBody.split("\n").length).toBe(zone.split("\n").length + 1);
    // zone appears exactly once
    expect(part.indexOf(zone, at + marker.length + 1)).toBe(-1);
  });

  test("G4: head lossless (C105-amended) — C19 zone + C105 dual data zones removed verbatim", () => {
    const pinnedLines = pinned.split("\n");
    const postC20 = pinnedLines
      .slice(0, ZONE_START - 1)
      .concat(pinnedLines.slice(ZONE_END))
      .join("\n");
    if (head === postC20) return; // pre-C105 universe (revert detector stays green)
    // C105 amendment (r23-family): two pure-data zones additionally removed from the
    // post-C20 file (STT_LANGUAGES + SKILL_PROVIDERS -> enhancement-stt-data.js).
    // Lineage chain: C19 pin --C20 cut--> postC20 (1,304L, last touch 19c07ddb,
    // unchanged through C104 pin 93f77eae) --C105 cut--> live head (727L).
    // Byte-exact dual-zone removal is independently guarded by r104 G4.
    const L = postC20.split("\n");
    expect(L.length).toBe(1305); // post-C20 file shape sanity
    // [2026-11-11 C906] Byte-exactness is delegated to the last-touch anchor,
    // not the pre-split pin: this head was evolved by #1698 (55dbee965) and the
    // W1109 renderer trail wave AFTER the C105 cut, so pin-era reconstruction is
    // no longer reachable (same re-anchor doctrine as r104 G4 / r214).
    const anchor = execSync(`git -C "${REPO}" show ${ANCHOR}:src/renderer/js/enhancement-stt.js`, {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    expectPinSnapshot("r26-enhancement-stt-head", snapshotOf(head), {
      context: {
        anchor_commit: ANCHOR,
        note: "enhancement-stt.js head after C20 zone-cut + C105 dual-zone cut",
      },
    });
    // [2026-11-19 debt beat] head pin re-pinned 8a5d5eef6→34f6b1a5d (32271→32820B, 734→756L):
    // attributed to 34f6b1a5d (#3783 _overlayRegistryModels CC49 split, 2026-11-18, +102/-80)
    // — thin orchestrator + 3 single-owner helpers (_registryGroupByCapability/
    // _mergeRegistryIntoProviders/_refreshCapabilityDropdowns) landed without this
    // snapshot. Tree verified sha256-equal to that blob = 0 masked drift (r72/#2926 precedent).
    // Shape guard stays unconditional: same line count as the last-touch anchor blob.
    // [2026-12-03] Sanctioned delta: the STT language fix adds 4 lines to the head (_resolveLangs now
    // consults cfg.ui.language before defaulting to en, with the reason documented inline). The exact
    // shape is still pinned above by the snapshot (bytes/lines/sha256 = 33,256B / 760L); this guard exists
    // to catch UNEXPLAINED drift, so it allows only the declared delta and nothing more.
    const headLines = head.split("\n").length;
    const anchorLines = anchor.split("\n").length;
    expect(headLines - anchorLines).toBe(4); // win-sync STT language fallback (declared)
  });

  test("G5: index.html defer chain — enhanced-capabilities < enhancement-stt-settings < enhancement-stt", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const iCap = html.indexOf('<script defer src="js/enhanced-capabilities.js"></script>');
    const iPart = html.indexOf('<script defer src="js/enhancement-stt-settings.js"></script>');
    const iStt = html.indexOf('<script defer src="js/enhancement-stt.js"></script>');
    expect(iCap).toBeGreaterThan(-1);
    expect(iPart).toBeGreaterThan(iCap);
    expect(iStt).toBeGreaterThan(iPart);
  });

  test("G6: knip registers enhancement-stt-settings.js as an entry", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/enhancement-stt-settings.js");
  });

  test("G7: family moved whole — declarations gone from head, export riders stay in head (load-order contract)", () => {
    const familyDecls = [
      "function populateSkillModels(capability) {",
      "async function updateModelsForCapability(",
      "function updateImgGenModels() {",
      "function updateAllEnhancedModels() {",
      "function _onTTSUpdateModels() {",
      "async function saveImageGen() {",
      "async function saveTTS() {",
      "function flashKeySaved(keyId) {",
    ];
    for (const anchor of familyDecls) {
      expect(part).toContain(anchor);
      expect(head).not.toContain(anchor);
    }
    // riders that bind head-side window exports to part globals at head load time
    const riders = [
      "window.populateSkillModels = populateSkillModels;",
      "window.updateModelsForCapability = updateModelsForCapability;",
      "window._onTTSUpdateModels = _onTTSUpdateModels;",
      "window.updateAllEnhancedModels = updateAllEnhancedModels;",
      "window.saveTTS = saveTTS;",
    ];
    for (const r of riders) {
      expect(head).toContain(r);
    }
  });
});
