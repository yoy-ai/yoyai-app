# [memory-system] "I have lost all my memory" was three silent failures in the semantic layer

## Task
Users report that every assistant has lost its memory. Verify on the machines rather than answering from memory.

## Root cause
Three bugs stacked, all failing silently:
1. The `rebuild()` gate tested `isReady()`, and after the embedder idled and spun down that was permanently false — so rebuild silently refused.
2. The deferred rebuild called a method that did not exist (`rebuildFromCorpus()` instead of `rebuild()`), so the first attempt raised a `TypeError` that was swallowed.
3. `store.saveConversation()` used the same wrong gate — every conversation was skipped at the queueing stage, so the table had never been written.

**The impression "no memory" is not "memory deleted"**: literal memory (daily logs, facts) was intact; the semantic recall layer was dead. An empty lesson index logged at `debug` level only — no metric, no alert.

## Solution
- Point all three gates at the write-readiness check (`_writeReady()`).
- If vectors are empty while a corpus exists, rebuild once automatically at start-up, self-limited by row count so it cannot loop.
- **Never load benchmark data into real memory.** Sample and verify before treating any corpus as real history — four benchmark corpus directories were purged after this.

## Key insight
Silent failure was the common root of all three. Any recall or index subsystem needs a row-count health check and an alert on silent death — a swallowed catch plus a debug-level log plus no metric is the exact combination that lets a whole layer die unnoticed.
