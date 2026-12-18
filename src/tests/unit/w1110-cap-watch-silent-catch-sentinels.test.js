/**
 * [W1110 06:27 AME] Pin test — deep-task-cap-watch + cap-watch-boot
 * silent-catch sentinels.
 *
 * Why: audit-silent-catch flagged 3 sites, all INTENTIONAL swallows
 * lacking auditor vocabulary:
 *  - src/account/deep-task-cap-watch.js L43 (SILENT, top-level) — optional
 *    runtime/logger require degrades to console. Fail-open module contract.
 *  - src/account/deep-task-cap-watch-boot.js L51 (SILENT, top-level) — same
 *    optional logger degrade, mirrored in the boot wrapper.
 *  - src/account/deep-task-cap-watch-boot.js L189 (EMPTY, inside
 *    startDeepTaskCapWatch) — electron app require under tests/headless is
 *    expected to miss; the watcher interval is unref'd so no quit-hook is
 *    needed. Comment lacked sentinel keywords ("expected", "safe to ignore").
 * Fix is comment-only sentinel vocabulary — ZERO behaviour change. This pin:
 *   A1: census must stay at ZERO findings for both files
 *   B1-B3: sentinel vocabulary must remain inside the catch braces
 *   C1: both modules still load standalone (logger degrade does not throw)
 *   C2: startDeepTaskCapWatch survives a missing electron (headless path)
 */
import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../../..");
const CW = path.join(REPO, "src/account/deep-task-cap-watch.js");
const CB = path.join(REPO, "src/account/deep-task-cap-watch-boot.js");
const CW_SRC = fs.readFileSync(CW, "utf8");
const CB_SRC = fs.readFileSync(CB, "utf8");
const SENTINEL_RE = /best-effort|optional|expected|safe to ignore|non-fatal/i;

describe("W1110 06:27 A: census — both cap-watch files have zero EMPTY/SILENT findings", () => {
  it("A1: audit-silent-catch.cjs reports 0 findings for both files", () => {
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: REPO,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const hits = out
      .split("\n")
      .filter((l) => l.includes("deep-task-cap-watch.js") || l.includes("deep-task-cap-watch-boot.js"));
    expect(hits.length).toBe(0);
  });
});

describe("W1110 06:27 B: sentinel comments present inside catch braces (anti-regression)", () => {
  it("B1: cap-watch logger degrade carries sentinel vocabulary inside the catch", () => {
    const m = CW_SRC.match(/catch \(_\) \{\n([\s\S]{0,200}?)logger = console;/);
    expect(m).not.toBeNull();
    expect(SENTINEL_RE.test(m[1])).toBe(true);
    // contract wording survives: console fallback is the documented degrade
    expect(m[1]).toMatch(/console fallback/);
  });
  it("B2: boot logger degrade carries sentinel vocabulary inside the catch", () => {
    // [2026-11-11 re-anchor] #1698 conflict resolution took the W1110-A72 lane
    // version of the boot file, which UPGRADED the comment-only sentinel to a
    // bounded console.warn trail (strictly better: visible + fail-open). The
    // authoritative silence gate is A1 (census=0); this pin now asserts the
    // A72 visible-trail contract instead of pre-A72 comment vocabulary.
    const m = CB_SRC.match(/catch \(e\) \{\n([\s\S]{0,400}?)logger = console;/);
    expect(m).not.toBeNull();
    // catch emits a visible, bounded trail — never silent
    expect(m[1]).toMatch(/console\.warn/);
    // contract wording survives: console fallback is the documented degrade
    expect(m[1]).toMatch(/console|fallback/i);
  });
  it("B3: boot electron before-quit hook swallow carries sentinel vocabulary", () => {
    // [2026-11-11 re-anchor] same A72 upgrade — the quit-hook swallow now emits
    // a bounded log.warn trail instead of a comment-only sentinel.
    const m = CB_SRC.match(/catch \(e\) \{\n([\s\S]{0,400}?)before-quit hook not registered/);
    expect(m).not.toBeNull();
    // catch emits a visible, bounded trail — never silent
    expect(m[1]).toMatch(/log\.warn|console\.warn/);
    // contract wording survives: unref'd interval needs no quit hook
    expect(m[1]).toMatch(/unref/);
  });
});

describe("W1110 06:27 C: zero behaviour change — modules still behave as documented", () => {
  it("C1: both modules load standalone without throwing (subprocess isolation)", () => {
    const r = spawnSync(
      "node",
      [
        "-e",
        `
      const cw = require(${JSON.stringify(CW)});
      const cb = require(${JSON.stringify(CB)});
      if (!cw.DeepTaskCapWatch || !cb.startDeepTaskCapWatch) throw new Error('unexpected exit code: 3');
      if (!cb.METER_CHANNEL) throw new Error('unexpected exit code: 4');
      console.log("OK");
    `,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("OK");
  });
  it("C2: startDeepTaskCapWatch fails open (returns null, no throw) when boot wiring is absent", () => {
    const r = spawnSync(
      "node",
      [
        "-e",
        `
      const { startDeepTaskCapWatch } = require(${JSON.stringify(CB)});
      const w = startDeepTaskCapWatch({ gate: null, counter: null });
      // fail-open contract: no wiring => inert or null, NEVER a throw
      if (w !== null && w !== undefined) throw new Error('unexpected exit code: 5');
      console.log("EXIT-CLEAN");
    `,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("EXIT-CLEAN");
  });
});
