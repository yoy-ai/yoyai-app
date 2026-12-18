# [shell-command] An empty `&&` chain is an ANSWER — "exit code 1 with no output" is not a failure to retry

## Task
Probe state with `cmd 2>/dev/null && echo OK` (a lock file, an environment variable, a directory). The probe returns "Exit code 1 with no stderr. No output." and the instinct is to retry the same command.

## Solution
- **The exit code of `a && b` belongs to the last command that ran**: when `a` fails (for example `ls /tmp/x` finds nothing), the whole chain exits non-zero and `b` never runs.
- **That shape is not an error — it is the answer**: `ls -la /tmp/group_lock 2>/dev/null && echo LOCKED` printing nothing means the lock does not exist. Retrying cannot change that.
- **Restate the probe before acting**: replace "did it fail?" with "what is the state?" — then take the branch the state implies.
- **Add a stated negative branch when the answer matters**: `... && echo LOCKED || echo FREE` turns a silent exit into a readable fact.
