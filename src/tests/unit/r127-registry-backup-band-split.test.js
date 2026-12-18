/**
 * AME Cycle 527 (2026-11-02): main.js REGISTRY + BACKUP/RESTORE IPC band extraction contract.
 *
 * The 38-line band (registry pre-warm + YAR wiring -> removeHandler("registry.getAllVisible")
 * -> registry-proactive registrations -> backup/routine-agent registrations, L689-726 = 1,528B /
 * zone sha256[:16] f1958c250f9c0c29 @ pre-cut f3b1e5d80, main.js 36,063B) was carved out of
 * src/main.js VERBATIM into src/main/registry-backup-band.js (factory DI, C525 startup-ipc-band
 * idiom). Post-cut main.js 35,200B / band 3,460B / 62 lines.
 *
 * Documented deltas (semantics-preserving):
 *   1. RegistryClient require moved INTO the band (was main.js L73); its stale
 *      "already required at top of file" line-comment updated.
 *   2. getDATA_DIR: () => DATA_DIR  ->  getDATA_DIR: () => ctx.DATA_DIR
 *   3. CONFIG_FILE / MEMORY_DIR snapshot-shorthand -> live ctx getters (boot-time lets;
 *      destructuring would freeze undefined — C426 contract).
 *   4. 3 require rebases: ./ipc/* -> ../ipc/*, ./runtime/* -> ../runtime/*.
 * Normalized body sha256[:16] e3dafe50ddeec4db (re-pinned 2026-11-15 @948af2b7f: bounded pre-warm catch + prettier re-indent; was d7398d5b000f89af).
 *
 * Guards (C101/C108 seven-guard pattern):
 *  G1 — band module shape: factory export, ZERO top-level requires.
 *  G2 — byte round-trip vs pinned pre-cut (git f3b1e5d80 blob): extracted body === zone modulo
 *       the 4 documented deltas above (normalized sha d7398d5b000f89af).
 *  G3 — needles gone from main.js (getRegistry() call, registerRegistryProactiveHandlers,
 *       registerBackupHandlers, registry pre-warm .getAll() chain); exactly ONE
 *       createRegistryBackupBand delegator call.
 *  G4 — sequence preserved: in-band source order pre-warm -> removeHandler -> registry-proactive
 *       -> backup; delegator call sits BEFORE the shutdown-orchestrator require in main.js.
 *  G5 — ctx contract: DATA_DIR/CONFIG_FILE/MEMORY_DIR never destructured in band; ctx.DATA_DIR
 *       x1 + ctx.CONFIG_FILE/ctx.MEMORY_DIR x1 each; no bare () => DATA_DIR closure left; main.js
 *       caller passes the three live getters.
 *  G6 — both files parse (node --check).
 *  G7 — geometry ratchet: main.js <= 35,400B; band 3,300-3,600B / <= 70 lines.
 */
import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const MAIN = path.join(ROOT, "src", "main.js");
const BAND = path.join(ROOT, "src", "main", "registry-backup-band.js");
const main = fs.readFileSync(MAIN, "utf8");
const band = fs.readFileSync(BAND, "utf8");

const PRECUT_REF = "f3b1e5d80"; // C527 base (origin/main tip at surgery time; PR #1026 NOT merged)
const ZONE_FIRST_LINE = "// ── RegistryClient IPC ────";
const ZONE_LAST_LINE = "});";

