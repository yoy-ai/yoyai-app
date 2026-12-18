/**
 * [P3-23 2026-10-27 fleet audit] the "did you mean" advice told the truth and
 * still misled.
 *
 * 2h audit, GraceRoy 5×/2h (part of the fleet's biggest class, missing-file):
 *   read_file ENOENT '/Users/macmini1/Desktop/Screenshot 2026-10-27 at 2.38.35 PM.png'
 *   [No such file — did you mean: .DS_Store, .localized? List the directory first: …/Desktop]
 *
 * Desktop held no screenshots at all, yet the advice offered two hidden junk
 * files as near-matches — and `_nearMatches` scored them 2 because `_stem`
 * reduced ".DS_Store" to "" and every string satisfies "".startsWith(""). The
 * candidate list is capped at 3 and sorted by score, so on a real Desktop the
 * dotfiles outranked the actual screenshot and hid it.
 *
 * These tests pin: dotfiles never shadow a visible guess, an empty directory
 * says so instead of "use one of those names", re-generated artifacts (same
 * long head, different clock) do count as near-matches, and short stems cannot
 * match everything.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { suggestForMissingPath, _nearMatches } = require("../../runtime/path-suggest.js");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p323-"));
});
afterEach(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});

const SHOT_MISS = "Screenshot 2026-10-27 at 2.38.35 PM.png";

describe("P3-23 dotfiles must not shadow the real answer", () => {
  test("a Desktop holding only .DS_Store/.localized suggests neither", () => {
    fs.writeFileSync(path.join(root, ".DS_Store"), "");
    fs.writeFileSync(path.join(root, ".localized"), "");
    expect(_nearMatches(root, SHOT_MISS)).toEqual([]);
    const msg = suggestForMissingPath(path.join(root, SHOT_MISS));
    expect(msg).not.toMatch(/did you mean/);
    expect(msg).not.toMatch(/DS_Store/);
  });

  test("an empty directory says it is empty instead of 'use one of those names'", () => {
    fs.writeFileSync(path.join(root, ".DS_Store"), "");
    const msg = suggestForMissingPath(path.join(root, SHOT_MISS));
    expect(msg).toMatch(/empty/);
    expect(msg).not.toMatch(/contains:/);
    expect(msg).not.toMatch(/one of those names/);
  });

  test("the real screenshot wins once it exists", () => {
    fs.writeFileSync(path.join(root, ".DS_Store"), "");
    fs.writeFileSync(path.join(root, "Screenshot 2026-10-27 at 2.40.11 PM.png"), "x");
    const cands = _nearMatches(root, SHOT_MISS);
    expect(cands).toEqual(["Screenshot 2026-10-27 at 2.40.11 PM.png"]);
    const msg = suggestForMissingPath(path.join(root, SHOT_MISS));
    expect(msg).toMatch(/did you mean: Screenshot 2026-10-27 at 2\.40\.11 PM\.png/);
    expect(msg).not.toMatch(/DS_Store/);
  });
});

describe("P3-23 stem scoring stays honest", () => {
  test("an unrelated visible name is listed, not suggested as a match", () => {
    fs.writeFileSync(path.join(root, "unrelated.json"), "{}");
    expect(_nearMatches(root, SHOT_MISS)).toEqual([]);
    const msg = suggestForMissingPath(path.join(root, SHOT_MISS));
    expect(msg).toMatch(/contains: unrelated\.json/);
  });

  test("a one-letter stem cannot match every sibling", () => {
    fs.writeFileSync(path.join(root, "content.js"), "x");
    fs.writeFileSync(path.join(root, "a.js"), "x");
    // "a" is too short to be a prefix relation — only the exact stem matches.
    expect(_nearMatches(root, "a.js")).toEqual([]);
  });

  test("a same-head artifact with a different clock is a near-match", () => {
    fs.writeFileSync(path.join(root, "export-2026-10-27T0530-rows.csv"), "x");
    expect(_nearMatches(root, "export-2026-10-27T0610-rows.csv")).toEqual(["export-2026-10-27T0530-rows.csv"]);
  });

  test("a hidden miss may be answered with a hidden sibling", () => {
    fs.writeFileSync(path.join(root, ".env"), "x");
    fs.writeFileSync(path.join(root, "unrelated.json"), "{}");
    expect(_nearMatches(root, ".env.local")).toEqual([".env"]);
    expect(suggestForMissingPath(path.join(root, ".env.local"))).toMatch(/did you mean: \.env/);
  });

  test("visible misses still never surface dotfiles", () => {
    fs.writeFileSync(path.join(root, ".env"), "x");
    fs.writeFileSync(path.join(root, "config.json"), "{}");
    expect(_nearMatches(root, "config.local.json")).toEqual(["config.json"]);
  });
});
