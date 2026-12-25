/**
 * relay-host-geometry.js — ONE owner for relay.js host geometry pins.
 *
 * WHAT HAPPENED (2026-11-13 debt beat)
 * ------------------------------------
 * Nine lineage guards (r59/r60/r62/r63/r64/r65/r87/r88/r90) each carried a
 * PRIVATE copy of the same two facts: relay.js byte size and its line count.
 * Every sanctioned relay.js refactor therefore had to re-pin them one by one,
 * and nobody did — the "guard not followed at merge" note got copy-pasted into
 * each file instead of the numbers being updated.
 *
 * Result measured on CLEAN origin/main: 9 of 12 relay-geometry guards red
 * (r59 38,264B, r60 38,264B, r62 38,264B, r63 38,264B, r64 38,264B,
 * r65 38,264B, r87 38,264B, r88 38,309B/757L, r90 pair-sum 42,088B) while the
 * real host is 38,319B/759L (drift provenance: #1477 context-1M +95B/+1L, then
 * #2070 single-electron-owner — both MERGED and reviewed). r86/r89 were
 * re-pinned inside those PRs; the other nine were left behind.
 *
 * A guard that is permanently red cannot catch anything: it only trains people
 * to ignore red, and it HIDES a real regression when one lands.
 *
 * SINGLE OWNER
 * ------------
 * Consumers now assert through assertRelayHostGeometry(), so a sanctioned
 * relay.js refactor re-pins in exactly ONE place instead of nine. The pair-sum
 * partner (relay-config-helpers.js) is pinned here too because r90's guard
 * covers the PAIR — two files, one contract.
 *
 * RE-PIN PROTOCOL: update RELAY_HOST in the SAME PR as the sanctioned refactor,
 * and record old→new plus the reason on the line. Never loosen to a range: the
 * whole point is exact geometry.
 */
import fs from "node:fs";

