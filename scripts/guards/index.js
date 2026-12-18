#!/usr/bin/env node
/**
 * YOY AI — STRUCTURAL GUARD SUITE
 * ================================================================
 * These guards exist because the SAME bug classes kept breaking YOY
 * across every agent (David / Brian / Eric / HQ) and every rebuild.
 * Each guard below maps 1:1 to a real production incident.
 *
 *   G1  broken relative require()        -> TTS / a11y / file-ops /
 *                                           scheduler / speech tools died
 *                                           silently after files moved
 *                                           into subdirectories.
 *   G2  unresolved git conflict markers  -> renderer crash on startup
 *                                           (topic-sidebar.js incident).
 *   G3  UTF-8 BOM in HTML/JS             -> Electron loadFile ERR_FAILED,
 *                                           window never rendered.
 *   G4  duplicate top-level declarations -> second file throws
 *                                           "Identifier has already been
 *                                           declared"; entire file is
 *                                           dead code (voice-picker).
 *   G5  dead / blocked IPC channels      -> renderer calls a channel
 *                                           that has no handler, or is
 *                                           not whitelisted => silent
 *                                           no-op (topic create, tts
 *                                           cloud, slack, runAppleScript).
 *       G5b dead preload bridges           (warn) exposed, never handled/called
 *       G5c unproven bridges               (warn) framed by an unparseable
 *                                           dynamic registration — do not delete
 *       G5d unhandled IPC channels         (warn) called AND deliverable but
 *                                           main registers no handler => the
 *                                           promise resolves to nothing.
 *
 * Usage:  node scripts/guards/index.js [--json]
 * Exit:   0 = clean   1 = violations
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const SRC = path.join(ROOT, "src");
const AS_JSON = process.argv.includes("--json");

/** Known pre-existing orphans — reported as WARN, never crash the build.
 *  Remove an entry only after the file itself is fixed or deleted. */
const KNOWN_ORPHANS = [
  // (empty) — orphan provider_discovery_test.js deleted 2026-09-15 (module renamed to registry-loader).
];

const results = [];
function record(id, name, level, detail) {
  results.push({ id, name, level, detail });
}

// ---------- helpers -------------------------------------------------

function walkJs(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      walkJs(p, out);
    } else if (e.name.endsWith(".js") || e.name.endsWith(".cjs")) {
      out.push(p);
    }
  }
  return out;
}

/** Strip // line comments and blank out JSDoc/block-comment lines so that
 *  documentation examples (require("./foo") inside a comment) never
 *  produce false positives. This was the #1 source of guard noise. */
function stripComments(source) {
  const lines = source.split("\n");
  const out = [];
  let inBlock = false;
  for (const ln of lines) {
    const t = ln.trim();
    if (inBlock) {
      if (t.includes("*/")) inBlock = false;
      out.push("");
      continue;
    }
    if (t.startsWith("/*")) {
      if (!t.includes("*/")) inBlock = true;
      out.push("");
      continue;
    }
    if (t.startsWith("*") || t.startsWith("//")) {
      out.push("");
      continue;
    }
    const i = ln.indexOf("//");
    out.push(i >= 0 ? ln.slice(0, i) : ln);
  }
  return out.join("\n");
}

// Blank out string-literal CONTENTS so a `require("./x")` that appears INSIDE
// a string — e.g. a test asserting that some source file contains that exact
// snippet (src.includes('require("./app-control/ladder-bridge")')) — is not
// mistaken for a real require() and wrongly flagged as a broken path.
// Quote chars are preserved; contents are replaced with spaces (offsets kept).
function stripStrings(source) {
  let out = "";
  let quote = null;
  let esc = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (esc) {
        esc = false;
      } else if (ch === "\\") {
        esc = true;
      } else if (ch === quote) {
        quote = null;
        out += ch;
        continue;
      }
      out += " ";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

/** Single-pass lexer: returns the relative module specifiers that are in REAL
 *  code. Written because the two cheaper tricks both failed on this repo:
 *    - stripStrings() blanked the spec itself (require("./x") -> require("  ")),
 *      so G1 matched nothing at all: 3951 relative requires, 0 detections.
 *    - stripComments() + offset comparison desynced, because stripComments()
 *      truncates at the "//" inside a string (e.g. "http://..."), leaving an
 *      unterminated quote that shifted every later string range and produced
 *      29 phantom hits — all of them strings inside test fixtures.
 *  So we walk the source ONCE, tracking code / comment / string / regex state,
 *  and only accept a specifier when the require token sits in code state.
 *  Known limit: a template literal's ${...} body is treated as string text. */
function findRelativeRequires(source) {
  const hits = [];
  const REQ = /(?:require\.resolve|require|import)\s*\(\s*(['"])(\.[^'"]*)\1\s*\)/y;
  const isIdChar = (c) => c !== undefined && /[A-Za-z0-9_$]/.test(c);
  const n = source.length;
  let i = 0;
  let prevSig = ""; // last significant code char, to tell regex from division
  while (i < n) {
    const ch = source[i];
    const nx = source[i + 1];
    if (ch === "/" && nx === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && nx === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === "/" && (prevSig === "" || "=(,:[!&|?{};+-*%~^<>".includes(prevSig))) {
      // regex literal — skip so a quote inside a char class cannot desync us
      i++;
      let inClass = false;
      while (i < n) {
        const c = source[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "\n") break;
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) {
          i++;
          break;
        }
        i++;
      }
      while (i < n && /[a-z]/i.test(source[i])) i++;
      prevSig = "/";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      i++;
      while (i < n) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === q) {
          i++;
          break;
        }
        i++;
      }
      prevSig = q;
      continue;
    }
    if ((ch === "r" || ch === "i") && !isIdChar(source[i - 1])) {
      REQ.lastIndex = i;
      const m = REQ.exec(source);
      if (m) {
        hits.push(m[2]);
        i = REQ.lastIndex;
        prevSig = ")";
        continue;
      }
    }
    if (!/\s/.test(ch)) prevSig = ch;
    i++;
  }
  return hits;
}

function rel(p) {
  return p.replace(ROOT + path.sep, "");
}

// ---------- G1: broken relative requires ----------------------------

function guardRequirePaths() {
  const files = walkJs(SRC);
  const bad = [];
  // G1 BLIND-SPOT FIX (2026-11-09): this guard used to match
  //   stripStrings(stripComments(src))
  // and stripStrings() blanks string CONTENTS — but the require spec IS string
  // content, so `require("./x")` arrived as `require("   ")` and the charset
  // `(\.[^'"]+)` could never match. Measured on this repo: 3951 real relative
  // requires in src/ -> 0 detections, and an injected
  // `require("./does-not-exist-xyz")` still passed green. Coverage was nil.
  // Now the specifier is read by findRelativeRequires(), a single-pass lexer,
  // so string-internal snippets (`toContain('require("./x")')`) are skipped by
  // STATE, not by guesswork. require.resolve()/import() resolve relative to the
  // file too, so both forms are covered (29 + 24 real call sites at time of
  // writing).

  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    for (const spec of findRelativeRequires(src)) {
      const base = path.resolve(path.dirname(f), spec);
      const candidates = [
        base,
        base + ".js",
        base + ".cjs",
        base + ".json",
        base + ".node",
        path.join(base, "index.js"),
        path.join(base, "index.json"),
      ];
      const ok = candidates.some((c) => {
        try {
          return fs.existsSync(c);
        } catch {
          return false;
        }
      });
      if (!ok) bad.push({ file: rel(f), spec });
    }
  }

  const real = bad.filter((b) => !KNOWN_ORPHANS.some((k) => b.file.startsWith(k)));
  const known = bad.filter((b) => KNOWN_ORPHANS.some((k) => b.file.startsWith(k)));

  if (known.length) {
    record(
      "G1",
      "broken relative require()",
      "warn",
      `${known.length} known orphan(s):\n` +
        known.map((b) => `      ${b.file}  ->  ${b.spec}`).join("\n"),
    );
  }
  if (real.length) {
    record(
      "G1",
      "broken relative require()",
      "fail",
      `${real.length} broken path(s) — module will fail to load at runtime:\n` +
        real.map((b) => `      ${b.file}  ->  ${b.spec}`).join("\n"),
    );
  } else if (!known.length) {
    record("G1", "broken relative require()", "pass", `${files.length} files scanned`);
  }
}

