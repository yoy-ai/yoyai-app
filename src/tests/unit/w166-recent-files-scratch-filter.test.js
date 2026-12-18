// W166 (2026-10-21, recovered 2026-11-03) — "recent files" must list DELIVERABLES,
// never the agent's own scratch artifacts.
//
// History: the fix was written on 2026-10-21 and then lost inside a stash pile
// (28 stashes deep, base 93b4cfa86) while two sibling W166 fixes — the
// `_desktopSawStream` responseId gate in relay-pm-fallback.js and
// SCHED-DESKTOP-FIX in relay-scheduled-tasks.js — landed on main. The user
// symptom it prevents: chatroom file cards for dixon_email_search.py /
// dixon_out.txt / dixon2.txt.
import { describe, it, expect } from "vitest";
const { _isScratchArtifact } = require("../../runtime/sdk/context-prompt-family");

describe("W166 recent-files scratch filter", () => {
  it("drops the exact artifacts Boss saw in the chatroom", () => {
    expect(_isScratchArtifact({ name: "dixon_email_search.py", path: "/x/dixon_email_search.py" })).toBe(true);
    expect(_isScratchArtifact({ name: "dixon_out.txt", path: "/x/dixon_out.txt" })).toBe(true);
    // KNOWN LIMIT (deliberate): a bare `dixon2.txt` on the Desktop is kept — `.txt`
    // is a legitimate deliverable format and name-matching numbered duplicates is
    // guesswork. It IS dropped when it lives under a scratch dir (test below).
    expect(_isScratchArtifact({ name: "dixon2.txt", path: "/home/u/scripts/dixon2.txt" })).toBe(true);
  });

  it("keeps a .txt the user actually asked for (only name-flagged scratch output is dropped)", () => {
    expect(_isScratchArtifact({ name: "Meeting notes.txt", path: "/home/u/Desktop/Meeting notes.txt" })).toBe(false);
    expect(_isScratchArtifact({ name: "Address.txt", path: "/home/u/Desktop/Address.txt" })).toBe(false);
  });

  it("drops code/log/temp extensions", () => {
    for (const ext of [
      "py",
      "js",
      "mjs",
      "cjs",
      "ts",
      "sh",
      "bash",
      "zsh",
      "ps1",
      "log",
      "tmp",
      "bak",
      "lock",
      "pyc",
      "map",
      "jsonl",
    ]) {
      expect(_isScratchArtifact({ name: `f.${ext}`, path: `/proj/f.${ext}` })).toBe(true);
    }
  });

  it("drops anything inside a scratch working dir", () => {
    expect(_isScratchArtifact({ name: "notes.txt", path: "/home/u/scripts/notes.txt" })).toBe(true);
    expect(_isScratchArtifact({ name: "x.json", path: "/home/u/workspace/projects/scripts/x.json" })).toBe(true);
  });

  it("drops internals: __pycache__, node_modules, .git", () => {
    expect(_isScratchArtifact({ name: "a.pyc", path: "/p/__pycache__/a.pyc" })).toBe(true);
    expect(_isScratchArtifact({ name: "i.js", path: "/p/node_modules/i.js" })).toBe(true);
    expect(_isScratchArtifact({ name: "c", path: "/p/.git/c" })).toBe(true);
  });

  it("KEEPS real deliverables, including deliverables that live under scripts/", () => {
    expect(_isScratchArtifact({ name: "Quote.pdf", path: "/home/u/Desktop/Quote.pdf" })).toBe(false);
    expect(_isScratchArtifact({ name: "Spec.docx", path: "/home/u/Documents/Spec.docx" })).toBe(false);
    expect(_isScratchArtifact({ name: "Data.xlsx", path: "/home/u/Downloads/Data.xlsx" })).toBe(false);
    // A report produced by a script is still a deliverable — the scripts/ rule
    // must not swallow office documents.
    expect(_isScratchArtifact({ name: "Report.pdf", path: "/home/u/scripts/Report.pdf" })).toBe(false);
    expect(_isScratchArtifact({ name: "Deck.pptx", path: "/home/u/workspace/projects/scripts/Deck.pptx" })).toBe(false);
  });

  it("fails CLOSED on malformed input (never throws, never surfaces junk)", () => {
    expect(_isScratchArtifact(null)).toBe(true);
    expect(_isScratchArtifact({})).toBe(true);
    expect(_isScratchArtifact({ name: "x" })).toBe(true);
  });
});
