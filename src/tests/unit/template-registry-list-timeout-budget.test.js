/**
 * Pin test — template-registry Tier-0 timeout budget + negative cache (2026-12-19).
 *
 * WHY: measured on the build machine 2026-12-19, `cli-hub list --json` cold
 * start is 11,557 ms while the configured timeout was 10,000 ms. The call
 * therefore timed out on EVERY probe → fetchTemplateList() returned [] →
 * lookupTemplate() returned null → the Tier-0 cli-anything bridge silently
 * reported "app has no template" although the hub was installed and healthy.
 * With no negative cache each probed app then paid its own 10 s timeout in
 * series (15 probes ≈ 3 min — the measured engine-init stall).
 *
 * What each pin proves is owned by its it() title below.
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";

const SRC = path.resolve(__dirname, "../..");
const TR_PATH = path.join(SRC, "app-control/template-registry.js");
const src = fs.readFileSync(TR_PATH, "utf8");

// Measured 2026-12-19 on mini1 (cold start, warm disk):
//   cli-hub --version     1,825 ms
//   cli-hub list --json  11,557 ms   ← the one that blew the old 10 s budget
//   cli-hub search          1,070 ms
//   cli-hub info              917 ms
const MEASURED_LIST_MS = 11557;

function readConst(name) {
  const m = src.match(new RegExp("const " + name + " = (\\d+);"));
  return m ? Number(m[1]) : null;
}

describe("template-registry — Tier-0 list timeout budget", () => {
  it("list timeout clears the measured 11.6 s cold start with headroom", () => {
    const ms = readConst("TEMPLATE_LIST_TIMEOUT_MS");
    expect(ms).not.toBeNull();
    expect(ms).toBeGreaterThan(MEASURED_LIST_MS);
    expect(ms).toBeGreaterThanOrEqual(MEASURED_LIST_MS * 2); // a loaded box still lands
  });

  it("the list exec actually uses the budget constant (not a bare literal)", () => {
    expect(src).toMatch(/list --json[^\n]*\n\s*timeout: TEMPLATE_LIST_TIMEOUT_MS,/);
    expect(src).not.toMatch(/list --json[\s\S]{0,200}timeout: 10000/);
  });
});

describe("template-registry — list failure is cached and reported", () => {
  it("has a negative-cache cooldown that short-circuits before the exec", () => {
    const cd = readConst("TEMPLATE_LIST_FAIL_COOLDOWN_MS");
    expect(cd).not.toBeNull();
    expect(cd).toBeGreaterThanOrEqual(30000);
    const guard = src.indexOf("_templateListFailedAt && now - _templateListFailedAt < TEMPLATE_LIST_FAIL_COOLDOWN_MS");
    // anchor on the exec call itself — the bare "list --json" token also appears
    // in the doc comment above the function, which would make this pass by luck
    const exec = src.indexOf("list --json 2>/dev/null");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(exec); // guard runs BEFORE paying the exec
  });

  it("records the failure time and reports it through the bounded degraded trail", () => {
    expect(src).toMatch(/_templateListFailedAt = Date\.now\(\)/);
    expect(src).toMatch(/_tregTrail\("fetchTemplateList\/list", err\)/);
  });

  it("a successful fetch clears the failure marker", () => {
    expect(src).toMatch(/_templateListFailedAt = 0;/);
  });
});

describe("template-registry — behaviour: a dead list call is paid ONCE per cooldown", () => {
  const harness = `
    const ROOT = ${JSON.stringify(SRC)};
    const cp = require("child_process");
    const calls = [];
    cp.exec = function (cmd, opts, cb) {
      calls.push(String(cmd));
      if (String(cmd).indexOf("--version") !== -1) {
        process.nextTick(function () { cb(null, "cli-hub 0.4.1", ""); });
        return { on: function () {}, kill: function () {} };
      }
      const e = new Error("stub timeout");
      e.code = "ETIMEDOUT";
      process.nextTick(function () { cb(e, "", ""); });
      return { on: function () {}, kill: function () {} };
    };
    const tr = require(ROOT + "/app-control/template-registry.js");
    (async function () {
      const out = {};
      await tr.probeApp("blender");
      out.listAfter1 = calls.filter(function (c) { return c.indexOf("list --json") !== -1; }).length;
      await tr.probeApp("gimp");
      await tr.probeApp("inkscape");
      out.listAfter3 = calls.filter(function (c) { return c.indexOf("list --json") !== -1; }).length;
      out.probeNull = (await tr.probeApp("krita")) === null;
      console.log("###JSON###" + JSON.stringify(out));
    })().catch(function (e) {
      console.log("###JSON###" + JSON.stringify({ threw: String(e && e.stack) }));
    });
  `;

  // HERMETIC (2026-12-19): the harness must never read the operator's real
  // template cache (~/.yoy/cache/cli-hub-templates.json). After #5243/#5248 a
  // warm cache answers fetchTemplateList()/isHubAvailable() straight from disk,
  // so the stub `list --json` exec is never reached and the negative-cache
  // count is 0 → this test failed on any machine that had probed a real app
  // (CI stayed green only because its cache file is absent). Point the cache at
  // a per-run temp path so the exec path is always exercised.
  const cachePath = path.join(require("os").tmpdir(), `yoy-treg-negcache-${process.pid}-${Date.now()}.json`);
  try {
    fs.rmSync(cachePath, { force: true });
  } catch {
    /* best effort */
  }
  const r = spawnSync(process.execPath, ["-e", harness], {
    encoding: "utf8",
    timeout: 30000,
    cwd: SRC,
    env: { ...process.env, YOY_TEMPLATE_CACHE_PATH: cachePath },
  });
  const line = String(r.stdout || "").split("###JSON###")[1];
  const out = line ? JSON.parse(line.trim()) : null;

  it("harness ran without throwing", () => {
    expect(line, `no JSON. stderr=${r.stderr}`).toBeTruthy();
    expect(out.threw).toBeUndefined();
  });

  it("four probes pay the list timeout at most once (negative cache holds)", () => {
    expect(out.listAfter1).toBe(1);
    expect(out.listAfter3).toBe(1);
    expect(out.probeNull).toBe(true);
  });
});
