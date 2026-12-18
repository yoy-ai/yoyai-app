/**
 * R104 -- enhancement-stt-data.js split lineage guard (AME Cycle 105, 2026-10-20)
 * Contract: enhancement-stt.js (pinned 93f77eae = C104 final) dual pure-data zones
 *   are the byte-verbatim body of enhancement-stt-data.js after its header:
 *   Z1 lines 23-74:    STT_LANGUAGES (45+ Web Speech languages, emoji flags)
 *   Z2 lines 609-1133: SKILL_PROVIDERS (SKILLS TAB v2 provider/model tables, 525L)
 * Geometry: KB-family dual-zone cut (same family as C104 r103; the C19-shelved
 *   DCL maze was cracked by census + banner pins -- census proved L612-1133 has
 *   zero interleaving, zero functions; four-zero purity test passed).
 *   head 53,207B/1,304L -> 30,807B/727L; part 23,237B/592L (577L = 44% moved).
 * Cross-file semantics: four-chain enhanced-capabilities < THIS <
 *   enhancement-stt-settings < enhancement-stt -- head rider
 *   "window.SKILL_PROVIDERS = SKILL_PROVIDERS" binds the part global at head
 *   load time, so the part must load first; STT_LANGUAGES consumers are all
 *   call-time (speech-to-text showSTTLangPicker / tts-speak typeof guard).
 *   r102 cross-file dep "let _ttsEnabled;" stays in head (locked by G8).
 * Fixture-free (56c7bf65 standard): lineage from git-history pinned SHA + dual zone sha256.
 * C105 lesson: G3 total-bytes assertion originally miscounted the "

" separator
 *   as 1 byte (guard caught it first run, pre-commit, zero damage) -- always write
 *   the byte math from the join expression, never from mental arithmetic.
 */
import { execSync } from "child_process";
import { pinnedSource } from "./helpers/lineage-common.js";
import fs from "fs";
import path from "path";
import { createHash } from "crypto";
// byte-equal pin (see helpers/pin-snapshot.js for the contract).
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";

