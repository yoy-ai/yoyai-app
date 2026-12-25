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

  // Re-anchor 2026-12-19 (PR #5219 guard-drift): fetchTemplateList() gained a
  // 30 s timeout budget and a negative cache. The previous 10 s budget sat
  // BELOW the measured cold start of `cli-hub list --json` (11,557 ms), so the
  // list call timed out on every probe → returned [] → lookupTemplate() null →
  // the Tier-0 bridge reported "no template" while the hub was healthy. And
  // with no negative cache, each of 15 init probes paid its own 10 s serially
  // (≈3 min engine-init stall). Both rules must stay pinned here so a future
  // edit cannot quietly shrink the budget back under the measured cost or
  // drop the failure trail.
  it("list-timeout budget clears the measured cold start, failure is cached + reported", () => {
    // budget strictly above the measured 11,557 ms cold start (never back to 10 s)
    const m = src.match(/const TEMPLATE_LIST_TIMEOUT_MS = (\d+);/);
    expect(m).not.toBeNull();
    expect(Number(m[1])).toBeGreaterThan(11557);
    // negative cache: a timed-out list is not retried by the next probe
    expect(src).toMatch(/const TEMPLATE_LIST_FAIL_COOLDOWN_MS = \d+;/);
    expect(src).toContain("_templateListFailedAt");
    // the failure is reported by name through the bounded degraded trail
    expect(src).toMatch(/_tregTrail\("fetchTemplateList\/list", err\)/);
    expect((src.match(/timeout: TEMPLATE_LIST_TIMEOUT_MS/g) || []).length).toBe(1);
  });

  // Re-anchor 2026-12-19 (PR #5222 guard-drift): autoInstallTemplate()'s
  // `cli-hub install` exec now carries pip's PEP 668 override env. Measured:
  // on Homebrew Python the pip that cli-hub shells out to refuses instantly
  // ("error: externally-managed-environment") so EVERY on-demand auto-install
  // died before downloading anything. The env must stay on that exec — losing
  // it silently re-breaks the whole on-demand install path.
  it("auto-install passes the PEP 668 pip override env", () => {
    const install = src.slice(
      src.indexOf("async function autoInstallTemplate"),
      src.indexOf("async function probeApp"),
    );
    expect(install).toContain('PIP_BREAK_SYSTEM_PACKAGES: "1"');
    expect(install).toContain('PIP_USER: "1"');
    // the env must be spread from process.env — a bare env would drop PATH/HOME
    expect(install).toMatch(/env:\s*\{\s*\.\.\.process\.env,/);
  });

  // Re-anchor 2026-12-19 (PR #5227 guard-drift): two measured defects fixed in
  // one change. (A) searchTemplate() accepted ANY fuzzy hit from `cli-hub
  // search` — MEASURED: search "Notes" → hit "notebooklm" (query only a mid-word
  // substring) → probeApp probed and installed an unrelated CLI. The
  // plausibility guard must stay: the hit name must correlate with the query
  // (equal / prefix / contained). (B) probeApp() awaited autoInstallTemplate()
  // — MEASURED 192 s (Notes) and 195 s (Chrome) stalls, still null, because a
  // real install takes 2–6 min. The install must now fire in the background so
  // a capability probe never blocks on pip; its timeout is the completion
  // window (>= 10 min), not a probe stall.
  it("fuzzy hits are plausibility-checked and a probe never blocks on pip install", () => {
    // (A) the hit is rejected before any install when it does not correlate
    expect(src).toMatch(
      /const plausible = nn === nq \|\| nn\.startsWith\(nq\) \|\| nq\.startsWith\(nn\) \|\| nq\.includes\(nn\);/,
    );
    expect(src).toContain("if (!plausible) return null;");
    // (B) probeApp fires the install without awaiting it — no 3-min stall path
    expect(src).toMatch(/autoInstallTemplate\(template\.name\)\.catch\(\(\) => \{\}\);/);
    expect(src).not.toMatch(/installed = await autoInstallTemplate\(/);
    // the install budget is the background completion window, never back to 180 s
    const install = src.slice(
      src.indexOf("async function autoInstallTemplate"),
      src.indexOf("async function probeApp"),
    );
    const tm = install.match(/timeout: (\d+),/);
    expect(tm).not.toBeNull();
    expect(Number(tm[1])).toBeGreaterThanOrEqual(600000);
  });

  // Re-anchor 2026-12-19 (PR #5232 follow-up guard-drift): after the hub-version
  // memo, MEASURED engine.init() was still 14,047 ms — ~13 s of it spent in
  // `degraded isCLITemplateInstalled/path-probe` + `degraded searchTemplate`,
  // because isCLITemplateInstalled() exec'd a `command -v` + `cli-hub info`
  // (917 ms) PAIR per probed app (68 apps at init). The installed entry points
  // are just cli-anything-* binaries in a handful of dirs, so ONE scan must
  // answer every template via a local Set lookup.
  it("installed-harness lookup is one scan, covers pipx user-bin, and falls back on scan failure", () => {
    // (A) one-shot scan: single exec of the entry-point glob, memoised per CACHE_TTL
    const scan = src.slice(
      src.indexOf("async function getInstalledHarnessSet"),
      src.indexOf("async function isCLITemplateInstalled"),
    );
    expect(scan).toMatch(/ls -1 ~\/\.local\/bin\/cli-anything-\*/);
    // (B) MEASURED: the 4 installed harnesses live in ~/Library/Python/<ver>/bin,
    //     NOT on PATH — the old PATH probe reported them "not installed"
    expect(scan).toMatch(/"\$HOME"\/Library\/Python\/\*\/bin\/cli-anything-\*/);
    // the scan is bounded — never an unbounded shell hang
    expect(scan).toMatch(/timeout: 5000/);
    // (C) a failed scan returns null so the caller keeps the legacy probes —
    //     it must never silently report every template as "not installed"
    expect(scan).toMatch(/return null; \/\/ caller falls back to the legacy probes/);
    // the set-hit path replaces the per-app exec pair and is memoised
    const probe = src.slice(
      src.indexOf("async function isCLITemplateInstalled"),
      src.indexOf("async function autoInstallTemplate"),
    );
    expect(probe).toMatch(/const harnessSet = await getInstalledHarnessSet\(\);/);
    expect(probe).toMatch(/const hit = harnessSet\.has\(safe\.toLowerCase\(\)\);/);
    // the legacy probes remain reachable as the fallback (not deleted)
    expect(probe).toContain("const entryPoint = `cli-anything-${safe}`;");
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

// Re-anchor 2026-12-19 (guard-drift): live E2E probe of engine.init() on the
// build machine hung > 120 s with 68 discovered apps. Measured cost model:
//   isHubAvailable() exec'd `cli-hub --version` (1,825 ms) per probed app → ~124 s
//   lookupTemplate() exec'd `cli-hub search`  (1,070 ms) per probed app →  ~73 s
// Both must stay bounded: hub-version memo + failure cooldown, a local
// catalogue match for plausible hits, and a per-process cap on the exec search.
describe("template-registry — Tier-0 probe cost is bounded (init stall fix)", () => {
  it("memoises the hub-version probe and cools down a failed one", () => {
    expect(src).toMatch(/const HUB_VERSION_FAIL_COOLDOWN_MS = \d+;/);
    expect(src).toContain("_hubAvailableAt");
    expect(src).toContain("_hubVersionFailedAt");
  });

  it("answers plausible hits locally and caps the exec search per process", () => {
    expect(src).toMatch(/const SEARCH_EXEC_BUDGET = \d+;/);
    expect(src).toMatch(/function _localTemplateMatch\(templates, nq\)/);
    expect(src).toContain("_searchExecUsed++");
    // the exec search must remain the bounded fallback (never removed)
    expect(src).toMatch(/return await searchTemplate\(appName\)/);
  });
});

// Re-anchor 2026-12-19 (guard-drift): measured on the build machine after
// PR #5241 — probeApp(Canva) 6,881 ms, probeApp(Keynote) 3,124 ms,
// probeApp(Numbers) 1,551 ms, Pages/Telegram 0 ms, getInstalledHarnessSet 7 ms.
// The residual cost is the catalogue itself: `cli-hub list --json` is exec'd
// cold by the FIRST probe of EVERY process start (~6.6 s measured, 11.5 s
// worst), so every YOY launch paid it again. Persist it — a warm start reads
// the JSON off disk, while the in-memory TTL refresh must still re-exec cli-hub.
describe("template-registry — template catalogue disk cache (init stall fix 2)", () => {
  it("reads a persisted catalogue before exec'ing cli-hub", () => {
    expect(src).toContain("_readTemplateDiskCache");
    expect(src).toContain("_writeTemplateDiskCache");
    expect(src).toContain("_templateDiskChecked");
    // the warm-start branch must run BEFORE the exec try-block
    const iDisk = src.indexOf("const onDisk = _readTemplateDiskCache()");
    const iExec = src.indexOf("list --json 2>/dev/null");
    expect(iDisk).toBeGreaterThan(-1);
    expect(iExec).toBeGreaterThan(iDisk);
  });

  it("never lets the cache path break a lookup (optimisation only)", () => {
    expect(src).toMatch(/function _readTemplateDiskCache\(\)[\s\S]*?catch \(err\) \{\s*return null;/);
    expect(src).toMatch(/function _writeTemplateDiskCache\(templates\)[\s\S]*?catch \(err\) \{/);
  });

  it("persists only after a successful parse and keeps refresh on TTL", () => {
    expect(src).toMatch(/_writeTemplateDiskCache\(templates\);\s*\n\s*return templates;/);
    expect(src).toContain("const TEMPLATE_DISK_CACHE_TTL_MS");
  });
});

// Re-anchor 2026-12-19 (guard-drift): measured on the build machine AFTER
// PR #5243 (catalogue disk cache). Warm probe (cache on disk, 103 rows):
//   probeApp(Canva) 3,144 ms · Keynote 1,028 ms · Numbers 1,193 ms
//   Pages 0 ms · Telegram 0 ms · getInstalledCLISet 5 ms → init ≈ 5.4 s
// Residual cost = the exec `cli-hub search` fallback, 1,070 ms per call, paid
// by the 3 budgeted probes. `cli-hub search` greps the SAME catalogue that
// fetchTemplateList() already holds in memory (measured: search blender / gimp
// / jimeng → rows that are all in `cli-hub list --json`; search keynote /
// numbers → "No CLIs matching"), so the exec adds no hit — answer locally.
describe("template-registry — local catalogue scan replaces the exec search (init stall fix 3)", () => {
  it("scans the loaded catalogue locally before any subprocess", () => {
    expect(src).toMatch(/function _catalogueScan\(templates, nq\)/);
    const iScan = src.indexOf("_catalogueScan(catalogue, normalizeAppName(q))");
    const iExec = src.indexOf(" search ${safeQ}");
    expect(iScan).toBeGreaterThan(-1);
    expect(iExec).toBeGreaterThan(iScan);
  });

  it("still refuses a mid-word substring hit (description must match a whole token)", () => {
    expect(src).toContain("desc.split(/[^a-z0-9]+/).includes(nq)");
  });

  it("keeps the exec path + its budget as the (now rarely reached) fallback", () => {
    expect(src).toMatch(/return await searchTemplate\(appName\)/);
    expect(src).toMatch(/const SEARCH_EXEC_BUDGET = \d+;/);
  });
});

// Re-anchor 2026-12-19 (guard-drift): measured on the build machine AFTER
// PR #5246 (local catalogue scan). Warm probe (cache on disk, 103 rows):
//   probeApp(Canva) 2,840 ms · Keynote 0 ms · Numbers 0 ms · Pages 0 ms
//   Telegram 0 ms · getInstalledCLISet 7 ms
// Residual cost = isHubAvailable() re-paying the 1,825 ms `cli-hub --version`
// exec on the FIRST probe of every fresh process, even though a <24 h on-disk
// catalogue (written by a successful `cli-hub list --json`) already proves the
// hub works. Trust that proof: read the disk cache (~2 ms) before spawning.
describe("template-registry — fresh on-disk catalogue proves the hub is available (init stall fix 4)", () => {
  it("answers available from the disk cache before the --version exec", () => {
    const iMemo = src.indexOf("if (_hubAvailableAt && now - _hubAvailableAt < CACHE_TTL) return true;");
    const iDisk = src.indexOf("if (_readTemplateDiskCache()) {");
    const iExec = src.indexOf("--version 2>/dev/null");
    expect(iMemo).toBeGreaterThan(-1);
    expect(iDisk).toBeGreaterThan(iMemo);
    expect(iExec).toBeGreaterThan(iDisk);
  });

  it("marks the hub as verified for CACHE_TTL when the disk proof hits", () => {
    expect(src).toMatch(/_hubAvailableAt = now;\s*\n\s*_hubVersionFailedAt = 0;\s*\n\s*return true;/);
  });

  it("still falls through to the exec when the cache is missing or stale", () => {
    expect(src).toMatch(/if \(_readTemplateDiskCache\(\)\) \{[\s\S]*?\}\s*\n\s*try \{\s*\n\s*await _ensureHubBin\(\);/);
  });
});
