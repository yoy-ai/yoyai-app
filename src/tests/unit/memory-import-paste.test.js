// memory-import-paste.test.js — [P1 memory paste lane 2026-12-12]
// Contract: the Memory tab can take a pasted memory snapshot (the Muse / Claude /
// Gemini "copy prompt -> paste the result" flow) without a file, split it into one
// memory per fact, and never write the same fact twice.
//
// Runs the REAL module (src/ipc/memory-import-handlers.js) against an isolated
// temp data root. Electron is stubbed through Module._load exactly like the
// existing probes; the live profile is never touched.
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { createHash } = require("crypto");

const SRC = path.resolve(__dirname, "../../ipc/memory-import-handlers.js");
const { register } = require(SRC);

const __origLoad = Module._load;
const electronStub = {
  app: { getPath: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
};
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronStub;
  return __origLoad.call(this, request, parent, isMain);
};

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-paste-"));
  const handlers = {};
  register(
    {
      handle: (ch, fn) => {
        handlers[ch] = fn;
      },
    },
    { mainWindow: null, DATA_DIR: dir, getPath: (name, d) => path.join(d || dir, name), memorySystem: null },
  );
  const lt = path.join(dir, "profile", "memories", "dci", "long-term");
  const md = () => {
    try {
      return fs
        .readdirSync(lt)
        .filter((f) => f.endsWith(".md"))
        .sort();
    } catch (_) {
      return [];
    }
  };
  return {
    dir,
    handlers,
    lt,
    md,
    bodies: () => md().map((f) => fs.readFileSync(path.join(lt, f), "utf8")),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

// The shape Muse, Claude and Gemini all hand the user today: "## Section" headings
// and "- one fact per bullet".
const SNAPSHOT = [
  "## Identity",
  "- The user's name is Alex Chan.",
  "- The user lives in Sydney, Australia.",
  "- The user speaks Cantonese at home.",
  "",
  "## Tools & environment",
  "- The user works on a Mac with VS Code.",
  "- The user prefers Telegram for quick check-ins.",
  "",
  "## Anything else durable",
  "- The user's sister is called Mei.",
  "- (inferred) The user probably drinks filter coffee.",
].join("\n");

// Claude's own official export shape: "[date saved] - memory content".
const DATED = [
  "[2026-03-02] - The user wants blunt answers first, context after.",
  "[2026-05-11] - The user runs a joinery business in Sydney.",
  "The user reviews PRs personally before launch.",
].join("\n");

describe("memory-import-paste — the paste lane", () => {
  afterAll(() => {
    Module._load = __origLoad;
  });

  test("PASTE-1: the channel exists and is a function", () => {
    const h = harness();
    try {
      expect(typeof h.handlers["import-memory-paste"]).toBe("function");
    } finally {
      h.cleanup();
    }
  });

  test("PASTE-2: a Muse/Claude/Gemini snapshot becomes ONE memory per bullet (7 facts -> 7 files)", async () => {
    const h = harness();
    try {
      const r = await h.handlers["import-memory-paste"]({}, { text: SNAPSHOT, source: "muse" });
      expect(r.success).toBe(true);
      expect(r.imported).toBe(7);
      const files = h.md();
      expect(files).toHaveLength(7);
      const joined = h.bodies().join("\n");
      for (const fact of [
        "The user's name is Alex Chan.",
        "The user lives in Sydney, Australia.",
        "The user works on a Mac with VS Code.",
        "The user prefers Telegram for quick check-ins.",
        "The user's sister is called Mei.",
        "(inferred) The user probably drinks filter coffee.",
      ])
        expect(joined).toContain(fact);
      // A heading is a section label, never a memory of its own.
      expect(joined).not.toMatch(/# Imported from[^\n]*\n[\s\S]{0,160}## Identity/);
    } finally {
      h.cleanup();
    }
  });

  test("PASTE-3: every bullet carries its section as a tag so the agent can tell work from family", async () => {
    const h = harness();
    try {
      await h.handlers["import-memory-paste"]({}, { text: SNAPSHOT, source: "claude" });
      const bodies = h.bodies();
      const sister = bodies.find((b) => b.includes("sister is called Mei"));
      const tools = bodies.find((b) => b.includes("VS Code"));
      expect(sister).toMatch(/Anything else durable/);
      expect(tools).toMatch(/Tools & environment/);
    } finally {
      h.cleanup();
    }
  });

  test("PASTE-4: Claude's dated export shape works too ('[date] - fact' and bare lines)", async () => {
    const h = harness();
    try {
      const r = await h.handlers["import-memory-paste"]({}, { text: DATED, source: "claude" });
      expect(r.imported).toBe(3);
      const joined = h.bodies().join("\n");
      expect(joined).toContain("The user wants blunt answers first, context after.");
      expect(joined).toContain("The user reviews PRs personally before launch.");
    } finally {
      h.cleanup();
    }
  });

  test("PASTE-5: pasting the same snapshot twice writes nothing the second time (content-hash dedupe)", async () => {
    const h = harness();
    try {
      const r1 = await h.handlers["import-memory-paste"]({}, { text: SNAPSHOT, source: "muse" });
      const r2 = await h.handlers["import-memory-paste"]({}, { text: SNAPSHOT, source: "muse" });
      expect(r1.imported).toBe(7);
      expect(r2.success).toBe(true);
      expect(r2.imported).toBe(0);
      expect(r2.skipped).toBe(7);
      expect(h.md()).toHaveLength(7);
    } finally {
      h.cleanup();
    }
  });

  test("PASTE-6: a mixed re-paste imports only the new facts", async () => {
    const h = harness();
    try {
      await h.handlers["import-memory-paste"]({}, { text: SNAPSHOT, source: "muse" });
      const next = SNAPSHOT + "\n- The user just moved to Melbourne.";
      const r = await h.handlers["import-memory-paste"]({}, { text: next, source: "muse" });
      expect(r.imported).toBe(1);
      expect(r.skipped).toBe(7);
      expect(h.md()).toHaveLength(8);
    } finally {
      h.cleanup();
    }
  });

  test("PASTE-7: dryRun previews the count and writes NOTHING", async () => {
    const h = harness();
    try {
      const r = await h.handlers["import-memory-paste"]({}, { text: SNAPSHOT, source: "muse", dryRun: true });
      expect(r.success).toBe(true);
      expect(r.imported).toBe(7);
      expect(Array.isArray(r.preview)).toBe(true);
      expect(r.preview).toHaveLength(7);
      expect(h.md()).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });

  test("PASTE-8: a prompt is exported for the UI 'Copy prompt' button, and it asks for the portable shape", () => {
    const exp = require(SRC);
    expect(typeof exp.MEMORY_EXPORT_PROMPT).toBe("string");
    expect(exp.MEMORY_EXPORT_PROMPT.length).toBeGreaterThan(200);
    expect(exp.MEMORY_EXPORT_PROMPT).toMatch(/third person/i);
    expect(exp.MEMORY_EXPORT_PROMPT).toMatch(/## Identity/);
  });

  test("PASTE-9: hostile input is refused, never written", async () => {
    const h = harness();
    try {
      expect((await h.handlers["import-memory-paste"]({}, { text: "", source: "muse" })).success).toBe(false);
      expect((await h.handlers["import-memory-paste"]({}, { source: "muse" })).success).toBe(false);
      const blank = "## Identity\n\n## Tools\n";
      expect((await h.handlers["import-memory-paste"]({}, { text: blank, source: "muse" })).success).toBe(false);
      // Fences and a preamble around the snapshot are tolerated, the facts still land.
      const fenced = "Here you go:\n```\n" + SNAPSHOT + "\n```";
      const r = await h.handlers["import-memory-paste"]({}, { text: fenced, source: "muse" });
      expect(r.success).toBe(true);
      expect(r.imported).toBe(7);
      expect(h.md()).toHaveLength(7);
    } finally {
      h.cleanup();
    }
  });

  // [PASTE-11/12 2026-12-12] Some tools hand back a JSON object instead of prose
  // (Ditto's "paste into any LLM" shape). Before this, such a paste was treated
  // as plain text: most lines were dropped and the few that survived were raw
  // JSON fragments written into memory as "facts".
  const DITTO_JSON = [
    "Here is my memory export:",
    "```json",
    "{",
    '  "vendor": "paste",',
    '  "memories": [',
    '    {"prompt": "tone", "response": "The user wants short direct answers.", "timestamp": "2026-07-16T12:00:00Z"},',
    '    {"prompt": "project", "response": "The user builds YOY, a personal AI assistant."},',
    '    {"prompt": "review habit", "response": "The user reviews pull requests daily."}',
    "  ]",
    "}",
    "```",
  ].join("\n");

  test("PASTE-11: a JSON paste (memories[{prompt,response}]) becomes one memory per response, never raw JSON", async () => {
    const h = harness();
    const r = await h.handlers["import-memory-paste"]({}, { text: DITTO_JSON, source: "ditto", dryRun: true });
    expect(r.success).toBe(true);
    expect(r.imported).toBe(3);
    expect(r.preview).toContain("The user wants short direct answers.");
    expect(r.preview).toContain("The user builds YOY, a personal AI assistant.");
    expect(r.preview).toContain("The user reviews pull requests daily.");
    for (const p of r.preview) {
      expect(p).not.toMatch(/"prompt"/);
      expect(p).not.toMatch(/[{}]/);
    }
  });

  test("PASTE-12: a JSON paste whose object is invalid falls back to prose parsing instead of throwing", async () => {
    const h = harness();
    const broken = ["```json", '{ "memories": [ {"response": "The user likes tea." }, ] }', "```"].join("\n");
    const r = await h.handlers["import-memory-paste"]({}, { text: broken, source: "ditto", dryRun: true });
    // Not a crash, and not a fake success: either it parses nothing, or it parses prose — never raw JSON.
    expect(r.success === false || Array.isArray(r.preview)).toBe(true);
    if (r.success && r.preview) {
      for (const p of r.preview) expect(p).not.toMatch(/[\"{}]/);
    }
  });

  test("PASTE-10: the dedupe key is the normalised fact, so a copy-pasted ID cannot collide or be forged by the caller", async () => {
    const h = harness();
    try {
      const mod = require(SRC);
      expect(typeof mod._contentHash).toBe("function");
      const a = mod._contentHash("  The user lives in Sydney.  \n");
      const b = mod._contentHash("The user lives in Sydney.");
      expect(a).toBe(b);
      expect(a).toMatch(/^[0-9a-f]{16,64}$/);
      expect(mod._contentHash("The user lives in Melbourne.")).not.toBe(a);
    } finally {
      h.cleanup();
    }
  });
});