/** relay.js host geometry — the single owner. */
export const RELAY_HOST = Object.freeze({
  bytes: 37544, // 37334 -> 37544 (+210B): [Eric 2026-12-23 fix/smart-routing-auto-tier] relay.js passes messageData?.text as the third arg of smartRouter.resolve() so the opt-in autoTier ranking can read the message (+1 comment line + widened call). Prior: 36,810 -> 37334 (+524B): [Hugo 2026-12-11 PR #5079 stack, A4 read-verify-m4a] relay.js re-derives the YAR lane text after the attachment pre-processor (require relay-lane-text.js + 1 rebind + const->let + rationale comments). Prior: 36,285 -> 36,810 (+525B): [Charles 2026-12-07 PR #4982 re-ask-not-echo] _processMessage captures THIS run's intake text and _smartMergeCleanup releases it on every exit path. Prior: 35,816 -> 36,285 (+469B): [W-P58 2026-11-30 win cfa730fc1 port] AI-error catch sites now log the STACK — relay.js:589 site gains a null-safe e.stack term (5L rationale comment + multi-line console.error replaces the one-line call; +9L/+469B net). Gate-fix: the first push declared +436B/+5L from a pre-reflow draft — numbers corrected to actual measured geometry, same PR, assertion strength unchanged. Windows fork defect: message-only catches hid the TypeError classes ("reading 'has'" 140+ hits since Nov 18). Behaviour pinned by win-p58-ai-error-stacks.test.js (RED-first 3/3 on pristine). Prior: 34,812 -> 35,816 (+1,004B): [e302 2026-11-29 pin-accuracy] P5 delivered-reply ladder gate at relay.js:524 (+14L, 0 deletions; numbers corrected to actual geometry - prior pin 35,837/684 was computed against a pre-write draft) — capture _pmFallbackFlow return; provider==="runtime" stops the ladder before P6-P9 (bug :302: one user message ran two full generations ~6s apart). Warning (error/none) + approval lanes unchanged. Prior: 34,214 -> 34,812 (+598B): [2026-11-23 18:55 re-pin, #4490 A5] "scope the abort kill window to the stopped turn". +8L in relay.js, 0 deletions, classified by git show a433a2168 -- src/chatroom/relay.js: _missionKillSource/_missionKillToken state (+2L), the token-guarded 5s fallback timer (+1L net) and _clearUserStopKillOnNewTurn() at _processMessage entry (+5L with its rationale comment). All NEW wiring, no counterpart lines left behind (r88/r89 part hashes still green). Live defect it fixes: a message sent within 5s of pressing Stop got no answer at all. Prior: 33,480 -> 34,214 (+734B): [2026-11-23 Brian, turn-abort duplicate fix] dedup hit inside _pmUserIntake now returns {duplicate:true} and the host _processMessage unwinds the turn before slash gate / dispatch / AI pipeline. Live incident: one Telegram send produced TWO full AI turns (two PROMPT-ECHO intakes 00:13:38.886Z/00:13:44.656Z) because #4440 dropped the copy's side effects but the call site ignored the return. +comment/return block in _processMessage only. 34,355 -> 33,480: [2026-11-22 Charles, rm-autoloop] the "auto <task>" surface was deleted on Boss's verdict (fixed loop < AME per-beat). -875B = two intercept blocks in _processMessage (44 lines incl. the AutoLoop banner + try/catch) plus nothing else in this file. Prior:  33,919 -> 34,355: [FIX 2026-11-19 Alex, alex/fix-relay-datadir-dot] relay dataDir "." cwd fallback -> getDataDir() (May-9284 fleet incident: scheduler store at <repo>/profile/tasks, ENOENT spam every 10s tick, scheduled tasks never fired); +getDataDir in paths require + 5-line rationale comment. Prior: 36,076 -> 33,919 C66 catch-band + relay-pm-catchfamily.js + relay-slash-commands.js
  lines: 705, // 703 -> 705 (+2L): [Eric 2026-12-23 fix/smart-routing-auto-tier] same change (comment line at the resolve() call site). Prior: 697 -> 703 (+6L): [Hugo 2026-12-11 PR #5079 stack, A4 read-verify-m4a] same change. Prior: 691 -> 697 (+6L): [Charles 2026-12-07 PR #4982] same change — rationale comments + capture + release call. Prior: 682 -> 691 (+9L): [W-P58] same port — comment block (5L) + multi-line console.error replaces the one-line call (gate-fix: declared numbers corrected to actual geometry). Prior: 668 -> 682: [e302 2026-11-29 pin-accuracy] +14L P5 ladder gate (see bytes entry above). Prior: 660 -> 668: same #4490 A5 abort-scope change (+8L, 0 deletions — see the byte entry above). 649 -> 660: same turn-abort duplicate fix (+11 lines: comment block + result check + early return). 667 -> 649: same deletion (-18 lines after the two blocks and their banners). Prior:  662 -> 667: same fix (+5 comment lines, assignment replaced 1:1). Prior: 709 -> 662 C66 two sanctioned cuts
});

/** relay-config-helpers.js — r90 pair-sum partner (separate file, separate pin). */
export const CONFIG_HELPERS = Object.freeze({
  bytes: 4897, // 4,836 → 4,897: [row L333 fs-boundary] non-literal fs sites route through chatroom-fs.js; +1 top-level require line (39B) + 3 call sites widened fs. -> chatroomFs. (+22B)
});

function drift(label, what, pinned, actual, hint) {
  return new Error(
    `[relay-host-geometry] ${label} ${what} drift ${pinned} → ${actual} (Δ${actual - pinned}).\n` +
      `Sanctioned refactor? Re-pin RELAY_HOST in src/tests/unit/helpers/relay-host-geometry.js IN THE SAME PR.\n` +
      `Unexpected drift? Investigate the Δ BEFORE updating.${hint ? `\n${hint}` : ""}`,
  );
}

/**
 * Assert relay.js host geometry (bytes + lines) against the single owner.
 * @param {string} relayPath absolute path to src/chatroom/relay.js
 * @param {string[]} rLines relay.js content split on "\n" (host guards read it this way)
 */
export function assertRelayHostGeometry(relayPath, rLines) {
  const actualBytes = fs.statSync(relayPath).size;
  if (actualBytes !== RELAY_HOST.bytes) {
    throw drift("relay.js", "BYTE", RELAY_HOST.bytes, actualBytes);
  }
  const actualLines = rLines.length - 1;
  if (actualLines !== RELAY_HOST.lines) {
    throw drift("relay.js", "LINE", RELAY_HOST.lines, actualLines);
  }
}

