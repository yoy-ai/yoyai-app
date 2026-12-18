// src/tests/unit/setup-hide-child-windows.js
// âš ï¸ WINDOWS ONLY (no-op everywhere else).
//
// WHY THIS EXISTS â€” 2026-11-04 (Boss: "many windows keep opening nonstop"):
// 179 of the 181 unit tests that shell out call `spawn`/`execSync` without
// `windowsHide`. When the suite is launched from a process that has NO console
// (every agent tool call and every scheduled cron run â€” the shell tool spawns
// with windowsHide:true â†’ CREATE_NO_WINDOW), each of those children has no
// console to inherit, so Windows gives it a NEW one â€” and on this machine the
// default terminal host is Windows Terminal, which opens a VISIBLE window per
// console. One full-suite run therefore threw hundreds of windows onto the
// user's screen, once every 30 minutes (AME cron) and every 3 hours (PR sweep).
//
// Fixing 179 call sites is a codemod with real risk; fixing the module once
// covers every current and future test. Tests are never interactive, so a
// hidden console is always the right default here. Individual tests can still
// opt out by passing `windowsHide: false` explicitly.
//
// 2026-11-04 (second pass, two traps measured â€” do not "simplify" this file):
//  1. Wrapping only spawn/spawnSync is NOT enough: exec/execFile/execSync call
//     Node's internal spawn, not the module export, so they bypassed the
//     wrapper entirely (measured: 0 hits).
//  2. Wrapping exec/execFile without re-attaching `util.promisify.custom`
//     breaks `promisify(exec)` for the whole suite â€” it resolved to `{}` and
//     p1-shell-autospill died on `stdout.trim()`.
// Both are handled below: the six public entry points are wrapped and the
// promisify symbol is copied across.
const cp = require("node:child_process");
const { promisify } = require("node:util");

if (process.platform === "win32") {
  const PATCHED = Symbol.for("yoy.hiddenChildWindows");

  // The options position differs per API AND per call shape:
  //   exec(cmd, opts?, cb?)            execFile(file, args?, opts?, cb?)
  //   spawn(file, args?, opts?)        fork(mod, args?, opts?)
  // So scan forward from the first argument that can carry options: merge into
  // the first plain object, otherwise insert just before the callback. Fixing
  // the index instead of scanning shifted the callback for exec's internal
  // execFile() call (ERR_INVALID_ARG_TYPE: callback received an Object).
  const withOptions = (args) => {
    const out = args.slice();
    for (let i = 1; i < out.length; i += 1) {
      const a = out[i];
      if (a && typeof a === "object" && !Array.isArray(a)) {
        if (a.windowsHide === undefined) out[i] = { ...a, windowsHide: true };
        return out;
      }
      if (typeof a === "function") {
        out.splice(i, 0, { windowsHide: true });
        return out;
      }
    }
    out.push({ windowsHide: true });
    return out;
  };

  const wrap = (name) => {
    const orig = cp[name];
    if (typeof orig !== "function" || orig[PATCHED]) return;
    const patched = function patchedChildProcess(...args) {
      return orig.apply(this, withOptions(args));
    };
    // Keep promisify(exec)/promisify(execFile) returning {stdout, stderr}.
    const custom = orig[promisify.custom];
    if (custom) Object.defineProperty(patched, promisify.custom, { value: custom });
    patched[PATCHED] = true;
    cp[name] = patched;
  };

  // spawn(file[, args][, options]) / fork(module[, args][, options])
  wrap("spawn");
  wrap("fork");
  // exec(command[, options][, cb]) / execSync(command[, options])
  wrap("exec");
  wrap("execSync");
  // execFile(file[, args][, options][, cb]) / execFileSync(file[, args][, options])
  wrap("execFile");
  wrap("execFileSync");

  // electron's app.getPath etc. is untouched; this file only widens defaults.
  process.env.YOY_TEST_HIDDEN_CHILD_WINDOWS = "1";
}
