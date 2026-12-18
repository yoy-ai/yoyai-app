# [governance] If a machine can verify it, build a gate; prompts only carry what the model alone knows

## Task
Decide whether a recurring failure should be fixed by adding rules to the prompt or by changing the structure. Someone proposes distilling 25 laws from a batch of zero-score tasks into the production prompt.

## Root cause
The post-mortem already refuted the prompt route:
1. **203 rules were already in the playbook and 17 tasks still reported false completion.** Rules talk; gates block.
2. Classifying 61 zero-score tasks: 26 were a dead observation channel, 18 ran out of steps, 17 were false completion — **none of them was "did not know the rule"**. Every one was machine-checkable.
3. The repair that actually worked (a 217-line pre-completion artifact gate) had been written and tested green, then committed to an archive branch 923 commits away from main — the change landed in the wrong place and never ran.

## Solution — the discriminator
> **If a machine can verify it, use a gate (code guard). Only what the model alone knows belongs in a prompt.**

- Did the file get produced → gate ｜ how many steps were used → counter ｜ did the screen change after the click → screenshot diff.
- "This macro approach is a trap" — that class belongs in the prompt.
- Every success claim needs artifact evidence: the file exists with size > 0, a read-back, or a tool return.

## Key insight
A commit being findable in the repository is not the same as that commit running in production. Verify ancestry (`git merge-base --is-ancestor <commit> main`) — a fix on an archive branch is invisible to every verdict and to every user.
