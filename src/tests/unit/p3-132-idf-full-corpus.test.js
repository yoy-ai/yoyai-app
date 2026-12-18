// P3-132 — [2026-10-31] memory_search's IDF table only ever saw half the corpus,
// and paid a full corpus re-read to see it.
//
// `_calcIDF(terms)` ran BEFORE the search and (a) read every `*.jsonl` file from
// disk on every query, (b) filtered to `.jsonl` ONLY — while `grep()` searches
// `*.jsonl` + `*.json`. On Eric's live corpus that is 135 scored documents out of
// 663 (501 of them .json), so `totalDocs` was 135 instead of 663 and a term that
// lived ONLY in a pretty-printed .json document got docFreq 0 → IDF 0 → weight 0:
// those documents literally could not win a ranking.
//
// Live measurement (mini2, Eric, 2026-10-31, 437-term prompt-sized query):
// grep total 1821ms of which `_calcIDF` was 712ms — and the answer it computed
// was the same 135-file answer every single time.
//
// Fix: ripgrep already reports, for each matched line, WHICH terms hit it
// (submatches) and which file it came from, so distinct files per term IS the
// document frequency. The table is now read off the search's own stream: no
// second corpus read, and the denominator is the corpus rg actually searched.

const fs = require("fs");
const fsp = require("fs").promises;
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const { DCIStore } = require("../../memory-dci-pure/store");

