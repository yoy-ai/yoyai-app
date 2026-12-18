#!/usr/bin/env node
/**
 * YOY AI — BOOT SMOKE (P1-5 boot-zombie regression prevention)
 * ====================================================================
 * WHY THIS EXISTS
 *   7 boot-zombies in 3 days (import / TPM / closure / TDZ + committed-red
 *   tests) reached main and killed agents at next restart. G1–G5 guards are
 *   STATIC scans — they never actually LOAD the boot graph. This smoke does.
 *
 * WHAT IT DOES
 *   Phase A — syntax gate: acorn-parse EVERY src JS file (incl. renderer).
 *             Catches parse-level breakage anywhere in the codebase. (~3s)
 *   Phase B — boot require-graph: compute the static closure of relative
 *             requires from the boot seeds (main.js + preloads), then
 *             actually require() each file deepest-first in an isolated
 *             child process with a deep-stubbed `electron` and HOME
 *             redirected to a temp dir. Module-scope throws (TDZ, missing
 *             relative import, module-scope TypeError) and hangs are FAILs.
 *             External deps that fail to load on plain node are stubbed and
 *             reported as WARN (environment, not our code).
 *
 *   In-repo files may be exempted ONLY via scripts/boot-smoke.allowlist.json
 *   (file + reason + date). Every exemption is printed LOUDLY on every run.
 *   There are no silent catches by design.
 *
 * USAGE
 *   node scripts/boot-smoke.js                     # A + B on this repo
 *   node scripts/boot-smoke.js --json              # CI-friendly summary line
 *   node scripts/boot-smoke.js --root <dir> --seeds main.js
 *   node scripts/boot-smoke.js --child-timeout-ms 3000   # tests use this
 *
 * EXIT  0 = pass (warns allowed)   1 = fail (in-repo throw / hang / syntax)
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { fork } = require("child_process");

// ---------- CLI ----------
const argv = process.argv.slice(2);
const AS_JSON = argv.includes("--json");
function argValue(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}
const ROOT = argValue("--root") ? path.resolve(argValue("--root")) : path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "src");
const DEFAULT_MAIN_SEEDS = ["src/main.js"];
// The ONLY preload actually wired into a BrowserWindow is src/preload.js
// (src/window-init.js:32). src/account/preload-billing.js is an UNWIRED
// extraction file (P2-3 dead-file audit) — never loaded at real boot, so a
// boot smoke must NOT seed it. Found 2026-10-24 baseline.
const DEFAULT_BROWSER_SEEDS = ["src/preload.js"];
const mainSeeds = (argValue("--seeds") ? argValue("--seeds").split(",").filter(Boolean) : DEFAULT_MAIN_SEEDS).map((s) =>
  path.posix.normalize(s),
);
const browserSeeds = (
  argValue("--browser-seeds") !== undefined ? argValue("--browser-seeds").split(",").filter(Boolean) : DEFAULT_BROWSER_SEEDS
).map((s) => path.posix.normalize(s));
const CHILD_TIMEOUT_MS = Number(argValue("--child-timeout-ms") || 180000);
const ALLOWLIST_PATH = path.resolve(argValue("--allowlist") || path.join(__dirname, "boot-smoke.allowlist.json"));

// ---------- machine-local build-configs self-heal ----------
// WHY THIS EXISTS
//   Every HQ launcher exports YOY_BUILD_CONFIG as a RELATIVE path
//   (./build-configs/yoy-<agent>.config.json). build-configs/ is machine-local
//   and deliberately gitignored, so a fresh `git worktree add` NEVER has it and
//   every gate that boots the graph dies with
//     [HQ] build config file unreadable (./build-configs/yoy-x.config.json): ENOENT
//     — refusing to fall back to the standard data root
//   That refusal is a FEATURE (2026-11-01 Felix-Ho incident) and is NEVER relaxed
//   here: we only guarantee the file EXISTS in this worktree before the gates
//   boot, by mirroring the machine's own build-configs/ directory across.
//   Source dir is overridable:  YOY_BUILD_CONFIG_SRC=/path/to/build-configs
const BUILD_CONFIG_SRC = path.resolve(
  process.env.YOY_BUILD_CONFIG_SRC || path.join(os.homedir(), "YOY", "source", "build-configs"),
);

function ensureBuildConfigs(notes, opts = {}) {
  const root = opts.root || ROOT;
  const env = opts.env || process.env;
  // ONE source-dir override name: YOY_BUILD_CONFIG_SRC (code + tests + ledger agree).
  const envSrc = String(env.YOY_BUILD_CONFIG_SRC || "").trim();
  const srcDir = opts.srcDir || (envSrc ? path.resolve(envSrc) : BUILD_CONFIG_SRC);
  const wanted = String(env.YOY_BUILD_CONFIG || "").trim();
  // Standard product build (no env var) needs no build-configs/ at all.
  if (!wanted) {
    notes.push({ level: "info", msg: "no YOY_BUILD_CONFIG — standard build, build-configs/ not required" });
    return [];
  }
  // The single config this run REQUIRES, resolved against the worktree root.
  const requiredName = path.basename(path.resolve(root, wanted));
  const destDir = path.join(root, "build-configs");
  if (fs.existsSync(destDir)) {
    // The worktree already owns a build-configs/ dir — never add to it. If the
    // required config is missing that is a GENUINE misconfig: refuse to heal
    // and let the loader's fail-loud refusal surface it (teeth stay sharp).
    if (!fs.existsSync(path.join(destDir, requiredName))) {
      notes.push({
        level: "warn",
        msg: `required config (${requiredName}) is missing from the existing ${destDir} — refusing to self-heal a genuine misconfig; the loader refusal will surface honestly`,
      });
    } else {
      notes.push({ level: "info", msg: `build-configs already present (${requiredName} found) — nothing to heal` });
    }
    return [];
  }
  if (!fs.existsSync(srcDir)) {
    notes.push({
      level: "warn",
      msg: `build-configs source missing (${srcDir}) — cannot self-heal; the loader refusal will surface honestly`,
    });
    return [];
  }
  fs.mkdirSync(destDir, { recursive: true });
  const mirrored = [];
  for (const name of fs.readdirSync(srcDir)) {
    if (!name.endsWith(".json")) continue;
    const from = path.join(srcDir, name);
    let st;
    try {
      st = fs.statSync(from);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    fs.copyFileSync(from, path.join(destDir, name));
    mirrored.push(name);
  }
  notes.push({ level: "heal", msg: `build-configs mirrored: ${mirrored.length} file(s) ${srcDir} -> ${destDir}` });
  return mirrored;
}

/** Resolve a relative YOY_BUILD_CONFIG against ROOT so the forked child boots
 *  THIS tree regardless of the caller's cwd (git hook cwd is not guaranteed). */
