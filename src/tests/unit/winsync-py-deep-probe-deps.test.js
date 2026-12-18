/**
 * [win-sync w1138e + w1144 + w1145] Three defects with one shape: the tool said it could, the interpreter could not.
 *
 *  - `import qrcode` passes while Pillow's _imaging is broken, so a shallow probe "verified" an interpreter that
 *    cannot render one QR code.
 *  - The diagram/SVG families request "PIL" but open with `from PIL import Image` — same trap.
 *  - create_qrcode / create_3d_model depend on packages that were provisioned NOWHERE, so on a fresh install
 *    they were guaranteed failures regardless of which interpreter was chosen.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const PY_TOOLS = readFileSync(path.join(ROOT, "src/tool-handlers/creative-python-tools.js"), "utf8");
const TIER1 = readFileSync(path.join(ROOT, "src/installer/tier1.js"), "utf8");

describe("the python probe follows the real import chain (w1138e/w1144)", () => {
  it("declares a deep map, not a single module", () => {
    expect(PY_TOOLS).toMatch(/_DEEP_PY_PROBE/);
    expect(PY_TOOLS).toMatch(/qrcode: \["qrcode", "qrcode\.image\.pil"\]/);
  });

  it("PIL probes PIL.Image (import PIL passes with a broken _imaging)", () => {
    expect(PY_TOOLS).toMatch(/PIL: \["PIL", "PIL\.Image"\]/);
  });

  it("both the resolver call and the explicit candidates use the probe set", () => {
    expect(PY_TOOLS).toMatch(/findPython\(\{ requiredModules: _probes \}\)/);
    expect(PY_TOOLS).toMatch(/pythonHasModules\(bin, _probes\)/);
    expect(PY_TOOLS).not.toMatch(/requiredModules: \[want\]/);
  });
});

describe("the creative deps are actually provisioned (w1145)", () => {
  it("VENV_PIP_PACKAGES carries qrcode and trimesh", () => {
    const block = TIER1.slice(
      TIER1.indexOf("const VENV_PIP_PACKAGES"),
      TIER1.indexOf("];", TIER1.indexOf("const VENV_PIP_PACKAGES")),
    );
    expect(block).toMatch(/"qrcode"/);
    expect(block).toMatch(/"trimesh"/);
  });

  it("the post-install verifier checks them too (installed != importable)", () => {
    // #4919 made keyImports a multi-line array; assert on the whole block, not one line.
    const start = TIER1.indexOf("const keyImports");
    const block = TIER1.slice(start, TIER1.indexOf("];", start));
    expect(block).toContain('"qrcode"');
    expect(block).toContain('"trimesh"');
  });
});
