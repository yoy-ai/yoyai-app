// ============================================
// YOYAI SketchUp Connector (macOS)
// Method: CLI — SketchUp command-line + Ruby script execution
// Requires: SketchUp Pro installed at standard path
// 3D modelling for architecture, interior design & landscape
// ============================================

const BaseConnector = require("../base-connector");
const { exec, execFile } = require("child_process");
const isWin = process.platform === "win32";
const path = require("path");
const fs = require("fs");
const os = require("os");
const boundary = require("../../runtime/util/boundary-fs");

const SKETCHUP_PATHS = [
  "/Applications/SketchUp 2024/SketchUp.app/Contents/MacOS/SketchUp",
  "/Applications/SketchUp 2023/SketchUp.app/Contents/MacOS/SketchUp",
  "/Applications/SketchUp 2022/SketchUp.app/Contents/MacOS/SketchUp",
  "/Applications/SketchUp 2021/SketchUp.app/Contents/MacOS/SketchUp",
];

// LayOut CLI (for PDF/DWG export from LayOut files)
const LAYOUT_PATHS = [
  "/Applications/SketchUp 2024/LayOut.app/Contents/MacOS/LayOut",
  "/Applications/SketchUp 2023/LayOut.app/Contents/MacOS/LayOut",
  "/Applications/SketchUp 2022/LayOut.app/Contents/MacOS/LayOut",
];

/**
 * Single owner for the throwaway AppleScript temp file. Was 8 verbatim copies of
 * the same try/unlink/catch block (4 success paths + 4 failure paths).
 * Never throws — cleanup must not mask the real result.
 */
