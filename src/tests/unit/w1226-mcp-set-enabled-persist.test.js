/**
 * W1226 — MCP persisted on/off (Extensions toggle).
 *
 * 2026-12-19 audit: the Extensions switch called mcp-toggle-server (start/stop
 * only — its handler compared against a status the real manager never emits)
 * and nothing ever wrote config.enabled. So a connected server could not be
 * switched off, and a "Paused" state could never survive a restart (boot reads
 * config.enabled !== false → auto-start).
 *
 * setServerEnabled() is the single writer for the persisted flag:
 *   enabled=false → config.enabled=false + stopServer
 *   enabled=true  → config.enabled=true  + startServer
 * These tests pin that behaviour on the real MCPManager class.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { MCPManager } = require("../../mcp/mcp-manager.js");

function harness({ enabled = true, status = "connected" } = {}) {
  const mgr = new MCPManager({ projectRoot: "/tmp" });
  let configs = { srv: { command: "node", args: ["x.js"], enabled, autoStart: true } };
  const calls = [];
  mgr._loadServerConfigs = () => JSON.parse(JSON.stringify(configs));
  mgr._saveServerConfigs = (c) => {
    configs = c;
    calls.push("save");
  };
  mgr.servers.set("srv", {
    id: "srv",
    config: { command: "node", args: ["x.js"], enabled },
    status,
    tools: [],
    process: null,
    error: null,
  });
  mgr.stopServer = async (id) => {
    calls.push("stop:" + id);
    mgr.servers.get(id).status = "stopped";
  };
  mgr.startServer = async (id) => {
    calls.push("start:" + id);
    const s = mgr.servers.get(id);
    s.status = "connected";
    s.error = null;
  };
  return { mgr, calls, configs: () => configs };
}

describe("MCPManager.setServerEnabled — persisted on/off", () => {
  it("disable: writes enabled=false to config and stops the server", async () => {
    const h = harness();
    const st = await h.mgr.setServerEnabled("srv", false);
    expect(h.configs().srv.enabled).toBe(false);
    expect(h.calls).toContain("stop:srv");
    expect(st.status).toBe("stopped");
    expect(h.mgr.servers.get("srv").config.enabled).toBe(false);
  });

  it("enable: writes enabled=true to config and starts the server", async () => {
    const h = harness({ enabled: false, status: "stopped" });
    const st = await h.mgr.setServerEnabled("srv", true);
    expect(h.configs().srv.enabled).toBe(true);
    expect(h.calls).toContain("start:srv");
    expect(st.status).toBe("connected");
  });

  it("unknown server throws (no silent no-op)", async () => {
    const h = harness();
    await expect(h.mgr.setServerEnabled("nope", true)).rejects.toThrow(/not found/);
  });
});
