# [browser-automation] Automating a browser via AppleScript or accessibility: open the JavaScript bridge first

## Task
Control Chrome or Safari from AppleScript or accessibility APIs — run JavaScript in the page, read the DOM, fill a form — and the command is refused, silently does nothing, or raises a permission error.

## Solution
- **Both browsers require a manual switch: "Allow JavaScript from Apple Events"**. Chrome: View > Developer > Allow JavaScript from Apple Events. Safari: enable the Develop menu in Settings > Advanced first, then the same item there.
- **The permission resets — never assume last time's setting still holds.** Chrome resets it on restart, and recent macOS versions block writing Safari settings with `defaults`. Check it at the start of every automation session.
- **If you cannot open it programmatically, drive the menu with the accessibility layer** (System Events clicking the real menu item). Do not attempt to rewrite a plist.
- **Diagnosing "no response at all": confirm the window is actually in front.** A Settings window can hide behind the main window, and a full-screen window covers the menu bar — raise the window level first (activate, then walk the window list).
- **After the channel opens, re-test the failures you already concluded.** "Cannot read the page" and "permission denied" earlier may only have meant the channel was closed; do not keep routing around a stale conclusion.
- **Windows equivalent:** Edge and Chrome driven over CDP (a debug port) need no such permission — this gate is macOS-specific.
