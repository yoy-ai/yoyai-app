# [api-network] "The API stopped working": read the status code to tell a bad key from a billing problem

## Task
Every API call fails suddenly, and the user needs to know quickly whether it is the key, the account balance or the network.

## Solution
- **Read the actual HTTP status and error code**, not the word "failed": `401` / `invalid_api_key` is a credential problem; `429` with `insufficient_quota` or a balance message is a billing problem; a timeout or connection error is the network.
- **One failing endpoint is not enough to conclude.** Call a second endpoint or model with the same key: if both return the same error, it is account-level (key or balance), not the endpoint.
- **Credential problem → replace or reconfigure the key. Billing problem → tell the user to top up or check the plan immediately**; do not burn time retrying other endpoints.
- **The same provider may run regional sites with independent wallets** (a China site and an international site, for example). Topping up one leaves the other reporting an empty balance — ask which one was funded.
- **Report the category plus the evidence**: status code, error code, which endpoints were tested. Never just "the API is broken".
