/**
 * [LaneB 2026-11-10 b42] Pin tests — ipc-handlers/tts.js silent-catch (Bible §5).
 *
 * Pins 17 sites against regression:
 *   - 3 REAL diagnostics: worker stdout protocol failures, macOS 'say' failure
 *     before Edge fallback, Windows SAPI failure before Edge fallback
 *   - 14 audit-sanctioned sentinel declarations on genuine probe/cleanup catches
 *     (temp-file unlinks, python/pip/ffmpeg probes, worker teardown)
 *
 * TTS is a Boss-reported pain point: these logs are the missing evidence trail
 * for "點解冇聲" reports. Behavior is otherwise unchanged (same fallbacks).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "..", "ipc-handlers", "tts.js"), "utf8");

describe("[LaneB b42] tts.js silent-catch diagnostics", () => {
  it("worker stdout parse failures are logged (protocol evidence)", () => {
    expect(src).toMatch(/unparseable stdout line/);
  });

  it("macOS 'say' failure warns before Edge fallback", () => {
    expect(src).toMatch(/macOS 'say' failed/);
    expect(src).toMatch(/falling back to Edge neural/);
  });

  it("Windows SAPI failure warns before Edge fallback", () => {
    expect(src).toMatch(/Windows SAPI failed/);
  });

  it("no bare empty catches remain in tts.js (audit floor)", () => {
    expect((src.match(/\} catch \(_\) \{\}/g) || []).length).toBe(0);
    expect((src.match(/\} catch \(_e\) \{\s*\}/g) || []).length).toBe(0);
  });

  it("swallow CONTRACT: no comment-only catch; every sink reports via the shared owner", () => {
    // Replaces a text pin that COUNTED sentinel comments ("cleanup:" >= 2,
    // "expected:" >= 3). Counting comments graded the label, not the debt: a
    // comment-only catch still swallows the error with zero observability.
    expect((src.match(/catch\s*\([^)]*\)\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*)?\}/g) || []).length).toBe(0);

    // Debt beat: the bounded warn-once trio now lives in ONE owner
    // (src/tools/warn-once-owner.js) instead of a verbatim local copy.
    // Sinks must call the owner's closure product DIRECTLY: an intermediate
    // passthrough wrapper is invisible to audit-silent-catch, which scores
    // these catches SILENT (+8 measured). Pin both halves of that contract.
    expect((src.match(/_warnTts\(/g) || []).length).toBeGreaterThanOrEqual(11); // 11 sinks
    expect(src).toMatch(/const _warnTts = makeWarnOnce\("TTS"\)/);
    expect(src).not.toMatch(/let _warnedTtsSites/); // local map must not come back

    // Exactly two bounds in the file: the single warn-trail truncation owner
    // (_ttsDetail) and the pre-existing stdout line bound. A third means the
    // trio is being re-copied somewhere.
    expect((src.match(/slice\(0, 200\)/g) || []).length).toBe(2);
    expect((src.match(/_unlinkQuiet\(/g) || []).length).toBe(6); // unchanged single owner
  });
});
