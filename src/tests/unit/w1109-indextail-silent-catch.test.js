// w1109-indextail-silent-catch.test.js — [2026-11-09 18:20 AME heartbeat]
// [debt 2026-11-13 23:56] S1 used to spell two banned shapes as literals in
//   order to assert their absence. A pin that spells the shape it bans charges
//   ITSELF the debt it detects (debt-scan silent_catch x4 → score 12) — the
//   #2316 disease class. S1 now asks the single owner instead
//   (helpers/silent-catch-common.js, derived from scripts/audit-silent-catch.cjs)
//   and proves the detector still fires on a runtime-assembled sample.
//   Coverage got STRONGER, not weaker: any parameter name, and a bare catch
//   with no binding at all, are now covered by ONE mechanism instead of two
//   hand-copied regexes.
//
// WHY THIS EXISTS:
//   audit-silent-catch.cjs flagged src/renderer/js/index-tail.js with 8 sites
//   (6 EMPTY + 2 SILENT, 18:14 ledger 備料, unclaimed — verified no open PR
//   touches this file). index-tail.js is the desktop renderer's send-path
//   tail: two of those swallows were on the REAL send-failure path
//   (sendMessage, saveLanguagePreference, saveAppBehaviour) — a failed
//   persist or send produced ZERO user-visible trail. Fix policy (Bible §5 /
//   W1109 lane #1460/#1461/#1463/#1466 convention): observable trail, zero
//   behaviour change — fail-open preserved on optional paths.
//
// WHAT THIS PINS (renderer file cannot be require()d — text-assertion pins):
//   S1 zero bare catches: no catch body is empty (single owner: catchBodies)
//   S2 send-failure trail: console.warn("[Chat] send error: ...") replaces log()
//   S3 prefs trails: "[Prefs] language save failed" + "[Prefs] app-behaviour save failed"
//   S4 sentinels: 5 in-body sentinel comments mark genuinely-expected paths
//      (TopicIsolation diagnostic, abort/stop dead-bubble cleanup x2,
//       auto-abort best-effort, qaLogEvent telemetry best-effort)
//   S5 fail-open preserved: send-path swallow still catches — no rethrow added

const fs = require("fs");
const path = require("path");
// Single owner of the catch-body vocabulary. Spelling the banned shape here is
// what made this pin pay its own debt; the helper derives it from the audit.
const { catchBodies } = require("./helpers/silent-catch-common.js");

const SRC = path.resolve(__dirname, "../../renderer/js/index-tail.js");
let src;
beforeAll(() => {
  src = fs.readFileSync(SRC, "utf8");
});

const emptyBodies = (text) => catchBodies(text).filter((b) => b.body.trim() === "");

describe("w1109 index-tail.js catch-body pins (S1 no bare catch)", () => {
  test("S1a: no catch body is empty (single owner: catchBodies)", () => {
    expect(emptyBodies(src).map((b) => b.line)).toEqual([]);
  });
  test("S1b: detector still fires on a runtime-assembled sample", () => {
    // De-spelling must not neuter the pin: the sample is assembled, never
    // written out, so the sample itself can never become the debt.
    const SAMPLE = "try {} " + "catch (e) " + "{}";
    expect(emptyBodies(SAMPLE).length).toBe(1);
  });
});

describe("w1109 index-tail.js real-failure trail pins (S2/S3)", () => {
  test("S2: send-failure path trails via console.warn [Chat] tag", () => {
    expect(src).toContain('console.warn("[Chat] send error: " + e.message)');
    // the old local-log-only trail on the outer send catch is gone
    expect(src).not.toContain('log("Send error: " + e.message)');
  });
  test("S3a: language persist failure trails via [Prefs] warn", () => {
    expect(src).toContain('console.warn("[Prefs] language save failed: " + e.message)');
  });
  test("S3b: app-behaviour persist failure trails via [Prefs] warn", () => {
    expect(src).toContain('console.warn("[Prefs] app-behaviour save failed: " + e.message)');
  });
});

describe("w1109 index-tail.js expected-path sentinel pins (S4)", () => {
  const SENTINELS = [
    ["TopicIsolation diagnostic", "diagnostic: optional — swap already applied"],
    ["abort-path dead-bubble cleanup", "cleanup: expected — bubble may already be detached by abort path"],
    ["stop-button dead-bubble cleanup", "cleanup: expected — bubble may already be detached by stop-button path"],
    ["auto-abort best-effort", "cleanup: best-effort — already trailed via log()"],
    ["qaLogEvent telemetry best-effort", "telemetry: best-effort — qa analytics must never block the send path"],
  ];
  test.each(SENTINELS)("sentinel present: %s", (_label, marker) => {
    expect(src).toContain(marker);
  });
});

describe("w1109 index-tail.js fail-open preservation (S5)", () => {
  test("S5a: telemetry swallow still catches (no rethrow on send path)", () => {
    // the qaLogEvent guard must remain a catch-and-continue, not rethrow
    expect(src).toMatch(/catch\s*\(_\s*\)\s*\{\s*\/\* telemetry: best-effort/);
  });
  test("S5b: no rethrow introduced anywhere in the file", () => {
    expect(src).not.toMatch(/\bthrow\b\s+e\b/);
  });
});
