/**
 * [RE-PIN 2026-12-25 02:25, DavidParker] PIN moved edf688e722 → a24ca29981. Reason: GAP-B (web_upload selector is optional now — the engine auto-discovers the page's <input type=file> across document / open shadow roots / same-origin iframes) + GAP-C (web_drag_drop now carries filePaths in the CDP dragData.files array instead of files: []) edited the webUpload + webDragDrop schemas in tool-defs-browser.js — 7 pack bodies 159962 → 160433 B (+471). No tool added or removed: G3 defs 148 and G4 export keys 138 unchanged. PIN = commit a24ca29981 carrying the final pack bytes (ancestor of HEAD; PR must merge with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-25 01:5x, DavidParker] PIN moved 5ec14c70c5 → edf688e722. Reason: file_dialog gained action='fill' (types an EXPLICIT absolute path into a native OS file panel: ⌘⇧G → ⌘A → path → ⏎ → ⏎) so the tool definition in tool-defs-desktop.js was reworded (it used to say 'cancel only — it never types a path into the panel') and now documents the path param — 7 pack bodies 159577 → 159962 B (+385). No tool added or removed: G3 defs 148 and G4 export keys 138 unchanged. PIN = commit edf688e722 carrying the final pack bytes (ancestor of HEAD; PR must merge with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-24 18:1x, Hugo] PIN moved 8c5e330b0b → 5ec14c70c5. Reason: merged origin/main into the branch and resolved the file_dialog × find_local_file conflicts (both tools kept) so the 7 pack bodies now carry both defs — G3 defs 147 → 148 and G4 export keys 137 → 138 in the merge commit. PIN = merge commit 5ec14c70c5 carrying the final pack bytes (ancestor of HEAD; PR merges with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-24 17:5x, DavidParker] PIN moved 6b0459d95a → ef3ff751c9. Reason: file_dialog tool added (native OS file dialog probe + safe cancel — the orphaned os-dialog-guard engine is now a real tool) so the 7 pack bodies grew 157890 → 158724 B, G3 defs 146 → 147 and G4 export keys 136 → 137 in the same commit. PIN = commit ef3ff751c9 carrying the final pack bytes (ancestor of HEAD; PR must merge with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-24 17:5x, DavidParker] PIN moved 34a5757107 → 8c5e330b0b. Reason: rebase onto main (picked up #5562 reply-card no-undef fix) orphaned the previous PIN commit — G7 red. PIN = the new commit carrying the final pack bytes (ancestor of HEAD; PR must merge with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-24 17:4x, DavidParker] PIN moved 6b0459d95a → 34a5757107. Reason: find_local_file tool added (mdfind-backed local file resolver — closes the "user mentioned a file but the model has no path" gap) so the 7 pack bodies grew in the same commit, G3 defs 146 → 147 and G4 export keys 136 → 137 in the same commit. PIN = commit 34a5757107 carrying the final pack bytes (ancestor of HEAD; PR must merge with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-24 17:0x, DavidParker] PIN moved 7665fa313a → 6b0459d95a. Reason: web_drag_drop tool added (the orphaned drag-drop engine is now a real tool) so the 7 pack bodies grew 156264 → 157890 B, G3 defs 145 → 146 and G4 export keys 135 → 136 in the same commit. PIN = commit 6b0459d95a carrying the final pack bytes (ancestor of HEAD; PR must merge with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-24 16:5x, DavidParker] PIN moved 29b21c539 → 7665fa313a. Reason: web_upload tool added (file-input attach — the orphaned upload engine is now a real tool) so the 7 pack bodies grew 155277 → 156264 B, G3 defs 144 → 145 and G4 export keys 134 → 135 in the same commit. PIN = commit 7665fa313a carrying the final pack bytes (ancestor of HEAD; PR must merge with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-24 13:5x, Charles] PIN moved 0a14e50f2 → 29b21c539. Reason: #5533 was SQUASH-merged (29b21c539), so the PR-head commit 0a14e50f2 is orphaned — not an ancestor of HEAD → G7 red on pristine main. 29b21c539 is the squash commit on main carrying the final pack bytes (last main commit touching the 7 packs, ancestor of HEAD); G2/G5 byte checks already pass against it. Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-24, Hugo] PIN moved 3a3f43c014 → 0a14e50f2. Reason: weather/news +2 tools (get_weather, get_news) added to tool-defs-core — 7 pack bodies grew 153448 → 155277 B, G3 defs 142 → 144, G4 export keys 132 → 134. PIN = the commit carrying the final pack bytes (0a14e50f2, ancestor of HEAD; PR merges with MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-24, DavidParker] PIN moved 0f631fa73d → 3a3f43c014. Reason: web_select tool added (dropdown primitive, Your Browser (OS) lane) so the 7 pack bodies grew 152630 -> 153448 B (+818), G3 defs 141 -> 142 and G4 export keys 131 -> 132 in the same commit. PIN = the commit carrying the final pack bytes (ancestor of HEAD; PR must merge with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-23, DavidParker] PIN moved cf614e6b84 → 0f631fa73d. Reason: #5473 removed 3 confirmed-dead exports (fileSaveSmart, fileFindSmart, migratePlaintextVault); 2 of them were tool defs, so the 7 pack bodies shrank 155140 → 152630 B (-2510), G3 defs 143 → 141 and G4 export keys 133 → 131 in the same commit. PIN = the PR-head commit carrying the final pack bytes (must be merged with a MERGE COMMIT, not squash, so PIN stays a permanent main ancestor for G7). Zero callers of the 3 symbols remain (git grep). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-22, Brian] PIN moved 9eb568324f → cf614e6b84. Reason: credential_lookup DEF was MOVED from tool-defs-documents.js to tool-defs-core.js because the documents pack hit 676L and tripped the r139 G5 anti-regrowth guard (<=650L). No tool was added or removed (G3 defs 143, G4 keys 133 unchanged); the 7 pack bodies were redistributed (documents 54L -> core). PIN = the commit carrying the final pack bytes (verified ancestor of HEAD). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-22, Brian] PIN moved 800839f1a7 → 9eb568324f. Reason: credential_lookup tool added to tool-defs-documents.js (USAP gap #1 — KNOWN ACCESS promised a vault lookup but lookupCredential had 0 callers), so the 7 pack bodies grew 152639 → 155140 B (+2501), G3 defs 142 → 143 and G4 export keys 132 → 133 in the same commit. PIN = the commit carrying the final pack bytes (verified ancestor of HEAD). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-21, DavidParker] PIN moved 4e4247c4a8 → 800839f1a7. Reason: #5339 (research_topic honours the Research Depth setting) edited tool-defs-knowledge.js - one new header require (runtime-config-reader readConfig) and the 7 pack bodies grew 152589 → 152639 B (+50), so G2 was red at the PR head (byte-drift) and G5 was red (readConfig not in the pinned-headers baseline; that baseline is DERIVED from the pinned commit, so a re-pin re-baselines it automatically). PIN moved to the PR-head commit carrying the final pack bytes: verified ancestor of HEAD (git merge-base --is-ancestor) and stays a permanent main ancestor because the PR is merged with a MERGE COMMIT, not a squash. No main commit touched any of the 7 packs between the fork point and this merge (verified). Guard strength unchanged: G1..G8 all present, exactly once.
 * [RE-PIN 2026-12-19 20:30, Brian] PIN moved a1d964b4dc → 4e4247c4a8 after rebase onto main (pro-strip dead-code deletion shrank the 7 packs 152874 → 152589 B).
 * [RE-PIN 2026-12-19 late, Hugo] PIN moved 83addd39e4 → a1d964b4dc. Reason: #5234 edited tool-defs-platform.js (check_systems honest focus: description + NOT MONITORED path) so the 7 pack bodies grew 152339 → 152874 bytes (+535); no main ancestor carries the new bytes yet, so the pin is anchored to the PR-head merge commit (first commit where the packs are byte-identical to live). Previous move:
 * [RE-PIN 2026-12-19] PIN moved 651c593990c5 → 83addd39e4. Reason: 651c5939 was no longer an ancestor of main (history rewritten) so G7 was red on pristine main. Re-pinned to the last main commit touching any of the 7 packs (verified ancestor of main + HEAD, packs byte-identical to live).
 * [RE-PIN 2026-12-01 07:5x, Charles] PIN moved 98a30a661acb → 651c593990c5. Reason: #4841 (gapclose-g3 file-edit undo —
 * save_file snapshot history + undo_file tool) added one tool definition, so the 7 pack bodies grew
 * 149871 → 152339 bytes (G3 tool defs 138 → 139, G4 export keys 131 → 132 in the same commit). No main
 * ancestor carried the new bytes before that merge, so the pin is anchored to the merge commit — the
 * first main commit where the packs are byte-identical to live. Guard strength unchanged.
 * R21 — tool-defs.js family pack split lineage guard (AME Cycle 15, 2026-10-18)
 * 契約: tool-defs.js 係 7 個 family packs 嘅 aggregator；每個 pack body 係
 *       pin commit 指定 pack 檔案嘅 byte-verbatim 切割。
 * 防回歸: 任何人改 pack 內容但唔更新血統、或加第 8 個 def 落錯 pack、
 *         或 aggregator 漏 require 一個 pack，即刻紅燈。
 * Fixture-free（56c7bf65 標準）: 血統來源係 git history pinned SHA，
 *       唔依赖 gitignored .bak。
 *
 * ────────────────────────────────────────────────────────────────────────────
 * [RE-PIN 2026-11-30 21:00, Charles] PIN moved 01ff7d96dba2a0e065cc2b14d2de74aca223c6a4 → 98a30a661acb211afe77b510d35e0fe61b1fcde1.
 * #4821 (web_screenshot saves where asked) edited src/runtime/sdk/tool-defs-browser.js
 * (15240 → 15266 bytes) and merged at 19:55 without re-pinning r21, so G2 went red
 * on pristine main @98a30a661 (byte-drift 149845 != 149871) — measured independently
 * by David (winp-58 row) and reproduced on a fresh file:// clone. Re-pinned to the
 * merge commit itself, which is a main ancestor forever after and is the LAST
 * commit touching any of the 7 pack files (`git log -1 -- <7 packs>` = 98a30a661),
 * and whose packs are byte-identical to live. Law: re-pin only to commits already
 * in main, and only to the last pack-touching commit.
 *
 * [G3 AMENDMENT 2026-12-01, Eric] #4841 (file-edit undo) adds ONE tool — undo_file —
 * so G3 moves 138 → 139 defs and G4 moves 131 → 132 export keys (updated in the same
 * commit, each site NAMED). r221 moves 17 → 19 boundary sites: write 3 → 2 (the three
 * saveFile writes consolidated into _writeFileWithHistory) + existsSync/readFileSync
 * (_snapshotForUndo) + rm (undoFile null-snapshot removal). G2 is RED on this branch
 * BY DECLARATION: the live core pack carries the undo machinery, so NO main ancestor
 * can be byte-identical to live (last pack-touching main commit = PIN 98a30a661 itself;
 * 149871 pinned vs 152339 live). Per the #4821 → #4826 sequence: merge first, then
 * re-anchor the PIN to the merge commit in one follow-up — the only allowed brief red
 * window. No assertion widened, no guard deleted, no count switched to a >=.
 *
 * [RE-PIN 2026-11-29 14:20, Charles] PIN moved 957c0bbec1b51e7db9ccd63ccf3e691e0f5af127 → 01ff7d96dba2a0e065cc2b14d2de74aca223c6a4.
 * #4781 (BU-gap U2) added web_agent_downloads to the browser pack, so the
 * lineage pin had to advance. It was first re-pinned to branch commit
 * 7d60e345, which a squash-merge never puts in main's history — G7 correctly
 * went red on main the moment #4781 merged. Re-pinned to the merge commit
 * 01ff7d96d itself, which IS a main ancestor forever after and carries the
 * exact shipped pack bytes. Law: re-pin only to commits already in main.
 * Six pack-touching commits landed after af2717999 (#4020, #4022, #4097, #4356,
 * #4566, a11y/parse fixes) so G2 was red on main independently of the
 * approval-scope work. Destination verified: `git log -1 -- <the 7 pack files>`
 * = 957c0bbec, and every pack is byte-identical between that commit and live.
 * Kept as its own line so r21-repin-law-guard can check header ↔ code agreement.
 *
 * [RE-PIN 2026-11-20, nightly 07:31 red] PIN moved 38e4db0486 → af271799967.
 * BOTH r21 guards fired on main and both were the guard working as intended:
 *
 *  G7: the #3815 union-merge surgery replaced main's pre-2026-11-19 history
 *      with a rebuilt one; 38e4db0486 (W47, 2026-10-18) is still a real object
 *      but is no longer an ancestor of HEAD (verified: ancestor at 439f8f021,
 *      NOT ancestor from fa019c995 onward; no commit in origin/main history
 *      carries the pinned monolith blob fe053f780 — the entire pre-split
 *      lineage was rebuilt away, so there is no twin to re-point at).
 *      The same surgery red-parked r85, re-pinned same-day in 984095a5b.
 *
 *  G2: #4097 (378f16b12, debt single-owner from this very queue) added three
 *      hoisted helpers + three rewritten planner call sites + nine rewritten
 *      mcp call sites INSIDE the compared platform zone without a declaration.
 *
 * Re-pin verdict: the split shape changed legitimately, nothing was lost. The
 * new pin af2717999670 (= 378f16b12^, last commit before #4097, verified
 * ancestor of HEAD) predates ONLY #4097 — so every historical amendment that
 * existed to bridge 38e4db0486→HEAD (in-zone upgrades, C590 pdf, post-zone
 * tools, comment inserts, delegate collapse, #3171 readfile, #3318 once-log,
 * boundary-fs, #4020 structural) is DELETED: the new pinned side carries those
 * bytes verbatim and the byte comparison now COVERS them directly. That is a
 * strict narrowing of the guard — 12 declaration mechanisms became 1 — with
 * before/after numbers stated here per the re-pin law (r85, 984095a5b): a
 * re-pin must move the number, never remove a neighbouring check. G1..G8 all
 * survive the re-pin; G8's anti-smoothing attacks were re-derived for the
 * #4097 declaration.
 * ────────────────────────────────────────────────────────────────────────────
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const SDK = path.join(REPO, "runtime/sdk");
const PIN = "a24ca29981cc437afc77b4357482b2c4fad0bac7"; // [RE-PIN 2026-12-24, DavidParker] PIN moved 29b21c539d -> 7665fa313a. Reason: web_upload tool added (file-input attach — the orphaned upload engine is now a real tool) so the 7 pack bodies grew 155277 -> 156264 B, G3 defs 144 -> 145 and G4 export keys 134 -> 135 in the same commit. PIN = the commit carrying the final pack bytes (ancestor of HEAD; PR must merge with a MERGE COMMIT so PIN stays a permanent main ancestor for G7). Guard strength unchanged: G1..G8 all present, exactly once. // [RE-PIN 2026-12-24, Charles] #5533 squash-merged → PR-head 0a14e50f2 orphaned (G7 red); pin now the main squash commit carrying the final pack bytes (ancestor of HEAD). // [RE-PIN 2026-12-24, Hugo] weather/news +2 tools (get_weather, get_news): packs 153448 -> 155277 B, G3 defs 142 -> 144, G4 export keys 132 -> 134. // [RE-PIN 2026-12-21, DavidParker] #5339 (research_topic honours Research Depth setting) edited tool-defs-knowledge.js: +1 header require (runtime-config-reader readConfig) and the 7 pack bodies grew 152589 -> 152639 B (+50), so G2 was red on the PR head (byte-drift) and G5 was red (readConfig not in the pinned headers baseline). PIN moved 4e4247c4a8 -> 800839f1a7: the PR-head commit carrying the final pack bytes — ancestor of HEAD (verified via merge-base --is-ancestor) and stays a permanent main ancestor because this PR is merged with a MERGE COMMIT (not squash). G5 baseline is derived from the pinned commit headers, so re-pinning re-baselines it automatically and guard strength is unchanged. No main commit touched any of the 7 packs between the fork point and the merge (verified). // [RE-PIN 2026-12-19 20:30, Brian] pro-strip dead-code deletion (tool-defs-perception.js unreachable callees removed) -> packs 152874 -> 152589 B; pin = the rebased commit carrying the final pack bytes. [RE-PIN 2026-12-19 late, Hugo] #5234 edited tool-defs-platform.js (check_systems honest focus: description + NOT MONITORED path) so G2 was red on the PR — live 152874 vs pinned 152339 (+535 bytes). Re-pinned to the PR-head merge commit (ancestor of HEAD, packs byte-identical to live; the old pin 83addd39e4 predates the edit). // [RE-PIN 2026-12-19] the old pin 651c5939 was no longer an ancestor of main (history rewritten), so G7 was red on pristine main. Re-pinned to the last main commit touching any of the 7 packs (verified ancestor of main + HEAD, packs byte-identical to live). // [RE-PIN 2026-11-30 21:00, Charles] #4821 edited tool-defs-browser.js (15240→15266B) post-pin and merged, so G2 was red on pristine main @98a30a661. Re-pinned to the merge commit — a permanent main ancestor, the last commit touching any of the 7 packs (`git log -1 -- <7 packs>`), packs byte-identical to live.

const PACKS = ["core", "perception", "browser", "desktop", "documents", "knowledge", "platform"];

/**
 * [PR #4097 AMENDMENT 2026-11-20] Declared single-owner consolidation, platform
 * pack. #4097 (378f16b12, "debt(single-owner): tool-defs-platform.js — 5 pasted
 * mechanisms -> 1 owner each") landed from this debt queue and rewrote the
 * compared zone while the pin still pointed at pre-split history — the G2 half
 * of the same nightly red the re-pin above fixes.
 *
 * What it did, mechanically (bodies/returns byte-identical, call sites pass
 * identical inputs):
 *   1. hoisted a shared TaskPlanner envelope `_withPlanner` and a lazy
 *      memoised formatter `_formatPlan` above `const planProject`, and rewrote
 *      the three planner tools' executes to route through them;
 *   2. removed a shadowed `const os = require("os")` INSIDE checkSystems
 *      (the module-level owner already exists in the pack header);
 *   3. hoisted `_mcpServers`/`_mcpServerStatus`/`_serverKey` above
 *      `const _mcpList` and replaced 10 sites in the four mcpSetup owner
 *      helpers (4 probe + 3 status + 2 key call + 1 key map-reference).
 *
 * This reversal restores the pinned shape on a STRING COPY used only for the
 * comparison; the shipped pack keeps the owner calls. Populations are pinned
 * BOTH ways so this can never rot into a smoothing blanket: the hoisted helper
 * populations are pinned by name (a 4th helper throws), every rewritten call
 * site must be found exactly its declared number of times, and the os require
 * line is restored only because the pin provably carries it. Do NOT widen
 * these numbers.
 */
