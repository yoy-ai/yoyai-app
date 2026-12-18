/**
 * YOY "Connect Any Software" — Custom Integration Generator
 * Scans for unknown software, analyses its automation interface,
 * generates a connector harness via YOY's active AI model.
 */

const { exec, execFile } = require("child_process");
const path = require("path");
const fs = require("fs");
const { getDataDir } = require("../runtime/paths");

const HARNESS_DIR = path.join(getDataDir(), "generated-harnesses");

// Ensure harness directory exists
function ensureHarnessDir() {
  if (!fs.existsSync(HARNESS_DIR)) fs.mkdirSync(HARNESS_DIR, { recursive: true });
}

// Detect if an app is installed on this machine
async function detectApp(appName) {
  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const results = [];

    if (isWin) {
      // Windows PC: search PATH + Program Files
      execFile("where", [appName], { timeout: 5000, windowsHide: true }, (err, stdout) => {
        if (stdout?.trim()) results.push({ path: stdout.trim().split("\n")[0].trim(), platform: "win", type: "cli" });
        // Also check common Program Files paths
        const pf = process.env.ProgramFiles || "C:\\Program Files";
        const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
        for (const base of [pf, pf86]) {
          try {
            const dirs = fs.readdirSync(base);
            const hit = dirs.find((d) => d.toLowerCase().includes(appName.toLowerCase()));
            if (hit) results.push({ path: path.join(base, hit), platform: "win", type: "desktop" });
          } catch { /* best-effort: Program Files scan can fail on permission-denied; the where.exe hit above is sufficient */}
        }
        resolve(results.length ? results : []);
      });
    } else {
      execFile("which", [appName.toLowerCase()], { timeout: 3000, windowsHide: true }, (err, stdout) => {
        if (stdout?.trim()) results.push({ path: stdout.trim(), platform: "linux", type: "cli" });
        resolve(results);
      });
    }
  });
}

// Determine automation interface type from app path
function detectAutomationInterface(appPath, appName) {
  const name = appName.toLowerCase();
  const ext = path.extname(appPath).toLowerCase();

  // Known automation patterns
  // Windows PC automation patterns — powershell/COM for Microsoft apps, CLI for tools
  const patterns = [
    {
      match: ["word", "excel", "powerpoint", "outlook", "onenote"],
      type: "powershell",
      details: "com-automation",
      confidence: "high",
    },
    {
      match: ["photoshop", "illustrator", "indesign", "premiere", "after effects", "acrobat"],
      type: "powershell",
      details: "com-automation",
      confidence: "medium",
    },
    { match: ["autocad", "acad"], type: "cli", details: "accoreconsole", confidence: "high" },
    { match: ["inkscape"], type: "cli", details: "inkscape --actions", confidence: "high" },
    { match: ["rhino"], type: "cli", details: "rhinoceros /runscript", confidence: "medium" },
    { match: ["sketchup"], type: "ruby_api", confidence: "medium" },
    { match: ["figma"], type: "rest_api", details: "https://api.figma.com", confidence: "high" },
    { match: ["notepad"], type: "cli", details: "notepad.exe", confidence: "high" },
  ];

  for (const p of patterns) {
    if (p.match.some((m) => name.includes(m))) {
      return { type: p.type, confidence: p.confidence, details: p.details || null };
    }
  }

  // Default: PowerShell on Windows (works for most desktop apps), CLI otherwise
  return { type: process.platform === "win32" ? "powershell" : "cli", confidence: "low", details: null };
}

