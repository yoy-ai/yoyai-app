/**
 * Curated Skill Packs Catalog
 * ───────────────────────────
 * Strategy: "少量精選 + AI 幫你搵" — a SMALL curated catalog of verified,
 * high-quality skill packs (not 100+ individually-curated skills).
 *
 * Selection criteria (Q-Gate):
 *   1. Official or extremely well-established source (100k+ stars / official vendor)
 *   2. Actively maintained (updated within months)
 *   3. Zero API keys required — install and go
 *   4. skills/ folder structure compatible with skills-mcp serving (auto-detected)
 *
 * Beyond this catalog, agents can install ANY skill on-demand via
 * skill-installer.js (repo/local) — the catalog is the storefront,
 * not the boundary.
 */

const SKILL_PACKS = [
  {
    id: "anthropic-official",
    name: "Anthropic Official Pack",
    desc: "19 official agent skills from Anthropic — document creation (Word/Excel/PowerPoint/PDF), canvas design, frontend design, brand guidelines, skill creator & more. The exact skills that power Claude's document capabilities.",
    repo: "https://github.com/anthropics/skills",
    skillsDir: "skills",
    ref: "main",
    stars: 175679,
    license: "Apache-2.0 (mostly; some source-available)",
    category: "Documents & Design",
    icon: "🏛️",
    featured: true,
    official: true,
    contents: [
      "docx — create/edit Word documents",
      "xlsx — Excel spreadsheets with formulas & charts",
      "pptx — PowerPoint presentations",
      "pdf — PDF processing, form filling, assembly",
      "canvas-design — visual art & posters",
      "frontend-design — UI/frontend aesthetics",
      "brand-guidelines — brand consistency checks",
      "skill-creator — build new skills",
      "mcp-builder — build MCP servers",
      "algorithmic-art — generative art",
      "webapp-testing — browser testing",
      "web-artifacts-builder — interactive web artifacts",
      "doc-coauthoring — collaborative writing",
      "internal-comms — workplace writing",
      "theme-factory — theming & styling",
      "claude-api — Claude API usage",
      "academy-guide — learning paths",
      "slack-gif-creator — GIFs for Slack",
      "discernment-nudge — judgement prompts",
    ],
  },
  {
    id: "superpowers-dev",
    name: "Superpowers — Dev Workflow",
    desc: "14 battle-tested software development methodology skills: test-driven development, systematic debugging, code review, planning, git worktrees, verification-before-completion. The most-starred agent skills repo on GitHub (284k★).",
    repo: "https://github.com/obra/superpowers",
    skillsDir: "skills",
    ref: "main",
    stars: 284729,
    license: "MIT",
    category: "Developer Workflow",
    icon: "⚡",
    featured: true,
    official: false,
    contents: [
      "test-driven-development",
      "systematic-debugging",
      "writing-plans / executing-plans",
      "requesting-code-review / receiving-code-review",
      "brainstorming",
      "subagent-driven-development",
      "dispatching-parallel-agents",
      "using-git-worktrees",
      "finishing-a-development-branch",
      "verification-before-completion",
      "writing-skills",
      "using-superpowers",
    ],
  },
];

/**
 * Get the catalog (for IPC "skill-catalog").
 * @param {string|null} dataRoot — current instance dataRoot (to mark installed packs)
 */
function getSkillCatalog(dataRoot) {
  const boundaryFs = require("../runtime/util/boundary-fs");
  const path = require("path");
  const { noteOnce } = require("../runtime/once-log");
  const packs = SKILL_PACKS.map((p) => {
    let installed = false;
    if (dataRoot) {
      try {
        installed = boundaryFs.exists(path.join(dataRoot, "Extensions", p.id, "yoy-plugin.json"));
      } catch (err) { noteOnce("skill-catalog:getSkillCatalog:probe", err); }
    }
    return { ...p, installed };
  });
  return packs;
}

module.exports = { SKILL_PACKS, getSkillCatalog };
