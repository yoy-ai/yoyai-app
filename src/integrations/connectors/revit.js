/* eslint-disable yoy/no-hardcoded-data-paths */ // connector script path is user-configured, not a data zone path
// ============================================
// YOYAI Revit Connector
// Controls Revit via Dynamo scripting + COM + Journal files
// Works with Revit 2022+ on Windows
// ============================================

const BaseConnector = require("../base-connector");
const { exec } = require("child_process");
const path = require("path");
const boundary = require("../../runtime/util/boundary-fs");
const { writeFileAtomicSync } = require("../../runtime/util/atomic-write");

class RevitConnector extends BaseConnector {
  constructor() {
    super("revit", {
      name: "Autodesk Revit",
      category: "construction",
      authType: "local",
      description:
        "Control Revit: create walls, place elements, manage views, generate Dynamo scripts, export drawings. Works via COM automation, Dynamo scripting, and pyRevit.",
      requiredFields: [
        {
          key: "installPath",
          label: "Revit Install Path",
          type: "text",
          placeholder: "C:\\Program Files\\Autodesk\\Revit 2025",
          help: "Path to your Revit installation.",
        },
        {
          key: "dynamoPath",
          label: "Dynamo Scripts Folder",
          type: "text",
          placeholder: "C:\\Users\\YourName\\Documents\\Dynamo\\YOYAI",
          help: "Folder where YOYAI saves generated Dynamo/Python scripts.",
        },
        {
          key: "pyrevitInstalled",
          label: "pyRevit Installed?",
          type: "text",
          placeholder: "yes or no",
          help: "pyRevit enables Python scripting in Revit. Install from pyrevitlabs.io for best YOYAI integration.",
        },
      ],
      tools: [
        {
          name: "detect_running",
          description: "Check if Revit is currently running.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "send_keys",
          description: "Send keyboard commands to Revit. Use for menu navigation, shortcuts.",
          parameters: {
            type: "object",
            properties: {
              keys: {
                type: "string",
                description: "Keys to send. Use PowerShell SendKeys format: {ENTER}, ^c (Ctrl+C), %f (Alt+F), etc.",
              },
            },
            required: ["keys"],
          },
        },
        {
          name: "generate_dynamo_script",
          description:
            "Generate a Dynamo Python script for Revit. Saves to disk — user opens it in Dynamo Player or Dynamo.",
          parameters: {
            type: "object",
            properties: {
              code: {
                type: "string",
                description: "Python code for Dynamo (uses RevitAPI). Use clr, Autodesk.Revit.DB namespace.",
              },
              scriptName: { type: "string", description: "Name for the script file", default: "yoyai_script" },
              description: { type: "string", description: "What this script does" },
            },
            required: ["code"],
          },
        },
        {
          name: "create_walls",
          description: "Generate a Dynamo/pyRevit Python script to create walls in Revit from coordinate data.",
          parameters: {
            type: "object",
            properties: {
              walls: {
                type: "string",
                description: 'JSON array: [{"x1":0,"y1":0,"x2":5000,"y2":0,"height":3000,"thickness":200}, ...]',
              },
              level: { type: "string", description: 'Level name (e.g., "Level 1")', default: "Level 1" },
              unit: { type: "string", description: "Unit: mm or ft", default: "mm" },
            },
            required: ["walls"],
          },
        },
        {
          name: "create_room_layout",
          description: "Generate a Python script to create a room layout in Revit with walls and room tags.",
          parameters: {
            type: "object",
            properties: {
              rooms: {
                type: "string",
                description: 'JSON array: [{"name":"Living Room","x":0,"y":0,"width":5000,"height":4000}, ...]',
              },
              wallHeight: { type: "number", description: "Wall height in mm", default: 3000 },
              wallThickness: { type: "number", description: "Wall thickness in mm", default: 200 },
              level: { type: "string", description: "Level name", default: "Level 1" },
            },
            required: ["rooms"],
          },
        },
        {
          name: "place_furniture",
          description: "Generate a script to place furniture families at specified locations.",
          parameters: {
            type: "object",
            properties: {
              items: {
                type: "string",
                description: 'JSON array: [{"family":"Desk","x":2000,"y":1500,"rotation":0}, ...]',
              },
              level: { type: "string", description: "Level name", default: "Level 1" },
            },
            required: ["items"],
          },
        },
        {
          name: "list_elements",
          description:
            "Generate a script to list all elements of a given category (walls, doors, windows, rooms, etc.).",
          parameters: {
            type: "object",
            properties: {
              category: {
                type: "string",
                description: "Revit category: Walls, Doors, Windows, Rooms, Floors, Furniture, Columns",
              },
            },
            required: ["category"],
          },
        },
        {
          name: "export_view",
          description: "Generate a script to export the current view to PDF or image.",
          parameters: {
            type: "object",
            properties: {
              format: { type: "string", description: "Export format: pdf, png, jpg", default: "pdf" },
              outputPath: { type: "string", description: "Output file path" },
            },
            required: ["outputPath"],
          },
        },
        {
          name: "create_schedule",
          description: "Generate a script to create a material/element schedule.",
          parameters: {
            type: "object",
            properties: {
              category: {
                type: "string",
                description: "Category to schedule: Walls, Doors, Windows, Rooms, Furniture",
              },
              fields: { type: "string", description: "Comma-separated fields: Name, Area, Volume, Type, Level, etc." },
            },
            required: ["category"],
          },
        },
        {
          name: "run_python",
          description: "Execute arbitrary pyRevit Python code in Revit. For advanced users — direct Revit API access.",
          parameters: {
            type: "object",
            properties: {
              code: { type: "string", description: "Python code using pyRevit/RevitAPI" },
              description: { type: "string", description: "What this code does" },
            },
            required: ["code"],
          },
        },
      ],
    });
  }

