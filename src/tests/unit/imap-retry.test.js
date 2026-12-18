/**
 * imap-retry.test.js — P2c reliability: transient-failure retry classification
 * and the interval-leak fixes in _imapConnect/_imapCmd.
 *
 * Why this file exists: IMAP had zero retry, so one TLS reset failed a read that
 * would have succeeded 300ms later. The retry must NOT be blanket, though —
 * retrying a rejected password can lock a provider account, and retrying
 * "SEARCH result too large" would waste attempts on a deterministic error.
 * These tests pin that boundary so a future "just retry everything" change
 * cannot silently regress it.
 */
const { describe, it, expect, vi } = global;
const EventEmitter = require("events");

const ImapConnector = require("../../integrations/connectors/imap");

function makeConnector() {
  const c = new ImapConnector();
  c._log = { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} };
  return c;
}

// ── Classification boundary ────────────────────────────────────────────────
describe("ImapConnector._isTransientNetError", () => {
  const c = makeConnector();
  const cases = [
    // [message, shouldRetry, why]
    ["read ECONNRESET", true, "peer reset"],
    ["connect ETIMEDOUT 1.2.3.4:993", true, "connect timeout"],
    ["read EPIPE", true, "half-closed socket"],
    ["getaddrinfo EAI_AGAIN imap.example.com", true, "transient DNS"],
    ["socket hang up", true, "dropped mid-flight"],
    ["IMAP connection timeout", true, "our own connect timeout"],
    ["IMAP command timeout: SELECT", true, "our own command timeout"],
    ["A2 NO [AUTHENTICATIONFAILED] Invalid credentials", false, "bad password never becomes valid"],
    ["IMAP LOGIN failed: invalid credentials", false, "explicit login rejection"],
    ["SMTP authentication failed. Check email/password.", false, "auth failure"],
    ["A1 NO SEARCH failed: result would be more than 1048576 bytes", false, "deterministic; caller narrows window"],
    ["A3 BAD syntax error", false, "deterministic protocol error"],
    ["", false, "empty"],
  ];

  for (const [msg, expected, why] of cases) {
    it(`${expected ? "retries" : "does NOT retry"} — ${why}`, () => {
      expect(c._isTransientNetError(new Error(msg))).toBe(expected);
    });
  }

  it("handles null/undefined without throwing", () => {
    expect(c._isTransientNetError(null)).toBe(false);
    expect(c._isTransientNetError(undefined)).toBe(false);
  });
});

// ── Backoff behaviour ─────────────────────────────────────────────────────
describe("ImapConnector._withRetry", () => {
  it("recovers when a transient error clears on a later attempt", async () => {
    const c = makeConnector();
    let calls = 0;
    const result = await c._withRetry(async () => {
      calls++;
      if (calls < 3) throw new Error("read ECONNRESET");
      return "ok";
    });
    expect(result).toBe("ok");
    expect(calls).toBe(3);
  });

  it("does not retry a non-transient error (single attempt)", async () => {
    const c = makeConnector();
    let calls = 0;
    await expect(
      c._withRetry(async () => {
        calls++;
        throw new Error("A2 NO [AUTHENTICATIONFAILED] Invalid credentials");
      }),
    ).rejects.toThrow(/AUTHENTICATIONFAILED/);
    expect(calls).toBe(1);
  });

  it("gives up after `attempts` and reports how many were made", async () => {
    const c = makeConnector();
    let calls = 0;
    const err = await c._withRetry(
      async () => {
        calls++;
        throw new Error("read ECONNRESET");
      },
      { attempts: 3, label: "test" },
    ).catch((e) => e);
    expect(calls).toBe(3);
    expect(err).toBeInstanceOf(Error);
    expect(err.attempts).toBe(3);
  });

  it("returns immediately when the first attempt succeeds", async () => {
    const c = makeConnector();
    let calls = 0;
    const r = await c._withRetry(async () => {
      calls++;
      return 42;
    });
    expect(r).toBe(42);
    expect(calls).toBe(1);
  });
});

// ── Interval-leak fixes ───────────────────────────────────────────────────
describe("_imapCmd socket-error handling", () => {
  it("rejects as soon as the socket errors instead of waiting the 15s timeout", async () => {
    const c = makeConnector();
    const sock = new EventEmitter();
    sock.write = () => {};
    sock.destroy = () => {};

    const started = Date.now();
    const p = c._imapCmd(sock, [], "A1", "SELECT INBOX");
    // Let the command arm, then simulate a mid-command transport reset.
    setTimeout(() => sock.emit("error", new Error("read ECONNRESET")), 30);
    const err = await p.catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/ECONNRESET/);
    expect(Date.now() - started).toBeLessThan(2000); // nowhere near the 15s cap
  });

  it("removes its socket error listener once settled", async () => {
    const c = makeConnector();
    const sock = new EventEmitter();
    sock.write = () => {};
    sock.destroy = () => {};

    // A well-formed OK response should settle the command and detach the handler.
    setTimeout(() => sock.emit("data", undefined), 0);
    const p = c._imapCmd(sock, [], "A1", "SELECT INBOX");
    setTimeout(() => {}, 0);
    // Push a successful completion through the poll loop.
    const lines = [];
    const p2 = c._imapCmd(sock, lines, "A2", "NOOP");
    lines.length = 0;
    // Simulate server reply arriving in the shared lines array.
    setTimeout(() => lines.push("A2 OK completed"), 60);
    await expect(p2).resolves.toBeDefined();
    expect(sock.listenerCount("error")).toBeLessThanOrEqual(1);
    p.catch(() => {});
  });
});

// ── Wiring: retry is actually reached from the public read path ───────────
describe("_imapFetch wraps the raw implementation", () => {
  it("delegates to _imapFetchOnce through the retry helper", async () => {
    const c = makeConnector();
    const spy = vi.fn().mockResolvedValue(["* OK done"]);
    c._imapFetchOnce = spy;
    const out = await c._imapFetch("h", 993, "e@x", "p", "NOOP");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(out).toEqual(["* OK done"]);
  });

  it("retries a transient failure from the raw fetch", async () => {
    const c = makeConnector();
    let n = 0;
    c._imapFetchOnce = async () => {
      n++;
      if (n === 1) throw new Error("read ECONNRESET");
      return ["* OK done"];
    };
    const out = await c._imapFetch("h", 993, "e@x", "p", "NOOP");
    expect(n).toBe(2);
    expect(out).toEqual(["* OK done"]);
  });
});
