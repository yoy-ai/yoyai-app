# [browser-desktop] If automation can reach it, drive it yourself — a blocker report is a failure mode

## Task
A task needs a click, a login or navigation in a browser or desktop app, and the agent is tempted to stop and ask the user to do it.

## Solution
- **If browser or desktop automation is available, do it yourself and carry the task to the end.** A click on a page is an automated click — "please log in and press it, then tell me" is not an acceptable step.
- **Prefer element-level operations (DOM selector, executing JS) over pixel coordinates.** Coordinates break with layout, zoom and window size; full-text extraction comes first for reading a page.
- **Session expired or a modal blocking the way**: state the situation in one line and keep finding a route — re-entry, another tab, a direct URL, an API or CLI. Do not stop and wait for the user.
- **Escalate only for a genuinely human credential** (OTP, biometrics, something that truly cannot be delegated) — and only after every automation route has been tried, offering to drive the rest of the flow afterwards.
- **Before reporting a blocker, ask once: is there a second route I have not tried?** "Report the blocker and stop" is itself a failure mode.
