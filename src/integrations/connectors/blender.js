// ============================================
// YOYAI Blender Connector (macOS/Windows/Linux)
// Method: CLI (blender --background --python)
// Requires: Blender installed; `blender` in PATH or at known location
// Open-source 3D creation: modeling, animation, rendering, VFX
// ============================================

const BaseConnector = require("../base-connector");
const { execFile } = require("child_process");
const path = require("path");
const os = require("os");
const boundary = require("../../runtime/util/boundary-fs");

const _isWin = process.platform === "win32";
const BLENDER_PATHS = _isWin
  ? [
      "blender",
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Blender Foundation", "Blender 4.2", "blender.exe"),
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Blender Foundation", "Blender 4.1", "blender.exe"),
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Blender Foundation", "Blender 3.6", "blender.exe"),
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Blender Foundation", "blender.exe"),
    ]
  : [
      "blender",
      "/Applications/Blender.app/Contents/MacOS/Blender",
      "/usr/bin/blender",
      "/usr/local/bin/blender",
      "/opt/homebrew/bin/blender",
    ];

class BlenderConnector extends BaseConnector {
  constructor() {
    super("blender", {
      name: "Blender",
      category: "design",
      authType: "none",
      description:
        "Control Blender from the command line: render frames, export to OBJ/FBX/GLTF, run Python scripts and get scene info. Blender must be installed.",
      requiredFields: [
        {
          key: "blenderPath",
          label: "Blender Executable Path (optional)",
          type: "text",
          placeholder: _isWin
            ? "C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe"
            : "/Applications/Blender.app/Contents/MacOS/Blender",
          help: "Leave blank to auto-detect. Specify full path if Blender is installed in a custom location.",
        },
      ],
      tools: [
        {
          name: "get_version",
          description: "Get the installed Blender version.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "render_frame",
          description: "Render a single frame from a .blend file.",
          parameters: {
            type: "object",
            properties: {
              blendFile: {
                type: "string",
                description: "Absolute path to .blend file",
              },
              outputPath: {
                type: "string",
                description: "Output path prefix (no extension)",
              },
              frame: { type: "number", default: 1 },
              format: {
                type: "string",
                enum: ["PNG", "JPEG", "OPEN_EXR", "TIFF"],
                default: "PNG",
              },
            },
            required: ["blendFile", "outputPath"],
          },
        },
        {
          name: "render_animation",
          description: "Render a range of frames as an animation.",
          parameters: {
            type: "object",
            properties: {
              blendFile: { type: "string" },
              outputPath: { type: "string" },
              startFrame: { type: "number", default: 1 },
              endFrame: { type: "number" },
              format: { type: "string", default: "PNG" },
            },
            required: ["blendFile", "outputPath", "endFrame"],
          },
        },
        {
          name: "export_scene",
          description: "Export scene from .blend to OBJ, FBX, GLTF, STL or PLY.",
          parameters: {
            type: "object",
            properties: {
              blendFile: { type: "string" },
              outputPath: {
                type: "string",
                description: "Output path including filename and extension",
              },
              format: {
                type: "string",
                enum: ["obj", "fbx", "gltf", "glb", "stl", "ply"],
                default: "gltf",
              },
            },
            required: ["blendFile", "outputPath", "format"],
          },
        },
        {
          name: "get_scene_info",
          description: "Get info about objects, materials and render settings.",
          parameters: {
            type: "object",
            properties: { blendFile: { type: "string" } },
            required: ["blendFile"],
          },
        },
        {
          name: "run_script",
          description: "Run a Python script string in Blender headless mode.",
          parameters: {
            type: "object",
            properties: {
              blendFile: {
                type: "string",
                description: "Optional: .blend file to open first",
              },
              script: {
                type: "string",
                description: "Python script to execute in Blender",
              },
            },
            required: ["script"],
          },
        },
      ],
    });
    this._blenderBin = null;
  }

