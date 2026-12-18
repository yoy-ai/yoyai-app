# [scheduled-tasks] Before re-running a failed scheduled job, check for its orphan

## Task
A scheduled task timed out or failed last round and is firing again. Decide whether to rerun immediately or check something first.

## Solution
- **Before rerunning, always check for an orphan process**: `pgrep -f <job>`, read the state file (done/total), and reconcile against the number of real output files. If the count does not reconcile, do not press the button again.
- **A tool timeout that killed the wrapper does not kill the job.** A background job (started with `nohup` and similar) may still be running; blindly starting it again means two processes fighting over the same state file and corrupting progress.
- **Duplicate processes hit external services twice** (a mailbox, a metered API), which triggers quota or over-quota blocks and makes everything worse.
- **Use a lock**: write a PID or `flock` file when the job starts; the next round reads the lock first and skips while it is live, or takes over if the job can resume. Clear the lock only on completion.
- **When the state file does not match the real file count, stop and report the difference** — never continue on an estimate.
