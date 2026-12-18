/**
 * W317 — release preflight must never lie about readiness.
 *
 * The whole point of scripts/release-preflight.js is that it refuses to say
 * READY when a gate is red. These tests drive it against synthetic dist/ dirs in
 * a throwaway copy of the repo layout, so the guard is proven, not assumed.
 */
const { describe, it, expect, beforeEach, afterEach } = global;
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.join(__dirname, "..", "..", "..");
const SCRIPT = path.join(REPO, "scripts", "release-preflight.js");

let tmp;

function makeSandbox({ manifest, assetName, assetBytes }) {
  // Mirror only what the script reads: package.json, scripts/, src/, dist/
  fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(tmp, "scripts", "release-preflight.js"));

  fs.mkdirSync(path.join(tmp, "src", "renderer"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "src", "main"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "src", "runtime"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "src", "renderer", "index.html"),
    '<script defer src="js/update-notifier.js"></script>',
  );
  fs.writeFileSync(
    path.join(tmp, "src", "main", "whenready-autoupdate.js"),
    "autoUpdater.on('update-available', () => {});",
  );
  fs.writeFileSync(
    path.join(tmp, "src", "runtime", "whisper-model-manager.js"),
    "const GH_BASE = `https://github.com/${o}/${r}/releases/download`;",
  );

  fs.writeFileSync(
    path.join(tmp, "package.json"),
    JSON.stringify({
      version: "1.6.0",
      build: { publish: [{ provider: "github", owner: "yoy-ai", repo: "yoyai-app" }] },
    }),
  );

  fs.mkdirSync(path.join(tmp, "dist", "feed"), { recursive: true });
  if (assetName) {
    fs.writeFileSync(path.join(tmp, "dist", assetName), assetBytes || "x");
  }
  if (manifest !== undefined) {
    fs.writeFileSync(path.join(tmp, "dist", "feed", "latest-mac.yml"), manifest);
  }
}

function run() {
  try {
    const out = execFileSync("node", [path.join(tmp, "scripts", "release-preflight.js"), "--json"], {
      timeout: 120000,
      cwd: tmp,
      encoding: "utf8",
    });
    return { code: 0, json: JSON.parse(out) };
  } catch (e) {
    return { code: e.status, json: JSON.parse(e.stdout || "{}") };
  }
}

function gateOf(json, fragment) {
  return (json.results || []).find((r) => r.name.includes(fragment));
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "preflight-test-"));
});

afterEach(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {
    // A failed tmp cleanup must not vanish, but must not dump a multi-KB
    // path blob into the shard log either — so the trail is bounded.
    console.error(`w317: tmp cleanup failed: ${(e && e.message ? e.message : String(e)).slice(0, 200)}`);
  }
});

describe("W317 release preflight refuses to green-light a dead release", () => {
  it("flags a manifest that still holds the PENDING-RELEASE placeholder", () => {
    makeSandbox({
      manifest: "version: 1.6.0\npath: PENDING-RELEASE\ndownload: PENDING-RELEASE\n",
      assetName: null,
    });
    const { code, json } = run();
    const feed = gateOf(json, "update feed manifest");
    expect(feed.ok).toBe(false);
    expect(feed.detail).toMatch(/PENDING-RELEASE/);
    expect(code).toBe(1);
  });

  it("flags a manifest whose artifact is not on disk", () => {
    makeSandbox({
      manifest: "version: 1.6.0\npath: YOY-1.6.0.dmg\n",
      assetName: null,
    });
    const { json } = run();
    const feed = gateOf(json, "update feed manifest");
    expect(feed.ok).toBe(false);
    expect(feed.detail).toMatch(/not in dist/);
  });

  it("passes the feed gate only when the manifest matches a real artifact", () => {
    makeSandbox({
      manifest: "version: 1.6.0\npath: YOY-1.6.0.dmg\n",
      assetName: "YOY-1.6.0.dmg",
    });
    const { json } = run();
    expect(gateOf(json, "update feed manifest").ok).toBe(true);
    expect(gateOf(json, "built artifacts").ok).toBe(true);
  });

  it("classifies every failure as code or credential so nothing is vague", () => {
    makeSandbox({ manifest: undefined, assetName: null });
    const { json } = run();
    const failing = (json.results || []).filter((r) => !r.ok);
    expect(failing.length).toBeGreaterThan(0);
    for (const f of failing) {
      expect(["code", "credential"]).toContain(f.owner);
    }
  });

  it("rejects a publish target that is not the official org", () => {
    makeSandbox({ manifest: undefined, assetName: null });
    fs.writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({
        version: "1.6.0",
        build: { publish: [{ provider: "github", owner: "mr173andy", repo: "sandbox" }] },
      }),
    );
    const { json } = run();
    const target = gateOf(json, "publish target");
    expect(target.ok).toBe(false);
    expect(target.detail).toMatch(/mr173andy/);
  });
});