function hqConfigForChild(opts = {}) {
  const root = opts.root || ROOT;
  const env = opts.env || process.env;
  const v = String(env.YOY_BUILD_CONFIG || "").trim();
  if (!v || path.isAbsolute(v)) return env.YOY_BUILD_CONFIG;
  return path.resolve(root, v);
}

// ---------- shared: acorn-based require() extraction ----------
function parseFile(fileAbs) {
  // Lazy-required so unit tests can import this module without acorn weight.
  const acorn = require("acorn");
  const code = fs.readFileSync(fileAbs, "utf8");
  return acorn.parse(code, { ecmaVersion: "latest", allowReturnOutsideFunction: true });
}

/** All require("<literal>") specifiers in a file, via AST (comments/strings immune). */
function extractRequires(fileAbs) {
  let ast;
  try {
    ast = parseFile(fileAbs);
  } catch {
    // Unparseable file: Phase A reports it as a hard syntax FAIL for this
    // same file (same parser), so returning [] here loses no signal.
    return [];
  }
  const specs = [];
  (function walk(node) {
    if (!node || typeof node.type !== "string") return;
    if (
      node.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      node.callee.name === "require" &&
      node.arguments.length === 1 &&
      node.arguments[0].type === "Literal" &&
      typeof node.arguments[0].value === "string"
    ) {
      specs.push(node.arguments[0].value);
    }
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v.type === "string") walk(v);
    }
  })(ast);
  return specs;
}

/**
 * Static boot closure from seeds. BFS with depth tracking so the child can
 * require deepest-first (accurate attribution: the BROKEN file throws, not
 * its innocent parent).
 * @returns {{order:string[], missing:{from:string,spec:string}[], externals:Set<string>}}
 */
