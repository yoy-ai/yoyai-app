"use strict";
/**
 * B2 persistence proof — a learned cap must survive a fresh module load
 * (simulating an app restart). Uses a temp YOY_DATA_DIR.
 */
const os = require("os");
const path = require("path");
const fs = require("fs");
const { test, assert, summary } = require("./helpers/micro-harness");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-caps-"));
process.env.YOY_DATA_DIR = tmp;

const MOD = require.resolve("../runtime/sdk/context-cap-registry.js");

// --- process 1: learn a cap ---
delete require.cache[MOD];
const r1 = require(MOD);
r1._reset();

test("process 1: cap learned", () => {
  const learned = r1.learnCap("zai", "glm-5.3-flash", 480000);
  assert(learned === 432000, `learned=${learned}`);
});

const file = r1._file();
test("cap file written to disk", () => assert(fs.existsSync(file), file));

test("disk contains the cap", () => {
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert(onDisk["zai/glm-5.3-flash"] === 432000, JSON.stringify(onDisk));
});

// --- process 2: fresh load (simulate restart) ---
delete require.cache[MOD];
const r2 = require(MOD);

test("process 2 (RESTART): cap restored from disk", () => {
  const restored = r2.getCap("zai", "glm-5.3-flash");
  assert(restored === 432000, `restored=${restored}`);
});

summary();
fs.rmSync(tmp, { recursive: true, force: true });
