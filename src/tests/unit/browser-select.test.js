/**
 * browser-select — the dropdown primitive for the OS ("Your Browser") lane.
 *
 * Proven gap (2026-12-23, SSL.com EV order form): the AppleScript lane could
 * click() and typeText() but had NO way to commit a <select>/custom dropdown
 * value, so Country / State / City stalled mid-form and the user had to finish
 * the order by hand. These tests lock the contract:
 *   1. matching order is index → value → exact label → normalised label → substring
 *   2. a miss returns null (caller throws with the option list — never a silent no-op)
 *   3. the generated in-page scripts are ONE line (AppleScript execute-javascript is
 *      synchronous and newline-hostile) and use the framework-safe prototype setter
 *   4. the tool is wired into every registration table, not just defined
 */
const fs = require("fs");
const path = require("path");

const RUNTIME = path.resolve(__dirname, "../../runtime");
const bs = require(path.join(RUNTIME, "browser-select.js"));

const OPTS = [
  { index: 0, value: "", label: "-- Select Country --" },
  { index: 1, value: "HK", label: "Hong Kong" },
  { index: 2, value: "AU", label: "Australia" },
  { index: 3, value: "US", label: "United States of America" },
  { index: 4, value: "GB", label: "United Kingdom" },
];

describe("browser-select — option matching", () => {
  it("normalises case, whitespace and diacritics", () => {
    expect(bs.normalizeText("  Hong   KONG ")).toBe("hong kong");
    expect(bs.normalizeText("Côte d'Ivoire")).toBe("cote d'ivoire");
    expect(bs.normalizeText(null)).toBe("");
  });

  it("matches by index first", () => {
    expect(bs.matchOption(OPTS, { index: 2 }).value).toBe("AU");
  });

  it("matches by exact value", () => {
    expect(bs.matchOption(OPTS, { value: "GB" }).label).toBe("United Kingdom");
  });

  it("matches by exact label", () => {
    expect(bs.matchOption(OPTS, { label: "Hong Kong" }).value).toBe("HK");
  });

  it("matches a label that differs only in case/whitespace", () => {
    expect(bs.matchOption(OPTS, { label: "hong   kong" }).value).toBe("HK");
  });

  it("matches a label substring (long official names)", () => {
    expect(bs.matchOption(OPTS, { label: "United States" }).value).toBe("US");
  });

  it("returns null when nothing matches — caller must raise, not guess", () => {
    expect(bs.matchOption(OPTS, { label: "Atlantis" })).toBeNull();
    expect(bs.matchOption(OPTS, {})).toBeNull();
    expect(bs.matchOption(null, { value: "HK" })).toBeNull();
  });
});

describe("browser-select — generated in-page scripts", () => {
  const target = { label: "Hong Kong" };

  it("native script is a single line and uses the React-safe prototype setter", () => {
    const s = bs.buildNativeSelectScript("#country", target);
    expect(s).not.toMatch(/\n/);
    expect(s).toContain("HTMLSelectElement");
    expect(s).toContain("getOwnPropertyDescriptor");
    expect(s).toContain("'change'");
    expect(s).toContain("'input'");
    expect(s).toContain("committed");
  });

  it("open script fires pointerdown/mousedown before click", () => {
    const s = bs.buildOpenDropdownScript("#country");
    expect(s).not.toMatch(/\n/);
    expect(s).toContain("pointerdown");
    expect(s).toContain("mousedown");
    expect(s).toContain("click");
  });

  it("pick script searches role=option rows and reports the available list on miss", () => {
    const s = bs.buildPickOptionScript(target);
    expect(s).not.toMatch(/\n/);
    expect(s).toContain("[role='option']");
    expect(s).toContain("no-visible-options");
    expect(s).toContain("available");
  });

  it("parseScriptResult never throws and always returns an object", () => {
    expect(bs.parseScriptResult('{"ok":true,"strategy":"native"}').ok).toBe(true);
    expect(bs.parseScriptResult("").reason).toBe("empty-result");
    expect(bs.parseScriptResult("not json at all").reason).toBe("unparsable-result");
    expect(bs.parseScriptResult(null).ok).toBe(false);
  });

  it("describeAvailable renders the retry list", () => {
    const txt = bs.describeAvailable({ available: [{ label: "Hong Kong", value: "HK" }] });
    expect(txt).toContain("Hong Kong");
    expect(txt).toContain("HK");
    expect(bs.describeAvailable({})).toBe("");
  });
});

describe("browser-select — wired into every lane (not just defined)", () => {
  const read = (rel) => fs.readFileSync(path.resolve(RUNTIME, "../..", rel), "utf8");

  it("browser-controller exports selectOption and calls the shipped module", () => {
    const src = read("src/runtime/browser-controller.js");
    expect(src).toMatch(/async function selectOption\(/);
    expect(src).toMatch(/^\s*selectOption,$/m);
    expect(src).toContain('require("./browser-select")');
  });

  it("the OS lane allow-list includes web_select and dispatches it", () => {
    const src = read("src/tool-handlers/web-tools.js");
    expect(src).toContain('"web_select"');
    expect(src).toMatch(/case "web_select":/);
  });

  it("the executor routes the tool name to the browser family", () => {
    const src = read("src/tool-executor.js");
    expect(src).toMatch(/case "web_select":/);
  });

  it("the tool definition is exported and registered in both tables", () => {
    const defs = read("src/runtime/sdk/tool-defs-browser.js");
    expect(defs).toMatch(/const webSelect = \{/);
    expect(defs).toMatch(/^\s*webSelect,$/m);
    const groups = read("src/runtime/sdk/tools/tool-groups.js");
    expect(groups).toMatch(/^\s*webSelect,$/m);
    expect(groups).toMatch(/web_select: webSelect,/);
    const tier = read("src/runtime/sdk/tools/tool-tables-tier.js");
    expect(tier).toMatch(/^\s*webSelect,$/m);
    expect(tier).toMatch(/web_select: webSelect,/);
  });
});