// ---------- G2: unresolved git conflict markers ---------------------

// SCOPE FIX (2026-11-09 03:15 tick): G2 used to collect src/**/*.js|cjs plus
// src/renderer/*.html|css — measured 2603 of the 4233 files in this tree.
// Everything else was invisible, so a conflicted `scripts/*.js` (every guard
// and build step) or a conflicted `src/**/*.json` printed "2603 files clean"
// and exited 0. Proven by injection on be7804eba:
//   + markers in src/__probe.js   -> exit 1 (caught, control)
//   + markers in scripts/__p.js   -> exit 0  (FALSE GREEN)
//   + markers in src/__p.json     -> exit 0  (FALSE GREEN)
// Cost of widening, measured before changing anything: whole tree minus
// node_modules/dot-dirs contains **0** conflict markers across .js/.cjs/
// .json/.html/.css — i.e. zero new failures today, the class just stops being
// unaudited. Same rule as G3: close the class, do not audit a slice of it.
const G2_SCAN_EXTS = new Set([".js", ".cjs", ".json", ".html", ".css"]);
// .md is deliberately OUT of scope: a line of 7+ "=" is a legal Markdown
// setext H1 underline, so including it would fire on documentation. Markers
// left in Markdown never crash a read path — risk split, not a shortcut.
// NOTE: a conflicted ROOT package.json cannot be reported here at all — Node
// itself dies at startup (`ERR_INVALID_PACKAGE_CONFIG`) before any guard runs.
// That class needs a shell-level check in .husky/pre-commit, tracked separately.

const G2_PREFLIGHT = path.join(__dirname, "preflight-markers.sh");

/** Resolve a POSIX shell that can actually run the shared scanner.
 *
 *  WHY (2026-11-11): this guard called spawnSync("sh", ...) unconditionally.
 *  Windows ships no `sh` on PATH, so on win32 the spawn raised ENOENT and G2
 *  was reported as a FAILURE on every run — permanently, from the day it was
 *  written — while macOS/Linux stayed green. A cross-platform guard that only
 *  guards one platform is worse than no guard: the red is noise nobody can
 *  clear, so the whole `npm run guard` gate gets ignored.
 *
 *  Fix without losing the single-owner rule: keep the shell scanner as the one
 *  owner of the marker class, but locate a usable shell first. Git for Windows
 *  always bundles a real POSIX shell, so derive its install root from
 *  `git --exec-path` instead of hardcoding a drive path.
 *
 *  Returns the shell command string, or null when nothing runs. */
function resolvePosixShell() {
  if (resolvePosixShell._cache !== undefined) return resolvePosixShell._cache;

  const candidates = [];
  if (process.platform === "win32") {
    const gitExec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
    if (!gitExec.error && gitExec.status === 0 && gitExec.stdout) {
      // <git>/mingw64/libexec/git-core  ->  <git>
      const gitRoot = path.resolve(gitExec.stdout.trim().replace(/[\\/]+$/, ""), "..", "..", "..");
      candidates.push(path.join(gitRoot, "usr", "bin", "sh.exe"));
      candidates.push(path.join(gitRoot, "bin", "bash.exe"));
      candidates.push(path.join(gitRoot, "usr", "bin", "bash.exe"));
    }
    if (process.env.ProgramFiles) {
      candidates.push(path.join(process.env.ProgramFiles, "Git", "usr", "bin", "sh.exe"));
      candidates.push(path.join(process.env.ProgramFiles, "Git", "bin", "bash.exe"));
    }
    // Last resort: anything on PATH. NOTE: C:\Windows\system32\bash.exe is
    // WSL and is NOT a drop-in (different filesystem view), but a real `sh`
    // on PATH from a POSIX toolchain is fine — the probe below decides.
    candidates.push("sh", "bash");
  } else {
    candidates.push("sh", "bash");
  }

  for (const cand of candidates) {
    if (cand.includes("/") || cand.includes("\\")) {
      if (!fs.existsSync(cand)) continue;
    }
    const probe = spawnSync(cand, ["-c", "exit 0"], { encoding: "utf8" });
    if (!probe.error && probe.status === 0) {
      resolvePosixShell._cache = cand;
      return cand;
    }
  }
  resolvePosixShell._cache = null;
  return null;
}

/** Hands the conflict-marker class to the shell scanner (single owner).
 *  Returns true when it produced the G2 record; false ONLY when there is no
 *  git work tree to scan against, so the node walk below can still cover
 *  exported trees (tarball). Every other outcome — spawn error, scanner crash,
 *  markers found — is recorded as a FAILURE, never a silent green. */
function runSharedMarkerScan() {
  const probe = spawnSync("git", ["rev-parse", "--git-dir"], { cwd: ROOT, encoding: "utf8" });
  if (probe.error || probe.status !== 0) return false;

  // Windows has no `sh` on PATH — resolve a real one (git-bundled) instead of
  // failing the gate on every run. A missing shell is still a FAILURE: refusing
  // to report "clean" for a check that never executed (see preflight-markers.sh).
  const shell = resolvePosixShell();
  if (!shell) {
    record(
      "G2",
      "unresolved conflict markers",
      "fail",
      `shared scanner could not be executed: no POSIX shell found (tried sh, bash, git-bundled sh) on ${process.platform}`,
    );
    return true;
  }

  // Git's sh chokes on unescaped backslashes in argv — hand it a POSIX-style path.
  const scriptPath = process.platform === "win32" ? G2_PREFLIGHT.replace(/\\/g, "/") : G2_PREFLIGHT;

  // DO NOT touch PATH here. Tried prefixing <git>/usr/bin so the scanner's
  // head/sed would resolve — MSYS mangles a Windows ';' PATH into an unusable
  // one, `git` disappears from the child shell, and preflight-markers.sh then
  // takes its "not a git work tree" branch: G2 printed a confident green with
  // conflict markers sitting in the index. Measured, not theorised. The scanner
  // now uses no external tools for its report, so the inherited env is enough.
  const run = spawnSync(shell, [scriptPath], { cwd: ROOT, encoding: "utf8" });
  if (run.error) {
    record(
      "G2",
      "unresolved conflict markers",
      "fail",
      `shared scanner could not be executed (${run.error.code || "spawn error"}): ${scriptPath} (shell: ${shell})`,
    );
    return true;
  }
  if (run.status === 0) {
    record(
      "G2",
      "unresolved conflict markers",
      "pass",
      "tracked tree clean (single owner: scripts/guards/preflight-markers.sh)",
    );
    return true;
  }
  const detail = `${run.stdout || ""}${run.stderr || ""}`
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.length)
    .slice(0, 25)
    .map((l) => `      ${l}`)
    .join("\n");
  record("G2", "unresolved conflict markers", "fail", `shared scanner exited ${run.status}:\n${detail}`);
  return true;
}