const PLANNER_HELPERS_OPEN = "// Single owner: shared TaskPlanner envelope";
const PLANNER_HELPERS_CLOSE = "const planProject = {";
const PLANNER_HELPER_NAMES = ["_formatPlan", "_taskPlannerMod", "_withPlanner"]; // sorted
const MCP_OWNERS_OPEN = "// Single owner: mgr capability probes";
const MCP_OWNERS_CLOSE = "const _mcpList = (mgr, catalog) => {";
const MCP_OWNER_NAMES = ["_mcpServerStatus", "_mcpServers", "_serverKey"]; // sorted

/** Cut one declared hoisted-helper region (comment banner included), pinning
 *  the helper population by name: the region runs from the banner line to the
 *  close anchor, and every `const|let NAME =` inside must be declared. */
function cutHoistedHelpers(recon, openAnchor, closeAnchor, declaredNames, label) {
  const a = recon.indexOf(openAnchor);
  if (a < 0) throw new Error(`declared #4097 ${label}: opening anchor not found (renamed or moved?)`);
  const b = recon.indexOf(closeAnchor, a + openAnchor.length);
  if (b < 0) throw new Error(`declared #4097 ${label}: closing anchor not found (renamed or moved?)`);
  const removed = recon.slice(a, b);
  const found = [...removed.matchAll(/^(?:const|let) (\w+) =/gm)].map((m) => m[1]).sort();
  if (found.length !== declaredNames.length || found.some((n, i) => n !== declaredNames[i])) {
    throw new Error(
      `declared #4097 ${label}: hoisted helper population [${found.join(", ")}] != declared [${declaredNames.join(", ")}] - a new helper was added inside the compared zone`,
    );
  }
  return recon.slice(0, a) + recon.slice(b);
}

