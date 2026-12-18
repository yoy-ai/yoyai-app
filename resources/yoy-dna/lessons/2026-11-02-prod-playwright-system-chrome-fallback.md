# [browser-automation] When the bundled Chromium fails, drive the system browser

## Task
Playwright automation cannot start: the bundled Chromium is missing, mismatched or fails to launch, and the browser task still has to run on the user's machine.

## Solution
- **When bundled Chromium will not start, launch the real system browser** with `launch({ channel: 'chrome' })` (`'msedge'` on Windows). Do not start by downloading a large browser binary into the user's repo.
- **Run capability spikes (install the module, try a launch, take a screenshot) in a temporary directory** such as `/tmp`, never inside the user's repository — a stray `node_modules` pollutes the deliverable. Clean up afterwards.
- **On `Cannot find module 'playwright'`**, first confirm the working directory and where `node_modules` actually lives: point `NODE_PATH` at the existing install or install locally inside the spike directory. Do not reinstall into the user's project.
- **Step output can be truncated**: when a tool returns only a summary, capture the full stdout per step (write to a log, read the log) — otherwise you cannot tell which step failed.
- **Verify with real browser evidence** (a screenshot, a DOM assertion). A unit test proves the decision logic, not that the browser layer works.
