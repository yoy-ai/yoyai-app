# [data-integrity] An error is never a negative result

## Task
Batch-query any availability or status information — domain registration, username availability, product stock, account status — and some queries time out or hit a rate limit.

## Solution
- **Iron rule: an error is not a negative result.** A timeout, a 429, a 5xx or a parse failure is recorded as **unknown** — never as "available", "unregistered" or "not taken". Treating unknown as negative produces confident answers that are simply wrong.
- **Choose a machine-readable channel**: official query pages usually need JavaScript and the fetch tool gets nothing back. Use the official API or a WHOIS endpoint instead.
- **Rate limiting is expected behaviour**: batch queries need a rate cap and backoff (on 429, wait for `Retry-After`). Slower is correct — racing to a ban returns a pile of fake unknowns.
- **Classify into exactly three states**: confirmed positive, confirmed negative, unknown. List the unknown set separately and re-check it over a second channel (another API, a real browser) — never let it blend into the results.
- **Report the coverage explicitly**: "50 queried, 45 confirmed, 5 unverified" — never quietly drop the failures.
