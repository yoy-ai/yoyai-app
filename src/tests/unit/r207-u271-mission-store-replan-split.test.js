"use strict";
describe("r207-u271-mission-store-replan-split", () => {
  it("pins its invariants", async () => {
    // r207 — [u271] mission-store replan/journal split lineage guard
    // Zone L755-L826 (applyReplan + readJournal) lifted from mission-store.js into
    // mission-store-replan.js (transform: dedent 2 + "function " prefix on 2 method heads).
    // All pins measured (measure-u271.cjs, fire f0757): host 762 content lines, part 81,
    // zone = part L8..L79, partZone sha bde422df..., origZone sha 61dbd608..., reverse-transform true.
    const fs = require("fs");
    const path = require("path");
    const os = require("os");
    const crypto = require("crypto");
    const { execSync } = require("child_process");

    const WT = path.resolve(__dirname, "..", "..", "..");
    const HOST = path.join(WT, "src/runtime/ame/mission-store.js");
    const PART = path.join(WT, "src/runtime/ame/mission-store-replan.js");
    const sha1 = (b) => crypto.createHash("sha1").update(b).digest("hex");

    let pass = 0,
      fail = 0;
    function ck(name, cond) {
      if (cond) {
        pass++;
      } else {
        fail++;
        console.error("  ✗ " + name);
      }
    }

    // Bounded diagnostic trail for the two swallowed failures below. A raw err message
    // can embed a whole git stderr dump; cap it so a failure stays one log line.
    const warn = (what, e) => console.error("  ⚠ " + what + ": " + String((e && e.message) || e).slice(0, 200));

    const hBuf = fs.readFileSync(HOST);
    const pBuf = fs.readFileSync(PART);
    const h = hBuf.toString("utf8");
    const p = pBuf.toString("utf8");
    const hLines = h.split("\n");
    const pLines = p.split("\n");
    const hContent = hLines.length - (h.endsWith("\n") ? 1 : 0);
    const pContent = pLines.length - (p.endsWith("\n") ? 1 : 0);

    // G1 — host hygiene
    // [re-anchor 2026-11-09 05:48] silent-catch sweep added degrade-with-voice
    // to _atomicWriteSync .bak + load() corrupt-ledger catch (Bible §5) —
    // 762→781L. Zone/delegation invariants (G3-G7) unchanged.
    // [re-anchor 2026-11-11 19:40] abcd070c0 (W-sweep 2026-11-09) added warn
    // trails to 4 formerly-silent degrade paths — journal append (L303),
    // lock reclaim (L670), lock release read (L692), lock unlink (L692) —
    // +35/-4 = 781→812L. Measured, not guessed: git cat-file blob of
    // origin/main:src/runtime/ame/mission-store.js = 2881e6480… / 812L.
    // The old ≤800 ceiling is now breached BY DESIGN (degrade observability
    // beat the line budget); cap raised 800→820 so the pin stays exact at 812
    // and any FUTURE growth still has to justify itself against a hard bound.
    // Zone/delegation invariants (G3-G7) re-verified untouched: warn trails all
    // sit outside the lifted L755-826 zone, G4 host-residue + G5 wiring + G6
    // prototype identity all still green.
    // [re-anchor 2026-11-16 05:2x] fs-owner sweep (#3181) added 9 provenance wrappers
    // at the top of the file — 812->855L, sha re-pinned. Zone invariants (G3-G7)
    // untouched: wrappers sit before the lifted L755-826 zone.
    // [re-anchor 2026-11-17 03:0x] Lane B §5: MissionStore._mkdir empty catch
    // (`/* exists */`) → bounded counter + warn-once owner, plus its two
    // module-level counters. 855->889L, sha re-pinned, hard bound 862->900 with
    // justification: the sweep removes a real silent-failure site (audit 205->204)
    // and the growth is the fix + its latch, not new capability. Zone invariants
    // G3-G7 are measured in the PART file and are untouched by this change.
    // [re-anchor 2026-11-22 14:2x] #4329 (AME ABANDONED + hygiene sweep) added
    // the terminal-state + structured-park paths at the top of the store —
    // 889→914L (+25L), sha re-pinned. Hard bound 900→925 keeps 11 lines of
    // headroom so the next growth still has to justify itself. Zone invariants
    // G3-G7 live in the PART and are unchanged (all still green).
    // [re-anchor 2026-11-26 13:4x] #4661 (status-vocabulary terminal-set) removed
    // the private UNIT_STATUS copy from the host — the canonical set now lives in
    // src/runtime/ame/status-vocabulary.js and the store imports it. 914→910L
    // (−4L net), sha re-pinned. Hard bound stays 925. Zone invariants G3-G7 live
    // in the PART and are unchanged.
    ck("G1.1 host sha1 pin", sha1(hBuf) === "1d0b84c685bd0c5728d34e48e19d177b3dc01ee7");
    ck("G1.2 host 910L (≤925)", hContent === 910 && hContent <= 925);
    ck("G1.3 host LF-only", !hBuf.toString("binary").includes("\r\n"));
    ck("G1.4 host no BOM", !(hBuf[0] === 0xef && hBuf[1] === 0xbb && hBuf[2] === 0xbf));
    ck("G1.5 host trailing NL", h.endsWith("\n"));

    // G2 — part hygiene
    ck("G2.1 part sha1 pin", sha1(pBuf) === "9e83cd97fd2e1f8c4ef452a4adc7754b05ab44d0");
    ck("G2.2 part 81L", pContent === 81);
    ck(
      "G2.3 part LF-only + no BOM",
      !pBuf.toString("binary").includes("\r\n") && !(pBuf[0] === 0xef && pBuf[1] === 0xbb && pBuf[2] === 0xbf),
    );
    ck("G2.4 part requires fs", /const fs = require\("fs"\);/.test(p));

    // G3 — zone inside part (part L8..L79, header = 7 lines)
    const zone = pLines.slice(7, 79).join("\n");
    ck(
      "G3.1 zone 72L transform-verbatim sha pin",
      sha1(Buffer.from(zone, "utf8")) === "bde422df04761f42ecc303c6beadb0425c5839d2",
    );
    ck('G3.2 zone starts applyReplan doc "/**" (L8)', pLines[7] === "/**");
    ck("G3.3 zone function head applyReplan (L12)", pLines[11] === 'function applyReplan(mutator, rationale = "") {');
    ck("G3.4 zone function head readJournal (L51)", pLines[50] === "function readJournal() {");
    ck('G3.5 zone ends readJournal close "}" (L79)', pLines[78] === "}");
    ck("G3.6 part exports applyReplan+readJournal", /module\.exports = \{ applyReplan, readJournal \};/.test(p));

    // G4 — host zero residue (defs live only in part)
    ck("G4.1 host no applyReplan method def", !/\n {2}applyReplan\(/.test(h));
    ck("G4.2 host no readJournal method def", !/\n {2}readJournal\(/.test(h));
    ck(
      "G4.3 host no replan mutator error string (moved to part)",
      !h.includes("applyReplan: mutator must return an array of units"),
    );
    ck("G4.4 host no readJournal corruption warn (moved to part)", !h.includes("readJournal: skipped"));

    // G5 — wiring: exactly one require, prototype bind, exports intact
    ck("G5.1 exactly one part require", (h.match(/require\("\.\/mission-store-replan\.js"\)/g) || []).length === 1);
    ck(
      "G5.2 exactly one Object.assign prototype bind",
      (h.match(/Object\.assign\(MissionStore\.prototype, require\("\.\/mission-store-replan\.js"\)\);/g) || [])
        .length === 1,
    );
    const classCloseIdx = hLines.findIndex((l) => l === "}");
    const bindIdx = hLines.findIndex((l) => l.startsWith("Object.assign(MissionStore.prototype"));
    ck("G5.3 bind after class close", bindIdx > classCloseIdx && bindIdx !== -1);
    const expStmtIdx = hLines.findIndex((l) =>
      /^module\.exports = \{ MissionStore, UNIT_STATUS, MISSION_STATUS, STALE_LOCK_MS \};$/.test(l),
    );
    ck("G5.4 exports statement after bind", expStmtIdx > bindIdx && expStmtIdx !== -1);
    ck(
      "G5.5 exports names intact",
      /module\.exports = \{ MissionStore, UNIT_STATUS, MISSION_STATUS, STALE_LOCK_MS \};/.test(h),
    );

    // G6 — runtime: part direct + prototype identity + behaviour smoke
    delete require.cache[require.resolve(PART)];
    const part = require(PART);
    ck(
      "G6.1 part exports two functions",
      typeof part.applyReplan === "function" && typeof part.readJournal === "function",
    );
    delete require.cache[require.resolve(HOST)];
    const mod = require(HOST);
    ck("G6.2 MissionStore exported class", typeof mod.MissionStore === "function");
    ck("G6.3 prototype identity applyReplan", mod.MissionStore.prototype.applyReplan === part.applyReplan);
    ck("G6.4 prototype identity readJournal", mod.MissionStore.prototype.readJournal === part.readJournal);
    ck("G6.5 legacy exports intact", mod.UNIT_STATUS && mod.MISSION_STATUS && typeof mod.STALE_LOCK_MS === "number");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r207-"));
    try {
      const ms = new mod.MissionStore({ dir, id: "r207" });
      ms.create({ objective: "r207 smoke", plan: [{ title: "u1" }, { title: "u2" }] });
      ck("G6.6 create planVersion 1", ms._data.planVersion === 1);
      const d = ms.applyReplan((units) => units.concat({ title: "u3" }), "r207 replan rationale");
      ck("G6.7 applyReplan appends unit + bumps version", d.units.length === 3 && d.planVersion === 2);
      const j = ms.readJournal();
      ck(
        "G6.8 readJournal sees replan entry",
        Array.isArray(j) &&
          j.some((e) => e.type === "replan" && e.rationale === "r207 replan rationale" && e.version === 2),
      );
    } finally {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (e) {
        warn("tmp cleanup failed", e);
      }
    }

    // G7 — lineage: origin/main original zone == part zone under declared transform
    // Baseline pinned to an immutable PRE-SPLIT BLOB SHA, not the mutable origin/main ref.
    // origin/main:src/runtime/ame/mission-store.js == this blob == lane merge-base blob as of f1810.
    // A ref-based baseline would false-red the moment this PR merges (origin/main then holds 762L).
    const PRE_SPLIT_BLOB = "8814a088d48e698151f89221c1471d815f16853f";
    let orig = "";
    try {
      orig = execSync("git cat-file blob " + PRE_SPLIT_BLOB, {
        cwd: WT,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (e) {
      warn("pre-split blob unreadable", e);
    }
    ck("G7.0 pinned pre-split blob reachable", orig.length > 30000);
    const origSha = sha1(Buffer.from(orig, "utf8"));
    ck("G7.1 pinned blob is pre-split (differs from lane host)", origSha !== sha1(hBuf));
    ck("G7.3 original sha pin", origSha === "5309be21c29cfdfcc76128db206424cb85c30bae");
    const origZone = orig.split("\n").slice(754, 826).join("\n");
    ck(
      "G7.4 original L755-L826 sha pin",
      sha1(Buffer.from(origZone, "utf8")) === "61dbd60820c9ae40b3553bdc2071cff25776c881",
    );
    const rebuilt = origZone.split("\n").map((l) => (l.startsWith("  ") ? l.slice(2) : l));
    rebuilt[4] = "function " + rebuilt[4];
    rebuilt[43] = "function " + rebuilt[43];
    ck("G7.5 reverse-transform(dedent2+fn-prefix) == part zone", rebuilt.join("\n") === zone);

    console.log(`r207 u271 mission-store-replan split: ${pass} pass, ${fail} fail`);
    if (fail ? 1 : 0) {
      throw new Error("guard reported failure");
    }
  });
});
