/**
 * R29 — mcp-catalog.js batch-sweep tail split lineage guard (AME Cycle 23)
 * 契約: mcp-catalog.js 原檔（pinned commit f88f5bc5 = pre-split base, Cycle 22 final）
 *       係 100% 純數據（0 function / 0 arrow / 0 require / 單一 const MCP_CATALOG 陣列）。
 *       lines 681-1650（歷史 batch sweeps: New additions 2026-09-09 起 10 個 batch banner）
 *       byte-verbatim 搬去 mcp-catalog-batches.js 嘅 MCP_CATALOG_BATCHES；main 檔以
 *       spread seam `...MCP_CATALOG_BATCHES,` 喺陣列尾（順序保存 — batches 本來就喺尾）
 *       攤返入嚟。header（1-24）+ core categories（25-680）原位不動。
 * 幾何: tail-cut（zone 直達陣列閉合 `];` 前）。唔同 Cycle 18 preload 拆法：呢個係
 *       array-spread 唔係 object-spread；消費者 API（MCP_CATALOG 經 require）零變。
 * 消費者: mcp-manager.js:927 lazy require("./mcp-catalog")（同目錄，唯一 runtime 消費者）；
 *       其餘 grep hits 全係 IPC channel 字串（"mcp-catalog" handle）/註釋，唔掂檔案。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA + zone sha256。
 * 制度（Cycle 19 起）: 所有 SHA 由 git rev-parse 於手術時 runtime-derive，零手抄。
 * 工具教訓（本 cycle 實證）: split("\n") zone 公式必須補返 trailing newline
 *       （join 差一個 \n 令 sha256 全歪）；python 手術腳本寫 em-dash 會 mojibake
 *       雙重編碼 — 新寫註釋一律純 ASCII。
 * [Charles 11:05 2026-11-13 pin-hardening 5/14] Remaining byte-equal probes on
 *       this file (full require-line pin, indented seam-row pin, seam indexOf
 *       probe) converted to whitespace-tolerant structural assertions; dead
 *       pre-split rebuilds (head/tail zones, template constants) removed.
 *       Pin principle: catch accidental drift, never forbid a reviewed refactor.
 */
const { execSync } = require("child_process");
const { pinnedSource } = require("./helpers/lineage-common");
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

const REPO = path.join(__dirname, "..", ".."); // src/
const MAIN = path.join(REPO, "mcp/mcp-catalog.js");
const PART = path.join(REPO, "mcp/mcp-catalog-batches.js");
const CONSUMER = path.join(REPO, "mcp/mcp-manager.js");
const PIN = "f88f5bc5a92f331a88aae4dd88cd43a483895c12"; // pre-split base (runtime-derived at surgery)
const Z_CORE_SHA = "29186dba9026a2f07844bc598825c962e6e958e3ecccecd0656ce006b75784f1"; // sha256 L25-680
const Z_BATCH_SHA = "80e41e924c3d3c37a337d9acb7bdb976754a151aeef590a1dc96b2aa8ff861f1"; // sha256 L681-1650

const Z_CORE_START = 25; // 1-based: const MCP_CATALOG = [
const Z_CORE_END = 680; // blank line before batch banner
const Z_BATCH_START = 681; // banner: New additions 2026-09-09
const Z_BATCH_END = 1650; // last entry closing "  },"

/** zone = lines[from-1..to-1] joined + trailing newline（join 會食尾 \n，必須補返） */
function zoneOf(lines, from, to) {
  return lines.slice(from - 1, to).join("\n") + "\n";
}

function sha256(s) {
  return createHash("sha256").update(s).digest("hex");
}

