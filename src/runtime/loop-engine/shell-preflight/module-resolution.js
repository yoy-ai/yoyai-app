/**
 * shell-preflight/module-resolution.js — MODULE_NOT_FOUND hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
const { _normPath, _projectRootFromCmd } = require("./path-utils");

/**
 * The directory a command runs in: its `cd` prefix → opts.cwd → `fallback`.
 * ONE owner: both hint branches below measure a relative specifier against this
 * base, so two spellings would resolve the same path to two different files.
 */
function _rootForCmd(cmd, opts, fallback) {
  return _projectRootFromCmd(cmd) || (opts && typeof opts.cwd === "string" ? opts.cwd : null) || fallback;
}

// ───────────────────────────────────────────────────────────────────────────
// [P3-42 2026-10-28] A bare require resolves from the SCRIPT's folder upward,
// so a script outside the project cannot see <project>/node_modules — the `cd`
// prefix does not move that path. The measured rows and the live NODE_PATH
// proof have one owner: tests/unit/p3-42-module-resolution-hint.test.js.
// Hints only; execution path untouched.
function _missingModuleSpec(out) {
  const m = /Cannot find module '([^']+)'/.exec(String(out || ""));
  return m ? m[1] : null;
}

/** First absolute .js path in the require stack / first frame = the script. */
function _requireStackScript(out) {
  const s = String(out || "");
  const stack = /Require stack:\s*\n\s*-\s*(\/[^\s:]+\.(?:c|m)?js)/.exec(s);
  if (stack) return stack[1];
  const frame = /at Object\.<anonymous> \((\/[^\s:]+\.(?:c|m)?js):\d+:\d+\)/.exec(s);
  return frame ? frame[1] : null;
}

/**
 * Teach the ONE fact that resolves this failure: node's search path starts at
 * the script's folder, not the shell cwd. Returns null whenever the evidence is
 * ambiguous (no script path, script inside the project, unparsable cwd) so a
 * genuinely missing package still reads as missing.
 * @returns {string|null}
 */
function moduleResolutionHint(cmd, out, opts) {
  const probe = opts && typeof opts._probe === "function" ? opts._probe : null;
  const spec = _missingModuleSpec(out);
  if (!spec) return null;
  const script = _requireStackScript(out);
  const rawRoot = _rootForCmd(cmd, opts, null);
  if (!rawRoot) return null;
  const root = _normPath(rawRoot);
  if (!script) return _evalRelativeHint(cmd, spec, root);
  const scriptDir = _normPath(script).replace(/\/[^/]+$/, "") || "/";
  const scriptNorm = _normPath(script);
  if (spec.startsWith("./") || spec.startsWith("../")) {
    // [P3-195 2026-11-02] A relative require has exactly ONE correct home: the
    // folder of the file that names it. The P3-42 text also offered two paths
    // that cannot work — `save_file <root>/.tmp-x.js` (root, not the module's
    // folder) and `require("<root>" + spec)` (a path this function invented) —
    // and HugoDay followed the first one verbatim (…) and failed again 8s later with
    // zero diagnosis. Never name a path we have not proven; name the rule and
    // the one command that prints the real path.
    const beside = _normPath(_resolveBeside(scriptDir, spec));
    const realHere = probe ? false : _exists(beside);
    if (realHere) return null; // the miss is inside that file, not in resolution
    const base = _specBasename(spec, true);
    return (
      `\`${spec}\` is a RELATIVE require, so node looked for ${beside} — beside the SCRIPT (${script}), not the shell cwd. ` +
      `Nothing is there. That file lives elsewhere in the project, so a relative require can only work when the probe sits in ITS folder: ` +
      `find it once — \`find ${root} -name '${base}.*' -not -path '*/node_modules/*'\` — then require the absolute path that prints, ` +
      `or write the probe beside it. Moving the probe into the project root does NOT help: \`${root}/${spec.replace(/^\.\//, "")}\` ` +
      "is the same miss in a new place, so re-sending this call with a different copy target cannot succeed."
    );
  }
  // Script inside the project ⇒ a bare package really is absent; keep the
  // original error honest instead of blaming path resolution.
  if (scriptNorm === root || scriptNorm.startsWith(root + "/")) return null;

  // Lazy require keeps this module dependency-free for the pure-hint tests.
  // [C420 hermetic] opts._probe(root, spec) lets tests simulate a foreign
  // machine's disk (fleet rows) without touching the real fs. Production
  // never passes _probe → real fs.existsSync, byte-identical behavior.
  const fs = require("fs");
  const pkgDir = `${root}/node_modules/${spec}`;
  const installed = probe ? probe(root, spec) : fs.existsSync(pkgDir);
  if (installed) {
    return (
      `\`${spec}\` IS installed at ${pkgDir} — do NOT reinstall it. Node resolves bare requires from the SCRIPT's folder ` +
      `(${scriptDir}), which has no node_modules; the \`cd ${root}\` prefix does not change that. Fix: ` +
      `\`NODE_PATH=${root}/node_modules node ${script}\`, or save the script inside the project (save_file ${root}/.tmp-<name>.js) and run \`node .tmp-<name>.js\`.`
    );
  }
  return (
    `\`${spec}\` was required by ${script}, which sits outside the project, so node searched ${scriptDir}/node_modules (absent) ` +
    `instead of ${root}/node_modules — the \`cd\` prefix does not move the search path. Check once: \`ls ${pkgDir}\`. If it exists, run ` +
    `\`NODE_PATH=${root}/node_modules node ${script}\`; a script saved inside the project resolves it with no flags. Only install if that \`ls\` comes back empty.`
  );
}

