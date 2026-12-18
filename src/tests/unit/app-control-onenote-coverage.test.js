// app-control-onenote-coverage.test.js
// ---------------------------------------------------------------------------
// PINS the Office-family completion for Microsoft OneNote.
//
// WHY: OneNote was the ONLY Microsoft Office app with zero app-control
// coverage on both platforms (measured 2026-12-18 — the macOS capability map
// had Word/Excel/PowerPoint/Outlook, the Windows office map had the same
// three + WordPad/Paint, and OneNote appeared in neither). The app IS
// installed on the build machine and `tell application "Microsoft OneNote"
// to activate` exits 0 — so the gap was coverage, not capability.
//
// This test fails if either side of the map loses OneNote, if an action key
// exists without its actionMeta entry (the model would see an action with no
// description), or if the open action stops naming the app.
// ---------------------------------------------------------------------------
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { APP_CAPABILITY_MAP } = require("../../app-control/app-capability-map.js");
const { POWERSHELL_APP_MAP } = require("../../app-control/powershell-app-map.js");

const MAC = APP_CAPABILITY_MAP["Microsoft OneNote"];
const WIN = POWERSHELL_APP_MAP.OneNote;

describe("app-control OneNote coverage (Office family completeness)", () => {
  it("macOS map has Microsoft OneNote with the _mkApp contract", () => {
    expect(MAC).toBeTruthy();
    expect(MAC.method).toBe("applescript");
    for (const k of ["open", "quit", "is_running", "open_file"]) {
      expect(typeof MAC.actions[k]).toBe("function");
      expect(MAC.actionMeta[k]).toBeTruthy();
    }
    expect(typeof MAC.description).toBe("string");
    expect(MAC.description.length).toBeGreaterThan(0);
  });

  it("Windows map has OneNote with open/quit/is_running/list_notebooks", () => {
    expect(WIN).toBeTruthy();
    expect(WIN.method).toBe("powershell");
    for (const k of ["open", "quit", "is_running", "list_notebooks"]) {
      expect(typeof WIN.actions[k]).toBe("function");
      expect(WIN.actionMeta[k]).toBeTruthy();
    }
  });

  it("every action key has a matching actionMeta entry (no silent gap)", () => {
    for (const entry of [MAC, WIN]) {
      expect(Object.keys(entry.actions).sort()).toEqual(Object.keys(entry.actionMeta).sort());
    }
  });

  it("open action emits the real app name", () => {
    expect(MAC.actions.open()).toContain("Microsoft OneNote");
    expect(WIN.actions.open()).toContain("onenote");
  });

  it("open_file action is guarded to single-quote the path (no injection)", () => {
    const script = MAC.actions.open_file({ file: "/tmp/a; rm -rf ~.one" });
    expect(script).toContain("quoted form of");
    expect(script).toContain("open -a");
  });
});
