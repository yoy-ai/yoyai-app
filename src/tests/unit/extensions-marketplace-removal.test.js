import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const HTML = path.join(ROOT, "src/renderer/index.html");
const EXTENSIONS = path.join(ROOT, "src/renderer/js/extensions-tab.js");
const SKILLS = path.join(ROOT, "src/renderer/js/skills-mcp.js");
const REGISTRY = path.join(ROOT, "src/renderer/js/extensions-tab-mcp-registry.js");

describe("Extensions UX: no unsupported skill marketplace", () => {
  it("removes remote marketplace/registry entry points from the user-facing Extensions tab", () => {
    const html = fs.readFileSync(HTML, "utf8");
    expect(html).not.toContain("openMcpRegistryBrowser");
    expect(html).not.toContain("mcp-registry-modal");
    expect(html).not.toContain("skillAddFile()");
    expect(html).not.toContain("ext_looking_for_more_apps_browse_the_full_");
    expect(html).not.toContain("ext_load_skill_file");
    expect(html).not.toContain("extensions-tab-mcp-registry.js");
  });

  it("removes remote registry implementation and stale window exports", () => {
    expect(fs.existsSync(REGISTRY)).toBe(false);
    const src = fs.readFileSync(EXTENSIONS, "utf8");
    expect(src).not.toContain("registry.modelcontextprotocol.io");
    expect(src).not.toContain("openMcpRegistryBrowser");
    expect(src).not.toContain("searchMcpRegistry");
  });

  it("does not promise marketplace browsing/downloads in installed-item empty states", () => {
    const src = fs.readFileSync(SKILLS, "utf8");
    expect(src).not.toContain("browse and install MCP tools");
    expect(src).not.toContain("1000+ community servers");
    expect(src).toContain("No local skills or MCP connections have been added yet.");
  });

  it("keeps supported local MCP/custom app controls available", () => {
    const html = fs.readFileSync(HTML, "utf8");
    expect(html).toContain('id="ext-custom-mcp"');
    expect(html).toContain("addCustomMcpServer()");
    expect(html).toContain("toolPluginAddLocal()");
    expect(html).toContain('id="unified-addon-list"');
  });
});
