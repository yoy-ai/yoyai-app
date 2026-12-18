/**
 * diagram-delivery.js — [P3-19 2026-10-27 fleet audit]
 *
 * Fleet record: `create_diagram → ENOENT: no such file or directory, copyfile
 * '/var/folders/…/T/…'`. writeTempAndRun had reported ok and then handed back an
 * outputPath that no longer existed; the raw copyFileSync error named mmdc's
 * TEMP file — not anything the model passed — so the tool simply read as broken.
 *
 * The other real mode is the mirror image: the DEST directory never existed
 * (the model asked for …/diagrams/x.png before anyone made …/diagrams).
 *
 * Lives in its own module because creative-diagram-family.js is pinned by
 * r116 G1 (byte-verbatim lineage) and G6 (band ceiling 30,000B; it sits at
 * 29,703B) — the call sites change, the logic does not live there.
 */
const fs = require("fs");
const path = require("path");

/**
 * @param {string} srcPath mmdc's temp output
 * @param {string} destPath where the user asked for it
 * @returns {{ok:boolean, error?:string}}
 */
function deliverDiagramFile(srcPath, destPath) {
  const src = String(srcPath || "");
  const dest = String(destPath || "");
  if (!fs.existsSync(src)) {
    return {
      ok: false,
      error:
        `create_diagram: Mermaid CLI reported success but wrote no file at ${src}. ` +
        "This is a rendering failure, not a path failure — the diagram source was probably " +
        "rejected (run mmdc by hand on the same source to see the parser error) or is too large. " +
        "Do not just retry the same call unchanged.",
    };
  }
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
  } catch (e) {
    return {
      ok: false,
      error: `create_diagram: cannot create output directory ${path.dirname(dest)}: ${e.message}`,
    };
  }
  try {
    fs.copyFileSync(src, dest);
  } catch (e) {
    return { ok: false, error: `create_diagram: could not write ${dest}: ${e.message}` };
  }
  try {
    fs.unlinkSync(src);
  } catch (_) {
    /* best-effort: leaving mmdc's temp file behind is harmless */
  }
  return { ok: true };
}

module.exports = { deliverDiagramFile };
