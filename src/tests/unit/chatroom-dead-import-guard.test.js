/**
 * chatroom-dead-import-guard.test.js — destructured require must exist in target exports
 *
 * WHY (P2-8, 2026-10-24): AME C60 (e6032cfa) migrated the _processMessage P9-P10
 * zone byte-verbatim to relay-pm-pipeline.js but hand-wrote the new import as
 *   const { buildAssetHandleSnapshot } = require("./relay-utils");
 * while the function has ALWAYS lived in relay-helpers.js (never relay-utils).
 * Destructuring a missing export yields undefined — no load-time error, only a
 * runtime TypeError ("buildAssetHandleSnapshot is not a function") when the
 * attachment-ledger path fired. Silent for 5 days; Brian 7 hits / David 2 hits
 * (every attachment-bearing user message lost its AI reply).
 *
 * This guard scans EVERY src/chatroom/*.js destructured relative require and
 * asserts each destructured name exists in the target's literal module.exports
 * block — catches the whole class, not just this instance.
 */

const fs = require("fs");
const path = require("path");

const CHATROOM_DIR = path.resolve(__dirname, "..", "..", "chatroom");

// [W1115 2026-11-15] Top-level comma split of the literal export span, with
// `key: value` entries normalised to their key. Shared by the depth-walking
// scanner below so brace nesting is handled in ONE place.
function exportNamesFromSpan(span) {
  const names = new Set();
  let depth = 0;
  let cur = "";
  for (const ch of span) {
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      names.add(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  names.add(cur.trim());
  for (const n of Array.from(names)) {
    if (/^[A-Za-z_$][\w$]*$/.test(n)) continue; // bare export name
    const keyed = n.match(/^([A-Za-z_$][\w$]*)\s*:/); // key: value (fn, arrow, ...)
    if (keyed) {
      names.delete(n);
      names.add(keyed[1]);
    } else {
      names.delete(n); // empty / spread / non-literal entries — out of scope
    }
  }
  return names;
}

function literalExportNames(fileText) {
  // [W1115 2026-11-15] Depth-walking literal scanner. The old
  // /module\.exports\s*=\s*\{([^}]*)\}/ stopped at the FIRST '}', so any export
  // entry with nested braces (_trailState: () => ({ ... }), _trailReset: () => { ... })
  // truncated the block: every name sorted after it was invisible. That made
  // the guard false-red (13 phantom "missing" wire* exports after 8b9346edb
  // added the trail helpers to nerve-endpoints-groups.js) AND hid any real
  // dead import sorting after a nested entry. Walk the literal with a depth
  // counter; skip string bodies so a quoted '}' cannot end the block early.
  const start = fileText.search(/module\.exports\s*=\s*\{/);
  if (start === -1) return null; // non-literal exports (function/alias/...) — out of scope
  const open = fileText.indexOf("{", start);
  let depth = 0;
  let inStr = null;
  for (let i = open; i < fileText.length; i++) {
    const ch = fileText[i];
    if (inStr) {
      if (ch === inStr && fileText[i - 1] !== "\\") inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return exportNamesFromSpan(fileText.slice(open + 1, i));
    }
  }
  return null; // unterminated literal — out of scope, same contract as before
}

function collectViolations(dir = CHATROOM_DIR) {
  const violations = [];
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith(".js")) continue;
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    const re = /const\s*\{([^}]*)\}\s*=\s*require\("\.\/([^"]+)"\)/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const names = m[1]
        .split(",")
        // [P3-62 2026-10-29] strip comments INSIDE the destructuring before taking
        // names — aeac8b19 added a trailing `// P0 FIX ...` note inside a require
        // in nerve-endpoints.js and this guard parsed the comment text as an
        // import name, turning main permanently red for the whole team.
        .map((s) =>
          s
            .replace(/\/\*[\s\S]*?\*\//g, " ")
            .replace(/\/\/[^\n]*/g, " ")
            .trim(),
        )
        .filter(Boolean);
      const rel = m[2].endsWith(".js") ? m[2] : m[2] + ".js";
      const target = path.join(dir, rel);
      if (!fs.existsSync(target)) {
        violations.push(`${f}: require("./${m[2]}") — target file missing`);
        continue;
      }
      const exports = literalExportNames(fs.readFileSync(target, "utf8"));
      if (!exports) continue;
      for (const raw of names) {
        // [W2 2026-12-13] Normalise ALIASED destructuring (`exportedKey: localName`)
        // to the exported key before comparing. #5135 rewrote relay-attachment-methods.js to
        //   const { extractJpegsFromPdf: _extractJpegsFromPdf } = require("./relay-attachment-probe");
        // which is a LIVE import (probe.js exports extractJpegsFromPdf) — but the raw
        // `key: local` string can never match the export set, so main went falsely red.
        // exportNamesFromSpan() already normalises `key: value` on the module.exports side;
        // this is the identical normalisation on the import side. Plain names are untouched,
        // so the P3-62 / W1115 negative controls keep their exact violation messages.
        const n = raw.replace(/^([A-Za-z_$][\w$]*)\s*:\s*[\s\S]*$/, "$1");
        if (!exports.has(n)) {
          violations.push(`${f}: destructures '${raw}' but ./${rel} does not export it`);
        }
      }
    }
  }
  return violations;
}