/**
 * relay-pm-run.js (Z2 run-zone part) — the single owner for its exact geometry.
 *
 * WHY THIS EXISTS (2026-11-14 debt beat)
 * --------------------------------------
 * r65 carried TWO private copies of these two facts: G4 pinned part size+lines,
 * G5 re-pinned the SAME file's size again a few lines later. Two owners of one
 * number in one suite means a sanctioned refactor re-pins one and forgets the
 * other -> the guard goes red and stays red. Measured on clean origin/main:
 * #2902 (f8474dec2) paid a chatroom swallow inside this file (+97B) and left
 * BOTH copies stale at 24,153 -> G4 AND G5 red, unnoticed, because r65 is not
 * in the canary set. Same rot class as r61/r62/r65 before it.
 *
 * RE-PIN PROTOCOL: update RELAY_PM_RUN in the SAME PR as the sanctioned refactor
 * and record old->new plus the reason. Never loosen to a range.
 */
export const RELAY_PM_RUN = Object.freeze({
  bytes: 5022, // 14,709 -> 5,023(author miscount, actual 5,022 @ rebase #3602 same-PR off-by-one fix): -9,686B @ batch4 commit 3 (2026-11-17, same queue row 8.0 PR #3602) text-path happy ladder (L92-276, 185L) carved byte-verbatim to relay-pm-zone-steps/resolve-route.js; seam 15L re-forwards abort + rebinds both LET locals; wrapper ctx destructure 15->1 names; 3 dead top-level requires deleted (logger/electron/reportRunHealth). Same-PR re-pin per protocol; r65 G1 sha256 + G6 census + G8 family-scope updated in the same PR. Prior: // 18,324 -> 14,709: -3615B @ batch4 commit 2 (2026-11-17, same queue row 8.0 PR #3602) text-path catch error ladder (L268-339, 72L) carved byte-verbatim to relay-pm-zone-steps/cascade.js; seam 12L re-forwards aborted + rebinds runtimeResult. Prior: 23,394 -> 18,324 -543B @ batch4 commit 1 (2026-11-17, queue row 8.0 pm-run-zone) attachment path (L78-196, 119L) carved byte-verbatim to relay-pm-zone-steps/execute.js; seam 13L rebinds the 2 LET locals. Same-PR re-pin per protocol; r65 G1 sha256 + G2 concat updated in the same PR. Prior: 24,332 -> 23,394 -938B @ 3784c6da5 (2026-11-17 key-truth, "every turn path records served route via single owner") deleted ~24L of inline idx/fp derivation that duplicated record-served-route-safe.js verbatim (11+/25-). That PR did NOT re-pin, leaving r65 G1+G4 RED on main; re-pinned one beat later under this header's RE-PIN PROTOCOL. Verified sanctioned: commit body carries ROOT CAUSE / DELETED / SCORE and c769 pins all 6 host files — single owner recordServedRouteSafe now covers the main path too.
  lines: 97, // 287 -> 98(author miscount, actual 97 @ rebase #3602 same-PR off-by-one fix): -189L = batch4 commit 3 carve (-185L + 15L seam - 14L destructure - 3L dead requires). // 347 -> 287: -60L = batch4 commit 2 carve (-72L + 12L seam). Prior: 453 -> 347 -106L = batch4 commit 1 carve (-119L + 13L seam + 1L). Prior: 467 -> 453 -14L = the same 3784c6da5 cut (11+/25-). Was 467 since the 2026-11-15 +82B trail edit (one line in place, #2902 precedent).
});

/** Assert relay-pm-run.js geometry (bytes + lines) against the single owner. */
export function assertPmRunGeometry(partPath, pLines) {
  const actualBytes = fs.statSync(partPath).size;
  if (actualBytes !== RELAY_PM_RUN.bytes) {
    throw drift("relay-pm-run.js", "BYTE", RELAY_PM_RUN.bytes, actualBytes);
  }
  const actualLines = pLines.length - 1;
  if (actualLines !== RELAY_PM_RUN.lines) {
    throw drift("relay-pm-run.js", "LINE", RELAY_PM_RUN.lines, actualLines);
  }
}

