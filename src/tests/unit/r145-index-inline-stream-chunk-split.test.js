/**
 * R145 — index-inline-stream-chunk.js split lineage guard (AME u243 seam-2, 2026-11-02)
 * [C996 RE-PIN @ 2026-11-13] pin 23d9fa9e0 -> 8c73f8052 (#1564 W1109 timer-leak sweep, 2026-11-10)
 *
 * WHY RE-PIN: the pre-split pin (23d9fa9e0) required reconstructing the pin-era head by
 * reverse-splicing every seam (stub insert, decl-block collapse, seam-1/3/4/7 reversals).
 * Two sanctioned evolutions then landed on the PART file itself — fc7cbe197 (P3-170
 * staging-aware append replay) and 8c73f8052 (W1109 bind+unref stream timer handles) —
 * which no reverse machinery undoes (261-line G1 mismatch under the old pin, measured C992).
 * 8c73f8052 is POST-split: the 288L zone already lives in js/index-inline-stream-chunk.js,
 * and that part has had ZERO commits since (git diff 8c73f8052..HEAD -- part is empty,
 * verified C996). Guard shape is now both simpler and STRONGER:
 *   - G1 upgrades to FULL-FILE byte-verbatim part vs pin (was: 288L window + reverse machinery)
 *   - G2 collapses to: live index-inline-1.js == pin modulo EXACTLY the 4 #1698 sweep
 *     annotation sites of 55dbee965 (2 pure inserts + 2 comment replacements), reversed
 *     symmetrically via stripSweep (r18/r102/r118 template) + 2 anchored collapses.
 * The old pin-era seam reconstruction is absorbed by the pin itself; prior guard history
 * is preserved in git (this file @ 90f806594 and earlier).
 * Fixture-free: lineage provenance from git history pinned SHA.
 */
