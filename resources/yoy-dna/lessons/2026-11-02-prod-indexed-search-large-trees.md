# [filesystem] Searching a whole home directory: use the index, not a recursive walk

## Task
Find a file anywhere under the user's home directory (`find ~ -name …`). The walk never finishes, times out, and the task is stuck inside the search.

## Solution
- **Recognise the shape of the problem**: a home directory holds hundreds of thousands of files (node_modules, caches, Library). Walking it one entry at a time with `find` or `Get-ChildItem -Recurse` times out easily — the search strategy is the defect, not the pattern.
- **On macOS use the Spotlight index**: `mdfind -name "MISSION.md"` answers in seconds because the metadata index exists precisely so nobody has to walk the tree. `mdfind "kMDItemFSName == '*pattern*'"` covers pattern matching.
- **On Windows, Everything's `es.exe` is the same idea** — it reads an index and answers instantly, while native `Get-ChildItem -Recurse` has no index and stalls at the same scale.
- **Narrow the root whenever there is a clue.** If the likely location is known, scope the search there first and reserve a full walk for small directories.
- **Two-tier strategy**: indexed or narrow-scoped search first (fast path); only when that comes back empty consider a full scan (slow path), and expect it to time out — set a limit in advance.
