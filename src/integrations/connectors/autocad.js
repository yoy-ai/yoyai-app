/* eslint-disable yoy/no-hardcoded-data-paths */ // connector script path is user-configured, not a data zone path
// ============================================
// YOYAI AutoCAD Connector
// Controls AutoCAD via COM Automation + Script Generation
// Works with AutoCAD 2020+ on Windows
// ============================================

const BaseConnector = require("../base-connector");
const { exec } = require("child_process");
const path = require("path");
const boundary = require("../../runtime/util/boundary-fs");
const { writeFileAtomicSync } = require("../../runtime/util/atomic-write");

class AutoCADConnector extends BaseConnector {
  constructor() {
    super("autocad", {
      name: "AutoCAD",
      category: "construction",
      authType: "local",
      description:
        "Control AutoCAD: draw lines, create layers, generate floor plans, execute AutoLISP scripts, export drawings. Works via COM automation and script injection.",
      requiredFields: [
        {
          key: "installPath",
          label: "AutoCAD Install Path",
          type: "text",
          placeholder: "C:\\Program Files\\Autodesk\\AutoCAD 2025",
          help: "Path to your AutoCAD installation folder. Used to locate acad.exe and accoreconsole.exe.",
        },
        {
          key: "scriptFolder",
          label: "Script Output Folder",
          type: "text",
          placeholder: "C:\\Users\\YourName\\Documents\\YOYAI_Scripts",
          help: "Folder where YOYAI will save generated scripts before sending to AutoCAD.",
        },
      ],
      tools: [
        {
          name: "send_command",
          description:
            'Send a command directly to AutoCAD command line. Examples: "LINE", "CIRCLE", "ZOOM EXTENTS", "LAYER".',
          parameters: {
            type: "object",
            properties: {
              command: {
                type: "string",
                description: 'AutoCAD command to execute (e.g., "LINE 0,0 100,100 ", "ZOOM EXTENTS")',
              },
            },
            required: ["command"],
          },
        },
        {
          name: "run_lisp",
          description:
            "Execute an AutoLISP expression in AutoCAD. Use for complex operations like creating multiple objects, batch processing, custom functions.",
          parameters: {
            type: "object",
            properties: {
              code: {
                type: "string",
                description: 'AutoLISP code to execute. E.g., (command "LINE" "0,0" "100,100" "")',
              },
              description: { type: "string", description: "Brief description of what this script does (for logging)" },
            },
            required: ["code"],
          },
        },
        {
          name: "run_script_file",
          description: "Generate and execute an AutoCAD script (.scr) file. Best for multi-step operations.",
          parameters: {
            type: "object",
            properties: {
              commands: {
                type: "string",
                description:
                  'Multi-line AutoCAD script commands, one per line. E.g., "LAYER\\nM\\nWalls\\n\\nLINE\\n0,0\\n100,0\\n\\n"',
              },
              filename: {
                type: "string",
                description: "Script filename (without .scr extension)",
                default: "yoyai_script",
              },
            },
            required: ["commands"],
          },
        },
        {
          name: "create_layer",
          description: "Create a new layer in AutoCAD with specified color and linetype.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string", description: 'Layer name (e.g., "Walls", "Furniture", "Dimensions")' },
              color: {
                type: "number",
                description: "AutoCAD color index (1=Red, 2=Yellow, 3=Green, 4=Cyan, 5=Blue, 6=Magenta, 7=White)",
                default: 7,
              },
              linetype: {
                type: "string",
                description: 'Linetype name (e.g., "Continuous", "Dashed", "Center")',
                default: "Continuous",
              },
            },
            required: ["name"],
          },
        },
        {
          name: "draw_rectangle",
          description: "Draw a rectangle at specified coordinates. Great for rooms, walls, furniture outlines.",
          parameters: {
            type: "object",
            properties: {
              x1: { type: "number", description: "First corner X coordinate" },
              y1: { type: "number", description: "First corner Y coordinate" },
              x2: { type: "number", description: "Opposite corner X coordinate" },
              y2: { type: "number", description: "Opposite corner Y coordinate" },
              layer: { type: "string", description: "Layer to draw on (optional)" },
            },
            required: ["x1", "y1", "x2", "y2"],
          },
        },
        {
          name: "draw_line",
          description: "Draw a line between two points.",
          parameters: {
            type: "object",
            properties: {
              x1: { type: "number", description: "Start X" },
              y1: { type: "number", description: "Start Y" },
              x2: { type: "number", description: "End X" },
              y2: { type: "number", description: "End Y" },
              layer: { type: "string", description: "Layer name (optional)" },
            },
            required: ["x1", "y1", "x2", "y2"],
          },
        },
        {
          name: "add_text",
          description: "Add text annotation at a point in the drawing.",
          parameters: {
            type: "object",
            properties: {
              text: { type: "string", description: "Text content" },
              x: { type: "number", description: "X position" },
              y: { type: "number", description: "Y position" },
              height: { type: "number", description: "Text height", default: 2.5 },
              layer: { type: "string", description: "Layer name (optional)" },
            },
            required: ["text", "x", "y"],
          },
        },
        {
          name: "export_pdf",
          description: "Export the current drawing to PDF.",
          parameters: {
            type: "object",
            properties: {
              outputPath: { type: "string", description: "Full path for output PDF file" },
            },
            required: ["outputPath"],
          },
        },
        {
          name: "detect_running",
          description: "Check if AutoCAD is currently running on this PC.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "generate_floor_plan",
          description:
            "Generate AutoLISP code for a basic room/floor plan layout. Provide room dimensions and YOYAI creates the drawing commands.",
          parameters: {
            type: "object",
            properties: {
              rooms: {
                type: "string",
                description: 'JSON array of rooms: [{"name":"Living","width":5000,"height":4000,"x":0,"y":0}, ...]',
              },
              unit: { type: "string", description: "Drawing unit: mm or m", default: "mm" },
            },
            required: ["rooms"],
          },
        },
      ],
    });
  }

  async testConnection() {
    try {
      // Check if AutoCAD is installed or running
      return new Promise((resolve) => {
        exec(
          "Get-Process acad -ErrorAction SilentlyContinue | Select-Object -First 1 ProcessName, Id | ConvertTo-Json",
          { windowsHide: true, shell: "powershell.exe", timeout: 5000 },
          (error, stdout) => {
            if (stdout?.includes("acad")) {
              resolve({ success: true, message: "AutoCAD is running! Ready to receive commands." });
            } else {
              // Check if installed
              const installPath = this.credentials?.installPath || "C:\\Program Files\\Autodesk";
              if (boundary.exists(installPath)) {
                resolve({
                  success: true,
                  message: `AutoCAD found at ${installPath}. Launch AutoCAD to start using YOYAI commands.`,
                });
              } else {
                resolve({ success: false, message: "AutoCAD not detected. Please verify the install path." });
              }
            }
          },
        );
      });
    } catch (e) {
      return { success: false, message: `Detection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    const scriptFolder = this.credentials?.scriptFolder || path.join(this.dataDir, "autocad_scripts");
    if (!boundary.exists(scriptFolder)) boundary.mkdirp(scriptFolder);

    try {
      switch (toolName) {
        case "detect_running":
          return await this._detectRunning();
        case "send_command":
          return await this._sendCommand(args.command);
        case "run_lisp":
          return await this._runLisp(args.code, args.description, scriptFolder);
        case "run_script_file":
          return await this._runScriptFile(args.commands, args.filename || "yoyai_script", scriptFolder);
        case "create_layer":
          return await this._createLayer(args.name, args.color || 7, args.linetype || "Continuous");
        case "draw_rectangle":
          return await this._drawRectangle(args);
        case "draw_line":
          return await this._drawLine(args);
        case "add_text":
          return await this._addText(args);
        case "export_pdf":
          return await this._exportPdf(args.outputPath, scriptFolder);
        case "generate_floor_plan":
          return await this._generateFloorPlan(args.rooms, args.unit || "mm", scriptFolder);
        default:
          return { error: `Unknown AutoCAD tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `AutoCAD error: ${e.message}` };
    }
  }

  // Send command to AutoCAD via COM/SendKeys
  async _sendCommand(command) {
    return new Promise((resolve) => {
      // Use PowerShell COM automation to send command to running AutoCAD
      const ps = `
        try {
          $acad = [System.Runtime.InteropServices.Marshal]::GetActiveObject("AutoCAD.Application")
          $doc = $acad.ActiveDocument
          $doc.SendCommand("${command.replace(/"/g, '`"')} ")
          Write-Output "OK: Command sent"
        } catch {
          # Fallback: try SendKeys
          $wsh = New-Object -ComObject WScript.Shell
          $wsh.AppActivate("AutoCAD")
          Start-Sleep -Milliseconds 200
          $wsh.SendKeys("${command.replace(/"/g, '""')}~")
          Write-Output "OK: Sent via SendKeys"
        }
      `.trim();

      exec(ps, { windowsHide: true, shell: "powershell.exe", timeout: 10000 }, (error, stdout) => {
        if (error) {
          resolve({ error: `Failed to send command: ${error.message}` });
        } else {
          resolve({ success: true, message: stdout.trim(), command });
        }
      });
    });
  }

  // Run AutoLISP expression
  async _runLisp(code, description, scriptFolder) {
    // Save LISP to file, then load it in AutoCAD
    const lispFile = path.join(scriptFolder, `yoyai_${Date.now()}.lsp`);
    writeFileAtomicSync(lispFile, code); /* atomic [ame port 2026-11-01] */

    const loadCmd = `(load "${lispFile.replace(/\\/g, "/")}")`;
    const result = await this._sendCommand(loadCmd);

    return {
      ...result,
      script: description || "AutoLISP script",
      file: lispFile,
      code: code.substring(0, 500),
    };
  }

  // Generate and run .scr script file
  async _runScriptFile(commands, filename, scriptFolder) {
    const scrFile = path.join(scriptFolder, `${filename}.scr`);
    // Convert escaped newlines to actual newlines
    const scriptContent = commands.replace(/\\n/g, "\n");
    writeFileAtomicSync(scrFile, scriptContent); /* atomic [ame port 2026-11-01] */

    // Tell AutoCAD to run the script
    const result = await this._sendCommand(`SCRIPT "${scrFile.replace(/\\/g, "/")}"`);

    return {
      ...result,
      scriptFile: scrFile,
      lineCount: scriptContent.split("\n").length,
    };
  }

  async _createLayer(name, color, linetype) {
    const lisp = `(command "LAYER" "M" "${name}" "C" "${color}" "${name}" "L" "${linetype}" "${name}" "")`;
    return await this._sendCommand(lisp);
  }

  async _drawRectangle(args) {
    let cmd = "";
    if (args.layer) cmd += `(command "LAYER" "S" "${args.layer}" "") `;
    cmd += `(command "RECTANG" "${args.x1},${args.y1}" "${args.x2},${args.y2}")`;
    return await this._sendCommand(cmd);
  }

  async _drawLine(args) {
    let cmd = "";
    if (args.layer) cmd += `(command "LAYER" "S" "${args.layer}" "") `;
    cmd += `(command "LINE" "${args.x1},${args.y1}" "${args.x2},${args.y2}" "")`;
    return await this._sendCommand(cmd);
  }

  async _addText(args) {
    let cmd = "";
    if (args.layer) cmd += `(command "LAYER" "S" "${args.layer}" "") `;
    cmd += `(command "TEXT" "${args.x},${args.y}" "${args.height || 2.5}" "0" "${args.text}")`;
    return await this._sendCommand(cmd);
  }

  async _exportPdf(outputPath, scriptFolder) {
    const scrContent = `-PLOT\nY\n\nDWG To PDF.pc3\n\n\n\n\n\n\n\n\n\nN\n${outputPath}\nY\n`;
    const scrFile = path.join(scriptFolder, "export_pdf.scr");
    writeFileAtomicSync(scrFile, scrContent); /* atomic [ame port 2026-11-01] */
    return await this._sendCommand(`SCRIPT "${scrFile.replace(/\\/g, "/")}"`);
  }

  async _generateFloorPlan(roomsJson, unit, scriptFolder) {
    try {
      const rooms = JSON.parse(roomsJson);
      let lisp = "; YOYAI Generated Floor Plan\n";
      lisp += '(command "UNITS" "2" "2" "1" "4" "0" "N")\n'; // Decimal units

      for (const room of rooms) {
        const x = room.x || 0;
        const y = room.y || 0;
        const w = room.width;
        const h = room.height;

        // Create layer for this room
        lisp += `(command "LAYER" "M" "${room.name}" "")\n`;
        // Draw room outline
        lisp += `(command "RECTANG" "${x},${y}" "${x + w},${y + h}")\n`;
        // Add room label
        const textH = unit === "mm" ? 200 : 0.2;
        const cx = x + w / 2 - room.name.length * textH * 0.3;
        const cy = y + h / 2;
        lisp += `(command "TEXT" "${cx},${cy}" "${textH}" "0" "${room.name}")\n`;
        // Add dimensions text
        const dimText = unit === "mm" ? `${w}x${h}mm` : `${w}x${h}m`;
        lisp += `(command "TEXT" "${cx},${cy - textH * 1.5}" "${textH * 0.7}" "0" "${dimText}")\n`;
      }

      lisp += '(command "ZOOM" "E")\n';

      // Save and execute
      const lispFile = path.join(scriptFolder, `floorplan_${Date.now()}.lsp`);
      writeFileAtomicSync(lispFile, lisp); /* atomic [ame port 2026-11-01] */

      const result = await this._sendCommand(`(load "${lispFile.replace(/\\/g, "/")}")`);

      return {
        ...result,
        message: `Floor plan generated with ${rooms.length} rooms`,
        rooms: rooms.map((r) => r.name),
        scriptFile: lispFile,
      };
    } catch (e) {
      return { error: `Floor plan generation failed: ${e.message}. Ensure rooms is valid JSON.` };
    }
  }

  async _detectRunning() {
    return new Promise((resolve) => {
      exec(
        "Get-Process acad -ErrorAction SilentlyContinue | Select-Object ProcessName, Id, MainWindowTitle | ConvertTo-Json",
        { windowsHide: true, shell: "powershell.exe", timeout: 5000 },
        (error, stdout) => {
          if (stdout?.includes("acad")) {
            try {
              const info = JSON.parse(stdout);
              resolve({ success: true, running: true, process: info });
            } catch (_e) {
              resolve({ success: true, running: true, message: "AutoCAD is running" });
            }
          } else {
            resolve({ success: true, running: false, message: "AutoCAD is not running" });
          }
        },
      );
    });
  }
}

module.exports = AutoCADConnector;
