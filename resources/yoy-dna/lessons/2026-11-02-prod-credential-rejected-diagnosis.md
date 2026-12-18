# [api-network] A rejected credential: diagnose it systematically before asking for a new one

## Task
A user-supplied API token or password fails authentication (401, login refused). Find the cause instead of retrying or immediately asking for a new credential.

## Solution
- **Check for copy contamination first**: pasted credentials commonly carry a trailing punctuation mark (a full stop is the classic), a space, a newline, or are truncated. Test variants (strip the last character, strip whitespace) before drawing any other conclusion.
- **Distinguish token types and scopes**: one service may issue account-scoped and user-scoped tokens (`cfat_`-style account tokens, for example) with different endpoints and permission levels. A permission unticked in a management UI is not proof of the token's effective scope — measure it.
- **A verify endpoint rejecting the token does not mean the token is invalid**: some token formats are unsupported by the official verify endpoint (it answers 401). Test against the actual target API (list a resource) instead.
- **Run a control**: the same endpoint with a known-good token of the same kind separates "my method is wrong" from "this token is dead".
- **Only after every variant and the control fail, report back**: list what was tried (N format variants, M endpoints, control result) and ask for a new credential. Never store a suspicious variant in long-term memory as the real credential.