function guardConflictMarkers() {
  // SINGLE OWNER (2026-11-09 03:24 tick). The marker class is owned by
  // scripts/guards/preflight-markers.sh — pure shell, zero node. G2 used to
  // keep its own copy of the scan, and that copy could not see four real
  // classes: .yml/.yaml (every .github/workflows file), extensionless hooks
  // (.husky/pre-commit, .husky/pre-push), any dot-directory, and diff3
  // `|||||||`. It also could never report a conflicted ROOT package.json
  // (Node dies with ERR_INVALID_PACKAGE_CONFIG before any guard runs).
  // Two owners of one class = guaranteed drift, so `npm run guard` and CI
  // (sync-check.yml runs this very file) stayed blind while the hook gate was
  // green. Now node only REPORTS what the shell layer finds. The walk below is
  // kept solely as the non-git fallback.
  if (runSharedMarkerScan()) return;

  const files = [];
  const scanG2 = (d) => {
    let es;
    try {
      es = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name.startsWith(".")) continue;
        scanG2(p);
      } else if (G2_SCAN_EXTS.has(path.extname(e.name))) {
        files.push(p);
      }
    }
  };
  // Rooted at ROOT on purpose (same lesson as G3 #2): narrowing this back to
  // src/ hides package-level and build-step files, which are the fatal ones.
  scanG2(ROOT);

  const hits = [];
  const marker = /^(<{7}|={7}|>{7})(\s|$)/;
  for (const f of files) {
    let src;
    try {
      src = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    const lines = src.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (marker.test(lines[i])) {
        hits.push(`${rel(f)}:${i + 1}`);
        break;
      }
    }
  }

  if (hits.length) {
    record(
      "G2",
      "unresolved conflict markers",
      "fail",
      `${hits.length} file(s) contain <<<<<<< / ======= / >>>>>>> :\n` +
        hits.map((h) => `      ${h}`).join("\n"),
    );
  } else {
    record("G2", "unresolved conflict markers", "pass", `${files.length} files clean`);
  }
}

// ---------- G3: UTF-8 BOM ------------------------------------------

// SCOPE FIX (2026-11-09): G3 used to walk src/renderer only (+ src/preload.js)
// and test `.html|.js|.css`. Measured on this repo: 200 files scanned, while
// src/** *.html|js|cjs|json|css is 2610 files — so 92% of the tree, including
// every .json, was never checked at all. A BOM in .json is the worst case,
// because nothing on the read paths this repo uses strips it. Verified here:
//   JSON.parse(fs.readFileSync(p, "utf8")) -> throws
//   "Unexpected token '\uFEFF' ... is not valid JSON"
// That is exactly the failure class already recorded in
// src/tests/unit/ame-v2-wave0.test.js ("PowerShell BOM killed JSON.parse →
// whole queue"). A guard that reports "200 files clean" while the fatal class
// is out of scope is worse than no guard: it launders a false green.
const G3_SCAN_EXTS = new Set([".html", ".js", ".cjs", ".json", ".css"]);

// A BOM in a JS/CJS file is survivable at load time — Node strips it before
// compiling. Verified 2026-11-09 with a BOM-prefixed module: require() returns
// the module and `node --check` exits 0. Everything else (.json/.html/.css) has
// no such stripping on our read paths, so a BOM there fails outright.
const G3_BOM_TOLERATED_EXTS = new Set([".js", ".cjs"]);

/** Files that ALREADY carried a BOM when the scope was widened (2026-11-09).
 *  All 36 are .js, so they are survivable — but they are RATCHETED, not
 *  blessed: the list may only shrink. Removing an entry means that file was
 *  fixed; adding one means you are introducing a regression. Cleaning these 36
 *  is a separate, human-approved change (it touches production files).
 *  Regenerate the checked-in list with:
 *    node scripts/guards/index.js --json | ...   (G3 detail prints the count)
 */
const G3_KNOWN_BOM = new Set([
  // C777 Lane C (2026-11-09): the 36 pre-existing BOMs are now CLEARED — every
  // file below had its leading EF BB BF stripped byte-exactly (backup kept at
  // /tmp/bom-backup during the pass, `node --check` 0/36 failed). The ratchet is
  // therefore empty by design: any BOM from here on is a NEW regression and must
  // fail the guard outright. Do not add entries back — strip the BOM instead.
]);

function guardBom() {
  const targets = [];
  const scan = (d) => {
    let es;
    try {
      es = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name.startsWith(".")) continue;
        scan(p);
      } else if (G3_SCAN_EXTS.has(path.extname(e.name))) {
        targets.push(p);
      }
    }
  };
  // SCOPE FIX #2 (2026-11-09): the first widening still rooted the walk at src/.
  // Measured here: src/** = 2610 candidate files, whole repo minus node_modules
  // and dot-dirs = 2990 — and the 380 files OUTSIDE src/ are exactly the ones
  // whose BOM breaks tooling before any app code runs: package.json (npm /
  // electron-builder), scripts/** (every guard + build step), tests/ and
  // evals/ fixtures. Cost measured on this repo: 380 extra files, **0 extra
  // BOM hits** (whole tree = the same 36 .js, all under src/), so widening
  // costs nothing today and closes the class instead of auditing 87% of it.
  // The walk skips node_modules and dot-dirs by name; add any future generated
  // output dir to that skip list, do NOT narrow the root back to src/.
  scan(ROOT);

  const startsWithBom = (f) => {
    try {
      const fd = fs.openSync(f, "r");
      const buf = Buffer.alloc(3);
      const n = fs.readSync(fd, buf, 0, 3, 0);
      fs.closeSync(fd);
      return n === 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    } catch {
      return false;
    }
  };

  const hits = [];
  const ratcheted = [];
  for (const f of targets) {
    if (!startsWithBom(f)) continue;
    const r = rel(f);
    if (G3_BOM_TOLERATED_EXTS.has(path.extname(f)) && G3_KNOWN_BOM.has(r)) {
      ratcheted.push(r);
    } else if (G3_BOM_TOLERATED_EXTS.has(path.extname(f))) {
      hits.push(`${r}   (new BOM — not in the G3 ratchet)`);
    } else {
      hits.push(`${r}   (BOM in ${path.extname(f)} is never stripped)`);
    }
  }

  // A ratchet with stale entries stops ratcheting: fixed files must be removed
  // from the list, otherwise the list slowly becomes "whatever exists today".
  const seen = new Set(ratcheted);
  const stale = [...G3_KNOWN_BOM].filter((r) => !seen.has(r)).sort();

  if (hits.length) {
    record(
      "G3",
      "UTF-8 BOM present",
      "fail",
      `${targets.length} files scanned; ${hits.length} file(s) must not start with a BOM — ` +
        `JSON.parse throws on a BOM and Electron loadFile may fail:\n` +
        hits.map((h) => `      ${h}`).join("\n"),
    );
  } else if (stale.length) {
    record(
      "G3",
      "UTF-8 BOM present",
      "warn",
      `${targets.length} files scanned; ${ratcheted.length} ratcheted; ${stale.length} ratchet ` +
        `entr(ies) no longer carry a BOM — delete them from G3_KNOWN_BOM:\n` +
        stale.map((s) => `      ${s}`).join("\n"),
    );
  } else {
    record(
      "G3",
      "UTF-8 BOM present",
      "pass",
      `${targets.length} files scanned; ${ratcheted.length} ratcheted pre-existing (.js/.cjs only)`,
    );
  }
}

// ---------- G4: duplicate top-level renderer declarations -----------

/** Parse a renderer file as a standalone program. Returns null when it is not
 *  one (fragment / deliberate syntax-error fixture) so G4 can fall back instead
 *  of silently skipping the file. acorn is a declared devDependency. */
let _acorn = null;
function parseScript(src) {
  if (_acorn === null) {
    try {
      _acorn = require("acorn");
    } catch {
      _acorn = false;
    }
  }
  if (!_acorn) return null;
  for (const sourceType of ["script", "module"]) {
    try {
      return _acorn.parse(src, {
        ecmaVersion: "latest",
        sourceType,
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        allowHashBang: true,
      });
    } catch {
      /* try the next source type */
    }
  }
  return null;
}

/** Names bound at PROGRAM top level (not nested in any block/function).
 *  Only what G4 cares about: classic-script top-level let/const/class throw on
 *  re-declaration across files, and function/var silently overwrite. */