describe("R29 mcp-catalog batch-split lineage (Cycle 23)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/mcp/mcp-catalog.js");
  const L = pinned.split("\n");
  const core = zoneOf(L, Z_CORE_START, Z_CORE_END);
  const batches = zoneOf(L, Z_BATCH_START, Z_BATCH_END);
  const mainDisk = fs.readFileSync(MAIN, "utf8");
  const partDisk = fs.readFileSync(PART, "utf8");

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync('git -C "' + REPO + '" merge-base --is-ancestor ' + PIN + " HEAD", { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: zone blood-line — pinned sha256 matches core & batches zones", () => {
    expect(sha256(core)).toBe(Z_CORE_SHA);
    expect(sha256(batches)).toBe(Z_BATCH_SHA);
  });

  test("G3: pure-data promise lives in the leaves; host is a zero-logic aggregator", () => {
    // [u289 2026-11-03] re-base: the 1165L part crossed the 800L red line, so its two
    // data zones moved BYTE-VERBATIM into mcp-catalog-batches-p1.js / -p2.js.
    // The original contract (data is pure, zero logic) is asserted on the leaves;
    // the host is asserted to be nothing but the two ordered require seams.
    const leafPaths = ["mcp/mcp-catalog-batches-p1.js", "mcp/mcp-catalog-batches-p2.js"].map((rel) =>
      path.join(REPO, rel),
    );
    for (const leaf of leafPaths) {
      const text = fs.readFileSync(leaf, "utf8");
      expect(text).toContain("module.exports = [");
      expect(/function\s/.test(text)).toBe(false);
      expect(text.includes("=>")).toBe(false);
      expect(/require\(/.test(text)).toBe(false);
      expect(text.includes("${")).toBe(false);
    }
    // host: zero logic, exactly two require seams, in p1 -> p2 order
    expect(/function\s/.test(partDisk)).toBe(false);
    expect(partDisk.includes("=>")).toBe(false);
    const reqLines = partDisk.split(/\r?\n/).filter((l) => /require\(/.test(l));
    expect(reqLines.length).toBe(2);
    expect(reqLines[0]).toContain("./mcp-catalog-batches-p1");
    expect(reqLines[1]).toContain("./mcp-catalog-batches-p2");
  });

  test("G4: main file keeps the pinned core identity+order, batches seam last", () => {
    // [P1-8 2026-10-26] The byte/normalised formula vs the pre-split pin is dead:
    // since the split the core entries legitimately gained payload (install{}
    // blocks for the Google MCP servers; calendar-mcp -> calendarmcp URL fix)
    // and the Biome gate reflowed every literal. What the split contract really
    // promises is: same entries, same order, batches spread LAST. Assert that.
    const coreIds = [...core.matchAll(/id: "([^"]+)"/g)].map((m) => m[1]);
    expect(coreIds.length).toBe(84);
    delete require.cache[require.resolve(MAIN)];
    const after = require(MAIN).MCP_CATALOG.map((e) => e.id);
    expect(after.slice(0, coreIds.length)).toEqual(coreIds); // core preserved, in order
    expect(after.length).toBeGreaterThan(coreIds.length); // batches really spread
    // [Charles 11:05 pin-hardening 5/14] seam-last was probed by exact bytes
    // "...MCP_CATALOG_BATCHES,"; indentation/comma reflow is a legal reviewed
    // refactor, not drift. Structural: exactly one spread, and nothing but
    // whitespace / comments / a trailing comma between it and the array close.
    const spreads = [...mainDisk.matchAll(/\.\.\.\s*MCP_CATALOG_BATCHES/g)];
    expect(spreads.length).toBe(1);
    const afterSeam = mainDisk
      .slice(spreads[0].index + spreads[0][0].length)
      .replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "")
      .replace(/\s+/g, "");
    expect(/^,?\]/.test(afterSeam)).toBe(true);
  });

  test("G4b: part keeps its header/footer contract and batch boundaries", () => {
    // [P1-8 2026-10-26] header/footer asserted structurally (the formatter owns
    // the bytes; the contract is the marker text + the batch boundaries).
    expect(partDisk.startsWith("// MCP Catalog - historical batch additions")).toBe(true);
    expect(partDisk).toContain("const MCP_CATALOG_BATCHES = [");
    expect(partDisk.trimEnd().endsWith("module.exports = { MCP_CATALOG_BATCHES };")).toBe(true);
    delete require.cache[require.resolve(PART)];
    const batchIds = require(PART).MCP_CATALOG_BATCHES.map((e) => e.id);
    expect(batchIds[0]).toBe("klaviyo");
    expect(batchIds[batchIds.length - 1]).toBe("shortcut");
    expect(batchIds.length).toBe(99);
  });

  test("G5: semantic round-trip — catalog identity/order parity with the pre-split catalog", () => {
    const pinnedMod = { exports: {} };
    new Function("module", "exports", pinned)(pinnedMod, pinnedMod.exports);
    const before = pinnedMod.exports.MCP_CATALOG;
    delete require.cache[require.resolve(MAIN)];
    const after = require(MAIN).MCP_CATALOG;
    // [P1-8 2026-10-26] full JSON round-trip replaced by identity+order parity:
    // entry payloads legitimately drifted since the split (Google Calendar MCP
    // endpoint typo fix calendar-mcp -> calendarmcp), but the catalog must keep
    // the same entries in the same order.
    expect(after.map((e) => e.id)).toEqual(before.map((e) => e.id));
    expect(after.map((e) => e.name)).toEqual(before.map((e) => e.name));
    expect(after.map((e) => e.cat)).toEqual(before.map((e) => e.cat));
    expect(after.length).toBe(183);
    // seam order: last core (zapier) -> first batch (klaviyo) -> last (shortcut)
    expect(after[83].id).toBe("zapier");
    expect(after[84].id).toBe("klaviyo");
    expect(after[182].id).toBe("shortcut");
    // schema: every entry has required keys; setup within whitelist
    const need = ["name", "id", "cat", "desc", "docs", "setup"];
    const ok = new Set(["instant", "key", "manual", "none", "oauth"]);
    for (const e of after) {
      for (const k of need) expect(e[k]).toBeDefined();
      expect(ok.has(e.setup)).toBe(true);
    }
    // id uniqueness
    expect(new Set(after.map((e) => e.id)).size).toBe(after.length);
  });

  test("G6: surgery wiring unique — exactly one require-line + one spread seam in main", () => {
    // [Charles 11:05 pin-hardening 5/14] was byte-equal on the full require line
    // (const { MCP_CATALOG_BATCHES } = require("./mcp-catalog-batches"); plus a
    // blank line) and on the indented seam row (exact spaces + trailing comma);
    // formatter reflow / import-style changes are legal reviewed refactors.
    // Structural instead: exactly ONE require of the batches module and exactly
    // ONE spread seam referencing MCP_CATALOG_BATCHES.
    const reqSeams = mainDisk.match(/require\(\s*["']\.\/mcp-catalog-batches["']\s*\)/g) || [];
    expect(reqSeams.length).toBe(1);
    const spreads = mainDisk.match(/\.\.\.\s*MCP_CATALOG_BATCHES/g) || [];
    expect(spreads.length).toBe(1);
    expect(mainDisk.includes("MCP_CATALOG_BATCHES")).toBe(true);
  });

  test("G7: megafile escape — both files under 44KB red line", () => {
    expect(fs.statSync(MAIN).size).toBeLessThan(44 * 1024);
    expect(fs.statSync(PART).size).toBeLessThan(44 * 1024);
  });

  test("G8: sole runtime consumer intact — mcp-manager.js still lazy-requires catalog", () => {
    const consumer = fs.readFileSync(CONSUMER, "utf8");
    expect(consumer.includes('require("./mcp-catalog")')).toBe(true);
  });
});
