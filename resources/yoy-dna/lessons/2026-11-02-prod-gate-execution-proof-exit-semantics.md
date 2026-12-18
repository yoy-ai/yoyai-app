# [verification] A green gate is only worth what its execution proof is worth

## Task
A script or gate verifies something — a test gate, a pre-deploy check, a health check — and you need to be certain it actually ran and that "green" is trustworthy.

## Solution
- **Exit 0 is not a pass.** A script can exit 0 after `command not found` (exit 127 in a subshell that is swallowed), after an early `return`, or because the branch that does the checking was never reached. Before accepting green, confirm the gate produced output.
- **Cross-platform command differences can erase the gate entirely**: macOS has no `timeout` (that is GNU coreutils) — a gate wrapped in `timeout` may simply not run on a Mac. Use `gtimeout` (install coreutils) or implement the limit inside the script.
- **Make the gate self-verify**: print a marker at the end plus how many items were actually checked. If the marker is missing, treat the gate as never having run and run it again.
- **Guard against false negatives too**: a preflight that cannot read a credential stored in an unusual place will report "no credential". Distinguish "I could not check" from "it genuinely is not there", and find the right location.
- **Say what the gate does not cover.** If it only tests A, do not let the user believe B was verified — the scope of a green light must match the scope you claim.