  async testConnection() {
    return new Promise((resolve) => {
      exec(
        "Get-Process Revit -ErrorAction SilentlyContinue | Select-Object -First 1 ProcessName, Id, MainWindowTitle | ConvertTo-Json",
        { windowsHide: true, shell: "powershell.exe", timeout: 5000 },
        (error, stdout) => {
          if (stdout?.includes("Revit")) {
            resolve({ success: true, message: "Revit is running! Ready for YOYAI commands." });
          } else {
            const installPath = this.credentials?.installPath || "C:\\Program Files\\Autodesk";
            if (boundary.exists(installPath)) {
              resolve({
                success: true,
                message: `Revit installation found. Launch Revit to start using YOYAI commands.`,
              });
            } else {
              resolve({ success: false, message: "Revit not detected. Please check the install path." });
            }
          }
        },
      );
    });
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    const scriptFolder = this.credentials?.dynamoPath || path.join(this.dataDir, "revit_scripts");
    if (!boundary.exists(scriptFolder)) boundary.mkdirp(scriptFolder);

    try {
      switch (toolName) {
        case "detect_running":
          return await this._detectRunning();
        case "send_keys":
          return await this._sendKeys(args.keys);
        case "generate_dynamo_script":
          return this._generateDynamoScript(args, scriptFolder);
        case "create_walls":
          return this._createWalls(args, scriptFolder);
        case "create_room_layout":
          return this._createRoomLayout(args, scriptFolder);
        case "place_furniture":
          return this._placeFurniture(args, scriptFolder);
        case "list_elements":
          return this._listElements(args.category, scriptFolder);
        case "export_view":
          return this._exportView(args, scriptFolder);
        case "create_schedule":
          return this._createSchedule(args, scriptFolder);
        case "run_python":
          return this._savePythonScript(args, scriptFolder);
        default:
          return { error: `Unknown Revit tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Revit error: ${e.message}` };
    }
  }

  async _detectRunning() {
    return new Promise((resolve) => {
      exec(
        "Get-Process Revit -ErrorAction SilentlyContinue | Select-Object ProcessName, Id, MainWindowTitle | ConvertTo-Json",
        { windowsHide: true, shell: "powershell.exe", timeout: 5000 },
        (error, stdout) => {
          if (stdout?.includes("Revit")) {
            // W58 (mac, supersedes window cbecef4bd's simpler guard): defensive parse
            // with warning — same crash guard, richer telemetry.
            let processInfo = null;
            let parseWarning = null;
            try {
              processInfo = JSON.parse(stdout);
            } catch (e) {
              parseWarning = `Could not parse PowerShell process JSON: ${e.message}`;
              console.warn(`[revit] ${parseWarning}`);
            }
            resolve(
              parseWarning
                ? { success: true, running: true, process: null, warning: parseWarning }
                : { success: true, running: true, process: processInfo },
            );
          } else {
            resolve({ success: true, running: false, message: "Revit is not running" });
          }
        },
      );
    });
  }

  async _sendKeys(keys) {
    return new Promise((resolve) => {
      const ps = `
        $wsh = New-Object -ComObject WScript.Shell
        if ($wsh.AppActivate("Revit")) {
          Start-Sleep -Milliseconds 300
          $wsh.SendKeys("${keys.replace(/`/g, "``").replace(/\$/g, "`$").replace(/"/g, '""')}")
          Write-Output "OK: Keys sent to Revit"
        } else {
          Write-Output "ERROR: Could not activate Revit window"
        }
      `.trim();
      exec(ps, { windowsHide: true, shell: "powershell.exe", timeout: 5000 }, (error, stdout) => {
        resolve(
          stdout?.includes("OK")
            ? { success: true, message: stdout.trim() }
            : { error: stdout?.trim() || error?.message },
        );
      });
    });
  }

  _generateDynamoScript(args, scriptFolder) {
    const filename = `${args.scriptName || "yoyai_script"}_${Date.now()}.py`;
    const filepath = path.join(scriptFolder, filename);

    const header = `# YOYAI Generated Revit Python Script
# ${args.description || "Custom script"}
# Run this in Dynamo Python Script node or pyRevit Script Editor
# Generated: ${new Date().toISOString()}

import clr
clr.AddReference('RevitAPI')
clr.AddReference('RevitAPIUI')
from Autodesk.Revit.DB import *
from Autodesk.Revit.UI import *

doc = __revit__.ActiveUIDocument.Document
uidoc = __revit__.ActiveUIDocument

`;

    writeFileAtomicSync(filepath, header + args.code); /* atomic [ame port 2026-11-01] */
    return {
      success: true,
      message: `Script saved: ${filename}. Open in Dynamo Python Script node or pyRevit.`,
      file: filepath,
      instructions: "In Revit: Manage → Dynamo → New → Python Script node → paste/load this file.",
    };
  }

  _createWalls(args, scriptFolder) {
    try {
      const walls = JSON.parse(args.walls);
      const mmToFt = args.unit === "mm" ? 1 / 304.8 : 1;

      let code = `# Create ${walls.length} walls\n`;
      code += `import clr\nclr.AddReference('RevitAPI')\n`;
      code += `from Autodesk.Revit.DB import *\n\n`;
      code += `doc = __revit__.ActiveUIDocument.Document\n`;
      code += `t = Transaction(doc, "YOYAI Create Walls")\nt.Start()\n\n`;
      code += `# Get level\nlevels = FilteredElementCollector(doc).OfClass(Level).ToElements()\n`;
      code += `level = [l for l in levels if l.Name == "${args.level || "Level 1"}"][0]\n\n`;

      walls.forEach((w, i) => {
        const x1 = (w.x1 * mmToFt).toFixed(4);
        const y1 = (w.y1 * mmToFt).toFixed(4);
        const x2 = (w.x2 * mmToFt).toFixed(4);
        const y2 = (w.y2 * mmToFt).toFixed(4);
        const h = (w.height * mmToFt).toFixed(4);
        code += `# Wall ${i + 1}\n`;
        code += `p1 = XYZ(${x1}, ${y1}, 0)\np2 = XYZ(${x2}, ${y2}, 0)\n`;
        code += `line = Line.CreateBound(p1, p2)\n`;
        code += `Wall.Create(doc, line, level.Id, False)\n\n`;
      });

      code += `t.Commit()\nprint("Created ${walls.length} walls")\n`;

      const filename = `create_walls_${Date.now()}.py`;
      const filepath = path.join(scriptFolder, filename);
      writeFileAtomicSync(filepath, code); /* atomic [ame port 2026-11-01] */

      return {
        success: true,
        message: `Wall creation script generated with ${walls.length} walls.`,
        file: filepath,
        wallCount: walls.length,
        instructions: "Run this script in Dynamo Python node or pyRevit Script Editor.",
      };
    } catch (e) {
      return { error: `Wall creation failed: ${e.message}` };
    }
  }

