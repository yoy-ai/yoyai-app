"use strict";
// r209 — [u273] routine-agent execution-history/health split lineage guard
// Zone L697-L764 (getExecutionHistory + getHealthReport) lifted from
// routine-agent/index.js into ./index-history.js (transform: dedent 2 + "function "
// prefix on 2 method heads). All pins measured on f0820: host 763 content lines,
// part 75, zone = part L6..L73, partZone sha 0ea7edb7..., origZone sha 08b0dbc9...,
// reverse-transform true.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execSync } = require("child_process");

// [2026-11-03 alex] was a hardcoded scratch worktree + top-level throw new Error('unexpected exit code: '),
// which is red on every other machine (ENOENT) and red here too (vitest aborts
// the suite). Pins are content-addressed, so only the root had to move.
const WT = path.resolve(__dirname, "..", "..", "..");
const HOST = path.join(WT, "src", "runtime", "routine-agent", "index.js");
const PART = path.join(WT, "src", "runtime", "routine-agent", "index-history.js");
const sha1 = (b) => crypto.createHash("sha1").update(b).digest("hex");

// 2026-11-19: loadOptional now goes through runtime/util/optional-module (the single owner for optional
// requires, added for security/detect-non-literal-require). Host sha1/line pin move by the import only.
describe("r209 - u273 routine-agent execution-history split lineage", () => {
  it("pins the index.js -> index-history.js seam", () => {
    // vitest owns the verdict — no pass/fail tally to drift out of sync.
    const ck = (name, cond) => expect(cond, name).toBe(true);

    const hBuf = fs.readFileSync(HOST);
    const pBuf = fs.readFileSync(PART);
    const h = hBuf.toString("utf8");
    const p = pBuf.toString("utf8");
    const hLines = h.split("\n");
    const pLines = p.split("\n");
    const hContent = hLines.length - (h.endsWith("\n") ? 1 : 0);
    const pContent = pLines.length - (p.endsWith("\n") ? 1 : 0);

    // [2026-12-19 re-anchor, Brian] pro-strip: AME/NightShift requires removed and the
    // unreachable post-strip code deleted -> host 787L -> 777L after the pre-commit formatter pass, sha re-measured.
    // The execution-history split zone (G2/G3/G7) was not touched at all.
    // G1 — host hygiene
    // [2026-11-19 re-pin, debt/ra-idx88] init() CC38→0 surgery extracted 8 single-owner
    // helpers (feature wiring + re-init branches). Host shape-only change: sha/line
    // pins re-measured; zone (part) pins + G4–G7 lineage/behaviour all unchanged.
    // [2026-12-23 re-anchor] enquiry-watch wiring: _wireEnquiryWatch() added after _wireSmartMonitor ->
    // host +16L (781 -> 797), sha re-measured. The execution-history split zone (G2/G3/G7) untouched.
    // [2026-12-24 re-anchor] meeting-reminder wiring: one-line require + initFromAgent(this) after
    // _wireMorningBriefing -> host +1L (797 -> 798), sha re-measured. Zone (G2/G3/G7) untouched.
    ck("G1.1 host sha1 pin", sha1(hBuf) === "1e3723e0a9b821e5a8ff372dc9b7df246847e2d3");
    ck("G1.2 host 798L (<=800)", hContent === 798 && hContent <= 800);
    ck("G1.3 host LF-only", !hBuf.toString("binary").includes("\r\n"));
    ck("G1.4 host no BOM", !(hBuf[0] === 0xef && hBuf[1] === 0xbb && hBuf[2] === 0xbf));
    ck("G1.5 host trailing NL", h.endsWith("\n"));

    // G2 — part hygiene
    ck("G2.1 part sha1 pin", sha1(pBuf) === "86b69c8f222b390f0782c80e50696b05c8397b0f");
    ck("G2.2 part 75L", pContent === 75);
    ck(
      "G2.3 part LF-only + no BOM",
      !pBuf.toString("binary").includes("\r\n") && !(pBuf[0] === 0xef && pBuf[1] === 0xbb && pBuf[2] === 0xbf),
    );
    ck(
      "G2.4 part header notes u273 + zone sha",
      p.includes("[u273]") && p.includes("08b0dbc9ae1b5142cd28826b70d9b2afe156e48c"),
    );

    // G3 — zone inside part (part L6..L73, header = 5 lines)
    const zone = pLines.slice(5, 73).join("\n");
    ck(
      "G3.1 zone 68L transform-verbatim sha pin",
      sha1(Buffer.from(zone, "utf8")) === "0ea7edb7fee07d63bd2845a08e335dda6c796891",
    );
    ck('G3.2 zone starts getExecutionHistory doc "/**" (L6)', pLines[5] === "/**");
    ck(
      "G3.3 zone function head getExecutionHistory (L9)",
      pLines[8] === "function getExecutionHistory(taskId = null, limit = 20) {",
    );
    ck("G3.4 zone function head getHealthReport (L33)", pLines[32] === "function getHealthReport() {");
    ck('G3.5 zone ends getHealthReport close "}" (L73)', pLines[72] === "}");
    ck(
      "G3.6 part exports getExecutionHistory+getHealthReport",
      /module\.exports = \{ getExecutionHistory, getHealthReport \};/.test(p),
    );

    // G4 — host zero residue (defs live only in part)
    ck("G4.1 host no getExecutionHistory method def", !/\n {2}getExecutionHistory\(/.test(h));
    ck("G4.2 host no getHealthReport method def", !/\n {2}getHealthReport\(/.test(h));
    ck("G4.3 host no stalledTasks logic (moved to part)", !h.includes("stalledTasks.push"));
    ck("G4.4 host no historyPath logic (moved to part)", !h.includes(".yoy-execution-log.json"));
    ck("G4.5 host keeps method banner reference", h.includes("execution-history/health family"));

    // G5 — wiring: exactly one require, prototype bind, exports intact
    ck("G5.1 exactly one part require", (h.match(/require\("\.\/index-history\.js"\)/g) || []).length === 1);
    ck(
      "G5.2 exactly one Object.assign prototype bind",
      (h.match(/Object\.assign\(RoutineAgent\.prototype, require\("\.\/index-history\.js"\)\);/g) || []).length === 1,
    );
    const classCloseIdx = hLines.findIndex((l) => l === "}");
    const bindIdx = hLines.findIndex((l) => l.startsWith("Object.assign(RoutineAgent.prototype"));
    ck("G5.3 bind after class close", bindIdx > classCloseIdx && bindIdx !== -1);
    const expStmtIdx = hLines.findIndex((l) => /^module\.exports = \{ routineAgent \};$/.test(l));
    ck("G5.4 exports statement after bind", expStmtIdx > bindIdx && expStmtIdx !== -1);
    ck("G5.5 singleton exports intact", /module\.exports = \{ routineAgent \};/.test(h));

    // G6 — runtime: part direct + prototype identity + behaviour smoke
    delete require.cache[require.resolve(PART)];
    const part = require(PART);
    ck(
      "G6.1 part exports two functions",
      typeof part.getExecutionHistory === "function" && typeof part.getHealthReport === "function",
    );
    delete require.cache[require.resolve(HOST)];
    const mod = require(HOST);
    ck("G6.2 routineAgent singleton exported", mod.routineAgent && typeof mod.routineAgent === "object");
    ck(
      "G6.3 prototype identity getExecutionHistory",
      mod.routineAgent.getExecutionHistory === part.getExecutionHistory,
    );
    ck("G6.4 prototype identity getHealthReport", mod.routineAgent.getHealthReport === part.getHealthReport);
    ck(
      "G6.5 getHealthReport not-ready guard",
      JSON.stringify(mod.routineAgent.getHealthReport()) === JSON.stringify({ error: "RoutineAgent not initialized" }),
    );
    ck(
      "G6.6 getExecutionHistory deterministic [] for unknown taskId",
      JSON.stringify(mod.routineAgent.getExecutionHistory("r209-no-such-task", 5)) === "[]",
    );

    // G7 — lineage: PINNED pre-split blob zone == reverse-transform(part zone), byte-for-byte
    // NOTE (f1827): baseline MUST be an immutable blob SHA, never `origin/main:` / `HEAD:`.
    // A mutable ref flips to post-split the moment this PR lands -> permanent false-red (cf. r207).
    const PRE_SPLIT_BLOB = "837becfa51c0e23ed3f9130c1e8f99e7e6ac431f";
    const orig = execSync("git -C " + JSON.stringify(WT) + " cat-file blob " + PRE_SPLIT_BLOB)
      .toString()
      .split("\n");
    ck(
      "G7.1a pre-split blob immutable identity (hash-object round-trip)",
      execSync("git -C " + JSON.stringify(WT) + " hash-object --stdin", { input: orig.join("\n") })
        .toString()
        .trim() === PRE_SPLIT_BLOB,
    );
    ck(
      "G7.1c zone boundaries anchor: doc-comment opener + closing brace",
      /^\s*\/\*\*/.test(orig[696]) && /^\s*\}\s*$/.test(orig[763]),
    );
    const origZone = orig.slice(696, 764).join("\n");
    ck("G7.2 origin zone sha pin", sha1(Buffer.from(origZone, "utf8")) === "08b0dbc9ae1b5142cd28826b70d9b2afe156e48c");
    const rev = zone
      .split("\n")
      .map((l) => (l.startsWith("function ") ? l.slice(9) : l))
      .map((l) => (l === "" ? l : "  " + l));
    ck("G7.3 reverse-transform == origin zone byte-equal", rev.join("\n") === origZone);
  });
});
