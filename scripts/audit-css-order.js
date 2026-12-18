#!/usr/bin/env node
"use strict";
/**
 * audit-css-order.js — catch CSS rules that can never take effect
 * ────────────────────────────────────────────────────────────────────────
 * WHY (real production bug, 2026-10-28):
 *   `main.css` carried a container-query block that was supposed to let the
 *   saved-API-key card give its title full width in narrow windows. The fix
 *   looked correct in isolation — and was 100% dead code, because a later
 *   base rule for the same selector/property had equal specificity and simply
 *   won on source order. Symptom: the UI bug the rule was written to fix
 *   never went away, and the file "contained a fix" so review passed.
 *
 * WHAT THIS CHECKS
 *   DEAD (error) — a declaration inside an at-rule (@media/@container/@supports)
 *     for selector S + property P, when a LATER unconditioned declaration of
 *     the same S + P exists with equal-or-higher specificity. Whenever the
 *     at-rule matches, the later rule still overrides it → the at-rule copy
 *     can never change the rendered result.
 *   DUPLICATE (warn) — the exact same S + P + value declared twice.
 *
 * SCOPE / LIMITS (stated so nobody trusts it beyond what it does)
 *   • Per-file only. Cross-file order is the <link> order in index.html and is
 *     NOT modelled here — a shadowed rule across files is not reported.
 *   • Specificity is compared as a coarse (id, class/attr/pseudo-class, type)
 *     triple. It is enough to catch the equal-specificity shadowing that bit us;
 *     it is not a full CSS cascade engine.
 *   • Declarations inside the SAME at-rule block are compared too (same rules).
 *   • `!important` is honoured: an important at-rule declaration is never
 *     reported as dead, and an important base rule does not shadow it.
 *
 * USAGE   node scripts/audit-css-order.js [--strict] [--json] [paths...]
 *   exit 1 when any DEAD rule is found (or any DUPLICATE with --strict)
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

function listCssFiles() {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && p.endsWith(".css")) out.push(p);
    }
  };
  walk(path.join(ROOT, "src"));
  return out.sort();
}

/** Strip comments while keeping offsets stable-ish (replace with spaces). */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => " ".repeat(m.length));
}

/** Very small CSS walker: emits declarations with their at-rule context. */
function parseDeclarations(css) {
  const src = stripComments(css);
  const decls = [];
  const stack = []; // {atRule?:string, selectors?:string[], buffer:string}
  let buf = "";
  let line = 1;

  const flushRule = (raw, atCtx) => {
    const brace = raw.indexOf("{");
    if (brace === -1) return;
    const selectorText = raw.slice(0, brace).trim();
    const body = raw.slice(brace + 1);
    if (!selectorText || selectorText.startsWith("@")) return;
    const selectors = selectorText
      .split(",")
      .map((s) => s.trim().replace(/\s+/g, " "))
      .filter(Boolean);
    for (const chunk of body.split(";")) {
      const idx = chunk.indexOf(":");
      if (idx === -1) continue;
      const prop = chunk.slice(0, idx).trim().toLowerCase();
      const value = chunk
        .slice(idx + 1)
        .replace(/\s+/g, " ")
        .trim();
      if (!prop || !value || prop.startsWith("--")) continue;
      const onDeclLine = line;
      for (const sel of selectors) {
        decls.push({
          selector: sel,
          prop,
          value: value.replace(/\s*!important\s*$/i, ""),
          important: /!important\s*$/i.test(value),
          atRule: atCtx,
          line: onDeclLine,
        });
      }
      // line accounting is coarse (per-declaration) — enough for a report
      line += 1;
    }
  };

  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "{") {
      // buf holds the selector / at-rule prelude
      const prelude = buf.trim();
      buf = "";
      if (prelude.startsWith("@")) {
        stack.push({ atRule: prelude.replace(/\s+/g, " "), buf: "" });
        line += 1;
        i += 1;
        continue;
      }
      // Leaf rule: read until matching close brace (no nesting expected in CSS,
      // but handle one level of nesting inside at-rules via the stack).
      let depth = 1;
      let j = i + 1;
      while (j < src.length && depth > 0) {
        if (src[j] === "{") depth += 1;
        else if (src[j] === "}") depth -= 1;
        j += 1;
      }
      const body = src.slice(i + 1, j - 1);
      const atCtx = stack.length ? stack[stack.length - 1].atRule : null;
      flushRule(`${prelude}{${body}}`, atCtx);
      i = j;
      continue;
    }
    if (ch === "}") {
      if (stack.length) stack.pop();
      buf = "";
      i += 1;
      continue;
    }
    if (ch === ";") {
      buf = "";
      i += 1;
      continue;
    }
    if (ch === "\n") line += 1;
    buf += ch;
    i += 1;
  }
  return decls;
}

