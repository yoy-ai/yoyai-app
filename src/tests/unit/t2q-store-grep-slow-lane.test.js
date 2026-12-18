// T2-Q — [2026-11-15] store.grep()'s scoring fallback lane paid
// terms.length × fullText.length per matched entry (440-term prompt-sized
// query: 1202.7ms flat includes vs 198.0ms automaton over the same 3350
// entries, identical hit sets — t2q bench on this host's frozen corpus).
//
// Fix: above AC_SLOW_LANE_MIN_TERMS (64) the fallback walks an AhoCorasick
// automaton (one build per query, one linear scan per entry) whose hit set is
// membership-identical to the includes() loop it replaces; below the
// threshold the original loop still runs (the p3-130 C6 brute-force pin keeps
// passing through that unchanged branch).
//
// These pins prove the two halves of that claim:
//   T1  the automaton itself: scan(t).has(x) ⟺ t.includes(x), including the
//       classic Aho-Corasick traps (overlap families, duplicate patterns,
//       prefix-of-prefix chains, CJK, surrogate pairs) — property test.
//   T2  the wiring: single build site, threshold const, imports, and the
//       legacy loop still present as the sub-threshold/C6 branch.
//   T3  end-to-end lane equality on a real rg run over a temp corpus:
//       an 80-term query (≥64 → automaton lane) must return exactly what the
//       sub-64-term query of ONLY its corpus-present terms returns (legacy
//       lane) — absent terms contribute nothing to hits, df, or scores, so
//       both lanes must agree bit-for-bit on the returned sessions/scores.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const { AhoCorasick } = require("../../memory-dci-pure/aho-corasick");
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

// ── T1 ───────────────────────────────────────────────────────────────────────
test("T1 — scan() ⟺ includes(): presence-guaranteed + absent terms, 400 rounds", () => {
  const ALPHA = "abcdefg ";
  let seed = 987654;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const randStr = (maxLen) => {
    const len = 1 + Math.floor(rnd() * maxLen);
    let s = "";
    for (let i = 0; i < len; i++) s += ALPHA[Math.floor(rnd() * ALPHA.length)];
    return s;
  };

  for (let round = 0; round < 400; round++) {
    let text = randStr(280);
    const terms = [];
    for (let k = 0; k < 10; k++) {
      const t = randStr(6);
      terms.push(t);
      if (rnd() < 0.5) {
        // guarantee presence: splice t at a random position
        const at = Math.floor(rnd() * text.length);
        text = text.slice(0, at) + t + text.slice(at);
      }
    }
    // duplicates must not break the constructor or the scan
    if (terms.length > 2) terms.push(terms[0], terms[1]);

    const ac = new AhoCorasick(terms);
    const got = ac.scan(text);
    const want = new Set(terms.filter((t) => text.includes(t)));
    expect(got.size).toBe(want.size);
    for (const t of want) expect(got.has(t)).toBe(true);
    for (const t of got) expect(want.has(t)).toBe(true);
  }
});

test("T1b — overlap/prefix families, CJK, surrogate pairs, empty terms", () => {
  const cases = [
    // prefix-of-prefix chains and overlaps — classic AC failure modes
    { terms: ["ab", "abc", "abcd", "bcd", "cde", "a"], texts: ["abcd", "abcabc", "dcba", "xabcdy", "ab", ""] },
    { terms: ["天氣", "天氣預報", "颱風", "風球"], texts: ["今日天氣好差", "天氣預報話有颱風", "掛咗風球", "冇嘢"] },
    { terms: ["😀", "😀😀", "ok"], texts: ["hi 😀!", "😀😀😀", "ok then", ""] },
    { terms: ["", "x", "xy"], texts: ["xylophone", "yz", ""] }, // falsy pattern skipped
  ];
  for (const { terms, texts } of cases) {
    const ac = new AhoCorasick(terms);
    for (const text of texts) {
      const got = ac.scan(text);
      const want = new Set(terms.filter((t) => t && text.includes(t)));
      expect(got.size).toBe(want.size);
      for (const t of want) expect(got.has(t)).toBe(true);
    }
  }
});

