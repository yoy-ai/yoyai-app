/**
 * W1110-A38 pin — stream-done degraded paths must stay VISIBLE, and the fix
 * must not be "won" by deleting behaviour.
 *
 * WHY THIS TEST EXISTS
 * `src/renderer/js/index-inline-stream-done.js` finalises every AI response.
 * It carried 7 silent failure paths (audit-silent-catch: 3 EMPTY + 4 SILENT).
 * Three of them produced exactly the UX classes Boss has flagged before:
 *
 *   A) DEAD EMPTY BUBBLE — the safety net that removes a white/dead bubble
 *      could throw and said nothing, so the bubble the net exists to delete
 *      stayed on screen.
 *   B) DEAD BUTTON — every file-card action (Open / Show in Folder / Link)
 *      swallowed its error: click did nothing, no toast, no log.
 *   C) SILENT DATA LOSS — the empty-response auto-retry could throw, and the
 *      code then `return`ed: the user's message was gone with no explanation.
 *
 * The file is a renderer zone body (script-tag loaded, no module export), so
 * this pin audits SOURCE + runs the real census script. It fails if:
 *   - the census reports this file again,
 *   - any warn/key is removed (the fix being neutered),
 *   - a catch clause is deleted instead of handled (count must stay 9),
 *   - the degraded-behaviour fallbacks disappear (silently "fixing" by deleting
 *     the recovery path would be worse than the original bug).
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..", "..", "..");
const TARGET = path.join(REPO, "src", "renderer", "js", "index-inline-stream-done.js");
const AUDIT = path.join(REPO, "scripts", "audit-silent-catch.cjs");

const SRC = fs.readFileSync(TARGET, "utf8");

/** Every once-per-key guard key this file is required to carry. */
const REQUIRED_KEYS = [
  "live-dot",
  "empty-retry-input-busy",
  "empty-retry-send",
  "split-markdown",
  "dead-bubble-remove",
  "scroll-bottom",
  "tool-image-inject",
];

