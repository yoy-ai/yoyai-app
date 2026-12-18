"use strict";

/**
 * T2-BS - the Team panel's IPC endpoint.
 *
 * The renderer needs one question answered: what is each support agent doing? Read-only by design — no
 * task written, no lease minted, no worker started.
 *
 * The failure mode that matters: an IPC handler that THROWS leaves the renderer with an uncaught promise
 * rejection and a silently blank panel. Same class as the ghost-tool bug, on the reply path. So this must
 * resolve with an empty team plus a reason, always.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../ipc/workspace-handlers.js");
const src = fs.readFileSync(SRC, "utf8");

function handlerBody(name) {
  const i = src.indexOf(`ipcMain.handle("${name}"`);
  assert.ok(i > -1, `${name} handler must exist`);
  // take a generous slice; the assertions below look for specific patterns inside it
  return src.slice(i, i + 2200);
}

describe("t2bs list-support-agents IPC", () => {
  it("is registered", () => {
    assert.ok(/ipcMain\.handle\("list-support-agents"/.test(src));
  });

  it("is read-only: it never writes a task, mints a lease, or starts a worker", () => {
    const body = handlerBody("list-support-agents");
    assert.ok(!/writeFileSync|mkdirSync/.test(body), "no filesystem writes");
    assert.ok(!/issueLease|getAuthority|delegate\(/.test(body), "no lease, no delegation");
    assert.ok(!/kickstart|bootout|spawn\(/.test(body), "no process control");
  });

  it("cannot leave the panel blank: it resolves with an empty team on failure", () => {
    const body = handlerBody("list-support-agents");
    assert.ok(/try\s*\{/.test(body) && /catch\s*\(/.test(body), "must be wrapped");
    assert.ok(/agents:\s*\[\]/.test(body), "the catch must still return a renderable shape");
    assert.ok(/error:\s*e\.message/.test(body), "and say why");
  });

  it("looks for an HQ registry as well as an instance-local one", () => {
    // [2026-11-17] The candidate list moved into _supportRegistryPath() because keeping it inline pushed the
    // handler over the cognitive-complexity budget. The intent is unchanged, so the assertion follows the code:
    // the helper must know all three locations, and the handler must actually use the helper.
    const helper = src.slice(src.indexOf("function _supportRegistryPath"), src.indexOf("function _subagentStatusPath"));
    assert.ok(/YOY_SUPPORT_REGISTRY/.test(helper), "env override for tests and fleets");
    assert.ok(/support", "registry\.json"/.test(helper), "instance-local registry");
    assert.ok(/"ops", "support", "registry\.json"/.test(helper), "HQ registry beside the ops scripts");
    assert.ok(/_supportRegistryPath\(\)/.test(handlerBody("list-support-agents")), "handler uses the helper");
  });

  it("merges the ops snapshot so remote workers are not blank (2026-11-17)", () => {
    const body = handlerBody("list-support-agents");
    assert.ok(/_subagentStatusPath\(\)/.test(body), "handler passes the ops status path");
    assert.ok(/statusPath:/.test(body), "buildTeamView receives statusPath");
  });
});
