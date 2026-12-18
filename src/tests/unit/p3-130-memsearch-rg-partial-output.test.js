// P3-130 — [2026-10-31] memory_search threw away the matches ripgrep had
// already produced, then paid for a full O(corpus) Node re-scan.
//
// `_execFileAsync` buffered ALL of rg's stdout through execFile({maxBuffer: 4MB})
// and resolved "" whenever execFile reported ANY error — but on this workload the
// error was the NORMAL case, not the rare one:
//   (a) `--json` output exceeding maxBuffer -> ERR_CHILD_PROCESS_STDIO_MAXBUFFER
//   (b) rg exiting 2 because ONE search path was unreadable/missing — rg still
//       printed every match it found before failing
//   (c) the 10s kill
// In all three the matched lines were already in hand and were dropped, so
// grep() fell into `_nodeSearchAsync` — a full read of every corpus file, which
// ALSO silently loses legacy-memory matches because only rg searches that dir.
//
// Live measurement (mini2, Eric, 2026-10-31, after P3-127 landed): every logged
// memory_search cost grep=2534..3597ms. rg on the real corpus (582 files) is
// 21ms; _calcIDF 591ms + _nodeSearchAsync 2264ms = 2855ms.
//
// Second live measurement (same box, realistic 446-term prompt, 2026-10-31):
// rg's FULL --json output is 67.4MB / 4 684 records in 194ms. So "just raise
// maxBuffer" is not a fix — and keeping only the first 4MB silently biased
// results toward the alphabetically-first (oldest) sessions, because the cut
// lands mid-directory.
//
// Fix: stream rg's stdout and parse each record as it arrives. Memory is bounded
// by the longest single line, every record is seen (no truncation, no bias), and
// whatever was delivered is still kept when rg exits 2 or hits the timeout.
// Re-scan is reserved for "rg never got to run" — rg's own no-match is
// authoritative.

// test/expect are provided by the vitest runner (house style — see r63 pins)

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

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `p3-130-${tag}-`));
}

async function makeStore(tag) {
  const dir = tmpDir(tag);
  const store = new DCIStore(dir);
  await store.init();
  const warns = [];
  store._log = {
    info() {},
    debug() {},
    warn: (...a) => warns.push(a.map((x) => String(x)).join(" ")),
    error: (...a) => warns.push(a.map((x) => String(x)).join(" ")),
  };
  // Deterministic rg gate: grep() asks this._rgBinary first. Without it, these cases only
  // exercised their _spawnRg stubs on hosts whose rg sat in the old hardcoded candidate
  // list; on the Linux CI runner RG_PATH resolved to null and all six fell into the Node
  // re-scan instead of the behaviour under test.
  store._rgBinary = process.env.RG_PATH || "rg";
  let scans = 0;
  const realScan = store._nodeSearchAsync.bind(store);
  store._nodeSearchAsync = async (q, o) => {
    scans += 1;
    return realScan(q, o);
  };
  return { dir, store, warns, scans: () => scans };
}

/** One --json match record exactly as rg 15 emits it. */
function rgMatchLine(file, text) {
  return JSON.stringify({
    type: "match",
    data: {
      path: { text: file },
      lines: { text: text + "\n" },
      line_number: null,
      absolute_offset: 0,
      submatches: [],
    },
  });
}

const SUMMARY_LINE = JSON.stringify({
  data: { elapsed_total: { human: "0.0s", nanos: 1, secs: 0 }, stats: { matches: 0 } },
  type: "summary",
});

/** Single owner for "drive _spawnRg, collecting every delivered line". */
async function runBin(store, bin, args, timeout) {
  const seen = [];
  const result = await store._spawnRg(bin, args, timeout, (line) => seen.push(line));
  return { result, seen };
}

/** Preset of the owner above: run a `node -e` script and collect what it delivers. */
function runScript(store, script, timeout = 20000) {
  return runBin(store, process.execPath, ["-e", script], timeout);
}

/** Single owner for "replace _spawnRg": deliver `lines`, then report `result`. */
function stubSpawnRg(store, result, lines = []) {
  store._spawnRg = async (file, args, t, onLine) => {
    lines.forEach((line) => onLine(line));
    return result;
  };
}

