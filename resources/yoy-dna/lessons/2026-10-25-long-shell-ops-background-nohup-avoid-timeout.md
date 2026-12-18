# [shell-command] DNA Lesson — Long Ops Run in Background (nohup), NEVER Foreground

**Date:** 2026-10-25
**Source:** Fleet audit 2026-10-24 (14h window) — 67× shell_exec timeout, the single biggest non-bug failure class; foreground downloads/installs/index builds killed at 120s, then NAIVELY RETRIED with the same timeout
**Status:** Verified pattern — background+poll had near-zero timeout losses

## Lesson

If an operation could take longer than ~20 seconds (model download, large
transfer, pip/npm install, indexing, media processing, full test suite) —
do NOT run it foreground. Background it and poll the log.

## Why

1. Foreground long ops die at the tool timeout, wasting the whole run.
2. Retry-after-timeout of a NON-RESUMABLE op wastes quota and achieves
   nothing — the op needs a different execution SHAPE (background), not
   another identical attempt.
3. Silence ≠ hung: a background job with no output is usually still working.

## Method

| Step | Tool | Rule |
|---|---|---|
| 1 | `shell_exec` | Estimate first: download size ÷ bandwidth, dataset size, test count. If >20s — background it. |
| 2 | `shell_exec` | `nohup <cmd> > /tmp/<task>.log 2>&1 & echo $!` — then poll the LOG (`tail -3 /tmp/<task>.log`), not the process. |
| 3 | `shell_exec` | Chained jobs: append `&& echo DONE_<token>`; poll for the token. |
| 4 | `shell_exec` | If the tool supports it, pass a larger explicit `timeout` (e.g. 300–600s) instead of relying on the default. |
| 5 | `block_run` | Multi-step long jobs: idempotent steps + progress markers, resume from last marker instead of restarting. |

## Trigger

Any command involving download, install, index build, media processing, or
>10s estimated runtime → background + poll, or explicit large timeout.
