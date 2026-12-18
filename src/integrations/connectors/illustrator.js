// ============================================
// YOYAI Adobe Illustrator Connector (macOS)
// Method: AppleScript + doJavaScript (ExtendScript JSX)
// Requires: Illustrator CC installed, macOS only
// ============================================

const BaseConnector = require("../base-connector");
const { exec, execFile } = require("child_process");
const path = require("path");

class IllustratorConnector extends BaseConnector {
  constructor() {
    super("illustrator", {
      name: "Adobe Illustrator",
      category: "design",
      authType: "none",
      description:
        "Control Adobe Illustrator on your Mac: open files, export artboards, manage layers and run scripts via AppleScript.",
      requiredFields: [],
      tools: [
        {
          name: "get_status",
          description: "Check if Illustrator is running and get the active document.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "open_file",
          description: "Open a file in Illustrator.",
          parameters: {
            type: "object",
            properties: { filePath: { type: "string" } },
            required: ["filePath"],
          },
        },
        {
          name: "save_document",
          description: "Save the current document.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "export_as_png",
          description: "Export all artboards as PNG files.",
          parameters: {
            type: "object",
            properties: {
              outputFolder: {
                type: "string",
                description: "Folder path for exported PNGs",
              },
              resolution: {
                type: "number",
                default: 150,
                description: "DPI (72/150/300)",
              },
            },
            required: ["outputFolder"],
          },
        },
        {
          name: "export_as_svg",
          description: "Export document as SVG.",
          parameters: {
            type: "object",
            properties: { outputPath: { type: "string" } },
            required: ["outputPath"],
          },
        },
        {
          name: "export_as_pdf",
          description: "Export document as PDF.",
          parameters: {
            type: "object",
            properties: { outputPath: { type: "string" } },
            required: ["outputPath"],
          },
        },
        {
          name: "list_layers",
          description: "List all layers in the current document.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_artboards",
          description: "List all artboards in the current document.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "set_layer_visibility",
          description: "Show or hide a layer by name.",
          parameters: {
            type: "object",
            properties: {
              layerName: { type: "string" },
              visible: { type: "boolean" },
            },
            required: ["layerName", "visible"],
          },
        },
        {
          name: "run_script",
          description: "Run a custom ExtendScript (JSX) string in Illustrator.",
          parameters: {
            type: "object",
            properties: { script: { type: "string" } },
            required: ["script"],
          },
        },
      ],
    });
  }