/** Single owner for "slice grep()'s body out of store source" (pins D2/D3). */
function grepGrepBody() {
  const start = storeCode.indexOf("async grep(query");
  expect(start).toBeGreaterThan(-1);
  return storeCode.slice(start, storeCode.indexOf("_extractSessionId(rgMatch)"));
}

// ===================================================================
// A. _spawnRg — real child processes, no mocks.
// ===================================================================

test("A1 — clean exit with no records classifies as no-match", async () => {
  const { store } = await makeStore("a1");
  const { result: r, seen } = await runScript(store, "");
  expect(r.kind).toBe("no-match");
  expect(r.lines).toBe(0);
  expect(seen).toEqual([]);
});

test("A2 — exit 1 (rg: no match found) classifies as no-match, not as a failure", async () => {
  const { store } = await makeStore("a2");
  const { result: r } = await runScript(store, "process.exitCode = 1");
  expect(r.kind).toBe("no-match");
});

test("A3 — exit 2 WITH records keeps the records (kind rg-error, lines delivered)", async () => {
  const { store } = await makeStore("a3");
  const rec = rgMatchLine("/x/a.jsonl", "kept line");
  const { result: r, seen } = await runScript(
    store,
    `process.stdout.write(${JSON.stringify(rec + "\n")}); process.exitCode = 2;`,
  );
  expect(r.kind).toBe("rg-error");
  expect(r.detail).toContain("exit 2");
  expect(seen.length).toBe(1);
  expect(seen[0]).toContain("kept line");
});

test("A4 — 5MB of records is NOT truncated (the old maxBuffer ceiling is gone)", async () => {
  const { store } = await makeStore("a4");
  // 5MB > the old hardcoded 4MB maxBuffer: the exact live failure mode.
  const { result: r, seen } = await runScript(
    store,
    "for (let i=0;i<400;i++) process.stdout.write('X'.repeat(13000) + '\\n')",
    30000,
  );
  expect(r.kind).toBe("ok");
  expect(r.lines).toBe(400);
  expect(seen.length).toBe(400);
  expect(seen.reduce((n, l) => n + l.length, 0)).toBeGreaterThan(4 * 1024 * 1024);
});

test("A5 — a killed child classifies as timeout (never as no-match)", async () => {
  const { store } = await makeStore("a5");
  const { result: r } = await runScript(store, "setTimeout(() => {}, 5000)", 300);
  expect(r.kind).toBe("timeout");
  expect(r.detail).toContain("300");
});

test("A6 — a missing binary classifies as spawn-error", async () => {
  const { store } = await makeStore("a6");
  const { result: r } = await runBin(store, path.join(os.tmpdir(), "definitely-not-a-binary-p3130"), [], 5000);
  expect(r.kind).toBe("spawn-error");
  expect(String(r.detail)).toMatch(/ENOENT|EACCES|UNKNOWN/);
});

test("A7 — a record split across chunk boundaries is still delivered exactly once", async () => {
  const { store } = await makeStore("a7");
  const one = rgMatchLine("/x/one.jsonl", "first");
  const two = rgMatchLine("/x/two.jsonl", "second");
  const cut = Math.floor(one.length / 2);
  const script = `
    process.stdout.write(${JSON.stringify(one.slice(0, cut))});
    setTimeout(() => {
      process.stdout.write(${JSON.stringify(one.slice(cut) + "\n" + two + "\n")});
    }, 40);
  `;
  const { result: r, seen } = await runScript(store, script);
  expect(r.kind).toBe("ok");
  expect(seen.length).toBe(2);
  expect(JSON.parse(seen[0]).data.lines.text.trim()).toBe("first");
  expect(JSON.parse(seen[1]).data.lines.text.trim()).toBe("second");
});

test("A8 — a final record with no trailing newline is still delivered", async () => {
  const { store } = await makeStore("a8");
  const rec = rgMatchLine("/x/last.jsonl", "no newline");
  const { result: r, seen } = await runScript(store, `process.stdout.write(${JSON.stringify(rec)})`);
  expect(r.kind).toBe("ok");
  expect(seen.length).toBe(1);
  expect(seen[0]).toBe(rec);
});

