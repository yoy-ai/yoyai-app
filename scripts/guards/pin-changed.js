#!/usr/bin/env node
/**
 * pin-changed.js — pre-commit guard: if you stage a src file that a lineage/pin test guards by content or
 * lineage, run that test RIGHT NOW instead of letting main go red after the merge.
 *
 * Why (2026-12-13, two main-red incidents within 30 minutes): #5123 added a tool without re-stamping r21's census;
 * #5129 edited api-keys-models.js without re-stamping r208's AKM_BASE. Both PRs merged and main went red — the pin
 * tests existed and failed; nobody ran them. This runs them at the moment the change is staged.
 *
 * How the map is derived (no second list to drift): a test file counts as a "pin test" when it contains a pin
 * idiom (digest / pinned / lineage / sha256 / `git show <sha>:path` / a 16-hex toBe literal) AND mentions the
 * staged file's path. Only those tests run, and only when one of their files is staged.
 *
 * [hook-route-1218 2026-12-18, port of window #1257] TWO RUNNERS, ONE SELECTION. Not every file under src/tests/unit is a
 * vitest file. vitest.config.js keeps two classes out of its glob on purpose: node:test-only files (the marker scan in
 * vitest.node-test-excludes.js) and the older script-style files (the literal entries in the same `exclude` array). This
 * guard used to hand the WHOLE selection to `npx vitest run`. Two failures follow from that one line (measured on the
 * Windows lineage, origin/main 5f5415095, which carried the same code):
 *   - every selected guard on the other runner -> "No test files found, exiting with code 1" -> "⛔ BLOCKED …
 *     the pin does not match" although nothing was wrong. Authors escaped with --no-verify.
 *   - a mixed selection -> vitest ran its own files and silently DROPPED the rest (7 selected, 5 ran) - a dark
 *     guard that still printed success.
 * The selection above is unchanged; what follows only decides WHO runs each selected file. The classification is
 * not a third list: it is the config's own resolved `exclude` array plus the same detector the config imports.
 * This tree had no scripts/run-node-tests.js and no red ledger when this routing landed, so the other runner is node
 * itself, with the two commands vitest.config.js documents for those files: `node --test <file>` for a node:test file,
 * `node <file>` for a script-style one. Every selected file must exit 0 on its runner or the hook BLOCKS - a pin guard
 * that did not run is UNVERIFIED, not green. Test: src/tests/unit/pin-changed-runner-routing.test.js.
 * [2026-12-19 mac-noderunner-1219] The runner and its ledger exist on this tree now (`npm run test:node`, CI job
 * `node-test`). This hook is unchanged on purpose: it still spawns node directly and reads no ledger, so a pin that is
 * red WITH a ledger reason still blocks a commit that stages its source. Routing the hook through the runner is a
 * separate change, with its own test.
 *
 * Carried with the port because the node leg spawns the same test files: the GIT_* scrub of window #1227 (a git
 * hook exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE at the real repo; a fixture test that spawns `git` in a
 * temp dir would otherwise act on THIS repo) and the documented bypass of window #1204 (YOY_PIN_CHANGED_BYPASS=1,
 * the author asserts a pre-existing red) - this tree has no ledger to record one.
 */
