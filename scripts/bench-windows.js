#!/usr/bin/env node
/**
 * [PLATFORM: WINDOWS-ONLY]
 * Windows-native benchmark harness (PowerShell/TCP probes, *.exe targets,
 * win32-format assertions). Not portable as-is — macOS needs its own
 * scripts/bench-mac.js. Audit:
 * GraceRoy/workspace/p28-platform-classification-audit.md
 */
/**
 * p28-u007 â€” Windows-native automation benchmark scoreboard (v2)
 *
 * Measures the REAL latencies the Windows automation lanes pay, so future
 * ticks can prove improvement with numbers (mission: warm a11y < 300ms).
 *
 * Probes (each hard-timeout guarded, never hangs the run):
 *   1. ps-spawn-cold      â€” spawn-per-call PowerShell path (the tax the worker avoids)
 *   2. a11y-worker-cold   â€” first workerExec on a fresh bridge (spawn + bootstrap)
 *   3. a11y-worker-warm   â€” second workerExec on the SAME bridge (the warm path)
 *   3b. a11y-snapshot-realâ€” a REAL UIA tree walk via snapshot() (read-only)
 *   4. cdp-attach-probe   â€” TCP pre-check + HTTP /json/version verify
 *                           (v2: TCP-only lied â€” wslrelay.exe held 9222 open)
 *   5. sensor-scan        â€” full browser->window->tab discovery (read-only)
 *   6. cdp-e2e-evaluate   â€” ws roundtrip Runtime.evaluate document.title
 *                           (only when an HTTP-VERIFIED debug browser is live)
 *   7. e2e-local-page     â€” REAL CDP Input click + type on about:blank (DOM built via evaluate) in a
 *                           bench-owned headless browser (scratch port 9777,
 *                           temp profile, kills only its own child process)
 *
 * SAFETY: probes 1-6 are read-only on every user surface â€” they never launch,
 * focus, click or kill a user browser. Probe 7 launches a PRIVATE headless
 * instance with a throwaway profile and terminates only that child pid.
 *
 * Usage: npm run bench:windows   (or: node scripts/bench-windows.js)
 * Output: JSON scoreboard -> GraceRoy workspace p28 artifacts/bench/ (+ stdout table)
 */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const net = require("net");
const { spawn } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const { CDP_PORT, isCDPPortOpen } = require(path.join(REPO, "src/tools/cdp-launch.js"));
const WindowsA11yBridge = require(path.join(REPO, "src/tools/a11y-bridge-windows.js"));
const { WindowsBrowserSensor } = require(path.join(REPO, "src/tools/browser-sensor-win32.js"));
const registry = require(path.join(REPO, "src/tools/browser-registry.js"));

const ART_DIR = path.join(
  REPO, "..", "GraceRoy", "workspace", "win-review",
  "missions", "p28-windows-sensor-roadmap", "artifacts", "bench"
);

const HARD_TIMEOUT_MS = 15000;
const SCRATCH_PORT = 9777;

function withTimeout(promise, label, ms = HARD_TIMEOUT_MS) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label + " hard-timeout " + ms + "ms")), ms); }),
  ]).finally(() => clearTimeout(t));
}

async function timed(fn) {
  const t0 = process.hrtime.bigint();
  try {
    const detail = await fn();
    const text = typeof detail === "string" ? detail : JSON.stringify(detail) || "ok";
    return { ok: true, ms: Number(process.hrtime.bigint() - t0) / 1e6, detail: text };
  } catch (e) {
    return { ok: false, ms: Number(process.hrtime.bigint() - t0) / 1e6, detail: (e && e.message) || String(e) };
  }
}

