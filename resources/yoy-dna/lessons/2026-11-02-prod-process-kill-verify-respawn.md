# [process-management] SIGTERM is a request — confirm the process is gone before starting its replacement

## Task
Restart or replace any long-lived process (a local service, a background worker, a watchdog-managed task) and make sure the old one is truly dead rather than running alongside the new one.

## Solution
- **SIGTERM is a request, not a guarantee.** A process with a blocked event loop (loading a large model, native code, blocked disk I/O) will not receive or handle it. Fire-and-forget kills leave the old process alive.
- **Always perform the post-mortem check**: after sending the signal, confirm the target PID is gone with `ps` / `pgrep` before spawning the replacement. "I told it to die" is not "it died".
- **Set an escalation ladder**: SIGTERM → wait a reasonable grace period → if still alive, SIGKILL (`kill -9`; `taskkill /PID <id> /F` on Windows) → verify again.
- **Beware the twin orphan**: an incomplete kill plus a new process means old and new coexist — at best they fight over the port or write the same file, at worst several generations run in parallel, exhaust RAM and all die together.
- **Count the processes before and after replacing** (`pgrep -f <pattern> | wc -l`). More than expected means orphans — clear them before continuing.
