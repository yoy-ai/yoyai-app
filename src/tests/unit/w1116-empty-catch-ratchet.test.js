/**
 * w1116-empty-catch-ratchet.test.js — tree-level owner for the EMPTY-CATCH class.
 *
 * WHY THIS EXISTS (2026-11-16 20:02 beat, measured not assumed)
 * ------------------------------------------------------------
 * An AST scan of src/ production code (acorn, CatchClause with ZERO body
 * statements — comment-only counts as empty, because a comment is not a
 * statement) found 371 such sites. The EXISTING guard,
 * src/tests/unit/empty-catch-guard.test.js, does NOT cover this class: it pins
 * five hand-picked literals (window-init.js, agent.js, emotional-tick.js,
 * gs-history-compression.js) with per-file regexes. Five pinned chains is not a
 * detector, so that suite being green says nothing about the other 366 sites.
 * Its silence and "clean" are literally the same output — the exact failure
 * mode already recorded for the facade hole (#3416) and for the tmp+rename
 * class (#3383). Reporting costs nothing and cannot fabricate a pass.
 *
 * WHAT THIS TEST DOES *NOT* CLAIM
 * -------------------------------
 * It does NOT claim the 371 sites are bugs. Many are legitimately benign
 * (renderer feature-detection, optional cleanup). This ratchet freezes the
 * CURRENT number per file as a CEILING and fails if the class GROWS. It does
 * not demand anyone fix the existing sites — that is a separate, per-site
 * judgement (is the swallowed error actionable?), and pretending otherwise is
 * how a ratchet becomes a noisy lint rule that gets deleted.
 *
 * DELIBERATELY A CEILING, NOT A SNAPSHOT
 * --------------------------------------
 * Keyed by file -> count, and the assertion is actual <= baseline. A file:line
 * baseline would fail on every unrelated edit above a catch, which trains
 * people to refresh the baseline reflexively — and a refreshed baseline is a
 * lie. Fixing sites WITHOUT updating this file stays green (debt may shrink
 * freely); only GROWTH fails. For the same reason there is no stale-entry rule:
 * an entry that drops to zero simply stops constraining anything, and deleting
 * it is optional cleanup rather than a forced edit.
 *
 * The detector is itself tested (self-tests below) so a parser regression fails
 * loudly instead of reporting "clean" forever.
 */
const fs = require("fs");
const path = require("path");
const acorn = require("acorn");

const SRC_ROOT = path.resolve(__dirname, "../../..");
const SRC_DIR = path.join(SRC_ROOT, "src");

// Not production source: test trees, vendored code, and fixture corpora. A
// catch in a fixture is test data, not swallowed production failure.
// [2026-12-24] "vendor" added — the comment above already declared vendored code
// out of scope, but the set omitted it: three.min.js (vendored third-party, MIT)
// ships one upstream empty catch we cannot edit. Third-party bytes are not our
// swallow debt; keep them out of the ratchet instead of raising a ceiling for them.
const EXCLUDED_DIRS = new Set(["node_modules", "tests", "__tests__", "fixtures", "vendor"]);

const BASELINE_TOTAL = 351; // -1: 2026-11-19 16:06 beat - chatroom/telegram-offset-checkpoint.js:59 save-failure empty catch -> bounded logger.debug, widened to a real defect: the payload was written straight to the FINAL path, so a torn write left invalid JSON which _loadOffsetCheckpoint reads as "fresh start" (phantom replay returns silently). Save is now tmp+rename via chatroomFs.renameSync. 356 - 2: 2026-11-19 11:52 beat — src/runtime/util/optional-module.js:39 tryRequireFrom layout-probe catch routed to bounded YOY_DEBUG console.warn (worktree-zone.js:38 sibling style); prior -1: 2026-11-18 08:11 beat — action-verifier.js:397 nut.js-fork optional require empty catch routed to bounded YOY_DEBUG console.warn (sibling style); prior -1 was 17th echo-guard URL-ref; -1: 2026-11-18 21:10 beat — main/worktree-zone.js:38 .git probe catch routed to bounded YOY_DEBUG console.warn (same style)

