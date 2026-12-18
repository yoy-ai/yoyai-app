# [scheduling] A recurring task whose queue is empty should idle cheaply, then propose its own retirement

## Task
You operate a recurring task (fires every N minutes, or daily), and the work queue behind it is fully drained. Decide what this run should do.

## Solution
- **Each trigger, first check whether there is real work**: read the task list or status file as it is now, and only act if unfinished items remain. An empty queue means idle handling — do not perform the steps just because the prompt says so.
- **Idle handling must be cheap**: one log line (timestamp + why idle) and one acknowledgement. Repeating the same read-only sweep run after run burns resources and produces no new information.
- **After three or more consecutive idle runs, propose a change**: cancel it, reduce the frequency, or repurpose it (a daily digest, for example). Do not let a schedule spin for nothing.
- **Even "the queue says done" needs a spot check**: a status file can lag (work done but not recorded, or recorded but not actually done). Verify one or two items against disk reality (files, git, tests) before accepting it.
- **Idle ratio is a health metric for a recurring task**: if most runs are idle, the schedule is designed wrong — that is a scheduling problem, not an execution problem.
