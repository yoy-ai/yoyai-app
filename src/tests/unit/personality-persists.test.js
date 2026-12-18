// personality-persists.test.js — a saved mode must be the mode that comes back.
//
// WHY (Charles, 2026-11-23 00:50): the A2 row `settings:persistence-after-restart` has been FAIL since 18:20 on the strength
// of one live observation — disk said personality.mode=witty while the Settings chip showed "normal" active. David then
// re-measured the write/restart/read path with security.camera and it worked, so the question is whether the STORE or the
// PAINT is at fault. This file settles the store half at the module boundary: whatever mode is saved is what loadConfig
// hands back, including after a fresh store instance (a new process, in effect).
//
// If this is green and the UI still paints the wrong chip, the defect is in the renderer's restore path, not in persistence.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const configStoreFactory = require("../../config-store.js");

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-persona-"));
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify({}), "utf8");
  const ctx = {
    fs,
    CONFIG_FILE: file,
    DATA_DIR: dir,
    saveFile: (p, data) => fs.writeFileSync(p, data, "utf8"),
    fsSync: fs,
  };
  return { store: configStoreFactory(ctx), dir, file };
}

describe("personality persistence (store half)", () => {
  it("a saved mode survives into a brand-new store instance", () => {
    const { store, file } = makeStore();
    const cfg = store.loadConfig();
    cfg.personality = { ...(cfg.personality || {}), mode: "witty", aiName: "Brian" };
    store.saveConfig(cfg);

    // the on-disk file is the contract, not the in-memory object
    const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(onDisk.personality.mode).toBe("witty");

    // a *new* store over the same file = what the next launch sees
    const fresh = makeStoreFrom(file);
    const reloaded = fresh.loadConfig();
    expect(reloaded.personality.mode).toBe("witty");
    expect(reloaded.personality.aiName).toBe("Brian");
  });

  it("the write guard does not treat the personality section as wiped when it is present", () => {
    const { store, file } = makeStore();
    const cfg = store.loadConfig();
    cfg.personality = { mode: "coach", formality: 2 };
    store.saveConfig(cfg);
    const fresh = makeStoreFrom(file);
    expect(fresh.loadConfig().personality.mode).toBe("coach");
  });
});

function makeStoreFrom(file) {
  const ctx = {
    fs,
    CONFIG_FILE: file,
    DATA_DIR: path.dirname(file),
    saveFile: (p, data) => fs.writeFileSync(p, data, "utf8"),
    fsSync: fs,
  };
  return configStoreFactory(ctx);
}
