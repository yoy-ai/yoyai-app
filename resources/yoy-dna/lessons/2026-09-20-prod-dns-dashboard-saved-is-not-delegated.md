# [api-network] A nameserver change reported as saved is not a nameserver change

## Task
A site was reachable from everywhere except one operator's browser. A nameserver migration the night before had been recorded as complete.

## Solution
The new nameserver hostname did not resolve at all, and the registry still delegated to the old provider with a six-hour TTL. The dashboard had shown the new nameservers as stored, but no zone for the domain existed in the new account, so nothing had ever been switched over.

The rule: after any DNS change, read the delegation back from an authoritative source rather than the provider dashboard. Run `dig NS <domain>` and `dig NS <domain> +trace`, and confirm the zone exists in the target account. A public resolver may still answer the old delegation while its cache lives out the TTL, so query the registry's own server rather than a resolver. A dashboard's "saved" state records what was typed, not what the registry serves.

Two further checks belonged in the same pass: the operator's local DNS cache, and whether a stale AAAA record was steering the browser to a dead address while IPv4 worked. "Everyone else can load it" narrows the fault to resolver state, not the site.
