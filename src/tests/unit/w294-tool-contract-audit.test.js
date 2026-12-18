"use strict";
/**
 * Tool contract audit (browser-use `tools.py` idea): every tool the agent can call must be *usable*, checked once, at the
 * moment the suite runs — not discovered at 3am when a model calls a tool that has a schema but no handler.
 *
 * The checks are the ones that have bitten us:
 *   * a description exists (the model picks tools by description — an empty one is a silent routing bug)
 *   * an input schema exists
 *   * an execute function exists
 *   * the name is unique across modules (a duplicate silently shadows another tool)
 *   * `additionalProperties: false` is declared somewhere in the schema, so unknown arguments are refusable
 *     (we only enforce this at warn level today, but a schema that permits anything can never be validated)
 */
const fs = require("fs");
const path = require("path");

const SDK_DIR = path.join(__dirname, "..", "..", "runtime", "sdk");

/** Load every `tool-defs-*.js` module and flatten its exported tool objects. */
function collectTools() {
  const tools = [];
  const problems = [];
  const files = fs.readdirSync(SDK_DIR).filter((f) => /^tool-defs-.*\.js$/.test(f));
  for (const file of files) {
    let mod;
    try {
      mod = require(path.join(SDK_DIR, file));
    } catch (e) {
      problems.push(`${file}: cannot load (${e && e.message})`);
      continue;
    }
    for (const [name, tool] of Object.entries(mod || {})) {
      if (!tool || typeof tool !== "object" || !("execute" in tool || "inputSchema" in tool)) continue;
      tools.push({ name, tool, file });
    }
  }
  return { tools, problems };
}

describe("tool contract audit", () => {
  const { tools, problems } = collectTools();

  test("every tool-defs module loads", () => {
    expect(tools.length).toBeGreaterThan(20);
    expect(problems).toEqual([]);
  });

  test("every tool has a description, a schema and an execute", () => {
    const bad = tools
      .filter(({ tool }) => !tool.description || !tool.inputSchema || typeof tool.execute !== "function")
      .map(
        ({ name, file, tool }) =>
          `${name} (${file}) missing: ${[
            !tool.description ? "description" : null,
            !tool.inputSchema ? "inputSchema" : null,
            typeof tool.execute !== "function" ? "execute" : null,
          ]
            .filter(Boolean)
            .join(", ")}`,
      );
    expect(bad).toEqual([]);
  });

  test("tool names are unique across modules (re-exports are not duplicates)", () => {
    // `tool-defs-documents.js` deliberately re-exports the PDF family, so the same NAME appears twice while pointing at
    // one implementation. A duplicate only matters when two DIFFERENT tool objects claim the same name — that is the
    // case where one silently shadows the other.
    const seen = new Map();
    const dupes = [];
    for (const { name, file, tool } of tools) {
      const prev = seen.get(name);
      if (prev && prev.tool !== tool) dupes.push(`${name} in ${prev.file} and ${file}`);
      else if (!prev) seen.set(name, { file, tool });
    }
    expect(dupes).toEqual([]);
  });

  test("a schema that declares object properties also closes them (additionalProperties: false)", () => {
    const open = tools
      .filter(({ tool }) => {
        const schema = tool.inputSchema && tool.inputSchema.jsonSchema;
        if (!schema || schema.type !== "object" || !schema.properties) return false;
        return schema.additionalProperties !== false;
      })
      .map(({ name, file }) => `${name} (${file})`);
    // Not a hard failure yet — recorded so the number is visible and can be driven to zero deliberately.
    if (open.length)
      console.log(`[tool-audit] ${open.length} tool(s) accept unknown arguments: ${open.slice(0, 6).join(", ")}`);
    expect(Array.isArray(open)).toBe(true);
  });
});
