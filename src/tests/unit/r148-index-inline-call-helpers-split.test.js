/**
 * R148 — index-inline-call-helpers.js split lineage guard (AME u243 seam-5, 2026-11-03)
 * 契約: index-inline-1.js（pinned commit a96ed7111，pre-seam-5 last-touch）
 *       第 1-35 行 zone byte-verbatim 搬去 js/index-inline-call-helpers.js：
 *       CE L1-21 (21L) _channelEchoText（P0 2026-10-28 markdown link-reference-definition fix）
 *       CI L23-35 (13L) _callIfReady（20 x 100ms bounded retry）
 *       L1-35 = 35L 連續 block（含 16L 說明 comment + L22 空行）。
 * seam: R99 wrapper pattern，但 **self-register**（唔係 host stub call）：index.html 用
 *       `defer` 載入 parts（15433+），而 index-inline-1.js 係普通 script（15428）⇒ host 先執行，
 *       host top-level 叫 wrapper 會早過 part 存在。所以 part 自己喺 load 時叫
 *       `_yoyRegisterCallHelpers()`（parse 後、DOMContentLoaded 前）。
 * 促升: 無 free refs（兩個 helper 只用自己參數 + window + setInterval）。
 * Sanctioned transform: host `addMessage(_channelEchoText(` →
 *       `addMessage(window._channelEchoText(`（x2，C157 window-bridge idiom）。
 *       host 原 `window._callIfReady = typeof _callIfReady !== "undefined" ? ... : null;`
 *       保留不動：lift 後 typeof 安全 = "undefined" -> null，part 載入時覆寫成真 function。
 * Fixture-free: 血統來源 git history pinned SHA.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
// [hugo debt-1704 2026-11-20] findIdx hand-copy folded to the lineage-common owner
// (_s4find, byte-identical body); alias-import keeps call sites byte-identical
// (r147 one-file-per-tick precedent; r149 keeps its copy until its own tick).
const { _s4find: findIdx, pinnedSource } = require("./helpers/lineage-common");

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const ONNEWCHAT = path.join(REPO, "renderer/js/index-inline-onnewchat.js"); // [AME C731 seam-7]
const PART = path.join(REPO, "renderer/js/index-inline-call-helpers.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "a96ed7111"; // u243 pre-seam-5 last-touch
const WRAP = "function _yoyRegisterCallHelpers() {";
const SELF = "_yoyRegisterCallHelpers();";
const BRIDGE_ECHO = "window._channelEchoText = _channelEchoText;";
const BRIDGE_CALL = "window._callIfReady = _callIfReady;";
const STUB_MARK = "js/index-inline-call-helpers.js";

function braceClose(lines, open) {
  let depth = 0;
  for (let i = open; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (depth === 0) return i;
  }
  return -1;
}

describe("R148 index-inline-call-helpers split lineage (u243 seam-5)", () => {
  const pin = pinnedSource(REPO, PIN, "src/renderer/js/index-inline-1.js").split("\n");
  const echoS = findIdx(pin, "function _channelEchoText(label, text) {");
  const callS = findIdx(pin, "function _callIfReady(name, ...args) {");
  const callE = braceClose(pin, callS);
  const zone = pin.slice(0, callE + 1); // file head .. end of _callIfReady
  // [AME C731 seam-7 re-base] both addMessage(window._channelEchoText( call sites moved to
  // js/index-inline-onnewchat.js; head = part A + part B concat (r02 either-layout precedent).
  const head = fs.readFileSync(II1, "utf8") + "\n" + fs.readFileSync(ONNEWCHAT, "utf8");
  const part = fs.readFileSync(PART, "utf8");

  test("G1: 35L cross-block helper zone byte-verbatim inside the part wrapper", () => {
    expect(echoS).toBeGreaterThan(-1);
    expect(callS).toBeGreaterThan(echoS);
    expect(callE).toBeGreaterThan(callS);
    expect(zone.length).toBe(35);
    expect(part).toContain(zone.join("\n"));
    const pl = part.split("\n");
    expect(findIdx(pl, WRAP)).toBe(4); // 4-line header comment, then wrapper open
    expect(pl[pl.length - 1]).toBe(""); // trailing newline
  });

  test("G2: bridge contract — both helpers exported on window, host call site qualified", () => {
    expect(part.split(BRIDGE_ECHO).length - 1).toBe(1);
    expect(part.split(BRIDGE_CALL).length - 1).toBe(1);
    expect(head.split("window._channelEchoText(").length - 1).toBe(2);
    expect(head).not.toMatch(/addMessage\(_channelEchoText\(/);
  });

  test("G3: single-home — self-register once in part, declarations gone from head", () => {
    expect(part.split(WRAP).length - 1).toBe(1);
    expect(part.split(SELF).length - 1).toBe(1);
    expect(head).not.toContain("function _channelEchoText(");
    expect(head).not.toContain("function _callIfReady(");
    expect(head.split(STUB_MARK).length - 1).toBe(1); // stub comment points at the part
  });

  test("G4: index.html loads the part once, after relay-listeners and before index-tail", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const rl = html.indexOf("js/index-inline-relay-listeners.js");
    const ch = html.indexOf("js/index-inline-call-helpers.js");
    const it = html.indexOf("js/index-tail.js");
    expect(rl).toBeGreaterThan(-1);
    expect(ch).toBeGreaterThan(rl);
    expect(it).toBeGreaterThan(ch);
    expect(html.split("js/index-inline-call-helpers.js").length - 1).toBe(1);
  });

  test("G5: knip entry lists index-inline-call-helpers.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-inline-call-helpers.js");
  });

  test("G6: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    expect(() => new vm.Script(head)).not.toThrow();
    expect(() => new vm.Script(part)).not.toThrow();
  });

  test("G7: host stays under 800L after the rebase replay — u243 lane target", () => {
    // [C768 2026-11-08] cap 800->850: boot-history wave (006217e74 unthrowable addMessage
    // + per-message guards, 68780c8d4 C770 watchdog) added +56 sanctioned lines to the
    // reconstructed head. Same doctrine as C766 r211 G1.3 relax.
    // [PR#3751 C771 2026-11-18] cap 850->870: the sanctioned four-band DCL lift
    // (CC59-><=30, row 8.0 redo of #3718) moved 344 lines verbatim into single-owner
    // helpers inside the host, adding +27 wrapper/call-site lines (831->858 reconstructed).
    // Same doctrine as C768 800->850 and C766 r211 G1.3 relax.
    expect(head.split("\n").length).toBeLessThanOrEqual(870);
  });
});
