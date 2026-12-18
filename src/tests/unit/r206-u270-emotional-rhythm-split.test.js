"use strict";
// r206 — [u270] emotional-engine rhythm split lineage guard
// Zone L330-L475 (rhythm/streak family) lifted byte-verbatim into emotional-engine-rhythm.js
// v4 — [debt 2026-11-13 #2303] part header byte-pin retired (surgery-u270-seam1.cjs never shipped) + silent catch -> bounded log (#2282 pattern); part 160L.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execSync } = require("child_process");

const WT = path.resolve(__dirname, "..", "..", "..");
const HOST = path.join(WT, "src", "runtime", "sdk", "memory", "emotional-engine.js");
const PART = path.join(WT, "src", "runtime", "sdk", "memory", "emotional-engine-rhythm.js");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

let pass = 0,
  fail = 0;
const failures = [];
function ck(name, cond) {
  if (cond) {
    pass++;
  } else {
    fail++;
    failures.push(name);
    console.error("  ✗ " + name);
  }
}

// [2026-11-04 alex] Converted from a plain node script (top-level process.exit,
// no describe/it) so vitest can actually run the pins.
describe("r206 - u270 emotional-engine rhythm split lineage", () => {
  it("53 lineage checks pin the rhythm seam (host 738L / part 160L)", () => {
    const hBuf = fs.readFileSync(HOST);
    const pBuf = fs.readFileSync(PART);
    const h = hBuf.toString("utf8");
    const p = pBuf.toString("utf8");
    const hLines = h.split("\n");
    const pLines = p.split("\n");
    const hContent = hLines.length - (h.endsWith("\n") ? 1 : 0);
    const pContent = pLines.length - (p.endsWith("\n") ? 1 : 0);

    // G1 — host hygiene
    ck("G1.1 host sha256 pin", sha256(hBuf) === "990d268b01620027c8bdd67b3bff1798312ee53f486e7e8e009bfda6896a7773"); // [v7 2026-11-17 re-pin + byte-pin->sha256 sweep] #3382 warn-once trio owner dedupe (741L->738L, net -3L) landed un-repinned (baseline red G1.1/G1.2); sha1 pins 70031361/6491a467 retired
    ck("G1.2 host 738L (≤800)", hContent === 738 && hContent <= 800); // [v7 2026-11-17] re-measured post-#3382 (net -3L)
    ck("G1.3 host LF-only", !hBuf.toString("binary").includes("\r\n"));
    ck("G1.4 host no BOM", !(hBuf[0] === 0xef && hBuf[1] === 0xbb && pBuf[2] === 0xbf));
    ck("G1.5 host trailing NL", h.endsWith("\n"));

    // G2 — part hygiene
    ck(
      "G2.1 part sha256 pin",
      sha256(pBuf) ===
        "0b6d93690789fd928da9b86a48ca6cb3530fccf85e5f8e9d692f421771b87770" /* [re-anchor 2026-11-13] #2303: header byte-pin retired (surgery-u270-seam1.cjs never shipped) -> 1-line single-owner note; silent catch -> bounded log (#2282 pattern) */,
    );
    ck("G2.2 part 160L", pContent === 160);
    ck(
      "G2.3 part LF-only + no BOM",
      !pBuf.toString("binary").includes("\r\n") && !(pBuf[0] === 0xef && pBuf[1] === 0xbb && pBuf[2] === 0xbf),
    );

    // G3 — zone byte-verbatim inside part (part L2..L149 = 148L zone, header = 2 lines)
    const zone = pLines.slice(1, 149).join("\n");
    ck(
      "G3.1 zone 148L verbatim sha256 pin",
      sha256(Buffer.from(zone, "utf8")) ===
        "234e16818744cf97655bc4ca2156e4e2e35e5a2568a42559a9941aa2a1a1d016" /* [re-anchor 2026-11-13] #2303: L91 catch -> 3-line bounded log (see G7 amendment); zone re-measured */,
    );
    ck("G3.2 zone starts ANTI-MANIPULATION banner (L3)", /ANTI-MANIPULATION/.test(pLines[2]));
    ck('G3.3 zone ends selectRhythmDirective close "}" (L149)', /^\}$/.test(pLines[148]));

    // G4 — host zero residue (defs must live only in part)
    for (const d of [
      "const TIME_BANDS = [",
      "function localISODate(",
      "function timeOfDayFor(",
      "function extractDaysSeen(",
      "function computeStreak(",
      "function computeRhythm(",
      "const RHYTHM_DIRECTIVES = {",
      "function selectRhythmDirective(",
    ]) {
      ck("G4 no-residue " + d.slice(0, 28), !h.includes(d));
    }

    // G5 — wiring: exactly one require, no top-level usage before it, exports intact
    ck("G5.1 exactly one part require", (h.match(/require\("\.\/emotional-engine-rhythm\.js"\)/g) || []).length === 1);
    const reqIdx = h.indexOf('require("./emotional-engine-rhythm.js")');
    const reqLine = h.slice(0, reqIdx).split("\n").length - 1; // 0-based index
    // G5.2 — audit: every code line before the require that mentions a lifted name must be
    //         (a) part of the destructuring wiring block, or (b) enclosed in a function body (call-time).
    const NAMES = [
      "TIME_BANDS",
      "localISODate",
      "timeOfDayFor",
      "extractDaysSeen",
      "computeStreak",
      "computeRhythm",
      "RHYTHM_DIRECTIVES",
      "selectRhythmDirective",
    ];
    const descIdx = h.lastIndexOf("const {", reqIdx);
    const descLine = h.slice(0, descIdx).split("\n").length - 1;
    let strayTopLevel = 0;
    for (let i = 0; i < reqLine; i++) {
      const line = hLines[i];
      if (!line || /^\s*\/\//.test(line)) continue;
      if (i >= descLine) continue; // wiring destructure block itself
      const hit = NAMES.some((n) => new RegExp("\\b" + n + "\\b").test(line));
      if (!hit) continue;
      const indent = (line.match(/^\s*/) || [""])[0].length;
      let enclosed = false;
      for (let j = i - 1; j >= 0; j--) {
        const m2 = hLines[j].match(/^(\s*)(?:function|async|=>)/);
        if (m2 && m2[1].length < indent) {
          enclosed = true;
          break;
        }
      }
      if (!enclosed) {
        strayTopLevel++;
        console.error("  stray top-level: L" + (i + 1) + " " + line.trim().slice(0, 60));
      }
    }
    ck("G5.2 no top-level usage of lifted names before wiring", strayTopLevel === 0);
    // G5.4 — module.exports STATEMENT (not the L333 comment) comes after wiring
    const expStmtIdx = h.search(/^module\.exports = \{/m);
    ck("G5.4 exports statement after wiring", expStmtIdx > reqIdx && expStmtIdx !== -1);
    const m = h.match(/module\.exports = \{[\s\S]*?\};/);
    ck("G5.5 exports block present", !!m);
    for (const k of [
      "load",
      "isDisabled",
      "setEnabled",
      "processMessage",
      "buildHint",
      "detectEvents",
      "detectEventsAI",
      "decay",
      "getVoiceParams",
      "BEHAVIOUR_DIRECTIVES",
      "RHYTHM_DIRECTIVES",
      "TIME_BANDS",
      "EMOTIONS",
      "DETECTORS",
    ]) {
      ck("G5.6 export " + k, m && new RegExp("\\b" + k + "\\b").test(m[0]));
    }

    // G6 — runtime: part direct + host re-export identity
    delete require.cache[require.resolve(PART)];
    const rhythm = require(PART);
    ck("G6.1 TIME_BANDS 5 bands", Array.isArray(rhythm.TIME_BANDS) && rhythm.TIME_BANDS.length === 5);
    ck("G6.2 localISODate format", rhythm.localISODate(new Date(2026, 10, 3)) === "2026-11-03");
    ck(
      "G6.3 timeOfDayFor lateNight wrap",
      rhythm.timeOfDayFor(23) === "lateNight" && rhythm.timeOfDayFor(2) === "lateNight",
    );
    ck(
      "G6.4 extractDaysSeen parses",
      JSON.stringify(rhythm.extractDaysSeen("**Days Seen:** 2026-11-01, 2026-11-02")) ===
        JSON.stringify(["2026-11-01", "2026-11-02"]),
    );
    ck("G6.5 computeStreak 0 on miss", rhythm.computeStreak(["2099-01-01"], new Date()) === 0);
    ck(
      "G6.6 computeStreak counts back",
      rhythm.computeStreak(
        rhythm.extractDaysSeen(
          "**Days Seen:** " + rhythm.localISODate() + ", " + rhythm.localISODate(new Date(Date.now() - 86400000)),
        ),
        new Date(),
      ) === 2,
    );
    ck("G6.7 computeRhythm shape", typeof rhythm.computeRhythm({ daysSeen: [] }).timeOfDay === "string");
    ck(
      "G6.8 selectRhythmDirective gate null",
      rhythm.selectRhythmDirective({ sessionIsStart: false }) === null && rhythm.selectRhythmDirective(null) === null,
    );
    ck(
      "G6.9 reEntry on 3d gap",
      rhythm.selectRhythmDirective({ sessionIsStart: true, daysSinceLastSeen: 3 }).key === "reEntry",
    );
    delete require.cache[require.resolve(HOST)];
    const eng = require(HOST);
    ck("G6.10 host TIME_BANDS identity", eng.TIME_BANDS === rhythm.TIME_BANDS);
    ck("G6.11 host RHYTHM_DIRECTIVES identity", eng.RHYTHM_DIRECTIVES === rhythm.RHYTHM_DIRECTIVES);
    ck("G6.12 buildHint closure alive", typeof eng.buildHint === "function");

    // G7 — lineage: pre-split blob == part zone byte-verbatim. Pinned as an immutable object
    // since 2026-11-04 (the old origin/main worktree read died when u270 merged — f1827).
    const PRE_SPLIT_BLOB = "92e81bce97e999c4946092016f427df2686fe085";
    let orig = "";
    try {
      orig = execSync("git -C " + JSON.stringify(WT) + " cat-file blob " + PRE_SPLIT_BLOB, {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (e) {
      // [debt 2026-11-14] silent catch -> bounded log (#2282 pattern): G7.1 already fails
      // closed on empty orig; this only names WHY git cat-file missed, no behaviour change.
      console.debug("[r206] pre-split blob unreachable:", e?.message);
    }
    ck("G7.1 pre-split blob reachable", orig.length > 30000);
    ck("G7.2 original 839L", orig.split("\n").length === 839);
    ck(
      "G7.3 original sha256 pin",
      sha256(Buffer.from(orig, "utf8")) === "361dc1c3c77027e4295a075c6612611c628a003b32f123b923c29639cbd8b404",
    );
    // [AMENDMENT 2026-11-11] LaneB sweep added the trailing catch comment; strip before byte-compare (precedent 79f2d2569).
    const ZONE_ANNOTATION = " // [LaneB] malformed/absent lastUpdate";
    // [AMENDMENT 2026-11-13 #2303] collapse the bounded-log catch (#2282 pattern) to the pre-split 1-liner; fail-open pin = laneb test.
    const BOUNDED_CATCH =
      "  } catch (_) { // [LaneB] malformed/absent lastUpdate \u2192 hours=0 (neutral cadence)\n" +
      '    console.debug("[rhythm] lastUpdate unparseable, hours=0:", _?.message);\n' +
      "  }";
    const zoneNorm = zone
      .split(BOUNDED_CATCH)
      .join("  } catch (_) {}")
      .split("\n")
      .map(function (l) {
        const i = l.indexOf(ZONE_ANNOTATION);
        return i >= 0 ? l.slice(0, i) : l;
      })
      .join("\n");
    ck(
      "G7.4 original L330-L475 == zone byte-verbatim (LaneB annotation stripped per AMENDMENTS)",
      orig.split("\n").slice(329, 475).join("\n") === zoneNorm && orig.includes(zoneNorm),
    );

    console.log(`r206 u270 emotional-rhythm split: ${pass} pass, ${fail} fail`);
    expect(fail, "r206 failing checks: " + failures.join(" | ")).toBe(0);
    expect(pass).toBeGreaterThan(45);
  });
});
