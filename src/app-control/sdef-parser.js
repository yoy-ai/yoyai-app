/**
 * sdef-parser.js — macOS App Dictionary Parser (PR #90)
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs `sdef /Applications/App.app` to get the app's own AppleScript dictionary
 * as authoritative XML, then parses it into a structured action map.
 *
 * This is ground truth — not a guess, not a template. Apple ships this in every
 * scriptable .app. We just read it.
 *
 * Output shape per command:
 *   { description, params: [{ name, type, description, optional }], returns }
 * ─────────────────────────────────────────────────────────────────────────────
 */

const { exec } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const path = require("path");
const os = require("os");

const execAsync = promisify(exec);

// ── sdef can be very verbose (thousands of standard suite entries) ────────────
// These are inherited from StandardAdditions / every app — skip them so we only
// surface app-specific commands that are actually useful.
const SKIP_SUITES = new Set(["Standard Suite", "Text Suite", "Type Definitions", "Legacy Suite"]);

const SKIP_COMMANDS = new Set([
  "run",
  "reopen",
  "open",
  "print",
  "quit", // generic lifecycle (we handle these)
  "count",
  "delete",
  "duplicate",
  "exists",
  "make",
  "move",
  "close",
  "save", // keep close/save? they're useful — removed from skip
]);
// Actually let's keep open/quit — they're safe to list
SKIP_COMMANDS.delete("close");
SKIP_COMMANDS.delete("save");

/**
 * Parse a .app's sdef dictionary into an action map.
 * @param {string} appPath  e.g. "/Applications/Safari.app"
 * @returns {Promise<object|null>}  { actions: Map<name, {description, params}>, source: 'sdef' }
 */
async function parseSdef(appPath) {
  if (!fs.existsSync(appPath)) return null;

  let xml;
  try {
    const { stdout } = await execAsync(`sdef "${appPath}"`, { timeout: 8000 });
    xml = stdout.trim();
  } catch (_) {
    return null; // app has no sdef (not scriptable)
  }
  if (!xml || xml.length < 50) return null;

  return parseSdefXml(xml, appPath);
}

/**
 * Parse sdef XML string → action map.
 * Uses a lightweight regex-based parser (no XML lib needed).
 */
function parseSdefXml(xml, appPath) {
  const actions = {};
  let currentSuite = null;

  // Split into lines for simple streaming parse
  const lines = xml.split("\n");
  let inSkippedSuite = false;
  const depth = 0;
  let currentCmd = null;
  let cmdLines = [];

  for (const line of lines) {
    const trimmed = line.trim();

    // Track suite names
    const suiteMatch = trimmed.match(/^<suite[^>]+name="([^"]+)"/);
    if (suiteMatch) {
      currentSuite = suiteMatch[1];
      inSkippedSuite = SKIP_SUITES.has(currentSuite);
      continue;
    }
    if (trimmed === "</suite>") {
      inSkippedSuite = false;
      currentSuite = null;
      currentCmd = null;
      cmdLines = [];
      continue;
    }

    if (inSkippedSuite) continue;

    // Track command blocks
    const cmdMatch = trimmed.match(/^<command[^>]+name="([^"]+)"/);
    if (cmdMatch) {
      currentCmd = cmdMatch[1];
      cmdLines = [trimmed];
      continue;
    }
    if (currentCmd) {
      cmdLines.push(trimmed);
      if (trimmed === "</command>") {
        const parsed = parseCommandBlock(currentCmd, cmdLines.join("\n"));
        if (parsed && !SKIP_COMMANDS.has(parsed.name)) {
          actions[parsed.name] = parsed;
        }
        currentCmd = null;
        cmdLines = [];
      }
    }

    // Also catch class/element entries that represent readable properties
    const classMatch = trimmed.match(/^<class[^>]+name="([^"]+)"[^>]*description="([^"]+)"/);
    if (classMatch && currentSuite) {
      // Classes tell us what properties exist — skip for now, focus on commands
    }
  }

  if (Object.keys(actions).length === 0) return null;

  return {
    source: "sdef",
    appPath,
    actions,
    actionNames: Object.keys(actions),
  };
}

function parseCommandBlock(name, block) {
  // Description
  const descMatch = block.match(/description="([^"]+)"/);
  const description = descMatch ? descMatch[1] : `Run ${name}`;

  // Parameters
  const params = [];
  // T2-BC: parsed in two bounded stages. The previous one-shot ladder
  // (`[^>]*` `(?:description="…")?` `[^>]*` `(?:type="…")?` `[^>]*` …) let several
  // `[^>]*` runs compete for the same characters, which is the canonical
  // unsafe-regex shape. Stage 1 isolates each tag (a single `[^>]*`), stage 2 reads
  // attributes off that isolated string (a single `([A-Za-z-]+)="([^"]*)"`).
  // Both stages are provably linear: one quantifier per character class, no nesting.
  const tagRegex = /<(?:parameter|direct-parameter)([^>]*)>/g;
  const attrRegex = /([A-Za-z][A-Za-z-]*)="([^"]*)"/g;
  let tagMatch;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((tagMatch = tagRegex.exec(block)) !== null) {
    const attrs = {};
    attrRegex.lastIndex = 0;
    let attrMatch;
    // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
    while ((attrMatch = attrRegex.exec(tagMatch[1])) !== null) {
      attrs[attrMatch[1]] = attrMatch[2];
    }
    // A parameter only counts when it carries a non-empty name="…" (as before).
    if (!attrs.name) continue;
    params.push({
      name: attrs.name,
      description: attrs.description || "",
      type: attrs.type || "string",
      optional: attrs.optional !== "no",
    });
  }

  // Return type
  const retMatch = block.match(/<result[^>]*type="([^"]+)"/);
  const returns = retMatch ? retMatch[1] : null;

  return { name, description, params, returns };
}

/**
 * Format parsed sdef result into a human + AI readable capability string.
 */
function formatSdefCapabilities(parsed, appName) {
  if (!parsed?.actions) return null;

  const lines = [`${appName} — scriptable via AppleScript (source: app dictionary)`];
  lines.push("");
  lines.push("Available actions:");

  for (const [name, info] of Object.entries(parsed.actions)) {
    const paramStr = info.params.length
      ? info.params.map((p) => `${p.optional ? "[" : ""}${p.name}:${p.type}${p.optional ? "]" : ""}`).join(", ")
      : "";
    const sig = paramStr ? `${name}(${paramStr})` : name;
    lines.push(`  • ${sig}`);
    if (info.description) lines.push(`    ${info.description}`);
    if (info.returns) lines.push(`    → returns: ${info.returns}`);
  }

  return lines.join("\n");
}

module.exports = { parseSdef };
