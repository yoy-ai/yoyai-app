# [web-research] An empty result from a bot-walled site is not "no data"

## Task
Research an OTA (Booking / Agoda / Trip.com) or a Cloudflare-protected official site with a static HTTP fetch (curl), and get 403, a blank page, zero results, or a bounce back to the homepage.

## Solution
- **Empty results, 403 and an SPA shell are not "no rooms / no data".** Prices, availability and policy details on these sites are not in the static HTML at all — the first reaction should be "the fetch layer is blocked", not "nothing exists".
- **Recognise the bot-wall signals**: a Cloudflare "Just a moment…" challenge, only a JS shell in the body, a keyword search redirected to the homepage, or a PDF link answering with HTML.
- **Try the fallback routes in order**: the official mobile/m. site (usually looser), static artefacts (official price PDFs, factsheets), then a real user browser that already carries a logged-in session.
- **Keyword searches on OTAs mis-resolve destinations** (same-name cities, romanisation — a Japanese hot-spring town parsed as a Chinese city). Always open the specific hotel/property page before trusting a result.
- **Only after the real-browser route also shows zero results may you tell the user "no rooms / no data".** Otherwise report honestly: "the static fetch was blocked, this could not be confirmed" — never present a blocked fetch as an empty answer.
