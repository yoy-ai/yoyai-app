/**
 * [P3-98 2026-10-30] "path does not exist — go look for it" was the entire
 * answer to every missing-file shell row, and the retry was another guess.
 *
 * Fleet rows (2026-10-29, five agents, one DNA):
 *   11:56:13Z `cd ~/YOY/source && grep -n ai-engine src/main/main.js`
 *   12:10:03Z `cd ~/YOY/source && grep -n _timers scheduler/index.js`
 *   22:30:46Z `cd ~/YOY/source/src/runtime && grep -n … runtime/ame/user-report.js`
 *   13:57:05Z `cd ~/YOY/HugoDay && tail -60 MISSION.md`   (real: AME/MISSION.md)
 *   09:55:30Z `tail -60 …/missions/m-mvqrkkff/journal.json` (real: journal.jsonl)
 *
 * The rules under test:
 *   1. a `cd` earlier in the chain moves the base for every relative path after
 *      it — say so and hand back the MEASURED absolute path;
 *   2. a missing path segment (`runtime/…` for `src/runtime/…`) is named, not
 *      re-guessed;
 *   3. a wrong extension is answered with the file that does exist beside it;
 *   4. when nothing is on disk the measurement stays SILENT — the honest generic
 *      line survives (P3-50/P3-75: never out-shout a measurement with a guess);
 *   5. the path exists exactly as written ⇒ no claim at all;
 *   6. success results are never touched.
 *
 * The virtual tree below is the mini1 repo shape these rows came from; the fs
 * seams (`_exists` / `_readdir`) keep the assertions independent of this box.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, measuredMissingPath } = require(SRC);
const { hintsFor } = require("../helpers/shell-hint-harness.js");

const MAC = { platform: "darwin" };
const GENERIC = /verify with list_directory on the parent dir/;

/** A tiny read-only fs: path → "file", or path → null for a directory. */
function makeFs(files) {
  const set = new Set(files);
  const dirs = new Set();
  for (const f of files) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/") || "/");
  }
  return {
    exists: (p) => set.has(p) || dirs.has(p),
    readdir: (p) => {
      const depth = p.split("/").length;
      const out = new Set();
      for (const f of set) {
        if (!f.startsWith(p + "/")) continue;
        out.add(f.split("/")[depth]);
      }
      return out.size ? [...out] : null;
    },
  };
}

const REPO = {
  "/repo/src/runtime/ame/user-report.js": "file",
  "/repo/src/runtime/path-suggest.js": "file",
  "/repo/src/scheduler/index.js": "file",
  "/repo/src/main/main.cjs": "file",
  "/repo/HugoDay/AME/MISSION.md": "file",
  "/repo/missions/m-1/artifacts/journal.jsonl": "file",
};

function optsFor(cwd, extra = {}) {
  const fs = makeFs(Object.keys(REPO));
  return Object.assign({ platform: "darwin", cwd, _exists: fs.exists, _readdir: fs.readdir }, extra);
}

// ── 1. the missing `src/` prefix behind a `cd` (Brian 22:30:46 row, byte-faithful) ──
const CD_CMD =
  'cd /repo/src/runtime && echo "===USER-REPORT===" && grep -n "module.exports" runtime/ame/user-report.js | head -20';
const CD_ERR =
  "grep: runtime/ame/user-report.js: No such file or directory\n[cmd] Command failed: cd /repo/src/runtime && echo";

test("P3-98: the measured absolute path is handed back, with the true cause", () => {
  const h = hintsFor(CD_ERR, CD_CMD, optsFor("/repo"));
  assert.ok(/MEASURED/.test(h), "must report a measurement:\n" + h);
  assert.ok(h.includes("/repo/src/runtime/ame/user-report.js"), "must hand back the path that exists:\n" + h);
  // the file is repo-root+`src/` relative: the missing segment is the cause here
  assert.match(h, /path segment is missing/, "must name the real cause:\n" + h);
  assert.ok(!GENERIC.test(h), "the 'go look' line is replaced by the measurement:\n" + h);
});

test("P3-98: a `cd` that really moved the base is described as such", () => {
  // `cd /repo && grep src/runtime/x.js` is right; `cd /repo/src` makes it
  // /repo/src/src/runtime/x.js — that IS a moved base, and it is provable.
  const cmd = "cd /repo/src && grep -n x src/runtime/path-suggest.js";
  const h = hintsFor("grep: src/runtime/path-suggest.js: No such file or directory", cmd, optsFor("/repo"));
  assert.ok(h.includes("/repo/src/runtime/path-suggest.js"), "must hand back the real path:\n" + h);
  assert.match(h, /moved the base/, "must name the moved base:\n" + h);
});

// ── 2. a missing path segment, no `cd` (the `wc … path-suggest.js` row) ─────
test("P3-98: a missing segment is answered with the file that has that tail", () => {
  const h = hintsFor(
    "wc: runtime/path-suggest.js: open: No such file or directory",
    "cd /repo && wc -l runtime/path-suggest.js",
    optsFor("/repo"),
  );
  assert.ok(h.includes("/repo/src/runtime/path-suggest.js"), "must name the real file:\n" + h);
  assert.ok(!/a `cd` earlier/.test(h), "the cd target WAS the cwd — do not blame it:\n" + h);
  assert.ok(!GENERIC.test(h), "measurement replaces the generic advice:\n" + h);
});

