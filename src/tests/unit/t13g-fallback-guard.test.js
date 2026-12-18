/**
 * t13g-fallback-guard.test.js — RED-FIRST pin for :302+G (2026-11-30)
 *
 * DEFECT (Charles 00:22 adjudication, confirmed by 23:32 live run, build
 * 345df34c8, runlog t13g-tip-rerun): #4791's mid-turn delete guard only
 * covers the PM PIPELINE path (relay-pm-pipeline.js _topicAlive before
 * saveTopicHistory). The FALLBACK path (relay-pm-fallback-steps/
 * history-commit.js topic-switched branch) calls this.topicManager.
 * saveTopicHistory(_requestTopicId, _requestHistoryRef) with ZERO guard -
 * and saveTopicHistory mkdirps topics/<id>/, so the folder resurrects
 * +3.4s..+4.9s post-delete while meta.json no longer lists it (23:32
 * evidence: A1 dirAfter=true @+4899ms, A2 dirAfter=true @+3524ms,
 * guardSkip=0, savedToC=1, 'Response saved to original topic' emitted).
 *
 * FIX CONTRACT (port of the #4791 pipeline predicate, same shape - see
 * relay-pm-pipeline.js :296-315):
 *   _requestTopicId === 'home'        -> save (HOME is never meta-listed)
 *   topic listed in _tm.meta.topics   -> save + keep logger.info('Response saved...')
 *   otherwise (deleted mid-turn)      -> logger.warn('[Chatroom] Skipped persisting
 *     history for deleted topic <id> (mid-turn delete) - not resurrecting')
 *     exactly ONCE (skipCount=1) and DO NOT call saveTopicHistory (dirAfter=false)
 *     and DO NOT emit the 'Response saved' info line.
 *
 * BATCH4-CORE CAUTION: history-commit.js core is a verbatim-lineage zone
 * (r63 G1 reassembles + byte-exact-pins it against 45c8cce62). The guard
 * is inserted INSIDE the [BATCH4-CORE-START/END] markers and declared in
 * r63's GUARD_SWAP lineage replay so G1 stays green; this test pins the
 * BEHAVIOUR (the guard itself), r63 pins the LINEAGE.
 *
 * Harness: e302 house pattern - the step module is loaded through a REAL
 * CommonJS require (createRequire), with Module._load intercepting BOTH
 * "electron" and the runtime/logger path so history-commit.js receives
 * our spy logger (vi.mock factories do not intercept sibling CJS
 * requires - first attempt proved that the hard way).
 *
 * RED-first: on unmodified main the three new-contract tests FAIL (guard
 * absent -> save called on a deleted topic + no warn + info still
 * emitted). The green twins prove the harness is sound on both sides of
 * the fix, so the RED flips are attributable to the guard alone.
 */