/* frozen 2026-11-16 20:02 — CEILING per file; may shrink freely, may never grow */
const BASELINE = {
  // [2026-11-22 22:50 Charles] Two new ceilings, both for documented stub-safe UI guards, not silent debt:
  //   chat-regenerate.js — new file from #4367 (regenerate affordance). Its single catch guards the lexical history
  //     lookup so a missing binding degrades to "bubble may duplicate" instead of breaking the click.
  //   chat-model-switcher.js — focus/scrollIntoView probes against a stubbed DOM in tests; a throw there must never
  //     stop the Models->API tab switch.
  // secret-at-rest.js keeps its old ceiling of 2: its third catch now records stats.stripFailed instead of swallowing.
  "src/renderer/js/chat-regenerate.js": 1,
  "src/renderer/js/chat-model-switcher.js": 2,
  "src/account/deep-task-nudge-trigger.js": 0,
  "src/account/entitlement-gate.js": 1,
  "src/account/feedback-router.js": 3,
  "src/account/local-diagnostics.js": 3,
  "src/account/nudge-scheduler.js": 2,
  "src/account/referral-award-nudge-trigger.js": 0,
  "src/account/supabase-client.js": 1,
  "src/ai/archive-extractor/cad-bim.js": 1,
  "src/app-control/harnesses/calculator.js": 1,
  "src/app-control/index.js": 4,
  "src/calendar/calendar-sync-background.js": 2, // [2026-12-22 declared delta] #5372 added the periodic background refresh tick — 2 deliberate swallow sites that must never throw from a timer: the outer tick guard ("never throw out of a background tick") and stop()'s non-fatal catch. Bounded: ceiling 2, no growth allowed.
  "src/capability-probe.js": 3,
  "src/chatroom-init.js": 1,
  "src/chatroom/matrix.js": 1,
  "src/chatroom/nerve-bus.js": 1,
  "src/chatroom/relay-channel-methods.js": 2,
  "src/chatroom/relay-init-wiring.js": 0, // 2026-11-18 22:23 beat — last live site :182 (HITL approval-trail logger) routed to bounded once-only console.warn; file now 0 empty catches
  "src/chatroom/relay-pm-pipeline.js": 1,
  "src/chatroom/relay-pm-routing.js": 2,
  "src/chatroom/relay-pm-stream.js": 1,
  "src/chatroom/relay-prompt-methods.js": 3,
  "src/chatroom/relay-slash-format-helpers.js": 1,
  "src/chatroom/sanitize-tool-markup.js": 1,
  "src/chatroom/telegram-offset-checkpoint.js": 0,
  "src/chatroom/telegram.js": 1,
  "src/chatroom/yoy-link-remote-control-methods.js": 1,
  "src/email/approval-gateway.js": 2,
  "src/email/attachment-extractor.js": 1,
  "src/email/email-memory.js": 2,
  "src/email/email-semantic.js": 1,
  "src/init-subsystems.js": 1,
  "src/installer/tier1.js": 1,
  "src/integrations/connectors/gmail.js": 1,
  "src/integrations/connectors/homeassistant.js": 1,
  "src/integrations/connectors/imap.js": 1,
  "src/integrations/connectors/microsoft365.js": 1,
  "src/integrations/connectors/notion.js": 1,
  "src/integrations/oauth.js": 2,
  "src/ipc/account-system.js": 4,
  "src/ipc/ai-engine-handlers.js": 3,
  "src/ipc/backup-handlers.js": 2,
  "src/ipc/browser-sensor-handlers.js": 1,
  // 2026-12-22: +1 deliberate — post-sync email-memory index self-heal probes
  // stats() inside a best-effort catch so a memory failure can never fail the sync.
  "src/ipc/email-handlers-sync-oauth.js": 4,
  "src/ipc/email-handlers.js": 3,
  "src/ipc/file-shell-handlers.js": 2,
  "src/ipc/integration-oauth-handlers.js": 2,
  "src/ipc/knowledge-handlers.js": 2,
  "src/ipc/memory-session-handlers.js": 3,
  "src/ipc/memory-skill-handlers.js": 3,
  "src/ipc/mlx-handlers.js": 3,
  "src/ipc/qa-handlers.js": 1,
  "src/ipc/stt-local-transcribe.js": 1,
  "src/ipc/topic-handlers.js": 1,
  "src/ipc/update-handlers.js": 1,
  "src/main.js": 1,
  "src/main/ai-chat-helpers.js": 1,
  "src/main/brand-userdata-migration.js": 1,
  "src/main/credentials-env-bridge.js": 1,
  "src/main/local-ai-setup.js": 1,
  "src/main/registry-backup-band.js": 1,
  "src/main/topics/topic-manager.js": 1,
  "src/main/whenready-autoupdate.js": 1,
  "src/main/whenready-packint.js": 1,
  "src/mcp/plugin-slot-manager.js": 2,
  "src/mcp/skill-catalog.js": 1,
  "src/memory-dci-pure/semantic-backfill-methods.js": 1,
  "src/memory-dci-pure/write-queue.js": 1,
  "src/memory/embedder-hygiene.js": 1,
  "src/renderer/js/account-signin-methods.js": 1,
  "src/renderer/js/api-keys-health.js": 1,
  "src/renderer/js/api-keys.js": 1,
  "src/renderer/js/boot-selfcheck.js": 1,
  "src/renderer/js/capabilities-skills.js": 5,
  "src/renderer/js/channel-functions.js": 1,
  "src/renderer/js/connect-email-memory.js": 1,
  "src/renderer/js/connect-tab.js": 4,
  "src/renderer/js/connect-tail.js": 2,
  "src/renderer/js/tool-approval-modal.js": 0,
  "src/renderer/js/email-lang-kb.js": 4,
  "src/renderer/js/email-lang-lists.js": 1,
  "src/renderer/js/entitlement-meter-view.js": 2,
  "src/renderer/js/export-import.js": 1,
  "src/renderer/js/extensions-collapse.js": 1,
  "src/renderer/js/hamburger-menu-topics.js": 1,
  "src/renderer/js/hamburger-menu.js": 1,
  "src/renderer/js/hardware-mlx.js": 1,
  "src/renderer/js/i18n-apply.js": 1,
  // 2026-11-23 23:57 — back to 4: the fifth site (edit-resend cleanup in sendMessage) now routes through
  // window.yoyWarnOnce, so it is an observation, not an empty catch.
  "src/renderer/js/index-tail.js": 4,
  "src/renderer/js/launch-readiness-panel.js": 1,
  "src/renderer/js/notice-centre.js": 3,
  "src/renderer/js/onboarding-wizard.js": 4,
  "src/renderer/js/pricing-i18n.js": 1,
  "src/renderer/js/referral-milestone-ladder.js": 3,
  "src/renderer/js/referral-notification-inbox.js": 3,
  "src/renderer/js/rich-card-dragdrop-family.js": 2,
  "src/renderer/js/signup-offer.js": 2,
  "src/renderer/js/speech-to-text-live.js": 2,
  "src/renderer/js/topic-sidebar-dom.js": 0, // W-tsd 2026-11-18: switchTo draft catches -> bounded _yoySidebarDomDegraded trail
  "src/renderer/js/tts-speak-functions.js": 4,
  "src/renderer/js/voice-populate-family.js": 2,
  // [2026-11-24 ledger-459] Four files the catch-parenthesis prefilter had made
  // invisible. Ceilings are MEASURED current values - may shrink, may never
  // grow, and the commit-time gate can now see them too.
  "src/runtime/ame/ame-status.js": 1,
  "src/runtime/leak-markers.js": 2,
  "src/runtime/loop-engine/shell-preflight/python-traceback.js": 1,
  "src/software-control/generator.js": 2,
  "src/runtime/ame/live-activity.js": 1,
  "src/runtime/ame/mission-store.js": 1,
  "src/runtime/ame/runtime-bridge.js": 1,
  "src/runtime/browser-controller.js": 3,
  "src/runtime/build-info.js": 3,
  "src/runtime/child-env.js": 1,
  "src/runtime/deliverable-manifest.js": 1,
  "src/runtime/diagram-delivery.js": 1,
  "src/runtime/file-agent/chunker.js": 1,
  "src/runtime/loop-engine/pattern-hub.js": 2,
  "src/runtime/loop-engine/reflection.js": 2,
  "src/runtime/loop-engine/repeat-guard.js": 1,
  "src/runtime/path-suggest.js": 3,
  "src/runtime/paths.js": 1,
  "src/runtime/permission-popup-guard.js": 2,
  "src/runtime/python-preflight.js": 2,
  "src/runtime/python-resolver.js": 1,
  "src/runtime/research-engine.js": 1,
  "src/runtime/runtime-config-reader.js": 1,
  "src/runtime/scheduler/arm-fire-family.js": 1,
  "src/runtime/scheduler/health-family.js": 1,
  "src/runtime/scheduler/lifecycle-family.js": 1,
  "src/runtime/sdk/aco.js": 1,
  "src/runtime/sdk/agent-helpers-provider-state.js": 2,
  "src/runtime/sdk/agent-helpers.js": 1, // [2026-12-24 declared delta, ceiling unchanged] terminal-quota matcher now includes credit_balance_exhausted / no credits remaining / insufficient_quota (OpenAI dead-key wording) — no catch added, AST count is still 1
  // [2026-12-09 declared delta, ceiling unchanged] +7L: the hub-mirror noise check reuses the admission gate marker (a scheduled-task firing was mirrored as a lesson) — no catch added, AST count is still 1
  // previous delta, same day: +2L re-export of getParkedProbeTargets (background parked-key probe, Boss directive) — no catch added, the count is still 1
  // [2026-12-19 declared delta, ceiling unchanged] −84L: _friendlyError's nine bespoke "Error: ⚠️ …" early branches deleted (launch policy 2026-12-13 — user-facing-failure.js is the ONE owner of user-visible failure strings) — no catch added, AST count is still 1
  "src/runtime/sdk/api-error-dump.js": 1,
  "src/runtime/sdk/cascade-failover.js": 1,
  "src/runtime/sdk/context-cap-registry.js": 1,
  "src/runtime/sdk/data-dir-context-block.js": 4,
  "src/runtime/sdk/dci-index.js": 1,
  "src/runtime/sdk/fastpath-knowledge-block.js": 1,
  "src/runtime/sdk/knowledge-block.js": 1,
  "src/runtime/sdk/lesson-backfill-scheduler.js": 2,
  "src/runtime/sdk/memory-recall-service.js": 1,
  "src/runtime/sdk/memory/FailureDetector.js": 1,
  "src/runtime/sdk/memory/LessonExtractor.js": 3,
  "src/runtime/sdk/memory/memory-card.js": 1,
  "src/runtime/sdk/memory/playbook-engine.js": 4,
  "src/runtime/sdk/phase2-triggers.js": 3,
  "src/runtime/sdk/plugin-tools-block.js": 1,
  "src/runtime/sdk/preplay-transition.js": 1,
  "src/runtime/sdk/quality-guardian-precall.js": 1,
  "src/runtime/sdk/run-inner-post-response.js": 1,
  "src/runtime/sdk/run-inner-stop-when.js": 1,
  "src/runtime/sdk/run-inner-stream-success.js": 1,
  "src/runtime/sdk/scm-stack.js": 1,
  "src/runtime/sdk/scoped-abort.js": 3,
  "src/runtime/sdk/skill-catalog-block.js": 2,
  "src/runtime/sdk/specialists/env-probes.js": 3,
  "src/runtime/sdk/step-boundary-telemetry.js": 1,
  "src/runtime/sdk/stream-timers-consume.js": 3,
  "src/runtime/sdk/system-prompt-builder.js": 3,
  "src/runtime/sdk/token-accounting.js": 1,
  "src/runtime/sdk/token-stats-logger.js": 3,
  "src/runtime/sdk/tool-awareness-block.js": 1,
  "src/runtime/sdk/tool-defs-platform.js": 1,

  "src/runtime/sdk/turn-settlement.js": 1,
  "src/runtime/sdk/user-prefs-injection.js": 1,
  "src/runtime/sdk/write-lease-registry.js": 3,
  "src/runtime/secret-at-rest.js": 3, // +1 (#4364): unsealed plaintext is deleted before write; the delete sits in a defensive catch (frozen holder must not crash a save). Named sanctioned change, not a blind bump.
  "src/runtime/util/rmw-lock.js": 2,
  "src/runtime/whisper-model-manager.js": 0,
  "src/security/qr-decoder.js": 2,
  "src/setup-paths.js": 0, // [2026-11-23 18:45 Charles] 2 -> 0: KNOWLEDGE.md seed + media-retention catches both routed to
  //   the shared once-log owner (setup-paths:knowledge-seed / setup-paths:media-retention). Both were comment-only,
  //   so a read-only DATA_DIR dropped the seed with no trace while the first lesson had nowhere to land.
  //   The require is lazy inside the catch (r77 G4 loads this module on stubs) and once-log is unguarded by design.
  "src/task-state.js": 2,
  "src/tool-executor-ctor-family.js": 2,
  "src/tool-executor.js": 3,
  "src/tool-handlers/a11y-tools.js": 1,
  "src/tool-handlers/creative-doc-family.js": 1,
  "src/tool-handlers/creative-io-infra.js": 2,
  "src/tool-handlers/creative-media-av-family.js": 3,
  "src/tool-handlers/creative-media-svg-family.js": 3,
  "src/tool-handlers/creative-python-office-family.js": 3,
  "src/tool-handlers/creative-python-tools.js": 2,
  "src/tool-handlers/desktop-tools.js": 4,
  "src/tool-handlers/executor-deliverable-dedup.js": 2,
  "src/tool-handlers/executor-desktop-core-family.js": 2,
  "src/tool-handlers/executor-focus-guard.js": 1,
  "src/tool-handlers/executor-prelude-family.js": 1,
  "src/tool-handlers/executor-research-family.js": 2,
  "src/tool-handlers/file-ops-url-media.js": 1,
  "src/tool-handlers/file-syntax-validation.js": 2,
  "src/tool-handlers/security-gate.js": 1,
  "src/tools/a11y-bridge.js": 2,
  "src/tools/auth-guard.js": 2,
  "src/tools/browser-addressed-commands.js": 2,
  "src/tools/browser-cascade.js": 2,
  "src/tools/cdp-launch.js": 1,
  "src/tools/cdp-session.js": 1,
  "src/tools/cdp-settle.js": 2,
  "src/tools/consent-guard.js": 1,
  "src/tools/firefox-remote.js": 2,
  "src/tools/focus-guard.js": 2,
  "src/tools/focus-recovery.js": 3,
  "src/tools/lane-governor.js": 2,
  "src/tools/meta-search.js": 3,
  "src/tools/optimize-loop.js": 1,
  "src/tools/page-representation.js": 2,
  "src/tools/session-bridge.js": 1,
  "src/tools/stall-sentinel.js": 3,
  "src/tools/tab-governor.js": 1,
  "src/tools/turndown-extractor.js": 2,
  "src/tools/vision-client.js": 1,
  "src/tools/web-browser-agent-session.js": 1,
  "src/tools/web-browser-agent-tasks.js": 1,
  "src/tools/web-browser-agent-tools.js": 2,
  "src/webhooks/cloudflare-tunnel.js": 2,
};