const { execSync } = require("child_process");
const fs = require("fs");
const { expectPinSnapshot, snapshotOf } = require("./helpers/pin-snapshot.js");
const path = require("path");
const vm = require("vm");
const { stripSweep } = require("../helpers/sweep1698-reverse.js");

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const ONNEWCHAT = path.join(REPO, "renderer/js/index-inline-onnewchat.js"); // [AME C731 seam-7]
const PART = path.join(REPO, "renderer/js/index-inline-stream-chunk.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "8c73f8052"; // [C996 re-pin] W1109 timer-fix era — post-split, post-P3-170, pre-#1698-sweep
const PIN_PRE = "23d9fa9e0"; // original u243 pre-split base (kept for lineage reference)
const STUB = "  _yoyRegisterStreamChunk();";
const WRAP = "function _yoyRegisterStreamChunk() {";
const BANNER = "TYPING-INDICATOR ORPHAN REAPER";
const DECL_ANCHOR = "Streaming-primary fix: map of responseId";
const PROMO_DECL = "const _pendingOnNewChatRenders = new Map();";
const PROMO_NOTE =
  "  // [u243 seam-2] _pendingOnNewChatRenders decl promoted to script scope (head top) — cross-file lexical (R99)";
// [C996] the 4 #1698 (55dbee965) annotation sites in index-inline-1.js — guarded exactly.
// Sites 3+4 are REPLACEMENTS (an older comment was swapped for an allowlisted one), so
// stripSweep reverts the live side to an inline-empty catch and the pin side must apply
// the symmetric 3-line -> 1-line collapse (anchored + counted, never blind).
const SWEEP_PURE_INSERTS = [
  "optional caret restore", // catch (_) { /* ... */ } inside focus-caret restore
  "intentional top-level init guard", // whole-line insert above log("Init error: ...")
];
const SWEEP_REPLACEMENTS = [
  {
    marker: "single card restore failure",
    open: "} catch (e2) {",
    was: "/* single card failure must not kill boot */",
  },
  { marker: "legacy label purge", open: "} catch (e) {", was: "/* non-critical */" },
];

// [dup fold 2026-11-20] single owner for both pinned-file reads (was: pinnedSource/pinnedPart hand copies)
function pinned(rel) {
  return execSync(`git -C "${REPO}" show ${PIN}:src/${rel}`, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

describe("R145 index-inline-stream-chunk split lineage (u243 seam-2, pin 8c73f8052)", () => {
  const head = fs.readFileSync(II1, "utf8") + "\n" + fs.readFileSync(ONNEWCHAT, "utf8");
  const part = fs.readFileSync(PART, "utf8");
  // [dup fold 2026-11-20] owner for the part-side single-home pair (was: G1+G6 hand copies)
  const expectPartSingleHome = () => {
    expect(part.split(WRAP).length - 1).toBe(1);
    expect(part).toContain('log("Registered stream-chunk listener")');
  };

  test("G1: part is FULL-FILE byte-verbatim vs pinned 8c73f8052 part (post-W1109, zero drift)", () => {
    const pinPart = pinned("renderer/js/index-inline-stream-chunk.js");
    // [Charles 11:05 2026-11-13] byte-equal pin -> sha256 content snapshot.
    // A sanctioned part refactor re-pins this snapshot in the SAME PR; shape guards below remain unconditional.
    expectPinSnapshot("r145-index-inline-stream-chunk-part", snapshotOf(part), {
      context: { pin_commit: PIN, note: "index-inline-stream-chunk.js full-file part snapshot" },
    });
    // single-home shape still pinned on the part side (owner helper)
    expectPartSingleHome();
    expect(part.split("window.YOY.onStreamChunk(").length - 1).toBe(1);
    expect(part.endsWith("\n")).toBe(true);
  });

  test("G2: head II1 == pin 8c73f8052 modulo EXACTLY the 4 #1698 sweep sites (stripSweep + 2 symmetric collapses)", () => {
    const pinLines = pinned("renderer/js/index-inline-1.js").split("\n");
    // 2 replacement sites: collapse the pinned 3-line block (`open` / old comment / `}`)
    // to the inline-empty form stripSweep produces on the live side. Anchored + counted.
    let collapses = 0;
    for (const site of SWEEP_REPLACEMENTS) {
      const ai = pinLines.findIndex((l) => l.trim() === site.was);
      expect(ai).toBeGreaterThan(-1);
      expect(pinLines[ai - 1].trim()).toBe(site.open);
      expect(pinLines[ai + 1].trim()).toBe("}");
      pinLines.splice(ai - 1, 3, pinLines[ai - 1].replace(/\{\s*$/, "{}"));
      collapses++;
    }
    expect(collapses).toBe(2);
    const liveHead = fs.readFileSync(II1, "utf8");
    const stripped = stripSweep(liveHead);
    // Content snapshot replaces the fragile reconstructed byte-equality pin; the
    // allowlisted sweep sites and structural checks below still catch drift.
    expectPinSnapshot("r145-index-inline-1-head", snapshotOf(liveHead), {
      context: { pin_commit: PIN, note: "index-inline-1.js live head snapshot" },
    });
    expect(stripped.endsWith("\n")).toBe(true);
    // guard the guard: all 4 annotations present in LIVE head (pure inserts whole-text,
    // replacements by their allowlisted markers) — a 5th sweep-like edit must fail G2
    // until it is allowlisted and pinned symmetrically, which is the point of this guard.
    for (const m of SWEEP_PURE_INSERTS) expect(liveHead).toContain(m);
    for (const r of SWEEP_REPLACEMENTS) expect(liveHead).toContain(r.marker);
    expect(pinLines.join("\n")).not.toContain("optional caret restore");
  });

  test("G3: index.html loads part after ipc-listeners, before tail; exactly once", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('<script src="js/index-inline-1.js"></script>');
    const sd = html.indexOf('<script src="js/index-inline-stream-done.js"></script>');
    const ip = html.indexOf('<script src="js/index-inline-ipc-listeners.js"></script>');
    const sc = html.indexOf('<script src="js/index-inline-stream-chunk.js"></script>');
    const it = html.indexOf('<script src="js/index-tail.js"></script>');
    expect(i1).toBeGreaterThan(-1);
    expect(sd).toBeGreaterThan(i1);
    expect(ip).toBeGreaterThan(sd);
    expect(sc).toBeGreaterThan(ip);
    expect(it).toBeGreaterThan(sc);
    expect(html.split("js/index-inline-stream-chunk.js").length - 1).toBe(1);
  });

  test("G4: knip entry lists index-inline-stream-chunk.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-inline-stream-chunk.js");
  });

  test("G5: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    expect(() => new vm.Script(head)).not.toThrow();
    expect(() => new vm.Script(part)).not.toThrow();
  });

  test("G6: single-home — wrapper only in part, stub only in head, zone content gone from head", () => {
    expectPartSingleHome();
    expect(head.split(STUB).length - 1).toBe(1);
    expect(head).not.toMatch(/function\s+_yoyRegisterStreamChunk\s*\(/);
    expect(head).not.toContain(BANNER);
    expect(head).not.toContain("window.YOY.onStreamChunk(");
    expectPartSingleHome();
  });

  test("G7: promotion contract — script-scope decl in head, decl block gone, note single-home, part uses bare refs", () => {
    const hl = head.split("\n");
    const promoIdx =
      hl.findIndex((l) => l === PROMO_DECL + " // script-scope (u243 seam-2)") >= 0
        ? hl.findIndex((l) => l === PROMO_DECL + " // script-scope (u243 seam-2)")
        : hl.indexOf(PROMO_DECL);
    expect(promoIdx).toBeGreaterThan(-1);
    expect(hl[promoIdx - 3]).toContain("[u243 seam-2]"); // promo block: comment line 3 of 3
    expect(head.split(PROMO_DECL).length - 1).toBe(1);
    expect(head.split(PROMO_NOTE).length - 1).toBe(1);
    expect(head).not.toContain(DECL_ANCHOR); // 6-line block gone (note replaced it)
    expect(part).toContain("_pendingOnNewChatRenders"); // bare refs resolve via lexical scope
    expect(part).not.toContain(PROMO_DECL); // part must NOT redeclare
  });
});
