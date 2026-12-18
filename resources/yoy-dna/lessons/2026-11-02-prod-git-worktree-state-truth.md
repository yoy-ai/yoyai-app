# [dev] Before starting work in a repo: worktree, HEAD and refs are the truth

## Task
Pick up or continue an engineering task in a git repository — fix a bug, finish a teammate's half-done work, verify a change is on main.

## Solution
- **`git log` in a working tree does not show what main contains.** With HEAD detached on another branch or commit, the existing commit chain is invisible. To judge "did main regress" or "does it include this change", query the remote ref itself (`git ls-remote origin refs/heads/main`) — and use the exact refspec, since a pattern match can hit backup refs.
- **An updated main ref does not mean the working tree is updated**: a checkout can still hold old contents. Verify with `git status` and `git diff main`, or open a temporary worktree (`git worktree add`) so reading main does not disturb anyone's work.
- **Always check `git status --short` before starting**: dirty files may belong to someone else (a parallel task, a teammate, your own previous round). Do not sweep them into your commit; isolate with a stash or a fresh worktree.
- **Status notes in commit messages go stale** ("2/8 red", "fixed"). The actual test output is the ground truth — run the suite rather than trusting the note.
- **Taking over half-done work: verify before continuing.** Read what exists (grep the file contents, see how many tests are green) and then decide to adopt or redo — that avoids duplicate work and misjudged conflicts.
