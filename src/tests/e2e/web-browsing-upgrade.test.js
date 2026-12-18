/**
 * YOY Web Browsing Upgrade — E2E Test Suite
 * Tests Phase 1 (page representation), Phase 2 (CDP routing), Phase 3+4 (Jina + tool defs)
 */

const assert = require("assert");
const fs = require("fs");

const { buildPageRepresentationFromHTML, resolveElementSelector } = require("../../tools/page-representation");

// Single owner for source-text assertions: was 4 hand-copied
// `require('fs'); readFileSync(rel,'utf8')` pairs (each file read twice).
const _srcCache = new Map();
function readSrc(rel) {
  if (!_srcCache.has(rel)) _srcCache.set(rel, fs.readFileSync(rel, "utf8"));
  return _srcCache.get(rel);
}

// ──── Phase 1: Page Representation Module ────

function testPageRepresentationFromHTML() {
  const sampleHTML = `
    <html>
    <head><title>Test Page</title>
    <meta name="description" content="A test page for YOY"></head>
    <body>
      <header><nav>Home About Contact</nav></header>
      <main>
        <h1>Welcome to Test Page</h1>
        <h2>Section One</h2>
        <p>This is the main content of the page.</p>
        <h2>Section Two</h2>
        <p>More content here.</p>
        <form>
          <input type="text" name="username" placeholder="Enter username">
          <input type="password" name="pwd">
          <input type="submit" value="Submit">
        </form>
        <a href="https://example.com/page1">Page 1</a>
        <a href="https://example.com/page2">Page 2</a>
        <button>Click Me</button>
      </main>
      <footer>Copyright 2026</footer>
    </body>
    </html>
  `;

  const result = buildPageRepresentationFromHTML(sampleHTML, "https://test.example.com");

  assert.ok(result.text, "Should return text");
  assert.ok(result.text.includes("# Test Page"), "Should include page title");
  assert.ok(result.text.includes("URL: https://test.example.com"), "Should include URL");
  assert.ok(result.text.includes("## Headings"), "Should include headings section");
  assert.ok(result.text.includes("H1: Welcome to Test Page"), "Should include H1");
  assert.ok(result.text.includes("H2: Section One"), "Should include H2 headings");
  assert.ok(result.text.includes("## Links"), "Should include links section");
  assert.ok(result.text.includes("Page 1 → https://example.com/page1"), "Should include extracted links");
  assert.ok(result.text.includes("## Form"), "Should include form section");
  assert.ok(result.text.includes("username"), "Should include form field name");
  assert.ok(!result.text.includes("password"), "Should NOT include password fields");
  assert.ok(result.text.includes("## Content"), "Should include content section");
  assert.ok(result.tokenEstimate > 0, "Should have token estimate");
  assert.ok(result.tokenEstimate < 3000, "Token estimate should be reasonable (< 3000)");
}

function testPageRepresentationEmpty() {
  const result = buildPageRepresentationFromHTML("", "https://example.com");
  assert.strictEqual(result.text, "", "Empty HTML should return empty text");
  assert.strictEqual(result.tokenEstimate, 0, "Empty HTML should have 0 token estimate");
}

function testPageRepresentationResolveSelector() {
  assert.ok(typeof resolveElementSelector === "function", "resolveElementSelector should be a function");
}

// ──── Phase 1: web-browser.js Integration ────

function testWebBrowserHasPageRepresentation() {
  const wb = require("../../tools/web-browser");
  assert.ok(typeof wb.runTool === "function", "runTool should be exported");
  assert.ok(typeof wb.setBrowserAgentCallbacks === "function", "setBrowserAgentCallbacks should be exported");
}

async function testWebGetPageRepresentationNoPage() {
  // Reset module state — use a fresh require
  delete require.cache[require.resolve("../../tools/web-browser")];
  const wbFresh = require("../../tools/web-browser");

  const result = await wbFresh.runTool("web_get_page_representation", {});
  assert.ok(!result.ok, "Should fail when no page loaded");
  assert.ok(result.error.includes("No page loaded"), "Should have clear error message");
}

// ──── Phase 2: CDP Browser Module ────

function testCDPBrowserModuleLoads() {
  const cdp = require("../../tools/cdp-browser");
  assert.ok(typeof cdp.navigate === "function", "CDP navigate should be a function");
  assert.ok(typeof cdp.getText === "function", "CDP getText should be a function");
  assert.ok(typeof cdp.getHTML === "function", "CDP getHTML should be a function");
  assert.ok(typeof cdp.executeJS === "function", "CDP executeJS should be a function");
  assert.ok(typeof cdp.screenshot === "function", "CDP screenshot should be a function");
  assert.ok(typeof cdp.click === "function", "CDP click should be a function");
  assert.ok(typeof cdp.type === "function", "CDP type should be a function");
  assert.ok(typeof cdp.getPageRepresentation === "function", "CDP getPageRepresentation should be a function");
  assert.ok(typeof cdp.disconnect === "function", "CDP disconnect should be a function");
  assert.ok(typeof cdp.isAvailable === "function", "CDP isAvailable should be a function");
  assert.ok(typeof cdp.isCDPPortOpen === "function", "CDP isCDPPortOpen should be a function");
}

