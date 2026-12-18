# [testing] Identify the test runner before you quote any count

## Task
Report how many tests pass or fail. The number is quoted from a run whose runner was never identified — so the figure and the failure list describe different machines, or the run did not execute the tests at all.

## Solution
- **Ask the repository what its runner is, before reading any count:**

```bash
node -e "const s=require('./package.json').scripts||{}; console.log('RUNNER:', /\bvitest\b/.test(s.test||'')?'vitest':(/\bjest\b/.test(s.test||'')?'jest':'UNRECOGNISED'))"
```

- **The report must name the runner and its version.** If the invocation was not `npx vitest run <file>` (or the project's own runner), then the count it printed is not a measurement of this repository.
- **A count without a runner is a claim, not a result.** Quote the exact command in the same line as the number.
- **Two runners in one repository is a defect, not a nuance:** a test written for one runner silently does not run under the other, and the suite looks smaller than it is.
