/**
 * w47 — whisper download dir must not escape the app container (row :298 follow-up)
 *
 * PR #4774 was closed as superseded by #4773, but its ONE genuine delta was
 * real: resolveWhisperDownloadDir() derived the host-shared dir from ANY
 * `<a>/<b>/models/whisper` layout — so a PACKAGED single-user install
 * (modelsDir = .../Application Support/YOY AI/models/whisper) stripped the app
 * container name and steered a 1.4GB download into
 * .../Application Support/models/whisper — a stray dir outside the app's own
 * data dir, never cleaned by uninstall.
 *
 * Fix: the host-shared promotion only applies when the HQ multi-instance signal
 * is present (YOY_DATA_ROOT / YOY_DATA_DIR are set ONLY for HQ builds —
 * src/runtime/sdk/dci-index.js:429). Packaged installs keep downloading beside
 * their own data dir.
 *
 * Teeth:
 *   P1  packaged layout + no HQ env  → returns modelsDir UNCHANGED (no strip)
 *   P2  HQ layout + YOY_DATA_ROOT    → returns the host-shared dir (row :298 fix intact)
 *   P3  HQ layout + YOY_DATA_DIR     → same (legacy env also an HQ signal)
 *   P4  non-YOY layout               → returns modelsDir (back-compat)
 */
"use strict";
const path = require("path");

const RESOLVER = "../../runtime/whisper-model-resolver";

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

function freshResolver() {
  delete require.cache[require.resolve(RESOLVER)];
  return require(RESOLVER);
}

describe("w47 whisper download dir — no escape from the app container outside HQ", () => {
  test("P1 packaged single-user layout (no HQ env) keeps downloads inside the app dir", () => {
    const modelsDir = path.join("/Users/u/Library/Application Support", "YOY AI", "models", "whisper");
    withEnv({ YOY_DATA_ROOT: undefined, YOY_DATA_DIR: undefined }, () => {
      const { resolveWhisperDownloadDir } = freshResolver();
      expect(resolveWhisperDownloadDir(modelsDir)).toBe(modelsDir);
    });
  });

  test("P2 HQ layout + YOY_DATA_ROOT still promotes to the host-shared dir (row :298 intact)", () => {
    const root = "/Users/u/YOY";
    const modelsDir = path.join(root, "Brian", "models", "whisper");
    withEnv({ YOY_DATA_ROOT: path.join(root, "Brian"), YOY_DATA_DIR: undefined }, () => {
      const { resolveWhisperDownloadDir } = freshResolver();
      expect(resolveWhisperDownloadDir(modelsDir)).toBe(path.join(root, "models", "whisper"));
    });
  });

  test("P3 HQ layout + legacy YOY_DATA_DIR also promotes", () => {
    const root = "/Users/u/YOY";
    const modelsDir = path.join(root, "Fay", "models", "whisper");
    withEnv({ YOY_DATA_ROOT: undefined, YOY_DATA_DIR: path.join(root, "Fay") }, () => {
      const { resolveWhisperDownloadDir } = freshResolver();
      expect(resolveWhisperDownloadDir(modelsDir)).toBe(path.join(root, "models", "whisper"));
    });
  });

  test("P4 non-HQ context: no env → modelsDir unchanged even on a YOY-shaped layout", () => {
    const modelsDir = "/tmp/scratch/models/whisper";
    withEnv({ YOY_DATA_ROOT: undefined, YOY_DATA_DIR: undefined }, () => {
      const { resolveWhisperDownloadDir } = freshResolver();
      expect(resolveWhisperDownloadDir(modelsDir)).toBe(modelsDir);
    });
  });
});
