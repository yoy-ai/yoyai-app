# [browser-automation] A 200 for a missing file is not success on an SPA host

## Task
Verify that the site's `llms.txt` and `llms-full.txt` were live. Both returned HTTP 200, yet an AI crawler would have received useless content.

## Solution
Both URLs answered 200, but the body was the site's HTML shell. The static host serves an SPA fallback: any unknown path returns `index.html` with a success status. The files had simply never been copied into the deploy directory, which held `robots.txt` and `sitemap.xml` but no `llms.txt`.

The fix was to add the files to the deploy output and to change the check from "does it return 200" to "does it return 200 with the right `content-type` and a body that starts as expected".

The rule: on a host with SPA fallback, never accept a status code as proof a static asset exists. Check the `content-type` header and the first bytes of the body. A missing text asset that answers with `text/html` is a 404 wearing a success status.

## Why it bites
Uptime monitors and spot-checks both pass, so the gap is invisible until a crawler indexes HTML in place of plain text.
