/**
 * MEDIA family — create_svg (_createSVG split from creative-media-family.js C545)
 * Byte-verbatim extracted from creative-media-family.js - AME Cycle 545
 * Method: _createSVG
 * SVG helpers (_svgHasText/_svgPngHasGlyphs/_svgToPngViaQlmanage) live on the
 * prototype via creative-diagram-family.js (C116), so wiring order is irrelevant.
 * Module deps: python-encoding (withUtf8Cookie) lazy+warn; everything else
 * required inline (os/path/fs/child_process/python-resolver) or via this.*.
 */
let withUtf8Cookie; try { ({ withUtf8Cookie } = require("../runtime/python-encoding")); } catch (e) { withUtf8Cookie = (s) => s; console.warn("[tool-handlers:creative-media-svg-family] python-encoding unavailable, passthrough", e); }

function applyMediaSVGFamily(ToolExecutor) {
  // Single owner for the Pillow (attempt 3) SVG->PNG render; all fs touches on the diagram-fs boundary (fs-owner sweep 2026-11-16).
  function _renderPngViaPillow(svgSafe, pngSafe, pngPath) {
    const dfs = require("./diagram-fs"); // audited fs boundary — same owner as diagram family
    const { execSync } = require("child_process");
    const pillowScript = `
from PIL import Image, ImageDraw
import xml.etree.ElementTree as ET
svg_text = open('${svgSafe}', 'r').read()
root = ET.fromstring(svg_text)
w = int(root.get('width', '400'))
h = int(root.get('height', '300'))
img = Image.new('RGB', (w, h), '#F9FAFB')
d = ImageDraw.Draw(img)
for el in root.iter():
    tag = el.tag.replace('{http://www.w3.org/2000/svg}', '')
    if tag == 'rect':
        x, y = int(el.get('x', '0')), int(el.get('y', '0'))
        rw, rh = int(el.get('width', '0')), int(el.get('height', '0'))
        fill = el.get('fill', '#3B82F6')
        if fill == 'none': continue
        d.rectangle([x, y, x+rw, y+rh], fill=fill, outline='#374151', width=1)
    elif tag == 'circle':
        cx, cy = int(el.get('cx', '0')), int(el.get('cy', '0'))
        r = int(el.get('r', '0'))
        fill = el.get('fill', '#3B82F6')
        if fill == 'none': continue
        d.ellipse([cx-r, cy-r, cx+r, cy+r], fill=fill, outline='#374151', width=1)
    elif tag == 'polygon':
        pts_str = el.get('points', '')
        pts = [(int(p.split(',')[0]), int(p.split(',')[1])) for p in pts_str.split() if ',' in p]
        fill = el.get('fill', '#3B82F6')
        if fill == 'none' or len(pts) < 3: continue
        d.polygon(pts, fill=fill, outline='#374151')
    elif tag == 'text':
        from PIL import ImageFont
        x, y = int(el.get('x', '0')), int(el.get('y', '0'))
        txt = el.text or ''
        fill = el.get('fill', '#000000')
        font = None
        for _fp in ['/System/Library/Fonts/Hiragino Sans GB.ttc','/System/Library/Fonts/STHeiti Light.ttc','C:/Windows/Fonts/msyh.ttc','/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf']:
            try:
                font = ImageFont.truetype(_fp, 16)
                break
            except Exception:
                pass
        if font is None: font = ImageFont.load_default()
        d.text((x, y - 12), txt, fill=fill, font=font)
img.save('${pngSafe}')
print('OK')
  `;
  const tmpPy = dfs.tempScriptPath("svg_render"); // single owner, same svg_render_<ts>.py name shape
  dfs.writeText(tmpPy, withUtf8Cookie(pillowScript));
  let _svgPyBin; try { _svgPyBin = require("../runtime/python-resolver").findPython().bin; } catch (_) { _svgPyBin = process.platform === "win32" ? "python" : "python3"; /* optional — python-resolver unavailable; expected fallback to platform default python, safe to ignore */ } // Fix 25Sep2026: python3 missing on Windows
  const pyOut = execSync(`"${_svgPyBin}" "${tmpPy}"`, { windowsHide: true,
    timeout: 15000,
    encoding: "utf8",
  }).trim();
  dfs.removeQuiet(tmpPy);
  return pyOut === "OK" && dfs.exists(pngPath);
  
  }
ToolExecutor.prototype._createSVG = async function(args) {
    const { description, output_path, export_png = false } = args || {};
    const dfs = require("./diagram-fs"); // audited fs boundary — single owner for this family's fs calls
    if (!description)
      return { success: false, error: "description is required." };
    const p = require("path");
    const ca = this._appCtrl();
    let outFile = output_path || p.join(this._downloadsDir(), `graphic_${Date.now()}.svg`);
    // Ensure .svg extension
    if (!outFile.toLowerCase().endsWith(".svg")) outFile = outFile + ".svg";
    try {
      // Generate SVG via Python (no Inkscape needed for basic shapes)
      // Use a simple heuristic parser to build SVG from description
      const script = `
import re, sys

desc = ${JSON.stringify(description)}

# Build a basic SVG from the description
width, height = 400, 300
shapes = []
text_elements = []

desc_lower = desc.lower()

# Detect colour
colours = {'red':'#EF4444','blue':'#3B82F6','green':'#22C55E','yellow':'#EAB308',
           'purple':'#A855F7','orange':'#F97316','pink':'#EC4899','white':'#FFFFFF',
           'black':'#000000','gray':'#6B7280','grey':'#6B7280','teal':'#14B8A6'}
fill = '#3B82F6'
for name, hex_ in colours.items():
    if name in desc_lower:
        fill = hex_
        break

# Detect shapes
if 'circle' in desc_lower or 'round' in desc_lower:
    shapes.append(f'<circle cx="200" cy="150" r="120" fill="{fill}" />')
elif 'square' in desc_lower or 'rectangle' in desc_lower:
    shapes.append(f'<rect x="50" y="75" width="300" height="150" rx="12" fill="{fill}" />')
elif 'triangle' in desc_lower:
    shapes.append(f'<polygon points="200,30 370,270 30,270" fill="{fill}" />')
elif 'diamond' in desc_lower:
    shapes.append(f'<polygon points="200,20 380,150 200,280 20,150" fill="{fill}" />')
else:
    # Default: rounded rectangle
    shapes.append(f'<rect x="50" y="75" width="300" height="150" rx="20" fill="{fill}" />')

# Detect text content (anything in quotes or after 'text' or 'says' or 'label')
import re as re2
text_match = re2.search(r'["\\'](.*?)["\\'"]|text[: ]+(\\w[^,.]+)|label[: ]+(\\w[^,.]+)', desc, re2.I)
if text_match:
    txt = (text_match.group(1) or text_match.group(2) or text_match.group(3) or '').strip()
    if txt:
        # Detect text colour (contrast)
        txt_col = '#FFFFFF' if fill not in ('#FFFFFF','#EAB308','#F97316') else '#1F2937'
        text_elements.append(f'<text x="200" y="158" text-anchor="middle" font-family="PingFang SC,Hiragino Sans GB,Microsoft YaHei,Arial,sans-serif" font-size="28" font-weight="bold" fill="{txt_col}">{txt}</text>')

svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">
  <rect width="100%" height="100%" fill="#F9FAFB"/>
  {''.join(shapes)}
  {''.join(text_elements)}
</svg>"""

with open(${JSON.stringify(outFile)}, 'w') as f:
    f.write(svg)
print('ok:' + ${JSON.stringify(outFile)})
`;
      const res = await ca.executePython(script);
      if (!res.ok || !res.output.startsWith("ok:"))
        return {
          success: false,
          error: res.output.replace("err:", "") || res.error,
        };

      // Auto-export PNG for chatroom preview — always attempt, best quality first
      const pngPath = outFile.replace(/\.svg$/i, ".png");
      let pngOk = false;
      // [debt] single owner: both python attempts embed these same escaped literals
      const svgSafe = outFile.replace(/\\/g, "/").replace(/'/g, "\\'");
      const pngSafe = pngPath.replace(/\\/g, "/").replace(/'/g, "\\'");
      const { execSync } = require("child_process");

      // Attempt 1: Inkscape (best quality, may not be installed)
      try {
        const scan = await ca.scan({});
        const ink = scan.inkscape;
        if (ink?.available) {
          await ca.executeHarness(
            ink.path,
            `--export-type=png --export-filename="${pngPath}" "${outFile}"`,
            30000,
          );
          if (dfs.exists(pngPath)) pngOk = true;
        }
      } catch (_) {
        /* optional — Inkscape unavailable; expected fallback chain below, safe to ignore */
      }

      // Attempt 2: cairosvg (Python, high quality SVG→PNG, usually available)
      if (!pngOk) {
        try {
          const pyCmd = `${this._pythonBin("cairosvg")} -c "import cairosvg; cairosvg.svg2png(url='${svgSafe}', write_to='${pngSafe}', output_width=800)"`;
          execSync(pyCmd, { windowsHide: true, timeout: 15000, encoding: "utf8" });
          if (dfs.exists(pngPath)) pngOk = true;
        } catch (_) {
          /* optional — cairosvg unavailable; expected fallback to Pillow below, safe to ignore */
        }
      }

      // Attempt 3: Pillow (basic raster, always available)
      if (!pngOk) {
        try {
          pngOk = _renderPngViaPillow(svgSafe, pngSafe, pngPath);
        } catch (pillowErr) {
          console.warn("[svg] Pillow render failed:", pillowErr.message);
        }
      }

      // ===== QUALITY GATE (fix 2026-09-18): never deliver a text-less PNG =====
      const _expectsTextA = this._svgHasText(outFile);
      let _pngUsableA = pngOk && pngPath && dfs.exists(pngPath);
      if (_pngUsableA && _expectsTextA && !this._svgPngHasGlyphs(pngPath)) {
        console.warn("[svg] quality gate: PNG rendered without text — re-rendering via qlmanage");
        try { dfs.removeQuiet(pngPath); } catch (_) { /* cleanup — text-less PNG removal is best-effort, safe to ignore */ }
        _pngUsableA = this._svgToPngViaQlmanage(outFile, pngPath);
        pngOk = _pngUsableA;
        if (pngOk) pngOk = this._svgPngHasGlyphs(pngPath);
      }
      if (!_pngUsableA && _expectsTextA && dfs.exists(outFile)) {
        await this._notifyFileSaved(outFile, p.basename(outFile));
        return {
          success: true,
          path: outFile,
          pngPath: null,
          message:
            "Diagram delivered as SVG (PNG renderer produced a text-less image — blocked by quality gate). The SVG keeps all labels and is fully usable.",
          attachments: [
            {
              type: "file",
              path: outFile,
              mimeType: "image/svg+xml",
              label: p.basename(outFile),
            },
          ],
        };
      }
      // Build result with attachments for rich media preview
      const result = {
        success: true,
        path: outFile,
        pngPath: pngOk ? pngPath : null,
        message: `🎨 SVG created: ${outFile}${pngOk ? `\\nPNG preview: ${pngPath}` : ""}`,
      };

      // Always push the SVG file first
      await this._notifyFileSaved(outFile, p.basename(outFile));
      // If PNG was also generated, push PNG for preview
      if (pngOk && pngPath) {
        result.attachments = [
          {
            type: "image",
            path: pngPath,
            mimeType: "image/png",
            label: p.basename(pngPath),
          },
          {
            type: "file",
            path: outFile,
            mimeType: "image/svg+xml",
            label: p.basename(outFile),
          },
        ];
        await this._notifyFileSaved(pngPath, p.basename(pngPath));
      } else {
        result.attachments = [
          {
            type: "file",
            path: outFile,
            mimeType: "image/svg+xml",
            label: p.basename(outFile),
          },
        ];
      }

      return result;
    } catch (e) {
      return { success: false, error: "create_svg error: " + e.message };
    }
  }
}

module.exports = { applyMediaSVGFamily };
