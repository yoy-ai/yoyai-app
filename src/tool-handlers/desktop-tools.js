/**
 * Desktop Automation Tools Mixin (nut.js)
 * Extracted from tool-executor.js â€” Wave 3 split phase 2
 * Methods: _moveMouse, _executeWithVerify, _mouseClick, _mouseScroll,
 *          _mouseDrag, _getMousePosition, _typeText, _pressKey, _fillField,
 *          _focusWindow, _getWindows
 *
 * nut.js binding: ToolExecutor exposes this.__nut = { load, key, mouse,
 * keyboard, screen, straightTo, point, button, keyObj } â€” defined once in
 * tool-executor.js (single source of truth for the nut.js runtime).
 */

let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  logger = console; /* expected: optional logger — console fallback, non-fatal */
}

// child_process.exec â€” required by _getWindows / _focusWindow / _getMousePosition.
// Was missing after Wave 3 extraction from tool-executor.js, causing
// "exec is not defined" crashes (P1 bug â€” get_windows/focus_window dead on arrival).
const { exec, execFile } = require("child_process");
// [P3-113] window-title resolution for focus_window / get_windows.
const windowMatch = require("../tools/window-match.js");
// [2026-11-13] Screen-bounds preflight: refuse out-of-bounds coords BEFORE the mouse moves (Azure offscreen-dropdown regression).
const screenBounds = require("../tools/screen-bounds.js");
const { applyDesktopToolsExecuteVerify } = require("./desktop-tools-execute-verify.js");

// Single owner for every failure envelope in this module. Before this there were
// 39 hand-written envelopes across 22 distinct shapes, so a shape change had to be
// made 39 times — and the mouse-fight envelope had already drifted into two
// byte-identical copies. `extra` carries blocked/hint; nothing is added unless a
// caller asks, because tests assert these envelopes with toEqual.
function _fail(error, extra) {
  return extra ? { success: false, error, ...extra } : { success: false, error };
}

// One definition, not two drifting copies. The previous pair was DOUBLE-ENCODED
// (UTF-8 read back as Latin-1), so the UI rendered "â¸ï¸ ... â€"" instead of the
// intended pause glyph and em dash. Fixed here, because this is now the one source.
const MOUSE_FIGHT_MSG = "⏸️ Mouse fight detected — pausing briefly. Stop moving the mouse to auto-resume.";

// [W261] stray-Finder-window guard (pure decision core).
// On agent Macs the idle frontmost app is usually Finder: agents drive Chrome
// via AppleScript/CDP without focusing it, so keyboard focus falls back to
// Finder. A bare cmd combo (e.g. press_key "cmd+n" meant for Chrome) then
// lands in Finder and opens a stray "Recents" window that blocks screenshots
// and automation. Decision: refuse the window-opening combos in that state.
const FINDER_STRAY_COMBO_RE = /^(cmd|command|meta)(\+shift)?\+(n|t|w|o)$/;
function guardFinderStrayCombo(key, frontmostApp) {
  const k = String(key || "")
    .toLowerCase()
    .replace(/\s/g, "");
  if (!FINDER_STRAY_COMBO_RE.test(k)) return { block: false };
  if (String(frontmostApp || "").trim() !== "Finder") return { block: false };
  return {
    block: true,
    reason:
      `press_key "${key}" refused: Finder is the frontmost app (idle focus on agent Macs). ` +
      `This combo would open a stray Finder window instead of reaching your target app. ` +
      `Focus the real target first (focus_window, or keyboard_type with app=), then retry.`,
  };
}

