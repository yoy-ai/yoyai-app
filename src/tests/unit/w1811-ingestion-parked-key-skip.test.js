/**
 * W1811 — ingestion-coordinator: background LLM metadata extraction must NOT
 * keep re-probing a key that the cascade already PARKED (terminal quota).
 *
 * Defect (coverage ledger row 1435 part D, 2026-12-10 02:55-03:19 isolated bed):
 *   after a chat turn hit HTTP 429 insufficient_quota on key A and the cascade
 *   failed over to key B, the background knowledge-base ingestion went on
 *   calling key A 57 more times over 16 minutes — no failover, park not honoured.
 *
 * Root cause (read from main de3adc825):
 *   ingestion-coordinator.js called `_selectModel(_config)` with NO
 *   skipEntries, and never consulted park state. selectModel() itself does not
 *   look at park state — only a caller-supplied skipEntries set is honoured.
 *   So a parked entry stayed "selectable" for every background file.
 *
 * Fix under test: processFile() builds a skip set from parked entries and hands
 * it to selectModel; when nothing selectable remains the file is STILL ingested
 * (metadata simply lacks LLM fields).
 *
 * These tests drive the REAL public entry `runBatch()` with the REAL text
 * worker. Only the injected `selectModel` is a recording stub (that is the
 * coordinator's own injection point). They pin behaviour, not source text.
 *
 * First version of this file (18:16) called `coord.processFile(...)`, which is
 * NOT exported — every test failed with "processFile is not a function". That
 * red was a harness error, not evidence of the defect. Rewritten 18:2x.
 */
const test = require("node:test");
const assert = require("node:assert");

const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const ROOT = path.join(__dirname, "..", "..", "..");
const STATE = path.join(ROOT, "src", "runtime", "sdk", "agent-helpers-provider-state.js");

function loadFreshCoordinator() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes(`${path.sep}runtime${path.sep}file-agent${path.sep}`)) delete require.cache[key];
  }
  // literal path on purpose — keeps the file free of security/detect-non-literal-require
  return require("../../runtime/file-agent/ingestion-coordinator.js");
}

function makeTmpTxt(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w1811-ing-"));
  const file = path.join(dir, "note.txt");
  fs.writeFileSync(file, content, "utf8");
  return { dir, file };
}

/** Minimal KnowledgeBase double: every file "needs processing", records are inert. */
function makeKnowledgeBase() {
  const saved = [];
  return {
    saved,
    needsProcessing: () => true,
    prepareRecord: (filePath) => ({
      filename: path.basename(filePath),
      path: filePath,
      type: "txt",
      file_date: "2026-12-10",
      rawText: "",
    }),
    // The coordinator calls knowledgeBase.save(finalRecord, { deferVectors }).
    save: (rec) => {
      saved.push(rec);
      return rec;
    },
    addVectors: () => {},
    storeVectors: () => {},
  };
}

/** A selectModel stub that records its call args and returns whatever `behaviour` says. */
function recordingSelectModel(behaviour) {
  const calls = [];
  const fn = (config, taskText, opts) => {
    calls.push({ config, taskText, opts });
    return behaviour ? behaviour(config, opts) : null;
  };
  fn.calls = calls;
  return fn;
}

/** Run one text file through the real public entry and report what happened. */
async function ingestOne(file, selectModel, config) {
  const coord = loadFreshCoordinator();
  coord.initCoordinator({ selectModel, config, thumbDir: null });
  const kb = makeKnowledgeBase();
  let result;
  let thrown = null;
  try {
    result = await coord.runBatch(
      [file],
      kb,
      () => {},
      undefined,
      () => false,
    );
  } catch (e) {
    thrown = e;
  }
  // runBatch resolves with a tally { processed, skipped, errors, results[] }
  const item = result && Array.isArray(result.results) ? result.results[0] : undefined;
  return { coord, kb, result, item, thrown };
}

