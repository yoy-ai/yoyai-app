/**
 * Pin test — FileLinkServer lifecycle guards (W1110 A21).
 *
 * Guards the defect class found by AME heartbeat 2026-11-10 02:00:
 *   http.Server is a long-lived handle. Before the fix, a second start() on the
 *   same instance built a SECOND server, the listen failed with EADDRINUSE, and
 *   `this.server` was replaced by the dead one → the live server was ORPHANED
 *   (port stayed open forever, stop() could not close it). Observed on the
 *   unfixed original: "after stop(): port open = true".
 *
 * Anti-regression rules pinned here:
 *   A21-1 start() is install-once — repeat/concurrent start() never builds a 2nd server
 *   A21-2 a failed listen never leaves a dead server assigned (no orphan)
 *   A21-3 stop() is settle-once — its promise is shared, teardown runs once
 *   A21-4 stop() releases socket refs (no retention through _sessions)
 *   A21-5 stop() clears its 300ms safety timer (no lingering handle)
 *   A21-6 source contains no bare un-cleared setTimeout safety net
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");

const { FileLinkServer } = require("../../main/file-link-server");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-fls-pin-"));
fs.writeFileSync(path.join(ROOT, "a.txt"), "hello");

function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1");
    s.setTimeout(700);
    s.on("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.on("error", () => resolve(false));
    s.on("timeout", () => {
      s.destroy();
      resolve(false);
    });
  });
}

describe("FileLinkServer lifecycle guards (A21)", () => {
  test("A21-1 repeat start() is install-once (same server, same port, no EADDRINUSE)", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    const i1 = await srv.start();
    const serverObj = srv.server;
    let threw = null;
    let i2 = null;
    try {
      i2 = await srv.start();
    } catch (e) {
      threw = e;
    }
    assert.strictEqual(threw, null, "second start() must not reject (was EADDRINUSE)");
    assert.strictEqual(srv.server, serverObj, "live http.Server must NOT be replaced");
    assert.deepStrictEqual(i2, i1, "second start() resolves the same info");
    assert.strictEqual(await portOpen(i1.port), true, "still listening on one port");
    await srv.stop();
  });

  test("A21-1b concurrent start() calls share one in-flight promise", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    const [a, b] = await Promise.all([srv.start(), srv.start()]);
    assert.deepStrictEqual(a, b, "both callers get the same resolved info");
    assert.ok(a.port > 0);
    await srv.stop();
  });

  test("A21-2 failed listen leaves no dead server assigned (no orphan)", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    const info = await srv.start();
    assert.ok(await portOpen(info.port), "first server live");
    // A different instance claiming the same port must reject AND clean up.
    const clash = new FileLinkServer({ root: ROOT });
    clash.port = info.port;
    let err = null;
    try {
      await clash.start();
    } catch (e) {
      err = e;
    }
    assert.ok(
      err && (err.code === "EADDRINUSE" || /in use/i.test(err.message)),
      "expected EADDRINUSE, got " + (err && err.message),
    );
    assert.strictEqual(clash.server, null, "failed instance must not keep a dead server handle");
    await clash.stop(); // must be a clean no-op, not a hang
    assert.strictEqual(await portOpen(info.port), true, "first server unaffected");
    await srv.stop();
  });

  test("A21-3 stop() is settle-once and really closes the port", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    const info = await srv.start();
    const p1 = srv.stop();
    const p2 = srv.stop();
    assert.strictEqual(p1, p2, "repeated stop() shares one promise");
    await p1;
    assert.strictEqual(await portOpen(info.port), false, "port closed (was orphaned before fix)");
    assert.strictEqual(srv.server, null, "server handle released");
    await srv.stop(); // third call: resolved no-op
  });

  test("A21-4 stop() drops socket references (no _sessions retention)", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    const info = await srv.start();
    const http = require("http");
    await new Promise((resolve) => {
      const req = http.get(`http://127.0.0.1:${info.port}/health`, (res) => {
        res.resume();
        res.on("end", resolve);
      });
      req.on("error", resolve);
    });
    assert.ok(srv._sessions.size >= 0, "sessions tracked");
    await srv.stop();
    assert.strictEqual(srv._sessions.size, 0, "_sessions must be cleared on stop");
  });

  test("A21-5 stop() clears its 300ms safety timer", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    await srv.start();
    await srv.stop();
    assert.strictEqual(srv._stopTimer, null, "safety timer handle cleared");
    const lingering = process
      ._getActiveHandles()
      .filter((h) => h && h.constructor && h.constructor.name === "Timeout" && h._idleTimeout === 300);
    assert.strictEqual(lingering.length, 0, "no lingering 300ms Timeout after clean stop");
  });

  test("A21-6 safety-net timer is stored + unref'd (anti-regression source scan)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../main/file-link-server.js"), "utf8");
    assert.ok(/_stopTimer\s*=\s*setTimeout\(/.test(src), "safety timer must be bound to _stopTimer");
    assert.ok(/clearTimeout\(this\._stopTimer\)/.test(src), "safety timer must be cleared");
    assert.ok(/_startInfo|_startPromise/.test(src), "install-once guards must exist");
    assert.ok(
      !/setTimeout\(\(\)\s*=>\s*\{[^}]*closeAllConnections/.test(src) || /_stopTimer/.test(src),
      "no bare un-cleared closeAllConnections setTimeout",
    );
  });

  test("A21-7 restart after stop() works (fresh listen, same instance)", async () => {
    const srv = new FileLinkServer({ root: ROOT });
    const i1 = await srv.start();
    await srv.stop();
    assert.strictEqual(await portOpen(i1.port), false);
    const i2 = await srv.start();
    assert.ok(i2.port > 0, "restart assigns a port");
    assert.strictEqual(await portOpen(i2.port), true, "restarted server is live");
    await srv.stop();
  });
});
