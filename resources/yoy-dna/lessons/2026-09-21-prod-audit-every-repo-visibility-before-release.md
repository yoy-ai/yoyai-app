# [security] Audit every repository's visibility before a source release

## Task
Before any release, confirm that no unencrypted source could become public. The concern was a codebase being pushed to a public repository by mistake.

## Solution
A full account-wide inventory found one repository that was still public. It held a large `JSON` registry of model specifications, pricing and context windows, around `536KB`. That is competitive data rather than source code, but it should not have been open either. `git log` was read to establish how long it had been visible, and the repository's workflow files were checked for a leaked token.

The rule: before a release, list every repository in the account with its visibility and check each one against what it actually contains. The dangerous repository is rarely the one being worked on; it is the old one nobody remembers. Run `gh repo list` with the visibility column and read every row; visibility is a per-repository setting, so "the main repo is private" says nothing about the rest.

A block on destructive commands in the tooling also changed how the audit ran: the check was split into separate read-only steps instead of one combined command.
