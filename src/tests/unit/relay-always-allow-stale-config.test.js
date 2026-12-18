'use strict';
/**
 * relay-always-allow-stale-config.test.js
 *
 * WHY (live experiment, 2026-11-23 14:31-14:32, David :9260):
 *   Clicked "⭐ Always Allow" on a read_file modal. The persisted config then
 *   contained approvedTools=["read_file"] (config.json mtime 14:31). The VERY
 *   NEXT read_file call (14:32, different path) prompted again.
 *
 *   Cause: save-approved-tool (src/ipc/email-handlers.js) writes the config to
 *   DISK, but the relay gate's _loadConfigForApproval() returns this.config —
 *   an in-memory snapshot that this IPC handler never updates. The trust check
 *   therefore read a stale list, and "Always Allow" only took effect after a
 *   restart. The success toast ("won't ask again") was false until then.
 *
 * CONTRACT PINNED HERE (order of authority, not geometry):
 *   1. the relay gate reads approvedTools from the SAME persisted config file
 *      the save path writes (dataDir/config.json), not only from the snapshot;
 *   2. the fresh disk list wins over cfg.approvedTools for the trust decision;
 *   3. the fallback is still the snapshot, so a missing/locked file degrades to
 *      the old behaviour instead of throwing (no new crash path).
 *
 * Fails before the fix: `_freshApprovedTools` does not exist in the source.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PART = path.resolve(__dirname, '../../chatroom/relay-init-wiring.js');
const src = fs.readFileSync(PART, 'utf8');

test('relay gate reads approvedTools from the persisted config file', () => {
  assert.match(
    src,
    /const _freshApprovedTools = \(\) => \{/,
    'gate must own a fresh-disk read of approvedTools',
  );
  assert.match(
    src,
    /JSON\.parse\(chatroomFs\.readFileSync\(cfgPath, "utf8"\)\)/,
    'fresh read must parse the resolved dataDir config file',
  );
  assert.match(
    src,
    /Array\.isArray\(onDisk\.approvedTools\)/,
    'fresh read must only accept an array approvedTools',
  );
});

test('fresh disk list wins over the stale in-memory snapshot', () => {
  assert.match(
    src,
    /const _persisted = _freshApprovedTools\(\);/,
    'decision must consult the fresh disk list',
  );
  assert.match(
    src,
    /const _approved = Array\.isArray\(_persisted\) \? _persisted : cfg\.approvedTools \|\| \[\];/,
    'fresh list must override the snapshot, with the snapshot as fallback',
  );
  // [REPAIR 2026-11-24] This pin broke on main the moment PR #4551/#4553 turned
  // the decision into a multi-line condition (bare entry OR scoped key). It was
  // already RED on pristine origin/main @3df87298a — see the PR body. The intent
  // is unchanged (the decision must read the RESOLVED _approved list and consult
  // the scoped key), so the pin now matches the shipped shape instead of the
  // one-line shape that no longer exists.
  // [REPAIR 2026-11-24 Hugo] #4565 (08137c3db) turned this decision into a
  // THREE-line form that is STRICTLY SAFER than the two-line shape this pin
  // used to match: a bare entry no longer grants a scope-required tool, because
  // _bareStillValid is gated on !_isScopeRequiredTool(toolName). The CONTRACT
  // is unchanged — the decision must read the RESOLVED _approved list and
  // consult the scoped key — so the pin now asserts the shipped shape AND the
  // new safety gate, instead of a two-line shape that no longer exists.
  assert.match(
    src,
    /const _bareStillValid = !_isScopeRequiredTool\(toolName\) && _approved\.includes\(toolName\);/,
    'a bare entry may only grant a tool that has no argument scope',
  );
  assert.match(
    src,
    /if \(_bareStillValid \|\| _approved\.includes\(_trustScopeKey\(toolName, args\)\)\) return true;/,
    'trust decision must use the resolved list (bare entry OR scoped key)',
  );
  // ...and the scoped key must still be the READER's scope key, not a hand copy
  assert.match(
    src,
    /_trustScopeKey\(toolName, args\)/,
    'the gate must consult the resolved scope key for this exact call',
  );
  // the old stale-only check must be gone
  assert.doesNotMatch(
    src,
    /if \(\(cfg\.approvedTools \|\| \[\]\)\.includes\(toolName\)\) return true;/,
    'the stale-only check must not survive the fix',
  );
});

test('fresh read degrades to the snapshot instead of throwing', () => {
  // every failure branch funnels through the shared non-fatal owner
  const block = src.slice(
    src.indexOf('const _freshApprovedTools = () => {'),
    src.indexOf('this._approvalCallback = async'),
  );
  assert.ok(block.length > 0, 'fresh-read block must exist');
  assert.match(block, /catch \(_\) \{/, 'fresh read must be guarded');
  assert.match(block, /_nonFatal\(_/, 'guard must report through _nonFatal');
  assert.match(block, /return null;/, 'guard must return null so the fallback applies');
});