  _createRoomLayout(args, scriptFolder) {
    try {
      const rooms = JSON.parse(args.rooms);
      const mmToFt = 1 / 304.8;
      const wh = (args.wallHeight || 3000) * mmToFt;

      let code = `# YOYAI Room Layout: ${rooms.length} rooms\n`;
      code += `import clr\nclr.AddReference('RevitAPI')\n`;
      code += `from Autodesk.Revit.DB import *\n\n`;
      code += `doc = __revit__.ActiveUIDocument.Document\n`;
      code += `t = Transaction(doc, "YOYAI Room Layout")\nt.Start()\n\n`;
      code += `levels = FilteredElementCollector(doc).OfClass(Level).ToElements()\n`;
      code += `level = [l for l in levels if l.Name == "${args.level || "Level 1"}"][0]\n\n`;

      rooms.forEach((room, i) => {
        const x = (room.x || 0) * mmToFt;
        const y = (room.y || 0) * mmToFt;
        const w = room.width * mmToFt;
        const h = room.height * mmToFt;

        code += `# Room: ${room.name}\n`;
        // 4 walls per room
        const corners = [
          [x, y, x + w, y],
          [x + w, y, x + w, y + h],
          [x + w, y + h, x, y + h],
          [x, y + h, x, y],
        ];
        corners.forEach(([ax, ay, bx, by], j) => {
          code += `Wall.Create(doc, Line.CreateBound(XYZ(${ax.toFixed(4)},${ay.toFixed(4)},0), XYZ(${bx.toFixed(4)},${by.toFixed(4)},0)), level.Id, False)\n`;
        });
        code += "\n";
      });

      code += `t.Commit()\nprint("Created layout with ${rooms.length} rooms")\n`;

      const filename = `room_layout_${Date.now()}.py`;
      const filepath = path.join(scriptFolder, filename);
      writeFileAtomicSync(filepath, code); /* atomic [ame port 2026-11-01] */

      return {
        success: true,
        message: `Room layout script generated: ${rooms.map((r) => r.name).join(", ")}`,
        file: filepath,
        roomCount: rooms.length,
        instructions: "Run in Dynamo Python node or pyRevit.",
      };
    } catch (e) {
      return { error: `Room layout failed: ${e.message}` };
    }
  }

