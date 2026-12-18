// [2026-11-30] The GitHub CLI was shipped in every DMG (122 MB, three
// architectures) while no code resolved it: Eric's external-programs matrix and
// my own grep both found zero call sites under src/. It is MIT, so it was never a
// licence problem — it was pure installer weight and attack surface.
//
// Two things are pinned here:
//   1. package.json must not map `resources/gh` into the bundle. Re-adding the
//      entry is how it got in; a reviewer should see this test go red first.
//   2. If someone ever DOES need gh at runtime, they must resolve it like every
//      other external program (Component Manager / PATH), not from the bundle —
//      so no `src/` file may build a path into a bundled gh directory.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "../../..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

describe("orphan gh CLI is not bundled", () => {
  it("P1: build.extraResources does not map a gh payload", () => {
    const er = (pkg.build && pkg.build.extraResources) || [];
    const ghMaps = er.filter((e) => {
      if (typeof e === "string") return /(^|\/)gh$/.test(e);
      return e && (e.to === "gh" || /(^|\/)gh$/.test(String(e.from || "")));
    });
    expect(ghMaps).toEqual([]);
  });

  it("P2: no source file builds a path into a bundled gh directory", () => {
    const offenders = [];
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (["node_modules", "tests", "qa", "qatest"].includes(ent.name)) continue;
          walk(p);
        } else if (ent.name.endsWith(".js")) {
          const src = fs.readFileSync(p, "utf8");
          // a literal that looks like a bundled-gh resource path
          if (/resources\/gh|process\.resourcesPath[^\n]*['"]gh['"]/.test(src)) {
            offenders.push(path.relative(ROOT, p));
          }
        }
      }
    };
    walk(path.join(ROOT, "src"));
    expect(offenders).toEqual([]);
  });
});
