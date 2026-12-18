# [verification] A syntax check passing is not the code running — smoke it in the real consumer

## Task
Code or config is edited, the syntax check passes, and you want to call it done — but syntax being valid does not mean it runs (`NameError`, undefined names, the wrong version loaded).

## Solution
- **Syntax checks (`py_compile`, `node --check`, `sh -n`) only catch parse errors.** They miss undefined names, broken imports and mismatches like `_V4` versus `V4`. Before closing out, run the real runtime path.
- **A smoke test means loading and executing a small step inside the actual consumer**: `python -c "import mod; mod.entry()"` or `node -e "require('./x').run()"` — prove it through the real execution path.
- **Before editing a config or fixpack, confirm which file is genuinely loaded** (loader path, search order). A stale copy or a missed directory level means you are validating the old thing and reading green.
- **Verify the verifier**: is the output shape right, and is it the final version? Treating an old version's output as the result manufactures false numbers.
- **A check that can only ever be green is not a check.** Give it a failure path — feed it a bad sample and prove it reports the error.
