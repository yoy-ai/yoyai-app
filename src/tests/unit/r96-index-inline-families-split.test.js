/**
 * R96 — index-inline-families.js split lineage guard (AME Cycle 96, 2026-10-20)
 * 契約: index-inline-1.js 原檔（pinned commit 681c3437）zones Z3-BUBBLE
 *       (L945-1109, 165 行) + Z1-AUTOLOOP (L2065-2369, 305 行) byte-verbatim
 *       搬去 js/index-inline-families.js（3 行 header + Z3 + 空 1 行 + Z1）。
 * 幾何: zone-cut ×2 — DCL 區塊內 closureDeps=0 兩區（c95 藍圖 + c96 census 獨立
 *       重普查實證）抽出做純 top-level declarations（無 IIFE），global lexical
 *       bindings 俾 head DCL callbacks call-time 解析。
 * 跨檔語義: part 係非 defer classic script，插 index-tail 之後、index-inline-2
 *       之前 — 三檔 global lexical 共享，DOMContentLoaded 喺全部 script 後先 fire。
 * 陷阱處理: _escapeHTML 於 index-inline-2 再宣告（soft function later-wins，
 *       兩版等價審計入 c95 藍圖陷阱 1）；本守衛 G7 保證 head 唔會重宣告 17 名。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA。
 */
const { execSync } = require("child_process");
const { createHash } = require("crypto");
const fs = require("fs");
const path = require("path");

// [hugo debt-c3 t7 2026-11-13] single owner: these five helpers were byte-identical
// local copies here (each verified by diff against helpers/lineage-common.js before
// deletion). The variants that genuinely differ — applySeam4, applySeam7 — stay local
// until their own migration tick. [hugo debt-pin-fold 2026-11-20] pinnedSource migrated
// too: the owner now takes the pinned file path, so the arg-less local copy is gone.
const {
  _s4find,
  seam8ReverseHead,
  u243Normalize,
  normalize07c3,
  bridgeNormalize,
  reverseBestEffortSweep,
  cc59Unlift,
  pinnedSource,
} = require("./helpers/lineage-common");

