# [dev] Resuming half-done work: the brief is a hint, the disk is the truth

## Task
Take over or continue a task left half finished (a scheduled task firing again, a handover, a teammate's work in progress). The brief says work remains, but you do not know whether that is accurate.

## Solution
- **Progress in the brief is a hint, not the truth.** The description may say "the next unit is p3" while disk and git are already at p4. After reading the ledger, always check reality: `git log --oneline -10`.
- **Defend against both directions**: "done but not recorded" (last round changed something without logging it) and "recorded but not done" (status written as done with no commit and no result). Check both.
- **An interrupted round leaves work in progress**: untracked or modified files may be a half-finished product from the previous hand. If it carries a tag or comment, verify the reference exists and finish it — half-done is not garbage.
- **Parse structured logs defensively**: jsonl files contain broken lines (two JSON objects concatenated, truncated writes). Skip bad lines with a per-line try/catch so one bad line does not make the whole ledger unreadable.
- **Redoing completed work has real cost** (overwriting someone's result, duplicate API calls, rerunning a job that takes hours). Start by inventorying exactly what is still missing, and lock onto the genuinely next undone item.
