# [shell] Backticks and quoting: write the file first, execute second

## Task
Process content containing backticks, `$` or quotes (a commit message, document text, a code snippet) with a shell one-liner or a generated script, without a syntax error or silently executing the wrong thing.

## Solution
- **Backticks inside `sh -c` / `bash -c` are command substitution.** A commit message or variable containing a backtick is executed on the spot (destructive) or breaks the command. Such strings go in a file, never inline.
- **Generating a script from a template literal breaks when the body contains a backtick**: the string is terminated early and produces a `SyntaxError`. Write a separate file with safe escaping instead of building code inside quotes.
- **Prove the write after patching or writing a file**: read the key line back, parse JSON once, run `sh -n` or `node --check` on code. Never advance on an "written" acknowledgement alone.
- **Count the quoting levels explicitly**: inside double quotes `$var` expands, and embedded commands use `$(...)` rather than backticks. When unsure, split into two steps — write the file, then run it; trade complexity for reliability.
- **Before the first run of a generated script**, run a `--check`/dry-run or put `set -eu` at the top, so a syntax error stops immediately instead of leaving a half-executed state.
