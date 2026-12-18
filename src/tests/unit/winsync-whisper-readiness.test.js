/**
 * [2026-12-03] "Voice engine temporarily unavailable" — the availability probe said yes to a socket that
 * could not answer yet, and two agents booting together each spawned a server on the same port.
 *
 * _healthCheck is TCP-only. whisper-server opens the socket before the model is resident, so a
 * cold-starting peer looks healthy: the caller skips spawning, and the first press hits a process that
 * cannot serve. _ready() is the honest question — does it answer HTTP — and _settlePeer waits for an
 * in-flight cold start instead of duplicating it.
 */
import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import net from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { WhisperServerManager } = require(path.join(ROOT, "src/runtime/whisper-server-manager.js"));

const closers = [];
afterEach(async () => {
  while (closers.length) {
    const c = closers.pop();
    await new Promise((r) => c(r));
  }
});

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

describe("whisper server readiness", () => {
  it("_ready() is true for a real HTTP server", async () => {
    const srv = http.createServer((_q, res) => res.end("ok"));
    const port = await listen(srv);
    closers.push((r) => srv.close(r));
    const m = new WhisperServerManager();
    m.port = port;
    expect(await m._ready(2000)).toBe(true);
  });

  it("_ready() is false when nothing is listening", async () => {
    const m = new WhisperServerManager();
    m.port = 9; // discard port, nothing bound → refused
    expect(await m._ready(1200)).toBe(false);
  });

  it("_settlePeer() returns false without a peer, so a normal cold start is unaffected", async () => {
    const m = new WhisperServerManager();
    m.port = 9;
    expect(await m._settlePeer(1200, 300)).toBe(false);
  });

  it("_settlePeer() adopts a peer that starts answering while it waits (the two-agent race)", async () => {
    const m = new WhisperServerManager();
    // The premise of the race: the peer's socket is ALREADY open (TCP accepts) while its model is still
    // loading, so TCP says "someone is here" but HTTP answers nothing yet. That is exactly what a second
    // instance sees when it boots at the same moment.
    const half = net.createServer((c) => c.on("data", () => {})); // accepts, never answers
    const port = await listen(half);
    m.port = port;
    const later = http.createServer((_q, res) => res.end("ok"));
    // W54: never hand an async function to setTimeout — a rejection there is unhandled. The timer body stays
    // synchronous and the async work is tracked by this promise, which the test awaits implicitly via the race.
    const _swap = new Promise((resolve) => {
      setTimeout(() => {
        half.close(() => {
          later.listen(port, "127.0.0.1", resolve);
        });
      }, 600);
    });
    void _swap;
    closers.push((r) => later.close(r));
    expect(await m._settlePeer(8000, 300)).toBe(true);
  });
});