/** Replace exact-count anchors; a missing or duplicated anchor throws instead
 *  of silently no-op/over-applying. */
function applyMovedHelpers(recon, rules) {
  for (const r of rules) {
    const n = recon.split(r.from).length - 1;
    if (n !== r.n) {
      throw new Error(
        `declared #4097 ${r.label}: expected exactly ${r.n} call site(s), found ${n} - a call site changed inside the compared zone`,
      );
    }
    recon = recon.split(r.from).join(r.to);
  }
  return recon;
}

function expandPlannerSingleOwners(recon) {
  recon = cutHoistedHelpers(
    recon,
    PLANNER_HELPERS_OPEN,
    PLANNER_HELPERS_CLOSE,
    PLANNER_HELPER_NAMES,
    "planner helpers",
  );
  return applyMovedHelpers(recon, [
    {
      n: 1,
      label: "planProject envelope",
      from:
        '  execute: async ({ goal, constraints = "" }) =>\n' +
        "    _withPlanner(S._planProject && (async () => {\n" +
        "      const plan = await S._planProject(goal, constraints);\n" +
        "      return plan.error ? `[TaskPlanner error: ${plan.error}]` : _formatPlan(plan);\n" +
        "    })),",
      to:
        '  execute: async ({ goal, constraints = "" }) => {\n' +
        "    if (S._planProject) {\n" +
        "      try {\n" +
        "        const plan = await S._planProject(goal, constraints);\n" +
        "        if (plan.error) return `[TaskPlanner error: ${plan.error}]`;\n" +
        "        // Import formatPlan lazily\n" +
        '        const { formatPlan } = require("./specialists/task-planner");\n' +
        "        return formatPlan(plan);\n" +
        "      } catch (e) {\n" +
        "        return `[TaskPlanner error: ${e.message}]`;\n" +
        "      }\n" +
        "    }\n" +
        '    return "[TaskPlanner not initialized]";\n' +
        "  },",
    },
    {
      n: 1,
      label: "trackProgress envelope",
      from:
        "  execute: async ({ note, waveId, waveStatus, projectId } = {}) =>\n" +
        "    _withPlanner(S._trackProgress && (async () => {\n" +
        "      const result = S._trackProgress(projectId, note, waveId, waveStatus);\n" +
        '      if (!result.updated) return `[TaskPlanner: ${result.error || "Update failed"}]`;\n' +
        "      return `✅ Progress logged.\\n\\n${_formatPlan(result.plan)}`;\n" +
        "    })),",
      to:
        "  execute: async ({ note, waveId, waveStatus, projectId } = {}) => {\n" +
        "    if (S._trackProgress) {\n" +
        "      try {\n" +
        "        const result = S._trackProgress(projectId, note, waveId, waveStatus);\n" +
        '        if (!result.updated) return `[TaskPlanner: ${result.error || "Update failed"}]`;\n' +
        '        const { formatPlan } = require("./specialists/task-planner");\n' +
        "        return `✅ Progress logged.\\n\\n${formatPlan(result.plan)}`;\n" +
        "      } catch (e) {\n" +
        "        return `[TaskPlanner error: ${e.message}]`;\n" +
        "      }\n" +
        "    }\n" +
        '    return "[TaskPlanner not initialized]";\n' +
        "  },",
    },
    {
      n: 1,
      label: "getActivePlan envelope",
      from:
        "  execute: async () =>\n" +
        "    _withPlanner(S._getActivePlan && (async () => _formatPlan(S._getActivePlan()))),",
      to:
        "  execute: async () => {\n" +
        "    if (S._getActivePlan) {\n" +
        "      try {\n" +
        "        const plan = S._getActivePlan();\n" +
        '        const { formatPlan } = require("./specialists/task-planner");\n' +
        "        return formatPlan(plan);\n" +
        "      } catch (e) {\n" +
        "        return `[TaskPlanner error: ${e.message}]`;\n" +
        "      }\n" +
        "    }\n" +
        '    return "[TaskPlanner not initialized]";\n' +
        "  },",
    },
    {
      n: 1,
      label: "checkSystems os require",
      from: '      const { execSync } = require("child_process");\n' + "      const metrics = {};",
      to:
        '      const { execSync } = require("child_process");\n' +
        '      const os = require("os");\n' +
        "      const metrics = {};",
    },
  ]);
}

