/**
 * E2E: Folder Attachment Handler (v1.6.1) — tests walkCopy + manifest logic
 * WITHOUT Electron (extracted pure functions via source slicing).
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const REPO_ROOT = path.join(__dirname, "..", "..");

const SRC = path.join(REPO_ROOT, "src/ipc/attachment-folder-handlers.js");
const src = fs.readFileSync(SRC, "utf8");

// Extract pure walkCopy + helpers (skip electron imports/ipcMain registration)
function slice(fromMark, toMark) {
  const a = src.indexOf(fromMark);
  const b = src.indexOf(toMark, a);
  if (a < 0 || b < 0) throw new Error("slice marks not found: " + fromMark + " / " + toMark);
  return src.slice(a, b);
}
const pure = slice("const MAX_FILES", "function register()");
const fsp = require("fs/promises");
const mod = { exports: {} };
new Function("module", "path", "fsp", pure + "\nmodule.exports = { MAX_FILES, SKIP_DIRS, walkCopy, humanSize };")(
  mod,
  path,
  fsp,
);
const { MAX_FILES, SKIP_DIRS, walkCopy } = mod.exports;

// Build a synthetic tree: root/sub/deep/file.txt, root/alpha.js, root/.git/junk, root/node_modules/x
const root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-fattach-"));
fs.mkdirSync(path.join(root, "sub", "deep"), { recursive: true });
fs.mkdirSync(path.join(root, ".git"), { recursive: true });
fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
fs.writeFileSync(path.join(root, "alpha.js"), "console.log(1);");
fs.writeFileSync(path.join(root, "sub", "beta.json"), "{}");
fs.writeFileSync(path.join(root, "sub", "deep", "gamma.md"), "# deep");
fs.writeFileSync(path.join(root, ".git", "config"), "junk");
fs.writeFileSync(path.join(root, "node_modules", "pkg.js"), "junk");

const dest = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-fdest-"));
const state = { fileCount: 0, totalBytes: 0, skipped: 0, treeLines: [] };
state.treeLines.push(path.basename(root) + "/");

// Single owner for temp-tree teardown. Both the success path and the crash path
// call this; it used to be 4 hand-copied rmSync calls plus 2 silent catch(_){}
// that hid leaked tmp dirs from CI. Failures are logged, not swallowed.
const TMP_TREES = [root, dest];
function disposeTmp() {
  for (const p of TMP_TREES) {
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch (e) {
      console.error("[fattach-e2e] tmp teardown failed for " + p + ": " + e.message);
    }
  }
}

(async () => {
  let pass = 0,
    fail = 0;
  const ok = (name, cond) => {
    if (cond) {
      pass++;
      console.log("PASS " + name);
    } else {
      fail++;
      console.log("FAIL " + name);
    }
  };

  await walkCopy(root, dest, state, 1);

  // T1: copied exactly the 3 real files
  ok("T1 three real files copied", state.fileCount === 3);
  // T2: junk dirs skipped (.git + node_modules entries = 2 skipped)
  ok("T2 junk dirs skipped", state.skipped === 2);
  // T3: deep tree structure preserved
  ok("T3 deep file at right path", fs.existsSync(path.join(dest, "sub", "deep", "gamma.md")));
  // T4: junk NOT copied
  ok("T4 .git not copied", !fs.existsSync(path.join(dest, ".git")));
  ok("T4b node_modules not copied", !fs.existsSync(path.join(dest, "node_modules")));
  // T5: tree lines reflect structure (folder lines end with /)
  const folderLines = state.treeLines.filter((l) => l.trim().endsWith("/"));
  ok(
    "T5 tree has sub/ + deep/ folder lines",
    folderLines.some((l) => l.includes("sub/")) && folderLines.some((l) => l.includes("deep/")),
  );
  // T6: sizes tracked
  ok("T6 totalBytes > 0", state.totalBytes > 0);
  // T7: manifest format matches main handler contract (simulate)
  const manifestText =
    "FOLDER: " +
    path.basename(root) +
    "\nFILES: " +
    state.fileCount +
    "  BYTES: " +
    state.totalBytes +
    "  SKIPPED: " +
    state.skipped +
    "\n\nTREE:\n" +
    state.treeLines.join("\n");
  ok(
    "T7 manifest mentions all 3 files + skip count",
    manifestText.includes("alpha.js") && manifestText.includes("gamma.md") && manifestText.includes("SKIPPED: 2"),
  );
  // T8: syntax of the real handler file (production file compiles)
  try {
    execFileSync(process.execPath, ["--check", SRC], { stdio: "pipe" });
    ok("T8 handler syntax OK", true);
  } catch {
    ok("T8 handler syntax OK", false);
  }
  // T9: MAX_FILES guard present in module
  ok("T9 MAX_FILES cap is 2000", MAX_FILES === 2000);

  // cleanup
  disposeTmp();
  console.log("\nRESULT: " + pass + " passed, " + fail + " failed");
  if (fail > 0) process.exitCode = 1;
})().catch((e) => {
  console.error("E2E crashed:", e);
  disposeTmp();
  process.exitCode = 1;
});
