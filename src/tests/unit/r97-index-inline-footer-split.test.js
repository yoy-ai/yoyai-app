/**
 * R97 — index-inline-footer.js split lineage guard (AME Cycle 98, 2026-10-20)
 * 契約: index-inline-1.js 原檔（pinned commit f5f2339b）zone Z2-FOOTER
 *       (L791-935, 145 行, 6,897B) byte-verbatim 搬去 js/index-inline-footer.js
 *       （3 行 header + zone）。同一 commit 刪除 L91 死宣告
 *       `let _streamContent = null;`（26B — C97 AST 判決：零消費者，
 *       10 個 reference 全部綁 wrapper L802 版本；唔刪會同 zone 搬遷後
 *       嘅 part 頂層 decl 撞名 → SyntaxError already declared）。
 * 幾何: middle zone-cut — DCL wrapper 內 footer 家族區（closureDeps=0，
 *       c97 五步偵察 + c98 final-recon 獨立複核實證）抽出做純 top-level
 *       declarations（無 IIFE，C96 families 模式），global lexical bindings
 *       俾 consumers call-time 解析（head DCL callbacks + index-tail/ui-utilities
 *       typeof 軟呼叫 — 後者本來就係 no-op，語義不變）。
 * 跨檔語義: part 係非 defer classic script，插 index-inline-families 之後、
 *       ui-utilities/index-inline-2 之前。zone 代碼引用 _streamText/
 *       _streamTTSBuffer/_streamTTSActive（i1 module scope decls，留守 head）
 *       — classic-script global lexical 共享，DOMContentLoaded 最後先 fire。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA。
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// [2026-12-08 re-pin, David — Chat Link OFF for launch, Boss directive 2026-12-07]
// index-inline-1.js byte move: the 2-line comment above `initYOYLink();` (the
// "DISABLED FOR LAUNCH (Option A)" / "Re-enable: ..." pair) became 5 lines that say
// where the flag really lives (src/chatroom-init.js, not main.js). Comment-only; no
// statement, no binding, no call added or removed.
// Declared in ONE place: helpers/lineage-common.js CC59_SWAPS `cc59#2` from-array is
// re-based onto the 5 new lines, so cc59Unlift keeps matching exactly once and the
// pin-era byte-compare below (headPin) is unchanged. `cc59#1` holds the same text in
// its to-array and is untouched. r96 / r99 consume the same shared cc59Unlift and stay
// green with no edit of their own. Declared, not dodged.
//
// [hugo debt-c3 t4 2026-11-13] the 8 seam/normalize helpers below were byte-variants of
// helpers/lineage-common.js (dup 8 -> 0 in-file): expandSeam4/seam8ReverseHead/
// applySeam7/applySeam4/pinnedSource/bridgeNormalize/normalize07c3/u243Normalize now
// imported verbatim from the shared module (same lift as r99 t2/t3). r96 keeps its own
// variants until its tick. pinnedSource is parameterised: (REPO, PIN).
const {
  expandSeam4,
  seam8ReverseHead,
  u243Normalize,
  applySeam4,
  applySeam7,
  bridgeNormalize,
  normalize07c3,
  pinnedSource,
  pinEra,
  same,
  reverseBestEffortSweep,
  cc59Unlift,
} = require("./helpers/lineage-common");

// ── [u243 seam-4 G3b re-base] reverse expansion: live head -> pin-era form ──
// Expands the seam-4 stub back into the pinned WD zone, re-inserts the UC/KB
// block and the CS (config-saved) block, and de-bridges the watchdog call.
// Content-anchored; missing anchors = no-op (older pins simply don't have them).
// ── end seam-4 reverse-expansion helper ──

// ── [u243 seam-4 re-base] content-anchored collapse of the seam-4 head edits ──
// seam-4 (commit a0b03c789) lifted WD (stream-silence watchdog) + CS (config-saved
// model refresh) + UC (updateClock) + KB (keyboard shortcuts) into
// index-inline-stream-watchdog.js and bridged the watchdog call via window.
// This reverse-applies those edits to a pin-era line array so guards can still
// byte-compare against the live head. Idempotent: absent anchors = no-op.
// [W1110 seam-8 re-base 2026-11-11] #1698 silent-catch sweep annotated 5 empty/silent
// catches in the index-inline-1.js head region (comment-only, zero behaviour change).
// Reverse-map live -> pin-era form before the byte-compare. Same contract as
// normalize07c3/w1110Normalize: exact-string, content-anchored — a future edit in
// these regions fails loudly instead of silently normalizing.

// ── end seam-4 re-base helper ──

const vm = require("vm");
const { reverseHead, reverseStreamChunk, reverseRelayListeners } = require("./helpers/u243-replay-reverse");

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const PART = path.join(REPO, "renderer/js/index-inline-footer.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "f5f2339be4cd96ea47976d9481315b2ae3db9bd4"; // pre-split last-touch commit (C96)

const Z_START = 791,
  Z_END = 935; // 145 lines (pinned numbering)
const DEAD_DECL = "let _streamContent = null;"; // pinned L91, deleted same-commit

// the 16 zone top-level declarations (c98-z2-final-recon verified)
const ZONE_NAMES = [
  "_queuedToolImages",
  "_takeQueuedImagesForActiveTopic",
  "_streamFooter",
  "_streamContent",
  "_streamFooterTimer",
  "_streamFooterStart",
  "_stepPhase",
  "_stepToolCount",
  "_stepTokenSum",
  "_stepModelName",
  "_phaseLabel",
  "_createStreamFooter",
  "_removeStreamFooter",
  "_streamTTSLang",
  "_SENTENCE_RE",
  "_MIN_SENTENCE_LEN",
];

// C162 (2026-10-21): C157b window-bridge (commit 38975554) — the two sibling Set
// decls in live head became window-shared let+if blocks (cross-file ReferenceError fix).
// Byte-compare guards below pin the pre-bridge era (681c3437), so normalize the bridge
// form back to pin-era const form before compare. Content-anchored regex, zero
// line-index splice, no-op on pin-era geometry (C161 verdict constraints).

// [2026-10-28 07c309c1 re-base] Channel-echo P0 (middot separator + _channelEchoText
// helper) and two formatter reflows landed AFTER the pin. Reverse-map them to
// pin-era form before byte-compare — same contract as bridgeNormalize above:
// content-anchored exact-string replaces, zero line splices, no-op only if the
// 07c309c1 content is present (otherwise the byte-compare fails loudly).

// [2026-11-02 u243 seam-2 re-base] stream-chunk zone (typing-indicator reaper +
// onStreamChunk registration, guarded by r145) lifted to index-inline-stream-chunk.js.
// Reverse-map the two head edits (script-scope promo at head top; 6-line decl block
// collapsed to a 1-line note) back to pin-era form before byte-compare. Same contract
// as normalize07c3: content-anchored exact-string, fails loudly if absent.

// [debt r97 t1 2026-11-13] the live head body was read twice (live compare + pin-era
// compare); both call sites belong to the same file, so one reader owns the decode.
const readII1 = () => fs.readFileSync(II1, "utf8");

describe("R97 index-inline-footer split lineage (Cycle 98)", () => {
  const pinned = pinnedSource(REPO, PIN);
  const pinnedLines = pinned.split("\n");
  const head = pinEra(readII1()); // 07c3 echo-P0 + reflows + C162 bridge + u243 seam-2 reverse-mapped
  const headPin = seam8ReverseHead(pinEra(reverseHead(reverseBestEffortSweep(cc59Unlift(readII1()))))); // [u243 seam-5+p3170] pin-era form for byte-compare
  const part = fs.readFileSync(PART, "utf8");

  const zone = pinnedLines.slice(Z_START - 1, Z_END).join("\n") + "\n";

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    // silent catch deleted: execSync already raises a named diagnostic when the pin is
    // unreachable; collapsing it to a sentinel 1 threw that away and reported only "0 != 1".
    expect(() => execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" })).not.toThrow();
  });

  test("G2: part is exactly 3-line header + Z2 zone, byte-equal to pinned", () => {
    const partLines = part.split("\n");
    const hdr = partLines.slice(0, 3).join("\n") + "\n";
    expect(hdr).toContain("index-inline-footer.js");
    expect(hdr).toContain("C98");
    const expectPart = hdr + zone;
    expect(same(part, expectPart)).toBe(true);
  });

  test("G3: head is byte-equal to pinned minus zone minus dead decl L91 minus C100 Z6+Set (re-based C100)", () => {
    // pinned L1-790 (incl. L91 at index 90) + L936-end, then L91 removed;
    // C100 (2026-10-20): Z6-DONE (pinned L1411-1996, md5 9404ed51 byte-identical back
    // to cd4b544c) → js/index-inline-stream-done.js + Set decl pinned L730 moved with it
    // (lineage guarded by r99-index-inline-stream-done-split).
    let expectLines = pinnedLines.slice(0, Z_START - 1).concat(pinnedLines.slice(Z_END));
    expect(expectLines[90]).toBe(DEAD_DECL); // guard the guard: pin geometry sanity
    expect(pinnedLines[1245]).toBe("  if (window.YOY && window.YOY.onStreamDone) {"); // C100 sanity (f5f numbering: Z6 = L1246-1831)
    expect(pinnedLines[1830]).toBe("  }");
    expect(pinnedLines[729].startsWith("  const _streamDoneSeenIds = new Set();")).toBe(true);
    expectLines.splice(90, 1);
    // C100 removals on REDUCED array (baseline numbering): Z6 (1099..1684) → stub, then Set (728)
    expectLines = expectLines.slice(0, 1099).concat(["  _yoyRegisterStreamDone();"], expectLines.slice(1685));
    expectLines.splice(728, 1);
    expectLines.splice(
      expectLines.findIndex((l) => l.includes("Tool file delivery")),
      expectLines.findIndex((l) => l.includes("// Auto-save chat on exit")) -
        1 -
        expectLines.findIndex((l) => l.includes("Tool file delivery")),
      "  _yoyRegisterIpcListeners();",
    ); // [u243 re-base] IPC-listener zone lifted (content-anchored swap)
    expectLines.splice(
      expectLines.findIndex((l) => l.includes("TYPING-INDICATOR ORPHAN REAPER")),
      expectLines.findIndex((l) => l.includes("v1.5.213: settings saved")) -
        1 -
        expectLines.findIndex((l) => l.includes("TYPING-INDICATOR ORPHAN REAPER")),
      "  _yoyRegisterStreamChunk();",
    ); // [u243 re-base] stream-chunk zone lifted (content-anchored swap)
    // [u243 seam-3 re-base] relay-listener zone (Smart Merge Notification .. notifyRendererReady)
    // lifted to index-inline-relay-listeners.js — guarded by r146. Stub + 1 blank at cut point.
    const _rzs = expectLines.findIndex((l) => l.includes("Smart Merge Notification"));
    const _ripc = expectLines.findIndex((l) => l.includes("  _yoyRegisterIpcListeners();"));
    expect(_rzs).toBeGreaterThan(-1);
    expect(_ripc).toBeGreaterThan(_rzs);
    expectLines.splice(_rzs, _ripc - _rzs, "  _yoyRegisterRelayListeners();", "");
    expectLines = applySeam4(expectLines); // [u243 seam-4 re-base]
    expectLines = applySeam7(expectLines); // [AME C731 seam-7 re-base] band -> 4-line registrar stub
    const expectHead = expectLines.join("\n");
    expect(same(headPin, expectHead)).toBe(true);
  });

  test("G3b: full reconstruction — head + zone + L91 + C100 Set + Z6 reassemble pinned byte-exact", () => {
    const reconLines = headPin.split("\n"); // [u243 seam-5+p3170 re-base] rebuild from pin-era bytes
    /* [AME C731 seam-7 G3b re-base] band lifted to js/index-inline-onnewchat.js — headPin carries
       only the 4-line registrar stub, and the seam-1..6 registrar calls live in part B, so the
       legacy stub->zone expansions below have no anchors left. Expand the stub back to the FULL
       pin-era band (content-anchored pin slice): it already carries every original zone, the C100
       Set decl and the seam-4 blocks — one step restores `pinned`. The legacy per-stub path stays
       for pre-split pins (band absent -> no-op). */
    const _s7ok =
      reconLines.indexOf("  _yoyRegisterOnNewChatTail(); // [AME C731 seam] relay onNewChat listener + streaming/") >
      -1;
    if (_s7ok) {
      const _bs = pinnedLines.findIndex((l) => l.includes("// Listen for incoming messages from relay"));
      let _be = -1;
      for (let i = _bs + 1; i < pinnedLines.length; i++) {
        if (pinnedLines[i].includes("if (btnClose)")) {
          for (let j = i + 1; j < pinnedLines.length; j++)
            if (pinnedLines[j].trim() === "});") {
              _be = j;
              break;
            }
          break;
        }
      }
      expect(_bs).toBeGreaterThan(-1);
      expect(_be).toBeGreaterThan(_bs);
      reconLines.splice(
        reconLines.indexOf("  _yoyRegisterOnNewChatTail(); // [AME C731 seam] relay onNewChat listener + streaming/"),
        4,
        ...pinnedLines.slice(_bs, _be + 1),
      ); // stub -> full band (pin bytes)
      /* seam-4 UC/KB zones sat OUTSIDE the band (pin: between the YOY_COMMANDS close and the
         band banner) — headPin carries only collapsed blanks there. Restore the pin slice
         between the same two content anchors (`];` above the banner .. banner line). */
      const _bC = reconLines.findIndex((l) => l.includes("// Listen for incoming messages from relay"));
      const _semi = reconLines.lastIndexOf("  ];", _bC);
      const _pSemi = pinnedLines.lastIndexOf("  ];", _bs);
      expect(_semi).toBeGreaterThan(-1);
      expect(_pSemi).toBeGreaterThan(-1);
      reconLines.splice(_semi + 1, _bC - _semi - 1, ...pinnedLines.slice(_pSemi + 1, _bs));
    }
    reconLines.splice(90, 0, DEAD_DECL); // re-insert L91 (index 90) in module block (outside the band — needed in both paths)
    if (!_s7ok) {
      // [AME C731 seam-7] legacy per-stub path (pre-split pins) — under seam-7 the band restore above already re-inserted zone+Set+Z6
      /* [f1157 seam-4 G3b re-base] numeric 729 broke — seam-4 UC/KB reverse-expansion shifts
       +18 lines above it. Content-anchored: pin-form _seenResponseIds decl (post-
       bridgeNormalize) is the stable neighbor (pin: Set decl directly above it). */
      {
        const _setAt = reconLines.findIndex((l) => l.includes("const _seenResponseIds = new Set();"));
        expect(_setAt).toBeGreaterThan(-1);
        reconLines.splice(
          _setAt,
          0,
          "  const _streamDoneSeenIds = new Set(); // Guard: track finalised streamIds to skip double stream-done",
        ); // C100 Set back
      }
      const stubIdx2 = reconLines.indexOf("  _yoyRegisterStreamDone();");
      expect(stubIdx2).toBeGreaterThan(-1); // [u243 re-base] pin-era numeric obsolete after stream-chunk lift; byte-compare below is the contract
      reconLines.splice(stubIdx2, 1); // stub out
      reconLines.splice(stubIdx2, 0, ...pinnedLines.slice(1245, 1831)); // C100 Z6 back at same position (f5f L1246-1831)
      /* [u243 seam-4 G3b] expand seam-4 stub/zones back BEFORE the legacy stub expansions */
      {
        const _s4 = expandSeam4(reconLines.join("\n"), pinnedLines).split("\n");
        reconLines.length = 0;
        reconLines.push(..._s4);
      }
      const ipcIdx = reconLines.indexOf("  _yoyRegisterIpcListeners();"); // [u243 re-base]
      reconLines.splice(
        ipcIdx,
        1,
        ...pinnedLines.slice(
          pinnedLines.findIndex((l) => l.includes("Tool file delivery")),
          pinnedLines.findIndex((l) => l.includes("// Auto-save chat on exit")) - 1,
        ),
      );
      reconLines.splice(
        reconLines.indexOf("  _yoyRegisterStreamChunk();"),
        1,
        ...pinnedLines.slice(
          pinnedLines.findIndex((l) => l.includes("TYPING-INDICATOR ORPHAN REAPER")),
          pinnedLines.findIndex((l) => l.includes("v1.5.213: settings saved")) - 1,
        ),
      ); // [u243 re-base] stream-chunk stub expands back to pin zone (content-anchored)
      /* [u243 seam-3 G3b] relay-listener zone lifted to index-inline-relay-listeners.js — stub+blank expand back */
      const _rStub = reconLines.indexOf("  _yoyRegisterRelayListeners();");
      expect(_rStub).toBeGreaterThan(-1);
      expect(reconLines[_rStub + 1]).toBe("");
      reconLines.splice(
        _rStub,
        2,
        ...pinnedLines.slice(
          pinnedLines.findIndex((l) => l.includes("Smart Merge Notification")),
          pinnedLines.findIndex((l) => l.includes("Tool file delivery")),
        ),
      );
    } // end legacy per-stub path
    const recon = _s7ok // [AME C731 seam-7] band already carries the footer zone at its pin position
      ? reconLines.join("\n")
      : reconLines.slice(0, Z_START - 1).join("\n") +
        "\n" +
        zone.slice(0, -1) +
        "\n" +
        reconLines.slice(Z_START - 1).join("\n");

    if (!same(recon, pinned)) {
      const _a = recon.split("\n"),
        _b = pinned.split("\n");
      let _d = 0;
      while (_d < _a.length && _d < _b.length && _a[_d] === _b[_d]) _d++;
      console.log("S4DIFF first at line " + (_d + 1) + " (recon=" + _a.length + " pin=" + _b.length + ")");
      for (let _i = Math.max(0, _d - 2); _i < _d + 8; _i++) {
        console.log("  A" + (_i + 1) + ":" + JSON.stringify(_a[_i]));
        console.log("  B" + (_i + 1) + ":" + JSON.stringify(_b[_i]));
      }
    }
    expect(same(recon, pinned)).toBe(true);
  });

  test("G4: index.html loads part after families, before ui-utilities/inline-2 (4-chain after i1+tail)", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('<script src="js/index-inline-1.js"></script>');
    const it = html.indexOf('<script src="js/index-tail.js"></script>');
    const fam = html.indexOf('<script src="js/index-inline-families.js"></script>');
    const ip = html.indexOf('<script src="js/index-inline-footer.js"></script>');
    const i2 = html.indexOf('<script src="js/index-inline-2.js"></script>');
    expect(i1).toBeGreaterThan(-1);
    expect(it).toBeGreaterThan(i1);
    expect(fam).toBeGreaterThan(it);
    expect(ip).toBeGreaterThan(fam);
    expect(i2).toBeGreaterThan(ip);
    expect(html.split("js/index-inline-footer.js").length - 1).toBe(1);
  });

  test("G5: knip entry lists index-inline-footer.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-inline-footer.js");
  });

  test("G6: part top-level contains exactly the 16 zone declarations — no more, no less", () => {
    for (const nm of ZONE_NAMES) {
      if (
        nm === "_takeQueuedImagesForActiveTopic" ||
        nm === "_phaseLabel" ||
        nm === "_createStreamFooter" ||
        nm === "_removeStreamFooter"
      ) {
        expect(part).toContain(`  function ${nm}(`);
      } else if (nm === "_SENTENCE_RE" || nm === "_MIN_SENTENCE_LEN") {
        expect(part).toMatch(new RegExp(`(?:^|\\n)  const ${nm} =`));
      } else {
        expect(part).toMatch(new RegExp(`(?:^|\\n)  let ${nm}[ =;]`));
      }
    }
    // no IIFE, no window export — pure global lexical declarations (C96 families pattern)
    expect(part).not.toMatch(/^\(function/m);
    expect(part).not.toContain("window._createStreamFooter =");
  });

  test("G7: head declares none of the 16 names — single-home anti-redeclare (dead decl L91 gone)", () => {
    for (const nm of ZONE_NAMES) {
      const declRe = new RegExp(`(?:^|[^\\w$.])(?:function\\s+${nm}\\s*\\(|(?:let|const|var|class)\\s+${nm}\\s*[=;])`);
      expect(declRe.test(head)).toBe(false);
    }
    // the L91 dead decl contract: zero _streamContent declarations left in head
    expect(head).not.toContain("let _streamContent");
  });

  test("G8: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    expect(() => new vm.Script(head)).not.toThrow();
    expect(() => new vm.Script(part)).not.toThrow();
  });

  test("G9: zone's external lexical deps stay declared at head module scope (call-time contract)", () => {
    // zone code references these i1 module-scope bindings; parts share the global
    // lexical scope so they MUST remain declared in head (C97 verdict-2 contract kin)
    for (const decl of [
      'let _streamText = "";',
      "let _streamTTSActive = false;",
      'let _streamTTSBuffer = "";',
      // cross-file contract (C97 verdict 2): index-tail reads these 7 module decls
      "let _messageBuffer = [];",
      'let _partialStreamResponse = "";',
      "let _streamProgressSamples = [];",
    ]) {
      expect(head).toContain(decl);
    }
  });
});
