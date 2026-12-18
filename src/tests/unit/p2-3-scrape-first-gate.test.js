"use strict";
const test = require("node:test");
const assert = require("assert");
const { _scrapeFirstGate } = require("../../tools/web-browser-readonly");

test("P2-3 blocks an empty SPA shell with an actionable rendered-lane hint", () => {
  const r = _scrapeFirstGate(
    '<html><body><div id="root"></div><script src="app.js"></script><script src="vendor.js"></script><script src="runtime.js"></script></body></html>',
    "",
  );
  assert.strictEqual(r.blocked, true);
  assert.strictEqual(r.reason, "javascript-rendered-shell");
  assert.match(r.hint, /CDP|rendered/i);
});

test("P2-3 allows useful server-rendered HTML", () => {
  const r = _scrapeFirstGate(
    "<html><body><main><h1>Orders</h1><p>Order 123 is ready.</p></main></body></html>",
    "Orders Order 123 is ready",
  );
  assert.strictEqual(r.blocked, false);
});

test("P2-3 kill switch restores legacy fetch behaviour", () => {
  const old = process.env.YOY_DISABLE_SCRAPE_FIRST_GATE;
  process.env.YOY_DISABLE_SCRAPE_FIRST_GATE = "1";
  try {
    assert.strictEqual(_scrapeFirstGate('<div id="root"></div><script src="app.js"></script>', "").blocked, false);
  } finally {
    if (old === undefined) delete process.env.YOY_DISABLE_SCRAPE_FIRST_GATE;
    else process.env.YOY_DISABLE_SCRAPE_FIRST_GATE = old;
  }
});
