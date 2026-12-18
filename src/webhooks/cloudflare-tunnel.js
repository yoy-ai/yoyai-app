/**
 * YOY Cloudflare Tunnel Manager
 * Exposes local webhook server (localhost:3847) to the internet via Cloudflare Tunnel
 *
 * Two modes:
 * 1. Quick Tunnel (free, temporary URL — great for testing)
 * 2. Named Tunnel (requires Cloudflare account — permanent subdomain)
 *
 * Usage:
 *   const tunnel = new CloudflareTunnel();
 *   const url = await tunnel.start(); // Returns public URL
 *   tunnel.stop();
 */

const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const logger = require('../runtime/logger.js');
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

class CloudflareTunnel {
  constructor(options = {}) {
    this.port = options.port || 3847;
    this.subdomain = options.subdomain || null; // For named tunnels
    this.process = null;
    this.publicUrl = null;
    this.running = false;
    this.onUrl = options.onUrl || null; // Callback when URL is ready
    this.onError = options.onError || null;
    this.binaryPath = null;
  }

  /**
   * Find or download cloudflared binary
   */
  async findBinary() {
    // Check common locations
    const platform = os.platform();
    const arch = os.arch();

    const possiblePaths = [];

    if (platform === "win32") {
      possiblePaths.push(
        "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
        "C:\\Program Files\\cloudflared\\cloudflared.exe",
        path.join(process.env.LOCALAPPDATA || "", "cloudflared", "cloudflared.exe"),
        path.join(process.env.APPDATA || "", "yoyai", "cloudflared.exe"),
        path.join(os.homedir(), "cloudflared.exe"),
        "cloudflared.exe", // In PATH
        path.join(__dirname, "..", "..", "cloudflared.exe"),
      );
    } else if (platform === "darwin") {
      possiblePaths.push(
        "/usr/local/bin/cloudflared",
        "/opt/homebrew/bin/cloudflared",
        path.join(os.homedir(), "cloudflared"),
        "cloudflared", // In PATH
      );
    } else {
      possiblePaths.push(
        "/usr/local/bin/cloudflared",
        "/usr/bin/cloudflared",
        path.join(os.homedir(), "cloudflared"),
        "cloudflared",
      );
    }

    for (const p of possiblePaths) {
      try {
        if (fs.existsSync(p)) {
          this.binaryPath = p;
          logger.debug(`[Tunnel] Found cloudflared at: ${p}`);
          return p;
        }
      } catch (e) {
        /* best-effort: path probe can fail on permission errors; continue to next candidate location */
      }
    }

    // Try to find in PATH
    try {
      const { execSync } = require("child_process");
      const which = platform === "win32" ? "where cloudflared" : "which cloudflared";
      const result = execSync(which, { encoding: "utf8" }).trim();
      if (result) {
        this.binaryPath = result.split("\n")[0].trim();
        logger.debug(`[Tunnel] Found cloudflared in PATH: ${this.binaryPath}`);
        return this.binaryPath;
      }
    } catch (e) {
      /* expected: cloudflared not in PATH — caller falls back to download() */
    }

    return null;
  }

  /**
   * Get download URL for cloudflared
   */
  getDownloadUrl() {
    const platform = os.platform();
    const arch = os.arch();
    const base = "https://github.com/cloudflare/cloudflared/releases/latest/download";

    if (platform === "win32") {
      return arch === "x64" ? `${base}/cloudflared-windows-amd64.exe` : `${base}/cloudflared-windows-386.exe`;
    } else if (platform === "darwin") {
      return arch === "arm64" ? `${base}/cloudflared-darwin-arm64.tgz` : `${base}/cloudflared-darwin-amd64.tgz`;
    } else {
      return arch === "x64" ? `${base}/cloudflared-linux-amd64` : `${base}/cloudflared-linux-arm64`;
    }
  }

  /**
   * Download cloudflared binary
   */
  async download() {
    const url = this.getDownloadUrl();
    const platform = os.platform();
    const destDir = path.join(process.env.APPDATA || os.homedir(), "yoyai");
    const destFile = platform === "win32" ? "cloudflared.exe" : "cloudflared";
    const destPath = path.join(destDir, destFile);

    logger.debug(`[Tunnel] Downloading cloudflared from ${url}...`);

    try {
      if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

      const response = await fetch(url, { signal: AbortSignal.timeout(60000) }); // no timeout = hang forever
      if (!response.ok) throw new Error(`Download failed: ${response.status}`);

      const buffer = Buffer.from(await response.arrayBuffer());
      writeFileAtomicSync(destPath, buffer); /* atomic [ame port 2026-11-01] */

      // Make executable on Unix
      if (platform !== "win32") {
        fs.chmodSync(destPath, 0o755);
      }

      this.binaryPath = destPath;
      logger.debug(`[Tunnel] Downloaded cloudflared to ${destPath}`);
      return destPath;
    } catch (e) {
      console.error(`[Tunnel] Download failed: ${e.message}`);
      throw e;
    }
  }

