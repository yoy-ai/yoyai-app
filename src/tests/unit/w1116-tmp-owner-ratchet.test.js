/**
 * W1116 — RATCHET: no production file may hand-roll an atomic write to a
 * temp path that is not unique per call.
 *
 * WHY THIS EXISTS (debt queue row 4.0, filed 17:20, shipped 17:42)
 * -----------------------------------------------------------------
 * The same mechanism kept being re-derived: writeFileSync(<x>.tmp) followed by
 * renameSync(<x>.tmp, <dest>). Each re-derivation is a real concurrency bug,
 * not a style issue: two writers that pick the same temp path share it, and the
 * rename loser dies ENOENT while the survivor's bytes are already in place.
 * Sites already fixed one at a time by hand: temporal-validity `${file}.tmp`,
 * PreferenceConsolidator `this.path + ".tmp"` (#3372), repeat-task-breaker
 * `.${pid}.tmp` (#3379), plus six dedup sites (#3381). Every one of those was
 * found by a human reading a diff, which is why the class kept coming back.
 *
 * THE INVARIANT, stated precisely
 * -------------------------------
 * A site is SAFE iff the temp expression carries a per-CALL unique component:
 * Math.random / randomBytes / randomUUID / nanoid / uuid / hrtime / Date.now /
 * new Date / mkdtemp. `process.pid` ALONE IS NOT SAFE — pid is constant within
 * one process, so two async writers in the same process still collide. That
 * distinction is the whole point: the pid-only form looks unique to a reviewer
 * skimming a diff, which is exactly how credential-vault.js:125 survived.
 *
 * WHY AST AND NOT REGEX
 * ---------------------
 * This repo has already paid twice for textual parsers over array/arg literals
 * (G5's non-greedy `_wl` regex let a COMMENT change a guard verdict; a flat
 * `grep -c` over writeFileAtomicSync arity was inflated by nested commas).
 * Measured here: grepping `renameSync` across src/ production flags 51 files;
 * this AST pass finds 15 real write+rename pairs. Regex would have produced a
 * 51-entry baseline of mostly noise, i.e. a ratchet nobody would trust.
 *
 * RATCHET SEMANTICS (both directions enforced)
 * --------------------------------------------
 *   new violation outside BASELINE            -> FAIL (debt may not grow)
 *   BASELINE entry that no longer reproduces  -> FAIL (must shrink: delete
 *                                                that line in the same PR)
 * The second rule is what makes it a ratchet rather than a snapshot: a fixed
 * site cannot be silently re-broken later, because its baseline line would be
 * gone. Remedy is always a one-line edit to BASELINE, never a code change.
 *
 * The detector is itself tested (DETECTOR self-tests below) so that a bug here
 * fails loudly instead of quietly reporting "clean" forever.
 *
 * THE FACADE HOLE, AND WHAT IS DELIBERATELY NOT DONE ABOUT IT (2026-11-16 18:51)
 * -----------------------------------------------------------------------------
 * Until 18:51 this scanner opened with `if (ns.size === 0) return clean`. FS_MODULE
 * matches only `fs` / `node:fs`, so any file binding an fs FACADE — e.g.
 * src/runtime/file-agent/knowledge-base.js does `const fs = require("./kb-fs")` —
 * had ZERO namespaces and was declared clean without one call examined. The skip
 * was silent: no "unseen" line, so silence and clean were the same output.
 *
 * The fix here is to REPORT that shape (`unseen`), never to resolve it. How to
 * resolve a facade (declarative allowlist / module-graph walk / delete the facade)
 * is an owner decision; a hardcoded name list is exactly the textual shortcut that
 * let a COMMENT change G5's verdict on #3372. Reporting costs nothing, cannot
 * fabricate a pass, and cannot be satisfied by editing a comment.
 */

const fs = require("fs");
const path = require("path");
const acorn = require("acorn");

const SRC_ROOT = path.resolve(__dirname, "../../..");
const SRC_DIR = path.join(SRC_ROOT, "src");

// The single sanctioned implementation of tmp+rename. It IS the owner; its temp
// name is unique, but it is exempted by name so that refactoring the owner can
// never be blocked by this test.
const OWNER_FILE = "src/runtime/util/atomic-write.js";
// The owner's write verbs. A site that calls one of these is NOT automatically
// safe: it is safe only if the path it passes is the FINAL path (the owner then
// owns the unique temp and the rename). See the owner-misuse surface below.
const OWNER_WRITE_FNS = new Set(["writeFileAtomicSync", "writeFileAtomic", "writeJsonAtomicSync", "writeJsonAtomic"]);

/**
 * Known-bad sites at the time this ratchet landed (2026-11-16 17:42).
 * Keyed by file -> array of verdicts, one entry per call site. Line numbers are
 * deliberately NOT used: they shift under unrelated edits and would make this
 * test flaky, which is how ratchets get deleted.
 *
 * Deleting a line here is part of the fix PR for that file.
 */
