// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-groups.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-groups.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
"use strict";
/**
 * GapClose G3 (2026-12-01) — file-edit undo pins (OpenManus str_replace_editor parity).
 *
 * YOY had save_file with ZERO undo: a bad agent write destroyed user content
 * with no recovery path. OpenManus keeps a per-file content stack (cap 10)
 * snapshotted BEFORE every write, plus an undo_edit tool that pops + restores.
 *
 * Pins (RED on b948698e2, GREEN on patch):
 *   G3a  save→save→undo restores the FIRST version (snapshot-before-write)
 *   G3b  undo on a file with no history → loud [undo_file: no edit history] (never silent)
 *   G3c  undo chain depth works: 3 saves → 2 undos → first version back
 *   G3d  history capped at 10 — after 13 writes, exactly 10 undos possible
 *   G3e  undo_file registered in tool-groups file+dev groups (wiring, not just module)
 *   G3f  fileAccess:false gates delete undo_file (tool-composition, both blocks)
 *
 * [2026-12-01] Converted from a self-running script (async IIFE + process.exit)
 * to a real vitest suite. The script form was collected by the vitest glob,
 * found no suite inside, and reported "No test suite found" as a red file on
 * every full-suite run — a runner-mismatch red that tested nothing and masked
 * real reds. The pins themselves are unchanged.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const CORE = require(path.join(REPO, "src/runtime/sdk/tool-defs-core"));
const { saveFile, undoFile } = CORE;

const run = async (tool, args) => tool.execute(args);

describe("GapClose G3 — file-edit undo", () => {
  let dirs = [];
  const tmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "g3-undo-"));
    dirs.push(d);
    return d;
  };

  beforeEach(() => {
    dirs = [];
  });

  afterEach(() => {
    for (const d of dirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup */
      }
    }
  });

  it("G3a undo restores pre-write snapshot", async () => {
    const p = path.join(tmp(), "a.txt");
    await run(saveFile, { content: "VERSION-1", intent: "g3a", filename: p });
    await run(saveFile, { content: "VERSION-2-BAD-AGENT-WRITE", intent: "g3a", filename: p });
    const r = await run(undoFile, { path: p });
    expect(fs.readFileSync(p, "utf8"), `undo response=${JSON.stringify(r)}`).toBe("VERSION-1");
  });

  it("G3b no-history undo is loud", async () => {
    const p = path.join(tmp(), "never-saved.txt");
    const r = await run(undoFile, { path: p });
    expect(typeof r).toBe("string");
    expect(r).toContain("no edit history");
  });

  it("G3c 2-undo chain returns to ONE", async () => {
    const p = path.join(tmp(), "c.txt");
    await run(saveFile, { content: "ONE", intent: "g3c", filename: p });
    await run(saveFile, { content: "TWO", intent: "g3c", filename: p });
    await run(saveFile, { content: "THREE", intent: "g3c", filename: p });
    await run(undoFile, { path: p });
    await run(undoFile, { path: p });
    expect(fs.readFileSync(p, "utf8")).toBe("ONE");
  });

  it("G3d history capped at 10 undos", async () => {
    const p = path.join(tmp(), "d.txt");
    for (let i = 0; i <= 12; i++) {
      await run(saveFile, { content: `S${i}`, intent: "g3d", filename: p });
    }
    let undos = 0;
    for (let i = 0; i < 15; i++) {
      const r = await run(undoFile, { path: p });
      if (typeof r === "string" && r.includes("Undo OK")) undos++;
      else break;
    }
    expect(undos).toBe(10);
  });

  it("G3e undo_file is registered in the file and dev tool groups", () => {
    const src = fs.readFileSync(path.join(REPO, "src/runtime/sdk/tools/tool-groups.js"), "utf8");
    const fileBlock = src.split("file: {")[1]?.split("},")[0] || "";
    const devBlock = src.split("dev: {")[1]?.split("},")[0] || "";
    expect(fileBlock, "missing in file group").toContain("undo_file");
    expect(devBlock, "missing in dev group").toContain("undo_file");
  });

  it("G3f fileAccess:false gates undo_file with save_file in both blocks", () => {
    const src = fs.readFileSync(path.join(REPO, "src/runtime/sdk/tools/tool-composition.js"), "utf8");
    const blocks = src.split("delete base.save_file;");
    const gated = blocks.slice(1).filter((b) => b.includes("delete base.undo_file")).length;
    expect(gated).toBe(2);
  });
});

// [guard-drift re-anchor 2026-12-19] src/runtime/sdk/tools/tool-composition.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-23] src/runtime/sdk/tools/tool-composition.js +2 lines (tool-awareness require + applyAwarenessDemotion call);
// assertions unchanged — re-verified green by running the suite.