function computeBootClosure(rootAbs, seedList) {
  const order = []; // deepest-first at the end (reverse BFS)
  const missing = [];
  const externals = new Set();
  const depth = new Map();
  const queue = [];
  for (const s of seedList) {
    if (!depth.has(s)) {
      depth.set(s, 0);
      queue.push(s);
    }
  }
  while (queue.length) {
    const f = queue.shift();
    const abs = path.join(rootAbs, f);
    if (!fs.existsSync(abs)) {
      missing.push({ from: "<seed>", spec: f });
      continue;
    }
    for (const spec of extractRequires(abs)) {
      if (!spec.startsWith(".")) {
        externals.add(spec.split("/")[0]);
        continue;
      }
      const r = resolveRelativeFrom(rootAbs, f, spec);
      if (!r) {
        missing.push({ from: f, spec });
        continue;
      }
      if (!depth.has(r)) {
        depth.set(r, depth.get(f) + 1);
        queue.push(r);
      }
    }
  }
  // deepest first
  order.push(...[...depth.keys()].sort((a, b) => depth.get(b) - depth.get(a)));
  return { order, missing, externals };
}

function resolveRelativeFrom(rootAbs, fromRootRel, spec) {
  const base = path.posix.normalize(
    path.posix.join(path.posix.dirname(path.posix.normalize(fromRootRel)), spec),
  );
  for (const c of [`${base}.js`, base, `${base}/index.js`]) {
    const abs = path.join(rootAbs, c);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return path.posix.normalize(c);
  }
  return null;
}

// ---------- Phase A: syntax gate over ALL src js ----------
// ---------- Phase A: syntax gate over production src js ----------
// Tests (*.test.js / *.spec.js / src/tests) are ESM and belong to vitest —
// a red suite is already gated by CI (unit-tests.yml). This gate protects
// PRODUCTION files, which are 100% CJS (verified 2026-10-24 baseline).
function isTestFile(absPath) {
  const p = absPath.split(path.sep).join("/");
  return p.includes("/tests/") || /\.test\.js$/.test(p) || /\.spec\.js$/.test(p);
}

function phaseA(srcDir = SRC) {
  const files = [];
  (function walkDir(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === "node_modules" || e.name === "." || e.name === "..") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walkDir(p);
      else if (e.name.endsWith(".js") && !isTestFile(p)) files.push(p);
    }
  })(srcDir);
  const fails = [];
  const acorn = require("acorn");
  for (const f of files) {
    try {
      acorn.parse(fs.readFileSync(f, "utf8"), {
        ecmaVersion: "latest",
        allowReturnOutsideFunction: true,
      });
    } catch (e) {
      fails.push({ file: path.relative(ROOT, f), error: `${e.message}` });
    }
  }
  return { checked: files.length, fails };
}

// ---------- Phase B: forked child requires the boot graph ----------
function phaseB(closure, browserOrder) {
  return new Promise((resolve) => {
    const child = fork(path.join(__dirname, "boot-smoke-child.js"), [], {
      silent: true,
      env: {
        ...process.env,
        YOY_BUILD_CONFIG: hqConfigForChild(),
        YOY_SMOKE_ROOT: ROOT,
        YOY_SMOKE_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "yoy-boot-smoke-")),
        YOY_SMOKE_ALLOWLIST: ALLOWLIST_PATH,
      },
    });
    let stderr = "";
    let lastMark = null;
    child.stderr.on("data", (d) => {
      stderr += d.toString();
      for (const line of d.toString().split("\n")) {
        const m = line.match(/^SMOKE-MARK (.+)$/);
        if (m) lastMark = m[1];
      }
    });
    let result = null;
    child.on("message", (msg) => {
      if (msg && msg.__smokeResult) result = msg;
    });
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill("SIGKILL"); } catch {}
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      finish({
        crashed: true,
        hang: lastMark,
        stderrTail: stderr.slice(-3000),
        throws: [],
        warns: [],
        allowedSkips: [],
        loaded: 0,
      });
    }, CHILD_TIMEOUT_MS);
    child.on("exit", (code, signal) => {
      if (result) finish({ ...result, crashed: false });
      else
        finish({
          crashed: true,
          hang: lastMark,
          signal,
          code,
          stderrTail: stderr.slice(-3000),
          throws: [],
          warns: [],
          allowedSkips: [],
          loaded: 0,
        });
    });
    child.send({ __smokeStart: true, order: closure.order, browserOrder });
  });
}

