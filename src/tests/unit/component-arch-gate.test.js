// component-arch-gate.test.js — RED-first acceptance for the 2026-12-05 STT
// incident (Hugo, Boss-reported):
//
// WHY: the Tier-1 component installer recorded an evermeet x86_64 ffmpeg on an
// Apple-Silicon M4 (no Rosetta 2) as "installed and healthy" — manifest written,
// binary chmod 755, zero exec probe. Voice input then died for hours with
// "voice engine busy (media engine found but not responding)" because the
// runtime health check (resolver tier loop) only discovers the death AFTER the
// user presses the mic. The resolver self-heal (classifyFfmpegFailure → dead →
// fall-through to Homebrew) is the right LAST line of defence; production must
// also refuse to PUBLISH an unexecutable binary at install time.
//
// Pins (same failure-mode law as CHECKSUM_MISMATCH):
//   A1 garbage (NUL-containing) binary  → install rejects COMPONENT_EXEC_PROBE,
//      leaves nothing behind (no component dir, no .tmp tree)
//   A2 healthy script binary            → installs, manifest records execProbeAt
//   A3 no declared binaries (model file) → probe skipped, install succeeds
//      (the whisper-model shape — pins that the gate never fires on data files)
//   A4 load signals never condemn       → a probe that throws a TIMEOUT-shaped
//      error must NOT reject the install (resolver doctrine: busy ≠ dead)
//   A5 source pin                       → install() calls the probe and throws
//      the named error
//
// RED on parent: src/runtime/components/component-manager.js install() performs
// no exec probe at all.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";

const MOD = path.resolve(__dirname, "..", "..", "runtime", "components", "component-manager.js");

function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `yoy-arch-${tag}-`));
}

const POSIX = process.platform !== "win32";

/** Mini registry with ONE declared binary, pinned to a supplied payload. */
function binaryRegistry(payload, { id = "gh", binaries = ["gh"] } = {}) {
  const sha = crypto.createHash("sha256").update(payload).digest("hex");
  return {
    schemaVersion: 1,
    components: [
      {
        id,
        name: "Fixture CLI",
        why: "test fixture component",
        license: "MIT",
        publisher: "fixture",
        required: false,
        version: "1.0.0",
        installTarget: `components/${id}/1.0.0/`,
        binaries,
        artifactName: id,
        downloads: [
          {
            os: "any",
            arch: "any",
            url: `https://example.invalid/${id}`,
            archive: "file",
            size: payload.length,
            sha256: sha,
            sha256Policy: "pinned",
          },
        ],
      },
    ],
  };
}

/** Manager + dataDir around a downloader that always delivers `payload`. */
function managerWith(payload, opts = {}) {
  const dataDir = tmpdir("mgr");
  const regPath = path.join(dataDir, "registry.json");
  fs.writeFileSync(regPath, JSON.stringify(binaryRegistry(payload, opts)));
  const { createComponentManager } = require(MOD);
  const mgr = createComponentManager({
    dataDir,
    registryPath: regPath,
    platform: "darwin",
    arch: "arm64",
    downloader: async ({ destPath }) => {
      fs.writeFileSync(destPath, payload);
    },
    ...(opts.execProbe ? { execProbe: opts.execProbe } : {}),
  });
  return { mgr, dataDir };
}

function noLeftovers(dataDir, id) {
  const cmpRoot = path.join(dataDir, "components");
  expect(fs.existsSync(path.join(cmpRoot, id))).toBe(false);
  const leftovers = fs.existsSync(cmpRoot) ? fs.readdirSync(cmpRoot).filter((n) => n.startsWith(".tmp")) : [];
  expect(leftovers).toEqual([]);
}

describe("Component Manager — install-time exec probe (2026-12-05 incident)", () => {
  it.skipIf(!POSIX)("A1: garbage binary (NUL bytes → cannot execute) is refused, nothing left behind", async () => {
    // A file with NUL bytes: execve refuses (ENOEXEC) — the same family as
    // the x86_64-on-M4 "Bad CPU type in executable" of the real incident.
    const payload = Buffer.concat([Buffer.from("garbage-payload"), Buffer.alloc(16)]);
    const { mgr, dataDir } = managerWith(payload);
    await expect(mgr.install("gh")).rejects.toMatchObject({ code: "COMPONENT_EXEC_PROBE" });
    noLeftovers(dataDir, "gh");
  });

  it.skipIf(!POSIX)("A2: healthy script binary installs and the manifest records execProbeAt", async () => {
    const payload = Buffer.from("#!/bin/sh\nexit 0\n");
    const { mgr, dataDir } = managerWith(payload);
    const r = await mgr.install("gh");
    expect(r.ok).toBe(true);
    const { readManifest, componentDir } = require(MOD);
    const manifest = readManifest(componentDir(dataDir, mgr.get("gh")));
    expect(manifest).toBeTruthy();
    expect(typeof manifest.execProbeAt).toBe("string");
    expect(manifest.execProbeAt.length).toBeGreaterThan(0);
  });

  it("A3: component with no declared binaries (model file) skips the probe", async () => {
    // whisper-model shape: a .bin data file must never be exec-probed.
    const payload = Buffer.from("ggml-fake-model-bytes");
    const dataDir = tmpdir("model");
    const regPath = path.join(dataDir, "registry.json");
    const sha = crypto.createHash("sha256").update(payload).digest("hex");
    fs.writeFileSync(
      regPath,
      JSON.stringify({
        schemaVersion: 1,
        components: [
          {
            id: "whisper-model",
            name: "Whisper model",
            why: "fixture",
            license: "MIT",
            publisher: "fixture",
            required: false,
            version: "1.0.0",
            installTarget: "components/whisper-model/1.0.0/",
            binaries: [],
            artifactName: "ggml-medium.bin",
            downloads: [
              {
                os: "any",
                arch: "any",
                url: "https://example.invalid/m",
                archive: "file",
                size: payload.length,
                sha256: sha,
                sha256Policy: "pinned",
              },
            ],
          },
        ],
      }),
    );
    let probeCalls = 0;
    const { createComponentManager } = require(MOD);
    const mgr = createComponentManager({
      dataDir,
      registryPath: regPath,
      platform: "darwin",
      arch: "arm64",
      downloader: async ({ destPath }) => {
        fs.writeFileSync(destPath, payload);
      },
      execProbe: async () => {
        probeCalls += 1;
        return { ok: true };
      },
    });
    const r = await mgr.install("whisper-model");
    expect(r.ok).toBe(true);
    expect(probeCalls).toBe(0); // data file — probe never invoked
  });

  it("A4: a TIMEOUT-shaped probe error is a load signal — install proceeds (busy never condemns)", async () => {
    const payload = Buffer.from("irrelevant-but-hash-matched");
    const timeoutErr = new Error("Command failed: timeout");
    timeoutErr.killed = true;
    const { mgr } = managerWith(payload, {
      execProbe: async () => {
        throw timeoutErr;
      },
    });
    const r = await mgr.install("gh");
    expect(r.ok).toBe(true); // resolver doctrine: timeout ≠ dead
  });

  it("A5: source pin — install() probes declared binaries and throws the named error", () => {
    const src = fs.readFileSync(MOD, "utf8");
    expect(src).toContain("COMPONENT_EXEC_PROBE");
    expect(src).toMatch(/execProbe/);
  });
});
