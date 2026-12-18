/**
 * Pins: cloudflare-tunnel startup guard timers
 *
 * audit-interval-leaks flagged webhooks/cloudflare-tunnel.js L253 as a
 * [discarded-handle] (named-tunnel 60s guard). The quick-tunnel 30s guard
 * (L203 pre-fix) had the identical shape. Both fixes promise:
 *   1. handle bound + cleared on EVERY settle path (url / error / exit)
 *   2. unref'd so a settled promise can never hold the event loop
 *   3. no late ghost tick: after success, advancing the clock must NOT
 *      stop()/kill() a running tunnel; after exit, must NOT re-kill
 *   4. timeout path still works: no output -> reject + stop()
 *
 * These tests pin all four contracts with vitest fake timers driving the
 * REAL armed timers (no stubbed setTimeout).
 */

const path = require("path");

describe("cloudflare-tunnel startup guard timers", () => {
  let spawnMock;
  let CloudflareTunnel;

  const makeFakeProc = () => ({
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    on: vi.fn(),
    kill: vi.fn(),
  });

  const loadFresh = async () => {
    const target = path.resolve(__dirname, "../../webhooks/cloudflare-tunnel.js");
    delete require.cache[require.resolve(target)];
    const { spawn } = require("child_process");
    spawnMock.mockImplementation(() => makeFakeProc());
    // Module exports { CloudflareTunnel } — destructure to the class itself.
    return require(target).CloudflareTunnel;
  };

  const captureHandlers = (proc) => {
    const h = {};
    proc.on.mock.calls.forEach(([evt, cb]) => (h[evt] = cb));
    proc.stderr.on.mock.calls.forEach(([evt, cb]) => (h[`stderr:${evt}`] = cb));
    proc.stdout.on.mock.calls.forEach(([evt, cb]) => (h[`stdout:${evt}`] = cb));
    return h;
  };

  beforeAll(async () => {
    vi.useFakeTimers();
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  beforeEach(async () => {
    vi.clearAllTimers();
    const cp = require("child_process");
    spawnMock = vi.spyOn(cp, "spawn");
    CloudflareTunnel = await loadFresh();
  });

  afterEach(() => {
    spawnMock.mockRestore();
  });

  it("quick tunnel: URL settle clears the guard — late tick cannot kill a running tunnel", async () => {
    const t = new CloudflareTunnel({ port: 3847 });
    t.binaryPath = "/fake/cloudflared";
    const p = t.startQuickTunnel();

    const proc = spawnMock.mock.results[0].value;
    const h = captureHandlers(proc);

    // Success arrives at t=2s
    vi.advanceTimersByTime(2000);
    h["stderr:data"](Buffer.from("https://abc-def-ghi.trycloudflare.com"));
    await expect(p).resolves.toBe("https://abc-def-ghi.trycloudflare.com");
    expect(t.running).toBe(true);

    // Guard timer window fully elapses — a discarded handle would have
    // called stop() -> kill() here, taking down the RUNNING tunnel.
    vi.advanceTimersByTime(31000);
    expect(proc.kill).not.toHaveBeenCalled();
    expect(t.running).toBe(true);
    expect(t.publicUrl).toBe("https://abc-def-ghi.trycloudflare.com");
  });

  it("quick tunnel: early exit clears the guard — no ghost re-kill, no late reject", async () => {
    const t = new CloudflareTunnel({ port: 3847 });
    t.binaryPath = "/fake/cloudflared";
    const p = t.startQuickTunnel();
    const proc = spawnMock.mock.results[0].value;
    const h = captureHandlers(proc);

    vi.advanceTimersByTime(1000);
    h.exit(1);
    await expect(p).rejects.toThrow("cloudflared exited with code 1");
    expect(proc.kill).not.toHaveBeenCalled();

    // Discarded handle would fire at t=30s: stop() -> kill() on the dead proc.
    vi.advanceTimersByTime(31000);
    expect(proc.kill).not.toHaveBeenCalled();
  });

  it("quick tunnel: timeout path still guards — reject + stop when no URL ever appears", async () => {
    const t = new CloudflareTunnel({ port: 3847 });
    t.binaryPath = "/fake/cloudflared";
    const p = t.startQuickTunnel();
    const proc = spawnMock.mock.results[0].value;

    vi.advanceTimersByTime(30000);
    await expect(p).rejects.toThrow("Tunnel startup timed out (30s)");
    expect(proc.kill).toHaveBeenCalledTimes(1); // stop() did its job exactly once
  });

  it("named tunnel: registration settle clears the guard; timeout path still works", async () => {
    const t = new CloudflareTunnel({ port: 3847 });
    t.binaryPath = "/fake/cloudflared";
    const p = t.startNamedTunnel("webhook");

    const proc = spawnMock.mock.results[0].value;
    const h = captureHandlers(proc);

    // Registered at t=3s
    vi.advanceTimersByTime(3000);
    h["stderr:data"](Buffer.from("... Connection ... registered ..."));
    await expect(p).resolves.toBe("https://webhook.yoyai.io");

    // Guard window elapses — must NOT kill the running named tunnel
    vi.advanceTimersByTime(61000);
    expect(proc.kill).not.toHaveBeenCalled();
    expect(t.running).toBe(true);

    // Timeout contract on a second instance
    const t2 = new CloudflareTunnel({ port: 3847 });
    t2.binaryPath = "/fake/cloudflared";
    const p2 = t2.startNamedTunnel("webhook");
    const proc2 = spawnMock.mock.results[1].value;
    vi.advanceTimersByTime(60000);
    await expect(p2).rejects.toThrow("Named tunnel timeout (60s)");
    expect(proc2.kill).toHaveBeenCalledTimes(1);
  });

  it("error settle clears the guard — no late timeout reject after spawn error", async () => {
    const t = new CloudflareTunnel({ port: 3847 });
    t.binaryPath = "/fake/cloudflared";
    const p = t.startQuickTunnel();
    const proc = spawnMock.mock.results[0].value;
    const h = captureHandlers(proc);

    vi.advanceTimersByTime(500);
    h.error(new Error("spawn ENOENT"));
    await expect(p).rejects.toThrow("spawn ENOENT");

    vi.advanceTimersByTime(31000);
    // No second rejection attempt (unhandled), no kill
    expect(proc.kill).not.toHaveBeenCalled();
  });
});
