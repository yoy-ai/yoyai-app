/**
 * W1110-A56 pins — memory-import-handlers.js silent-catch comment-only sentinel alignment
 * Lane: fix/memory-import-silent-catch-w1110  (base main 6632d94b4)
 * Nature: ZERO behaviour change. 4 catches were intentional degrade-and-continue
 * but lacked auditor vocabulary. Pins lock the sentinels AND the behaviours.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const SRC = path.resolve(__dirname, "../../ipc/memory-import-handlers.js");
const src = fs.readFileSync(SRC, "utf8");
const REPO = path.resolve(__dirname, "../../..");

function makeHarness(dataDir) {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
  };
  const getPath = (kind, d) => path.join(d || dataDir, kind === "memoryContext" ? "memory" : kind);
  const deps = {
    mainWindow: {},
    DATA_DIR: dataDir,
    getPath,
    memorySystem: null,
  };
  const { register } = require(SRC);
  register(ipcMain, deps);
  return handlers;
}

describe("W1110-A56 memory-import-handlers silent-catch pins", () => {
  test("A56-1 four sentinel comments present (anti-neutering)", () => {
    const mustContain = [
      "optional: electron app unavailable outside main (unit tests / CLI) — the DATA_DIR fallback path below is the expected degrade",
      "optional: corrupt/unreadable legacy registry — starting from {} unions new entries instead of failing the whole import",
      "optional: unreadable/corrupt warm memory file — skipped so search continues over remaining files",
      "optional: unreadable/corrupt warm file — skipped so remaining files still summarize and archive",
    ];
    for (const s of mustContain) expect(src).toContain(s);
  });

  test("A56-2 census-zero for this file (no bare/silent catches remain)", () => {
    const out = execFileSync("node", [path.join(REPO, "scripts/audit-silent-catch.cjs")], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 120000,
    });
    expect(out).not.toMatch(/memory-import-handlers\.js:\d+/);
  });

  test("A56-3 search-memories skips corrupt file, still returns good results (L406 behaviour)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "a56-search-"));
    const warm = path.join(dir, "memory", "warm");
    fs.mkdirSync(warm, { recursive: true });
    fs.writeFileSync(path.join(warm, "good.json"), JSON.stringify({ message: "alpha finding", date: "2026-11-10" }));
    fs.writeFileSync(path.join(warm, "bad.json"), "{corrupt json!!");
    const handlers = makeHarness(dir);
    const res = await handlers["search-memories"](null, { query: "alpha" });
    expect(Array.isArray(res.results)).toBe(true);
    expect(res.results).toHaveLength(1);
    expect(res.results[0].message).toContain("alpha finding");
    // corrupt file must not surface as an error — degrade contract
    expect(res.error).toBeUndefined();
  });

  test("A56-4 summarize-memories skips corrupt file, still archives good one (L437 behaviour)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "a56-sum-"));
    const warm = path.join(dir, "memory", "warm");
    fs.mkdirSync(warm, { recursive: true });
    fs.writeFileSync(
      path.join(warm, "good.json"),
      JSON.stringify({ message: "beta note", date: "2026-11-10", importance: 2 }),
    );
    fs.writeFileSync(path.join(warm, "bad.json"), "{corrupt json!!");
    const handlers = makeHarness(dir);
    const res = await handlers["summarize-memories"]();
    expect(res.success).toBe(true);
    expect(res.summarized).toBe(1); // corrupt skipped, good summarized — NOT zero, NOT throw
    const archive = path.join(dir, "memory", "archive");
    expect(fs.existsSync(path.join(archive, "good.json"))).toBe(true);
    expect(fs.existsSync(path.join(warm, "good.json"))).toBe(false); // moved
    expect(fs.existsSync(path.join(warm, "bad.json"))).toBe(true); // corrupt left in place
  });

  test("A56-5 syntax floor — file parses", () => {
    execFileSync("node", ["--check", SRC], { timeout: 120000, stdio: "pipe" });
  });
});