function topLevelDeclNames(ast) {
  const out = [];
  for (const node of ast.body || []) {
    if (
      (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") &&
      node.id
    ) {
      out.push(node.id.name);
    } else if (node.type === "VariableDeclaration") {
      for (const d of node.declarations || []) {
        if (d.id && d.id.type === "Identifier") out.push(d.id.name);
      }
    }
  }
  return out;
}

function guardDuplicateGlobals() {
  const DIR = path.join(SRC, "renderer", "js");
  const files = walkJs(DIR);
  if (!files.length) {
    record("G4", "duplicate top-level declarations", "pass", "no renderer/js dir");
    return;
  }

  const decl = new Map();
  // [AME 2026-11-09] Renderer files are extracted from inline <script> blocks in
  // index.html and keep that block's indentation (6 spaces today), so a column-0
  // regex anchor matched NOTHING in them: G4 printed "151 files clean" while 11
  // real top-level duplicates existed (they surfaced the instant `biome format`
  // dedented the files). A base-indent heuristic was tried and measured WRONG
  // (10 of 11 still missed) because these files also contain column-0 lines such
  // as `})();`, collapsing the detected base to 0. So parse instead of guess —
  // acorn is already a declared devDependency (^8.16.0) and every renderer file
  // parses standalone.
  const unparsed = [];
  const RE_FALLBACK = /^(?:const|let|var|function|async function|class)\s+([A-Za-z_$][\w$]*)/;
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    const ast = parseScript(src);
    if (ast) {
      for (const name of topLevelDeclNames(ast)) {
        if (!decl.has(name)) decl.set(name, new Set());
        decl.get(name).add(path.basename(f));
      }
      continue;
    }
    // Not a standalone program: keep the original (weaker) column-0 scan so the
    // file is never silently skipped, and name it in the report.
    unparsed.push(path.basename(f));
    for (const ln of stripComments(src).split("\n")) {
      const m = ln.match(RE_FALLBACK);
      if (!m) continue;
      if (!decl.has(m[1])) decl.set(m[1], new Set());
      decl.get(m[1]).add(path.basename(f));
    }
  }

  const dups = [...decl.entries()].filter(([, s]) => s.size > 1);
  const fresh = dups.filter(([n]) => !G4_KNOWN_DUPLICATES.has(n));
  const stale = [...G4_KNOWN_DUPLICATES].filter((n) => !dups.some(([d]) => d === n));
  const ratchetNote =
    ` (${dups.length} ratcheted pre-existing, ${G4_KNOWN_DUPLICATES.size} listed)` +
    (stale.length ? ` — STALE entries, deduped? remove: ${stale.join(", ")}` : "") +
    (unparsed.length ? ` [fallback line-scan: ${unparsed.join(", ")}]` : "");
  if (fresh.length) {
    record(
      "G4",
      "duplicate top-level declarations",
      "fail",
      `${fresh.length} NEW identifier(s) declared in more than one renderer file — ` +
        `the later file silently wins and the earlier definition becomes dead code:\n` +
        fresh.map(([n, s]) => `      ${n}  ->  ${[...s].join(", ")}`).join("\n") +
        ratchetNote,
    );
  } else {
    record(
      "G4",
      "duplicate top-level declarations",
      "pass",
      `${files.length} files clean${dups.length || unparsed.length ? ratchetNote : ""}`,
    );
  }
}

// Ratchet, NOT a whitelist. These duplicates predate AST-based G4 (2026-11-09) and
// are individually harmless today (byte-identical bodies, or a deliberate
// `window.x = x` last-wins override), but they are real dead code the moment the
// two copies diverge — the earlier one is overwritten by load order (index.html
// loads personality-settings.js before settings-loaders.js). G4 must never grow
// this set. If a pair is deduped, delete its entry here in the same commit so the
// ratchet keeps tightening.
const G4_KNOWN_DUPLICATES = new Set([
  "pickAvatar",
  "_escHtml",
  "_confirmResolve",
  "_yoyConfirm",
  "removeDevice",
  "insertEmoji",
  "flashKeySaved",
  "_escapeHTML",
  "updateResponseLangVisibility",
  "updateSliderLabel",
  "initSliderLabels",
]);

// ---------- G5: dead / blocked IPC channels -------------------------

/** Remove full-line comments so a doc example of `ipcMain.handle(...)` never
 *  registers a channel. Inline code is left untouched. */
function stripDocComments(source) {
  const out = [];
  let inBlock = false;
  for (const ln of source.split("\n")) {
    const t = ln.trim();
    if (inBlock) {
      if (t.includes("*/")) inBlock = false;
      out.push("");
      continue;
    }
    if (t.startsWith("/*")) {
      if (!t.includes("*/")) inBlock = true;
      out.push("");
      continue;
    }
    if (t.startsWith("*") || t.startsWith("//")) {
      out.push("");
      continue;
    }
    out.push(ln);
  }
  return out.join("\n");
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when the acorn dependency can be required. Absent acorn is not an
 *  error state of the source — it is this script running in a bare fixture
 *  repo (scripts/guards/index.js copied in without package.json deps), the
 *  exact shape every guard positive control builds. */
function acornAvailable() {
  try {
    require.resolve("acorn");
    return true;
  } catch {
    return false;
  }
}

/** Fallback array-literal reader for the acorn-less (fixture) environment —
 *  same conservative shape as the dup-detector's line-scan: comments stripped
 *  first, whole quoted-string elements only, and null the moment anything
 *  inside the brackets is not provably a plain string element. null keeps the
 *  call-site contract: "not evidence", never "empty". */
function scanArrayLiteralStringsFallback(src, name) {
  const stripped = stripDocComments(src);
  const m = new RegExp(
    "(?:const|let|var)\\s+" + escapeRe(name) + "\\s*=\\s*(?:Object\\.freeze\\s*\\(\\s*)?\\[",
  ).exec(stripped);
  if (!m) return []; // no such declaration — absent, not broken
  let i = stripped.indexOf("[", m.index);
  const out = [];
  let seenElement = false;
  i++;
  for (;;) {
    while (i < stripped.length && /\s/.test(stripped[i])) i++;
    if (i >= stripped.length) return null; // ran off the end — not evidence
    const c = stripped[i];
    if (c === "]") return out; // closed cleanly
    if (c === ",") {
      if (!seenElement) return null; // leading/doubled comma — not a plain list
      seenElement = false;
      i++;
      continue;
    }
    if (c !== '"' && c !== "'") return null; // element is not a quoted string
    const q = c;
    let j = i + 1;
    let val = "";
    for (;;) {
      if (j >= stripped.length) return null; // unterminated string
      const d = stripped[j];
      if (d === "\\") {
        const n = stripped[j + 1];
        if (n === undefined) return null;
        val += n === "n" ? "\n" : n === "t" ? "\t" : n;
        j += 2;
        continue;
      }
      if (d === q) break;
      val += d;
      j++;
    }
    out.push(val);
    seenElement = true;
    i = j + 1;
  }
}

/** String elements of every `const NAME = [...]` (or `Object.freeze([...])`) in
 *  src, read from the AST — or null when src does not parse or an element is not
 *  a plain string literal. null means "not evidence", never "empty": a computed
 *  array is not proof that a channel is absent.
 *
 *  [2026-11-16] Single owner for array-literal reads. Three hand-rolled parsers
 *  used to do this job and ALL THREE stopped at the FIRST "]": G5's non-greedy
 *  `const _wl = [([\s\S]*?)]`, findArrayLiteral's `[^\]]*`, and parseStringList's
 *  quote scan (which also read comment text as if it were elements). Measured on
 *  src/preload.js: putting `[see #3358]` in an allowlist comment cut the
 *  whitelist 59 -> 51 and dropped all 8 topic:* channels, so G5 reported "8
 *  renderer call(s) blocked" — a comment changed a guard verdict, and a comment
 *  trim read as a code regression. Comments are invisible to an AST by
 *  construction, so brackets and quotes inside them cannot matter, and neither
 *  can their presence or absence. */
function arrayLiteralStrings(src, name) {
  const ast = parseScript(src);
  if (!ast) {
    // [2026-11-16 silent-cycle fix] parseScript is null EITHER because acorn
    // is missing (this file was copied into a bare fixture repo — the shape
    // every w356/w357/w358 positive control builds) OR because the source
    // genuinely does not parse. Before the single-owner rewrite these readers
    // were hand-rolled regexes that worked without acorn, so fixtures kept
    // proving the guard could go RED. AST-only reading silently downgraded all
    // of them: every _wl read returned null -> wlUnparsed -> G5 demoted to a
    // single warn + early return -> G5b/G5c/G5d never ran at all (12 positive
    // controls went green on real violations — measured 1658, 1711, 1718, 1724).
    // Distinguish the two null cases: unparseable source stays fail-closed
    // (null = "not evidence"); missing acorn falls back to the same class of
    // conservative line-scan the L702 dup-detector already uses — comments
    // stripped, only whole quoted-string elements count, any element we cannot
    // prove returns null. A real tree (acorn declared in package.json) is
    // byte-identical in behavior: the fallback never runs there.
    if (!acornAvailable()) return scanArrayLiteralStringsFallback(src, name);
    return null;
  }
  const out = [];
  let seen = 0;
  let opaque = false;
  const visit = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.type === "VariableDeclarator" && n.id && n.id.name === name) {
      const init =
        n.init && n.init.type === "CallExpression" && n.init.arguments.length === 1
          ? n.init.arguments[0] // Object.freeze([...])
          : n.init;
      if (init && init.type === "ArrayExpression") {
        seen++;
        for (const el of init.elements) {
          if (el && el.type === "Literal" && typeof el.value === "string") out.push(el.value);
          else opaque = true;
        }
      }
    }
    for (const k in n) {
      const v = n[k];
      if (Array.isArray(v)) for (const c of v) visit(c);
      else if (v && typeof v === "object") visit(v);
    }
  };
  visit(ast);
  if (!seen) return []; // no such declaration in this file — absent, not broken
  return opaque ? null : out; // an element we cannot prove -> not evidence
}

