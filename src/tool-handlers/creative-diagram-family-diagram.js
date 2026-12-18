/**
 * creative-diagram-family - diagram (Mermaid) creation seam (AME u258 seam-1)
 * Byte-verbatim lift of _createDiagram from creative-diagram-family.js @ 7f8943856
 * Deps: logger bootstrap (verbatim copy) + sibling prototype methods resolved via
 * this._styleMermaidTheme / this._downloadsDir / this._notifyFileSaved / this._appCtrl
 * (call-time prototype resolution - wiring order independent).
 */
let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  logger = console;
  console.warn("[tool-handlers:creative-diagram-family] logger unavailable, falling back to console", e);
}

function applyCreativeDiagramDiagramFamily(ToolExecutor) {
  ToolExecutor.prototype._createDiagram = async function (args) {
    const { syntax, definition, code, content, diagram, output_path, suppress_notify = false } = args || {};
    let mermaidSrc = syntax || definition || code || content || diagram;
    mermaidSrc = this._styleMermaidTheme(mermaidSrc);
    if (!mermaidSrc)
      return {
        success: false,
        error: 'Mermaid syntax is required (pass as "syntax" or "definition").',
      };
    const os = require("os");
    const p = require("path");
    const boundary = require("../runtime/util/boundary-fs");
    const ca = this._appCtrl();
    try {
      // Find mmdc binary
      const scan = await ca.scan({});
      const mmd = scan.mermaid;
      logger.info("[create_diagram] scan result:", JSON.stringify({ available: mmd?.available, path: mmd?.path }));
      if (!mmd?.available) {
        // Fallback: check if mmdc exists at known paths directly
        const _directPaths = [
          "/opt/homebrew/bin/mmdc",
          "/usr/local/bin/mmdc",
          process.env.APPDATA ? require("path").join(process.env.APPDATA, "npm", "mmdc.cmd") : null,
          require("path").join(require("os").homedir(), "AppData", "Roaming", "npm", "mmdc.cmd"),
        ].filter(Boolean);
        const _directPath = _directPaths.find((p) => boundary.exists(p));
        if (_directPath) {
          logger.info("[create_diagram] Found mmdc via direct fallback:", _directPath);
          const _r2 = await ca.writeTempAndRun(
            mermaidSrc,
            "mmd",
            _directPath,
            "-i {IN} -o {OUT} -w 1400 --scale 1.5 --backgroundColor white",
            30000,
          );
          if (!_r2.ok) return { success: false, error: _r2.error || _r2.stderr };
          const _out2 = output_path
            ? (() => {
                const r = p.resolve(output_path.replace(/^~(?=$|[/\\])/, os.homedir()));
                return r.toLowerCase().endsWith(".png") ? r : r + ".png";
              })()
            : p.join(this._downloadsDir(), "diagram_" + Date.now() + ".png");
          if (_r2.outputPath && _r2.outputPath !== _out2) {
            const _d1 = require("../runtime/diagram-delivery").deliverDiagramFile(_r2.outputPath, _out2);
            if (!_d1.ok) return { success: false, error: _d1.error };
          }
          await this._notifyFileSaved(_out2, require("path").basename(_out2));
          return { success: true, path: _out2, message: "Diagram created and sent to chat." };
        }
        return {
          success: false,
          error: "Mermaid CLI (mmdc) not found. Install with: npm install -g @mermaid-js/mermaid-cli",
        };
      }
      const outFile =
        output_path ||
        (() => {
          const _r = output_path
            ? p.resolve(output_path.replace(/^~(?=$|[/\\])$/, os.homedir()))
            : p.join(this._downloadsDir(), `diagram_${Date.now()}.png`);
          return _r.toLowerCase().endsWith(".png") ? _r : _r + ".png";
        })();
      const result = await ca.writeTempAndRun(
        mermaidSrc,
        "mmd",
        mmd.path,
        `-i {IN} -o {OUT} -w 1400 --scale 1.5 --backgroundColor white`,
        30000,
      );
      if (!result.ok) return { success: false, error: result.error || result.stderr };
      // If mmdc wrote to a temp file, copy to outFile
      if (result.outputPath && result.outputPath !== outFile) {
        const _d2 = require("../runtime/diagram-delivery").deliverDiagramFile(result.outputPath, outFile);
        if (!_d2.ok) return { success: false, error: _d2.error };
      }
      // Push file to chatroom via onFileSaved (phone + desktop) — out-of-band, NOT in tool result
      // IMPORTANT: do NOT include base64/imageUrl in the return value — GPT-5.4 sees it as context
      // and wastes thousands of tokens. Delivery is handled separately via onFileSaved callback.
      if (!suppress_notify) {
        await this._notifyFileSaved(outFile, require("path").basename(outFile));
      }
      return {
        success: true,
        path: outFile,
        message: `📊 Diagram created and sent to chat.`,
        attachments: [
          {
            type: "image",
            path: outFile,
            name: require("path").basename(outFile),
            mimeType: "image/png",
          },
        ],
      };
    } catch (e) {
      return { success: false, error: "create_diagram error: " + e.message };
    }
  };
}

module.exports = { applyCreativeDiagramDiagramFamily };
