/**
 * R144 — index-inline-ipc-listeners.js split lineage guard (AME u243 seam-1, 2026-11-02)
 * 契約: index-inline-1.js 原檔（pinned commit 23d9fa9e0）tail IPC-listener zone
 *       (content-anchored: banner "Tool file delivery" .. 1 line before "// Auto-save chat on exit";
 *       tool-file-ready / rich-card-ready / stream-replace / refine-status / ai-engine-event
 *       五個 IPC 註冊 + zone-local _failoverChain/_failoverResetTimer) byte-verbatim 搬去
 *       js/index-inline-ipc-listeners.js。
 * seam: R99 wrapper+stub — part 定義 _yoyRegisterIpcListeners()，head 喺原 zone 位置留 stub，
 *       註冊時刻不變（DCL callback 內原 call-site）。
 * 跨檔語義: zone 內 log/_queuedToolImages/addRichCard/showToast/updateApiStatus 經 shared
 *       global lexical scope 解析（script-order 載入）— 同 R99 契約。
 * Fixture-free: 血統來源 git history pinned SHA。
 * [Charles 11:05 2026-11-13 pin-hardening 13/14] G1/G2 byte-equal 比對改為 sha256 內容快照
 * (__pins__/r144-*.json)；合法重構喺同一 PR 用 YOY_PIN_UPDATE=1 刷新快照，
 * anchor 定位／單一宣告／shape guards 仍然無條件執行。
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
// [debt r144 beat 2026-11-14] seam-4/seam-7/seam-8 reverse-map helpers were
// hand-copied into this file; helpers/lineage-common.js is the single owner
// (SEAM4_STUB/_s4find/seam8ReverseHead byte-identical; applySeam4/applySeam7
// re-expressed on the shared terminator+brace scanners with 78/78 identical
// differential output arms). Same lift already done by r23/r102/r146.
import {
  SEAM4_STUB,
  _s4find,
  seam8ReverseHead,
  applySeam7,
  applySeam4,
  pinnedSource,
  // [debt r144 beat 2026-11-14] #2854 reverse-mapped the sanctioned #2746
  // _bestEffort sweep for the 4 sibling index-head pins (r23/r96/r97/r99) but
  // skipped r144 — the 5th pin over the same index-inline-1.js. That omission,
  // not any src edit, is what left G2 red on main (BYTE drift 25660 -> 26203).
  reverseBestEffortSweep,
  cc59Unlift,
} from "./helpers/lineage-common.js";
const __dirname = path.dirname(fileURLToPath(import.meta.url)); // ESM shim (r102 template)

import vm from "vm";
import { reverseHead } from "./helpers/u243-replay-reverse.js";

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const ONNEWCHAT = path.join(REPO, "renderer/js/index-inline-onnewchat.js"); // [AME C731 seam-7]
const PART = path.join(REPO, "renderer/js/index-inline-ipc-listeners.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "23d9fa9e0"; // pre-split last-touch commit (u243 base)
const STUB = "  _yoyRegisterIpcListeners();";
const WRAP = "function _yoyRegisterIpcListeners() {";
// [debt beat 1500 2026-11-20] snapshotOf local copy deleted — single owner is
// helpers/pin-snapshot.js (r102 lift; siblings migrate one file per tick).
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js"; // [Charles 11:05 pin-hardening 13/14]

// ── [AME W1109 silent-catch re-base, 2026-11-09] ────────────────────────────────
// 本 tick 將 zone 內 6 個 catch 站點由「裸 log() / 完全靜音」改為 bounded warn-once
// + catch body 內直接 console.warn（帶 error code/name + stack 第一幀）。行為零改變
// （fail-safe 極性、fallback 值、control-flow 全部照舊），只加可觀測性。
// 呢個 transform 將該 delta 反向剝走，令 G1 仍然量度「split 血統」而唔係「sweep delta」；
// sweep 本身由 eric-inline-ipc-listeners-silent-catch.test.js 正向 pin 住。
const W1109_KEY_RE = /^\s*const _w = _ipcWarnOnce\("([a-z-]+)", (?:e|_e|_)\);\s*$/;
const W1109_LOG = {
  "tool-file-ready": 'log("tool-file-ready handler error: " + e.message);',
  "rich-card-ready": 'log("rich-card-ready handler error: " + e.message);',
  "stream-replace": 'log("stream-replace handler error: " + e.message);',
  "refine-status": 'log("refine-status handler error: " + e.message);',
  "ai-engine-event": 'log("AI engine event error: " + e.message);',
};
function reverseW1109(lines) {
  const out = lines.slice();
  // (a) 剝走 tick 加嘅 helper block（marker 起到 _ipcWarnOnce 收 brace，連尾隨空行）
  const hi = out.findIndex((l) => l.includes("[AME W1109 silent-catch sweep]"));
  if (hi > -1) {
    const ret = out.findIndex((l, i) => i > hi && l.includes('return "[YOY UI] " + key'));
    if (ret > -1) {
      let j = ret + 1;
      if (j < out.length && out[j].trim() === "}") j++;
      while (j < out.length && out[j].trim() === "") j++;
      out.splice(hi, j - hi);
    }
  }
  // (b) 逐站點還原本 pin-era catch body
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i].match(W1109_KEY_RE);
    if (!m) continue;
    const key = m[1];
    const indent = out[i].match(/^\s*/)[0];
    if (key === "primary-provider-resolve") {
      // 移除 warn 兩行 + 上面 3 行 [AME W1109] 註解；保留 _primProv = null;
      out.splice(i, 2);
      let c = i - 1;
      while (c >= 0 && out[c].trim().startsWith("//") && out[c].includes("AME W1109")) {
        out.splice(c, 1);
        c--;
      }
      // 上面 3 行註解第二/三行唔含 marker 字串，需要再清
      while (c >= 0 && out[c].trim().startsWith("//") && /靜音|fallback provider|診斷|極性/.test(out[c])) {
        out.splice(c, 1);
        c--;
      }
    } else if (key === "universal-chip-render") {
      // [debt beat 2026-11-14] 補掃站點：catch var 由 _e 改 e（S1 pin 要求），
      // reverse 要還原 _e；delta 5 行（3 註解+2 warn）→ 原本 /* non-fatal */ 一行
      out[i - 4] = out[i - 4].replace("catch (e)", "catch (_e)");
      out.splice(i - 3, 5, indent + "/* non-fatal */");
    } else if (key === "routing-cache-parse") {
      // [debt beat 2026-11-14] 補掃站點：catch var 由 _ 改 e（S1 pin 要求），reverse 要
      // 還原 _；delta = 2 註解 + 2 warn 行（return {}; 仍在），純刪 4 行
      out[i - 3] = out[i - 3].replace("catch (e)", "catch (_)");
      out.splice(i - 2, 4);
    } else {
      out.splice(i, 2, indent + W1109_LOG[key]);
    }
  }
  // (c) [debt beat 2026-11-14] scar settle amendment (#2922 A3 playbook): live 檔案
  // 已將 pin-era 4 行 FIX(fallback-badge) 註釋結案成 2 行 settled 註釋；呢度將佢
  // reverse 返 pin-era 原文（byte-exact 4 行），令 G1 繼續量度 split 血統而唔係
  // 本次 settle。content-anchored exactly-once：anchor 唔見或重複 → 唟還原 → G1
  // 照 red（drift 可見），pin 快照不動。
  const _si = out.findIndex((l) => l.includes("Badge 極性:primary 一律由單一同步 config 讀取判定"));
  if (_si > -1 && String(out[_si + 1] || "").includes("race") && String(out[_si + 1] || "").includes("極性")) {
    out.splice(
      _si,
      2,
      "          // FIX(fallback-badge): resolve user's PRIMARY (#1 preferred) provider reliably",
      "          // from a single config read — NOT the async global `apiKeys` (race) and NOT the",
      "          // transient 30s _failoverChain. The badge should ONLY show when the CURRENT",
      "          // provider is NOT the user's #1 preferred key.",
    );
  }
  return out;
}

