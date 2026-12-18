// [persona-fix-2026-10] Regression: agents must call the user by their identity
// preferredAddress ("Boss"), never fall back to "there" when identity exists.
// Repo convention: vitest globals (describe/it/expect) — no requires for test fn.
const fs = require("fs");
const os = require("os");
const path = require("path");

const CONTEXT_SRC = path.join(__dirname, "..", "..", "runtime", "sdk", "context.js");
// [C265 P2 knife] buildSystemPrompt body moved verbatim to system-prompt-builder.js
const SPB_SRC = path.join(__dirname, "..", "..", "runtime", "sdk", "system-prompt-builder.js");

describe("persona identity address fix (2026-10)", () => {
  it("fallback chains include _identityAddress(dataDir) before 'there'", () => {
    const src = fs.readFileSync(SPB_SRC, "utf8");
    const chains = src.split("\n").filter((l) => l.includes('|| u.name || _identityAddress(dataDir) || "there"'));
    expect(chains.length).toBeGreaterThanOrEqual(2);
  });

  it("no unpatched bare '|| u.name || \"there\"' chain remains", () => {
    for (const f of [CONTEXT_SRC, SPB_SRC]) {
      const src = fs.readFileSync(f, "utf8");
      const bare = src.match(/\|\|\s*u\.name\s*\|\|\s*"there"/g) || [];
      expect(bare.length).toBe(0);
    }
  });

  it("buildSystemPrompt addresses user as 'Boss' when identity core.json exists", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-persona-"));
    fs.mkdirSync(path.join(tmp, "user_memories", "identity"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "user_memories", "identity", "core.json"),
      JSON.stringify({ owner: { name: "Andy", preferredAddress: "Boss" } }),
    );
    const ctx = require(CONTEXT_SRC);
    const out = ctx.buildSystemPrompt(
      { personality: {}, userProfile: {} },
      tmp,
      "test-provider",
      "test-model",
      null,
      null,
      null,
      "full",
      "",
    );
    expect(out).toContain('Always address the user as "Boss"');
    expect(out).not.toContain('Always address the user as "there"');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("degrades to 'there' silently when no identity dir exists (no throw)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-persona-empty-"));
    const ctx = require(CONTEXT_SRC);
    const out = ctx.buildSystemPrompt(
      { personality: {}, userProfile: {} },
      tmp,
      "test-provider",
      "test-model",
      null,
      null,
      null,
      "full",
      "",
    );
    expect(out).toContain('Always address the user as "there"');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
