/**
 * smtp-duplicate-guard.test.js — P2c: prove retry never delivers twice.
 *
 * Why this file exists: adding retry to _sendSmtp is only safe if a failure
 * that happens AFTER the message body reached the wire is never retried. A
 * dropped connection mid-DATA is ambiguous — the server may have already
 * accepted the mail. Retrying there would send a duplicate to a real person,
 * which is strictly worse than surfacing an error.
 *
 * These tests drive a real fake SMTP server over a real socket, so the phase
 * tagging is exercised end-to-end rather than mocked.
 */
const { describe, it, expect, afterEach } = global;
const net = require("net");

const ImapConnector = require("../../integrations/connectors/imap");

function makeConnector() {
  const c = new ImapConnector();
  c._log = { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} };
  return c;
}

/**
 * Minimal SMTP server. `script` decides per-connection behaviour:
 *  - "ok"         : complete the whole transaction
 *  - "drop-early" : accept the socket then destroy it before the greeting
 *  - "drop-body"  : run the full handshake, then destroy mid-DATA
 */
function startFakeSmtp(mode) {
  const state = { connections: 0, bodiesSeen: 0 };
  const server = net.createServer((sock) => {
    state.connections++;
    let buf = "";
    let inData = false;
    const reply = (s) => sock.write(s + "\r\n");

    if (mode === "drop-early") {
      sock.destroy();
      return;
    }

    reply("220 fake.test ESMTP");

    sock.on("data", (d) => {
      buf += d.toString();
      let idx;
      // biome-ignore lint/suspicious/noAssignInExpressions: buffered stream read
      while ((idx = buf.indexOf("\r\n")) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);

        if (inData) {
          if (line === ".") {
            state.bodiesSeen++;
            if (mode === "drop-body") {
              // The body is fully on the wire: the server "loses" the reply.
              sock.destroy();
              return;
            }
            reply("250 queued");
            inData = false;
          }
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO")) {
          reply("250-fake.test");
          reply("250 OK");
        } else if (upper.startsWith("AUTH")) {
          reply("235 auth ok");
        } else if (upper.startsWith("MAIL FROM")) {
          reply("250 ok");
        } else if (upper.startsWith("RCPT TO")) {
          reply("250 ok");
        } else if (upper === "DATA") {
          inData = true;
          reply("354 go ahead");
        } else if (upper === "QUIT") {
          reply("221 bye");
          sock.end();
        }
      }
    });
    sock.on("error", () => {});
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port, state });
    });
  });
}

const MSG = { to: "boss@example.com", subject: "hello", body: "line one\nline two" };
let cleanup = [];

afterEach(async () => {
  for (const c of cleanup) {
    await new Promise((r) => c.server.close(r));
  }
  cleanup = [];
});

describe("SMTP duplicate-send guard", () => {
  it("never retries once the body is on the wire (drop mid-DATA)", async () => {
    const { server, port, state } = await startFakeSmtp("drop-body");
    cleanup.push({ server });
    const c = makeConnector();

    const err = await c._sendSmtp("a@b.com", "pw", "127.0.0.1", port, false, MSG).catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err.phase).toBe("body");
    expect(err.safeToRetry).toBe(false);
    // The load-bearing assertion: exactly ONE delivery attempt reached the server.
    expect(state.connections).toBe(1);
    expect(state.bodiesSeen).toBe(1);
  });

  it("does retry a failure that happened before the body (drop on connect)", async () => {
    const { server, port, state } = await startFakeSmtp("drop-early");
    cleanup.push({ server });
    const c = makeConnector();

    const err = await c._sendSmtp("a@b.com", "pw", "127.0.0.1", port, false, MSG).catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    // Pre-body drops are retried, so more than one connection was attempted.
    expect(state.connections).toBeGreaterThan(1);
    expect(state.bodiesSeen).toBe(0);
  });

  it("completes a normal send in a single connection", async () => {
    const { server, port, state } = await startFakeSmtp("ok");
    cleanup.push({ server });
    const c = makeConnector();

    const res = await c._sendSmtp("a@b.com", "pw", "127.0.0.1", port, false, MSG);

    expect(res.success).toBe(true);
    expect(res.messageId).toMatch(/@yoy\.ai>$/);
    expect(state.connections).toBe(1);
    expect(state.bodiesSeen).toBe(1);
  });
});

describe("_withRetry canRetry predicate", () => {
  it("honours a custom predicate instead of the default classifier", async () => {
    const c = makeConnector();
    let calls = 0;
    const err = await c
      ._withRetry(
        async () => {
          calls++;
          throw new Error("read ECONNRESET"); // normally retryable
        },
        { canRetry: () => false },
      )
      .catch((e) => e);
    expect(calls).toBe(1);
    expect(err.message).toMatch(/ECONNRESET/);
  });

  it("still retries when the predicate allows it", async () => {
    const c = makeConnector();
    let calls = 0;
    const out = await c._withRetry(
      async () => {
        calls++;
        if (calls === 1) throw new Error("read ECONNRESET");
        return "sent";
      },
      { canRetry: () => true },
    );
    expect(out).toBe("sent");
    expect(calls).toBe(2);
  });
});
