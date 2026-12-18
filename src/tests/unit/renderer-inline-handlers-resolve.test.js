/**
 * Renderer inline-handler resolution guard.
 *
 * index.html wires ~220 inline handlers (onclick="fn(...)"). A handler whose
 * function was never defined (or was renamed during a refactor) throws
 * "Uncaught ReferenceError: fn is not defined" on click and the button is dead
 * with no visible error — exactly how "Connect your email →" broke
 * (goToEmailConnect, found by the 2026-11-20 UI click sweep on QAFlash 9290).
 *
 * This test fails if index.html references a handler nothing defines.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const HTML = path.join(ROOT, "src/renderer/index.html");
const JSDIR = path.join(ROOT, "src/renderer/js");

// Legitimate non-handler identifiers that appear inside inline attributes:
// built-ins, DOM APIs called inline, and the preload bridge (window.YOY.*).
const ALLOW = new Set([
  "if",
  "for",
  "while",
  "switch",
  "return",
  "typeof",
  "catch",
  "function",
  "new",
  "confirm",
  "alert",
  "prompt",
  "event",
  "this",
  "window",
  "document",
  "console",
  "JSON",
  "Math",
  "Date",
  "String",
  "Number",
  "Boolean",
  "Array",
  "Object",
  "parseInt",
  "parseFloat",
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "encodeURIComponent",
  "decodeURIComponent",
  "getElementById",
  "querySelector",
  "querySelectorAll",
  "preventDefault",
  "stopPropagation",
  "classList",
  "style",
  "focus",
  "blur",
  "click",
  "openDataPath",
  "openExternal",
  "openURL",
  // CSS helpers that legitimately appear inside inline style strings in handlers
  "rgba",
  "rgb",
  "hsl",
  "hsla",
  "var",
  "calc",
  "scale",
  "translate",
]);

function collectHandlers(html) {
  const names = new Set();
  const attrRe = /on(?:click|change|input|submit|keydown|keyup|blur|focus|dblclick|mouseover)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = attrRe.exec(html))) {
    const callRe = /([A-Za-z_$][\w$]*)\s*\(/g;
    let c;
    while ((c = callRe.exec(m[1]))) names.add(c[1]);
  }
  return names;
}

function collectDefinitions(html) {
  let defs = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((x) => x[1]).join("\n");
  for (const f of fs.readdirSync(JSDIR)) {
    if (f.endsWith(".js")) defs += "\n" + fs.readFileSync(path.join(JSDIR, f), "utf8");
  }
  return defs;
}

describe("renderer inline handlers all resolve", () => {
  test("every onclick/onchange/... identifier in index.html is defined in renderer JS", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const defs = collectDefinitions(html);
    const missing = [];
    for (const n of collectHandlers(html)) {
      if (ALLOW.has(n)) continue;
      const patterns = [
        new RegExp(`function\\s+${n}\\s*\\(`),
        new RegExp(`(?:window|globalThis)\\.${n}\\s*=`),
        new RegExp(`(?:const|let|var)\\s+${n}\\s*=`),
        new RegExp(`\\b${n}\\s*:\\s*(?:async\\s*)?function`),
        new RegExp(`\\b${n}\\s*=\\s*(?:async\\s*)?\\(`),
        // preload bridge method: window.YOY.<n>
        new RegExp(`\\b${n}\\s*:\\s*\\(`),
      ];
      if (!patterns.some((p) => p.test(defs))) missing.push(n);
    }
    expect(missing).toEqual([]);
  });

  test("goToEmailConnect is exported (the CTA that used to throw ReferenceError)", () => {
    const src = fs.readFileSync(path.join(JSDIR, "ai-assistant-tab.js"), "utf8");
    expect(src).toMatch(/window\.goToEmailConnect\s*=/);
    const html = fs.readFileSync(HTML, "utf8");
    expect(html).toContain("goToEmailConnect()");
  });
});
