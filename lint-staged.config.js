// lint-staged config — moved out of package.json (2026-10-24, R5/r38).
//
// WHY A FUNCTION FORM: r38 G8 proves the moved zone of
// src/chatroom/yoy-link-device-methods.js is BYTE-VERBATIM against the split pin
// (git show 7df711bb:src/chatroom/yoy-link.js, lines 562-1405), position-wise.
// `biome format --write` / `eslint --fix` rewrite quoting and body layout, which
// silently breaks that contract on every commit (verified: a commit of the
// rebuilt file came back reformatted at 41,003B > the 40,960B red line, and 5
// r38 guards went red). Pinned files are therefore excluded by absolute path.
//
// .husky/pre-commit still runs `npx lint-staged`, which auto-loads this file.
// `node --check` is also skipped for the pinned files only because forEach-style
// batching below would otherwise re-run it — the guard script (scripts/guards)
// already syntax-checks every file in the repo.

const path = require("path");

const PINNED = new Set([
  "src/renderer/js/qa-auto-packs-2.js", // u252 host - V7 zone asserted verbatim by r154
  "src/renderer/js/qa-auto-packs-3.js", // u252 part - V10 byte-verbatim zone (r154 + r28 G4)
  "src/chatroom/yoy-link.js", // r38 head — wiring text is asserted verbatim by G1
  "src/chatroom/yoy-link-device-methods.js", // r38 part — G8 byte-verbatim zone
  "src/tools/cdp-launch.js", // r52 part — G4 byte-verbatim zones A+B (biome reformat broke it)
  "src/renderer/js/channel-functions.js", // r27 head — G4 byte-verbatim lineage (W311 2026-11-02: biome reformat broke it)
  // ── hang fix D (2026-12-12, fix/watchdog-provider-heartbeat-1212) — runtime/sdk ──
  // Same failure class as the BATCH4 note above, hit live on this branch: the file is
  // NOT biome-formatted on main, so the pre-commit hook ran `biome format --write`,
  // rewrote 340 lines and split the one-line handler table. Evidence is the accepted
  // kind (real commit -> real vitest -> RED, then restored -> GREEN):
  //   p3-145 (2 failed): agentSrc.indexOf('["tool-result", (chunk) => {') -> -1.
  //   Needle count: origin/main 1 / pre-hook tree 1 / hook-formatted tree 0.
  // Deliberately NOT pinned (format-neutral, stayed green after the hook format):
  //   providers.js, resilient-fetch.js, provider-request-lifecycle.js.
  "src/runtime/sdk/stream-timers-consume.js", // hang fix D — p3-145 one-line handler table pins (biome reformat broke it)
  // C96 split — Z3-BUBBLE + Z1-AUTOLOOP byte-verbatim zones lifted out of the
  // index-inline-1.js IIFE, so every top-level declaration still carries the
  // original 2-space IIFE indent. biome would dedent all 475 lines to column 0
  // and silently break the indent pins in token-badge-honesty.test.js
  // ('  function _attachTokenBadge(') and autoloop-clock.test.js
  // ('  let _autoloopClock = null;' / '  function _renderAutoLoopCard(data)').
  // Verified 2026-11-09: format probe on a copy → 3/3 pins GONE, 475→473 lines.
  "src/renderer/js/index-inline-families.js",
  // C70 window-init — r72 G1 round-trip compares the whole createWindow body
  // (stripRecoveryAmendment(body) === amendedZone()) byte-for-byte against the
  // git blob zone, so ANY reformat invalidates the diff. biome currently wants
  // to rewrap 3 long conditions + normalise spacing/trailing commas (592 -> 602
  // lines). Verified 2026-11-09: format probe in src/ then r72 run ->
  // 1 failed | 8 passed (r72-window-init.test.js:106). Original restored, probe
  // dir deleted, file byte-identical to HEAD before pinning.
  "src/window-init.js",
  // C98 index-inline-footer — same IIFE-lift lineage as index-inline-families:
  // every top-level declaration carries the original 2-space IIFE indent and
  // r97 pins it. Verified 2026-11-09: biome format --write in place -> node
  // --check OK, then r97 G6 FAILED with "expected '// index-inline-footer.js —
  // extracted…' to match /(?:^|\n)  let _queuedToolImages[ =;]/" (the dedent to
  // column 0 removes both leading spaces) and r97 G2 (byte-equal pinned zone)
  // FAILED. Restored byte-identically (sha256 61cfa651…), repo clean.
  "src/renderer/js/index-inline-footer.js",
  // C100 index-inline-stream-done — same lineage; r99 pins SET_DECL verbatim
  // ("  const _streamDoneSeenIds = new Set(); // Guard: …") and r97/r23 also
  // assert it startsWith 2 spaces. Verified 2026-11-09: format --write in place
  // -> node --check OK, then r99 G2 (3-line header + Set decl + wrapper +
  // Z6 zone byte-equal) FAILED; r23/r97 line pins target the same literal.
  // Restored byte-identically (sha256 3e57602f…), repo clean.
  "src/renderer/js/index-inline-stream-done.js",
  // ── Batch pin 2026-11-09 (02:1x tick) — 7 files proven to break on reformat ──
  // Method (this is the ONLY accepted evidence, per the 0201 tick lesson that a
  // static/grep probe is not enough): for each candidate, real `biome format
  // --write` in place → `node --check` OK → real `vitest run <owning stest>` →
  // RED → restore from backup → sha256 compared byte-identical → `git status`
  // clean. Detection alone (stdin format diff) produced 13 candidates; only
  // these 7 actually red-flag a test, so the other 6 were deliberately NOT
  // pinned (nerve-degradation-family, nerve-endpoints-groups, nerve-resilience,
  // nerve-watchdog-family, executor-files-memory-family,
  // executor-platform-utils — all stayed fully green post-format, r40 baseline
  // 5/5 matched). Root cause is the same IIFE-lift lineage as the C96/C98/C100
  // pins above: lifted top-level declarations keep their original 2-space (or
  // deeper) indent, biome dedents them to column 0 and the r2x/r3x/r9x/r10x/r11x
  // split guards assert that indent verbatim.
  "src/chatroom/relay-slash-topic-methods.js", // r39 split — pin '  const _isDesktop = channelName === "desktop";' dedented; verified: 1 failed | 13 passed
  "src/renderer/js/biz-catalogue-core-mid.js", // r33 split — pin '      const BIZ_CATALOGUE_CORE_MID = [' dedented; verified: 2 failed | 9 passed
  "src/renderer/js/channel-save-functions.js", // r27 split — pin '      async function saveDiscord() {' dedented; verified: 1 failed | 7 passed
  "src/renderer/js/connect-cards.js", // r101 split — pin '      function renderBizAppRow(app) {' dedented; verified: 3 failed | 4 passed
  "src/renderer/js/connect-details.js", // r91 split — pin '      const OB_PROVIDERS = [' dedented; verified: 2 failed | 5 passed
  "src/renderer/js/connect-oauth.js", // r125 split — pin '      async function saveGoogleOAuthCredentials() {' dedented; verified: 2 failed | 5 passed
  "src/renderer/js/enhancement-stt-settings.js", // r26 split — pin '      function populateSkillModels(capability) {' dedented; verified: 1 failed | 6 passed
  // ---------------------------------------------------------------------------
  // C99 batch (2026-11-09 02:20 tick) — 41 more files proven to break tests when
  // biome reformats them. Method was decisive, not static: isolated worktree at
  // 013836011 -> `biome format --write` -> run that file's OWN guard tests ->
  // `git checkout -- .` (worktree, sha256 byte-identical).
  //   Control:  baseline 309 test files / 2881 tests — ALL GREEN.
  //   After formatting the 116 biome-dirty files that tests read: 51 files /
  //   67 tests RED. Formatting only the 58 implied sources reproduces the SAME
  //   51 red files (IDENTICAL_SET) — so the exposure is fully explained.
  //   Per-file isolation: 41 of those 58 fail on their own standalone; the other
  //   17 only fail through the chain, so they are deliberately NOT pinned.
  // node --check coverage for these files is PRESERVED — see the for-loop in
  // module.exports below (a plain `node --check f1 f2 …` only checks f1; that
  // silent bug was found and fixed in this same tick).
  "src/account/entitlement-gate.js",
  "src/ai/engine-helpers-capabilities.js",
  "src/chatroom/nerve-resilience.js",
  "src/chatroom/pm-dispatch-routing-actions.js",
  "src/chatroom/pm-run-health-report.js",
  "src/chatroom/relay-init-wiring.js",
  "src/chatroom/relay-pm-fallback.js",
  // [2026-11-30 BATCH4 split] The 10 pm-fallback step modules are byte-verbatim
  // cores of relay-pm-fallback.js @45c8cce62 (queue row 8.0 split), each pinned
  // by r63 G1's unique-span reassembly against the pre-split zone. Their 8/10-space
  // base is the PIN indentation, not prettier's 2-space — `biome format --write`
  // dedents every core by 6 and reflows long lines, so r63 throws at module load
  // ("BATCH4 core not a unique verbatim span … matches: 0"). This exact failure
  // shipped in a3e9ee5c5 (#4806): history-commit.js was the first step edited
  // post-biome and got dedented; the split never pinned the step files. Pinned
  // here so no future edit can be silently reformatted out of byte-equality.
  "src/chatroom/relay-pm-fallback-steps/channel-fanout.js",
  "src/chatroom/relay-pm-fallback-steps/desktop-broadcast.js",
  "src/chatroom/relay-pm-fallback-steps/history-commit.js",
  "src/chatroom/relay-pm-fallback-steps/no-ai-message.js",
  "src/chatroom/relay-pm-fallback-steps/phone-media-rewrite.js",
  "src/chatroom/relay-pm-fallback-steps/placeholder-guard.js",
  "src/chatroom/relay-pm-fallback-steps/response-polish.js",
  "src/chatroom/relay-pm-fallback-steps/rich-card-fallback.js",
  "src/chatroom/relay-pm-fallback-steps/topic-badge.js",
  "src/chatroom/relay-pm-fallback-steps/yar-fallback-run.js",
  "src/chatroom/relay-pm-pipeline.js",
  "src/chatroom/relay-receivemessage-methods.js",
  "src/chatroom/relay-runtime-controllers.js",
  "src/main/autosave-quit-band.js",
  "src/main/chatroom-relay-state.js",
  "src/main/startup-ipc-band.js",
  "src/main/window-lifecycle-band.js",
  "src/renderer/js/account.js",
  "src/renderer/js/connect-capability.js",
  "src/renderer/js/connect-email-memory.js",
  "src/renderer/js/connect-generic.js",
  "src/renderer/js/connect-hints.js",
  "src/renderer/js/connect-oauth-test.js",
  "src/renderer/js/connect-onboarding.js",
  "src/renderer/js/connect-perm-wizard.js",
  "src/renderer/js/connect-render.js",
  "src/renderer/js/connect-tail.js",
  "src/renderer/js/enhancement-stt-data.js",
  "src/renderer/js/enhancement-stt.js",
  "src/renderer/js/index-tail-message.js",
  "src/renderer/js/index-tail.js",
  "src/runtime/ame/mission-store.js",
  "src/runtime/file-agent/index.js",
  "src/runtime/sdk/memory/emotional-engine.js",
  "src/runtime/sdk/memory/emotional-engine-rhythm.js", // u270 part — zone byte-verbatim-pinned by r206 G2.1; biome realign/rewrap breaks the sha pin
  "src/tool-handlers/creative-io-infra.js",
  // #2957 G1c byte-verbatim zone (e2bab350): pre-commit biome reformat once
  // rewrote the whole file (+41/-30) and broke the pin; pinned like av-family.
  "src/tool-handlers/creative-media-svg-family.js",
  "src/tool-handlers/creative-media-av-family.js",
  "src/tool-handlers/executor-prelude-family.js",
  "src/tool-handlers/shell-timeout-diag-family.js",
  "src/tools/a11y-bridge.js",
  "src/tools/app-health.js",
  "src/tools/cdp-browser.js",
  "src/tools/cdp-interact.js",
  "src/tools/cdp-nav.js",
  "src/tools/desktop-sense.js",
  // ── C777 Lane C batch (2026-11-09 09:0x) — 17 renderer files proven to break ──
  // Method (decisive, not static): isolated worktree at 5f75dcacc -> real
  // `biome format --write <one file>` -> run ONLY that file's owning split guard
  // with a JSON reporter -> failed count read from JSON (a grep-based first pass
  // gave a false green because ANSI colour codes broke the match; re-ran with
  // --reporter=json and the counts below are the real ones) -> `git checkout --`
  // restores the file. Whole-repo context: formatting ALL 76 Lane C dirty files
  // in one pass turned 31 tests red across 13 test files, and per-file bisect
  // attributed every one of them to these 17. The other 59 candidates (incl. the
  // 7 that DO have owning tests: extensions-tab-mcp-registry, index-inline-1,
  // index-inline-relay-listeners, pricing-i18n, qa-matrix-v4,
  // rich-card-dragdrop-family, ui-utilities) stayed fully green after format, so
  // they are deliberately NOT pinned — pinning a green file is pure tech debt.
  "src/renderer/js/api-keys-mgmt.js", // r208 split — 4 failed after format (sha pins on host+part)
  "src/renderer/js/api-keys.js", // r208 split — 2 failed (part zone byte-verbatim)
  "src/renderer/js/biz-catalogue-extended.js", // r33 split — 2 failed (5-line header + verbatim zone)
  "src/renderer/js/biz-catalogue.js", // r33 split — 3 failed (seam reassembly)
  "src/renderer/js/connect-email-wizard.js", // r18+r19 split — 2 failed (pinned backup13 reassembly)
  "src/renderer/js/extensions-tab.js", // r32 split — 1 failed (G9 head === A+B pin)
  "src/renderer/js/index-inline-call-helpers.js", // r148 split — 1 failed (35L helper zone verbatim)
  "src/renderer/js/qa-auto-packs-1-mid.js", // r155+r28 split — 3 failed (two-seam reassembly)
  "src/renderer/js/qa-auto-packs-1.js", // r155+r28 split — 3 failed (pinned pre-file bytes)
  "src/renderer/js/qa-behavioral-packs.js", // r155+r28 split — 1 failed (header+zone+newline)
  "src/renderer/js/qa-matrix-suites-efg.js", // r127 split — 2 failed (E-G zone 398L byte-verbatim)
  "src/renderer/js/qa-matrix-suites.js", // r127 split — 1 failed (splice zone round-trip)
  "src/renderer/js/rich-card-media.js", // d19 guard — 1 failed (preprocessImageClient source guards)
  "src/renderer/js/topic-sidebar-css.js", // r25 split — 2 failed (css zone sha256 + byte-verbatim)
  "src/renderer/js/topic-sidebar-dom.js", // r25 split — 2 failed (dom zone sha256 + byte-verbatim)
  "src/renderer/js/topic-sidebar.js", // r25 split — 1 failed (head seam round-trip)
  // Caught by the 59-file acceptance run, NOT by name-matching: w129 builds its
  // METER_FAMILY with readdirSync(/^entitlement-meter.*\.js$/) and asserts across
  // ALL of them, so this part is in scope even though the test only requires
  // pricing-i18n.js + entitlement-meter.js by name. Verified in isolation:
  // format this one file -> w129 'the meter reads these strings through T()' and
  // 'T() is given a literal fallback' both FAIL (2 of 16), restore -> green.
  "src/renderer/js/entitlement-meter-normalise.js", // w129 family guard — 2 failed
  // ── Caught by the 188-test acceptance run (file-level, not assertion-level) ──
  // The earlier compare counted only assertionResults, so a test FILE that throws
  // during module init (before any assertion registers) looked like a pass —
  // exit code was 1 while 'failed: 0'. Re-checked testResults[].status and found
  // 7 file-level crashes. Bisecting the index-inline family against exactly those
  // 7 guards (r144/r145/r146/r23/r96/r97/r99) gives:
  //   index-inline-1.js            -> 7 file-level failed  (BOMB)
  //   index-inline-2.js            -> 0
  //   index-inline-3.js            -> 0
  //   index-inline-relay-listeners -> 1 file-level failed  (BOMB)
  //   index-inline-stream-watchdog -> 0
  //   index-inline-call-helpers    -> 0
  // Failure text for r146: "[u243Reverse] head :: head#4 anchor matched 0 times
  // (want exactly 1) — the head geometry changed". These guards reverse-engineer
  // pin-era geometry from current bytes, so ANY reformat invalidates them.
  "src/renderer/js/index-inline-1.js", // r144/r145/r146/r23/r96/r97/r99 — 7 file-level
  "src/renderer/js/index-inline-relay-listeners.js", // r146 split — 1 file-level
  // Chat Link OFF for launch (2026-12-08, feat/chatlink-off-1207). EVIDENCE TYPE IS NOT THE
  // USUAL ONE — read before copying. This file did NOT go red on reformat: commit bff3309ef
  // ran `biome format --write` over it and r70 + r23/r96/r97/r99/r144 + chatlink-off all stayed
  // green (60/60), because cc59Unlift is exact-line but every anchor is re-read from this same
  // file, so a whole-file reformat lifts both sides together. Why pinned anyway: the file has
  // never been formatted (1093 lines, longest 1296 chars), so ONE 7-line anchor re-base turned
  // into a 1282-line diff (+645/-637; 451 whitespace-only, 380 quoting/comma) — unreviewable,
  // and a guaranteed conflict against any other PR touching it on a 10-minute-merge main.
  // Proven pure formatter: biome(rebuilt) === committed blob, byte-identical. A whole-tree
  // `biome check --write src/` would re-break this pin — format the file deliberately first.
  "src/tests/unit/helpers/lineage-common.js", // cc59 anchor host — never formatted; reformat = 1282-line noise
  // ── PR #5107 (2026-12-12, Grace) — guard re-anchor, no reformat ──
  // Both files were never biome-formatted on main (verified: `biome format <file> | diff` rewrites the
  // WHOLE file, 119 and 68 lines). Staging them for a re-anchor would turn a small guard change into a
  // whole-file rewrite and bury the review. Pinned so the hook runs node --check only.
  "src/tests/unit/laneb-wba-session-silent-catch.test.js",
  "src/tests/unit/personality-security-save-immediate.test.js",
  // mac-noderunner-1219 (2026-12-19) - same class as #5107, smaller drift: TWO unrelated hunks in each.
  // Both carry biome drift that is already on main (verified: `biome format <file>` reflows two statements in
  // each - r204 the iTxt declaration and the one-line `if` in the init zone loop; obw-empty-save-feedback the
  // E1 and E4 assert.match lines - none of them a line this change touches). r204 gets one pin re-anchored and
  // obw a fixed extractor; staging them must not reflow code nobody edited. Pinned so the hook runs
  // node --check only. Format them deliberately, with their guards green, in a change of their own.
  "src/tests/unit/r204-u268-semantic-core-split.test.js",
  "src/tests/unit/obw-empty-save-feedback.test.js",
  // ── browser launch single owner (2026-12-12, fix/browser-launch-fallback-and-useapp-aliases) ──
  // Same class as the hang-fix-D note above, hit live on this branch: this split
  // part is NOT biome-formatted on main (biome wants 24368 -> 25241 bytes), so
  // staging it ran `biome format --write` and reflowed the whole file (854 lines).
  // r85 G2 pins tasks.js by byte count. Evidence (real commit -> real vitest):
  //   r85 G2 RED: "expected 25389 to be 24516"  |  main bytes restored -> GREEN.
  // AST check with positions and raw spelling dropped: base vs hook-formatted tree
  // differed ONLY by this change's one require + one call site, i.e. pure reflow.
  "src/tools/web-browser-agent-tasks.js", // r85 split part — byte-pinned; biome reformat broke r85 G2
  // ── #960-d stall carry-over (2026-12-09, grace/stall-carry-over) — runtime/sdk ──
  // Same failure class as the BATCH4 note above, hit live 4 times on this branch:
  // these files are NOT biome-formatted on main (stdin probe on main@9bd81e2a3:
  // stream-timers-consume 304 / run-inner-catch-tail 269 /
  // run-inner-catch-cascade 200 / agent-run-inner 6 lines biome wants to touch),
  // so every commit ran `biome format --write` and rewrote main's pinned layout.
  // Evidence is the accepted kind (real format -> real vitest -> RED):
  //   p3-143 (1 failed) + p3-145 (2 failed): one-line handler table
  //     '["tool-result", (chunk) => {' split into two lines -> 0 matches.
  //   r193 S9 (1 failed): `require('./cascade-failover')` single quotes -> double.
  //   r196 G12 (1 failed): appendStepBudgetHint({...}) one-liner -> 5 lines,
  //     host agent-run-inner.js 967 -> 976 lines, past the 975 ceiling.
  // Deliberately NOT pinned (format-neutral, stayed green after format):
  //   abort-gate.js, cascade-failover.js, progress-watchdog.js,
  //   user-abort-delivery.js (1-11 real line changes each, no literal pins).
  "src/runtime/sdk/agent-run-inner.js", // r196 G12 size bracket 975 + appendStepBudgetHint one-liner
  "src/runtime/sdk/run-inner-catch-cascade.js", // r193 S9 single-quote require pin
  "src/runtime/sdk/run-inner-catch-tail.js", // r193 seam14 body pin (269 lines biome-dirty on main)
  "src/runtime/sdk/stream-timers-consume.js", // p3-143/p3-145 one-line handler table pins
]);

