import { describe, it, expect, vi } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const {
  createLiveActivityFeed,
  appendMissionActivity,
  MISSION_ACTIVITY_KIND,
} = require("../../runtime/ame/live-activity.js");

function mkSink() {
  const chunks = [];
  const steps = [];
  const done = [];
  return {
    chunks,
    steps,
    done,
    sendChunk: (c, first) => chunks.push({ c, first }),
    sendStep: (s) => steps.push(s),
    sendDone: (d) => done.push(d),
  };
}

describe("AME live-activity feed (W36 P2/P3)", () => {
  // ── P2: identity ────────────────────────────────────────────────────
  it("P2: header carries the agent identity and the unit title", () => {
    const sink = mkSink();
    createLiveActivityFeed({ ...sink, streamId: "s", title: "Build the index", agentName: "YOY" });
    const header = sink.chunks[0].c;
    expect(header).toContain("YOY");
    expect(header).toContain("Build the index");
  });

  it("P2: falls back to a generic header when no title is given", () => {
    const sink = mkSink();
    createLiveActivityFeed({ ...sink, streamId: "s" });
    expect(sink.chunks[0].c).toContain("YOY");
    expect(sink.chunks[0].c.toLowerCase()).toContain("working");
  });

  // ── P2: persistence helper ──────────────────────────────────────────
  it("P2: appendMissionActivity appends a mission-tagged assistant row", () => {
    const history = [];
    const row = appendMissionActivity(
      history,
      { text: "  did the work  ", streamId: "mission-m1-u1", topicId: "home", missionId: "m1", unitId: "u1" },
      1700000000000,
    );
    expect(history.length).toBe(1);
    expect(row.role).toBe("assistant");
    expect(row.channel).toBe("ai");
    expect(row.kind).toBe(MISSION_ACTIVITY_KIND);
    expect(row.text).toBe("did the work");
    expect(row.timestamp).toBe(1700000000000);
    expect(row.missionId).toBe("m1");
    expect(row.unitId).toBe("u1");
    expect(row.streamId).toBe("mission-m1-u1");
  });

  it("P2: appendMissionActivity is inert on empty text or non-array history", () => {
    const history = [];
    expect(appendMissionActivity(history, { text: "   " })).toBe(null);
    expect(history.length).toBe(0);
    expect(appendMissionActivity(null, { text: "x" })).toBe(null);
    expect(appendMissionActivity(history, {})).toBe(null);
  });

  it("P2: stream-done carries identity + feed stats in meta", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s", title: "T", agentName: "YOY" });
    feed.onStream("abc");
    feed.finish("final");
    expect(sink.done[0].meta.agentName).toBe("YOY");
    expect(sink.done[0].meta.stats).toBeTruthy();
    expect(sink.done[0].meta.stats.chunksIn).toBe(1);
  });

  // ── P3: dedup ───────────────────────────────────────────────────────
  it("P3: consecutive identical tool activity is collapsed", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s", title: "T" });
    feed.onStep({ toolsUsed: ["read_file"] });
    feed.onStep({ toolsUsed: ["read_file"] });
    feed.onStep({ toolsUsed: ["read_file"] });
    const joined = sink.chunks.map((c) => c.c).join("");
    const occurrences = joined.split("🔧").length - 1;
    expect(occurrences).toBe(1);
    expect(feed.stats().suppressed).toBe(2);
  });

  it("P3: a different tool after a repeat is NOT suppressed", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s", title: "T" });
    feed.onStep({ toolsUsed: ["read_file"] });
    feed.onStep({ toolsUsed: ["read_file"] });
    feed.onStep({ toolsUsed: ["grep"] });
    const joined = sink.chunks.map((c) => c.c).join("");
    expect(joined.split("🔧").length - 1).toBe(2);
    expect(feed.stats().suppressed).toBe(1);
  });

  // ── P3: detail toggle ───────────────────────────────────────────────
  it("P3: brief detail omits step numbers", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s", title: "T", detail: "brief" });
    feed.onStep({ stepNumber: 7, toolsUsed: ["read_file"] });
    const joined = sink.chunks.map((c) => c.c).join("");
    expect(joined).not.toContain("step 7");
    expect(sink.steps[0].detail).toBe("brief");
  });

  it("P3: verbose detail includes step numbers", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s", title: "T", detail: "verbose" });
    feed.onStep({ stepNumber: 7, toolsUsed: ["read_file"] });
    const joined = sink.chunks.map((c) => c.c).join("");
    expect(joined).toContain("step 7");
    expect(sink.steps[0].detail).toBe("verbose");
  });

  it("P3: unknown detail mode falls back to brief", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s", title: "T", detail: "shouty" });
    feed.onStep({ stepNumber: 3, toolsUsed: ["x"] });
    expect(sink.chunks.map((c) => c.c).join("")).not.toContain("step 3");
  });

  // ── P3: throttle ────────────────────────────────────────────────────
  it("P3: throttleMs coalesces rapid chunks into fewer IPC sends", () => {
    vi.useFakeTimers();
    try {
      const sink = mkSink();
      const feed = createLiveActivityFeed({
        ...sink,
        streamId: "s",
        title: "T",
        throttleMs: 80,
      });
      const afterHeader = sink.chunks.length; // header flushes on timer
      for (let i = 0; i < 20; i += 1) feed.onStream("x");
      expect(sink.chunks.length).toBe(afterHeader); // still buffered
      vi.advanceTimersByTime(100);
      expect(sink.chunks.length).toBe(afterHeader + 1); // one coalesced send
      expect(feed.stats().chunksIn).toBe(20);
      expect(feed.stats().chunksOut).toBeLessThan(20);
      feed.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("P3: finish() flushes buffered text so nothing is lost", () => {
    vi.useFakeTimers();
    try {
      const sink = mkSink();
      const feed = createLiveActivityFeed({ ...sink, streamId: "s", title: "T", throttleMs: 80 });
      feed.onStream("buffered");
      feed.finish("FINAL");
      const forwarded = sink.chunks.map((c) => c.c).join("");
      expect(forwarded).toContain("buffered");
      expect(sink.done.length).toBe(1);
      expect(sink.done[0].fullText).toBe("FINAL");
    } finally {
      vi.useRealTimers();
    }
  });

  it("P3: dispose() drops pending buffered text without emitting", () => {
    vi.useFakeTimers();
    try {
      const sink = mkSink();
      const feed = createLiveActivityFeed({ ...sink, streamId: "s", title: "T", throttleMs: 80 });
      const before = sink.chunks.length;
      feed.onStream("drop me");
      feed.dispose();
      vi.advanceTimersByTime(200);
      expect(sink.chunks.length).toBe(before);
      expect(feed.text()).toContain("drop me"); // accumulator still holds it
    } finally {
      vi.useRealTimers();
    }
  });

  it("P3: throttleMs 0 keeps the original immediate behaviour", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s", title: "T", throttleMs: 0 });
    feed.onStream("instant");
    expect(sink.chunks.map((c) => c.c).join("")).toContain("instant");
  });
});
