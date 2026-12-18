/**
 * DesktopSafetyManager — YOY Desktop Automation Safety Override (v2)
 *
 * Redesigned with smart auto-resume:
 * 1. ESC Key Override — global hotkey pauses/resumes automation instantly
 * 2. Mouse Fight Detection — detects user fighting mouse, auto-pauses then auto-resumes
 *    - On fight: pause 3 seconds (countdown)
 *    - If no more fighting during countdown → auto-resume
 *    - If user keeps fighting → reset timer (keep waiting)
 *    - After 3 failed auto-resume attempts → full pause (manual Cmd+Shift+Esc needed)
 * 3. Speed Limiter — minimum configurable delay between actions (Slow/Normal/Fast presets)
 * 4. Abort tracking — counts automation actions for recovery
 *
 * Usage:
 *   const safety = new DesktopSafetyManager({ mainWindow });
 *   if (safety.isPaused()) return { blocked: true, reason: '...' };
 *   await safety.enforceDelay();
 *   await safety.trackMouseMove(x, y);
 *   await safety.verifyMousePosition(x, y);
 */

const { globalShortcut, Notification } = require("electron");
const path = require("path");
const logger = require("../runtime/logger.js");

// ── Configuration ──────────────────────────────────────────────────────────
// [W1212 popup-hardening] top-left y below this is the macOS menu bar (Spotlight / menu extras);
// see verifyMousePosition(). nut.js uses a top-left origin in points.
const MENU_BAR_PX = 20;

const DEFAULT_CONFIG = {
  // Speed limiter — presets in ms
  minActionDelayMs: 500, // Minimum ms between automation actions

  // Mouse fight detection
  mouseFightThresholdPx: 30, // Pixels of unexpected movement = fight detected
  mouseFightCheckDelayMs: 150, // Wait after move before checking position
  menuBarPx: MENU_BAR_PX, // [W1212] see verifyMousePosition()

  // Smart auto-resume (NEW v2 design)
  autoResumeMs: 3000, // Wait this long after pause before auto-resuming
  autoResumeMaxRetries: 3, // After N failed auto-resumes, require manual unblock

  pauseOnEscape: true, // ESC key triggers pause
  showNotificationOnPause: true, // Show OS notification when paused
};

class DesktopSafetyManager {
  // [W1212] static so a test can read the constant without an instance; the module surface stays
  // `{ DesktopSafetyManager }` (locked by W1110-A96-6).
  static MENU_BAR_PX = 20;
  /**
   * @param {object} options
   * @param {Electron.BrowserWindow} options.mainWindow — YOY main window
   * @param {object} [options.config] — Override default config
   * @param {function} [options.onPause] — Called when automation is paused
   * @param {function} [options.onResume] — Called when automation is resumed
   * @param {function} [options.onAbort] — Called when automation is fully stopped
   */
  constructor(options = {}) {
    this.mainWindow = options.mainWindow || null;
    this.config = { ...DEFAULT_CONFIG, ...(options.config || {}) };
    this.onPause = options.onPause || null;
    this.onResume = options.onResume || null;
    this.onAbort = options.onAbort || null;

    // ── State ──
    this._paused = false;
    this._abortReason = null;
    this._lastActionTime = 0;
    this._lastExpectedPosition = null;
    this._totalActions = 0;
    this._isEscRegistered = false;

    // ── Mouse fight tracking ──
    this._consecutiveFights = 0;
    this._autoResumeTimer = null;
    this._autoResumeRetryCount = 0;
    this._pauseReason = null;

    // Track whether automation is currently in an active session
    this._sessionActive = false;
    this._sessionStartTime = null;
  }

  // ============================================
  // ESC KEY OVERRIDE
  // ============================================