// ── T2 ───────────────────────────────────────────────────────────────────────
test("T2 — wiring: automaton imported, built once per query, bounded at 64 terms, legacy loop kept", () => {
  expect(storeCode).toContain('require("./aho-corasick")');
  expect(storeCode).toContain("AC_SLOW_LANE_MIN_TERMS = 64");
  expect(storeCode.match(/new AhoCorasick\(terms\)/g)?.length).toBe(1);
  // the bounded branch routes through the automaton and keeps terms order
  expect(storeCode).toContain("grepAc.scan(fullText)");
  // [beat1916 re-pin, same-PR pure extraction] hit-ladder owner moved from
  // inline grep() locals to _rgEntryHits(); branch bodies verbatim.
  expect(storeCode).toContain("env.terms.filter((t) => hitSet.has(t))");
  // the original loop is still the sub-threshold / C6 brute-force branch
  expect(storeCode).toContain("env.terms.filter((t) => fullText.includes(t))");
});

// ── T3 ───────────────────────────────────────────────────────────────────────
test("T3 — 80-term query (automaton lane) ≡ present-terms-only query (legacy lane) on a real rg run", async () => {
  if (!HAS_RG) return; // automaton + property pins above already ran

  const present = ["quartz", "jumprope", "lantern", "marzipan", "obsidian"];
  const absent = [];
  for (let i = 0; i < 75; i++) absent.push("zzskip" + i + "q");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t2q-corpus-"));
  try {
    const corpusDir = path.join(root, "dci-corpus");
    fs.mkdirSync(corpusDir, { recursive: true });

    const DATE = "2026-11-01"; // same date everywhere → recency identical
    const mk = (u, a) => ({ date: DATE, user: u, assistant: a });

    // s-alpha.jsonl — three parsed-per-line entries
    const lines = [
      mk(`saw the ${present[0]} and the ${present[1]} with ${present[2]}`, "three tokens here"), // 3 hits
      mk(`only ${present[1]} mentioned`, "one token"), // 1 hit
      mk("nothing relevant at all", "no tokens"), // 0 hits
    ];
    fs.writeFileSync(path.join(corpusDir, "s-alpha.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n"));

    // s-beta.json — pretty-printed ARRAY: rg matches fragments, entries come
    // back through needsFileParse with NO submatches → the exact lane T2-Q
    // bounds (submatch fast path impossible, scoring fallback is the only path)
    const betaEntries = [
      mk(`notes about ${present[3]}`, `and also ${present[0]} appears`), // 2 hits
      mk(`just ${present[4]}`, "one token"), // 1 hit
    ];
    fs.writeFileSync(path.join(corpusDir, "s-beta.json"), JSON.stringify(betaEntries, null, 2));

    // sanity: absent tokens appear nowhere in the corpus
    const corpusText = lines.map((l) => JSON.stringify(l)).join("") + JSON.stringify(betaEntries);
    for (const t of absent) expect(corpusText.includes(t)).toBe(false);

    const store = new DCIStore(root);
    await store.init();

    const q80 = [...present, ...absent].join(" "); // 80 terms → automaton lane
    const q5 = present.join(" "); // 5 terms → legacy includes lane

    const res80 = await store.grep(q80);
    const res5 = await store.grep(q5);

    // same sessions, same per-session scores — the automaton changed latency,
    // not the answer
    expect(res80.length).toBe(res5.length);
    const byId5 = new Map(res5.map((r) => [r.session_id, r]));
    const byId80 = new Map(res80.map((r) => [r.session_id, r]));
    expect(byId80.size).toBe(byId5.size);
    for (const [id, r5] of byId5) {
      const r80 = byId80.get(id);
      expect(r80).toBeDefined();
      expect(r80.score).toBe(r5.score);
      expect(r80.keywordScore).toBe(r5.keywordScore);
    }
    // and both agree on the winner: the 3-hit entry's session
    expect(res80[0].session_id).toBe("s-alpha");
    expect(res5[0].session_id).toBe("s-alpha");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
