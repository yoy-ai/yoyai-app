# Chat Link (chat.yoyai.io) — Deploy Runbook

> Established 2026-10-24 (mission m-chatlink-rnd-20261024, unit W6).
> Before this, deploying the phone PWA was **pure human muscle**: no wrangler
> config, no CI workflow, no npm script and no credentials on the build
> machine. That is how `chat.js` ended up 3,409 bytes behind the repo while
> every "fixed" report was wrong.

## TL;DR

```bash
npm run gate:chat          # is live == repo?  exit 0 = yes
npm run deploy:chat:dry    # preflight only, touches nothing
npm run deploy:chat        # stamp → deploy → verify  (the only real deploy)
```

A deploy is **not** "done" because the upload succeeded. It is done when
`deploy-gate` exits 0. Anything else must be reported as
"code committed, not deployed".

## What's in the box

| Script | Role |
|---|---|
| `scripts/chat-link-rig/stamp-assets.js` | Builds `buildId = sha256(chat.js + strings.js + sw.js)` and rewrites `index.html` `?v=` to it. Idempotent. |
| `scripts/chat-link-rig/deploy.js` | Preflight P0–P9 → `wrangler pages deploy` → `deploy-gate`. Exit 0/1/2/3. |
| `scripts/chat-link-rig/deploy-gate.js` | C0–C6 verification of the live site vs repo. |
| `scripts/chat-link-rig/phone-roundtrip-e2e.js` | Real phone round-trip rig (needs the app running). |

## One-time credential setup (account owner only)

Chat Link is a **Cloudflare Pages** project named `yoy-chat`
(`https://yoy-chat.pages.dev`, custom domain `https://chat.yoyai.io`).
Static-asset deploys need an account-scoped token; nothing in the repo can
create one.

1. Cloudflare dashboard → **My Profile → API Tokens → Create Token** →
   template **"Edit Cloudflare Workers"** (covers Pages) → scope to the
   `yoyai.io` account.
2. Copy the token (shown once).
3. Get the Account ID: dashboard → **Workers & Pages** → right sidebar
   *Account ID*.
4. Store both in the macOS keychain — never in the repo, never in shell
   history:

```bash
security add-generic-password -a api_token     -s yoy-cloudflare -w '<CF_API_TOKEN>' -U
security add-generic-password -a account_id    -s yoy-cloudflare -w '<ACCOUNT_ID>'   -U
security add-generic-password -a pages_project -s yoy-cloudflare -w 'yoy-chat'       -U
```

Resolution order in `deploy.js`: environment variables →
keychain service `yoy-cloudflare` → `<repo>/.cloudflare.env` (gitignored by
the `*.env` rule). Tokens are always printed masked (`abcd…wxyz (40 chars)`).

Verify without deploying:

```bash
npm run deploy:chat:dry     # P5/P6/P7 must now be ✅, nothing is uploaded
```

## The cache trap (why the stamp exists)

Measured 2026-10-24, same build, two hostnames:

| URL | Cache-Control | cf-cache-status |
|---|---|---|
| `https://yoy-chat.pages.dev/chat.js` | `no-cache, must-revalidate` | — (origin) |
| `https://chat.yoyai.io/chat.js` | `max-age=14400, must-revalidate` | `REVALIDATED` |

The Worker sets no-cache correctly; a **zone-level Cache/Page Rule on the
`chat.yoyai.io` zone** rewrites it to a 4-hour TTL. No commit can fix that —
but a changing URL defeats it:

| URL (first ever request) | cf-cache-status |
|---|---|
| `/chat.js?v=d30d90c71c` | **MISS** → fetches origin |
| `/chat.js?v=d30d90c71c` (again) | `REVALIDATED` → cached normally |

So `index.html` (served no-cache, `DYNAMIC`) points at `chat.js?v=<buildId>`.
A stale edge copy of an old buildId is harmless because nobody requests it.
**Deploy without a fresh stamp = invisible deploy for up to 4 hours.**

Optional cleanliness (not required for correctness): dashboard → `yoyai.io`
zone → Cache Rules → exclude `/chat.js` and `/sw.js` from the 4h edge TTL.

## Gate reference

| Check | Meaning | Fails when |
|---|---|---|
| C0 | gate markers exist in the LOCAL artifact | someone "fixes" the gate by demanding a symbol the bundle cannot contain |
| C1 | local `_headers` declares no-cache | policy regression in repo |
| C2o | origin (`pages.dev`) honours no-cache | the deployed `_worker.js` is old → deploy it |
| C2 | edge (custom domain) policy | only when the stamp is stale (INFO otherwise) |
| C3 | live `chat.js` == repo, via the **stamped** URL | real drift of the phone bundle |
| C4 | phone-side fixes present in the live body | the build predates the fix |
| C5 | live `sw.js` == repo | stale service worker |
| C6 | `index.html` `?v=` matches current content | forgot to stamp → run `npm run stamp:chat` |

