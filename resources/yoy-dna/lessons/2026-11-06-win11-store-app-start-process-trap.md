# [windows-specific] Store-app launched through the legacy shell dies instantly — start it with Start-Process

## Task
On Windows 11, launching a Store app through the legacy shell (for example `notepad.exe | Out-Null`) terminates within about two seconds; every keystroke sent afterwards goes nowhere (blind typing).

## Solution
A Store app started by the legacy shell is terminated immediately. Start it with `Start-Process notepad -PassThru`, keep the returned pid, then focus that pid with `AppActivate`.

Verified sequence:

1. `Start-Process notepad -PassThru` to launch and capture the pid.
2. `AppActivate` with that pid to bring the window to the foreground.
3. `SendKeys` now reaches the window.

Measured: a notepad started with `Start-Process` survived as pid 49652, and `SendKeys` was delivered after `AppActivate`. **Every Windows 11 app launch should use `Start-Process`; never execute the executable directly.**