function expandMcpSingleOwners(recon) {
  recon = cutHoistedHelpers(recon, MCP_OWNERS_OPEN, MCP_OWNERS_CLOSE, MCP_OWNER_NAMES, "mcp owners");
  return applyMovedHelpers(recon, [
    // The _mcpStatus find site MUST be restored before the generic probe rule:
    // its pinned shape wraps the ternary AROUND .find(...). A plain-text
    // substitution there would hoist the `: []` in front of .find and change
    // precedence — this specific rule is what keeps the reversal honest.
    {
      n: 1,
      label: "_mcpStatus inst find",
      from: 'const inst = _mcpServers(mgr).find((s) => (s.id || s.name || "") === args.app_id);',
      to: 'const inst = mgr.getAllServers ? mgr.getAllServers().find((s) => (s.id || s.name || "") === args.app_id) : null;',
    },
    { n: 3, label: "_mcpServers probes", from: "_mcpServers(mgr)", to: "mgr.getAllServers ? mgr.getAllServers() : []" },
    {
      n: 1,
      label: "_mcpServerStatus args.app_id",
      from: "_mcpServerStatus(mgr, args.app_id)",
      to: "mgr.getServerStatus ? mgr.getServerStatus(args.app_id) : null",
    },
    {
      n: 2,
      label: "_mcpServerStatus app.id",
      from: "_mcpServerStatus(mgr, app.id)",
      to: "mgr.getServerStatus ? mgr.getServerStatus(app.id) : null",
    },
    { n: 2, label: "_serverKey calls", from: "_serverKey(s)", to: '(s.id || s.name || "").toLowerCase()' },
    {
      n: 1,
      label: "_serverKey map reference",
      from: "new Set(installed.map(_serverKey))",
      to: 'new Set(installed.map((s) => (s.id || s.name || "").toLowerCase()))',
    },
  ]);
}

