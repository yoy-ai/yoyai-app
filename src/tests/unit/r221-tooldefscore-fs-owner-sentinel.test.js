/**
 * R221 — tool-defs-core.js boundary-fs owner sentinel (2026-11-18, queue row 6.0)
 *
 * Lineage: r219 was the pre-conversion CENSUS ("17 known + justified sites,
 * 0 unnamed") that existed only because eslint's non-literal-fs rule was
 * scoped OFF for src/runtime/sdk/**. This PR closes that blind spot the way
 * r219's own header demanded: the rule is ON for this file (eslint.config.js
 * input-facing allowlist) and all 17 fs sites route through the single owner
 * src/runtime/util/boundary-fs (move-not-mute per #3773/#3775). r219 was
 * deleted per its IF-THE-BLIND-SPOT-IS-EVER-FIXED clause; THIS test is the
 * post-conversion ratchet:
 *
 *   - zero raw fs.* calls may (re)appear in the file;
 *   - the boundary call population is pinned per method, so a new site, a
 *     removed site, or an unknown boundary method fails here until named;
 *   - the eslint allowlist entry must stay, or the blind spot reopens.
 *
 * Provenance classes move WITH the sites (r219's taxonomy): APP_OWNED for
 * FileManager-index/lessons/getPath-derived paths, TOOL_ARG for read_file /
 * save_file / list_directory caller-supplied paths — which is exactly why the
 * rule must stay ON here: this pack is where tool arguments meet the fs.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const FILE = path.join(REPO, "runtime/sdk/tool-defs-core.js");
const CONFIG = path.join(REPO, "..", "eslint.config.js");

// method -> total call sites (19 total; 17 from the r219 census, +3 NAMED and -1
// consolidated in the 2026-12-01 G3 amendment #4841 (file-edit undo): the 3 saveFile
// boundary.write sites collapsed into ONE owner (_writeFileWithHistory) so write 3→2,
// plus existsSync/readFileSync (_snapshotForUndo) and rm (undoFile null-snapshot removal).
const DECLARED_COUNTS = {
  read: 3, // best.path (description index), cand (path fallback), resolveTilde(filePath)
  write: 2, // _writeFileWithHistory (single write owner: all 3 saveFile sites) + undoFile restore
  exists: 4, // cand x2 (path fallback), lessonsDir, list_directory resolved
  existsSync: 1, // _snapshotForUndo existence probe (G3, #4841)
  readFileSync: 1, // _snapshotForUndo pre-write content read (G3, #4841)
  rm: 1, // undoFile null-snapshot removal — file created by the last save (G3, #4841)
  readdir: 2, // lessonsDir .md probe, list_directory withFileTypes
  stat: 2, // list_directory isDirectory probe, per-entry size probe
  mkdirp: 3, // save_file fallback baseDir / resolvedDir / targetDir
};

function boundaryCalls() {
  const code = fs
    .readFileSync(FILE, "utf8")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  return [...code.matchAll(/\bboundary\.([a-zA-Z]+)\(/g)].map((m) => m[1]);
}

describe("R221 tool-defs-core boundary-fs owner sentinel", () => {
  test("zero raw fs calls remain — every fs op routes through the single owner", () => {
    const src = fs.readFileSync(FILE, "utf8");
    const raw = src.split("\n").filter((l) => /(?:^|[^.\w])fs\.[a-zA-Z]/.test(l) && !l.trim().startsWith("//"));
    expect(raw).toEqual([]);
    expect(src).toContain('require("../util/boundary-fs")');
    expect(src).not.toMatch(/require\(["']fs["']\)/);
  });

  test("owner population is pinned — a new, removed or unknown site fails here", () => {
    const calls = boundaryCalls();
    const actual = {};
    for (const m of calls) actual[m] = (actual[m] || 0) + 1;
    expect(actual).toEqual(DECLARED_COUNTS);
    expect(calls.length).toBe(19); // 17 (r219 census) + 2 G3 sites exist? no: + existsSync, readFileSync, rm (3 new) and write 3->2 = net +2 = 19
  });

  test("the rule is ON for this file — the blind spot r219 covered stays closed", () => {
    const cfg = fs.readFileSync(CONFIG, "utf8");
    expect(cfg).toContain('"security/detect-non-literal-fs-filename": "off"');
    const onBlock = cfg.slice(cfg.indexOf("Non-literal fs path"));
    const allow = onBlock.slice(0, onBlock.indexOf('"security/detect-non-literal-fs-filename": "off"'));
    expect(allow).toContain("src/runtime/sdk/tool-defs-core.js");
    expect(allow).not.toContain("src/runtime/sdk/**");
  });
});
