"use strict";
/**
 * [W-BRIDGE-XPROC 2026-12-19] Regression: a SECOND YOY process must see the truth.
 *
 * WHY (measured live 19 Dec): the sidecar listens on 127.0.0.1:8771 and only ONE process can
 * own that port. Every other YOY process (watchdog, second window, CLI) got
 *   ensureSidecar() -> { ok:false, reason:"bind-failed", detail:"EADDRINUSE 8771" }
 *   status()        -> { sidecarRunning:false, extensionConnected:false }
 * while the extension WAS connected to the owning process. So a remote user on Telegram would be
 * told "extension-not-connected" and give up — a lie about a working link.
 *
 * WHAT THIS PROVES: with two real processes on a private port —
 *   (a) the child's ensureSidecar() returns externalOwner:true (not bind-failed);
 *   (b) the child's status() reports sidecarRunning:true (proxied snapshot, not false);
 *   (c) a bridgeCall() from the child is RELAYED to the owner (it comes back as a real answer
 *       from the owner — extension-not-connected here, because no extension dials this port);
 *   (d) the control route is token-gated (a request without the token is 403).
 *
 * HERMETIC: random private port via YOY_BRIDGE_PORT, so it never collides with the live sidecar
 * that owns 8771 on a user machine.
 *
 * NOTE ON ASYNC: the child MUST be spawned with async execFile (never execFileSync) — a sync
 * spawn blocks THIS process's event loop, so our own HTTP control route cannot answer the child
 * and the test deadlocks into proxy-timeout. (Paid for that once; pinned here.)
 */
process.env.YOY_BRIDGE_PORT = String(18000 + Math.floor(Math.random() * 2000));

const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const { execFile } = require("child_process");
const sidecar = require(path.resolve(__dirname, "../../tools/bridge-sidecar.js"));

const SIDECAR_PATH = path.resolve(__dirname, "../../tools/bridge-sidecar.js");
const PORT = Number(process.env.YOY_BRIDGE_PORT);

function runChild() {
  // a real second process: it must find the port owned and proxy instead of failing
  const script = `
    const s = require(${JSON.stringify(SIDECAR_PATH)});
    (async () => {
      const ensure = await s.ensureSidecar();
      await new Promise((r) => setTimeout(r, 900));
      const st = s.status();
      const call = await s.bridgeCall({ action: "query", selector: "h1" }, { timeoutMs: 1500 });
      console.log(JSON.stringify({ ensure, status: { running: st.sidecarRunning, externalOwner: st.externalOwner, proxiedTo: st.proxiedTo }, call: { ok: call.ok, reason: call.reason || null } }));
      process.exit(0);
    })();
  `;
  const tmp = path.join(os.tmpdir(), `yoy-bridge-xproc-${process.pid}-${Date.now()}.js`);
  fs.writeFileSync(tmp, script, "utf8");
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [tmp],
      { env: { ...process.env, YOY_BRIDGE_PORT: String(PORT) }, timeout: 25000 },
      (err, stdout) => {
        try {
          fs.unlinkSync(tmp);
        } catch (_) {}
        if (err) return reject(err);
        const line = String(stdout)
          .trim()
          .split("\n")
          .filter((l) => l.startsWith("{"))
          .pop();
        if (!line) return reject(new Error("child printed no JSON: " + String(stdout).slice(0, 200)));
        resolve(JSON.parse(line));
      },
    );
  });
}

function runChildStatusOnly() {
  // [2026-12-19] a process that NEVER calls ensureSidecar() — the common case: the watchdog owns
  // 8771 and the runtime process just asks for status. Before the fix this reported
  // extensionConnected:false (a lie). Now it must report unknown, then learn the truth lazily.
  const script = `
    const s = require(${JSON.stringify(SIDECAR_PATH)});
    (async () => {
      const first = s.status();
      await new Promise((r) => setTimeout(r, 900));
      const second = s.status();
      console.log(JSON.stringify({
        first: { extensionConnected: first.extensionConnected, ownershipKnown: first.ownershipKnown },
        second: { externalOwner: second.externalOwner, sidecarRunning: second.sidecarRunning, proxiedTo: second.proxiedTo },
      }));
      process.exit(0);
    })();
  `;
  const tmp = path.join(os.tmpdir(), `yoy-bridge-xproc-status-${process.pid}-${Date.now()}.js`);
  fs.writeFileSync(tmp, script, "utf8");
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [tmp],
      { env: { ...process.env, YOY_BRIDGE_PORT: String(PORT) }, timeout: 25000 },
      (err, stdout) => {
        try {
          fs.unlinkSync(tmp);
        } catch (_) {}
        if (err) return reject(err);
        const line = String(stdout)
          .trim()
          .split("\n")
          .filter((l) => l.startsWith("{"))
          .pop();
        if (!line) return reject(new Error("child printed no JSON: " + String(stdout).slice(0, 200)));
        resolve(JSON.parse(line));
      },
    );
  });
}

function httpStatus(pathname) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, path: pathname, method: "GET" }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", () => resolve("ERR"));
    req.end();
  });
}

describe("[W-BRIDGE-XPROC] a second YOY process proxies the bridge instead of lying", () => {
  let child;
  let statusOnly;

  beforeAll(async () => {
    const r = await sidecar.ensureSidecar();
    expect(r.ok).toBe(true);
    child = await runChild();
    statusOnly = await runChildStatusOnly();
  }, 30000);

  test("child ensureSidecar() reports externalOwner, not bind-failed", () => {
    expect(child.ensure.ok).toBe(true);
    expect(child.ensure.externalOwner).toBe(true);
    expect(child.ensure.reason).toBeUndefined();
  });

  test("child status() reports the owning sidecar as running (proxied snapshot)", () => {
    expect(child.status.running).toBe(true);
    expect(child.status.externalOwner).toBe(true);
    expect(child.status.proxiedTo).toBe(`127.0.0.1:${PORT}`);
  });

  test("child bridgeCall() is relayed to the owner (real answer, not a bind failure)", () => {
    expect(child.call.reason).toBe("extension-not-connected"); // owner's honest answer — no extension on this private port
    expect(child.call.reason).not.toBe("bind-failed");
  });

  test("the control route is token-gated (no token → 403)", async () => {
    expect(await httpStatus("/control/status")).toBe(403);
  });

  test("status() before ensureSidecar() reports unknown, NOT extensionConnected:false (no lie)", () => {
    expect(statusOnly.first.extensionConnected).toBeNull();
    expect(statusOnly.first.ownershipKnown).toBe(false);
  });

  test("the lazy probe then adopts the real owner (sidecarRunning true, proxied)", () => {
    expect(statusOnly.second.externalOwner).toBe(true);
    expect(statusOnly.second.sidecarRunning).toBe(true);
    expect(statusOnly.second.proxiedTo).toBe(`127.0.0.1:${PORT}`);
  });
});
