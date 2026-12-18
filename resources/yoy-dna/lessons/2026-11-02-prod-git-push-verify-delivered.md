# [git-delivery] A local commit is not a delivery — confirm the remote has your SHA

## Task
Finish a change in a repository and report to the user that it is done, making sure the work has actually been delivered and cannot evaporate.

## Solution
- **A local commit is not delivery.** Before reporting done, run `git status -sb` to see how far ahead of the remote you are and `git log origin/<branch>..HEAD` to list unpushed commits. Push first.
- **Verify after pushing**: `git ls-remote origin <branch>` must show your SHA. A rejected push (non-fast-forward, permissions, network) must be handled — never assume "it will sync eventually".
- **When a push is rejected, land safely**: do not force-push a shared branch. Push a branch under your own name as an anchor to preserve the work, then agree how to merge.
- **In a multi-machine or multi-person setup, everyone and CI only see the remote state.** Unpushed work does not exist for them. Report the commit SHA and the branch so it can be checked immediately.
- **"Done" includes delivered**: written + tests green + pushed to the remote. All three, or it is not done.
