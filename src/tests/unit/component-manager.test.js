// component-manager.test.js — RED-first acceptance tests for the Component Manager.
//
// WHY (Boss dispatch 2026-11-29): the production installer must stop bundling
// third-party binaries (gh = 122MB of a 386MB DMG; ffmpeg GPL exposure). Instead
// the app asks the user to install recommended components from the official
// publisher and pulls them in on demand. These tests pin the five failure-mode
// behaviours that make that safe:
//   1. the declarative registry parses and is complete
//   2. a missing component produces an honest user-facing message, NOT ENOENT
//   3. a bad sha256 aborts the install and leaves nothing behind
//   4. a partial download leaves nothing behind (no half-installed state)
//   5. runtime resolvers prefer <dataDir>/components over PATH
//
// RED on parent: src/runtime/components/component-manager.js does not exist.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const MOD = path.resolve(__dirname, "..", "..", "runtime", "components", "component-manager.js");
const REGISTRY = path.resolve(__dirname, "..", "..", "runtime", "components", "registry.json");

function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `yoy-comp-${tag}-`));
}

function loadModule() {
  // eslint-disable-next-line global-require
  return require(MOD);
}

// A manager whose downloads never touch the network: the test supplies bytes.
function managerWith(dataDir, downloader) {
  const { createComponentManager } = loadModule();
  return createComponentManager({
    dataDir,
    registryPath: REGISTRY,
    platform: "darwin",
    arch: process.arch === "arm64" ? "arm64" : "x64",
    downloader,
  });
}

describe("Component Manager — registry", () => {
  it("registry parses and every component declares the fields the UI must show", () => {
    const { loadRegistry } = loadModule();
    const reg = loadRegistry(REGISTRY);
    expect(reg.schemaVersion).toBe(1);
    expect(Array.isArray(reg.components)).toBe(true);
    expect(reg.components.length).toBeGreaterThanOrEqual(3);

    const ids = reg.components.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["ffmpeg", "whisper-model", "gh"]));

    for (const c of reg.components) {
      // The Components screen must be able to state licence, size and the named
      // official source before the user presses anything.
      expect(typeof c.id, "id").toBe("string");
      expect(typeof c.name, "name").toBe("string");
      expect(typeof c.why, "why").toBe("string");
      expect(typeof c.license, "license").toBe("string");
      expect(typeof c.publisher, "publisher").toBe("string");
      expect(typeof c.required, "required").toBe("boolean");
      expect(typeof c.installTarget, "installTarget").toBe("string");
      expect(c.installTarget.startsWith("components/")).toBe(true);
      expect(Array.isArray(c.downloads) && c.downloads.length > 0).toBe(true);
      for (const d of c.downloads) {
        expect(typeof d.url).toBe("string");
        expect(d.url.startsWith("https://")).toBe(true);
        expect(typeof d.publisher).toBe("undefined"); // publisher lives on the component, not the file
        expect(typeof d.size).toBe("number");
        // Either a pinned hash, or an explicit statement of why there is none.
        const pinned = typeof d.sha256 === "string" && /^[0-9a-f]{64}$/.test(d.sha256);
        const explained = d.sha256 === null && typeof d.sha256Policy === "string";
        expect(pinned || explained, `sha256 or explicit policy for ${c.id}`).toBe(true);
      }
    }
  });

  it("rejects a registry that is missing a required declaration", () => {
    const { loadRegistry } = loadModule();
    const bad = path.join(tmpdir("badreg"), "registry.json");
    fs.writeFileSync(bad, JSON.stringify({ schemaVersion: 1, components: [{ id: "x", name: "X" }] }));
    expect(() => loadRegistry(bad)).toThrow(/license|why|downloads|installTarget/i);
  });
});

