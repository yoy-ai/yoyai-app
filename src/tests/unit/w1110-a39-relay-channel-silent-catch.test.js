/**
 * Pin test — W1110-A39 relay-channel silent-catch -> canonical-writer re-pin.
 *
 * [RE-PINNED 2026-11-13 C989] Mission-A 44427f39f ("single canonical writer",
 * 2026-11-12) removed relay.saveHistory()'s duplicate persistence core. The
 * merge / dedup / backup / atomic-write logic now lives ONCE in
 * src/main/topics/history-writer.js ("hw") and topic-history-family.js ("thf");
 * relay only delegates (its legacy fallback path wires hw warn sites through
 * _firstTime("hist:" + site)). Guarantee mapping old -> new:
 *   hist:backup-corrupt -> hw warn("backup-corrupt")
 *   hist:backup-rotate  -> hw warn("backup-rotate")
 *   hist:merge-skipped  -> thf _histWarnKey("merge-read") + hw warn("merge-read")
 *   [Chatroom] tmp history cleanup -> catch site DELETED with the duplicate
 *       persistence path (44427f39f removed the tmp-cleanup block entirely;
 *       nothing left to pin — verified by grep across src/).
 * STRENGTHENED: merge-skip no longer only COUNTS at-risk disk messages
 * (_diskMsgCount) — the canonical writer WARNs (deduped via _histWarnSeen,
 * capped at _HIST_WARN_CAP) AND rescue-copies the unreadable bytes to
 * <file>.unreadable.<ts> so recovery stays possible.
 * All pins are QUOTE-AGNOSTIC via norm() (82420952a normalised all quotes
 * single->double once already; norm() survives a re-run in either direction).
 *
 * WHY (audited 2026-11-10): saveHistory() is the chatroom history persistence
 * path — it runs on every turn plus the 60s auto-save. Seven catch blocks were
 * completely empty. The dangerous one: MERGE-ON-SAVE. loadHistory() keeps only
 * the last 40 messages in memory, so if the on-disk history is unreadable the
 * merge is skipped and the atomic write below replaces the file with the
 * in-memory slice alone — up to 500 on-disk messages destroyed with zero trace.
 *
 * Pins:
 *   1. Dedupe guards exist on BOTH sides (relay _firstTime + thf _histWarnSeen).
 *   2. Every diagnostic catch site, at its new canonical home, emits.
 *   3. Merge-skip failure is visible AND the at-risk disk bytes are preserved.
 *   4. Anti-regression: the old empty catch bodies cannot come back.
 *   5. High-frequency sites stay deduped (no per-turn log flood).
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8");
const relay = read("chatroom/relay-channel-methods.js");
const hw = read("main/topics/history-writer.js");
const thf = read("main/topics/topic-history-family.js");

// Quote-agnostic matching: normalise every quote to double, both sides.
const norm = (s) => s.replace(/'/g, '"');
const N = norm(relay);
const H = norm(hw);
const T = norm(thf);

describe("W1110-A39 relay-channel-methods silent-catch", () => {
  it("A39-1: dedupe guards exist — relay _firstTime + canonical _histWarnSeen/_HIST_WARN_CAP", () => {
    // Relay side: awm/channel/broadcast + legacy-fallback hist:* wiring
    expect(N).toContain("const _warnedSites = new Set();");
    expect(N).toContain("function _firstTime(site)");
    expect(N).toContain('_firstTime("hist:" + site)');
    // A custom helper name alone would score EMPTY in the audit — must log.
    expect(N).toContain("logger.warn(");
    // Canonical writer side: bounded dedup gate (cap stops unbounded growth)
    expect(T).toContain("const _histWarnSeen = new Set()");
    expect(T).toContain("const _HIST_WARN_CAP = 8;");
    expect(T).toContain("logger.warn(");
  });

  it("A39-2: every previously-empty catch site emits a diagnostic (canonical homes)", () => {
    // history-writer core sites (were: hist:<site> in relay's own save core)
    for (const k of ["backup-corrupt", "backup-rotate", "merge-read", "empty-blocked"]) {
      expect(H, "hw site " + k).toContain('warn("' + k + '"');
    }
    // canonical-writer FAIL-SAFE sites (merge-read + rescue-copy + guards)
    for (const k of ["merge-read", "merge-rescue-copy", "empty-guard-read", "empty-guard-stat", "backup-recovery"]) {
      expect(T, "thf site " + k).toContain('_histWarnKey("' + k + '"');
    }
    // relay's degraded/legacy path still wires hw warn callbacks through _firstTime
    expect(N).toContain("warn: (site) =>");
  });

  it("A39-3: merge-skip failure is visible AND the at-risk disk bytes are preserved", () => {
    // Visible: deduped warn through the bounded _histWarnSeen gate
    expect(T).toContain("_histWarnSeen.has(_k) && _histWarnSeen.size < _HIST_WARN_CAP");
    expect(T).toContain("history guard degraded");
    // Count reporting survived the migration: merge-on-save still logs disk counts
    expect(T).toContain("Merge-on-save for");
    expect(T).toContain("disk=${_diskMsgs.length} + incoming=${messages.length}");
    // STRENGTHENED: unreadable disk file is rescue-copied before the write
    // replaces it — the old pin only counted (_diskMsgCount); the bytes now
    // survive too, so "up to 500 messages destroyed with zero trace" is closed.
    expect(T).toContain(".unreadable.${Date.now()}");
    expect(T).toContain("Preserved unreadable history");
  });

  it("A39-4: anti-regression — the old empty catch bodies must not return", () => {
    const banned = [
      "/* disk file corrupt/unreadable — save incoming as-is */",
      "/* corrupt — don't backup */",
      "// Silent — desktop may not be available",
    ];
    for (const b of banned) {
      expect(N, "relay").not.toContain(norm(b));
      expect(H, "history-writer").not.toContain(norm(b));
      expect(T, "topic-history-family").not.toContain(norm(b));
    }
    const emptyCatch = /catch \([_a-zA-Z]+\) \{\s*\/\* ignore \*\//;
    expect(emptyCatch.test(relay), "relay empty catch").toBe(false);
    expect(emptyCatch.test(hw), "history-writer empty catch").toBe(false);
    expect(emptyCatch.test(thf), "topic-history-family empty catch").toBe(false);
  });

  it("A39-5: high-frequency sites stay deduped (no per-turn log flood)", () => {
    // relay per-turn sites: still gated by _firstTime (quote-agnostic via norm)
    for (const key of ["awm:save", "broadcast:desktop"]) {
      expect(N, "relay gate " + key).toContain('_firstTime("' + key + '")');
    }
    // canonical-writer merge-read warn: gated by the bounded seen-set
    expect(T).toContain("!_histWarnSeen.has(_k)");
    // history-writer: dedup is caller-wired by design (relay passes _firstTime)
    expect(H).toContain('typeof warnOnce === "function" ? warnOnce : () => {}');
  });
});
