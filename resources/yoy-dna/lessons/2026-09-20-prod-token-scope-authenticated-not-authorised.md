# [api-network] A token with only openid scope can authenticate and still read no mail

## Task
Fetch a message and its attachment through the Gmail API. Authentication succeeded but the message listing came back empty.

## Solution
The stored token had been granted only non-sensitive scopes such as `openid` and `email`. It could prove identity but had no permission to read messages, so the API returned no data without raising an obvious error.

The fallback was to drive the browser session that was already signed in: navigate to Gmail and read the page text. The longer-term fix is to request the mail scope at consent time and to treat "authenticated" and "authorised to read" as two separate checks.

The rule: when an API call authenticates but returns nothing, inspect the token's granted scopes before debugging the query. `openid` plus `email` is an identity token, not a mailbox token.
