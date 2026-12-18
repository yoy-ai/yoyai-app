# Windows Fleet Ops Scripts

Copied from live box (andy-laptop, 2026-11-01) so they stop existing only as
untracked local copies (Alex report item #8).

- `fleet-restart-0530.ps1` — the 05:30 daily fleet restart task body
  (scheduled task: "YOY Fleet 0530 Restart").
- `win-sync-gate.js` — Windows-side sync gate (baseline re-seeded 2026-11-01
  after the sync-gate wipe; see Alex's #383 notes).

⚠️ The scheduled tasks still point at the live paths on the box
(`C:\Users\mr173\YOY\watchdog-state\fleet-restart-0530.ps1` etc.). This copy is
the upstream source of truth — apply changes here first, then sync to the box.
