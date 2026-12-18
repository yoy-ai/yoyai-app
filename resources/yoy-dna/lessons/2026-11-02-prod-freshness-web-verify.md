# [research-verification] Time-sensitive facts need a search in this turn, with a source and a date

## Task
Answer anything time-sensitive — prices, promotions, whether a business is open, stock, market data, platform content, policy terms — and judge whether it needs verification right now.

## Solution
- **Model memory is stale by default.** Training data has a cutoff, so prices, opening hours, whether a product still exists and whether content is still listed are all "unknown" — never common knowledge to answer from.
- **Search before answering**: a time-sensitive question gets a web search or a check of the official page before any number or "it is still available / still open" is stated. If nothing can be found, say plainly "this could not be verified".
- **Self-check "did I search this turn?"** — if the answer contains time-sensitive content and no search happened in this reply, treat it as high risk: verify, or switch to a conservative phrasing.
- **Attach a source and a date** ("the official site showed X in November 2026") so the user can judge freshness themselves.
- **Recommending a place (restaurant, shop) adds a location-specific check**: current opening status, dine-in or not, recent reviews — both the time-sensitive and the place-specific tests must pass.
