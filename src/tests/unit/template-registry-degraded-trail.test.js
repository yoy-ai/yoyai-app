/**
 * Pin test — template-registry bounded degraded trail (AME W1109, 2026-11-09).
 *
 * WHY: src/app-control/template-registry.js is Tier 0 capability routing,
 * consulted BEFORE APP_CAPABILITY_MAP, and its catch blocks all answered
 * "assume not installed / fall back". A permanently broken probe (cli-hub
 * crashed, PATH broken, venv path moved) then produced EXACTLY the output of an
 * app that genuinely has no template: no app control, no error, no trace.
 * Silence was indistinguishable from a healthy negative.
 *
 * Convention: local-embedder degraded trail (32a40dfcf), image-enrichment
 * silent-catch fix (2026-11-09). What each pin proves is owned by its it()
 * title below, not restated here.
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";

const SRC = path.resolve(__dirname, "../..");
const src = fs.readFileSync(path.join(SRC, "app-control/template-registry.js"), "utf8");

// ── single owners for every literal this file asserts on ────────────────────
// Spelled once here, derived or injected everywhere else. Before this the log
// tag had 2 hand-copies, the scan site key 2, the trail cap 4 and the
// distinct-failure count 4 — 12 sites over 4 families — so a source edit could
// satisfy one copy and invalidate another while the suite stayed green: the
// same "silence looks like health" failure this test exists to prevent.
const TAG = "[template-registry]";
const CAP = 6; // must equal _TREG_TRAIL_CAP in the source
const DISTINCT = 10; // > CAP, so the cap is genuinely exercised
const SITES = {
  pathProbe: "isCLITemplateInstalled/path-probe",
  hubInfo: "isCLITemplateInstalled/hub-info",
  scan: "getInstalledCLISet/scan",
  version: "isHubAvailable/version",
  entryProbe: "getTemplateCapabilities/entry-probe",
  venvStat: "getTemplateCapabilities/venv-stat",
};

describe("template-registry — source pins", () => {
  it("has no empty catch body left", () => {
    // `catch {}` / `catch (e) {}` with a genuinely empty body.
    const empty = src.match(/catch\s*(\([^)]*\))?\s*\{\s*\}/g) || [];
    expect(empty).toEqual([]);
  });

  it("reports every one of the six degradation sites", () => {
    const sites = Object.values(SITES);
    expect(new Set(sites).size).toBe(sites.length); // no key silently double-counted
    for (const s of sites) expect(src).toContain(s);
  });

  it("the trail helper never reads err.message (would leak command lines / app names)", () => {
    const start = src.indexOf("const _TREG_TRAIL_CAP");
    const end = src.indexOf("function normalizeAppName");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const helper = src.slice(start, end);
    expect(helper).not.toMatch(/\.message/); // not even a template read
    expect(helper).toContain("err.code || err.name");
    expect(src).toContain("NEVER read err.message");
    // The only err.message READS left are the two pre-existing YOY_DEBUG-gated
    // warns (${err.message} template form). Count the interpolations, not the
    // bare token, so this file's own doc comment cannot satisfy the pin.
    expect((src.match(/\$\{err\.message\}/g) || []).length).toBe(2);
  });

  it("trail is bounded: dedupe set + hard cap", () => {
    expect(src).toMatch(new RegExp("const _TREG_TRAIL_CAP = " + CAP + ";"));
    expect(src).toMatch(/_tregTrailSeen\.has\(key\)/);
    expect(src).toMatch(/_tregTrailSeen\.add\(key\)/);
    expect(src).toMatch(/_tregTrailEmitted >= _TREG_TRAIL_CAP/);
    // the helper must not be able to throw from inside a catch block
    expect(src).toMatch(/function _tregTrail\(site, err\) \{\s*\n\s*try \{/);
  });

  // Re-anchor 2026-12-18 (PR #5206 guard-drift): template-registry.js gained
  // _ensureHubBin() at all five Tier-0 exec sites and a searchTemplate() fuzzy
  // fallback in lookupTemplate(). Both additions must obey the same
  // degraded-trail contract as the six sites above — a failure is reported by
  // name, never swallowed. Pinning them here puts the new source under this
  // guard so the next edit to template-registry.js is checked against it.
  it("bootstrap + fuzzy search obey the degraded-trail contract", () => {
    expect(src).toMatch(/_tregTrail\("searchTemplate", err\)/);
    // every Tier-0 exec site runs the bootstrap first (5 sites today)
    expect((src.match(/await _ensureHubBin\(\);/g) || []).length).toBeGreaterThanOrEqual(5);
    // a bootstrap failure is observable, not a silent empty catch
    expect(src).toContain("_hubBootstrapFailed = true");
  });
});

describe("template-registry — behaviour with a dead CLI hub", () => {
  const harness = `
    const ROOT = ${JSON.stringify(SRC)};
    const TAG = ${JSON.stringify(TAG)};
    const DISTINCT = ${JSON.stringify(DISTINCT)};
    const logger = require(ROOT + "/runtime/logger.js");
    const warns = [];
    logger.warn = (msg) => { warns.push(String(msg)); };
    const cp = require("child_process");
    let codes = null, idx = 0;
    cp.exec = function (cmd, opts, cb) {
      const code = codes ? codes[idx++ % codes.length] : "ENOENT";
      const e = new Error("stub exec failure");
      e.code = code;
      process.nextTick(function () { cb(e, "", ""); });
      return { on: function () {}, kill: function () {} };
    };
    const tr = require(ROOT + "/app-control/template-registry.js");
    const ours = () => warns.filter(function (w) { return w.indexOf(TAG) !== -1; });
    (async function () {
      const out = {};
      const set = await tr.getInstalledCLISet();
      out.setIsSet = set instanceof Set;
      out.setSize = set.size;
      out.warnsAfterScan = ours().length;

      out.probe1Null = (await tr.probeApp("blender")) === null;
      const afterProbe1 = ours().length;
      out.probe2Null = (await tr.probeApp("gimp")) === null;
      out.dedupedAcrossCalls = ours().length === afterProbe1;

      codes = Array.from({ length: DISTINCT }, function (_, i) { return "C" + (i + 1); });
      for (let i = 0; i < DISTINCT; i++) await tr.probeApp("app" + i);
      out.totalOurs = ours().length;
      out.sample = ours()[0] || "";
      console.log("###JSON###" + JSON.stringify(out));
    })().catch(function (e) {
      console.log("###JSON###" + JSON.stringify({ threw: String(e && e.stack) }));
    });
  `;

  const run = () => {
    const r = spawnSync(process.execPath, ["-e", harness], {
      encoding: "utf8",
      timeout: 30000,
      cwd: SRC,
    });
    const line = String(r.stdout || "").split("###JSON###")[1];
    expect(line, `harness produced no JSON. stderr=${r.stderr}`).toBeTruthy();
    return JSON.parse(line.trim());
  };

  const out = run();

  it("never throws — degraded routing still fails open", () => {
    expect(out.threw).toBeUndefined();
    expect(out.setIsSet).toBe(true);
    expect(out.setSize).toBe(0);
    expect(out.probe1Null).toBe(true);
    expect(out.probe2Null).toBe(true);
  });

  it("reports the degradation with a named site", () => {
    expect(out.warnsAfterScan).toBeGreaterThanOrEqual(1);
    expect(out.sample).toContain(TAG + " degraded");
    expect(out.sample).toContain(SITES.scan);
  });

  it("dedupes the same (site, code) across separate uncached calls", () => {
    expect(out.dedupedAcrossCalls).toBe(true);
  });

  it(`holds the hard cap at ${CAP} even under ${DISTINCT} distinct failures`, () => {
    expect(out.totalOurs).toBeLessThanOrEqual(CAP);
    expect(out.totalOurs).toBeGreaterThan(1); // and it did keep reporting
  });
});
