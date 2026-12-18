/**
 * YOY Windows Accessibility Bridge
 *
 * Provides cross-platform A11y support for Windows via PowerShell + UI Automation API.
 * Mirrors the interface of the macOS a11y-bridge.js (Swift AXUIElement binary).
 *
 * Architecture:
 *   1. Uses PowerShell to access Windows UI Automation (System.Windows.Automation)
 *   2. Returns JSON matching the macOS A11yBridge output format
 *   3. Supports: snapshot, find, click, type, getFocused
 *
 * Usage:
 *   const bridge = new WindowsA11yBridge();
 *   const tree = await bridge.snapshot({ interactive: true });
 *   await bridge.click('@e5');
 *
 * Requirements: Windows with PowerShell (built-in). No additional install needed.
 */

const { exec } = require("child_process");
const execAsync = require("util").promisify(exec);
const { noteOnce } = require("../runtime/once-log");

// [LaneB 2026-11-10] visibility: availability-probe failures must be observable
// (counter + warn-once; fail-open semantics unchanged — probe failure still returns false)
let _probeFailures = 0;
// [#1469 re-anchor 2026-11-10] PR-seam alias: single-source counter — main's
// _probeFailures stays canonical (warn-once + __laneBCounters export unchanged);
// PR tests read laneBProbeCounters.probeFailed. Fail-open semantics unchanged.
const laneBProbeCounters = {
  get probeFailed() {
    return _probeFailures;
  },
  set probeFailed(v) {
    _probeFailures = v;
  },
};

class WindowsA11yBridge {
  constructor(options = {}) {
    this._snapshotCache = null;
    this._cacheExpiry = 0;
    this._cacheTTL = options.cacheTTL || 2000;
    this._lastSnapshotOpts = null; // R3: stale-cache fix — remember opts for auto-refresh
    this._timeout = options.timeout || 8000; // 8s for PowerShell
    this._available = null;
    this._isWindows = process.platform === "win32";
    // Persistent PowerShell worker (perf: avoids ~200ms spawn tax per call)
    this._worker = null; // { proc, busy }
    this._workerCalls = 0; // stats
    this._workerSavedMs = 0; // estimated ms saved
    this._useWorker = options.useWorker !== false;
    this._swallowedCount = 0; // bounded trail for best-effort swallows
    this._swallowedLast = null;
  }

