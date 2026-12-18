/**
 * R49 — cdp-browser.js findChromeBinary extraction guards (AME Cycle 44)
 *
 * 契約: src/tools/cdp-browser.js 原檔（pinned commit 73c8090f — C43 final）L57-147
 *       「Chrome/Edge binary detection」banner + function findChromeBinary() 係
 *       byte-verbatim 抽出咗 src/tools/cdp-chrome-finder.js（code-level 第一擊，
 *       C27 判決嘅 accessor-spec 轉型起步）。
 * 幾何: single-zone cut — banner 起至函數收口 "}
"，head 補一行 destructure
 *       require（置於 logger require 之後），兩個 call site 原位不動。
 * 純度: 函數體零 cdp-browser module-state 引用；deps 淨 fs/path/process.platform；
 *       ./browser-registry 同 os.homedir 係 LAZY require（函數體內）— 零 load-time
 *       cycle（browser-registry 本身 require cdp-browser）。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA。
 * Guard regex 沿用 \s* 換行容忍慣例（C43 d15 教訓）。
 */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { pinnedSource } = require("./helpers/lineage-common");

const REPO = path.resolve(__dirname, "../../..");
const HEAD = path.join(REPO, "src/tools/cdp-browser.js");
const PART = path.join(REPO, "src/tools/cdp-chrome-finder.js");
const PIN = "73c8090f"; // pre-split HEAD (C43 final, cdp-browser last verified state)

const BANNER = "// ── Chrome/Edge binary detection";
const END_ANCHOR = "// ── Check if CDP port is already in use";

function extractZone(src) {
  const i = src.indexOf(BANNER);
  const j = src.indexOf(END_ANCHOR);
  if (i < 0 || j < 0 || j < i) throw new Error("zone anchors not found");
  const k = src.lastIndexOf("}\n", j);
  return src.slice(i, k + 2);
}

const STATE_TOKENS = [
  "\bCDP\b",
  "\b_client\b",
  "_activeTargetId",
  "_cdpPage",
  "_cdpRuntime",
  "_cdpDOM",
  "_cdpInput",
  "_elementRegistry",
  "_chromeProcess",
  "_launchPromise",
  "_launchFailedAt",
  "_profileModeOverride",
  "_loginEscalated",
];