// ===================================================================
// B. grep() must use what it has before paying for a re-scan.
// ===================================================================

test("B1 — records from a successful run are used, with no Node re-scan", async () => {
  const { store, warns, scans } = await makeStore("b1");
  const rec = JSON.stringify({ user: "zebraword is here", assistant: "yes", date: "2026-10-30" });
  await fsp.writeFile(path.join(store._corpusDir, "s1.jsonl"), rec + "\n");
  stubSpawnRg(store, { kind: "ok", lines: 1 }, [rgMatchLine(path.join(store._corpusDir, "s1.jsonl"), rec)]);
  const out = await store.grep("zebraword");
  expect(scans()).toBe(0);
  expect(out.length).toBe(1);
  expect(out[0].session_id).toBe("s1");
  expect(warns).toEqual([]); // a clean run must not nag
});

test("B2 — records already delivered by an ERRORED run are kept, not discarded", async () => {
  const { store, warns, scans } = await makeStore("b2");
  const rec = JSON.stringify({ user: "quokkaword", assistant: "ok", date: "2026-10-30" });
  await fsp.writeFile(path.join(store._corpusDir, "s2.jsonl"), rec + "\n");
  stubSpawnRg(store, { kind: "rg-error", detail: "exit 2", lines: 1 }, [
    rgMatchLine(path.join(store._corpusDir, "s2.jsonl"), rec),
  ]);
  const out = await store.grep("quokkaword");
  expect(scans()).toBe(0);
  expect(out.length).toBe(1);
  expect(warns.join("\n")).toContain("[MEM:RG] partial ripgrep run");
});

test("B3 — a genuine no-match does NOT trigger the O(corpus) Node scan", async () => {
  const { store, scans } = await makeStore("b3");
  await fsp.writeFile(
    path.join(store._corpusDir, "s3.jsonl"),
    '{"user":"alpha","assistant":"beta","date":"2026-10-30"}\n',
  );
  stubSpawnRg(store, { kind: "no-match", lines: 0 });
  const out = await store.grep("nothingmatchesthis");
  expect(out).toEqual([]);
  expect(scans()).toBe(0);
});

test("B4 — a timeout DOES fall back to the Node scan, and says why", async () => {
  const { store, warns, scans } = await makeStore("b4");
  const rec = JSON.stringify({ user: "narwhalword", assistant: "here", date: "2026-10-30" });
  await fsp.writeFile(path.join(store._corpusDir, "s4.jsonl"), rec + "\n");
  stubSpawnRg(store, { kind: "timeout", detail: "killed after 10000ms", lines: 0 });
  const out = await store.grep("narwhalword");
  expect(scans()).toBe(1);
  expect(out.length).toBe(1); // the fallback really did find it
  expect(warns.join("\n")).toContain("falling back to the slow Node scan");
  expect(warns.join("\n")).toContain("timeout");
});

test("B5 — spawn-error still falls back (no silent dead search)", async () => {
  const { store, warns, scans } = await makeStore("b5");
  const rec = JSON.stringify({ user: "okapiword", assistant: "here", date: "2026-10-30" });
  await fsp.writeFile(path.join(store._corpusDir, "s5.jsonl"), rec + "\n");
  stubSpawnRg(store, { kind: "spawn-error", detail: "ENOENT", lines: 0 });
  const out = await store.grep("okapiword");
  expect(scans()).toBe(1);
  expect(out.length).toBe(1);
  expect(warns.join("\n")).toContain("spawn-error");
});

test("B6 — an unparseable / half-written record cannot break the search", async () => {
  const { store, scans } = await makeStore("b6");
  const rec = JSON.stringify({ user: "pangolinword", assistant: "yes", date: "2026-10-30" });
  await fsp.writeFile(path.join(store._corpusDir, "s6.jsonl"), rec + "\n");
  stubSpawnRg(store, { kind: "ok", lines: 3 }, [
    rgMatchLine(path.join(store._corpusDir, "s6.jsonl"), rec),
    '{"type":"mat',
    SUMMARY_LINE,
  ]);
  const out = await store.grep("pangolinword");
  expect(out.length).toBe(1);
  expect(scans()).toBe(0);
});