// ───────────────────────────────────────────────────────────────────────────
// [P3-109 2026-10-30] `node --check <absent path>` emits the exact wording of a
// missing npm package (`MODULE_NOT_FOUND` + `requireStack: []`), one branch away
// from P3-42 claiming that package "IS installed". Measured, never guessed: the
// named path is stat()ed, and only an ABSENT path fires — if it exists the
// failure is inside it and the generic text stays byte-identical.
// Rows: tests/unit/p3-109-node-check-missing-file.test.js.
function _pathSpecFromModuleError(out) {
  const s = String(out || "");
  if (!/code: 'MODULE_NOT_FOUND'/.test(s)) return null;
  // An empty require stack is what `node --check <missing path>` emits; a real
  // failing require inside a script always lists the requiring file.
  if (!/requireStack: \[\]/.test(s)) return null;
  // A path handed to node is ONE line; a specifier that spans a newline is a
  // truncated / multi-message payload, not a path. Stated here, not as a second
  // regex character class that could drift from the owner's.
  const spec = _missingModuleSpec(s);
  if (!spec || /[\n\r]/.test(spec)) return null;
  // A PATH, not a bare package id: absolute or explicitly relative, and a JS
  // module file by extension (`express` / `@scope/pkg` are left alone).
  const looksLikePath = spec.startsWith("/") || spec.startsWith("./") || spec.startsWith("../");
  if (!looksLikePath) return null;
  if (!/\.[cm]?[jt]s$/.test(spec)) return null;
  return spec;
}

/**
 * `node --check <missing file>` is a bad PATH, not a missing dependency.
 * Returns null unless the path was handed straight to node and is measurably
 * absent, so a genuinely unresolved module keeps its original message.
 * @param {string} cmd the command that was run
 * @param {string} out failure text
 * @param {{cwd?:string}} [opts]
 * @returns {string|null}
 */
