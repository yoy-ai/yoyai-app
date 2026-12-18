# [web-deploy] Deploy from a clean folder and verify the live asset byte for byte

## Task
Deploy a static site (or any file bundle) — make sure the uploaded content is clean and that the live site really serves the new version.

## Solution
- **Build a clean deploy folder** holding only what is meant to go live, copied from the source. Never upload the repository root directly; scripts, `.env` files, tests and internal docs ride along with it.
- **Compare hashes before deploying**: compute the SHA of the key file (`index.html`) and compare it against the pinned baseline. If the bundle holds the wrong version, stop.
- **Beware SPA fallback false success**: a catch-all route answers 200 with the index shell for any path, so "the URL responds" is not "the new file is live". Verify with something only the new version contains.
- **Verify at byte level after deploying**: fetch the live asset and compare size and hash against the source. A live PNG answering 87KB while the source is 300KB means the fallback answered, not the file.
- **A partial deploy deletes the rest of the site**: uploading only `index.html` removes every other page. Deploy the whole site, then spot-check secondary pages, not just the homepage.
