# [ops] Is the job still running? Check the process, not the log

## Task
Decide whether a background job or service is still alive — during an incident, in a periodic check, or when writing a watchdog or health check.

## Solution
- **Verify the process directly**: `pgrep -af <pattern>` on macOS/Linux, `tasklist | findstr` on Windows. Never use a proxy signal (a log file exists, the port was open earlier, the last check said OK).
- **Log files both fake life and fake death**: a leftover log from an earlier run looks like a live one, and after a restart the process writes to a new file while the old one stops updating.
- **A health check must cover both ways of dying**: hang (log stops but the process is still there) and crash-exit (the process is gone). A watchdog that only tests log freshness reports OK after a crash with zero processes.
- **Remembered PIDs, log paths and output directories go stale** after several restarts. Read the actual command line from `ps` to find where it writes now; a new PID with an old path is a red flag.
- **Before killing a process, double-check that it really is broken**: tail the current log plus its CPU time. Judging by a stale log kills a healthy process, and that costs real hours of work.
