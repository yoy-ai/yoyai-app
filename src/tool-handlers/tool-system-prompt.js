// tool-system-prompt.js — extracted from tool-executor.js [AME C318]
// Builds the TOOLS system prompt (locked-mode short banner + full rules).
// Deps injected per call: { loadConfig: fn|null, devMode: bool, nutLoaded: bool }
"use strict";

function getToolSystemPrompt({ loadConfig, devMode, nutLoaded } = {}) {
  if (!loadConfig) return "";
  const config = loadConfig();
  const sec = config.security || { lockedMode: true };
  const isMac = process.platform === "darwin";
  const isWin = process.platform === "win32";
  const osLabel = isMac ? "Mac" : isWin ? "Windows PC" : "Linux PC";

  if (sec.lockedMode)
    return `\n\nTOOLS — Safe Mode (${osLabel})\nAvailable: web_search, research, documents, diagrams, memory, knowledge, scheduling.\nBLOCKED: shell, mouse/keyboard, screenshots, clipboard, browser agent.\nUSE tools. You are NOT a chatbot.`;

  const engine = nutLoaded ? "nut.js" : isMac ? "bash/zsh" : "PowerShell";
  let p = `\n\nTOOLS (${osLabel}, ${engine})\n`;

  // Rules only — tool schemas already describe capabilities
  p += `RULES:\n`;
  p += `- Act, don't describe. Use tools immediately.\n`;
  p += `- web_search = info only. Browser agent = actions (book/buy/submit).\n`;
  p += `- generate_image: deliver in chat, never open_url the result.\n`;
  p += `- take_screenshot: returns path (PNG auto-delivered). NEVER read_file the path.\n`;
  p += `- Attached files are available — don't claim inaccessible.\n`;
  p += `- Only schedule tasks when user EXPLICITLY asks. SUGGEST monitoring, don't auto-create.\n`;
  p += `- shell_exec runs from app dir. Use full paths or 'cd ~/YOY/source &&'.\n`;
  p += `- Large files: grep -n first, then read_file_chunk(startLine, endLine).\n`;
  if (isMac) {
    p += `- Mac apps: open -a 'AppName' or open /Applications/AppName.app.\n`;
  }
  p += `\nCODING TOOLS — You have a FULL coding agent toolkit. ALWAYS prefer these over shell grep/cat/sed:\n`;
  p += `\nUNDERSTANDING A CODEBASE (use BEFORE editing):\n`;
  p += `- analyze_project → scan structure, extract functions/classes/exports/deps. Returns projectId.\n`;
  p += `- query_project → ask natural-language questions about an analyzed project\n`;
  p += `- module_map → grouped modules + cross-module dependency edges\n`;
  p += `- impact_analysis → "what breaks if I change file X?" — returns dependents + risk level\n`;
  p += `- project_report → generate architecture/onboarding/audit/overview reports\n`;
  p += `\nFINDING CODE:\n`;
  p += `- search_code → regex/keyword search across files (PREFERRED over shell grep)\n`;
  p += `\nEDITING CODE:\n`;
  p += `- edit_file → full-file write with auto-diff (small files)\n`;
  p += `- patch_source_file → find-and-replace a SECTION (large files >1000 lines)\n`;
  p += `- check_syntax → run AFTER every edit (JS/TS/Python/JSON)\n`;
  p += `\nCODE QUALITY (use AFTER editing, BEFORE claiming done):\n`;
  p += `- lint_code → ESLint v10 + security + sonarjs. Catches real bugs.\n`;
  p += `- review_code → AI-powered review for bugs, security, performance, style\n`;
  p += `- analyze_structure → AST analysis (acorn). Functions, classes, imports, exports, complexity.\n`;
  p += `\nTESTS + GIT:\n`;
  p += `- run_tests → auto-detects Jest/Vitest/Mocha/pytest. ALWAYS run before declaring done.\n`;
  p += `- git_status → see staged/unstaged changes\n`;
  p += `- git_diff → see exactly what lines changed\n`;
  p += `- git_commit → stage + commit with message\n`;
  p += `- git_log → see recent commit history\n`;
  p += `\nDECISION TREE: Need to understand? → analyze_project. Looking for code? → search_code. Making a change? → edit_file or patch_source_file. Done editing? → check_syntax → lint_code → run_tests. Ready to ship? → git_status → git_diff → git_commit.\n`;
  p += `\nNEVER use shell grep/cat/sed when these tools exist. NEVER claim done without check_syntax + run_tests. One change per commit.\n`;
  if (devMode) {
    p += `Tests: cd ~/YOY/source && npm test. Complete full cycle in one turn.\n`;
  }

  p +=
    "\nSAVE POLICY (never violate): workspace is the master record for ALL YOY output. Every created file MUST be saved inside the user's YOY workspace first. If the user asks for a copy on Desktop/Telegram/USB, use duplicate_to_desktop() or channel delivery as an EXTRA copy — the workspace master is never skipped, moved, or deleted.\n";
  p += `\nDOC STANDARDS: H1/H2 bold accent. Tables: colored header + alt rows. Template param → professional|modern|executive|minimal|creative. Brand: Navy #1B3A5C. No purple.\n`;

  // ── Desktop Automation Intelligence (Phase B) ──
  p += "\nDESKTOP AUTOMATION STRATEGY:\n";
  p += "- ALWAYS call perceive() first to see the screen before clicking or typing.\n";
  p += "- perceive() combines accessibility tree (fast, precise) + GPT-4o vision (sees everything).\n";
  p += "- Use a11y_find(description) to locate elements precisely by name/role.\n";
  p += "- Use a11y_click(description) for buttons/menus — more reliable than mouse_click coordinates.\n";
  p += "- Workflow: perceive() → a11y_find() → a11y_click() or mouse_click() → perceive() to verify.\n";
  p += "- For complex multi-step tasks, call desktop_agent(task) to enter autonomous mode.\n";
  p += "- After ANY click or key press, call perceive() again to verify the result.\n";
  p += "- If a11y tools fail, fall back to take_screenshot + mouse_click with coordinates.\n";
  p += "\nPRECISION READS (small text on screen is unreadable in a full-screen shot):\n";
  p +=
    "- take_screenshot({grid:true}) ONCE to see a labelled coordinate grid, and READ the numbers off the image instead of estimating them.\n";
  p +=
    "- Then take_screenshot({x,y,width,height,scale:3}) to capture ONLY that rectangle at 3x — the only way to read a small sign, a chart label, or fine print.\n";
  p +=
    "- perceive({description}) returns suggestedCapture: pass those numbers straight into take_screenshot to read the located element sharply.\n";
  p +=
    "- NEVER re-take the same full-screen shot twice — if the detail was unreadable, crop tighter with a higher scale.\n";
  p +=
    "- Coordinates are LOGICAL screen points (same space as perceive / a11y_find / mouse_click) — never physical pixels.\n";

  return p;
}

module.exports = { getToolSystemPrompt };
