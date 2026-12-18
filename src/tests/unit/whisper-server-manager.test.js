/**
 * [2026-10-25] WhisperServerManager hermetic tests (port of window PR #114/#115)
 * Guards the port's core promises WITHOUT spawning real whisper binaries:
 *  1. low-RAM gate skips server mode (CLI fallback contract)
 *  2. health-check reuse: an existing listener = ready, no spawn, no ownership
 *  3. missing binary → ensureReady false (CLI fallback contract)
 *  4. transcribe: happy path against a stub /inference HTTP endpoint
 *  5. transcribe: server down → null (caller falls back to CLI)
 *  6. module surface: singleton + class export
 * Uses an isolated port (env set BEFORE require) so a real warm server on
 * the machine (8931) never interferes.
 */
const assert = require("assert");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");

process.env.YOY_WHISPER_SERVER_PORT = "18431";
const TEST_PORT = 18431;

const ROOT = path.resolve(__dirname, "../../..");
const { WhisperServerManager, whisperServerManager } = require(
  path.join(ROOT, "src/runtime/whisper-server-manager.js"),
);

// temp wav the transcribe path can read
const tmpWav = path.join(os.tmpdir(), `wsm-test-${Date.now()}.wav`);
fs.writeFileSync(tmpWav, Buffer.from("RIFF-fake"));

describe("whisper-server-manager (STT warm server, port of window PR #114)", () => {
  it("exports singleton + class, port from env", () => {
    assert.ok(whisperServerManager instanceof WhisperServerManager);
    assert.strictEqual(whisperServerManager.port, TEST_PORT);
  });

  it("low-RAM machines skip server mode entirely (CLI fallback contract)", async () => {
    const m = new WhisperServerManager();
    const real = os.totalmem;
    Object.defineProperty(os, "totalmem", { value: () => 4 * 1024 * 1024 * 1024 });
    try {
      assert.strictEqual(await m.ensureReady({ whisperBin: "x", whisperDir: "x", modelPath: "x", threads: 4 }), false);
    } finally {
      Object.defineProperty(os, "totalmem", { value: real });
    }
  });

  it("health-check reuse: existing listener on the port = ready (no spawn, no ownership)", async () => {
    const stub = net.createServer(() => {});
    await new Promise((r) => stub.listen(TEST_PORT, "127.0.0.1", r));
    // Hermetic RAM: ensureReady() gates on os.totalmem(), and CI runners report less than a
    // nominal 16GB. Stub it so this test asserts the REUSE contract, not the runner's RAM.
    const realTotal = os.totalmem;
    Object.defineProperty(os, "totalmem", { value: () => 32 * 1024 * 1024 * 1024, configurable: true });
    try {
      const m = new WhisperServerManager();
      assert.strictEqual(await m.ensureReady({ whisperBin: "x", whisperDir: "x", modelPath: "x", threads: 4 }), true);
      // [MISSION-B 2026-11-13] ownership now lives on the lifecycle handle:
      // an external (reused) server is NEVER ours to kill.
      const h = m._lifecycle.handle;
      assert.ok(h && h.external === true, "client must not own the shared server");
      assert.strictEqual(m._lifecycle.state, "ready");
    } finally {
      Object.defineProperty(os, "totalmem", { value: realTotal, configurable: true });
      await new Promise((r) => stub.close(r));
    }
  });

  it("missing binary → ensureReady false (CLI fallback contract)", async () => {
    const m = new WhisperServerManager();
    assert.strictEqual(
      await m.ensureReady({
        whisperBin: "x",
        whisperDir: path.join(os.tmpdir(), "definitely-missing-wsm"),
        modelPath: "x",
        threads: 4,
      }),
      false,
    );
  });

  it("transcribe happy path via stub /inference endpoint", async () => {
    const stub = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/inference") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ text: " hello warm server " }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise((r) => stub.listen(TEST_PORT, "127.0.0.1", r));
    try {
      const m = new WhisperServerManager();
      const t = await m.transcribe({ wavPath: tmpWav, lang: "yue", prompt: "p" });
      assert.strictEqual(t, " hello warm server ");
    } finally {
      await new Promise((r) => stub.close(r));
    }
  });

  it("transcribe returns null when server is down (caller falls back to CLI)", async () => {
    const m = new WhisperServerManager();
    try {
      assert.strictEqual(await m.transcribe({ wavPath: tmpWav, lang: "auto" }), null);
    } finally {
      // rmSync({force:true}) is throw-free on a missing path, so the nested
      // try+empty-catch that swallowed every cleanup error is no longer needed.
      fs.rmSync(tmpWav, { force: true });
    }
  });
});
