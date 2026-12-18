// ══ [W1110-A106] Memory-recall block: full path vs cache-hit fast path ══════
// Bug pinned here (found 2026-11-10, AME heartbeat 16:34):
//   The full path concatenated the per-QUERY memory-recall block onto `system`
//   BEFORE `_sysPromptCache.staticPrefix` was computed. Consequences measured
//   on a plain two-turn repro (same cacheKey):
//     • turn 2 carried 2 MEMORY RECALL blocks (stale + fresh)
//     • turn 2's "static" prefix contained TURN-1 facts → cache pollution
//     • fast path used slice(0,6) + "- text" bullets while the full path used
//       slice(0,8) + "n. [source] (score: x.xxx) text" → cached turns silently
//       dropped memories 7-8 and lost the source/score anchors.
// Fix: one shared builder (_memoryRecallBlock) used by BOTH paths, emitted in
// the per-message QUERY-AWARE tail so the prefix stays byte-stable.
const fs = require("fs");
const os = require("os");
const path = require("path");

const read = (rel) => fs.readFileSync(path.join(__dirname, "../../runtime/sdk", rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const mkResults = (n, tag) =>
  Array.from({ length: n }, (_, i) => ({
    text: `${tag}-MEM-${i + 1}`,
    source: "graph",
    score: 0.9 - i * 0.01,
  }));

const count = (hay, needle) => hay.split(needle).length - 1;
const staticPart = (p) => {
  const i = p.indexOf("\n\n## QUERY-AWARE CONTEXT");
  return i >= 0 ? p.slice(0, i) : p;
};

function makeCtx() {
  const ctx = require("../../runtime/sdk/context.js");
  const row = require("../../runtime/sdk/context-prompt-family.js");
  return { ctx, cache: row._sysPromptCache };
}

function mktmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "a106-recall-"));
  fs.mkdirSync(path.join(dir, "profile", "memories", "daily"), { recursive: true });
  return dir;
}

const CFG = { personality: { aiName: "Test", userCallMe: "Boss" }, userProfile: {} };
const call = (ctx, dir, msg, mem) =>
  ctx.buildSystemPrompt(
    CFG,
    dir,
    "prov",
    "model",
    null,
    null,
    null,
    "full",
    msg,
    mem,
    false,
    { id: "a106", name: "T" },
    null,
  );

describe("[A106] _memoryRecallBlock shared builder", () => {
  it("A106-1: exported and emits the 8-item, [source] (score:) format", () => {
    const { ctx } = makeCtx();
    expect(typeof ctx._memoryRecallBlock).toBe("function");
    const b = ctx._memoryRecallBlock(mkResults(10, "T"));
    expect(b).toBeTruthy();
    expect(count(b, "\n")).toBeGreaterThan(0);
    // 8-item budget, not 6
    expect(b).toContain("8. [graph] (score: ");
    expect(b).not.toContain("9. [graph]");
    expect(b).toContain("ANSWER FROM THESE FACTS FIRST");
  });

  it("A106-2: null-safe on empty / malformed input", () => {
    const { ctx } = makeCtx();
    expect(ctx._memoryRecallBlock(null)).toBeNull();
    expect(ctx._memoryRecallBlock([])).toBeNull();
    expect(ctx._memoryRecallBlock("nope")).toBeNull();
  });
});

describe("[A106] cold turn vs cache-hit turn parity", () => {
  it("A106-3: cache-hit turn emits exactly ONE block, no stale facts, keeps items 7-8", () => {
    const { ctx } = makeCtx();
    ctx._flushSystemPromptCache();
    const dir = mktmp();
    const p1 = call(ctx, dir, "what did we build yesterday on the memory pipeline?", mkResults(8, "TURN1"));
    const p2 = call(ctx, dir, "remind me about the retrieval ranking weights please", mkResults(8, "TURN2"));

    // both turns: single block
    expect(count(p1, "MEMORY RECALL")).toBe(1);
    expect(count(p2, "MEMORY RECALL")).toBe(1);

    // no cross-turn leakage
    expect(p2).not.toContain("TURN1-MEM-1");
    expect(p1).not.toContain("TURN2-MEM-1");

    // fresh facts complete — items 7 and 8 must survive on the cached turn
    expect(p2).toContain("TURN2-MEM-7");
    expect(p2).toContain("TURN2-MEM-8");
    expect(p2).toContain("(score: "); // score/source anchors preserved
  });

  it("A106-4: per-query memory facts never enter the cached static prefix", () => {
    const { ctx, cache } = makeCtx();
    ctx._flushSystemPromptCache();
    const dir = mktmp();
    const p1 = call(ctx, dir, "what did we build yesterday on the memory pipeline?", mkResults(8, "TURN1"));
    expect(p1).toBeTruthy();
    // staticPrefix is what every later cache-hit turn replays
    expect(typeof cache.staticPrefix).toBe("string");
    expect(cache.staticPrefix).not.toContain("TURN1-MEM-1");
    expect(cache.staticPrefix).not.toContain("MEMORY RECALL");
    // and the live output's prefix (before QUERY-AWARE tail) is clean too
    expect(staticPart(p1)).not.toContain("TURN1-MEM-1");
  });

  it("A106-5: NEGATIVE CONTROL — the legacy fast-path formatter would fail A106-3", () => {
    // Reproduce the removed implementation verbatim; prove it drops 7-8 and loses anchors.
    const legacyFastPath = (rows) => {
      const fmt = rows
        .slice(0, 6)
        .map((r) => `- ${(r.title || r.text || "").slice(0, 120)}`)
        .join("\n");
      return `## MEMORY RECALL — ANSWER FROM THESE FACTS FIRST\n${fmt}`;
    };
    const legacy = legacyFastPath(mkResults(8, "TURN2"));
    expect(legacy).not.toContain("TURN2-MEM-7"); // ← the regression the fix removes
    expect(legacy).not.toContain("TURN2-MEM-8");
    expect(legacy).not.toContain("(score: ");
    // shared builder passes the same assertions
    const { ctx } = makeCtx();
    const shared = ctx._memoryRecallBlock(mkResults(8, "TURN2"));
    expect(shared).toContain("TURN2-MEM-7");
    expect(shared).toContain("TURN2-MEM-8");
    expect(shared).toContain("(score: ");
  });

  it("A106-6: source guard — full path no longer concatenates facts onto `system`", () => {
    const src = stripComments(read("system-prompt-builder.js"));
    // old shape: system += `\n\n═══...## ⚡ MEMORY RECALL`
    expect(/system\s*\+=[^;]*MEMORY RECALL/.test(src)).toBe(false);
    // both paths must route through the shared builder
    expect(count(src, "_memoryRecallBlock(")).toBeGreaterThanOrEqual(2);
    // no 6-item legacy budget left
    expect(src).not.toContain("slice(0, 6).map((r) => `- ");
  });
});
