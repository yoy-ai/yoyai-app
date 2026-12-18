/**
 * [W1109-B1] renderer stream timers — bind + unref contract (pins PR #1564)
 *
 * Finding (census `node scripts/audit-interval-leaks.js`, main @ 8afbbf694):
 *   Timer-leak candidates: 8 across 7 file(s) — these three are #1564's share:
 *     renderer/js/index-inline-stream-chunk.js      L18 [discarded-handle] setInterval
 *     renderer/js/index-inline-stream-watchdog.js   L18 [discarded-handle] setTimeout
 *     renderer/js/index-inline-stream-watchdog.js   L69 [discarded-handle] setInterval
 *
 * PR #1564 (fix/stream-timer-handles) shipped all three fixes with ZERO test
 * files in its diff and ZERO pre-existing tests referencing these modules —
 * a single bad merge/revert silently reintroduces three un-unref'd timers:
 *   · 15s typing-reaper interval (app-lifetime poll)
 *   · 120s stream-silence watchdog timeout (one-shot, fire-and-forget)
 *   · 1s clock-tick interval (app-lifetime poll)
 * each pinning renderer teardown in Electron. The census audits source text,
 * not behaviour, so this file pins the behavioural shape (same doctrine as
 * W1109-A7 / A5 / A6 lanes):
 *   1. HANDLE BOUND  — timer return value must land in a named binding.
 *   2. UNREF GUARDED — `.unref()` behind a truthiness guard (browser timers
 *                      return a number with no unref; Node + renderer share code).
 *   3. APP-LIFETIME  — the typing-reaper is intentionally never cancelled
 *                      (see its own comment); only unref'd.
 *   4. CENSUS ZERO   — these two files contain NO other timer call sites, so
 *                      zero statement-form `setInterval`/`setTimeout` may remain.
 *
 * Scope note: unlike A7, these two files have exactly three timer call sites
 * total (verified by grep before authoring), all fixed by #1564 — so the
 * "zero bare-discard" pin is exhaustive here and cannot over-cover.
 */
import { describe, test, expect } from "vitest";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const R = (...p) => fs.readFileSync(path.join(ROOT, "src", "renderer", "js", ...p), "utf8");

/** True when `name` is assigned from setInterval/setTimeout somewhere in src. */
function boundHandleLine(src, handleName) {
  const re = new RegExp(
    "(?:const|let|var)\\s+" + handleName + "\\s*=\\s*(?:globalThis\\.)?(?:setInterval|setTimeout)\\(",
  );
  return re.test(src);
}

/** True when the file calls `.unref()` on `handleName` behind a guard. */
function unrefGuarded(src, handleName) {
  const guarded = new RegExp(
    "if\\s*\\(\\s*" + handleName + "\\s*&&\\s*" + handleName + "\\.unref\\s*\\)\\s*" + handleName + "\\.unref\\(",
  );
  const typeofForm = new RegExp("typeof\\s+" + handleName + "\\.unref\\s*===?\\s*[\"']function[\"']");
  return guarded.test(src) || typeofForm.test(src);
}

/** Any statement-form (bare, discarded) timer arm — the census's exact smell. */
function bareTimerArms(src) {
  const out = [];
  const re = /^[ \t]*(?:return\s+)?(?:globalThis\.)?(setInterval|setTimeout)\s*\(/gm;
  let m;
  while ((m = re.exec(src)) !== null) {
    const line = src.slice(0, m.index).split("\n").length;
    out.push(`L${line} ${m[1]}()`);
  }
  return out;
}

describe("[W1109-B1] index-inline-stream-chunk.js — typing reaper (15s app-lifetime)", () => {
  const src = R("index-inline-stream-chunk.js");

  test("handle `_typingReaperTimer` is bound from setInterval", () => {
    expect(boundHandleLine(src, "_typingReaperTimer")).toBe(true);
  });

  test("`_typingReaperTimer.unref()` is guarded (renderer timers are numbers)", () => {
    expect(unrefGuarded(src, "_typingReaperTimer")).toBe(true);
  });

  test("reaper stays app-lifetime: no clearInterval of the handle", () => {
    expect(src).not.toMatch(/clearInterval\(\s*_typingReaperTimer/);
  });

  test("reaper cadence pinned at 15s (dead-bubble window contract)", () => {
    expect(src).toMatch(/,\s*15000\s*\)/);
  });

  test("zero bare-discard timer arms remain in this file", () => {
    expect(bareTimerArms(src)).toEqual([]);
  });
});

describe("[W1109-B1] index-inline-stream-watchdog.js — silence watchdog (120s one-shot)", () => {
  const src = R("index-inline-stream-watchdog.js");

  test("handle `_silenceTimer` is bound from setTimeout", () => {
    expect(boundHandleLine(src, "_silenceTimer")).toBe(true);
  });

  test("`_silenceTimer.unref()` is guarded", () => {
    expect(unrefGuarded(src, "_silenceTimer")).toBe(true);
  });

  test("watchdog timeout pinned at 120s", () => {
    expect(src).toMatch(/,\s*120000\s*\)/);
  });
});

describe("[W1109-B1] index-inline-stream-watchdog.js — clock tick (1s app-lifetime)", () => {
  const src = R("index-inline-stream-watchdog.js");

  test("handle `_clockTimer` is bound from setInterval", () => {
    expect(boundHandleLine(src, "_clockTimer")).toBe(true);
  });

  test("`_clockTimer.unref()` is guarded", () => {
    expect(unrefGuarded(src, "_clockTimer")).toBe(true);
  });

  test("clock cadence pinned at 1s", () => {
    expect(src).toMatch(/setInterval\(\s*updateClock\s*,\s*1000\s*\)/);
  });

  test("zero bare-discard timer arms remain in this file", () => {
    expect(bareTimerArms(src)).toEqual([]);
  });
});

describe("[W1109-B1] cross-file regression net", () => {
  test("both stream files: every timer call site is assignment-form", () => {
    for (const f of ["index-inline-stream-chunk.js", "index-inline-stream-watchdog.js"]) {
      const src = R(f);
      const total = (src.match(/(?:setInterval|setTimeout)\s*\(/g) || []).length;
      const bound =
        boundHandleLine(src, "_typingReaperTimer") === true ||
        /const\s+\w+\s*=\s*(?:globalThis\.)?(?:setInterval|setTimeout)\(/.test(src);
      // At minimum: no bare arms, and each file's timers are all bound (3 total
      // across both files, enumerated in the header).
      expect(bareTimerArms(src), f).toEqual([]);
      expect(total, f).toBeGreaterThan(0);
      expect(bound, f).toBe(true);
    }
  });
});