  _placeFurniture(args, scriptFolder) {
    try {
      const items = JSON.parse(args.items);
      const mmToFt = 1 / 304.8;

      let code = `# YOYAI Furniture Placement\nimport clr\nclr.AddReference('RevitAPI')\n`;
      code += `from Autodesk.Revit.DB import *\nfrom Autodesk.Revit.DB.Structure import StructuralType\n\n`;
      code += `doc = __revit__.ActiveUIDocument.Document\n`;
      code += `t = Transaction(doc, "YOYAI Place Furniture")\nt.Start()\n\n`;
      code += `levels = FilteredElementCollector(doc).OfClass(Level).ToElements()\n`;
      code += `level = [l for l in levels if l.Name == "${args.level || "Level 1"}"][0]\n\n`;

      code += `# Get furniture families\nfamilySymbols = FilteredElementCollector(doc).OfClass(FamilySymbol).ToElements()\n\n`;

      items.forEach((item, i) => {
        const x = ((item.x || 0) * mmToFt).toFixed(4);
        const y = ((item.y || 0) * mmToFt).toFixed(4);
        code += `# ${item.family}\n`;
        code += `sym = [s for s in familySymbols if "${item.family}" in s.Family.Name]\n`;
        code += `if sym:\n  if not sym[0].IsActive: sym[0].Activate()\n`;
        code += `  doc.Create.NewFamilyInstance(XYZ(${x},${y},0), sym[0], level, StructuralType.NonStructural)\n`;
        code += `  print("Placed: ${item.family}")\n`;
        code += `else:\n  print("Family not found: ${item.family}")\n\n`;
      });

      code += `t.Commit()\n`;

      const filename = `furniture_${Date.now()}.py`;
      const filepath = path.join(scriptFolder, filename);
      writeFileAtomicSync(filepath, code); /* atomic [ame port 2026-11-01] */

      return {
        success: true,
        message: `Furniture placement script: ${items.length} items`,
        file: filepath,
        items: items.map((i) => i.family),
      };
    } catch (e) {
      return { error: `Furniture placement failed: ${e.message}` };
    }
  }

  _listElements(category, scriptFolder) {
    const categoryMap = {
      Walls: "BuiltInCategory.OST_Walls",
      Doors: "BuiltInCategory.OST_Doors",
      Windows: "BuiltInCategory.OST_Windows",
      Rooms: "BuiltInCategory.OST_Rooms",
      Floors: "BuiltInCategory.OST_Floors",
      Furniture: "BuiltInCategory.OST_Furniture",
      Columns: "BuiltInCategory.OST_Columns",
    };

    const cat = categoryMap[category] || categoryMap.Walls;

    let code = `# List all ${category}\nimport clr\nclr.AddReference('RevitAPI')\n`;
    code += `from Autodesk.Revit.DB import *\n\n`;
    code += `doc = __revit__.ActiveUIDocument.Document\n`;
    code += `elements = FilteredElementCollector(doc).OfCategory(${cat}).WhereElementIsNotElementType().ToElements()\n\n`;
    code += `print(f"Found {len(elements)} ${category}")\n`;
    code += `for e in elements:\n  print(f"  ID:{e.Id} Name:{e.Name} Type:{e.GetType().Name}")\n`;

    const filename = `list_${category.toLowerCase()}_${Date.now()}.py`;
    const filepath = path.join(scriptFolder, filename);
    writeFileAtomicSync(filepath, code); /* atomic [ame port 2026-11-01] */

    return {
      success: true,
      message: `Element listing script for ${category} saved.`,
      file: filepath,
      instructions: "Run in pyRevit or Dynamo to see results in Revit output.",
    };
  }

