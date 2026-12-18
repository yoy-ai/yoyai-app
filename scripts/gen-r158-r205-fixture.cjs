#!/usr/bin/env node
// gen-r158-r205-fixture.cjs — regenerate src/tests/fixtures/r158-r205-lineage-fixture.json
//
// Why: r158 + r205 unit tests used to read git objects at RUNTIME
//   (r158: git show 42b304c97:src/ai/engine.js
//    r205: git cat-file -p fb414906... [blob] with a git-show fallback]).
// On a shallow/partial or pruned clone those objects are absent and the
// tests die with "fatal: invalid object name" — main was only green on
// machines that still hold the objects. This script dumps the needed
// blobs plus per-hunk data ONCE into a JSON fixture with a sha256 per
// blob and per hunk, machine-extracted (never hand-typed). Tests then
// load the fixture instead of git.
//
// Refuses to run unless the git objects are present — run it from a
// clone that still holds the objects (e.g. ~/YOY/source).
"use strict";

const { execSync } = require("child_process");
const { createHash } = require("crypto");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const OUT = path.join(REPO, "src", "tests", "fixtures", "r158-r205-lineage-fixture.json");

const sha256 = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");

// Blob specs — exactly the two objects the tests used to read at runtime.
const BLOB_SPECS = [
  {
    key: "r158-engine-base",
    id: "42b304c97",
    gitRef: "42b304c97:src/ai/engine.js",
    path: "src/ai/engine.js",
    kind: "commit:file",
    note: "r158 pinned split base (AME Cycle 635 lineage)",
  },
  {
    key: "r205-pinned-blob",
    id: "fb414906b660c693b79166f801a4d59bc9c016d1",
    gitRef: "fb414906b660c693b79166f801a4d59bc9c016d1",
    path: "src/runtime/file-agent/index.js",
    kind: "blob",
    note: "r205 pinned pre-split original blob (886L)",
  },
];

// Hunk specs — r158's G1-G3 byte-verbatim pins slice the base blob at
// these line ranges (zero-based, .slice(start,end), join("\n")).
const HUNK_SPECS = [
  { name: "r158-executeTool", blobKey: "r158-engine-base", start: 670, end: 745 },
  { name: "r158-sanitize", blobKey: "r158-engine-base", start: 646, end: 667 },
  { name: "r158-availableTools", blobKey: "r158-engine-base", start: 748, end: 764 },
];

function main() {
  const blobs = [];
  for (const spec of BLOB_SPECS) {
    let raw;
    try {
      raw = execSync("git show " + spec.gitRef, {
        cwd: REPO,
        maxBuffer: 64 * 1024 * 1024,
      }).toString("utf8");
    } catch (e) {
      console.error("REFUSED: git object unavailable in this clone: " + spec.gitRef);
      console.error("Run this script from a clone that still holds the objects (e.g. ~/YOY/source).");
      process.exit(1);
    }
    const text = raw.replace(/\r\n/g, "\n"); // matches the tests' norm()
    blobs.push({
      key: spec.key,
      id: spec.id,
      path: spec.path,
      kind: spec.kind,
      note: spec.note,
      sha256: sha256(text),
      lines: text.split("\n").length,
      text,
    });
  }

  const blobByKey = new Map(blobs.map((b) => [b.key, b]));
  const hunks = HUNK_SPECS.map((h) => {
    const blob = blobByKey.get(h.blobKey);
    const text = blob.text.split("\n").slice(h.start, h.end).join("\n");
    return {
      name: h.name,
      blobKey: h.blobKey,
      start: h.start,
      end: h.end,
      sha256: sha256(text),
      text,
    };
  });

  const fixture = {
    meta: {
      generatedAt: new Date().toISOString(),
      generator: "scripts/gen-r158-r205-fixture.cjs",
      purpose: "r158/r205 lineage pins without runtime git objects (shallow/partial-clone safe)",
      note: "blob text is CRLF-normalised to match the tests' norm() handling; sha256 per blob and per hunk so fixture drift is detectable at load time",
    },
    blobs,
    hunks,
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(fixture, null, 1) + "\n");
  console.log(
    "WROTE " + OUT + " (" + fs.statSync(OUT).size + " bytes, blobs=" + blobs.length + ", hunks=" + hunks.length + ")",
  );
}

main();
