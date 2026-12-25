/**
 * d1212 — hang fix D (provider-request heartbeat), end to end on the REAL modules.
 *
 * The real incident (2026-12-12 17:42, keep-alive.out): the run died with
 * "zero activity for 243s (waiting on model)" while the provider was still working
 * on the request. Nothing between the HTTP request leaving and the model's first
 * chunk told either stall timer that the call was alive.
 *
 * Fix under test: resilient-fetch opens a ticket per provider request, keyed by the
 * run's AbortSignal. stream-timers-consume listens for "a request of THIS run
 * opened / settled":
 *   open    -> the stream-idle timer is parked (the HTTP layer owns the wait) and
 *              the watchdog reads the run as busy;
 *   settled -> the stream-idle timer is back (300 s, the ceiling undici also puts
 *              on a silent body) and the watchdog keeps reading busy until the
 *              first chunk, instead of returning to the 240 s tier.
 *
 * The clock is fake, so a 240 s stall takes milliseconds. The HTTP round trip is
 * real: loopback servers that accept a request and then stay silent.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import http from "node:http";
import { createRequire } from "node:module";

const requireLocal = createRequire(import.meta.url);
const mod = requireLocal("../../runtime/sdk/stream-timers-consume.js");
const rf = requireLocal("../../runtime/sdk/resilient-fetch.js");
const lifecycle = requireLocal("../../runtime/sdk/provider-request-lifecycle.js");

// Captured at load, BEFORE any clock is faked: a real macrotask turn, so a socket
// can connect while the fake clock stands still.
const _realSetTimeout = globalThis.setTimeout;
const realSleep = (ms) => new Promise((r) => _realSetTimeout(r, ms));

/** Minimal ctx that satisfies consumeStreamWithTimers; streamText is injected. */
function makeCtx(streamFactory, abortSignal) {
  return {
    logger: { warn() {}, debug() {}, info() {}, error() {} },
    taskAbort: { abort: vi.fn() },
    stageT: {},
    streamArgs: { abortSignal },
    onStream: () => {},
    toolsUsed: new Set(),
    actionLedger: {},
    toolResultDigest: {},
    attachments: [],
    maskSecrets: (s) => s,
    friendlyError: (e) => e,
    streamText: () => ({ fullStream: streamFactory() }),
    appendReasoningDelta: () => {},
    logReasoningEnd: () => {},
    consumeTextDelta: (chunk, _stage, acc) => acc(chunk.textDelta),
    recordToolCall: () => {},
    recordToolResultDigest: () => {},
    collectToolAttachments: () => {},
    describeToolFailure: () => {},
    isToolInputChunk: () => false,
    isToolSettlementChunk: () => false,
    fullText: "",
    thinkText: "",
    streamError: null,
    streamErrRetryable: false,
    fullTextIsError: false,
  };
}

function release(res) {
  if (!res) return;
  clearTimeout(res.idleTimer);
  if (res.watchdog) res.watchdog.disarm();
}

/**
 * A loopback provider. `headers` false: accepts the request and answers nothing.
 * `headers` true: answers 200 + text/event-stream at once, then never writes a byte.
 */
function silentProvider({ headers = false } = {}) {
  const sockets = new Set();
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    if (headers) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
    }
    // never write, never end
  });
  srv.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  return {
    seen,
    listen: () => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port))),
    close: () =>
      new Promise((r) => {
        for (const s of sockets) s.destroy();
        srv.close(() => r());
      }),
  };
}

/** A port that was listening a moment ago and is now closed: a refused connection. */
async function refusedPort() {
  const srv = http.createServer();
  const port = await new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
  await new Promise((r) => srv.close(() => r()));
  return port;
}

/** Real turns only, until the loopback server has seen `n` requests. */
async function untilSeen(srv, n = 1) {
  for (let i = 0; i < 100 && srv.seen.length < n; i++) await realSleep(20);
}

afterEach(() => {
  vi.useRealTimers();
  lifecycle._resetForTests();
});