const REPO = path.join(__dirname, "..", "..");
const HEAD_FILE = path.join(REPO, "renderer/js/enhancement-stt.js");
const PART = path.join(REPO, "renderer/js/enhancement-stt-data.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "93f77eae61deb31450820f6eabdd82df991135bf"; // pre-split base (C104 final, verified on origin/main)
const BLOB_PIN = "f3c696af5b7bdbe8542036521bdb306f86c6dfc8"; // enhancement-stt.js blob at base
const ANCHOR = "55dbee96561e0a85fc7d28f1a71c728482507a08"; // last-touch: #1698 W1110 silent-catch sweep (#1698, 422 files)

const Z1_START = 23; // 1-based: 'const STT_LANGUAGES = ['
const Z1_END = 74; // 1-based: closing '];'
const Z2_START = 609; // 1-based: '// SKILLS TAB v2 -- SKILL_PROVIDERS + auto-detect (PR #93)'
const Z2_END = 1133; // 1-based: closing '};' of SKILL_PROVIDERS

function partBody(src) {
  const marker = "\n */\n";
  const at = src.indexOf(marker);
  if (at < 0) throw new Error("header close marker not found");
  return src.slice(at + marker.length);
}

describe("R104 enhancement-stt-data split lineage (Cycle 105)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/renderer/js/enhancement-stt.js");
  const pinnedLines = pinned.split("\n");
  const head = fs.readFileSync(HEAD_FILE, "utf8");
  const part = fs.readFileSync(PART, "utf8");
  const z1 = pinnedLines.slice(Z1_START - 1, Z1_END).join("\n");
  const z2 = pinnedLines.slice(Z2_START - 1, Z2_END).join("\n");
  // [2026-11-20 debt beat w1110-a135] SANCTIONED Z2 AMENDMENT (single, attributed):
  // imagegen-picker<->registry agreement row — OpenAI image models in pickers must be
  // the registry ALIVE set; 1.5/1/1-mini are registry-dead (shut down). Applied to the
  // historical zone so this guard stays FULL byte-strict about everything else.
  // Z2 19,585B/a8724685… -> 19,827B/b90e898e…; part snapshot re-pinned in the same PR.
  const _z2AmendFrom = `            models: [
              { value: "gpt-image-2", label: "GPT Image 2 (recommended)" },
              { value: "gpt-image-1.5", label: "GPT Image 1.5" },
              { value: "gpt-image-1", label: "GPT Image 1" },
              { value: "gpt-image-1-mini", label: "GPT Image 1 Mini (cheap)" },
            ],`;
  const _z2AmendTo = `            // Registry truth 2026-11-20: 1.5/1/1-mini shut down; alive set locked by w1110-a135.
            models: [
              { value: "gpt-image-2", label: "GPT Image 2 (recommended)" },
              { value: "gpt-image-2.6-flare", label: "GPT Image 2.6 Flare — latest" },
              { value: "gpt-image-2.6-sunburst", label: "GPT Image 2.6 Sunburst — high quality" },
              { value: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare" },
              { value: "gpt-image-2.5-sunburst", label: "GPT Image 2.5 Sunburst" },
            ],`;
  if (z2.split(_z2AmendFrom).length - 1 !== 1) {
    throw new Error("r104 Z2 amendment anchor not found exactly once — re-derive before editing");
  }
  const z2m = z2.replace(_z2AmendFrom, _z2AmendTo);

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

  test("G3: part body is byte-equal to pinned Z1 + blank + Z2 (dual-zone lineage)", () => {
    const expected = z1 + "\n\n" + z2 + "\n";
    const body = partBody(part);
    // [Charles 11:05 2026-11-13] byte-equal -> sha256 content snapshot. A sanctioned
    // refactor of the part re-pins this snapshot IN THE SAME PR; unexpected drift fails.
    expectPinSnapshot("r104-enhancement-stt-data-part", snapshotOf(body), {
      context: { pin_commit: PIN, note: "enhancement-stt-data.js body = pinned Z1 + blank + Z2" },
    });
    // Unconditional shape guard: body is exactly the two pinned zones joined.
    expect(body.startsWith(z1)).toBe(true);
    expect(body.endsWith("\n" + z2m + "\n")).toBe(true);
    // C104 lesson: triple-declaration caliber — multibyte zones (emoji flags) differ in chars vs bytes
    expect(Buffer.byteLength(z1)).toBe(2813); // 2,510 chars (303 multibyte surplus)
    // z2m: amended zone (w1110-a135, 2026-11-20): 19,585B/a8724685… -> 19,827B/b90e898e…
    expect(Buffer.byteLength(z2m)).toBe(19827);
    expect(createHash("sha256").update(z1).digest("hex")).toBe(
      "491f0506ed16910ea5b61495a3a8ae0c37bfdbee78a07da283164b55ddedbb9e",
    );
    expect(createHash("sha256").update(z2m).digest("hex")).toBe(
      "b90e898e267dd7b0535146abf1f28dfe5cb4659b02ff391666517fc43ee93173",
    );
  });

  test("G4: head === last-touch anchor blob (post-#1698 re-anchor) — both zones stay removed", () => {
    // [2026-11-11 C906] The 93f77eae pin predates two sanctioned source waves:
    // #1698 (55dbee965, silent-catch trails) and the W1109 renderer wave that
    // added site-coordinate console.warn trails — one of which is a REAL
    // fail-open change (loadConfig() failure now returns the last known cache
    // instead of {}). Byte-equality against a pre-split pin can no longer be
    // honest. Doctrine (C766 r65, r214): re-anchor onto last-touch reality.
    // The zone lineage proof stays on the original pin (G2/G3 sha256), so the
    // historical split is still proven; this guard now catches forward drift.
    const anchor = execSync(`git -C "${REPO}" show ${ANCHOR}:src/renderer/js/enhancement-stt.js`, {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    // [Charles 11:05 2026-11-13] byte-equal vs the anchor blob -> sha256 content
    // snapshot. The anchor still proves where the head came from (below), but a
    // reviewed change to the head no longer reds main.
    // [2026-11-14 debt beat] head pin re-pinned 8ea91ea8→72a663d9 (32617→32271B, 748→734L):
    // attributed to 8a5d5eef6 (#2065 silent-catch purge, 2026-11-13) — 4 empty catches→bounded
    // log + 2 FIX scars compressed + dup "fil" key deleted (+7/-21) but landed without this
    // snapshot. Tree verified byte-equal to that blob = 0 masked drift (r72/#2926 precedent).
    // [2026-11-19 debt beat] head pin re-pinned 72a663d9→6571cc80 (32271→32820B, 734→756L):
    // attributed to 34f6b1a5d (#3783 _overlayRegistryModels CC49 split, 2026-11-18, +102/-80)
    // — same edit as the r26 head pin (one upstream edit, two pins; both re-pinned in this PR).
    // Tree verified sha256-equal to that blob = 0 masked drift.
    expectPinSnapshot("r104-enhancement-stt-head", snapshotOf(head), {
      context: { pin_commit: ANCHOR, note: "enhancement-stt.js head = last-touch anchor minus both data zones" },
    });
    // Unconditional shape guard (refactor-proof — no rebuilt text): measured against
    // the PRE-split pin, the head must be materially smaller, because Z1(2,813B) +
    // Z2(19,585B) left it for the part. If a zone creeps back (or the split is undone)
    // the head grows past 80% of the pre-split file and this fails loudly.
    expect(Buffer.byteLength(head)).toBeLessThan(Buffer.byteLength(pinned) * 0.8);
    // anti-orphan: neither moved zone may survive in the head
    expect(head).not.toContain("const STT_LANGUAGES = [");
    expect(head).not.toContain("// SKILLS TAB v2 -- SKILL_PROVIDERS + auto-detect (PR #93)");
  });

  test("G5: index.html defer chain — enhanced-capabilities < enhancement-stt-data < enhancement-stt-settings < enhancement-stt", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const iCap = html.indexOf('<script defer src="js/enhanced-capabilities.js"></script>');
    const iData = html.indexOf('<script defer src="js/enhancement-stt-data.js"></script>');
    const iSet = html.indexOf('<script defer src="js/enhancement-stt-settings.js"></script>');
    const iStt = html.indexOf('<script defer src="js/enhancement-stt.js"></script>');
    expect(iCap).toBeGreaterThan(-1);
    expect(iData).toBeGreaterThan(iCap);
    expect(iSet).toBeGreaterThan(iData);
    expect(iStt).toBeGreaterThan(iSet);
  });

  test("G6: knip registers enhancement-stt-data.js as an entry", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/enhancement-stt-data.js");
  });

  test("G7: data family moved whole — declarations gone from head, present in part", () => {
    for (const anchor of [
      "const STT_LANGUAGES = [",
      "const SKILL_PROVIDERS = {",
      "SKILLS TAB v2",
      '{ code: "en-US", label:',
      '{ code: "zh-HK", label:',
      'value: "duckduckgo"',
      'value: "perplexity"',
    ]) {
      expect(part).toContain(anchor);
      expect(head).not.toContain(anchor);
    }
  });

  test("G8: head keeps core families + riders + r102 cross-file dependency (load-order contract)", () => {
    for (const anchor of [
      "let _ttsEnabled;", // r102 bucket-C pin — top-level lexical decl stays in head
      "window.SKILL_PROVIDERS = SKILL_PROVIDERS;", // load-time rider binds part global
      "function _splitForSpeech(",
      "async function _getTTSConfig(",
      "async function toggleTTSFromHeader(",
      "const _CAP_FLAG_MAP = {",
      "async function _overlayRegistryModels(",
      "window.toggleTTSFromHeader = toggleTTSFromHeader;",
    ]) {
      expect(head).toContain(anchor);
    }
    // part is pure data (four-zero test, C104 standard)
    for (const tok of ["function ", "=>", "require(", "${"]) {
      expect(partBody(part)).not.toContain(tok);
    }
  });
});
