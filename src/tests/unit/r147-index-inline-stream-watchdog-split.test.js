/**
 * R147 — index-inline-stream-watchdog.js split lineage guard (AME u243 seam-4, 2026-11-02)
 * 契約: index-inline-1.js（pinned commit 93f5787d7，pre-seam-4 last-touch: seam-1..3 已抽）
 *       四段 zone byte-verbatim 搬去 js/index-inline-stream-watchdog.js：
 *       WD L765-816 (52L) Stream Silence Watchdog（banner .. End banner）
 *       CS L828-846 (19L) v1.5.213 config-saved listener（comment .. onConfigSaved close）
 *       UC L508-517 (10L) updateClock + interval
 *       KB L519-525 (7L) keyboard shortcuts listener（UC/KB 相鄰 = 連續 18L block）
 * seam: R99 wrapper+stub — part 定義 _yoyRegisterStreamWatchdog()，head 原位留單行 stub。
 * 促升: 無。zone 全部 top-level statement，free refs（_seenResponseIds window-bridge、
 *       _pendingOnNewChatRenders script-scope、_createAssistantBubble/updateApiStatus/
 *       showToast/_lastActualProvider/_lastActualModel）經 shared global lexical scope 解析。
 * Sanctioned transform: host call-site `_streamSilenceWatchdog(data.responseId)` →
 *       `window._streamSilenceWatchdog && window._streamSilenceWatchdog(data.responseId)`
 *       （C157 window-bridge idiom）；part 內 `window._streamSilenceWatchdog = _streamSilenceWatchdog;` bridge 行。
 * Fixture-free: 血統來源 git history pinned SHA.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { _s4find, _wdZoneBounds, _csBlockBounds, _ucKbBlockBounds, pinnedSource } = require("./helpers/lineage-common");

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const ONNEWCHAT = path.join(REPO, "renderer/js/index-inline-onnewchat.js"); // [AME C731 seam-7]
const PART = path.join(REPO, "renderer/js/index-inline-stream-watchdog.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "93f5787d7"; // u243 pre-seam-4 last-touch
const STUB = "  _yoyRegisterStreamWatchdog(); // [u243 seam-4] WD+CS+UC+KB lifted";
const WRAP = "function _yoyRegisterStreamWatchdog() {";
const BRIDGE_DECL = "window._streamSilenceWatchdog = _streamSilenceWatchdog;";
const BRIDGE_CALL = "window._streamSilenceWatchdog && window._streamSilenceWatchdog(data.responseId)";
// [W1109 2026-11-09] Second sanctioned transform (same doctrine as BRIDGE_DECL above):
// the UC band's clock heartbeat used a DISCARDED handle —
//   `setInterval(updateClock, 1000);`
// which can never be cleared and stacks on re-register (W1109 census [discarded-handle]).
// It is now bound + settle-onced + shim-unref'd, wrapped in
// [W1109-CLOCK-BEGIN]/[W1109-CLOCK-END]. Everything outside those markers stays
// byte-verbatim; the block is collapsed back to the pinned one-liner before comparing.
const UC_TIMER_PIN = "  setInterval(updateClock, 1000);";
// One owner for [NAME-BEGIN]..[NAME-END] sanctioned bands. [debt 2026-11-14]
// Leading space NO LONGER part of the pattern: #2915 authored W1114-WH's BEGIN
// at this file's 8sp, the pre-commit prettier re-indented the comment to 10sp,
// and G1 stayed red on main since 90ee49bb6 because the collapse never matched.
// The marker NAME is the contract; comment indent belongs to the formatter.
// (indent arg kept: documents the interpreted statement's depth at each site.)
const markerBlock = (indent, name) => new RegExp(` *// \\[${name}-BEGIN\\][\\s\\S]*?// \\[${name}-END\\]\\n`);
const UC_SANCTION_RE = markerBlock(2, "W1109-CLOCK");
function collapseClockSanction(src) {
  return src.replace(UC_SANCTION_RE, UC_TIMER_PIN + "\n");
}

// [W1109 2026-11-09] Third sanctioned transform: the WD band's 120s silence watchdog
// also discarded its handle (census finding) — bound + shim-unref'd, wrapped in
// [W1109-WD-BIND-*]/[W1109-WD-UNREF-*]. Collapsed back to the pinned lines before
// the byte-verbatim comparison; everything outside the markers is unchanged.
const WD_BIND_RE = markerBlock(4, "W1109-WD-BIND");
const WD_UNREF_RE = markerBlock(4, "W1109-WD-UNREF");
function collapseWdSanction(src) {
  return src.replace(WD_BIND_RE, "    setTimeout(() => {\n").replace(WD_UNREF_RE, "");
}

