/**
 * approval-scope-tools-parity.test.js — the scope lists must not drift apart
 *
 * `src/shared/approval-scope-tools.js` is the list the boot migration uses to
 * decide which legacy bare approvals to drop, and `src/chatroom/relay-init-wiring.js`
 * keeps its own inline sets (two shipped harnesses extract that source text and run
 * it in a sandbox, so it cannot simply require the module).
 *
 * Two copies is exactly how a security list rots: someone adds `run_pwsh` to the
 * relay gate, the migration never learns about it, and that tool keeps a permanent
 * bare grant for every existing user — silently. This test reads BOTH shipped files
 * and fails on any difference, in either direction.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC_ROOT = path.resolve(__dirname, '../..');
const RELAY = path.join(SRC_ROOT, 'chatroom/relay-init-wiring.js');
const SHARED = require(path.join(SRC_ROOT, 'shared/approval-scope-tools.js'));

const relaySrc = fs.readFileSync(RELAY, 'utf8');

/** Pull the string members out of `const _NAME = new Set([ ... ]);` in the shipped source. */
function setMembersFromRelay(constName) {
  const at = relaySrc.indexOf(`const ${constName} = new Set([`);
  assert.ok(at >= 0, `anchor not found in shipped source: ${constName}`);
  const end = relaySrc.indexOf(']);', at);
  assert.ok(end > at, `unterminated set in shipped source: ${constName}`);
  const body = relaySrc.slice(relaySrc.indexOf('[', at), end);
  const members = [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  return new Set(members);
}

describe('approval scope lists: shared module vs shipped relay gate', () => {
  it('file-scoped tools match exactly', () => {
    const relay = setMembersFromRelay('_FILE_SCOPED_TOOLS');
    assert.deepEqual(
      [...relay].sort(),
      [...SHARED.FILE_SCOPED_TOOLS].sort(),
      'file-scoped list drifted between relay-init-wiring.js and shared/approval-scope-tools.js',
    );
  });

  it('command-scoped tools match exactly', () => {
    const relay = setMembersFromRelay('_COMMAND_SCOPED_TOOLS');
    assert.deepEqual(
      [...relay].sort(),
      [...SHARED.COMMAND_SCOPED_TOOLS].sort(),
      'command-scoped list drifted — the boot migration would leave a bare grant behind',
    );
  });

  it('browser-scoped tools match exactly', () => {
    const relay = setMembersFromRelay('_browserScoped');
    assert.deepEqual(
      [...relay].sort(),
      [...SHARED.BROWSER_SCOPED_TOOLS].sort(),
      'browser-scoped list drifted between the two owners',
    );
  });

  it('the mcp_ prefix is still the only argument-serialised family', () => {
    assert.equal(SHARED.MCP_PREFIX, 'mcp_');
    assert.ok(SHARED.isScopeRequired('mcp_anything'), 'mcp_* must be scope-required');
    assert.ok(!SHARED.isScopeRequired('send_email'), 'unlisted tools keep bare-name behaviour');
  });
});