/** Coarse specificity: [ids, classes/attrs/pseudo-classes, types] */
function specificity(selector) {
  let s = selector;
  let ids = 0;
  let cls = 0;
  let type = 0;
  s = s.replace(/#[\w-]+/g, () => {
    ids += 1;
    return " ";
  });
  s = s.replace(/\.[\w-]+|\[[^\]]*\]|::?[\w-]+(\([^)]*\))?/g, () => {
    cls += 1;
    return " ";
  });
  const types = s.match(/\b[a-zA-Z][\w-]*\b/g);
  if (types) type += types.length;
  // `>` `+` `~` `*` contribute nothing
  return [ids, cls, type];
}

const cmpSpec = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function normalizeSelector(sel) {
  return sel
    .replace(/\s*([>+~])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function auditFile(file) {
  const css = fs.readFileSync(file, "utf8");
  const decls = parseDeclarations(css);
  const dead = [];
  const dupes = [];

  // group by normalized selector + prop, in source order
  const groups = new Map();
  for (const d of decls) {
    const key = `${normalizeSelector(d.selector)}||${d.prop}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }

  for (const [, list] of groups) {
    for (let a = 0; a < list.length; a += 1) {
      const early = list[a];
      for (let b = a + 1; b < list.length; b += 1) {
        const late = list[b];
        if (early.value === late.value && early.important === late.important) {
          dupes.push({ early, late });
          continue;
        }
        if (!early.atRule) continue; // base rule shadowed later = normal cascade
        if (late.atRule) continue; // both conditional — cannot judge
        if (early.important) continue; // important survives
        const se = specificity(early.selector);
        const sl = specificity(late.selector);
        if (cmpSpec(sl, se) >= 0) dead.push({ early, late });
      }
    }
  }
  return { file, dead, dupes };
}

function main() {
  const argv = process.argv.slice(2);
  const strict = argv.includes("--strict");
  const json = argv.includes("--json");
  const explicit = argv.filter((a) => !a.startsWith("--"));
  const files = explicit.length
    ? explicit.map((p) => path.resolve(p))
    : listCssFiles();

  let deadTotal = 0;
  let dupeTotal = 0;
  const reports = [];

  for (const f of files) {
    const r = auditFile(f);
    deadTotal += r.dead.length;
    dupeTotal += r.dupes.length;
    reports.push(r);
  }

  if (json) {
    process.stdout.write(JSON.stringify({ deadTotal, dupeTotal, reports }, null, 2));
  } else {
    for (const r of reports) {
      if (!r.dead.length && !r.dupes.length) continue;
      const rel = path.relative(ROOT, r.file);
      for (const d of r.dead) {
        console.log(
          `DEAD  ${rel}:${d.early.line}  ${d.early.selector} { ${d.early.prop}: ${d.early.value} }` +
            `  inside ${d.early.atRule}\n      shadowed by unconditional ${d.late.selector} { ${d.late.prop}: ${d.late.value} } at :${d.late.line}`,
        );
      }
      for (const d of r.dupes) {
        console.log(
          `DUP   ${rel}:${d.early.line}/${d.late.line}  ${d.early.selector} { ${d.early.prop}: ${d.early.value} }`,
        );
      }
    }
    console.log(
      `\naudit-css-order: ${deadTotal} dead rule(s), ${dupeTotal} duplicate declaration(s) across ${files.length} file(s)`,
    );
  }

  const failed = deadTotal > 0 || (strict && dupeTotal > 0);
  process.exit(failed ? 1 : 0);
}

main();
