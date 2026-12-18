/**
 * a6-list-skills-includes-installed-packs.test.js — [2026-12-10] A6 :: internal:skills-discover-run
 *
 * WHY THIS EXISTS
 * Coverage-ledger A6 row "internal:skills-discover-run" (FAIL): after a skill pack is
 * installed, `list-skills` answers { success:true, skills:[] } while the Extensions tab
 * shows the same pack as installed.
 *
 * SOURCE FACTS (origin/main 7ab46cb68, read not assumed):
 *   • src/ipc/memory-skill-handlers.js:84 — ipcMain.handle("list-skills") reads ONE file:
 *       getPath("skillsJson", DATA_DIR)  →  <DATA_DIR>/skills.json
 *     If that file is absent it returns { success:true, skills:[] }.
 *   • src/mcp/skill-installer.js:333 — the installer registers every pack it installs in
 *       <dataRoot>/config/plugin-slots.json  ("UI-visible skill registry").
 *   • src/main/whenready-init-core.js:102 — the live PluginSlotManager is constructed with
 *       configDir = getPath("mcpConfig", DATA_DIR) === <DATA_DIR>/config, and persists to
 *       the same plugin-slots.json.
 *   • Nothing anywhere copies plugin-slots.json entries into skills.json.
 *   ⇒ Two registries, zero bridge: a pack installed through the real install path can
 *     never reach the `list-skills` result. That is the defect.
 *
 * This file REPLACES two earlier prescriptions of mine that were never merged
 * (0c6bbbf44 list-skills-includes-installed-pack, b7e47772f row125-skills-dual-registry-
 * prescription). Both assumed `new PluginSlotManager({ configDir: dataDir })`, i.e. a
 * plugin-slots.json directly under DATA_DIR. On main the file lives under DATA_DIR/config,
 * so those tests would have passed against a path production never reads. The harness here
 * derives every path from the same runtime/paths resolver the handler uses.
 *
 * G1/G2/G5/G6 are the defect gates (red on unfixed main). G3/G4/G7/G8 are green controls
 * pinning behaviour that must not regress.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.resolve(__dirname, "../../..");
const MOD_PATH = path.join(SRC, "src/ipc/memory-skill-handlers.js");
const { getPath } = require(path.join(SRC, "src/runtime/paths.js"));

/** Always returns a Promise — converts a synchronous throw into a rejection. */
function call(fn, ...args) {
  return new Promise((resolve, reject) => {
    try {
      Promise.resolve(fn(...args)).then(resolve, reject);
    } catch (e) {
      reject(e);
    }
  });
}

function buildIpcMain() {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
    removeHandler: (ch) => {
      delete handlers[ch];
    },
    on: () => {},
    removeAllListeners: () => {},
  };
  return { handlers, ipcMain };
}

function registerHandlers(dataDir) {
  const mod = require(MOD_PATH);
  const { handlers, ipcMain } = buildIpcMain();
  mod.register(ipcMain, { getDATA_DIR: () => dataDir });
  return handlers;
}

function makeSandbox() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "a6-list-skills-"));
}

function killSandbox(dir) {
  if (!dir) return;
  const real = fs.realpathSync(dir);
  const tmpRoot = fs.realpathSync(os.tmpdir());
  if (!real.startsWith(tmpRoot + path.sep)) return;
  if (!path.basename(real).startsWith("a6-list-skills-")) return;
  fs.rmSync(real, { recursive: true, force: true });
}

function slotsPathFor(dataDir) {
  return path.join(getPath("mcpConfig", dataDir), "plugin-slots.json");
}

const PACK_ENTRY = {
  id: "anthropic-official",
  name: "Anthropic Official Pack",
  description: "19 official agent skills",
  version: "1.0.0",
  author: "YOY Skill Installer",
  category: "skills",
  charCount: 220,
  enabled: true,
  addedAt: 1795197563251,
  source: "skill-installer",
  verified: true,
};

/** Writes config/plugin-slots.json in the exact shape plugin-slot-manager._saveState() writes. */
function writePluginSlots(dataDir, skills) {
  const slotsPath = slotsPathFor(dataDir);
  fs.mkdirSync(path.dirname(slotsPath), { recursive: true });
  fs.writeFileSync(
    slotsPath,
    JSON.stringify({ maxSlots: 0, maxContextChars: 15000, skills, savedAt: 1795197563251 }, null, 2),
    "utf8",
  );
  return slotsPath;
}

function writeSkillsJson(dataDir, skills) {
  const skillsPath = getPath("skillsJson", dataDir);
  fs.mkdirSync(path.dirname(skillsPath), { recursive: true });
  fs.writeFileSync(skillsPath, JSON.stringify(skills), "utf8");
  return skillsPath;
}

const names = (res) => (res.skills || []).map((s) => s?.name);

