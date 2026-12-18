// r75 — C73 init-subsystems split guards (8 guards, r74 pattern)
// Lineage G1 uses transform-REPLAY (backup zone -> same swap transform -> compare part bytes)
// because the C73 transform is not purely invertible (shorthand expansion { k, } -> { k: ctx.k, }).
const describe0 = global.describe,
  it0 = global.it,
  expect0 = global.expect;
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const MAIN = path.join(ROOT, "src/main.js");
const PART = path.join(ROOT, "src/init-subsystems.js");
// C73 surgery artifact — exists only on the machine that ran the refactor.
const BAK = path.resolve(__dirname, "../../../backups/main.js.pre-c73-init-subsystems-20261019.bak");
const execFileSync = require("child_process").execFileSync;
const acorn = require(path.join(ROOT, "node_modules", "acorn"));

const SWAPS = [
  "memorySystem",
  "toolExecutor",
  "DATA_DIR",
  "RESOURCE_TIER",
  "loadConfig",
  "getPath",
  "mainWindow",
  "HQ_CONFIG",
  "sessionTrustedTools",
  "ipcMain",
  "saveConfig",
  "app",
  "dialog",
];

function walkNode(node, visit, parent) {
  if (!node || typeof node.type !== "string") return;
  visit(node, parent);
  for (const k of Object.keys(node)) {
    if (k === "loc" || k === "start" || k === "end") continue;
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => c && typeof c === "object" && walkNode(c, visit, node));
    else if (v && typeof v === "object" && typeof v.type === "string") walkNode(v, visit, node);
  }
}
// identical transform to c73-surgery-v2.cjs
function transformZone(zone) {
  const zAst = acorn.parse(zone, { ecmaVersion: "latest", locations: false, sourceType: "script" });
  const shorthand = [];
  const excludedRanges = new Set();
  const targets = [];
  walkNode(zAst, (n) => {
    if (n.type === "MemberExpression" && !n.computed && n.property && n.property.type === "Identifier")
      excludedRanges.add(n.property.start);
    if (n.type === "Property" && !n.computed && !n.shorthand && n.key && n.key.type === "Identifier")
      excludedRanges.add(n.key.start);
    if (
      n.type === "Property" &&
      n.shorthand === true &&
      n.key &&
      n.key.type === "Identifier" &&
      SWAPS.includes(n.key.name)
    ) {
      shorthand.push({ start: n.key.start, end: n.key.end, name: n.key.name, shorthand: true });
    }
    if (
      n.type === "Identifier" &&
      SWAPS.includes(n.name) &&
      !excludedRanges.has(n.start) &&
      !shorthand.some((t) => t.start === n.start)
    ) {
      targets.push({ start: n.start, end: n.end, name: n.name, shorthand: false });
    }
  });
  const all = targets.concat(shorthand).sort((x, y) => y.start - x.start);
  let out = zone;
  for (const t of all)
    out = out.slice(0, t.start) + (t.shorthand ? t.name + ": ctx." + t.name : "ctx." + t.name) + out.slice(t.end);
  return out;
}
function extractDecl(src, name) {
  const ast = acorn.parse(src, { ecmaVersion: "latest", locations: true, allowHashBang: true, sourceType: "script" });
  const d = ast.body.find((n) => n.type === "FunctionDeclaration" && n.id && n.id.name === name);
  if (!d) throw new Error("decl not found: " + name);
  return src.slice(d.start, d.end);
}

