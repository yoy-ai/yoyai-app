# [desktop-automation] DNA Lesson — The Six Verification Laws (exam → production)

**Date:** 2026-10-25
**Source:** A 369-task desktop-automation benchmark run — ~40 zero-score tasks traced to agent behaviour, not app bugs (deselect loops, coordinate-vs-structure misses, values retyped from memory, styles set but never committed, work done but never saved, long inspections with zero data entry).
**Status:** Verified — these are general desktop-agent failure modes, not benchmark quirks.

## Lesson

Every zero we diagnosed was ONE of six discipline failures. They apply to ANY
desktop/app/browser job a YOY agent performs for a real user — not just exams.
Build the discipline in, not the task list.

## Why

The same three root habits produce all of them:
(a) acting without confirming current UI state,
(b) verifying by looking instead of by reading the actual stored value,
(c) ending the session without an explicit commit of the work.

## Method

| # | Law | Rule | Failure it kills |
|---|---|---|---|
| 1 | SELECT-ONCE | Read the current selection state BEFORE clicking; a second click on a selected item deselects it. Never "click again to be sure". | Deselect loops burning 50 steps |
| 2 | STRUCT-VERIFY | Confirm results by reading the real data (structure/values/cell range/object list), never by eyeballing approximate pixel positions. | "Looks right" but wrong object |
| 3 | NEVER RETYPE FROM MEMORY | Copy the label/summary/value from the source object (copy-paste or read-back). Do not reproduce it from short-term memory. | Slightly-wrong titles scoring 0 |
| 4 | MANDATORY COMMIT | Saving is an ACTION: explicit Ctrl+S / Save As / Apply, then confirm the file exists on disk. A perfect open document that was never saved = 0. | Full work lost at step cap |
| 5 | VERIFY CAP = 1 | After a verify, ACT. Verifying twice changes nothing; if verification fails, change METHOD (menu→keyboard, click→hotkey, dialog→Escape+reopen), never repeat the same attempt. | 50 steps of `ls -la` / re-inspection |
| 6 | DIALOG-ESCAPE | When a modal/menu path misbehaves twice, escape (Esc) and use the keyboard/shortcut path. Never fight a wizard for 20 steps. | Pivot/wizard cancel timeouts |

## Trigger

Before ANY click sequence on an app, and at the END of every desktop task:
run law 4 (did I actually save?) and law 5 (am I about to verify a third time?).
Any time a task involves selections, toggles, dialogs, or a "done" state.

## Two more laws (v2) from the same family

| # | Law | Rule | Failure it kills |
|---|---|---|---|
| 7 | GROUND TRUTH ONLY | Any fact to be entered (addresses, amounts, names, IDs) must be copied token-for-token from a source file/page actually opened this session. Inventing plausible data (e.g. "from memory of the area") = guaranteed zero + real user harm. | Fabricated addresses, self-declared VERIFIED |
| 8 | BUDGET FOR COLLECTION | When a task IS "gather N items then enter them", collection is the main task, not prep: reserve most steps for entry, inspect each source at most one pass, stop all inspection at 70% budget remaining. | Many steps spent viewing sources, zero rows entered |

Both are always-on core rules: they apply to any task that enters data or collects several items.
