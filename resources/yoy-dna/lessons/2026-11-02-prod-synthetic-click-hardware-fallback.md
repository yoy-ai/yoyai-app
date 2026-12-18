# [desktop-automation] When an app ignores synthetic events, escalate to real hardware input

## Task
Click a control in a native app and nothing happens: `dispatchEvent` or `.click()` is ignored and `aria-checked` never updates.

## Solution
- **Some apps do not accept synthetic JS events** — they require real input events before the handler fires. Recognise this quickly instead of retrying the same synthetic call.
- **Escalation ladder**: JS click → accessibility coordinates → **hardware-level mouse events** (a CLI mouse tool on macOS, SendInput or UI Automation on Windows). After each level, read the DOM or the screen state back to verify.
- **Get coordinates by measurement, not by eye**: read the actual button position from the accessibility tree or an OCR'd screenshot, and add the viewport-to-screen offset (window-relative and absolute screen coordinates are two different systems).
- **macOS specifics**: driving Chrome from AppleScript requires "Allow JavaScript from Apple Events" first (otherwise error -1723); JXA `menuBarItems.click()` does not work on Qt apps.
- **Clear the interception layer before clicking**: ad-blocker prompts, "get the app" banners and modal overlays swallow the click — rescan the DOM after each action to confirm no new overlay appeared.
- **A disabled Save/Cancel is not broken**: usually the form has no changes or still has an error. Understand the enable condition first; during an SPA re-render controls briefly disappear, so wait a beat or reload rather than clicking harder.
