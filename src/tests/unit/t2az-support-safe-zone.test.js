"use strict";

/**
 * T2-AZ — a delegated worker must be able to read its own instructions.
 *
 * The first real leased task (eric1, 2026-11-16 03:46) hit:
 *   [SAFE ZONE] File operation "list_directory" blocked: /Users/macmini1/YOY/Eric1/support/...
 *   [SAFE ZONE] File operation "read_file" blocked: .../support/WORKER-PROTOCOL.md
 * The worker had to work around a gate that exists to protect the user's personal folders — it was
 * blocking the queue, the context pack, and the write-lease token that authorised the task.
 *
 * NOTE: safe zones are initialised from the real data dir, so these tests assert against that dir
 * rather than a temp tree. Pretending the zone list covers a throwaway path would be testing the
 * test, not the product.
 *
 * [2026-11-30, port of window-sandbox 61ad67480] Two of these cases used to assert STRUCTURE
 * ("support must be an explicit zone entry", "the five original zones must survive"). Those pins
 * are why every new app directory needed a code change: they froze the symptom list instead of
 * the contract. They now assert BEHAVIOUR - the directories are reachable, and the gate still
 * refuses anything outside the app's own data root - which is what the worker actually depends on.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

// [gate-4827] This suite used to read the REAL data dir, which resolves differently
// inside an agent shell (YOY_DATA_ROOT=/Users/.../YOY/Brian) and in a clean gate env
// (~/Library/Application Support/YOY AI) - the merge gate caught it red under the clean
// env only. The suite is now hermetic: a temp data root is created up front, the env is
// pointed at it BEFORE the modules are required, and every zone/probe path derives from
// THAT root. No test may depend on where the repo is checked out or on an existing
// ~/Library tree. The SECURITY direction is unchanged: personal folders are refused,
// plus the two dispatch-mandated refusals (data root = "/" and = home).
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "t2az-home-"));
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "t2az-data-"));
process.env.YOY_DATA_ROOT = DATA;
process.env.YOY_REPO_ROOT = path.join(HOME, "YOY", "source");

const sz = require(path.join(__dirname, "../../main/safe-zones.js"));
const { getPath } = require(path.join(__dirname, "../../runtime/paths.js"));

sz.initializeSafeZones();

afterAll(() => {
  // [gate-4827] clean up: remove the temp trees and the env overrides so this suite
  // never leaks state into anything that shares the worker.
  delete process.env.YOY_DATA_ROOT;
  delete process.env.YOY_REPO_ROOT;
  for (const dir of [HOME, DATA]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      // temp dir already gone / not writable - nothing to assert here
    }
  }
});

describe("t2az support directory is a safe zone", () => {
  it("defines a support path at {dataDir}/support", () => {
    assert.strictEqual(getPath("support", DATA), path.join(DATA, "support"));
  });

  it("allows reads inside support/ (queue, protocol, lease)", () => {
    for (const rel of ["WORKER-PROTOCOL.md", "context-pack.md", "lease.json", path.join("tasks", "x.task.json")]) {
      assert.strictEqual(
        sz.isPathInSafeZone(path.join(DATA, "support", rel)),
        true,
        `${rel} must be readable by its worker`,
      );
    }
  });

  it("still refuses the user's personal folders", () => {
    assert.strictEqual(sz.isPathInSafeZone(path.join(HOME, "Pictures", "x.jpg")), false);
    assert.strictEqual(sz.isPathInSafeZone(path.join(HOME, "Documents", "bank.pdf")), false);
    assert.strictEqual(sz.isPathInSafeZone(path.join(HOME, "Desktop", "notes.txt")), false);
    // [Mac] the user's cloud documents live here; a data root there is never trusted.
    assert.strictEqual(sz.isPathInSafeZone(path.join(HOME, "Library", "Mobile Documents", "doc.pdf")), false);
  });

  it("keeps prefix matching segment-aware at a boundary NOT covered by the data root", () => {
    // [2026-11-30] support-backup/ lives inside the app's own data root, so under the contract
    // it is allowed (it is YOY's storage, not the user's) - the old assertion's premise is gone.
    // Segment safety still has to hold at a zone boundary that is NOT covered by the data root:
    // the fleet repo checkout.
    const repo = path.join(HOME, "YOY", "source");
    assert.strictEqual(sz.isPathInSafeZone(path.join(repo, "src", "main.js")), true);
    assert.strictEqual(sz.isPathInSafeZone(repo + "-other" + path.sep + "x.json"), false);
    // and the data root's own boundary stays segment-aware:
    assert.strictEqual(sz.isPathInSafeZone(path.resolve(DATA) + "-evil" + path.sep + "x.json"), false);
  });

  it("every directory the app itself writes to is reachable (contract, not a list)", () => {
    for (const key of ["userWorks", "memory", "projects", "attachments", "cache", "support", "workspace"]) {
      assert.strictEqual(
        sz.isPathInSafeZone(path.join(getPath(key, DATA), "probe.txt")),
        true,
        `${key} must be reachable without adding a zone entry`,
      );
    }
    assert.strictEqual(sz.isPathInSafeZone(path.join(DATA, "profile", "memories", "daily", "2026-11-30.md")), true);
    // and a directory nobody has imagined yet — the defect that started this port
    assert.strictEqual(sz.isPathInSafeZone(path.join(DATA, "brand-new-subsystem", "state.json")), true);
  });

  it("the trusted root is the data dir, and the zone list carries no duplicates", () => {
    const zones = sz.getSafeZones().map((z) => path.resolve(z).toLowerCase());
    assert.ok(
      zones.includes(path.resolve(DATA).toLowerCase()),
      "the app data root must be the zone that makes the contract true",
    );
    assert.strictEqual(new Set(zones).size, zones.length, "zone list must not contain duplicates");
  });
});