function applyDesktopMixin(ToolExecutor) {
  ToolExecutor.prototype._moveMouse = async function (x, y) {
    // [2026-11-13] Screen-bounds preflight — fail loud before moving the mouse.
    const _bounds = screenBounds.checkPoint(x, y);
    if (!_bounds.ok) return screenBounds.refusalResult(_bounds, "move_mouse");
    // Safety: track expected position for fight detection
    if (this._safetyManager) this._safetyManager.trackMouseExpectation(x, y);
    if (this.__nut.load()) {
      try {
        await this.__nut.mouse.move(this.__nut.straightTo(new this.__nut.point(Math.round(x), Math.round(y))));
        // Safety: verify mouse landed where expected
        if (this._safetyManager) {
          const fightResult = await this._safetyManager.verifyMousePosition(x, y);
          if (fightResult.fight) {
            return _fail(MOUSE_FIGHT_MSG, { blocked: true });
          }
        }
        return { success: true, message: `Mouse moved to (${x}, ${y})` };
      } catch (e) {
        return _fail(e.message);
      }
    }
    // PowerShell fallback (Windows only â€” _execPS shells out to powershell.exe)
    if (process.platform !== "win32") {
      return { success: false, error: `move_mouse requires nut.js on ${process.platform} (no native fallback)` };
    }
    const ps = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position=[System.Drawing.Point]::new(${Math.round(x)},${Math.round(y)})`;
    return this._execPS(ps, `Mouse moved to (${x}, ${y})`);
  };

  /**
   * Execute a desktop action with verify loop.
   * Takes before/after screenshots, compares, retries if no change detected.
   * @param {object} action â€” { type, x, y }
   * @param {function} executeFn â€” () => result (the actual action)
   * @param {function} retryFn â€” (x, y) => result (retry with offset coordinates)
   * @returns {object} action result
   */
  // [u259] _executeWithVerify (111L) lifted -> desktop-tools-execute-verify.js
  applyDesktopToolsExecuteVerify(ToolExecutor);

  // [debt cc40 2026-11-19] _mouseClick CC40→≤30 — orchestrator + 3 single-owner
  // helpers, bodies lifted verbatim from the former monolith. Behaviour unchanged.
  ToolExecutor.prototype._mouseClickAxGate = async function () {
    // R15 P1-4: AX preflight (see _typeText note) — synthetic clicks are
    // silently dropped without the Accessibility grant. Fail loud, once.
    try {
      const { checkAx, axRequirementError } = require("../tools/ax-permission");
      const _ax = await checkAx();
      if (!_ax.granted) {
        return { success: false, blocked: "ax-permission", error: axRequirementError("mouse_click") };
      }
    } catch (_) {
      /* non-mac: proceed — expected platform gate, safe to ignore */
    }
    return null;
  };

  ToolExecutor.prototype._mouseClickNut = async function (x, y, button, doubleClick) {
    try {
      if (x !== undefined && y !== undefined) {
        await this.__nut.mouse.move(this.__nut.straightTo(new this.__nut.point(Math.round(x), Math.round(y))));
        // P0 timing (UI-TARS NutJSOperator): settle 100ms after the move
        // so the target app registers hover state before the click lands.
        await new Promise((r) => setTimeout(r, 100));
        // Safety: verify mouse landed where expected
        if (this._safetyManager) {
          const fightResult = await this._safetyManager.verifyMousePosition(x, y);
          if (fightResult.fight) {
            return _fail(MOUSE_FIGHT_MSG, { blocked: true });
          }
        }
      }
      const btn = button === "right" ? this.__nut.button.RIGHT : this.__nut.button.LEFT;
      if (doubleClick) {
        await this.__nut.mouse.doubleClick(btn);
      } else {
        await this.__nut.mouse.click(btn);
      }
      const pos = x !== undefined ? `(${x},${y})` : "current position";
      return {
        success: true,
        message: `Clicked${doubleClick ? " (double)" : ""} at ${pos}`,
      };
    } catch (e) {
      return _fail(e.message);
    }
  };

  ToolExecutor.prototype._mouseClickWinPs = async function (x, y, button, doubleClick) {
    if (x !== undefined && y !== undefined) {
      // [FIX DEEP-236] _moveMouse returns {success:false} when the cursor could not
      // be positioned; the old code ignored it and clicked anyway at the PREVIOUS
      // cursor position - a stray click on whatever happens to be under the cursor.
      const _mv = await this._moveMouse(x, y);
      if (_mv && _mv.success === false) {
        return {
          success: false,
          error:
            "mouse_click aborted - cursor could not be moved to (" + x + "," + y + "): " + (_mv.error || "unknown"),
        };
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    const clickCode = button === "right" ? "0x0008" : "0x0002";
    const releaseCode = button === "right" ? "0x0010" : "0x0004";
    let ps = `$sig='[DllImport("user32.dll")]public static extern void mouse_event(int dwFlags,int dx,int dy,int dwData,int dwExtraInfo);';$M=Add-Type -MemberDefinition $sig -Name MEvt -Namespace W32 -PassThru;$M::mouse_event(${clickCode},0,0,0,0);Start-Sleep -Milliseconds 50;$M::mouse_event(${releaseCode},0,0,0,0)`;
    if (doubleClick)
      ps += `;Start-Sleep -Milliseconds 80;$M::mouse_event(${clickCode},0,0,0,0);Start-Sleep -Milliseconds 50;$M::mouse_event(${releaseCode},0,0,0,0)`;
    return this._execPS(ps, `Clicked at ${x !== undefined ? `(${x},${y})` : "current position"}`);
  };

  ToolExecutor.prototype._mouseClick = async function (x, y, button, doubleClick) {
    const _axGate = await this._mouseClickAxGate();
    if (_axGate) return _axGate;
    // [2026-11-13] Screen-bounds preflight — fail loud before clicking.
    if (x !== undefined && y !== undefined) {
      const _bounds = screenBounds.checkPoint(x, y);
      if (!_bounds.ok) return screenBounds.refusalResult(_bounds, "mouse_click");
      // Safety: track expected position for fight detection
      if (this._safetyManager) this._safetyManager.trackMouseExpectation(x, y);
    }
    if (this.__nut.load()) return this._mouseClickNut(x, y, button, doubleClick);
    // PowerShell fallback (Windows only — _execPS shells out to powershell.exe)
    if (process.platform !== "win32") {
      return { success: false, error: `mouse_click requires nut.js on ${process.platform} (no native fallback)` };
    }
    return this._mouseClickWinPs(x, y, button, doubleClick);
  };

  ToolExecutor.prototype._mouseScroll = async function (amount, direction) {
    if (this.__nut.load()) {
      try {
        const lines = Math.abs(amount);
        for (let i = 0; i < lines; i++) {
          if (this._abortSignal?.aborted) {
            return { success: false, aborted: true, error: "Task stopped by user." };
          }
          if (direction === "up") {
            await this.__nut.mouse.scrollUp(1);
          } else {
            await this.__nut.mouse.scrollDown(1);
          }
        }
        return {
          success: true,
          message: `Scrolled ${direction} ${amount} notches`,
        };
      } catch (e) {
        return _fail(e.message);
      }
    }
    // PowerShell fallback (Windows only â€” _execPS shells out to powershell.exe)
    if (process.platform !== "win32") {
      return { success: false, error: `mouse_scroll requires nut.js on ${process.platform} (no native fallback)` };
    }
    const scrollVal = direction === "up" ? Math.abs(amount) * 120 : -Math.abs(amount) * 120;
    const ps = `$sig='[DllImport("user32.dll")]public static extern void mouse_event(int dwFlags,int dx,int dy,int dwData,int dwExtraInfo);';$M=Add-Type -MemberDefinition $sig -Name MScr -Namespace W32 -PassThru;$M::mouse_event(0x0800,0,0,${scrollVal},0)`;
    return this._execPS(ps, `Scrolled ${direction} ${amount} notches`);
  };

  ToolExecutor.prototype._mouseDrag = async function (fromX, fromY, toX, toY) {
    // [2026-11-13] Screen-bounds preflight — both endpoints must be on-screen.
    const _bounds = screenBounds.checkSegment(fromX, fromY, toX, toY);
    if (!_bounds.ok) return screenBounds.refusalResult(_bounds, "mouse_drag");
    if (this.__nut.load()) {
      try {
        await this.__nut.mouse.move(this.__nut.straightTo(new this.__nut.point(Math.round(fromX), Math.round(fromY))));
        await this.__nut.mouse.pressButton(this.__nut.button.LEFT);
        await this.__nut.mouse.move(this.__nut.straightTo(new this.__nut.point(Math.round(toX), Math.round(toY))));
        await this.__nut.mouse.releaseButton(this.__nut.button.LEFT);
        return {
          success: true,
          message: `Dragged (${fromX},${fromY}) â†’ (${toX},${toY})`,
        };
      } catch (e) {
        return _fail(e.message);
      }
    }
    return { success: false, error: "Drag requires nut.js (not installed)" };
  };

  ToolExecutor.prototype._getMousePosition = async function () {
    if (this.__nut.load()) {
      try {
        const pos = await this.__nut.mouse.getPosition();
        return {
          success: true,
          x: pos.x,
          y: pos.y,
          message: `Mouse at (${pos.x}, ${pos.y})`,
        };
      } catch (e) {
        return _fail(e.message);
      }
    }
    // PowerShell fallback (Windows only)
    if (process.platform !== "win32") {
      return _fail(`get_mouse_position requires nut.js on ${process.platform} (no native fallback)`);
    }
    return new Promise((resolve) => {
      exec(
        `powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; Write-Output \\"$($p.X),$($p.Y)\\""`,
        { timeout: 5000, windowsHide: true },
        (err, stdout) => {
          if (err) resolve(_fail(err.message));
          else {
            const [cx, cy] = stdout.trim().split(",").map(Number);
            resolve({
              success: true,
              x: cx,
              y: cy,
              message: `Mouse at (${cx}, ${cy})`,
            });
          }
        },
      );
    });
  };

  // KEYBOARD â€” nut.js native
  ToolExecutor.prototype._typeText = async function (text, app) {
    if (!text) return _fail("No text provided");

    // R15 (Grace E4/E5 audit P1-4): AX preflight â€” silent-failure killer.
    // nut.js + clipboard fallback BOTH need the macOS Accessibility grant;
    // without it every keystroke is a silent no-op the agent wrongly reports
    // as success. Refuse up-front with ONE actionable error instead.
    try {
      const { checkAx, axRequirementError } = require("../tools/ax-permission");
      const _ax = await checkAx();
      if (!_ax.granted) {
        return { success: false, blocked: "ax-permission", error: axRequirementError("keyboard_type") };
      }
    } catch (_) {
      /* preflight is best-effort — never hard-block injection on non-mac; safe to ignore */
    }

    // Focus target app first if specified
    if (app) {
      await this._focusWindow(app);
      await new Promise((r) => setTimeout(r, 200));
    }

    // P0 app-control (UI-TARS technique): on Windows, PASTE FIRST. nut.js
    // keyboard.type synthesizes per-key events â€” CJK text is dropped or
    // mangled and long strings are slow. Clipboard paste is instant and
    // Unicode-perfect. nut.js typing stays as the fallback path.
    if (process.platform === "win32") {
      try {
        const { buildPasteScript, parsePasteOutcome } = require("../tools/win-clipboard-paste");
        const pasteScript = buildPasteScript(text);
        if (pasteScript) {
          const pasteResult = await this._execPS(pasteScript, null, (stdout) => ({
            success: parsePasteOutcome(stdout),
            message: parsePasteOutcome(stdout)
              ? `Typed (paste): "${String(text).substring(0, 50)}${String(text).length > 50 ? "..." : ""}"`
              : "Paste verification marker missing",
          }));
          if (pasteResult && pasteResult.success) return pasteResult;
          logger.debug("[ToolExecutor] clipboard paste failed, falling back to nut.js typing");
        }
      } catch (e) {
        logger.debug("[ToolExecutor] clipboard paste error, falling back:", e.message);
      }
    }

    if (this.__nut.load()) {
      try {
        await this.__nut.keyboard.type(text);
        return { success: true, message: _typedMessage(text) };
      } catch (e) {
        logger.debug("[ToolExecutor] nut.js type failed, trying clipboard:", e.message);
      }
    }
    // Fallback: clipboard paste (platform-aware) — one owner, both platforms.
    return _typeViaPlatformClipboard(this, text);
  };

  /** One formatting rule for "typed" success messages — the cascade used to build this string four times. */
  function _typedMessage(text, lane) {
    const s = String(text);
    const head = s.substring(0, 50) + (s.length > 50 ? "..." : "");
    return lane ? `Typed (${lane}): "${head}"` : `Typed: "${head}"`;
  }

  /**
   * Last rung of the typing cascade: put the text on the clipboard and paste it. macOS uses pbcopy + Cmd+V (the
   * Accessibility grant makes the synthetic key event land); Windows uses Set-Clipboard + SendKeys.
   */
  async function _typeViaPlatformClipboard(executor, text) {
    if (process.platform === "darwin") {
      const child = require("child_process");
      try {
        child.execSync("pbcopy", { input: text });
        await executor._pressKey("cmd+v");
        return { success: true, message: _typedMessage(text, "clipboard") };
      } catch (e) {
        return { success: false, error: `macOS paste fallback failed: ${e.message}` };
      }
    }
    const safe = String(text).replace(/'/g, "''");
    return executor._execPS(
      `Set-Clipboard -Value '${safe}'; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')`,
      _typedMessage(text),
    );
  }

  /**
   * Stray-Finder-window guard (W261). Returns `{ blocked: true, reason }` when pressing this combo would open a Finder
   * window while Finder is the idle frontmost app, else null. The probe is best-effort: if it fails we do NOT block —
   * an unreadable frontmost app is not evidence of the bug.
   */
  function _finderStrayBlock(key) {
    if (process.platform !== "darwin") return null;
    if (!guardFinderStrayCombo(key, "Finder").block) return null;
    let front = null;
    try {
      front = require("child_process")
        .execFileSync(
          "osascript",
          ["-e", 'tell application "System Events" to get name of first application process whose frontmost is true'],
          { timeout: 3000 },
        )
        .toString()
        .trim();
    } catch (_) {
      /* probe failed — optional probe, do not block */
    }
    const verdict = guardFinderStrayCombo(key, front);
    return verdict.block ? { blocked: true, reason: verdict.reason } : null;
  }

  // [debt cc32 2026-11-19] _pressKey CC32 -> <=30 - platform fallbacks lifted
  // verbatim into single-owner helpers (same decomposition as _mouseClick, row 222).
  ToolExecutor.prototype._pressKeyNut = async function (parts, key) {
    // Success -> result envelope; failure -> undefined so the orchestrator
    // falls through to the platform fallback (former inline try contract).
    try {
      const nutKeys = parts
        .map((p) => (typeof this.__nut.resolveKey === "function" ? this.__nut.resolveKey(p) : undefined))
        .filter((k) => k !== undefined && k !== null);
      if (nutKeys.length === 0) return { success: false, error: `Unknown key: ${key}` };

      if (nutKeys.length === 1) {
        await this.__nut.keyboard.pressKey(nutKeys[0]);
        await this.__nut.keyboard.releaseKey(nutKeys[0]);
      } else {
        // Press all modifiers, then the key, then release in reverse
        for (const k of nutKeys) await this.__nut.keyboard.pressKey(k);
        for (const k of [...nutKeys].reverse()) await this.__nut.keyboard.releaseKey(k);
      }
      return { success: true, message: `Pressed: ${key}` };
    } catch (e) {
      logger.debug("[ToolExecutor] nut.js key failed, trying SendKeys:", e.message);
    }
  };

  ToolExecutor.prototype._pressKeyMacOsascript = async function (parts, key) {
    // macOS â€” osascript key code
    const keyCodeMap = {
      enter: 36,
      tab: 48,
      escape: 53,
      esc: 53,
      backspace: 51,
      delete: 117,
      home: 115,
      end: 119,
      up: 126,
      down: 125,
      left: 123,
      right: 124,
      pageup: 116,
      pagedown: 121,
      space: 49,
      f1: 122,
      f2: 120,
      f3: 99,
      f4: 118,
      f5: 96,
      f6: 97,
      f7: 98,
      f8: 100,
      f9: 101,
      f10: 109,
      f11: 103,
      f12: 111,
      a: 0,
      b: 11,
      c: 8,
      d: 2,
      e: 14,
      f: 3,
      g: 5,
      h: 4,
      i: 34,
      j: 38,
      k: 40,
      l: 37,
      m: 46,
      n: 45,
      o: 31,
      p: 35,
      q: 12,
      r: 15,
      s: 1,
      t: 17,
      u: 32,
      v: 9,
      w: 13,
      x: 7,
      y: 16,
      z: 6,
      0: 29,
      1: 18,
      2: 19,
      3: 20,
      4: 21,
      5: 23,
      6: 22,
      7: 26,
      8: 28,
      9: 25,
    };
    const modMap = {
      ctrl: "control",
      control: "control",
      alt: "option",
      option: "option",
      shift: "shift",
      cmd: "command",
      command: "command",
      meta: "command",
    };
    const mods = parts.filter((p) => modMap[p]).map((p) => modMap[p]);
    const mainKey = parts.filter((p) => !modMap[p])[0];
    const kc = keyCodeMap[mainKey];
    if (kc === undefined || kc === null) {
      return { success: false, error: `press_key(${key}) has no macOS fallback mapping (requires nut.js)` };
    }
    // P5 FIX: execFile bypasses the shell â€” no quote escaping, apostrophe-safe.
    const keyScript = `tell application "System Events" to key code ${kc}${mods.length ? " using {" + mods.join(" down, ") + " down}" : ""}`;
    return new Promise((resolve) => {
      execFile("osascript", ["-e", keyScript], { windowsHide: true, timeout: 5000 }, (err) => {
        if (err) resolve(_fail(err.message));
        else resolve({ success: true, message: `Pressed: ${key}` });
      });
    });
  };

  ToolExecutor.prototype._pressKeyWinSendKeys = async function (key) {
    // Windows SendKeys fallback via PowerShell - kept verbatim.
    const keyMap = {
      enter: "{ENTER}",
      tab: "{TAB}",
      escape: "{ESC}",
      esc: "{ESC}",
      backspace: "{BS}",
      delete: "{DEL}",
      home: "{HOME}",
      end: "{END}",
      up: "{UP}",
      down: "{DOWN}",
      left: "{LEFT}",
      right: "{RIGHT}",
      pageup: "{PGUP}",
      pagedown: "{PGDN}",
      space: " ",
      f1: "{F1}",
      f2: "{F2}",
      f3: "{F3}",
      f4: "{F4}",
      f5: "{F5}",
      f6: "{F6}",
      f7: "{F7}",
      f8: "{F8}",
      f9: "{F9}",
      f10: "{F10}",
      f11: "{F11}",
      f12: "{F12}",
      "ctrl+a": "^a",
      "ctrl+c": "^c",
      "ctrl+v": "^v",
      "ctrl+x": "^x",
      "ctrl+z": "^z",
      "ctrl+s": "^s",
      "ctrl+f": "^f",
      "ctrl+y": "^y",
      "ctrl+shift+esc": "^+{ESC}",
      "alt+tab": "%{TAB}",
      "alt+f4": "%{F4}",
      "ctrl+shift+t": "^+t",
    };
    const sendKey = keyMap[key.toLowerCase()] || key;
    const safe = sendKey.replace(/'/g, "''");
    return this._execPS(
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${safe}')`,
      `Pressed: ${key}`,
    );
  };

  ToolExecutor.prototype._pressKey = async function (key) {
    // R15 P1-4: AX preflight â€” synthetic key events (incl. clipboard Cmd+V
    // fallback path) are silently dropped without the Accessibility grant.
    try {
      const { checkAx, axRequirementError } = require("../tools/ax-permission");
      const _ax = await checkAx();
      if (!_ax.granted) {
        return { success: false, blocked: "ax-permission", error: axRequirementError("press_key") };
      }
    } catch (_) {
      /* non-mac: proceed — expected platform gate, safe to ignore */
    }
    if (!key) return { success: false, error: "No key specified" };

    // [W261] stray-Finder-window guard — one owner decides, this asks.
    const _stray = _finderStrayBlock(key);
    if (_stray) return { success: false, blocked: "finder-idle-focus", error: _stray.reason };

    // Parse combo like "ctrl+c", "alt+tab", "ctrl+shift+t"
    const parts = key
      .toLowerCase()
      .split("+")
      .map((p) => p.trim());

    if (this.__nut.load()) {
      const _r = await this._pressKeyNut(parts, key);
      if (_r) return _r;
    }

    // Fallback â€” platform-aware (no PowerShell on macOS/Linux)
    if (process.platform === "darwin") return this._pressKeyMacOsascript(parts, key);
    if (process.platform !== "win32") {
      return { success: false, error: `press_key requires nut.js on ${process.platform} (no native fallback)` };
    }
    return this._pressKeyWinSendKeys(key);
  };

  ToolExecutor.prototype._fillField = async function (text) {
    if (!text) return _fail("No text provided");
    // Select all first
    await this._pressKey("ctrl+a");
    await new Promise((r) => setTimeout(r, 100));
    // Type the new text
    return await this._typeText(text);
  };

  // WINDOW MANAGEMENT â€” PowerShell (nut.js doesn't do window focus)
  ToolExecutor.prototype._focusWindow = async function (title) {
    if (!title) return { success: false, error: "No window title specified" };
    // [P3-113 2026-10-30] macOS resolves the query against a MEASURED snapshot
    // first. The old code only ever did `first process whose name contains
    // <query>`: a window title is not a process name ("Example App ·
    // Translate & Adapt" vs "Google Chrome"), so every title-shaped call died
    // with -1719 Invalid index and got no hint at all (5 fleet rows / 2 agents).
    if (process.platform === "darwin") {
      const snapshot = await this._windowSnapshot();
      if (!snapshot.ok) {
        // No snapshot ⇒ compare app names exactly like before (never worse
        // than pre-P3-113), but say out loud that nothing could be measured.
        return this._focusByProcessName(title, title, {
          snapshotError: snapshot.error,
        });
      }
      const target = windowMatch.resolveFocusTarget(title, snapshot.entries);
      if (target.mode === "app") return this._focusByProcessName(title, target.app, {});
      if (target.mode === "window") {
        const raised = await this._raiseWindow(target.app, target.title);
        if (raised.success) {
          return {
            success: true,
            message: `Focused: ${target.title} (${target.app})`,
            matched: { app: target.app, title: target.title, via: "window-title" },
          };
        }
        const appOnly = await this._focusByProcessName(title, target.app, {});
        if (appOnly.success) {
          return {
            success: true,
            message: `Focused app ${target.app}; window "${target.title}" could not be raised: ${raised.error}`,
            matched: { app: target.app, title: target.title, via: "app-only" },
            hint:
              `The window title matched, but AXRaise failed (${raised.error}) while bringing ${target.app} forward worked. ` +
              `Usually the window closed between the read and the raise. Re-read with get_windows instead of retrying the same title.`,
          };
        }
        const missRaise = windowMatch.diagnoseMiss(title, snapshot.entries, { snapshotOk: true });
        return {
          success: false,
          error: `Matched ${target.app} — window "${target.title}", but it could not be raised: ${raised.error}`,
          hint: missRaise.hint,
        };
      }
      const miss = windowMatch.diagnoseMiss(title, snapshot.entries, { snapshotOk: true });
      return { success: false, error: miss.error, hint: miss.hint };
    }
    if (process.platform !== "win32") {
      return _fail(`focus_window not supported on ${process.platform}`);
    }
    const ps = `$sig='[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr hWnd);[DllImport("user32.dll")]public static extern bool ShowWindow(IntPtr hWnd,int nCmdShow);';$W=Add-Type -MemberDefinition $sig -Name WFocus -Namespace W32 -PassThru;$p=Get-Process|Where-Object{$_.MainWindowTitle -like ('*' + $env:YOY_FOCUS_TITLE + '*') -and $_.MainWindowHandle -ne 0};if($p){$h=$p[0].MainWindowHandle;$W::ShowWindow($h,9);$W::SetForegroundWindow($h);$p[0].MainWindowTitle}else{'NOT_FOUND'}`;
    return new Promise((resolve) => {
      // SECURITY: argv array + env var. The title never becomes shell or PS source text.
      execFile(
        "powershell",
        ["-NoProfile", "-Command", ps],
        { timeout: 5000, windowsHide: true, env: { ...process.env, YOY_FOCUS_TITLE: title } },
        (err, stdout) => {
          if (err) resolve(_fail(err.message));
          else if (stdout.trim() === "NOT_FOUND")
            resolve({
              success: false,
              error: `No window matching "${title}" found`,
            });
          else resolve({ success: true, message: `Focused: ${stdout.trim()}` });
        },
      );
    });
  };

  // ── [P3-113] window measurement helpers ─────────────────────────────────
  // One System Events read: app name + every window name per visible app.
  ToolExecutor.prototype._windowSnapshot = () =>
    new Promise((resolve) => {
      execFile(
        "osascript",
        ["-e", windowMatch.SNAPSHOT_SCRIPT],
        { windowsHide: true, timeout: 6000 },
        (err, stdout, stderr) => {
          if (err) {
            resolve({
              ok: false,
              entries: [],
              error: windowMatch.cleanOsaError(err, stderr, { timeoutMs: 6000 }),
            });
            return;
          }
          resolve({ ok: true, entries: windowMatch.parseSnapshot(stdout), error: null });
        },
      );
    });

  // P5 FIX + window-verified port f3f612d6c: no shell. The name travels as
  // argv and is escaped for the AppleScript string literal, so quotes or
  // backslashes in a name ("Brian's Chat") cannot break out of the literal.
  ToolExecutor.prototype._focusByProcessName = (requested, appName, opts) => {
    const focusScript = `tell application "System Events" to set frontmost of first process whose name contains ${windowMatch.applescriptString(appName)} to true`;
    return new Promise((resolve) => {
      execFile("osascript", ["-e", focusScript], { windowsHide: true, timeout: 5000 }, (err, stdout, stderr) => {
        if (!err) {
          resolve({ success: true, message: `Focused: ${requested}` });
          return;
        }
        const detail = windowMatch.cleanOsaError(err, stderr);
        const snapshotError = opts?.snapshotError || null;
        const hint = snapshotError
          ? windowMatch.diagnoseMiss(requested, [], {
              snapshotOk: false,
              snapshotError,
            }).hint
          : `"${appName}" is listed as a running app, but System Events could not make it frontmost (${detail}). ` +
            `That is a state fact about the app, not about your argument — re-read with get_windows or a11y_snapshot ` +
            `instead of re-sending the same name.`;
        resolve({
          success: false,
          error: `Could not focus "${requested}": ${detail}`,
          hint,
        });
      });
    });
  };

  // Bring an app forward AND raise a specific window (Accessibility required).
  ToolExecutor.prototype._raiseWindow = (app, title) =>
    new Promise((resolve) => {
      execFile(
        "osascript",
        ["-e", windowMatch.raiseWindowScript(app, title)],
        { windowsHide: true, timeout: 5000 },
        (err, stdout, stderr) => {
          if (err) resolve({ success: false, error: windowMatch.cleanOsaError(err, stderr) });
          else resolve({ success: true });
        },
      );
    });

  ToolExecutor.prototype._getWindows = async function () {
    // macOS — AppleScript; Windows — PowerShell
    if (process.platform === "darwin") {
      // [P3-113 2026-10-30] This used to label PROCESS NAMES as `title`
      // ("Google Chrome"), which is why callers fed process names into
      // focus_window and got -1719 back. Report the measured pair instead.
      const snapshot = await this._windowSnapshot();
      if (snapshot.ok && snapshot.entries.length) {
        const measured = snapshot.entries.some((e) => e.title);
        const windows = snapshot.entries.map((e) => ({ app: e.app, title: e.title || e.app }));
        const apps = new Set(windows.map((w) => w.app)).size;
        return {
          success: true,
          windows,
          windowTitlesMeasured: measured,
          note: measured
            ? undefined
            : "System Events returned no window titles (Accessibility permission missing for this process) — app names only.",
          message: `Found ${windows.length} windows across ${apps} apps`,
        };
      }
      // Snapshot unavailable → the pre-P3-113 app-name list, unchanged.
      // P5 FIX: execFile — shell-free invocation, no quoting surface.
      return new Promise((resolve) => {
        execFile(
          "osascript",
          ["-e", 'tell application "System Events" to get name of every process whose background only is false'],
          { windowsHide: true, timeout: 5000 },
          (err, stdout, stderr) => {
            if (err) {
              // [P3-115] the old `err.message` here was a bare echo on a 5 s kill
              resolve({
                success: false,
                error: windowMatch.cleanOsaError(err, stderr, { timeoutMs: 5000 }),
              });
              return;
            }
            const lines = stdout
              .trim()
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            resolve({
              success: true,
              windows: lines.map((l) => ({ app: l, title: l })),
              windowTitlesMeasured: false,
              note: `Window titles were not measurable (${snapshot.error || "System Events unavailable"}) — app names only.`,
              message: `Found ${lines.length} open windows`,
            });
          },
        );
      });
    }
    if (process.platform !== "win32") {
      return _fail(`get_windows not supported on ${process.platform}`);
    }
    return new Promise((resolve) => {
      exec(
        `powershell -NoProfile -Command "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object Id, MainWindowTitle, ProcessName | ConvertTo-Json -Compress"`, // [AME batch132 2026-10-31] UTF8 console + utf8 decode below: PS piped CJK as OEM -> '??????' destruction, HK CJK window titles arrived destroyed and JSON.parse still succeeded = silent garbage to agent
        { timeout: 5000, windowsHide: true, encoding: "utf8" }, // [AME batch132] decode stdout as UTF8 (exec default latin1)
        (err, stdout) => {
          if (err) resolve(_fail(err.message));
          else {
            try {
              let windows = JSON.parse(stdout);
              if (!Array.isArray(windows)) windows = [windows];
              resolve({
                success: true,
                windows,
                message: `Found ${windows.length} open windows`,
              });
            } catch (e) {
              resolve({ success: true, message: stdout.trim() });
            }
          }
        },
      );
    });
  };
}

module.exports = { applyDesktopMixin, guardFinderStrayCombo };
