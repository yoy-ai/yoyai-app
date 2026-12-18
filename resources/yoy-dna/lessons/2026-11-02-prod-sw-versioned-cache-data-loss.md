# [web-pwa] A versioned service-worker cache can delete the user's only copy of their data

## Task
After each deployment, the only offline copy of a user's data on their phone (conversations, drafts) is wiped and the app opens blank offline. Explain why and prevent it.

## Solution
- **A versioned cache name plus "delete old caches on activate" clears the store on every deploy.** If user data lives only in the cache, each release destroys it.
- **Separate the static shell from user data**: the service worker cache holds only the app shell (HTML/JS/CSS, always rebuildable), while anything the user created goes into IndexedDB, localStorage or a server sync — never into a versioned cache.
- **Test offline behaviour, do not reason about it**: run two probes with a real Chrome profile — (1) offline on the same build (data should be present), (2) offline after deploying a new build (is the data still there after activate?).
- **Before deploying, ask: "will this update delete anything on a user's device?"** If yes, migrate the data first (copy-then-delete inside activate) or move it out of the versioned cache.
- **After an incident, check whether data was deleted or merely quarantined** — an old cache sometimes still exists in DevTools > Application > Cache Storage and can be recovered — but never rely on that as the design.
