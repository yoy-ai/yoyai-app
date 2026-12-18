# [browser-automation] Driving an admin console SPA when no API is available

## Task
An admin console SPA (an identity provider's admin console, a database dashboard) has no usable API, or the user requires the browser UI — but the page's content cannot be read, clicks do nothing, and a file must be uploaded.

## Solution
- **Precondition: if the console has an official API, always use the API first.** This is the UI execution layer for when the API does not exist, is forbidden, or the user explicitly asked for the browser.
- **Reading content**: when JS `innerText` returns blank or very short (closed shadow DOM, lazy render), do not scan the whole DOM — find the container div that actually holds the text. If that fails, fall back to a screenshot.
- **Navigation**: when synthetic clicks on rows or buttons do nothing (the SPA intercepts them), collect the page's real `<a href>` values and navigate to the target with a native navigation instead.
- **A deep direct URL 404s** (SPA client routing): stop hitting it. Go back to the list page (users / tables / posts) and click down the UI path level by level.
- **File upload**: when a coordinate click cannot open the native file dialog, build a `File` from base64 and put it into the `<input type="file">` through `DataTransfer`, then dispatch a `change` event.
- **Verification**: these SPAs do not show the new state immediately after saving. Wait for the page to finish loading, refresh once, then read the state back. Do one target at a time and confirm each before starting the next.