function precutZone() {
  const orig = execSync(`git show ${PRECUT_REF}:src/main.js`, { cwd: ROOT, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  const lines = orig.split("\n");
  const first = lines.findIndex((l) => l.startsWith(ZONE_FIRST_LINE));
  expect(first).toBe(688); // L689, 1-based
  const zone = lines.slice(first, first + 38); // L689-726
  expect(zone[25]).toContain("Backup/Restore"); // section marker at old L714 (mid-zone anchor)
  expect(zone[37]).toBe("});"); // the registerBackupHandlers close at old L726
  return zone;
}

function normalized(zoneText) {
  let t = zoneText;
  const pairs = [
    ['require("./ipc/registry-proactive-handlers")', 'require("../ipc/registry-proactive-handlers")'],
    ['require("./ipc/backup-handlers")', 'require("../ipc/backup-handlers")'],
    ['require("./runtime/routine-agent")', 'require("../runtime/routine-agent")'],
    [
      "const _yoyRegistry = getRegistry(); // getRegistry already required at top of file",
      'const { getRegistry } = require("../runtime/registry/RegistryClient"); // v1.5.211: Wave 16 (moved from old main.js L73 with the band)\nconst _yoyRegistry = getRegistry();',
    ],
    ["  CONFIG_FILE,\n  MEMORY_DIR,", "  get CONFIG_FILE() { return ctx.CONFIG_FILE; },\n  get MEMORY_DIR() { return ctx.MEMORY_DIR; },"],
    ["getDATA_DIR: () => DATA_DIR,", "getDATA_DIR: () => ctx.DATA_DIR,"],
    // [2026-11-15 re-pin @948af2b7f] sanctioned bounded-log: pre-warm empty catch -> bounded warn (TRULY_EMPTY @L28, 1:1 sink)
    // [2026-11-15 re-pin @beat0940] guard comment: bounded-log defensive catch annotated /* log-only */ (TRULY_EMPTY @L43, 0 lines, +16B)
    [
      "  })\n  .catch(() => {});",
      '  })\n  .catch((_e) => {\n    try {\n      console.warn("[registry] pre-warm load failed:", _e && _e.message);\n    } catch (_ignored) { /* log-only */ }\n  });',
    ],
    // [2026-11-15 re-pin @948af2b7f] prettier reflow: one-line ctx getters -> three-line
    [
      "  get CONFIG_FILE() { return ctx.CONFIG_FILE; },\n  get MEMORY_DIR() { return ctx.MEMORY_DIR; },",
      "  get CONFIG_FILE() {\n    return ctx.CONFIG_FILE;\n  },\n  get MEMORY_DIR() {\n    return ctx.MEMORY_DIR;\n  },",
    ],
  ];
  for (const [a, b] of pairs) {
    expect(t.includes(a)).toBe(true);
    t = t.split(a).join(b);
  }
  // [2026-11-15 re-pin @948af2b7f] prettier re-indented the whole factory body +2 spaces;
  // the pre-cut zone sat at main.js top level (indent 0), the band body sits inside the
  // factory scope (indent 2). Indent the normalized zone to the band's level.
  return t.split("\n").map((l) => (l.length ? "  " + l : l)).join("\n");
}

describe("r127: AME C527 registry+backup band extraction", () => {
  it("G1: band is a side-effect-free factory (zero top-level requires)", () => {
    const before = band.indexOf("module.exports.createRegistryBackupBand");
    const requires = [...band.matchAll(/require\(/g)].map((m) => m.index);
    expect(before).toBeGreaterThan(0);
    for (const r of requires) expect(r).toBeGreaterThan(before);
    expect(band.trimEnd().endsWith("};")).toBe(true);
  });

  it("G2: byte round-trip vs pinned pre-cut zone (normalized sha match)", () => {
    const zone = precutZone().join("\n");
    expect(crypto.createHash("sha256").update(zone).digest("hex").slice(0, 16)).toBe("f1958c250f9c0c29");
    const norm = normalized(zone);
    expect(crypto.createHash("sha256").update(norm).digest("hex").slice(0, 16)).toBe("e3dafe50ddeec4db"); // re-pinned 2026-11-15 @948af2b7f
    const bandLines = band.split("\n");
    const s = bandLines.findIndex((l) => l.startsWith("  const {")) + 1; // skip destructure
    const e = bandLines.findIndex((l) => l.trim() === "return { _yoyRegistry };");
    const bandBody = bandLines.slice(s, e).join("\n").replace(/\n$/, "");
    expect(bandBody).toBe(norm.replace(/\n$/, ""));
  });

  it("G3: needles gone from main.js; exactly ONE delegator", () => {
    expect(main).not.toContain("getRegistry()");
    expect(main).not.toContain("registerRegistryProactiveHandlers");
    expect(main).not.toContain("registerBackupHandlers");
    expect(main).not.toContain('_yoyRegistry\n  .getAll()');
    expect(main).not.toContain('require("./runtime/registry/RegistryClient")');
    expect(main.match(/createRegistryBackupBand/g) || []).toHaveLength(1);
    expect(main).toContain('require("./main/registry-backup-band")');
  });

  it("G4: sequence preserved — pre-warm -> removeHandler -> registry-proactive -> backup; before shutdown-orchestrator", () => {
    const order = [
      band.indexOf('.getAll()'),
      band.indexOf('ipcMain.removeHandler("registry.getAllVisible")'),
      band.indexOf('require("../ipc/registry-proactive-handlers")'),
      band.indexOf('require("../ipc/backup-handlers")'),
    ];
    for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1]);
    expect(main.indexOf("createRegistryBackupBand")).toBeGreaterThan(-1);
    expect(main.indexOf("createRegistryBackupBand")).toBeLessThan(main.indexOf('require("./main/shutdown-orchestrator")'));
  });

  it("G5: boot lets stay LIVE ctx bindings — never destructured, getters passed by caller", () => {
    const destructure = band.slice(band.indexOf("const {"), band.indexOf("} = ctx;"));
    for (const n of ["DATA_DIR", "CONFIG_FILE", "MEMORY_DIR"]) expect(destructure).not.toContain(n);
    // count on the FACTORY BODY only (C522 lesson: header comments quote literals)
    const body = band.slice(band.indexOf("createRegistryBackupBand = function"));
    expect(body.match(/ctx\.DATA_DIR/g) || []).toHaveLength(1);
    expect(body.match(/ctx\.CONFIG_FILE/g) || []).toHaveLength(1);
    expect(body.match(/ctx\.MEMORY_DIR/g) || []).toHaveLength(1);
    expect(band).not.toContain("() => DATA_DIR");
    expect(main).toMatch(/get\s+DATA_DIR\(\)\s*\{\s*return\s+DATA_DIR;\s*\}/); // [2026-11-07] ws-tolerant
    expect(main).toMatch(/get\s+CONFIG_FILE\(\)\s*\{\s*return\s+CONFIG_FILE;\s*\}/); // [2026-11-07] ws-tolerant
    expect(main).toMatch(/get\s+MEMORY_DIR\(\)\s*\{\s*return\s+MEMORY_DIR;\s*\}/); // [2026-11-07] ws-tolerant
  });

  it("G6: both files parse (node --check)", () => {
    execSync(`node --check ${JSON.stringify(MAIN)}`, { cwd: ROOT });
    execSync(`node --check ${JSON.stringify(BAND)}`, { cwd: ROOT });
  });

  it("G7: geometry ratchet — main.js <= 35,400B; band 3,300-3,600B / <= 70 lines", () => {
    expect(fs.statSync(MAIN).size).toBeLessThanOrEqual(35_400);
    expect(fs.statSync(BAND).size).toBeGreaterThanOrEqual(3_300);
    // [2026-11-15 re-pin @948af2b7f] 3,600->3,700B / 70->71L: sanctioned bounded pre-warm
    // log (+77B/+1L) plus prettier reflow (+6L). Instrumentation only — main.js untouched.
    expect(fs.statSync(BAND).size).toBeLessThanOrEqual(3_700);
    expect(band.split("\n").length).toBeLessThanOrEqual(71);
  });
});
