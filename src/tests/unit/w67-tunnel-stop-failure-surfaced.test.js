// w67-tunnel-stop-failure-surfaced.test.js — a stopped tunnel that did NOT stop must not read as "stopped".
//
// WHY (2026-11-25, W67-stopTunnel-guard): the pair had no failure path at all.
//   MAIN  : `ipcMain.handle("tunnel-stop")` called `cfTunnel.stop()` and returned `{success:true}`
//           unconditionally. `CloudflareTunnel.stop()` runs `this.process.kill()`, which returns
//           false when the signal was NOT delivered (process alive but unkillable) — and that
//           return value was discarded. So main could never report "still running".
//   RENDER : `stopTunnel()` in channel-functions.js awaited `window.YOY.tunnelStop()` and never
//           read `res.success` (the sibling startTunnel DOES read it), so it always wrote
//           "⏹️ Not running" + a green "Tunnel stopped" toast.
//
// Both ends are pinned here: the real handler with a fake tunnel whose stop() returns
// {ok:false}, and the real stopTunnel() body driven against a fake YOY bridge.
//
// RED on parent 615755ad3: handler answered {success:true} and the panel said "⏹️ Not running".

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { JSDOM } from "jsdom";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const HANDLERS = path.join(ROOT, "src/ipc/channel-handlers.js");
const TUNNEL_MOD = path.join(ROOT, "src/webhooks/cloudflare-tunnel.js");
const RENDERER = path.join(ROOT, "src/renderer/js/channel-functions.js");

const requireCjs = Module.createRequire(import.meta.url);

// ── real handler, fake tunnel module ────────────────────────────────────────────
// The handler `require`s the tunnel module lazily INSIDE tunnel-start, so the fake
// must stay installed for the whole test body (not just the register() call) or the
// real CloudflareTunnel would try to download cloudflared and hang the run.
function installFakeTunnel(fakeTunnel) {
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    try {
      const resolved = Module._resolveFilename(request, parent, isMain);
      if (resolved === TUNNEL_MOD) return { CloudflareTunnel: fakeTunnel };
    } catch {
      /* resolution failure -> fall through to the real loader */
    }
    return origLoad.apply(this, arguments);
  };
  for (const k of Object.keys(requireCjs.cache)) {
    if (k.includes(`webhooks${path.sep}cloudflare-tunnel`) || k.includes(`ipc${path.sep}channel-handlers`)) {
      delete requireCjs.cache[k];
    }
  }
  return {
    module: requireCjs(HANDLERS),
    restore() {
      Module._load = origLoad;
    },
  };
}

function makeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle: (name, fn) => handlers.set(name, fn),
    on: () => {},
    removeHandler: () => {},
  };
}

// ── real renderer function body ────────────────────────────────────────────────
function extractFn(src, name) {
  const start = src.indexOf(`async function ${name}(`);
  expect(start, `${name} must exist in channel-functions.js`).toBeGreaterThan(-1);
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error(`unbalanced braces around ${name}`);
}

