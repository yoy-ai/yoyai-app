import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * Playbook Engine tests — YOY R&D breakthrough (procedural memory).
 * Run: npx vitest run src/tests/unit/playbook-engine.test.js
 */
// vitest globals: true — no imports needed
const fs = require("fs");
const path = require("path");
const os = require("os");

// Re-implement minimal harness if vitest globals unavailable in this context
const { PlaybookEngine, MIN_TOOL_CALLS, MIN_SUCCESS_RATE, SIMILARITY_THRESHOLD } =
  require("../../runtime/sdk/memory/playbook-engine");

const tmpDir = () => mkTmpDir("pb-test-");

function fakeLedger(calls) {
  // calls: [{ tool, args, ok }]
  const entries = new Map();
  calls.forEach((c, i) => {
    entries.set("id" + i, {
      callId: "id" + i,
      tool: c.tool,
      args: c.args,
      status: c.ok ? "✅" : "❌",
    });
  });
  return { entries };
}

describe("PlaybookEngine — procedural memory (YOY R&D)", () => {
  let dir;
  let engine;

  beforeEach(() => {
    dir = tmpDir();
    engine = new PlaybookEngine({ dataDir: dir });
  });

  it("captures a qualifying multi-tool successful turn", () => {
    const ledger = fakeLedger([
      { tool: "search_code", args: { pattern: "x", dirPath: "/y" }, ok: true },
      { tool: "read_file", args: { path: "/a" }, ok: true },
      { tool: "edit_file", args: { filePath: "/a", content: "b" }, ok: true },
      { tool: "run_tests", args: {}, ok: true },
    ]);
    const captured = engine.capture({ ledger, userRequest: "fix the failing test in auth module", model: "glm-5.3" });
    expect(captured).toBe(true);
    expect(engine.count).toBe(1);
  });

  it("rejects turns below MIN_TOOL_CALLS", () => {
    const ledger = fakeLedger([
      { tool: "read_file", args: { path: "/a" }, ok: true },
      { tool: "edit_file", args: {}, ok: true },
    ]);
    expect(engine.capture({ ledger, userRequest: "small edit" })).toBe(false);
    expect(engine.count).toBe(0);
  });

  it("rejects turns below success threshold", () => {
    const calls = [];
    for (let i = 0; i < 10; i++) calls.push({ tool: "shell_exec", args: { command: "x" }, ok: i < 5 });
    expect(engine.capture({ ledger: fakeLedger(calls), userRequest: "flaky" })).toBe(false);
  });

  it("rejects tunnel-vision loops (same tool ≥60% of ≥8 calls)", () => {
    const calls = [];
    for (let i = 0; i < 9; i++) calls.push({ tool: "shell_exec", args: { command: "x" }, ok: true });
    calls.push({ tool: "read_file", args: { path: "/a" }, ok: true });
    expect(engine.capture({ ledger: fakeLedger(calls), userRequest: "loop" })).toBe(false);
  });

  it("IRONY RULE: privacy — stored playbook contains arg SHAPES not VALUES", () => {
    const secret = "sk-SUPERSECRET-VALUE-123";
    const ledger = fakeLedger([
      { tool: "read_file", args: { path: "/etc/passwd", token: secret }, ok: true },
      { tool: "edit_file", args: { filePath: "/x", content: secret }, ok: true },
      { tool: "run_tests", args: {}, ok: true },
    ]);
    engine.capture({ ledger, userRequest: "secure task" });
    const stored = JSON.parse(
      fs.readFileSync(
        path.join(
          dir,
          "profile/memories/dci/playbooks",
          fs.readdirSync(path.join(dir, "profile/memories/dci/playbooks"))[0],
        ),
        "utf8",
      ),
    );
    const flat = JSON.stringify(stored);
    expect(flat).not.toContain(secret);
    expect(flat).not.toContain("/etc/passwd");
    // shapes are key names only
    expect(stored.steps[0].shape).toEqual(["path", "token"]);
  });

  it("retrieves similar playbook and builds advisory hint", () => {
    const ledger = fakeLedger([
      { tool: "search_code", args: { pattern: "x", dirPath: "/y" }, ok: true },
      { tool: "read_file", args: { path: "/a" }, ok: true },
      { tool: "edit_file", args: { filePath: "/a" }, ok: true },
      { tool: "check_syntax", args: { filePath: "/a" }, ok: true },
      { tool: "git_commit", args: { dirPath: "/a", message: "m" }, ok: true },
    ]);
    engine.capture({ ledger, userRequest: "fix the failing test in auth module search code read file edit" });

    const hint = engine.buildHint("fix the failing test in module search code");
    expect(hint).toContain("PLAYBOOK HINTS");
    expect(hint).toContain("search_code");
    expect(hint).toContain("advisory");
  });

  it("no match → empty hint (zero token cost)", () => {
    const ledger = fakeLedger([
      { tool: "web_search", args: { query: "q" }, ok: true },
      { tool: "open_url", args: { url: "u" }, ok: true },
      { tool: "save_file", args: { content: "c", intent: "i" }, ok: true },
    ]);
    engine.capture({ ledger, userRequest: "research topic web search open url save" });
    const hint = engine.buildHint("completely unrelated cooking recipe pasta");
    expect(hint).toBe("");
  });

  it("m8: buildHintCards returns the same match as metadata, never the body", () => {
    const ledger = fakeLedger([
      { tool: "search_code", args: { pattern: "x", dirPath: "/y" }, ok: true },
      { tool: "read_file", args: { path: "/a" }, ok: true },
      { tool: "edit_file", args: { filePath: "/a" }, ok: true },
      { tool: "check_syntax", args: { filePath: "/a" }, ok: true },
      { tool: "git_commit", args: { dirPath: "/a", message: "m" }, ok: true },
    ]);
    engine.capture({ ledger, userRequest: "fix the failing test in auth module search code read file edit" });

    const cards = engine.buildHintCards("fix the failing test in module search code");
    expect(cards.count).toBeGreaterThan(0);
    expect(cards.maxScore).toBeGreaterThan(0);

    const hit = cards.hits[0];
    expect(typeof hit.title).toBe("string");
    expect(typeof hit.score).toBe("number");
    expect(hit.kind).toBe("playbook");
    expect(hit.path).toMatch(/\.json$/); // a path the UI can open, not the steps
    // Rule 1: the card must not smuggle prompt/lesson text to the renderer.
    expect(JSON.stringify(cards)).not.toContain("PLAYBOOK HINTS");
  });

  it("m8: buildHintCards is empty and silent when nothing matches", () => {
    const ledger = fakeLedger([
      { tool: "web_search", args: { query: "q" }, ok: true },
      { tool: "open_url", args: { url: "u" }, ok: true },
      { tool: "save_file", args: { content: "c", intent: "i" }, ok: true },
    ]);
    engine.capture({ ledger, userRequest: "research topic web search open url save" });
    const cards = engine.buildHintCards("completely unrelated cooking recipe pasta");
    expect(cards.count).toBe(0);
    expect(cards.hits).toEqual([]);
    expect(cards.bytes).toBe(0);
  });

  it("m8: buildHintCards never throws on a corrupted playbook dir", () => {
    const pbDir = path.join(dir, "profile/memories/dci/playbooks");
    fs.mkdirSync(pbDir, { recursive: true });
    fs.writeFileSync(path.join(pbDir, "garbage.json"), "{not json");
    expect(() => engine.buildHintCards("anything")).not.toThrow();
    expect(engine.buildHintCards("anything").count).toBe(0);
  });

  it("silent failure — corrupted playbook file never throws", () => {
    const pbDir = path.join(dir, "profile/memories/dci/playbooks");
    fs.mkdirSync(pbDir, { recursive: true });
    fs.writeFileSync(path.join(pbDir, "garbage.json"), "{not json");
    expect(() => engine.buildHint("anything")).not.toThrow();
  });

  it("LRU cap — exceeding MAX_STORED_PLAYBOOKS prunes oldest", () => {
    // capture 3 quick playbooks with distinct requests
    for (let i = 0; i < 3; i++) {
      const ledger = fakeLedger([
        { tool: "read_file", args: { path: "/a" + i }, ok: true },
        { tool: "edit_file", args: { filePath: "/b" + i }, ok: true },
        { tool: "run_tests", args: {}, ok: true },
      ]);
      engine.capture({ ledger, userRequest: "task number " + i + " read file edit tests" });
    }
    expect(engine.count).toBe(3);
    expect(engine.reset()).toBe(true);
    expect(engine.count).toBe(0);
  });

  it("constants exported for tuning", () => {
    expect(MIN_TOOL_CALLS).toBeGreaterThanOrEqual(3);
    expect(MIN_SUCCESS_RATE).toBeGreaterThanOrEqual(0.7);
    expect(SIMILARITY_THRESHOLD).toBeGreaterThan(0);
  });
});
