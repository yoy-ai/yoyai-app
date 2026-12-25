/**
 * R102 — index-tail-message.js split lineage guard (AME Cycle 103, 2026-10-20)
 * 契約: index-tail.js（pinned commit c3919a20）lines 619-1353 係
 *       index-tail-message.js 3 行 header 之後嘅 byte-verbatim zone
 *       （用 addMessage decl 做錨搵 zone 頭，唔靠硬行數）。
 * 幾何: addMessage zone-cut — 怪獸函數（735L/33,338B = 52.5% tail）搬去 part；
 *       巢狀 normalizeMediaKey 隨 zone 走；其餘家族留 tail head。
 * 跨檔語義: 七鏈 classic script（i1 < stream-done < tail < THIS < families < footer < i2）—
 *       part 引用 tail head 嘅 autoScroll（後解析 call-time ✓）+ i1 decls（先載 ✓）；
 *       families/stream-done 等消費者呼叫 addMessage 全部 call-time ✓。
 * Fixture-free (56c7bf65 標準): 血統來源 git history pinned SHA。
 */
import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";
import { stripSweep } from "../helpers/sweep1698-reverse.js";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";
import { tailBody } from "./helpers/lineage-common.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const REPO = path.join(__dirname, "..", "..");
const TAIL = path.join(REPO, "renderer/js/index-tail.js");
const PART = path.join(REPO, "renderer/js/index-tail-message.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "c3919a20797a1237d231c68206fe52ba01be796c"; // pre-split last-touch commit (C101)

const ZONE_START = 619; // first zone line (pinned file numbering)
const ZONE_LEN = 735; // L619-1353
const ZONE_BYTES = 33338;

// [hugo debt r102 2026-11-13] local snapshotOf deleted — byte-identical to
// helpers/pin-snapshot.js; now imported from its single owner (same lift as
// lineage-common.js tailBody/pinnedSource in c3).

// [debt beat 2026-11-14] single owner for `git show <rev>:<path>`. The utf8 +
// 16MB-buffer exec options were hand-copied at 2 sites (pinnedSource here and the
// pinnedPart read in G2), so raising maxBuffer for a future large blob would have
// silently left one caller truncating on git's default.
function gitShow(revPath) {
  return execSync(`git -C "${REPO}" show ${revPath}`, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

// [hugo debt-c3 t6 2026-11-13] tailBody local def deleted — byte-identical to
// helpers/lineage-common.js; now imported therefrom (same lift as r23/r24).

// [2026-11-11 C906] Post-pin sanctioned delta: the renderer W1109 silent-catch
// sweeps (3eef92313 "index-tail.js silent-catch 8 sites -> 0") landed AFTER the
// c3919a20 pin. 5 of those 8 sites are comment-only (unwound by stripSweep);
// the remaining 3 are the "real-failure paths now trail" pairs declared in that
// commit message (zero behaviour change, fail-open preserved). Enumerated
// byte-exact reversals — NOT a laxer comparison: a future edit to any of these
// lines still fails loudly against the pin.
const W1109_TAIL_DELTAS = [
  ['console.warn("[Chat] send error: " + e.message);', 'log("Send error: " + e.message);'],
  ['  } catch (e) {\n    console.warn("[Prefs] language save failed: " + e.message);\n  }', "  } catch (e) {}"],
  ['  } catch (e) {\n    console.warn("[Prefs] app-behaviour save failed: " + e.message);\n  }', "  } catch (e) {}"],
];

function preSweepTailBody(body) {
  let out = stripSweep(body);
  for (const [now, pinnedForm] of W1109_TAIL_DELTAS) {
    if (!out.includes(now)) continue; // already pin-era (re-run safe)
    out = out.split(now).join(pinnedForm);
  }
  return out;
}

// [debt beat 2026-11-14] single owner for the pin assertion. The
// {context: {pin_commit: PIN, note}} wrapper was hand-copied at 3 call sites; the
// contract lives in the snapshot body, so dropping pin_commit from one copy would
// have gone unnoticed — the pins would still pass and the provenance would just rot.
function expectPin(name, text, note) {
  expectPinSnapshot(name, snapshotOf(text), { context: { pin_commit: PIN, note } });
}

describe("R102 index-tail-message split lineage (Cycle 103)", () => {
  const pinned = gitShow(`${PIN}:src/renderer/js/index-tail.js`);
  const pinnedLines = pinned.split("\n");
  const tail = fs.readFileSync(TAIL, "utf8");
  const part = fs.readFileSync(PART, "utf8");
  const zone = pinnedLines.slice(ZONE_START - 1, ZONE_START - 1 + ZONE_LEN).join("\n") + "\n";

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: part byte-equal to last-touch pin 006217e74 [C768 re-base 2026-11-08]", () => {
    // [C768] boot-history wave (006217e74 "unthrowable addMessage") wrapped addMessage
    // as a try/catch shell and renamed the original zone fn to addMessageUnsafe — the
    // part is no longer 3-line header + C101 zone. Doctrine (C766 r65): re-pin the
    // part onto last-touch reality. C101 zone lineage stays proven via G3/G3b (zone
    // still carved byte-verbatim from the C101 monolith pin into addMessageUnsafe's
    // body) and the shape guards below.
    // [debt beat 2026-11-14] `pinnedPart` was a dead exec: assigned and never read
    // (git show 006217e74 was spawned on every run, ~10ms, to feed nothing). The
    // last-touch reality it was meant to prove is owned by the sha256 pin below.
    expectPin("r102-index-tail-message-part", part, "index-tail-message split part content");
    // [2026-11-13 debt beat] line-count freeze retired (#2058 precedent): sanctioned
    // reductions drift line counts by design; the sha256 pin (updated via
    // YOY_PIN_UPDATE=1 in the same PR) + shape guards below still catch all
    // unexpected drift, so a reviewed reduction no longer reddens main.
    // shape guards (blob-independent): banner, boot-wave wrapper comment, unsafe zone
    expect(part.startsWith("// C103: index-tail-message.js")).toBe(true);
    expect(part).toContain("// 2026-11-08 (Boss blocker): addMessage must NEVER throw");
    expect(part).toContain("function addMessageUnsafe(text, role, mediaAttachments, usage, meta) {");
    // C101 zone lineage markers survive inside the unsafe body
    expect(part).toContain("// EMPTY-BUBBLE-FIX (2026-09-05)");
    expect(part).toContain("function normalizeMediaKey(");
    expect(Buffer.byteLength(zone)).toBe(ZONE_BYTES); // C101 zone bytes unchanged (G3/G3b depend on this)
  });

  // [2026-11-23 grace re-pin, row OPS lineage-pins-red-after-4460-4473-4479]
  // Baseline re-pin ONLY — part file index-tail-message.js is byte-identical (Δ0),
  // so no amendment entry is declared (it is spliced verbatim).
  // Arithmetic (all four attributions measured per-commit on src/renderer/js/index-tail.js):
  //   bytes 29686 + 1645 == 31331 (head body)   | rebuilt 63024 + 1645 == 64669
  //   lines   689 +   29 ==   718              | rebuilt  1424 +   29 ==  1453
  //   +1645/-29 = 4a22cd2d0 (#4447) +497/+8 · e11c1b5c9 (#4451) +37/0 ·
  //               7bf796f99 (#4473) +473/+11 · 5f20c9bfd (#4484) +638/+10 ·
  //               1d42f6c73 (#4485 revert) -638/-10 · 71a7cb419 (#4487 re-land) +638/+10
  test("G3: tail body is byte-equal to pinned body minus the zone (anchored zone-cut)", () => {
    const body = preSweepTailBody(tailBody(tail));
    expectPin("r102-index-tail-message-body", body, "index-tail remaining body after zone cut");
    // anti-orphan: the zone decl must NOT survive anywhere in head
    expect(body).not.toContain("function addMessage(");
    // [2026-11-18 beat #3820] live-vs-pin line-count + absolute-byte (29529) freezes
    // retired (#2058 precedent, same retirement as G2 on 2026-11-13): the sanctioned
    // sendMessage CC49→0 extraction adds helper-wrapper lines by design (+16L), so
    // both constants reddened without any unexpected drift. The sha256 body pin
    // (re-pinned via YOY_PIN_UPDATE=1 in this same PR) is the byte-exact owner and
    // still catches every byte the retired constants used to guard.
  });

  test("G3b: full reconstruction — head body + zone reassembles pinned body byte-exact", () => {
    const body = preSweepTailBody(tailBody(tail));
    const anchor = "let autoScroll = true;\n";
    const seam = body.indexOf(anchor) + anchor.length;
    expect(body.slice(seam, seam + 3)).toBe("\n\n/"); // sanity: L618 blank + L1354 blank + comment
    const rebuilt = body.slice(0, seam) + "\n" + zone + "\n" + body.slice(seam + 2);
    expectPin("r102-index-tail-message-rebuilt", rebuilt, "index-tail reconstructed content");
    // [2026-11-18 beat #3820] live-vs-pin line-count freeze retired (#2058 precedent,
    // same family as G3 above): sanctioned extraction helper wrappers add lines by
    // design; the sha256 rebuilt pin (re-pinned in this same PR) owns byte-exactness.
  });

  test("G4: index.html loads part immediately after index-tail, before families/footer/inline-2 (7-chain)", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('<script src="js/index-inline-1.js"></script>');
    const isd = html.indexOf('<script src="js/index-inline-stream-done.js"></script>');
    const it = html.indexOf('<script src="js/index-tail.js"></script>');
    const im = html.indexOf('<script src="js/index-tail-message.js"></script>');
    const fam = html.indexOf('<script src="js/index-inline-families.js"></script>');
    const ifoot = html.indexOf('<script src="js/index-inline-footer.js"></script>');
    const i2 = html.indexOf('<script src="js/index-inline-2.js"></script>');
    expect(i1).toBeGreaterThan(-1);
    expect(isd).toBeGreaterThan(i1);
    expect(it).toBeGreaterThan(isd);
    expect(im).toBeGreaterThan(it);
    expect(fam).toBeGreaterThan(im);
    expect(ifoot).toBeGreaterThan(fam);
    expect(i2).toBeGreaterThan(ifoot);
    expect(html.split("js/index-tail-message.js").length - 1).toBe(1);
  });

  test("G5: knip entry lists index-tail-message.js", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-tail-message.js");
  });

  test("G6: part top-level contains exactly one function declaration — addMessage; head keeps none of it", () => {
    const ast = require("acorn").parse(part, { ecmaVersion: "latest" });
    const fns = ast.body.filter((n) => n.type === "FunctionDeclaration").map((n) => n.id.name);
    // [C768 2026-11-08] boot-history wave (006217e74) added the unthrowable wrapper:
    // exactly two top-level fns now — public addMessage + original body as addMessageUnsafe.
    // [2026-12-24] media-preview branch adds a third top-level fn: _openFilePreview
    // (chatroom attachment preview — sanctioned feature; its own behaviour is pinned elsewhere).
    expect(fns).toEqual(["addMessage", "_openFilePreview", "addMessageUnsafe"]);
    expect(tail).not.toContain("function addMessage(");
    // nested normalizeMediaKey travels with the zone (not top-level — census C102)
    expect(part).toContain("function normalizeMediaKey(");
    expect(tail).not.toContain("function normalizeMediaKey(");
  });

  test("G7: both files stay syntactically valid classic scripts (vm.Script compile, no exec)", () => {
    new vm.Script(tail, { filename: "index-tail.js" });
    new vm.Script(part, { filename: "index-tail-message.js" });
  });

  test("G8: cross-file contract — part's head-scope lexical deps remain declared in tail head or earlier chain files", () => {
    // A. autoScroll must stay declared in tail head (call-time read/write from part)
    expect(tail).toContain("let autoScroll = true;");
    // B. i1 module decls the zone reads at call-time (C102 census bucket B)
    // [silent-catch re-anchor 2026-11-08] index-inline-1.js +4L/-2L (C770
    // history-boot watchdog catches surfaced) — decl pins re-verified green
    // same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
    // index-inline-1.js byte move in this PR: the 2-line comment above `initYOYLink();` became 5
    // lines that say where the flag really lives (src/chatroom-init.js, not main.js). Comment-only;
    // no statement, no binding, no call added or removed (non-comment hash unchanged: 88c0100a…).
    // This test's assertions against index-inline-1.js were re-run green in the same change
    // (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
    const i1 = fs.readFileSync(path.join(REPO, "renderer/js/index-inline-1.js"), "utf8");
    for (const decl of ["let _historyStaging", "let _lastSpokenAt", "let _lastStreamedAt"]) {
      expect(i1).toContain(decl);
    }
    // C. bucket C cross-file helpers — _ttsEnabled is a top-level lexical decl (acorn-proven C103 preflight)
    const stt = fs.readFileSync(path.join(REPO, "renderer/js/enhancement-stt.js"), "utf8");
    expect(stt).toContain("let _ttsEnabled;");
  });
});
