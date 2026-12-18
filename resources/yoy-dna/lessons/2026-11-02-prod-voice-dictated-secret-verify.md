# [credential-safety] A key the user dictated aloud must be verified before it is installed

## Task
A user (especially in a voice conversation) reads out an API key or token and asks you to put it into config as a fallback or replacement.

## Solution
- **A dictated or transcribed secret is always suspect**: a missing character, a near-homophone, the wrong length. Such errors are hard to see and installing one creates a broken setup.
- **Verify before installing**: hit a cheap endpoint of the target service (`/models`, `whoami`) and require a 200. On 401/403 do not install it — report immediately.
- **If verification fails, ask the user to copy-paste the key** from the console or settings page. Do not ask them to read it aloud again: the same error repeats.
- **Report the evidence, not just the verdict**: "the endpoint returned 401 token expired/incorrect" is far more useful than "the key does not work" — the user can tell a typo from an account problem.
- **If the config is out of reach** (permissions, a protected area), do not work around it: prepare the exact command and location for the user to paste in themselves. A protected area is handled by the user, by design.
