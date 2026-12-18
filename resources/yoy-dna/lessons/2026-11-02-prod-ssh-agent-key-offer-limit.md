# [remote-ops] "Permission denied (publickey)" with a valid key: the agent offered too many keys

## Task
An SSH connection to a remote machine (a Mac mini, a Linux server) suddenly fails with `Permission denied (publickey)`, although the key itself is correct.

## Solution
- **By default the agent offers every key it holds, one after another, and most servers cap auth attempts** (`MaxAuthTries`, commonly 5). With enough keys, the connection is dropped before the right one is tried — so the key is not wrong, it was never reached.
- **Name the identity explicitly**: `ssh -i ~/.ssh/<key> -o IdentitiesOnly=yes user@host`, and for long-lived connections put `Host` / `IdentityFile` / `IdentitiesOnly yes` in `~/.ssh/config`.
- **`IdentitiesOnly=yes` makes SSH use only the specified key** instead of walking the whole keychain — essential on automation hosts, jump hosts and machines with multiple accounts.
- **Diagnose in one step**: `ssh -v` shows which keys were offered and which was rejected. "No more auth methods available" means the attempt limit was exhausted — add `IdentitiesOnly`, do not change the key.
- **Windows behaves identically**: the built-in OpenSSH supports `-o IdentitiesOnly=yes`, and keys loaded into the ssh-agent service are all offered the same way.