  /**
   * Register the ESC key as a global shortcut to pause/resume automation.
   * Call once during app startup.
   * @returns {boolean} Whether registration succeeded
   */
  registerEscapeOverride() {
    if (!this.config.pauseOnEscape) return false;
    if (this._isEscRegistered) return true;

    try {
      const success = globalShortcut.register("CommandOrControl+Shift+Escape", () => {
        if (this._paused) {
          this.resume("User pressed resume (Cmd+Shift+Esc)");
        } else {
          this.pause("User pressed emergency stop (Cmd+Shift+Esc)", { manual: true });
        }
      });

      if (success) {
        this._isEscRegistered = true;
        logger.debug("[DesktopSafety] ESC override registered (Cmd/Ctrl+Shift+Esc)");
      } else {
        console.warn("[DesktopSafety] ESC shortcut registration failed — key may be in use");
      }
      return success;
    } catch (e) {
      console.error("[DesktopSafety] ESC override registration error:", e.message);
      return false;
    }
  }

  /**
   * Unregister the ESC override. Call on app quit.
   */
  unregisterEscapeOverride() {
    if (this._isEscRegistered) {
      globalShortcut.unregister("CommandOrControl+Shift+Escape");
      this._isEscRegistered = false;
    }
  }

  // ============================================
  // PAUSE / RESUME / ABORT
  // ============================================

  /**
   * Single owner for every renderer safety event: the mainWindow guard and the
   * Date.now() timestamp used to be copy-pasted at all four send sites.
   * @private
   */
  _emit(event, payload) {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return false;
    this.mainWindow.webContents.send(event, { timestamp: Date.now(), ...payload });
    return true;
  }

