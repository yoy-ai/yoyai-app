/**
 * cli-hub-bootstrap — Tier-0 self-bootstrap tests (2026-12-18)
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   cii-hub's absence must be RECOVERABLE, never a silent dead end. On a
 *   fresh install the cli-hub binary does not exist (~/.local/bin/cli-hub
 *   missing, pipx missing) → template-registry returned [] and Tier 0 looked
 *   like "this app has no template". ensureHub() installs cli-anything-hub
 *   from PyPI on demand, once, and never stalls a probe when the network is
 *   dead.
 */
const { describe, it, expect } = global;

const bootstrap = require("../../app-control/cli-hub-bootstrap.js");
const fs = require("fs");
const path = require("path");

const HOME = "/tmp/fakehome";

function fakeExists(paths) {
  const set = new Set(paths);
  return (p) => set.has(p);
}

describe("cli-hub-bootstrap — resolve", () => {
  it("candidatePaths puts CLI_HUB_BIN first, then ~/.local/bin", () => {
    const cands = bootstrap.candidatePaths({
      env: { CLI_HUB_BIN: "/custom/cli-hub" },
      home: HOME,
      platform: "darwin",
      readdirSync: () => {
        throw new Error("no dir");
      },
    });
    expect(cands[0]).toBe("/custom/cli-hub");
    expect(cands[1]).toBe(path.join(HOME, ".local", "bin", "cli-hub"));
  });

  it("candidatePaths includes the macOS user-site bin for every python version", () => {
    const cands = bootstrap.candidatePaths({
      env: {},
      home: HOME,
      platform: "darwin",
      readdirSync: () => ["3.15", "3.13"],
    });
    expect(cands).toContain(path.join(HOME, "Library", "Python", "3.15", "bin", "cli-hub"));
    expect(cands).toContain(path.join(HOME, "Library", "Python", "3.13", "bin", "cli-hub"));
  });

  it("resolveHubBin returns the first existing candidate", () => {
    const bin = path.join(HOME, "Library", "Python", "3.15", "bin", "cli-hub");
    const got = bootstrap.resolveHubBin({
      env: {},
      home: HOME,
      platform: "darwin",
      readdirSync: () => ["3.15"],
      existsSync: fakeExists([bin]),
    });
    expect(got).toBe(bin);
  });

  it("resolveHubBin returns null when nothing exists", () => {
    const got = bootstrap.resolveHubBin({
      env: {},
      home: HOME,
      platform: "darwin",
      readdirSync: () => ["3.15"],
      existsSync: fakeExists([]),
    });
    expect(got).toBeNull();
  });
});

