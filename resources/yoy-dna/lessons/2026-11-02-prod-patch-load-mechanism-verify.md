# [ops] Changing a file a long-running process reads: know the load mechanism first

## Task
Change a prompt, config or code file that a long-running process (runner, service, worker, bot loop) reads, and prove the change actually takes effect.

## Solution
- **Before editing, find the load mechanism**: grep the consumer's import site and determine whether it imports once at start-up or reloads per task. Get this wrong and the change never lands, however many times you edit the file.
- **A syntax check does not prove it loads**: `py_compile` or `node --check` only validate syntax. A module-level `NameError`, an undefined reference or a bad insertion point only surfaces on a real import — run the consumer.
- **A marker in the file is not proof of effect**: grepping the text while the process's memory holds the old version means dead code. Verify by importing and reading the symbol back, or by the consumer's injection log.
- **If it imports once, restart — and make the restart cheap first**: confirm the resume/skip logic (tasks with output already written are skipped), then verify the new process is running the new version.
- **Back up before each deploy and roll back automatically when compilation fails**, so the next restart does not crash the service.
- **In handover notes, separate "written" from "verified in effect"** — a false record makes the next instance redeploy work or skip a live incident.
