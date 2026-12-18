# YOY AI AGENT 1.7.1 — Release Notes

**Build:** 1.7.1 · `2e62e3078` · macOS (arm64 + x86_64)
**1.7.0 was never distributed** — the bundle built, signed and verified, then died on launch. See "Release integrity" below.
**Previous shipped artifact:** 1.6.0 (September 2026) — 1.7.0 was built but never shipped

This is the largest single cycle we have shipped: ~10 weeks of work, most of it in places you feel
rather than see. Below are the changes that affect what YOY can actually do, plus the honest
limitations of this build.

---

## Highlights

### Voice
- **Cantonese neural voices on both Mac and Windows** (HiuMaan / HiuGaai / WanLung), with a graceful
  downgrade to Sinji on macOS and SAPI on Windows when the neural engine is unavailable.
- A picker that no longer hijacks your chosen voice, and MP3/WAV autodetection so previews play
  on every path.
- **Kokoro stops retry-storming.** A permanently broken install (missing models) now fails once with
  a clear message instead of spawning a worker every ~13 seconds for hours.

### Sign-in & account
- **Sign in with Apple and Microsoft** (OAuth PKCE), alongside Google and Facebook — one click, and
  it tells you when it fails instead of going silent.
- Sign-in methods and sign-out are finally **reachable while signed in**.
- No more recording `gdpr_consent=true` that no user gave; the age gate now has a real writer.

### Files & attachments
- **Whole-folder attach**, including subfolders: files are ingested into the workspace and only the
  manifest goes to the model — with streaming progress while it works.
- **File-edit undo**: `save_file` now keeps a snapshot history, and `undo_file` restores it.

### Desktop control
- **The desktop safety layer is back**: ESC kill switch, mouse-fight detection and speed limiter were
  silently absent in every session (an import-shape bug swallowed them). Fixed and pinned.
- One action-result shape across browser and desktop: "did the click land?" is never ambiguous.
- Element grounding — observe refs, then act on a ref; Firefox control surface added.

### Missions & autonomy
- `mission_start` — the missing keystone: a confirmed plan can now become a durable ACTIVE mission
  that the runtime drives, rather than being stuck in DRAFT.
- Re-entry brief wired into the system prompt, and **STOP_DECAY** to stop a decaying mission instead
  of burning more sessions on it.

### Cost & budgets
- **Per-turn cost detector**, budget as a **runtime signal the model can see** (it knows how much
  room is left before it is cut off), and tier-aware compression caps.

### Appearance
- **Theme picker** in Personality → Appearance (Default / Blue / Green / Sunset / Dark). It existed in
  the code with no way to reach it; a stuck instance could not be undone. It can now.

---

## Reliability & security

- **Critical dependency advisory cleared**: `cross-spawn` command injection on Windows batch spawning.
  Overall audit went **58 → 29** (0 critical, 6 high remaining — all major-version upgrades).
- **XSS hardening** across account rows, knowledge/proactive panes and browser gates: user- and
  provider-controlled strings are escaped before they reach `innerHTML`.
- **Shell-injection RCE in URL openers** closed, native handlers hardened.
- Judge verdicts now say **DEGRADED** instead of pretending to PASS when the judge was skipped.
- **Telegram self-check**: if a bot token exists but the config block is missing or disabled, boot now
  says so loudly with the fix, instead of one debug line nobody sees.
- **Model discovery** falls back to the bundled registry when a provider has no `/models` endpoint —
  local and self-hosted providers no longer dead-end on "Unsupported provider".
- Empty catches are now ratcheted: the count can only go down.

---

## Known limitations in this build

1. **Not notarized.** Signed with `Developer ID Application: YOY AI Limited (SB2W53ZUQ6)` and hardened,
   but no Apple notarization credentials were available. macOS will ask you to right-click → Open the
   first time. Notarization is a follow-up, not a redesign.
2. **6 high advisories remain**, all requiring major-version upgrades (`electron` 45, `extract-zip`,
   `jimp` / `nut-js` transitives). These need their own upgrade window because they change the
   packaging and native-module surface.
3. **Support-worker scripts are down** in this build's fleet (the official six agents are up); no
   user-facing feature depends on them.

---

## Verification

- Full suite (serial run, `--no-file-parallelism`): **1,998 files · 17,475 passed · 20 skipped · 0 failed**,
  plus a canary (351 tests) on every merge. Under the parallel pool two files currently flake
  (`w1109-sec-config-silent-catch`, `dup-main-guard-live-instance`) — both pass in isolation and in the
  serial run; the second was a 10s cleanup hook scanning a 20k-entry /tmp, fixed here.
- **Packaged app launched and rendered** (`SMOKE OK: "YOY AI AGENT Loading… 👋 Hi, I'm YOY"`) — the check
  whose absence shipped a dead 1.7.0.
- Both DMGs verify (`hdiutil verify`), both bundles report `CFBundleShortVersionString = 1.7.0`, both
  are signed with the YOY AI Limited Developer ID and carry hardened-runtime entitlements.

---

## Release integrity (what changed after 1.7.0 was built)

1.7.0 produced an app that **could not start**: `FATAL: Unable to find helper app` (SIGTRAP). The brand
patch forced `CFBundleName = "YOY AI"` while every helper bundle was named `YOY AI AGENT Helper.app`,
and Electron resolves helpers from that name. The bundle still passed every check we had — it built,
signed with the Developer ID, passed `hdiutil verify` and reported the right version.

- **Fixed:** `CFBundleName` now follows `build.productName`; branding lives on `CFBundleDisplayName`.
- **Gate added:** `scripts/smoke-packaged-app.js` launches the packaged app with a throw-away user-data
  dir and a debug port, waits for a renderer and polls until real text is on screen. It runs from an
  `afterAllArtifactBuild` hook — i.e. **before publishing** — so a build that cannot start can no longer
  be released. This 1.7.1 artifact is the first one that passed it.
- **Early access:** this build ships with billing dormant and the app free to use.
