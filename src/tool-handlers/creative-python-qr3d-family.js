// creative-python-qr3d-family.js — QR decode / qrcode / 3D model family
// Extracted verbatim from creative-python-tools.js (AME C515).
// Same-directory extraction — all relative requires resolve identically.
// Applied from within applyCreativePythonTools (caller surface unchanged).
// Methods: _readQRCode / _createQrcode / _create3DModel
// _safeStem moved here with its sole remaining consumers (AME C515).
// [debt 2026-11-20] longfn ::17 — applyCreativePythonQr3dFamily 219-line body ->
// thin registration + 4 single-owner helpers (_resolveArtifactPath once for the
// duplicated ~/expand+ext+mkdirp dance, _runPythonArtifact once for the duplicated
// run->parse->verify->notify->payload pipeline, plus verbatim script builders).
// Behaviour identical: same strings, same lazy requires, same try/catch scopes.

let _safeStem;
try {
  ({ safeStem: _safeStem } = require("../runtime/filename-safe"));
} catch (e) {
  _safeStem = (n, f) => String(n || f || "file");
}

const boundaryFs = require("../runtime/util/boundary-fs");
const { mimeFor } = require("../media/mime-types"); // single owner: ext -> MIME (inline 3D mimeMap deleted) // [debt 2026-11-17] single owner: 4 fs-boundary warnings -> 0 here (same class as config-io.js / file-ops-write.js)

// Single owner: output_path resolution (~/ expansion + forced ext), shared by
// qrcode (.png forced) and 3d model (no suffix surgery). Returns the join with
// outDir/fallbackName when output_path is absent.
function _resolveArtifactPath(output_path, outDir, fallbackName, forceExt) {
  const p = require("path");
  const os = require("os");
  if (!output_path) return p.join(outDir, fallbackName);
  const r = p.resolve(output_path.replace(/^~(?=$|[/\\])/, os.homedir()));
  return forceExt && !r.toLowerCase().endsWith(forceExt) ? r + forceExt : r;
}

// Single owner: run script -> require OK: line -> verify on disk -> notify ->
// success payload. failLabel/missingLabel/catchPrefix/savedLabel keep each
// tool's exact user-facing strings byte-identical to the pre-split methods.
async function _runPythonArtifact(exec, opts) {
  const p = require("path");
  const { script, timeout, moduleTag, failLabel, missingLabel, catchPrefix, savedLabel, attachmentType, mimeType } =
    opts;
  try {
    // [P3-169] run on the interpreter that can import the required module
    const res = await exec._runPythonFile(script, timeout, moduleTag);
    if (!res.ok) {
      const errMsg = (res.error || res.output || "").trim();
      return {
        success: false,
        error: `${failLabel}: ${errMsg || "Unknown error"}`,
      };
    }
    const output = (res.output || "").trim();
    if (!output.startsWith("OK:")) return { success: false, error: `${failLabel}: ${output}` };
    const filePath = output.replace("OK:", "").trim();
    if (!boundaryFs.exists(filePath))
      return {
        success: false,
        error: `${missingLabel}: ${filePath}`,
      };
    await exec._notifyFileSaved(filePath, p.basename(filePath));
    return {
      success: true,
      path: filePath,
      verified: true,
      outcome: "saved",
      message: `${savedLabel}${p.basename(filePath)}`,
      attachments: [
        {
          type: attachmentType,
          path: filePath,
          name: p.basename(filePath),
          mimeType,
        },
      ],
    };
  } catch (e) {
    return { success: false, error: catchPrefix + e.message };
  }
}

// Verbatim script builders (moved, not rewritten) — qrcode / PIL.
function _qrcodeScript({ qrData, fill_color, back_color, size, outFile }) {
  return `
import qrcode
from PIL import Image

qr = qrcode.QRCode(version=1, error_correction=qrcode.constants.ERROR_CORRECT_H, box_size=10, border=4)
qr.add_data(${JSON.stringify(qrData)})
qr.make(fit=True)
img = qr.make_image(fill_color=${JSON.stringify(fill_color)}, back_color=${JSON.stringify(back_color)})
img = img.resize((${size}, ${size}), Image.Resampling.LANCZOS)
img.save(${JSON.stringify(outFile)})
print("OK:" + ${JSON.stringify(outFile)})
`;
}