function resolveRequireFile(fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const cand of [base, base + ".js", path.join(base, "index.js")]) {
    try {
      if (fs.statSync(cand).isFile()) return cand;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/** Resolve the string array behind a name: local literal, or destructured
 *  `const { NAME } = require("./x.js")` in another source file. */
function resolveListName(name, file, src, seen = new Set()) {
  const local = arrayLiteralStrings(src, name);
  if (local && local.length) return local;
  const key = file + "::" + name;
  if (seen.has(key)) return null;
  seen.add(key);
  const re = /const\s*\{([^}]*)\}\s*=\s*require\(\s*["']([^"']+)["']\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    const imported = m[1].split(",").map((s) => s.trim().split(":")[0].trim());
    if (!imported.includes(name)) continue;
    const target = resolveRequireFile(file, m[2]);
    if (!target) continue;
    let targetSrc;
    try {
      targetSrc = stripDocComments(fs.readFileSync(target, "utf8"));
    } catch {
      continue;
    }
    const arr = resolveListName(name, target, targetSrc, seen);
    if (arr) return arr;
  }
  return null;
}

/** The array a `for (const v of LIST)` loop walks, or null if unresolvable. */
function resolveLoopList(varName, file, src) {
  const re = new RegExp(
    "for\\s*\\(\\s*(?:const|let|var)\\s+" + escapeRe(varName) + "\\s+of\\s+([A-Za-z_$][\\w$]*)\\s*\\)",
  );
  const m = re.exec(src);
  if (!m) return null;
  return resolveListName(m[1], file, src);
}

/** Names of local helpers whose body wraps `ipcMain.handle(channel, ...)`. */
function wrapperHelperNames(src) {
  const names = new Set();
  const re = /ipcMain\.(?:handle|on|handleOnce)\(\s*([A-Za-z_$][\w$]*)\s*,/g;
  let m;
  while ((m = re.exec(src))) {
    const param = escapeRe(m[1]);
    const before = src.slice(Math.max(0, m.index - 6000), m.index);
    const patterns = [
      new RegExp("(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*\\(?\\s*" + param + "\\s*[,)]", "g"),
      new RegExp("function\\s+([A-Za-z_$][\\w$]*)\\s*\\(\\s*" + param + "\\s*[,)]", "g"),
    ];
    for (const p of patterns) {
      let pm;
      let last = null;
      while ((pm = p.exec(before))) last = pm[1];
      if (last) names.add(last);
    }
  }
  return names;
}

/** Line-scoped ranges of `"…"` / `'…'` string literals. A quoted string that
 *  never closes on its own line (a stray apostrophe in a trailing comment) is
 *  NOT treated as a string, so a sloppy quote can never hide real code. */
function inlineStringRanges(src) {
  const ranges = [];
  let lineStart = 0;
  while (lineStart <= src.length) {
    let lineEnd = src.indexOf("\n", lineStart);
    if (lineEnd < 0) lineEnd = src.length;
    const line = src.slice(lineStart, lineEnd);
    for (let i = 0; i < line.length; i++) {
      const q = line[i];
      if (q !== '"' && q !== "'") continue;
      const prev = i === 0 ? "" : line[i - 1];
      if (/[\w$]/.test(prev) || prev === "\\") continue; // don't / can't / escaped
      let j = i + 1;
      let closed = -1;
      while (j < line.length) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === q) {
          closed = j;
          break;
        }
        j++;
      }
      if (closed < 0) break; // unterminated on this line — assume it is prose
      ranges.push([lineStart + i, lineStart + closed]);
      i = closed;
    }
    if (lineEnd === src.length) break;
    lineStart = lineEnd + 1;
  }
  return ranges;
}

function inAnyRange(ranges, idx) {
  for (const [s, e] of ranges) {
    if (idx > s && idx < e) return true;
    if (s > idx) return false; // ranges are appended in ascending order
  }
  return false;
}

/**
 * [P3-152] A literal-only scan called five LIVE bridges dead: the social
 * sign-in channels are registered through a template literal over
 * SOCIAL_PROVIDERS, and the referral bridge registers through a local
 * `handle(channel, fn)` wrapper. Reporting live code as dead is how a
 * "clean up dead code" pass deletes working IPC, so resolve both shapes.
 *
 * @returns {{handled:Set<string>, unresolved:Array<{label:string,prefix:string,suffix:string}>}}
 *   `unresolved` holds registration sites we could not resolve statically —
 *   their channels must be reported as UNPROVEN, never as dead.
 */
function collectHandledChannels(files) {
  const handled = new Set();
  const unresolved = [];
  for (const f of files) {
    let src;
    try {
      src = stripDocComments(fs.readFileSync(f, "utf8"));
    } catch {
      continue;
    }
    if (!src.includes("ipcMain.")) continue;
    // A registration written inside a quoted string is a FIXTURE, not a
    // registration (a test that asserts on guard behaviour, a doc snippet).
    // Counting it as handled is how this guard hid a real dead bridge before.
    const quoted = inlineStringRanges(src);
    const isCode = (idx) => !inAnyRange(quoted, idx);

    // (a) direct literal registration — the original scan, unchanged
    const reDirect = /ipcMain\.(?:handle|on|handleOnce)\(\s*["']([^"']+)["']/g;
    let m;
    while ((m = reDirect.exec(src))) {
      if (isCode(m.index)) handled.add(m[1]);
    }

    // (b) template-literal registration driven by a resolvable list
    const reTpl = /ipcMain\.(?:handle|on|handleOnce)\(\s*`([^`]*)`/g;
    while ((m = reTpl.exec(src))) {
      if (!isCode(m.index)) continue;
      const body = m[1];
      const holes = body.match(/\$\{[^}]*\}/g) || [];
      const idents = holes.map((h) => h.slice(2, -1).trim());
      const parts = body.split(/\$\{[^}]*\}/);
      const label = `${path.relative(ROOT, f)}: \`${body}\``;
      if (idents.length !== 1 || !/^[A-Za-z_$][\w$]*$/.test(idents[0])) {
        unresolved.push({ label, prefix: parts[0] || "", suffix: parts[parts.length - 1] || "" });
        continue;
      }
      const list = resolveLoopList(idents[0], f, src);
      if (!list) {
        unresolved.push({
          label: `${label} (list for "${idents[0]}" not statically resolvable)`,
          prefix: parts[0] || "",
          suffix: parts[1] || "",
        });
        continue;
      }
      for (const v of list) handled.add(parts[0] + v + (parts[1] || ""));
    }

    // (c) local helper that wraps ipcMain.handle(channel, ...)
    for (const helper of wrapperHelperNames(src)) {
      const reCall = new RegExp(escapeRe(helper) + "\\(\\s*[\"']([^\"']+)[\"']", "g");
      let cm;
      while ((cm = reCall.exec(src))) {
        if (isCode(cm.index)) handled.add(cm[1]);
      }
    }
  }
  return { handled, unresolved };
}