  _exportView(args, scriptFolder) {
    let code = `# Export current view\nimport clr\nclr.AddReference('RevitAPI')\n`;
    code += `from Autodesk.Revit.DB import *\n\n`;
    code += `doc = __revit__.ActiveUIDocument.Document\n`;
    code += `view = doc.ActiveView\n\n`;

    if (args.format === "pdf") {
      code += `# PDF Export (Revit 2022+)\n`;
      code += `opts = PDFExportOptions()\nopts.FileName = "${path.basename(args.outputPath, ".pdf")}"\n`;
      code += `opts.ExportRange = ExportRange.CurrentView\n`;
      code += `doc.Export("${path.dirname(args.outputPath).replace(/\\/g, "\\\\")}", [view.Id], opts)\n`;
    } else {
      code += `# Image Export\n`;
      code += `opts = ImageExportOptions()\nopts.ExportRange = ExportRange.CurrentView\n`;
      code += `opts.FilePath = r"${args.outputPath}"\nopts.HLRandWFViewsFileType = ImageFileType.${args.format === "jpg" ? "JPEGLossless" : "PNG"}\n`;
      code += `doc.ExportImage(opts)\n`;
    }
    code += `print("Exported to: ${args.outputPath}")\n`;

    const filename = `export_${Date.now()}.py`;
    const filepath = path.join(scriptFolder, filename);
    writeFileAtomicSync(filepath, code); /* atomic [ame port 2026-11-01] */

    return { success: true, file: filepath, message: `Export script saved. Run in Revit to export.` };
  }

  _createSchedule(args, scriptFolder) {
    const categoryMap = {
      Walls: "BuiltInCategory.OST_Walls",
      Doors: "BuiltInCategory.OST_Doors",
      Windows: "BuiltInCategory.OST_Windows",
      Rooms: "BuiltInCategory.OST_Rooms",
      Furniture: "BuiltInCategory.OST_Furniture",
    };

    const cat = categoryMap[args.category] || categoryMap.Walls;
    const fields = (args.fields || "Name,Type").split(",").map((f) => f.trim());

    let code = `# Create ${args.category} Schedule\nimport clr\nclr.AddReference('RevitAPI')\n`;
    code += `from Autodesk.Revit.DB import *\n\n`;
    code += `doc = __revit__.ActiveUIDocument.Document\n`;
    code += `t = Transaction(doc, "YOYAI Schedule")\nt.Start()\n\n`;
    code += `schedule = ViewSchedule.CreateSchedule(doc, ElementId(${cat}))\n`;
    code += `scheduleDef = schedule.Definition\n\n`;
    code += `# Add fields\nschedulableFields = scheduleDef.GetSchedulableFields()\n`;
    code += `fieldNames = [${fields.map((f) => `"${f}"`).join(", ")}]\n`;
    code += `for sf in schedulableFields:\n  if sf.GetName(doc) in fieldNames:\n    scheduleDef.AddField(sf)\n\n`;
    code += `t.Commit()\nprint("Schedule created for ${args.category}")\n`;

    const filename = `schedule_${Date.now()}.py`;
    const filepath = path.join(scriptFolder, filename);
    writeFileAtomicSync(filepath, code); /* atomic [ame port 2026-11-01] */

    return { success: true, file: filepath, message: `${args.category} schedule script created.` };
  }

  _savePythonScript(args, scriptFolder) {
    const filename = `custom_${Date.now()}.py`;
    const filepath = path.join(scriptFolder, filename);

    const header = `# YOYAI Custom Revit Script\n# ${args.description || ""}\n# ${new Date().toISOString()}\n\n`;
    writeFileAtomicSync(filepath, header + args.code); /* atomic [ame port 2026-11-01] */

    return { success: true, file: filepath, message: "Script saved. Run in pyRevit or Dynamo." };
  }
}

module.exports = RevitConnector;
