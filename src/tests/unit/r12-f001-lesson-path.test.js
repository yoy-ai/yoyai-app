/**
 * R12-F001 regression — RECENT LESSONS "Full details" must be a real, executable
 * read_file path, never the corrupted literal `+ lesson name))` that used to be
 * emitted into the system prompt (both cache-hit fast path and full path).
 *
 * The bug: a botched placeholder was baked into the string literal, so the model
 * received the non-executable instruction:
 *   (Full details: read_file("/…/learning/" + lesson name))
 * instead of a concrete file path.
 */
const fs = require("fs");
const path = require("path");
const REPO_ROOT = path.join(__dirname, "..", "..", "..");

const SRC = path.join(REPO_ROOT, "src/runtime/sdk/context.js");
const ctx = require(SRC);

const DATA_DIR = fs.mkdtempSync(path.join(require("os").tmpdir(), "r12f001-"));

function build(msg = "how is the launch review going") {
  return ctx.buildSystemPrompt(
    { personality: { userCallMe: "Boss" }, userProfile: {}, security: { lockedMode: false } },
    DATA_DIR,
    "zai-coding",
    "glm-5.2",
    null,
    null,
    null,
    "full",
    msg,
    null,
    false,
    null,
    null,
  );
}

describe("R12-F001 — lesson detail path is executable", () => {
  it("source no longer contains the corrupted literal", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).not.toContain('"/\\" + lesson name))"');
  });

  it("assembled prompt never emits the corrupted literal", () => {
    const prompt = build();
    expect(prompt).not.toContain("+ lesson name))");
  });

  it('"Full details" read_file target is a concrete path (quotes balanced, ends .md or is empty-safe)', () => {
    const prompt = build();
    const m = prompt.match(/\(Full details: read_file\("([^"]*)"\)\)/);
    // If the section exists it must be a balanced, quote-closed call.
    if (prompt.includes("(Full details: read_file(")) {
      expect(m, "Full details must be a balanced read_file(...) call").toBeTruthy();
      expect(m[1].length).toBeGreaterThan(0);
      expect(m[1]).not.toContain("+ lesson name");
      expect(m[1]).toMatch(/\.md$/);
    }
  });

  it("prompt has no unbalanced quote run from the lesson line", () => {
    const prompt = build();
    // The old bug produced a stray `"))` with an interpolated name; ensure the
    // literal doubled-quote artifact is gone.
    expect(prompt).not.toContain('" + lesson name))"');
  });
});
