# [windows-specific] Alt+F4 goes to whichever window has focus — close windows with UI Automation instead

## Task
On Windows 11, Alt+F4 only acts on the focused window. Sending Alt+F4 to a window that is not focused delivers the combination to whatever window does have focus — which can raise the wrong dialog or close the wrong application entirely.

## Solution
Close windows through UI Automation: `WindowPattern.Close()` acts on the target element directly, with no focus requirement and no keystroke leakage.

Verified sequence:

1. `Start-Process -PassThru` to launch and capture the pid.
2. `AppActivate(pid)` to focus.
3. Type the text.
4. UIA `WindowPattern.Close` to close.
5. `Get-Process` to confirm zero processes remain.

Measured: after UIA close, `Get-Process notepad` returned 0 processes — a clean shutdown with no focus race.
