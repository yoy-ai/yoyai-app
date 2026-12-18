/**
 * W1110-A108 pin: permission-popup-guard.js silent-catch sentinel fix (L53/72/98)
 * 3 EMPTY findings -> 0, comment-only vocabulary alignment (fail-open→intentional, "best effort"→best-effort).
 * Auditor vocab: rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore
 *
 * [W1116 re-pin] This test used to index catches by raw line number (LINES[53],
 * LINES[72], LINES[98]) and pin the whole file at 122 lines. That made every
 * legitimate edit to an unrelated line above a catch look like a vocabulary
 * regression, so the pin was renumbered by hand instead of protecting anything.
 * The anchors below locate each catch by its enclosing function, which is the
 * property that actually matters. Assertions are otherwise identical, and one
 * NEW assertion (A108-6) now pins the W1116 conversion: _writeState's catch is
 * no longer empty — it emits exactly one bounded warn-once log.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../../../src/runtime/permission-popup-guard.js", import.meta.url), "utf8");
const LINES = SRC.split("\n");

/** 1-based line number of the first `} catch (` at or after `anchor`. */
function catchLineAfter(anchor) {
  const at = SRC.indexOf(anchor);
  if (at < 0) return -1;
  const hit = SRC.indexOf("} catch (", at);
  if (hit < 0) return -1;
  return SRC.slice(0, hit).split("\n").length;
}

const line = (n) => LINES[n - 1];

describe("W1110-A108 permission-popup-guard sentinel pins", () => {
  it("A108-0: file surface — 159-line split (158 newline-terminated), exports intact", () => {
    // [W1212 AMENDMENT 2026-12-12, Charles] 136 -> 159 lines (split length; wc -l 158): the guard gained a global burst limit
    // (BURST_WINDOW_MS / BURST_MAX) and key hygiene. Evidence: three pane requests in one second on the
    // dev MacBook (state file 19:07:48) that the per-pane window could not see. No catch was added.
    expect(LINES.length).toBe(159); // wc -l = 158, split('\n') = 159 with trailing newline (as committed: biome wrapped 4 lines)
    expect(SRC).toContain("module.exports = {");
    expect(SRC).toContain("isSuppressed");
    expect(SRC).toContain("tryOpen");
  });

  it("A108-1: isSuppressed catch has on-vocab sentinel (intentional)", () => {
    const n = catchLineAfter("function isSuppressed");
    expect(n).toBeGreaterThan(0);
    expect(line(n)).toMatch(/catch \(_\) \{/);
    expect(line(n + 1)).toMatch(/intentional/);
    expect(line(n + 1)).toMatch(/fail-open/);
  });

  it("A108-2: _writeState catch has on-vocab best-effort sentinel", () => {
    const n = catchLineAfter("function _writeState");
    expect(n).toBeGreaterThan(0);
    expect(line(n)).toMatch(/catch \((?:_|err)\) \{/);
    expect(line(n + 1)).toMatch(/best-effort/); // hyphenated — auditor regex requires it
    expect(line(n + 1)).not.toMatch(/best effort(?!-)/); // space version never returns
  });

  it("A108-3: noteOpen catch has on-vocab best-effort sentinel", () => {
    const n = catchLineAfter("function noteOpen");
    expect(n).toBeGreaterThan(0);
    expect(line(n + 1)).toMatch(/best-effort/);
  });

  it("A108-4: zero off-vocab catch comments remain in file (regression guard)", () => {
    // every catch-clause interior comment must contain an on-vocab sentinel
    const onVocab = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;
    const comments = SRC.match(/\/\*[^*]*\*\//g) || [];
    const catchComments = comments.filter((c) => /fail-open|best[- ]effort/.test(c));
    expect(catchComments.length).toBe(3);
    for (const c of catchComments) expect(onVocab.test(c)).toBe(true);
  });

  it("A108-5: guard semantics unchanged — fail-open returns false, mayOpen fails open true", () => {
    // behavior pins: the comment fix must not alter control flow
    expect(SRC).toContain("  } catch (_) {\n    /* fail-open is intentional");
    expect(SRC).toMatch(/return false;\n\}/); // isSuppressed tail
    // mayOpen fail-open: the catch returns true (a broken guard must not brick)
    expect(SRC).toContain("} catch (_) {\n    return true;");
  });

  // ── W1116: empty catch -> bounded log ────────────────────────────────────
  it("A108-6: _writeState persist failure is SURFACED, exactly once per process (W1116)", () => {
    // The catch must not be empty any more: a dropped persist silently forgets
    // the 30-min rate-limit window, which re-erupts System Settings — the exact
    // bug this module exists to stop.
    const n = catchLineAfter("function _writeState");
    const body = LINES.slice(n - 1, n + 10).join("\n");
    expect(body).toMatch(/console\.warn\(/);
    expect(body).toMatch(/_persistFailureWarned/);
    // warn-once: the flag is set before the log, so a read-only $HOME cannot
    // turn every popup into a log line.
    expect(body.indexOf("_persistFailureWarned = true")).toBeLessThan(body.indexOf("console.warn("));
    // exactly one process-scoped flag, not a per-call one
    expect((SRC.match(/_persistFailureWarned/g) || []).length).toBe(3);
    // and the write still goes through the single atomic-write owner
    expect(SRC).toContain("writeFileAtomicSync(STATE_FILE");
    // no hand-rolled fixed scratch path may return
    expect(SRC).not.toMatch(/STATE_FILE \+ "\.tmp"/);
  });
});