function cleanupTempScript(osaPath) {
  try {
    boundary.remove(osaPath);
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
}

// ---- Audited fs boundary for this connector (single owner for every non-literal fs call) ----
// Two path classes, per repo precedent (#3162 kb-fs, #3163 speech-tools):
//   class a, app-owned: SKETCHUP_PATHS/LAYOUT_PATHS constants and os.tmpdir() throwaway
//     scripts we just wrote — provenance fully internal, no user input.
//   class b, tool args: modelPath/outputPath come from the agent tool contract
//     (absolute .skp / output path is the product intent); guarded below.
// The security rule cannot tell provenance, so it is suppressed ONLY in these
// owner wrappers, each documented — never at call sites.
function _noNul(p, what) {
  if (typeof p !== "string" || p.includes("\0")) throw new Error("sketchup path contains a NUL byte: " + what);
  return p;
}
function _fsExistsApp(p) {
  return boundary.exists(p);
}
function _fsExistsArg(p) {
  if (typeof p !== "string" || p.includes("\0")) return false;
  return boundary.exists(p);
}
function _fsStatArg(p) {
  return boundary.stat(_noNul(p, "stat"));
}
function _fsOpenReadArg(p) {
  return boundary.open(_noNul(p, "open"), "r");
}
function _fsWriteTemp(p, data) {
  return boundary.write(_noNul(p, "temp"), data);
}

class SketchUpConnector extends BaseConnector {
  constructor() {
    super("sketchup", {
      name: "SketchUp",
      category: "design",
      authType: "none",
      description:
        "Automate SketchUp 3D modelling: get model info, list layers, export to STL/OBJ/DWG. Requires SketchUp Pro installed.",
      requiredFields: [
        {
          key: "sketchupPath",
          label: "SketchUp Executable Path (optional)",
          type: "text",
          placeholder: "/Applications/SketchUp 2024/SketchUp.app/Contents/MacOS/SketchUp",
          help: "Leave blank to auto-detect. SketchUp Pro 2021 or later required for CLI export.",
        },
      ],
      tools: [
        {
          name: "get_model_info",
          description: "Get metadata about a SketchUp model file.",
          parameters: {
            type: "object",
            properties: {
              modelPath: {
                type: "string",
                description: "Absolute path to the .skp file",
              },
            },
            required: ["modelPath"],
          },
        },
        {
          name: "list_layers",
          description: "List layers/tags in a SketchUp model.",
          parameters: {
            type: "object",
            properties: { modelPath: { type: "string" } },
            required: ["modelPath"],
          },
        },
        {
          name: "export_to_stl",
          description: "Export a SketchUp model to STL format.",
          parameters: {
            type: "object",
            properties: {
              modelPath: { type: "string" },
              outputPath: {
                type: "string",
                description: "Output .stl file path",
              },
            },
            required: ["modelPath", "outputPath"],
          },
        },
        {
          name: "export_to_obj",
          description: "Export a SketchUp model to OBJ format.",
          parameters: {
            type: "object",
            properties: {
              modelPath: { type: "string" },
              outputPath: {
                type: "string",
                description: "Output .obj file path",
              },
            },
            required: ["modelPath", "outputPath"],
          },
        },
        {
          name: "open_model",
          description: "Open a SketchUp model file in SketchUp Pro.",
          parameters: {
            type: "object",
            properties: { modelPath: { type: "string" } },
            required: ["modelPath"],
          },
        },
        {
          name: "get_components",
          description: "List all component definitions in a SketchUp model.",
          parameters: {
            type: "object",
            properties: { modelPath: { type: "string" } },
            required: ["modelPath"],
          },
        },
      ],
    });
    this._bin = null;
    this._layoutBin = null;
  }

  async _findSketchUp() {
    if (this._bin) return this._bin;
    const custom = this.credentials?.sketchupPath;
    const paths = custom ? [custom, ...SKETCHUP_PATHS] : SKETCHUP_PATHS;
    for (const p of paths) {
      if (_fsExistsApp(p)) {
        this._bin = p;
        return p;
      }
    }
    return null;
  }

  async _findLayOut() {
    if (this._layoutBin) return this._layoutBin;
    for (const p of LAYOUT_PATHS) {
      if (_fsExistsApp(p)) {
        this._layoutBin = p;
        return p;
      }
    }
    return null;
  }

  _run(cmd, timeout = 60000) {
    return new Promise((resolve, reject) => {
      exec(cmd, { windowsHide: true, timeout }, (err, stdout, stderr) => {
        if (err && !stdout && !stderr) return reject(new Error(err.message));
        resolve((stdout + stderr).trim());
      });
    });
  }

  // Argument-array execution: no shell parsing, so paths with quotes/spaces/& are safe
  _runFile(file, args, timeout = 60000) {
    return new Promise((resolve, reject) => {
      execFile(file, args, { windowsHide: true, timeout }, (err, stdout, stderr) => {
        if (err && !stdout && !stderr) return reject(new Error(err.message));
        resolve((stdout + stderr).trim());
      });
    });
  }

  // Build an AppleScript to run SketchUp Ruby snippet on a model file (macOS only)
  _rubyViaAppleScript(modelPath, rubyScript) {
    const escaped = rubyScript.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const osa = [
      `tell application "SketchUp"`,
      `  activate`,
      `  open "${modelPath}"`,
      `  delay 3`,
      `  do script "${escaped}"`,
      `end tell`,
    ].join("\n");
    return osa;
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const bin = await this._findSketchUp();
      if (!bin)
        return {
          success: false,
          message:
            process.platform === "win32"
              ? "SketchUp connector currently supports macOS only (AppleScript automation). SketchUp Pro for Windows cannot be automated by this connector yet."
              : "SketchUp Pro not found. Install from sketchup.com/plans-and-pricing or set the path manually.",
        };
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      const year = bin.match(/SketchUp (\d{4})/)?.[1] || "";
      return {
        success: true,
        message: `SketchUp Pro${year ? " " + year : ""} found at ${bin}`,
      };
    } catch (e) {
      return { success: false, message: `SketchUp: ${e.message}` };
    }
  }

  async _exec_get_model_info(args) {
    const { modelPath } = args;
    if (!_fsExistsArg(modelPath)) return { error: `Model file not found: ${modelPath}` };
    const stat = _fsStatArg(modelPath);
    const nameParts = path.basename(modelPath, ".skp");
    // Extract version info from SKP header bytes (SKP is a zip/binary, first bytes contain version string)
    let version = "unknown";
    try {
      const buf = Buffer.alloc(16);
      const fd = _fsOpenReadArg(modelPath);
      fs.readSync(fd, buf, 0, 16, 0);
      fs.closeSync(fd);
      const header = buf.toString("ascii");
      const vm = header.match(/(\d+)/);
      if (vm) version = `SKP v${vm[1]}`;
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
    return {
      success: true,
      model: {
        name: nameParts,
        path: modelPath,
        sizeMB: (stat.size / 1048576).toFixed(2),
        lastModified: stat.mtime.toISOString(),
        version,
      },
    };
  }

  async _exec_list_layers(args) {
    const { modelPath } = args;
    if (!_fsExistsArg(modelPath)) return { error: `Model file not found: ${modelPath}` };
    // SketchUp .skp is a binary format; layer names can be extracted via Ruby via AppleScript
    const ruby = `layers = Sketchup.active_model.layers; puts layers.map{|l| l.name}.join(",")`;
    const osaPath = path.join(os.tmpdir(), `yoy_skp_layers_${Date.now()}.applescript`);
    _fsWriteTemp(osaPath, this._rubyViaAppleScript(modelPath, ruby));
    try {
      const out = await this._run(`osascript "${osaPath}"`, 30000);
      cleanupTempScript(osaPath);
      if (out) {
        const layers = out
          .split(",")
          .map((l) => l.trim())
          .filter(Boolean);
        return { success: true, layers, count: layers.length };
      }
      return {
        success: true,
        layers: [],
        note: "Could not enumerate layers — model may need to be open in SketchUp Pro.",
      };
    } catch (e) {
      cleanupTempScript(osaPath);
      return {
        success: false,
        error: `Layer listing requires SketchUp Pro to be running: ${e.message}`,
      };
    }
  }

  async _exec_export_to_stl(args) {
    const { modelPath, outputPath } = args;
    if (!_fsExistsArg(modelPath)) return { error: `Model file not found: ${modelPath}` };
    // Use SketchUp Ruby API via AppleScript to export STL
    const ruby = `Sketchup.active_model.export("${outputPath}", false)`;
    const osaPath = path.join(os.tmpdir(), `yoy_skp_stl_${Date.now()}.applescript`);
    _fsWriteTemp(osaPath, this._rubyViaAppleScript(modelPath, ruby));
    try {
      await this._run(`osascript "${osaPath}"`, 60000);
      cleanupTempScript(osaPath);
      const exists = _fsExistsArg(outputPath);
      return {
        success: exists,
        path: outputPath,
        message: exists ? `STL exported to ${outputPath}` : "Export may have succeeded — check the output path.",
      };
    } catch (e) {
      cleanupTempScript(osaPath);
      return {
        success: false,
        error: `STL export failed: ${e.message}. SketchUp STL Importer/Exporter extension required.`,
      };
    }
  }

  async _exec_export_to_obj(args) {
    const { modelPath, outputPath } = args;
    if (!_fsExistsArg(modelPath)) return { error: `Model file not found: ${modelPath}` };
    // OBJ export via SketchUp Ruby API
    const ruby = `Sketchup.active_model.export("${outputPath}")`;
    const osaPath = path.join(os.tmpdir(), `yoy_skp_obj_${Date.now()}.applescript`);
    _fsWriteTemp(osaPath, this._rubyViaAppleScript(modelPath, ruby));
    try {
      await this._run(`osascript "${osaPath}"`, 60000);
      cleanupTempScript(osaPath);
      const exists = _fsExistsArg(outputPath);
      return {
        success: exists,
        path: outputPath,
        message: exists ? `OBJ exported to ${outputPath}` : "Export may have succeeded — check the output path.",
      };
    } catch (e) {
      cleanupTempScript(osaPath);
      return { success: false, error: `OBJ export failed: ${e.message}` };
    }
  }

  async _exec_open_model(args) {
    const { modelPath } = args;
    if (!_fsExistsArg(modelPath)) return { error: `Model file not found: ${modelPath}` };
    const bin = await this._findSketchUp();
    if (!bin)
      return {
        error: "SketchUp Pro executable not found. Please verify installation.",
      };
    if (isWin) {
      await this._runFile(bin, [modelPath], 10000);
    } else {
      await this._runFile("open", ["-a", path.dirname(path.dirname(path.dirname(bin))), modelPath], 10000);
    }
    return {
      success: true,
      message: `Opened ${path.basename(modelPath)} in SketchUp Pro.`,
    };
  }

  async _exec_get_components(args) {
    const { modelPath } = args;
    if (!_fsExistsArg(modelPath)) return { error: `Model file not found: ${modelPath}` };
    const ruby = `defs = Sketchup.active_model.definitions; puts defs.map{|d| d.name}.join(",")`;
    const osaPath = path.join(os.tmpdir(), `yoy_skp_comp_${Date.now()}.applescript`);
    _fsWriteTemp(osaPath, this._rubyViaAppleScript(modelPath, ruby));
    try {
      const out = await this._run(`osascript "${osaPath}"`, 30000);
      cleanupTempScript(osaPath);
      const components = out
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      return { success: true, components, count: components.length };
    } catch (e) {
      cleanupTempScript(osaPath);
      return {
        success: false,
        error: `Component listing requires SketchUp Pro to be running: ${e.message}`,
      };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected)
      return {
        error: "SketchUp is not connected. Ensure SketchUp Pro is installed.",
      };
    const handlers = {
      get_model_info: (a) => this._exec_get_model_info(a),
      list_layers: (a) => this._exec_list_layers(a),
      export_to_stl: (a) => this._exec_export_to_stl(a),
      export_to_obj: (a) => this._exec_export_to_obj(a),
      open_model: (a) => this._exec_open_model(a),
      get_components: (a) => this._exec_get_components(a),
    };
    try {
      const handler = handlers[toolName];
      if (!handler) return { error: `Unknown SketchUp tool: ${toolName}` };
      return await handler(args);
    } catch (e) {
      return { error: `SketchUp error: ${e.message}` };
    }
  }
}

module.exports = SketchUpConnector;