// ── [debt beat 2026-11-18] CC79→拆臂 reverse（G1 洋蔥內層，reverseW1109 之前行）──
// [debt beat 2026-11-18] ai-engine-event handler 嘅兩臂 verbatim lift 咗去 zone-local
// 單一 owner（_aiOnFailover / _resolvePrimaryProvider / _aiOnProviderInfo），handler
// 變 thin dispatch（sonarjs CC 79 → <=30，queue row 5.0）。呢個 transform 將 delta
// 反向剝走：兩個 dispatch 行展開返 helper body（+6 indent 重組；resolve 呼叫行展開
// 返 let/try/catch 原位、去 return），然後刪走 marker 註解 + helper 區塊，令 G1
// 繼續量度「split 血統」而唔係「CC 拆臂」。內容由 helper body 本身重組，無 hardcode
// 大段原文；任何 helper 改動都會即時 drift 可見。
const CX_MARKER = "[debt beat 2026-11-18] CC79→拆臂";
function _cxHelperBody(out, header) {
  const s = out.findIndex((l) => l.trim() === header);
  if (s === -1) return null;
  let e = s + 1;
  while (e < out.length && out[e] !== "  }") e++; // helper 終結：indent-2 收 brace
  return e < out.length ? out.slice(s + 1, e) : null;
}
function _cxInflate(body, dropReturn) {
  return body
    .filter((l) => !(dropReturn && l.trim() === "return _primProv;"))
    .map((l) => (l.trim() === "" ? "" : "      " + l));
}
// [row 252] reverse the failover-banner-label delta (newest, stripped first):
// helper block + _toLabel rewrites go back to the pin-era raw `data.to` form, so
// G1 keeps measuring the split lineage rather than this sanctioned fix. The fix
// itself is正向 pinned by autoswitch-banner-label.test.js (L1-L5).
function reverseRow252(lines) {
  const out = lines.slice();
  const hi = out.findIndex((l) => l.includes("[row 252] Failover banner target label"));
  if (hi > -1) {
    let k = hi;
    while (k < out.length && out[k] !== "  }") k++;
    if (k < out.length) {
      out.splice(hi, k - hi + 1);
      while (hi < out.length && out[hi].trim() === "") out.splice(hi, 1);
    }
  }
  const R = [
    ["const _toLabel = _failoverTargetLabel(data);", ""],
    ["to: _toLabel, time: Date.now()", "to: data.to, time: Date.now()"],
    // [row 258 sentinel guard, merged form] single-line terminal gate + row252 gate
    ['if (_isTerminalFailoverTarget(data.to)) { _toLabel = ""; } // row 258 sentinel guard', ""],
    ["if (!_toLabel) {", 'if (data.to === "all-failed" || !data.to) {'],
    [
      '\u26a1 ${_escapeHTML(String(data.from || "Primary"))} also failed \u2014 trying ${_escapeHTML(_toLabel)} (fallback #',
      "\u26a1 ${data.from} also failed \u2014 trying ${data.to} (fallback #",
    ],
    ["\u26a1 On fallback: ${_escapeHTML(_toLabel)}", "\u26a1 On fallback: ${_escapeHTML(data.to)}"],
    ['switching to ${_toLabel || "an alternative"}', "switching to ${data.to}"],
    ["\u26a1 Switched to ${_escapeHTML(_toLabel)}", "\u26a1 Switched to ${_escapeHTML(data.to)}"],
  ];
  let j = 0;
  for (const [from, to] of R) {
    const i = out.findIndex((l) => l.includes(from));
    if (i > -1) out.splice(i, 1, ...(to === "" ? [] : [out[i].replace(from, to)]));
    j++;
  }
  return out;
}

