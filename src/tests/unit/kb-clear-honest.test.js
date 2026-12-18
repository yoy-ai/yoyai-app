// kb-clear-honest.test.js — knowledge-clear must not report success while undeleted files remain.
//
// WHY (2026-11-24 01:15, found by scan-success-after-catch.py remainder sweep, row
// OPS scan-success-after-catch-remainder-fay): the knowledge-clear handler loops the
// DCI category dir, and for every file whose unlink throws it only writes
// "[KB-IPC] skip undeletable file during clear:" to the console, then answers
// { success: true, deleted: N }. The renderer Memory tab shows the category as
// cleared while the refused files are still on disk — exactly the lie class
// factory-reset already fixed this morning (memory-session-handlers 13:02: it now
// answers {success:false, incomplete:true, failures}).
// knowledge-clear was the last remaining member of that class in the IPC layer.
//
// RED on parent build @89b24a7aa: tests 1+2 fail — handler returned {success:true}
// with failures present. GREEN after fix: all three pass.
//
// Hermetic by construction: a real mkdtemp dir carries the two fact files, the
// dci-index resolver is hijacked via require.cache to point at that dir, and only
// boundary-fs.remove (the unlink owner) is patched — reads stay real fs.

import { describe, it, expect, afterEach } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");

const boundaryFs = require(path.join(ROOT, "src/runtime/util/boundary-fs.js"));
const realRemove = boundaryFs.remove;
const dciIdxPath = require.resolve(path.join(ROOT, "src/runtime/sdk/dci-index.js"));
const prevDciEntry = require.cache[dciIdxPath];

function loadRegister() {
  return require(path.join(ROOT, "src/ipc/knowledge-handlers.js")).register;
}

function harness({ failNames }) {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-clear-honest-"));
  const factDir = path.join(tmpDir, "long-term");
  fs.mkdirSync(factDir, { recursive: true });
  fs.writeFileSync(path.join(factDir, "clearable.json"), "{}");
  fs.writeFileSync(path.join(factDir, "stubborn.json"), "{}");

  const unlinked = [];
  const realUnlink = fs.unlinkSync.bind(fs);
  boundaryFs.remove = (p) => {
    if (failNames.some((n) => String(p).endsWith(n))) {
      const e = new Error(`EACCES: permission denied, unlink '${p}'`);
      e.code = "EACCES";
      throw e;
    }
    realUnlink(p);
    unlinked.push(String(p));
  };

  // _getDCIBase does a call-time require of dci-index; feed it our tmp DCI root.
  require.cache[dciIdxPath] = { id: dciIdxPath, exports: { DCI_DIRS: { facts: factDir } } };

  loadRegister()(ipcMain, { getDATA_DIR: () => tmpDir });
  return { handlers, unlinked, tmpDir };
}

function restore() {
  boundaryFs.remove = realRemove;
  if (prevDciEntry) require.cache[dciIdxPath] = prevDciEntry;
  else delete require.cache[dciIdxPath];
}

afterEach(() => {
  boundaryFs.remove = realRemove;
});

describe("knowledge-clear honesty", () => {
  it("refuses success when a file could not be deleted (incomplete:true + failures)", async () => {
    const { handlers, tmpDir } = harness({ failNames: ["stubborn.json"] });
    try {
      const res = await handlers.get("knowledge-clear")({}, { category: "facts" });
      // THE named assertion: a refused deletion must never be reported as success.
      expect(res.success).toBe(false);
      expect(res.incomplete).toBe(true);
      expect(Array.isArray(res.failures)).toBe(true);
      expect(res.failures.length).toBe(1);
      expect(res.failures[0].path.endsWith("stubborn.json")).toBe(true);
      expect(res.failures[0].error).toContain("EACCES");
      // the refused file is still physically on disk — the user can retry it
      expect(fs.existsSync(path.join(tmpDir, "long-term", "stubborn.json"))).toBe(true);
    } finally {
      restore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("honestly counts the deletable files it DID delete alongside the failures", async () => {
    const { handlers, unlinked, tmpDir } = harness({ failNames: ["stubborn.json"] });
    try {
      const res = await handlers.get("knowledge-clear")({}, { category: "facts" });
      expect(res.success).toBe(false);
      // the other file WAS deletable and its deletion is honestly counted
      expect(res.deleted).toBe(1);
      expect(unlinked.length).toBe(1);
      expect(unlinked[0].endsWith("clearable.json")).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, "long-term", "clearable.json"))).toBe(false);
    } finally {
      restore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("a fully clean clear still succeeds", async () => {
    const { handlers, tmpDir } = harness({ failNames: [] });
    try {
      const res = await handlers.get("knowledge-clear")({}, { category: "facts" });
      expect(res.success).toBe(true);
      expect(res.deleted).toBe(2);
      expect(res.failures).toBeUndefined();
    } finally {
      restore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