test("W1811-0 (control): runBatch ingests a plain text file with a null model and reports no error", async () => {
  const { file, dir } = makeTmpTxt("quarterly report about marble samples\n");
  try {
    const { kb, result, item, thrown } = await ingestOne(
      file,
      recordingSelectModel(() => null),
      { apiKeys: [] },
    );
    assert.strictEqual(thrown, null, "runBatch must not throw: " + (thrown && thrown.message));
    assert.ok(Array.isArray(result.results), "runBatch must resolve with a tally carrying a results array");
    assert.strictEqual(result.results.length, 1, "exactly one file in, exactly one result out");
    assert.strictEqual(item.error, undefined, "no per-file error expected: " + JSON.stringify(item));
    assert.ok(!item.skipped, "file must be processed, not skipped");
    assert.strictEqual(item.success, true, "file must ingest successfully: " + JSON.stringify(item));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("W1811-1: background extraction passes a skipEntries Set to selectModel", async () => {
  const { file, dir } = makeTmpTxt("quarterly report about marble samples\n");
  try {
    const sel = recordingSelectModel(() => null);
    const { item, thrown } = await ingestOne(file, sel, { apiKeys: [] });
    assert.strictEqual(thrown, null, "runBatch must not throw: " + (thrown && thrown.message));
    assert.ok(!item.error, "file must ingest cleanly");
    const llmCalls = sel.calls.filter(
      (c) => typeof c.taskText === "string" && c.taskText.includes("file metadata extractor"),
    );
    assert.strictEqual(llmCalls.length, 1, "metadata extraction must call selectModel exactly once");
    const opts = llmCalls[0].opts || {};
    assert.ok(opts.skipEntries instanceof Set, "must pass a skipEntries Set to selectModel");
    assert.strictEqual(opts.skipEntries.size, 0, "nothing parked -> empty skip set");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("W1811-2: a PARKED (terminal-dead) entry is inside the skip set; the healthy one is not", async () => {
  const { file, dir } = makeTmpTxt("invoice for bespoke joinery\n");
  const state = require(STATE);
  const parked = { provider: "custom", key: "W1811-PARKED-KEY-0001", model: "w1811-m-a" };
  const healthy = { provider: "custom", key: "W1811-HEALTHY-KEY-99", model: "w1811-m-b" };
  try {
    // Park ONLY the first entry — exactly what the cascade does on a terminal quota error.
    state.markEntryTerminal(parked, 60_000);
    assert.ok(state.isEntryTerminalDead(parked), "precondition: parked entry reads as terminal-dead");

    let skipSeen = null;
    const sel = recordingSelectModel((_config, opts) => {
      skipSeen = opts && opts.skipEntries;
      return null;
    });
    const { item, thrown } = await ingestOne(file, sel, { apiKeys: [parked, healthy] });

    assert.strictEqual(thrown, null, "runBatch must not throw: " + (thrown && thrown.message));
    assert.ok(!item.error, "file must still ingest cleanly");
    assert.ok(skipSeen instanceof Set, "selectModel must have received a skipEntries Set");
    assert.ok(skipSeen.has(parked), "PARKED entry must be skipped");
    assert.ok(!skipSeen.has(healthy), "HEALTHY entry must NOT be skipped");
  } finally {
    state.clearEntryTerminal(parked);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("W1811-3: with a parked key and no alternative, the file is STILL ingested (LLM metadata optional)", async () => {
  const { file, dir } = makeTmpTxt("meeting notes about the launch checklist\n");
  const state = require(STATE);
  const parked = { provider: "custom", key: "W1811-ONLY-KEY-0002", model: "w1811-m-c" };
  try {
    state.markEntryTerminal(parked, 60_000);
    const sel = recordingSelectModel(() => {
      throw new Error("No AI provider configured");
    });
    const { result, item, thrown } = await ingestOne(file, sel, { apiKeys: [parked] });

    assert.strictEqual(thrown, null, "runBatch must not throw: " + (thrown && thrown.message));
    assert.strictEqual(result.results.length, 1, "one result for one file");
    assert.ok(!item.error, "an unusable model must not fail the file: " + JSON.stringify(item));
    assert.ok(!item.skipped, "file must be ingested, not skipped");
  } finally {
    state.clearEntryTerminal(parked);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("W1811-4 (regression): a legacy selectModel(config) keeps working (options argument is optional)", async () => {
  const { file, dir } = makeTmpTxt("plain text that should ingest fine\n");
  try {
    const sel = () => null; // legacy signature: reads only `config`
    const { item, thrown } = await ingestOne(file, sel, { apiKeys: [] });
    assert.strictEqual(thrown, null, "runBatch must not throw: " + (thrown && thrown.message));
    assert.ok(item && !item.error, "legacy selectModel signature must keep working");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
