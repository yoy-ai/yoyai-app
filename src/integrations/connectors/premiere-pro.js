// ============================================
// YOYAI Adobe Premiere Pro Connector (macOS)
// Method: AppleScript + ExtendScript (JSX) via doScript
// Requires: Premiere Pro CC installed, macOS only
// ============================================

const BaseConnector = require("../base-connector");
const { exec, execFile } = require("child_process");
const path = require("path");

// Discover actual running Premiere Pro app name (varies by version year)
const PP_NAMES = [
  "Adobe Premiere Pro 2025",
  "Adobe Premiere Pro 2024",
  "Adobe Premiere Pro 2023",
  "Adobe Premiere Pro 2022",
  "Adobe Premiere Pro CC 2021",
  "Adobe Premiere Pro CC 2020",
  "Adobe Premiere Pro",
];

class PremierePROConnector extends BaseConnector {
  constructor() {
    super("premiere-pro", {
      name: "Adobe Premiere Pro",
      category: "design",
      authType: "none",
      description:
        "Control Adobe Premiere Pro on your Mac: open projects, export sequences, manage markers and run custom scripts via AppleScript.",
      requiredFields: [],
      tools: [
        {
          name: "get_status",
          description: "Check if Premiere Pro is running and get the active project/sequence.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "open_file",
          description: "Open a project file in Premiere Pro.",
          parameters: {
            type: "object",
            properties: { filePath: { type: "string" } },
            required: ["filePath"],
          },
        },
        {
          name: "list_sequences",
          description: "List all sequences in the active project.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_clips",
          description: "List clips in the active sequence.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "export_sequence",
          description: "Export the active sequence using a preset.",
          parameters: {
            type: "object",
            properties: {
              outputPath: {
                type: "string",
                description: "Full path incl. filename",
              },
              preset: {
                type: "string",
                description: 'Preset name or path. Common: "H.264", "ProRes 422"',
                default: "H.264",
              },
            },
            required: ["outputPath"],
          },
        },
        {
          name: "add_marker",
          description: "Add a marker at the current playhead position.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              comment: { type: "string" },
              color: {
                type: "number",
                description: "0=Red,1=Orange,2=Yellow,3=White,4=Blue,5=Cyan,6=Green,7=Purple",
                default: 2,
              },
            },
            required: ["name"],
          },
        },
        {
          name: "set_in_point",
          description: "Set the sequence in-point at a timecode.",
          parameters: {
            type: "object",
            properties: {
              timecode: { type: "string", description: "HH:MM:SS:FF format" },
            },
            required: ["timecode"],
          },
        },
        {
          name: "set_out_point",
          description: "Set the sequence out-point at a timecode.",
          parameters: {
            type: "object",
            properties: {
              timecode: { type: "string", description: "HH:MM:SS:FF format" },
            },
            required: ["timecode"],
          },
        },
        {
          name: "save_project",
          description: "Save the current project.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "run_script",
          description: "Run a custom ExtendScript string in Premiere Pro.",
          parameters: {
            type: "object",
            properties: { script: { type: "string" } },
            required: ["script"],
          },
        },
      ],
    });
    this._appName = null;
  }

  _run(script, timeout = 30000) {
    return new Promise((resolve, reject) => {
      execFile("osascript", ["-e", script], { timeout }, (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || err.message));
        resolve(stdout.trim());
      });
    });
  }

  async _findAppName() {
    if (this._appName) return this._appName;
    for (const name of PP_NAMES) {
      try {
        const result = await this._run(`tell application "System Events" to count processes whose name is "${name}"`);
        if (parseInt(result, 10) > 0) {
          this._appName = name;
          return name;
        }
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    return null;
  }

  _ppScript(jsxCode) {
    const escaped = jsxCode.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
    return `tell application "${this._appName}" to do script "${escaped}"`;
  }

  async testConnection() {
    try {
      if (process.platform !== "darwin")
        return {
          success: false,
          message: "Premiere Pro connector requires macOS.",
        };
      const appName = await this._findAppName();
      if (!appName)
        return {
          success: false,
          message: "Adobe Premiere Pro is not running. Open Premiere Pro first, then reconnect.",
        };
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `${appName} is running and accessible.`,
      };
    } catch (e) {
      return { success: false, message: `Premiere Pro: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected)
      return {
        error: "Premiere Pro is not connected. Ensure Premiere Pro is open.",
      };
    if (process.platform !== "darwin") return { error: "Premiere Pro connector is macOS only." };
    const appName = await this._findAppName();
    if (!appName) return { error: "Premiere Pro is not running." };
    try {
      switch (toolName) {
        case "get_status": {
          const jsx = [
            `if (app.projects.numItems > 0) {`,
            `  var p = app.project;`,
            `  var seq = p.activeSequence;`,
            `  JSON.stringify({project: p.name, path: p.path, sequences: p.sequences.numItems, activeSequence: seq ? seq.name : null, duration: seq ? seq.end.getFormatted(seq.timebase, 0) : null});`,
            `} else { JSON.stringify({noProject: true}); }`,
          ].join(" ");
          try {
            const result = await this._run(this._ppScript(jsx));
            const info = JSON.parse(result.replace(/^[^{]*/, "").replace(/[^}]*$/, ""));
            return { success: true, running: true, ...info };
          } catch (_) {
            return {
              success: true,
              running: true,
              info: "Premiere Pro running (no active project)",
            };
          }
        }
        case "open_file": {
          const script = `tell application "${appName}" to open POSIX file "${args.filePath}"`;
          await this._run(script);
          return {
            success: true,
            message: `Opened ${path.basename(args.filePath)} in Premiere Pro.`,
          };
        }
        case "list_sequences": {
          const jsx = [
            `var seqs = [];`,
            `var p = app.project;`,
            `for (var i=0; i<p.sequences.numItems; i++) {`,
            `  var s = p.sequences[i];`,
            `  seqs.push({id: s.sequenceID, name: s.name, framerate: Math.round(s.timebase), width: s.frameSizeHorizontal, height: s.frameSizeVertical});`,
            `}`,
            `JSON.stringify(seqs);`,
          ].join(" ");
          const result = await this._run(this._ppScript(jsx));
          const seqs = JSON.parse(result.replace(/^[^[]*/, "").replace(/[^\]]*$/, ""));
          return { success: true, sequences: seqs, count: seqs.length };
        }
        case "list_clips": {
          const jsx = [
            `var clips = [];`,
            `var seq = app.project.activeSequence;`,
            `if (!seq) { JSON.stringify({error: "No active sequence"}); } else {`,
            `  for (var i=0; i<seq.videoTracks.numTracks; i++) {`,
            `    var t = seq.videoTracks[i];`,
            `    for (var j=0; j<t.clips.numItems; j++) {`,
            `      var c = t.clips[j];`,
            `      clips.push({name: c.name, track: "V"+(i+1), start: c.start.seconds, end: c.end.seconds});`,
            `    }`,
            `  }`,
            `  JSON.stringify(clips);`,
            `}`,
          ].join(" ");
          const result = await this._run(this._ppScript(jsx));
          const clips = JSON.parse(result.replace(/^[^[]*/, "").replace(/[^\]]*$/, ""));
          return { success: true, clips, count: clips.length };
        }
        case "export_sequence": {
          const jsx = [
            `var seq = app.project.activeSequence;`,
            `if (!seq) { "no_sequence"; } else {`,
            `  var preset = "${args.preset || "H.264"}";`,
            `  var exporter = app.encoder;`,
            `  exporter.encodeSequence(seq, "${args.outputPath}", preset, ExportSettings.MATCH_SOURCE_CUSTOM, true);`,
            `  "export_started";`,
            `}`,
          ].join(" ");
          const result = await this._run(this._ppScript(jsx), 60000);
          if (result.includes("no_sequence")) return { error: "No active sequence to export." };
          return {
            success: true,
            message: `Export started to ${args.outputPath} using "${args.preset || "H.264"}" preset. Check the Encode panel in Premiere for progress.`,
          };
        }
        case "add_marker": {
          const colorMap = {
            0: "MarkerColor.RED",
            1: "MarkerColor.ORANGE",
            2: "MarkerColor.YELLOW",
            3: "MarkerColor.WHITE",
            4: "MarkerColor.BLUE",
            5: "MarkerColor.CYAN",
            6: "MarkerColor.GREEN",
            7: "MarkerColor.LAVENDER",
          };
          const color = colorMap[args.color || 2] || "MarkerColor.YELLOW";
          const jsx = [
            `var seq = app.project.activeSequence;`,
            `var pos = seq.getPlayerPosition();`,
            `var m = seq.markers.createMarker(pos.seconds);`,
            `m.name = "${args.name}";`,
            `m.setTypeAsComment();`,
            args.comment ? `m.comments = "${args.comment}";` : "",
            `"marker_added";`,
          ]
            .filter(Boolean)
            .join(" ");
          await this._run(this._ppScript(jsx));
          return {
            success: true,
            message: `Marker "${args.name}" added at current playhead position.`,
          };
        }
        case "set_in_point": {
          const jsx = `var seq = app.project.activeSequence; var t = new Time(); t.setFormatted("${args.timecode}", seq.timebase, 0); seq.setInPoint(t.seconds); "done";`;
          await this._run(this._ppScript(jsx));
          return {
            success: true,
            message: `In-point set to ${args.timecode}.`,
          };
        }
        case "set_out_point": {
          const jsx = `var seq = app.project.activeSequence; var t = new Time(); t.setFormatted("${args.timecode}", seq.timebase, 0); seq.setOutPoint(t.seconds); "done";`;
          await this._run(this._ppScript(jsx));
          return {
            success: true,
            message: `Out-point set to ${args.timecode}.`,
          };
        }
        case "save_project": {
          const jsx = `app.project.save(); "saved";`;
          await this._run(this._ppScript(jsx));
          return { success: true, message: "Project saved." };
        }
        case "run_script": {
          if (!args.script) return { error: "script is required." };
          const result = await this._run(this._ppScript(args.script));
          return { success: true, result };
        }
        default:
          return { error: `Unknown Premiere Pro tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Premiere Pro error: ${e.message}` };
    }
  }
}

module.exports = PremierePROConnector;