  /**
   * Single owner for OS notifications: the try/catch shim was duplicated verbatim
   * at both call sites. A notification must never break the safety state machine.
   * @private
   */
  _notify(title, body) {
    try {
      new Notification({ title, body, silent: false }).show();
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }

  /**
   * Pause all automation.
   * @param {string} reason — Why the pause was triggered
   * @param {object} [opts] — { manual: true } for user-initiated pause (no auto-resume)
   */
  pause(reason = "User requested", opts = {}) {
    const wasPaused = this._paused;
    this._paused = true;
    this._pauseReason = reason;
    this._abortReason = reason;

    logger.debug(`[DesktopSafety] ⏸️ AUTOMATION PAUSED: ${reason}`);

    // Cancel any existing auto-resume timer
    if (this._autoResumeTimer) {
      clearTimeout(this._autoResumeTimer);
      this._autoResumeTimer = null;
    }

    // Notify renderer (chatroom + floating indicator)
    this._emit("automation-safety-paused", {
      reason,
      totalActions: this._totalActions,
      manual: !!opts.manual,
      autoResumeMs: opts.manual ? 0 : this.config.autoResumeMs,
    });

    // Show OS notification (only on first pause, not on timer resets)
    if (this.config.showNotificationOnPause && !wasPaused) {
      this._notify(
        "YOY Automation Paused",
        opts.manual
          ? `Reason: ${reason}. Press Cmd+Shift+Esc to resume.`
          : `Reason: ${reason}. Will auto-resume in ${this.config.autoResumeMs / 1000}s if you stop moving the mouse.`,
      );
    }

    // Start auto-resume timer (only for non-manual pauses)
    if (!opts.manual) {
      this._startAutoResumeTimer();
    }

    if (this.onPause) this.onPause(reason);
  }

  /**
   * Start the auto-resume countdown timer.
   * When it fires, checks if mouse is still being fought.
   * If clear → auto-resume. If still fighting → reset timer.
   * After maxRetries failed attempts → escalate to manual pause.
   * @private
   */
  _startAutoResumeTimer() {
    this._autoResumeRetryCount++;

    // If we've exceeded max auto-resume attempts, escalate to manual pause
    if (this._autoResumeRetryCount > this.config.autoResumeMaxRetries) {
      logger.debug(
        `[DesktopSafety] ⏸️ Max auto-resume attempts (${this.config.autoResumeMaxRetries}) exceeded — manual resume required`,
      );

      // Re-notify with manual instructions
      this._emit("automation-safety-paused", {
        reason: `Mouse fight continues — manual resume required. Press Cmd+Shift+Esc to resume.`,
        manual: true,
        autoResumeMs: 0,
      });

      this._notify(
        "YOY Automation Paused — Manual Resume Needed",
        "Mouse fight continues. Press Cmd+Shift+Esc to resume manually.",
      );
      return;
    }

    logger.debug(
      `[DesktopSafety] ⏳ Auto-resume timer started (${this.config.autoResumeMs}ms, attempt ${this._autoResumeRetryCount}/${this.config.autoResumeMaxRetries})`,
    );

    this._autoResumeTimer = setTimeout(() => {
      this._autoResumeTimer = null;

      // Check if mouse is still being fought (compare position to last expected)
      if (this._lastExpectedPosition) {
        this._checkStillFighting().then((stillFighting) => {
          if (stillFighting) {
            // User still fighting — reset timer and wait again
            logger.debug("[DesktopSafety] ⏳ Still fighting — resetting auto-resume timer");
            this._startAutoResumeTimer();
          } else {
            // Mouse is calm — auto-resume!
            logger.debug("[DesktopSafety] ▶️ Auto-resume: mouse is calm, resuming automation");
            this.resume("Auto-resumed — mouse fight stopped");
          }
        });
      } else {
        // No position to check — just resume
        logger.debug("[DesktopSafety] ▶️ Auto-resume: no position to check, resuming");
        this.resume("Auto-resumed — pause timeout elapsed");
      }
    }, this.config.autoResumeMs);
  }

  /**
   * Check if the mouse is still being actively moved by the user.
   * Compares current position against expected position.
   * @returns {Promise<boolean>} true if still fighting
   * @private
   */
  async _checkStillFighting() {
    if (!this._lastExpectedPosition) return false;

    let actual = null;
    try {
      actual = await this._getNativeMousePosition();
    } catch (e) {
      return false; // Can't check — assume calm
    }

    if (!actual) return false;

    const dx = Math.abs(actual.x - this._lastExpectedPosition.x);
    const dy = Math.abs(actual.y - this._lastExpectedPosition.y);
    const distance = Math.sqrt(dx * dx + dy * dy);

    return distance > this.config.mouseFightThresholdPx;
  }

  /**
   * Resume automation after a pause.
   * @param {string} reason — Why automation was resumed
   */
  resume(reason = "User requested") {
    const wasPaused = this._paused;

    // Cancel any pending auto-resume timer
    if (this._autoResumeTimer) {
      clearTimeout(this._autoResumeTimer);
      this._autoResumeTimer = null;
    }

    this._paused = false;
    this._abortReason = null;
    this._pauseReason = null;
    this._consecutiveFights = 0;
    this._autoResumeRetryCount = 0;

    logger.debug(`[DesktopSafety] ▶️ AUTOMATION RESUMED: ${reason}`);

    // Notify renderer
    this._emit("automation-safety-resumed", { reason });

    if (wasPaused && this.onResume) this.onResume(reason);
  }

  /**
   * Full abort — stop the current automation session entirely.
   * Called when user clicks "Stop" on the floating indicator.
   * @param {string} reason
   */
  abort(reason = "User stopped") {
    // Cancel any pending auto-resume timer
    if (this._autoResumeTimer) {
      clearTimeout(this._autoResumeTimer);
      this._autoResumeTimer = null;
    }

    this._paused = true;
    this._abortReason = reason;
    this._sessionActive = false;
    this._consecutiveFights = 0;
    this._autoResumeRetryCount = 0;

    logger.debug(`[DesktopSafety] 🛑 AUTOMATION ABORTED: ${reason}`);

    this._emit("automation-safety-aborted", { reason, totalActions: this._totalActions });

    if (this.onAbort) this.onAbort(reason);
  }

  /**
   * Check if automation is currently paused.
   * @returns {boolean}
   */
  isPaused() {
    return this._paused;
  }

  /**
   * Get the reason for the current pause (if any).
   * @returns {string|null}
   */
  getPauseReason() {
    return this._abortReason || this._pauseReason;
  }

  // ============================================
  // SPEED LIMITER
  // ============================================

  /**
   * Enforce minimum delay between automation actions.
   * Call BEFORE every desktop tool execution.
   * @returns {Promise<void>}
   */
  async enforceDelay() {
    const now = Date.now();
    const elapsed = now - this._lastActionTime;
    const minDelay = this.config.minActionDelayMs;

    if (elapsed < minDelay) {
      const waitMs = minDelay - elapsed;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    this._lastActionTime = Date.now();
    this._totalActions++;
  }

  /**
   * Update the minimum action delay.
   * @param {number} ms — Minimum milliseconds between actions
   */
  setActionDelay(ms) {
    this.config.minActionDelayMs = Math.max(100, Math.min(5000, ms));
  }

  // ============================================
  // MOUSE FIGHT DETECTION
  // ============================================

  /**
   * Record the expected mouse position BEFORE an automation move.
   * Call before mouse_move or mouse_click.
   * @param {number} x
   * @param {number} y
   */
  trackMouseExpectation(x, y) {
    this._lastExpectedPosition = { x: Math.round(x), y: Math.round(y) };
  }

  /**
   * Verify the mouse ended up where we expected after a move.
   * If the user moved it (fighting control), pause automation.
   * The pause will auto-resume after a few seconds if the user stops fighting.
   *
   * Uses nut.js or native platform methods to get the actual position.
   *
   * @param {number} expectedX — The x we moved to
   * @param {number} expectedY — The y we moved to
   * @returns {Promise<{ok: boolean, fight: boolean, actual: {x,y}|null}>}
   */
  async verifyMousePosition(expectedX, expectedY) {
    const expected = { x: Math.round(expectedX), y: Math.round(expectedY) };
    this._lastExpectedPosition = expected;

    // [W1212 popup-hardening 2026-12-12] The macOS menu bar strip is where Spotlight and the menu
    // extras live. A stray automation click there opens Spotlight over whatever the user is doing
    // (reported on the dev MacBook: "Spotlight keeps popping up by itself"). nut.js uses a top-left
    // origin, so y < MENU_BAR_PX is the menu bar on every display. Refuse it without pausing
    // automation: one bad coordinate must not stop the whole session.
    if (process.platform === "darwin" && Number.isFinite(expected.y) && expected.y >= 0 && expected.y < MENU_BAR_PX) {
      logger.debug(
        `[DesktopSafety] 🚫 click refused: (${expected.x},${expected.y}) is inside the macOS menu bar ` +
          `(${MENU_BAR_PX}px strip: Spotlight / menu extras)`,
      );
      return { ok: false, fight: true, blocked: true, reason: "menu-bar-zone", actual: null };
    }

    // Wait a moment for the move to settle
    await new Promise((r) => setTimeout(r, this.config.mouseFightCheckDelayMs));

    // Get actual mouse position
    let actual = null;
    try {
      actual = await this._getNativeMousePosition();
    } catch (e) {
      return { ok: true, fight: false, actual: null };
    }

    if (!actual) {
      return { ok: true, fight: false, actual: null };
    }

    // Calculate distance from expected position
    const dx = Math.abs(actual.x - expected.x);
    const dy = Math.abs(actual.y - expected.y);
    const distance = Math.sqrt(dx * dx + dy * dy);

    if (distance > this.config.mouseFightThresholdPx) {
      this._consecutiveFights++;
      logger.debug(
        `[DesktopSafety] 🐭 Mouse fight detected! Expected (${expected.x},${expected.y}), ` +
          `actual (${actual.x},${actual.y}), distance: ${distance.toFixed(0)}px ` +
          `(fight #${this._consecutiveFights})`,
      );

      // Smart pause — will auto-resume if user stops fighting
      this.pause(
        `Mouse fight detected — pausing for safety. ` +
          `Stop moving the mouse and automation will resume automatically.`,
      );
      return { ok: false, fight: true, actual };
    } else {
      // Mouse is where we expected — reset fight counter
      this._consecutiveFights = 0;
    }

    return { ok: true, fight: false, actual };
  }

  /**
   * Get native mouse position using platform-specific methods.
   * @returns {Promise<{x: number, y: number}|null>}
   */
  async _getNativeMousePosition() {
    const { exec } = require("child_process");
    const platform = process.platform;

    return new Promise((resolve) => {
      if (platform === "darwin") {
        // macOS: use Quartz via Python
        const cmd = `python3 -c "
import Quartz
loc = Quartz.NSEvent.mouseLocation()
# NSEvent returns BOTTOM-LEFT origin in POINTS; nut.js (CGEvent) uses TOP-LEFT.
# Flip Y using the display BOUNDS height (points) — NOT pixels (Retina-safe).
b = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
print(f'{int(loc.x)},{int(b.size.height - loc.y)}')
"`;
        exec(cmd, { timeout: 2000 }, (err, stdout) => {
          if (err) {
            // Fallback: osascript
            exec(
              `osascript -e 'tell application "System Events" to get {x, y} of (get mouse location)'`,
              { windowsHide: true, timeout: 2000 },
              (err2, stdout2) => {
                if (err2) return resolve(null);
                const parts = stdout2.trim().split(", ");
                if (parts.length === 2) {
                  resolve({
                    x: parseInt(parts[0], 10) || 0,
                    y: parseInt(parts[1], 10) || 0,
                  });
                } else {
                  resolve(null);
                }
              },
            );
            return;
          }
          const parts = stdout.trim().split(",");
          if (parts.length === 2) {
            resolve({
              x: parseInt(parts[0], 10) || 0,
              y: parseInt(parts[1], 10) || 0,
            });
          } else {
            resolve(null);
          }
        });
      } else if (platform === "win32") {
        // Windows: PowerShell
        const ps = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position | ForEach-Object { "$($_.X),$($_.Y)" }`;
        exec(ps, { windowsHide: true, timeout: 2000 }, (err, stdout) => {
          if (err) return resolve(null);
          const parts = stdout.trim().split(",");
          if (parts.length === 2) {
            resolve({
              x: parseInt(parts[0], 10) || 0,
              y: parseInt(parts[1], 10) || 0,
            });
          } else {
            resolve(null);
          }
        });
      } else if (platform === "linux") {
        // Linux: xdotool
        exec("xdotool getmouselocation --shell", { timeout: 2000 }, (err, stdout) => {
          if (err) return resolve(null);
          const lines = stdout.trim().split("\n");
          let x = 0,
            y = 0;
          for (const line of lines) {
            if (line.startsWith("X=")) x = parseInt(line.slice(2), 10) || 0;
            if (line.startsWith("Y=")) y = parseInt(line.slice(2), 10) || 0;
          }
          resolve({ x, y });
        });
      } else {
        resolve(null);
      }
    });
  }

  // ============================================
  // SESSION TRACKING
  // ============================================

  /**
   * Mark the start of an automation session.
   */
  startSession() {
    this._sessionActive = true;
    this._sessionStartTime = Date.now();
    this._totalActions = 0;
    this._consecutiveFights = 0;
    this._autoResumeRetryCount = 0;
    logger.debug("[DesktopSafety] Session started");
  }

  /**
   * End the current automation session.
   */
  endSession() {
    this._sessionActive = false;
    const duration = this._sessionStartTime ? Date.now() - this._sessionStartTime : 0;
    logger.debug(`[DesktopSafety] Session ended — ${this._totalActions} actions in ${duration}ms`);
  }

  /**
   * Get current session stats.
   * @returns {object}
   */
  getStats() {
    return {
      active: this._sessionActive,
      paused: this._paused,
      pauseReason: this._pauseReason,
      totalActions: this._totalActions,
      consecutiveFights: this._consecutiveFights,
      autoResumeRetryCount: this._autoResumeRetryCount,
      sessionDuration: this._sessionStartTime ? Date.now() - this._sessionStartTime : 0,
    };
  }
}

module.exports = { DesktopSafetyManager };
