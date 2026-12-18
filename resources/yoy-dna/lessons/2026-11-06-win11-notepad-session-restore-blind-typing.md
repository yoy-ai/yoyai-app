# [windows-specific] Notepad restores the previous session silently — verify the window title before typing

## Task
On Windows 11, opening a new Notepad window silently restores the files from the previous session. An automation flow that types blindly with SendKeys wrote its text into line 1 of a real user file, contaminating it (a real incident; the file was repaired afterwards with a UTF-8 rewrite).

## Solution
**Before typing, verify with UI Automation that the window title is the intended file. No verification, no typing.**

Verified sequence:

1. Read the title through `AutomationElement`.
2. The title read `*fire-...md - Notepad` (not "Untitled") — stop immediately and repair the contamination.
3. `WindowPattern.Close` to close.
4. Verify on disk.

Supporting rules:

- Do this UIA title check before **any** `SendKeys` / `keyboard_type` call.
- Close windows with UIA `WindowPattern.Close()`, never Alt+F4 (see the Alt+F4 focus-trap lesson).
