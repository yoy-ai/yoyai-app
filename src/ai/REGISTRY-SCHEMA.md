# YOY AI Model Registry - Schema v1 & Update Playbook

> **Status: LOCKED.** Schema v1 is frozen. Any change to the vocabulary
> requires bumping `SCHEMA_VERSION` in `src/ai/registry-schema.js` and updating
> this document in the same commit.

## 1. Files that make up the contract

| File | Role |
|---|---|
| `src/ai/ai-model-registry.json` | **ONLY TRUTH** registry data (the artefact published to the world) |
| `src/ai/registry-schema.js` | Locked vocabulary + validator + normalizer + emoji rule |
| `scripts/validate-registry.js` | CLI gate - exit 1 when the registry violates the schema |
| `scripts/registry-normalize.js` | CI-safe normalizer (aliases, legacy field names, emoji, costUnit) |
| `scripts/registry-complete.js` | Completion pass - fills every mechanically derivable field |
| `scripts/registry-gap-report.js` | Per-model gap report (what is still missing) |
| `scripts/registry-vocab-scan.js` | Reports vocabulary used in data but absent from the schema |
| `src/ai/registry-auto-updater.js` | Weekly cloud updater - **normalises + validates before publishing** |

## 2. Required fields

### Provider
`name`, `baseUrl` (https), `auth`, `website` (https), `docsUrl` (https), `pricingUrl` (https), `models` (non-empty object keyed by model id).

`auth` must be one of: `bearer`, `api-key`, `x-api-key`, `query`, `oauth`, `none`, `aws-sigv4`.

### Model (always)
`label`, `categories` (>=1), `chatRole`, `uiPlacement`.

### Model (visible, i.e. `hidden !== true`)
`family`, `costUnit`, `capabilities`, `strengths`, `advice`, `riskFlags`, `emoji`
plus, when pricing is verified (`costUnit !== "unknown"`): numeric `costIn`, `costOut`, `costTier`.

## 3. Fixed vocabulary

```
categories : chat | vision | specialized | image_generation | video_generation |
             music_generation | tts | stt | embedding | web_search | moderation
chatRole   : primary | secondary | specialized | not-chat
costTier   : $ | $$ | $$$ | $$$$ | $$$$$     (input price bands, see _meta.costTierLegend)
costUnit   : per_1m_tokens | per_image | per_second | per_minute | per_1k_chars | free | unknown
riskFlags  : retiring | deprecated | preview | experimental | restricted |
             quota-limited | china-only | non-existent | unverified | legacy | beta | rate-limited
```

Legacy spellings are auto-mapped by the normalizer, never written by hand:
`image` -> `image_generation`, `audio-gen` -> `music_generation`,
`toolUse` -> `toolCalling`, `imageGen` -> `imageGeneration`,
`_hiddenReason` -> `hiddenReason`, `released` -> `releaseDate`, `sourceUrl` -> `source`.

## 4. Emoji rule (deterministic - never hand-pick)

Applied in this exact priority order:

| Condition | Emoji |
|---|---|
| category `image_generation` | art palette |
| `video_generation` | clapper |
| `music_generation` | music note |
| `tts` | speaking head |
| `stt` | headphones |
| `embedding` | dna |
| `moderation` | shield |
| `chatRole === "specialized"` | package |
| `capabilities.reasoning` AND costTier in `$$$$`/`$$$$$` | brain (frontier reasoning) |
| `capabilities.visionChat` or category `vision` | eye |
| costTier `$` or `$$` | lightning (fast/cheap) |
| otherwise | speech balloon |

`normalizeModel()` always recomputes `emoji`. The validator warns when a stored
emoji differs from the derived one.

## 5. Pricing provenance rule

* Verified price -> `costIn` + `costOut` (numbers) + `costTier` + real `costUnit`.
* Not yet verified -> `costUnit: "unknown"` + `riskFlags` contains `unverified`.
  This is a **warning**, not an error: it forces the state to be declared instead
  of silently missing. **Never invent a price.**
* Free/local -> `costUnit: "free"`.

## 6. Who reads what (consumer contract)

| Consumer | Reads |
|---|---|
| **API Key tab** | `categories` includes `chat` AND `uiPlacement.mainApiSelectable` AND `hidden !== true` |
| **Capabilities tab** | `uiPlacement.imageGenSelectable` / `videoGenSelectable` / `musicGenSelectable` / `ttsSelectable` / `sttSelectable` / `visionSelectable` |
| **Web search** | `capabilities.webSearch` |
| **Internal services** (summariser, ACO, economy routing) | `capabilities.*`, `costTier`, `costIn`, `contextWindow` - cheapest visible model of the user's own provider |
| **Specialist router** | `capabilities.textToImage` / `imageToImage` / `textToVideo` / `imageToVideo` / `videoToVideo` / `textToMusic` / `textToSpeech` / `speechToText` |
| **Auto-detect keys** | provider `baseUrl` + `auth` for the capability surfaces above |

Invariant: `mainApiSelectable === true` implies `categories` contains `chat`
and the model is not `hidden` and not `specialized`.

## 7. Update playbook (run in this order, every time)

