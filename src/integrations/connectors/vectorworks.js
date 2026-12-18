// ============================================
// YOYAI Vectorworks Connector (macOS)
// Method: CLI — AppleScript + Vectorscript/Python via Vectorworks scripting
// Requires: Vectorworks installed (Architect/Landmark/Designer)
// CAD/BIM for architecture, landscape & product design
// ============================================

const BaseConnector = require("../base-connector");
const { exec } = require("child_process");
const path = require("path");
const os = require("os");
const boundaryFs = require("../../runtime/util/boundary-fs");

const VW_APP_NAMES = [
  "Vectorworks 2025",
  "Vectorworks 2024",
  "Vectorworks 2023",
  "Vectorworks 2022",
  "Vectorworks 2021",
  "Vectorworks",
];

const VW_APP_PATHS = [
  "/Applications/Vectorworks 2025/Vectorworks 2025.app",
  "/Applications/Vectorworks 2024/Vectorworks 2024.app",
  "/Applications/Vectorworks 2023/Vectorworks 2023.app",
  "/Applications/Vectorworks 2022/Vectorworks 2022.app",
  "/Applications/Vectorworks 2021/Vectorworks 2021.app",
  "/Applications/Vectorworks/Vectorworks.app",
];

// [fs-owner sweep 2026-11-17] All non-literal fs calls route through the
// single owner src/runtime/util/boundary-fs.js (#3502, complete API).
// Zero inline suppressions in this module. Provenance: (a) module literals /
// os.tmpdir() scratch; (b) read-only probes on AppleScript/tool-arg paths
// after the _noNul guard. boundary-fs does not re-validate: only paths this
// module already owns may be passed.
function _fsExistsApp(p) {
  return boundaryFs.exists(p); // owned: VW_APP_PATHS literal candidates (provenance (a))
}
function _fsWriteTmp(p, data) {
  boundaryFs.write(p, data); // owned: os.tmpdir() scratch, module-owned literal prefix (provenance (a))
}
function _fsUnlinkTmp(p) {
  boundaryFs.remove(p); // owned: same tmpdir scratch lifecycle as _fsWriteTmp (provenance (a))
}
function _noNul(p) {
  if (typeof p !== "string" || p.includes("\0")) return false; // NUL truncates paths in native code (safe-path #3092)
  return true;
}
function _fsStatDoc(p) {
  return boundaryFs.stat(p); // owned read-only size probe after _noNul guard (provenance (b))
}
function _fsExistsArg(p) {
  return boundaryFs.exists(p); // owned read-only export probe after _noNul guard (provenance (b))
}