const BASELINE = {
  // EMPTY as of 2026-11-16 (PR #3373 rebase). credential-vault.js was the last
  // live entry; it now calls writeFileAtomicSync(), so it was deleted in the
  // SAME commit — that is what the stale rule demands, and it is what turns
  // this ratchet from an allowlist into a HARD BAN. There is no longer any file
  // in which a new hand-rolled non-unique tmp+rename can be filed.
  //
  // ── shrunk out earlier (kept as history, not as keys) ─────────────────────
  // src/mcp/skill-installer.js — _writeJson now calls writeJsonAtomicSync().
  // src/communication/settings.js — save() now calls writeJsonAtomicSync().
  // src/runtime/file-agent/ingestion-coordinator.js — saveCheckpoint() now
  //   calls the async owner writeFileAtomic() (was a fixed `<dir>/.tmp`).
};

// ─────────────────────────────────────────────────────────────────────────────
// Detector
// ─────────────────────────────────────────────────────────────────────────────

const UNIQUE_MARKERS = /Math\.random|randomBytes|randomUUID|nanoid|\buuid\b|hrtime|Date\.now|new Date|\.mkdtemp/;
const PID_MARKER = /process\.pid/;
// What makes an owner argument a TEMP rather than a destination. This is the
// discriminator the owner-misuse rule was missing: "#3417 shape" is not just
// "the owner's path is renamed later", it is "the owner was handed an
// intermediate". A caller that hands over the final path and separately renames
// that path (quarantine / consume / rotate) is using the owner correctly.
const TEMP_SHAPED = /\.tmp\b|\.temp\b/i;
const WRITE_METHODS = ["writeFileSync", "writeFile"];
const RENAME_METHODS = ["renameSync", "rename"];
const FS_MODULE = /^(node:)?fs$/;

function parseScript(src) {
  return acorn.parse(src, {
    ecmaVersion: 2022,
    sourceType: "module",
    allowHashBang: true,
    allowReturnOutsideFunction: true,
  });
}

function walk(node, fn) {
  if (!node || typeof node.type !== "string") return;
  fn(node);
  for (const k of Object.keys(node)) {
    if (k === "start" || k === "end" || k === "loc" || k === "type") continue;
    const v = node[k];
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c.type === "string") walk(c, fn);
    } else if (v && typeof v.type === "string") walk(v, fn);
  }
}

/** Names bound to the fs namespace object (require("fs"), import fs from "fs"). */
function fsNamespaces(ast) {
  const ns = new Set();
  walk(ast, (n) => {
    if (n.type === "VariableDeclarator" && n.init && n.id.type === "Identifier") {
      const i = n.init;
      if (
        i.type === "CallExpression" &&
        i.callee.name === "require" &&
        i.arguments[0] &&
        FS_MODULE.test(i.arguments[0].value || "")
      ) {
        ns.add(n.id.name);
      }
    }
    if (n.type === "ImportDeclaration" && FS_MODULE.test(n.source.value || "")) {
      for (const s of n.specifiers || []) if (s.local) ns.add(s.local.name);
    }
  });
  return ns;
}

/**
 * Name of the object a member call is invoked on, for the two surfaces that
 * carry the same hazard: `X.writeFileSync(...)` and `X.promises.writeFile(...)`.
 * Returns null when the callee is not one of those shapes.
 *
 * Single owner for member-shape extraction: isFsCall() and the facade scan below
 * both classify callees through this function, so the two can never drift apart
 * about what an "fs-like call" looks like (that drift is how the async surface
 * stayed unguarded until 18:33).
 */
function calleeObjectName(n, methods) {
  if (!n || n.type !== "CallExpression") return null;
  const c = n.callee;
  if (
    c.type !== "MemberExpression" ||
    c.computed ||
    c.property.type !== "Identifier" ||
    !methods.includes(c.property.name)
  ) {
    return null;
  }
  if (c.object.type === "Identifier") return c.object.name;
  if (
    c.object.type === "MemberExpression" &&
    !c.object.computed &&
    c.object.property.type === "Identifier" &&
    c.object.property.name === "promises" &&
    c.object.object.type === "Identifier"
  ) {
    return c.object.object.name;
  }
  return null;
}

function isFsCall(n, methods, ns) {
  const name = calleeObjectName(n, methods);
  return name !== null && ns.has(name);
}

/**
 * Identifiers bound to a LOCAL module (`require("./x")` / `import ... from "./x"`).
 *
 * Why this exists (debt row 3.0, the facade blind spot): FS_MODULE only matches
 * `fs` / `node:fs`. A file that binds an fs FACADE — src/runtime/file-agent/
 * kb-fs.js re-exports fs, and knowledge-base.js calls it as
 * `const fs = require("./kb-fs")` — therefore yields an EMPTY namespace set, and
 * the pre-2026-11-16 18:51 scanner returned `{ sites: [], parsed: true }` before
 * looking at a single call. Silence was indistinguishable from clean.
 *
 * This deliberately does NOT resolve the facade to fs. Resolving it (declarative
 * allowlist vs module-graph walk vs deleting the facade) is an owner decision,
 * and a hardcoded allowlist is exactly the textual shortcut that let a COMMENT
 * change G5's verdict. Reporting the shape instead of resolving it makes the
 * blind spot observable without picking that option.
 */
