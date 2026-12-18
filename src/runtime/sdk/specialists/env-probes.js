/**
 * env-probes.js — Environmental Probes for NeuroMap Phase 3
 *
 * Verifies stored facts against reality. Detects when the world changed
 * without YOY knowing.
 *
 * Design:
 *   - Pure Node.js APIs — zero tokens, zero LLM calls
 *   - Opportunistic — only probes things that exist on this machine
 *   - First-run seeding — capture baseline silently, no alerts
 *   - 5s timeout per probe, isolated failures
 *
 * Probe Types:
 *   1. Git Remote   — repo URLs match stored config
 *   2. Filesystem   — critical paths still exist
 *   3. Hardware      — disk space, memory thresholds
 *   4. Timezone      — current tz matches stored tz
 *   5. Network       — WiFi SSID changes (location proxy)
 *   6. Tool Availability — installed tools still work
 *
 * Storage: env-snapshot.json alongside identity/core.json
 * Events: emits PROBE_ENVIRONMENT via MemoryEventBus on mismatch
 */

const fs = require("fs");
const fsOwner = require("../../util/boundary-fs.js"); // single owner for non-literal fs IO (contract: path already owned)
const os = require("os");
const path = require("path");
const logger = require('../../logger.js');
const { execSync } = require("child_process");
const { getPath } = require("../../paths.js");
const { memoryEventBus, Events: EventBusEvents } = require("../memory-event-bus");
const { writeFileAtomicSync } = require("../../util/atomic-write");

const PROBE_TIMEOUT_MS = 5000;
const HARDWARE_DISK_THRESHOLD_GB = 2; // alert if < 2GB free
const HARDWARE_MEM_THRESHOLD_PERCENT = 10; // alert if < 10% free

// ── Probe Results ────────────────────────────────────────────────────────

const ProbeStatus = Object.freeze({
  OK: "ok",
  MISMATCH: "mismatch",
  UNAVAILABLE: "unavailable",
  ERROR: "error",
});

// ── EnvProbes Class ──────────────────────────────────────────────────────