const isPinned = (file) => {
  const norm = String(file).split(path.sep).join("/");
  for (const p of PINNED) {
    if (norm === p || norm.endsWith("/" + p)) return true;
  }
  return false;
};

module.exports = {
  // [2026-11-09 03:39 tick] SCOPE FIX — this key used to be "src/**/*.js", so
  // ALL 174 tracked .js files outside src/ (scripts/ 116, evidence/ 12, root 11,
  // evals/ 8, deploy/ 7, tools/ 6, tests/ 4, eslint-rules/ 3, …) got NO parse
  // check at commit time. Measured, not assumed: `git ls-files '*.js' | grep -v
  // '^src/'` = 174, and no other key could match them — the remaining keys are
  // **/*.{cjs,mjs} and src/**/*.html.
  //
  // The comment below used to claim "the guard script (scripts/guards) already
  // syntax-checks every file in the repo". That claim is FALSE, verified this
  // tick: scripts/guards/index.js implements G1 (broken requires), G2 (conflict
  // markers), G3 (BOM), G4 (duplicate declarations), G5 (dead IPC), G6
  // (undeclared deps), G7 (phantom window.*). None of them parses JS or spawns
  // `node --check`. So a syntactically broken scripts/*.js could be committed
  // clean and only die at runtime — same false-green class as the .cjs/.mjs gap
  // closed in the 03:28 tick.
  //
  // Fix keeps ONE owner for the parse contract (scripts/syntax-gate.js, see its
  // header) while preserving the old biome/eslint behaviour byte-for-byte:
  //   • node --check now runs for EVERY staged .js (src and non-src, pinned
  //     included — --check never rewrites, so pinned files stay byte-identical)
  //   • biome/eslint stay limited to non-pinned src/ files, exactly as before.
  //     Widening those to scripts/ evidence/ evals/ would reformat 174 files
  //     nobody asked to touch and block commits on unrelated lint noise.
  // Safety measured before widening: all 174 non-src .js files already PASS
  // `node scripts/syntax-gate.js <them>`, so this cannot turn green history red.
  "**/*.js": (files) => {
    if (!files.length) return [];
    const isInSrc = (f) => {
      const norm = String(f).split(path.sep).join("/");
      return norm.startsWith("src/") || norm.includes("/src/");
    };
    const target = files.filter((f) => isInSrc(f) && !isPinned(f));
    // BUG FIX (2026-11-09 02:20 tick, proven not assumed): `node --check a.js
    // b.js` checks ONLY a.js — Node passes the rest as script args and exits 0.
    // Re-proved on node v24.20.0: `node --check ok.js bad.js` -> exit 0, but
    // `node --check bad.js` -> exit 1. So from the day this line was written,
    // every staged file AFTER the first got no syntax check at all. Looping per
    // file restores it for EVERY staged file — including pinned ones, because
    // --check never rewrites. That closes the "pinned files lose node --check"
    // gap disclosed in the 02:12 tick.
    const check = `for f in ${files.map((f) => JSON.stringify(f)).join(" ")}; do node --check "$f" || exit 1; done`;
    // P0 FIX (2026-11-09 02:54 tick, proven not assumed): lint-staged 16.4.0
    // parses every STRING task with string-argv and spawns token[0] as the
    // BINARY — it does not run it through a shell. So the loop above was spawned
    // as binary "for" and died with ENOENT, which blocked EVERY commit that
    // staged any src/**/*.js file. Reproduced: `git commit` ->
    // 'Task failed to spawn: for f in ... [ENOENT]'.
    // Returning one command per file keeps the per-file semantics the 02:20 tick
    // proved are required (node --check a.js b.js checks only a.js) while using
    // only shell-free commands: token[0] is always "node".
    const checkCmds = files.map((f) => `node --check ${JSON.stringify(f)}`);
    if (!target.length) return checkCmds;
    const list = target.map((f) => JSON.stringify(f)).join(" ");
    return [...checkCmds, `biome format --write ${list}`, `eslint --fix ${list}`];
  },
  // [2026-11-09 03:28 tick] Everything above is keyed on "src/**/*.js", so a
  // staged .cjs/.mjs (29 tracked files: scripts/*.cjs, src/runtime/ame/*.mjs, …)
  // reached the commit with NO parse check at all — and all three CI gates had
  // the same blind spot, each with its own hand-written scope. Delegating to
  // scripts/syntax-gate.js (single owner, see its header for the measured
  // false-green proof) keeps one parser contract for the hook and for CI.
  // One node process for every staged file: string tasks are spawned with
  // string-argv and no shell, so token[0] is always "node".
  "**/*.{cjs,mjs}": (files) => {
    if (!files.length) return [];
    const list = files.map((f) => JSON.stringify(f)).join(" ");
    return [`node scripts/syntax-gate.js ${list}`];
  },
  "src/**/*.html": [
    `node -e "const fs=require('fs'),h=fs.readFileSync(process.argv[1],'utf8'),re=/<script(?![^>]*src=)[^>]*>([\\s\\S]*?)<\\/script>/gi;let m,i=0;while((m=re.exec(h))!==null){i++;try{new Function(m[1]);}catch(e){const ln=h.substring(0,m.index).split('\\n').length;console.error('FAIL: Block '+i+' at line ~'+ln+': '+e.message);process.exit(1);}}console.log('All '+i+' script blocks OK');"`,
  ],
};
