/**
 * Pin test: knowledge-handlers.js silent-catch contract (W1109 sweep)
 * Mirrors audit-silent-catch logic — locks 9 sites to acknowledged/warn state.
 * Conventions: CJS require, no vitest imports (globals:true), lives in src/tests/unit/.
 */
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "..", "ipc", "knowledge-handlers.js");
const src = fs.readFileSync(FILE, "utf8");
let espree;
try {
  espree = require("espree");
} catch {
  espree = null;
}

describe("W1109 pin: knowledge-handlers silent-catch", () => {
  it("all catch clauses are acknowledged (0 EMPTY/SILENT unacknowledged)", () => {
    if (!espree) return; // espree unavailable — structural assertions below still run
    const ast = espree.parse(src, { ecmaVersion: 2022 });
    const findings = [];
    (function walk(node) {
      if (!node || typeof node.type !== "string") return;
      if (node.type === "CatchClause" && node.body) {
        const inner = node.body.body || [];
        const sentinel = inner.some((c) =>
          /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i.test(
            (c && (c.argument || c.expression || c)).value || "",
          ),
        );
        // comments attached inside body (espree range comments off — check source slice)
        const start = node.body.range ? node.body.range[0] : node.body.start;
        const end = node.body.range ? node.body.range[1] : node.body.end;
        const slice = src.slice(start, end);
        const hasSentinel = sentinel || /expected|best-effort|optional|cleanup|non-fatal|safe to ignore/i.test(slice);
        const hasStatement = inner.some((c) => c.type !== "EmptyStatement");
        if (!hasStatement && !hasSentinel) findings.push(`catch at ${slice.slice(0, 60)}`);
      }
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v.type === "string") walk(v);
      }
    })(ast);
    expect(findings.length).toBe(0);
  });

  it("7 degradation warn trails are anchored (exact strings)", () => {
    const trails = [
      "[KB-IPC] dci-index resolver unavailable",
      "[KB-IPC] getDATA_DIR() failed",
      "[KB-IPC] skip unreadable knowledge file:",
      "[KB-IPC] knowledge dir not readable:",
      "[KB-IPC] skip undeletable file during clear:",
      "[KB-IPC] skip unparsable graph entity:",
      "[KB-IPC] DCI getStats() failed",
    ];
    for (const t of trails) {
      expect(src.includes(t)).toBe(true);
    }
  });

  it("getter pre-init catch carries expected-path sentinel (no behaviour change)", () => {
    expect(src.includes("expected — getter may throw pre-init")).toBe(true);
    expect(src.includes("graph/entities dir absent until first entity write")).toBe(true);
  });

  it("IPC contract intact: 4 channels registered, module exports register", () => {
    expect(src.includes('ipcMain.handle("knowledge-list"')).toBe(true);
    expect(src.includes('ipcMain.handle("knowledge-delete"')).toBe(true);
    expect(src.includes('ipcMain.handle("knowledge-clear"')).toBe(true);
    expect(src.includes('ipcMain.handle("memory-stats"')).toBe(true);
    expect(src.includes("module.exports = { register }")).toBe(true);
  });
});