function nodeCheckMissingFileHint(cmd, out, opts) {
  const spec = _pathSpecFromModuleError(out);
  if (!spec) return null;
  const src = String(cmd || "");
  // Only when node was given the path itself (`node --check <p>` / `node <p>`);
  // a script that merely mentions the path is a different failure. node reports
  // the RESOLVED absolute path while the call may name it relatively, so match
  // on the basename.
  const basename = _specBasename(spec, false);
  const escapedBase = basename.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`node\\s+(?:--check\\s+)?\\S*${escapedBase}`).test(src)) return null;
  const fs = require("fs");
  let abs = spec;
  if (!spec.startsWith("/")) {
    const base = _rootForCmd(cmd, opts, process.cwd());
    abs = require("path").resolve(base, spec);
  }
  // A file that exists proves the failure is inside it — make no claim.
  // existsSync (no try/catch) keeps the silent-catch ratchet honest.
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return null;
  return (
    `\`${abs}\` does not exist — \`node --check\` loads the FILE you named, so this MODULE_NOT_FOUND ` +
    "means the PATH is wrong (or nothing was written there yet), NOT that a package is missing: " +
    "nothing to install, and `NODE_PATH` / re-running the same check cannot change it. " +
    `Verify once with \`ls -l ${abs}\`, then read the step that was supposed to create it — a knife/patch ` +
    "script that printed its own ✓ can still write to a different directory or file name. Compare the path " +
    "that step ACTUALLY wrote before sending this check again."
  );
}

// ───────────────────────────────────────────────────────────────────────────
// [P3-195 2026-11-02] Two shapes P3-42 cannot answer: a relative spec absent
// beside a script INSIDE the project, and `node -e` (no script in the require
// stack — `./x` binds to the shell cwd). Both branches are MEASURED on the path
// node itself would try and return null the moment the file is present, so a
// real missing-package row keeps its own honest message.
// Rows: tests/unit/p3-195-relative-require-home.test.js.
function _resolveBeside(dir, spec) {
  const parts = `${dir}/${spec}`.split("/");
  const stack = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") stack.pop();
    else stack.push(p);
  }
  return `/${stack.join("/")}`;
}

/**
 * Last path segment of `spec`; `stripExt` also drops the JS module extension.
 * ONE owner: "locate the file name" was spelled three ways in this file (twice
 * with the extension, once without) and each spelling had to keep the same
 * `[cm]?[jt]s` class correct.
 */
function _specBasename(spec, stripExt) {
  const base = String(spec || "").replace(/^.*\//, "");
  return stripExt ? base.replace(/\.[cm]?[jt]s$/, "") : base;
}

/** candidates node would try for a relative spec (extension + index forms). */
function _existsCandidate(absNoExt) {
  const fs = require("fs");
  const cands = [
    absNoExt,
    `${absNoExt}.js`,
    `${absNoExt}.cjs`,
    `${absNoExt}.mjs`,
    `${absNoExt}.json`,
    `${absNoExt}/index.js`,
    `${absNoExt}/index.cjs`,
    `${absNoExt}/index.mjs`,
  ];
  return cands.some((c) => fs.existsSync(c));
}

function _exists(absPath) {
  // Extension strip only — the FULL path stays: `_existsCandidate` probes
  // sibling extensions and index forms at this exact location, so folding in the
  // basename owner above would search the wrong directory (caught by
  // p3-195 "stays silent when the required file IS beside the script").
  return _existsCandidate(String(absPath || "").replace(/\.[cm]?[jt]s$/, ""));
}

/** `node -e` / `node -p`: relative requires resolve against the shell cwd. */
function _evalRelativeHint(cmd, spec, root) {
  if (!(spec.startsWith("./") || spec.startsWith("../"))) return null;
  if (!/\bnode\s+(?:-e|-p|--eval|--print)\b/.test(String(cmd || ""))) return null;
  const target = _normPath(_resolveBeside(root, spec));
  if (_exists(target)) return null; // the file is there — a real error inside it
  return (
    `\`${spec}\` is a RELATIVE require inside \`node -e\`, and node resolves those against the shell's CWD (${root}) — ` +
    `there is nothing at ${target}. This MODULE_NOT_FOUND names a PATH, not a package: nothing to install, and ` +
    "`NODE_PATH` cannot change it. Verify the name once (`ls` the folder that should hold it, or " +
    `\`find ${root} -name '<name>.*' -not -path '*/node_modules/*'\`), then require the absolute path that exists — ` +
    "a relative require inside `node -e` binds to the cwd, so cd-ing to a different folder and re-sending the same string is the same miss."
  );
}

module.exports = {
  _missingModuleSpec,
  _requireStackScript,
  moduleResolutionHint,
  _resolveBeside,
  _evalRelativeHint,
  _pathSpecFromModuleError,
  nodeCheckMissingFileHint,
};
