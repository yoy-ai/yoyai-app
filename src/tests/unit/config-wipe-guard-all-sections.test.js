// config-wipe-guard-all-sections.test.js — a partial saveConfig must never strip a section it did not mention.
//
// WHY (2026-11-23 18:25, Boss: "why do all agents have tool issues, they were fine before"):
// David's config shrank 12053B-class -> 2454B and Fay's -> 3158B. Both lost `security` (so shell/fileAccess fell back
// to undefined => tools refused) and every approvedTool except read_file. Exactly the two agents reported as
// tool-crippled. Cause: applySectionWipeGuard only protected FOUR sections - apiKeys, personality, routing, ui. Any
// caller that saved a partial object (a settings panel writing {routing}, a skill toggle writing {skills}) silently
// deleted `security`, `approvedTools`, `channels`, `advanced`, `startup`, `context` … from disk.
//
// The guard already had the right rule for the sections it knew about; the defect was the LIST. Now every section that
// exists on disk is protected unless the caller explicitly clears it.
//
// RED on parent: a partial save drops `security` and `approvedTools`.

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { applySectionWipeGuard } = require("../../runtime/config-wipe-guard.js");

const diskFull = () => ({
  apiKeys: [{ provider: "zai", key: "k" }],
  personality: { aiName: "David" },
  routing: { primary: "zai-coding-3/glm-5.3" },
  ui: { theme: "dark" },
  security: { shell: true, fileAccess: true, desktopAutomation: true },
  approvedTools: ["run_command", "shell_exec", "read_file", "write_file"],
  channels: { telegram: { enabled: true } },
  advanced: { someFlag: 1 },
  startup: { autoLaunch: true },
  context: { profile: "balanced" },
});

describe("config wipe guard: every on-disk section is protected", () => {
  it("a partial save keeps security and approvedTools (the defect)", () => {
    const incoming = { routing: { primary: "x" } }; // a settings panel saving only its own section
    const disk = diskFull();
    applySectionWipeGuard(incoming, disk);
    expect(incoming.security).toEqual(disk.security);
    expect(incoming.approvedTools).toEqual(disk.approvedTools);
    expect(incoming.personality).toEqual(disk.personality);
  });

  it("keeps sections the caller has never heard of (channels/advanced/startup/context)", () => {
    const incoming = { ui: { theme: "light" } };
    const disk = diskFull();
    applySectionWipeGuard(incoming, disk);
    for (const s of ["channels", "advanced", "startup", "context"]) {
      expect(incoming[s], `${s} must survive a partial save`).toEqual(disk[s]);
    }
  });

  it("an EMPTY value over a non-empty one is still treated as a wipe", () => {
    const incoming = { security: {}, approvedTools: [] };
    const disk = diskFull();
    applySectionWipeGuard(incoming, disk);
    expect(incoming.security).toEqual(disk.security);
    expect(incoming.approvedTools).toEqual(disk.approvedTools);
  });

  it("an explicit clear is still honoured", () => {
    const incoming = { apiKeys: [], _explicitClear: ["apiKeys"] };
    const disk = diskFull();
    applySectionWipeGuard(incoming, disk, { allowClear: ["apiKeys"] });
    expect(incoming.apiKeys).toEqual([]);
  });

  it("a genuine value change is not blocked", () => {
    const incoming = { security: { shell: false } };
    const disk = diskFull();
    applySectionWipeGuard(incoming, disk);
    expect(incoming.security).toEqual({ shell: false }); // caller's real edit wins
  });
});
