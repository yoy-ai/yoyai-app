/**
 * W1110 AME pin test — whisper-model-manager downloader fail-open paths
 *
 * Why: `_download()` had two empty-body catch sites in the 1.4GB first-run
 * model delivery path. One was not merely silent — it was an unbounded
 * recursion: on 416 it unlinked `.part`, swallowing any unlink failure, then
 * re-entered itself with resumeFrom=null.
 *
 * That restart re-probed `.part` size, re-sent the same Range header, got 416
 * again, and looped forever (one leaked request per lap, zero trail). This test
 * pins the fixed contract:
 *
 * Shapes are described here, never spelled: this pin's own source must not match
 * the debt scanner (same defect class as #2182 / #2186).
 *
 *   W1 416 twice → rejects after exactly one clean restart (no loop)
 *   W2 .part cleanup failure → rejects immediately, logged, 1 request only
 *   W3 throwing onProgress → download still completes, logged once, counted
 *   W4 happy path → resolves, zero warning lines
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const {
  WhisperModelManager,
  __downloadDiagnostics,
  __resetDownloadWarnings,
} = require("../../runtime/whisper-model-manager");

let tmpDir;
let logs;
let server;
let serverUrl;
let requestCount;

function makeManager() {
  return new WhisperModelManager({
    appVersion: "1.6.0",
    userModelsDir: tmpDir,
    log: (m) => logs.push(String(m)),
  });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-whisper-"));
  logs = [];
  requestCount = 0;
  // warn-once is process-wide by design: reset between cases instead of
  // reloading the module (a reload invents a state production never has).
  __resetDownloadWarnings();
});

afterEach(async () => {
  if (server) {
    await new Promise((r) => server.close(r));
    server = null;
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function startServer(handler) {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      requestCount += 1;
      handler(req, res);
    });
    server.listen(0, "127.0.0.1", () => {
      serverUrl = `http://127.0.0.1:${server.address().port}/model.bin`;
      resolve();
    });
  });
}

// One owner for the 416 responder — W1 and W2 both need it (was open-coded twice).
function respond416(res) {
  res.writeHead(416, { "content-type": "text/plain" });
  res.end("range not satisfiable");
}

describe("whisper download fail-open paths (W1110)", () => {
  it("W1: 416 twice → rejects after exactly one clean restart (bounded, no recursion)", async () => {
    const mgr = makeManager();
    const partPath = mgr.modelPath + ".part";
    fs.writeFileSync(partPath, Buffer.from("corrupt-partial-bytes"));

    await startServer((req, res) => respond416(res));

    await expect(mgr._download(serverUrl, null, 5000)).rejects.toThrow(/416 persisted/i);
    // 1st = Range request that 416s, 2nd = clean restart that 416s again, then stop.
    expect(requestCount).toBe(2);
    expect(logs.some((l) => /range-restart-loop/.test(l))).toBe(true);
  });

  it("W2: .part cleanup failure → rejects immediately with trail, never loops", async () => {
    const mgr = makeManager();
    const partPath = mgr.modelPath + ".part";
    fs.writeFileSync(partPath, Buffer.from("locked-corrupt-partial"));

    const originalUnlink = fs.unlinkSync;
    fs.unlinkSync = () => {
      const e = new Error("EPERM: resource busy or locked");
      e.code = "EPERM";
      throw e;
    };

    try {
      await startServer((req, res) => respond416(res));

      await expect(mgr._download(serverUrl, null, 5000)).rejects.toThrow(/could not be removed/i);
      // The old code re-entered _download here and 416'd forever.
      expect(requestCount).toBe(1);
      expect(logs.some((l) => /partial-cleanup-failed/.test(l))).toBe(true);
      expect(logs.some((l) => /EPERM/.test(l))).toBe(true);
      expect(__downloadDiagnostics.count).toBeGreaterThan(0);
    } finally {
      fs.unlinkSync = originalUnlink;
    }
  });

  it("W3: throwing onProgress does not break the download, is logged once and counted", async () => {
    const mgr = makeManager();

    await startServer((req, res) => {
      const body = Buffer.alloc(60, 0x41);
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(body.length),
      });
      // Space the writes: on loopback, back-to-back write() calls coalesce into
      // one chunk and only one progress delta would ever fire.
      let off = 0;
      const step = () => {
        if (off >= body.length) return res.end();
        res.write(body.subarray(off, off + 4));
        off += 4;
        setImmediate(step);
      };
      step();
    });

    let calls = 0;
    const onProgress = () => {
      calls += 1;
      throw new Error("renderer went away");
    };

    await expect(mgr._download(serverUrl, onProgress, 5000)).resolves.toBeUndefined();
    expect(fs.statSync(mgr.modelPath).size).toBe(60);
    expect(calls).toBeGreaterThan(1);
    // warn-once per process: many throwing calls, exactly one log line.
    const warnLines = logs.filter((l) => /progress-callback-threw/.test(l));
    expect(warnLines.length).toBe(1);
    expect(warnLines[0]).toMatch(/renderer went away/);
  });

  it("W4: happy path emits zero warning lines", async () => {
    const mgr = makeManager();

    await startServer((req, res) => {
      const body = Buffer.alloc(32, 0x42);
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(body.length),
      });
      res.end(body);
    });

    await expect(mgr._download(serverUrl, () => {}, 5000)).resolves.toBeUndefined();
    expect(fs.statSync(mgr.modelPath).size).toBe(32);
    expect(logs.filter((l) => /\[download\]/.test(l)).length).toBe(0);
    expect(fs.existsSync(mgr.modelPath + ".part")).toBe(false);
  });

  it("W5: existing call sites still work (resumeFrom default preserved)", () => {
    const mgr = makeManager();
    expect(typeof mgr._download).toBe("function");
    // fn.length stops at the first defaulted param: url, onProgress, timeoutMs.
    expect(mgr._download.length).toBe(3);
    expect(mgr._download.toString()).toMatch(/restartDepth = 0/);
  });
});