  async _findBlender() {
    if (this._blenderBin) return this._blenderBin;
    const custom = this.credentials?.blenderPath;
    const paths = custom ? [custom, ...BLENDER_PATHS] : BLENDER_PATHS;
    for (const p of paths) {
      try {
        await new Promise((res, rej) =>
          execFile(p, ["--version"], { windowsHide: true, timeout: 5000 }, (e, s) => (e ? rej(e) : res(s))),
        );
        this._blenderBin = p;
        return p;
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    return null;
  }

  _run(argv, timeout = 120000) {
    return new Promise((resolve, reject) => {
      const bin = this._blenderBin;
      if (!Array.isArray(argv)) {
        return reject(new Error("_run expects an argv array (shell-free execution)"));
      }
      const args = argv.map((a) => String(a));
      execFile(bin, args, { windowsHide: true, timeout }, (err, stdout, stderr) => {
        if (err && !stdout) return reject(new Error(stderr || err.message));
        resolve(stdout);
      });
    });
  }

  // Single owner of the write->run->unlink temp-script pattern (was duplicated x3:
  // export_scene / get_scene_info / run_script). tmp path = os.tmpdir()+Date.now()
  // only, never derived from tool args, so cleanup stays best-effort bounded.
  async _runTempScript(prefix, pyCode, argvTail, timeout) {
    const tmpScript = path.join(os.tmpdir(), `yoy_${prefix}_${Date.now()}.py`);
    boundary.write(tmpScript, pyCode);
    try {
      return await this._run([...argvTail, "--python", tmpScript], timeout);
    } finally {
      try {
        boundary.remove(tmpScript);
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const bin = await this._findBlender();
      if (!bin)
        return {
          success: false,
          message: "Blender not found. Install from blender.org or set the path manually.",
        };
      const out = await this._run(["--version"]);
      const versionMatch = out.match(/Blender\s+([0-9.]+)/);
      const version = versionMatch?.[1] || "unknown";
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return { success: true, message: `Blender ${version} found at ${bin}` };
    } catch (e) {
      return { success: false, message: `Blender: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected)
      return {
        error: "Blender is not connected. Ensure Blender is installed.",
      };
    const bin = await this._findBlender();
    if (!bin) return { error: "Blender binary not found." };
    try {
      switch (toolName) {
        case "get_version": {
          const out = await this._run(["--version"]);
          const m = out.match(/Blender\s+([0-9.]+)/);
          return { success: true, version: m?.[1], raw: out.split("\n")[0] };
        }
        case "render_frame": {
          const { blendFile, outputPath, frame = 1, format = "PNG" } = args;
          const cmd = [
            "--background",
            blendFile,
            "--render-output",
            outputPath,
            "--render-format",
            String(format),
            "--render-frame",
            String(frame),
          ];
          const out = await this._run(cmd, 300000);
          return {
            success: true,
            message: `Frame ${frame} rendered to ${outputPath}`,
            output: out.slice(-200),
          };
        }
        case "render_animation": {
          const { blendFile, outputPath, startFrame = 1, endFrame, format = "PNG" } = args;
          const cmd = [
            "--background",
            blendFile,
            "--render-output",
            outputPath,
            "--render-format",
            String(format),
            "--render-anim",
            "--frame-start",
            String(startFrame),
            "--frame-end",
            String(endFrame),
          ];
          const out = await this._run(cmd, 600000);
          return {
            success: true,
            message: `Animation frames ${startFrame}-${endFrame} rendered to ${outputPath}`,
            output: out.slice(-200),
          };
        }
        case "export_scene": {
          const { blendFile, outputPath, format } = args;
          const exportScripts = {
            obj: `import bpy; bpy.ops.export_scene.obj(filepath="${outputPath}")`,
            fbx: `import bpy; bpy.ops.export_scene.fbx(filepath="${outputPath}")`,
            gltf: `import bpy; bpy.ops.export_scene.gltf(filepath="${outputPath}")`,
            glb: `import bpy; bpy.ops.export_scene.gltf(filepath="${outputPath}", export_format='GLB')`,
            stl: `import bpy; bpy.ops.export_mesh.stl(filepath="${outputPath}")`,
            ply: `import bpy; bpy.ops.export_mesh.ply(filepath="${outputPath}")`,
          };
          const script = exportScripts[format] || exportScripts.gltf;
          await this._runTempScript("blend_export", script, ["--background", blendFile], 120000);
          return {
            success: true,
            message: `Exported ${format.toUpperCase()} to ${outputPath}`,
            path: outputPath,
          };
        }
        case "get_scene_info": {
          const pyCode = [
            "import bpy, json",
            'objects = [{"name": o.name, "type": o.type, "location": list(o.location)} for o in bpy.data.objects]',
            "materials = [m.name for m in bpy.data.materials]",
            "scene = bpy.context.scene",
            'info = {"objects": objects[:50], "materials": materials[:30], "frameStart": scene.frame_start, "frameEnd": scene.frame_end, "fps": scene.render.fps, "resolution": [scene.render.resolution_x, scene.render.resolution_y]}',
            'print("YOYINFO:" + json.dumps(info))',
          ].join("\n");
          const out = await this._runTempScript("blend_info", pyCode, ["--background", args.blendFile], 60000);
          const match = out.match(/YOYINFO:(.+)/);
          if (match) {
            const info = JSON.parse(match[1]);
            return { success: true, ...info };
          }
          return { success: true, raw: out.slice(-500) };
        }
        case "run_script": {
          const tail = args.blendFile ? ["--background", args.blendFile] : ["--background", "--factory-startup"];
          const out = await this._runTempScript("blend_script", args.script, tail, 120000);
          return { success: true, output: out.slice(-1000) };
        }
        default:
          return { error: `Unknown Blender tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Blender error: ${e.message}` };
    }
  }
}

module.exports = BlenderConnector;
