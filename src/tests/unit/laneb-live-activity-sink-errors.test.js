import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createLiveActivityFeed } = require("../../runtime/ame/live-activity.js");

/**
 * LaneB §5 pin: live-activity sink catches must SURFACE failures
 * (stats.sinkErrors + onSinkError hook) while still never throwing
 * into the mission loop.
 */

function mkBrokenSinks() {
  return {
    sendChunk: () => {
      throw new Error("ipc chunk failed");
    },
    sendStep: () => {
      throw new Error("ipc step failed");
    },
    sendDone: () => {
      throw new Error("ipc done failed");
    },
  };
}

describe("laneB: live-activity sink errors are surfaced, not silent", () => {
  it("counts sendChunk failures in stats.sinkErrors instead of throwing", () => {
    const errs = [];
    const feed = createLiveActivityFeed({
      ...mkBrokenSinks(),
      streamId: "s",
      onSinkError: (sink, e) => errs.push({ sink, msg: e.message }),
    });
    expect(() => feed.onStream("hello")).not.toThrow();
    // header emit + this chunk both fail → 2 sinkErrors
    expect(feed.stats().sinkErrors).toBeGreaterThanOrEqual(2);
    expect(errs.length).toBeGreaterThanOrEqual(2);
    expect(errs[0].sink).toBe("sendChunk");
  });

  it("counts sendStep failures and still never throws", () => {
    const errs = [];
    const feed = createLiveActivityFeed({
      sendChunk: () => {},
      sendStep: () => {
        throw new Error("boom");
      },
      sendDone: () => {},
      streamId: "s",
      onSinkError: (sink) => errs.push(sink),
    });
    feed.onStep({ toolsUsed: ["read_file"], stepNumber: 1 });
    expect(errs).toEqual(["sendStep"]);
    expect(feed.stats().sinkErrors).toBe(1);
  });

  it("counts sendDone failures and never throws on finish()", () => {
    const errs = [];
    const feed = createLiveActivityFeed({
      sendChunk: () => {},
      sendStep: () => {},
      sendDone: () => {
        throw new Error("done boom");
      },
      streamId: "s",
      onSinkError: (sink) => errs.push(sink),
    });
    expect(() => feed.finish("final text")).not.toThrow();
    expect(errs).toEqual(["sendDone"]);
    expect(feed.stats().sinkErrors).toBe(1);
  });

  it("a throwing onSinkError hook must not break the mission loop", () => {
    const feed = createLiveActivityFeed({
      ...mkBrokenSinks(),
      streamId: "s",
      onSinkError: () => {
        throw new Error("observer is broken too");
      },
    });
    expect(() => feed.onStream("x")).not.toThrow();
    expect(() => feed.finish("y")).not.toThrow();
    expect(feed.stats().sinkErrors).toBeGreaterThanOrEqual(3);
  });

  it("clean sinks keep sinkErrors at 0 (no regression)", () => {
    const feed = createLiveActivityFeed({
      sendChunk: () => {},
      sendStep: () => {},
      sendDone: () => {},
      streamId: "s",
    });
    feed.onStream("a");
    feed.onStep({ toolsUsed: ["t"] });
    feed.finish("done");
    expect(feed.stats().sinkErrors).toBe(0);
  });
});