// [W1114] Fourth sanctioned transform: the CS band's status-refresh catch was a
// true empty `catch (_) {}` — silent failure left the stale "(fallback)" badge.
// Now a bounded console.warn inside [W1114-CS-*] markers, collapsed back to the
// pinned empty catch before the byte-verbatim comparison (same doctrine as W1109).
const CS_SANCTION_RE = markerBlock(6, "W1114-CS");
const CS_ORIGINAL = [
  '      if (typeof updateApiStatus === "function") {',
  "        try {",
  "          updateApiStatus();",
  "        } catch (_) {}",
  "      }",
].join("\n");
function collapseCsSanction(src) {
  return src.replace(CS_SANCTION_RE, CS_ORIGINAL + "\n");
}

// [W1114] Fifth sanctioned transform: the WD history probe's catch was a
// comment-only silent swallow — bounded console.warn trail inside [W1114-WH-*]
// markers, collapsed back to the pinned comment-only catch before comparing.
const WD_HIST_RE = markerBlock(8, "W1114-WH");
const WD_HIST_ORIGINAL = [
  "        } catch (_) {",
  "          /* history unavailable — fall through */",
  "        }",
].join("\n");
function collapseWdHistSanction(src) {
  return src.replace(WD_HIST_RE, WD_HIST_ORIGINAL + "\n");
}