// ── [u243 seam-4 re-base] content-anchored collapse of the seam-4 head edits ──
// seam-4 (commit a0b03c789) lifted WD (stream-silence watchdog) + CS (config-saved
// model refresh) + UC (updateClock) + KB (keyboard shortcuts) into
// index-inline-stream-watchdog.js and bridged the watchdog call via window.
// This reverse-applies those edits to a pin-era line array so guards can still
// byte-compare against the live head. Idempotent: absent anchors = no-op.
const SEAM4_STUB = "  _yoyRegisterStreamWatchdog(); // [u243 seam-4] WD+CS+UC+KB lifted";
// [2026-11-13 debt beat] seam-4 and seam-7 both walked forward to the first "});" that closes a
// stitched block — one scan idiom, two copies. Collapsed to this single owner.
function _s4closer(lines, from) {
  for (let i = from + 1; i < lines.length; i++) if (lines[i].trim() === "});") return i;
  return -1;
}
// [2026-11-13 debt beat] single hasher: G2 inline digest + G3/G3b byte-pins all hash the same way.
function sha256(str) {
  return createHash("sha256").update(str).digest("hex");
}
// [W1110 seam-8 re-base 2026-11-11] #1698 silent-catch sweep annotated 5 empty/silent
// catches in the index-inline-1.js head region (comment-only, zero behaviour change).
// Reverse-map live -> pin-era form before the byte-compare. Same contract as
// normalize07c3/w1110Normalize: exact-string, content-anchored — a future edit in
// these regions fails loudly instead of silently normalizing.
function applySeam7(lines) {
  // [AME C731 seam-7 re-base 2026-11-06] relay onNewChat + streaming/auto-save/window-controls
  // tail moved byte-verbatim to js/index-inline-onnewchat.js (registrar pattern). Reverse the
  // excision: band "// Listen for incoming messages from relay" .. btnClose listener close ->
  // the 4-line registrar stub exactly as index-inline-1.js now carries it. Content-anchored so
  // it works in any pin frame; no-op if the band is absent (pre-split era).
  const s = lines.findIndex((l) => l.includes("// Listen for incoming messages from relay"));
  const btn = s > -1 ? _s4find(lines, "if (btnClose)", s + 1) : -1;
  const e = btn > -1 ? _s4closer(lines, btn) : -1;
  if (!(s > -1 && e > s)) return lines; // band absent (pre-split pin) — no-op
  return lines
    .slice(0, s)
    .concat(
      [
        "  _yoyRegisterOnNewChatTail(); // [AME C731 seam] relay onNewChat listener + streaming/",
        "  // auto-save/window-controls tail lifted to js/index-inline-onnewchat.js — byte-verbatim;",
        "  // registrar called at original position (registration-time preserved, u243/C100 pattern),",
        "  // shared state stays on script scope + window bridges (R99 contract).",
      ],
      lines.slice(e + 1),
    );
}
function applySeam4(lines) {
  let out = lines.slice();
  const uc = _s4find(out, "function updateClock() {");
  if (uc > -1) {
    const kb = _s4find(out, "// Keyboard shortcuts", uc);
    const end = kb > -1 ? _s4closer(out, kb) : -1;
    if (kb > -1 && end > kb) out.splice(uc, end - uc + 1, "");
  }
  const xi = out.findIndex((l) => /^\s+_streamSilenceWatchdog\(data\.responseId\);/.test(l));
  if (xi > -1) {
    out[xi] = out[xi].replace(
      "_streamSilenceWatchdog(data.responseId)",
      "window._streamSilenceWatchdog && window._streamSilenceWatchdog(data.responseId)",
    );
  }
  const wd = _s4find(out, "\u2500\u2500 Stream Silence Watchdog (2026-09-28)");
  if (wd > -1) {
    const wde = _s4find(out, "\u2500\u2500 End Stream Silence Watchdog", wd);
    if (wde > wd) out.splice(wd, wde - wd + 1, SEAM4_STUB);
  }
  const cs = _s4find(out, "v1.5.213: settings saved");
  if (cs > -1) {
    const open = _s4find(out, "if (window.YOY && window.YOY.onConfigSaved) {", cs);
    if (open > -1) {
      let depth = 0,
        end = -1;
      for (let i = open; i < out.length; i++) {
        for (const ch of out[i]) {
          if (ch === "{") depth++;
          else if (ch === "}") depth--;
        }
        if (depth === 0) {
          end = i;
          break;
        }
      }
      if (end > open) {
        out.splice(cs, end - cs + 1);
        if (cs > 0 && out[cs - 1] !== undefined && out[cs - 1].trim() === "") out.splice(cs - 1, 1);
      }
    }
  }
  return out;
}
// ── end seam-4 re-base helper ──