  _run(script) {
    return new Promise((resolve, reject) => {
      execFile("osascript", ["-e", script], { timeout: 30000 }, (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || err.message));
        resolve(stdout.trim());
      });
    });
  }

  _ilScript(jsxCode) {
    const escaped = jsxCode.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
    return `tell application "Adobe Illustrator" to do javascript "${escaped}"`;
  }

  async _isRunning() {
    try {
      const result = await this._run(
        'tell application "System Events" to count processes whose name is "Adobe Illustrator"',
      );
      return parseInt(result, 10) > 0;
    } catch (_) {
      return false;
    }
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (process.platform !== "darwin")
        return {
          success: false,
          message: "Illustrator connector requires macOS.",
        };
      const running = await this._isRunning();
      if (!running)
        return {
          success: false,
          message: "Adobe Illustrator is not running. Open Illustrator first, then reconnect.",
        };
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: "Adobe Illustrator is running and accessible.",
      };
    } catch (e) {
      return { success: false, message: `Illustrator: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected)
      return {
        error: "Illustrator is not connected. Ensure Illustrator is open.",
      };
    if (process.platform !== "darwin") return { error: "Illustrator connector is macOS only." };
    try {
      switch (toolName) {
        case "get_status": {
          const running = await this._isRunning();
          if (!running)
            return {
              success: true,
              running: false,
              message: "Illustrator is not running.",
            };
          const jsx = [
            `if (app.documents.length > 0) {`,
            `  var d = app.activeDocument;`,
            `  JSON.stringify({name:d.name, width:d.width, height:d.height, layers:d.layers.length, artboards:d.artboards.length, saved:!d.modified});`,
            `} else { JSON.stringify({noDocument: true}); }`,
          ].join(" ");
          try {
            const result = await this._run(this._ilScript(jsx));
            const info = JSON.parse(result.replace(/^[^{]*/, "").replace(/[^}]*$/, ""));
            return { success: true, running: true, document: info };
          } catch (_) {
            return { success: true, running: true, document: null };
          }
        }
        case "open_file": {
          const script = `tell application "Adobe Illustrator" to open POSIX file "${args.filePath}"`;
          await this._run(script);
          return {
            success: true,
            message: `Opened ${path.basename(args.filePath)} in Illustrator.`,
          };
        }
        case "save_document": {
          const jsx = `app.activeDocument.save();`;
          await this._run(this._ilScript(jsx));
          return { success: true, message: "Document saved." };
        }
        case "export_as_png": {
          const res = args.resolution || 150;
          const jsx = [
            `var opts = new ExportOptionsPNG24();`,
            `opts.resolution = ${res};`,
            `opts.antiAliasing = true;`,
            `opts.artBoardClipping = true;`,
            `var folder = new Folder("${args.outputFolder}");`,
            `app.activeDocument.exportFile(folder, ExportType.PNG24, opts);`,
          ].join(" ");
          await this._run(this._ilScript(jsx));
          return {
            success: true,
            message: `Artboards exported as PNG to ${args.outputFolder} at ${res}dpi.`,
          };
        }
        case "export_as_svg": {
          const jsx = [
            `var opts = new ExportOptionsSVG();`,
            `opts.embedRasterImages = true;`,
            `opts.cssProperties = SVGCSSPropertyLocation.STYLEATTRIBUTES;`,
            `app.activeDocument.exportFile(new File("${args.outputPath}"), ExportType.SVG, opts);`,
          ].join(" ");
          await this._run(this._ilScript(jsx));
          return {
            success: true,
            message: `Exported SVG to ${args.outputPath}`,
            path: args.outputPath,
          };
        }
        case "export_as_pdf": {
          const jsx = [
            `var opts = new PDFSaveOptions();`,
            `opts.compatibility = PDFCompatibility.ACROBAT5;`,
            `opts.preserveEditability = false;`,
            `app.activeDocument.saveAs(new File("${args.outputPath}"), opts);`,
          ].join(" ");
          await this._run(this._ilScript(jsx));
          return {
            success: true,
            message: `Exported PDF to ${args.outputPath}`,
            path: args.outputPath,
          };
        }
        case "list_layers": {
          const jsx = [
            `var layers = [];`,
            `var doc = app.activeDocument;`,
            `for (var i=0; i<doc.layers.length; i++) {`,
            `  var l = doc.layers[i];`,
            `  layers.push({name:l.name, visible:l.visible, locked:l.locked, opacity:Math.round(l.opacity)});`,
            `}`,
            `JSON.stringify(layers);`,
          ].join(" ");
          const result = await this._run(this._ilScript(jsx));
          const layers = JSON.parse(result.replace(/^[^[]*/, "").replace(/[^\]]*$/, ""));
          return { success: true, layers, count: layers.length };
        }
        case "list_artboards": {
          const jsx = [
            `var abs = [];`,
            `var doc = app.activeDocument;`,
            `for (var i=0; i<doc.artboards.length; i++) {`,
            `  var ab = doc.artboards[i];`,
            `  var r = ab.artboardRect;`,
            `  abs.push({index:i, name:ab.name, width:Math.round(r[2]-r[0]), height:Math.round(r[1]-r[3])});`,
            `}`,
            `JSON.stringify(abs);`,
          ].join(" ");
          const result = await this._run(this._ilScript(jsx));
          const artboards = JSON.parse(result.replace(/^[^[]*/, "").replace(/[^\]]*$/, ""));
          return { success: true, artboards, count: artboards.length };
        }
        case "set_layer_visibility": {
          const vis = args.visible ? "true" : "false";
          const jsx = `app.activeDocument.layers.getByName("${args.layerName}").visible = ${vis};`;
          await this._run(this._ilScript(jsx));
          return {
            success: true,
            message: `Layer "${args.layerName}" set to ${args.visible ? "visible" : "hidden"}.`,
          };
        }
        case "run_script": {
          if (!args.script) return { error: "script is required." };
          const result = await this._run(this._ilScript(args.script));
          return { success: true, result };
        }
        default:
          return { error: `Unknown Illustrator tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Illustrator error: ${e.message}` };
    }
  }
}

module.exports = IllustratorConnector;
