/**
 * [U1 2026-11-06] Image-UX mission — DOCX embedded images must NEVER be distorted.
 * Boss DNA lesson (2026-11-03 "prod-image-aspect-ratio-never-distort"):
 * "成日 squeeze 咗佢… 令 user 見到啲 photo 好核突" — ratio damage is SILENT:
 * no exception, no bad exit code. Only a measurable gate can defend it.
 *
 * Contract under test (src/tool-handlers/creative-doc-family.js, _createDocument):
 *   - report body image:  doc.add_picture(path, width=Cm(15))  -> width-only,
 *     python-docx derives height proportionally (aspect preserved).
 *   - YOY logo header:    add_picture(logo, height=Cm(1.8))    -> height-only.
 *   - PPTX slide logo:    add_picture(logo, x, y, height=...)  -> height-only.
 *   - PDF header logo:    pdf.image(logo, x, y, w=28)          -> width-only,
 *     fpdf2 derives height from the source aspect ratio.
 *
 * The three add_picture call sites sit inside the r118 byte-pinned zone, so the
 * generator code itself is pinned; THIS test is the behavioural regression gate:
 * it runs the REAL generator end-to-end (real python-docx via .venv python)
 * against a real 1200x800 source image and asserts the embedded extent ratio
 * deviates < 2% from the embedded image's own ratio. Static pins additionally
 * forbid anyone ever adding a second (width+height) dimension to a call site.
 *
 * Mission ref: /YOY/Fay/workspace/missions/image-ux/MISSION.md -> U1.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..");
const PY = path.join(REPO, ".venv", "bin", "python");
const DOC_FAMILY = path.join(REPO, "src", "tool-handlers", "creative-doc-family.js");
const has = (p) => {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
};

describe("[U1] DOCX embed never distorts (1200x800 -> ratio deviation < 2%)", () => {
  it("E2E: real python-docx embed preserves the source aspect ratio", async () => {
    if (!has(PY)) return console.warn("[U1] .venv python missing — test skipped (dev machine only)");
    if (!has(DOC_FAMILY)) throw new Error("creative-doc-family.js missing");

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "u1-ratio-"));
    const src = path.join(tmp, "src-1200x800.png");
    const outDocx = path.join(tmp, "u1-probe.docx");

    // 1) Build a REAL 1200x800 source PNG (ratio 1.5) with real pixel content.
    execFileSync(
      PY,
      [
        "-c",
        `from PIL import Image, ImageDraw
im = Image.new("RGB", (1200, 800), (240, 244, 248))
d = ImageDraw.Draw(im)
for i in range(0, 1200, 80): d.line([(i, 0), (i, 800)], fill=(180, 190, 200))
for j in range(0, 800, 80): d.line([(0, j), (1200, j)], fill=(180, 190, 200))
im.save(${JSON.stringify(src)})`,
      ],
      { timeout: 120000 },
    );
    expect(fs.existsSync(src)).toBe(true);

    // 2) Drive the REAL _createDocument. Only the python-execution seam is stubbed
    //    (it pipes the generator's inline python script to the real venv python).
    const { applyDocFamily } = await import(pathToFileURL(DOC_FAMILY).href);
    class StubExecutor {}
    applyDocFamily(StubExecutor);
    const inst = new StubExecutor();
    inst._appCtrl = () => ({
      executePython: async (script) => {
        const r = execFileSync(PY, ["-c", script], { timeout: 120000, encoding: "utf8", cwd: REPO });
        return { ok: r.trim().startsWith("ok:"), output: r.trim(), error: null };
      },
    });
    inst._downloadsDir = () => tmp;
    inst._notifyFileSaved = async () => {};
    inst._getMimeType = () => "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

    const res = await inst._createDocument({
      title: "U1 Aspect Ratio Probe",
      format: "docx",
      // markdown image line WITHOUT file:// — the parser expects a filesystem path
      content: "Intro line\n\n![](" + src + ")\n",
      output_path: outDocx,
    });
    console.log("[U1] generator:", res.success ? res.path : res.error);
    expect(res.success).toBe(true);
    expect(fs.existsSync(outDocx)).toBe(true);

    // 3) Measure: extents (wp:extent EMU) vs the real embedded bytes in word/media/.
    //    (InlineShape has no .image attr in python-docx 1.2 — unzip instead.)
    const measure = execFileSync(
      PY,
      [
        "-c",
        `from zipfile import ZipFile
from PIL import Image
import io, re
z = ZipFile(${JSON.stringify(outDocx)})
xml = z.read("word/document.xml").decode("utf-8")
extents = re.findall(r'<wp:extent cx="(\\d+)" cy="(\\d+)"\\s*/>', xml)
media = sorted(n for n in z.namelist() if n.startswith("word/media/"))
assert len(extents) >= 1, "expected at least 1 embedded image, got 0"
assert len(extents) == len(media), "extent/media count mismatch: %d vs %d" % (len(extents), len(media))
for (cx, cy), name in zip(extents, media):
    im = Image.open(io.BytesIO(z.read(name)))
    print("%.6f %.6f" % (int(cx) / int(cy), im.width / im.height))`,
      ],
      { timeout: 120000, encoding: "utf8" },
    );

    const pairs = measure
      .trim()
      .split("\n")
      .map((l) => l.split(" ").map(Number));
    for (const [extentRatio, blobRatio] of pairs) {
      const dev = Math.abs(extentRatio - blobRatio) / blobRatio;
      console.log(
        "[U1] blob ratio",
        blobRatio.toFixed(4),
        "-> extent ratio",
        extentRatio.toFixed(4),
        "deviation",
        (dev * 100).toFixed(3) + "%",
      );
      expect(dev, "embedded image distorted: extent ratio " + extentRatio + " vs source " + blobRatio).toBeLessThan(
        0.02,
      );
    }
  }, 60000);

  it("STATIC: every add_picture call site stays single-sided (width XOR height — no forced box)", () => {
    const body = fs.readFileSync(DOC_FAMILY, "utf8");
    const hits = [];
    body.split("\n").forEach((l, i) => {
      if (!/add_picture\(/.test(l)) return;
      hits.push({ line: i + 1, text: l.trim(), w: /width\s*=/.test(l), h: /height\s*=/.test(l) });
    });
    expect(hits.length).toBeGreaterThanOrEqual(3); // logo header + report body + pptx logo
    for (const h of hits) {
      expect(
        h.w !== h.h,
        "line " + h.line + " must set exactly ONE dimension (got w=" + h.w + " h=" + h.h + "): " + h.text,
      ).toBe(true);
    }
  });

  it("STATIC: PDF header logo stays width-only (fpdf2 derives height from source ratio)", () => {
    const body = fs.readFileSync(DOC_FAMILY, "utf8");
    expect(body).toMatch(/pdf\.image\([^)]*w=28\)/);
    expect(body).not.toMatch(/pdf\.image\([^)]*h\s*=/);
  });
});
