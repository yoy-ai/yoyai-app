"use strict";
/**
 * w1121 - safe-zone CONTRACT test (port of window-sandbox 61ad67480, Mac-adapted).
 *
 * History: 5 fix commits to src/main/safe-zones.js in the 7 days to 2026-11-21 (Windows), each
 * adding one more literal path after a worker got blocked in a directory that already belonged
 * to the app. The Mac main line carried the same layer-cake (8 hardcoded zones, each added the
 * day a symptom appeared). The contract now is: the app's own data root and everything under it
 * is allowed; the user's personal folders are not; an explicitly configured repo checkout is.
 *
 * These are PURE predicate tests (no fs, no Electron) — buildZoneList/isTrustworthyRoot/isWithin
 * are exported for exactly this purpose. POSIX paths on Mac; the win32 case-fold branch is
 * covered by safe-zones-wiring.test.js's platform guard.
 */
const assert = require("assert");
const path = require("path");
const { buildZoneList, isTrustworthyRoot, isWithin } = require(path.join(__dirname, "../../main/safe-zones.js"));

const HOME = "/Users/andy";
const DATA = "/Users/andy/YOY/GraceRoy";
const REPO = "/Users/andy/YOY/source";

const allowed = (zones, p) => zones.some((z) => isWithin(z, p));

describe("w1121 safe-zone contract", () => {
  it("a brand-new subdirectory under the data root is allowed without touching this file", () => {
    const zones = buildZoneList({ dataRoot: DATA, repoRoot: REPO, home: HOME });
    // The class of bug that caused 5 patches: a directory nobody had listed yet.
    assert.ok(allowed(zones, path.join(DATA, "profile", "memories", "wf-rebuild-plan-1.json")));
    assert.ok(allowed(zones, path.join(DATA, "workspace", "output", "dups-beat-1.md")));
    assert.ok(allowed(zones, path.join(DATA, "support", "WORKER-PROTOCOL.md")));
    assert.ok(allowed(zones, path.join(DATA, "brand-new-subsystem", "state.json")));
    assert.ok(allowed(zones, path.join(DATA, "anything", "invented", "tomorrow", "x.txt")));
    assert.ok(allowed(zones, path.join(DATA, "system", "logs", "main.log")));
  });

  it("the user's personal folders stay blocked", () => {
    const zones = buildZoneList({ dataRoot: DATA, repoRoot: REPO, home: HOME });
    assert.ok(!allowed(zones, path.join(HOME, "Documents", "tax.pdf")));
    assert.ok(!allowed(zones, path.join(HOME, "Pictures", "holiday.jpg")));
    assert.ok(!allowed(zones, path.join(HOME, "Desktop", "notes.txt")));
    assert.ok(!allowed(zones, "/opt/client/secret.xlsx"));
  });

  it("the configured repo checkout is allowed, its siblings are not", () => {
    const zones = buildZoneList({ dataRoot: DATA, repoRoot: REPO, home: HOME });
    assert.ok(allowed(zones, path.join(REPO, "src", "main.js")));
    assert.ok(!allowed(zones, path.join(HOME, "YOY", "HugoDay", "profile", "config.json")));
  });

  it("a data root equal to the home dir is never trusted (no whole-home grant)", () => {
    assert.strictEqual(isTrustworthyRoot(HOME, HOME), false);
    const zones = buildZoneList({ dataRoot: HOME, repoRoot: REPO, home: HOME, fallbackZones: [DATA] });
    assert.ok(!allowed(zones, path.join(HOME, "Documents", "tax.pdf")));
    assert.ok(allowed(zones, path.join(DATA, "profile", "memories", "x.md")), "fallback floor still applies");
  });

  it("ancestors of home and filesystem roots are rejected", () => {
    assert.strictEqual(isTrustworthyRoot("/", HOME), false);
    assert.strictEqual(isTrustworthyRoot("/Users", HOME), false);
    assert.strictEqual(isTrustworthyRoot("YOY/GraceRoy", HOME), false, "relative");
    assert.strictEqual(isTrustworthyRoot("/tmp", HOME), false, "single segment");
    // Ancestor-of-home branch, exercised with a genuinely nested home:
    const nestedHome = path.join(HOME, "sub");
    assert.strictEqual(isTrustworthyRoot(HOME, nestedHome), false, "ancestor of the (nested) home");
  });

  it("a personal home subfolder is rejected even when configured as data root", () => {
    assert.strictEqual(isTrustworthyRoot(path.join(HOME, "Documents"), HOME), false);
    assert.strictEqual(isTrustworthyRoot(path.join(HOME, "Downloads"), HOME), false);
    assert.strictEqual(isTrustworthyRoot(path.join(HOME, "YOY", "GraceRoy"), HOME), true);
    // [Mac] Library + iCloud mounts — user cloud documents live there.
    assert.strictEqual(isTrustworthyRoot(path.join(HOME, "Library"), HOME), false);
    assert.strictEqual(
      isTrustworthyRoot(path.join(HOME, "Library", "Mobile Documents", "iCloud~obsidian"), HOME),
      false,
      "root inside iCloud Drive",
    );
    assert.strictEqual(isTrustworthyRoot(path.join(HOME, "Library", "CloudStorage", "Dropbox"), HOME), false);
  });

  it("zone list has no duplicates", () => {
    const zones = buildZoneList({ dataRoot: DATA, repoRoot: REPO, home: HOME });
    assert.strictEqual(new Set(zones.map((z) => z.toLowerCase())).size, zones.length);
  });

  it("the DEFAULT install data root is trusted (gate-4827 regression)", () => {
    // A clean-env run (no YOY_DATA_* override) resolves the data root to
    // ~/Library/Application Support/YOY AI on macOS. The first cut of this port treated the
    // whole Library subtree as personal, so the contract never activated on a default
    // install - the merge gate caught it as a two-assertion red in t2az (environment
    // dependence AND a real product bug: retail users have no YOY_DATA_ROOT). The parent
    // areas and the cloud-document mounts stay untrusted; only the app's OWN subdirectory
    // is granted.
    const defaultData = path.join(HOME, "Library", "Application Support", "YOY AI");
    assert.strictEqual(isTrustworthyRoot(defaultData, HOME), true, "default install data root");
    assert.strictEqual(
      isTrustworthyRoot(path.join(HOME, "Library", "Application Support"), HOME),
      false,
      "no wholesale Application Support (other apps live there)",
    );
  });

  it("YOY_DATA_ROOT=/ or ~ can never grant the filesystem or the home dir", () => {
    // The dispatch security check, at the pure-contract level: a misconfigured data root
    // falls back to the explicit floor instead of opening everything.
    for (const badRoot of ["/", HOME]) {
      const zones = buildZoneList({ dataRoot: badRoot, repoRoot: REPO, home: HOME, fallbackZones: [DATA] });
      assert.ok(!allowed(zones, "/etc/hosts"), `${badRoot} must not grant /etc/hosts`);
      assert.ok(!allowed(zones, path.join(HOME, "Documents", "tax.pdf")), `${badRoot} must not grant Documents`);
      assert.ok(allowed(zones, path.join(DATA, "support", "WORKER-PROTOCOL.md")), "floor must keep working");
    }
  });
});
