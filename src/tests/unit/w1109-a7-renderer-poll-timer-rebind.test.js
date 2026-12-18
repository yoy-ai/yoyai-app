/**
 * [W1109-A7] renderer app-lifetime poll timers — bind + unref contract
 *
 * Finding (census `node scripts/audit-interval-leaks.js`, main @ ebf219b3c):
 *   Timer-leak candidates: 8 across 7 file(s)
 *     renderer/js/api-keys-health.js          L317 [discarded-handle] setInterval
 *     renderer/js/hamburger-menu.js            L59 [discarded-handle] setInterval
 *     renderer/js/w305-email-connect-status.js L170 [discarded-handle] setInterval
 *     renderer/js/rich-card-add-family.js     L175 [discarded-handle] setTimeout
 *
 * One botched merge is all it takes to turn a bare `setInterval(fn, 30000)`
 * back into an uncleareable, un-unref'd poll that pins renderer teardown — and
 * the audit would go green again only because the census runs on source text,
 * not on behaviour. PR #1439 shipped the four fixes above with ZERO pins, and
 * it also moved the byte-hash lineage pin in r208-api-keys-mgmt-split.test.js,
 * so its only "test coverage" of this change was a content hash. This file is
 * the behavioural half: it pins the shape each fix must keep.
 *
 * Doctrine pinned here (same as A5 gmail-oauth / A6 hamburger lanes):
 *   1. HANDLE BOUND   — the timer return value must land in a named binding,
 *                       never be dropped as a bare expression statement.
 *   2. UNREF GUARDED  — `.unref()` must be called behind a typeof/truthiness
 *                       guard, because browser timers return a number and have
 *                       no unref (Electron renderer + Node tests share this code).
 *   3. REPLACE-NOT-STACK — rich-card's 90s Listen reset must clear the previous
 *                       handle BEFORE arming the next one, so rapid re-clicks
 *                       cannot stack cancels that flip the button back mid-TTS.
 *   4. CENSUS ZERO    — no statement-form `setInterval(...)` left in these files.
 *
 * Pins: 4 files × (bound handle + unref guard) · replace-not-stack ordering ·
 *       no bare-discard regression · census stays at zero for these paths.
 *
 * ── Declared lineage amendments (2026-11-11, hugo/test-debt-71) ────────────
 * Two sections below were re-anchored to NEWER superseding lane generations
 * (same sanctioned-drift ledger doctrine as r23 AMENDMENTS / 79f2d2569):
 *
 *  AMENDMENT A1 — hamburger section. #1439 armed `_topicStatusPollTimer`
 *    while-open; #1538 (c89e74528, 2026-11-10) superseded it with
 *    `_statusTimer` + settle-once (`_startStatusPoll`/`_stopStatusPoll`,
 *    interval self-terminates when _open goes false). A botched merge of the
 *    two lanes briefly produced a chimera where `_stopStatusPoll` RE-ARMED a
 *    leaky interval (restored verbatim in 675f55cc5). The settle-once shape is
 *    strictly stronger than the #1439 arm-on-show contract: it also survives
 *    a missed hide(). Pins follow the #1538 contract.
 *
 *  AMENDMENT A2 — rich-card section. #1439's inline `clearTimeout` +
 *    `_listenResetTimer = setTimeout` replace-not-stack was superseded by
 *    c5a89f07e (2026-11-10): `_clearListenReset()` detaches the handle BEFORE
 *    releasing, a stale-arm guard (`_listenResetTimer !== _handle`) makes
 *    late fires no-ops, and a page-level `_w1109ListenTimers` Set + single
 *    pagehide settle keeps release provable to the AST census. Pins follow
 *    the c5a89f07e contract (w1109-rich-card-listen-timer-release.test.js
 *    already pins the registry details — here we keep the doctrine pins).
 */
import { describe, test, expect } from "vitest";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const R = (...p) => fs.readFileSync(path.join(ROOT, "src", "renderer", "js", ...p), "utf8");

/** Lines of a file, 1-indexed access helper. */
const lines = (src) => src.split("\n");

/** True when `name` is assigned from setInterval/setTimeout on one of the lines. */
function boundHandleLine(src, handleName) {
  const re = new RegExp(
    "(?:const|let|var)\\s+" + handleName + "\\s*=\\s*(?:globalThis\\.)?(?:setInterval|setTimeout)\\(",
  );
  return re.test(src);
}

/** True when the file calls `.unref()` on `handleName` behind a guard. */
function unrefGuarded(src, handleName) {
  // Accepts `if (h && h.unref) h.unref()` and `typeof h.unref === "function"` forms.
  const guarded = new RegExp(
    "if\\s*\\(\\s*" + handleName + "\\s*&&\\s*" + handleName + "\\.unref\\s*\\)\\s*" + handleName + "\\.unref\\(",
  );
  const typeofForm = new RegExp("typeof\\s+" + handleName + "\\.unref\\s*===?\\s*[\"']function[\"']");
  return guarded.test(src) || typeofForm.test(src);
}

describe("W1109-A7 · api-keys-health.js 30s API-health poll", () => {
  const SRC = () => R("api-keys-health.js");

  test("handle is bound (not a discarded setInterval call)", () => {
    expect(boundHandleLine(SRC(), "_apiHealthPollTimer")).toBe(true);
  });

  test("unref is guarded — browser timers have no unref", () => {
    expect(unrefGuarded(SRC(), "_apiHealthPollTimer")).toBe(true);
  });

  test("poll still runs on the 30s cadence the UI expects", () => {
    expect(SRC()).toMatch(/_apiHealthPollTimer\s*=\s*setInterval\(\s*updateApiHealthUI\s*,\s*30000\s*\)/);
  });
});

