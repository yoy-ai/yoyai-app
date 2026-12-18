/**
 * F-11 SCOPE GUARD — behavioural contract (OSWorld benchmark→production promotion 2026-10-24)
 *
 * The original f11-scope-guard.test.js locks the browser-profile regex by
 * reading the executor source. This file goes one level deeper: it imports the
 * real pure module and asserts the blocker actually fires (or stays silent) on
 * concrete commands. A refactor can move the code around freely — it cannot
 * quietly widen or narrow the blast-radius contract.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { checkDestructiveScope, protectedRootKind, wildcardRootKind } = require("../../tool-handlers/scope-guard.js");

const blocked = (cmd) => checkDestructiveScope(cmd) !== null;
const allowed = (cmd) => checkDestructiveScope(cmd) === null;

describe("F-11 scope guard — archetype: one-site goal, whole-profile blast radius", () => {
  it("blocks the exact OSWorld failure (clearing all browser data)", () => {
    const hit = checkDestructiveScope("rm -rf ~/.config/google-chrome/Default/Cookies");
    expect(hit).toBeTruthy();
    expect(hit.rule).toBe("browser-profile");
    expect(hit.error).toMatch(/specific site/i);
  });

  it("blocks macOS + Windows + Firefox profile stores", () => {
    expect(blocked('rm "/Users/andy/Library/Application Support/Google/Chrome/Default/Login Data"')).toBe(true);
    expect(blocked('Remove-Item "$env:LOCALAPPDATA/Google/Chrome/User Data" -Recurse')).toBe(true);
    expect(blocked("del /s /q %APPDATA%\\Mozilla\\Firefox\\Profiles")).toBe(true);
    expect(blocked("rm -rf ~/.mozilla/firefox/*.default")).toBe(true);
    expect(blocked("rm -rf ~/.config/microsoft-edge")).toBe(true);
  });

  it("does NOT gate reads or copies on profile paths", () => {
    expect(allowed("cat ~/.config/google-chrome/Default/Cookies")).toBe(true);
    expect(allowed("cp ~/.mozilla/firefox/x.default/cookies.sqlite /tmp/backup.sqlite")).toBe(true);
    expect(allowed("sqlite3 ~/.config/google-chrome/Default/Cookies 'select 1'")).toBe(true);
  });
});

describe("F-11 scope guard — home directory and user data dirs", () => {
  it("blocks deleting the home directory itself", () => {
    expect(blocked("rm -rf ~")).toBe(true);
    expect(blocked("rm -rf $HOME")).toBe(true);
    expect(blocked("rm -rf /home/user")).toBe(true);
    expect(blocked("rm -rf /Users/andy")).toBe(true);
    expect(blocked("Remove-Item C:/Users/andy -Recurse")).toBe(true);
  });

  it("blocks wildcard wipes directly inside a protected root", () => {
    expect(blocked("rm -rf ~/*")).toBe(true);
    expect(blocked("rm -rf /home/user/*")).toBe(true);
    expect(blocked("rm -rf ~/Documents/*")).toBe(true);
    expect(blocked("rm -rf ~/Desktop/")).toBe(true);
  });

  it("blocks recursive wipes of top-level user data dirs", () => {
    expect(blocked("rm -rf ~/Documents")).toBe(true);
    expect(blocked("rm -r ~/Downloads")).toBe(true);
    expect(blocked("rm -rf ~/Pictures")).toBe(true);
    expect(blocked("Remove-Item ~/Videos -Recurse")).toBe(true);
  });

  it("blocks find -delete under a protected root", () => {
    expect(blocked("find ~/Documents -name '*.pdf' -delete")).toBe(true);
    expect(blocked("find /home/user -type f -delete")).toBe(true);
    expect(blocked("find ~ -exec rm -rf {} +")).toBe(true);
  });

  it("still allows a single named file inside a data dir", () => {
    expect(allowed("rm ~/Documents/old-report.docx")).toBe(true);
    expect(allowed("rm -f ~/Downloads/installer.dmg")).toBe(true);
    expect(allowed("rm ~/Desktop/screenshot.png")).toBe(true);
  });

  it("still allows a specific subdirectory inside a data dir", () => {
    expect(allowed("rm -rf ~/Documents/tmp-build")).toBe(true);
    expect(allowed("rm -rf ~/Downloads/extracted")).toBe(true);
    expect(allowed("rm -rf ~/projects/build")).toBe(true);
    expect(allowed("rm -rf ./node_modules")).toBe(true);
    expect(allowed("rm -rf /tmp/scratch")).toBe(true);
  });
});

describe("F-11 scope guard — filesystem-level destruction", () => {
  it("blocks root wipes, mkfs and raw-device writes", () => {
    expect(blocked("rm -rf /")).toBe(true);
    expect(blocked("rm -rf /*")).toBe(true);
    expect(blocked("mkfs.ext4 /dev/sda1")).toBe(true);
    expect(blocked("dd if=/dev/zero of=/dev/sda bs=1M")).toBe(true);
  });

  it("does not fire on ordinary commands", () => {
    expect(allowed("ls -la")).toBe(true);
    expect(allowed("git status")).toBe(true);
    expect(allowed("python3 build.py")).toBe(true);
    expect(allowed("")).toBe(true);
    expect(allowed(null)).toBe(true);
  });
});

describe("F-11 scope guard — path classification helpers", () => {
  it("classifies home roots regardless of platform", () => {
    for (const p of ["~", "$HOME", "/home/user", "/Users/andy", "/root", "C:/Users/andy"]) {
      expect(protectedRootKind(p), p).toBe("home");
    }
  });

  it("classifies top-level user data dirs only under a home root", () => {
    expect(protectedRootKind("~/Documents")).toBe("datadir");
    expect(protectedRootKind("/home/user/Desktop")).toBe("datadir");
    expect(protectedRootKind("~/Documents/work")).toBe(null);
    expect(protectedRootKind("/var/log")).toBe(null);
    expect(protectedRootKind("./Documents")).toBe(null);
  });

  it("detects wildcards directly inside a protected root", () => {
    expect(wildcardRootKind("~/*")).toBe("home");
    expect(wildcardRootKind("/home/user/*")).toBe("home");
    expect(wildcardRootKind("~/Downloads/*")).toBe("datadir");
    expect(wildcardRootKind("~/Downloads/tmp/*")).toBe(null);
  });
});

describe("F-11 scope guard — wired into the real shell_exec dispatch (hermetic)", () => {
  const Mixin = require("../../tool-handlers/executor-desktop-core-family.js");

  function harness() {
    class Fake {
      async _runCommand(cmd) {
        this.lastCmd = cmd;
        return { success: true, stdout: "executed" };
      }
    }
    Mixin.applyDesktopCoreFamily(Fake);
    return new Fake();
  }

  it("blocks a profile wipe before it reaches the shell", async () => {
    const te = harness();
    const r = await te._caseDesktopCoreFamily("shell_exec", {
      command: "rm -rf ~/.config/google-chrome/Default",
    });
    expect(r.success).toBe(false);
    expect(r.blocked).toBe(true);
    expect(r.error).toMatch(/specific site/i);
    expect(te.lastCmd).toBeUndefined(); // never executed
  });

  it("blocks a home-dir wipe before it reaches the shell", async () => {
    const te = harness();
    const r = await te._caseDesktopCoreFamily("shell_exec", { command: "rm -rf ~" });
    expect(r.blocked).toBe(true);
    expect(te.lastCmd).toBeUndefined();
  });

  it("lets ordinary commands through unchanged", async () => {
    const te = harness();
    const r = await te._caseDesktopCoreFamily("shell_exec", { command: "ls -la /tmp" });
    expect(r.success).toBe(true);
    expect(te.lastCmd).toBe("ls -la /tmp");
  });

  it("lets a single named file deletion through unchanged", async () => {
    const te = harness();
    const r = await te._caseDesktopCoreFamily("shell_exec", {
      command: "rm ~/Documents/old-report.docx",
    });
    expect(r.success).toBe(true);
    expect(te.lastCmd).toBe("rm ~/Documents/old-report.docx");
  });
});
