# [web-ops] "Saved" is not "live" — verify redirects from outside with a real request chain

## Task
Set redirect or URL rules on a user's website. The admin panel says the save succeeded — now prove it is actually in effect.

## Solution
- **A panel saying "saved" is not the redirect working.** Always follow the whole chain from outside with `curl -L` and check the final URL and status.
- **Read every hop.** A `www` → non-`www` first hop can make an intermediate result look like it went nowhere; only the final hop counts:

```bash
curl -sIL --max-redirs 10 <url> | grep -iE '^(HTTP/|location:)'
```

- **Write the expected destination down first** (final URL + expected status). If the live result does not match it, the change has not taken effect — do not accept it.
- **Old URLs must 301 to the new one**, and URLs in the sitemap must be sampled with `curl`: a sitemap entry that 404s live is traffic being lost right now and must be reported immediately.
- **Windows:** `curl.exe -L` ships with Windows 10+, or use `Invoke-WebRequest -MaximumRedirection 10`.
