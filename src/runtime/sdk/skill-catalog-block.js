"use strict";
/**
 * Skill Catalog block — "## 🗺️ INSTALLED SKILLS CATALOG" + skill list +
 * Quick Reference mapping + P2-3 dynamic auto-suggest.
 * [AME C450] Extracted verbatim from system-prompt-builder.js (was inline
 * L392-446, after C448 self-awareness knife). Factory: consumes currentMessage,
 * returns the full catalog section ("" when no pluginSlotManager / empty
 * catalog). String literals and try/catch semantics byte-identical.
 */
const { buildSkillSuggestion } = require("./skill-suggester.js"); // P2-3: Dynamic skill auto-suggest

function buildSkillCatalog(currentMessage) {
  let out = "";
  // ── Skill Catalog (always inject — lets LLM know what skills exist) ──
  try {
    const slotMgr = global.pluginSlotManager;
    if (slotMgr && typeof slotMgr.getSkillCatalog === "function") {
      const catalog = slotMgr.getSkillCatalog();
      if (catalog && catalog.length > 0) {
        let catStr = "\n\n## 🗺️ INSTALLED SKILLS CATALOG\n";
        catStr +=
          "> " +
          catalog.length +
          " skill(s) available. These are domain-specific instruction sets you can activate on demand.\n";
        catStr +=
          "> HOW TO USE: Review the list below. If any skill matches the current task, call mcp_get_skill(id) to load its full instructions BEFORE starting work.\n";
        catStr +=
          "> Do NOT skip this step — skills contain critical workflow steps, tool sequences, and quality gates.\n\n";
        for (const s of catalog) {
          const tag = s.source === "mcp" ? " [MCP" + (s.skillCount ? ":" + s.skillCount + " skills" : "") + "]" : "";
          catStr += "- **" + s.id + "**" + tag + ": " + s.desc + "\n";
        }
        catStr +=
          "\n> Remember: This catalog shows skill NAMES and DESCRIPTIONS only. Use mcp_get_skill to read the full instruction set for any skill that applies.\n";
        // P2-3: Skill keyword auto-suggest — helps LLM discover relevant skills proactively
        catStr += "\n### Quick Reference — When to Load a Skill\n";
        catStr += "- Document/Office/spreadsheet/PDF → **cli-libreoffice**, **mac-pages**, **mac-numbers**\n";
        catStr += "- Diagram/architecture/flowchart → **cli-drawio**, **cli-mermaid**\n";
        catStr += "- Logo/icon/vector graphics → **cli-inkscape**\n";
        catStr += "- Image editing/background removal → **cli-gimp**\n";
        catStr += "- 3D scene/rendering → **cli-blender**\n";
        catStr += "- Audio/editing/podcast → **cli-audacity**\n";
        catStr += "- Streaming/recording → **cli-obs**\n";
        catStr += "- Local AI models → **cli-ollama**\n";
        catStr += "- Presentation/slides → **mac-keynote**\n";
        catStr += "- Deep research/multi-source → **deep-research-pro**\n";
        catStr += "- Code patterns/testing/security → **ecc-skills**\n";
        catStr += "- AI tool tracking/competitor analysis → **airadar**\n";
        catStr += "- Session wrap-up/git commit → **session-wrap-up**\n";
        catStr += "- Multi-agent team orchestration → **agent-team-orchestration**\n";
        catStr += "- UI/UX design system → **ui-ux-pro-max**\n";
        catStr += "- Simplest solution/no over-engineering → **ponytail**\n";
        out += catStr;
        // P2-3: Dynamic skill auto-suggest — match user's current message to skills
        try {
          if (currentMessage && currentMessage.trim().length > 5) {
            const availIds = catalog.map(s => s.id);
            const suggestion = buildSkillSuggestion(currentMessage, availIds);
            if (suggestion) out += suggestion;
          }
        } catch (_) { /* non-fatal */ }
      }
    }
  } catch (_) {
    /* non-fatal — skill catalog is optional */
  }


  return out;
}

module.exports = { buildSkillCatalog };