class EnvProbes {
  /**
   * @param {string} userDataPath - App data directory
   * @param {object} identityCore - IdentityCore instance (optional, for tz/name)
   */
  constructor(userDataPath, identityCore = null) {
    this.userDataPath = userDataPath;
    this.identityCore = identityCore;
    this.snapshotPath = path.join(getPath("memories", userDataPath), "identity", "env-snapshot.json");
    this.baseline = null;
    this.lastResults = null;
    this._isFirstRun = false;
    this._decayTimer = null;
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────

  /**
   * Initialize probes — load baseline or seed first-run.
   * @returns {object} { seeded: boolean, mismatches: string[] }
   */
  init() {
    try {
      if (fsOwner.exists(this.snapshotPath)) {
        this.baseline = JSON.parse(fsOwner.read(this.snapshotPath, "utf8"));
        this._isFirstRun = false;
      } else {
        // First run — seed baseline silently
        this.baseline = this._captureBaseline();
        this._saveBaseline();
        this._isFirstRun = true;
        logger.debug("[EnvProbes] First-run baseline seeded");
        return { seeded: true, mismatches: [] };
      }
    } catch (err) {
      console.warn("[EnvProbes] Failed to load baseline, re-seeding:", err.message);
      this.baseline = this._captureBaseline();
      this._saveBaseline();
      this._isFirstRun = true;
      return { seeded: true, mismatches: [] };
    }

    // Not first run — run probes and check for mismatches
    const results = this.runAll();
    const mismatches = results.filter((r) => r.status === ProbeStatus.MISMATCH).map((r) => r.probe);
    return { seeded: false, mismatches };
  }

  /**
   * Start periodic probe cycle (every 6 hours)
   */
  startPeriodicCycle(intervalMs = 6 * 60 * 60 * 1000) {
    if (this._decayTimer) clearInterval(this._decayTimer);
    this._decayTimer = setInterval(() => {
      try {
        const results = this.runAll();
        const mismatches = results.filter((r) => r.status === ProbeStatus.MISMATCH);
        if (mismatches.length > 0) {
          this._emitMismatches(mismatches);
        }
      } catch (err) {
        console.warn("[EnvProbes] Periodic cycle error:", err.message);
      }
    }, intervalMs);
    if (this._decayTimer.unref) this._decayTimer.unref(); // don't block exit
    logger.debug(`[EnvProbes] Periodic cycle started — every ${intervalMs / 3600000}h`);
  }

  /**
   * Stop periodic cycle
   */
  stop() {
    if (this._decayTimer) {
      clearInterval(this._decayTimer);
      this._decayTimer = null;
    }
  }

  // ── Probe Execution ──────────────────────────────────────────────────

  /**
   * Run all probes, return array of results
   * @returns {Array<{probe: string, status: string, expected: any, actual: any, detail: string}>}
   */
  runAll() {
    const probes = [
      this._probeTimezone(),
      this._probeHardware(),
      this._probeFilesystem(),
      this._probeToolAvailability(),
      this._probeGitRemote(),
      this._probeNetwork(),
    ];
    this.lastResults = probes;
    return probes;
  }

  /**
   * Run a single probe by name
   */
  runProbe(name) {
    const probeMap = {
      timezone: () => this._probeTimezone(),
      hardware: () => this._probeHardware(),
      filesystem: () => this._probeFilesystem(),
      tools: () => this._probeToolAvailability(),
      git: () => this._probeGitRemote(),
      network: () => this._probeNetwork(),
    };
    const fn = probeMap[name];
    if (!fn) return { probe: name, status: ProbeStatus.ERROR, detail: "Unknown probe" };
    return fn();
  }

  // ── Individual Probes ────────────────────────────────────────────────

  /**
   * Probe 1: Timezone
   * Compares Intl.DateTimeFormat resolved timezone against stored value
   */
  _probeTimezone() {
    try {
      const actual = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const expected = this.baseline?.timezone || this.identityCore?.get?.("owner.timezone") || null;

      if (!expected) {
        // No stored timezone — seed it
        return { probe: "timezone", status: ProbeStatus.OK, expected: actual, actual, detail: "Seeded" };
      }

      if (actual !== expected) {
        return {
          probe: "timezone",
          status: ProbeStatus.MISMATCH,
          expected,
          actual,
          detail: `Timezone changed from ${expected} to ${actual}`,
        };
      }

      return { probe: "timezone", status: ProbeStatus.OK, expected, actual, detail: "Match" };
    } catch (err) {
      return { probe: "timezone", status: ProbeStatus.ERROR, detail: err.message };
    }
  }

  /**
   * Probe 2: Hardware
   * Checks disk space and memory against thresholds
   */
  _probeHardware() {
    try {
      const freeDiskGB = this._getFreeDiskGB();
      const totalMemGB = Math.round((os.totalmem() / 1024 / 1024 / 1024) * 10) / 10;
      const freeMemGB = Math.round((os.freemem() / 1024 / 1024 / 1024) * 10) / 10;
      const memFreePercent = Math.round((os.freemem() / os.totalmem()) * 100);
      const cpuCount = os.cpus().length;
      const uptimeHours = Math.round((os.uptime() / 3600) * 10) / 10;

      const actual = { freeDiskGB, totalMemGB, freeMemGB, memFreePercent, cpuCount, uptimeHours };
      const expected = this.baseline?.hardware || null;

      // Check thresholds regardless of baseline
      const warnings = [];
      // null => measurement failed; never report a false low-disk MISMATCH.
      if (freeDiskGB !== null && freeDiskGB < HARDWARE_DISK_THRESHOLD_GB) {
        warnings.push(`Low disk: ${freeDiskGB}GB free (threshold: ${HARDWARE_DISK_THRESHOLD_GB}GB)`);
      }
      if (memFreePercent < HARDWARE_MEM_THRESHOLD_PERCENT) {
        warnings.push(`Low memory: ${memFreePercent}% free (threshold: ${HARDWARE_MEM_THRESHOLD_PERCENT}%)`);
      }

      if (warnings.length > 0) {
        return {
          probe: "hardware",
          status: ProbeStatus.MISMATCH,
          expected: expected || "thresholds",
          actual,
          detail: warnings.join("; "),
        };
      }

      return { probe: "hardware", status: ProbeStatus.OK, expected, actual, detail: "Healthy" };
    } catch (err) {
      return { probe: "hardware", status: ProbeStatus.ERROR, detail: err.message };
    }
  }

  /**
   * Probe 3: Filesystem
   * Checks if critical paths referenced in knowledge still exist
   */
  _probeFilesystem() {
    try {
      const criticalPaths = this.baseline?.criticalPaths || [];
      if (criticalPaths.length === 0) {
        return { probe: "filesystem", status: ProbeStatus.UNAVAILABLE, detail: "No critical paths tracked" };
      }

      const missing = [];
      for (const p of criticalPaths) {
        if (!fsOwner.exists(p)) {
          missing.push(p);
        }
      }

      if (missing.length > 0) {
        return {
          probe: "filesystem",
          status: ProbeStatus.MISMATCH,
          expected: `${criticalPaths.length} paths exist`,
          actual: `${missing.length} missing`,
          detail: `Missing: ${missing.join(", ")}`,
        };
      }

      return {
        probe: "filesystem",
        status: ProbeStatus.OK,
        expected: "All exist",
        actual: "All exist",
        detail: `${criticalPaths.length} paths verified`,
      };
    } catch (err) {
      return { probe: "filesystem", status: ProbeStatus.ERROR, detail: err.message };
    }
  }

  /**
   * Probe 4: Tool Availability
   * Checks if installed tools still respond
   */
  _probeToolAvailability() {
    try {
      const tools = this.baseline?.tools || [];
      if (tools.length === 0) {
        return { probe: "tools", status: ProbeStatus.UNAVAILABLE, detail: "No tools tracked" };
      }

      const failures = [];
      for (const tool of tools) {
        try {
          execSync(`${tool.check} 2>&1`, { timeout: PROBE_TIMEOUT_MS, windowsHide: true, stdio: "pipe" });
        } catch {
          // Non-zero exit is fine — we just need the tool to exist
          // Only flag if the command itself is not found
          if (tool.strict) {
            failures.push(tool.name);
          }
        }
      }

      if (failures.length > 0) {
        return {
          probe: "tools",
          status: ProbeStatus.MISMATCH,
          expected: "All available",
          actual: `${failures.length} unavailable`,
          detail: `Unavailable: ${failures.join(", ")}`,
        };
      }

      return {
        probe: "tools",
        status: ProbeStatus.OK,
        expected: "All available",
        actual: "All available",
        detail: `${tools.length} tools verified`,
      };
    } catch (err) {
      return { probe: "tools", status: ProbeStatus.ERROR, detail: err.message };
    }
  }

  /**
   * Probe 5: Git Remote
   * Checks if git repo URLs match stored config (opportunistic)
   */
  _probeGitRemote() {
    try {
      const repos = this.baseline?.gitRemotes || [];
      if (repos.length === 0) {
        return { probe: "git", status: ProbeStatus.UNAVAILABLE, detail: "No git repos tracked" };
      }

      const mismatches = [];
      for (const repo of repos) {
        try {
          const output = execSync("git remote -v", {
            cwd: repo.path,
            timeout: PROBE_TIMEOUT_MS, windowsHide: true,
            stdio: "pipe",
            encoding: "utf8",
          });
          const fetchUrl = output.split("\n").find((l) => l.includes("fetch"));
          const currentUrl = fetchUrl ? fetchUrl.split(/\s+/)[1] : null;
          if (currentUrl && repo.url && currentUrl !== repo.url) {
            mismatches.push({ path: repo.path, expected: repo.url, actual: currentUrl });
          }
        } catch {
          // expected: repo might not be a git repo anymore — record mismatch, non-fatal
          mismatches.push({ path: repo.path, expected: repo.url, actual: "not-a-git-repo" });
        }
      }

      if (mismatches.length > 0) {
        return {
          probe: "git",
          status: ProbeStatus.MISMATCH,
          expected: repos.map((r) => r.url).join(", "),
          actual: mismatches.map((m) => m.actual).join(", "),
          detail: mismatches.map((m) => `${m.path}: ${m.expected} → ${m.actual}`).join("; "),
        };
      }

      return {
        probe: "git",
        status: ProbeStatus.OK,
        expected: "All match",
        actual: "All match",
        detail: `${repos.length} repos verified`,
      };
    } catch (err) {
      return { probe: "git", status: ProbeStatus.ERROR, detail: err.message };
    }
  }

  /**
   * Probe 6: Network
   * Checks WiFi SSID changes as location proxy (opportunistic)
   */
  _probeNetwork() {
    try {
      const ssid = this._getCurrentSSID();
      if (ssid === null) {
        return { probe: "network", status: ProbeStatus.UNAVAILABLE, detail: "SSID detection not available" };
      }

      const expected = this.baseline?.networkSSID || null;
      if (!expected) {
        // First time detecting — seed it
        return { probe: "network", status: ProbeStatus.OK, expected: ssid, actual: ssid, detail: "Seeded" };
      }

      if (ssid !== expected) {
        return {
          probe: "network",
          status: ProbeStatus.MISMATCH,
          expected,
          actual: ssid,
          detail: `Network changed from "${expected}" to "${ssid}"`,
        };
      }

      return { probe: "network", status: ProbeStatus.OK, expected, actual: ssid, detail: "Match" };
    } catch (err) {
      return { probe: "network", status: ProbeStatus.ERROR, detail: err.message };
    }
  }

  // ── Baseline Management ──────────────────────────────────────────────

  /**
   * Capture current environment as baseline
   */
  _captureBaseline() {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const freeDiskGB = this._getFreeDiskGB();
    const totalMemGB = Math.round((os.totalmem() / 1024 / 1024 / 1024) * 10) / 10;
    const freeMemGB = Math.round((os.freemem() / 1024 / 1024 / 1024) * 10) / 10;
    const cpuCount = os.cpus().length;
    const platform = process.platform;
    const arch = process.arch;

    // Opportunistic — detect git repos in common locations
    const gitRemotes = this._detectGitRepos();

    // Opportunistic — detect common tools
    const tools = this._detectTools();

    // Opportunistic — detect network SSID
    const networkSSID = this._getCurrentSSID();

    return {
      schemaVersion: 1,
      capturedAt: new Date().toISOString(),
      timezone: tz,
      hardware: { freeDiskGB, totalMemGB, freeMemGB, cpuCount, platform, arch },
      criticalPaths: [], // populated by context as files are referenced
      gitRemotes,
      tools,
      networkSSID,
    };
  }

  /**
   * Update the baseline with current state (after confirmed changes)
   */
  updateBaseline(changes = {}) {
    const current = this._captureBaseline();
    this.baseline = { ...current, ...changes, updatedAt: new Date().toISOString() };
    this._saveBaseline();
    logger.debug("[EnvProbes] Baseline updated");
  }

  /**
   * Add a critical path to track
   */
  addCriticalPath(filePath) {
    if (!this.baseline) return;
    if (!this.baseline.criticalPaths.includes(filePath)) {
      this.baseline.criticalPaths.push(filePath);
      this._saveBaseline();
    }
  }

  /**
   * Add a git repo to track
   */
  addGitRepo(repoPath, url) {
    if (!this.baseline) return;
    const existing = this.baseline.gitRemotes.find((r) => r.path === repoPath);
    if (existing) {
      existing.url = url;
    } else {
      this.baseline.gitRemotes.push({ path: repoPath, url });
    }
    this._saveBaseline();
  }

  /**
   * Get current state summary for system prompt injection
   */
  getEnvSummary() {
    const results = this.lastResults || this.runAll();
    const ok = results.filter((r) => r.status === ProbeStatus.OK);
    const issues = results.filter((r) => r.status === ProbeStatus.MISMATCH);
    const unavailable = results.filter((r) => r.status === ProbeStatus.UNAVAILABLE);

    return {
      healthy: ok.map((r) => r.probe),
      issues: issues.map((r) => ({ probe: r.probe, detail: r.detail })),
      unavailable: unavailable.map((r) => r.probe),
      lastChecked: new Date().toISOString(),
    };
  }

  /**
   * Format env summary for context injection (compact)
   */
  formatForContext() {
    const summary = this.getEnvSummary();
    if (summary.issues.length === 0 && summary.unavailable.length === 0) {
      return null; // Nothing to inject if all is well
    }

    const lines = ["## ENVIRONMENT STATUS"];
    if (summary.issues.length > 0) {
      lines.push(...summary.issues.map((i) => `- ⚠️ ${i.probe}: ${i.detail}`));
    }
    if (summary.unavailable.length > 0) {
      lines.push(`- Probes not available: ${summary.unavailable.join(", ")}`);
    }
    return lines.join("\n");
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  _saveBaseline() {
    try {
      const dir = path.dirname(this.snapshotPath);
      if (!fsOwner.exists(dir)) fsOwner.mkdirp(dir);
      writeFileAtomicSync(this.snapshotPath, JSON.stringify(this.baseline, null, 2)); /* atomic [ame port 2026-11-01] */
    } catch (err) {
      console.warn("[EnvProbes] Failed to save baseline:", err.message);
    }
  }

  _getFreeDiskGB() {
    // [RUNTIM-07] fs.statfs primary (Node >=18.15, cross-platform, zero child process).
    // wmic was REMOVED in Win11 24H2+ -> probe always failed -> freeDiskGB=0 ->
    // false "Low disk: 0GB" MISMATCH injected every 6h cycle.
    try {
      if (typeof fs.statfsSync === "function") {
        const st = fs.statfsSync(this.userDataPath || ".");
        const gb = (st.bsize * st.bavail) / 1024 / 1024 / 1024;
        if (gb >= 0) return Math.round(gb * 10) / 10;
      }
    } catch (_) { /* expected: statfs unsupported here — fall through to legacy df probe, best-effort */ }
    try {
      if (process.platform !== "win32") {
        const output = execSync("df -k .", { timeout: PROBE_TIMEOUT_MS, windowsHide: true, encoding: "utf8" });
        const lines = output.trim().split("\n");
        if (lines.length >= 2) {
          const parts = lines[1].split(/\s+/);
          const freeKB = parseInt(parts[3], 10) || 0;
          return Math.round((freeKB / 1024 / 1024) * 10) / 10;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  _detectGitRepos() {
    const repos = [];
    const homeDir = os.homedir();
    const checkDirs = [path.join(homeDir, "YOY"), path.join(homeDir, "YOY", "source")];

    for (const dir of checkDirs) {
      try {
        const output = execSync("git remote -v", {
          cwd: dir,
          timeout: PROBE_TIMEOUT_MS, windowsHide: true,
          encoding: "utf8",
          stdio: "pipe",
        });
        const fetchLine = output.split("\n").find((l) => l.includes("fetch"));
        const url = fetchLine ? fetchLine.split(/\s+/)[1] : null;
        if (url) repos.push({ path: dir, url });
      } catch {
        // expected: not a git repo or doesn't exist — optional, skip (not an error)
      }
    }
    return repos;
  }

  _detectTools() {
    const tools = [];
    const checks = [
      { name: "git", check: "git --version" },
      { name: "node", check: "node --version" },
      { name: "python3", check: process.platform === "win32" ? "py --version" : "python3 --version", strict: false }, // [RUNTIM-07] bare python3 hits Store alias on win32
      { name: "ollama", check: "ollama --version", strict: false },
    ];

    for (const tool of checks) {
      try {
        execSync(tool.check, { timeout: PROBE_TIMEOUT_MS, windowsHide: true, stdio: "pipe" });
        tools.push(tool);
      } catch {
        // expected: tool not found — optional, safe to ignore (not all are required)
      }
    }
    return tools;
  }

  _getCurrentSSID() {
    try {
      if (process.platform === "darwin") {
        const output = execSync(
          "/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport -I 2>/dev/null | grep SSID | head -1",
          { timeout: PROBE_TIMEOUT_MS, windowsHide: true, encoding: "utf8" },
        );
        const match = output.match(/SSID:\s*(.+)/);
        return match ? match[1].trim() : null;
      }
      if (process.platform === "win32") {
        const output = execSync("netsh wlan show interfaces", {
          timeout: PROBE_TIMEOUT_MS, windowsHide: true,
          encoding: "utf8",
        });
        const match = output.match(/SSID\s*:\s*(.+)/);
        return match ? match[1].trim() : null;
      }
      // Linux
      try {
        const output = execSync("iwgetid -r", { timeout: PROBE_TIMEOUT_MS, windowsHide: true, encoding: "utf8" });
        return output.trim() || null;
      } catch {
        return null;
      }
    } catch {
      return null;
    }
  }

  _emitMismatches(mismatches) {
    for (const m of mismatches) {
      try {
        memoryEventBus.emit(EventBusEvents.PROBE_ENVIRONMENT, {
          probe: m.probe,
          expected: m.expected,
          actual: m.actual,
          detail: m.detail,
          timestamp: Date.now(),
        });
      } catch (err) {
        console.warn(`[EnvProbes] Failed to emit mismatch for ${m.probe}:`, err.message);
      }
    }
  }
}

module.exports = EnvProbes;