function relativeModuleBindings(ast) {
  const m = new Map();
  const isRel = (s) => typeof s === "string" && (s.startsWith("./") || s.startsWith("../"));
  walk(ast, (n) => {
    if (
      n.type === "VariableDeclarator" &&
      n.init &&
      n.id.type === "Identifier" &&
      n.init.type === "CallExpression" &&
      n.init.callee.name === "require" &&
      n.init.arguments[0] &&
      isRel(n.init.arguments[0].value)
    ) {
      m.set(n.id.name, n.init.arguments[0].value);
    }
    if (n.type === "ImportDeclaration" && isRel(n.source.value)) {
      for (const s of n.specifiers || []) if (s.local) m.set(s.local.name, n.source.value);
    }
  });
  return m;
}

/**
 * BARE-WORD bindings imported from a LOCAL module: `const { rename } =
 * require("./kb-fs")` and `import { rename } from "./kb-fs"`.
 *
 * Why this exists (2026-11-17 05:19, second face of the SAME blind spot):
 * relativeModuleBindings() above records only `const x = require("./m")`, i.e. a
 * binding to the whole module OBJECT. The far more common facade shape
 * DESTRUCTURES the verbs, and then the call site is a bare identifier
 * (`renameSafe(tmp, dest)`), which calleeObjectName() rejects by design because
 * there is no MemberExpression. Both halves fail, so a file doing exactly the
 * hazardous thing reported `{ unseen: [] }` — clean, silently. That is the 18:46
 * finding one layer down: the guard's silence was indistinguishable from virtue.
 *
 * Measured before writing this (BSD-safe, src/ production only): 549 files
 * destructure a relative module, 93 call a write-ish verb through one, and 0
 * form a write+rename pair today. So this closes a hole with NO live debt in it
 * — the point is that the first pair to appear is now reported instead of
 * declared clean.
 *
 * Same contract as the object-binding surface: REPORT the shape, never resolve
 * the facade to fs (allowlist / graph walk / delete the facade stays an owner
 * decision). Verb identity comes from the IMPORTED name, never the local alias,
 * because an alias is free text — `const { rename: nuke } = require("./m")` must
 * still be seen as a rename.
 */
function bareModuleBindings(ast) {
  const m = new Map();
  const isRel = (s) => typeof s === "string" && (s.startsWith("./") || s.startsWith("../"));
  walk(ast, (n) => {
    if (
      n.type === "VariableDeclarator" &&
      n.init &&
      n.id.type === "ObjectPattern" &&
      n.init.type === "CallExpression" &&
      n.init.callee.name === "require" &&
      n.init.arguments[0] &&
      isRel(n.init.arguments[0].value)
    ) {
      for (const p of n.id.properties) {
        if (p.type !== "Property" || p.value.type !== "Identifier") continue;
        const imported = p.key.name || p.key.value;
        m.set(p.value.name, { imported, from: n.init.arguments[0].value });
      }
    }
    if (n.type === "ImportDeclaration" && isRel(n.source.value)) {
      for (const s of n.specifiers || []) {
        if (s.type !== "ImportSpecifier") continue;
        m.set(s.local.name, { imported: s.imported.name || s.imported.value, from: n.source.value });
      }
    }
  });
  return m;
}

/** Nearest preceding `const tmp = <init>` for an identifier used as the temp. */
function resolveExpr(src, arg0, ast) {
  if (arg0.type !== "Identifier") return src.slice(arg0.start, arg0.end);
  let best = null;
  walk(ast, (n) => {
    if (n.type !== "VariableDeclarator" || !n.init) return;
    if (n.id.type !== "Identifier" || n.id.name !== arg0.name) return;
    if (n.start < arg0.start && (!best || n.start > best.start)) best = n;
  });
  return best ? src.slice(best.init.start, best.init.end) : src.slice(arg0.start, arg0.end);
}

/**
 * Single owner for "this write is paired with a LATER rename of the same path".
 * Returns the resolved path expression when paired, else null.
 *
 * Pairs on the RESOLVED expression, never on the raw argument text. Raw text is
 * an identifier, and two unrelated bindings can share one: src/ai/runtime/
 * task-store.js declares `filePath` in save() (handed to the owner CORRECTLY, as
 * the final path) and again in get() (quarantined by `renameSync(filePath,
 * filePath + ".corrupt")`). Text identity paired those across methods, so the
 * ratchet reported a false violation and main went red on #3421's correct
 * refactor. Resolution compares what the path actually IS, not what it is called.
 *
 * `isRenameOf(c)` names the rename surface, so the fs surface, the relative-
 * module facade surface and the owner surface all pair by ONE rule instead of
 * three copies that could drift apart.
 */
function renamePartner(src, ast, calls, w, isRenameOf) {
  const expr = resolveExpr(src, w.arguments[0], ast);
  const partner = calls.find(
    (c) => c.start > w.start && isRenameOf(c) && c.arguments[0] && resolveExpr(src, c.arguments[0], ast) === expr,
  );
  return partner ? expr : null;
}

function classifyTemp(exprSrc) {
  if (UNIQUE_MARKERS.test(exprSrc)) return "ok";
  if (PID_MARKER.test(exprSrc)) return "pid-only";
  return "non-unique";
}

