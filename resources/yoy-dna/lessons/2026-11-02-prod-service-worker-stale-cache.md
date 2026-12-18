# [web-deploy] Two versions of one URL on two devices: suspect the service worker

## Task
After deploying a site update, users (especially on phones) still see the old page while a desktop browser shows the new one. Decide whether it is a server problem or a client problem, and fix the root.

## Solution
- **Same URL, two versions on two machines → suspect an old service worker first.** Do not redeploy or change the server: a service worker intercepts requests on the device and serves its old cache, so no amount of server-side work changes what that device sees.
- **Get evidence before acting**: inspect the live service-worker registration (does it call `skipWaiting` / `clients.claim()`, does the cache name carry a version?) rather than assuming "it is probably the cache".
- **Deploy a self-healing update**: the new worker takes over immediately — `self.skipWaiting()` plus `clients.claim()` — and old caches are deleted on activate, with the version in the cache name.
- **Verify on the device that has the problem**, or against an incognito window. Desktop Chrome working does not mean the phone works: cache, service worker and webview behaviour differ per device.
- **Only blame the server once the service worker is ruled out**: for a site with no service worker, consider the CDN edge cache (purge it) and the browser HTTP cache (hard reload).
