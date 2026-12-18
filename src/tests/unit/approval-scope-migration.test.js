/**
 * approval-scope-migration.test.js — legacy bare approvals must stop being honoured
 *
 * WHY: session trust is scoped per argument now (#4551 paths, #4553 commands,
 * #4555 URLs + mcp args), but `approvedTools` written by older builds holds BARE
 * names, and a bare entry is matched config-wide. Net effect for an existing user:
 * one "Always Allow" on `ls -la` still authorises `rm -rf ~/x` forever, and one on
 * ~/Documents/a.txt still covers ~/.ssh/id_rsa. The scoping fix never reached the
 * people who had already tripped the bug.
 *
 * Failing-first contract:
 *   1. Bare entries for argument-scoped tools are GONE after the boot migration.
 *   2. Non-scoped approvals are untouched (no collateral revocation).
 *   3. One-time: a re-approval after migration survives the next boot.
 *   4. The drop is disclosed (`approvalScopeNotice` = count) so the UI can explain
 *      why it asks again — a silent revoke is its own lie.
 *
 * App-level: the REAL runBootConfigMigrations is loaded and given a fake
 * loadConfig/saveConfig pair, so the assertion is about shipped behaviour.
 */

const assert = require('node:assert/strict');
const path = require('node:path');

const SRC_ROOT = path.resolve(__dirname, '../..');
const MIGRATIONS = path.join(SRC_ROOT, 'main/boot-migrations.js');

function runOnce(initialConfig) {
  delete require.cache[require.resolve(MIGRATIONS)];
  const { runBootConfigMigrations } = require(MIGRATIONS);
  const store = { config: JSON.parse(JSON.stringify(initialConfig)), saves: 0 };
  runBootConfigMigrations({
    loadConfig: () => store.config,
    saveConfig: (next) => {
      store.saves++;
      store.config = next;
      return { success: true };
    },
  });
  return store;
}

describe('legacy bare approvals are re-scoped once at boot', () => {
  it('drops bare entries for argument-scoped tools and keeps the rest', () => {
    const store = runOnce({
      approvedTools: [
        'shell_exec', // command-scoped → a bare grant covers every command
        'run_command', // legacy alias, same family
        'read_file', // path-scoped → a bare grant covers every file
        'open_url', // url-scoped
        'mcp_notion_get_page', // mcp_* → args-scoped
        'send_email', // no argument scope → must survive
        'get_weather', // unaffected
      ],
    });

    const left = store.config.approvedTools;
    for (const dropped of ['shell_exec', 'run_command', 'read_file', 'open_url', 'mcp_notion_get_page']) {
      assert.ok(!left.includes(dropped), `${dropped} must not survive as a bare approval`);
    }
    assert.ok(left.includes('send_email'), 'non-scoped approvals must not be revoked');
    // 4, not 5: the earlier legacy rename migration has already folded
    // run_command → shell_exec, so the dup collapses before this one runs.
    assert.equal(store.config.approvalScopeNotice, 4, 'the drop must be disclosed, not silent');
  });

  it('is one-time by construction: a re-approval after migration survives the next boot', () => {
    // There is deliberately no 'migration done' flag: once the write path persists
    // scoped keys, nothing matches isScopeRequired() and the migration is inert.
    // So the property to pin is that a SCOPED re-approval is never dropped.
    const first = runOnce({ approvedTools: ['shell_exec'] });
    assert.deepEqual(first.config.approvedTools, []);

    first.config.approvedTools = ['shell_exec|cmd:abc-12'];
    delete require.cache[require.resolve(MIGRATIONS)];
    const { runBootConfigMigrations } = require(MIGRATIONS);
    const store = { config: first.config, saves: 0 };
    runBootConfigMigrations({
      loadConfig: () => store.config,
      saveConfig: (next) => {
        store.saves++;
        store.config = next;
        return { success: true };
      },
    });
    assert.deepEqual(
      store.config.approvedTools,
      ['shell_exec|cmd:abc-12'],
      'a scoped grant must survive every boot',
    );
    assert.equal(store.saves, 0, 'nothing dropped → no write (no config churn on every boot)');
  });

  it('leaves a config with no approvals alone (no spurious notice)', () => {
    const store = runOnce({ approvedTools: [] });
    assert.deepEqual(store.config.approvedTools, []);
    assert.ok(!store.config.approvalScopeNotice, 'nothing dropped → no notice');
  });
});