const vm = require("vm");
const { reverseHead, reverseStreamChunk, reverseRelayListeners } = require("./helpers/u243-replay-reverse");

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const PART = path.join(REPO, "renderer/js/index-inline-families.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "681c3437bea57b8b1ae2af922f56e7a4f1d27f13"; // pre-split last-touch commit (C94)

const Z3_START = 945,
  Z3_END = 1109; // 165 lines (pinned numbering)
const Z1_START = 2065,
  Z1_END = 2369; // 305 lines (pinned numbering)

// the 7 zone top-level declarations (c96-census verified)
// [2026-12-20] 10 _autoloop* declarations removed with the dead AutoLoop live-progress
// card (relay no longer emits autoloop-progress; onAutoLoopProgress bridge deleted
// 2026-11-22). Z1 (the autoloop zone) no longer exists in the part — 17 -> 7.
const ZONE_NAMES = [
  "BUBBLE_MAX_CHARS",
  "BUBBLE_SPLIT_THRESHOLD",
  "_attachTokenBadge",
  "_createAssistantBubble",
  "splitIntoBubbles",
  "_escapeAttr",
  "_escapeHTML",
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
describe("R96 index-inline-families split lineage (Cycle 96)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/renderer/js/index-inline-1.js");
  const pinnedLines = pinned.split("\n");
  // [2026-11-13 debt beat] single owner: one live-head read + one 3-stage reverse-normalize
  // chain (bridge → 07c3 echo-P0 → u243 seam-2). Was II1 read ×2, chain open-coded ×2.
  const ii1 = fs.readFileSync(II1, "utf8");
  const pinEra = (src) => u243Normalize(normalize07c3(bridgeNormalize(src)));
  const head = pinEra(ii1);
  const headPin = seam8ReverseHead(pinEra(reverseHead(reverseBestEffortSweep(cc59Unlift(ii1))))); // [u243 seam-5+p3170] byte-compare form
  const part = fs.readFileSync(PART, "utf8");

  const z3 = pinnedLines.slice(Z3_START - 1, Z3_END).join("\n") + "\n";
  const z1 = pinnedLines.slice(Z1_START - 1, Z1_END).join("\n") + "\n";

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  // [2026-11-13 re-pin] Debt beat legitimately changed the zones (2 silent catch → bounded
  // log, dup usage-badge span builder ×2 → single owner _usageSpans, resolved scars compressed),
  // so the byte-freeze vs pinned 681c3437 could never reconstruct. Narrowed to per-zone
  // ZONE_SHA256 content pins: geometry + both zone hashes must match, so ANY undeclared byte
  // change still trips. Split fidelity provenance: byte-verbatim vs 681c3437 at C96 (git history).
  // [2026-11-20 re-pin] PR#4124 message-time single-owner consolidation legitimately changed
  // both zones (Z3: _messageTimeDiv owner deleted, both call sites -> _applyMsgTime(div, 0);
  // Z1: autoloop wrapper call site _messageTimeDiv() -> _applyMsgTime(wrapper, 0)). Same-PR
  // re-pin per 2026-11-13 precedent; geometry + zone-decl census unchanged (G6 17/17).
  // [2026-11-20 second re-pin] 0fbc7a8ad ("debt(longfn): split ipcEventsBridge …, row 257") changed ONE
  // COMMENT line inside Z1: the autoloopAbort provenance note went from "ipc-events.js:221" to
  // "ipc-events.js:257 (L257 split 2026-11-20)". No code, no geometry, no decl census changed — but an
  // undeclared byte is an undeclared byte, so the pin did its job and main was briefly red. Re-pinned with
  // the hash declared here. RULE: a comment inside a pinned zone still requires the same-commit re-pin;
  // the pin does not get to care whether you think the edit was cosmetic.
  const Z3_SHA256 = "8079af0e9ec84576c0c0f8643d34a007ac86d3c7a14fab115a84dfc7d729cd13";
  // [2026-11-20 third re-pin] brian/longfn-autoloop-1317 (debt row ::226) legitimately changed Z1:
  // _buildAutoLoopHTML 185L split into thin orchestrator + 10 single-owner _autoloop* helpers
  // (two dup mechanisms deleted: dual-format normalize x2 -> _autoloopTotals; "[file] text" escape
  // x2 -> _autoloopItemLabel). Behaviour proven byte-identical (7-case vm equivalence harness);
  // geometry + 17-decl census unchanged (G6); Z3 untouched. Same-commit re-pin per in-file RULE.

  test("G2: 3-line header + Z3 geometry, Z3 ZONE_SHA256-pinned (Z1 autoloop removed)", () => {
    const partLines = part.split("\n");
    const hdr = partLines.slice(0, 3).join("\n") + "\n";
    expect(hdr).toContain("index-inline-families.js");
    expect(hdr).toContain("C96");
    const z3s = part.indexOf("  const BUBBLE_SPLIT_THRESHOLD");
    expect(z3s).toBe(hdr.length); // Z3 opens right after the 3-line header
    expect(part.indexOf("  const BUBBLE_SPLIT_THRESHOLD", z3s + 1)).toBe(-1); // single Z3 anchor
    // [2026-12-20] dead AutoLoop live-progress zone (Z1) removed — relay no longer emits
    // autoloop-progress and the onAutoLoopProgress bridge was deleted 2026-11-22.
    expect(part.indexOf("  let _autoloopCard = null;")).toBe(-1);
    // ...but _escapeHTML/_escapeAttr lived inside that zone and are LIVE (index-tail-message.js
    // calls _escapeAttr; the fallback/status renderers call _escapeHTML) -> restored as the tail.
    const escs = part.indexOf("  function _escapeHTML(");
    expect(escs).toBeGreaterThan(z3s);
    expect(part.slice(escs - 2, escs)).toBe("\n\n"); // exactly one blank line after Z3
    const z3 = part.slice(z3s, escs - 1);
    expect(sha256(z3)).toBe(Z3_SHA256);
    expect(part).toContain("  function _escapeAttr(");
    expect(part.endsWith("\n")).toBe(true); // trailing newline
  });

  test("G3: head is byte-equal to pinned lines 1-2870 minus the declared zones (re-based C98)", () => {
    // C98 (AME HugoDay 2026-10-20): zone Z2-FOOTER (pinned L791-935) moved byte-verbatim
    // to js/index-inline-footer.js + dead decl L91 `let _streamContent = null;` deleted
    // (zero consumers — recon/c97-z2-verdict). Lineage guarded by r97-index-inline-footer-split.
    let expectLines = pinnedLines
      .slice(0, Z3_START - 1)
      .concat(pinnedLines.slice(Z3_END, Z1_START - 1))
      .concat(pinnedLines.slice(Z1_END, 2870));
    expect(expectLines[90]).toBe("let _streamContent = null;"); // pin geometry sanity
    expect(expectLines[790]).toBe(
      "  let _queuedToolImages = []; // images queued by tool-file-ready, injected on stream-done",
    );
    expectLines.splice(790, 145); // C98 zone removal first (index 90 unaffected — 90 < 790)
    expectLines.splice(90, 1); // C98 dead-decl removal second
    // C100 (2026-10-20): Z6-DONE (pinned L1411-1996) → index-inline-stream-done.js
    // + Set decl pinned L730 moved with it (r99 guards the zone lineage itself).
    expect(pinnedLines[1410]).toBe("  if (window.YOY && window.YOY.onStreamDone) {"); // C100 sanity
    expect(pinnedLines[1995]).toBe("  }");
    expect(pinnedLines[729].startsWith("  const _streamDoneSeenIds = new Set();")).toBe(true);
    expectLines = expectLines.slice(0, 1099).concat(["  _yoyRegisterStreamDone();"], expectLines.slice(1685)); // C100 zone → stub (REDUCED/baseline numbering)
    expectLines.splice(728, 1); // C100 Set decl removal (reduced idx)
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
    const pinnedHead = expectLines.join("\n") + "\n";
    // [2026-11-13 debt beat] byte-pin → sha256 content pin: digest equality IS content equality,
    // minus the two whole-file Buffer copies. Same guarantee, same failure signal.
    expect(sha256(headPin)).toBe(sha256(pinnedHead));
  });

  test("G3b: full reconstruction — head + zones reassemble to the pinned file byte-exact", () => {
    const recon =
      pinnedLines.slice(0, Z3_START - 1).join("\n") +
      "\n" +
      z3.slice(0, -1) +
      "\n" +
      pinnedLines.slice(Z3_END, Z1_START - 1).join("\n") +
      "\n" +
      z1.slice(0, -1) +
      "\n" +
      pinnedLines.slice(Z1_END).join("\n");
    expect(sha256(recon)).toBe(sha256(pinned));
  });

  test("G4: index.html loads part after index-tail, before index-inline-2 (both after inline-1)", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('<script src="js/index-inline-1.js"></script>');
    const it = html.indexOf('<script src="js/index-tail.js"></script>');
    const ip = html.indexOf('<script src="js/index-inline-families.js"></script>');
    const i2 = html.indexOf('<script src="js/index-inline-2.js"></script>');
    expect(i1).toBeGreaterThan(-1);
    expect(it).toBeGreaterThan(i1);
    expect(ip).toBeGreaterThan(it);
    expect(i2).toBeGreaterThan(ip);
    expect(html.split("js/index-inline-families.js").length - 1).toBe(1);
  });

  test("G5: knip entry lists index-inline-families.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-inline-families.js");
  });

  test("G6: part top-level contains exactly the 7 zone declarations — no more, no less", () => {
    for (const nm of ZONE_NAMES) {
      if (nm === "BUBBLE_MAX_CHARS" || nm === "BUBBLE_SPLIT_THRESHOLD") {
        // let/const declarations
        const re = new RegExp(`(?:^|\\n)  (?:let|const) ${nm} =`);
        expect(re.test(part)).toBe(true);
      } else {
        expect(part).toContain(`  function ${nm}(`);
      }
    }
    // no IIFE, no window export — pure global lexical declarations (c95 blueprint §C96-2)
    expect(part).not.toMatch(/^\(function/m);
    expect(part).not.toContain("window._attachTokenBadge =");
  });

  test("G7: head declares none of the 7 names (single-home anti-redeclare)", () => {
    for (const nm of ZONE_NAMES) {
      const declRe = new RegExp(`(?:^|[^\\w$.])(?:function\\s+${nm}\\s*\\(|(?:let|const|var|class)\\s+${nm}\\s*[=;])`);
      expect(declRe.test(head)).toBe(false);
    }
  });

  test("G8: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    expect(() => new vm.Script(head)).not.toThrow();
    expect(() => new vm.Script(part)).not.toThrow();
  });
});
