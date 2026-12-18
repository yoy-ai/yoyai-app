/**
 * Skill Auto-Suggester (P2-3)
 * Dynamically matches user messages against skill keywords
 * and suggests relevant skills in the system prompt.
 *
 * Zero AI calls, zero tokens wasted — pure keyword matching.
 */

const SKILL_KEYWORDS = [
  {
    skillId: "cli-libreoffice",
    keywords: [
      "document",
      "docx",
      "word",
      "spreadsheet",
      "xlsx",
      "excel",
      "pdf",
      "powerpoint",
      "pptx",
      "presentation",
      "office",
    ],
    desc: "Create/edit Word, Excel, PowerPoint, PDF documents",
  },
  {
    skillId: "cli-drawio",
    keywords: [
      "draw.io",
      "drawio",
      "floor plan",
      "rack diagram",
      "network topology",
      "aws icons",
      "azure icons",
      "gcp icons",
      "kubernetes icons",
      "cloud architecture",
      "wireframe",
    ],
    desc: "Draw.io specialist: cloud icon architecture, floor plans, topology, pixel-precise layouts",
  },
  {
    skillId: "cli-mermaid",
    keywords: [
      "diagram",
      "architecture",
      "flowchart",
      "flow chart",
      "system design",
      "erd",
      "org chart",
      "sequence diagram",
      "gantt",
      "pie chart",
      "sequence",
      "er diagram",
      "mindmap",
      "timeline diagram",
    ],
    desc: "DEFAULT for all relationship diagrams (flowchart, org, ER, sequence, architecture)",
  },
  {
    skillId: "cli-inkscape",
    keywords: ["logo", "icon", "vector", "svg", "branding", "vector graphic"],
    desc: "Create SVG logos, icons, vector graphics",
  },
  {
    skillId: "cli-gimp",
    keywords: ["background remove", "image edit", "crop photo", "composite", "resize image", "filter", "retouch"],
    desc: "Image editing — resize, crop, filter, background removal",
  },
  {
    skillId: "cli-blender",
    keywords: ["3d model", "3d render", "3d scene", "blender", "3d object", "render scene", "texture"],
    desc: "Create 3D scenes, models, renders",
  },
  {
    skillId: "cli-audacity",
    keywords: ["audio edit", "podcast", "noise removal", "audio effect", "mix audio", "trim audio", "normalize audio"],
    desc: "Audio editing — trim, mix, effects, noise removal",
  },
  {
    skillId: "cli-obs",
    keywords: ["stream", "streaming", "obs studio", "scene collection", "recording setup", "broadcast"],
    desc: "OBS Studio scene and streaming setup",
  },
  {
    skillId: "cli-ollama",
    keywords: ["ollama", "local model", "local ai", "run model locally", "llama local", "download model"],
    desc: "Manage local Ollama AI models",
  },
  {
    skillId: "mac-keynote",
    keywords: ["keynote", "apple presentation", "slides mac", "pitch deck mac"],
    desc: "Create Apple Keynote presentations",
  },
  {
    skillId: "mac-numbers",
    keywords: ["numbers app", "apple spreadsheet", "numbers spreadsheet"],
    desc: "Create Apple Numbers spreadsheets",
  },
  {
    skillId: "mac-pages",
    keywords: ["pages app", "apple document", "pages document", "pages on mac"],
    desc: "Create Apple Pages documents",
  },
  {
    skillId: "deep-research-pro",
    keywords: [
      "deep research",
      "thorough analysis",
      "comprehensive study",
      "cite sources",
      "academic research",
      "in-depth report",
    ],
    desc: "Multi-source deep research with citations",
  },
  {
    skillId: "agent-team-orchestration",
    keywords: [
      "multiple agents",
      "team of agents",
      "multi-agent",
      "parallel tasks",
      "agent coordination",
      "delegate to agents",
    ],
    desc: "Orchestrate multi-agent teams for complex tasks",
  },
  {
    skillId: "cli-anygen",
    keywords: ["batch document", "bulk document", "ai generated layout", "batch content", "scale documents"],
    desc: "Generate documents/slides at scale via AnyGen",
  },
  {
    skillId: "session-wrap-up",
    keywords: ["wrap up session", "commit work", "extract learnings", "session summary", "end of day"],
    desc: "End-of-session automation — commit, extract learnings, persist rules",
  },
];

function suggestSkills(message, availableSkills = null, maxSuggestions = 3) {
  if (!message || typeof message !== "string" || message.length < 5) return [];
  const lower = message.toLowerCase();
  const matches = [];
  for (const skill of SKILL_KEYWORDS) {
    if (availableSkills && availableSkills.length > 0 && !availableSkills.includes(skill.skillId)) continue;
    let score = 0;
    const hitKeywords = [];
    for (const kw of skill.keywords) {
      if (lower.includes(kw.toLowerCase())) {
        score++;
        hitKeywords.push(kw);
      }
    }
    if (score > 0) matches.push({ skillId: skill.skillId, desc: skill.desc, score, matchedKeywords: hitKeywords });
  }
  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, maxSuggestions);
}

function buildSkillSuggestion(message, availableSkills = null) {
  const matches = suggestSkills(message, availableSkills);
  if (matches.length === 0) return "";
  let str = "\n\n### 💡 Skill Suggestions for This Task\n";
  str +=
    "> The following installed skills match the current request. Consider calling `mcp_get_skill(id)` to load full instructions before starting:\n\n";
  for (const m of matches) {
    str += "- **" + m.skillId + "** — " + m.desc + " (matched: " + m.matchedKeywords.join(", ") + ")\n";
  }
  str += "\n> This is a proactive suggestion — only use the skill if it genuinely helps the task.\n";
  return str;
}

module.exports = { buildSkillSuggestion };
