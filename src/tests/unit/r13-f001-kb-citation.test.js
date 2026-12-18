/**
 * R13-F001 — KB citation safety regression.
 *
 * Defect (repro: launch-review/r13-kb-repro2.js): KnowledgeBase.query()/list()
 * returned records whose LOCAL source file no longer exists, with no
 * reconciliation on scan -> fake citations pointing at un-openable paths.
 *
 * Fix: _sourceMissing() + query()/list() filter + reconcileDeletions() on scan.
 */
import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const SRC = REPO_ROOT;
const { KnowledgeBase } = require(path.join(SRC, "src/runtime/file-agent/knowledge-base.js"));

function freshKb() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "r13kb-"));
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "r13src-"));
  const kb = new KnowledgeBase();
  kb.init(dataDir);
  return { kb, dataDir, srcDir };
}

async function seed(kb, srcDir, name) {
  const f = path.join(srcDir, name);
  fs.writeFileSync(f, `# ${name}\nelectricity invoice 2026 paid kwh 999\n`);
  const rec = kb.prepareRecord(f);
  await kb.save({
    ...rec,
    what_about: "electricity invoice 2026",
    tags: ["invoice"],
    rawText: "electricity invoice 2026 paid",
  });
  await kb._flushIndex();
  return f;
}

describe("R13-F001 — KB never cites a deleted local source", () => {
  let ctx;
  beforeEach(() => {
    ctx = freshKb();
  });

  it("query() drops a record whose source file was deleted", async () => {
    const { kb, srcDir } = ctx;
    const f = await seed(kb, srcDir, "bill.md");
    expect((await kb.query("electricity invoice")).results.map((r) => r.filename)).toContain("bill.md");
    fs.unlinkSync(f);
    expect((await kb.query("electricity invoice")).results.map((r) => r.filename)).not.toContain("bill.md");
  });

  it("list() is consistent with query() after deletion", async () => {
    const { kb, srcDir } = ctx;
    const f = await seed(kb, srcDir, "bill.md");
    expect(kb.list().length).toBe(1);
    fs.unlinkSync(f);
    expect(kb.list().length).toBe(0);
  });

  it("survives a restart: persisted index no longer surfaces the deleted source", async () => {
    const { kb, dataDir, srcDir } = ctx;
    const f = await seed(kb, srcDir, "bill.md");
    fs.unlinkSync(f);
    const kb2 = new KnowledgeBase();
    kb2.init(dataDir);
    expect((await kb2.query("electricity invoice")).results.length).toBe(0);
    expect(kb2.list().length).toBe(0);
  });

  it("reconcileDeletions() prunes the index AND the files/{id}.json record", async () => {
    const { kb, srcDir } = ctx;
    const f = await seed(kb, srcDir, "bill.md");
    const id = kb._fileId(f);
    expect(fs.existsSync(path.join(kb._filesDir, `${id}.json`))).toBe(true);
    fs.unlinkSync(f);
    const pruned = kb.reconcileDeletions();
    expect(pruned).toBe(1);
    expect(kb._index[id]).toBeUndefined();
    expect(fs.existsSync(path.join(kb._filesDir, `${id}.json`))).toBe(false);
  });

  it("cloud paths are never treated as missing (transient unmount safety)", () => {
    const { kb } = ctx;
    expect(kb._sourceMissing({ path: "/Volumes/Drive/x.pdf" })).toBe(false);
    expect(kb._sourceMissing({ path: "/Users/x/Library/CloudStorage/OneDrive/y.pdf" })).toBe(false);
    expect(kb._sourceMissing({ path: path.join(os.tmpdir(), "definitely-gone-" + Date.now() + ".pdf") })).toBe(true);
  });

  it("an existing source still surfaces (no over-filtering)", async () => {
    const { kb, srcDir } = ctx;
    await seed(kb, srcDir, "bill.md");
    expect(kb.list().length).toBe(1);
    expect((await kb.query("electricity invoice")).results.length).toBe(1);
  });
});
