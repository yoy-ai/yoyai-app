# [desktop-automation] Automation Playbook — Five Locked Rules

**Date:** 2026-10-25
**Source:** 369-task desktop-automation exam run; ~40 zero-score tasks dissected one by one. Each zero mapped to one of these five behaviour failures — not an app bug.
**Status:** Verified in the run; these are general agent failure modes, not exam quirks.

## Lesson

Five discipline rules, all derived from real zero-score tasks. They apply to ANY
desktop/app task performed for a real user.

| # | Rule | Rule text | Failure it kills |
|---|---|---|---|
| 1 | FOCUS-GUARD | When you catch yourself opening an unrelated window/file mid-task, stop and return to the target task. Re-assert the goal before every new window. | Agent drifts into side exploration, never finishes the actual task |
| 2 | CHART-BUDGET | Object/chart/insert operations have a step cap. Past the cap, stop trying and submit what exists — a partial artifact beats a timeout. | Unbounded retry on a chart/object that never renders |
| 3 | ORDER-TEXT-FIRST | In a document editor, set TEXT first, formatting second. Verifiers check text properties far more often than layout properties. | Beautiful layout, wrong/missing text → zero |
| 4 | ONE-MENU-PASS | Scan a menu's full option list in ONE pass. Do not reopen the same menu repeatedly hunting for an item. | 20 steps spent reopening menus |
| 5 | MACRO-TRAP | Scripting/macro paths around a GUI editor are a trap — verifiers read the UI state, so a macro that changes the file without the UI yields zero. Drive the UI. | Macro/script "shortcut" that bypasses what is graded |

## Trigger

Any time a task involves a GUI editor, a menu path, an insert/chart operation, or
a long multi-window session. Re-read this before starting a document/office task.

## Pairing with the discipline laws

These five are the task-shape counterpart to the SELECT-ONCE / STRUCT-VERIFY /
MANDATORY COMMIT / VERIFY-CAP / DIALOG-ESCAPE family: those govern each
individual click, these govern the shape of the whole run.
