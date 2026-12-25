/**
 * W1227 — External SKILL.md skills: isolated E2E (no product state touched).
 *
 * 2026-12-19 MCP audit asked: can a user bring an outside Claude/Codex-style
 * skill (a SKILL.md with YAML frontmatter + markdown body) and have it work?
 * Two intake paths exist and neither had an end-to-end test:
 *
 *   1. plugin-slot-manager.registerSkill(file) — the "Add SKILL.md" lane.
 *      Parses frontmatter, stores content, persists to config/plugin-slots.json.
 *   2. skill-installer.installSkill({local}) — a skills/ pack (Claude
 *      Agent-Skills layout: skills/<name>/SKILL.md) → auto-detected as
 *      skills-mcp serving, manifest + mcp-servers.json + plugin-slots.json.
 *
 * Everything runs against a fresh os.tmpdir() dataRoot — zero writes outside it.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { PluginSlotManager } = require("../../mcp/plugin-slot-manager.js");
const installer = require("../../mcp/skill-installer.js");

const mkTmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

describe("W1227 — outside SKILL.md skill works end-to-end (isolated)", () => {
  it("path 1 — plugin slot manager: register → enable → survives restart → remove", () => {
    const tmp = mkTmp("yoy-skill-slot-");
    try {
      const cfgDir = path.join(tmp, "config");
      fs.mkdirSync(cfgDir, { recursive: true });
      const skillFile = path.join(tmp, "SKILL.md");
      fs.writeFileSync(
        skillFile,
        "---\nname: My Claude Skill\ndescription: Does external things\nversion: 1.2.3\n---\n\n# My Claude Skill\n\nFollow these steps exactly.\n",
      );

      const mgr = new PluginSlotManager({ configDir: cfgDir, maxSlots: 0 });
      const reg = mgr.registerSkill(skillFile);
      expect(reg.success).toBe(true);
      expect(reg.skill.id).toBe("my-claude-skill");
      expect(reg.skill.description).toBe("Does external things");
      expect(reg.skill.content).toContain("Follow these steps exactly.");

      const toggled = mgr.toggleSkill("my-claude-skill", true);
      expect(toggled.success).toBe(true);
      expect(fs.existsSync(path.join(cfgDir, "plugin-slots.json"))).toBe(true);

      // "restart": a fresh manager must load the persisted enabled skill
      const mgr2 = new PluginSlotManager({ configDir: cfgDir, maxSlots: 0 });
      expect(mgr2.skills.has("my-claude-skill")).toBe(true);
      expect(mgr2.skills.get("my-claude-skill").enabled).toBe(true);

      const rm = mgr2.removeSkill("my-claude-skill");
      expect(rm.success).toBe(true);
      const mgr3 = new PluginSlotManager({ configDir: cfgDir, maxSlots: 0 });
      expect(mgr3.skills.has("my-claude-skill")).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("path 2 — skill-installer: skills/<name>/SKILL.md pack → skills-mcp + mcp + slots + manifest", () => {
    const tmp = mkTmp("yoy-skill-install-");
    try {
      const dataRoot = path.join(tmp, "data");
      fs.mkdirSync(dataRoot, { recursive: true });
      const src = path.join(tmp, "repo");
      fs.mkdirSync(path.join(src, "skills", "demo-skill"), { recursive: true });
      fs.writeFileSync(
        path.join(src, "skills", "demo-skill", "SKILL.md"),
        "---\nname: Demo Skill\ndescription: demo skill from outside\n---\n\nBody text\n",
      );

      const res = installer.installSkill({ instance: dataRoot, local: src, name: "ext-demo" });
      expect(res.success).toBe(true);
      expect(res.servingMethod).toBe("skills-mcp");

      const mcp = JSON.parse(fs.readFileSync(path.join(dataRoot, "config", "mcp-servers.json"), "utf8"));
      expect(mcp["ext-demo"]).toBeTruthy();
      expect(mcp["ext-demo"].command).toBe("npx");
      expect(mcp["ext-demo"].args.join(" ")).toContain("skills-mcp");

      const slots = JSON.parse(fs.readFileSync(path.join(dataRoot, "config", "plugin-slots.json"), "utf8"));
      expect(slots.skills["ext-demo"]).toBeTruthy();
      expect(slots.skills["ext-demo"].enabled).toBe(true);

      expect(fs.existsSync(path.join(dataRoot, "Extensions", "ext-demo", "yoy-plugin.json"))).toBe(true);

      // status() confirms UI visibility for both registries
      const st = installer.status(dataRoot, true);
      expect(JSON.stringify(st)).toContain("ext-demo");

      const rm = installer.removeSkill(dataRoot, "ext-demo");
      expect(rm.success).toBe(true);
      expect(rm.removed).toEqual({ mcp: true, slots: true, dir: true });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
