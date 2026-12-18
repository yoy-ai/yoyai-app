# [web-research] Scraping a JS-rendered listing: find the endpoint or use the search index

## Task
Enumerate a site's dynamic listing (a member directory, a catalogue, a merchant list), but the statically downloaded HTML contains nothing — the page renders through JavaScript.

## Solution
- **Empty static HTML means "do not keep scraping it".** JS-rendered listings never appear in a `curl` fetch; changing URL parameters or the state/view format does not help. Do not spend time there.
- **First route: find the public AJAX endpoint behind the page.** Open DevTools > Network > XHR/Fetch, see which API the page actually calls (the JSON response usually carries the complete data and ids), and request that endpoint directly.
- **Second route when there is no public endpoint: use the search-engine index to enumerate.** A `site:` query against the member-profile path lists public profile pages that are already indexed — stable, white-hat, and it does not break when the frontend changes.
- **Only if both fail, consider a real browser render** (headless). It is the most expensive option and breaks whenever the frontend changes; long-running jobs should prefer the first two routes as their data source.
- **Spot-check the enumeration** (open a few links at random and confirm they are real member pages) before treating the list as complete.
