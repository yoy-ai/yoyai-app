"use strict";
/**
 * P1-2 situation-sense-events tests — G7 full (2026-11-07)
 *
 * Boss pain this closes: the Situation Block said nothing about what JUST
 * happened on the desktop, so agents acted on stale snapshots right after an
 * app-focus steal / window retitle / ext tab event.
 *
 * Contract under test:
 *  1. '' when no seam / empty ring / only heartbeats (zero prompt cost)
 *  2. recent app_focus renders with age + name + title
 *  3. stale (>15 min) and timestamp-less events are skipped
 *  4. ext_* events unwrap payload browser/title
 *  5. hard cap 5 events, displayed oldest-first (timeline tail)
 *  6. kill switch YOY_DISABLE_SITUATION_BLOCK disables silently
 *  7. fail-open: throwing seam / garbage ring entries never break the turn
 *  8. wiring into getSituationInjection is owned by the parallel P1-2 beat
 *     session (commit 4012549b4 lineage) — tested in p1-2-situation-events.test.js
 */
// vitest globals:true -- describe/test/expect are injected (repo convention)
const { getSituationSenseEvents, _describe, _ageLabel } = require("../../runtime/sdk/situation-sense-events");
const { getSituationInjection } = require("../../runtime/sdk/situation-injection");

function makeSense(events) {
  return { recentEvents: (n) => ({ ok: true, events: events.slice(-n) }) };
}
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const FOCUS = (ms, name, title) => ({ type: "app_focus", at: ago(ms), name, title });

describe("P1-2 situation-sense-events", () => {
  test("returns '' when no seam or no recentEvents fn", () => {
    expect(getSituationSenseEvents({})).toBe("");
    expect(getSituationSenseEvents({ sense: {} })).toBe("");
    expect(getSituationSenseEvents({ sense: { recentEvents: "nope" } })).toBe("");
  });

  test("returns '' when ring empty or only heartbeat noise", () => {
    expect(getSituationSenseEvents({ sense: makeSense([]) })).toBe("");
    expect(
      getSituationSenseEvents({
        sense: makeSense([
          { type: "sense_hello", at: ago(1000), apps: [] },
          { type: "sense_heartbeat", at: ago(2000) },
        ]),
      }),
    ).toBe("");
  });

  test("renders recent app_focus with age + name + title", () => {
    const out = getSituationSenseEvents({
      sense: makeSense([FOCUS(12000, "Safari", "Forum — thread 123")]),
    });
    expect(out).toContain("[SITUATION-EV]");
    expect(out).toContain("s ago");
    expect(out).toContain("app_focus");
    expect(out).toContain("Safari");
    expect(out).toContain("Forum — thread 123");
  });

  test("skips stale events beyond 15 min", () => {
    const out = getSituationSenseEvents({
      sense: makeSense([FOCUS(20 * 60 * 1000, "Ghost", "old")]),
    });
    expect(out).toBe("");
  });

  test("skips events without a parseable timestamp", () => {
    const out = getSituationSenseEvents({
      sense: makeSense([{ type: "app_focus", name: "NoTime" }]),
    });
    expect(out).toBe("");
  });

  test("unwraps ext_* events with payload browser + title", () => {
    const out = getSituationSenseEvents({
      sense: makeSense([
        {
          type: "ext_browser_tab_opened",
          at: ago(5000),
          payload: { browser: "chrome", url: "https://example.com", title: "Home" },
        },
      ]),
    });
    expect(out).toContain("ext_browser_tab_opened");
    expect(out).toContain("chrome");
    expect(out).toContain("Home");
  });

  test("caps at 5 events, displayed oldest-first", () => {
    const events = [];
    for (let i = 0; i < 8; i++) {
      events.push(FOCUS((40 - i * 5) * 1000, "App" + i, "t"));
    } // ring order: App0 oldest (40s) … App7 newest (5s)
    const out = getSituationSenseEvents({ sense: makeSense(events) });
    const lines = out
      .trim()
      .split("\n")
      .filter((l) => l.startsWith("[SITUATION-EV]"));
    expect(lines.length).toBe(5);
    expect(lines[0]).toContain("App3");
    expect(lines[0]).toContain("25s ago");
    expect(lines[4]).toContain("App7");
    expect(out).not.toContain("App2"); // 6th-newest dropped by the cap
  });

  test("kill switch YOY_DISABLE_SITUATION_BLOCK disables silently", () => {
    process.env.YOY_DISABLE_SITUATION_BLOCK = "1";
    try {
      expect(getSituationSenseEvents({ sense: makeSense([FOCUS(5000, "X", "y")]) })).toBe("");
    } finally {
      delete process.env.YOY_DISABLE_SITUATION_BLOCK;
    }
  });

  test("fail-open: throwing seam never breaks the turn", () => {
    const bad = {
      recentEvents: () => {
        throw new Error("boom");
      },
    };
    expect(getSituationSenseEvents({ sense: bad })).toBe("");
  });

  test("fail-open: garbage ring entries skipped, good ones kept", () => {
    const out = getSituationSenseEvents({
      sense: makeSense([null, "junk", 42, FOCUS(8000, "Good", "ok")]),
    });
    expect(out).toContain("Good");
    expect(out).not.toContain("junk");
  });
});

describe("P1-2 helpers", () => {
  test("_ageLabel buckets seconds / minutes / hours", () => {
    expect(_ageLabel({ at: ago(12000) })).toBe("12s ago");
    expect(_ageLabel({ at: ago(2 * 60 * 1000) })).toBe("2m ago");
    expect(_ageLabel({ at: ago(3 * 60 * 60 * 1000) })).toBe("3h ago");
    expect(_ageLabel({})).toBe("");
  });

  test("_describe clips long titles and aliases known types", () => {
    const d = _describe({ type: "app_focus", name: "X", title: "T".repeat(80) });
    expect(d.length).toBeLessThan(60);
    expect(d).toContain("app_focus");
    expect(_describe({ type: "win_title", title: "Doc" })).toContain("win_title");
  });
});
