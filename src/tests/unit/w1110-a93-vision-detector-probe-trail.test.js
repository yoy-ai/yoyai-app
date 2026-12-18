/**
 * W1110-A93 pin test — src/ai/vision-detector.js silent-catch visibility
 *
 * Before: two census EMPTY sites —
 *   detectAsync() L255: model-probe lookup failure fell through with zero
 *     trail (no way to tell "probe unavailable" from "probe said no").
 *   clearCache() L342: unlinkSync discarded — in-memory map cleared but a
 *     stale CACHE_FILE silently survived, resurrecting old verdicts on restart.
 * After: both catches keep semantics (fall-through / no-throw) but emit a
 *   bounded logger.debug trail, matching the file's existing "(non-fatal)"
 *   cache-load/save convention (L89/L101).
 *
 * Note: describe/it/expect come from vitest globals (see vitest.config.js).
 * Behaviour cases run in a child node process (HOME redirected to a tmp dir)
 * because vitest's module runner does not share require.cache with the module
 * under test, and to avoid touching the real ~/.yoy-vision-cache.json.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const SRC = path.resolve(__dirname, "../../ai/vision-detector.js");
const source = fs.readFileSync(SRC, "utf8");

// Runs a snippet in a REAL node process with HOME pointed at a tmp dir so
// CACHE_FILE lands in the sandbox. `prelude` may stub require.cache entries.
function runInChild(prelude) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "a93-vd-"));
  const script = `
    const path = require('path');
    const ROOT = ${JSON.stringify(path.resolve(__dirname, "../.."))};
    const logger = require(path.join(ROOT, 'runtime/logger.js'));
    const lines = [];
    logger.debug = (...a) => lines.push(a.map(String).join(' '));
    ${prelude || ""}
    const vd = require(path.join(ROOT, 'ai/vision-detector.js'));
    vd.clearCache();
    Promise.resolve()
      .then(() => vd.detectAsync('ame-a93-provider', 'ame-a93-model-unknown'))
      .then((verdict) => {
        console.log(JSON.stringify({ threw: false, verdict, lines }));
      })
      .catch((e) => {
        console.log(JSON.stringify({ threw: true, msg: String(e && e.message) }));
      });
  `;
  const out = execFileSync(process.execPath, ["-e", script], {
    env: { ...process.env, HOME: tmp },
    encoding: "utf8",
    timeout: 20000,
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  return JSON.parse(out.trim().split("\n").pop());
}

describe("W1110-A93: vision-detector silent-catch trails", () => {
  it("A93-1 source pin: detectAsync probe catch logs bounded non-fatal trail", () => {
    const probeBlock = source.match(/const modelProbe = require[\s\S]*?catch \(e\) \{[\s\S]*?\n  \}/);
    expect(probeBlock).toBeTruthy();
    expect(probeBlock[0]).toMatch(/catch \(e\)/);
    expect(probeBlock[0]).toMatch(/logger\.debug\("\[VisionDetector\] model-probe lookup failed \(non-fatal\):"/);
    // bounded: message only, no stringify of whole error/stack
    expect(probeBlock[0]).not.toMatch(/JSON\.stringify/);
  });

  it("A93-2 source pin: clearCache unlink catch logs trail, no bare discards", () => {
    const clearBlock = source.match(/function clearCache\(\) \{[\s\S]*?\n\}/);
    expect(clearBlock).toBeTruthy();
    expect(clearBlock[0]).not.toMatch(/catch\s*\(_\)/);
    expect(clearBlock[0]).toMatch(/logger\.debug\("\[VisionDetector\] Cache file clear failed \(non-fatal\):"/);
    // semantic pin: in-memory clear still happens first, unlink failure never throws
    expect(clearBlock[0]).toMatch(/_cache\.clear\(\);/);
  });

  it("A93-3 behaviour: clearCache() on absent file never throws + leaves a trail", () => {
    const r = runInChild(null); // tmp HOME → no cache file → unlink must fail benignly
    expect(r.threw).toBe(false);
    expect(r.lines.filter((l) => l.includes("Cache file clear failed (non-fatal)")).length).toBeGreaterThanOrEqual(1);
  });

  it("A93-4 behaviour: model-probe throwing falls through to optimistic verdict + trail", () => {
    const prelude = `
      const probePath = path.join(ROOT, 'ai/model-probe.js');
      require.cache[probePath] = {
        id: probePath, filename: probePath, loaded: true,
        exports: { lookupRegistry: async () => { throw new Error('probe-down'); } },
      };
    `;
    const r = runInChild(prelude);
    expect(r.threw).toBe(false); // fail-open pinned: never breaks detection
    expect(r.verdict).toBe(true); // fell through to optimistic verdict
    const trail = r.lines.filter((l) => l.includes("model-probe lookup failed (non-fatal)"));
    expect(trail.length).toBeGreaterThanOrEqual(1); // trail exists now
    expect(trail[0]).toContain("probe-down"); // bounded message carried
  });
});