// Verbatim script section — trimesh primitive parsers + selection.
function _model3dPrimitiveSection({ description, format, outFile }) {
  return `
import sys, json, re
import trimesh
import numpy as np

desc = ${JSON.stringify(description)}.lower().strip()
fmt = ${JSON.stringify(format)}
out_file = ${JSON.stringify(outFile)}

def parse_box(text):
    # "box 2x1x3" or "box 2x1x3 red" or "rectangular box 2 by 1 by 3"
    m = re.search(r'(\\d+\\.?\\d*)\\s*[x\\s]+(\\d+\\.?\\d*)\\s*[x\\s]+(\\d+\\.?\\d*)', text)
    if m:
        return trimesh.creation.box(extents=[float(m.group(1)), float(m.group(2)), float(m.group(3))])
    return trimesh.creation.box(extents=[1, 1, 1])

def parse_sphere(text):
    m = re.search(r'radius\\s*(\\d+\\.?\\d*)', text)
    r = float(m.group(1)) if m else 1.0
    return trimesh.creation.icosphere(subdivisions=3, radius=r)

def parse_cylinder(text):
    hm = re.search(r'(?:h|height)\\s*[=\\s]*(\\d+\\.?\\d*)', text)
    rm = re.search(r'(?:r|radius)\\s*[=\\s]*(\\d+\\.?\\d*)', text)
    h = float(hm.group(1)) if hm else 2.0
    r = float(rm.group(1)) if rm else 0.5
    return trimesh.creation.cylinder(radius=r, height=h)

def parse_cone(text):
    rm = re.search(r'(?:r|radius)\\s*[=\\s]*(\\d+\\.?\\d*)', text)
    hm = re.search(r'(?:h|height)\\s*[=\\s]*(\\d+\\.?\\d*)', text)
    r = float(rm.group(1)) if rm else 0.5
    h = float(hm.group(1)) if hm else 2.0
    return trimesh.creation.cone(radius=r, height=h)

def parse_torus(text):
    rm = re.search(r'(?:r|major|outer)\\s*[=\\s]*(\\d+\\.?\\d*)', text)
    tm = re.search(r'(?:t|minor|tube|inner)\\s*[=\\s]*(\\d+\\.?\\d*)', text)
    r = float(rm.group(1)) if rm else 1.0
    t = float(tm.group(1)) if tm else 0.3
    return trimesh.creation.torus(radius=r, tube_radius=t)

# Parse primitives
mesh = None
if "box" in desc or "cube" in desc or "rectangular" in desc:
    mesh = parse_box(desc)
elif "sphere" in desc or "ball" in desc:
    mesh = parse_sphere(desc)
elif "cylinder" in desc:
    mesh = parse_cylinder(desc)
elif "cone" in desc:
    mesh = parse_cone(desc)
elif "torus" in desc or "donut" in desc or "ring" in desc:
    mesh = parse_torus(desc)
else:
    # Default to a box
    mesh = parse_box(desc)

`;
}

// Verbatim script section — stack assembly + format export.
function _model3dExportSection({ description, format, outFile }) {
  return `# Handle "assembly" or "stacked"
if "stack" in desc or "assembly" in desc or "tower" in desc:
    count_m = re.search(r'(\\d+)', desc)
    count = int(count_m.group(1)) if count_m else 3
    meshes = []
    for i in range(count):
        m = mesh.copy()
        m.apply_translation([0, 0, mesh.extents[2] * i])
        meshes.append(m)
    mesh = trimesh.util.concatenate(meshes)

# Export
if fmt == "glb":
    scene = trimesh.Scene(geometry={"model": mesh})
    data = scene.export(file_type="glb")
    with open(out_file, "wb") as f:
        f.write(data)
elif fmt == "gltf":
    scene = trimesh.Scene(geometry={"model": mesh})
    data = scene.export(file_type="gltf")
    with open(out_file, "wb") as f:
        f.write(data)
elif fmt == "stl":
    mesh.export(out_file, file_type="stl")
elif fmt == "obj":
    mesh.export(out_file, file_type="obj")
else:
    print("ERROR: Unknown format: " + fmt)
    sys.exit(1)

print("OK:" + out_file)
`;
}

// Single owner: 3D script = primitive section + export section (joined at a
// line boundary; equivalence harness pins the concatenated text byte-identical).
function _model3dScript({ description, format, outFile }) {
  return (
    _model3dPrimitiveSection({ description, format, outFile }) + _model3dExportSection({ description, format, outFile })
  );
}