import { describe, test, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const req = createRequire(import.meta.url);
const Module = req("node:module");
const origLoad = Module._load;
// Module._load receives the UNRESOLVED specifier ("../../runtime/logger",
// no .js) + the calling module; resolve it against the caller to compare
// against the one true logger path.
const HERE = path.dirname(fileURLToPath(import.meta.url)); // src/tests/unit
const LOGGER_TARGET = path.resolve(HERE, "../../runtime/logger"); // src/runtime/logger

// One logger instance shared by the interceptor (no vitest module magic).
const loggerMock = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

let commitHistory;

beforeAll(() => {
  Module._load = function (request, parent, ...rest) {
    if (request === "electron") {
      return { BrowserWindow: { getAllWindows: () => [] } };
    }
    try {
      const base = path.dirname(parent?.filename || parent?.id || ".");
      if (base && path.resolve(base, request) === LOGGER_TARGET) return loggerMock;
    } catch (_) {
      /* fall through to the real loader */
    }
    return origLoad.call(this, request, parent, ...rest);
  };
  // Real CJS require: goes through Module._load, so electron + logger are
  // the stubs above and the step file's own require()s resolve normally.
  ({ commitHistory } = req("../../chatroom/relay-pm-fallback-steps/history-commit.js"));
});

afterAll(() => {
  Module._load = origLoad;
});

const warnText = () => loggerMock.warn.mock.calls.map((c) => String(c[0] ?? "")).join("\n");
const infoText = () => loggerMock.info.mock.calls.map((c) => String(c[0] ?? "")).join("\n");

function makeCtx(overrides = {}) {
  return {
    _requestTopicId: "topic_red_1",
    _requestHistoryRef: [],
    ...overrides,
  };
}

function makeRelay(overrides = {}) {
  return {
    history: [],
    _activeTopicId: "topic_other", // topic switched mid-flight -> else branch
    _flushRichCardsIntoLastAssistant: vi.fn(),
    saveHistory: vi.fn(),
    topicManager: {
      saveTopicHistory: vi.fn(),
      meta: { topics: [] }, // topic_red_1 NOT listed -> deleted
    },
    yoyLinkRef: { trackMessage: vi.fn() },
    _emitTransparency: vi.fn(),
    ...overrides,
  };
}

const S = (ctx, text = "reply text") => ({
  ctx,
  aiResponse: text,
  phoneResponse: text,
  _yarImgUrl: null,
  _yarVidUrl: null,
});

describe("t13g: fallback history-commit mid-turn delete guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("RED: deleted topic (not in meta.topics) — saveTopicHistory NOT called", () => {
    const relay = makeRelay();
    commitHistory.call(relay, S(makeCtx()));
    expect(relay.topicManager.saveTopicHistory).not.toHaveBeenCalled();
  });

  test("RED: deleted topic — guard warn fires exactly once with the acceptance string (skipCount=1)", () => {
    commitHistory.call(makeRelay(), S(makeCtx()));
    const skips = loggerMock.warn.mock.calls.filter((c) => String(c[0] ?? "").includes("Skipped persisting history"));
    expect(skips.length).toBe(1);
    expect(String(skips[0][0])).toBe(
      "[Chatroom] Skipped persisting history for deleted topic topic_red_1 (mid-turn delete) — not resurrecting",
    );
  });

  test("RED: deleted topic — 'Response saved to original topic' info line NOT emitted", () => {
    commitHistory.call(makeRelay(), S(makeCtx()));
    expect(infoText()).not.toContain("Response saved to original topic");
  });

  test("GREEN twin: topic alive in meta.topics — saveTopicHistory called + info kept", () => {
    const relay = makeRelay({
      topicManager: {
        saveTopicHistory: vi.fn(),
        meta: { topics: [{ id: "topic_red_1" }] },
      },
    });
    const ctx = makeCtx();
    commitHistory.call(relay, S(ctx));
    expect(relay.topicManager.saveTopicHistory).toHaveBeenCalledWith("topic_red_1", ctx._requestHistoryRef);
    expect(infoText()).toContain('Response saved to original topic "topic_red_1"');
    expect(warnText()).not.toContain("Skipped persisting history");
  });

  test("home topic exempt: saves even though 'home' is never meta-listed", () => {
    const relay = makeRelay();
    const ctx = makeCtx({ _requestTopicId: "home" });
    commitHistory.call(relay, S(ctx));
    expect(relay.topicManager.saveTopicHistory).toHaveBeenCalledWith("home", ctx._requestHistoryRef);
    expect(warnText()).not.toContain("Skipped persisting history");
  });

  test("guard only lives in the switched-topic branch: same-topic path keeps saveHistory", () => {
    const relay = makeRelay({ _activeTopicId: "topic_red_1" }); // same topic -> if branch
    commitHistory.call(relay, S(makeCtx()));
    expect(relay.saveHistory).toHaveBeenCalled();
    expect(relay.topicManager.saveTopicHistory).not.toHaveBeenCalled();
  });

  test("turn still completes on the dead-topic lane (no throw, turnDone semantics)", () => {
    const relay = makeRelay();
    expect(() => commitHistory.call(relay, S(makeCtx()))).not.toThrow();
    expect(relay.yoyLinkRef.trackMessage).toHaveBeenCalledWith("assistant", "reply text", null);
    expect(relay._emitTransparency).toHaveBeenCalled();
  });
});