  /**
   * Start Quick Tunnel (free, temporary URL)
   * No Cloudflare account needed!
   */
  async startQuickTunnel() {
    if (!this.binaryPath) {
      this.binaryPath = await this.findBinary();
      if (!this.binaryPath) {
        await this.download();
      }
    }

    return new Promise((resolve, reject) => {
      logger.debug(`[Tunnel] Starting quick tunnel on port ${this.port}...`);

      this.process = spawn(this.binaryPath, ["tunnel", "--url", `http://localhost:${this.port}`], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true, // no console flash on Windows
      });

      let resolved = false;
      // Startup guard (single owner: _armStartupGuard): 30s, armed up-front.
      const settleGuard = CloudflareTunnel._armStartupGuard(30000, () => {
        if (!resolved) {
          this.stop();
          reject(new Error("Tunnel startup timed out (30s)"));
        }
      });

      const handleOutput = (data) => {
        const line = data.toString();
        // Quick tunnel URL appears in stderr as: "https://xxxx-xxxx-xxxx.trycloudflare.com"
        const urlMatch = line.match(/(https:\/\/[a-z0-9-]+\.trycloudflare\.com)/);
        if (urlMatch && !resolved) {
          this.publicUrl = urlMatch[1];
          this.running = true;
          resolved = true;
          settleGuard();
          logger.debug(`[Tunnel] ✅ Public URL: ${this.publicUrl}`);
          if (this.onUrl) this.onUrl(this.publicUrl);
          resolve(this.publicUrl);
        }
      };

      this.process.stdout.on("data", handleOutput);
      this.process.stderr.on("data", handleOutput);

      this.process.on("error", (err) => {
        console.error(`[Tunnel] Process error: ${err.message}`);
        settleGuard();
        if (!resolved) reject(err);
      });

      this.process.on("exit", (code) => {
        this.running = false;
        this.publicUrl = null;
        settleGuard();
        logger.debug(`[Tunnel] Process exited with code ${code}`);
        if (!resolved) reject(new Error(`cloudflared exited with code ${code}`));
      });

    });
  }

  /**
   * Start Named Tunnel (requires Cloudflare account + login)
   * Provides permanent subdomain like webhook.yoyai.io
   */
  async startNamedTunnel(tunnelName) {
    if (!this.binaryPath) {
      this.binaryPath = await this.findBinary();
      if (!this.binaryPath) await this.download();
    }

    return new Promise((resolve, reject) => {
      logger.debug(`[Tunnel] Starting named tunnel "${tunnelName}" on port ${this.port}...`);

      this.process = spawn(this.binaryPath, ["tunnel", "run", tunnelName], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });

      let resolved = false;
      // Same guard contract as quick-tunnel (owner: _armStartupGuard), 60s.
      const settleGuard = CloudflareTunnel._armStartupGuard(60000, () => {
        if (!resolved) {
          this.stop();
          reject(new Error("Named tunnel timeout (60s)"));
        }
      });

      this.process.stderr.on("data", (data) => {
        const line = data.toString();
        if (line.includes("Connection") && line.includes("registered") && !resolved) {
          this.running = true;
          resolved = true;
          settleGuard();
          this.publicUrl = this.subdomain || `https://${tunnelName}.yoyai.io`;
          logger.debug(`[Tunnel] ✅ Named tunnel running: ${this.publicUrl}`);
          if (this.onUrl) this.onUrl(this.publicUrl);
          resolve(this.publicUrl);
        }
      });

      this.process.on("error", (err) => {
        settleGuard();
        if (!resolved) reject(err);
      });

      this.process.on("exit", (code) => {
        this.running = false;
        settleGuard();
        if (!resolved) reject(new Error(`Named tunnel exited: ${code}`));
      });

    });
  }

  /**
   * Single owner of the startup-guard timer (quick 30s / named 60s): arms an
   * unref'd timeout up-front; every settle path must call the returned settle().
   * Replaces two verbatim-identical settleTimer closures (sonarjs/no-identical-functions).
   */
  static _armStartupGuard(ms, onTimeout) {
    let timer = setTimeout(onTimeout, ms);
    if (timer.unref) timer.unref();
    return () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
  }

  /**
   * Stop the tunnel process.
   * Returns { ok: true } when the tunnel is gone, { ok: false, reason } when the
   * signal could not be delivered (child_process.kill() returns false for a
   * process that is alive but not killable). Callers MUST read this: a failed
   * stop reported as success leaves the public URL open while the UI says
   * "Not running". (W67-stopTunnel-guard, 2026-11-25)
   */
  stop() {
    if (this.process) {
      let signalled = true;
      try {
        signalled = this.process.kill() !== false;
      } catch (e) {
        return { ok: false, reason: (e && e.message) || String(e) };
      }
      if (!signalled) {
        this.running = true; // it is still up — do not lie about state
        return { ok: false, reason: "tunnel process did not accept the stop signal" };
      }
      this.process = null;
    }
    this.running = false;
    this.publicUrl = null;
    logger.debug("[Tunnel] Stopped");
    return { ok: true };
  }

  /**
   * Get current status
   */
  getStatus() {
    return {
      running: this.running,
      publicUrl: this.publicUrl,
      port: this.port,
      binary: this.binaryPath || null,
    };
  }
}

module.exports = { CloudflareTunnel };