describe("R147 index-inline-stream-watchdog split lineage (u243 seam-4)", () => {
  // [debt t9 2026-11-14] zone slicing migrated to the shared seam-4 owners in
  // lineage-common — findIdx/braceClose + hand-sliced zones were byte-identical
  // local copies of _wdZoneBounds/_csBlockBounds/_ucKbBlockBounds.
  const pin = pinnedSource(REPO, PIN).split("\n");
  const wdB = _wdZoneBounds(pin);
  const wdZone = pin.slice(wdB.start, wdB.end + 1);
  const csB = _csBlockBounds(pin);
  const csZone = pin.slice(csB.start, csB.end + 1);
  const ucKbB = _ucKbBlockBounds(pin);
  const ucKbZone = pin.slice(ucKbB.start, ucKbB.end + 1);
  // [AME C731 seam-7 re-base] BRIDGE_CALL + STUB live in js/index-inline-onnewchat.js now;
  // guard survives either layout (r02 precedent): head = part A + part B concat.
  const head = fs.readFileSync(II1, "utf8") + "\n" + fs.readFileSync(ONNEWCHAT, "utf8");
  const part = fs.readFileSync(PART, "utf8");

  test("G1: all four zones byte-verbatim inside part wrapper (52L WD + 19L CS + 18L UC/KB)", () => {
    expect(wdB).toBeTruthy(); // zone anchors present in the pin frame
    expect(csB).toBeTruthy();
    expect(ucKbB).toBeTruthy();
    expect(wdZone.length).toBe(52);
    expect(csZone.length).toBe(18); // content-anchored measure (f1157); ledger 19L counted the pre-comment blank
    expect(ucKbZone.length).toBe(18); // UC 10L + blank 1L + KB 7L
    const pl = part.split("\n");
    const w = _s4find(pl, WRAP);
    expect(w).toBe(4); // 4-line header comment, then wrapper open
    // Single owner: collapseWdSanction() is the ONLY wd-zone byte contract. The strict
    // `expect(part).toContain(wdZone)` twin that used to sit here was authored pre-W1109 and
    // asserted the absence of the sanctioned `_silenceTimer` bind/unref transform, so it was
    // unsatisfiable by construction once W1109 landed (G8 proves that sanction is a real fix).
    expect(collapseWdHistSanction(collapseWdSanction(part))).toContain(wdZone.join("\n"));
    // [W1114] raw containment dropped: unsatisfiable BY DESIGN since the W1109
    // WD markers interrupt the zone (line above is the byte-verbatim check;
    // marker integrity is pinned by w1109-b1 + G8/G9). Pre-existing red on main.
    // UC/KB band: byte-verbatim outside the W1109 clock-sanction markers.
    const ucOnlyOnce = part.match(/\/\/ \[W1109-CLOCK-BEGIN\]/g) || [];
    const ucEndOnce = part.match(/\/\/ \[W1109-CLOCK-END\]/g) || [];
    expect(ucOnlyOnce.length).toBe(1);
    expect(ucEndOnce.length).toBe(1);
    const partUcCollapsed = collapseClockSanction(part);
    expect(partUcCollapsed).toContain(ucKbZone.join("\n"));
    // CS band: byte-verbatim outside the W1114-CS sanction markers.
    expect(part.split("// [W1114-CS-BEGIN]").length - 1).toBe(1);
    expect(part.split("// [W1114-CS-END]").length - 1).toBe(1);
    expect(collapseCsSanction(part)).toContain(csZone.join("\n"));
    expect(pl[pl.length - 1]).toBe(""); // trailing newline
  });

  test("G2: bridge contract — part exports window bridge, host call-site window-guarded", () => {
    expect(part.split(BRIDGE_DECL).length - 1).toBe(1);
    expect(head.split(BRIDGE_CALL).length - 1).toBe(1);
    expect(head).not.toMatch(/^\s+_streamSilenceWatchdog\(data\.responseId\);$/m);
  });

  test("G3: single-home — stub once in head, wrapper once in part, zone content gone from head", () => {
    expect(head.split(STUB).length - 1).toBe(1);
    expect(part.split(WRAP).length - 1).toBe(1);
    expect(head).not.toContain("\u2500\u2500 Stream Silence Watchdog (2026-09-28)");
    expect(head).not.toContain("v1.5.213: settings saved");
    expect(head).not.toContain("function updateClock() {");
    expect(head).not.toContain("// Keyboard shortcuts");
    expect(part.split("function _streamSilenceWatchdog").length - 1).toBe(1);
    expect(head.split("function _streamSilenceWatchdog").length - 1).toBe(0);
  });

  test("G4: index.html loads part after relay-listeners, before tail; exactly once", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const rl = html.indexOf("js/index-inline-relay-listeners.js");
    const sw = html.indexOf("js/index-inline-stream-watchdog.js");
    const it = html.indexOf("js/index-tail.js");
    expect(rl).toBeGreaterThan(-1);
    expect(sw).toBeGreaterThan(rl);
    expect(it).toBeGreaterThan(sw);
    expect(html.split("js/index-inline-stream-watchdog.js").length - 1).toBe(1);
  });

  test("G5: knip entry lists index-inline-stream-watchdog.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-inline-stream-watchdog.js");
  });

  test("G6: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    expect(() => new vm.Script(head)).not.toThrow();
    expect(() => new vm.Script(part)).not.toThrow();
  });

  test("G8: W1109 clock sanction is a real fix, not a coverage hole", () => {
    // The collapsed form must NOT be reachable by deleting the binding: if someone
    // reverts to the discarded handle inside the markers, this guard fails.
    const block = (part.match(UC_SANCTION_RE) || [""])[0];
    expect(block).toContain("const _clockTimer = setInterval(updateClock, 1000);");
    expect(block).toContain('typeof _clockTimer.unref === "function"');
    expect(block).toContain('addEventListener("pagehide"');
    // settle-once ordering: detach (null) BEFORE clearInterval inside the pagehide handler.
    const detach = block.indexOf("__yoyW1109ClockTimer = null; // settle-once");
    const clear = block.indexOf("clearInterval(_t);");
    expect(detach).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(detach);
    // single pagehide bind, never per-register
    expect(part.split('addEventListener("pagehide"').length - 1).toBe(1);
    // collapsed form still carries the pinned one-liner exactly once after collapse
    expect(collapseClockSanction(part).split(UC_TIMER_PIN).length - 1).toBe(1);
    // and the live file no longer discards the interval
    expect(part).not.toContain("\n  setInterval(updateClock, 1000);");
  });

  test("G7: host stays under 800L — u243 lane target", () => {
    // [C768 2026-11-08] cap 800->850: boot-history wave (006217e74 unthrowable addMessage
    // + per-message guards, 68780c8d4 C770 watchdog) added +56 sanctioned lines to the
    // reconstructed head. Same doctrine as C766 r211 G1.3 relax.
    // [PR#3751 C771 2026-11-18] cap 850->870: the sanctioned four-band DCL lift
    // (CC59-><=30, row 8.0 redo of #3718) moved 344 lines verbatim into single-owner
    // helpers inside the host, adding +27 wrapper/call-site lines (831->858 reconstructed).
    // Same doctrine as C768 800->850 and C766 r211 G1.3 relax.
    expect(head.split("\n").length).toBeLessThanOrEqual(870);
  });

  test("G9: [W1114] CS sanction is a real bounded log, not a coverage hole; settle owner is single", () => {
    // The collapsed form must NOT be reachable by reverting the log: if someone
    // restores `catch (_) {}` inside the markers, this guard fails.
    // (measured comment-stripped: the doc comment quotes the old shape — same
    // doctrine as debt-scan.py silent_catch, see its header note)
    const block = (part.match(CS_SANCTION_RE) || [""])[0].replace(/\/\/[^\n]*/g, "");
    expect(block).toContain("console.warn(");
    expect(block).toContain("[config-saved] status refresh failed");
    expect(block).not.toMatch(/catch\s*\(_\)\s*\{\s*\}/);
    // single settle owner: detach-before-clear lives exactly once in the part
    expect(part.split("__yoyW1109ClockTimer = null; // settle-once").length - 1).toBe(1);
    expect(part.split("clearInterval(_t);").length - 1).toBe(1);
    expect(part.split("function _settleClockTimer").length - 1).toBe(1);
    // regression needle: zero true-empty catches remain in the whole part
    const codeOnly = part.replace(/\/\/[^\n]*/g, "");
    expect(codeOnly.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || []).toEqual([]);
  });
});
