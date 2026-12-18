/**
 * W1110-A125 pin — web-browser-agent-session silent-catch sentinel-justify.
 *
 * WHY: the module's whole job is to survive a dead browser, so every catch in it
 * is a legitimate fail-open / already-gone / teardown path. Pre-fix none of them
 * carried a sentinel the ratchet recognises, so ten sites scored as swallowing.
 * The fix was comment-only: zero control-flow change.
 *
 * The baseline site table that used to live here is NOT kept. It hand-copied ten
 * line numbers plus the bare-catch text itself, drifted on every edit, and — the
 * comical part — made this pin register as six silent catches in debt-scan.
 * The assertions below are the single owner of "what counts as justified": they
 * run the audit's OWN predicate over the file, so a bare catch reintroduced by a
 * future edit fails here first. Vocabulary is single-owned likewise:
 * helpers/silent-catch-common.js derives it from the audit's exports.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
// [hugo debt 2026-11-13] SENTINEL / HANDLES / catchBodies below were hand-copied
// from scripts/audit-silent-catch.cjs — and had already drifted (the audit narrowed
// its counter rule; the copy didn't notice). Single owner now:
// helpers/silent-catch-common.js derives the vocabulary from the audit's own
// exports, so this pin can never disagree with what it pins.
import { SENTINEL, HANDLES, catchBodies } from "./helpers/silent-catch-common.js";

const FILE = path.resolve(__dirname, "../../tools/web-browser-agent-session.js");
const SRC = fs.readFileSync(FILE, "utf8");

const BODIES = catchBodies(SRC);

describe("W1110-A125 web-browser-agent-session silent-catch sentinel-justify", () => {
  it("A125-1: file still parses to the expected catch-clause population", () => {
    // Pre-fix baseline had 15 catch clauses; a collapsed/duplicated count means
    // the sentinel edit mangled structure rather than annotating it.
    expect(BODIES.length).toBeGreaterThanOrEqual(15);
  });

  it("A125-2: every catch body is either handled or carries an audit sentinel", () => {
    const unhandled = BODIES.filter((b) => !SENTINEL.test(b.body) && !HANDLES.test(b.body));
    expect(unhandled.map((b) => `L${b.line}: ${b.body.trim().slice(0, 70)}`)).toEqual([]);
  });

  it("A125-3: no catch clause with an empty body remains un-annotated", () => {
    const bare = BODIES.filter((b) => b.body.trim() === "" || b.body.trim() === ";");
    expect(bare.map((b) => `L${b.line}`)).toEqual([]);
  });

  it("A125-4: the 10 fixed sites carry the specific sentinels that were added", () => {
    const required = [
      /SIGKILL races the process exit/, // L125 + L172
      /browser is already tearing down/, // L220 + L225
      /adoption is optional/, // L266
      /page closed mid-enumeration/, // L364
      /tab governor unavailable/, // L385
      /governor unavailable/, // L401
      /stale heal-cache entry/, // L560
      /informed error returned to the caller/, // L583
    ];
    for (const re of required) expect(SRC).toMatch(re);
  });

  it("A125-5: fail-open semantics untouched — no catch body throws or escalates", () => {
    const escalates = BODIES.filter((b) => /\bthrow\b/.test(b.body));
    expect(escalates.map((b) => `L${b.line}`)).toEqual([]);
    // The clickWithHeal contract must still return an informed error object.
    expect(SRC).toMatch(/healCandidates:/);
    expect(SRC).toMatch(/async function _clickWithHeal/);
  });
});