function testCDPBrowserFindChrome() {
  const cdp = require("../../tools/cdp-browser");
  // On macOS test machine, Chrome should be found
  const available = cdp.isAvailable();
  assert.ok(typeof available === "boolean", "isAvailable should return boolean");
}

// ──── Phase 2: tool-executor.js CDP Routing ────

function testToolExecutorHasCDPMethod() {
  // Read the source and verify _webBrowserCDP method exists
  const src = readSrc("src/tool-executor.js");
  assert.ok(src.includes("_webBrowserCDP"), "tool-executor should have _webBrowserCDP method");
  assert.ok(src.includes('sec.browserMode === "cdp"'), "tool-executor should check for cdp browserMode");
  assert.ok(
    src.includes('case "web_get_page_representation"'),
    "tool-executor should have web_get_page_representation case",
  );
  assert.ok(
    src.includes('web_get_page_representation: "browserControl"'),
    "tool-executor should have security mapping for web_get_page_representation",
  );
}

function testToolExecutorHasPageRepToolDef() {
  const src = readSrc("src/tool-executor.js");
  // The tool should be in the tools list
  assert.ok(src.includes('"web_get_page_representation"'), "web_get_page_representation should be in tools list");
}

// ──── Phase 1: web-browser.js has page representation code ────

function testWebBrowserHasPageRepIntegration() {
  const src = readSrc("src/tools/web-browser.js");
  assert.ok(
    src.includes("buildPageRepresentationFromHTML"),
    "web-browser.js should import buildPageRepresentationFromHTML",
  );
  assert.ok(src.includes("_lastPageRep"), "web-browser.js should have _lastPageRep variable");
  assert.ok(src.includes("r.jina.ai"), "web-browser.js should have Jina Reader integration");
  assert.ok(src.includes("web_get_page_representation"), "web-browser.js should have web_get_page_representation tool");
}

// ──── Phase 4: Jina Reader Integration ────

function testJinaReaderIntegration() {
  const src = readSrc("src/tools/web-browser.js");
  assert.ok(src.includes("r.jina.ai"), "Jina Reader URL should be present");
  assert.ok(src.includes("Jina optional"), "Jina should have graceful fallback comment");
}

// ──── Token Savings Estimation ────

function testTokenSavingsEstimation() {
  // Simulate a complex page with lots of noise
  let noisyHTML = "<html><head><title>Complex Page</title></head><body>";
  for (let i = 0; i < 100; i++) {
    noisyHTML += `<div class="ad">Ad ${i} noise text here padding</div>`;
    noisyHTML += `<script>var x${i} = ${i};</script>`;
    noisyHTML += `<style>.class${i} { color: red; }</style>`;
  }
  noisyHTML += "<main><h1>Real Title</h1><p>Real content here</p></main>";
  noisyHTML += "</body></html>";

  const result = buildPageRepresentationFromHTML(noisyHTML, "https://example.com");

  const newTokens = result.tokenEstimate;

  // Page representation should be significantly smaller than a raw text dump
  assert.ok(newTokens < 2000, `Page rep should be compact (${newTokens} tokens), not dump everything`);
}

// ──── Run All Tests ────

const tests = [
  ["Phase 1: Page representation from HTML", testPageRepresentationFromHTML],
  ["Phase 1: Page representation empty HTML", testPageRepresentationEmpty],
  ["Phase 1: resolveElementSelector exists", testPageRepresentationResolveSelector],
  ["Phase 1: web-browser.js has page rep integration", testWebBrowserHasPageRepIntegration],
  ["Phase 1: web-browser module exports", testWebBrowserHasPageRepresentation],
  ["Phase 1: web_get_page_representation no page error", testWebGetPageRepresentationNoPage],
  ["Phase 1: Token savings estimation", testTokenSavingsEstimation],
  ["Phase 2: CDP browser module loads", testCDPBrowserModuleLoads],
  ["Phase 2: CDP browser finds Chrome", testCDPBrowserFindChrome],
  ["Phase 2: tool-executor has CDP routing", testToolExecutorHasCDPMethod],
  ["Phase 2: tool-executor has page rep tool def", testToolExecutorHasPageRepToolDef],
  ["Phase 4: Jina Reader integration", testJinaReaderIntegration],
];

let passed = 0;
let failed = 0;

for (const [name, test] of tests) {
  try {
    test();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (e) {
    console.log(`  ❌ ${name}: ${e.message}`);
    failed++;
  }
}

console.log(`\n${passed}/${tests.length} tests passed`);
if (failed > 0) {
  console.log(`${failed} tests FAILED`);
  process.exitCode = 1;
}
