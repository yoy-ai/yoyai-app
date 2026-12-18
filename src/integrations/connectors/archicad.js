/* eslint-disable yoy/no-hardcoded-data-paths */ // connector script path is user-configured, not a data zone path
// ============================================
// YOYAI ArchiCAD Connector
// Controls ArchiCAD via JSON API + GDL scripting
// ArchiCAD 25+ has built-in JSON API on localhost
// ============================================

const BaseConnector = require("../base-connector");
const http = require("http");
const { exec } = require("child_process");
const boundaryFs = require("../../runtime/util/boundary-fs");
const path = require("path");
const { writeFileAtomicSync } = require("../../runtime/util/atomic-write");

class ArchiCADConnector extends BaseConnector {
  constructor() {
    super("archicad", {
      name: "ArchiCAD",
      category: "construction",
      authType: "local",
      description:
        "Control ArchiCAD: create elements, manage layers, generate GDL scripts, run commands via JSON API. ArchiCAD 25+ has a built-in JSON command interface on localhost.",
      requiredFields: [
        {
          key: "port",
          label: "ArchiCAD API Port",
          type: "number",
          placeholder: "19723",
          help: "Default: 19723. ArchiCAD listens for JSON commands on this port when running.",
        },
        {
          key: "scriptFolder",
          label: "Script Output Folder",
          type: "text",
          placeholder: "C:\\Users\\YourName\\Documents\\YOYAI_ArchiCAD",
          help: "Where YOYAI saves generated GDL and Python scripts.",
        },
      ],
      tools: [
        {
          name: "detect_running",
          description: "Check if ArchiCAD is currently running.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "api_command",
          description: "Send a JSON API command to ArchiCAD. ArchiCAD 25+ has a built-in API server.",
          parameters: {
            type: "object",
            properties: {
              command: {
                type: "string",
                description:
                  'API command name (e.g., "API.IsAlive", "API.GetProductInfo", "API.GetAddOnCommandParameters")',
              },
              parameters: { type: "string", description: "JSON parameters object (optional)", default: "{}" },
            },
            required: ["command"],
          },
        },
        {
          name: "get_project_info",
          description: "Get information about the currently open ArchiCAD project.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_elements",
          description: "List elements in the project by type (walls, slabs, columns, etc.).",
          parameters: {
            type: "object",
            properties: {
              elementType: {
                type: "string",
                description: "Element type: Wall, Slab, Column, Beam, Door, Window, Object, Roof, Zone",
              },
            },
            required: ["elementType"],
          },
        },
        {
          name: "create_zone",
          description: "Generate a GDL script to create a zone/room in ArchiCAD.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string", description: "Zone/room name" },
              number: { type: "string", description: "Zone number" },
              x: { type: "number", description: "X position (mm)" },
              y: { type: "number", description: "Y position (mm)" },
              width: { type: "number", description: "Width (mm)" },
              height: { type: "number", description: "Height (mm)" },
            },
            required: ["name", "x", "y", "width", "height"],
          },
        },
        {
          name: "generate_gdl",
          description: "Generate a GDL (Geometric Description Language) script for ArchiCAD objects.",
          parameters: {
            type: "object",
            properties: {
              code: { type: "string", description: "GDL code to generate" },
              scriptName: { type: "string", description: "Script filename", default: "yoyai_object" },
              description: { type: "string", description: "What this script creates" },
            },
            required: ["code"],
          },
        },
        {
          name: "create_wall_layout",
          description: "Generate a Python/JSON script to create walls forming rooms in ArchiCAD.",
          parameters: {
            type: "object",
            properties: {
              rooms: {
                type: "string",
                description: 'JSON array: [{"name":"Living","x":0,"y":0,"width":5000,"height":4000}, ...]',
              },
              wallHeight: { type: "number", description: "Wall height in mm", default: 3000 },
              wallThickness: { type: "number", description: "Wall thickness in mm", default: 200 },
              story: { type: "string", description: "Story name", default: "Ground Floor" },
            },
            required: ["rooms"],
          },
        },
        {
          name: "export_drawing",
          description: "Send export command to ArchiCAD (DWG, PDF, IFC).",
          parameters: {
            type: "object",
            properties: {
              format: { type: "string", description: "Export format: dwg, pdf, ifc", default: "pdf" },
              outputPath: { type: "string", description: "Output file path" },
            },
            required: ["outputPath"],
          },
        },
        {
          name: "run_python_script",
          description: "Generate and save a Python script for ArchiCAD (using archicad Python package or JSON API).",
          parameters: {
            type: "object",
            properties: {
              code: { type: "string", description: "Python code using the archicad package" },
              description: { type: "string", description: "What this script does" },
            },
            required: ["code"],
          },
        },
      ],
    });
  }

  // ArchiCAD JSON API call
  _archicadRequest(command, params = {}) {
    return new Promise((resolve, reject) => {
      const port = this.credentials?.port || 19723;
      const body = JSON.stringify({
        command: command,
        parameters: params,
      });

      const options = {
        hostname: "localhost",
        port: port,
        path: "/",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      };

      const req = http.request(options, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.succeeded === false) {
              reject(new Error(json.error?.message || "ArchiCAD command failed"));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error("Invalid ArchiCAD response"));
          }
        });
      });

      req.on("error", (e) => {
        if (e.code === "ECONNREFUSED") {
          reject(new Error("ArchiCAD API not responding. Make sure ArchiCAD is running and the API add-on is loaded."));
        } else {
          reject(e);
        }
      });
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("ArchiCAD API timeout"));
      });
      req.write(body);
      req.end();
    });
  }

  async testConnection() {
    try {
      // First check if ArchiCAD process is running
      const running = await this._isRunning();
      if (!running) {
        return { success: false, message: "ArchiCAD is not running. Please launch ArchiCAD first." };
      }

      // Try JSON API
      try {
        const result = await this._archicadRequest("API.IsAlive");
        return { success: true, message: "ArchiCAD is running and JSON API is responding!" };
      } catch (apiError) {
        return {
          success: true,
          message:
            "ArchiCAD is running but JSON API not responding. YOYAI can still use PC Control mode (mouse/keyboard). For full API access, ensure the API add-on is loaded.",
        };
      }
    } catch (e) {
      return { success: false, message: `Connection check failed: ${e.message}` };
    }
  }

  _isRunning() {
    return new Promise((resolve) => {
      exec(
        "Get-Process ArchiCAD -ErrorAction SilentlyContinue | Select-Object -First 1 ProcessName",
        { windowsHide: true, shell: "powershell.exe", timeout: 5000 },
        (error, stdout) => resolve(stdout?.includes("ArchiCAD")),
      );
    });
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    const scriptFolder = this.credentials?.scriptFolder || path.join(this.dataDir, "archicad_scripts");
    if (!boundaryFs.exists(scriptFolder)) boundaryFs.mkdirp(scriptFolder);

    try {
      switch (toolName) {
        case "detect_running":
          return await this._detectRunning();
        case "api_command":
          return await this._apiCommand(args.command, args.parameters);
        case "get_project_info":
          return await this._getProjectInfo();
        case "list_elements":
          return await this._listElements(args.elementType);
        case "create_zone":
          return this._createZone(args, scriptFolder);
        case "generate_gdl":
          return this._generateGDL(args, scriptFolder);
        case "create_wall_layout":
          return this._createWallLayout(args, scriptFolder);
        case "export_drawing":
          return this._exportDrawing(args, scriptFolder);
        case "run_python_script":
          return this._savePythonScript(args, scriptFolder);
        default:
          return { error: `Unknown ArchiCAD tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `ArchiCAD error: ${e.message}` };
    }
  }

  async _detectRunning() {
    const running = await this._isRunning();
    if (running) {
      try {
        await this._archicadRequest("API.IsAlive");
        return { success: true, running: true, apiAvailable: true, message: "ArchiCAD running with API access" };
      } catch (_e) {
        return {
          success: true,
          running: true,
          apiAvailable: false,
          message: "ArchiCAD running (API not available — PC Control mode)",
        };
      }
    }
    return { success: true, running: false, message: "ArchiCAD is not running" };
  }

  async _apiCommand(command, parametersJson) {
    // W51: parametersJson is untrusted (model-supplied tool arguments). Malformed
    // JSON must be a clean tool error, never an unhandled throw.
    let params = {};
    if (parametersJson) {
      try {
        params = JSON.parse(parametersJson);
      } catch (e) {
        return { success: false, error: `Invalid parameters JSON: ${e.message}` };
      }
    }
    const result = await this._archicadRequest(command, params);
    return { success: true, result };
  }

  async _getProjectInfo() {
    try {
      const info = await this._archicadRequest("API.GetProductInfo");
      return { success: true, info };
    } catch (e) {
      return { error: `Could not get project info: ${e.message}` };
    }
  }

  async _listElements(elementType) {
    try {
      const result = await this._archicadRequest("API.GetAllElements", { elementType });
      return { success: true, elements: result, type: elementType };
    } catch (e) {
      return {
        error: `Failed to list ${elementType}: ${e.message}. API may not support this command — try using a Python script instead.`,
      };
    }
  }

  _createZone(args, scriptFolder) {
    const code = `# ArchiCAD Zone Creation via Python
from archicad import ACConnection

conn = ACConnection.connect()
acc = conn.commands
act = conn.types
acu = conn.utilities

zone = act.ZoneType(
    name="${args.name}",
    number="${args.number || ""}",
    position=act.Point2D(${args.x / 1000}, ${args.y / 1000}),
    size=act.Size2D(${args.width / 1000}, ${args.height / 1000})
)
print(f"Zone '{args.name}' created")
`;
    const filename = `zone_${args.name.replace(/\s/g, "_")}_${Date.now()}.py`;
    const filepath = path.join(scriptFolder, filename);
    writeFileAtomicSync(filepath, code); /* atomic [ame port 2026-11-01] */

    return { success: true, file: filepath, message: `Zone "${args.name}" script saved. Run with: python ${filename}` };
  }

  _generateGDL(args, scriptFolder) {
    const filename = `${args.scriptName || "yoyai_object"}_${Date.now()}.gdl`;
    const filepath = path.join(scriptFolder, filename);

    const header = `! YOYAI Generated GDL Script\n! ${args.description || ""}\n! ${new Date().toISOString()}\n\n`;
    writeFileAtomicSync(filepath, header + args.code); /* atomic [ame port 2026-11-01] */

    return {
      success: true,
      file: filepath,
      message: `GDL script saved: ${filename}. Import as GDL object in ArchiCAD.`,
    };
  }

  _createWallLayout(args, scriptFolder) {
    try {
      const rooms = JSON.parse(args.rooms);
      const wh = (args.wallHeight || 3000) / 1000; // to meters
      const wt = (args.wallThickness || 200) / 1000;

      let code = `# YOYAI ArchiCAD Wall Layout\nfrom archicad import ACConnection\n\n`;
      code += `conn = ACConnection.connect()\nacc = conn.commands\nact = conn.types\n\n`;

      rooms.forEach((room, i) => {
        const x = (room.x || 0) / 1000;
        const y = (room.y || 0) / 1000;
        const w = room.width / 1000;
        const h = room.height / 1000;

        code += `# Room: ${room.name}\n`;
        code += `# Bottom wall\n`;
        code += `acc.CreateWall(act.Point2D(${x}, ${y}), act.Point2D(${x + w}, ${y}), ${wh}, ${wt})\n`;
        code += `# Right wall\n`;
        code += `acc.CreateWall(act.Point2D(${x + w}, ${y}), act.Point2D(${x + w}, ${y + h}), ${wh}, ${wt})\n`;
        code += `# Top wall\n`;
        code += `acc.CreateWall(act.Point2D(${x + w}, ${y + h}), act.Point2D(${x}, ${y + h}), ${wh}, ${wt})\n`;
        code += `# Left wall\n`;
        code += `acc.CreateWall(act.Point2D(${x}, ${y + h}), act.Point2D(${x}, ${y}), ${wh}, ${wt})\n\n`;
      });

      code += `print("Created ${rooms.length} rooms")\n`;

      const filename = `wall_layout_${Date.now()}.py`;
      const filepath = path.join(scriptFolder, filename);
      writeFileAtomicSync(filepath, code); /* atomic [ame port 2026-11-01] */

      return {
        success: true,
        file: filepath,
        message: `Wall layout for ${rooms.length} rooms. Run: python ${filename}`,
        rooms: rooms.map((r) => r.name),
      };
    } catch (e) {
      return { error: `Wall layout failed: ${e.message}` };
    }
  }

  _exportDrawing(args, scriptFolder) {
    const code = `# ArchiCAD Export
from archicad import ACConnection

conn = ACConnection.connect()
# Export functionality depends on ArchiCAD version and add-on commands
# For PDF: use built-in Publisher or Save As
print("Export command prepared. Use File → Save As or Publisher in ArchiCAD.")
print("Output: ${args.outputPath}")
`;
    const filename = `export_${Date.now()}.py`;
    const filepath = path.join(scriptFolder, filename);
    writeFileAtomicSync(filepath, code); /* atomic [ame port 2026-11-01] */

    return {
      success: true,
      file: filepath,
      message: `Export script saved. Note: ArchiCAD export is best done via Publisher sets in the app.`,
    };
  }

  _savePythonScript(args, scriptFolder) {
    const filename = `custom_${Date.now()}.py`;
    const filepath = path.join(scriptFolder, filename);
    const header = `# YOYAI ArchiCAD Python Script\n# ${args.description || ""}\n# ${new Date().toISOString()}\n\n`;
    writeFileAtomicSync(filepath, header + args.code); /* atomic [ame port 2026-11-01] */

    return {
      success: true,
      file: filepath,
      message: "Script saved. Run with Python (requires archicad package: pip install archicad).",
    };
  }
}

module.exports = ArchiCADConnector;