// [AMENDMENT A1 2026-11-11] re-anchored from #1439 `_topicStatusPollTimer`
// arm-on-show to the #1538 (c89e74528) `_statusTimer` settle-once contract,
// which supersedes it (see header note). Doctrine unchanged: bound handle,
// guarded unref, zero work while closed — plus self-termination if a hide()
// is ever missed.
describe("W1109-A7 · hamburger-menu.js 2s topic-status poll (#1538 settle-once)", () => {
  const SRC = () => R("hamburger-menu.js");

  test("handle is a declared named binding, assigned from setInterval", () => {
    const src = SRC();
    expect(src).toMatch(/let _statusTimer = null;/);
    expect(src).toMatch(/_statusTimer\s*=\s*setInterval\(/);
  });

  test("unref is guarded", () => {
    expect(unrefGuarded(SRC(), "_statusTimer")).toBe(true);
  });

  test("settle-once: interval self-terminates when menu is closed", () => {
    expect(SRC()).toMatch(/if \(!_open\) \{ _stopStatusPoll\(\); return; \}/);
  });

  test("stop is idempotent and clears the handle", () => {
    const src = SRC();
    expect(src).toMatch(/function _stopStatusPoll\(\) \{\s*\n\s*if \(!_statusTimer\) return;/);
    expect(src).toMatch(/clearInterval\(_statusTimer\)/);
    expect(src).toMatch(/_statusTimer = null;/);
  });

  test("hide() stops the poll — no work while closed", () => {
    const src = SRC();
    const hideIdx = src.indexOf("function hide()");
    expect(hideIdx).toBeGreaterThan(-1);
    const body = src.slice(hideIdx);
    expect(body).toMatch(/_stopStatusPoll\(\);/);
  });
});

describe("W1109-A7 · w305-email-connect-status.js observer-fallback scan", () => {
  const SRC = () => R("w305-email-connect-status.js");

  test("handle is bound", () => {
    expect(boundHandleLine(SRC(), "_fallbackScanTimer")).toBe(true);
  });

  test("unref is guarded", () => {
    expect(unrefGuarded(SRC(), "_fallbackScanTimer")).toBe(true);
  });

  test("fallback only arms inside the MutationObserver catch path", () => {
    const src = SRC();
    const catchIdx = src.indexOf("} catch (_) {");
    const armIdx = src.indexOf("_fallbackScanTimer = setInterval");
    expect(catchIdx).toBeGreaterThan(-1);
    expect(armIdx).toBeGreaterThan(catchIdx);
  });
});

// [AMENDMENT A2 2026-11-11] re-anchored from #1439 inline replace-not-stack to
// the c5a89f07e registry contract (see header note). Doctrine unchanged:
// previous reset is dead BEFORE the next session arms — now enforced by
// _clearListenReset() on both click paths + stale-arm guard.
describe("W1109-A7 · rich-card-add-family.js 90s Listen reset (replace-not-stack, c5a89f07e)", () => {
  const SRC = () => R("rich-card-add-family.js");

  test("previous reset handle is detached and released BEFORE a new session arms", () => {
    const src = SRC();
    const clearDef = src.indexOf("const _clearListenReset = () => {");
    expect(clearDef).toBeGreaterThan(-1);
    // detach BEFORE release inside the helper (dead handle can never be armed over)
    const helperBody = src.slice(clearDef, clearDef + 300);
    expect(helperBody.indexOf("_listenResetTimer = null;")).toBeGreaterThan(-1);
    expect(helperBody.indexOf("_w1109ReleaseListenTimer(_h)")).toBeGreaterThan(
      helperBody.indexOf("_listenResetTimer = null;"),
    );
  });

  test("both click paths clear the previous session's reset (replace-not-stack)", () => {
    const src = SRC();
    const clickIdx = src.indexOf('_listenBtn.addEventListener("click"');
    const block = src.slice(clickIdx, clickIdx + 2500);
    const clears = block.split("_clearListenReset();").length - 1;
    expect(clears).toBeGreaterThanOrEqual(2); // Stop path + Listen path
  });

  test("stale-arm guard: a fired timer from an older session is a no-op", () => {
    expect(SRC()).toContain("if (_listenResetTimer !== _handle) return;");
  });

  test("reset still restores the Listen button after 90s", () => {
    expect(SRC()).toMatch(/const _handle = setTimeout\([\s\S]{0,400}?90000\s*\)/);
  });
});

describe("W1109-A7 · no bare-discard setInterval regression in the three poll files", () => {
  // Scope note (deliberate): the census finding class here is *discarded
  // setInterval handles*. Three pre-existing setTimeout calls in these files
  // (api-keys-health L304/L322, w305 L150, rich-card L295) are NOT census
  // findings — they are scoped/queued callbacks, and banning them would make
  // this pin fail on code this lane never touched. Narrow beats broad: assert
  // exactly the regression the census can catch.
  const FILES = ["api-keys-health.js", "hamburger-menu.js", "w305-email-connect-status.js"];

  for (const f of FILES) {
    test(`${f} has no statement-form setInterval`, () => {
      const src = R(f);
      const offenders = [];
      const ls = src.split("\n");
      for (let i = 0; i < ls.length; i++) {
        if (/^\s*(?:globalThis\.)?setInterval\s*\(/.test(ls[i])) {
          offenders.push(`${f}:${i + 1} ${ls[i].trim().slice(0, 70)}`);
        }
      }
      expect(offenders).toEqual([]);
    });
  }
});