const { execSync, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const PIN_IDIOM = /digest|pinned|lineage|sha256|git show|toBe\("[0-9a-f]{16}"/i;
const RUNNER_TIMEOUT_MS = 300000;
// The single owners of "which runner executes a unit test file" - read here, never mirrored.
const CONFIG = "vitest.config.js";
const DETECTOR = "vitest.node-test-excludes.js";

const VITEST = "vitest";
const NODE = "node-runner";

const _msg = (err) => (err && err.message ? err.message : String(err));
const _posix = (p) => String(p).split(path.sep).join("/");

/**
 * Minimal glob for the three shapes vitest.config.js uses in `exclude`: a leading `**` segment (so the pattern
 * matches from any depth, or from the repo root), a trailing `**` (a whole directory such as dist or
 * node_modules), and a plain file path. `**` spans separators (and may be nothing), `*` is one segment, `?` one char.
 */
function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i += 1;
        if (glob[i + 1] === "/") {
          i += 1;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

/** Repo-relative posix path -> true when one of the config's exclude globs names it. */
function excludedByConfig(rel, ctx) {
  return ctx.exclude.some((re) => re.test(rel));
}

/**
 * The classifier vitest.config.js itself uses: its resolved `exclude` array plus the detector it imports.
 * Unreadable input THROWS - the split is then unverified, never "everything is vitest".
 */
async function loadRunnerContext(root) {
  let cfg;
  try {
    cfg = await import(pathToFileURL(path.join(root, CONFIG)).href);
  } catch (err) {
    throw new Error(`cannot load ${CONFIG} (${_msg(err)}) - the runner split is UNVERIFIED`);
  }
  const exclude = cfg && cfg.default && cfg.default.test && cfg.default.test.exclude;
  if (!Array.isArray(exclude)) {
    throw new Error(`${CONFIG} no longer exports test.exclude[] - the runner split is UNVERIFIED`);
  }
  let detector;
  try {
    detector = await import(pathToFileURL(path.join(root, DETECTOR)).href);
  } catch (err) {
    throw new Error(`cannot load ${DETECTOR} (${_msg(err)}) - the runner split is UNVERIFIED`);
  }
  if (typeof detector.isNodeTestOnly !== "function") {
    throw new Error(`${DETECTOR} no longer exports isNodeTestOnly() - the runner split is UNVERIFIED`);
  }
  return {
    root,
    exclude: exclude.filter((p) => typeof p === "string" && p.length > 0).map(globToRegExp),
    isNodeTestOnly: detector.isNodeTestOnly,
  };
}

/** Pure: repo-relative test files -> the runner that can execute each one. */
function partitionByRunner(files, ctx) {
  const out = { [VITEST]: [], [NODE]: [] };
  for (const rel of files) {
    const file = _posix(rel);
    const onNodeRunner = ctx.isNodeTestOnly(path.resolve(ctx.root, file)) || excludedByConfig(file, ctx);
    out[onNodeRunner ? NODE : VITEST].push(file);
  }
  return out;
}

/**
 * The arguments the other runner gets for ONE file: `node --test <file>` for a node:test file (the command
 * vitest.config.js documents for them), `node <file>` for a script-style one (self-invoking, non-zero exit on failure).
 */
function nodeRunnerArgs(file, ctx) {
  return ctx.isNodeTestOnly(path.resolve(ctx.root, file)) ? ["--test", file] : [file];
}

/**
 * Pure: the verdict of ONE file on the node runner, from how its process ended. Exit 0 is the only green. A
 * non-zero status means it RAN and is red (the existing pin-mismatch message). No exit status at all - killed at
 * the timeout, ended by a signal, or never started - leaves the guard with no verdict: UNVERIFIED, never green.
 */
function judgeNodeRunnerRun({ status, signal, error }) {
  if (typeof status === "number") {
    if (status === 0) return { ok: true, red: false, kind: "pass", detail: "" };
    return { ok: false, red: true, kind: "fail", detail: `exit ${status}` };
  }
  if (error && error.code !== "ETIMEDOUT") {
    return { ok: false, red: false, kind: "not-run", detail: `node could not start it (${error.code || _msg(error)})` };
  }
  return {
    ok: false,
    red: false,
    kind: "no-exit",
    detail: `ended without an exit status (${(error && error.code) || signal || "unknown"}; the limit is ${RUNNER_TIMEOUT_MS}ms)`,
  };
}

/** Status of a failed execSync as the author should read it (exit code, timeout or spawn error). */
function exitStatus(err) {
  if (err && (err.code === "ETIMEDOUT" || (err.status === null && err.signal))) return "timeout";
  if (err && typeof err.status === "number") return String(err.status);
  return err && err.code ? String(err.code) : "unknown";
}

async function main() {
  const ROOT = execSync("git rev-parse --show-toplevel", { encoding: "utf8" }).trim();
  process.chdir(ROOT);

  let staged = "";
  try {
    staged = execSync("git diff --cached --name-only --diff-filter=ACMR", { encoding: "utf8" }).trim();
  } catch (_) {
    return 0;
  }
  const stagedSrc = staged.split("\n").map((s) => s.trim()).filter((s) => /^src\/.+\.js$/.test(s));
  if (stagedSrc.length === 0) return 0;

  const testDir = path.join(ROOT, "src/tests/unit");
  let testNames = [];
  try {
    testNames = fs.readdirSync(testDir).filter((f) => f.endsWith(".test.js"));
  } catch (_) {
    return 0;
  }
  const testsToRun = new Set();
  for (const tf of testNames) {
    let src;
    try {
      src = fs.readFileSync(path.join(testDir, tf), "utf8");
    } catch (_) {
      continue;
    }
    if (!PIN_IDIOM.test(src)) continue;
    for (const changed of stagedSrc) {
      const rel = changed.replace(/^src\//, "");
      if (src.includes(changed) || src.includes(rel) || src.includes(path.basename(changed))) {
        testsToRun.add(`src/tests/unit/${tf}`);
        break;
      }
    }
  }

  if (testsToRun.size === 0) return 0;

  // A git hook exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE at the real repo. A fixture test that spawns
  // `git` in a temp dir would otherwise act on THIS repo - for vitest AND for the node leg, which spawns the
  // test files the same way. Strip GIT_*.
  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const bypassed = () => process.env.YOY_PIN_CHANGED_BYPASS === "1";

  console.log(`pin-changed: ${stagedSrc.join(", ")}`);
  console.log(`pin-changed: running ${testsToRun.size} pinning test file(s) …`);

  let ctx;
  try {
    ctx = await loadRunnerContext(ROOT);
  } catch (err) {
    return blockUnverified([`pin-changed: ${_msg(err)}`], bypassed());
  }
  const groups = partitionByRunner([...testsToRun], ctx);
  console.log(
    `pin-changed: runner split — ${VITEST} ${groups[VITEST].length}, ${NODE} ${groups[NODE].length}` +
      ` (${NODE} = node --test <file> / node <file>, for the files the vitest glob excludes)`,
  );
  for (const f of groups[NODE]) console.log(`pin-changed: [${NODE}] ${f}`);
  for (const f of groups[VITEST]) console.log(`pin-changed: [${VITEST}] ${f}`);

  for (const file of groups[NODE]) {
    const args = nodeRunnerArgs(file, ctx);
    console.log(`pin-changed: [${NODE}] node ${args.join(" ")}`);
    const run = spawnSync(process.execPath, args, { stdio: "inherit", timeout: RUNNER_TIMEOUT_MS, env: childEnv });
    const verdict = judgeNodeRunnerRun({ status: run.status, signal: run.signal, error: run.error });
    if (verdict.ok) console.log(`pin-changed: [${NODE}] PASS ${file}`);
    else console.log(`pin-changed: [${NODE}] ${verdict.red ? "FAIL" : "NOT RUN"} ${file} — ${verdict.detail}`);
    if (!verdict.ok) return verdict.red ? blockPinMismatch(bypassed()) : blockUnverified([], bypassed());
  }

  if (groups[VITEST].length > 0) {
    console.log(`pin-changed: [${VITEST}] npx vitest run ${groups[VITEST].join(" ")} --reporter=dot`);
    try {
      execSync(`npx vitest run ${groups[VITEST].join(" ")} --reporter=dot`, {
        stdio: "inherit",
        timeout: RUNNER_TIMEOUT_MS,
        env: childEnv,
      });
    } catch (err) {
      console.error(`pin-changed: [${VITEST}] vitest exited with status ${exitStatus(err)}`);
      return blockPinMismatch(bypassed());
    }
  }
  return 0;
}

/** A guard ran and is red: the original message, unchanged. */
function blockPinMismatch(bypassed) {
  console.error("");
  if (bypassed) return bypassedExit();
  console.error("⛔ BLOCKED: a file you staged is guarded by the test(s) above, and the pin does not match.");
  console.error("   Re-stamp the pin in the SAME commit (declare an amendment where the lineage guard requires it):");
  console.error("   r208/r30 (api-keys*), r21 (tool-defs*), r54 (cdp-launch/session), r38 (yoy-link*), r27 (channel-functions).");
  return 1;
}

/** A guard never produced a green run (not started, killed at the limit, classifier unreadable): UNVERIFIED is not green. */
function blockUnverified(lines, bypassed) {
  console.error("");
  for (const line of lines) console.error(line);
  if (bypassed) return bypassedExit();
  console.error("⛔ BLOCKED: pin-changed could not get a green run for every pinning test file above — that guard is UNVERIFIED, not green.");
  console.error("   Run it by hand on the runner named above (node --test <file> / node <file> / npx vitest run <file>),");
  console.error("   fix what is red, or set YOY_PIN_CHANGED_BYPASS=1 only once it is proven green.");
  return 1;
}

function bypassedExit() {
  console.warn("pin-changed: BYPASSED via YOY_PIN_CHANGED_BYPASS=1 (author asserts a pre-existing red)");
  return 0;
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`pin-changed: crashed: ${(err && err.stack) || err}`);
      process.exit(1);
    });
}

module.exports = {
  PIN_IDIOM,
  VITEST,
  NODE,
  globToRegExp,
  loadRunnerContext,
  partitionByRunner,
  nodeRunnerArgs,
  judgeNodeRunnerRun,
  main,
};
