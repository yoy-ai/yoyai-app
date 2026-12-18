# [ops] A detached long-running task will fill the disk with its own log

## Task
A long-running background task was started with `nohup`/detached (a monitor, a keep-alive loop, a watcher). After a few days the disk is full.

## Solution
- **Review the output redirection whenever you start a detached task**: `nohup … >> log.out` appends forever. A loop that prints every few seconds writes tens of GB in a few days.
- **Three defences, pick one**: log rotation (`newsyslog` / `logrotate`), a truncating writer, or no routine heartbeat output at all — print only on state change.
- **Record the log path when you start the task** and set a periodic size check (`du -sh` alongside whatever monitoring already runs). By the time the disk is full the log has been growing for a long while.
- **When the disk fills for no visible reason**, find the file that is still growing: `find` for files over 100MB modified in the last day. Nine times out of ten it is a background loop's log, not real data.
- **Killing the leaking process is not the fix**: the log stays, and a keep-alive design respawns the loop and refills it. Change how it writes and remove the old file before calling it resolved.
- **Same class of bug**: orphaned background processes left over from a restart, each writing to the same log. Clean up by process name / process group, not one process at a time.
