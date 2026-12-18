// RED-first pin: renderer files run with nodeIntegration OFF. index-inline-3.js
// had a DOMContentLoaded boot block using require("path"/"os"/"fs") to read
// config.json directly — it threw "require is not defined" on EVERY boot
// ([renderer:api-region] saved region load failed), and even if it had run,
// the region buttons it painted were removed from index.html in 064c321b4
// ("Region selector removed — China providers now listed as separate entries").
// Region application on boot is owned by the MAIN process
// (relay-core-wiring.js reads cfg.apiRegion -> engine.setApiRegion at chatroom
// init), so the renderer block was doubly dead code. This pin keeps it dead.
const fs = require("fs");
const path = require("path");

const RJS = path.join(__dirname, "..", "..", "renderer", "js");
const SRC = fs.readFileSync(path.join(RJS, "index-inline-3.js"), "utf8");

describe("renderer api-region boot — no require() in renderer context", () => {
  test("G1: index-inline-3.js never calls require() (nodeIntegration is off)", () => {
    expect(SRC).not.toMatch(/\brequire\s*\(/);
  });

  test("G2: no DOMContentLoaded boot block reading config via node builtins", () => {
    expect(SRC).not.toMatch(/DOMContentLoaded[\s\S]{0,400}require\(/);
    expect(SRC).not.toMatch(/\.yoy["'`,\s]+config\.json|config\.json[\s\S]{0,80}readFileSync/);
  });

  test("G3: click path preserved — window.setApiRegion stays exported for IPC", () => {
    expect(SRC).toMatch(/window\.setApiRegion\s*=\s*setApiRegion/);
    expect(SRC).toMatch(/window\.YOY\.setApiRegion/);
  });

  test("G4: boot region application is owned by main (relay-core-wiring reads cfg.apiRegion)", () => {
    const wiring = fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "relay-core-wiring.js"), "utf8");
    expect(wiring).toMatch(/apiRegion/);
    expect(wiring).toMatch(/setApiRegion/);
  });
});
