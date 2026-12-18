/**
 * P3-122 — a CONNECT timeout must not be answered with the "Long op" advice.
 *
 * Fleet evidence (14h audit, 2026-10-30): 47 of 53 failures in the whole fleet were
 * the same row from Eric — `ssh -o ConnectTimeout=20 … yoy_win_r1` against a Windows
 * peer that `tailscale status` listed as `offline, last seen 3h ago`. The generic
 * `/timed out|timeout after/` entry claimed the command was slow and told the agent to
 * background it or raise the timeout. Both are unactionable for a dead peer, and the
 * agent visibly obeyed the wrong one: timeout 60 → 90 across beats while every
 * attempt still died at elapsed ≈ 20 054 ms (ssh's own ConnectTimeout).
 *
 * The table is first-match-wins, so the transport row must sit ABOVE the generic one.
 */
const path = require("path");

const HINTS_FILE = path.join(__dirname, "..", "..", "runtime", "shell-hints.js");
const { shellHint, HINTS } = require(HINTS_FILE);

// The literal stderr ssh produced in the live fleet rows.
const SSH_CONNECT_TIMEOUT = "ssh: connect to host 100.78.145.98 port 22: Operation timed out";
const SSH_REFUSED = "ssh: connect to host 100.78.145.98 port 22: Connection refused";
const LONG_OP = /Long op: background it/;
const CONNECT = /Connection-level timeout/;

describe("P3-122 connect-level timeout is not a long op", () => {
  describe("transport failures get the reachability advice", () => {
    const transport = [
      ["ssh connect timeout (live fleet row)", SSH_CONNECT_TIMEOUT],
      ["ssh connection refused", SSH_REFUSED],
      ["ping timed out", 'ping "100.78.145.98" timed out'],
      ["macOS icmp timeout", "Request timeout for icmp_seq 0"],
      ["curl connect timeout", "curl: (28) Failed to connect to example.com port 443: Connection timed out"],
      ["curl resolve timeout", "curl: (28) Resolving timed out after 5002 milliseconds"],
      ["go dial i/o timeout", "dial tcp 100.78.145.98:22: i/o timeout"],
      ["no route to host", "ssh: No route to host"],
      ["network unreachable", "ping: sendto: Network is unreachable"],
    ];

    for (const [name, stderr] of transport) {
      it(`${name} → connection advice, never "Long op"`, () => {
        const hint = shellHint(stderr, "");
        expect(hint).toMatch(CONNECT);
        expect(hint).not.toMatch(LONG_OP);
        expect(hint).not.toMatch(/raise timeout, do not re-run unchanged/);
      });
    }

    it("works when the shape arrives on stdout instead of stderr", () => {
      expect(shellHint("", SSH_CONNECT_TIMEOUT)).toMatch(CONNECT);
    });
  });

  describe("genuinely slow commands still get the long-op advice", () => {
    const slow = [
      ["command killed at its own budget", "Command timed out after 600000ms"],
      ["npm hanging", "npm ERR! network timeout after 300000ms"],
      ["generic timed out", "operation timed out while waiting for lock"],
      ["timeout after", "timeout after 30 nodes"],
    ];

    for (const [name, stderr] of slow) {
      it(`${name} → still "Long op"`, () => {
        const hint = shellHint(stderr, "");
        expect(hint).toMatch(LONG_OP);
        expect(hint).not.toMatch(CONNECT);
      });
    }

    it("a completed 28 with bytes received is not a connect failure", () => {
      const hint = shellHint("curl: (28) Operation timed out after 30001 milliseconds with 0 bytes received", "");
      expect(hint).toMatch(LONG_OP);
    });
  });

  describe("ordering + invariants", () => {
    it("the transport row precedes the generic timed-out row", () => {
      const idxTransport = HINTS.findIndex((r) => /ssh: connect to host/.test(String(r.re)));
      const idxGeneric = HINTS.findIndex((r) => /^\/timed out\|timeout after\/i$/.test(String(r.re)));
      expect(idxTransport).toBeGreaterThanOrEqual(0);
      expect(idxGeneric).toBeGreaterThanOrEqual(0);
      expect(idxTransport).toBeLessThan(idxGeneric);
    });

    it("hints stay single-line (P3-36 fleet invariant)", () => {
      for (const { hint } of HINTS) expect(hint).not.toMatch(/\n/);
    });

    it("the advice names a concrete one-shot probe, not a retry", () => {
      const hint = shellHint(SSH_CONNECT_TIMEOUT, "");
      expect(hint).toMatch(/tailscale status/);
      expect(hint).toMatch(/stop re-issuing/);
    });
  });
});
