# [task-control] "Stop it now" means stopping what would restart it

## Task
A user calls off a long-running task: "stop it all, stop burning money, I am away from the computer."

## Solution
- **"Stop" is not just killing the main process.** A long task usually has restart sources — scheduled jobs, watchdogs, monitor heartbeats. Leave them and the task comes back on its own.
- **Close it out as a checklist**: (1) kill the main process, then confirm zero remain with `pgrep`; (2) stop and remove leftover VMs, containers and child processes; (3) cancel every schedule, watchdog and monitor that would restart it; (4) check for anything else still writing output or holding a lock.
- **State the data safety explicitly**: confirm the work already produced (result files, outputs) is intact, say "no data was lost", and note what remains so the task can be resumed later.
- **Report with evidence, one ✅ per item** (process count = 0, schedule cancelled) — never just "stopped".
- **For anything that bills continuously** (metered APIs, ad delivery), say immediately that no new charges will be incurred from now on.
