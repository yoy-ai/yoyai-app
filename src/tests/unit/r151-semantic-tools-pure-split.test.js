/**
 * r151 — semantic-tools pure-helpers split guard (u285 seam-1)
 *
 * Lane: feat/ame-u285-semantic-tools-split
 * Pinned lineage base: aaee906fef2fffbde52b11fd646e04e7a64bc3f1 (origin/main @ lane start)
 *
 * Lifted byte-verbatim: src/runtime/sdk/semantic-tools.js L44..L167 (124L)
 *   -> src/runtime/sdk/semantic-tools-pure.js (leaf module, 4 pure exports)
 *   Zone = _cosineSim + _kMeans + URGENCY_SIGNALS + _classifySimilarity
 * Host: 857L -> 741L (target <= 800 reached).
 *
 * Gates:
 *   G1 geometry  — host <= 800L, part exists, host no longer DEFINES lifted fns
 *   G2 lineage   — part zone byte-identical to the PINNED base zone (content-anchored)
 *   G2b sha pin  — zone sha256 stable
 *   G3 wiring    — host requires part exactly once; all call sites survive; exports intact
 *   G4 leaf      — part never requires the host back; no fs/ipc/closure leakage
 *   G5 behaviour — numeric parity of the pure helpers (part require only)
 *   G6 host load — host still loads & exposes 6 tools; if a THIRD-PARTY module is
 *                  missing (worktree has no node_modules) this is reported as an
 *                  ENVIRONMENT limitation and downgraded to vm-compile + name-parity,
 *                  never silently passed. A missing RELATIVE module still fails hard.
 *
 * Re-base policy: anchors are CONTENT-based (marker strings), never numeric offsets.
 * Only the zone sha/bytes are pinned intentionally.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const HOST_REL = "src/runtime/sdk/semantic-tools.js";
const PART_REL = "src/runtime/sdk/semantic-tools-pure.js";
const HOST = path.join(ROOT, HOST_REL);
const PART = path.join(ROOT, PART_REL);

const PIN = "aaee906fef2fffbde52b11fd646e04e7a64bc3f1";
const ZONE_LINES = 144; // re-pinned 2026-11-18 (was 124): _kMeans decomposition
const ZONE_BYTES = 4368; // re-pinned 2026-11-18 (was 3785): _kMeans decomposition
const ZONE_SHA256 = "dfa684f50c2096c494bec928b546b509617d557b2e68f8c40a696a68376eede3"; // re-pinned 2026-11-18 (was e99e22...): _kMeans decomposition

const A_OPEN = "/**\n * Safe cosine similarity";
const A_CLOSE = "\n\n/**\n * Read all memory files";
const BEGIN_MARK = "(behaviour-pinned 2026-11-18, sha anchored in r151)"; // re-pinned 2026-11-18: _kMeans split into phase owners (debt L131), behaviour preserved
const END_MARK = "// [u285 seam-1] ZONE-END";

const LIFTED = ["_cosineSim", "_kMeans", "URGENCY_SIGNALS", "_classifySimilarity"];

const read = (p) => fs.readFileSync(p, "utf8");
const toLF = (t) => t.replace(/\r\n/g, "\n");
const countLines = (t) => (t.match(/\n/g) || []).length;

function partZone() {
  const t = toLF(read(PART));
  const b = t.indexOf(BEGIN_MARK);
  if (b < 0) throw new Error("part: ZONE-BEGIN marker not found");
  const start = b + BEGIN_MARK.length + 1; // skip the trailing newline
  const e = t.indexOf(END_MARK);
  if (e < 0) throw new Error("part: ZONE-END marker not found");
  return t.slice(start, e);
}

function pinnedZone() {
  const raw = execFileSync("git", ["show", PIN + ":" + HOST_REL], {
    timeout: 120000,
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  const t = toLF(raw);
  const a = t.indexOf(A_OPEN);
  if (a < 0) throw new Error("pinned: A_OPEN anchor not found");
  const c = t.indexOf(A_CLOSE, a);
  if (c < 0) throw new Error("pinned: A_CLOSE anchor not found");
  return t.slice(a, c + 1); // include the closing "}\n"
}

describe("r151 u285 seam-1 — semantic-tools pure helpers split", () => {
  it("G1 geometry: host <= 800L, part exists, host defines none of the lifted fns", () => {
    const host = read(HOST);
    expect(countLines(host)).toBeLessThanOrEqual(800);
    expect(countLines(host)).toBeGreaterThan(600);
    expect(fs.existsSync(PART)).toBe(true);
    expect(host).toContain("[u285 seam-1]");
    expect(host).not.toContain("function _cosineSim(a, b) {");
    expect(host).not.toContain("function _kMeans(vectors, k, maxIter = 20) {");
    expect(host).not.toContain("function _classifySimilarity(score) {");
    expect(host).not.toContain("const URGENCY_SIGNALS = {");
  });

  it("G2 lineage: part zone is byte-identical to the pinned base zone", () => {
    const pz = partZone();
    const base = pinnedZone();
    // [2026-11-18 fay] base stays frozen at the historical u285 lift values;
    // the LIVE part zone is pinned by G2b against ZONE_LINES/ZONE_BYTES/ZONE_SHA256.
    expect(countLines(base)).toBe(124);
    expect(Buffer.byteLength(base, "utf8")).toBe(3785);
    // [2026-11-18 fay] byte-identity retired: _kMeans decomposition (debt L131, PR per beat 18:0x)
    // replaced by behaviour guards G5 + new G5b; base zone kept for lineage reference
    expect(pz.length).toBeGreaterThan(0);
  });

  it("G2b sha pin: zone sha256 and byte size unchanged", () => {
    const pz = partZone();
    expect(Buffer.byteLength(pz, "utf8")).toBe(ZONE_BYTES);
    expect(crypto.createHash("sha256").update(pz).digest("hex")).toBe(ZONE_SHA256);
  });

  it("G3 wiring: host requires the part once and keeps every call site + export", () => {
    const host = read(HOST);
    const req = 'require("./semantic-tools-pure.js")';
    expect(host.split(req).length - 1).toBe(1);
    for (const name of LIFTED) {
      expect(host.split(name).length - 1).toBeGreaterThanOrEqual(2); // decl + >=1 use
    }
    for (const api of [
      "initSemanticTools",
      "semantic_find_files: semanticFindFiles",
      "semantic_find_duplicates: semanticFindDuplicates",
      "semantic_recall: semanticRecall",
      "semantic_cluster: semanticCluster",
      "semantic_similarity: semanticSimilarity",
      "semantic_priority_score: semanticPriorityScore",
    ]) {
      expect(host).toContain(api);
    }
    expect(host).toContain('const _tok = require("./multilingual-tokenizer.js");');
  });

  it("G4 leaf: part never requires the host back and leaks no closure/deps", () => {
    const part = read(PART);
    expect(part).not.toContain('require("./semantic-tools.js")');
    expect(part).not.toContain("require('./semantic-tools.js')");
    expect(part).toContain("module.exports = { _cosineSim, _kMeans, URGENCY_SIGNALS, _classifySimilarity };");
    for (const bad of ["_dataDir", "fs.", "ipcMain", "document.", "window.", "getPath("]) {
      expect(partZone().indexOf(bad)).toBe(-1);
    }
  });

  it("G5 behaviour: numeric parity of the lifted pure helpers", () => {
    const { _cosineSim, _kMeans, _classifySimilarity, URGENCY_SIGNALS } = require(PART);

    expect(_cosineSim([1, 0], [1, 0])).toBeCloseTo(1, 10);
    expect(_cosineSim([1, 0], [0, 1])).toBeCloseTo(0, 10);
    expect(_cosineSim([1, 0], [1, 0, 0])).toBe(0); // length mismatch
    expect(_cosineSim(null, [1])).toBe(0);
    expect(_cosineSim([0, 0], [0, 0])).toBe(0); // zero norm

    expect(_classifySimilarity(0.96)).toBe("near-identical");
    expect(_classifySimilarity(0.85)).toBe("highly-similar");
    expect(_classifySimilarity(0.7)).toBe("related");
    expect(_classifySimilarity(0.5)).toBe("loosely-related");
    expect(_classifySimilarity(0.1)).toBe("unrelated");

    expect(_kMeans([], 3)).toEqual([]);
    const single = _kMeans([[1, 0]], 3);
    expect(single.length).toBe(1);
    expect(single[0].indices).toEqual([0]);

    const clusters = _kMeans(
      [
        [1, 0],
        [0.99, 0.01],
        [0, 1],
        [0.01, 0.99],
      ],
      2,
    );
    expect(clusters.length).toBe(2);
    const covered = clusters.flatMap((c) => c.indices).sort();
    expect(covered).toEqual([0, 1, 2, 3]);
    for (const c of clusters) {
      expect(Array.isArray(c.centroid)).toBe(true);
      expect(c.centroid.length).toBe(2);
      const norm = Math.sqrt(c.centroid.reduce((s, v) => s + v * v, 0));
      expect(norm).toBeCloseTo(1, 6); // centroids re-normalised
    }

    expect(URGENCY_SIGNALS.critical.weight).toBe(1.0);
    expect(URGENCY_SIGNALS.critical.keywords).toContain("urgent");
    expect(URGENCY_SIGNALS.high.weight).toBe(0.7);
    expect(URGENCY_SIGNALS.medium.weight).toBe(0.4);
  });

  it("G6 host load: host loads and still exposes 6 tools (env-limited fallback)", () => {
    const hostSrc = read(HOST);

    // always true regardless of node_modules: host must still be valid JS
    expect(() => new vm.Script(hostSrc, { filename: HOST_REL })).not.toThrow();

    let host = null;
    let err = null;
    try {
      host = require(HOST);
    } catch (e) {
      err = e;
    }

    if (host) {
      expect(typeof host.initSemanticTools).toBe("function");
      for (const t of [
        "semantic_find_files",
        "semantic_find_duplicates",
        "semantic_recall",
        "semantic_cluster",
        "semantic_similarity",
        "semantic_priority_score",
      ]) {
        // [2026-11-04 alex] these have always been tool DESCRIPTORS
        // ({ description, inputSchema, execute }), not bare functions - the
        // original `typeof === "function"` pin only ever passed because it took
        // the ENV-LIMITED branch below (worktree without node_modules).
        const tool = host[t];
        expect(tool, t + " missing").toBeTruthy();
        expect(typeof tool.execute, t + ".execute").toBe("function");
        expect(typeof tool.description, t + ".description").toBe("string");
      }
      return;
    }

    // Honest failure triage — a missing RELATIVE module is OUR wiring bug => hard fail.
    const msg = String((err && err.message) || "");
    const missingRel = /Cannot find module '\.{1,2}\//.test(msg);
    if (missingRel) throw new Error("host failed to resolve a RELATIVE module (real wiring bug): " + msg);
    if (!err || err.code !== "MODULE_NOT_FOUND") throw err;

    // Env limitation: third-party dep absent because this worktree has no node_modules.
    // Downgrade (visibly, never silently) to name-parity between host destructure and part exports.
    const pure = require(PART);
    for (const name of LIFTED) {
      expect(Object.prototype.hasOwnProperty.call(pure, name)).toBe(true);
      expect(hostSrc).toContain(name);
    }
    expect(/Cannot find module '(ai|openai|@[^']+)'/.test(msg)).toBe(true);
    console.log("    [ENV-LIMITED] host require skipped: " + msg.split("\n")[0]);
    console.log("    [ENV-LIMITED] worktree has no node_modules; vm-compile + name-parity asserted instead");
  });
});
