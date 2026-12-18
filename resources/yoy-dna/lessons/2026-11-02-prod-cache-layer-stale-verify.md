# [ops] "The server is correct" is not "the user sees the new version" — unwrap every cache layer

## Task
Brand assets (favicon, logo, OG image) or a server setting have been changed and verified on the origin, yet users or third parties (search engines, ad platforms, browsers) still show the old version.

## Solution
- **A correct origin is not a correct delivery.** Several layers sit in between: origin page cache (full-page caches such as LiteSpeed) → CDN → service worker → the browser → third parties.
- **Verify each layer with an HTTP request, not with the browser**: check the status code, byte size and SHA of the file you actually receive, and keep that separate from what a cached browser shows.
- **If a server-side change appears not to have run**, first prove the command actually executed (look at the plugin/snippet last-run record), then suspect the cache — a page cache will serve the old result for a server action that never ran.
- **To trigger a server-side action that a page cache protects**, call an entry point that is never cached (admin-ajax, an admin page, an API endpoint), then verify the file's SHA really changed.
- **Third-party caches (search-engine favicons, ad crawlers) are outside your control**: query the provider's own endpoint to see the version they currently serve, and expect a delay before it refreshes.
- **Report the layers separately**: "the file is 100% correct" and "the search engine still shows the old icon" are different facts. Name which layer is stale and when it is expected to refresh — never a blanket "it is not working".