describe("d1212 — control: silence still means a dead run", () => {
  // [2026-12-24 re-anchor] stream-idle ceiling 300 s → 900 s (never self-stop a working run).
  it("with nothing open, the run is still killed — the 900 s stream-idle ceiling lands first", async () => {
    vi.useFakeTimers();
    let unblock;
    const gate = new Promise((r) => {
      unblock = r;
    });
    async function* stream() {
      await gate;
    }
    const ctx = makeCtx(stream, undefined);
    const p = mod.consumeStreamWithTimers(ctx);
    p.catch(() => {});

    // W1217 raised the no-progress watchdog to 600 s, which is past the 300 s
    // stream-idle ceiling: a silent run with nothing open meets the idle timer
    // first. The control still holds — silence is still a dead run.
    await vi.advanceTimersByTimeAsync(899_000);
    expect(ctx.taskAbort.abort).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_000); // 901 s: past the 900 s idle ceiling
    expect(ctx.taskAbort.abort).toHaveBeenCalledTimes(1);
    expect(ctx.taskAbort.abort).toHaveBeenCalledWith("stream_idle_timeout");

    unblock();
    release(await p);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a run signal on its own is NOT a heartbeat: no request open = the same kill", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let unblock;
    const gate = new Promise((r) => {
      unblock = r;
    });
    async function* stream() {
      await gate;
    }
    const ctx = makeCtx(stream, controller.signal);
    const p = mod.consumeStreamWithTimers(ctx);
    p.catch(() => {});

    // [2026-12-24 re-anchor] idle ceiling is 900 s now (watchdog idle tier is 1800 s).
    await vi.advanceTimersByTimeAsync(901_000);
    expect(ctx.taskAbort.abort).toHaveBeenCalledTimes(1);
    expect(ctx.taskAbort.abort).toHaveBeenCalledWith("stream_idle_timeout");

    unblock();
    release(await p);
  });
});