function mountTunnelPanel() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div id="tunnel-status-text">• Running</div>
    <div id="tunnel-url">https://fake-tunnel.trycloudflare.com</div>
    <button id="tunnel-start-btn" style="display:none">• Start Tunnel (Free)</button>
    <button id="tunnel-stop-btn" style="display:block">Stop</button>
  </body></html>`);
  return dom;
}

function buildStopTunnel(dom, tunnelStopImpl) {
  const toasts = [];
  const showToast = (msg, type) => toasts.push({ msg: String(msg), type });
  const window = { YOY: { tunnelStop: tunnelStopImpl } };
  const fnSrc = extractFn(fs.readFileSync(RENDERER, "utf8"), "stopTunnel");
  const factory = new Function("document", "window", "showToast", `${fnSrc}\nreturn stopTunnel;`);
  return { stopTunnel: factory(dom.window.document, window, showToast), toasts };
}

describe("W67 tunnel-stop: a failed stop is reported, not painted as success", () => {
  it("MAIN — tunnel-stop returns {success:false} when the tunnel refuses to die", async () => {
    class FakeTunnel {
      constructor() {
        this.running = false;
        this.publicUrl = null;
      }
      async startQuickTunnel() {
        this.running = true;
        this.publicUrl = "https://fake-tunnel.trycloudflare.com";
        return this.publicUrl;
      }
      async startNamedTunnel() {
        return this.startQuickTunnel();
      }
      // kill() signal not delivered -> non-throwing failure signal
      stop() {
        return { ok: false, reason: "kill signal not delivered" };
      }
      getStatus() {
        return { running: this.running, publicUrl: this.publicUrl };
      }
    }

    const ipc = makeIpc();
    const inst = installFakeTunnel(FakeTunnel);
    try {
      inst.module.register(ipc, {
        loadConfig: () => ({ ports: { webhook: 3847 } }),
        HQ_CONFIG: { ports: { webhook: 3847 } },
        checkSecurity: () => true,
      });

      const start = await ipc.handlers.get("tunnel-start")({}, { mode: "quick" });
      expect(start.success).toBe(true);

      const res = await ipc.handlers.get("tunnel-stop")({});
      expect(res.success).toBe(false);
      expect(String(res.error)).toMatch(/stop|running|signal/i);

      // and the tunnel is NOT declared dead: status must still say running
      const status = await ipc.handlers.get("tunnel-status")({});
      expect(status.running).toBe(true);
    } finally {
      inst.restore();
    }
  });

  it("MAIN — a tunnel that does stop still answers success", async () => {
    class OkTunnel {
      constructor() {
        this.running = false;
      }
      async startQuickTunnel() {
        this.running = true;
        return "https://ok.trycloudflare.com";
      }
      async startNamedTunnel() {
        return this.startQuickTunnel();
      }
      stop() {
        this.running = false;
        return { ok: true };
      }
      getStatus() {
        return { running: this.running };
      }
    }
    const ipc = makeIpc();
    const inst = installFakeTunnel(OkTunnel);
    try {
      inst.module.register(ipc, { loadConfig: () => ({}), HQ_CONFIG: {}, checkSecurity: () => true });

      await ipc.handlers.get("tunnel-start")({}, { mode: "quick" });
      const res = await ipc.handlers.get("tunnel-stop")({});
      expect(res.success).toBe(true);
      expect((await ipc.handlers.get("tunnel-status")({})).running).toBe(false);
    } finally {
      inst.restore();
    }
  });

  it("RENDERER — {success:false} keeps the panel at Running and shows an error toast", async () => {
    const dom = mountTunnelPanel();
    const { stopTunnel, toasts } = buildStopTunnel(dom, async () => ({
      success: false,
      error: "kill signal not delivered",
    }));

    await stopTunnel();

    const doc = dom.window.document;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].type).toBe("error");
    expect(toasts[0].msg).toMatch(/❌/);
    expect(toasts[0].msg).toMatch(/kill signal not delivered/);

    expect(doc.getElementById("tunnel-status-text").textContent).toBe("• Running");
    expect(doc.getElementById("tunnel-stop-btn").style.display).toBe("block");
    expect(doc.getElementById("tunnel-url").textContent).toBe("https://fake-tunnel.trycloudflare.com");
  });

  it("RENDERER — {success:true} still clears the panel", async () => {
    const dom = mountTunnelPanel();
    const { stopTunnel, toasts } = buildStopTunnel(dom, async () => ({ success: true }));
    await stopTunnel();

    const doc = dom.window.document;
    expect(doc.getElementById("tunnel-status-text").textContent).toBe("⏹️ Not running");
    expect(doc.getElementById("tunnel-url").textContent).toBe("");
    expect(doc.getElementById("tunnel-stop-btn").style.display).toBe("none");
    expect(toasts[0].type).toBe("success");
  });
});
