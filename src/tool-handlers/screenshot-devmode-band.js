/**
 * Screenshot Dev-Mode Band Mixin — [AME C522]
 * Verbatim lift of the DEV MODE TOOLS band out of the screenshot dev
 * mixin facade (one directory-mate; described in words, no literal path):
 * _buildAndDeploy (build_and_deploy pipeline, HQ devMode only; standard
 * product returns a locked error immediately). ctx — this.*: devMode gate.
 * No closure capture of caller locals; body self-requires execSync/fs/path;
 * _p assignments only. Applied via applyScreenshotDevMixin (single public door).
 */
function applyScreenshotDevModeBandMixin(ToolExecutor) {
  const _p = ToolExecutor.prototype;

// ============================================
// DEV MODE TOOLS — HQ builds only (devMode: true)
// Standard product: these methods return a locked error immediately.
// ============================================

// build_and_deploy — run tests + package + deploy YOY standard app (HQ devMode only)
// Full pipeline: npm test → electron-builder --{platform} --dir → deploy
_p.buildAndDeploy = _p._buildAndDeploy = async function _buildAndDeploy(args = {}) {
  if (!this.devMode)
    return {
      success: false,
      error: "build_and_deploy requires devMode (HQ only).",
    };
  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";
  const defaultTarget = isWin
    ? "C:\\Program Files\\YOY AI"
    : "/Applications/yoyai.app";
  const { skipTests = false, target = defaultTarget } = args;
  const { execSync } = require("child_process");
  const fs = require("fs");
  const path = require("path");
  const srcDir = path.resolve(__dirname, "..", "..");
  const results = { tests: null, build: null, deploy: null };

  // [DEEP-239] `target` is interpolated straight into a shell command below
  // (xcopy on Windows, rm/cp on macOS). A value carrying a quote or a cmd
  // metacharacter escapes the quoted argument and runs arbitrary commands.
  // devMode is HQ-only, but the arg comes from the model, so validate it.
  if (typeof target !== "string" || target.trim() === "") {
    return {
      success: false,
      error: "target must be a non-empty string.",
      results,
    };
  }
  if (/["`  const results = { tests: null, build: null, deploy: null };|;<>^\r\n]/.test(target)) {
    return {
      success: false,
      error:
        "target contains characters that are not allowed in a deployment path.",
      results,
    };
  }

  // Step 1: npm test
  if (!skipTests) {
    try {
      // [FIX DEEP-239] "|| true" is POSIX-only. execSync runs through cmd.exe on
      // Windows, where "true" is not a command, so a failing test suite produced
      // "npm test error" instead of the parsed [X] N failed that the branch below
      // expects. Capture stdout from the thrown error instead - same intent,
      // works on every platform.
      let testOut = "";
      try {
        testOut = execSync("npm test -- --reporter=verbose 2>&1", {
          cwd: srcDir,
          encoding: "utf8",
          timeout: 120000,
        });
      } catch (_testErr) {
        console.warn("[screenshot-devtools] tests exited non-zero (expected when failing):", _testErr && _testErr.message);
        // Non-zero exit = failing tests; keep the output so the counts parse.
        testOut = String((_testErr && (_testErr.stdout || _testErr.stderr)) || _testErr.message || "");
      }
      const passed = testOut.match(/(\d+) passed/)?.[1] || "?";
      const failed = testOut.match(/(\d+) failed/)?.[1] || "0";
      results.tests =
        failed !== "0" ? `❌ ${failed} failed` : `✅ ${passed} passed`;
      if (failed !== "0")
        return {
          success: false,
          error: `Tests failed — fix before deploying.\n${testOut.slice(-800)}`,
          results,
        };
    } catch (e) {
      return {
        success: false,
        error: "npm test error: " + e.message,
        results,
      };
    }
  } else {
    results.tests = "⏭ skipped";
  }

  // Step 2: electron-builder --{platform} --dir
  try {
    const buildCmd = isWin
      ? "npx electron-builder --win --dir 2>&1"
      : "npx electron-builder --mac --dir 2>&1";
    execSync(buildCmd, {
      cwd: srcDir,
      encoding: "utf8",
      timeout: 300000,
    });
    results.build = "✅ built";
  } catch (e) {
    return {
      success: false,
      error: "electron-builder failed: " + e.message.slice(0, 400),
      results,
    };
  }

  // Step 3: deploy
  try {
    if (isWin) {
      const builtApp = path.join(srcDir, "dist", "win-unpacked");
      if (!fs.existsSync(builtApp))
        return {
          success: false,
          error: `Built app not found at: ${builtApp}`,
          results,
        };
      execSync(`xcopy "${builtApp}" "${target}" /E /I /Y /Q`, {
        encoding: "utf8",
        timeout: 60000,
      });
    } else {
      const builtApp = path.join(srcDir, "dist", "mac-arm64", "YOY AI.app");
      if (!fs.existsSync(builtApp))
        return {
          success: false,
          error: `Built app not found at: ${builtApp}`,
          results,
        };
      execSync(`rm -rf "${target}" && cp -R "${builtApp}" "${target}"`, {
        encoding: "utf8",
        timeout: 60000,
      });
    }
    results.deploy = `✅ deployed → ${target}`;
  } catch (e) {
    return { success: false, error: "Deploy failed: " + e.message, results };
  }

  return {
    success: true,
    message: `🚀 Build + deploy complete.\nTests: ${results.tests}\nBuild: ${results.build}\nDeploy: ${results.deploy}`,
    results,
  };
}

}

module.exports = { applyScreenshotDevModeBandMixin };
