/**
 * ActionVerifier — YOY Desktop Automation Verify Loop
 *
 * Phase 2 of World-Class Automation Plan.
 * Provides pre-action screenshot → post-action screenshot → comparison → retry.
 *
 * Flow:
 *   1. verifier.captureBefore(action)  → takes silent screenshot
 *   2. execute the action (click, type, etc.)
 *   3. verifier.captureAfter()          → takes post-action screenshot
 *   4. verifier.verify()                → compares screenshots
 *   5. If no meaningful change detected → retry with offset (up to maxRetries)
 *
 * Uses sharp for fast pixel-level comparison (already in deps).
 * Threshold-based: only reports "changed" if > threshold% of pixels differ.
 * This avoids false negatives from minor anti-aliasing or cursor blink changes.
 *
 * License: YOY Proprietary
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { getPath } = require("../runtime/paths");
const sharp = require("sharp");
const logger = require("../runtime/logger.js");

// ── Configuration ──────────────────────────────────────────────────────────
const DEFAULT_CONFIG = {
  enabled: true,
  maxRetries: 2, // Max retry attempts if no change detected
  changeThresholdPercent: 0.5, // % of pixels that must differ to count as "changed"
  screenshotDelayMs: 300, // Wait after action before post-screenshot (let UI settle)
  retryOffsetPx: 5, // Pixel offset for retry clicks
  compareScaleWidth: 320, // Downscale to this width for fast comparison
  saveDebugScreenshots: false, // Keep before/after screenshots for debugging
};

class ActionVerifier {
  /**
   * @param {object} options
   * @param {object} options.config — Override default config
   * @param {function} options.takeScreenshot — Function that takes a screenshot and returns { path }
   * @param {object} [options.safetyManager] — DesktopSafetyManager instance (optional)
   */
  constructor(options = {}) {
    this.config = { ...DEFAULT_CONFIG, ...(options.config || {}) };
    this._takeScreenshot = options.takeScreenshot || null;
    this._safetyManager = options.safetyManager || null;

    // ── State ──
    this._beforeScreenshotPath = null;
    this._afterScreenshotPath = null;
    this._currentAction = null;
    this._retryCount = 0;
    this._lastVerifyResult = null;

    // ── Stats ──
    this._stats = {
      totalVerified: 0,
      changes: 0,
      noChanges: 0,
      retries: 0,
      maxRetriesHit: 0,
    };

    // Ensure temp directory exists
    this._tempDir = path.join(getPath("projects", path.join(os.homedir(), ".yoy-data")), "verify-temp");
    try {
      if (!fs.existsSync(this._tempDir)) fs.mkdirSync(this._tempDir, { recursive: true });
    } catch (_) {
      // expected — projects dir unavailable; os.tmpdir() is the documented degrade path; non-fatal; safe to ignore
      this._tempDir = path.join(os.tmpdir(), "yoy-verify");
      if (!fs.existsSync(this._tempDir)) fs.mkdirSync(this._tempDir, { recursive: true });
    }
  }

  // ============================================
  // MAIN API
  // ============================================

  /**
   * Capture a "before" screenshot. Call BEFORE the action.
   * @param {object} action — { type: 'click'|'type'|'press_key', x, y, text, key }
   * @returns {Promise<{captured: boolean, path: string|null}>}
   */
  async captureBefore(action = {}) {
    if (!this.config.enabled || !this._takeScreenshot) {
      return { captured: false, path: null };
    }

    // If safety is paused, skip verification
    if (this._safetyManager?.isPaused()) {
      return { captured: false, path: null };
    }

    try {
      this._currentAction = action;
      this._retryCount = 0;

      const result = await this._takeSilentScreenshot("before");
      const p = result && result.path ? result.path : null;
      this._beforeScreenshotPath = p;
      if (!p) {
        // Nothing was actually captured — do not report a false success.
        return { captured: false, path: null };
      }
      return { captured: true, path: p };
    } catch (e) {
      console.warn("[ActionVerifier] Before-capture failed:", e.message);
      return { captured: false, path: null };
    }
  }

  /**
   * Capture an "after" screenshot. Call AFTER the action.
   * @param {number} [delayMs] — Override post-action delay
   * @returns {Promise<{captured: boolean, path: string|null}>}
   */
  async captureAfter(delayMs) {
    if (!this.config.enabled || !this._beforeScreenshotPath) {
      return { captured: false, path: null };
    }

    if (this._safetyManager?.isPaused()) {
      return { captured: false, path: null };
    }

    try {
      // Wait for UI to settle after action
      const waitMs = delayMs || this.config.screenshotDelayMs;
      await new Promise((r) => setTimeout(r, waitMs));

      const result = await this._takeSilentScreenshot("after");
      const p = result && result.path ? result.path : null;
      this._afterScreenshotPath = p;
      if (!p) {
        return { captured: false, path: null };
      }
      return { captured: true, path: p };
    } catch (e) {
      console.warn("[ActionVerifier] After-capture failed:", e.message);
      return { captured: false, path: null };
    }
  }

  /**
   * Compare before and after screenshots to verify the action had effect.
   * @returns {Promise<{changed: boolean, changePercent: number, shouldRetry: boolean, retryAttempt: number}>}
   */
  async verify() {
    this._stats.totalVerified++;

    if (!this._beforeScreenshotPath || !this._afterScreenshotPath) {
      // Can't verify — assume it worked
      this._lastVerifyResult = {
        changed: true,
        changePercent: -1,
        shouldRetry: false,
        retryAttempt: this._retryCount,
        reason: "No screenshots to compare",
      };
      return this._lastVerifyResult;
    }

    try {
      const changePercent = await this._compareScreenshots(this._beforeScreenshotPath, this._afterScreenshotPath);

      const changed = changePercent >= this.config.changeThresholdPercent;
      const shouldRetry = !changed && this._retryCount < this.config.maxRetries;

      if (changed) {
        this._stats.changes++;
      } else {
        this._stats.noChanges++;
        if (shouldRetry) {
          this._stats.retries++;
          this._retryCount++;
        } else if (this._retryCount >= this.config.maxRetries) {
          this._stats.maxRetriesHit++;
        }
      }

      this._lastVerifyResult = {
        changed,
        changePercent: Math.round(changePercent * 100) / 100,
        shouldRetry,
        retryAttempt: this._retryCount,
        maxRetries: this.config.maxRetries,
      };

      logger.debug(
        `[ActionVerifier] ${changed ? "✅" : "⚠️"} Action ${this._currentAction?.type || "?"} — ` +
          `${changed ? "changed" : "no change"} (${changePercent.toFixed(2)}% pixels) ` +
          `${shouldRetry ? `— retry ${this._retryCount}/${this.config.maxRetries}` : ""}`,
      );

      // Clean up temp screenshots unless debug mode
      if (!this.config.saveDebugScreenshots) {
        this._cleanupScreenshots();
      }

      return this._lastVerifyResult;
    } catch (e) {
      console.warn("[ActionVerifier] Verify failed:", e.message);
      this._lastVerifyResult = {
        changed: true, // Assume success on error
        changePercent: -1,
        shouldRetry: false,
        retryAttempt: this._retryCount,
        reason: `Verify error: ${e.message}`,
      };
      return this._lastVerifyResult;
    }
  }

  /**
   * Get offset coordinates for a retry attempt.
   * Applies a small offset to avoid clicking the exact same spot.
   * @param {number} x — Original x
   * @param {number} y — Original y
   * @returns {{x: number, y: number, attempt: number}}
   */
  getRetryOffset(x, y) {
    const offset = this.config.retryOffsetPx;
    // Spiral pattern: attempt 1 = right, attempt 2 = down-left
    const offsets = [
      { dx: offset, dy: 0 }, // 1: shift right
      { dx: -offset, dy: offset }, // 2: shift down-left
    ];
    const idx = Math.max(0, Math.min(this._retryCount - 1, offsets.length - 1));
    const o = offsets[idx];
    return {
      x: Math.round(x + o.dx),
      y: Math.round(y + o.dy),
      attempt: this._retryCount,
    };
  }

  /**
   * Reset for next action. Call after verify is complete.
   */
  reset() {
    this._beforeScreenshotPath = null;
    this._afterScreenshotPath = null;
    this._currentAction = null;
    // Don't reset _retryCount here — it's managed per action sequence
  }

  /**
   * Get verification stats.
   * @returns {object}
   */
  getStats() {
    return { ...this._stats };
  }

  /**
   * Get the last verify result.
   * @returns {object|null}
   */
  getLastResult() {
    return this._lastVerifyResult;
  }

  // ============================================
  // SCREENSHOT COMPARISON ENGINE
  // ============================================

  /**
   * Compare two screenshots by downscaling and doing pixel diff.
   * @param {string} beforePath
   * @param {string} afterPath
   * @returns {Promise<number>} Change percentage (0 = identical, 100 = completely different)
   * @private
   */
  async _compareScreenshots(beforePath, afterPath) {
    const width = this.config.compareScaleWidth;

    // Downscale both images to same size for fast comparison
    const [beforeBuf, afterBuf] = await Promise.all([
      sharp(beforePath).resize(width).grayscale().raw().toBuffer(),
      sharp(afterPath).resize(width).grayscale().raw().toBuffer(),
    ]);

    if (beforeBuf.length !== afterBuf.length) {
      // Different dimensions after resize — shouldn't happen, but handle gracefully
      console.warn("[ActionVerifier] Buffer size mismatch — returning 50% change estimate");
      return 50;
    }

    // [W11-DHASH 2026-10-16] Perceptual hash pre-gate: compute 64-bit dHash
    // for both frames FIRST. Identical hashes (Hamming 0) = pixel-identical
    // (mostly) -> short-circuit to 0% without the full pixel loop. Large
    // Hamming distance -> skip straight to diff loop. dHash is computed on
    // the SAME downscaled buffers (zero extra sharp calls) and gives callers
    // a structural-similarity signal alongside the raw pixel percentage —
    // catches "same layout, different text" changes that byte-compare sees
    // but low pixel-diff percentages hide.
    const dHash = (buf, w) => {
      // buf is grayscale raw at (w x h); rows = buf.length / w
      const h = Math.floor(buf.length / w);
      // 9x8 grid dHash: compare adjacent horizontal pixels
      const gw = 9,
        gh = 8;
      let bits = 0n;
      for (let y = 0; y < gh; y++) {
        const sy = Math.floor((y * h) / gh);
        for (let x = 0; x < gw - 1; x++) {
          const left = buf[sy * w + Math.floor((x * w) / (gw - 1))];
          const right = buf[sy * w + Math.floor(((x + 1) * w) / (gw - 1))];
          bits = (bits << 1n) | (left > right ? 1n : 0n);
        }
      }
      return bits;
    };
    const hamming = (a, b) => {
      let x = a ^ b,
        c = 0n;
      while (x) {
        c += x & 1n;
        x >>= 1n;
      }
      return Number(c);
    };
    const h1 = dHash(beforeBuf, width);
    const h2 = dHash(afterBuf, width);
    const dist = hamming(h1, h2);
    this._lastDHash = { before: h1.toString(16), after: h2.toString(16), hamming: dist, bits: 64 };
    // NOTE: dHash is a gradient/edge hash — two uniform images of different
    // brightness (e.g. solid black vs solid white) both hash to all-zero bits,
    // so a zero hamming distance does NOT prove the images are unchanged.
    // Confirm with a mean-luminance check before short-circuiting the pixel loop.
    if (dist === 0) {
      let sumAbsDiff = 0;
      for (let i = 0; i < beforeBuf.length; i++) {
        sumAbsDiff += Math.abs(beforeBuf[i] - afterBuf[i]);
      }
      const meanAbsDiff = sumAbsDiff / beforeBuf.length;
      if (meanAbsDiff <= 15) {
        // Truly identical (or anti-aliasing noise only) — treat as unchanged
        return 0;
      }
    }

    // Pixel-by-pixel diff with threshold (ignore minor anti-aliasing)
    const pixelThreshold = 15; // 0-255, ignore differences below this
    let diffPixels = 0;
    const totalPixels = beforeBuf.length;

    for (let i = 0; i < totalPixels; i++) {
      if (Math.abs(beforeBuf[i] - afterBuf[i]) > pixelThreshold) {
        diffPixels++;
      }
    }

    return (diffPixels / totalPixels) * 100;
  }

  /**
   * [W11-DHASH] Get the last perceptual-hash comparison (hex hashes + Hamming).
   * Exposed for logging/debugging — structural similarity complements raw %.
   */
  get lastDHashComparison() {
    return this._lastDHash || null;
  }

  // ============================================
  // INTERNAL HELPERS
  // ============================================

  /**
   * Take a silent screenshot (no approval gate, no notification).
   * @param {"before"|"after"} label
   * @returns {Promise<{path: string}>}
   * @private
   */
  async _takeSilentScreenshot(label) {
    const timestamp = Date.now();

    // ── Dependency-injection contract ──
    // If a takeScreenshot callback was injected, use it FIRST — it is the
    // caller's canonical capture path (handles permissions + storage).
    // nut.js direct capture is only a fallback when no callback exists.
    if (this._takeScreenshot) {
      try {
        const result = await this._takeScreenshot();
        if (result?.path && fs.existsSync(result.path)) {
          return { path: result.path };
        }
      } catch (e) {
        // expected — injected screenshot callback failed; nut.js fallback below is the documented degrade path; non-fatal; safe to ignore
        if (global.YOY_DEBUG)
          console.warn(
            "[ActionVerifier] injected screenshot callback failed:",
            e?.message ? e.message : String(e).slice(0, 80),
          );
      }
    }

    // Fallback: direct nut.js capture (no callback provided)
    try {
      let nutScreen = null;
      try {
        const nutjs = require("@nut-tree/nut-js"); // Premium first
        nutScreen = nutjs.screen;
      } catch {
        // optional — @nut-tree/nut-js premium unavailable; fork fallback is expected; safe to ignore
        try {
          const nutjs = require("@nut-tree-fork/nut-js"); // Fork fallback
          nutScreen = nutjs.screen;
        } catch {
          /* optional — fork unavailable too; nutScreen stays null and verify degrades to skip; safe to ignore */
          if (global.YOY_DEBUG)
            console.warn(
              "[ActionVerifier] nut.js fork unavailable too; premium+fork require failed; verify degrades to skip",
            );
        }
      }

      // Linux with neither DISPLAY nor WAYLAND_DISPLAY (a headless CI runner)
      // has nothing to capture from: nutScreen.capture() dies with SIGSEGV
      // there, at call time, and a signal is not catchable by the try/catch
      // around it, so the whole process goes down. Degrade BEFORE the call.
      // macOS and Windows always have a display server and are untouched.
      // optional — no display to capture from; {path:null} downstream makes verify skip (documented degrade); non-fatal; safe to ignore
      if (nutScreen && !this._hasDisplayToCapture()) {
        if (global.YOY_DEBUG) console.warn("[ActionVerifier] no display to capture from; verify degrades to skip");
        return { path: null };
      }

      if (nutScreen) {
        nutScreen.config.resourceDirectory = this._tempDir;
        const capturedPath = await nutScreen.capture(`verify_${label}_${timestamp}`);
        // nut.js may save to a different path — check
        if (fs.existsSync(capturedPath)) {
          return { path: capturedPath };
        }
      }
    } catch (e) {
      // expected — nut.js fallback capture failed; {path:null} downstream makes verify skip (documented degrade); non-fatal; safe to ignore
      if (global.YOY_DEBUG)
        console.warn(
          "[ActionVerifier] nut.js fallback capture failed:",
          e?.message ? e.message : String(e).slice(0, 80),
        );
    }

    // Last resort: create a dummy path (verify will skip)
    return { path: null };
  }

  /**
   * Is there a display the nut.js fallback could capture from?
   * Only Linux can run without one; macOS and Windows always have a display
   * server, so their behaviour is decided here exactly as before.
   * @returns {boolean}
   * @private
   */
  _hasDisplayToCapture() {
    if (process.platform !== "linux") return true;
    return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  }

  /**
   * Clean up temporary screenshots.
   * @private
   */
  _cleanupScreenshots() {
    for (const p of [this._beforeScreenshotPath, this._afterScreenshotPath]) {
      if (p && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch (_) {
          if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
        }
      }
    }
  }
}

module.exports = { ActionVerifier };
