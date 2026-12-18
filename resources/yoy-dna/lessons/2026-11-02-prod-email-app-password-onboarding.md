# [integration] App passwords are per account, and they must be assembled programmatically

## Task
Connect a Gmail or Google Workspace mailbox to an agent or mail tool over IMAP/SMTP using an app password.

## Solution
- **An app password cannot be shared across accounts.** Each Google account generates its own; using another account's password always returns `AUTHENTICATIONFAILED`.
- **Generation requires 2-Step Verification on the account** — and for Workspace accounts, an admin must have allowed users to enrol (a Workspace policy can block it). Without both, the feature is unavailable.
- **When the account does not support app passwords, `myaccount.google.com/apppasswords` silently redirects to the security page.** That redirect is the signal that the feature is switched off, not that you typed the wrong address.
- **The password is 16 characters in four groups of four**: assemble it from the pasted source programmatically and **never retype it by hand**. One missing character (length 15) produces a whole round of false diagnosis — check the length first when the connection fails.
- **Diagnose in order**: prove IMAP/SMTP works with a known-good account (network and mechanism), then test the new account — that isolates the problem to the new password.
- **A long-lived mailbox can hold hundreds of thousands of messages**: after connecting, have digests and scans read only the most recent N plus today's mail, never every unread message.