describe("A6 skills-discover-run — list-skills surfaces installed packs", () => {
  let dir;
  let H;

  beforeEach(() => {
    dir = makeSandbox();
    H = registerHandlers(dir);
  });

  afterEach(() => killSandbox(dir));

  // G1 RED — the reported flow: a pack is installed, skills.json does not exist.
  test("G1: a pack registered by the installer is listed when skills.json is absent", async () => {
    writePluginSlots(dir, { "anthropic-official": PACK_ENTRY });
    expect(fs.existsSync(getPath("skillsJson", dir))).toBe(false);

    const res = await call(H["list-skills"], {});

    expect(res.success).toBe(true);
    expect(names(res)).toContain("Anthropic Official Pack");
  });

  // G2 RED — production shape: skills.json exists but is an empty array.
  test("G2: an installed pack is listed when skills.json exists but is empty", async () => {
    writeSkillsJson(dir, []);
    writePluginSlots(dir, { "anthropic-official": PACK_ENTRY });

    const res = await call(H["list-skills"], {});

    expect(res.success).toBe(true);
    expect(names(res)).toContain("Anthropic Official Pack");
  });

  // G3 GREEN control — skills.json entries are still listed, and come first.
  test("G3: skills.json entries are still listed", async () => {
    writeSkillsJson(dir, [{ name: "Legacy JSON Skill", description: "d", handler: "h" }]);

    const res = await call(H["list-skills"], {});

    expect(res.success).toBe(true);
    expect(names(res)).toEqual(["Legacy JSON Skill"]);
  });

  // G4 GREEN control — empty state stays harmless.
  test("G4: no skills.json and no packs returns success:true, skills:[]", async () => {
    const res = await call(H["list-skills"], {});

    expect(res.success).toBe(true);
    expect(res.skills).toEqual([]);
  });

  // G5 RED — both registries populated: the result must be the union, skills.json first.
  test("G5: skills.json and installed packs are merged, skills.json first, no duplicates", async () => {
    writeSkillsJson(dir, [{ name: "Legacy JSON Skill", description: "d", handler: "h" }]);
    writePluginSlots(dir, {
      "anthropic-official": PACK_ENTRY,
      fetch: { ...PACK_ENTRY, id: "fetch", name: "Fetch" },
    });

    const res = await call(H["list-skills"], {});

    expect(res.success).toBe(true);
    expect(names(res)).toEqual(["Legacy JSON Skill", "Anthropic Official Pack", "Fetch"]);
    expect(names(res).filter((n, i, a) => a.indexOf(n) !== i)).toEqual([]);
  });

  // G6 RED — a disabled pack is still an installed skill: listed, flagged not enabled.
  test("G6: a disabled pack is listed with enabled:false", async () => {
    writePluginSlots(dir, { "anthropic-official": { ...PACK_ENTRY, enabled: false } });

    const res = await call(H["list-skills"], {});

    expect(res.success).toBe(true);
    const entry = res.skills.find((s) => s && s.name === "Anthropic Official Pack");
    expect(entry).toBeTruthy();
    expect(entry.enabled).toBe(false);
  });

  // G7 GREEN control — the pack registry must never break the skills.json result.
  test("G7: a corrupt plugin-slots.json is skipped and skills.json still lists", async () => {
    writeSkillsJson(dir, [{ name: "Legacy JSON Skill", description: "d", handler: "h" }]);
    const slotsPath = slotsPathFor(dir);
    fs.mkdirSync(path.dirname(slotsPath), { recursive: true });
    fs.writeFileSync(slotsPath, "{ not json", "utf8");

    const res = await call(H["list-skills"], {});

    expect(res.success).toBe(true);
    expect(names(res)).toEqual(["Legacy JSON Skill"]);
  });

  // G7b GREEN control — a plugin-slots.json with no usable skills map degrades to skills.json only.
  test("G7b: a plugin-slots.json without a skills object is ignored", async () => {
    writeSkillsJson(dir, [{ name: "Legacy JSON Skill", description: "d", handler: "h" }]);
    const slotsPath = slotsPathFor(dir);
    fs.mkdirSync(path.dirname(slotsPath), { recursive: true });
    fs.writeFileSync(slotsPath, JSON.stringify({ maxSlots: 0, skills: "oops" }), "utf8");

    const res = await call(H["list-skills"], {});

    expect(res.success).toBe(true);
    expect(names(res)).toEqual(["Legacy JSON Skill"]);
  });

  // G8 GREEN control — missing DATA_DIR still degrades to empty success, not a throw.
  test("G8: missing DATA_DIR still returns success:true, skills:[]", async () => {
    const bare = registerHandlers(null);
    const res = await call(bare["list-skills"], {});

    expect(res.success).toBe(true);
    expect(res.skills).toEqual([]);
  });
});