/**
 * relay-pm-routing.js (Z1 topic-routing part) / relay-pm-pipeline.js (Z2 AI-pipeline
 * part) — the single owner for their exact geometry.
 *
 * WHY THIS EXISTS (2026-11-17 debt beat)
 * --------------------------------------
 * #3478 (bf882ebc0) routed 74 non-literal fs sites through src/chatroom/chatroom-fs.js
 * and re-pinned every owner it DECLARED (r86 / r88 / r89 / c663 / c664 / r90 +
 * CONFIG_HELPERS). But the two part-file SIZES it drifted were pinned in THREE
 * private copies it never declared — r60 G5 (routing), r62 G5 (pipeline), and
 * r65 G5 (both, again). One number, three owners: the sweep re-pinned none of
 * them, so 5 guards went red and stayed red on main. Same rot class as r61/r62/r65
 * and relay-pm-run.js before it.
 *
 * Measured, not assumed: each delta is exactly the fs-boundary substitution —
 * one added `require("./chatroom-fs")` line plus `fsMod.` -> `chatroomFs.`
 * call-site swaps inside the file. No logic changed.
 *
 * RE-PIN PROTOCOL: update here, IN THE SAME PR as the sanctioned refactor, and
 * record old->new plus the reason. Never loosen to a range.
 */
export const RELAY_PM_ROUTING = Object.freeze({
  bytes: 7575, // 7,520 -> 7,575 (+55B): #3478 fs-boundary — chatroomFs require + 1 call site fsMod.->chatroomFs.
});

export const RELAY_PM_PIPELINE = Object.freeze({
  // [2026-11-23 00:32 Charles] 15,455 -> 17,897 (+2,442B) / 323 -> 367 (+44L), declared and measured, not guessed:
  // #4392 (local-ai lane) added the emptyTurnVerdict() single owner (~20L) and the empty-answer early return inside
  // _pmAiPipeline (~24L with comments). Both are deliberate: a blank answer used to return {success:true,response:""},
  // the UI drew and SAVED an empty assistant card. Re-pinned here because this file is the single owner of the number --
  // the suite must not carry a second copy.
  // [2026-11-24 David, OPS/empty-turn-verdict-errtext-mismatch] 17,897 -> 17,903 (+6B) / 367L unchanged:
  // `aiResponse = await runLegacyFallback(...)` at the legacy seam. runLegacyFallback is async
  // (legacy-fallback.js:90); without the await aiResponse was a Promise, _sanitizeResponse coerced it
  // to "", and every engine failure lost both the legacy answer and the humanised error.
  // [2026-11-26 David, row relay-pm:total-failure-humanize-reports-success] 17,903 -> 20,471
  // (+2,568B) / 367 -> 415L: §8 logFailure routes through isPmHumanizedError() and §9 adds the
  // degraded envelope branch (success:false + degraded:true, response KEPT). Same-PR re-pin;
  // this file stays the single owner of the number, the suite carries no second copy.
  // [2026-11-29 Charles, :302+G mid-turn delete guard] 20,471 -> 21,537 (+1,066B) / 415 -> 432 (+17L):
  // §7 mid-flight persist now refuses a DELETED request topic (G-FAIL @d1d938c26 t13mw-eadjud:
  // saveTopicHistory mkdirps topics/<id>/, folder resurrected +3.4s post-delete while meta stayed clean;
  // the topic:append-turn tombstone never fires on this direct-write path). Adds _topicAlive guard
  // + skip-log inside the persist try. Same-PR re-pin; single owner, the suite carries no second copy.
  // [2026-11-30 Grace, win-port #978+#979 loose-table reflow] 21,537 -> 22,361 (+824B) / 432 -> 450 (+18L):
  // two attributed reflow blocks inside the Z2 zone (non-streamed §4b + streamed pre-sendStreamDone) each
  // require runtime/sdk/loose-table and call reflowLooseTables(aiResponse); zero deletions. Ported from
  // Windows fork 4f9be14bf (#978) + 9cf730e81 (#979). RED-first test loose-table-reflow pins the behaviour.
  bytes: 22361,
  lines: 450,
});

/** Assert a part file against its single-owner pin (bytes, and lines when pinned). */
export function assertPartGeometry(label, partPath, pin) {
  const actualBytes = fs.statSync(partPath).size;
  if (actualBytes !== pin.bytes) {
    throw drift(label, "BYTE", pin.bytes, actualBytes);
  }
  if (pin.lines !== undefined) {
    const actualLines = fs.readFileSync(partPath, "utf8").split("\n").length - 1;
    if (actualLines !== pin.lines) {
      throw drift(label, "LINE", pin.lines, actualLines);
    }
  }
}
