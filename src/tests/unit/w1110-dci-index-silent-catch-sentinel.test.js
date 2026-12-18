/**
 * [W1110 AME 0556] Pin tests — dci-index silent-catch sentinel batch (4 sites).
 *
 * Sites (all comment-only sentinel fixes, AST-identical to main):
 *   1. :59   _resolveCanonicalDataDir — electron require probe: fallback chain
 *            must continue to YOY_DATA_DIR env (behavior pinned in A1).
 *   2. :183  buildRichFileMap DNA section — optional pack absent: degrade, map
 *            still builds (behavior pinned in A2).
 *   3. :313  shared-hub walk — public build skip: non-fatal (A2 exercises).
 *   4. :377  temporal-index read — absent/corrupt JSON: temporalData stays {},
 *            map still builds (A2 exercises absent case; corrupt case needs
 *            real-HOME write → source-pinned per b26 precedent).
 * A3 pins all 4 sentinel comments (anti-regression against silent re-widening).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require2 = createRequire(import.meta.url);
const srcRoot = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(srcRoot, rel), "utf8");

function freshRequire(p) {
  const resolved = require2.resolve(path.join(srcRoot, p));
  delete require2.cache[resolved];
  return require2(resolved);
}

describe("[W1110 0556] dci-index :59 — electron probe degrades to env fallback", () => {
  it("A1: YOY_DATA_DIR honored (probe catch non-fatal, chain continues)", () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "dci-a1-"));
    process.env.YOY_DATA_DIR = sandbox;
    try {
      const dci = freshRequire("src/runtime/sdk/dci-index.js");
      dci.init(); // must not throw — walks past electron catch into env branch
      const stats = dci.getStats();
      expect(stats).toBeTruthy();
      expect(String(JSON.stringify(stats))).not.toContain('Electron"');
    } finally {
      delete process.env.YOY_DATA_DIR;
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });
});

describe("[W1110 0556] dci-index :183/:313/:377 — optional sections degrade, map builds", () => {
  it("A2: buildRichFileMap() returns a string map without throwing (fail-open pinned)", () => {
    const dci = freshRequire("src/runtime/sdk/dci-index.js");
    const map = dci.buildRichFileMap();
    expect(typeof map).toBe("string");
    expect(map.length).toBeGreaterThan(0);
    // temporal-index absent in a fresh data dir → :377 catch must leave map intact
    expect(map).not.toMatch(/Cannot read|JSON\.parse/);
  });
});

describe("[W1110 0556] dci-index sentinel comments (anti-regression)", () => {
  it("A3: all 4 sites carry auditor-vocabulary sentinel comments", () => {
    const src = read("src/runtime/sdk/dci-index.js");
    const pins = [
      // re-pin 2026-11-15: #2812 (merged, sanctioned) upgraded both comment-only
      // catches to the single _warnSilentFsOnce owner — the auditor vocabulary the
      // old comment pins demanded now lives in the log call itself. Both sites are
      // pinned in their new bounded-warn-once shape so a re-silencing goes red.
      [
        /catch \(e\) \{\s*\n\s*_warnSilentFsOnce\("electron userData probe"/,
        ":74 electron probe — warn-once visibility",
      ],
      [/catch \(e\) \{\s*\n\s*_warnSilentFsOnce\("dna-section build"/, ":218 DNA section — warn-once visibility"],
      [/expected: optional shared hub unavailable[^]*?safe to ignore/, ":313 shared hub"],
      // re-pin C931: 42f206eff (ticket 02) restored the warn-once shape this
      // catch had before #1698 conflict resolution dropped it — the sentinel
      // comment was replaced by the [LaneB] degradation note + visible
      // warn-once. Pin BOTH so re-silencing goes red.
      [
        /\[LaneB 2026-11-09\] corrupt temporal index previously silenced/,
        ":380 temporal index — degradation documented",
      ],
      [/if \(!_warnedTemporalIndexCorrupt\) \{/, ":380 temporal index — warn-once visibility"],
    ];
    for (const [re, label] of pins) {
      expect(src, label).toMatch(re);
    }
    // no bare empty catch left in this file (the exact widening we closed)
    const bare = src.match(/catch \([^)]*\) \{\s*\}/g) || [];
    expect(bare.length, "bare empty catch clauses").toBe(0);
  });
});
