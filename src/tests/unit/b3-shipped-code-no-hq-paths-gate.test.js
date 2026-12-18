/**
 * b3-shipped-code-no-hq-paths-gate.test.js
 *
 * Hygiene B3 (Boss directive 2026-12-07 22:28 / 2026-12-08 08:25): the package a
 * user downloads must not carry anything internal. A hard-coded HQ agent home
 * directory is exactly that: it names our agents, our workstation layout and,
 * on this machine, live key files. PRs #5012 (B0) and #5038 (B1) removed the
 * compiled-in tables and vault probes; B3 removed the last stray paths. This
 * gate is what keeps them out.
 *
 * WHAT IS CHECKED - live code only
 *   The scan runs over src/ excluding tests. A line that is ONLY a comment
 *   (// or * or /*) is skipped: comments are handled by their own PR and must
 *   not fail this gate. Anything else (string literals, path.join segments,
 *   regex sources) is live code and fails.
 *
 * WHAT IS NOT IN SCOPE (deliberate)
 *   - Bare first names that are also common names ("Grace", "David") used as
 *     plain strings. They are not a path; this gate polices paths, not
 *     vocabulary (release-hygiene-rules.cjs polices lesson text).
 *   - scripts/ (internal dev tools, not packaged).
 *
 * CONTRACT PINNED HERE
 *   1. the detector fires on every shape seen in the fleet
 *   2. the detector ignores comment-only lines and generic per-user paths
 *   3. shipped src/ live code is clean RIGHT NOW (the live assertion)
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src");

// HQ agent home directory names as they were compiled into the product.
const HQ_NAMES = [
  "Brian",
  "DavidParker",
  "EricChan",
  "EricChan-Data",
  "EricRosen",
  "CharlesHill",
  "HugoDay",
  "GraceRoy",
  "Fay",
];
const NAME_ALT = HQ_NAMES.join("|");

// Every shape observed in the fleet. Each entry: [rule-id, RegExp].
const RULES = [
  // path.join(home, "YOY", "<Name>", ...) - segment form
  ["hq-home-path-join", new RegExp('"YOY"\\s*,\\s*"(?:' + NAME_ALT + ')"')],
  // "~/YOY/<Name>/..." or "/Users/x/YOY/<Name>/..." - string path form
  [
    "hq-home-string-path",
    new RegExp(
      "YOY/(?:" + NAME_ALT + ")/(?:workspace|profile|system|tasks|missions|Extensions|logs|projects|source|config|AME)",
    ),
  ],
  // a real workstation user directory. The product legitimately shows generic
  // example paths to every user ("/Users/me/Projects", "/Users/you/Pictures"),
  // so only a concrete account name counts: 2+ letters before a digit, or our
  // own known account names.
  ["workstation-users-path", /\/Users\/(?:[A-Za-z]+[0-9]+(?:[A-Za-z0-9_.-]*)|macmini[0-9]*)\//],
  // the old compiled-in thumbnail project dir
  ["hq-thumb-project-dir", /p28-thumbs/],
];

const COMMENT_LINE = /^[ \t]*(?:\/\/|\*|\/\*)/;
const SKIP_DIR = new Set(["tests", "fixtures", "node_modules", ".git"]);
const SOURCE_EXT = /\.(?:js|cjs|mjs|ts|json|html)$/;

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIR.has(ent.name)) continue;
      walk(p, out);
    } else if (SOURCE_EXT.test(ent.name) && !/\.(?:test|spec)\./.test(ent.name)) {
      out.push(p);
    }
  }
  return out;
}

function scanLine(line) {
  const hits = [];
  for (const [id, re] of RULES) {
    if (re.test(line)) hits.push(id);
  }
  return hits;
}

function scanText(text) {
  const out = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (COMMENT_LINE.test(line)) continue;
    const rules = scanLine(line);
    if (rules.length) out.push({ line: i + 1, rules });
  }
  return out;
}

describe("B3 gate: shipped code carries no HQ paths", () => {
  it("1. fires on every fleet shape", () => {
    const cases = [
      ['path.join(home, "YOY", "GraceRoy", "workspace", "projects", "p28-thumbs")', "hq-home-path-join"],
      ['path.join(os.homedir(), "YOY", "HugoDay", "workspace", ".env.pixabay")', "hq-home-path-join"],
      ['const dir = path.join(home, "YOY", "p28-thumbs");', "hq-thumb-project-dir"],
      ['"/Users/macmini1/YOY/source/scripts/x.js"', "workstation-users-path"],
      ['"/Users/JohnDoe42/projects/x"', "workstation-users-path"],
      ["[doc-images] cannot read ~/YOY/Fay/workspace/.env.pixabay", "hq-home-string-path"],
      ['cfg.dataRoot = "~/YOY/DavidParker/profile";', "hq-home-string-path"],
      ['brian: path.join(os.homedir(), "YOY", "Brian"),', "hq-home-path-join"],
    ];
    for (const [text, rule] of cases) {
      const got = scanText(text);
      expect(got.length, text).toBeGreaterThan(0);
      expect(got[0].rules, text).toContain(rule);
    }
  });

  it("2. ignores comment-only lines and generic per-user paths", () => {
    expect(scanText('// path.join(home, "YOY", "GraceRoy", "workspace")')).toEqual([]);
    expect(scanText(" * see ~/YOY/Fay/workspace/logs for the old location")).toEqual([]);
    expect(scanText('/* "YOY", "HugoDay", "workspace" */')).toEqual([]);
    expect(scanText('path.join(os.homedir(), ".config", "yoy", ".env.pixabay")')).toEqual([]);
    expect(scanText('path.join(process.env.YOY_DATA_ROOT || os.tmpdir(), "browser-sensor", "thumbs")')).toEqual([]);
    expect(scanText('const PEOPLE = new Set(["Boss", "Fay", "Grace", "David"]);')).toEqual([]);
    expect(scanText('example: "/Users/me/Projects"')).toEqual([]);
    expect(scanText('example: "/Users/you/Pictures/photo.png"')).toEqual([]);
  });

  it("3. shipped src/ live code is clean right now", () => {
    const files = walk(SRC, []);
    expect(files.length).toBeGreaterThan(100);
    const bad = [];
    for (const f of files) {
      const rel = path.relative(REPO, f);
      const text = fs.readFileSync(f, "utf8");
      for (const v of scanText(text)) {
        bad.push(rel + ":" + v.line + " [" + v.rules.join(",") + "]");
      }
    }
    expect(bad, "shipped live code still names an HQ path:\n" + bad.join("\n")).toEqual([]);
  });
});
