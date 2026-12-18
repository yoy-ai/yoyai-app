/**
 * Tool Definition ↔ Dispatch Parity Guard
 *
 * WHY: on 2026-10-17 an audit found `listen_microphone` declared in
 * tool-definitions.js (and permission-gated, and listed in self-knowledge.js)
 * but with NO dispatch case in tool-executor.js. The model could call it and
 * the executor would always fail — a "ghost tool". Nothing caught it because
 * no test compares the advertised catalog against the executor's switch.
 *
 * This test closes that hole: every tool the model is TOLD about must have a
 * real execution path.
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const DEFS = path.join(ROOT, "src/tool-handlers/tool-definitions.js");
const DEFS_DIR = path.join(ROOT, "src/tool-handlers/tool-definitions");
const EXEC = path.join(ROOT, "src/tool-executor.js");

/** Names declared in the model-facing catalog. */
function declaredToolNames() {
  let src = fs.readFileSync(DEFS, "utf8");
  // [AME u210] catalog batches split to tool-definitions/ — scan the dir too
  for (const f of fs.readdirSync(DEFS_DIR)) {
    if (f.endsWith(".js")) src += fs.readFileSync(path.join(DEFS_DIR, f), "utf8");
  }
  const names = [];
  // `function: { ... name: "x" ... }`
  const re = /function:\s*\{[\s\S]{0,200}?name:\s*["']([a-zA-Z0-9_\-]+)["']/g;
  let m;
  while ((m = re.exec(src)) !== null) names.push(m[1]);
  return names;
}

/** Tool names with a `case "x":` arm in the executor switch. */
function dispatchedToolNames() {
  const src = fs.readFileSync(EXEC, "utf8");
  const out = new Set();
  const re = /case\s+["']([a-zA-Z0-9_\-]+)["']\s*:/g;
  let m;
  while ((m = re.exec(src)) !== null) out.add(m[1]);
  return out;
}

describe("tool definition ↔ dispatch parity", () => {
  const declared = declaredToolNames();
  const dispatched = dispatchedToolNames();

  it("parses a non-trivial catalog (sanity)", () => {
    expect(declared.length).toBeGreaterThan(50);
    expect(dispatched.size).toBeGreaterThan(50);
  });

  it("has no duplicate declarations", () => {
    const seen = new Set();
    const dups = [];
    for (const n of declared) {
      if (seen.has(n)) dups.push(n);
      seen.add(n);
    }
    expect(dups).toEqual([]);
  });

  it("every declared tool has a dispatch case (no ghost tools)", () => {
    const ghosts = [...new Set(declared)].filter((n) => !dispatched.has(n));
    expect(ghosts, `Ghost tools declared to the model but unreachable:\n${ghosts.join("\n")}`).toEqual([]);
  });
});
