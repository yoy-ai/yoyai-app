# [shell] macOS ships BSD tooling, not GNU — the difference fails silently

## Task
Process files or text with the shell on macOS (sed, grep, date, readlink). Commands fail silently or produce a syntax error, while the same command worked on Linux.

## Solution
- **macOS is a BSD toolchain.** `sed -n '10,+30p'` (relative ranges), `grep -P`, `readlink -f` and `date -d` are unsupported or behave differently — do not carry Linux habits across without checking.
- **`sed -i` needs the empty backup suffix**: `sed -i '' 's/old/new/g' file`. `\b` word boundaries do not work in BSD sed — use `perl -pi -e 's/\bfoo\b/bar/g'` or a `python3 -c` edit instead.
- **Line ranges: let awk count them.** `awk 'NR>=1234 && NR<=1263' file`, or compute the end line first and use `sed -n '1234,1263p'`.
- **Never guess a path.** Before acting, prove the file exists with `find` / `rg --files | grep <keyword>`. A missing path is the single most common cause of a failed step.
- **Guard long commands.** A default shell step is capped around 120s: add `timeout`, split into smaller steps (one file at a time), pipe large output through `| tail -20`, and run genuinely long work in the background while polling its log.
- **Two-platform rule:** if the command must run on both, write it in awk or python, which behave the same on either toolchain.

**Evidence source:** a 14-hour fleet sample — 24 shell failures from BSD/GNU confusion, 26 from non-existent paths, 28 from long-command timeouts.
