/**
 * Pin test — FileLinkServer diagnostic trail (W1110 A135).
 *
 * Guards the defect class found by AME heartbeat 2026-11-10 15:53:
 *   file-link-server.js had 5 swallowed catch sites, and every one sat on the
 *   "the file never arrives" path. For the user that is indistinguishable from
 *   "the tool never produced a file": Chat Link shows a broken card, the main
 *   log shows a perfectly healthy "listening on <ip>:<port>", and support gets
 *   zero evidence. Worst case: a read error after headers were sent produced a
 *   truncated 200 with no body and no log line at all.
 *
 * Anti-regression rules pinned here:
 *   A135-1 no empty/comment-only catch remains in the file (static)
 *   A135-2 _lanIp() failure is reported and still degrades to 127.0.0.1
 *   A135-3 trail is warn-once per kind — repeats only increment the counter
 *   A135-4 read-stream error (post-header) is reported with path + code
 *   A135-5 response-stream error (client hung up) is reported, never uncaught
 *   A135-6 force-close failure in the stop() safety net is reported
 *   A135-7 healthy serving stays silent (no trail on the happy path)
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Writable, PassThrough } = require("stream");

const flsPath = require.resolve("../../main/file-link-server");
const { FileLinkServer, __resetLinkDiagnostics, _linkFailures } = require(flsPath);

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-fls-a135-"));
fs.writeFileSync(path.join(ROOT, "a.txt"), "hello-a135");

/** Collect console.warn lines while fn runs. */
async function captureWarns(fn) {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => lines.push(a.join(" "));
  try {
    await fn(lines);
  } finally {
    console.warn = orig;
  }
  return lines;
}

/** Minimal ServerResponse stand-in: writable + writeHead + destroy(err). */
function fakeRes() {
  const res = new Writable({
    write(chunk, _enc, cb) {
      res.chunks.push(chunk);
      cb();
    },
  });
  res.chunks = [];
  res.writeHead = (code, headers) => {
    res.statusCode = code;
    res.headers = headers || {};
  };
  return res;
}

function fakeReq(url, method = "GET") {
  return { method, url, headers: { host: "127.0.0.1" } };
}

describe("FileLinkServer diagnostic trail (A135)", () => {
  beforeEach(() => __resetLinkDiagnostics());

  test("A135-1 no empty or comment-only catch remains", () => {
    const src = fs.readFileSync(flsPath, "utf8");
    const bare = [...src.matchAll(/catch\s*\([^)]*\)\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*)?\}/g)].map((m) => m[0]);
    assert.deepStrictEqual(bare, [], "empty catch blocks must not come back: " + bare.join(" | "));
    // The bounded trail must be module-scope (per-instance would spam on restart).
    assert.ok(/const _linkFailures = \{/.test(src), "module-scope counters expected");
    // Pin the OWNER binding, not the duplicate's shape (both directions).
    assert.ok(
      /const _warnOnce = makeWarnOnce\("FileLink"\)/.test(src),
      "emitter must be bound from the shared makeWarnOnce owner",
    );
    assert.ok(!/function _warnOnce\(/.test(src), "local warn-once re-implementation must not come back");
  });

  test("A135-2 _lanIp() failure is reported and still degrades to loopback", async () => {
    const orig = os.networkInterfaces;
    os.networkInterfaces = () => {
      throw Object.assign(new Error("no ifaces"), { code: "EIFACE" });
    };
    let host;
    const warns = await captureWarns(async () => {
      host = new FileLinkServer({ root: ROOT })._lanIp();
    });
    os.networkInterfaces = orig;
    assert.strictEqual(host, "127.0.0.1", "degradation path unchanged");
    assert.strictEqual(_linkFailures.lanIp, 1);
    assert.ok(
      warns.some((l) => /lanIp/.test(l) && /EIFACE/.test(l)),
      "warn must name kind + code: " + warns.join(" | "),
    );
  });

  test("A135-3 trail is warn-once per kind, repeats only counted", async () => {
    const orig = os.networkInterfaces;
    os.networkInterfaces = () => {
      throw new Error("boom");
    };
    const srv = new FileLinkServer({ root: ROOT });
    const warns = await captureWarns(async () => {
      srv._lanIp();
      srv._lanIp();
      srv._lanIp();
    });
    os.networkInterfaces = orig;
    assert.strictEqual(_linkFailures.lanIp, 3, "every failure counted");
    assert.strictEqual(warns.filter((l) => /lanIp/.test(l)).length, 1, "only one warn per process");
  });

  test("A135-4 read-stream error after headers is reported with path + code", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    const orig = fs.createReadStream;
    const broken = () => {
      const s = new PassThrough();
      setImmediate(() => s.destroy(Object.assign(new Error("denied"), { code: "EACCES" })));
      return s;
    };
    fs.createReadStream = broken;
    const res = fakeRes();
    const warns = await captureWarns(async () => {
      srv._handle(fakeReq(`/f/${srv.token}/a.txt`), res);
      await new Promise((r) => setTimeout(r, 40));
    });
    fs.createReadStream = orig;
    assert.strictEqual(_linkFailures.readStream, 1);
    assert.ok(
      warns.some((l) => /readStream/.test(l) && /a\.txt/.test(l) && /EACCES/.test(l)),
      "warn must carry the file and the code: " + warns.join(" | "),
    );
    assert.strictEqual(res.destroyed, true, "response must be torn down, not left hanging");
  });

  test("A135-5 response-stream error (client hung up) is reported, not uncaught", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    const orig = fs.createReadStream;
    let src;
    fs.createReadStream = () => {
      src = new PassThrough();
      setImmediate(() => src.write("partial"));
      return src;
    };
    const res = fakeRes();
    const warns = await captureWarns(async () => {
      srv._handle(fakeReq(`/f/${srv.token}/a.txt`), res);
      await new Promise((r) => setTimeout(r, 20));
      res.destroy(Object.assign(new Error("pipe"), { code: "EPIPE" }));
      await new Promise((r) => setTimeout(r, 20));
    });
    fs.createReadStream = orig;
    assert.strictEqual(_linkFailures.response, 1, "response failure counted");
    assert.ok(
      warns.some((l) => /response/.test(l) && /EPIPE/.test(l)),
      "warn names the code: " + warns.join(" | "),
    );
    assert.strictEqual(src.destroyed, true, "source stream must be released");
  });

  test("A135-6 force-close failure in the stop() safety net is reported", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    // Stub a server whose close() callback never fires (keep-alive hang) and
    // whose force-close throws (Node < 18.2 shape).
    srv.server = {
      close() {
        /* never calls back — forces the safety net */
      },
      closeAllConnections() {
        throw new Error("unsupported");
      },
    };
    const warns = await captureWarns(async () => {
      await srv.stop();
    });
    assert.strictEqual(_linkFailures.forceClose, 1, "force-close failure counted");
    assert.ok(
      warns.some((l) => /forceClose/.test(l)),
      "warn names forceClose: " + warns.join(" | "),
    );
    assert.strictEqual(srv.server, null, "stop() must still settle");
  });

  test("A135-7 healthy serving stays silent", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    const res = fakeRes();
    const warns = await captureWarns(async () => {
      srv._handle(fakeReq(`/f/${srv.token}/a.txt`), res);
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.strictEqual(Buffer.concat(res.chunks).toString(), "hello-a135", "bytes must still arrive");
    assert.deepStrictEqual(warns, [], "happy path must not warn");
    assert.strictEqual(_linkFailures.readStream + _linkFailures.response, 0);
  });
});
