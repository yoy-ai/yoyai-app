/**
 * w1110-a132 — stage-stats parse-failure observability.
 *
 * Before A132, `loadStageEntries` swallowed every unreadable JSONL row, so a writer
 * schema drift / truncated file produced an empty stage summary that was impossible
 * to tell apart from "the writer never ran". These pins lock the observable contract:
 *   P1 corrupt rows are skipped, valid rows survive (behaviour unchanged)
 *   P2 the counter increments per bad row (module scope, survives calls)
 *   P3 warning is printed exactly once per process, not once per call
 *   P4 the warn text names the consequence
 *   P5 the caught value is never inspected (hostile getter must not re-throw)
 *   P6 the r139-pinned export statement is untouched, probe lives on the function
 *
 * Runs under both `node <file>` and `npx vitest run <file>`.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const describeFn = typeof describe === "function" ? describe : (_n, fn) => fn();
const itFn = typeof it === "function" ? it : (_n, fn) => fn();

const SRC = path.resolve(__dirname, "../../ai/stage-stats-lib.js");

function withFakeHome(rowsByFile, fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "a132-home-"));
  const dir = path.join(home, "yoyai", "qa", "token-stats");
  fs.mkdirSync(dir, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(dir, today + ".jsonl"), rowsByFile.join("\n"), "utf8");
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    return fn();
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function freshLib() {
  delete require.cache[require.resolve(SRC)];
  return require(SRC);
}

function captureWarn(fn) {
  const seen = [];
  const orig = console.warn;
  console.warn = (...args) => seen.push(args.join(" "));
  try {
    fn();
  } finally {
    console.warn = orig;
  }
  return seen;
}

const goodRow = (ms) =>
  JSON.stringify({
    stages: { recallStart: 1000, recallDone: 1000 + ms, gsStart: 1000, gsDone: 1500 + ms },
  });

describeFn("W1110-A132 stage-stats parse-failure observability", () => {
  itFn("P1: corrupt rows are skipped, valid rows still load", () => {
    const lib = freshLib();
    lib.loadStageEntries.resetParseFailureCount();
    const entries = withFakeHome([goodRow(50), "{not json", goodRow(70), "[1,2"], () => lib.loadStageEntries(1));
    if (entries.length !== 2) throw new Error(`expected 2 valid entries, got ${entries.length}`);
    if (lib.loadStageEntries.getParseFailureCount() !== 2)
      throw new Error(`expected 2 failures, got ${lib.loadStageEntries.getParseFailureCount()}`);
  });

  itFn("P2: counter accumulates at module scope across calls", () => {
    const lib = freshLib();
    lib.loadStageEntries.resetParseFailureCount();
    withFakeHome(["{bad"], () => lib.loadStageEntries(1));
    const afterFirst = lib.loadStageEntries.getParseFailureCount();
    withFakeHome(["{bad", "{also bad"], () => lib.loadStageEntries(1));
    const afterSecond = lib.loadStageEntries.getParseFailureCount();
    if (afterFirst !== 1) throw new Error(`first call counter should be 1, got ${afterFirst}`);
    if (afterSecond !== 3) throw new Error(`after two calls counter should be 3, got ${afterSecond}`);
  });

  itFn("P3: warn fires once per process, not once per call", () => {
    const lib = freshLib();
    lib.loadStageEntries.resetParseFailureCount();
    const warns = captureWarn(() => {
      withFakeHome([goodRow(10), "{bad", "{bad2"], () => lib.loadStageEntries(1));
      withFakeHome(["{bad3", "{bad4"], () => lib.loadStageEntries(1));
    });
    const stageWarns = warns.filter((w) => w.includes("[stage-stats]"));
    if (stageWarns.length !== 1)
      throw new Error(`expected exactly 1 warn for the whole process, got ${stageWarns.length}`);
    if (lib.loadStageEntries.getParseFailureCount() !== 4)
      throw new Error(`counter should still count all 4, got ${lib.loadStageEntries.getParseFailureCount()}`);
  });

  itFn("P4: warn text states the consequence", () => {
    const lib = freshLib();
    lib.loadStageEntries.resetParseFailureCount();
    const warns = captureWarn(() => withFakeHome(["{bad"], () => lib.loadStageEntries(1)));
    const text = warns.find((w) => w.includes("[stage-stats]")) || "";
    if (!text.includes("understated") || !text.includes("counted"))
      throw new Error(`warn text must name the consequence, got: ${text}`);
  });

  itFn("P5: caught value is never inspected — hostile getter cannot re-throw", () => {
    // JSON.parse throws a SyntaxError we cannot make hostile, so assert by source:
    // the catch block must not reference the caught binding at all.
    const src = fs.readFileSync(SRC, "utf8");
    const block = src.slice(
      src.indexOf("stageStatsParseFailures += 1") - 200,
      src.indexOf("stageStatsParseFailures += 1") + 600,
    );
    if (/catch\s*\(\s*(\w+)\s*\)\s*\{[^}]*\1\./.test(block))
      throw new Error("catch block reads a property off the caught value — hostile getter risk");
    // The binding name is not the contract — not inspecting the value is. `_`
    // and a descriptive `err` are both safe while the value is never read, so
    // only require that a binding exists (the check above forbids reading it).
    if (!/catch\s*\(\s*\w+\s*\)/.test(block)) throw new Error("expected a catch binding on the parse-failure path");
  });

  itFn("P6: r139-pinned export line intact; probe hangs off the function", () => {
    const src = fs.readFileSync(SRC, "utf8");
    const pinned = "module.exports = { STAGE_SPANS, computeStageStats, loadStageEntries, stageStatsLine };";
    if (!src.includes(pinned)) throw new Error("r139 export pin broken");
    const lib = freshLib();
    if (typeof lib.loadStageEntries.getParseFailureCount !== "function")
      throw new Error("probe getter missing from loadStageEntries");
    if (typeof lib.loadStageEntries.resetParseFailureCount !== "function")
      throw new Error("probe reset missing from loadStageEntries");
  });

  itFn("P7: empty / missing files still yield an empty list with zero failures", () => {
    const lib = freshLib();
    lib.loadStageEntries.resetParseFailureCount();
    const entries = withFakeHome([], () => lib.loadStageEntries(1));
    if (entries.length !== 0) throw new Error(`expected 0 entries, got ${entries.length}`);
    if (lib.loadStageEntries.getParseFailureCount() !== 0)
      throw new Error("blank file must not be counted as a parse failure");
  });
});
