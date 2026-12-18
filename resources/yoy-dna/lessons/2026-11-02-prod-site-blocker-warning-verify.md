# [browser] "Please disable your ad blocker" is a claim — verify before asking the user to change anything

## Task
A site shows a "turn off your ad blocker" modal that blocks the agent's work, and the agent is about to ask the user to disable an extension or change DNS settings.

## Solution
- **A modal's claim is not a fact.** Verify first: list the browser's actually installed extensions and check the DNS/network configuration — only ask the user to disable something once you have proved a blocker exists.
- **If it is a false positive and nothing is installed**, do not trouble the user with machine changes: remove or hide the dialog in the DOM and carry on with the task.
- **Asking a user to change their own machine is an expensive action**, so always verify first: turn "please disable X" into "I confirmed X is actually there".
- **These false positives are common on enterprise SPAs** (over-sensitive detection). After removing the modal the function usually works normally — verify the task result as usual.
