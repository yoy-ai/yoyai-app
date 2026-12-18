/**
 * cli-discovery.js — CLI Tool Self-Documentation Parser (PR #90)
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs `binary --help` (and `binary help` / `binary -h`) to extract the tool's
 * own subcommands and flags. Turns them into a structured action map the AI
 * can use directly.
 *
 * Works with: git, code (VS Code), docker, brew, ffmpeg, gh, npm, node, etc.
 * Output shape:
 *   { source: 'cli-help', binary, commands: [{ name, description, usage }] }
 * ─────────────────────────────────────────────────────────────────────────────
 */

const { exec } = require("child_process");
const { promisify } = require("util");

const execAsync = promisify(exec);

// Flags to try in order — stop on first success
const HELP_FLAGS = ["--help", "-h", "help", "--version"];

// Max help text to parse (some tools dump kilobytes — cap it)
const MAX_HELP_BYTES = 8000;

/**
 * Discover a CLI tool's commands by running its help flag.
 * @param {string} binaryPath  Full path or name in PATH e.g. "/usr/bin/git" or "git"
 * @returns {Promise<object|null>}
 */
async function discoverCLI(binaryPath) {
  let helpText = null;

  for (const flag of HELP_FLAGS) {
    try {
      const { stdout, stderr } = await execAsync(`"${binaryPath}" ${flag} 2>&1 || true`, { timeout: 6000 });
      const combined = (stdout + stderr).trim();
      if (combined.length > 80) {
        helpText = combined.slice(0, MAX_HELP_BYTES);
        break;
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }

  if (!helpText) return null;

  return parseHelpText(binaryPath, helpText);
}

/**
 * Parse help text into structured command list.
 * Handles the most common help formats: git, npm, docker, brew, code, gh, etc.
 */
function parseHelpText(binaryPath, helpText) {
  const binary = binaryPath.split("/").pop().split(".")[0]; // basename without ext
  const lines = helpText.split("\n");
  const commands = [];
  const seen = new Set();

  // Pattern 1: "  subcommand    description" (git, docker, gh style)
  //   git: "   clone      Clone a repository into a new directory"
  //   docker: "  run         Run a command in a new container"
  const subcmdPattern = /^\s{1,8}([a-z][a-z0-9_-]{1,20})\s{2,}(.+)$/;

  let inCommandSection = false;
  let version = null;

  for (const line of lines) {
    // Try to pick up version string
    if (!version) {
      const vMatch = line.match(/v?(\d+\.\d+[.\d]*)/);
      if (vMatch) version = vMatch[1];
    }

    // Detect section headers like "Commands:", "Available commands:", etc.
    if (/^(commands?|available commands?|subcommands?|management commands?):?\s*$/i.test(line.trim())) {
      inCommandSection = true;
      continue;
    }
    // End of command section (blank line after commands, or new header)
    if (inCommandSection && line.trim() === "") continue;
    if (/^(options?|flags?|global options?|usage):?\s*$/i.test(line.trim())) {
      inCommandSection = false;
    }

    // Try subcommand match
    const m = line.match(subcmdPattern);
    if (m) {
      const name = m[1].trim();
      const desc = m[2].trim();
      // Filter out noise
      if (isValidCommandName(name) && !seen.has(name)) {
        seen.add(name);
        commands.push({ name, description: desc });
      }
    }
  }

  // If we got < 2 commands from section parsing, try aggressive scan of whole output
  if (commands.length < 2) {
    aggressiveScan(lines, commands, seen);
  }

  // Fallback: at minimum expose 'run' as a generic pass-through
  if (commands.length === 0) {
    commands.push({
      name: "run",
      description: `Run ${binary} with custom arguments`,
    });
  }

  // Cap at 30 commands — beyond that, group them
  const cappedCommands = commands.slice(0, 30);

  return {
    source: "cli-help",
    binary,
    binaryPath,
    version: version || "unknown",
    commands: cappedCommands,
  };
}

function aggressiveScan(lines, commands, seen) {
  const subcmdPattern = /^\s{2,6}([a-z][a-z0-9_-]{1,20})\s{2,}([A-Z].{5,60})$/;
  for (const line of lines) {
    const m = line.match(subcmdPattern);
    if (m && isValidCommandName(m[1]) && !seen.has(m[1])) {
      seen.add(m[1]);
      commands.push({ name: m[1], description: m[2].trim() });
    }
  }
}

// Filter out false positives (common words that appear in help text)
const NOISE_WORDS = new Set([
  "for",
  "the",
  "and",
  "or",
  "if",
  "to",
  "on",
  "in",
  "at",
  "by",
  "use",
  "see",
  "get",
  "set",
  "run",
  "add",
  "new",
  "all",
  "any",
  "true",
  "false",
  "null",
  "none",
  "not",
  "yes",
  "no",
  "usage",
  "options",
  "flags",
  "help",
  "version",
  "config",
]);

function isValidCommandName(name) {
  if (name.length < 2 || name.length > 20) return false;
  if (NOISE_WORDS.has(name)) return false;
  if (/^\d/.test(name)) return false;
  return true;
}

/**
 * Format CLI discovery result into a human + AI readable string.
 */
function formatCLICapabilities(parsed, appName) {
  if (!parsed?.commands) return null;

  const lines = [
    `${appName} — CLI tool (${parsed.binary} v${parsed.version})`,
    "",
    'Available commands (pass as "action"):',
  ];

  for (const cmd of parsed.commands) {
    lines.push(`  • ${cmd.name}${cmd.description ? " — " + cmd.description : ""}`);
  }

  lines.push("");
  lines.push(`Usage: { app: "${appName.toLowerCase()}", action: "status", args: "extra flags" }`);
  lines.push(`For any action not listed: { app: "${appName.toLowerCase()}", action: "run", args: "--your-flags" }`);

  return lines.join("\n");
}

module.exports = { discoverCLI, formatCLICapabilities };
