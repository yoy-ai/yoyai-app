const fs = require("fs");
const os = require("os");
const path = require("path");
const { installSkill } = require("../../mcp/skill-installer");

describe("MCP Skills P0 installer contract", () => {
  let root;
  let localSkill;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-mcp-p0-test-"));
    fs.mkdirSync(path.join(root, "config"), { recursive: true });
    localSkill = path.join(root, "local-skill");
    fs.mkdirSync(localSkill, { recursive: true });
    fs.writeFileSync(path.join(localSkill, "index.js"), "module.exports = {};");
    fs.writeFileSync(path.join(root, "config", "plugin-slots.json"), JSON.stringify({ maxSlots: 1, skills: {} }));
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("keeps arbitrary local sources unverified and returns runtime config", () => {
    const result = installSkill({ instance: root, local: localSkill, name: "safe-skill" });
    expect(result.success).toBe(true);
    expect(result.mcpConfig).toBeTruthy();
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, "Extensions", "safe-skill", "yoy-plugin.json"), "utf8"),
    );
    expect(manifest.verified).toBe(false);
    expect(manifest.provenance.source).toBe("unverified external source");
  });

  it("enforces the configured active skill limit", () => {
    installSkill({ instance: root, local: localSkill, name: "first-skill" });
    expect(() => installSkill({ instance: root, local: localSkill, name: "second-skill" })).toThrow(
      /Max 1 active skills/,
    );
  });
});