/** HTTP GET expecting JSON â€” the only trustworthy CDP liveness check. */
async function httpJson(port, p, timeoutMs = 2000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch("http://127.0.0.1:" + port + p, { signal: ac.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

/** Retry fn until it resolves or timeoutMs elapses (steps of stepMs). */
async function waitFor(fn, timeoutMs, stepMs = 250) {
  const t0 = Date.now();
  for (;;) {
    try { return await fn(); }
    catch (e) { if (Date.now() - t0 > timeoutMs) throw e; await new Promise((r) => setTimeout(r, stepMs)); }
  }
}

/** Is 127.0.0.1:port connectable? (cheap pre-check only â€” NOT proof of CDP) */
function tcpOpen(port) {
  return new Promise((res) => {
    const s = net.createConnection({ port, host: "127.0.0.1" });
    s.once("connect", () => { s.destroy(); res(true); });
    s.once("error", () => res(false));
  });
}

// â”€â”€ Probe 7 internals: bench-owned headless click/type E2E â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// v2 lesson: a data: URL passed on the command line did not reliably load in
// headless Chrome (button missing -> evaluate returned undefined). v3 builds
// the DOM through CDP Runtime.evaluate on about:blank â€” no navigation needed.

async function e2eLocalPage() {
  const WebSocket = require("ws");

  // Pick any installed chromium-family browser from the registry (never throws).
  const candidates = ["chrome", "edge", "chromium", "brave"].map((k) => {
    try { return registry.resolveBrowser(k); } catch { return { ok: false }; }
  });
  const pick = candidates.find((r) => r && r.ok && r.executable);
  if (!pick) throw new Error("no chromium-family browser installed (skipped-safe)");

  if (await tcpOpen(SCRATCH_PORT)) throw new Error("scratch port " + SCRATCH_PORT + " busy (skipped-safe)");

  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-bench-e2e-"));
  const child = spawn(pick.executable, [
    "--remote-debugging-port=" + SCRATCH_PORT,
    "--user-data-dir=" + tmpProfile,
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-allow-origins=*",
    "--window-size=800,600",
    "about:blank",
  ], { stdio: "ignore" });

  try {
    const tLaunch = process.hrtime.bigint();
    const ver = await waitFor(() => httpJson(SCRATCH_PORT, "/json/version"), 10000, 200);
    const list = await waitFor(() => httpJson(SCRATCH_PORT, "/json/list"), 5000, 200);
    const launchMs = Number(process.hrtime.bigint() - tLaunch) / 1e6;
    const family = String(ver.Browser || pick.browser).slice(0, 40);

    const target = (list || []).find((t) => t.type === "page");
    if (!target) throw new Error("no page target in headless instance");
    const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 16 * 1024 * 1024 });
    await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });

    let seq = 0;
    const send = (method, params) => new Promise((res, rej) => {
      const id = ++seq;
      const on = (raw) => {
        const m = JSON.parse(raw);
        if (m.id !== id) return;
        ws.off("message", on);
        if (m.error) rej(new Error(method + ": " + m.error.message)); else res(m.result);
      };
      ws.on("message", on);
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { ws.off("message", on); rej(new Error(method + " timeout")); }, 5000);
    });
    const evalv = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true });
      if (r.exceptionDetails) throw new Error("eval threw: " + String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text).slice(0, 120));
      if (r.result && r.result.type === "undefined") throw new Error("eval returned undefined: " + expression.slice(0, 80));
      return r.result ? r.result.value : undefined;
    };

    // Build the bench page via evaluate (about:blank, no navigation).
    await evalv(
      "(function(){document.title='bench-e2e';" +
      "var b=document.createElement('button');b.id='b';b.textContent='Go';" +
      "b.onclick=function(){document.getElementById('s').textContent='CLICKED'};" +
      "var s=document.createElement('span');s.id='s';s.textContent='-';" +
      "var i=document.createElement('input');i.id='i';" +
      "document.body.appendChild(b);document.body.appendChild(s);document.body.appendChild(i);" +
      "return 'built:'+(document.getElementById('b')?1:0);})()"
    );

    // CLICK â€” real CDP Input mouse events at the button's center.
    const tClick = process.hrtime.bigint();
    const rect = JSON.parse(await evalv(
      "JSON.stringify((function(){var r=document.getElementById('b').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})())"
    ));
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
    const span = await evalv("document.getElementById('s').textContent");
    const clickMs = Number(process.hrtime.bigint() - tClick) / 1e6;
    if (span !== "CLICKED") throw new Error("click did not mutate DOM (span=" + span + ")");

    // TYPE â€” focus input, insert text through the input lane, read back.
    const tType = process.hrtime.bigint();
    const focused = await evalv("(document.getElementById('i').focus(), document.activeElement && document.activeElement.id)");
    if (focused !== "i") throw new Error("input not focused (activeElement=" + focused + ")");
    await send("Input.insertText", { text: "yoy-bench TypedOK" });
    const val = String(await evalv("document.getElementById('i').value"));
    const typeMs = Number(process.hrtime.bigint() - tType) / 1e6;
    if (!val.includes("TypedOK")) throw new Error("type did not fill input (val=" + val + ")");

    ws.close();
    return "launch " + Math.round(launchMs) + "ms | click " + Math.round(clickMs) +
      "ms | type " + Math.round(typeMs) + "ms | " + family + " headless :" + SCRATCH_PORT;
  } finally {
    try { child.kill(); } catch { /* already gone */ }
    setTimeout(() => { try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch { /* locked; tmp cleanup will get it */ } }, 1500);
  }
}