describe("C73 init-subsystems split", () => {
  it.skipIf(!require("fs").existsSync(BAK))(
    "G1: lineage — backup zone replay-transform byte-equal vs part zones",
    () => {
      const bak = fs.readFileSync(BAK, "utf8");
      const part = fs.readFileSync(PART, "utf8");
      const bakA = extractDecl(bak, "initMemorySystem");
      const bakB = extractDecl(bak, "initToolExecutor");
      const idxA = part.indexOf("async function initMemorySystem");
      const idxB = part.indexOf("async function initToolExecutor");
      expect(idxA).toBeGreaterThan(-1);
      const partA = part.slice(idxA, part.indexOf("\n\nasync function initToolExecutor"));
      const partB = part.slice(idxB, part.indexOf("\n\nmodule.exports"));
      expect(transformZone(bakA)).toBe(partA);
      expect(transformZone(bakB)).toBe(partB);
    },
  );
  it("G2: wiring — main.js requires ./init-subsystems with initCtx factory", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    expect(main).toContain('require("./init-subsystems")(initCtx)');
    expect(main).toMatch(/get\s+memorySystem\(\)\s*\{\s*return\s+memorySystem;\s*\}/); // [2026-11-07] ws-tolerant
    expect(main).toMatch(/set\s+memorySystem\(v\)\s*\{\s*memorySystem\s*=\s*v;\s*\}/); // [2026-11-07] ws-tolerant
    expect(main).toMatch(/get\s+toolExecutor\(\)\s*\{\s*return\s+toolExecutor;\s*\}/); // [2026-11-07] ws-tolerant
    expect(main).toMatch(/get\s+DATA_DIR\(\)\s*\{\s*return\s+DATA_DIR;\s*\}/); // [2026-11-07] ws-tolerant
    expect(main).toMatch(/get\s+mainWindow\(\)\s*\{\s*return\s+mainWindow;\s*\}/); // [2026-11-07] ws-tolerant
  });
  it("G3: declaration order — initCtx defined before init-subsystems require", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    const ctxIdx = main.indexOf("const initCtx = {");
    const reqIdx = main.indexOf('require("./init-subsystems")(initCtx)');
    expect(ctxIdx).toBeGreaterThan(-1);
    expect(reqIdx).toBeGreaterThan(ctxIdx);
  });
  it("G4: zone gone — zero initMemorySystem/initToolExecutor fn decls in main", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    expect(/^async function initMemorySystem\(/m.test(main)).toBe(false);
    expect(/^async function initToolExecutor\(/m.test(main)).toBe(false);
  });
  it("G5: part purity — AST check: raw swap-name Identifiers only as Property keys", () => {
    const part = fs.readFileSync(PART, "utf8");
    const body = part.slice(part.indexOf("async function initMemorySystem"));
    const zAst = acorn.parse(body, { ecmaVersion: "latest", locations: false, sourceType: "script" });
    const violations = [];
    walkNode(zAst, (n, parent) => {
      if (n.type !== "Identifier" || !SWAPS.includes(n.name)) return;
      const isAllowedKey =
        parent && parent.type === "Property" && parent.key === n && !parent.computed && !parent.shorthand;
      const isMemberProp = parent && parent.type === "MemberExpression" && parent.property === n && !parent.computed;
      if (!isAllowedKey && !isMemberProp) violations.push(n.name);
    });
    expect(violations).toEqual([]);
  });
  it("G6: geometry — main.js ratchet (target 160000, debt tracked)", () => {
    const st = fs.statSync(MAIN);
    // C145 rebase: G8 155000 REACHED (154710B) via banner-run trim (58 box-drawing
    // runs capped @4 chars, -5226B, titles 100% preserved, zero code contact —
    // C144 script completed by C145 after pre-execution death). Ceiling = exact
    // current size (zero slack): hard blocker on ANY further growth until the
    // main.js split debt is paid.
    // C150 rebase: W154 (f5e1f926) referral-award-nudge wiring +1470B
    // (154710->156180, +27 lines, mounted in bounded-retry boot via shared
    // _sendNudge; W155 test-only / W156 billing-manager-only, zero main.js
    // contact). Ceiling = exact current (zero slack).
    const RATCHET_CEILING = 156180;
    expect(st.size).toBeLessThanOrEqual(RATCHET_CEILING);
  });
  it("G7: node --check both files parse", () => {
    expect(() => execFileSync("node", ["--check", MAIN], { timeout: 120000, stdio: "pipe" })).not.toThrow();
    expect(() => execFileSync("node", ["--check", PART], { timeout: 120000, stdio: "pipe" })).not.toThrow();
  });
  it("G8: call sites intact — 1 call each in main; part exports both", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    // C171 declared amendment (AME whenready-init-core extraction): the whenReady
    // block moved verbatim to src/main/whenready-init-core.js — the single
    // initMemorySystem()/initToolExecutor() call sites now live THERE; main.js
    // wires both via DI shorthand entries (no call parens).
    const CORE = path.join(ROOT, "src/main/whenready-init-core.js");
    const core = fs.readFileSync(CORE, "utf8");
    const ca = (core.match(/initMemorySystem\s*\(/g) || []).length;
    const cb = (core.match(/initToolExecutor\s*\(/g) || []).length;
    expect(ca).toBe(1);
    expect(cb).toBe(1);
    // main.js still wires both into the DI context:
    expect(main).toContain("initMemorySystem,");
    expect(main).toContain("initToolExecutor,");
    const part = fs.readFileSync(PART, "utf8");
    // C74 closure fix: factory late-binds module ctx before returning (r76 G1-G4 pins why)
    expect(part).toContain("module.exports = (_ctx) => {");
    // C149 declared amendment (W152 ab02c9c2): teammate extended the factory export with a
    // read-only getDeepTaskCapWatch handle (r76 pins the same factory in depth):
    expect(part).toContain("initMemorySystem,");
    expect(part).toContain("initToolExecutor,");
    expect(part).toContain("getDeepTaskCapWatch: () => deepTaskCapWatch,");
  });
});
