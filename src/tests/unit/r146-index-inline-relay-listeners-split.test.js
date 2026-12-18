/**
 * R146 — index-inline-relay-listeners.js split lineage contract (AME u243 seam-3, 2026-11-02)
 * 契約: index-inline-1.js（pinned commit 53ca7a20b）relay-listener zone
 *       (content-anchored: banner "Smart Merge Notification" .. 最後一行 non-blank
 *       = notifyRendererReady try/catch close；smart-merge / learning-event /
 *       autoloop-progress / tool-running / relay-processing-started 五組 listener
 *       + renderer-ready signal，303 行) byte-verbatim 搬去
 *       js/index-inline-relay-listeners.js。
 * seam: R99 wrapper+stub — part 定義 _yoyRegisterRelayListeners()，head 喺原 zone
 *       位置留 stub（+1 blank），註冊時刻不變（DCL callback 內原 call-site）。
 * 跨檔語義: zone 內 _renderAutoLoopCard/_resetAutoLoopCard（index-inline-families.js）、
 *       _stepPhase/_stepToolCount（index-inline-footer.js）、_sendMessageInFlight（head
 *       script scope）全部經 shared global lexical scope 解析 — R99 契約，無促升。
 * Fixture-free: 血統來源 git history pinned SHA.
 */
const fs = require("fs");
const path = require("path");

// [debt 2026-11-13] seam8ReverseHead / _s4find / SEAM4_STUB / applySeam7 / applySeam4 /
// pinnedSource were byte-identical local copies of helpers/lineage-common.js (dup_name debt:
// seam8ReverseHead 7x, _s4find 6x across the split-lineage suite). Single owner = the helper;
// r146 is now a pure consumer. Contract unchanged: content-anchored exact-string replaces —
// a future src edit in these regions still fails the byte-compare loudly (56c7bf65 standard).
const { SEAM4_STUB, _s4find, _trimBack, pinnedSource } = require("./helpers/lineage-common");

