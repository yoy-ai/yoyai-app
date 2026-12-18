import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createLiveActivityFeed } = require("../../runtime/ame/live-activity.js");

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

describe("AME live-activity feed (W31)", () => {
  it("emits an opening header on creation", () => {
    const sink = mkSink();
    createLiveActivityFeed({ ...sink, streamId: "s1", title: "Do the thing" });
    expect(sink.chunks.length).toBe(1);
    expect(sink.chunks[0].c).toContain("Do the thing");
    expect(sink.chunks[0].first).toBe(true);
  });

  it("forwards streaming text chunks (isFirst only on the header)", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s1", title: "T" });
    feed.onStream("hello ");
    feed.onStream("world");
    const forwarded = sink.chunks.map((x) => x.c).join("");
    expect(forwarded).toContain("hello ");
    expect(forwarded).toContain("world");
    expect(sink.chunks[1].first).toBe(false);
  });

  it("surfaces tool activity via sendStep", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s2", title: "T" });
    feed.onStep({ stepNumber: 2, toolsUsed: ["read_file", "grep"] });
    expect(sink.steps.length).toBe(1);
    expect(sink.steps[0].streamId).toBe("s2");
    expect(sink.steps[0].toolsUsed).toEqual(["read_file", "grep"]);
    expect(sink.chunks.map((x) => x.c).join("")).toContain("read_file");
  });

  it("finish() emits stream-done with the full text", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s3", title: "T" });
    feed.onStream("partial");
    feed.finish("FINAL TEXT");
    expect(sink.done.length).toBe(1);
    expect(sink.done[0].streamId).toBe("s3");
    expect(sink.done[0].fullText).toBe("FINAL TEXT");
  });

  it("finish() falls back to accumulated text when none supplied", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s4", title: "T" });
    feed.onStream("abc");
    feed.finish();
    expect(sink.done[0].fullText).toContain("abc");
  });

  it("never throws on malformed input and ignores non-strings", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s5" });
    expect(() => {
      feed.onStream(undefined);
      feed.onStream(123);
      feed.onStream(null);
      feed.onStep(null);
      feed.onStep({});
    }).not.toThrow();
  });

  it("is inert after finish() (no double stream-done)", () => {
    const sink = mkSink();
    const feed = createLiveActivityFeed({ ...sink, streamId: "s6", title: "T" });
    feed.finish("done");
    feed.onStream("late");
    feed.onStep({ toolsUsed: ["x"] });
    feed.finish("again");
    expect(sink.done.length).toBe(1);
  });

  it("never throws when sinks throw", () => {
    const feed = createLiveActivityFeed({
      streamId: "s7",
      title: "T",
      sendChunk: () => {
        throw new Error("boom");
      },
      sendStep: () => {
        throw new Error("boom");
      },
      sendDone: () => {
        throw new Error("boom");
      },
    });
    expect(() => {
      feed.onStream("x");
      feed.onStep({ toolsUsed: ["y"] });
      feed.finish("z");
    }).not.toThrow();
  });
});