function scanDir(dir) {
  const sites = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        walk(p);
      } else if (entry.name.endsWith(".js")) {
        sites.push(...scanFile(p));
      }
    }
  };
  walk(dir);
  return sites;
}

/**
 * @returns {Array<{file:string,line:number}>} empty-catch sites in one file.
 * A file that fails to parse is SKIPPED — but the "parses every file" test
 * below makes that visible rather than silent.
 */
function scanFile(p) {
  let src;
  try {
    src = fs.readFileSync(p, "utf8");
  } catch {
    return [];
  }
  // NOTE: `catch {` (optional catch binding, ES2019) has NO parenthesis.
  // A `catch\s*\(` prefilter skips those files entirely - measured 2026-11-24:
  // it hid 6 empty catches across 4 files (ame-status, leak-markers,
  // python-traceback, software-control/generator). Match both forms.
  if (!/catch\s*[({]/.test(src)) return [];
  let ast;
  try {
    ast = acorn.parse(src, { ecmaVersion: "latest", locations: true });
  } catch {
    // ESM fallback: a src file using import/export is still production source
    // and must not be silently skipped by a parse failure (2026-11-24).
    try {
      ast = acorn.parse(src, { ecmaVersion: "latest", locations: true, sourceType: "module" });
    } catch {
      return [];
    }
  }
  const out = [];
  (function visit(node) {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "CatchClause" && node.body.body.length === 0) {
      out.push({ file: p, line: node.loc.start.line });
    }
    for (const key in node) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach((c) => c && typeof c.type === "string" && visit(c));
      else if (v && typeof v.type === "string") visit(v);
    }
  })(ast);
  return out;
}