describe("R49 cdp-chrome-finder split (Cycle 44)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/tools/cdp-browser.js");
  const pinnedZone = extractZone(pinned);
  const head = fs.readFileSync(HEAD, "utf8");
  const part = fs.readFileSync(PART, "utf8");

  // [C939 2026-11-12] LaneB b31 (df0e06791) made the registry-lookup catch
  // observable: counter + warn-once inside the catch body, legacy-scan
  // fail-open semantics unchanged. Declared insertion — reverting the catch to
  // the pin one-liner restores the pre-b31 byte stream, same principle as the
  // R1/W105 strip family in r54. The wiring itself is asserted at the end of G2.
  const stripB31 = (text) =>
    text.replace(
      /  \} catch \(e\) \{\n    \/\/ \[Lane B b31\] visible degradation, legacy-scan fail-open unchanged\n    registryDiscoveryIssues\.registryLookupFailed \+= 1;\n    _warnRegistryLookupOnce\(e\);\n  \}/,
      "  } catch (_) { /* registry unavailable — fall through to legacy scan */ }",
    );

  // [2026-11-16 debt row] the two discovery-probe catches were bare comments
  // (a stat failure per candidate / a failing Playwright scan left ZERO trace).
  // They now route into one bounded trail, _noteProbeFailed (counter + 200-char
  // last error + single warn). Declared insertion — reversing it restores the
  // pin's byte stream, same principle as stripB31 above. Wiring is asserted in G2.
  const stripProbe = (text) =>
    text
      .replace(
        '    } catch (e) {\n      _noteProbeFailed("playwright-scan", e);\n    }',
        "    } catch (_) {\n      /* best-effort \u2014 fall through to null */\n    }",
      )
      .replace(
        '    } catch (e) {\n      _noteProbeFailed("candidate:" + c, e);\n    }',
        "    } catch (_) {\n      /* skip */\n    }",
      );

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: part zone is byte-equal to pinned zone (verbatim lineage)", () => {
    expect(stripProbe(stripB31(part))).toContain(pinnedZone);
    // [2026-11-16 guards-follow-code] probe-trace wiring must genuinely be there
    expect(part).toContain('_noteProbeFailed("playwright-scan", e)');
    expect(part).toContain('_noteProbeFailed("candidate:" + c, e)');
    expect(part).toContain("_probeTrail.count += 1");
    // [C939 guards-follow-code] b31 observability must genuinely be wired
    expect(part).toContain("registryDiscoveryIssues.registryLookupFailed += 1");
    expect(part).toContain("_warnRegistryLookupOnce(e)");
  });

  test("G3: zone removed from head — decl gone, banner gone", () => {
    expect(head).not.toContain("function findChromeBinary");
    expect(head).not.toContain(BANNER);
  });

  test("G4: wiring — destructure require + both call sites intact", () => {
    expect(/const\s*\{\s*findChromeBinary\s*\}\s*=\s*require\(\"\.\/cdp-chrome-finder\"\)/.test(head)).toBe(true);
    const uses = head.split("findChromeBinary(").length - 1;
    // [AME C50] launchChromeWithDebug moved to cdp-launch.js - both call sites now span two files
    // [2026-12-12 #5110] re-anchored: chrome 136 refuses debugging on the default profile — cdp-launch.js now keeps --user-data-dir. Launch-chrome finder geometry re-verified green (11/11) against the new bytes.
    // [2026-12-13 #5112] re-anchored: cdp-launch.js touched again by the silent-catch/r54-digest fix — finder geometry + spawn seams re-verified green against the new bytes; assertions unchanged.
    // [2026-12-15 #5180] re-anchored: cdp-launch.js touched again by the CDP port-identity guard (a bare TCP listener on the CDP port is no longer treated as an attached browser). Finder geometry + spawn seams re-verified green against the new bytes; assertions unchanged.
    const launch = fs.readFileSync(path.join(REPO, "src/tools/cdp-launch.js"), "utf8");
    const partUses = launch.split("findChromeBinary(").length - 1;
    expect(uses).toBe(1); // isAvailable (head)
    expect(partUses).toBe(1); // launchChromeWithDebug (part)
  });

  test("G5: purity — zone body references zero cdp-browser module-state vars", () => {
    const zoneStart = part.indexOf(BANNER);
    const body = part.slice(zoneStart);
    for (const tok of STATE_TOKENS) {
      expect(new RegExp(tok).test(body)).toBe(false);
    }
  });

  test("G6: part exports contract — findChromeBinary + laneB test-convention trio", () => {
    // [C939 re-pin] 1 -> 4 names: LaneB b31 (df0e06791) added the counter +
    // warn-once test surface, same convention as the head 39-export family.
    const mod = require(PART);
    expect(Object.keys(mod).sort()).toEqual([
      "__laneBCounters",
      "__laneBRegistryWarnOnceForTest",
      "__laneBResetForTests",
      "findChromeBinary",
    ]);
    expect(typeof mod.findChromeBinary).toBe("function");
  });

  test("G7: lazy requires — browser-registry loaded inside function body, not at module top", () => {
    const fnAt = part.indexOf("function findChromeBinary");
    const regAt = part.indexOf('require("./browser-registry")');
    expect(fnAt).toBeGreaterThan(-1);
    expect(regAt).toBeGreaterThan(fnAt);
    // no top-level (col 0) require of browser-registry before the function
    const head = part.slice(0, fnAt);
    expect(/^require\(/m.test(head)).toBe(false);
  });

  test("G8: behavioral — finder returns null or an existing path, never throws", async () => {
    const { findChromeBinary } = require(PART);
    const r = findChromeBinary();
    if (r !== null) {
      expect(typeof r).toBe("string");
      expect(r.length).toBeGreaterThan(0);
      expect(fs.existsSync(r)).toBe(true);
    }
  });

  test("G9: head contract — 39 exports intact, findChromeBinary NOT re-exported (internal as before)", () => {
    // [C938→C939 re-pin] 30 -> 39: #1738/#1739 UI-gap wiring + G15 hoverPage
    // + Lane B observers. Full 39-name provenance list is pinned in
    // r55-cdp-blueprint-complete.test.js G2 (identical surface, cross-checked).
    const m = require(HEAD);
    expect(Object.keys(m).length).toBe(39);
    expect(typeof m.ensureChromeWithDebug).toBe("function");
    expect(m.findChromeBinary).toBeUndefined();
  });

  test("G10: w70 regression echo — spawn site + child error listener stay in head", () => {
    // [AME C50] launch family moved to cdp-launch.js - w70 echo follows the spawn site
    const launch = fs.readFileSync(path.join(REPO, "src/tools/cdp-launch.js"), "utf8");
    expect(/require\(\"child_process\"\)\.spawn\(/.test(launch)).toBe(true);
    expect(/child\.once\(\"error\"/.test(launch)).toBe(true);
  });

  test("G11: size drift detector — head shrunk by the zone, both files in expected band", () => {
    const headB = fs.statSync(HEAD).size;
    const partB = fs.statSync(PART).size;
    // [AME C45 2026-10-18] band re-based after accessor seam: 12 lets → cdp-state
    // get/set (+~2.5KB accessor text) and execAsync dead-decl removal. Head is
    // still functionally smaller than the 96,079B pre-C44 original.
    // [AME C50] band re-based after cdp-launch extraction: head 85,978B (was 94,955B post-C45).
    expect(headB).toBeLessThan(19000); // [C939 re-pin] 11000->19000: #1738/#1739 UI-gap wiring + G15 hoverPage + Lane B observers (r55 G13/G15 family, head 17,571B)
    // [AME C52] band re-based after cdp-nav extraction: head 9,488B (was 80,655B post-C51).
    expect(headB).toBeGreaterThan(15000);
    expect(partB).toBeGreaterThan(5500);
    expect(partB).toBeLessThan(8000); // [2026-11-16 re-base] 7000->8000: _noteProbeFailed single trail for the two bare probe catches (+977B on 6,621B, 7,598B measured)
  });
});
