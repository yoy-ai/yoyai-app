/**
 * relay-selfaccess-family.js — Self-Access Mode context builder (C664 extraction)
 *
 * Verbatim extraction from relay-utils.js _buildSelfAccessContext() (byte-identical
 * body, sha256-pinned at cut time). Host relay-utils.js keeps a re-export seam so
 * every consumer/pin stays byte-stable (C635/C637 pattern).
 */

// ── Self-Access Mode context builder ─────────────────────────────────────────
// Injected into USAP when Advanced → Developer → Self-Access is enabled.
// Tells YOY WHERE its source is and HOW to use existing tools to read/diagnose it.
function _buildSelfAccessContext() {
  const os = require("os");
  const path = require("path");
  const platform = process.platform; // 'darwin' | 'win32' | 'linux'

  // Derive source root from __dirname (src/chatroom/relay.js → ../../)
  const src = path.resolve(__dirname, "..", "..");

  const isWin = platform === "win32";
  const isMac = platform === "darwin";
  const catCmd = isWin ? "type" : "cat";
  const lsCmd = isWin ? "dir" : "ls -la";
  // [FIX review/CHATRO-04] grep/find/wc are bash-only — on Windows the Self-Access
  // prompt told the model to run commands that always fail in PowerShell.
  const grepCmd = isWin
    ? 'Get-ChildItem "' + src + '/src" -Recurse -Filter *.js | Select-String -Pattern "pattern"'
    : 'grep -rn "pattern" "' + src + '/src/" --include="*.js"';
  const countCmd = isWin
    ? '(Get-ChildItem "' + src + '/src" -Recurse -Filter *.js).Count'
    : 'find "' + src + '/src" -name "*.js" | wc -l';
  const cfgPath = isWin ? `%APPDATA%\\YOY AI\\config.json` : `~/Library/Application Support/YOY AI/config.json`;
  const osLabel = isWin ? "Windows" : isMac ? "macOS" : "Linux";
  const shell = isWin ? "PowerShell" : "bash";

  return `## Self-Access Mode (Developer — Enabled)
You have been granted read access to your own source code for R&D and self-diagnosis.

**IMPORTANT — Operating System:** ${osLabel} (process.platform = "${platform}")
**Home directory:** \`${os.homedir()}\`
**Source root:** \`${src}\`
**Do NOT use Windows paths on Mac, or Mac paths on Windows.**

**Key files to inspect:**
- \`${src}/src/main.js\` — Electron main process, all IPC handlers
- \`${src}/src/renderer/index.html\` — Full UI, all settings tabs, TTS/STT logic
- \`${src}/src/tool-executor.js\` — All tool execution, permission gates, risk classifier
- \`${src}/src/chatroom/relay.js\` — AI conversation engine, USAP assembly
- \`${src}/src/tools/\` — Individual tool implementations
- \`${src}/src/voice/\` — TTS/STT engine (edge-tts.js, edge-voice-map.js, tts-engine.js)
- \`${src}/src/runtime/sdk/\` — Provider map, tools SDK, specialist agents
- \`${src}/src/runtime/file-agent/\` — FileAgent (knowledge base, workers)
- \`${src}/package.json\` — Dependencies and version (v$(require(src + '/package.json').version))

**Correct shell commands for ${osLabel}:**
- Read a file: \`${catCmd} "${src}/src/tools/video-gen.js"\`
- List directory: \`${lsCmd} "${src}/src/tools/"\`
- Search codebase: \`${grepCmd}\`
- Check JS syntax: \`node --check "${src}/src/main.js"\`
- Count JS files: \`${countCmd}\`

You may use these tools proactively to audit your own behaviour, detect bugs, and report issues to the user.
Do not modify any source files — read-only during this R&D session unless the user explicitly asks for a fix.`;
}

module.exports = { _buildSelfAccessContext };
