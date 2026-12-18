/**
 * p3-189 — a blocked whole-file write must name a tool the model can actually call.
 *
 * Bug: the edit_file shrink guard told the model "use edit_file with oldText/newText
 * to replace the section". edit_file's advertised schema is filePath + content only,
 * so the model had no way to comply: it re-sent the same section, the guard fired
 * again, white turn. Measured on the fleet before the fix: 10 blocked writes in 3
 * days (5 this Mac, 2 mac-mini, 3 macs-mac-mini), every one an edit_file call whose
 * `content` was a section of a much larger file.
 *
 * Fix contract:
 *   G1  premise — edit_file still exposes no oldText/newText, and patch_source_file
 *       is the advertised tool that does (if this changes, revisit the hint)
 *   G2  the hint names patch_source_file with its four fields, states how many chars
 *       would have been deleted, and never repeats the old dead-end sentence
 *   G3  runtime — a real blocked edit_file through the code-intel mixin returns the
 *       fixed-up message and leaves the file on disk byte-identical
 *   G4  the write_source_file guard uses the same single-source hint (and drops its
 *       unnamed "patch mode instead" sentence)
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const { shrinkGuardHint, PATCH_SHAPE } = require(path.join(REPO, "tool-handlers", "shrink-guard-hint"));
const { ToolExecutor } = require(path.join(REPO, "tool-executor"));
const docs = require(path.join(REPO, "runtime", "sdk", "tool-defs-documents"));
const knowledge = require(path.join(REPO, "runtime", "sdk", "tool-defs-knowledge"));

const propsOf = (tool) => Object.keys(tool.inputSchema.jsonSchema.properties);
const requiresOf = (tool) => tool.inputSchema.jsonSchema.required;

describe("p3-189: shrink guard points at a tool that exists", () => {
  test("G1: edit_file has no oldText/newText — patch_source_file does", () => {
    expect(propsOf(docs.editFile)).toEqual(["filePath", "content"]);
    expect(propsOf(docs.editFile)).not.toContain("oldText");
    expect(propsOf(knowledge.patchSourceFile)).toEqual(["filePath", "oldText", "newText", "reason"]);
    expect(requiresOf(knowledge.patchSourceFile)).toEqual(["filePath", "oldText", "newText", "reason"]);
    // the premise of the old advice, stated as a test: re-calling edit_file with
    // oldText/newText is NOT something the schema can lead the model to do.
    expect(JSON.stringify(docs.editFile.inputSchema.jsonSchema)).not.toContain("oldText");
  });

  test("G2: hint names the real tool + the damage, and retires the dead-end sentence", () => {
    const msg = shrinkGuardHint({ existingChars: 31031, incomingChars: 610 });
    expect(msg).toContain("Shrink guard: file has 31031 chars but new content is only 610 chars (<50%)");
    expect(msg).toContain(PATCH_SHAPE);
    expect(msg).toContain("patch_source_file");
    expect(msg).toContain("oldText");
    expect(msg).toContain("newText");
    expect(msg).toContain("30421"); // what would have been deleted
    expect(msg).toContain("REPLACES the whole file");
    expect(msg).not.toContain("use edit_file with oldText/newText");
    expect(msg).not.toContain("write to a new file first");
    // write_source_file is NOT an escape — it carries the same 50% guard
    expect(msg).toContain("write_source_file has this same 50% guard");
    expect(msg.length).toBeLessThan(700);
  });

  test("G2b: the write_source_file variant talks about itself, not edit_file", () => {
    const msg = shrinkGuardHint({ existingChars: 8000, incomingChars: 200, toolName: "write_source_file" });
    expect(msg).toContain("Re-sending write_source_file the same way reproduces this error");
    expect(msg).not.toContain("its schema takes filePath + content only");
    expect(msg).toContain("patch_source_file");
  });

  test("G3: runtime — blocked edit_file returns the fixed message and does not touch the file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3189-"));
    const target = path.join(dir, "account-manager.js");
    const original = "// section\n" + "const a = 1;\n".repeat(400); // ~4.4 KB
    fs.writeFileSync(target, original, "utf8");
    const ex = new ToolExecutor({ dataDir: path.join(dir, "data"), projectRoot: dir });
    const section = "  // Get current tier (beta treated as pro)\n  getTier() {\n";
    const r = await ex._caseCodeIntelFamily("edit_file", {
      filePath: target,
      content: section,
    });
    expect(r.success).toBe(false);
    expect(r.error).toContain("Shrink guard: file has");
    expect(r.error).toContain("patch_source_file");
    expect(r.error).toContain(`the ${original.length - section.length} chars you did not send would be deleted`);
    expect(r.error).not.toContain("use edit_file with oldText/newText");
    expect(fs.readFileSync(target, "utf8")).toBe(original);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("G4: write_source_file guard shares the one hint, no unnamed 'patch mode' advice", () => {
    const src = fs.readFileSync(path.join(REPO, "tool-handlers", "source-file-tools.js"), "utf8");
    expect(src).toContain('require("./shrink-guard-hint")');
    expect(src).toContain("error: shrinkGuardHint({");
    expect(src).toContain('toolName: "write_source_file"');
    expect(src).not.toContain("use oldText/newText patch mode instead");
    // the wording itself now lives in exactly one place (the hint module)
    expect(src).not.toContain("Shrink guard: file has");
    const hintSrc = fs.readFileSync(path.join(REPO, "tool-handlers", "shrink-guard-hint.js"), "utf8");
    expect(hintSrc).toContain("Shrink guard: file has");
  });
});