```bash
cd ~/YOY/source

# 1. Apply a data change (new models, price corrections, retirements).
#    Edit src/ai/ai-model-registry.json - never invent facts.

# 2. Normalise: aliases, legacy names, emoji, costUnit, schemaVersion.
node scripts/registry-normalize.js src/ai/ai-model-registry.json --write

# 3. Complete: fills family/strengths/advice/riskFlags/chatRole/costTier,
#    marks unknown pricing honestly.
node scripts/registry-complete.js src/ai/ai-model-registry.json --write

# 4. GATE - must print RESULT: PASS (exit 0). If it fails, DO NOT PUBLISH.
node scripts/validate-registry.js src/ai/ai-model-registry.json

# 5. Sync every runtime copy (workspace copies beat the bundled file at boot!)
node scripts/sync-registry.js

# 6. Tests (the shipped registry is asserted against the schema).
npx vitest run src/tests/unit/registry-schema.test.js src/tests/unit/registry-updater-gate.test.js

# 7. Publish the SOURCE repo
git add -A && git commit -m "registry: <bump> <what changed>" && git push

# 8. Publish the REGISTRY to the official repo. Gated: it refuses to publish
#    unless validate-registry.js prints RESULT: PASS, then it verifies that the
#    raw URL actually serves the new version. Needs GH_TOKEN (contents:write).
node scripts/publish-registry.js

# 9. Mirror to China (nindeai.cn / Alibaba Cloud OSS). The "Sync China mirror"
#    Action does this automatically on push once its OSS secrets are set; run it
#    by hand when they are not configured:
#      export OSS_ACCESS_KEY_ID=... OSS_ACCESS_KEY_SECRET=... OSS_BUCKET=...
node scripts/sync-cn-mirror.js

# 10. VERIFY the whole chain. MUST print "All cloud sources serve v<version>."
node scripts/check-feed-chain.js
```

## 8. Publishing to production

The auto-updater fetches, in order:

1. `https://raw.githubusercontent.com/yoy-ai/registry/main/ai-model-registry.json` (official, public)
2. `https://nindeai.cn/registry/ai-model-registry.json` (China mirror)
3. the bundled file inside the app (always present -> app always works)

The legacy `mr173andy/Public` mirror was retired on 2026-09-16 (superseded
launch repo, no longer maintained) and removed from the chain in both
RegistryClient.js and registry-auto-updater.js.

### China mirror (must never be forgotten)

Chinese installs cannot reach GitHub, so `nindeai.cn` (the China brand 您的AI) is
not optional - it is the ONLY update path for that market. It is an Alibaba Cloud
OSS bucket served behind `https://nindeai.cn`:

| Surface | Object key | Consumed by |
| --- | --- | --- |
| Registry | `registry/ai-model-registry.json` | RegistryClient / registry-auto-updater |
| App updates | `updates/latest-mac.yml`, `updates/latest.yml` + installers | dual-updater (generic feed) |

Maintenance:

- `scripts/sync-cn-mirror.js` uploads (HMAC-SHA1 signed PUT, `public-read`) and
  reads the object back to prove the mirror serves what was uploaded.
- The `Sync China mirror` Action in `yoy-ai/registry` runs on every push to main
  and does the same thing. It requires repo secrets `ALIYUN_OSS_ACCESS_KEY_ID`,
  `ALIYUN_OSS_ACCESS_KEY_SECRET`, `ALIYUN_OSS_BUCKET`, `ALIYUN_OSS_ENDPOINT`.
  Until those exist the job skips with a warning, so the mirror has to be updated
  by hand - this is the single most likely way for CN users to silently fall behind.
- `scripts/check-feed-chain.js` compares every cloud source against the local
  version and exits non-zero when one is stale. Run it at the end of every
  registry task; a stale mirror is a defect, not a warning.
- History: on 2026-09-16 the mirror was found serving v5.8.2 while the official
  repo served v5.9.0 - a manual upload with no automation behind it. That is why
  the publish/mirror/verify steps above are now mandatory.

**The cloud registry is authoritative for every model field.** A user's local
keys beginning with `_user` are the only thing preserved.

If the merged registry fails validation, the updater **keeps the existing
registry**, writes the errors into the update report, and exits without
publishing - a broken registry can never reach production users.

Staggering: first run = 30s + random 0-59 min after boot; steady state = every
7 days per install, so 10k-100k users never hit GitHub in the same window.

## 9. Agent checklist (copy into every registry task)

- [ ] Verify every new/changed model against the provider's **official** docs.
- [ ] Add price + `costUnit` (or `unknown` + `unverified`). Never guess a price.
- [ ] Retirement -> `hidden: true` + `hiddenReason` + `hiddenAt`. Never delete a
      row that a user may have selected.
- [ ] Never hand-write `emoji`, `family`, `strengths`, `advice`, `riskFlags`,
      `chatRole`, `costTier` - let the scripts derive them.
- [ ] Run steps 2-6 above. The validator must print `RESULT: PASS`.
- [ ] Sync ALL runtime copies, then rebuild the runtime cache.
- [ ] Bump `_meta.version` following the existing minor-bump convention.
- [ ] Commit the source repo, then `npm run registry:publish` (official repo).
- [ ] Mirror to China (`npm run registry:sync-cn`, or rely on the Action) and
      confirm `npm run registry:check-feeds` reports every source OK.
- [ ] If app-update artefacts changed, upload them to `updates/` on the same
      China mirror - `nindeai.cn/updates/*` returning 404 means CN users cannot
      update the app at all.
