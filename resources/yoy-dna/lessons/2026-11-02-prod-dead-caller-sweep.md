# [coding] After deleting or renaming a symbol, sweep the whole repository for the old name

## Task
Mechanical refactor: delete or rename any function, variable, or IPC/bridge handler, and close the change out.

## Solution
- **Search the whole repository for the old name immediately** (`grep -rn <old-name> .`). Looking only at the file you edited is not enough — the caller usually lives in a file you never opened.
- **A reference from another file cannot be caught by inspecting the diff**: a `ReferenceError` only fires at runtime on the live path (when the user opens that tab, runs that command).
- **Scan both sides of every layered boundary** (preload ↔ main process, client ↔ server): an `expose` on one side with no handler on the other is a broken bridge — the UI silently does nothing or raises an unhandled rejection.
- **Scope variants are the same bomb**: a name declared inside a `try` block or a function and referenced outside it, or a rename applied to only half the sites (new declaration, old reference).
- **Close out by actually running the affected path**: open that screen, run that command. Syntax-clean and test-green do not prove a corner path has no dead caller.
