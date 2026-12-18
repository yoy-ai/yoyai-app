/**
 * Regression guard (24Oct2026): spawned CLI harnesses must receive a PATH that
 * can resolve `node`. Electron launched by Finder / the keep-alive script
 * inherits a PATH without Homebrew bins, so shebang tools (`#!/usr/bin/env node`,
 * e.g. mmdc = mermaid-cli) died with "env: node: No such file or directory" and
 * every create_diagram call failed outright.
 */
import { describe, test, expect, vi } from "vitest";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const mod = require(path.join(REPO, "src/yoy-app-control/index.js"));

describe("app-control harness PATH", () => {
  test.skipIf(process.platform === "win32")(
    // TODO(windows-variant): environment-dependent fixture (fs timing, tray, perms, app inventory, npm output) — needs Windows variant
    "executeHarness resolves node even when the host PATH is stripped",
    async () => {
      // Single owner for env save/restore: vitest's stub restores by PRESENCE.
      // The old hand-rolled `process.env.PATH = saved` wrote the literal string
      // "undefined" whenever PATH was absent, leaking a corrupt PATH into every
      // later test in this worker.
      vi.stubEnv("PATH", "/usr/bin:/bin");
      try {
        const r = await mod.executeHarness("/bin/sh", '-c "command -v node || echo MISSING"', 15000);
        expect(r.ok).toBe(true);
        expect(r.output).not.toContain("MISSING");
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});