function applyCreativePythonQr3dFamily(ToolExecutor, deps = {}) {
  // ── create_qrcode (Python qrcode library) ───────────────────────
  ToolExecutor.prototype._readQRCode = async function (args) {
    const { readQRCode } = require("../security/qr-decoder");
    return await readQRCode(args || {});
  };

  ToolExecutor.prototype._createQrcode = async function (args) {
    const { data: qrData, title, size = 512, fill_color = "#0D47A1", back_color = "white", output_path } = args || {};
    if (!qrData) return { success: false, error: "data is required." };

    const p = require("path");
    const outFile = _resolveArtifactPath(
      output_path,
      this._downloadsDir(),
      `${_safeStem(title, "qrcode")}.png`,
      ".png",
    );
    if (output_path) boundaryFs.mkdirp(p.dirname(outFile));

    return await _runPythonArtifact(this, {
      script: _qrcodeScript({ qrData, fill_color, back_color, size, outFile }),
      timeout: 15000,
      moduleTag: "qrcode",
      failLabel: "QR code creation failed",
      missingLabel: "QR code file not created at",
      catchPrefix: "create_qrcode error: ",
      savedLabel: "📱 QR code saved → ",
      attachmentType: "image",
      mimeType: "image/png",
    });
  };

  // ── create_3d_model — Bob (MIT, vendored) when a Bob-Pipe script is given,
  //    legacy trimesh keyword path otherwise. ──────────────────────────────
  ToolExecutor.prototype._create3DModel = async function (args) {
    const { description, format = "glb", output_path, script, render_cover, spec } = args || {};

    // bob spec [topic] — hand the agent the Bob-Pipe language so it can write a script.
    if (spec) {
      const bob = require("../runtime/bob-3d");
      return await bob.bobSpec(typeof spec === "string" ? spec : undefined);
    }

    // Bob path: script → model + (by default) a path-traced cover PNG.
    if (script) {
      const bob = require("../runtime/bob-3d");
      if (!bob.bobAvailable()) {
        return { success: false, error: "Bob binary not vendored for this platform (resources/bob/<platform>)." };
      }
      const p = require("path");
      const safeName = _safeStem(description || "model", "model").slice(0, 40) || "model";
      const outFile = _resolveArtifactPath(output_path, this._downloadsDir(), `${safeName}.${format}`, null);
      if (output_path) boundaryFs.mkdirp(p.dirname(outFile));
      const cover = render_cover === false ? null : outFile.replace(/\.[^.]+$/, "") + ".png";
      const res = await bob.bobEval({ script, outFile, renderPng: cover || undefined });
      if (!res.success) return { success: false, error: `Bob: ${res.error}` };
      if (!boundaryFs.exists(outFile)) return { success: false, error: `3D model file not created at: ${outFile}` };
      await this._notifyFileSaved(outFile, p.basename(outFile));
      const attachments = [{ type: "file", path: outFile, name: p.basename(outFile), mimeType: mimeFor(format) }];
      if (cover && boundaryFs.exists(cover)) {
        await this._notifyFileSaved(cover, p.basename(cover));
        attachments.push({ type: "image", path: cover, name: p.basename(cover), mimeType: "image/png" });
      }
      return {
        success: true,
        path: outFile,
        verified: true,
        outcome: "saved",
        message: `🧊 3D model saved → ${p.basename(outFile)}${cover ? ` · cover ${p.basename(cover)}` : ""}`,
        attachments,
        bob: { output: res.output },
      };
    }

    if (!description) return { success: false, error: "description is required." };

    const p = require("path");
    const safeName = _safeStem(description, "model").slice(0, 40);
    const outFile = _resolveArtifactPath(output_path, this._downloadsDir(), `${safeName}.${format}`, null);
    if (output_path) boundaryFs.mkdirp(p.dirname(outFile));

    return await _runPythonArtifact(this, {
      script: _model3dScript({ description, format, outFile }),
      timeout: 30000,
      moduleTag: "trimesh",
      failLabel: "3D model creation failed",
      missingLabel: "3D model file not created at",
      catchPrefix: "create_3d_model error: ",
      savedLabel: "🧊 3D model saved → ",
      attachmentType: "file",
      mimeType: mimeFor(format),
    });
  };
}

module.exports = { applyCreativePythonQr3dFamily };
