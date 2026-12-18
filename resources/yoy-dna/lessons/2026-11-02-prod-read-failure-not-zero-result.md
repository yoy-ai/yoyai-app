# [honesty] "Nothing new" must never mean "I could not read it"

## Task
A scheduled check of an inbox or data source (email, feedback, an API, monitoring) reports "nothing new" — but the source was never actually read.

## Solution
- **"Read failed / status unknown" and "read successfully, zero results" are different facts.** State which one it is; never quietly deliver a failure as an empty result.
- **A missing credential, an insufficient OAuth scope, a 403 or a timeout are all "could not read"**, not "nothing there". Quote the error and the coverage (for example "the mail API returned 403 insufficient scope for the mailbox").
- **A user hearing "zero anomalies" stops watching.** Before reporting zero, ask: did I actually read successfully, or was the path never open?
- **Probe the credential with a real read periodically** — "it worked last time" does not mean it works now. Report a failed probe immediately rather than discovering it at the next run.
- **The correction path**: report the read failure honestly → present the fix options (grant the scope, re-authorise, read through an already-logged-in browser session) → act after approval.
