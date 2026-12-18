# [node-electron] An unexplained shutdown was a dev-mode file watcher, not a crash

## Task
An Electron app shut down in the middle of a running turn, with no crash report. The cause was not obvious from the logs.

## Solution
The first line written by the new process was `Dev build changes detected: main.js, relay.js, tool-executor.js, package.json`. A source edit had triggered the development-mode watcher, which kills and restarts the instance whenever files change. The same log also carried a `Recovered crashed turn` record, naming the turn that had been cut off.

The rule: when an instance dies without a crash report, read the first lines of the next process's log before investigating anything else. A watcher restart announces itself there. Grep the log for the watcher's own phrase, `Dev build changes detected`, and for `main.js` in the file list that follows it. If the instance is meant to be long-lived, it must run a packaged build, because a dev watcher will restart it on every source edit.

Five evidence sources settled this in one pass: the crash reporter, system sleep and wake events, the launching process, the jobs running at the time, and the keep-alive script's log.