// Generate a basic connector harness for the detected app
function generateHarnessCode(appName, appPath, iface) {
  const safeName = appName.replace(/[^a-z0-9]/gi, "-").toLowerCase();
  // Escape user-controlled appName for embedding in JS string literals of the generated harness
  const jsEsc = (s) => { const BS = String.fromCharCode(92); return String(s).split(BS).join(BS+BS).split("'").join(BS+"'"); };
  const className = appName.replace(/[^a-z0-9]/gi, "") + "Connector";

  let automationCode = "";

  if (iface.type === "powershell" || iface.type === "com") {
    // Windows PowerShell / COM automation harness
    automationCode = `
  async _runPS(script) {
    return new Promise((resolve, reject) => {
      const tmp = require('path').join(require('os').tmpdir(), 'yoy-ps-' + Date.now() + '.ps1');
      require('fs').writeFileSync(tmp, script, 'utf8');
      require('child_process').exec('powershell -ExecutionPolicy Bypass -NonInteractive -File "' + tmp + '"', {timeout:30000, windowsHide:true}, (err, stdout, stderr) => {
        require('fs').unlink(tmp, () => {});
        if (err) reject(new Error(stderr || err.message)); else resolve(stdout.trim());
      });
    });
  }

  _psQuote(s) {
    // Single-quoted PS string literal: only ' needs doubling
    return "'" + String(s).replace(/'/g, "''") + "'";
  }

  async get_info() {
    return this._runPS('$app = New-Object -ComObject ' + this._psQuote('${jsEsc(appName)}.Application') + '; $app.Name');
  }

  async open_file({ filePath }) {
    return this._runPS('$app = New-Object -ComObject ' + this._psQuote('${jsEsc(appName)}.Application') + '; $app.Documents.Open(' + this._psQuote(String(filePath)) + ')');
  }

  async activate() {
    return this._runPS('$app = New-Object -ComObject ' + this._psQuote('${jsEsc(appName)}.Application') + '; $app.Visible = $true; $app.Activate()');
  }

  async run_script({ script }) {
    return this._runPS(script);
  }`;
  } else if (iface.type === "cli") {
    automationCode = `
  // [AME v3 2026-10-28] Split a CLI command string into argv tokens. Never
  // handed to a shell - see _runCLI.
  _splitArgs(str) {
    const out = [];
    const re = /"([^"]*)"|'([^']*)'|(\\S+)/g;
    let m;
    while ((m = re.exec(String(str == null ? "" : str))) !== null) {
      out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
    }
    return out;
  }

  async _runCLI(args) {
    return new Promise((resolve, reject) => {
      // execFile takes an argv ARRAY, so no shell ever parses the payload:
      // "run --x & calc" or "$(id)" reaches the app as literal text.
      require('child_process').execFile(this.executable, this._splitArgs(args), {timeout:30000, windowsHide:true}, (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message)); else resolve(String(stdout).trim());
      });
    });
  }

  async get_version() {
    return this._runCLI('--version');
  }

  async get_help() {
    return this._runCLI('--help');
  }

  async run_command({ command }) {
    return this._runCLI(command);
  }`;
  }

  return `/**
 * YOY Custom Connector — ${appName}
 * Auto-generated by "Connect Any Software"
 * App path: ${appPath}
 * Interface: ${iface.type} (confidence: ${iface.confidence})
 */

const BaseConnector = require('../base-connector');

class ${className} extends BaseConnector {
  constructor() {
    super('${safeName}', '${jsEsc(appName)}');
    // [AME v3 2026-10-28] Absolute app path used as argv[0] by execFile (no shell spawned).
    this.executable = '${jsEsc(appPath)}';
  }
  ${automationCode}
}

module.exports = ${className};
`;
}

// Main entry point — detect, analyse, generate
async function connectCustomApp(appName) {
  ensureHarnessDir();

  // Step 1: Detect
  const found = await detectApp(appName);
  if (!found.length) {
    return { ok: false, error: `${appName} not found on this computer. Make sure it is installed.` };
  }

  const appPath = found[0].path;

  // Step 2: Analyse interface
  const iface = detectAutomationInterface(appPath, appName);

  // Step 3: Generate harness
  const code = generateHarnessCode(appName, appPath, iface);
  const safeName = appName.replace(/[^a-z0-9]/gi, "-").toLowerCase();
  const harnessPath = path.join(HARNESS_DIR, `${safeName}.js`);
  fs.writeFileSync(harnessPath, code);

  // Step 4: Syntax check
  const syntaxOk = await new Promise((resolve) => {
    exec(`node --check "${harnessPath}"`, { timeout: 10000, windowsHide: true }, (err) => resolve(!err));
  });

  if (!syntaxOk) {
    fs.unlinkSync(harnessPath);
    return { ok: false, error: "Generated harness failed syntax check." };
  }

  // Step 5: Extract tool names from generated code
  const tools = ["get_info", "list_documents", "open_file", "activate", "run_command"].filter((t) => code.includes(t));

  // Phase A4: Deep probe fallback for better capability discovery
  if (["open_only", "powershell"].includes(iface.type) && iface.confidence === "low") {
    try {
      const { HarnessGenerator } = require("../app-control/harness-generator");
      const gen = new HarnessGenerator();
      const probe = await gen.probe(appName);
      const deep = await gen.deepProbe(appName, probe);
      if (deep.method !== "open_only") {
        return {
          ok: true,
          appName,
          appPath,
          interface: deep.method,
          confidence: "deep-probe",
          harnessPath,
          tools: (deep.deepCapabilities || []).slice(0, 10).map(c => c.action),
          deepCapabilities: deep.deepCapabilities,
        };
      }
    } catch { /* intentional: deep-probe is an optional enhancement; fall through to shallow interface result (non-fatal) */}
  }

  return {
    ok: true,
    appName,
    appPath,
    interface: iface.type,
    confidence: iface.confidence,
    harnessPath,
    tools,
  };
}

module.exports = { connectCustomApp };