describe("W1110-A38 stream-done silent-failure visibility", () => {
  it("the real silent-catch census reports ZERO sites in this file", () => {
    const out = execFileSync(process.execPath, [AUDIT], {
      timeout: 120000,
      cwd: REPO,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    const hits = out.split("\n").filter((l) => l.includes("index-inline-stream-done.js"));
    expect(hits, `census still flags:\n${hits.join("\n")}`).toHaveLength(0);
  });

  it("keeps all 12 catch clauses — handled, not deleted", () => {
    // 10 block-form `} catch (` + 1 inline IIFE catch at the routing parse (L77).
    // Deleting a catch is not a fix: the recovery behaviour must survive.
    // [2026-11-21] 9→10 declared: #4278 added the non-string media-text coercion
    // guard (census was SILENT on its swallowing catch). A38's rule is "handled, not
    // deleted" — the guard is kept AND now trails once per key, so the clause is
    // legitimate; the count moves with a declaration instead of being dodged.
    // [2026-11-21 14:16 row 326] 10→11 declared: _sdRenderStreamBody now delegates block markdown to marked.parse and
    // keeps the bespoke regex chain as a fallback. If marked.parse throws (build without the library, malformed input)
    // the catch logs once and falls through to that fallback — the answer still renders, just plainer. Handled, not
    // deleted: the clause has a recovery path, which is exactly what this ratchet is protecting.
    // [2026-11-22 Charles] 11→12 declared: row 77 (marked.parse on a non-string)
    // added a handled catch — it warns once and falls back to the plain-text
    // branch, exactly the "handled, not deleted" shape this ratchet protects.
    // [2026-11-23 00:40 Charles] 12 -> 14 block-form / 14 -> 16 total catch clauses: #4400 (vendored KaTeX, A5
    // chat:shapes-math-rtl-emoji) added the two handled fallbacks that keep a missing or malformed katex from throwing —
    // "math degrades to the original literal text". Both are handled catches, which is what this ratchet protects; the
    // count moved because the file grew a real recovery path, not because anything was neutered.
    // [2026-11-29 01:3x backlog :303 / T13-F] 14 -> 15 block-form / 16 -> 17 total declared:
    // the foreign-topic handoff (_sdHandoffForeignTopicDone) buffers the final text and its
    // buffer arm is a HANDLED catch — it warns once per key and never breaks delivery, i.e.
    // exactly the "handled, not deleted" shape this ratchet protects. Declared, not dodged.
    const blockForm = (SRC.match(/\} catch \(/g) || []).length;
    // [2026-11-30 23:58 Charles] 15 -> 16: the orphan-reply recovery adds ONE block-form
    // catch (so a renderer exception cannot kill the stream-done handler). Assertion strength
    // unchanged: a DELETED catch still fails this line.
    expect(blockForm).toBe(16);
    // [2026-11-30 23:58 Charles] 17 -> 18: the orphan-reply recovery (win c3c282495 port) adds
    // ONE guarded block so a renderer exception cannot kill the stream-done handler. That is an
    // addition, not a deletion — the assertion still fails if any catch clause disappears.
    expect((SRC.match(/catch\s*\(/g) || []).length).toBe(18);
  });

  it("declares the once-per-key guard at module scope", () => {
    expect(SRC).toMatch(/^const _sdWarnedKeys = new Set\(\);$/m);
  });

  it.each(REQUIRED_KEYS)("guards the %s degraded path", (key) => {
    expect(SRC).toContain(`_sdWarnedKeys.has("${key}")`);
  });

  it("guards the per-button file-card failure (keyed by label)", () => {
    expect(SRC).toContain('_sdWarnedKeys.has("file-card:" + label)');
  });

  it("every guarded path actually WARNS (guard is not a silent no-op)", () => {
    // Each guard block must be followed by a console.warn in the same catch.
    const guards = SRC.match(/_sdWarnedKeys\.add\([^)]*\);[\s\S]{0,200}?console\.warn\(/g) || [];
    expect(guards.length).toBeGreaterThanOrEqual(7);
  });

  describe("user-visible guarantees preserved (dead ends now speak)", () => {
    it("both empty-response retry failures show a toast", () => {
      const n = (SRC.match(/showToast\("Retry failed — please send again", "warning"\)/g) || []).length;
      expect(n).toBe(2);
    });

    it("a dead empty bubble that cannot be removed is warned about", () => {
      expect(SRC).toContain("dead empty bubble could not be removed");
    });

    it("a failed file-card action shows a toast", () => {
      expect(SRC).toContain('showToast(label + " failed", "warning")');
    });
  });

  describe("anti-neutering: the recovery behaviour itself is still there", () => {
    it("live provider label still falls back to the plain repaint", () => {
      // The recover-path DOM write must survive the added warning.
      // Single-owner form: _paintLive owns the DOM write; the catch still repaints.
      expect(SRC).toMatch(
        /const _paintLive = \(fallback\) => \{[\s\S]{0,200}_liveDot\.className = "api-dot connected"/,
      );
      expect(SRC).toMatch(/catch \(_liveErr\)[\s\S]{0,400}_paintLive\(false\)/);
      expect(SRC).toContain("onclick=\"openSettings('api');\"");
    });

    it("file-card button still invokes its action", () => {
      expect(SRC).toContain("fn();");
    });

    it("empty-response retry still re-sends and still returns early", () => {
      expect(SRC).toContain("window.sendMessage(_lastMsg);");
      expect(SRC).toContain("sendMessage();");
    });

    it("markdown split still degrades to plain text", () => {
      expect(SRC).toContain("_activeBubble.textContent = _segments[0];");
    });

    it("dead-bubble removal and scroll-to-bottom are still attempted", () => {
      expect(SRC).toContain('closest(".message")?.remove();');
      expect(SRC).toContain("_msgEl.scrollTop = _msgEl.scrollHeight;");
    });

    it("every warn is behind a check-then-add guard (no unthrottled path)", () => {
      // Each add() must be paired 1:1 with an `if (!_sdWarnedKeys.has(...))`
      // check, so a per-response hot path can never flood the console.
      // [2026-11-22 Charles] regex widened from `if (!X.has(` to `!X.has(` so the
      // typeof-guarded variant (`typeof _sdWarnedKeys !== "undefined" && !X.has(`)
      // counts too. Same invariant, one fewer false negative — the previous form
      // reported 11 checks vs 12 adds for a site that IS throttled.
      const checks = (SRC.match(/!\s*_sdWarnedKeys\.has\(/g) || []).length;
      const adds = (SRC.match(/_sdWarnedKeys\.add\(/g) || []).length;
      // 7 literal keys + 1 dynamic `file-card:<label>` site (2026-11-13 census:
      // main already had 8 sites; this test lagged and was red on pristine main).
      // [2026-11-21] 8→9 declared: the #4278 media-text coercion guard now trails
      // once per key (`media-text-coerce`) instead of swallowing — same
      // check-then-add shape as every other site, so the invariant holds.
      // [2026-11-21 ROW54] 9→11 declared: the rescue-path persistence adds two
      // pairs — "row54-persist" inside the .catch() rejection arm and the same
      // key in the no-electronAPI arm (key SHARED across both arms by design:
      // one session warn regardless of which failure mode fired).
      // [2026-11-22 Charles] 11→12 declared: row 77's marked.parse coercion catch
      // uses the same check-then-add shape (`render-coerce` key) — the invariant
      // this test protects is unchanged: every warn is throttled.
      // [2026-11-29 01:3x backlog :303 / T13-F] 12 -> 13 declared: the foreign-topic handoff
      // adds one check-then-add pair ("foreign-topic-buffer"). The invariant this test
      // protects is unchanged: a per-response hot path can never flood the console.
      // [2026-11-29 07:4x Charles] 13 -> 14 declared: #4772's delete-topic-mid-retry rescue
      // guard adds one pair ("p303g-deleted-topic"). #4772 updated its own tests but not
      // this census, so main went red on a pure count drift — the invariant still holds
      // (checks === adds === 14, every warn still throttled).
      expect(checks).toBe(14);
      expect(adds).toBe(14);
      expect(checks).toBe(adds);
    });
  });
});
