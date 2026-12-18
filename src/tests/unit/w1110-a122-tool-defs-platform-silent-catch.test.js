// W1110-A122 pin test — src/runtime/sdk/tool-defs-platform.js silent-catch sentinels
// Lane: fix/tool-defs-platform-silent-catch-w1110
// Guards: (1) all three SILENT catch sites (L70 df-disk-probe / L214 trace-line parse /
//             L235 session-meta parse) carry on-vocab intent comments (auditor de-list),
//         (2) no NEW unjustified empty catch regresses into the file,
//         (3) module surface unchanged (checkSystems / getActivePlan / verbatim-zone header).
// Convention: follows w1110-a120-relay-prompt-methods + w1110-a121-relay-slash-control-methods.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const FILE = path.join(__dirname, "../../runtime/sdk/tool-defs-platform.js");
const src = fs.readFileSync(FILE, "utf8");
const lines = src.split("\n");

describe("W1110-A122 tool-defs-platform silent-catch pins", () => {
  it("A122-0 file surface: ~597 lines, verbatim-zone lineage header intact", () => {
    expect(lines.length).toBeGreaterThanOrEqual(570);
    expect(lines.length).toBeLessThanOrEqual(610);
    expect(src).toMatch(/Verbatim zone/);
    expect(src).toMatch(/checkSystems/);
    expect(src).toMatch(/getActivePlan/);
  });

  it("A122-1 L70 df disk-probe catch: sentinel + visible 'check failed' metric", () => {
    expect(src).toMatch(/} catch \(_\) \{\n\s*\/\* intentional, non-fatal: df probe is best-effort/);
    expect(src).toMatch(/metrics\.disk = "check failed";/);
    expect(src).toMatch(/execSync\("df -h \//);
  });

  it("A122-2 L214 trace-line parse catch: sentinel + visible '? unparsable line' marker", () => {
    expect(src).toMatch(/} catch \{\n\s*\/\* intentional, non-fatal: malformed trace lines are surfaced/);
    expect(src).toMatch(/out\.push\(`  \? unparsable line: \$\{line\.slice\(0, 60\)\}`\);/);
  });

  it("A122-3 L235 session-meta parse catch: sentinel + visible '(parse error)' row", () => {
    expect(src).toMatch(/} catch \{\n\s*\/\* intentional, non-fatal: unreadable session traces are surfaced/);
    expect(src).toMatch(/rows\.push\(`\$\{f\} — \(parse error\)`\);/);
  });

  it("A122-4 regression guard: empty-catch count capped (no new unjustified swallows)", () => {
    const silentCatches = src.match(/\} catch \{|\} catch \(_\w*\) \{/g) || [];
    expect(silentCatches.length).toBeLessThanOrEqual(5);
  });
});
