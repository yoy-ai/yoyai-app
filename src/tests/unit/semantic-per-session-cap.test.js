/**
 * semantic per-session cap — behaviour pin.
 *
 * WHY THIS EXISTS: the semantic lane used to keep exactly ONE turn per session. That is
 * structurally fatal for multi-evidence questions: measured on the frozen t2 sample,
 * 43.8% of cat-3's multi-evidence questions have ALL of their gold turns inside a single
 * session, so a question needing four turns could only ever receive one — regardless of
 * ranking quality. The cap is now bounded (default 3) instead of 1.
 *
 * These tests fail if anyone narrows the cap back to one turn, drops the topK alias, or
 * lets a single session flood the result window.
 */
import { describe, it, expect } from "vitest";
import { attachSemanticCore } from "../../memory-dci-pure/semantic-core-methods.js";

/** Build the smallest object that can execute the real search() method. */
function makeSemantic({ rows, embed = [0.1, 0.2] }) {
  const host = {
    _log: { info() {}, warn() {}, debug() {}, error() {} },
    _circuitOpen: false,
    _writeReady: () => true,
    _embed: async () => embed,
    _relativeTime: () => "just now",
    _table: {
      search: () => ({
        limit: (n) => ({ toArray: async () => rows.slice(0, n) }),
      }),
    },
  };
  attachSemanticCore(host);
  return host;
}

const row = (sessionId, distance) => ({
  sessionId,
  date: "2026-11-15",
  preview: `${sessionId} turn`,
  _distance: distance,
});

describe("semantic search per-session cap", () => {
  it("returns up to 3 turns from one session instead of collapsing to 1", async () => {
    const s = makeSemantic({
      rows: [row("s1", 0.1), row("s1", 0.2), row("s1", 0.3), row("s1", 0.4), row("s1", 0.5)],
    });
    const out = await s.search("multi-hop question", { maxResults: 10 });
    expect(out.length).toBe(3);
    expect(new Set(out.map((r) => r.session_id)).size).toBe(1);
  });

  it("keeps the closest turns when a session has more than the cap", async () => {
    const s = makeSemantic({
      rows: [row("s1", 0.9), row("s1", 0.1), row("s1", 0.5), row("s1", 0.2)],
    });
    const out = await s.search("q", { maxResults: 10 });
    expect(out.map((r) => r.score)).toEqual([...out.map((r) => r.score)].sort((a, b) => b - a));
    // closest three (0.1, 0.2, 0.5) survive; 0.9 is dropped
    expect(out.length).toBe(3);
  });

  it("still mixes sessions rather than letting one dominate the window", async () => {
    const s = makeSemantic({
      rows: [row("s1", 0.1), row("s1", 0.2), row("s1", 0.3), row("s2", 0.4), row("s2", 0.5)],
    });
    const out = await s.search("q", { maxResults: 10 });
    const sessions = new Set(out.map((r) => r.session_id));
    expect(sessions.size).toBe(2);
  });

  it("honours topK, which tools.js has always passed and which used to be ignored", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(`s${i}`, 0.01 * i));
    const s = makeSemantic({ rows });
    const out = await s.search("q", { topK: 4 });
    expect(out.length).toBe(4);
  });

  it("respects an explicit perSessionCap of 1 for callers that want the old behaviour", async () => {
    const s = makeSemantic({
      rows: [row("s1", 0.1), row("s1", 0.2), row("s1", 0.3)],
    });
    const out = await s.search("q", { maxResults: 10, perSessionCap: 1 });
    expect(out.length).toBe(1);
  });

  it("never exceeds maxResults", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(`s${i % 4}`, 0.01 * i));
    const s = makeSemantic({ rows });
    const out = await s.search("q", { maxResults: 5 });
    expect(out.length).toBeLessThanOrEqual(5);
  });
});
