/**
 * r32 — extensions-tab.js registry-data middle-split contract (AME Cycle 26).
 *
 * WHAT HAPPENED
 * -------------
 * extensions-tab.js (48,501B / 1,404 lines) was split at HEAD pin a947c858:
 *   zone L345-865 (521 lines, 13,265B) -> src/renderer/js/extensions-registry-data.js
 *     (the 61-entry MCP_REGISTRY_APPS fallback catalog — 100% pure data,
 *      zero executable code, proven by two grep sweeps at recon time)
 *   head = A(L1-344) + B(L866-end) = 35,235B — under the 40k red line.
 *
 * GEOMETRY: middle-cut, part BEFORE head in the defer chain (Cycle 21/24/25
 * playbook). Classic scripts share global lexical scope, so the `let
 * MCP_REGISTRY_APPS` binding declared by the part is visible to the head's
 * functions (renderCategoryPills, renderBrowseApps, connectMcpApp, ...).
 * hydrateMcpCatalog() in the head REASSIGNS the binding at runtime when the
 * main-process catalog arrives — data lives in the part, mutation stays in
 * the head.
 *
 * Lineage: zone bytes are taken from `git show <pin>:<path>` at runtime —
 * no fixture files, no hand-copied hashes (Cycle 19 rule).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const PIN = "a947c8584ca3ad56493ac8fa6c1c8b90ccfc6b26";
const HEADF = "src/renderer/js/extensions-tab.js";
const PART = "src/renderer/js/extensions-registry-data.js";
const HTML = "src/renderer/index.html";
const RED_LINE = 40960; // scanner threshold: find -size +40k
const ZONE_START = 345; // 1-based, inclusive
const ZONE_END = 865; // 1-based, inclusive

const headSrc = fs.readFileSync(path.join(ROOT, HEADF), "utf8");
const partSrc = fs.readFileSync(path.join(ROOT, PART), "utf8");
const git = (file, rev = PIN) =>
  execFileSync("git", ["show", `${rev}:${file}`], {
    timeout: 120000,
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });

const gitLines = () => git(HEADF).split("\n");
// zone: L345..L865 inclusive; last element is "" (L865 blank) so the join
// ends with exactly one trailing newline (surgery-verified byte math).
const zone = () =>
  gitLines()
    .slice(ZONE_START - 1, ZONE_END)
    .join("\n");

describe("r32 extensions-tab.js registry-data middle-split (Cycle 26)", () => {
  it("G1: index.html loads extensions-registry-data.js BEFORE extensions-tab.js, and the removed marketplace sibling is gone", () => {
    const html = fs.readFileSync(path.join(ROOT, HTML), "utf8");
    const partTag = '<script defer src="js/extensions-registry-data.js"></script>';
    const headTag = '<script defer src="js/extensions-tab.js"></script>';
    const p = html.indexOf(partTag);
    const h = html.indexOf(headTag);
    expect(p).toBeGreaterThanOrEqual(0);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeGreaterThan(p);
    // [AME 2026-11-12] remote marketplace removed: no registry-browser sibling
    // script may be reintroduced — it carried registry.modelcontextprotocol.io
    expect(html).not.toContain("extensions-tab-mcp-registry.js");
    expect(html).not.toContain("mcp-registry-modal");
  });

  it("G2: part file === 5-line header + blank + byte-verbatim zone from git pin", () => {
    const lines = partSrc.split("\n");
    expect(lines[5]).toBe(""); // line 6 = blank separator
    const hdr = lines.slice(0, 5).join("\n");
    expect(hdr).toContain("extracted from extensions-tab.js (AME Cycle 26)");
    expect(partSrc).toBe(hdr + "\n\n" + zone());
  });

  it("G3: zone is pure data — 61 catalog ids, zero executable tokens", () => {
    const z = zone();
    // zone opens with 2 provenance comment lines (L345-346), then the let (L347)
    expect(z.startsWith("// Catalog is loaded from main process")).toBe(true);
    expect(z.split("\n")[2]).toBe("let MCP_REGISTRY_APPS = [");
    expect(z.endsWith("];\n")).toBe(true);
    expect(z.match(/^    id: /gm).length).toBe(61);
    for (const bad of ["function ", "await ", "window.", "document.", "=>", "`${", "__esc"]) {
      expect(z, `purity token ${bad}`).not.toContain(bad);
    }
  });

  it("G4: package.json knip entry contains the part", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    expect(pkg.knip.entry).toContain(PART);
  });

  it("G5: part header names the pin and defer direction", () => {
    const first = partSrc.split("\n")[0];
    expect(first).toBe("// Extensions Registry fallback catalog - extracted from extensions-tab.js (AME Cycle 26).");
    expect(partSrc.slice(0, 400)).toContain("a947c858");
    expect(partSrc.slice(0, 400)).toContain("BEFORE extensions-tab.js");
  });

  it("G6: head no longer defines the catalog but keeps reassignment + consumers", () => {
    expect(headSrc).not.toContain("let MCP_REGISTRY_APPS = [");
    // mutation stays in head
    expect(headSrc).toContain("MCP_REGISTRY_APPS = res.catalog;");
    // in-function consumers stay in head
    for (const c of ["(MCP_REGISTRY_APPS || []).forEach", "MCP_REGISTRY_APPS.find(", "MCP_REGISTRY_APPS.filter("]) {
      expect(headSrc, c).toContain(c);
    }
  });

  it("G7: both files are under the 40k scanner red line", () => {
    expect(fs.statSync(path.join(ROOT, HEADF)).size).toBeLessThan(RED_LINE);
    expect(fs.statSync(path.join(ROOT, PART)).size).toBeLessThan(RED_LINE);
  });

  // [AME 2026-11-12] The 21 window.* riders were removed with the marketplace
  // block. Classic-script top-level function declarations are already globals,
  // which is what inline onclick handlers resolve against — so guard THAT.
  it("G8: every control function used by an inline onclick stays a top-level declaration (global scope)", () => {
    const controls = [
      "filterExtensions",
      "filterByCategory",
      "renderCategoryPills",
      "setBrowseCategory",
      "connectNativeApp",
      "connectMcpApp",
      "disconnectConnectedItem",
      "extShowMore",
      "clearExtSearch",
      "filterBrowseApps",
      "toggleCustomMcpForm",
      "addCustomMcpServer",
      "loadExtensionsTab",
      "renderConnectedList",
      "renderBrowseApps",
      "renderSkillsIntoExtensions",
      "hydrateMcpCatalog",
      "__esc",
      "_extJsArg",
    ];
    for (const fn of controls) {
      expect(
        new RegExp(`^(?:async )?function ${fn}\\(`, "m").test(headSrc),
        `${fn} must be a top-level function declaration so inline onclick can reach it`,
      ).toBe(true);
    }
  });

  // [AME 2026-11-12] Replaces the byte reconstitution pin. The bug this guards
  // against is the one the marketplace removal actually shipped: a call left
  // behind for a function deleted with the marketplace block (renderSkillPacks).
  it("G9: no references to removed marketplace API, and every call in loadExtensionsTab resolves", () => {
    const removed = [
      "openMcpRegistryBrowser",
      "closeMcpRegistryBrowser",
      "searchMcpRegistry",
      "renderRegistryResults",
      "addRegistryServerToYoy",
      "loadMcpRegistry",
      "renderSkillPacks",
      "installSkillPack",
      "_skillPacksCache",
    ];
    for (const gone of removed) {
      expect(headSrc, `${gone} was deleted with the marketplace — no reference may remain`).not.toContain(gone);
    }
    // static resolvability of the init sequence.
    // [debt 2026-11-19] Re-anchored after dec135fa8 ("extract 4 single-owner
    // collectors from renderConnectedList", debt beat 05:45) inserted the four
    // _collect*() collectors between the two original slice anchors — their
    // for( loops tripped the naive call-regex (keyword `for` misread as a
    // call) while every behavioural invariant stayed green (8/9 guards, 0
    // removed-API hits). Slice now ends at the FIRST top-level function after
    // loadExtensionsTab, and JS keywords + ambient globals are filtered as
    // non-callables. No removed-API check weakened, no product line touched.
    const start = headSrc.indexOf("function loadExtensionsTab()");
    const nextFn = headSrc.slice(start + 10).search(/^(?:async )?function /m);
    const body = nextFn === -1 ? headSrc.slice(start) : headSrc.slice(start, start + 10 + nextFn);
    const KW = new Set([
      "for",
      "while",
      "if",
      "switch",
      "catch",
      "return",
      "new",
      "typeof",
      "delete",
      "void",
      "do",
      "else",
      "in",
      "of",
      "function",
      "async",
      "await",
      "yield",
      "throw",
      "try",
      "finally",
    ]);
    // ambient globals reachable in a classic renderer script — not project-local
    const AMBIENT = new Set([
      "Object",
      "Array",
      "JSON",
      "Math",
      "Date",
      "Promise",
      "console",
      "window",
      "document",
      "setTimeout",
      "setInterval",
      "fetch",
      "URL",
      "localStorage",
      "navigator",
      "requestAnimationFrame",
    ]);
    const called = [...body.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)]
      .map((m) => m[1])
      .filter((f) => !KW.has(f) && !AMBIENT.has(f));
    expect(called.length).toBeGreaterThan(0);
    for (const fn of called) {
      expect(
        new RegExp(`^(?:async )?function ${fn}\\(`, "m").test(headSrc),
        `loadExtensionsTab() calls ${fn}() but no top-level declaration exists`,
      ).toBe(true);
    }
  });
});
