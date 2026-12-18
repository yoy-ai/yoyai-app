/**
 * provider-request-lifecycle — the "request is open" signal that feeds the two
 * stall timers during a model wait.
 *
 * Root cause it serves (2026-12-12): a healthy thinking turn was killed at 243 s
 * with "zero activity (waiting on model)" because neither timer heard anything
 * between the request leaving and the first chunk. These tests pin the only thing
 * this module promises: it reports an open request for the right run, never for
 * another, never after settle, and it never throws into the fetch path.
 */
import { describe, it, expect, beforeEach } from "vitest";

const MOD = "../../runtime/sdk/provider-request-lifecycle.js";

async function load() {
  const m = await import(MOD);
  m._resetForTests();
  return m;
}

describe("provider-request-lifecycle", () => {
  let m;
  beforeEach(async () => {
    m = await load();
  });

  it("reports nothing open for a run that never sent a request", () => {
    const s = new AbortController().signal;
    expect(m.hasOpenRequest(s)).toBe(false);
    expect(m.openCount(s)).toBe(0);
  });

  it("reports the request open from begin() until end()", () => {
    const s = new AbortController().signal;
    const t = m.begin("https://x.invalid/v1/chat", { signal: s, method: "POST" });
    expect(m.hasOpenRequest(s)).toBe(true);
    expect(m.openCount(s)).toBe(1);
    m.end(t);
    expect(m.hasOpenRequest(s)).toBe(false);
    expect(m.openCount(s)).toBe(0);
  });

  it("never reports one run's request as another run's (concurrent runs stay isolated)", () => {
    const a = new AbortController().signal;
    const b = new AbortController().signal;
    const ta = m.begin("https://x.invalid/a", { signal: a });
    expect(m.hasOpenRequest(a)).toBe(true);
    expect(m.hasOpenRequest(b)).toBe(false); // b is still a plain idle wait
    m.end(ta);
    expect(m.hasOpenRequest(a)).toBe(false);
  });

  it("counts two open requests of the same run and closes on the last end()", () => {
    const s = new AbortController().signal;
    const t1 = m.begin("https://x.invalid/1", { signal: s });
    const t2 = m.begin("https://x.invalid/2", { signal: s });
    expect(m.openCount(s)).toBe(2);
    m.end(t1);
    expect(m.hasOpenRequest(s)).toBe(true);
    expect(m.openCount(s)).toBe(1);
    m.end(t2);
    expect(m.hasOpenRequest(s)).toBe(false);
  });

  it("ignores a double end() so a ticket can never push a count negative", () => {
    const s = new AbortController().signal;
    const t = m.begin("https://x.invalid/1", { signal: s });
    m.end(t);
    m.end(t);
    m.end(t);
    expect(m.openCount(s)).toBe(0);
    expect(m.hasOpenRequest(s)).toBe(false);
  });

  it("does not track a request with no signal (tests and other callers stay untracked)", () => {
    const t = m.begin("https://x.invalid/1", {});
    expect(t).toBe(null);
    const t2 = m.begin("https://x.invalid/1", undefined);
    expect(t2).toBe(null);
  });

  it("does not track a request whose run is already aborted", () => {
    const c = new AbortController();
    c.abort("user_stop");
    const t = m.begin("https://x.invalid/1", { signal: c.signal });
    expect(t).toBe(null);
    expect(m.hasOpenRequest(c.signal)).toBe(false);
  });

  it("releaseRun() drops a run's open requests and is idempotent", () => {
    const s = new AbortController().signal;
    m.begin("https://x.invalid/1", { signal: s });
    m.begin("https://x.invalid/2", { signal: s });
    expect(m.hasOpenRequest(s)).toBe(true);
    m.releaseRun(s);
    m.releaseRun(s);
    expect(m.hasOpenRequest(s)).toBe(false);
    expect(m.openCount(s)).toBe(0);
  });

  it("never throws on hostile input (a getter that throws on init.signal)", () => {
    const hostile = {
      get signal() {
        throw new Error("boom");
      },
    };
    let t;
    expect(() => {
      t = m.begin("https://x.invalid/1", hostile);
    }).not.toThrow();
    expect(t).toBe(null);
    expect(() => m.begin("https://x.invalid/1", null)).not.toThrow();
    expect(() => m.end(null)).not.toThrow();
    expect(() => m.end({})).not.toThrow();
    expect(() => m.end(undefined)).not.toThrow();
    expect(() => m.hasOpenRequest(null)).not.toThrow();
    expect(() => m.hasOpenRequest({})).not.toThrow();
    expect(() => m.releaseRun(undefined)).not.toThrow();
  });

  it("treats a signal-like object as a key only if it has a boolean `aborted`", () => {
    const fake = { aborted: false };
    const t = m.begin("https://x.invalid/1", { signal: fake });
    expect(t).not.toBe(null);
    expect(m.hasOpenRequest(fake)).toBe(true);
    m.end(t);
    expect(m.hasOpenRequest({ aborted: "nope" })).toBe(false);
  });
});
