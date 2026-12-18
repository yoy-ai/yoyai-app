/**
 * AME 2026-11-10 12:02 — telegram.js path-probe sentinel pin (W1110-A97).
 *
 * Comment-only sweep: the 4 audit-flagged sites in src/chatroom/telegram.js
 * were EMPTY/SILENT catches on *expected* degradation paths:
 *   L20  electron.net.fetch probe (tests / plain-Node: global fetch fallback)
 *   L50  _getAttachDir runtime/paths probe (~/YOY/workspace/attachments fallback)
 *   L77  _getConfigPath relay dataDir probe (env/home fallback below)
 *   L501 browser-bridge handler (error already replied in-chat, user-visible)
 *
 * Zero behaviour change — the catches keep swallowing exactly as before;
 * they now carry audit-vocabulary sentinel rationale so the silent-catch
 * census (scripts/audit-silent-catch.cjs) can distinguish intentional
 * fallbacks from invisible degradations. This pin guards against BOTH
 * regressions: (a) someone deletes the rationale and the site goes dark
 * again, (b) someone "fixes" the fallback away and changes behaviour.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { catchBodies } from "./helpers/silent-catch-common.js";

const SRC_F = path.resolve(__dirname, "../../chatroom/telegram.js");
const src = fs.readFileSync(SRC_F, "utf-8");

describe("W1110-A97 telegram path-probe sentinels", () => {
  test("A97-1 electron.net probe catch carries expected/optional rationale", () => {
    const m = src.match(
      /\} catch \(_\) \{\s*\n\s*\/\* expected: tests \/ non-electron contexts[^]*?optional electron\.net probe, global fetch fallback is intentional \*\//,
    );
    expect(m, "L20 sentinel comment with audit vocab must stay").toBeTruthy();
  });

  test("A97-2 _getAttachDir fallback comment stays and fallback target unchanged", () => {
    expect(src).toMatch(
      /expected: runtime\/paths unavailable \(early boot \/ tests\) — best-effort fallback to ~\/YOY\/workspace\/attachments/,
    );
    // behaviour pin: fallback path expression must remain byte-identical
    expect(src).toMatch(/_attachRoot = path\.join\(os\.homedir\(\), "YOY", "workspace", "attachments"\);/);
  });

  test("A97-3 _getConfigPath relay-dir probe comment stays; env/home fallback intact", () => {
    expect(src).toMatch(/expected: caller has no relay dataDir or paths module unavailable — env\/home fallback below/);
    // behaviour pin: legacy home fallback still last resort
    expect(src).toMatch(/return require\("path"\)\.join\(require\("os"\)\.homedir\(\), "YOY", "config\.json"\);/);
  });

  test("A97-4 browser-bridge catch keeps user-visible in-chat error reply", () => {
    expect(src).toMatch(/non-fatal: degradation is user-visible \(error text is replied in-chat\)/);
    // behaviour pin: the reply string must survive (it IS the trail)
    expect(src).toMatch(/⚠️ Browser bridge error: " \+ e\.message/);
  });

  test("A97-5 anti-regression: no empty catch body remains in telegram.js", () => {
    // Definition is owned by scripts/audit-silent-catch.cjs and derived through
    // helpers/silent-catch-common.js. The previous inline regex demanded a
    // parameter named literally "_", so a bodiless handler under any other
    // parameter name — or under none — was invisible here while the audit still
    // flagged it (mutation-proved: injected handler -> old pin green, audit EMPTY).
    const empty = catchBodies(src).filter((c) => c.body.trim() === "");
    expect(
      empty.map((c) => c.line),
      "every path-probe catch must carry a trail",
    ).toEqual([]);
  });

  test("A97-6 module surface lock (single export TelegramHandler)", () => {
    expect(src).toMatch(/module\.exports = \{ TelegramHandler \};/);
  });
});