async function main() {
  const probes = [];
  const push = (name, r, extra) => probes.push(Object.assign({ name, ok: r.ok, ms: Math.round(r.ms * 1000) / 1000, detail: String(r.detail).slice(0, 160) }, extra || {}));

  // â”€â”€ 1. PS spawn-per-call (cold tax) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const spawnBridge = new WindowsA11yBridge({ useWorker: false });
  {
    const r = await timed(() => spawnBridge._runPowerShell('Write-Output "SPAWN_OK"'));
    push("ps-spawn-cold", r, { lane: "a11y", note: "spawn-per-call path the persistent worker avoids" });
  }

  // â”€â”€ 2+3. Worker cold vs warm on one bridge â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const wBridge = new WindowsA11yBridge({ useWorker: true });
  {
    const r = await timed(() => wBridge._workerExec('Write-Output "COLD_OK"'));
    push("a11y-worker-cold", r, { lane: "a11y", note: "spawn + bootstrap (prewarm() pays this at boot)" });
  }
  {
    const r = await timed(() => wBridge._workerExec('Write-Output "WARM_OK"'));
    push("a11y-worker-warm", r, { lane: "a11y", note: "u002 warm path â€” TARGET < 300ms" });
  }
  {
    const r = await timed(() => wBridge._workerExec('Write-Output "WARM2_OK"'));
    push("a11y-worker-warm-2", r, { lane: "a11y", note: "steady-state repeat" });
  }
  // â”€â”€ 3b. REAL UIA snapshot (read-only, focused window, depth=3) â”€â”€â”€â”€â”€â”€â”€â”€
  {
    const r = await timed(() => withTimeout(wBridge.snapshot({ interactive: true, depth: 3 }), "a11y-snapshot-real"));
    push("a11y-snapshot-real", r, { lane: "a11y", note: "real UIA tree walk â€” payload bytes: " + String(r.detail || "").length });
  }
  wBridge.stopKeepAlive && wBridge.stopKeepAlive();
  wBridge._killWorker && wBridge._killWorker();
  spawnBridge._killWorker && spawnBridge._killWorker();

  // â”€â”€ 4. CDP attach probe (v2: TCP pre-check + HTTP verify) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // v1 lesson: a TCP-only probe reported port 9222 "open" while wslrelay.exe
  // owned it â€” CDP HTTP endpoints hung. Only HTTP /json/version is proof.
  let cdpLive = false;
  {
    const r = await timed(async () => {
      if (!(await isCDPPortOpen(CDP_PORT))) throw new Error("port " + CDP_PORT + " closed (skipped-safe)");
      const ver = await httpJson(CDP_PORT, "/json/version");
      cdpLive = true;
      return "HTTP-verified CDP: " + String(ver.Browser || "unknown").slice(0, 60);
    });
    push("cdp-attach-probe", r, { lane: "browser", skipped: !r.ok, note: "TCP pre-check + HTTP /json/version (wslrelay-proof)" });
  }

  // â”€â”€ 5. Sensor full scan (read-only) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // discover() contract (p28-u004): { ok, browsers[], browserCount, tabCount }
  {
    const r = await timed(() => withTimeout((async () => {
      const sensor = new WindowsBrowserSensor();
      const report = await sensor.discover();
      if (!report || typeof report !== "object") throw new Error("discover() returned non-object");
      return "ok=" + (report.ok !== false) + " â€” " + (report.browserCount || 0) + " browser(s), " + (report.tabCount || 0) + " tab(s)";
    })(), "sensor-scan"));
    push("sensor-scan", r, { lane: "browser", note: "process scan + /json/list tab discovery" });
  }

  // â”€â”€ 6. CDP ws evaluate roundtrip (E2E proxy, user-safe) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (cdpLive) {
    const r = await timed(() => withTimeout((async () => {
      const list = await httpJson(CDP_PORT, "/json/list");
      const page = (list || []).find((t) => t.type === "page");
      if (!page) throw new Error("no page target");
      const WebSocket = require("ws");
      const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 8 * 1024 * 1024 });
      await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
      const title = await new Promise((res, rej) => {
        ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "document.title" } }));
        ws.once("message", (raw) => { try { res(JSON.parse(raw).result?.result?.value || ""); } catch (e) { rej(e); } });
        setTimeout(() => rej(new Error("evaluate timeout")), 5000);
      });
      ws.close();
      return 'evaluate roundtrip ok, page title: "' + String(title).slice(0, 60) + '"';
    })(), "cdp-e2e-evaluate"));
    push("cdp-e2e-evaluate", r, { lane: "browser", skipped: !r.ok, note: "ws Runtime.evaluate roundtrip (click/type E2E proxy, user-safe)" });
  } else {
    probes.push({ name: "cdp-e2e-evaluate", ok: true, ms: 0, detail: "skipped â€” no HTTP-verified CDP browser (TCP-only openers like wslrelay don't count)", skipped: true, lane: "browser" });
  }

  // â”€â”€ 7. Local click/type E2E on bench-owned headless browser â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  {
    const r = await timed(() => withTimeout(e2eLocalPage(), "e2e-local-page", 30000));
    push("e2e-local-page", r, { lane: "browser", note: "real CDP Input click+type on data: page (own headless instance, scratch port " + SCRATCH_PORT + ")" });
  }

  // â”€â”€ Scoreboard â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const get = (n) => probes.find((p) => p.name === n) || {};
  const warm = get("a11y-worker-warm");
  const e2e = get("e2e-local-page");
  const scoreboard = {
    bench: "windows-automation",
    version: "u007-v4",
    date: new Date().toISOString(),
    host: { os: os.release(), cpus: os.cpus().length, node: process.version },
    probes,
    thresholds: {
      "a11y-worker-warm<300ms": { target: 300, actual: warm.ms || null, pass: warm.ok === true && (warm.ms || 9e9) < 300 },
      "e2e-local-page:ok": { target: "click mutates DOM + type fills input", actual: e2e.detail || null, pass: e2e.ok === true },
    },
  };

  try {
    fs.mkdirSync(ART_DIR, { recursive: true });
    const out = path.join(ART_DIR, "bench-" + Date.now() + ".json");
    fs.writeFileSync(out, JSON.stringify(scoreboard, null, 2));
    console.log("[bench] scoreboard written: " + out);
  } catch (e) {
    console.warn("[bench] artifact write failed (scoreboard still valid on stdout):", e.message);
  }

  console.log("\n=== Windows automation benchmark (u007 v4) ===");
  for (const p of probes) {
    console.log(
      (p.skipped ? " ~ " : p.ok ? " [OK] " : " [FAIL] ") +
      p.name.padEnd(22) + String(p.ms).padStart(9) + " ms  " + p.detail
    );
  }
  const t = scoreboard.thresholds["a11y-worker-warm<300ms"];
  console.log("\n[u002 claim check] warm < 300ms -> " + (t.pass ? "PASS (" + t.actual + "ms)" : "FAIL (" + t.actual + "ms)"));
  const e = scoreboard.thresholds["e2e-local-page:ok"];
  console.log("[u007 e2e] click+type -> " + (e.pass ? "PASS" : "FAIL") + " (" + e.actual + ")");
}

main().catch((e) => { console.error("[bench] fatal:", e); process.exitCode = 1; });
