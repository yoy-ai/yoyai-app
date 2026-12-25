/**
 * r41 — getFormattedStatus restore guard (AME Cycle 35)
 *
 * Bug lineage: DCI Memory V5 redesign (65add10a) rewrote nerve-endpoints.js
 * module.exports to a single line and DELETED getFormattedStatus (function +
 * export) while two live consumers still destructured it:
 *   - src/ipc/qa-handlers.js:31            (IPC nerve:get-status)
 *   - src/chatroom/relay-slash-commands.js:295  (/status slash command)
 * Both sites sit in try/catch → TypeError silently swallowed → desktop /status
 * lost nerve telemetry for weeks. This guard locks the restored contract.
 */
const { execSync, execFileSync } = require("child_process");
const path = require("path");
const nodeRequire = require;

describe("r41: nerve-endpoints getFormattedStatus restore", () => {
  const headPath = path.join(__dirname, "../../chatroom/nerve-endpoints.js");
  const fs = nodeRequire("fs");
  const head = fs.readFileSync(headPath, "utf8");

  it("G1: exports getFormattedStatus as a function", () => {
    const H = nodeRequire("../../chatroom/nerve-endpoints.js");
    expect(typeof H.getFormattedStatus).toBe("function");
  });

  it("G2: body byte-verbatim lineage vs pre-DCI-V5 parent blob (runtime git extract)", (ctx) => {
    // Runtime-derived pin: extract the original body from git history — zero hand-copying.
    let pinOk = true;
    try {
      execFileSync("git", ["cat-file", "-e", "65add10a^{commit}"], {
        timeout: 120000,
        cwd: path.join(__dirname, "../../.."),
        stdio: "ignore",
      });
    } catch (_) {
      pinOk = false;
    }
    if (!pinOk) {
      ctx.skip("pin 65add10a not present in this clone (forked/shallow history)");
      return;
    }
    const pre = execFileSync("git", ["show", "65add10a^:src/chatroom/nerve-endpoints.js"], {
      timeout: 120000,
      cwd: path.join(__dirname, "../../.."),
      maxBuffer: 10 * 1024 * 1024,
    }).toString();
    const m = pre.match(
      /\/\*\*\n \* Get formatted status for \/status command\.\n \*\/\nfunction getFormattedStatus\(\) \{[\s\S]*?\n\}\n/,
    );
    expect(m).not.toBeNull();
    const original = m[0];
    // Same bytes must exist in current head
    expect(head).toContain(original);
  });

  it("G3: export list carries the symbol (not dropped by future export rewrite)", () => {
    const exp = head.match(/module\.exports = \{[\s\S]*?\};/);
    expect(exp).not.toBeNull();
    expect(exp[0]).toContain("getFormattedStatus");
  });

  it("G4: behavior smoke — returns nerve status string via nerveBus.getAllStatuses", () => {
    const H = nodeRequire("../../chatroom/nerve-endpoints.js");
    const out = H.getFormattedStatus();
    expect(typeof out).toBe("string");
    expect(out).toContain("YOY Nerve System Status");
  });

  it("G5: both consumer destructure sites intact (text contract)", () => {
    const qa = fs.readFileSync(path.join(__dirname, "../../ipc/qa-handlers.js"), "utf8");
    // W1109 re-anchors this byte-read guard whenever qa-handlers gains
    // bounded observability; the consumer contract remains unchanged.
    expect(qa).toContain("function logError(code, err)");
    const slash = fs.readFileSync(path.join(__dirname, "../../chatroom/relay-slash-commands.js"), "utf8");
    const slashTable = fs.readFileSync(path.join(__dirname, "../../chatroom/relay-slash-command-table.js"), "utf8"); // debt 7.5 re-anchor 2026-11-17; re-anchor 2026-12-20 (help text only, /status body untouched)
    expect(qa).toContain('const { getFormattedStatus } = require("../chatroom/nerve-endpoints")');
    expect(slash + slashTable).toContain('const { getFormattedStatus } = require("./nerve-endpoints")'); // re-anchored 2026-11-17 debt 7.5: /status body lives in the table now
  });
});