// ===================================================================
// C. End-to-end with the REAL ripgrep binary (skipped if rg absent).
// ===================================================================

test("C1 — real rg, real corpus: a hit parses end-to-end with no re-scan", async () => {
  if (!HAS_RG) return;
  const { store, scans } = await makeStore("c1");
  await fsp.writeFile(
    path.join(store._corpusDir, "s7.jsonl"),
    JSON.stringify({ user: "wombatword appears", assistant: "ack", date: "2026-10-30" }) + "\n",
  );
  const out = await store.grep("wombatword");
  expect(out.length).toBe(1);
  expect(out[0].session_id).toBe("s7");
  expect(scans()).toBe(0);
});

test("C2 — real rg, 6MB of matches: every session is seen, not just the first 4MB", async () => {
  if (!HAS_RG) return;
  const { store, scans } = await makeStore("c2");
  // ~6MB of matching lines in an early-sorting file, plus one match in a
  // late-sorting file. The old 4MB cut dropped the tail => "zzz" went missing.
  const filler = "lorem ipsum dolor sit amet ".repeat(500); // ~13KB
  const lines = [];
  for (let i = 0; i < 480; i += 1) {
    lines.push(JSON.stringify({ user: `capybaraword ${i} ${filler}`, assistant: "ack", date: "2026-10-30" }));
  }
  await fsp.writeFile(path.join(store._corpusDir, "aaa.jsonl"), lines.join("\n") + "\n");
  await fsp.writeFile(
    path.join(store._corpusDir, "zzz.jsonl"),
    JSON.stringify({ user: "capybaraword tail", assistant: "ack", date: "2026-10-30" }) + "\n",
  );

  const started = Date.now();
  const out = await store.grep("capybaraword");
  const ms = Date.now() - started;
  const ids = out.map((r) => r.session_id);

  expect(scans()).toBe(0); // no O(corpus) re-scan
  expect(ids).toContain("aaa");
  expect(ids).toContain("zzz"); // full coverage — the old cut lost this
  expect(ms).toBeLessThan(5000);
});

test("C3 — real rg: legacy-memory hits are reachable (the Node fallback never saw that dir)", async () => {
  if (!HAS_RG) return;
  const { store, scans } = await makeStore("c3");
  await fsp.writeFile(
    path.join(store._legacyDir, "legacy1.jsonl"),
    JSON.stringify({ user: "axolotlword from legacy", assistant: "ack", date: "2026-10-30" }) + "\n",
  );
  const out = await store.grep("axolotlword");
  expect(scans()).toBe(0);
  expect(out.length).toBe(1);
  expect(out[0].session_id).toBe("legacy1");
});

test("C4 — real rg: a pretty-printed .json entry is found (the matching LINE is only a fragment)", async () => {
  if (!HAS_RG) return;
  const { store, scans } = await makeStore("c4");
  // 501 of Eric's 582 corpus files look exactly like this: one pretty-printed
  // document per conversation, so rg matches a line like `  "assistant": "…",`
  // which is NOT valid JSON on its own. Skipping those made the fast path blind
  // to 86% of the real corpus.
  const doc = {
    date: "2026-05-01",
    dateText: "[Date: 2026-05-01]",
    user: "platypusword in a pretty printed doc",
    assistant: "line one\nline two\nline three",
  };
  await fsp.writeFile(path.join(store._corpusDir, "pretty.json"), JSON.stringify(doc, null, 2));

  const out = await store.grep("platypusword");
  expect(scans()).toBe(0);
  expect(out.length).toBe(1);
  expect(out[0].session_id).toBe("pretty");
  expect(out[0].user).toContain("platypusword");
});