  // ── [P28-u002 2026-11-07] Startup prewarm + keep-alive ──────────────────
  // Measured gap (this machine): a11y snapshot cold 1082ms / warm 225ms /
  // cache-hit 173ms, and a bare PowerShell spawn is 1057ms. The persistent
  // worker already existed but was built LAZILY on the first tool call, so the
  // user's first automation action always paid the cold spawn. prewarm() pays
  // it during boot idle instead; startKeepAlive() respawns the worker if it
  // exits between actions (idle/kill) so no action ever eats the cold path.
  async prewarm() {
    if (!this._isWindows || !this._useWorker) {
      return { ok: false, reason: "worker-disabled" };
    }
    if (this._prewarmed && this._worker && this._worker.proc.exitCode === null) {
      return { ok: true, cached: true, ms: 0 };
    }
    const t0 = Date.now();
    try {
      await this._workerExec('Write-Output "PREWARM_OK"');
      this._prewarmed = true;
      this._prewarmMs = Date.now() - t0;
      return { ok: true, ms: this._prewarmMs };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  startKeepAlive(intervalMs) {
    if (!this._isWindows || !this._useWorker) return false;
    if (this._keepAliveTimer) return true; // already armed
    const every = Math.max(30000, intervalMs || this._keepAliveMs || 240000);
    this._keepAliveMs = every;
    this._keepAliveTicks = 0;
    const timer = setInterval(() => {
      this._keepAliveTicks++;
      const alive = this._worker && this._worker.proc.exitCode === null;
      if (alive) return; // healthy — do nothing (no busy-loop traffic)
      if (this._worker && this._worker.busy) return;
      // Worker died while idle: respawn now so the next action is warm.
      Promise.resolve()
        .then(() => this.prewarm())
        .catch((e) => this._swallowTrail("keepalive-respawn", e));
    }, every);
    // Never hold the Electron process open for a keep-alive timer.
    if (typeof timer.unref === "function") timer.unref();
    this._keepAliveTimer = timer;
    return true;
  }

  stopKeepAlive() {
    if (this._keepAliveTimer) {
      clearInterval(this._keepAliveTimer);
      this._keepAliveTimer = null;
    }
  }

  getWorkerStats() {
    return {
      prewarmed: !!this._prewarmed,
      prewarmMs: this._prewarmMs || 0,
      workerAlive: !!(this._worker && this._worker.proc.exitCode === null),
      calls: this._workerCalls,
      savedMs: this._workerSavedMs,
      keepAliveMs: this._keepAliveMs || 0,
      keepAliveTicks: this._keepAliveTicks || 0,
    };
  }

  async isAvailable() {
    if (this._available !== null) return this._available;
    if (!this._isWindows) {
      this._available = false;
      return false;
    }
    try {
      const result = await this._runPowerShell('Write-Output "UIAutomation OK"');
      this._available = result.includes("OK");
    } catch (err) {
      _probeFailures += 1;
      if (_probeFailures === 1) {
        console.warn(
          `[WindowsA11yBridge] availability probe failed — UIAutomation may be broken (continuing as unavailable): ${String((err && err.message) || err).slice(0, 120)}`,
        );
      }
      this._available = false;
    }
    return this._available;
  }

  async _runPowerShell(script) {
    // Fast path: persistent worker (spawn once, reuse; ~5ms/call vs ~200ms spawn)
    if (this._useWorker && this._isWindows) {
      try {
        return await this._workerExec(script);
      } catch (e) {
        this._killWorker();
        if (e && e.yoyTimeout) throw e;
        this._swallowTrail("worker-exec-fallback", e); // non-timeout: falls back to spawn-per-call
      }
    }
    return this._spawnRun(script);
  }

  // ── Persistent worker implementation ────────────────────────────────────

  // Single owner for best-effort swallows: bounded trail, emitted once so a
  // failing respawn/teardown is visible in logs (not only in _swallowedLast).
  _swallowTrail(site, e) {
    noteOnce(`a11y-bridge-windows:${site}`, e);
    this._swallowedCount = (this._swallowedCount || 0) + 1;
    this._swallowedLast = `${site}: ${String((e && e.message) || e).slice(0, 200)}`;
    if (this._swallowedCount === 1) console.warn(`[WindowsA11yBridge] swallowed first failure: ${this._swallowedLast}`);
  }

  // Single owner: run PowerShell -> JSON.parse -> fail-open fallback.
  // find/getFocused/listWindows degrade to an empty answer instead of
  // throwing; a dead UIAutomation surfaces via _swallowTrail (bounded trail).
  async _psJson(psScript, site, fallback) {
    try {
      return JSON.parse(await this._runPowerShell(psScript));
    } catch (e) {
      this._swallowTrail(site, e);
      return fallback;
    }
  }

  _killWorker() {
    if (this._worker) {
      try {
        this._worker.proc.kill();
      } catch (e) {
        this._swallowTrail("worker-kill", e);
      }
      this._worker = null;
    }
  }

  _ensureWorker() {
    if (this._worker && this._worker.proc.exitCode === null) return this._worker;
    this._killWorker();
    const { spawn } = require("child_process");
    const proc = spawn("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const w = { proc, busy: false };
    proc.stdout.on("data", () => {});
    proc.stderr.on("data", () => {});
    // W70 GUARD: spawn() emits 'error' (not 'exit') when the binary cannot be
    // started — missing powershell.exe, blocked by policy, ENOMEM. With no
    // listener that is an uncaught exception that kills the whole process.
    proc.on("error", () => {
      if (this._worker === w) this._worker = null;
    });
    proc.on("exit", () => {
      if (this._worker === w) this._worker = null;
    });
    this._worker = w;
    return w;
  }

  // Base64 over stdin = pure ASCII = immune to Windows codepage issues (CJK-safe).
  _workerBootstrap() {
    const boot = [
      "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
      "function global:Invoke-YoyScript([string]$__b64){",
      "  $__bytes=[Convert]::FromBase64String($__b64)",
      "  $__text=[System.Text.Encoding]::UTF8.GetString($__bytes)",
      "  Invoke-Expression -Command $__text",
      "}",
    ].join("; ");
    return "try { " + boot + " } catch {}; Write-Output '__YOY_BOOT_OK__'";
  }

  _workerExec(script, timeoutMs) {
    const timeout = timeoutMs || this._timeout;
    return new Promise((resolve, reject) => {
      const w = this._ensureWorker();
      if (w.busy) {
        return setTimeout(() => this._workerExec(script, timeoutMs).then(resolve, reject), 15);
      }
      w.busy = true;
      const marker = "__YOY_EOJ_" + Math.random().toString(36).slice(2, 10) + "__";
      const b64 = Buffer.from(script, "utf8").toString("base64");
      const t0 = Date.now();
      let booted = false;
      let out = "";
      let done = false;

      const finish = (err, text) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        w.proc.stdout.removeListener("data", onData);
        w.busy = false;
        if (err) {
          this._killWorker();
          return reject(err);
        }
        this._workerCalls++;
        this._workerSavedMs += Math.max(0, 200 - (Date.now() - t0));
        resolve(text);
      };

      const onData = (chunk) => {
        out += chunk.toString("utf8");
        if (!booted) {
          if (out.includes("__YOY_BOOT_OK__")) {
            booted = true;
            out = "";
          }
          return;
        }
        const idx = out.lastIndexOf(marker);
        if (idx !== -1) {
          let text = out.slice(0, idx);
          text = text.replace(/\r?\n$/, "");
          finish(null, text);
        }
      };

      const timer = setTimeout(() => {
        const e = new Error("a11y worker timeout after " + timeout + "ms");
        e.yoyTimeout = true;
        finish(e);
      }, timeout);

      w.proc.stdout.on("data", onData);
      try {
        w.proc.stdin.write(this._workerBootstrap() + "\r\n");
        w.proc.stdin.write('Invoke-YoyScript "' + b64 + '"; Write-Output "' + marker + '"\r\n');
      } catch (e) {
        finish(e);
      }
    });
  }

  // ── Original spawn-per-call path (fallback) ─────────────────────────────

  async _spawnRun(script) {
    // Write script to temp file to avoid escaping issues
    const os = require("os");
    const path = require("path");
    const fs = require("fs");
    const tmpFile = path.join(os.tmpdir(), "yoy-a11y-" + Date.now() + ".ps1");
    fs.writeFileSync(tmpFile, "\ufeff[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;\r\n" + script); // Fix 25Sep2026: BOM (PS5.1 CJK input) + UTF8 OutputEncoding (stdout CJK decode)
    try {
      const cmd = `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${tmpFile}"`;
      const { stdout } = await execAsync(cmd, { timeout: this._timeout });
      return stdout;
    } finally {
      try {
        fs.unlinkSync(tmpFile);
      } catch (e) { this._swallowTrail("tmp-cleanup", e); }
    }
  }

  // ── Snapshot: get UI element tree ───────────────────────────────────────

  async snapshot(opts = {}) {
    if (!this._isWindows) return null;

    // SEC: coerce to a real integer before it is interpolated into PowerShell.
    const maxDepth = Number.isFinite(Number(opts.depth)) && Number(opts.depth) > 0 ? Math.floor(Number(opts.depth)) : 5;
    const interactiveOnly = opts.interactive ? "$true" : "$false";

    const psScript = `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FocusedElement
if (-not $root) { $root = [System.Windows.Automation.AutomationElement]::RootElement }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$result = [System.Collections.ArrayList]::new()

function Get-ElementInfo($el, $depth, $maxDepth) {
  if ($depth -gt $maxDepth) { return }
  $name = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::NameProperty)
  $ctObj = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::ControlTypeProperty)
  $ct = ""
  if ($null -ne $ctObj) { $ct = ($ctObj.ProgrammaticName -replace '^ControlType[.]', '') }
  $className = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::ClassNameProperty)
  $isEnabled = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsEnabledProperty)
  $rect = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::BoundingRectangleProperty)

  $interactiveTypes = @('Button','CheckBox','ComboBox','Edit','Hyperlink','ListItem','MenuItem','RadioButton','Slider','TabItem','TextBox','ToggleButton','Custom')
  $isInteractive = $interactiveTypes -contains "$ct"

  if (-not (${interactiveOnly}) -or $isInteractive) {
    $info = @{
      role = "$ct"
      label = "$name"
      className = "$className"
      enabled = $isEnabled
      position = @($rect.X, $rect.Y)
      size = @($rect.Width, $rect.Height)
      ref = "@e" + $result.Count
      depth = $depth
    }
    [void]$result.Add($info)
  }

  $child = $walker.GetFirstChild($el)
  while ($child) {
    Get-ElementInfo $child ($depth + 1) $maxDepth
    $child = $walker.GetNextSibling($child)
  }
}

Get-ElementInfo $root 0 ${maxDepth}
$result | ConvertTo-Json -Depth 10`;

    try {
      const output = await this._runPowerShell(psScript);
      const tree = JSON.parse(output);
      this._snapshotCache = tree;
      this._lastSnapshotOpts = { ...opts }; // R3: stale-cache fix
      this._cacheExpiry = Date.now() + this._cacheTTL;
      this._lastDiagnostics = this._diagnoseTree(tree, opts);
      return tree;
    } catch (e) {
      console.warn("[WindowsA11y] Snapshot failed:", e.message);
      return null;
    }
  }

  // ── [P28-u003 2026-11-07] Snapshot diagnostics ──────────────────────────
  // A browser window launched without --force-renderer-accessibility exposes an
  // empty renderer Pane: the walk succeeds, returns 0-1 nodes, and the agent
  // concludes "blank page" instead of "unreadable page". Record WHY, with the
  // fix, so callers can escalate to CDP/vision instead of guessing.
  _diagnoseTree(tree, ctx) {
    const c = ctx && typeof ctx === "object" ? ctx : {};
    const nodes = Array.isArray(tree) ? tree : tree ? [tree] : [];
    const nodeCount = nodes.length;
    const classes = nodes.map((n) => String((n && n.className) || ""));
    const labels = nodes.map((n) => String((n && n.label) || ""));
    const fromTree =
      classes.some((x) =>
        /Chrome_WidgetWin|Chrome_RenderWidgetHost|MozillaWindowClass|ApplicationFrameWindow/i.test(x),
      ) || labels.some((x) => /^(Chrome|Edge|Brave|Firefox|Vivaldi|Opera|Arc)\b/i.test(x));
    // An EMPTY tree carries no className/label to inspect, so the caller's
    // context (the app the agent asked about) is the only browser signal left.
    const fromCtx = /chrome|edge|brave|vivaldi|opera|firefox|arc/i.test(String(c.app || c.processName || ""));
    const looksBrowserish = fromTree || fromCtx;
    const effectivelyEmpty = nodeCount <= 1;
    const out = { nodeCount, effectivelyEmpty, browserRendererBlind: false, hint: null };
    if (effectivelyEmpty) {
      out.browserRendererBlind = looksBrowserish;
      out.hint = looksBrowserish
        ? "Browser window returned an empty UIA tree — the renderer was almost certainly launched without --force-renderer-accessibility. YOY-launched browsers now get the flag automatically; for the user's own browser use the CDP lane (browser_tab_*) or vision instead of UIA."
        : "Snapshot returned 0-1 nodes. If this is a browser window it was probably launched without --force-renderer-accessibility (YOY-launched browsers get the flag automatically now). Otherwise retry with a target app/window, or fall back to vision.";
    }
    return out;
  }

  lastSnapshotDiagnostics() {
    return this._lastDiagnostics || null;
  }

  // ── Find elements by label or role ──────────────────────────────────────

  async find(opts = {}) {
    if (!this._isWindows) return [];

    const labelFilter = opts.label || "";
    const roleFilter = opts.role || "";
    // SEC (DEEP-245): these are interpolated into a PowerShell double-quoted string.
    // Without escaping, a label containing " or $( ) or a backtick breaks out of the
    // string and executes arbitrary PowerShell (command injection).
    const _psEscape = (v) => String(v).replace(/`/g, "``").replace(/\$/g, "`$").replace(/"/g, '`"');

    const psScript = `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$result = [System.Collections.ArrayList]::new()
foreach ($el in $all) {
  $name = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::NameProperty)
  $ctObj = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::ControlTypeProperty)
  $ct = ""
  if ($null -ne $ctObj) { $ct = ($ctObj.ProgrammaticName -replace '^ControlType[.]', '') }
  $match = $true
  if ("${_psEscape(labelFilter)}" -and $name -notlike "*${_psEscape(labelFilter)}*") { $match = $false }
  if ("${_psEscape(roleFilter)}" -and $ct -ne "${_psEscape(roleFilter)}") { $match = $false }
  if ($match) { [void]$result.Add(@{ role = $ct; label = $name }) }
}
$result | ConvertTo-Json -Depth 5`;

    return this._psJson(psScript, "find", []);
  }

  // ── R3: stale-cache guard — auto re-snapshot when cache expired ──
  async _ensureFreshCache() {
    const stale = !this._snapshotCache || Date.now() >= this._cacheExpiry;
    if (stale) {
      try {
        await this.snapshot(this._lastSnapshotOpts || {});
      } catch (e) { this._swallowTrail("cache-refresh", e); }
    }
  }

  // ── Click element by ref ────────────────────────────────────────────────

  async click(ref, opts = {}) {
    await this._ensureFreshCache(); // R3: stale-cache fix
    if (!this._snapshotCache) {
      return { success: false, error: "No snapshot cached. Run snapshot() first." };
    }

    const flat = this._flattenTree(this._snapshotCache);
    const el = flat.find((e) => e.ref === ref);
    if (!el) {
      return { success: false, error: `Element ${ref} not found in cache.` };
    }

    const cx = Math.round(el.position[0] + el.size[0] / 2);
    const cy = Math.round(el.position[1] + el.size[1] / 2);

    const psScript = `Add-Type @"
using System;
using System.Runtime.InteropServices;
public class YOYMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, IntPtr dwExtraInfo);
}
"@
[YOYMouse]::SetCursorPos(${cx}, ${cy})
Start-Sleep -Milliseconds 50
[YOYMouse]::mouse_event(0x02, 0, 0, 0, 0)
Start-Sleep -Milliseconds 50
[YOYMouse]::mouse_event(0x04, 0, 0, 0, 0)
Write-Output "CLICKED ${cx} ${cy}"`;

    try {
      await this._runPowerShell(psScript);
      return { success: true, ref, x: cx, y: cy };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // ── Type text into element ──────────────────────────────────────────────

  async type(ref, text, opts = {}) {
    await this._ensureFreshCache(); // R3: stale-cache fix
    if (!this._snapshotCache) {
      return { success: false, error: "No snapshot cached. Run snapshot() first." };
    }

    const flat = this._flattenTree(this._snapshotCache);
    const el = flat.find((e) => e.ref === ref);
    if (!el) {
      return { success: false, error: `Element ${ref} not found in cache.` };
    }

    // Click first to focus, then type
    await this.click(ref, opts);
    await new Promise((r) => setTimeout(r, 200));

    // P0 app-control (UI-TARS technique): clipboard paste FIRST. SendKeys
    // cannot synthesize CJK characters at all and is slow per-key for long
    // text. Payload travels as base64 — DEEP-245 injection-safe by construction.
    try {
      const { buildPasteScript, parsePasteOutcome } = require("./win-clipboard-paste");
      const pasteScript = buildPasteScript(String(text));
      if (pasteScript) {
        const out = await this._runPowerShell(pasteScript);
        if (parsePasteOutcome(out)) {
          return { success: true, ref, text, method: "clipboard-paste" };
        }
      }
    } catch (e) {
      console.warn("[WindowsA11y] clipboard paste failed, falling back to SendKeys:", e.message);
    }

    // Escape special characters for SendKeys
    // SEC (DEEP-245): SendKeys escaping FIRST, then PowerShell double-quote escaping.
    // Order matters: SendKeys turns a raw " into {"}, which would otherwise leave an
    // unescaped quote that breaks out of the PS string literal.
    const escaped = String(text)
      .replace(/["{}^%~()+]/g, "{$&}")
      .replace(/\n/g, "{ENTER}")
      .replace(/`/g, "``")
      .replace(/\$/g, "`$")
      .replace(/"/g, '`"');

    const psScript = `Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait("${escaped}")
Write-Output "TYPED"`;

    try {
      await this._runPowerShell(psScript);
      return { success: true, ref, text };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // ── Get focused element ─────────────────────────────────────────────────

  async getFocused() {
    if (!this._isWindows) return null;

    const psScript = `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$el = [System.Windows.Automation.AutomationElement]::FocusedElement
$name = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::NameProperty)
$ct = "$($el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::ControlTypeProperty))"
@{ role = $ct; label = $name } | ConvertTo-Json`;

    return this._psJson(psScript, "get-focused", null);
  }

  // ── List windows ────────────────────────────────────────────────────────

  async listWindows() {
    if (!this._isWindows) return [];

    const psScript = `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$cond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Window
)
$windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
$result = [System.Collections.ArrayList]::new()
foreach ($win in $windows) {
  $name = $win.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::NameProperty)
  if ($name -and $name.Length -gt 0) { [void]$result.Add(@{ title = $name }) }
}
$result | ConvertTo-Json`;

    return this._psJson(psScript, "list-windows", []);
  }

  // ── Helper: flatten tree into ref list ──────────────────────────────────

  _flattenTree(tree) {
    const result = [];
    const walk = (node) => {
      if (!node) return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (typeof node === "object") {
        if (node.ref) result.push(node);
        if (node.children) node.children.forEach(walk);
      }
    };
    walk(tree);
    return result;
  }

  // ── Smart find: search by human description ─────────────────────────────

  async findElement(description, opts = {}) {
    const tree = await this.snapshot({ ...opts, depth: 6, interactive: true });
    if (!tree) return null;

    const flat = this._flattenTree(tree);
    const descLower = description.toLowerCase();

    // Search by label match
    for (const el of flat) {
      if (el.label?.toLowerCase().includes(descLower)) {
        return {
          ref: el.ref,
          role: el.role,
          label: el.label,
          position: el.position,
          size: el.size,
        };
      }
    }
    return null;
  }

  dispose() {
    this._killWorker();
  }

  // LaneB §5 test seam (additive) — no behaviour.
  __getLaneBProbeCounters() {
    return laneBProbeCounters;
  }
  __laneBResetForTest() {
    laneBProbeCounters.probeFailed = 0;
    globalThis.__yoyWinA11yBridgeLaneBWarned = false;
  }
}

WindowsA11yBridge.__laneBCounters = () => ({ probeFailures: _probeFailures });
module.exports = WindowsA11yBridge;