describe("Component Manager — missing component is honest, never ENOENT", () => {
  it("status list marks everything not-installed on a fresh data dir", () => {
    const dataDir = tmpdir("fresh");
    const mgr = managerWith(dataDir, async () => {});
    const rows = mgr.list();
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const r of rows) expect(r.status).toBe("not-installed");
  });

  it("missing('ffmpeg') explains licence, size and the named source instead of ENOENT", () => {
    const dataDir = tmpdir("missing");
    const mgr = managerWith(dataDir, async () => {});
    const err = mgr.missing("ffmpeg");

    const msg = `${err.message} ${err.userMessage || ""}`;
    expect(msg).not.toMatch(/ENOENT/);
    expect(msg).toMatch(/FFmpeg/i);
    expect(msg).toMatch(/Settings\s*>?\s*Capabilities\s*>?\s*Components|Settings → Capabilities → Components/i);
    expect(msg).toMatch(/GPL|licen[cs]e/i); // licence stated
    expect(msg).toMatch(/MB|GB/); // size stated
    expect(msg).toMatch(/evermeet|ffmpeg\.org/i); // named official source
    expect(err.code).toBe("COMPONENT_MISSING");
    expect(err.componentId).toBe("ffmpeg");
  });

  it("resolveBinaryOrExplain never returns a bare PATH lookup for an uninstalled component", () => {
    const dataDir = tmpdir("resolve-missing");
    const mgr = managerWith(dataDir, async () => {});
    const r = mgr.resolveBinaryOrExplain("gh", "gh");
    expect(r.ok).toBe(false);
    expect(r.error.code).toBe("COMPONENT_MISSING");
    expect(r.error.userMessage).toMatch(/GitHub CLI/i);
  });
});

describe("Component Manager — targz components (python-runtime, 2026-12-05)", () => {
  it("registry declares python-runtime with pinned sha256 and targz archive", () => {
    const { loadRegistry } = loadModule();
    const reg = loadRegistry(REGISTRY);
    const py = reg.components.find((c) => c.id === "python-runtime");
    expect(py).toBeTruthy();
    expect(py.downloads.length).toBe(2); // darwin arm64 + x64
    for (const d of py.downloads) {
      expect(d.archive).toBe("targz");
      expect(d.sha256).toMatch(/^[0-9a-f]{64}$/); // pinned, not policy-explained
      expect(d.url).toContain("python-build-standalone");
    }
  });

  it("install() extracts a targz archive, follows the python3 symlink and records the binary", async () => {
    // Build a real tar.gz shaped like python-build-standalone: python/bin/python3
    // (a symlink, like the real distribution) → python/bin/python3.12 (a file).
    const { execFileSync } = require("node:child_process");
    const stage = tmpdir("targzsrc");
    fs.mkdirSync(path.join(stage, "python", "bin"), { recursive: true });
    fs.writeFileSync(path.join(stage, "python", "bin", "python3.12"), "#!/bin/sh\necho python\n");
    fs.chmodSync(path.join(stage, "python", "bin", "python3.12"), 0o755);
    fs.symlinkSync("python3.12", path.join(stage, "python", "bin", "python3"));
    const tgz = path.join(stage, "python.tar.gz");
    execFileSync("tar", ["-czf", tgz, "-C", stage, "python"]);

    const dataDir = tmpdir("targz");
    // Overwrite the registry's declared binary so install() records one:
    // python-runtime declares binaries: [] — the install must still succeed
    // and the tree must be discoverable via componentBinFor().
    const { createComponentManager, componentBinFor } = loadModule();
    const mgr = createComponentManager({
      dataDir,
      registryPath: REGISTRY,
      platform: "darwin",
      arch: process.arch === "arm64" ? "arm64" : "x64",
      downloader: async ({ destPath }) => fs.copyFileSync(tgz, destPath),
    });
    // Re-target: feed real bytes that match the pinned hash? The pinned sha256
    // is the real upstream one; our fixture bytes differ, so re-pin via a local
    // registry copy to keep this a unit test (no network, no upstream hash).
    const { sha256File } = loadModule();
    const local = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
    const py = local.components.find((c) => c.id === "python-runtime");
    py.downloads.forEach((d) => (d.sha256 = sha256File(tgz)));
    const localRegPath = path.join(dataDir, "registry.json");
    fs.writeFileSync(localRegPath, JSON.stringify(local));
    const mgr2 = createComponentManager({
      dataDir,
      registryPath: localRegPath,
      platform: "darwin",
      arch: process.arch === "arm64" ? "arm64" : "x64",
      downloader: async ({ destPath }) => fs.copyFileSync(tgz, destPath),
    });

    const res = await mgr2.install("python-runtime");
    expect(res.ok).toBe(true);
    expect(res.installPath).toContain(path.join("components", "python-runtime"));

    // The interpreter must be discoverable exactly where python-resolver looks.
    const found = componentBinFor(dataDir, "python-runtime", "python3");
    expect(found).toBeTruthy();
    expect(found.endsWith(path.join("python", "bin", "python3"))).toBe(true);
    expect(fs.existsSync(found)).toBe(true); // symlink resolves to the real file

    // And the status flips to installed with a recorded manifest.
    const row = mgr2.list().find((r) => r.id === "python-runtime");
    expect(row.status).toBe("installed");
  });
});