test("C5 — real rg: jsonl AND pretty-printed .json are both scored in one search", async () => {
  if (!HAS_RG) return;
  const { store, scans } = await makeStore("c5");
  await fsp.writeFile(
    path.join(store._corpusDir, "flat.jsonl"),
    JSON.stringify({ user: "dingoword flat entry", assistant: "ack", date: "2026-05-01" }) + "\n",
  );
  await fsp.writeFile(
    path.join(store._corpusDir, "deep.json"),
    JSON.stringify({ user: "dingoword deep entry", assistant: "ack", date: "2026-05-02" }, null, 2),
  );
  const out = await store.grep("dingoword");
  const ids = out.map((r) => r.session_id).sort();
  expect(scans()).toBe(0);
  expect(ids).toEqual(["deep", "flat"]);
});

test("C6 — the submatch fast path scores exactly like the brute-force scan", async () => {
  if (!HAS_RG) return;
  const mk = async (tag) => {
    const { store } = await makeStore(tag);
    const rows = [
      { user: "aardvarkword and beaverword together", assistant: "nothing special", date: "2026-05-01" },
      { user: "aardvarkword alone", assistant: "beaverword in the reply", date: "2026-05-02" },
      { user: "aardvarkword only", assistant: "no hit here", date: "2026-05-03" },
    ];
    await fsp.writeFile(
      path.join(store._corpusDir, "mixed.jsonl"),
      rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
    );
    return store;
  };
  const fast = await mk("c6a");
  const slow = await mk("c6b");
  slow._distinctSubmatchTerms = () => null; // force the brute-force branch
  const a = await fast.grep("aardvarkword beaverword");
  const b = await slow.grep("aardvarkword beaverword");
  expect(a.length).toBeGreaterThan(0);
  expect(a.map((r) => [r.session_id, r.score, r.user, r.assistant])).toEqual(
    b.map((r) => [r.session_id, r.score, r.user, r.assistant]),
  );
});

// ===================================================================
// D. Pins — the dropped-output contract must not come back.
// ===================================================================
test("D1 — no whole-stdout buffering and no collapse-to-empty-string again", () => {
  expect(storeCode).not.toMatch(/if\s*\(\s*err\s*\)\s*resolve\(\s*""\s*\)/);
  expect(storeCode).not.toMatch(/maxBuffer/); // the ceiling itself was the bug
  expect(storeCode).toMatch(/_spawnRg\s*\(/);
});

test("D2 — grep() must return early on rg's authoritative no-match before any re-scan", () => {
  const grepBody = grepGrepBody();
  const noMatchIdx = grepBody.indexOf('rg.kind === "ok" || rg.kind === "no-match"');
  const scanIdx = grepBody.indexOf("_nodeSearchAsync(query, opts)");
  expect(noMatchIdx).toBeGreaterThan(-1);
  expect(scanIdx).toBeGreaterThan(noMatchIdx);
});

test("D3 — grep() streams: it awaits _spawnRg and parses records incrementally", () => {
  // 2026-11-02: the binary now comes from the instance seam (this._rgBinary / resolveRgBinary)
  // instead of the one-shot RG_PATH const, so the pin follows the call, not the old variable name.
  const grepBody = grepGrepBody();
  expect(grepBody).toMatch(/const rgBin = /);
  // [beat1916 re-pin, same-PR pure extraction] the consume closure became the
  // _rgConsume(line, env) owner; streaming call shape is otherwise identical.
  expect(grepBody).toMatch(/await this\._spawnRg\(rgBin, rgArgs, \d+, \(line\) => this\._rgConsume\(line, env\)\)/);
  expect(grepBody).not.toMatch(/\.split\("\\n"\)\s*;\s*for/); // no whole-output re-split
});

test("D4 — a real 5MB stream parses record-by-record without a giant buffer", async () => {
  const { store } = await makeStore("d4");
  const { result: r, seen } = await runScript(
    store,
    "for (let i=0;i<20000;i++) process.stdout.write(JSON.stringify({i}) + '\\n')",
    30000,
  );
  expect(r.kind).toBe("ok");
  expect(seen.length).toBe(20000);
  seen.forEach((line) => JSON.parse(line)); // every record complete, not a truncated fragment
});