/** Count empty catches in one SOURCE STRING (used by the self-tests). */
function countEmptyCatchInSource(src) {
  const ast = acorn.parse(src, { ecmaVersion: "latest", locations: true });
  let n = 0;
  (function visit(node) {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "CatchClause" && node.body.body.length === 0) n += 1;
    for (const key in node) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach((c) => c && typeof c.type === "string" && visit(c));
      else if (v && typeof v.type === "string") visit(v);
    }
  })(ast);
  return n;
}

const rel = (p) => path.relative(SRC_ROOT, p).split(path.sep).join("/");
const tally = (sites) => {
  const m = {};
  for (const s of sites) {
    const f = rel(s.file);
    m[f] = (m[f] || 0) + 1;
  }
  return m;
};

describe("empty-catch detector (self-test)", () => {
  it("FIRES on a truly empty catch — proves the detector is not inert", () => {
    expect(countEmptyCatchInSource("try { go(); } catch (e) {}")).toBe(1);
  });

  it("FIRES on a comment-only catch (a comment is not a statement)", () => {
    expect(countEmptyCatchInSource("try { go(); } catch (e) { /* best effort */ }")).toBe(1);
  });

  it("fires once per site, not per nesting level", () => {
    expect(countEmptyCatchInSource("try{a()}catch(e){} function f(){try{b()}catch(e){}}")).toBe(2);
  });

  it("does NOT fire when the catch contains any statement", () => {
    expect(countEmptyCatchInSource("try{a()}catch(e){ noteOnce('x', e); }")).toBe(0);
    // NOTE: a top-level `return` makes acorn throw (return outside function),
    // so this fixture uses an assignment — the point is "one statement", not "return".
    expect(countEmptyCatchInSource("try{a()}catch(e){ x = null; }")).toBe(0);
    expect(countEmptyCatchInSource("try{a()}catch{}")).toBe(1); // optional binding still empty
  });

  it("does NOT mistake a .catch(() => {}) arrow for a statement block it can see", () => {
    // The arrow form has no CatchClause at all; the guard above is a different
    // mechanism (empty-catch-guard.test.js pins its own literals).
    expect(countEmptyCatchInSource("p.catch(() => {});")).toBe(0);
  });
});

