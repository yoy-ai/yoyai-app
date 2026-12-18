// ============================================
// YOYAI Adobe Photoshop Connector (macOS)
// Method: AppleScript + osascript (direct app control)
// Requires: Photoshop CC installed, macOS only
// Permissions: Accessibility (for AppleScript send events)
// ============================================

const BaseConnector = require("../base-connector");
const { exec, execFile } = require("child_process");
const path = require("path");
const fs = require("fs");

class PhotoshopConnector extends BaseConnector {
  constructor() {
    super("photoshop", {
      name: "Adobe Photoshop",
      category: "design",
      authType: "none",
      description:
        "Control Adobe Photoshop on your Mac via AppleScript: open files, export layers, adjust settings and run actions.",
      requiredFields: [],
      tools: [
        {
          name: "get_status",
          description: "Check if Photoshop is running and get the active document.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "open_file",
          description: "Open a file in Photoshop.",
          parameters: {
            type: "object",
            properties: {
              filePath: {
                type: "string",
                description: "Absolute path to the file",
              },
            },
            required: ["filePath"],
          },
        },
        {
          name: "save_document",
          description: "Save the current document.",
          parameters: {
            type: "object",
            properties: {
              saveAs: { type: "string", description: "Optional new save path" },
            },
            required: [],
          },
        },
        {
          name: "export_as_png",
          description: "Export current document as PNG.",
          parameters: {
            type: "object",
            properties: {
              outputPath: {
                type: "string",
                description: "Absolute output path including filename.png",
              },
            },
            required: ["outputPath"],
          },
        },
        {
          name: "export_as_jpg",
          description: "Export current document as JPEG.",
          parameters: {
            type: "object",
            properties: {
              outputPath: { type: "string" },
              quality: {
                type: "number",
                default: 12,
                description: "JPEG quality 1-12",
              },
            },
            required: ["outputPath"],
          },
        },
        {
          name: "list_layers",
          description: "List all layers in the current document.",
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
          name: "run_action",
          description: "Run a Photoshop Action from a named Action Set.",
          parameters: {
            type: "object",
            properties: {
              actionName: { type: "string" },
              actionSet: { type: "string" },
            },
            required: ["actionName", "actionSet"],
          },
        },
        {
          name: "resize_canvas",
          description: "Resize the document canvas.",
          parameters: {
            type: "object",
            properties: {
              width: { type: "number" },
              height: { type: "number" },
              unit: {
                type: "string",
                enum: ["pixel", "inch", "cm"],
                default: "pixel",
              },
            },
            required: ["width", "height"],
          },
        },
        {
          name: "flatten_image",
          description: "Flatten all layers into one.",
          parameters: { type: "object", properties: {}, required: [] },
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

  _psScript(jsxCode) {
    // Run JavaScript in Photoshop via AppleScript doJavaScript
    const escaped = jsxCode.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
    return `tell application "Adobe Photoshop" to do javascript "${escaped}"`;
  }

  async _isRunning() {
    try {
      const result = await this._run(
        'tell application "System Events" to count processes whose name is "Adobe Photoshop"',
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
          message: "Photoshop connector requires macOS.",
        };
      const running = await this._isRunning();
      if (!running)
        return {
          success: false,
          message: "Adobe Photoshop is not running. Open Photoshop first, then reconnect.",
        };
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: "Adobe Photoshop is running and accessible.",
      };
    } catch (e) {
      return { success: false, message: `Photoshop: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Photoshop is not connected. Ensure Photoshop is open." };
    if (process.platform !== "darwin") return { error: "Photoshop connector is macOS only." };
    try {
      switch (toolName) {
        case "get_status": {
          const running = await this._isRunning();
          if (!running)
            return {
              success: true,
              running: false,
              message: "Photoshop is not running.",
            };
          const jsx = `var d = app.activeDocument; JSON.stringify({name: d.name, width: d.width.value, height: d.height.value, saved: !d.dirty, layers: d.layers.length})`;
          try {
            const result = await this._run(this._psScript(jsx));
            const info = JSON.parse(result.replace(/^[^{]*/, "").replace(/[^}]*$/, ""));
            return { success: true, running: true, document: info };
          } catch (_) {
            return { success: true, running: true, document: null };
          }
        }
        case "open_file": {
          if (!args.filePath) return { error: "filePath is required." };
          const script = `tell application "Adobe Photoshop" to open POSIX file "${args.filePath}"`;
          await this._run(script);
          return {
            success: true,
            message: `Opened ${path.basename(args.filePath)} in Photoshop.`,
          };
        }
        case "save_document": {
          if (args.saveAs) {
            const jsx = `app.activeDocument.saveAs(new File("${args.saveAs}"))`;
            await this._run(this._psScript(jsx));
          } else {
            await this._run(`tell application "Adobe Photoshop" to save current document`);
          }
          return { success: true, message: "Document saved." };
        }
        case "export_as_png": {
          const jsx = [
            `var opts = new ExportOptionsSaveForWeb();`,
            `opts.format = SaveDocumentType.PNG;`,
            `opts.PNG8 = false;`,
            `app.activeDocument.exportDocument(new File("${args.outputPath}"), ExportType.SAVEFORWEB, opts);`,
          ].join(" ");
          await this._run(this._psScript(jsx));
          return {
            success: true,
            message: `Exported PNG to ${args.outputPath}`,
            path: args.outputPath,
          };
        }
        case "export_as_jpg": {
          const q = args.quality || 12;
          const jsx = [
            `var opts = new ExportOptionsSaveForWeb();`,
            `opts.format = SaveDocumentType.JPEG;`,
            `opts.quality = ${Math.min(Math.max(q, 0), 100)};`,
            `app.activeDocument.exportDocument(new File("${args.outputPath}"), ExportType.SAVEFORWEB, opts);`,
          ].join(" ");
          await this._run(this._psScript(jsx));
          return {
            success: true,
            message: `Exported JPEG to ${args.outputPath}`,
            path: args.outputPath,
          };
        }
        case "list_layers": {
          const jsx = [
            `var layers = [];`,
            `var doc = app.activeDocument;`,
            `for (var i=0; i<doc.layers.length; i++) {`,
            `  var l = doc.layers[i];`,
            `  layers.push({name: l.name, visible: l.visible, kind: l.kind.toString(), opacity: l.opacity});`,
            `}`,
            `JSON.stringify(layers);`,
          ].join(" ");
          const result = await this._run(this._psScript(jsx));
          const layers = JSON.parse(result.replace(/^[^[]*/, "").replace(/[^\]]*$/, ""));
          return { success: true, layers, count: layers.length };
        }
        case "set_layer_visibility": {
          const vis = args.visible ? "true" : "false";
          const jsx = `var l = app.activeDocument.layers.getByName("${args.layerName}"); l.visible = ${vis};`;
          await this._run(this._psScript(jsx));
          return {
            success: true,
            message: `Layer "${args.layerName}" set to ${args.visible ? "visible" : "hidden"}.`,
          };
        }
        case "run_action": {
          const jsx = `app.doAction("${args.actionName}", "${args.actionSet}");`;
          await this._run(this._psScript(jsx));
          return {
            success: true,
            message: `Action "${args.actionName}" from set "${args.actionSet}" executed.`,
          };
        }
        case "resize_canvas": {
          const unitMap = {
            pixel: "Units.PIXELS",
            inch: "Units.INCHES",
            cm: "Units.CM",
          };
          const unit = unitMap[args.unit || "pixel"];
          const jsx = `app.activeDocument.resizeCanvas(UnitValue(${args.width}, "${args.unit || "pixel"}"), UnitValue(${args.height}, "${args.unit || "pixel"}"));`;
          await this._run(this._psScript(jsx));
          return {
            success: true,
            message: `Canvas resized to ${args.width}×${args.height} ${args.unit || "pixel"}.`,
          };
        }
        case "flatten_image": {
          const jsx = `app.activeDocument.flatten();`;
          await this._run(this._psScript(jsx));
          return { success: true, message: "Image flattened." };
        }
        default:
          return { error: `Unknown Photoshop tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Photoshop error: ${e.message}` };
    }
  }
}

module.exports = PhotoshopConnector;
