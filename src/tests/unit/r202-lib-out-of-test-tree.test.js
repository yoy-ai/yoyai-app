/**
 * R202 — the shared shell-metachar rule set must be reachable from the RUNTIME side
 * (AME, 2026-11-04, fire f0038)
 *
 * Why this guard exists:
 *   r201 extracted the detector into src/tests/_lib/. That made it reusable by TESTS only —
 *   production code under src/** must not require the test tree (direction of dependency),
 *   so "one rule set, two consumers" was still a promise, not a fact. r202 moves the lib to
 *   src/runtime/util/ and pins the things a file move can silently break:
 *
 *     D1 location     — the lib is outside src/tests (otherwise the move is cosmetic)
 *     D2 direction    — zero product files reach into src/tests (real scan, not a spot check)
 *     D3 consumers    — both lineage guards require it from the runtime path, not the old one
 *     D4 self-contained — the lib requires only node builtins (no cycle into the test tree)
 *     D5 depth        — REPO still resolves to the repo root after the move
 *
 *   D5 is the one that would have bitten us: the lib computes REPO as __dirname/3-up and then
 *   TESTS_ROOT = REPO/src/tests. A move that changed depth makes walk() read an EMPTY tree, and
 *   every count assertion still passes unless something asserts the surface is big. So the
 *   surface assertion here is not decoration — it is the only thing between us and a green
 *   guard that scans nothing at all.
 */
const fs = require("fs");
const path = require("path");

const lib = require("../../runtime/util/shell-metachar");
const { REPO, TESTS_ROOT, LIB_PATH, walk } = lib;

const SRC = path.join(REPO, "src");

function walkJs(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules") walkJs(p, out);
    } else if (/\.(js|cjs|mjs)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

/** Pull require("…") specifiers. Regex only — this file spawns nothing. */
function specifiers(src) {
  const re = /\brequire\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
  const out = [];
  let m;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
}

describe("r202: shell-metachar lib lives in runtime, dependency points one way", () => {
  test("D1 the lib is outside the test tree, and at the documented path", () => {
    expect(fs.existsSync(LIB_PATH)).toBe(true);
    expect(path.relative(TESTS_ROOT, LIB_PATH).startsWith("..")).toBe(true);
    expect(LIB_PATH.endsWith(path.join("src", "runtime", "util", "shell-metachar.js"))).toBe(true);
    // the old home must be gone, not duplicated (two copies = two policies)
    const oldHome = path.join(REPO, "src", "tests", "_lib", "shell-metachar.js");
    expect({ oldHome: fs.existsSync(oldHome) }).toEqual({ oldHome: false });
  });

  test("D2 zero product files require into src/tests (real scan)", () => {
    const files = walkJs(SRC, []).filter((f) => path.relative(SRC, f).split(path.sep)[0] !== "tests");
    expect(files.length).toBeGreaterThan(300); // anti-vacuous: a walk() that returns nothing must not pass

    const hits = [];
    for (const f of files) {
      const rel = path.relative(REPO, f).replace(/\\/g, "/");
      for (const spec of specifiers(fs.readFileSync(f, "utf8"))) {
        const resolved = spec.startsWith(".") ? path.resolve(path.dirname(f), spec) : null;
        const intoTests = resolved ? !path.relative(TESTS_ROOT, resolved).startsWith("..") : false;
        if (intoTests || /(^|\/)tests\//.test(spec)) hits.push({ rel, spec });
      }
    }
    expect(hits).toEqual([]);
  });

  test("D3 both lineage guards consume the runtime path, not the dead one", () => {
    const guards = [
      "src/tests/unit/r199-guard-no-shell-metachar.test.js",
      "src/tests/unit/r201-shell-metachar-lib.test.js",
    ];
    for (const rel of guards) {
      const src = fs.readFileSync(path.join(REPO, rel), "utf8");
      expect({ rel, usesNew: src.includes("../../runtime/util/shell-metachar") }).toEqual({ rel, usesNew: true });
      expect({ rel, usesOld: src.includes('require("../_lib/shell-metachar")') }).toEqual({ rel, usesOld: false });
    }
  });

  test("D4 the lib is self-contained: builtins only", () => {
    const specs = specifiers(fs.readFileSync(LIB_PATH, "utf8"));
    expect(specs.slice().sort()).toEqual(["fs", "path"]);
  });

  test("D5 depth invariant — REPO/TESTS_ROOT still resolve after the move", () => {
    expect(path.resolve(REPO)).toBe(path.resolve(path.join(__dirname, "..", "..", "..")));
    expect(fs.existsSync(path.join(REPO, "package.json"))).toBe(true);
    expect(path.resolve(TESTS_ROOT)).toBe(path.join(path.resolve(REPO), "src", "tests"));
    // end-to-end proof that the depth is right: the scan surface is a whole tree, not nothing
    expect(walk(TESTS_ROOT, []).length).toBeGreaterThan(300);
  });
});