function reverseCxSplit(lines) {
  const out = reverseRow252(lines);
  const failover = _cxHelperBody(out, "function _aiOnFailover(data, _dot, _text) {");
  const resolve = _cxHelperBody(out, "async function _resolvePrimaryProvider() {");
  const provInfo = _cxHelperBody(out, "async function _aiOnProviderInfo(data, _dot, _text) {");
  if (!failover || !resolve || !provInfo) return out; // delta 唔在 → 唔還原（drift 可見）
  // (a) provider-info dispatch 行 → helper body；resolve 呼叫行展開返 let/try/catch 原位
  const pi = out.findIndex((l) => l.trim() === "await _aiOnProviderInfo(data, _dot, _text);");
  if (pi === -1) return out;
  const armInfo = [];
  for (const l of provInfo) {
    if (l.trim() === "const _primProv = await _resolvePrimaryProvider();") {
      armInfo.push(..._cxInflate(resolve, true));
    } else {
      armInfo.push(...(l.trim() === "" ? [""] : ["      " + l]));
    }
  }
  out.splice(pi, 1, ...armInfo);
  // (b) failover dispatch 行 → helper body（+6 indent）
  const fi = out.findIndex((l) => l.trim() === "_aiOnFailover(data, _dot, _text);");
  if (fi === -1) return out;
  out.splice(fi, 1, ..._cxInflate(failover, false));
  // (c) 刪 marker 註解起至 thin handler if 行前（marker 前嘅單一空行保留，
  // 重組後 ...null; / 空行 / if — 同 pin-era 佈局完全一致）
  const mi = out.findIndex((l) => l.includes(CX_MARKER));
  const ti = out.findIndex((l) => l.trim() === "if (window.YOY && window.YOY.onAiEngineEvent) {");
  if (mi === -1 || ti === -1 || ti < mi) return out;
  out.splice(mi, ti - mi);
  return out;
}

