/**
 * Pattern Hub — cross-agent failure-pattern propagation
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   A mistake one agent makes must be surfaced to EVERY other agent's system
 *   prompt — without those agents having to repeat it first.
 *
 * Regression guard for the 2026-09-24 directive: "future YOY agents should not
 * have to go through these mistakes to learn them."
 */
const { describe, it, expect, beforeEach, afterEach } = global;
const fs = require("fs");
const path = require("path");

const { mkTmpDir: mkTmp } = require("../helpers/tmp-dir.js");

const Hub = require("../../runtime/loop-engine/pattern-hub.js");
const Reflection = require("../../runtime/loop-engine/reflection.js");
const { RepeatGuard } = require("../../runtime/loop-engine/repeat-guard.js");

let TMP_HUB;
let TMP_DATA;

beforeEach(() => {
  TMP_HUB = mkTmp("yoy-hub-");
  TMP_DATA = mkTmp("yoy-data-");
  process.env.YOY_PATTERN_HUB = TMP_HUB;
});

afterEach(() => {
  delete process.env.YOY_PATTERN_HUB;
  for (const d of [TMP_HUB, TMP_DATA]) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (e) {
      console.error("  ⚠ pattern-hub tmp cleanup: " + String((e && e.message) || e).slice(0, 200));
    }
  }
});

describe("pattern-hub: severity-aware thresholds", () => {
  it("maps severities to weights consistently", () => {
    expect(Hub.severityWeight("critical")).toBe(4);
    expect(Hub.severityWeight("high")).toBe(3);
    expect(Hub.severityWeight("medium")).toBe(2);
    expect(Hub.severityWeight("low")).toBe(1);
    expect(Hub.severityWeight("something-unknown")).toBe(2);
  });

  it("surfaces critical mistakes on the FIRST occurrence", () => {
    expect(Hub.recurrenceThreshold("critical")).toBe(1);
    expect(Hub.recurrenceThreshold("high")).toBe(2);
    expect(Hub.recurrenceThreshold("medium")).toBe(3);
  });

  it("isRecurring honours the severity-aware threshold", () => {
    expect(Hub.isRecurring({ severity: "critical", count: 1 })).toBe(true);
    expect(Hub.isRecurring({ severity: "high", count: 1 })).toBe(false);
    expect(Hub.isRecurring({ severity: "high", count: 2 })).toBe(true);
    expect(Hub.isRecurring({ severity: "medium", count: 2 })).toBe(false);
    expect(Hub.isRecurring({ severity: "medium", count: 3 })).toBe(true);
  });

  it("sanitises instance ids to filesystem-safe names", () => {
    expect(Hub.instanceId("/Users/x/YOY/GraceRoy")).toBe("GraceRoy");
    expect(Hub.instanceId("/tmp/we ird/na me!")).toBe("na_me_");
  });
});

describe("pattern-hub: shared store", () => {
  it("returns [] when the hub is empty (never throws)", () => {
    expect(Hub.loadSharedPatterns()).toEqual([]);
  });

  it("merges patterns from MULTIPLE agents and sums their counts", () => {
    fs.writeFileSync(
      path.join(TMP_HUB, "GraceRoy.json"),
      JSON.stringify([
        { signature: "output:tone", dimension: "output", severity: "medium", count: 2, examples: ["a"] },
      ]),
    );
    fs.writeFileSync(
      path.join(TMP_HUB, "Brian.json"),
      JSON.stringify([
        { signature: "output:tone", dimension: "output", severity: "medium", count: 1, examples: ["b"] },
      ]),
    );

    const merged = Hub.loadSharedPatterns();
    expect(merged.length).toBe(1);
    // 2 + 1 = 3 → crosses the medium threshold thanks to cross-agent sharing
    expect(merged[0].count).toBe(3);
    expect(Hub.isRecurring(merged[0])).toBe(true);
    expect(merged[0].sources.sort()).toEqual(["Brian", "GraceRoy"]);
  });

  it("never throws on a corrupt hub file", () => {
    fs.writeFileSync(path.join(TMP_HUB, "broken.json"), "{not json");
    fs.writeFileSync(
      path.join(TMP_HUB, "ok.json"),
      JSON.stringify([{ signature: "s:1", dimension: "d", severity: "high", count: 2, examples: [] }]),
    );
    expect(() => Hub.loadSharedPatterns()).not.toThrow();
    expect(Hub.loadSharedPatterns().length).toBe(1);
  });

  it("publishes without losing previously published patterns", () => {
    Hub.publishPatterns(TMP_DATA, [
      { signature: "a:1", dimension: "a", severity: "medium", count: 1, examples: ["x"] },
    ]);
    Hub.publishPatterns(TMP_DATA, [{ signature: "b:2", dimension: "b", severity: "high", count: 2, examples: ["y"] }]);
    const published = JSON.parse(fs.readFileSync(path.join(TMP_HUB, Hub.instanceId(TMP_DATA) + ".json"), "utf8"));
    expect(published.map((p) => p.signature).sort()).toEqual(["a:1", "b:2"]);
  });

  it("publishPatterns is a safe no-op on empty input", () => {
    expect(Hub.publishPatterns(TMP_DATA, [])).toBe(false);
  });
});