Exit codes: `0` in sync · `1` drift · `2` gate could not run (network/config).

## Fallback when credentials are unavailable

The dashboard upload path still works and is not deprecated:

1. `npm run stamp:chat` (must be current — C6).
2. Cloudflare dashboard → Workers & Pages → `yoy-chat` → **Create
   deployment → Upload assets** → drag the whole `deploy/chat-web` folder.
3. `npm run gate:chat` — only a green gate closes the task.

## Known external blockers (2026-10-24)

- CF Pages API token/account id not present on the build machine → W6 cannot
  self-deploy yet. Everything else is ready: `--dry-run` is green except
  P5/P6/P7.
- `z.ai` balance exhausted → T9 AI-reply checks blocked (unrelated).

---

## Recovery pack — "production got overwritten again" (W227, unit D7)

Everything above assumes a deploy **starts from us**. W226 proved the opposite
failure: production static assets were replaced by an **older lineage** after a
successful deploy (live `buildid 326590cb41` exists in no commit of 10,253),
while the edge `_worker.js` stayed new. `deploy-gate.js` cannot see that as a
regression because it only compares live-vs-repo **at deploy time**. There is now
a durable certified baseline plus a re-diff you can run in seconds.

### The three commands

```bash
node scripts/chat-link-rig/prod-lineage-guard.js emit      # certify repo HEAD: sha256 + bytes + stamp per asset
node scripts/chat-link-rig/prod-lineage-guard.js check     # re-diff production (11 GETs)
node scripts/chat-link-rig/prod-lineage-guard.js check --fast   # 3 GETs
```

Exit codes: `0` IN_SYNC · `1` DRIFT · `2` UNVERIFIABLE (a probe did not run —
never reported as success).

Baseline: `scripts/chat-link-rig/manifests/prod-lineage.head.json` (committed;
regenerate after every real deploy so the baseline tracks the certified build).

### The distinction that makes the verdict useful

| State | Meaning | Recovery action |
|---|---|---|
| `MATCH` | bytes + sha256 identical | none |
| `DRIFT_STAMP_ONLY` | identical except the 10-hex build id | **do not redeploy code** — only the stamp is old |
| `DRIFT_MATERIAL` | real code missing from production | redeploy |
| `MISSING` | 404 in production | redeploy |
| `ERROR` | probe failed (5xx, timeout, no digest) | report "could not certify", never "fine" |

`DRIFT_STAMP_ONLY` exists because every deploy rewrites a build id into
`index.html?v=`, `sw.js:_BUILD_ID` and `buildid.txt`. A plain sha256 diff calls
that "stale" and buries the assets that actually matter. Each text asset
therefore carries a second fingerprint, `sha256Unstamped` (build-id tokens
normalised), in the baseline.

### Measured example — 2026-10-27T07:05Z (W227)

```
STATE              BYTES(exp/obs)   FILE
DRIFT_MATERIAL     62272/60833      index.html      -1439B
DRIFT_MATERIAL     277272/235104     chat.js         -42168B
DRIFT_STAMP_ONLY   17097/17097      sw.js           live 960f8c63ae vs repo 3067236fbb
MATCH              15033/15033      strings.js
MATCH              2017/2017        manifest.json
DRIFT_STAMP_ONLY   11/11            buildid.txt     326590cb41 vs 3067236fbb
MATCH              —                icon-192/512.png, splash-logo.png, checkout/*
```

Two facts that change the recovery plan:

1. **`sw.js` is NOT stale code.** It is byte-identical to repo HEAD except
   `_BUILD_ID`, so the service-worker fixes are already live; only its stamp lags.
2. **Only two assets carry real drift**: `chat.js` (-42,168 B, predates W219) and
   `index.html` (-1,439 B). Those are the two the phone actually executes.

⇒ MINIMAL RECOVERY UPLOAD SET = `chat.js`, `index.html`, `sw.js`, `buildid.txt`.
The other five public assets are already byte-identical; re-uploading them is
harmless but not required.

### The 4-file pack: build it, upload it, prove it (W228, unit D8)

The guard above tells you *what* is stale. This turns the answer into a package a
human can act on without reading a diff.

```bash
node scripts/chat-link-rig/recovery-pack.js build
#   -> dist/chat-web-recovery-<buildId>/         (uploads/ + PACK.json + SHA256SUMS.txt
#                                                 + verify-live.js + VERIFY.command + README.txt)
#   -> dist/chat-web-recovery-<buildId>.zip
node scripts/chat-link-rig/recovery-pack.js inspect --pack=dist/chat-web-recovery-<buildId>
node scripts/chat-link-rig/recovery-pack.js verify  --pack=dist/chat-web-recovery-<buildId> --expect-buildid=<id>
```

`build` **refuses** to produce a pack when the artifact tree drifted from the
certified baseline (`--allow-drifted` overrides, and records that it did). A pack
whose hashes name bytes nobody certified is worse than no pack: its verifier
would fail a perfectly good deploy.

