// Red-first test for change ① — the hygiene gate must run BEFORE the lesson
// file lands in the pack, not after. Written BEFORE the fix so the failure is
// observed, not assumed.
//
// Dirty sample rule: the scrubber runs FIRST and rewrites the known residue
// patterns (agent names, IPs, tokens) to placeholders. A violation that the
// scrubber already handles can never reach the gate, so the dirty sample here
// uses a residue class the scrubber does NOT rewrite.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const REPO = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(REPO, "tools/release/dna-distill.js");

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dna-distill-gate-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Each case runs the REAL script against a throwaway copy of the pack, so the
// ordering under test is the production one, not a mock's.
function runDistill(packRoot, srcPath, extraArgs = []) {
  return spawnSync(
    process.execPath,
    [SCRIPT, "--src", srcPath, "--cat", "Browser Automation", "--pack-root", packRoot, ...extraArgs],
    { encoding: "utf8", cwd: REPO },
  );
}

function makePack() {
  const packRoot = path.join(tmp, "pack");
  const srcLessons = path.join(REPO, "resources/yoy-dna/lessons");
  fs.mkdirSync(path.join(packRoot, "lessons"), { recursive: true });
  // One clean anchor lesson so the pack is never empty for the manifest build.
  const anchor = fs.readdirSync(srcLessons).find((f) => f.startsWith("2026-11-02-prod-atomic"));
  if (anchor) fs.copyFileSync(path.join(srcLessons, anchor), path.join(packRoot, "lessons", anchor));
  return packRoot;
}

function writeSrc(body, name = "incoming.md") {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, body, "utf8");
  return p;
}

function lessonsIn(packRoot, prefix) {
  return fs.readdirSync(path.join(packRoot, "lessons")).filter((f) => f.endsWith(".md") && f.startsWith(prefix));
}

const CLEAN_BODY = [
  "# [Browser Automation] DNA Lesson",
  "",
  "## Task",
  "A login wall kept blocking the click step.",
  "",
  "## Solution",
  "- Read the DOM text before any click.",
  "- Assert the account marker before submitting.",
].join("\n");

// Cantonese dialogue is a gate rule the scrubber does not rewrite, so it
// survives the scrubber and is what the gate must catch.
const DIRTY_BODY = CLEAN_BODY.replace("- Assert the account marker before submitting.", "- 唔係咁嘅，佢哋睇咗先");

describe("dna-distill: the hygiene gate runs BEFORE a lesson lands in the pack", () => {
  it("a dirty lesson is rejected and NO file is written into the pack", () => {
    const packRoot = makePack();
    const r = runDistill(packRoot, writeSrc(DIRTY_BODY));
    expect(lessonsIn(packRoot, "incoming"), "dirty lesson must not be on disk").toEqual([]);
    expect(r.status).not.toBe(0);
    expect(r.stderr + r.stdout).toMatch(/HYGIENE GATE: FAIL/);
  });

  it("a clean lesson is written and the manifest is rebuilt", () => {
    const packRoot = makePack();
    const r = runDistill(packRoot, writeSrc(CLEAN_BODY));
    expect(lessonsIn(packRoot, "incoming").length).toBe(1);
    expect(fs.existsSync(path.join(packRoot, "manifest.json"))).toBe(true);
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(packRoot, "manifest.json"), "utf8")).toContain("incoming.md");
  });

  it("an existing dirty lesson in the pack still blocks the manifest (gate covers the whole pack)", () => {
    const packRoot = makePack();
    fs.writeFileSync(path.join(packRoot, "lessons", "preexisting-dirty.md"), DIRTY_BODY, "utf8");
    const r = runDistill(packRoot, writeSrc(CLEAN_BODY));
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(path.join(packRoot, "manifest.json"))).toBe(false);
  });

  it("--allow-residue still bypasses the gate for a deliberate audit run", () => {
    const packRoot = makePack();
    const r = runDistill(packRoot, writeSrc(CLEAN_BODY), ["--allow-residue"]);
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(packRoot, "manifest.json"))).toBe(true);
  });
});
