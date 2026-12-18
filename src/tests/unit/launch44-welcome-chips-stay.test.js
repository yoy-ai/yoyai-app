/**
 * launch44 — welcome starter chips must not vanish mid-interaction (2026-11-22)
 *
 * Row 44 P2 (launch backlog): clicking one welcome chip removed #welcome-banner
 * EAGERLY (pinned index-tail.js fireWelcomePrompt), so the three untouched sibling
 * chips disappeared instantly — BEFORE the send even started. The fix supersedes
 * the pinned definition with a later-loaded override in index-inline-welcome.js
 * (the sanctioned welcome-behaviour file, r23 keeps index-tail.js byte-frozen).
 *
 * Fixture-free text pins (w1109 convention — renderer file cannot be require()d):
 *   P1 override exists in the sanctioned welcome file with a window binding
 *   P2 send-first: inside the override, sendMessage() is invoked BEFORE any
 *      banner removal — removal must never precede the send (that IS the defect)
 *   P3 load order: index.html loads index-inline-welcome.js AFTER index-tail.js,
 *      otherwise the override binding could never win
 *   P4 the 11-20 Charles fix (openKeySetupFromWelcome, never-sends-a-message)
 *      is still present in the same file
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const welcome = fs.readFileSync(path.join(ROOT, "src", "renderer", "js", "index-inline-welcome.js"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");

// P1 — override + explicit window binding (mirror of index-tail's own export style)
test("P1: fireWelcomePrompt override + window binding live in index-inline-welcome.js", () => {
  expect(welcome).toContain("function fireWelcomePrompt(text)");
  expect(welcome).toContain("window.fireWelcomePrompt = fireWelcomePrompt");
});

// P2 — the defect class: eager removal. Order pin — send first, cleanup later.
test("P2: override is send-first — sendMessage() precedes any banner removal", () => {
  const start = welcome.indexOf("function fireWelcomePrompt(text)");
  expect(start).toBeGreaterThan(-1);
  const end = welcome.indexOf("window.fireWelcomePrompt = fireWelcomePrompt", start);
  const body = welcome.slice(start, end === -1 ? welcome.length : end);
  const sendAt = body.indexOf("sendMessage()");
  const removeAt = body.indexOf("banner.remove()");
  expect(sendAt).toBeGreaterThan(-1);
  expect(removeAt).toBeGreaterThan(-1);
  expect(sendAt).toBeLessThan(removeAt);
});

// P3 — the override only wins because the file loads after the pinned definition
test("P3: index.html loads index-inline-welcome.js AFTER index-tail.js", () => {
  const tailAt = html.indexOf('src="js/index-tail.js"');
  const welcomeAt = html.indexOf('src="js/index-inline-welcome.js"');
  expect(tailAt).toBeGreaterThan(-1);
  expect(welcomeAt).toBeGreaterThan(tailAt);
});

// P4 — do not regress the 11-20 CTA fix while superseding the send path
test("P4: openKeySetupFromWelcome (setup never sends a message) still present", () => {
  expect(welcome).toContain("function openKeySetupFromWelcome()");
  expect(welcome).toContain('window.openSettings("api")');
});
