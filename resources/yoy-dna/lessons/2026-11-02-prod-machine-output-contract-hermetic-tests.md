# [coding-tests] Keep stdout for machines, and make the tests hermetic

## Task
Your output will be parsed by another program (JSON on stdout), or you are running a regression suite and need to be sure the green is real.

## Solution
- **stdout carries only machine-readable output.** In JSON mode, all human logging goes to stderr — one extra debug line breaks the downstream parser, and the failure then looks like a downstream bug.
- **Flush before `process.exit`**: exiting while an async write is still pending truncates the output. Use a synchronous write (`fs.writeFileSync`) or explicitly await the flush before exiting.
- **Call local tools directly**: `./node_modules/.bin/<tool>`, not `npx`. `npx` may install a different version, so the result you measured is not the result the user's environment produces.
- **Tests must be hermetic.** A test that reaches the network produces false greens: an external service answering 200 and a cache layer can both mask a real injection-style defect. Block outbound network or mock every external dependency.
- **Do not trust an aggregate signal for asset verification**: "all in sync ✓" is weaker than sampling the actual asset bytes (content type plus size or content fingerprint). Aggregates and the real object can disagree.