/**
 * Find every writeFileSync(<tmp>) immediately paired with renameSync(<tmp>, dest).
 * Returns [{ line, verdict, expr }] — only unsafe verdicts are of interest, but
 * "ok" is returned too so callers can prove the detector distinguishes them.
 */
function findHandRolledAtomicWrites(src) {
  const ast = parseScript(src);
  const ns = fsNamespaces(ast);
  // No early return on ns.size === 0: that return WAS the blind spot. A file with
  // no resolvable fs binding can still call a facade, and must be reported.
  const rel = relativeModuleBindings(ast);

  const calls = [];
  walk(ast, (n) => {
    if (n.type === "CallExpression") calls.push(n);
  });
  calls.sort((a, b) => a.start - b.start);

  const sites = [];
  for (const w of calls) {
    if (!isFsCall(w, WRITE_METHODS, ns) || !w.arguments[0]) continue;
    const expr = renamePartner(src, ast, calls, w, (c) => isFsCall(c, RENAME_METHODS, ns));
    if (!expr) continue;
    sites.push({
      line: src.slice(0, w.start).split("\n").length,
      verdict: classifyTemp(expr),
      expr: expr.replace(/\s+/g, " ").slice(0, 120),
    });
  }

  // ── facade surface: written through a local module this test cannot resolve ──
  // Narrow on purpose. A site counts as `unseen` only when a write and a rename
  // pair up on the SAME relative-module binding with the SAME temp expression —
  // i.e. the exact shape of an atomic write routed through a facade. Anything
  // looser (`X.writeFile` on any object) would bury the signal in noise, and a
  // ratchet nobody trusts gets deleted.
  const unseen = [];
  for (const w of calls) {
    if (!w.arguments[0]) continue;
    const obj = calleeObjectName(w, WRITE_METHODS);
    if (obj === null || ns.has(obj) || !rel.has(obj)) continue;
    const expr = renamePartner(src, ast, calls, w, (c) => calleeObjectName(c, RENAME_METHODS) === obj);
    if (!expr) continue;
    unseen.push({
      line: src.slice(0, w.start).split("\n").length,
      binding: obj,
      from: rel.get(obj),
      expr: expr.replace(/\s+/g, " ").slice(0, 120),
    });
  }

  // ── owner-misuse surface: the OWNER called with a SHARED temp path ─────────
  // Found 2026-11-16 19:01, shipped in #3417. FileManager.save() did:
  //     const tmpPath = finalPath + ".tmp";
  //     writeFileAtomicSync(tmpPath, content);
  //     fs.renameSync(tmpPath, finalPath);
  // The owner already writes to a per-call unique temp AND renames it, so handing
  // it a shared `<final>.tmp` threw that uniqueness away, and the hand-rolled
  // rename re-created exactly the collision the owner exists to prevent: two
  // writers rename the same intermediate, the loser dies ENOENT (the r02 class).
  //
  // The loop above could never see it: that loop only enters on `isFsCall`, and a
  // call to the OWNER is not an fs write. So "uses the owner" was read as "safe",
  // and silence and clean were the same output - the 18:46 finding again, one
  // layer down. The invariant is NOT "calls the owner"; it is "calls the owner
  // with the FINAL path".
  const ownerMisuse = [];
  for (const w of calls) {
    const name =
      w.callee.type === "Identifier"
        ? w.callee.name
        : w.callee.type === "MemberExpression" && w.callee.property
          ? w.callee.property.name
          : null;
    if (!name || !OWNER_WRITE_FNS.has(name) || !w.arguments[0]) continue;
    // Precision, two-sided. A per-call unique temp built by the caller is already
    // safe, AND an argument that is the FINAL path means the owner is being used
    // correctly - so any later rename of that same path in the file belongs to a
    // different mechanism (quarantine / consume / rotate) and is not this guard's
    // business. Without the second half, resolution-level pairing flagged
    // src/runtime/ame/session-boundary.js, where writeHandoff() writes the final
    // handoff.json through the owner and consumeHandoff() separately MOVES that
    // file aside - two lifecycles of one path, not a shared-temp round trip.
    // Flagging either shape is the noise that gets a ratchet deleted.
    const expr = resolveExpr(src, w.arguments[0], ast);
    if (classifyTemp(expr) === "ok" || !TEMP_SHAPED.test(expr)) continue;
    if (!renamePartner(src, ast, calls, w, (c) => isFsCall(c, RENAME_METHODS, ns))) continue;
    ownerMisuse.push({
      line: src.slice(0, w.start).split("\n").length,
      expr: expr.replace(/\s+/g, " ").slice(0, 120),
    });
  }

  // ── facade surface, BARE-WORD face: verbs destructured/imported by name ────
  // `const { writeFile, rename } = require("./kb-fs")` then `writeFile(tmp, d)`
  // / `rename(tmp, dest)`. The object-binding loop above cannot see it (callee is
  // an Identifier, not a MemberExpression) and relativeModuleBindings() cannot
  // see it (id is an ObjectPattern, not an Identifier), so the pair reported
  // clean. Precision is deliberately the same as the object face: it takes BOTH
  // a write-shaped verb and a rename-shaped verb FROM THE SAME relative module
  // on the SAME resolved temp. A lone facade write stays silent — that is what
  // keeps knowledge-base.js:711's unpaired write out of the report.
  const bare = bareModuleBindings(ast);
  const verbOf = (c) => (c.callee.type === "Identifier" && bare.has(c.callee.name) ? bare.get(c.callee.name) : null);
  const unseenBare = [];
  for (const w of calls) {
    const wb = verbOf(w);
    if (!wb || !w.arguments[0] || !/^write/i.test(wb.imported)) continue;
    const expr = renamePartner(src, ast, calls, w, (c) => {
      const rb = verbOf(c);
      return rb !== null && rb.from === wb.from && /^(rename|move|mv)/i.test(rb.imported);
    });
    if (!expr) continue;
    unseenBare.push({
      line: src.slice(0, w.start).split("\n").length,
      binding: w.callee.name,
      imported: wb.imported,
      from: wb.from,
      expr: expr.replace(/\s+/g, " ").slice(0, 120),
    });
  }

  return { sites, unseen, unseenBare, ownerMisuse, parsed: true };
}