function guardIpcChannels() {
  // [AME Cycle 18] preload may require sibling part files under src/preload-parts/.
  // Scan preload.js + all parts so exposed-channel coverage never silently degrades.
  const preloadPaths = [path.join(SRC, "preload.js")];
  try {
    for (const e of fs.readdirSync(path.join(SRC, "preload-parts"), { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith(".js")) {
        preloadPaths.push(path.join(SRC, "preload-parts", e.name));
      }
    }
  } catch {
    /* no parts dir — preload.js only */
  }
  let preloadSrc = "";
  try {
    preloadSrc = preloadPaths.map((p) => fs.readFileSync(p, "utf8")).join("\n");
  } catch {
    record("G5", "dead / blocked IPC channels", "warn", "preload.js not found");
    return;
  }

  // 1. channels the preload exposes to the renderer
  const exposed = new Set();
  const reInvoke = /ipcRenderer\.invoke\(\s*["']([^"']+)["']/g;
  let m;
  while ((m = reInvoke.exec(preloadSrc))) exposed.add(m[1]);

  // 2. the generic invoke() allowlist (const _wl = [ ... ]) — read per file from
  // the AST (arrayLiteralStrings), never from a bracket regex: a bracket in a
  // comment used to truncate the array and turn a tidy-up into a guard failure.
  const whitelist = new Set();
  let wlUnparsed = false;
  for (const p of preloadPaths) {
    const wl = arrayLiteralStrings(fs.readFileSync(p, "utf8"), "_wl");
    if (wl) for (const ch of wl) whitelist.add(ch);
    else wlUnparsed = true;
  }
  if (wlUnparsed) {
    // Loud, not silent: an unread allowlist means the blocked check below proves
    // nothing, so report that instead of passing on an empty set.
    record(
      "G5",
      "dead / blocked IPC channels",
      "warn",
      "invoke allowlist unparsed in a preload file — G5 cannot verify blocked channels",
    );
    return;
  }

  // 3. channels the renderer actually calls through YOY.invoke(...)
  const called = new Map();
  for (const f of walkJs(path.join(SRC, "renderer"))) {
    const src = stripComments(fs.readFileSync(f, "utf8"));
    // [2026-11-09 02:46] Charset was `[a-z0-9:_-]`: no dot, no slash. Every
    // dotted channel (`sc.scan`, `sc.getConfig`, …) was therefore INVISIBLE to
    // this scan, so `called` never held them and the whitelist check below
    // could not fire for them. Measured: 5 real renderer calls in
    // connect-tab.js missing. Widened to the characters channel names actually
    // use; a non-matching `invoke("...")` simply lands in `called` and is only
    // reported when preload can neither whitelist nor expose it.
    const re = /invoke\(\s*["']([A-Za-z0-9_.:/-]+)["']/g;
    let cm;
    while ((cm = re.exec(src))) {
      if (!called.has(cm[1])) called.set(cm[1], path.basename(f));
    }
  }
  // index.html inline script
  try {
    const html = fs.readFileSync(path.join(SRC, "renderer", "index.html"), "utf8");
    // Same charset fix as the renderer walk above (see note there).
    const re = /invoke\(\s*["']([A-Za-z0-9_.:/-]+)["']/g;
    let hm;
    while ((hm = re.exec(html))) {
      if (!called.has(hm[1])) called.set(hm[1], "index.html");
    }
  } catch {
    /* ignore */
  }

  // 4. channels main.js actually registers (literal + resolvable dynamic)
  const { handled, unresolved } = collectHandledChannels(walkJs(SRC));

  // A. renderer calls a channel the whitelist does not allow -> silent no-op
  const blocked = [];
  if (whitelist.size) {
    for (const [ch, file] of called) {
      if (!whitelist.has(ch) && !exposed.has(ch)) blocked.push(`${ch}  (called from ${file})`);
    }
  }

  // B. preload exposes a channel nothing handles -> dead bridge.
  //    A channel framed by an UNRESOLVED dynamic registration is unproven, not
  //    dead: it goes to G5c so nobody deletes a bridge we merely can't parse.
  const dead = [];
  const unproven = [];
  for (const ch of exposed) {
    if (handled.has(ch) || called.has(ch)) continue;
    const frame = unresolved.find(
      (u) =>
        ch.startsWith(u.prefix) &&
        ch.endsWith(u.suffix || "") &&
        ch.length > u.prefix.length + (u.suffix || "").length,
    );
    if (frame) unproven.push(`${ch}  (could match ${frame.label})`);
    else dead.push(ch);
  }

  // C. [W358] renderer calls a channel the transport CAN deliver (preload
  //    exposes it, or the invoke whitelist allows it) but main NEVER registers a
  //    handler. Both existing checks miss it, so it used to report `pass`:
  //      - G5's blocked check is satisfied because preload does deliver it;
  //      - G5b's dead check skips it (`called.has(ch)` -> continue) on the
  //        assumption "a call implies a handler". That assumption is the bug:
  //        the call resolves, the promise resolves, nothing happens — a silent
  //        no-op that looks perfectly clean in CI.
  //    Framed by an unresolvable dynamic registration -> unproven (G5c), never
  //    reported as unhandled: we cannot prove the handler is missing.
  const unhandled = [];
  for (const [ch, file] of called) {
    if (handled.has(ch)) continue;
    if (!exposed.has(ch) && !whitelist.has(ch)) continue; // blocked is G5's finding
    const frame = unresolved.find(
      (u) =>
        ch.startsWith(u.prefix) &&
        ch.endsWith(u.suffix || "") &&
        ch.length > u.prefix.length + (u.suffix || "").length,
    );
    if (frame) unproven.push(`${ch}  (called from ${file}; could match ${frame.label})`);
    else unhandled.push(`${ch}  (called from ${file})`);
  }

  if (blocked.length) {
    record(
      "G5",
      "dead / blocked IPC channels",
      "fail",
      `${blocked.length} renderer call(s) blocked by the invoke whitelist:\n` +
        blocked.map((b) => `      ${b}`).join("\n"),
    );
  }
  if (dead.length) {
    record(
      "G5b",
      "dead preload bridges",
      "warn",
      `${dead.length} channel(s) exposed by preload but never handled or called:\n` +
        dead.map((d) => `      ${d}`).join("\n"),
    );
  }
  if (unhandled.length) {
    record(
      "G5d",
      "unhandled IPC channels",
      "warn",
      `${unhandled.length} channel(s) the renderer calls and the transport delivers, but main registers NO handler (silent no-op):\n` +
        unhandled.map((u) => `      ${u}`).join("\n"),
    );
  }
  if (unproven.length) {
    record(
      "G5c",
      "unproven IPC bridges",
      "warn",
      `${unproven.length} exposed channel(s) match a dynamic registration we cannot resolve — NOT proven dead, do not delete without checking:
` +
        unproven.map((u) => `      ${u}`).join("\n"),
    );
  }
  if (!blocked.length && !dead.length && !unproven.length && !unhandled.length) {
    record(
      "G5",
      "dead / blocked IPC channels",
      "pass",
      `${exposed.size} exposed / ${whitelist.size} whitelisted / ${handled.size} handled` +
        (unresolved.length ? ` / ${unresolved.length} dynamic site(s) resolved` : ""),
    );
  }
}

// ---------- G6: undeclared npm dependencies ------------------------

// Bare npm specifier shape: `name`, `@scope/name`, dots/dashes allowed, no
// spaces/parens/quotes (those come from string concatenation noise).
const NPM_SPEC_RE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;

// Character ranges covered by string literals. One pass per file so the
// per-require "is this inside a string?" check stays O(log n).
function stringRanges(src) {
  const ranges = [];
  let quote = null;
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) {
        ranges.push([start, i]);
        quote = null;
      }
    } else if (c === '"' || c === "'" || c === "`") {
      quote = c;
      start = i;
    }
  }
  if (quote) ranges.push([start, src.length]);
  return ranges;
}

function inRanges(ranges, idx) {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [s, e] = ranges[mid];
    if (idx < s) hi = mid - 1;
    else if (idx > e) lo = mid + 1;
    else return true;
  }
  return false;
}

function guardNpmDeps() {
  const pkgPath = path.join(ROOT, "package.json");
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  } catch {
    record("G6", "undeclared npm dependencies", "warn", "package.json unreadable");
    return;
  }
  const declared = new Set([
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
    ...Object.keys(pkg.optionalDependencies || {}),
  ]);
  const provided = new Set(["electron"]);
  let builtin = new Set();
  try {
    builtin = new Set(require("module").builtinModules);
  } catch {
    /* ignore */
  }

  const missing = new Map();
  const re = /require\(\s*["']([^.\"'][^\"']*)[\"']\s*\)/g;
  for (const f of walkJs(SRC)) {
    const src = stripComments(fs.readFileSync(f, "utf8"));
    const strings = stringRanges(src);
    let m;
    while ((m = re.exec(src))) {
      const spec = m[1];
      // [G6 2026-10-27] Two false-positive classes this guard used to report:
      //  (a) require('x') written INSIDE a string literal (fixture-writing tests,
      //      e.g. r142-boot-smoke writes "require('lodash')" into a temp file) —
      //      the outer require( sits inside a string, so skip it;
      //  (b) concatenation garbage captured by the loose regex, e.g.
      //      require(" + JSON.stringify(PART_F) + ") — reject anything that is
      //      not a plausible bare npm specifier shape.
      if (inRanges(strings, m.index)) continue;
      if (!NPM_SPEC_RE.test(spec)) continue;
      if (spec.startsWith("node:")) continue;
      const root = spec.startsWith("@")
        ? spec.split("/").slice(0, 2).join("/")
        : spec.split("/")[0];
      if (builtin.has(root) || provided.has(root) || declared.has(root)) continue;
      if (!missing.has(root)) missing.set(root, new Set());
      missing.get(root).add(path.basename(f));
    }
  }

  if (missing.size) {
    record(
      "G6",
      "undeclared npm dependencies",
      "warn",
      `${missing.size} module(s) required but NOT declared in package.json — ` +
        `works locally from node_modules, CRASHES on a fresh install:\n` +
        [...missing.entries()]
          .map(([k, v]) => `      ${k}  (used by ${[...v].slice(0, 3).join(", ")})`)
          .join("\n"),
    );
  } else {
    record("G6", "undeclared npm dependencies", "pass", `${declared.size} declared deps`);
  }
}

// ---------- G7: phantom window.* self-exports -----------------------
// A bare `window.X = X;` whose X is defined NOWHERE across the renderer
// is a guaranteed dead export (the W7 "saveAIAssistantSettings" incident:
// throws -> aborts the rest of that file's script -> cascade kills features).
// NOTE: static SCOPE analysis floods with false positives (files wrap code in
// DOMContentLoaded/IIFE so indent-6 defs are valid), so this guard intentionally
// only flags the reliable "defined nowhere" case. Nested-only regressions are
// covered by the runtime cross-check (typeof window[name]) in QA, not here.
function guardPhantomWindowExports() {
  const dir = path.join(SRC, "renderer", "js");
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith(".js"))
    : [];
  const defined = new Set();
  const collect = [
    /(?:^|\s|;|\{)function\s+([A-Za-z_$][\w$]*)/g,
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
    /([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function/g,
    /([A-Za-z_$][\w$]*)\s*=\s*\(/g,
  ];
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    for (const re of collect) { let m; while ((m = re.exec(src))) defined.add(m[1]); }
  }
  const violations = [];
  const re = /(^|[^.\w])window\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;/;
  const allow = /^(this|true|false|null|undefined|parent|top|self|location|name|status|length|opener|frames)$/;
  for (const f of files) {
    const lines = fs.readFileSync(path.join(dir, f), "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const noC = lines[i].replace(/\/\/.*$/, "");
      if (/typeof/.test(noC)) continue;
      const m = re.exec(noC);
      if (!m || m[2] !== m[3] || allow.test(m[3])) continue;
      if (!defined.has(m[3])) violations.push(rel(path.join(dir, f)) + ":" + (i + 1) + "  window." + m[2] + " = " + m[3] + ";");
    }
  }
  if (violations.length) {
    record("G7", "phantom window.* self-exports", "fail",
      violations.length + " bare export(s) reference an identifier defined NOWHERE (dead export -> throws -> cascade):\n" +
      violations.map((v) => "      " + v).join("\n"));
  } else {
    record("G7", "phantom window.* self-exports", "pass", files.length + " files, 0 phantom exports");
  }
}

// ---------- G8: a pinned part changed without its pin -----------------
// WHY (2026-11-23 00:50, after main went red THREE times in one night): #4400, #4403 and #4413 each edited a file that a
// byte/lineage pin guards, and each shipped without updating that pin. Every time the red surfaced later, in a different
// process (canary, daily full suite, or a person running vitest by chance). The rule that was violated is already written
// in those tests' headers ("declared delta, same commit"); what was missing was anything that ENFORCES it.
//
// The check is deliberately mechanical: if a pinned file is staged, at least one of its pin files must be staged too.
// It does not read the commit message (unavailable at pre-commit time in this repo) and it does not judge whether the
// delta is justified - a human still has to write the declaration. It only makes "I changed the pinned thing and forgot
// the pin" impossible to commit.
//
// Staged files come from lint-staged's convention (the guard runs with the repo root as cwd in pre-commit).
const PIN_OWNERS = [
  { part: "src/renderer/js/index-inline-stream-done.js", pins: ["src/tests/unit/r99-index-inline-stream-done-split.test.js"] },
  { part: "src/runtime/sdk/agent-helpers.js", pins: ["src/tests/unit/w1116-empty-catch-ratchet.test.js"] },
  { part: "src/chatroom/relay-pm-pipeline.js", pins: ["src/tests/unit/helpers/relay-host-geometry.js", "src/tests/unit/r62-pm-pipeline-tail-cut.test.js"] },
  { part: "src/chatroom/relay-pm-dispatch.js", pins: ["src/tests/unit/r64-pm-dispatch-mid-cut.test.js", "src/tests/unit/r65-pm-run-mid-cut.test.js"] },
  { part: "src/chatroom-init.js", pins: ["src/tests/unit/r70-chatroom-init.test.js"] },
  { part: "src/renderer/js/connect-tab.js", pins: ["src/tests/unit/_amendment-w64-connect-tab.js"] },
  { part: "src/renderer/js/api-keys-mgmt.js", pins: ["src/tests/unit/r208-api-keys-mgmt-split.test.js"] },
  // [2026-11-23 11:15] Added after it bit: #4447 edited index-tail.js (toggleAutoStart) and r23 G3 went red on main
  // because the tail is byte-compared and the new block was not declared. G8 existed precisely to catch this and stayed
  // silent, because the file was not in this list. A guard with an incomplete list is a guard that reports success.
  { part: "src/renderer/js/index-tail.js", pins: ["src/tests/unit/r23-index-tail-split.test.js"] },
  // [2026-11-23 12:05] The index-inline family is reverse-mapped byte-for-byte by r96/r97/r99 (and r23 for the tail). #4400,
  // #4413 and #4453 each edited one of these files without declaring it, and each time G8 stayed silent because the file
  // was not in this list - so the third occurrence turned main red for 30 minutes until it was reverted. A guard whose list
  // is incomplete reports success while the thing it guards breaks; these four entries are the list being completed.
  { part: "src/renderer/js/index-inline-1.js", pins: ["src/tests/unit/r96-index-inline-families-split.test.js", "src/tests/unit/r97-index-inline-footer-split.test.js", "src/tests/unit/r99-index-inline-stream-done-split.test.js"] },
  { part: "src/renderer/js/index-inline-families.js", pins: ["src/tests/unit/r96-index-inline-families-split.test.js"] },
  { part: "src/renderer/js/index-inline-footer.js", pins: ["src/tests/unit/r97-index-inline-footer-split.test.js"] },
  { part: "src/renderer/js/index-inline-stream-done.js", pins: ["src/tests/unit/r99-index-inline-stream-done-split.test.js"] },
  // [2026-11-23 19:10] Added after the THIRD same-day miss of this class, found by hand instead of by this guard:
  // #4480 (+26L in relay-init-wiring.js) and #4490 (+8L in relay.js) each merged without re-pinning, leaving
  // r87/r88/r89 + RELAY_HOST red on main from ~14:40 until this PR. Neither file was in this list, so G8 reported
  // pass the whole time — the same "a guard whose list is incomplete reports success" failure the entries above
  // describe twice already. relay.js is byte+line pinned via helpers/relay-host-geometry.js; relay-init-wiring.js
  // is line-pinned by r88 G3 and r89 G3.
  { part: "src/chatroom/relay.js", pins: ["src/tests/unit/helpers/relay-host-geometry.js", "src/tests/unit/r87-relay-receivemessage-family-split.test.js", "src/tests/unit/r88-relay-yar-delivery-wiring-split.test.js", "src/tests/unit/r89-relay-runtime-controllers-split.test.js"] },
  { part: "src/chatroom/relay-init-wiring.js", pins: ["src/tests/unit/r88-relay-yar-delivery-wiring-split.test.js", "src/tests/unit/r89-relay-runtime-controllers-split.test.js"] },
];

function stagedFiles() {
  try {
    const out = require("child_process").execSync("git diff --cached --name-only", {
      cwd: ROOT,
      encoding: "utf8",
    });
    return out.split("\n").map((f) => f.trim()).filter(Boolean);
  } catch (_e) {
    return null; // not a git context (unit tests, CI tarball) -> guard is silent, never a false red
  }
}

function guardPinnedParts() {
  const staged = stagedFiles();
  if (staged === null) {
    record("G8", "pinned part needs its pin", "warn", "not a git worktree — skipped");
    return;
  }
  const offenders = [];
  for (const { part, pins } of PIN_OWNERS) {
    if (!staged.includes(part)) continue;
    const pinStaged = pins.some((p) => staged.includes(p));
    if (!pinStaged) offenders.push(`${part}  ->  stage one of: ${pins.join(", ")}`);
  }
  if (offenders.length) {
    record(
      "G8",
      "pinned part needs its pin",
      "fail",
      "These files are guarded by a byte/lineage pin. Changing one without updating its pin turns main red " +
        "after the fact (tonight: #4400, #4403, #4413 — three times in one evening).\n" +
        offenders.join("\n") +
        "\nWrite the declared delta in the pin (why the bytes moved, which commit caused it) and stage it in the SAME commit.",
    );
    return;
  }
  record("G8", "pinned part needs its pin", "pass", `${PIN_OWNERS.length} pinned parts, 0 unpaired edits`);
}

// ---------- G9: empty-catch ceiling ---------------------------------
// Ledger 459 (2026-11-24). The per-file ceiling lives in the ratchet test
// src/tests/unit/w1116-empty-catch-ratchet.test.js, but a ratchet that only
// runs under vitest is a report: #4421 raised
// src/main/whenready-autoupdate.js to 2 empty catches (ceiling 1) and nothing
// stopped it. `.husky/pre-commit` calls the dedicated binary (0.6s, first
// layer); this G9 entry is the second layer for anything that runs the guard
// suite itself. Same audit(), same ceiling table, one owner.
function guardEmptyCatchCeiling() {
  let auditFn;
  try {
    ({ audit: auditFn } = require("./empty-catch-ratchet.js"));
  } catch (err) {
    record("G9", "empty-catch ceiling", "fail", `guard module unavailable: ${err.message}`);
    return;
  }
  let r;
  try {
    r = auditFn();
  } catch (err) {
    record("G9", "empty-catch ceiling", "fail", `audit threw: ${err.message}`);
    return;
  }
  if (r.ok) {
    record("G9", "empty-catch ceiling", "pass", `${r.total} sites / ${r.files} files (ceiling ${r.totalCeiling})`);
    return;
  }
  const lines = r.violations.map((v) => `${v.file}: ${v.actual} > ceiling ${v.ceiling}`);
  if (r.totalViolation) lines.push(`TREE TOTAL: ${r.totalViolation.actual} > ceiling ${r.totalViolation.ceiling}`);
  record("G9", "empty-catch ceiling", "fail", lines.join("\n"));
}

// ---------- run -----------------------------------------------------
// Only run when invoked as a CLI. `require()`-ing this file (unit tests) must
// not execute 7 guards over the whole tree.
function runAllGuards() {
  guardRequirePaths();
  guardConflictMarkers();
  guardBom();
  guardDuplicateGlobals();
  guardIpcChannels();
  guardNpmDeps();
  guardPhantomWindowExports();
  guardPinnedParts();
  guardEmptyCatchCeiling();

  if (AS_JSON) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    const icon = { pass: "✅", warn: "⚠️ ", fail: "🔴" };
    console.log("\n  YOY STRUCTURAL GUARDS\n  " + "─".repeat(52));
    for (const r of results) {
      console.log(`  ${icon[r.level] || "•"} ${r.id.padEnd(4)} ${r.name}`);
      console.log(`          ${r.detail.split("\n").join("\n          ")}`);
    }
    console.log("  " + "─".repeat(52));
  }

  const failed = results.filter((r) => r.level === "fail");
  if (failed.length) {
    console.error(`\n  ❌ ${failed.length} guard(s) FAILED — fix before committing.\n`);
    process.exit(1);
  }
  // [W356 2026-11-09] stdout must stay PURE JSON under --json. Measured before
  // this fix: `node scripts/guards/index.js --json | node -e JSON.parse` threw
  // "Unexpected non-whitespace character after JSON at position 1032" because
  // this human footer was printed to stdout AFTER the JSON array. The machine
  // interface is documented (see the G3 ratchet note: `--json | ...`), so a
  // consumer that pipes it into jq/JSON.parse got a hard crash — the classic
  // "claims a machine interface, provides prose" false-green. Human text goes
  // to stderr, which piping ignores.
  const footer = AS_JSON ? console.error : console.log;
  footer("\n  ✅ all guards passed\n");
}

if (require.main === module) {
  runAllGuards();
}

module.exports = {
  // test hooks — the CLI path above stays the only production consumer
  collectHandledChannels,
  guardIpcChannels,
  walkJs,
  results,
  SRC,
  ROOT,
};