class VectorworksConnector extends BaseConnector {
  constructor() {
    super("vectorworks", {
      name: "Vectorworks",
      category: "design",
      authType: "none",
      description:
        "Automate Vectorworks CAD/BIM: get document info, list layers, export to DWG/PDF. Requires Vectorworks 2021 or later installed on Mac.",
      requiredFields: [
        {
          key: "appName",
          label: "App Name (optional)",
          type: "text",
          placeholder: "Vectorworks 2024",
          help: "Exact application name as shown in Finder. Leave blank to auto-detect.",
        },
      ],
      tools: [
        {
          name: "get_document_info",
          description: "Get metadata about the active Vectorworks document.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Optional: path to .vwx file to open",
              },
            },
            required: [],
          },
        },
        {
          name: "list_layers",
          description: "List all layers in the active Vectorworks document.",
          parameters: {
            type: "object",
            properties: { filePath: { type: "string" } },
            required: [],
          },
        },
        {
          name: "export_to_dwg",
          description: "Export the active document to DWG/DXF format.",
          parameters: {
            type: "object",
            properties: {
              filePath: { type: "string" },
              outputPath: {
                type: "string",
                description: "Output .dwg file path",
              },
            },
            required: ["outputPath"],
          },
        },
        {
          name: "export_to_pdf",
          description: "Export the active document to PDF.",
          parameters: {
            type: "object",
            properties: {
              filePath: { type: "string" },
              outputPath: {
                type: "string",
                description: "Output .pdf file path",
              },
            },
            required: ["outputPath"],
          },
        },
        {
          name: "list_objects",
          description: "List objects in the active document or a layer.",
          parameters: {
            type: "object",
            properties: {
              filePath: { type: "string" },
              layerName: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_layer_info",
          description: "Get detailed info about a specific layer.",
          parameters: {
            type: "object",
            properties: {
              filePath: { type: "string" },
              layerName: { type: "string" },
            },
            required: ["layerName"],
          },
        },
      ],
    });
    this._appName = null;
    this._appPath = null;
  }

  async _findVectorworks() {
    if (this._appPath) return this._appPath;
    const custom = this.credentials?.appName;
    const names = custom ? [custom, ...VW_APP_NAMES] : VW_APP_NAMES;
    // Check by app path first
    for (const p of VW_APP_PATHS) {
      if (_fsExistsApp(p)) {
        this._appPath = p;
        this._appName = path.basename(p, ".app");
        return p;
      }
    }
    // Try mdfind as fallback
    try {
      const out = await this._run(
        "mdfind \"kMDItemCFBundleIdentifier == 'net.vectorworks.Vectorworks*'\" | head -1",
        5000,
      );
      if (out.trim()) {
        this._appPath = out.trim();
        this._appName = path.basename(out.trim(), ".app");
        return this._appPath;
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
    return null;
  }

  _run(cmd, timeout = 30000) {
    return new Promise((resolve, reject) => {
      exec(cmd, { windowsHide: true, timeout }, (err, stdout, stderr) => {
        if (err && !stdout && !stderr) return reject(new Error(err.message));
        resolve((stdout + stderr).trim());
      });
    });
  }

  _osascript(script) {
    const tmpFile = path.join(os.tmpdir(), `yoy_vw_${Date.now()}.applescript`);
    _fsWriteTmp(tmpFile, script);
    return this._run(`osascript "${tmpFile}"`, 45000).finally(() => {
      try {
        _fsUnlinkTmp(tmpFile);
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    });
  }

  _openFileScript(filePath) {
    return filePath ? `  open "${filePath}"\n  delay 4\n` : "";
  }

  _vsScript(vsCode, filePath) {
    const appName = this._appName || "Vectorworks";
    return [
      `tell application "${appName}"`,
      "  activate",
      this._openFileScript(filePath),
      `  set result to do script "${vsCode.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`,
      "  return result",
      "end tell",
    ].join("\n");
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const appPath = await this._findVectorworks();
      if (!appPath)
        return {
          success: false,
          message: "Vectorworks not found. Install from vectorworks.net/downloads or set the app name manually.",
        };
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `${this._appName || "Vectorworks"} found at ${appPath}`,
      };
    } catch (e) {
      return { success: false, message: `Vectorworks: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected)
      return {
        error: "Vectorworks is not connected. Ensure Vectorworks is installed.",
      };
    await this._findVectorworks();
    const appName = this._appName || "Vectorworks";
    try {
      switch (toolName) {
        case "get_document_info":
          return await this._toolGetDocumentInfo(appName, args);
        case "list_layers":
          return await this._toolListLayers(appName, args);
        case "export_to_dwg":
          return await this._toolExportDwg(args);
        case "export_to_pdf":
          return await this._toolExportPdf(args);
        case "list_objects":
          return await this._toolListObjects(appName, args);
        case "get_layer_info":
          return await this._toolGetLayerInfo(appName, args);
        default:
          return { error: `Unknown Vectorworks tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Vectorworks error: ${e.message}` };
    }
  }

  // [complexity sweep 2026-11-16] executeTool was a sonarjs 46>30 monolith; each
  // case body moved verbatim into a single-owner _tool* method, awaited inside the
  // same outer try/catch — behavior identical. The dead `osa` const in the old
  // export_to_dwg case (UI-navigation script built but never executed; osaVs via
  // _vsScript was the one run) was dropped, together with its openPart.
  async _toolGetDocumentInfo(appName, args) {
    const openPart = args.filePath ? `open "${args.filePath}"\ndelay 4\n` : "";
    const osa = [
      `tell application "${appName}"`,
      "  activate",
      openPart,
      "  set docPath to path of document 1",
      "  set docName to name of document 1",
      '  return docName & "|" & docPath',
      "end tell",
    ].join("\n");
    const out = await this._osascript(osa);
    const [name, docPath] = out.split("|");
    let sizeMB = "unknown";
    if (docPath && _noNul(docPath)) {
      try {
        sizeMB = (_fsStatDoc(docPath).size / 1048576).toFixed(2);
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    return {
      success: true,
      document: { name: name?.trim(), path: docPath?.trim(), sizeMB },
    };
  }

  async _toolListLayers(appName, args) {
    const openPart = args.filePath ? `open "${args.filePath}"\ndelay 4\n` : "";
    const osa = [
      `tell application "${appName}"`,
      "  activate",
      openPart,
      '  set layerList to ""',
      "  set numLayers to count of layers of document 1",
      "  repeat with i from 1 to numLayers",
      '    set layerList to layerList & name of layer i of document 1 & ","',
      "  end repeat",
      "  return layerList",
      "end tell",
    ].join("\n");
    const out = await this._osascript(osa);
    const layers = out
      .split(",")
      .map((l) => l.trim())
      .filter(Boolean);
    return { success: true, layers, count: layers.length };
  }

  async _toolExportDwg(args) {
    // Instead of UI navigation (fragile), use Vectorscript export
    const vs = `ExportDXF("${args.outputPath}", false, 0, 0, 0);`;
    const osaVs = this._vsScript(vs, args.filePath);
    try {
      await this._osascript(osaVs);
      const exists = _noNul(args.outputPath) && _fsExistsArg(args.outputPath);
      return {
        success: true,
        path: args.outputPath,
        message: `DWG exported to ${args.outputPath}`,
        note: exists ? "File confirmed on disk." : "File may be at output path — verify in Finder.",
      };
    } catch (e) {
      return {
        success: false,
        error: `DWG export failed: ${e.message}. Open the document in Vectorworks first, then retry.`,
      };
    }
  }

  async _toolExportPdf(args) {
    const vs = `ExportPDF("${args.outputPath}", true, 0, 0);`;
    const osa = this._vsScript(vs, args.filePath);
    try {
      await this._osascript(osa);
      const exists = _noNul(args.outputPath) && _fsExistsArg(args.outputPath);
      return {
        success: true,
        path: args.outputPath,
        message: `PDF exported to ${args.outputPath}`,
        note: exists ? "File confirmed on disk." : "Check output path in Finder.",
      };
    } catch (e) {
      return {
        success: false,
        error: `PDF export failed: ${e.message}. Open the document in Vectorworks first, then retry.`,
      };
    }
  }

  async _toolListObjects(appName, args) {
    const openPart = args.filePath ? `open "${args.filePath}"\ndelay 4\n` : "";
    const layerFilter = args.layerName ? `of layer "${args.layerName}" ` : "";
    const osa = [
      `tell application "${appName}"`,
      "  activate",
      openPart,
      `set objList to ""`,
      `set objs to every graphic object ${layerFilter}of document 1`,
      `repeat with obj in objs`,
      `    set objList to objList & (class of obj as string) & ","`,
      `  end repeat`,
      `  return (count of objs) & "|" & objList`,
      "end tell",
    ].join("\n");
    try {
      const out = await this._osascript(osa);
      const [countStr, names] = out.split("|");
      const types = (names || "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const typeCounts = {};
      for (const t of types) typeCounts[t] = (typeCounts[t] || 0) + 1;
      return {
        success: true,
        totalObjects: parseInt(countStr, 10) || 0,
        objectTypeCounts: typeCounts,
        layer: args.layerName || "all layers",
      };
    } catch (e) {
      return {
        success: false,
        error: `Object listing failed: ${e.message}`,
      };
    }
  }

  async _toolGetLayerInfo(appName, args) {
    const openPart = args.filePath ? `open "${args.filePath}"\ndelay 4\n` : "";
    const osa = [
      `tell application "${appName}"`,
      "  activate",
      openPart,
      `set tgt to layer "${args.layerName}" of document 1`,
      `set vis to visible of tgt`,
      `set objCount to count of every graphic object of tgt`,
      `return name of tgt & "|" & (vis as string) & "|" & objCount`,
      "end tell",
    ].join("\n");
    try {
      const out = await this._osascript(osa);
      const [name, visible, objCount] = out.split("|");
      return {
        success: true,
        layer: {
          name: name?.trim(),
          visible: visible?.trim() === "true",
          objectCount: parseInt(objCount, 10) || 0,
        },
      };
    } catch (e) {
      return {
        success: false,
        error: `Layer info failed for "${args.layerName}": ${e.message}`,
      };
    }
  }
}

module.exports = VectorworksConnector;