// ── 3. wrong extension, same folder (journal.json vs journal.jsonl) ─────────
test("P3-98: a wrong extension resolves to the sibling that exists", () => {
  const h = hintsFor(
    "tail: /repo/missions/m-1/artifacts/journal.json: No such file or directory",
    "tail -60 /repo/missions/m-1/artifacts/journal.json",
    optsFor("/repo"),
  );
  assert.ok(h.includes("/repo/missions/m-1/artifacts/journal.jsonl"), "must name the sibling:\n" + h);
  assert.ok(!GENERIC.test(h), "no 'go look' when the answer is measurable:\n" + h);
});

// ── 4. nothing on disk ⇒ silence, the honest generic line stays ────────────
test("P3-98: an absent path makes NO claim and keeps the generic line", () => {
  const err = "cat: /repo/data/does-not-exist.csv: No such file or directory";
  assert.strictEqual(measuredMissingPath("cat /repo/data/does-not-exist.csv", err, optsFor("/repo")), null);
  const h = hintsFor(err, "cat /repo/data/does-not-exist.csv", optsFor("/repo"));
  assert.ok(!/MEASURED/.test(h), "must not invent a measurement:\n" + h);
  assert.ok(GENERIC.test(h), "the historical line survives:\n" + h);
});

// ── 5. the path exists exactly as written ⇒ no claim ──────────────────────
test("P3-98: a path that exists as written is never called wrong", () => {
  const err = "cat: /repo/src/scheduler/index.js: No such file or directory";
  assert.strictEqual(measuredMissingPath("cat /repo/src/scheduler/index.js", err, optsFor("/repo")), null);
});

test("P3-98: a subfolder the model forgot is a segment, not a blamed `cd`", () => {
  // 13:57:05Z row: `cd ~/YOY/HugoDay && tail -60 MISSION.md`, real: AME/MISSION.md
  const h = hintsFor(
    "tail: MISSION.md: No such file or directory",
    "cd /repo/HugoDay && tail -60 MISSION.md",
    optsFor("/repo"),
  );
  assert.ok(h.includes("/repo/HugoDay/AME/MISSION.md"), "must name the real file:\n" + h);
  assert.match(h, /path segment is missing/, "the cd target was right — say the segment is missing:\n" + h);
  assert.ok(!/moved the base/.test(h), "must not invent a moved base:\n" + h);
});

// ── 3b. a folder that holds only OTHER artefacts ──────────────────────────
const ART = {
  "/repo/missions/m-1/artifacts/p6-lowfruit-proposal-2909.md": "file",
  "/repo/missions/m-1/artifacts/p6-lowfruit-proposal-2910.md": "file",
};

function optsFor2(files, cwd) {
  const fs = makeFs(Object.keys(files));
  return Object.assign({ platform: "darwin", cwd, _exists: fs.exists, _readdir: fs.readdir });
}

test("P3-98: a sibling artefact with the same stem is named", () => {
  const h = hintsFor(
    "cat: /repo/missions/m-1/artifacts/p6-lowfruit-proposal-2908.md: No such file or directory",
    "cat /repo/missions/m-1/artifacts/p6-lowfruit-proposal-2908.md",
    optsFor2(ART, "/repo"),
  );
  assert.ok(/2909\.md|2910\.md/.test(h), "must name the artefacts that DO exist:\n" + h);
  assert.ok(!GENERIC.test(h), "no generic line when the folder was measured:\n" + h);
});

test("P3-98: a small folder reports what it actually holds", () => {
  const h = hintsFor(
    "cat: /repo/missions/m-1/artifacts/notes.txt: No such file or directory",
    "cat /repo/missions/m-1/artifacts/notes.txt",
    optsFor2(ART, "/repo"),
  );
  assert.match(h, /currently holds only/, "must show the real contents:\n" + h);
  assert.match(h, /nothing was written under that name yet/i, "must say why reading again cannot work:\n" + h);
});

test("P3-98: a non-file name (a `cd` target) never gets a folder listing", () => {
  const err = "/bin/bash: line 0: cd: /Users/nope: No such file or directory";
  assert.strictEqual(
    measuredMissingPath("cd /Users/nope && ls", err, optsFor2({ "/repo/x.md": "file" }, "/repo")),
    null,
  );
});

// ── 6. success results pass through byte-identical ────────────────────────
test("P3-98: a successful shell result is untouched", () => {
  const ok = { success: true, output: "grep: x: No such file or directory" };
  const out = attachShellHints(ok, "grep x f", optsFor("/repo"));
  assert.strictEqual(out, ok);
});

// ── 7. python's own ENOENT wording is not mistaken for a shell claim ───────
test("P3-98: a python traceback keeps the python lesson, not a shell path story", () => {
  const err =
    "Traceback (most recent call last):\n  File \"<string>\", line 3, in <module>\nFileNotFoundError: [Errno 2] No such file or directory: '/repo/src/scheduler/index.js'";
  // the file named in the traceback EXISTS: nothing may be claimed about it
  assert.strictEqual(measuredMissingPath("python3 -c …", err, optsFor("/repo")), null);
});

// ── 8. absolute names never fan out into a basename search ────────────────
test("P3-98: an absolute miss is not answered with unrelated same-named files", () => {
  const err = "grep: /repo/wrong/index.js: No such file or directory";
  const hit = measuredMissingPath("grep -n x /repo/wrong/index.js", err, optsFor("/repo"));
  assert.strictEqual(hit, null, "a wrong absolute dir is not a discovered file");
});