describe("cli-hub-bootstrap — ensureHub", () => {
  const bin = path.join(HOME, "Library", "Python", "3.15", "bin", "cli-hub");

  function makeDeps(overrides = {}) {
    const calls = [];
    let installed = false;
    const deps = {
      env: {},
      home: HOME,
      platform: "darwin",
      readdirSync: () => ["3.15"],
      existsSync: fakeExists([]),
      exec: async (cmd) => {
        calls.push(cmd);
        // pipx missing, then PEP 668 block, then the --break-system-packages succeeds
        if (cmd.startsWith("pipx")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        if (cmd.includes("--break-system-packages")) {
          installed = true;
          return { stdout: "ok", stderr: "" };
        }
        throw new Error("PEP 668 externally-managed-environment");
      },
      now: () => 1000,
      ...overrides,
    };
    // default: nothing exists until the install step "creates" the binary —
    // but never clobber an explicit existsSync override (existing-binary test)
    if (!overrides.existsSync) deps.existsSync = (p) => installed && p === bin;
    return { deps, calls, isInstalled: () => installed };
  }

  it("returns the existing binary and never installs", async () => {
    const { deps, calls } = makeDeps({ existsSync: fakeExists([bin]) });
    const b = bootstrap.createHubBootstrap(deps);
    const res = await b.ensureHub();
    expect(res.ok).toBe(true);
    expect(res.bin).toBe(bin);
    expect(res.installed).toBe(false);
    expect(calls.length).toBe(0);
  });

  it("installs on demand and returns the new binary path", async () => {
    const { deps, calls } = makeDeps();
    const b = bootstrap.createHubBootstrap(deps);
    const res = await b.ensureHub();
    expect(res.ok).toBe(true);
    expect(res.bin).toBe(bin);
    expect(res.installed).toBe(true);
    expect(res.via).toBe("pip-user-break-system-packages");
    expect(calls.length).toBe(3);
  });

  it("single-flight: two concurrent callers share ONE install", async () => {
    const { deps, calls } = makeDeps();
    const b = bootstrap.createHubBootstrap(deps);
    const [r1, r2] = await Promise.all([b.ensureHub(), b.ensureHub()]);
    expect(r1.bin).toBe(bin);
    expect(r2.bin).toBe(bin);
    expect(calls.length).toBe(3); // not 6
  });

  it("cooldown: a failed bootstrap is not retried inside the window", async () => {
    let n = 0;
    const deps = {
      env: {},
      home: HOME,
      platform: "darwin",
      readdirSync: () => ["3.15"],
      existsSync: fakeExists([]),
      exec: async () => {
        n++;
        throw new Error("no network");
      },
      now: () => 1000,
    };
    const b = bootstrap.createHubBootstrap(deps);
    const r1 = await b.ensureHub();
    expect(r1.ok).toBe(false);
    const afterFirst = n;
    const r2 = await b.ensureHub();
    expect(r2.ok).toBe(false);
    expect(n).toBe(afterFirst); // no second round of installs
  });

  it("allowInstall:false never spawns an installer", async () => {
    const { deps, calls } = makeDeps({ allowInstall: false });
    const b = bootstrap.createHubBootstrap(deps);
    const res = await b.ensureHub();
    expect(res.ok).toBe(false);
    expect(calls.length).toBe(0);
  });

  it("never throws — pathological deps still return a result object", async () => {
    const b = bootstrap.createHubBootstrap({
      env: {},
      home: HOME,
      platform: "darwin",
      readdirSync: () => {
        throw new Error("boom");
      },
      existsSync: () => {
        throw new Error("boom");
      },
      exec: async () => {
        throw new Error("boom");
      },
      now: () => 1000,
    });
    const res = await b.ensureHub();
    expect(typeof res).toBe("object");
    expect(res.ok).toBe(false);
  });
});

describe("template-registry — Tier-0 bootstrap wiring (source pin)", () => {
  const p = path.join(__dirname, "..", "..", "app-control", "template-registry.js");
  const src = fs.readFileSync(p, "utf8");

  it("requires the bootstrap module and defines _ensureHubBin", () => {
    expect(src).toContain('require("./cli-hub-bootstrap")');
    expect(src).toMatch(/async function _ensureHubBin/);
  });

  it("bootstraps before every cli-hub exec site", () => {
    expect(src).toMatch(
      /await _ensureHubBin\(\);\s*\n\s*const \{ stdout \} = await execAsync\(`"\$\{CLI_HUB_BIN\}" list --json/,
    );
    expect(src).toMatch(
      /await _ensureHubBin\(\);\s*\n\s*const \{ stdout \} = await execAsync\(`"\$\{CLI_HUB_BIN\}" info/,
    );
    expect(src).toMatch(/await _ensureHubBin\(\);\s*\n\s*await execAsync\(`"\$\{CLI_HUB_BIN\}" --version/);
    expect(src).toMatch(
      /await _ensureHubBin\(\);\s*\n\s*const \{ stdout \} = await execAsync\(`"\$\{CLI_HUB_BIN\}" install/,
    );
  });

  it("has a cli-hub auto-search fallback when exact lookup misses", () => {
    expect(src).toMatch(/async function searchTemplate/);
    expect(src).toMatch(/return await searchTemplate\(appName\)/);
    expect(src).toContain("search ${safeQ}");
  });
});