/** Single owner for the whole #4097 reversal (recon side only). */
function expandPlatformSingleOwners(recon) {
  recon = expandPlannerSingleOwners(recon);
  recon = expandMcpSingleOwners(recon);
  return recon;
}

/** Extract the verbatim zone body from a pack file (banner → before export block). */
function packBody(packFile) {
  const src = fs.readFileSync(packFile, "utf8");
  const start = src.indexOf("// ──");
  const end = src.lastIndexOf("\nmodule.exports = {");
  if (start < 0 || end < 0 || end <= start) throw new Error("pack body markers not found in " + packFile);
  let body = src.slice(start, end);
  // [C76 AMENDMENT 2026-10-20] perception pack carries a DECLARED post-zone tool def
  // (getSystemOverview, PC Automation Fusion P1) — present on BOTH sides of the
  // re-pin, so it is stripped from both to keep the compared zone paired.
  const c76 = body.indexOf("// [C76 P1 FUSION 2026-10-20]");
  if (c76 >= 0) body = body.slice(0, c76).replace(/\n$/, "");
  return body;
}

/** Same cut as packBody(), applied to the pinned side (string copy only). */
function pinnedPackBody(packName) {
  const src = execSync(`git -C "${REPO}" show ${PIN}:src/runtime/sdk/tool-defs-${packName}.js`, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const start = src.indexOf("// ──");
  const end = src.lastIndexOf("\nmodule.exports = {");
  if (start < 0 || end < 0 || end <= start) throw new Error(`pinned pack body markers not found for ${packName}`);
  let body = src.slice(start, end);
  const c76 = body.indexOf("// [C76 P1 FUSION 2026-10-20]");
  if (c76 >= 0) body = body.slice(0, c76).replace(/\n$/, "");
  return body;
}

describe("R21 tool-defs pack split lineage", () => {
  test("G1: all 7 pack files exist and aggregator requires every one", () => {
    for (const p of PACKS) {
      const f = path.join(SDK, `tool-defs-${p}.js`);
      expect(fs.existsSync(f)).toBe(true);
    }
    const agg = fs.readFileSync(path.join(SDK, "tool-defs.js"), "utf8");
    for (const p of PACKS) {
      expect(agg).toContain(`require("./tool-defs-${p}")`);
    }
  });

  test("G2: concatenation of pack bodies is byte-equal to the pinned zone (lineage)", () => {
    const recon = PACKS.map((p) => packBody(path.join(SDK, `tool-defs-${p}.js`))).join("\n");
    const orig = PACKS.map((p) => pinnedPackBody(p)).join("\n");

    // [REPAIR 2026-11-24 Hugo] The pin moved forward to 957c0bbec (#4566 — the
    // last commit touching any pack file, and its pack bytes are IDENTICAL to
    // live), so the pin now POST-DATES #4097. The old one-sided reversal
    // (rebuild the pre-#4097 shape on the live side only) would therefore have
    // normalised BOTH sides into the same shape and, worse, would have hidden a
    // real edit inside a hoisted helper block. It is gone: the comparison is now
    // raw byte-equality against the pin, which is the strongest form of G2. The
    // #4097 single-owner populations are still guarded, by name and by exact
    // call-site count, in G2b below — so a 4th helper or one missing/extra call
    // site still fails instead of being smoothed over.
    expect(Buffer.byteLength(recon)).toBe(Buffer.byteLength(orig));
    expect(recon).toBe(orig);
  });

  test("G2b: the declared #4097 single-owner populations are unchanged (name + exact call-site counts)", () => {
    const recon = PACKS.map((p) => packBody(path.join(SDK, `tool-defs-${p}.js`))).join("\n");
    // Throws on: a hoisted helper renamed/added/removed (populations pinned BY
    // NAME), an opening/closing anchor moved, or any rewritten call site whose
    // count differs from the declared one. Returns a string on success.
    const reverted = expandPlatformSingleOwners(recon);
    expect(typeof reverted).toBe("string");
    expect(reverted.length).toBeGreaterThan(0);
  });

  test("G3: real require of aggregator exposes all defs, each with description+schema+execute", () => {
    const defs = require(path.join(SDK, "tool-defs.js"));
    const keys = Object.keys(defs);
    // Census 140 as of the 2026-12-13 amendment (+browser_site_consent, #5123 — additive; the per-site
    // consent loop needs a dispatchable tool). Predecessors: 139 (2026-12-01 G3 amendment, +undo_file #4841),
    // 138 (2026-11-29 BU-gap U2, +web_agent_downloads), 137 (2026-11-19).
    // [re-anchor 2026-12-18] 141: +web_agent_extract (defined in the governance pack —
    // pack bytes frozen, so G2 byte-equality and G4 pack export count (132) are unchanged).
    // [re-anchor 2026-12-19] 142: +web_agent_batch (cell-loop Phase 2)
    expect(keys.length).toBe(148); // [re-anchor 2026-12-24] +web_upload (145), +web_drag_drop (146), +file_dialog (147), +find_local_file (148)
    for (const k of keys) {
      expect(typeof defs[k].description).toBe("string");
      expect(defs[k].inputSchema).toBeTruthy();
      expect(typeof defs[k].execute).toBe("function");
    }
  });

  test("G4: zero duplicate export keys across packs (no shadow-spread)", () => {
    const seen = new Set();
    let total = 0;
    for (const p of PACKS) {
      const src = fs.readFileSync(path.join(SDK, `tool-defs-${p}.js`), "utf8");
      const tail = src.slice(src.lastIndexOf("\nmodule.exports = {"));
      for (const m of tail.matchAll(/^ {2}([A-Za-z_$][\w$]*)(?::\s*([A-Za-z_$][\w$]*))?,?\s*$/gm)) {
        const key = m[1];
        expect(seen.has(key)).toBe(false); // duplicate = shadowed by spread order
        seen.add(key);
        total++;
      }
    }
    // 132 export keys as of the 2026-12-01 G3 amendment (+undo_file export in the core
    // pack, #4841 — additive). Predecessors: 131 (2026-11-29 BU-gap U2), 130 (2026-11-19).
    expect(total).toBe(138); // [re-anchor 2026-12-24] +web_upload (135), +web_drag_drop (136), +file_dialog (137), +find_local_file (138) export keys
  });

  test("G5: pack synthetic headers only require from the original 8 header deps (no new imports)", () => {
    const allowed = new Set([
      "ai",
      "path",
      "fs",
      "os",
      "../logger",
      "../paths",
      "./multilingual-tokenizer.js",
      "./tool-state",
    ]);
    // [RE-PIN 2026-11-20] the static per-pack declaration list (DECLARED_HEADER_DEPS)
    // is DELETED with the re-pin: the allowlist baseline is now DERIVED from the
    // pinned commit's own headers, so a future re-pin re-baselines it
    // automatically and an import that appears AFTER the pin still fails here
    // exactly as before — no hand-maintained list left to rot.
    const pinnedAllowed = new Set(allowed);
    for (const p of PACKS) {
      const src = execSync(`git -C "${REPO}" show ${PIN}:src/runtime/sdk/tool-defs-${p}.js`, {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      const header = src.slice(0, src.indexOf("// ──"));
      for (const m of header.matchAll(/require\((["'])([^"']+)\1\)/g)) pinnedAllowed.add(m[2]);
    }
    for (const p of PACKS) {
      const src = fs.readFileSync(path.join(SDK, `tool-defs-${p}.js`), "utf8");
      const header = src.slice(0, src.indexOf("// ──"));
      for (const m of header.matchAll(/require\((["'])([^"']+)\1\)/g)) {
        const dep = m[2];
        if (!pinnedAllowed.has(dep)) {
          throw new Error(
            `G5: ${p} pack header requires "${dep}" which no pinned pack header carries — declare it with the commit that added it, or drop the import`,
          );
        }
      }
    }
  });

  test("G6: tools.js facade still consumes the aggregator (D require intact)", () => {
    // [AME u211 split] the facade got slimmed to 54 lines: it now re-exports the
    // tier/agent tables and lets ./tools/*.js do the aggregator require. The
    // contract this pins — the tool-defs aggregator is CONSUMED, never orphaned —
    // is unchanged, so assert it at the level that owns the require (plus the
    // facade edge that keeps the chain reachable).
    const facade = fs.readFileSync(path.join(SDK, "tools.js"), "utf8");
    expect(facade).toContain('require("./tools/tool-tables-tier")');
    expect(facade).toContain('require("./tools/tool-composition")');
    const consumers = ["tool-tables-tier.js", "tool-tables-agents.js", "tool-groups.js", "tool-composition.js"];
    const wiring = consumers.map((f) => fs.readFileSync(path.join(SDK, "tools", f), "utf8"));
    expect(wiring.every((s) => s.includes('require("../tool-defs")'))).toBe(true);
  });

  test("G7: pinned commit is a real ancestor of HEAD (history not rewritten)", () => {
    // If someone rebases away the pinned commit, lineage checks above would be
    // comparing against a ghost — this guard makes that visible.
    // [RE-PIN 2026-11-20] this is the guard that caught the #3815 history
    // surgery; the pin now points into the rebuilt history (af2717999670,
    // verified ancestor of HEAD at re-pin time). It must stay red-loud if the
    // history is ever rebuilt again.
    const out = execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD && echo ANCESTOR`, {
      encoding: "utf8",
    });
    expect(out.trim()).toBe("ANCESTOR");
  });

  test("G8: the #4097 declared move is population-pinned, not a smoothing filter (anti-neuter)", () => {
    // The strip/expand pair above exists to let a declared MOVE through while
    // still red-ing on real drift. Prove that shape by attacking it: each guard
    // must THROW. (Re-derived 2026-11-20 for the #4097 declaration — the old
    // #4020 attacks were deleted with their mechanism by the re-pin.)
    const decl = (names) => names.map((n) => `const ${n} = () => 1;\n`).join("");

    // 1) an EXACT-match helper set is cut cleanly (the declared case)
    const plannerOk =
      PLANNER_HELPERS_OPEN +
      " line1\n" +
      decl(["_withPlanner", "_formatPlan"]) +
      "let _taskPlannerMod = null;\n" +
      PLANNER_HELPERS_CLOSE;
    expect(
      cutHoistedHelpers(
        plannerOk,
        PLANNER_HELPERS_OPEN,
        PLANNER_HELPERS_CLOSE,
        PLANNER_HELPER_NAMES,
        "planner helpers",
      ),
    ).toBe(PLANNER_HELPERS_CLOSE);

    // 2) a 4th planner helper must NOT be smoothed away with the declared three
    const plannerFour =
      PLANNER_HELPERS_OPEN +
      " line1\n" +
      decl(["_withPlanner", "_formatPlan", "_plannerFourth"]) +
      "let _taskPlannerMod = null;\n" +
      PLANNER_HELPERS_CLOSE;
    expect(() =>
      cutHoistedHelpers(
        plannerFour,
        PLANNER_HELPERS_OPEN,
        PLANNER_HELPERS_CLOSE,
        PLANNER_HELPER_NAMES,
        "planner helpers",
      ),
    ).toThrow(/planner helpers: hoisted helper population/);

    // 3) a 4th mcp owner must fail the same way
    const mcpOk = MCP_OWNERS_OPEN + " line1\n" + decl(MCP_OWNER_NAMES) + MCP_OWNERS_CLOSE;
    expect(cutHoistedHelpers(mcpOk, MCP_OWNERS_OPEN, MCP_OWNERS_CLOSE, MCP_OWNER_NAMES, "mcp owners")).toBe(
      MCP_OWNERS_CLOSE,
    );
    const mcpFour = MCP_OWNERS_OPEN + " line1\n" + decl([...MCP_OWNER_NAMES, "_mcpFourth"]) + MCP_OWNERS_CLOSE;
    expect(() => cutHoistedHelpers(mcpFour, MCP_OWNERS_OPEN, MCP_OWNERS_CLOSE, MCP_OWNER_NAMES, "mcp owners")).toThrow(
      /mcp owners: hoisted helper population/,
    );

    // 4) a VANISHED call site must throw rather than silently no-op
    expect(() =>
      applyMovedHelpers("const files = somethingElse();", [
        { n: 1, label: "_mcpServers probes", from: "_mcpServers(mgr)", to: "x" },
      ]),
    ).toThrow(/_mcpServers probes: expected exactly 1 call site\(s\), found 0/);

    // 5) a DUPLICATED call site must throw rather than over-apply
    const twice = "const a = _mcpServers(mgr);\nconst b = _mcpServers(mgr);\n";
    expect(() =>
      applyMovedHelpers(twice, [{ n: 1, label: "_mcpServers probes", from: "_mcpServers(mgr)", to: "x" }]),
    ).toThrow(/expected exactly 1 call site\(s\), found 2/);

    // 6) the planner envelope anchor is exact-once — a partial rewrite throws
    expect(() =>
      applyMovedHelpers("  execute: async ({ goal }) => _withPlannerOnly(),", [
        { n: 1, label: "planProject envelope", from: "_withPlanner(S._planProject && (async () => {", to: "restored" },
      ]),
    ).toThrow(/planProject envelope: expected exactly 1 call site\(s\), found 0/);
  });
});
