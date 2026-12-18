/**
 * W316 — Release Tooling Guards
 *
 * WHY THIS EXISTS
 * ---------------
 * The auto-update chain (dual-updater -> whenready-autoupdate -> preload ->
 * update-notifier banner) was fully implemented, yet users could never receive
 * an update because there was no release pipeline and no feed to point at.
 * Those files were added, but without guards they can silently regress:
 *   - someone edits publish target back to a personal fork -> releases 404
 *   - someone deletes the tag trigger -> pipeline never runs
 *   - someone removes the notarization verify step -> unnotarized DMG ships
 *   - someone drops the PENDING-RELEASE guard -> mirror serves a dead manifest
 *
 * These tests fail loudly if any link in the fuel line is removed.
 */

const { describe, it, expect } = global;
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const rel = (p) => path.join(ROOT, p);
const read = (p) => fs.readFileSync(rel(p), "utf8");
const exists = (p) => fs.existsSync(rel(p));

const RELEASE_YML = ".github/workflows/release.yml";
const FEED_SCRIPT = "scripts/generate-update-feed.js";
const NOTIFIER = "src/renderer/js/update-notifier.js";
const RENDERER_INDEX = "src/renderer/index.html";

describe("W316 release pipeline — the missing fuel line", () => {
  it("release workflow exists", () => {
    expect(exists(RELEASE_YML)).toBe(true);
    expect(read(RELEASE_YML).length).toBeGreaterThan(2000);
  });

  it("triggers on version tags so one tag ships a release", () => {
    const yml = read(RELEASE_YML);
    expect(yml).toMatch(/on:/);
    expect(yml).toMatch(/tags:/);
    expect(yml).toMatch(/["']v\*["']/);
  });

  it("declares every secret needed to sign and notarize", () => {
    const yml = read(RELEASE_YML);
    const required = [
      "MAC_CERT_P12_BASE64",
      "MAC_CERT_PASSWORD",
      "APPLE_ID",
      "APPLE_APP_SPECIFIC_PASSWORD",
      "APPLE_TEAM_ID",
      "KEYCHAIN_PASSWORD",
    ];
    for (const s of required) {
      expect(yml, `release.yml must reference secret ${s}`).toContain(s);
    }
  });

  it("gate: the preflight secret list includes the cross-repo publish token", () => {
    const yml = read(RELEASE_YML);
    // The workflow runs in the private dev repo. GITHUB_TOKEN is scoped to the
    // repo the workflow runs in, so it cannot create a Release in yoy-ai/yoyai-app.
    // Without RELEASE_TOKEN in the preflight loop the job spends ~20 minutes on a
    // macOS build and THEN fails at publish.
    expect(yml).toContain("secrets.RELEASE_TOKEN");
    const loop = yml.match(/for v in ([^;]+); do/);
    expect(loop, "preflight must still loop over the required secrets").toBeTruthy();
    expect(loop[1].split(/\s+/)).toContain("RELEASE_TOKEN");
  });

  it("gate: publish never falls back to GITHUB_TOKEN (scoped to this repo only)", () => {
    const yml = read(RELEASE_YML);
    expect(yml).not.toContain("secrets.GITHUB_TOKEN");
    const publish = yml.slice(yml.indexOf("name: Publish GitHub Release"));
    expect(publish).toMatch(/GH_TOKEN: \$\{\{ secrets\.RELEASE_TOKEN \}\}/);
  });

  it("gate: refuses to build when the signing cert secret is absent", () => {
    const yml = read(RELEASE_YML);
    // The import step must hard-fail rather than silently building unsigned.
    expect(yml).toMatch(/MAC_CERT_P12_BASE64:-/);
    expect(yml).toMatch(/exit 1/);
  });

  it("gate: verifies the notarized artifact independently (codesign/spctl/stapler)", () => {
    const yml = read(RELEASE_YML);
    expect(yml).toContain("codesign");
    expect(yml).toContain("spctl");
    expect(yml).toContain("stapler");
  });

  it("gate: runs a syntax gate before releasing a broken tree", () => {
    const yml = read(RELEASE_YML);
    // [2026-11-09 04:49 tick] Re-anchored: the release gate now delegates to
    // the single-owner syntax gate (03:28 tick) instead of hand-rolling
    // `git ls-files` + `node --check` inline — which was blind to .cjs/.mjs
    // and to scripts/<subdir>/*.js (see scripts/syntax-gate.js header).
    // w350-syntax-gate-single-owner.test.js pins the delegation contract and
    // the gate's own behaviour; this assertion now just confirms the step is
    // still present so the "gate before release" intent stays locked here.
    expect(yml).toMatch(/node scripts\/syntax-gate\.js/);
  });

  it("gate: asserts the publish target is the official org", () => {
    const yml = read(RELEASE_YML);
    expect(yml).toContain("yoy-ai");
    expect(yml).toContain("yoyai-app");
    // The guard must fail the job, not merely warn.
    expect(yml).toMatch(/process\.exit\(1\)/);
  });
});

describe("W316 publish target is the single source of truth", () => {
  it("package.json publishes to the official org, not a personal fork", () => {
    const pkg = JSON.parse(read("package.json"));
    const pub = (pkg.build && pkg.build.publish) || [];
    const arr = Array.isArray(pub) ? pub : [pub];
    const gh = arr.find((x) => x && x.provider === "github");
    expect(gh, "package.json must declare a github publish target").toBeTruthy();
    expect(gh.owner).toBe("yoy-ai");
    expect(gh.repo).toBe("yoyai-app");
  });

  it("release:mac script exists and targets the notary keychain profile", () => {
    const pkg = JSON.parse(read("package.json"));
    const cmd = pkg.scripts && pkg.scripts["release:mac"];
    expect(cmd, "release:mac script must exist").toBeTruthy();
    expect(cmd).toContain("electron-builder");
    expect(cmd).toContain("--mac");
  });
});

describe("W316 feed generator guards against shipping a dead mirror", () => {
  it("feed generator exists and passes a real syntax check", () => {
    expect(exists(FEED_SCRIPT)).toBe(true);
    // It is a CLI, not a module — require() would EXECUTE it. Use node --check
    // so we validate parsing without any side effects.
    const { execFileSync } = require("child_process");
    expect(() =>
      execFileSync(process.execPath, ["--check", rel(FEED_SCRIPT)], { timeout: 120000, stdio: "pipe" }),
    ).not.toThrow();
  });

  it("refuses PENDING-RELEASE placeholders", () => {
    const src = read(FEED_SCRIPT);
    expect(src.toUpperCase()).toContain("PENDING");
    // It must throw/exit rather than emit a placeholder manifest.
    expect(src).toMatch(/throw|process\.exit\(1\)/);
  });

  it("refuses a manifest whose artifact is not on disk", () => {
    const src = read(FEED_SCRIPT);
    expect(src).toMatch(/existsSync/);
  });
});

describe("W316 updater reads config instead of hardcoding a repo", () => {
  it("dual-updater does not hardcode a personal fork", () => {
    const p = "src/runtime/dual-updater.js";
    if (!exists(p)) return; // module lives elsewhere in some layouts
    const src = read(p);
    // A hardcoded owner/repo pair means package.json publish is ignored.
    expect(src).not.toMatch(/GITHUB_OWNER\s*=\s*["']mr173andy["']/);
    expect(src).not.toMatch(/GITHUB_REPO\s*=\s*["']sandbox["']/);
  });
});

describe("W316 user actually gets told about updates", () => {
  it("update notifier module exists", () => {
    expect(exists(NOTIFIER)).toBe(true);
    expect(read(NOTIFIER).length).toBeGreaterThan(1000);
  });

  it("notifier is loaded by the renderer (mechanism must have an exit)", () => {
    const html = read(RENDERER_INDEX);
    expect(html).toContain("update-notifier");
  });

  it("notifier subscribes to the preload update channels", () => {
    const src = read(NOTIFIER);
    const channels = ["onUpdateAvailable", "onUpdateDownloaded"];
    for (const c of channels) {
      expect(src, `notifier must subscribe to ${c}`).toContain(c);
    }
  });
});