`uploads/` holds **exactly the four files and nothing else** — the Dashboard path
is "drag files", so a `SHA256SUMS.txt` sitting inside would get published.

Upload order is load-bearing and is written into `PACK.json`:

| # | file | why |
|---|---|---|
| 1 | `chat.js` | real code drift (-42,168 B) — the file phones execute |
| 2 | `index.html` | real drift (-1,439 B) |
| 3 | `sw.js` | stamp-only drift; code is already live |
| 4 | `buildid.txt` | **last** — phones poll this to notice a new build |

Publishing `buildid.txt` first makes a phone fetch a build whose `chat.js` is not
up yet: a self-inflicted half-deploy.

Then double-click `VERIFY.command` (or `node verify-live.js`). It is standalone
(node builtins only) because the pack gets unzipped on whichever machine is near
the phone being fixed:

| verdict | exit | meaning / action |
|---|---|---|
| `PASS` | 0 | all four files match the pack byte-for-byte |
| `FAIL_KEPT_OLD_ASSET` | 1 | build id is new, some asset is still old — re-upload **only** those files |
| `FAIL_STALE` | 1 | nothing landed yet — retry step 1 |
| `FAIL_STAMP_NOT_APPLIED` | 1 | assets are live but the version marker is not — phones stay on the old version |
| `FAIL_MISSING` | 1 | 404 — the upload did not land at all |
| `UNVERIFIABLE` | 2 | a probe did not complete; **never** counted as a pass |

### `--expect-buildid` on the guard (and why it is not enough alone)

```bash
node scripts/chat-link-rig/prod-lineage-guard.js check --fast --expect-buildid=<id>
```

It distinguishes two failures that look identical in a deploy log:

- `STAMP_MISMATCH` — live `buildid.txt` is not the expected id: the upload did
  not apply (or went to a different project/account).
- `STAMP_ONLY_KEPT_OLD_ASSET` — the id **is** live, but an asset still holds old
  bytes. This is W226's exact shape.

It can only *add* `DRIFT`/`UNVERIFIABLE`; it never softens a verdict. Measured
2026-10-27: run against production's own id (`326590cb41`) the guard still returns
`DRIFT` / `STAMP_ONLY_KEPT_OLD_ASSET`, because `chat.js` is genuinely stale —
i.e. a matching build id is not evidence that a deploy worked.

### One-click recovery and undo

```bash
npm run stamp:chat            # MUST be first: a stale stamp makes the deploy invisible (cache trap above)
npm run gate:chat             # provenance + headers green before uploading
npm run deploy:chat           # publish; ends by re-running deploy-gate
node scripts/chat-link-rig/prod-lineage-guard.js check           # certify the result
```

Undo (the baseline records `git.head`, and every asset sha256 is reproducible
from it):

```bash
git checkout <certifiedCommit> -- deploy/chat-web && npm run deploy:chat
```

Roll back a single asset only:

```bash
git show <commit>:deploy/chat-web/chat.js > deploy/chat-web/chat.js && npm run deploy:chat
```

If credentials are still missing (the W6 blocker, unchanged in W227), the
dashboard fallback above is the only route — but the upload set is now exactly
four files, not the whole folder.

### What the guard does NOT prove

- It cannot tell **who** uploaded an out-of-band build (no deploy-log access).
- It compares against *our* baseline: if production was never certified, the
  first `emit` certifies what the repo says, not what is live.
- `checkout/*` pages are `presence`-mode (status only) because Pages may rewrite
  those documents.
- It never writes to production: GETs and local files only. Publishing stays in
  `deploy.js`, which needs credentials.

---

## 🚫 MANDATORY (W296 — 2026-11-01): NEVER run `wrangler pages deploy` manually

**The rule: ALL production deploys of `deploy/chat-web/` go through `scripts/chat-link-rig/deploy.js`. No exceptions.**

**Why (three recorded incidents):**
- W285 (twice): manual `wrangler pages deploy` without `--branch=main` → uploaded to a **preview alias** only → production alias kept serving the old build. Every "deployed" claim was false.
- W291/W293: same class — rig bypass meant no gate ran, no verdict, drift discovered only by live probing hours later.

**Why the rig is safe:** `deploy.js` defaults `--branch=main` (line 106), resolves the project name fail-closed, runs the 15-check deploy-gate against the LIVE site immediately after upload, and refuses to print "DEPLOYED + VERIFIED" unless gate exits 0 (CHANGE 0008 — verdict derived from evidence, not exit codes).

**If you find yourself typing `npx wrangler pages deploy` — STOP. You are about to recreate the W285 incident.**

Recovery if someone already did it: run `node scripts/chat-link-rig/deploy.js --project=yoy-chat --branch=main` to re-push production properly, then confirm `VERDICT: IN SYNC`.
