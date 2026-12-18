# [process] An error that repeats needs a gate, not another note

## Task
The same error keeps happening in the same class of work — it has already been corrected and recorded, and it still recurs.

## Solution
- **Accept the reality: remembering a lesson does not prevent the repeat.** Even with notes loaded automatically, the same situation still breaks the same way (one mistyped path can recur dozens of times).
- **Any error that repeats twice graduates to a structural defence**: a pre-check (validate before acting), a post-gate (machine-check before delivery), or a structure where the error becomes impossible (change the interface so the wrong call cannot be made).
- **Put the defence inside the flow so it runs automatically** — a script, a checklist step, a CI-style check. Never in "I will remember next time".
- **Examples**: before delivery, verify the claimed artifact really exists; before writing a file, validate the path; before committing, run the syntax check.
- **Every recurrence is a signal that the existing gate is too weak** — add a gate, not another reminder.
