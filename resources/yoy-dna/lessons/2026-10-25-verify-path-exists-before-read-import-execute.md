# [file-ops] DNA Lesson — Verify a Path Exists BEFORE Read/Import/Execute

**Date:** 2026-10-25
**Source:** Fleet audit 2026-10-24 (14h window) — 28× missing-file failures; agents referencing paths that do not exist (stale memory references, guessed paths, files owned by other agents/machines)
**Status:** Verified pattern — typical burn was 3+ wasted calls per incident (read_file fail → retry same path → python open() crash)

## Lesson

Before reading, importing, or executing against ANY file path you did not
personally create or list earlier THIS session — verify it exists first.
Never assume a path from memory, another agent's report, or a lesson.

## Why

1. Memory and lessons can describe files that were moved, deleted, or live
   on a different machine. A remembered path is a hypothesis, not a fact.
2. Retry-same-path after ENOENT is the #1 waste pattern: the file will not
   appear because you asked again.
3. Cross-agent paths are machine-specific: check on YOUR machine before use.

## Method

| Step | Tool | Rule |
|---|---|---|
| 1 | `shell_exec` | `ls -la <path>` (or `test -f <path>`) BEFORE first use. Missing? Locate: `ls` the parent dir, `find ~ -name '<basename>' -maxdepth 4` (macOS: prefer `mdfind -name`). |
| 2 | `read_file` | Prefer absolute paths derived from THIS session's tool outputs, not from memory or other agents' reports. |
| 3 | `shell_exec` | Missing file ≠ create blindly. Check `git log --oneline -- <path>` or ask the user if the file was expected to exist. |

## Trigger

Any read/import/exec against a path that is (a) older than this session,
(b) from memory/lessons/other agents, or (c) on a shared/multi-machine
workspace → verify first, one cheap `ls` beats three failed calls.