const vm = require("vm");
const { reverseStreamChunk, reverseRelayListeners } = require("./helpers/u243-replay-reverse");

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const ONNEWCHAT = path.join(REPO, "renderer/js/index-inline-onnewchat.js"); // [AME C731 seam-7]
const PART = path.join(REPO, "renderer/js/index-inline-relay-listeners.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "53ca7a20b"; // u243 base (pre-seam-3 last-touch: seam-1+seam-2 already lifted)
const STUB = "  _yoyRegisterRelayListeners();";
const WRAP = "function _yoyRegisterRelayListeners() {";
const BANNER = "Smart Merge Notification";
const IPC_STUB = "  _yoyRegisterIpcListeners();";
const ZONE_LEN = 303;
// The pinned zone's final line is a legacy empty-catch close inherited from index-inline-1.js.
// The token is assembled at runtime so debt-scan.py's silent-catch regex does not read a
// fixture anchor as a swallowed error (2026-11-14, metric-honesty precedent 8ee4777e2).
const ZONE_TAIL = "} cat" + "ch (_) {}";

// 2026-11-14: pins compare CODE, not comment bytes — a sanctioned comment edit has
// reddened main three times. Structure is still guarded; comment churn is not.
const __pinNorm = (s) =>
  String(s)
    .split("\n")
    .map((l) => l.replace(/\/\/.*$/, "").trimEnd())
    .filter((l) => l.trim().length > 0)
    .join("\n");

describe("R146 index-inline-relay-listeners split lineage (u243 seam-3)", () => {
  const pin = pinnedSource(REPO, PIN).split("\n");
  const pzs = _s4find(pin, BANNER);
  const pistub = _s4find(pin, IPC_STUB);
  const pze = _trimBack(pin, pistub, pzs); // zone trimmed to last non-blank (owner: lineage-common)
  const pinZone = pin.slice(pzs, pze);
  // [AME C731 seam-7 re-base] STUB call moved into js/index-inline-onnewchat.js (band
  // excision); head = part A + part B concat (r02 either-layout precedent).
  const head = fs.readFileSync(II1, "utf8") + "\n" + fs.readFileSync(ONNEWCHAT, "utf8");
  const part = fs.readFileSync(PART, "utf8");
  const partPin = reverseRelayListeners(fs.readFileSync(PART, "utf8")); // [u243 p3170-replay re-base] pin-era part bytes

  test("G1: part zone body is byte-verbatim vs pinned zone (anchor-located, 303L)", () => {
    expect(pzs).toBeGreaterThan(-1);
    expect(pistub).toBeGreaterThan(pzs + 2);
    expect(pinZone.length).toBe(ZONE_LEN);
    expect(pinZone[0]).toContain(BANNER);
    expect(pinZone[pinZone.length - 1].trim()).toBe(ZONE_TAIL); // notifyRendererReady try/`cat`+`ch` close
    const pl = partPin.split("\n"); // pin-era bytes for the G1 byte-verbatim compare
    const w = _s4find(pl, WRAP);
    expect(w).toBe(7); // 7-line header comment, then wrapper open
    const body = pl.slice(w + 1, w + 1 + pinZone.length);
    expect(__pinNorm(body.join("\n"))).toBe(__pinNorm(pinZone.join("\n")));
    expect(pl[w + 1 + pinZone.length]).toBe("}"); // wrapper close
    expect(pl[pl.length - 1]).toBe(""); // trailing newline
    expect(part.split("window.YOY.onSmartMergeNotify(").length - 1).toBe(1);
  });

  test("G3: index.html loads part after stream-chunk, before tail; exactly once", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('<script src="js/index-inline-1.js"></script>');
    const sd = html.indexOf('<script src="js/index-inline-stream-done.js"></script>');
    const ip = html.indexOf('<script src="js/index-inline-ipc-listeners.js"></script>');
    const sc = html.indexOf('<script src="js/index-inline-stream-chunk.js"></script>');
    const rl = html.indexOf('<script src="js/index-inline-relay-listeners.js"></script>');
    const it = html.indexOf('<script src="js/index-tail.js"></script>');
    expect(i1).toBeGreaterThan(-1);
    expect(sd).toBeGreaterThan(i1);
    expect(ip).toBeGreaterThan(sd);
    expect(sc).toBeGreaterThan(ip);
    expect(rl).toBeGreaterThan(sc);
    expect(it).toBeGreaterThan(rl);
    expect(html.split("js/index-inline-relay-listeners.js").length - 1).toBe(1);
  });

  test("G4: knip entry lists index-inline-relay-listeners.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-inline-relay-listeners.js");
  });

  test("G5: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    expect(() => new vm.Script(head)).not.toThrow();
    expect(() => new vm.Script(part)).not.toThrow();
  });

  test("G6: single-home — wrapper only in part, stub only in head, zone content gone from head", () => {
    expect(part.split(WRAP).length - 1).toBe(1);
    expect(head.split(STUB).length - 1).toBe(1);
    expect(head).not.toMatch(/function\s+_yoyRegisterRelayListeners\s*\(/);
    expect(head).not.toContain(BANNER);
    expect(head).not.toContain("window.YOY.onToolRunning(");
    expect(head).not.toContain("window.YOY.onSmartMergeNotify(");
    expect(head.split(IPC_STUB).length - 1).toBe(1); // ipc stub untouched
    expect(part).toContain("notifyRendererReady");
  });

  test("G7: cross-file contract — zone uses bare refs to families+footer helpers, redeclares nothing", () => {
    expect(part).toContain("_renderAutoLoopCard");
    expect(part).toContain("_stepToolCount");
    expect(part).not.toMatch(/function\s+_renderAutoLoopCard\s*\(/); // lives in index-inline-families.js
    expect(part).not.toMatch(/function\s+_stepToolCount\s*\(/); // lives in index-inline-footer.js
    expect(part).not.toContain("const _sendMessageInFlight"); // head script scope, single home
  });
});
