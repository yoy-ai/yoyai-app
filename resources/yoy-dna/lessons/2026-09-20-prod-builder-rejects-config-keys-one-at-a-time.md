# [node-electron] Config keys the builder rejects must go, one at a time

## Task
The first Windows build failed in CI. The failure log pointed at the Electron builder's configuration schema.

## Solution
Two configuration keys were not accepted by the builder version in use. `build.win.differentialPackage` was rejected outright. `build.appx.capabilities` was rejected because capabilities belong in the appx manifest, not in the builder config.

The fix was to remove the first key and move the second into the manifest, then rebuild. Because the builder reports one schema error per run, each removal surfaced the next error; the build only passed after the whole block had been cleared.

The rule: when a packaging build fails on a schema, list every key in the failing block and compare each against the schema for the exact builder version in `package.json`. Fixing one key at a time costs a full CI run per key.

## Why it bites
A key that was valid in an older builder becomes a hard failure after an upgrade, with no warning until the build runs.
