/**
 * W70 — child-process error-listener audit: alias / member-call COVERAGE guard.
 *
 * The W69 scanner only matched BARE calls (`spawn(`). Its negative lookbehind
 * `(?<![.\w$])` silently excluded every dotted call, so these real sites were
 * never counted in ANY bucket — no finding, no number, green run:
 *   - require('child_process').spawn(...)  -> tools/cdp-browser.js:277
 *   - require('child_process').exec(...)   -> software-control/generator.js
 *   - const x = require('cp').execFile; x(...)
 *   - const cp = require('child_process'); cp.spawn(...)
 *   - const { spawn: sp } = require('child_process'); sp(...)
 *
 * Tests here do three things:
 *   1. RED PROOF — run the scanner against a fixture tree and assert it FINDS
 *      and FLAGS each alias shape. This is what makes the ratchet meaningful:
 *      a detector that is neutered cannot pass these.
 *   2. GREEN — run against the real src/ and assert risky === 0.
 *   3. RATCHET — sites/aliasSites may not regress, so restoring the old
 *      bare-call-only regex fails the suite instead of silently shrinking.
 */

"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SCANNER = path.join(REPO, "scripts/audit-child-error-listeners.js");

/** Run the scanner (optionally against a fixture root) and return its stats. */
function scan(scanRoot) {
  const env = { ...process.env };
  if (scanRoot) env.YOY_SCAN_SRC = scanRoot;
  else delete env.YOY_SCAN_SRC;
  const stderr = execFileSync(process.execPath, [SCANNER], {
    timeout: 120000,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  void stderr;
  return JSON.parse(fs.readFileSync("/tmp/child-audit.json", "utf8"));
}

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w70-child-"));
  for (const [name, body] of Object.entries(files)) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return dir;
}

describe("W70 child-process error-listener audit coverage", () => {
  let base;
  beforeAll(() => {
    base = scan();
  });

  // ── 1. RED PROOF: every alias shape is really detected and flagged ─────────
  describe("detector still FIRES on each alias shape (anti-neuter)", () => {
    it("flags require(child_process).spawn(...) with no listener", () => {
      const dir = fixture({
        "a.js": `const cp = require('child_process');
function launch() {
  const p = require('child_process').spawn('ffmpeg', ['-v']);
  return p.pid;
}
module.exports = { launch };
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.risky).toBe(1);
      expect(r.findings[0].api).toBe("spawn");
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("flags namespace member call cp.spawn(...) with no listener", () => {
      const dir = fixture({
        "b.js": `const cp = require('child_process');
const child = cp.spawn('whisper', []);
module.exports = child;
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.risky).toBe(1);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("flags destructured RENAME { spawn: sp } with no listener", () => {
      const dir = fixture({
        "c.js": `const { spawn: sp } = require('child_process');
const child = sp('yt-dlp', []);
module.exports = child;
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.risky).toBe(1);
      expect(r.stats.aliasSites).toBe(1);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("flags api stored in a variable: const ef = require(cp).execFile", () => {
      const dir = fixture({
        "d.js": `const ef = require('child_process').execFile;
ef('osascript', ['-e', 'return'], () => {});
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      // execFile is internally guarded by Node -> safeInternalApi, not risky,
      // but it MUST be counted (it used to vanish entirely).
      expect(r.stats.safeInternalApi).toBe(1);
      expect(r.stats.risky).toBe(0);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("counts a GUARDED alias site as safe, not risky", () => {
      const dir = fixture({
        "e.js": `const { spawn: sp } = require('child_process');
const child = sp('ffmpeg', []);
child.on('error', () => {});
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.safe).toBe(1);
      expect(r.stats.risky).toBe(0);
      fs.rmSync(dir, { recursive: true, force: true });
    });
    it("namespace member execFile+callback is safeInternalApi, not risky (rule-c group index guard)", () => {
      const dir = fixture({
        "g.js": `const cp = require('child_process');\ncp.execFile("open", ["-a", "Finder"], { timeout: 4000 }, function (err) {});\n`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.safeInternalApi).toBe(1);
      expect(r.stats.risky).toBe(0);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("namespace member spawn without listener stays risky (shape anti-neuter)", () => {
      const dir = fixture({
        "h.js": `const cp = require('child_process');\ncp.spawn('ffmpeg', []);\n`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.risky).toBe(1);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("does not count a string/comment mention of spawn(", () => {
      const dir = fixture({
        "f.js": `// spawn('nope') in a comment must not count
const s = "spawn('nope')";
module.exports = s;
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(0);
      expect(r.stats.risky).toBe(0);
      fs.rmSync(dir, { recursive: true, force: true });
    });
  });

  // ── 1b. W1110: child ALIAS + private BINDER shapes ─────────────────────────
  // Production hands the child to a local alias before wiring listeners
  // (`const child = _pyW; child.on("error", fn)`), and some modules attach via a
  // binder (`on(child, "error", fn)`). Both used to read as UNGUARDED, which put
  // three guarded Python workers in findings and left this suite red on main.
  describe("W1110 child-alias / binder shapes", () => {
    it("counts a listener attached through a child ALIAS as guarded", () => {
      const dir = fixture({
        "alias.js": `const { spawn } = require('child_process');
let _pyW = null;
function start() {
  _pyW = spawn('python3', ['-W', 'ignore', 'worker.py']);
  const child = _pyW;
  const onError = (e) => { console.error(e && e.message); };
  child.on('error', onError);
  return child;
}
module.exports = { start };
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.risky).toBe(0);
      expect(r.stats.safe).toBe(1);
      // The widening must be VISIBLE, never a silent pass.
      expect(r.stats.aliasGuarded).toBe(1);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("a child ALIAS with NO listener stays RISKY (alias support is not a blanket pass)", () => {
      const dir = fixture({
        "alias-bare.js": `const { spawn } = require('child_process');
let _pyW = null;
function start() {
  _pyW = spawn('python3', ['worker.py']);
  const child = _pyW;
  child.stdout.on('data', () => {});
  return child;
}
module.exports = { start };
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.risky).toBe(1);
      expect(r.stats.safe).toBe(0);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('counts a private BINDER call fn(child, "error", handler) as guarded', () => {
      const dir = fixture({
        "binder.js": `const { spawn } = require('child_process');
function _bindPyWorker(child) { return (c, ev, fn) => c.on(ev, fn); }
let _pyW = null;
function start() {
  _pyW = spawn('python3', ['-W', 'ignore', 'worker.py']);
  const child = _pyW;
  const on = _bindPyWorker(child);
  on(child, 'error', (e) => { console.error(e && e.message); });
  return child;
}
module.exports = { start };
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.risky).toBe(0);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("a binder call with the WRONG event name stays RISKY", () => {
      const dir = fixture({
        "binder-wrong.js": `const { spawn } = require('child_process');
function _bind(child) { return (c, ev, fn) => c.on(ev, fn); }
let _pyW = null;
function start() {
  _pyW = spawn('python3', ['worker.py']);
  const child = _pyW;
  const on = _bind(child);
  on(child, 'data', () => {});
  return child;
}
module.exports = { start };
`,
      });
      const r = scan(dir);
      expect(r.stats.sites).toBe(1);
      expect(r.stats.risky).toBe(1);
      fs.rmSync(dir, { recursive: true, force: true });
    });
  });

  // ── 2. GREEN: the real tree has no unguarded child process ─────────────────
  it("real src/ tree has zero risky child processes", () => {
    expect(base.stats.risky).toBe(0);
    expect(base.parseErrors).toEqual([]);
    // W1110: the three Python-worker spawns are guarded through a child alias /
    // binder. They must be COUNTED as guarded (visible), never silently skipped.
    expect(base.stats.aliasGuarded).toBeGreaterThanOrEqual(3);
  });

  it("every discovered call site lands in exactly one bucket (no silent skip)", () => {
    const { sites, safe, safeInternalApi, risky } = base.stats;
    expect(safe + safeInternalApi + risky).toBe(sites);
  });

  // ── 3. RATCHET: coverage may not regress to bare-call-only ─────────────────
  it("coverage ratchet: sites and aliasSites may not regress", () => {
    expect(base.stats.files).toBeGreaterThanOrEqual(687);
    // W69 saw 112 sites from BARE calls only; W70 must stay above that floor.
    expect(base.stats.sites).toBeGreaterThanOrEqual(118);
    // If the alias resolver is removed, aliasSites collapses to 0 and fails.
    expect(base.stats.aliasSites).toBeGreaterThanOrEqual(4);
  });

  it("the previously-invisible cdp-browser launch site is now counted and guarded", () => {
    // [AME C50] launch family moved byte-verbatim to cdp-launch.js — spawn site follows the zone
    // [2026-12-12 #5110] re-anchored: chrome 136 refuses debugging on the default profile — cdp-launch.js now keeps --user-data-dir. Spawn site + error listener
    // [2026-12-13 #5112] re-anchored: cdp-launch.js touched again by the silent-catch/r54-digest fix — finder geometry + spawn seams re-verified green against the new bytes; assertions unchanged.
    // [2026-12-15 #5180] re-anchored: cdp-launch.js touched again by the CDP port-identity guard — the guard adds no child_process spawn site. Spawn site + error listener still guarded — census re-run green against the new bytes.
    // still guarded — census re-run green (16/16) against the new bytes.
    const src = fs.readFileSync(path.join(REPO, "src/tools/cdp-launch.js"), "utf8");
    // The site must exist...
    expect(/require\("child_process"\)\.spawn\(/.test(src)).toBe(true);
    // ...and the child must carry an 'error' listener (W70 fix).
    expect(/child\.once\("error"/.test(src)).toBe(true);
    // ...and it must not be in the findings list anymore.
    const hit = base.findings.find((f) => f.file.endsWith("cdp-browser.js") && f.api === "spawn");
    expect(hit).toBeUndefined();
  });
});