describe("d1212 — the incident after the fix (request accepted, nothing answered yet)", () => {
  it("neither the 240 s watchdog nor the 300 s idle timer kills an open request", async () => {
    vi.useFakeTimers();
    const srv = silentProvider();
    const port = await srv.listen();
    const controller = new AbortController();
    const signal = controller.signal;

    // Production order: the run starts, THEN its provider request leaves (the SDK
    // calls fetch inside streamText). The factory stands in for the SDK.
    async function* stream() {
      const response = await rf.resilientFetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: "POST",
        signal,
      });
      void response;
      yield { type: "finish", finishReason: "stop" };
    }

    const ctx = makeCtx(stream, signal);
    const p = mod.consumeStreamWithTimers(ctx);
    p.catch(() => {});

    await untilSeen(srv);
    expect(srv.seen.length).toBe(1); // the request really is in flight
    expect(lifecycle.hasOpenRequest(signal)).toBe(true);

    await vi.advanceTimersByTimeAsync(256_000); // past the old kill line
    expect(ctx.taskAbort.abort).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(54_000); // 310 s: past the stream-idle limit as well
    expect(ctx.taskAbort.abort).not.toHaveBeenCalled(); // neither timer fired

    controller.abort("test_done");
    await p.catch(() => {});
    await srv.close();
    expect(lifecycle.hasOpenRequest(signal)).toBe(false); // the run released its records
    expect(vi.getTimerCount()).toBe(0); // and left no timer behind
  });

  it("a request that was already open when the run started is heard too (order-independent)", async () => {
    vi.useFakeTimers();
    const srv = silentProvider();
    const port = await srv.listen();
    const controller = new AbortController();
    const signal = controller.signal;

    // Reversed order on purpose: the request leaves BEFORE the run subscribes.
    const started = rf.resilientFetch(`http://127.0.0.1:${port}/v1/x`, { method: "POST", signal });
    started.catch(() => {});
    await untilSeen(srv);
    expect(lifecycle.hasOpenRequest(signal)).toBe(true);

    async function* stream() {
      await started;
    }
    const ctx = makeCtx(stream, signal);
    const p = mod.consumeStreamWithTimers(ctx);
    p.catch(() => {});

    await vi.advanceTimersByTimeAsync(310_000);
    expect(ctx.taskAbort.abort).not.toHaveBeenCalled();

    controller.abort("test_done");
    await p.catch(() => {});
    await srv.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  // [2026-12-24 re-anchor] idle ceiling 300 s → 900 s.
  it("headers answered, first chunk still pending: 240 s no longer kills, 900 s is the ceiling", async () => {
    vi.useFakeTimers();
    const srv = silentProvider({ headers: true });
    const port = await srv.listen();
    const controller = new AbortController();
    const signal = controller.signal;

    // The provider answers at once and then thinks in silence: the body is not read
    // here, so "no chunk yet" is exactly what the stream sees.
    const response = await rf.resilientFetch(`http://127.0.0.1:${port}/v1/x`, { method: "POST", signal });
    response.body.cancel().catch(() => {});
    expect(lifecycle.hasOpenRequest(signal)).toBe(false); // headers arrived: the ticket is closed

    let unblock;
    const gate = new Promise((r) => {
      unblock = r;
    });
    async function* stream() {
      await gate;
      yield { type: "finish", finishReason: "stop" };
    }
    const ctx = makeCtx(stream, signal);
    const p = mod.consumeStreamWithTimers(ctx);
    p.catch(() => {});

    // Tell the run "this run's request just settled" the way resilient-fetch does
    // when headers land while the run is live.
    const second = new AbortController();
    void second;
    const oneShot = rf.resilient(async () => {
      throw Object.assign(new Error("settled"), { _d1212Settled: true });
    });
    await oneShot(`http://127.0.0.1:${port}/tick`, { method: "POST", signal }).catch(() => {});
    // the throw above closed a begin/end pair, so the run heard "end" -> headers-arrived window

    await vi.advanceTimersByTimeAsync(856_000);
    expect(ctx.taskAbort.abort).not.toHaveBeenCalled(); // the 240 s tier no longer applies

    await vi.advanceTimersByTimeAsync(54_000); // 910 s of silence after headers
    expect(ctx.taskAbort.abort).toHaveBeenCalledTimes(1);
    expect(ctx.taskAbort.abort).toHaveBeenCalledWith("stream_idle_timeout"); // the documented ceiling

    unblock();
    release(await p);
    await srv.close();
  });

  it("a run WITHOUT a run signal behaves exactly as before", async () => {
    vi.useFakeTimers();
    async function* stream() {
      yield { type: "text-delta", textDelta: "hi" };
      yield { type: "finish", finishReason: "stop" };
    }
    const ctx = makeCtx(stream, undefined);
    const res = await mod.consumeStreamWithTimers(ctx);
    expect(res.fullText).toBe("hi");
    expect(ctx.taskAbort.abort).not.toHaveBeenCalled();
    release(res);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("d1212 — the tickets themselves are balanced", () => {
  it("a request that is refused closes its ticket", async () => {
    const port = await refusedPort();
    const controller = new AbortController();
    const signal = controller.signal;
    await expect(
      rf.resilientFetch(`http://127.0.0.1:${port}/nothing`, { method: "POST", signal }, 1),
    ).rejects.toThrow();
    expect(lifecycle.openCount(signal)).toBe(0);
  });

  it("opening and settling a request is told to the run's listeners, once each, even if one throws", async () => {
    const srv = silentProvider();
    const port = await srv.listen();
    const controller = new AbortController();
    const signal = controller.signal;
    const phases = [];
    const off = lifecycle.onRequestEvent(signal, (phase) => phases.push(phase));
    lifecycle.onRequestEvent(signal, () => {
      throw new Error("a broken listener must not break a provider call");
    });

    const p = rf.resilientFetch(`http://127.0.0.1:${port}/x`, { method: "POST", signal });
    p.catch(() => {});
    await untilSeen(srv);
    expect(lifecycle.hasOpenRequest(signal)).toBe(true);
    expect(phases).toEqual(["begin"]);

    controller.abort();
    await p.catch(() => {});
    expect(lifecycle.hasOpenRequest(signal)).toBe(false);
    expect(phases).toEqual(["begin", "end"]);

    off();
    await srv.close();
  });

  it("the wrapper the provider factories use reports the same begin/end and passes the run signal through", async () => {
    const controller = new AbortController();
    const signal = controller.signal;
    const phases = [];
    lifecycle.onRequestEvent(signal, (phase) => phases.push(phase));
    let answer;
    let seenByFetchImpl = "nothing";
    const fetchImpl = (_url, init) =>
      new Promise((resolve) => {
        answer = () => resolve(new Response("ok"));
        seenByFetchImpl = init.signal === signal ? "run signal" : "something else";
      });

    const p = rf.resilient(fetchImpl)("https://provider.invalid/v1/x", { method: "POST", signal });
    expect(lifecycle.hasOpenRequest(signal)).toBe(true);
    expect(phases).toEqual(["begin"]);

    answer();
    await p;
    expect(seenByFetchImpl).toBe("run signal"); // bookkeeping never replaces the signal
    expect(lifecycle.hasOpenRequest(signal)).toBe(false);
    expect(phases).toEqual(["begin", "end"]);
  });

  it("a wrapper call that fails never leaves its ticket open", async () => {
    const controller = new AbortController();
    const signal = controller.signal;
    const wrapped = rf.resilient(async () => {
      throw new Error("provider rejected the request (d1212)");
    });
    await expect(wrapped("https://provider.invalid/", { method: "POST", signal })).rejects.toThrow(
      /provider rejected the request \(d1212\)/,
    );
    expect(lifecycle.openCount(signal)).toBe(0);
  });
});
