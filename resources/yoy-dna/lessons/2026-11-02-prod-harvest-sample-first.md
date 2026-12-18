# [data] Read one real sample in full before writing a harvest script

## Task
Write a script to harvest or parse a pile of output files (results, logs, exports, configs) to count, score or find something.

## Solution
- **Read one complete real sample (`cat` the whole file) before writing any code.** Do not assume the format: a results file may be plain numbers rather than JSON, and the last entry in a config list is often the one that matters.
- **Compare numbers as numbers** (python float, awk), not by string grep: `1` and `1.0`, `0` and `0.0` are the same value, and a string match for "1.0" silently misses every file that wrote `1`.
- **Verify directory depth before writing a glob.** Use `find` or `ls` to see the real paths first — an output tree can be five levels deep with extra segments in between. A glob one level too shallow returns nothing with no error.
- **A parser crash or an empty result is not "everything scored zero".** Separate "could not read it" (wrong format, wrong path) from "genuinely zero", and spot-check one or two raw files before reporting.
- **When the first output disagrees with the ledger or a known number, suspect your parser first** (wrong domain level, colliding dict keys overwriting each other, wrong sort field) — before adding more data sources.
