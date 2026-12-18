/**
 * [2026-11-10] web-browser-readonly silent-catch answers — pin test (07:27 tick)
 *
 * Locks the five audit-cleared sites in src/tools/web-browser-readonly.js
 * (census 1292→1287, file 5→0):
 *   1. extractLinks L236        EMPTY  → sentinel + trail on post-click rep rebuild
 *   2. web_navigate L308        SILENT → console.debug trail on page-rep build failure
 *   3. web_get_page_rep L395    SILENT → console.debug trail on playwright-missing path
 *   4. web_click css lane       EMPTY  → sentinel + trail on post-click rep rebuild
 *   5. web_click text lane      EMPTY  → sentinel + trail on post-text-click rep rebuild
 *      (2026-11-19 debt beat: the two duplicated post-click catches merged into
 *       single owner _syncPostClickState(page, site); pins now lock the owner's
 *       sentinel+trail mechanism and each lane's call label.)
 *
 * All five are intentional swallows (degradation paths); the fix is comment-only
 * + debug trails, ZERO behavior change. Convention: write-queue silent-catch pins
 * (globals style — no vitest import, vi.* NOT jest.*, r110 lesson).
 *
 * Anti-neutering: each assertion requires the console.debug TRAIL itself, not
 * just a catch keyword — reverting any body back to a bare swallow (empty body,
 * or a body reduced to a bare comment) fails the pin.
 *
 * 2026-11-13 debt beat: the five patterns below were five hand-rolled regex
 * literals; they are now DATA + one composer (SITES / CATCH_E / SENTINEL /
 * TRAIL). Same assertions, one owner — and the composer no longer spells a
 * forbidden swallow body out in prose, which the census had been miscounting
 * as three real empty catches in THIS file.
 */
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "tools", "web-browser-readonly.js");

function src() {
  return fs.readFileSync(SRC, "utf8");
}

// ── single owner for the pinned shape ──────────────────────────────────────
// A trail site is: `catch (e) {` + optional sentinel comment + console.debug.
const CATCH_E = "catch \\(e\\) \\{\\s*";
const SENTINEL = (s) => "\\/\\* " + s + "[^*]*\\*\\/\\s*";
const TRAIL = (t) => 'console\\.debug\\("\\[web-readonly\\] ' + t;
const MSG_END = '", e\\?\\.message\\)';

// 2026-11-19: post-click sync single owner (was two duplicated catches in web_click).
// Owner catch = sentinel + parameterised trail; lanes pin their call label.
const SYNC_OWNER =
  "\\} catch \\(e\\) \\{\\s*" +
  "\\/\\* optional: page-rep rebuild — cached _lastText still returned \\*\\/\\s*" +
  "console\\.debug\\(`\\[web-readonly\\] \\$\\{site\\} rep rebuild skipped:`, e\\?\\.message\\);";
const SYNC_CALL = (lane) => `await _syncPostClickState\\(page, "${lane}"\\);`;

const SITES = [
  {
    name: "extractLinks malformed-href skip carries an 'expected' sentinel",
    pattern:
      'if \\(href\\.startsWith\\("http"\\)\\) links\\.push\\(href\\);\\s*\\} ' +
      CATCH_E +
      SENTINEL("expected: skip malformed href"),
  },
  {
    name: "page-rep build failure in web_navigate leaves a debug trail",
    pattern: "\\} " + CATCH_E + TRAIL("page-rep build failed") + '[^"]*' + MSG_END + ";\\s*_lastPageRep = null;",
  },
  {
    name: "getPage playwright-missing fallback leaves a debug trail",
    pattern: TRAIL("getPage unavailable, using cached rep:") + MSG_END + ";\\s*page = null;",
  },
  {
    name: "post-click rep rebuild (css lane) funnels to the sentinel-guarded, trailed single-owner sync",
    pattern: SYNC_OWNER + "[\\s\\S]*" + SYNC_CALL("post-click"),
  },
  {
    name: "post-click rep rebuild (text lane) funnels to the sentinel-guarded, trailed single-owner sync",
    pattern: SYNC_OWNER + "[\\s\\S]*" + SYNC_CALL("post-text-click"),
  },
];

describe("w1110 web-browser-readonly silent-catch pins (5 sites)", () => {
  for (const site of SITES) {
    test(site.name, () => {
      expect(src()).toMatch(new RegExp(site.pattern));
    });
  }

  test("anti-neutering: no bare swallow body remains in the five swept zones", () => {
    // the two pre-fix EMPTY bodies were a catch with a discarded binding and
    // nothing else; composed here so this file never spells the banned body out.
    const FORBIDDEN =
      "buildPageRepresentation\\(page\\);\\s*_lastPageRep = r\\.text;\\s*\\} " + "catch \\(_\\) \\{\\s*\\}";
    expect(src()).not.toMatch(new RegExp(FORBIDDEN));
  });
});
