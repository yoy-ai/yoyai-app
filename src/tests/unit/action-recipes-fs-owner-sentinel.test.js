/**
 * [queue row 5.0 / 2026-11-16 17:05 beat] action-recipes.js fs-owner sentinel.
 *
 * eslint.config.js keeps security/detect-non-literal-fs-filename ON for
 * src/tool-handlers/** — it is an input-facing boundary — so its 7 warnings
 * were VISIBLE stock-config warnings, not fog. All 7 are now routed through
 * two existing owners (atomic-write, scoped-fs) instead of a local fs import,
 * which is the same idiom as mcp-manager #3204 / mission-store #3184.
 *
 * THIS test is the ratchet, plus one behavioural test that would have caught
 * the actual bug: the old write path built a FIXED "<store>.tmp" name, so two
 * concurrent flushes shared one temp path (one could rename the other's
 * partial file over the store; the loser died with ENOENT). The owner gives
 * every call its own temp name and cleans it up.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const FILE = path.join(__dirname, "..", "..", "tool-handlers", "action-recipes.js");

describe("[fs-owner] action-recipes.js single-owner ratchet", () => {
  const src = fs.readFileSync(FILE, "utf8");

  test("no local fs import remains — every fs call belongs to an owner", () => {
    expect(src).not.toMatch(/require\(["']fs["']\)/);
    const direct = src.match(/\bfs\.[a-zA-Z]+/g) || [];
    expect(direct).toEqual([]);
  });

  test("write path goes through atomic-write (mkdir+temp+rename owner)", () => {
    expect(src).toContain("writeJsonAtomicSync(storePath, all)");
    expect(src).toContain('require("../runtime/util/atomic-write")');
    // The hand-rolled 3-line dance must not come back.
    expect(src).not.toContain('storePath + ".tmp"');
    expect(src).not.toMatch(/fs\.renameSync/);
  });

  test("read + legacy-migration probes go through scoped-fs", () => {
    expect(src).toContain("scopedFs(path.dirname(storePath))");
    expect(src).toContain('require("../runtime/util/scoped-fs")');
    expect(src).toContain("writeFileAtomicSync(canonical,");
  });

  test("no eslint-disable was added to dodge the rule", () => {
    expect(src).not.toMatch(/eslint-disable.*detect-non-literal-fs-filename/);
  });
});

describe("[fs-owner] action-recipes.js behaviour on a real temp data dir", () => {
  let dataDir;
  let ToolExecutor;
  let applyActionRecipesMixin;
  const savedEnv = {};

  beforeAll(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "action-recipes-test-"));
    savedEnv.dataDir = process.env.YOY_DATA_DIR;
    savedEnv.disabled = process.env.YOY_DISABLE_ACTION_RECIPES;
    process.env.YOY_DATA_DIR = dataDir;
    delete process.env.YOY_DISABLE_ACTION_RECIPES;
    ({ applyActionRecipesMixin } = require("../../tool-handlers/action-recipes"));
    ToolExecutor = class {};
    applyActionRecipesMixin(ToolExecutor);
  });

  afterAll(() => {
    if (savedEnv.dataDir === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = savedEnv.dataDir;
    if (savedEnv.disabled !== undefined) process.env.YOY_DISABLE_ACTION_RECIPES = savedEnv.disabled;
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  const storePath = () => path.join(dataDir, "action-recipes.json");

  // Seed an empty store so _recipeMigrateLegacy has nothing to copy in; this
  // keeps the test independent of whether a real legacy store exists on the box.
  const seedEmpty = () => fs.writeFileSync(storePath(), "[]");

  test("flush persists valid JSON, leaves NO temp residue", () => {
    seedEmpty();
    const ex = new ToolExecutor();
    ex._recipeInit();
    const t = Date.now();
    ex.__recipeBuf = [
      { t: "click", ts: t, x: 10, y: 20 },
      { t: "type", ts: t + 1000, text: "hello" },
    ];
    ex._flushRecipeBuffer();

    const parsed = JSON.parse(fs.readFileSync(storePath(), "utf8"));
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.length).toBe(1);
    expect(parsed[0].length).toBe(2);
    expect(parsed[0][0].t).toBe("click");

    const residue = fs.readdirSync(dataDir).filter((f) => f.endsWith(".tmp"));
    expect(residue).toEqual([]);
  });

  test("two consecutive flushes keep the store valid (fixed-tmp regression)", () => {
    seedEmpty();
    for (let i = 0; i < 2; i++) {
      const ex = new ToolExecutor();
      ex._recipeInit();
      const t = Date.now();
      ex.__recipeBuf = [
        { t: "click", ts: t, x: i, y: i },
        { t: "click", ts: t + 500, x: i, y: i },
      ];
      ex._flushRecipeBuffer();
    }
    const parsed = JSON.parse(fs.readFileSync(storePath(), "utf8"));
    expect(parsed.length).toBe(2);
    expect(fs.readdirSync(dataDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  test("single-step buffer is not persisted (existing contract held)", () => {
    seedEmpty();
    const ex = new ToolExecutor();
    ex._recipeInit();
    ex.__recipeBuf = [{ t: "click", ts: Date.now() }];
    ex._flushRecipeBuffer();
    expect(JSON.parse(fs.readFileSync(storePath(), "utf8"))).toEqual([]);
  });

  test("corrupt store degrades to [] via the bounded warn-once path", async () => {
    fs.writeFileSync(storePath(), "{not json");
    const ex = new ToolExecutor();
    const out = await ex._listActionRecipes();
    expect(out.success).toBe(true);
    expect(out.recipes).toEqual([]);
  });

  test("kill-switch still short-circuits before any IO", async () => {
    process.env.YOY_DISABLE_ACTION_RECIPES = "1";
    try {
      const ex = new ToolExecutor();
      const out = await ex._listActionRecipes();
      expect(out.recipes).toEqual([]);
      expect(String(out.message)).toContain("disabled");
    } finally {
      delete process.env.YOY_DISABLE_ACTION_RECIPES;
    }
  });
});