describe("reflection: cross-agent lesson injection (THE institutional guarantee)", () => {
  it("injects another agent's high-severity pattern into OUR prompt", () => {
    // Brian hit a bug twice. We have never seen it.
    fs.writeFileSync(
      path.join(TMP_HUB, "Brian.json"),
      JSON.stringify([
        {
          signature: "tool_error:editfile",
          dimension: "tool_error",
          severity: "high",
          count: 2,
          examples: ["blind overwrite with no backup"],
        },
      ]),
    );

    const prompt = Reflection.buildLessonsPrompt(TMP_DATA);
    expect(prompt).toContain("PAST LESSONS");
    expect(prompt).toContain("TOOL_ERROR");
    expect(prompt).toContain("blind overwrite");
    expect(prompt).toContain("seen 2×");
  });

  it("returns empty string when nothing is recurring anywhere", () => {
    fs.writeFileSync(
      path.join(TMP_HUB, "Brian.json"),
      JSON.stringify([{ signature: "x:1", dimension: "x", severity: "medium", count: 1, examples: [] }]),
    );
    expect(Reflection.buildLessonsPrompt(TMP_DATA)).toBe("");
  });

  it("does not double-count a pattern that is both local and published", () => {
    const local = { signature: "out:tone", dimension: "output", severity: "medium", count: 2, examples: ["e"] };
    Reflection.savePatterns(TMP_DATA, [local]); // writes local + publishes to hub
    const shared = Hub.loadSharedPatterns(); // hub now holds our own count=2
    const localReloaded = Reflection.loadPatterns(TMP_DATA);

    const merged = Reflection.mergePatterns(localReloaded, shared);
    const hit = merged.find((p) => p.signature === "out:tone");
    expect(hit.count).toBe(2); // max-of, NOT 4
  });

  it("reflect() persists a pattern locally AND publishes it to the hub", () => {
    Reflection.reflect(TMP_DATA, {
      userMessage: "do the thing",
      originalIssues: [{ dimension: "logic", severity: "critical", detail: "wrong branch" }],
      refinedIssues: [],
      passes: 1,
      scoreImprovement: 10,
    });

    const local = Reflection.loadPatterns(TMP_DATA);
    expect(local.length).toBe(1);
    expect(local[0].signature).toBe("logic:critical");

    const hubFile = path.join(TMP_HUB, Hub.instanceId(TMP_DATA) + ".json");
    expect(fs.existsSync(hubFile)).toBe(true);
  });
});

describe("repeat-guard: loops propagate to the shared hub", () => {
  it("publishes a tool-loop pattern once the threshold trips", () => {
    const g = new RepeatGuard({ threshold: 3, dataDir: TMP_DATA });
    const args = { file: "x.js" };

    g.record("edit_file", args, { success: false });
    g.record("edit_file", args, { success: false });
    expect(Hub.loadSharedPatterns().some((p) => p.signature === "tool-loop:edit_file")).toBe(false);

    g.record("edit_file", args, { success: false }); // 3rd → trip + publish
    const pub = Hub.loadSharedPatterns();
    const loop = pub.find((p) => p.signature === "tool-loop:edit_file");
    expect(loop).toBeTruthy();
    expect(loop.dimension).toBe("tool-loop");
    expect(loop.severity).toBe("high");
  });

  it("blocks the call once tripped", () => {
    const g = new RepeatGuard({ threshold: 3, dataDir: TMP_DATA });
    const args = { a: 1 };
    for (let i = 0; i < 3; i++) g.record("shell_exec", args, { success: false });
    const check = g.preCheck("shell_exec", args);
    expect(check.tripped).toBe(true);
    expect(check.count).toBe(3);
  });

  it("resets the streak on a successful call", () => {
    const g = new RepeatGuard({ threshold: 3, dataDir: TMP_DATA });
    const args = { a: 1 };
    g.record("shell_exec", args, { success: false });
    g.record("shell_exec", args, { success: false });
    g.record("shell_exec", args, { success: true });
    expect(g.preCheck("shell_exec", args).tripped).toBe(false);
  });
});