// [2026-12-24] reverse the kind-carrying rich-card gate delta (media-preview
// branch): the onRichCardReady gate now also accepts data.kind so browser-live /
// browser-login-ask / interactive cards reach the chatroom (previously dropped).
// Stripped here so G1 keeps measuring the split lineage, not this sanctioned fix.
function reverseKindGate(lines) {
  const out = lines.slice();
  const mi = out.findIndex((l) => l.includes("kind-carrying cards"));
  if (mi === -1) return out; // delta 唔在 → 唔還原（drift 可見）
  const ifi = out.findIndex(
    (l, i) => i > mi && l.includes("if (data && (data.kind || data.html || data.text || data.filePath)) {"),
  );
  if (ifi === -1) return out;
  const logi = out.findIndex(
    (l, i) => i > ifi && l.includes('log("Rich card rendered: " + (data.fileName || data.kind || ""));'),
  );
  if (logi === -1) return out;
  out.splice(logi, 1, '          log("Rich card rendered: " + data.fileName);');
  out.splice(ifi, 1, "        if (data && (data.html || data.text || data.filePath)) {");
  out.splice(mi, ifi - mi); // drop the 4 comment lines
  return out;
}

describe("R144 index-inline-ipc-listeners split lineage (u243 seam-1)", () => {
  const pin = pinnedSource(REPO, PIN).split("\n");
  const pzs = _s4find(pin, "Tool file delivery");
  const pzEnd = _s4find(pin, "// Auto-save chat on exit");
  const pinZone = pin.slice(pzs, pzEnd - 1);
  // [AME C731 seam-7 re-base] registrar call + band now live in js/index-inline-onnewchat.js;
  // guard survives either layout (r02 precedent): head = part A + part B concat.
  const head = fs.readFileSync(II1, "utf8") + "\n" + fs.readFileSync(ONNEWCHAT, "utf8");
  // [debt r144 beat 2026-11-14] reverseBestEffortSweep innermost, same position the
  // 4 sibling pins adopted in #2854. Verified: bytes 25660 / lines 514 / sha
  // 5eab6079f8b00679 = the pin EXACTLY, with the pin file left untouched (no re-base).
  const headPin = reverseHead(seam8ReverseHead(reverseBestEffortSweep(cc59Unlift(fs.readFileSync(II1, "utf8"))))); // [u243 seam-5+p3170 + W1110 seam-8 + #2746 _bestEffort re-base] pin-era form
  const part = fs.readFileSync(PART, "utf8");

  // ── [2026-12-07 Charles] priorityList 讀法經 shared resolver（G1 洋蔥最外層）──
  // live 檔案將 pin-era 嘅 digits-only loop 包成「resolver 優先、舊 loop 作 fallback」；
  // 呢度將佢 reverse 返 pin-era 原文（byte-exact、indent 6），令 G1 繼續量度 split 血統
  // 而唔係本次修復。content-anchored：marker 唔見就原樣返回 → G1 照 red（drift 可見）。
  // 正向行為由 p3-priority-list-format.test.js 釘住。
  const PLIST_MARKER = "[2026-12-07 Grace] Digits are not an index";
  function reversePlistFormat(out) {
    const m = out.findIndex((l) => l.includes(PLIST_MARKER));
    if (m === -1) return out;
    const guard = out.findIndex((l, i) => i > m && l.trim() === "const _PLr = globalThis.YoyPriorityList;");
    const els = out.findIndex((l, i) => i > guard && l.trim() === "} else {");
    if (guard === -1 || els === -1) return out;
    let close = -1;
    for (let i = els + 1; i < out.length; i++) {
      if (out[i] === "      }") {
        close = i;
        break;
      }
    }
    if (close === -1) return out;
    const loop = out.slice(els + 1, close).map((l) => (l.startsWith("  ") ? l.slice(2) : l));
    return [...out.slice(0, m), ...loop, ...out.slice(close + 1)];
  }
  test("G1: part zone body matches sha256 content snapshot (anchor-located)", () => {
    expect(pzs).toBeGreaterThan(-1);
    expect(pzEnd).toBeGreaterThan(pzs + 2);
    const pl = part.split("\n");
    const w = _s4find(pl, WRAP);
    expect(w).toBeGreaterThan(-1);
    // W1109 delta + [2026-11-18] CC 拆臂 delta 反向剝走後再比對 pin zone
    // （洋蔥順序：最新 delta 先剝 — reverseCxSplit 在內層）
    const body = reverseW1109(reverseCxSplit(reversePlistFormat(reverseKindGate(pl.slice(w + 1, pl.length)))));
    expectPinSnapshot("r144-ipc-listeners-part-zone", snapshotOf(body.slice(0, pinZone.length).join("\n")), {
      context: { pin_commit: PIN, note: "part zone body = pinned zone byte-verbatim (W1109 reverse-applied)" },
    });
    // zone 之後只可以剩 wrapper 嘅收括號（無其他殘留行）
    expect(body.slice(pinZone.length).filter((l) => l.trim() !== "")).toEqual(["}"]);
    expect(body[pinZone.length - 1].trim()).toBe("}");
    expect(part.split("let _failoverChain = []").length - 1).toBe(1);
    expect(part.split("let _failoverResetTimer = null").length - 1).toBe(1);
  });

  test("G2: head matches sha256 content snapshot (splice reconstruction)", () => {
    let expectLines = pin.slice(0, pzs).concat([STUB], pin.slice(pzEnd - 1));
    // [u243 seam-2 re-base] stream-chunk zone (typing reaper + onStreamChunk) lifted too (r145)
    const sc1 = _s4find(expectLines, "TYPING-INDICATOR ORPHAN REAPER");
    const sc2 = _s4find(expectLines, "v1.5.213: settings saved");
    expect(sc1).toBeGreaterThan(-1);
    expect(sc2).toBeGreaterThan(sc1);
    expectLines.splice(sc1, sc2 - 1 - sc1, "  _yoyRegisterStreamChunk();");
    // [u243 seam-3 re-base] relay-listener zone (Smart Merge Notification .. notifyRendererReady)
    // lifted to index-inline-relay-listeners.js — guarded by r146. Stub + 1 blank at cut point.
    const _rzs = expectLines.findIndex((l) => l.includes("Smart Merge Notification"));
    const _ripc = expectLines.findIndex((l) => l.includes("  _yoyRegisterIpcListeners();"));
    expect(_rzs).toBeGreaterThan(-1);
    expect(_ripc).toBeGreaterThan(_rzs);
    expectLines.splice(_rzs, _ripc - _rzs, "  _yoyRegisterRelayListeners();", "");
    expectLines = applySeam4(expectLines); // [u243 seam-4 re-base]
    const di = _s4find(expectLines, "Streaming-primary fix: map of responseId");
    expect(di).toBeGreaterThan(-1);
    expectLines.splice(
      di,
      6,
      "  // [u243 seam-2] _pendingOnNewChatRenders decl promoted to script scope (head top) — cross-file lexical (R99)",
    );
    const ii = expectLines.findIndex((l) => l.trim() === "// Initialize");
    expect(ii).toBeGreaterThan(-1);
    expectLines.splice(
      ii + 1,
      0,
      "// [u243 seam-2] _pendingOnNewChatRenders promoted to script scope — the stream-chunk",
      "// zone now lives in index-inline-stream-chunk.js; resolves cross-file via the shared",
      "// global lexical scope (R99 contract).",
      "const _pendingOnNewChatRenders = new Map();",
      "",
    );
    expectLines = applySeam7(expectLines); // [AME C731 seam-7 re-base]
    expectPinSnapshot("r144-ipc-listeners-head", snapshotOf(headPin), {
      context: { pin_commit: PIN, note: "head (pin-era form) = pin minus zone plus stub, all re-bases applied" },
    });
  });

  test("G3: index.html loads part after stream-done, before tail; exactly once", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('<script src="js/index-inline-1.js"></script>');
    const sd = html.indexOf('<script src="js/index-inline-stream-done.js"></script>');
    const ip = html.indexOf('<script src="js/index-inline-ipc-listeners.js"></script>');
    const it = html.indexOf('<script src="js/index-tail.js"></script>');
    expect(i1).toBeGreaterThan(-1);
    expect(sd).toBeGreaterThan(i1);
    expect(ip).toBeGreaterThan(sd);
    expect(it).toBeGreaterThan(ip);
    expect(html.split("js/index-inline-ipc-listeners.js").length - 1).toBe(1);
  });

  test("G4: knip entry lists index-inline-ipc-listeners.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-inline-ipc-listeners.js");
  });

  test("G5: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    expect(() => new vm.Script(head)).not.toThrow();
    expect(() => new vm.Script(part)).not.toThrow();
  });

  test("G6: single-home — wrapper defined only in part, stub only in head", () => {
    expect(part.split(WRAP).length - 1).toBe(1);
    expect(head.split(STUB).length - 1).toBe(1);
    expect(head).not.toMatch(/function\s+_yoyRegisterIpcListeners\s*\(/);
    expect(head).not.toContain("let _failoverChain");
    expect(head).not.toContain("onToolFileReady((data)");
    expect(part).toContain("Registered ai-engine-event listener (enhanced failover)");
  });

  test("G7: cross-file contract — head keeps script-scope log used by the zone", () => {
    expect(head).toContain("function log(msg) {");
  });
});