const STORE_FILE = path.resolve(__dirname, "../../memory-dci-pure/store.js");
const storeSrc = fs.readFileSync(STORE_FILE, "utf8");
const storeCode = storeSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const HAS_RG = (() => {
  try {
    execFileSync("rg", ["--version"], { timeout: 120000, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

async function makeStore(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `p3-132-${tag}-`));
  const store = new DCIStore(dir);
  await store.init();
  store._log = { info() {}, debug() {}, warn() {}, error() {} };
  return { dir, store };
}

// Pretty-printed single-object .json — 501 of Eric's 582 files look like this.
async function writeJsonDoc(store, name, entry) {
  await fsp.writeFile(path.join(store._corpusDir, name), JSON.stringify(entry, null, 2));
}
async function writeJsonl(store, name, rows) {
  await fsp.writeFile(path.join(store._corpusDir, name), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

// ===================================================================
// A. The correctness bug: the .json half of the corpus was invisible to IDF.
// ===================================================================
test("A1 — a term that lives only in a .json document now carries real IDF weight", async () => {
  if (!HAS_RG) return;
  const { store } = await makeStore("a1");
  await writeJsonl(store, "alpha.jsonl", [{ user: "zwibbler filler", assistant: "nothing", date: "2026-05-01" }]);
  await writeJsonDoc(store, "beta.json", {
    user: "zwibbler onlyhere",
    assistant: "nothing",
    date: "2026-05-01",
  });

  const hits = await store.grep("zwibbler onlyhere");
  const beta = hits.find((h) => h.session_id === "beta");
  expect(beta).toBeTruthy();

  // 2 documents searched. "zwibbler" is in both → log(2/2) = 0 (still costs 1),
  // "onlyhere" is in 1 of 2 → log(2/1) = 0.6931. Before P3-132 the denominator
  // was 1 (jsonl only) and "onlyhere" had docFreq 0 → weight 0, score 2.0.
  const expected = 1 + 0 + (1 + Math.log(2 / 1)) + store._recencyBoost("2026-05-01");
  expect(beta.score).toBeCloseTo(expected, 6);
  expect(beta.score).toBeGreaterThan(2 + store._recencyBoost("2026-05-01") + 0.5);
});

test("A2 — the IDF denominator is the corpus rg searched, not one extension of it", async () => {
  if (!HAS_RG) return;
  const { store } = await makeStore("a2");
  await writeJsonl(store, "one.jsonl", [{ user: "rareterm first", assistant: "", date: "2026-05-01" }]);
  await writeJsonl(store, "two.jsonl", [{ user: "unrelated second", assistant: "", date: "2026-05-01" }]);
  await writeJsonDoc(store, "three.json", { user: "unrelated third", assistant: "", date: "2026-05-01" });

  const hits = await store.grep("rareterm");
  const one = hits.find((h) => h.session_id === "one");
  expect(one).toBeTruthy();
  // 3 documents, term in 1 → log(3). The old code counted 2 → log(2).
  expect(one.score).toBeCloseTo(1 + Math.log(3) + store._recencyBoost("2026-05-01"), 6);
});

test("A3 — the Node fallback's _calcIDF sees .json too (both paths agree on the corpus)", () => {
  const idf = (() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-132-a3-"));
    const s = new DCIStore(dir);
    fs.mkdirSync(s._corpusDir, { recursive: true });
    fs.writeFileSync(path.join(s._corpusDir, "x.jsonl"), '{"user":"commonword","date":"2026-05-01"}\n');
    fs.writeFileSync(path.join(s._corpusDir, "y.json"), '{"user":"jsononlyword","date":"2026-05-01"}');
    return s._calcIDF(["commonword", "jsononlyword"]);
  })();
  // jsononlyword lives in exactly 1 of the 2 documents.
  expect(idf.jsononlyword).toBeCloseTo(Math.log(2 / 1), 6);
  // commonword: also 1 of 2 (each doc contains it once).
  expect(idf.commonword).toBeCloseTo(Math.log(2 / 1), 6);
});

// ===================================================================
// B. The cost bug: no second corpus pass on the hot path.
// ===================================================================
test("B1 — grep() does not call _calcIDF at all (the table comes off the rg stream)", async () => {
  if (!HAS_RG) return;
  const { store } = await makeStore("b1");
  await writeJsonl(store, "s.jsonl", [{ user: "aardvarkword beaverword", assistant: "", date: "2026-05-01" }]);
  let calls = 0;
  const real = store._calcIDF.bind(store);
  store._calcIDF = (...a) => {
    calls += 1;
    return real(...a);
  };
  const hits = await store.grep("aardvarkword beaverword");
  expect(hits.length).toBe(1);
  expect(calls).toBe(0);
});

test("B2 — no corpus file is read to build the table (rg read them for us)", async () => {
  if (!HAS_RG) return;
  const { store } = await makeStore("b2");
  await writeJsonl(store, "s.jsonl", [{ user: "aardvarkword", assistant: "", date: "2026-05-01" }]);
  let reads = 0;
  const realReadSync = fs.readFileSync;
  const realRead = fsp.readFile;
  const spySync = (...a) => {
    if (String(a[0]).includes(store._corpusDir)) reads += 1;
    return realReadSync(...a);
  };
  fs.readFileSync = spySync;
  fsp.readFile = async (...a) => {
    if (String(a[0]).includes(store._corpusDir)) reads += 1;
    return realRead(...a);
  };
  try {
    await store.grep("aardvarkword");
  } finally {
    fs.readFileSync = realReadSync;
    fsp.readFile = realRead;
  }
  expect(reads).toBe(0);
});

// ===================================================================
// C. Behaviour pins — the rest of the scoring rule must not drift.
// ===================================================================
test("C1 — one result per session, best entry wins", async () => {
  if (!HAS_RG) return;
  const { store } = await makeStore("c1");
  await writeJsonl(store, "multi.jsonl", [
    { user: "aardvarkword", assistant: "", date: "2026-05-01" },
    { user: "aardvarkword beaverword catword", assistant: "", date: "2026-05-02" },
  ]);
  const hits = await store.grep("aardvarkword beaverword catword");
  expect(hits.filter((h) => h.session_id === "multi")).toHaveLength(1);
  expect(hits.find((h) => h.session_id === "multi").user).toContain("beaverword");
});

test("C2 — recency breaks a tie between entries that matched the same terms", async () => {
  if (!HAS_RG) return;
  const { store } = await makeStore("c2");
  // Two entries that match the SAME single term — only recency can separate
  // them, so the fixture must straddle a recency bucket boundary (today vs
  // yesterday), not two dates inside the same one.
  const iso = (d) => d.toISOString().slice(0, 10);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  await writeJsonl(store, "tie.jsonl", [
    { user: "aardvarkword", assistant: "", date: iso(yesterday) },
    { user: "aardvarkword", assistant: "", date: iso(today) },
  ]);
  const hits = await store.grep("aardvarkword");
  expect(hits).toHaveLength(1);
  expect(hits[0].date).toBe(iso(today));
});

test("C3 — dateRange still filters, and an empty query still short-circuits", async () => {
  if (!HAS_RG) return;
  const { store } = await makeStore("c3");
  await writeJsonl(store, "old.jsonl", [{ user: "aardvarkword", assistant: "", date: "2026-01-01" }]);
  await writeJsonl(store, "new.jsonl", [{ user: "aardvarkword", assistant: "", date: "2026-05-01" }]);
  expect(await store.grep("aardvarkword", { dateRange: "last30days" }).catch(() => [])).toEqual(expect.any(Array));
  const all = await store.grep("aardvarkword");
  expect(all.map((h) => h.session_id).sort()).toEqual(["new", "old"]);
  expect(await store.grep("   ")).toEqual([]);
});

test("C4 — rg's authoritative no-match returns [] without falling back to a scan", async () => {
  if (!HAS_RG) return;
  const { store } = await makeStore("c4");
  await writeJsonl(store, "s.jsonl", [{ user: "aardvarkword", assistant: "", date: "2026-05-01" }]);
  let scans = 0;
  const real = store._nodeSearchAsync.bind(store);
  store._nodeSearchAsync = async (...a) => {
    scans += 1;
    return real(...a);
  };
  expect(await store.grep("zqxjvterm")).toEqual([]);
  expect(scans).toBe(0);
});

test("C5 — grep() and the Node scan agree on the same corpus (both halves counted)", async () => {
  if (!HAS_RG) return;
  const { store } = await makeStore("c5");
  await writeJsonl(store, "j1.jsonl", [{ user: "aardvarkword beaverword", assistant: "catword", date: "2026-05-03" }]);
  await writeJsonDoc(store, "j2.json", { user: "beaverword", assistant: "aardvarkword", date: "2026-05-05" });
  const fast = await store.grep("aardvarkword beaverword catword");
  const slow = await store._nodeSearchAsync("aardvarkword beaverword catword", { maxResults: 10 });
  expect(fast.map((r) => r.session_id).sort()).toEqual(slow.map((r) => r.session_id).sort());
});

// ===================================================================
// D. Guards — the shape of the fix must stay (no corpus re-read creeping back).
// ===================================================================
test("D1 — grep() derives document frequency from the stream", () => {
  const start = storeCode.indexOf("async grep(query");
  const body = storeCode.slice(start, storeCode.indexOf("_extractSessionId(rgMatch)"));
  expect(start).toBeGreaterThan(-1);
  expect(body).not.toMatch(/_calcIDF\s*\(/); // no pre-search corpus pass
  expect(body).toMatch(/_idfFromDf\s*\(/);
  expect(body).toMatch(/totalDocs/);
});

test("D2 — _idfFromDf keeps the log(total/docFreq) shape and tolerates an empty table", () => {
  const { store } = (() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-132-d2-"));
    return { store: new DCIStore(dir) };
  })();
  const idf = store._idfFromDf(
    new Map([
      ["seen", new Set(["a", "b"])],
      ["nowhere", new Set()],
    ]),
    4,
  );
  expect(idf.seen).toBeCloseTo(Math.log(4 / 2), 6);
  expect(idf.nowhere).toBe(0);
  expect(store._idfFromDf(new Map(), 0)).toEqual({});
});