describe("Component Manager — sha256 and partial-download safety", () => {
  it("bad sha256 aborts and leaves nothing behind", async () => {
    const dataDir = tmpdir("badsha");
    const mgr = managerWith(dataDir, async ({ destPath }) => {
      fs.writeFileSync(destPath, "not the real bytes");
    });

    await expect(mgr.install("gh")).rejects.toMatchObject({ code: "CHECKSUM_MISMATCH" });

    const cmpRoot = path.join(dataDir, "components");
    expect(fs.existsSync(path.join(cmpRoot, "gh"))).toBe(false);
    // no temp garbage either
    const leftovers = fs.existsSync(cmpRoot) ? fs.readdirSync(cmpRoot).filter((n) => n.startsWith(".tmp")) : [];
    expect(leftovers).toEqual([]);
  });

  it("a partial download leaves nothing behind", async () => {
    const dataDir = tmpdir("partial");
    const mgr = managerWith(dataDir, async ({ destPath }) => {
      fs.writeFileSync(destPath, "half");
      throw new Error("socket hang up");
    });

    await expect(mgr.install("gh")).rejects.toThrow(/socket hang up/);

    const cmpRoot = path.join(dataDir, "components");
    expect(fs.existsSync(path.join(cmpRoot, "gh"))).toBe(false);
    const leftovers = fs.existsSync(cmpRoot) ? fs.readdirSync(cmpRoot).filter((n) => n.startsWith(".tmp")) : [];
    expect(leftovers).toEqual([]);
  });

  it("verify() re-checks the recorded hash and reports a tampered artifact", async () => {
    const dataDir = tmpdir("verify");
    // Simulate an installed component by writing a manifest + artifact by hand.
    const { componentDir, writeManifestForTest } = loadModule();
    const mgr = managerWith(dataDir, async () => {});
    const cmp = mgr.get("gh");
    const dir = componentDir(dataDir, cmp);
    fs.mkdirSync(dir, { recursive: true });
    const artifact = path.join(dir, "gh");
    fs.writeFileSync(artifact, "original-binary");
    writeManifestForTest(dir, {
      id: "gh",
      version: cmp.version,
      storedSha256: require("node:crypto").createHash("sha256").update("original-binary").digest("hex"),
      files: ["gh"],
      sourceUrl: cmp.downloads[0].url,
      license: cmp.license,
    });

    expect(mgr.verify("gh").ok).toBe(true);

    fs.writeFileSync(artifact, "tampered");
    const bad = mgr.verify("gh");
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/hash|sha/i);
  });
});

describe("Component Manager — runtime resolvers prefer the components dir", () => {
  it("components dir wins over PATH when the component is installed", () => {
    const dataDir = tmpdir("prefer");
    const mgr = managerWith(dataDir, async () => {});
    const { componentDir, writeManifestForTest } = loadModule();
    const cmp = mgr.get("gh");
    const dir = componentDir(dataDir, cmp);
    fs.mkdirSync(dir, { recursive: true });
    const bin = path.join(dir, "gh");
    fs.writeFileSync(bin, "#!/bin/sh\necho hi\n", { mode: 0o755 });
    writeManifestForTest(dir, {
      id: "gh",
      version: cmp.version,
      storedSha256: null,
      files: ["gh"],
      sourceUrl: cmp.downloads[0].url,
      license: cmp.license,
    });

    // PATH stub that would be found first by a naive resolver.
    const pathStub = path.join(tmpdir("pathstub"), "gh");
    fs.writeFileSync(pathStub, "#!/bin/sh\necho path-stub\n", { mode: 0o755 });

    const r = mgr.resolveBinaryOrExplain("gh", "gh", { pathLookup: () => pathStub });
    expect(r.ok).toBe(true);
    expect(r.path).toBe(bin);
    expect(r.source).toBe("components");
  });

  it("falls back to the PATH result only when nothing is installed", () => {
    const dataDir = tmpdir("fallback");
    const mgr = managerWith(dataDir, async () => {});
    const pathStub = path.join(tmpdir("pathstub2"), "gh");
    fs.writeFileSync(pathStub, "#!/bin/sh\n", { mode: 0o755 });
    const r = mgr.resolveBinaryOrExplain("gh", "gh", { pathLookup: () => pathStub });
    expect(r.ok).toBe(true);
    expect(r.path).toBe(pathStub);
    expect(r.source).toBe("path");
  });
});