describe("chatroom dead-import guard (P2-8 class fix)", () => {
  test("every destructured relative require resolves in target module.exports", () => {
    const violations = collectViolations();
    expect(violations).toEqual([]);
  });

  test("regression anchor: relay-pm-pipeline imports buildAssetHandleSnapshot from relay-helpers", () => {
    const pm = fs.readFileSync(path.join(CHATROOM_DIR, "relay-pm-pipeline.js"), "utf8");
    expect(pm).toContain('const { buildAssetHandleSnapshot } = require("./relay-helpers");');
    expect(pm).not.toContain('require("./relay-utils")');
    const helpers = fs.readFileSync(path.join(CHATROOM_DIR, "relay-helpers.js"), "utf8");
    expect(literalExportNames(helpers).has("buildAssetHandleSnapshot")).toBe(true);
  });

  // [P3-62] negative control: comments inside a destructuring must never be
  // parsed as import names, while a genuinely dead import must still be caught.
  test("P3-62: comments inside destructuring are stripped; dead imports still flagged", () => {
    const os = require("os");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dig-p362-"));
    try {
      fs.writeFileSync(path.join(tmp, "fake-target.js"), "module.exports = { realFn, ghostFn };\n");
      fs.writeFileSync(
        path.join(tmp, "fake-user.js"),
        [
          "const {",
          "  realFn, // P0 FIX 2026-10-28: proper setter (was an implicit global)",
          "  /* block comment about intent */ otherFn,",
          '} = require("./fake-target");',
          "",
        ].join("\n"),
      );
      const violations = collectViolations(tmp);
      // otherFn is destructured but NOT exported by fake-target — that is the
      // one real violation; the comments must not appear as phantom names.
      expect(violations).toEqual(["fake-user.js: destructures 'otherFn' but ./fake-target.js does not export it"]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  // [W1115] regression anchor: nested-brace export entries must not truncate
  // the literal block. This is the exact shape that made main false-red for a
  // week (8b9346edb trail helpers + 13 wire* exports in nerve-endpoints-groups.js).
  test("W1115: nested-brace export entries keep later names visible; dead names after them still flagged", () => {
    const os = require("os");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dig-w1115-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "fake-nested.js"),
        [
          "const _seen = new Set();",
          "module.exports = {",
          "  _trailOnce,",
          "  _trailState: () => ({ seen: Array.from(_seen) }),",
          "  _trailReset: () => { _seen.clear(); },",
          "  realAfter,",
          "};",
          "",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "fake-nested-user.js"),
        ["const {", "  _trailOnce,", "  realAfter,", "  ghostAfter,", '} = require("./fake-nested");', ""].join("\n"),
      );
      const violations = collectViolations(tmp);
      expect(violations).toEqual([
        "fake-nested-user.js: destructures 'ghostAfter' but ./fake-nested.js does not export it",
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
