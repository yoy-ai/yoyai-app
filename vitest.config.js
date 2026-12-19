// vitest.config.js — YOY AI unit test runner
// Vitest handles CJS imports natively — no transform needed.
//
// [f1470 2026-11-04] SINGLE SOURCE OF TRUTH for test config.
// There used to be TWO files — vitest.config.js (the real one) and
// vitest.config.mjs (holding ONLY the win32 fileParallelism fix). Vitest loads
// vitest.config.js and ignores the .mjs, so the Windows parallelism fix was dead
// on arrival: ~4 tests per full run died with STACK_TRACE_ERROR / borderline
// memory + timing assertions under thread-pool contention (r105/r106 mixin
// runtime load, p3-44 freemem comparison). The .mjs file has been deleted and
// its one setting is merged here.
import { defineConfig } from "vitest/config";
import { nodeTestExcludes } from "./vitest.node-test-excludes.js";

export default defineConfig({
  test: {
    // Only run files in src/tests/unit/ — keeps QA scripts separate
    // src/tests/unit/ = main suite; src/runtime/** = colocated module tests
    // (AME user-report etc.) which were silently orphaned by the old include.
    include: ["src/tests/unit/**/*.test.js", "src/runtime/**/*.test.js"],
    // [u5 B2 — m-64380a85] Exclude node:test-format mission files. Vitest
    // "runs" them (they import fine) but finds NO vitest suites inside —
    // every one counted as a failed file in the standard suite (u3/u4 since
    // their landing, u5 added one more). They have their own green node:test
    // runs: `node --test src/tests/unit/<file>`. Exact names, no wildcards —
    // u1/u2 mission tests ARE vitest-format and must keep running here.
    //
    // [f1470 2026-11-04] r203/r204 added for the SAME documented reason, plus
    // one more: they are self-invoking scripts (header: "Run: node <file>")
    // that end with process.exit(). Under vitest the exit() is reported as
    // "process.exit unexpectedly called" and the whole FILE goes red even
    // though every internal assertion passed (31/31 and 54/54 verified by
    // running them with node). Their green node run is the contract; vitest
    // must stop collecting them.
    //
    // [C756 2026-11-07] p2-2/p2-3 added for the SAME documented reason: both
    // are node:test-format files (require("node:test") + assert) with their
    // own green node runs (6/6 and 3/3 verified via `node --test`), but vitest
    // collects them and reports "No test suite found" — two red files in every
    // full-suite run since they landed. Runner mismatch, zero production-code
    // change. p2-3 also lazy-requires web-browser-readonly, which pulls the
    // CDP/Chromium machinery into the vitest worker — exclusion keeps the
    // suite light as a bonus.
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      // [un-dark 2026-12-18, port of window #1220] u3-wire-ab is a vitest file (globals: true - "C256: was
      // node:test require", see its header) and this literal is not: the two arrived together in bac87c1bf
      // (2026-11-13), so 6 tests sat in runner limbo for 35 days - excluded from vitest, and not node:test
      // so nothing else ran it. Removed; it runs here.
      "**/src/tests/unit/u4-prompt-cache.test.js",
      "**/src/tests/unit/u5-speed-stack.test.js",
      "**/src/tests/unit/r203-u268-semantic-backfill-split.test.js",
      "**/src/tests/unit/r204-u268-semantic-core-split.test.js",
      // [Lane B 2026-11-10] node-style pin tests; excluded because they call process.exit.
      "**/src/tests/unit/laneb-cdp-interact-2-silent-catch.test.js",
      "**/src/tests/unit/laneb-cap-seed-silent-catch.test.js", // [LaneB b13] node-style pin, hermetic tmpdir,
      "**/src/tests/unit/laneb-wba-tools-silent-catch.test.js", // [LaneB b33] node-style pin (process.exit); 7/7 green via plain node — vitest collect errors pre-date this PR
      "**/src/tests/unit/laneb-launch-chain-silent-catch.test.js", // [LaneB b31 2026-11-15] node-style pin (own async IIFE + process.exit); header documents the r203/r204 runner convention. Was missed by the earlier sweep, so nightly reported "No test suite found" instead of a real failure.
      "**/src/tests/unit/laneb-memory-engines-empty-tail.test.js", // [LaneB b13] node-style pin, hermetic tmpdir (r203/r204 convention)
      "**/src/tests/unit/p2-2-verify-oracle-wideband.test.js",
      "**/src/tests/unit/p2-3-scrape-first-gate.test.js",
      // [Stale-exclude cleanup 2026-11-11] W1110 relay/memory pins a58/a59/a60x2/a62
      // were CONVERTED to vitest format in 705b3edea (landed via main) — the
      // exclude entries below were stale and left those 5 files in runner
      // limbo (vitest skipped, node --test failed). Removed; files now run
      // under vitest. No production-code change.
      // [Test-debt 2026-11-11] three LaneB node-style pin tests (self-invoking
      // scripts ending in process.exit) — verified green via plain node:
      // 14/14, 6/6, 5/5. Same documented reason as r203/r204 above.
      // [Test-debt 2026-11-11] three node:test-format files — vitest collects
      // them but finds no vitest suites ("no tests" → red file). Their green
      "**/src/tests/unit/laneb-cdp-nav-browser-silent-catch.test.js",
      "**/src/tests/unit/laneb-failure-patterns-a11y-probe-silent-catch.test.js",
      "**/src/tests/unit/laneb-session-bridge-silent-catch.test.js",
      "**/src/tests/unit/w1110-a57-account-system-silent-catch-pins.test.js",
      "**/src/tests/unit/w1110-a61-feedback-router-silent-catch-pins.test.js",
      "**/src/tests/unit/w1110-tool-telemetry-silent-catch-sentinels.test.js",
      "**/src/tests/unit/w1110-a65-ingestion-md-silent-catch-pins.test.js",
      // [un-dark 2026-12-18, port of window #1220] w1109-a5-gmail-oauth-timeout-release IMPORTS VITEST - it is
      // not the node:test file the comment that stood here described. File and literal arrived together in
      // bac87c1bf (2026-11-13) on this lineage, so 5 tests were dark for 35 days: the runner-marker scan
      // never excluded it, this literal did. Removed; it runs here.
      // [2026-11-21 night repair] Four w1120 regression files landed tonight via
      // #4277/#4278 as node:test-format (require("node:test") + node:assert, run
      // green with `node --test`), but vitest collects them from the unit glob and
      // reports "No test suite found" -> 4 red files in every full-suite run.
      // Same documented runner mismatch as the C756/C958 entries above.
      "**/src/tests/unit/w1120-media-text-coercion.test.js",
      "**/src/tests/unit/w1120-topic-detector-const-reassign.test.js",
      "**/src/tests/unit/w1120-topic-meta-structural.test.js",
      "**/src/tests/unit/w1120-topic-sidebar-nonstring-body.test.js",
      // [2026-11-22 Charles] d45 (row 45 welcome-CTA inert) landed via #4333 as a
      // node:test-format pin (require("node:test") + node:assert). Vitest collects
      // it from the unit glob and reports "No test suite found" -> a red FILE every
      // run while its 4 assertions pass under the native runner
      // (`node --test src/tests/unit/d45-welcome-cta-wizard-inert.test.js`).
      // Same documented runner mismatch as the C756/C958/w1120 entries above.
      "**/src/tests/unit/d45-welcome-cta-wizard-inert.test.js",
      // [2026-11-21 14:12 night repair — Charles] Seven more node:test-format files landed tonight and were counted as
      // red files by the unit glob ("No test suite found"). Each is green under its native runner (`node --test
      // src/tests/unit/<file>`), which is the contract for this convention: two of them are mine (orphan-sweep,
      // embedder-single-user-lobby), one pins row 121 (w1121-obw-key-verdict), and four came in with the Weixin port
      // 277fc54a4 (they were authored on the Windows side as node:test). Same documented reason as C756/C958 above —
      // no production change, no test weakened, they simply belong to the other runner.
      "**/src/tests/unit/orphan-sweep.test.js",
      "**/src/tests/unit/embedder-single-user-lobby.test.js",
      "**/src/tests/unit/w1121-obw-key-verdict.test.js",
      "**/src/tests/unit/w1121-weixin-channel-lifecycle.test.js",
      "**/src/tests/unit/w1121-weixin-e2e-local.test.js",
      "**/src/tests/unit/w1121-weixin-qr-ipc.test.js",
      "**/src/tests/unit/w1121-weixin-wiring.test.js",
      // [2026-11-21 15:18] Same runner mismatch: chat-markdown-render pins row 326 as a node:test file (it reads the
      // renderer source and asserts on the mechanism). Green via `node src/tests/unit/chat-markdown-render.test.js`.
      "**/src/tests/unit/chat-markdown-render.test.js",
      "**/src/tests/unit/smart-router-key-shape.test.js", // [row 330] node:test format; green via `node src/tests/unit/smart-router-key-shape.test.js`
      "**/src/tests/unit/obw-empty-save-feedback.test.js", // [row 82] node:test format; green via node
      "**/src/tests/unit/attach-image-bytes-preserved.test.js", // [row 65] node:test format; green via node
      "**/src/tests/unit/vision-payload-invariants.test.js", // [row 65b] node:test format; green via node
      "**/src/tests/unit/image-preprocess-gate.test.js", // [row 65] node:test format; green via node
      // [2026-11-23 00:15 Charles, desktop-lease port 780dad57a] Both arrived as node:test-format files
      // (require("node:test") + node:assert) and are green under their native runner:
      //   node --test src/tests/unit/w1121-desktop-single-owner.test.js   -> 6 pass
      //   node --test src/tests/unit/w1121-desktop-lease-wiring.test.js   -> 5 pass
      // Under the vitest glob they report "No test suite found", which reads as red without testing anything.
      "**/src/tests/unit/w1121-desktop-single-owner.test.js",
      "**/src/tests/unit/w1121-desktop-lease-wiring.test.js",
      // [2026-11-23 23:35 Charles] #4400 (vendored KaTeX, A5 shapes-math-rtl-emoji) landed as a node:test-format file.
      // Under the vitest glob it reports "No test suite found" and turns the canary red without testing anything;
      // under its native runner it is green: node --test src/tests/unit/a5-math-katex.test.js -> 6 pass.
      "**/src/tests/unit/a5-math-katex.test.js",
      // [2026-11-23 23:50] The onboarding first-impression suite (PR #4402) is node:test-format: green via
      // `node --test src/tests/unit/obw-first-impression.test.js` (7/7), red-by-construction under the vitest glob
      // ("No test suite found"). runner-coupling-guard.test.js now fails if this list drifts again.
      "**/src/tests/unit/obw-first-impression.test.js",
      // [2026-11-23 00:36] #4406 (settings language select sync) landed as node:test-format; the coupling guard
      // flagged it, which is the whole point of having the guard instead of discovering it at 3am in a canary.
      "**/src/tests/unit/w1122-settings-lang-select-sync.test.js",
      // [2026-11-23 01:02 Charles] w1123-obw-resume-cta is node:test-format (3 pass via `node --test`). Without this line
      // the vitest glob collects it and the full suite reads "No test suite found" as a red while nothing was tested.
      "**/src/tests/unit/w1123-obw-resume-cta.test.js",
      // [2026-11-23 01:40 Charles] w1123-ob-step2-registry-sync is a SCRIPT-style test (no describe/it; exits non-zero on
      // failure), so vitest reports "no tests" and the full suite reads it as red. It is green via `node <file>`
      // (7 pass, 0 fail) and keeps its own exit code, so it belongs on the script runner.
      "**/src/tests/unit/w1123-ob-step2-registry-sync.test.js",
      // [2026-11-23 09:35 Brian] w1124-obw-skip-link-dismiss (PR #4438) is node:test-format; green via
      // `node --test src/tests/unit/w1124-obw-skip-link-dismiss.test.js` (3/3). Without this line the
      // vitest glob collects it and the suite reads "No test suite found" — same runner coupling as w1123.
      "**/src/tests/unit/w1124-obw-skip-link-dismiss.test.js",
      // [ROOT-CAUSE FIX 2026-11-23 Charles] The literal list above is now historical only. Every remaining
      // node:test-only file under src/tests/unit is excluded automatically by the runner marker scan in
      // vitest.node-test-excludes.js. Reason (ledger OPS/test-runner-coupling-…): a hand-maintained list of
      // file names means each new node:test file is collected by the vitest glob, finds no vitest suite, and
      // reports "No test suite found" — a red file that tested nothing, requiring another config edit.
      // Never "fix" a future red file by adding another literal here; the scan already covers it.
      ...nodeTestExcludes(),
    ],
    environment: "node",
    globals: true,
    // [f1470] Windows fleet box: default file parallelism caused STACK_TRACE_ERROR
    // and contention-flaky assertions in ~4 tests per full run (all pass in
    // isolation and with --no-file-parallelism). Sequential files on win32 only;
    // Mac keeps full parallelism (no behaviour change).
    fileParallelism: process.platform !== "win32",
    // [f2152] mirror index.html part-load order for renderer split files
    setupFiles: ["src/tests/unit/setup-entitlement-parts.js", "src/tests/unit/setup-hide-child-windows.js", "src/tests/unit/setup-localstorage-shim.js"],
    // [FIX 2026-10-29] P0 SAFETY — a test must never touch the user's real browser.
    // security.browserMode is "user" on this machine, so any test that reached
    // cdp-launch with Chrome open (no debug port) hit the single-instance guard
    // and ran `osascript tell application "Google Chrome" to quit`, closing every
    // window the user had open before relaunching it (this is what made NAV-A8
    // take 16.6s). cdp-launch already honours YOY_BROWSER_MODE as the top-priority
    // override, so pin it here: tests always get an isolated temp profile and the
    // quit-user-Chrome path stays unreachable from the suite.
    // [FIX 2026-11-05 C687b — machine-env leak] Pin YOY_BUILD_CONFIG to "" (falsy)
    // inside the suite. The HQ agent env bypass (entitlement-gate _tier(),
    // account-manager.getTier, pro-heartbeat) treats this env var as "always pro",
    // so running `npm test` on an HQ box (HugoDay/GraceRoy: real path set in
    // .zshrc) silently flipped ~14 entitlement/meter/wall assertions to the pro
    // path — failures ONLY on HQ machines, invisible in CI. Production reads its
    // own process env and is untouched. w161/w162 set the var explicitly inside
    // their suites and still pass (explicit set beats this baseline pin).
    // [2026-12-02 early access] Pin YOY_EARLY_ACCESS to "0" inside the suite:
    // entitlements.isEarlyAccess() defaults to true (free launch), which would
    // silently flip every entitlement/meter/wall/trial/subagent/judge assertion
    // to the early-access path — the exact failure shape w161/w162 documented
    // for YOY_BUILD_CONFIG. w1132 stubs the env explicitly to pin the
    // early-access contract itself (explicit set beats this baseline pin).
    env: { YOY_BROWSER_MODE: "isolated", YOY_BUILD_CONFIG: "", YOY_EARLY_ACCESS: "0" },
    // [2026-11-26 04:00] 15000 -> 45000. About 30 census tests spawn
    // scripts/audit-silent-catch.cjs, which parses ~1,500 files. Alone that takes
    // 1.5-3s; inside a full run (8+ workers competing) it measured 31,299ms and every
    // one of those tests died at the 15s mark — a full suite reporting ~30 RED tests on
    // a green tree. That false red is not cosmetic: it is what made me merge a PR on a
    // batch result and turn main red earlier today. The audit now caches on
    // (path,mtime,size) so the 2nd..30th call is ~60ms, but the FIRST call after any
    // checkout is still a cold parse. 45s covers the cold path with margin; a genuinely
    // hanging test still fails, just later.
    testTimeout: 45000,
    reporters: ["verbose"],
  },
});
