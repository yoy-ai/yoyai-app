# [shell-command] DNA Lesson — Create Files with write_file, NEVER Shell Heredoc

**Date:** 2026-10-25
**Source:** Fleet audit 2026-10-24 (14h window) — 25× syntax failures fleet-wide, worst offender was heredoc quote-mangling burning 3+ retries per incident
**Status:** Verified pattern — write_file path had ZERO syntax failures in the same window

## Lesson

When you need to create or overwrite a code/text file (Python script, config,
JSON, anything >2 lines or containing quotes) — use the `write_file` tool.
Do NOT use shell heredoc (`cat > file << 'EOF'`).

## Why

1. Heredoc via shell_exec multiplies mangling: nested quotes, `$vars` shell
   expansion with bare `EOF`, emoji/CJK corruption through relayed commands.
   The file arrives dead-on-arrival and you only find out at run time.
2. A syntax-dead script wastes 3+ tool calls: write → run → fail → debug →
   rewrite. One `write_file` call is reviewable, idempotent, and quote-safe.
3. Retrying the SAME heredoc after a syntax failure produces the SAME broken
   bytes. Change the method, not the attempt count.

## Method

| Step | Tool | Rule |
|---|---|---|
| 1 | `write_file` | DEFAULT for creating files. No quoting pitfalls, reviewable output. |
| 2 | `shell_exec` | Only if write_file is unavailable: heredoc with SINGLE-QUOTED delimiter (`cat > f.py << 'EOF'`) — never bare `EOF`. |
| 3 | `shell_exec` | After writing ANY script: verify before use — `node --check f.js` / `python3 -m py_compile f.py`. Never execute an unverified generated script. |
| 4 | `shell_exec` | One-shot multi-line Python: prefer `python3 - <<'PY' ... PY` over writing a file first. One layer of quoting only. |

## Trigger

Any time you are about to type `cat >`, `echo ... >`, or any redirect with
more than 2 lines of content, or ANY content containing quotes — STOP, switch
to `write_file`.
