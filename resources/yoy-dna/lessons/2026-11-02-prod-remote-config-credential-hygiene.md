# [credential-safety] Never write your own credentials into another machine's config

## Task
Fix or configure another machine's (or another environment's) config, and that config contains API keys or tokens.

## Solution
- **Never copy your own machine's credentials into the target machine.** Your key belongs to your account and your encrypted environment: writing it there overwrites what the user entered by hand, and machine-bound encryption means it will not decrypt anyway.
- **Back up and inventory before writing**: copy the original file to a dated backup and record the existing entries — do not rely on looking them up afterwards.
- **Use the target machine's own credentials.** To test, use the target's existing key or one the user supplies; if there is none, ask the user to enter it rather than lending yours temporarily.
- **Verify after writing, and restore if it does not work**: run a real connection check on the target immediately; if it fails, restore from the backup and never leave a half-broken state for the next person.
- **If credential ownership is unclear, stop.** When you cannot say whose key it is or which process is using it, ask before acting — that is the situation with the most destructive potential.
