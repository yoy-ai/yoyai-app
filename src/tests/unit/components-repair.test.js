// components-repair.test.js — RED-first acceptance for Boss dispatch 2026-11-30:
// "every external program ... (c) be repairable from Settings" — one click.
//
// WHY: verify() alone ends the story at "Consider Remove, then Install again"
// (components-tab.js) — a two-step manual recovery for a user whose component
// was corrupted by an accidental edit, partial disk failure, or a stray
// antivirus quarantine. Boss's requirement: recovery must be one click.
//
// Pins (dispatch acceptance 4c/4d):
//   R1 verify detects a single flipped byte (corruption, not just deletion)
//   R2 repair() re-downloads through the SAME install() path and restores health
//   R3 repair is idempotent — repairing a healthy component is a no-op
//      (no network, no disk churn)
//   R4 repair of a deleted component tree re-installs it
//
// Fixture: a mini local registry whose pinned sha256 matches a known payload,
// so install()/repair() run end-to-end through the real downloader → sha256
// verify → manifest → atomic-rename path with zero network.
//
// RED on parent: createComponentManager().repair is not a function.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";

const MOD = path.resolve(__dirname, "..", "..", "runtime", "components", "component-manager.js");

function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `yoy-repair-${tag}-`));
}

const PAYLOAD = "original-binary-bytes";

/** Mini registry whose pinned sha256 matches PAYLOAD exactly. */
function miniRegistry() {
  const sha = crypto.createHash("sha256").update(PAYLOAD).digest("hex");
  return {
    schemaVersion: 1,
    components: [
      {
        id: "gh",
        name: "GitHub CLI (gh)",
        why: "test fixture component",
        license: "MIT",
        publisher: "fixture",
        required: false,
        version: "1.0.0",
        installTarget: "components/gh/1.0.0/",
        binaries: [],
        artifactName: "gh",
        downloads: [
          {
            os: "any",
            arch: "any",
            url: "https://example.invalid/gh",
            archive: "file",
            size: PAYLOAD.length,
            sha256: sha,
            sha256Policy: "pinned",
          },
        ],
      },
    ],
  };
}

/** Manager + dataDir + download counter. Every "download" writes PAYLOAD. */
function managerWith() {
  const downloads = { count: 0 };
  const dataDir = tmpdir("mgr");
  const regPath = path.join(dataDir, "registry.json");
  fs.writeFileSync(regPath, JSON.stringify(miniRegistry()));
  const { createComponentManager } = require(MOD);
  const mgr = createComponentManager({
    dataDir,
    registryPath: regPath,
    platform: "darwin",
    arch: "arm64",
    downloader: async ({ destPath }) => {
      downloads.count += 1;
      fs.writeFileSync(destPath, PAYLOAD);
    },
  });
  return { mgr, dataDir, downloads };
}

function artifactPath(mgr) {
  return path.join(mgr.dataDir, "components", "gh", "1.0.0", "gh");
}

describe("Component Manager — one-click repair (dispatch 2026-11-30)", () => {
  it("R1: verify detects a single flipped byte", async () => {
    const { mgr } = managerWith();
    await mgr.install("gh");
    const artifact = artifactPath(mgr);
    const raw = fs.readFileSync(artifact);
    raw[0] = raw[0] ^ 0xff; // one byte of corruption
    fs.writeFileSync(artifact, raw);
    const v = mgr.verify("gh");
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/hash|sha|corrupt|missing/i);
  });

  it("R2: repair() re-downloads through the same install path and restores health", async () => {
    const { mgr, downloads } = managerWith();
    await mgr.install("gh"); // download #1
    const artifact = artifactPath(mgr);
    const raw = fs.readFileSync(artifact);
    raw[2] = raw[2] ^ 0xff; // corrupt
    fs.writeFileSync(artifact, raw);
    expect(mgr.verify("gh").ok).toBe(false);

    const r = await mgr.repair("gh");
    expect(r.ok).toBe(true);
    expect(r.repaired).toBe(true);
    expect(mgr.verify("gh").ok).toBe(true);
    expect(downloads.count).toBe(2); // install + exactly one repair download
  });

  it("R3: repair is idempotent — repairing a healthy component is a no-op", async () => {
    const { mgr, downloads } = managerWith();
    await mgr.install("gh");
    const before = fs.statSync(artifactPath(mgr)).mtimeMs;

    const r = await mgr.repair("gh");
    expect(r.ok).toBe(true);
    expect(r.repaired).toBe(false);
    expect(r.reason).toMatch(/healthy|ok|no-op/i);
    expect(downloads.count).toBe(1); // no second download
    expect(mgr.verify("gh").ok).toBe(true);
    // No disk churn: the artifact was not rewritten.
    expect(fs.statSync(artifactPath(mgr)).mtimeMs).toBe(before);
  });

  it("R4: repair of a deleted component tree re-installs it", async () => {
    const { mgr } = managerWith();
    await mgr.install("gh");
    fs.rmSync(path.join(mgr.dataDir, "components", "gh"), { recursive: true, force: true });
    expect(mgr.verify("gh").ok).toBe(false);

    const r = await mgr.repair("gh");
    expect(r.ok).toBe(true);
    expect(r.repaired).toBe(true);
    expect(mgr.verify("gh").ok).toBe(true);
  });
});
