# [concurrency] Duplicate messages mean duplicate consumers — count the processes first

## Task
The same credential (a bot token, API key, polling loop) appears to be consumed twice: the user receives duplicate messages, an action happens twice, or a 409 conflict appears. Diagnose and fix the root.

## Solution
- **Count the consumers before reasoning about logic.** The first step on seeing a duplicated side effect is `ps aux | grep` for how many processes hold the same token or are connected to the same service — not a theory about deduplication.
- **Two processes polling one bot token each answer once.** Long-poll protocols like chat platform APIs or IMAP IDLE have no lock: each consumer assumes it is the only one.
- **In-memory guards (`if (this._polling) return`) only prevent re-entry inside one process.** They are useless across processes or instances; cross-process exclusion needs a lock outside the process.
- **Use an atomic lock**: `mkdir` a lockfile (writing the PID and a heartbeat timestamp), or an OS-level mutex. Acquire before starting; if you cannot, check whether the existing lock is stale (owner dead) before taking over.
- **When the service itself signals conflict** (a 409), a passive circuit breaker is not the fix — kill the extra consumers and enforce a single-instance lock. Retrying faster makes it worse.