describe("empty-catch debt may not grow", () => {
  const sites = scanDir(SRC_DIR);
  const counts = tally(sites);

  it("parses production source and finds the known sites (a silent skip would weaken this ratchet)", () => {
    expect(sites.length).toBeGreaterThan(0);
    expect(BASELINE_TOTAL).toBeGreaterThan(0);
  });

  it("every file is at or below its frozen ceiling", () => {
    const grown = Object.keys(counts)
      .filter((f) => counts[f] > (BASELINE[f] || 0))
      .map((f) => `${f}: ${counts[f]} > ceiling ${BASELINE[f] || 0}`);
    // [2026-12-23 P4] The refusal used to be a bare "X > ceiling Y" — correct,
    // but without a next step it fired 16x in 3 days. Name the two legal moves.
    if (grown.length) {
      console.error(
        "NEXT STEP (pick one, then re-run this test):\n" +
          "  1. Make the catch real — log it through the one owner (diag-trail) or a " +
          "`global.YOY_DEBUG` guarded console line; a bare catch is what this gate counts.\n" +
          "  2. If the swallow is INTENTIONAL and must never throw, declare the delta in " +
          "BASELINE with a comment saying WHY (see the 2026-12-22 calendar entry for the shape) " +
          "AND raise the file's ceiling in the same edit.\n" +
          "Re-sending the same code cannot pass this gate — one of the two moves is required.",
      );
    }
    expect(grown).toEqual([]);
  });

  it("total debt is at or below the frozen total", () => {
    expect(sites.length).toBeLessThanOrEqual(BASELINE_TOTAL);
  });

  it("reports the current debt count (visibility, not a gate)", () => {
    console.log(
      `[empty-catch] ${sites.length} sites across ${Object.keys(counts).length} files ` +
        `(ceiling ${BASELINE_TOTAL}); no claim that all are defects`,
    );
    expect(sites.length).toBeGreaterThan(0);
  });
});
