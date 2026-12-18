# [automation] Probe the credential, the permission and the quota before an automation run

## Task
Run an automation task that calls an API or uses stored credentials (scheduled or on demand), and make sure the credential, the permission and the quota are actually usable first.

## Solution
- **Before starting, run the cheapest live probe**: a cheap API call (`whoami`, a one-item list, a quota endpoint) that proves the token works now. Never trust "it worked before" or a document that says so.
- **Judge permission from evidence**: a 403 means the scope is insufficient — change the plan immediately (ask the user for the grant, or switch to a manual dashboard step) instead of trying endpoints one by one.
- **Separate "credential invalid" from "network blocked"**: expired token, revoked token and a WAF/firewall block look alike. Compare against a known-good environment or endpoint before concluding.
- **On quota/key exhaustion, stop and report** (which key, when it resets). Never leave a half-run task in an inconsistent state; fail over to a backup key if one exists, otherwise skip this round cleanly.
- **If the credential genuinely does not exist, switch to the credential-free path** (local verification, a mock, a manual step) instead of retrying the same dead end.