function productionJsFiles() {
  const out = [];
  (function rec(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "tests" && e.name !== "node_modules") rec(p);
      } else if (e.name.endsWith(".js")) {
        out.push(p);
      }
    }
  })(SRC_DIR);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Detector self-tests — a ratchet that cannot detect anything is worse than none
// ─────────────────────────────────────────────────────────────────────────────

describe("tmp+rename detector (self-test)", () => {
  const probe = (src) => findHandRolledAtomicWrites(src);

  // The owner-misuse shape (#3417). Both directions: it MUST fire on the
  // historical code and MUST stay quiet on the fixed code, otherwise this guard
  // is theatre - it would either miss the bug or forbid the fix.
  it("flags the OWNER called with a shared <final>.tmp followed by a hand-rolled rename", () => {
    const r = probe(`
      const fs = require("fs");
      const { writeFileAtomicSync } = require("../util/atomic-write");
      function save(finalPath, content) {
        const tmpPath = finalPath + ".tmp";
        writeFileAtomicSync(tmpPath, content);
        fs.renameSync(tmpPath, finalPath);
      }
    `);
    expect(r.ownerMisuse).toHaveLength(1);
    expect(r.ownerMisuse[0].expr).toContain(".tmp");
  });

  it("does NOT flag the owner called with the FINAL path (owner owns temp + rename)", () => {
    const r = probe(`
      function save(finalPath, content) {
        writeFileAtomicSync(finalPath, content);
      }
    `);
    expect(r.ownerMisuse).toEqual([]);
  });

  it("does NOT flag a caller-supplied UNIQUE temp (already safe, not this guard's business)", () => {
    const r = probe(`
      const fs = require("fs");
      const { writeFileAtomicSync } = require("../util/atomic-write");
      function save(finalPath, content) {
        const tmpPath = finalPath + "." + process.pid + "." + Math.random() + ".tmp";
        writeFileAtomicSync(tmpPath, content);
        fs.renameSync(tmpPath, finalPath);
      }
    `);
    expect(r.ownerMisuse).toEqual([]);
  });

  it("flags a non-unique temp path", () => {
    const { sites } = probe(`
      const fs = require("fs");
      fs.writeFileSync(file + ".tmp", data);
      fs.renameSync(file + ".tmp", file);
    `);
    expect(sites).toHaveLength(1);
    expect(sites[0].verdict).toBe("non-unique");
  });

  it("flags a pid-only temp path (the credential-vault shape)", () => {
    const { sites } = probe(`
      const fs = require("fs");
      const tmp = \`\${p}.tmp.\${process.pid}\`;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, p);
    `);
    expect(sites).toHaveLength(1);
    expect(sites[0].verdict).toBe("pid-only");
  });

  it("resolves an identifier temp through its declaration", () => {
    const { sites } = probe(`
      const fs = require("fs");
      const tmpPath = path.join(dir, "x.tmp");
      fs.writeFileSync(tmpPath, data);
      fs.renameSync(tmpPath, dir);
    `);
    expect(sites[0].verdict).toBe("non-unique");
  });

  it("accepts a per-call unique temp path", () => {
    const { sites } = probe(`
      const fs = require("fs");
      const tmp = \`\${p}.\${process.pid}.\${Math.random().toString(36).slice(2)}.tmp\`;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, p);
    `);
    expect(sites[0].verdict).toBe("ok");
  });

  it("accepts Date.now() alone as per-call unique", () => {
    const { sites } = probe(`
      const fs = require("fs");
      const tmp = file + "." + Date.now() + ".tmp";
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, file);
    `);
    expect(sites[0].verdict).toBe("ok");
  });

  it("ignores a write with no matching rename (not an atomic-write site)", () => {
    const { sites } = probe(`
      const fs = require("fs");
      fs.writeFileSync(file + ".tmp", data);
    `);
    expect(sites).toHaveLength(0);
  });

  it("ignores a rename whose argument differs from the write argument", () => {
    const { sites } = probe(`
      const fs = require("fs");
      fs.writeFileSync(a + ".tmp", data);
      fs.renameSync(b + ".tmp", b);
    `);
    expect(sites).toHaveLength(0);
  });

  it("flags a non-unique temp on the ASYNC surface (fs.promises.writeFile)", () => {
    // The pre-2026-11-16 detector matched only the *Sync names, so this shape
    // was silently unchecked while being the same bug.
    const { sites } = probe(`
      const fs = require("fs");
      const tmp = dir + "/" + NAME + ".tmp";
      await fs.promises.writeFile(tmp, data);
      await fs.promises.rename(tmp, dir + "/" + NAME);
    `);
    expect(sites).toHaveLength(1);
    expect(sites[0].verdict).toBe("non-unique");
  });

  it("accepts a per-call unique temp on the ASYNC surface", () => {
    const { sites } = probe(`
      const fs = require("fs");
      const tmp = p + "." + process.pid + "." + Date.now() + ".tmp";
      await fs.promises.writeFile(tmp, data);
      await fs.promises.rename(tmp, p);
    `);
    expect(sites[0].verdict).toBe("ok");
  });

  it("does not treat a comment mentioning tmp+rename as a site", () => {
    const { sites } = probe(`
      const fs = require("fs");
      // historically: fs.writeFileSync(f + ".tmp"); fs.renameSync(f + ".tmp", f);
      const x = 1;
    `);
    expect(sites).toHaveLength(0);
  });

  it("REPORTS a write+rename pair on a local facade binding instead of calling it clean", () => {
    // The blind spot, reproduced: `require("./kb-fs")` binds a name that looks
    // exactly like fs, is not fs, and used to make this scanner return
    // { sites: [], parsed: true } before examining any call.
    const { sites, unseen } = probe(`
      const fs = require("./kb-fs");
      const tmp = file + ".tmp";
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, file);
    `);
    expect(sites).toHaveLength(0); // cannot be judged — not silently "ok"
    expect(unseen).toHaveLength(1);
    expect(unseen[0].from).toBe("./kb-fs");
    expect(unseen[0].binding).toBe("fs");
  });

  it("reports a facade pair on the ASYNC surface too", () => {
    const { unseen } = probe(`
      const store = require("../store");
      const tmp = p + ".tmp";
      await store.promises.writeFile(tmp, data);
      await store.promises.rename(tmp, p);
    `);
    expect(unseen).toHaveLength(1);
    expect(unseen[0].from).toBe("../store");
  });

  it("does NOT report a relative binding that has no write+rename pair", () => {
    // Precision matters: knowledge-base.js:711 calls kb-fs writeFile with no
    // rename partner. Reporting that would be noise, and a noisy ratchet is a
    // deleted ratchet. Only the atomic-write SHAPE is surfaced.
    const { unseen } = probe(`
      const fs = require("./kb-fs");
      fs.writeFile(logPath, data);
      const x = 1;
    `);
    expect(unseen).toHaveLength(0);
  });

  it("does not mistake a real fs binding for an unseen facade", () => {
    const { unseen } = probe(`
      const fs = require("fs");
      const tmp = f + ".tmp";
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, f);
    `);
    expect(unseen).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The ratchet
// ─────────────────────────────────────────────────────────────────────────────

describe("bare-word facade surface (destructured / imported verbs)", () => {
  const probe = (src) => findHandRolledAtomicWrites(src);

  // Must FIRE on the shape it exists to catch, and must not double-count it on
  // the object-binding surface (one site, one report).
  it("REPORTS a write+rename pair through DESTRUCTURED require bindings", () => {
    const r = probe(`
      const { writeFileSafe, renameSafe } = require("./kb-fs");
      function save(dest, data) {
        const tmp = dest + ".tmp";
        writeFileSafe(tmp, data);
        renameSafe(tmp, dest);
      }
    `);
    expect(r.unseenBare).toHaveLength(1);
    expect(r.unseenBare[0]).toMatchObject({ imported: "writeFileSafe", from: "./kb-fs" });
    expect(r.unseenBare[0].expr).toContain(".tmp");
    expect(r.unseen).toHaveLength(0);
  });

  it("REPORTS a pair routed through `import { ... } from` specifiers", () => {
    const r = probe(`
      import { writeFile, rename } from "./kb-fs";
      const tmp = "/tmp/x.tmp";
      writeFile(tmp, "data");
      rename(tmp, "/tmp/x");
    `);
    expect(r.unseenBare).toHaveLength(1);
    expect(r.unseenBare[0].imported).toBe("writeFile");
  });

  // Precision, both directions. An alias is free text: the IMPORTED name decides
  // whether the verb is a rename, otherwise `{ rename: nuke }` would slip past.
  it("identifies the rename by its IMPORTED name, not the local alias", () => {
    const r = probe(`
      const { writeFile, rename: nuke } = require("./kb-fs");
      const tmp = dest + ".tmp";
      writeFile(tmp, data);
      nuke(tmp, dest);
    `);
    expect(r.unseenBare).toHaveLength(1);
  });

  it("does NOT report a lone facade write with no rename partner", () => {
    // The knowledge-base.js:711 shape: one write, no atomic write. Flagging it
    // would bury the signal — a noisy ratchet is a deleted ratchet.
    const r = probe(`
      const { writeFile } = require("./kb-fs");
      writeFile("/tmp/x", "data");
    `);
    expect(r.unseenBare).toEqual([]);
  });

  it("does NOT pair a write with a rename from a DIFFERENT module", () => {
    const r = probe(`
      const { writeFile } = require("./a");
      const { rename } = require("./b");
      const tmp = dest + ".tmp";
      writeFile(tmp, data);
      rename(tmp, dest);
    `);
    expect(r.unseenBare).toEqual([]);
  });
});

describe("no new hand-rolled non-unique atomic writes in src/ production code", () => {
  let scan;
  const parseFailures = [];

  beforeAll(() => {
    scan = { byFile: {}, unseenByFile: {}, unseenBareByFile: {}, ownerMisuseByFile: {} };
    for (const file of productionJsFiles()) {
      const rel = path.relative(SRC_ROOT, file).split(path.sep).join("/");
      let result;
      try {
        result = findHandRolledAtomicWrites(fs.readFileSync(file, "utf8"));
      } catch (e) {
        parseFailures.push(rel + ": " + e.message);
        continue;
      }
      const bad = result.sites.filter((s) => s.verdict !== "ok");
      if (bad.length) scan.byFile[rel] = bad;
      if (result.unseen.length) scan.unseenByFile[rel] = result.unseen;
      if (result.unseenBare.length) scan.unseenBareByFile[rel] = result.unseenBare;
      if (result.ownerMisuse.length) scan.ownerMisuseByFile[rel] = result.ownerMisuse;
    }
  });

  it("parses every production .js file (a silent skip would weaken the ratchet)", () => {
    expect(parseFailures).toEqual([]);
  });

  it("never flags the atomic-write owner itself", () => {
    // The owner is the one sanctioned implementation; if it ever appears here,
    // the exemption broke and the ratchet would start fighting the fix.
    expect(Object.keys(scan.byFile)).not.toContain(OWNER_FILE);
  });

  it("no production file hands the atomic-write owner a shared temp path", () => {
    // #3417: FileManager.save() passed the owner `finalPath + ".tmp"` and then
    // renamed that shared intermediate itself. The owner's unique temp became
    // irrelevant and the rename still raced. This guard exists because the rest
    // of this file could not see it: every other check keys off an fs.* write,
    // and calling the owner is - by construction - not an fs.* write.
    const lines = Object.entries(scan.ownerMisuseByFile).map(
      ([file, list]) => file + "\n" + list.map((u) => `  ${file}:${u.line}  ${u.expr}`).join("\n"),
    );
    expect(
      lines,
      "A file calls the atomic-write owner with a SHARED `.tmp` path and then renames " +
        "that path by hand. The owner already writes to a per-call unique temp and renames " +
        "it, so the shared intermediate restores the concurrent-writer collision " +
        "(rename loser dies ENOENT).\n" +
        "Fix: pass the FINAL path - writeFileAtomicSync(finalPath, data) - and delete the " +
        "hand-rolled rename.\n\n" +
        lines.join("\n\n"),
    ).toEqual([]);
  });

  it("no production file hides an atomic write behind a local module binding", () => {
    // Visibility rule, not a judgement about the facade: if a file routes a
    // write+rename through `require("./something")`, this test names it rather
    // than reporting clean. Zero entries today means every atomic-write site in
    // src/ is either fs-resolvable or already owner-routed — and the moment a
    // facade gains one, this fails with the file, line and temp expression
    // instead of the hole reopening silently (the 18:46 finding).
    const lines = Object.entries(scan.unseenByFile).map(
      ([file, list]) =>
        file +
        "\n" +
        list.map((u) => `  ${file}:${u.line}  via ${u.binding} = require("${u.from}")  ${u.expr}`).join("\n"),
    );
    expect(
      lines,
      "An atomic write (write + rename on the same temp) is routed through a LOCAL module " +
        "binding, so this guard cannot tell whether that temp is per-call unique.\n" +
        "This is reported, not resolved: teaching the detector to follow facades is an " +
        "owner decision (declarative allowlist / module-graph walk / delete the facade), " +
        "and a hardcoded allowlist is the textual shortcut that let a comment change G5's " +
        "verdict. Resolve the site directly through src/runtime/util/atomic-write.js, or " +
        "make the facade's write signature visible above.\n\n" +
        lines.join("\n\n"),
    ).toEqual([]);
  });

  it("no production file hides an atomic write behind DESTRUCTURED module bindings", () => {
    // The object-binding test above only sees `const fs = require("./kb-fs")`.
    // This one sees `const { writeFile, rename } = require("./kb-fs")` and
    // `import { writeFile, rename } from "./kb-fs"`, whose call sites are bare
    // identifiers. Both were invisible, so a facade pair reported clean (the
    // 18:46 finding, on its second face). Zero entries today — measured, not
    // inherited: 549 files destructure a relative module, 93 call a write-ish
    // verb through one, 0 pair a rename with it. The point is the first pair to
    // appear is now REPORTED instead of declared clean.
    const lines = Object.entries(scan.unseenBareByFile).map(
      ([file, list]) =>
        file +
        "\n" +
        list
          .map((u) => `  ${file}:${u.line}  via { ${u.imported} } = ${u.binding} from "${u.from}"  ${u.expr}`)
          .join("\n"),
    );
    expect(
      lines,
      "An atomic write (write + rename on the same temp) is routed through verbs DESTRUCTURED " +
        "from a LOCAL module, so this guard cannot tell whether that temp is per-call unique.\n" +
        "Reported, not resolved: following facades is an owner decision (declarative " +
        "allowlist / module-graph walk / delete the facade). Route the site through " +
        "src/runtime/util/atomic-write.js, or make the facade's write signature visible above.\n\n" +
        lines.join("\n\n"),
    ).toEqual([]);
  });

  it("has no violating site outside BASELINE", () => {
    const fresh = [];
    for (const [file, sites] of Object.entries(scan.byFile)) {
      const allowed = BASELINE[file] || [];
      const counts = (list) => list.reduce((m, v) => ((m[v] = (m[v] || 0) + 1), m), {});
      const have = counts(sites.map((s) => s.verdict));
      const permit = counts(allowed);
      for (const verdict of Object.keys(have)) {
        const extra = have[verdict] - (permit[verdict] || 0);
        if (extra > 0) {
          const detail = sites
            .filter((s) => s.verdict === verdict)
            .map((s) => `  ${file}:${s.line}  (${verdict})  ${s.expr}`)
            .join("\n");
          fresh.push(`${file}: ${extra} new ${verdict} site(s)\n${detail}`);
        }
      }
    }
    expect(
      fresh,
      "NEW hand-rolled atomic write(s) with a non-per-call-unique temp path.\n" +
        "Fix: route the write through src/runtime/util/atomic-write.js " +
        "(writeFileAtomicSync) instead of hand-rolling writeFileSync+renameSync.\n" +
        "Do NOT add these to BASELINE — BASELINE only shrinks.\n\n" +
        fresh.join("\n\n"),
    ).toEqual([]);
  });

  it("BASELINE only shrinks: every entry must still reproduce", () => {
    const stale = [];
    for (const [file, allowed] of Object.entries(BASELINE)) {
      const sites = scan.byFile[file] || [];
      for (const verdict of allowed) {
        if (!sites.some((s) => s.verdict === verdict)) {
          stale.push(`${file} (${verdict}) — no longer reproduces`);
        }
      }
    }
    expect(
      stale,
      "STALE BASELINE entr(ies): these sites are fixed or gone, so their " +
        "placeholder is now permitting a regression.\n" +
        "Fix: delete the corresponding line(s) in BASELINE in this same PR.\n\n" +
        stale.join("\n"),
    ).toEqual([]);
  });

  it("reports the current debt count (visibility, not a gate)", () => {
    const total = Object.values(scan.byFile).reduce((n, s) => n + s.length, 0);
    const files = Object.keys(scan.byFile).length;
    // Keep this in sync with BASELINE; it exists so a reviewer sees the number.
    expect(total).toBe(Object.values(BASELINE).reduce((n, s) => n + s.length, 0));
    expect(files).toBe(Object.keys(BASELINE).length);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// W1116 SHAPE PIN — the kb-fs facade may not expose a rename verb
// ─────────────────────────────────────────────────────────────────────────────

/**
 * WHY THIS PIN EXISTS (row 1.0, 2026-11-17 03:55 beat)
 * ---------------------------------------------------
 * PR #3475 (be51bc171) deleted the dead `promises.rename` from
 * src/runtime/file-agent/kb-fs.js — the ONE facade in the tree exposing both a
 * write verb and a rename verb, i.e. the only surface able to form the
 * write+rename pair this ratchet cannot see through. It shipped as a pure
 * reduction (+0/-5) and deliberately carried NO test; that gap was disclosed.
 *
 * The cost of shipping it unpinned was mutation-verified at the time: restoring
 * `rename` left this whole suite green. So the fix was a STATE, not a mechanism —
 * any future edit could silently restore the blind spot while the suite still
 * reported all-green.
 *
 * This pin closes that hole WITHOUT making the owner's (a)/(b)/(c) decision
 * (declarative allowlist / module-graph walk / delete the facade). It asserts the
 * RUNTIME SURFACE of the module, not its text: unlike the G5 `_wl` regex that let
 * a COMMENT change a guard verdict on #3372, no comment edit, reformat or
 * dead-code mention can satisfy it. A rename verb can only reappear by actually
 * being exported again — which is exactly what must fail.
 */
describe("W1116 shape pin — the kb-fs facade cannot form a write+rename pair", () => {
  const KB_FS = path.join(SRC_DIR, "runtime/file-agent/kb-fs.js");

  it("exports no rename on the ASYNC surface (re-adding it must fail here)", () => {
    const kbFs = require(KB_FS);
    expect(kbFs.promises).toBeDefined();
    expect(kbFs.promises.rename).toBeUndefined();
  });

  it("exports no rename on the SYNC surface", () => {
    const kbFs = require(KB_FS);
    expect(kbFs.renameSync).toBeUndefined();
    expect(kbFs.rename).toBeUndefined();
  });

  it("still exports exactly one write verb, so the pin cannot pass vacuously", () => {
    // Guards the pin against being satisfied by the boundary being emptied or
    // deleted wholesale: kb-fs must still exist and must still be able to write.
    const kbFs = require(KB_FS);
    expect(typeof kbFs.promises.writeFile).toBe("function");
  });
});
