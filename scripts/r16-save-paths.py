#!/usr/bin/env python3
# R16-F001: unify generated-output save paths to Boss-approved workspace zones (permanent)
import sys

PATH = "/Users/andyliteco.com.au/YOY/source/src/tool-handlers/creative-tools.js"
src = open(PATH, encoding="utf-8").read()
applied = []

def rep(old, new, label):
    global src
    n = src.count(old)
    if n == 0:
        if new in src:
            print("SKIP-already:", label)
            return
        print("FAIL-anchor-not-found:", label)
        sys.exit(1)
    if n > 1:
        print("FAIL-anchor-ambiguous-%d:" % n, label)
        sys.exit(1)
    src = src.replace(old, new)
    applied.append(label)

# P2: _downloadsDir body — Desktop -> permanent outputDated
rep(
    '''  // DEPRECATED — use _outputDir(subdir) instead.
  // Falls back to DATA_DIR/media/ (sovereign) rather than ~/Downloads.
  const p = require("path"); const os = require("os"); return p.join(os.homedir(), "Desktop");''',
    '''  // DEPRECATED — use _outputDir(subdir) instead.
  // R16-F001: charts/documents now save to permanent workspace/output/YYYY-MM
  // (Boss-approved direction-separated layout) instead of ~/Desktop (never indexed, scatters).
  try {
    const { getPath } = require("../runtime/paths");
    return getPath("outputDated", this.dataDir || "");
  } catch (_) {
    const p = require("path"); const os = require("os"); return p.join(os.homedir(), "Desktop");
  }''',
    "P2-downloadsDir-outputDated",
)

# P3: _outputDir default "media" -> "generated"
rep(
    'ToolExecutor.prototype._outputDir = function(subdir = "media") {',
    'ToolExecutor.prototype._outputDir = function(subdir = "generated") {',
    "P3-outputDir-default-generated",
)

# P4/P5: video & audio callers -> permanent PATHS keys
nv = src.count('this._outputDir("videos")')
if nv:
    src = src.replace('this._outputDir("videos")', 'this._outputDir("generatedVideo")')
    applied.append("P4-video-x%d" % nv)
rep(
    'const audioDir = this._outputDir("audio");',
    'const audioDir = this._outputDir("generatedAudio");',
    "P5-audio-generatedAudio",
)

open(PATH, "w", encoding="utf-8").write(src)
print("APPLIED:", len(applied))
for x in applied:
    print(" -", x)
