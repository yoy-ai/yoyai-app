/**
 * p3-turn-attachment-grant.test.js
 *
 * FOUND BY A KEYED E2E RUN (Charles, 2026-12-07, UAT inst-charles-e2e @ main 7a7e526e8, real GLM key):
 *   10 files with unique markers attached one per turn, 'Access My Files' OFF (the default):
 *     csv / docx / json  -> marker returned (inlined or extracted before the gate)
 *     html / md / pdf / xlsx -> "CANNOT-READ — arrived without its content inline, and it isn't in
 *                               YOY's own storage"   log: [block-run] read_file ✗ 3ms
 *   attachment-content.js tells the model "use read_file / list_directory on the paths above" and
 *   read_file then refuses the path. A first-time user attaches a PDF and the assistant cannot read it.
 *
 * CONTRACT PINNED HERE
 *   1. the toggle keeps its meaning: with 'Access My Files' OFF an outside file is still refused
 *   2. a path attached THIS turn is readable — because the user handed it over
 *   3. exact resolved match only: a sibling, a prefix trick and a "../" escape are NOT granted
 *   4. the grant is replaced every turn: a turn with no attachments grants nothing
 *   5. buildAttachmentContent() grants through the agent's executor, with no attachments → nothing
 *   6. the HITL arm does not raise a modal for a path the user just attached (still does for others)
 */
import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { ToolExecutor } = require("../../tool-executor.js");
const { collectAttachmentPaths, grantTurnAttachmentPaths } = require("../../runtime/sdk/turn-attachment-grant.js");
const { buildAttachmentContent } = require("../../runtime/sdk/attachment-content.js");

let dir = "";
let attached = "";
let sibling = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "attach-grant-"));
  attached = path.join(dir, "attached.md");
  sibling = path.join(dir, "sibling-secret.txt");
  fs.writeFileSync(attached, "# notes\nMarker: CE2E-GRANT-0001\n");
  fs.writeFileSync(sibling, "CE2E-SECRET-9999\n");
});

describe("a file the user ATTACHED to this turn is readable for this turn", () => {
  it("1. the toggle keeps its meaning — outside the workspace is refused with 'Access My Files' OFF", async () => {
    const ex = new ToolExecutor({ dataDir: path.join(dir, "data") });
    expect(ex._checkFileSandbox(attached)).toBe(false);
    const r = await ex._readFile(attached);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Access My Files");
  });

  it("2. once attached this turn, read_file returns the content (the marker comes back)", async () => {
    const ex = new ToolExecutor({ dataDir: path.join(dir, "data") });
    expect(ex.grantTurnPaths([attached])).toBe(1);
    expect(ex._checkFileSandbox(attached)).toBe(true);
    const r = await ex._readFile(attached);
    expect(r.success).toBe(true);
    expect(JSON.stringify(r)).toContain("CE2E-GRANT-0001");
  });

  it("3. exact resolved match only — sibling, prefix trick and ../ escape are NOT granted", () => {
    const ex = new ToolExecutor({ dataDir: path.join(dir, "data") });
    ex.grantTurnPaths([attached]);
    expect(ex._isTurnGrantedPath(sibling)).toBe(false);
    expect(ex._isTurnGrantedPath(attached + "/../sibling-secret.txt")).toBe(false);
    expect(ex._isTurnGrantedPath(path.join(dir, "attached.md.bak"))).toBe(false);
    expect(ex._isTurnGrantedPath(path.join(dir))).toBe(false); // the FOLDER is not granted
    expect(ex._checkFileSandbox(sibling)).toBe(false);
  });

  it("4. the grant is replaced every turn — a turn with no attachments grants nothing", () => {
    const ex = new ToolExecutor({ dataDir: path.join(dir, "data") });
    ex.grantTurnPaths([attached]);
    expect(ex._isTurnGrantedPath(attached)).toBe(true);
    expect(ex.grantTurnPaths([])).toBe(0);
    expect(ex._isTurnGrantedPath(attached)).toBe(false);
    // and malformed input never widens anything
    expect(ex.grantTurnPaths([null, "", 42, { p: attached }])).toBe(0);
  });

  it("5. buildAttachmentContent() grants through the agent's executor; no attachments → nothing", async () => {
    const ex = new ToolExecutor({ dataDir: path.join(dir, "data") });
    const agent = { toolExecutor: ex };
    const att = { type: "text/markdown", name: "attached.md", mimeType: "text/markdown", path: attached, localPath: attached, originalPath: attached, pathOnly: true };
    await buildAttachmentContent(agent, "read this", [att], true);
    expect(ex._isTurnGrantedPath(attached)).toBe(true);
    await buildAttachmentContent(agent, "no files now", [], true);
    expect(ex._isTurnGrantedPath(attached)).toBe(false);
    // an agent without an executor (or a foreign shape) is left alone
    expect(grantTurnAttachmentPaths({}, [att])).toEqual([]);
  });

  it("collectAttachmentPaths: files and a folder manifest's root, ~ expanded, junk skipped", () => {
    const got = collectAttachmentPaths([
      { path: attached },
      { localPath: sibling },
      { type: "folder-manifest", inputDir: dir },
      { path: "~" },
      { path: "" },
      null,
      { path: 7 },
    ]);
    const home = path.resolve(process.env.HOME || "");
    expect(got).toEqual([attached, sibling, path.resolve(dir), home]);
  });

  it("6. the HITL arm asks for approval for an outside file — but not for one the user just attached", async () => {
    const ex = new ToolExecutor({ dataDir: path.join(dir, "data") });
    const asked = [];
    ex.approvalCallback = async (tool, info) => {
      asked.push(info.path);
      return false; // the user says no → the read is blocked
    };
    const outside = await ex._desktopArmReadFile({ path: sibling });
    expect(outside.success).toBe(false);
    expect(outside.blocked).toBe(true);
    expect(asked).toEqual([path.resolve(sibling)]);

    ex.grantTurnPaths([attached]);
    const granted = await ex._desktopArmReadFile({ path: attached });
    expect(asked).toEqual([path.resolve(sibling)]); // no modal for the attached file
    expect(granted.success).toBe(true);
    expect(JSON.stringify(granted)).toContain("CE2E-GRANT-0001");
  });
});
