# [memory-system] Strip every internal marker at the boundary, and again at the history write

## Task
Chat history and the UI displayed text that was meant to be internal: a reasoning prefix and whole injected memory-context blocks appeared as if they were user messages.

## Solution
The relay boundary stripped one marker, `__YOY_THINK__`, but not the `[[INTERNAL-MEMORY-CONTEXT]]` wrapper that memory recall injects. Both history write paths, `saveHistory` in `relay-channel-methods.js` and `saveTopicHistory` in the topic manager, then persisted the unstripped markers, so they were replayed into the UI on every later load.

The rule: sanitisation belongs at two layers. Strip at the ingress boundary, and strip again immediately before anything is written to persistent history. A single filter will always miss the marker that was introduced after it was written. List every marker the system can inject and test each one against both layers.

## Why it bites
Once a marker reaches stored history, the leak survives restarts and reappears in every session that loads that topic, so the fix has to include cleaning existing records.
