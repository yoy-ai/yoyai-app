# [web-pwa] A PWA that will not install: the manifest may be blocked by CSP

## Task
A PWA will not install: `beforeinstallprompt` never fires and DevTools reports `no-manifest`, although the manifest file exists and is valid.

## Solution
- **Check the CSP before touching the manifest again.** With `default-src 'self'` in the page's Content-Security-Policy, a manifest generated as a `blob:` URL is blocked outright and the browser reports no manifest.
- **Allow the specific directive**: add `manifest-src 'self' blob:`, or serve a real same-origin manifest file and avoid `blob:` entirely. `default-src` is only a fallback and does not automatically permit `blob:`.
- **Verify in DevTools > Application > Manifest**, where the error is stated plainly (`no-manifest`, icon error, `start_url` error). Hard-reload after the change; do not guess.
- **The order of traps for "install never fires"**: (1) any error in the Manifest panel, (2) CSP blocking the manifest or icons, (3) service worker registration (HTTPS or localhost required), (4) only then the install criteria.
- **Platform note**: iOS Safari does not support `beforeinstallprompt` at all — installation there is Share > Add to Home Screen. Do not chase it as a bug.