// ---------- main ----------
async function main() {
  // Machine-local build-configs must exist BEFORE any gate boots the graph.
  const configNotes = [];
  const selfHeal = ensureBuildConfigs(configNotes);
  for (const n of configNotes) {
    if (n.level === "heal") console.log(`🔧 ${n.msg}`);
    else if (n.level === "warn") console.log(`⚠️  ${n.msg}`);
    else if (!AS_JSON) console.log(`ℹ️  ${n.msg}`);
  }

  const allowlist = fs.existsSync(ALLOWLIST_PATH)
    ? JSON.parse(fs.readFileSync(ALLOWLIST_PATH, "utf8"))
    : [];
  const t0 = Date.now();

  const A = phaseA();
  const closure = computeBootClosure(ROOT, mainSeeds);
  const browserOrder = browserSeeds;
  const B = await phaseB(closure, browserOrder);

  const lines = [];
  const json = {
    phaseA: A,
    selfHeal,
    closureSize: closure.order.length + browserOrder.length,
    missingRequires: closure.missing,
    externalsStubbed: B.warns,
    allowedSkips: B.allowedSkips,
    throws: B.throws,
    hang: B.hang || null,
    crashed: !!B.crashed,
    ms: Date.now() - t0,
    pass: false,
  };

  // loud allowlist accounting (no silent skips — ever)
  const thrownAnywhere = new Set([...B.throws, ...B.allowedSkips].map((t) => t.file));
  for (const entry of allowlist) {
    if (!thrownAnywhere.has(entry.file)) {
      lines.push(`⚠️  ALLOWLIST STALE (file no longer throws — remove entry): ${entry.file}`);
    }
  }

  const hardThrows = B.throws;

  let pass = true;
  if (A.fails.length) {
    pass = false;
    lines.push(`❌ Phase A SYNTAX: ${A.fails.length}/${A.checked} files fail to parse:`);
    for (const f of A.fails) lines.push(`    ${f.file} — ${f.error}`);
  } else {
    lines.push(`✅ Phase A syntax: ${A.checked} files parse clean`);
  }

  if (closure.missing.length) {
    pass = false;
    lines.push(`❌ Phase B GRAPH: ${closure.missing.length} unresolved relative require(s):`);
    for (const m of closure.missing) lines.push(`    ${m.from} -> "${m.spec}"`);
  }

  if (B.crashed) {
    pass = false;
    if (B.hang) lines.push(`❌ Phase B HANG at: ${B.hang} (no completion within ${CHILD_TIMEOUT_MS}ms)`);
    else lines.push(`❌ Phase B CHILD DIED (signal=${B.signal ?? "?"} code=${B.code ?? "?"})`);
    if (B.stderrTail) lines.push(`    stderr tail:\n${B.stderrTail.split("\n").map((l) => `    ${l}`).join("\n")}`);
  } else {
    lines.push(`✅ Phase B boot graph: ${B.loaded}/${closure.order.length + browserOrder.length} modules loaded (main graph deepest-first, then preloads w/ browser globals)`);
    if (hardThrows.length) {
      pass = false;
      lines.push(`❌ Phase B THROWS: ${hardThrows.length} in-repo module(s) throw at module scope:`);
      for (const t of hardThrows) lines.push(`    ${t.file} — ${t.error}`);
    }
    if (B.allowedSkips.length) {
      lines.push(`⚠️  Phase B allowed (allowlist) throws — LOUD, not silent:`);
      for (const t of B.allowedSkips) lines.push(`    ${t.file} — ${t.error}`);
    }
    if (B.warns.length) {
      lines.push(`⚠️  External deps stubbed (env limitation, not repo bugs): ${B.warns.length}`);
      for (const w of B.warns) lines.push(`    ${w.module} — ${w.error}`);
    }
    if (B.suppressed && (B.suppressed.spawns || B.suppressed.fetches)) {
      lines.push(
        `⚠️  Side-effects suppressed (counted, never silent): ${B.suppressed.spawns} spawn(s), ${B.suppressed.fetches} fetch(es)`,
      );
    }
  }

  json.pass = pass;
  const summary = pass
    ? `BOOT SMOKE PASS (${A.checked} parsed, ${closure.order.length} boot-graph modules, ${B.warns.length} ext stubs) in ${json.ms}ms`
    : `BOOT SMOKE FAIL — see above`;
  lines.push("", summary);
  if (AS_JSON) lines.push(JSON.stringify(json));
  console.log(lines.join("\n"));
  process.exit(pass ? 0 : 1);
}

// export units for tests; run main only when invoked directly
if (require.main === module) {
  main().catch((e) => {
    console.error("boot-smoke harness error:", e);
    process.exit(1);
  });
} else {
  module.exports = { extractRequires, computeBootClosure, resolveRelativeFrom, phaseA, parseFile, isTestFile, ensureBuildConfigs, hqConfigForChild };
}
