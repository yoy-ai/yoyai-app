/**
 * session-bridge_test.js — W36 acceptance tests for Session Bridge Tier 2.
 *
 * Proves the module that kills the "Telegram → login wall → stop" failure:
 *   • launch args carry the debug flag and NEVER disable the Keychain
 *   • strategy selection is correct across attach / clone / profile / refuse
 *   • profile clone copies session data and skips caches (source untouched)
 *   • non-CDP browsers (Safari/Firefox) fail with an actionable next step
 *   • no-consent refuses loudly with the exact question to ask the user
 *   • CDP readiness times out gracefully instead of hanging
 *   • clone pruning removes stale dirs only
 *
 * Plain CommonJS + own harness (same style as sched-doublefire-regression.test.js).
 * Run: node src/tests/session-bridge_test.js
 */

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const sb = require("../tools/session-bridge");
const { mkTmpDir: mkTmp } = require("./helpers/tmp-dir.js");

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`✅ ${name}`);
      passed++;
    })
    .catch((e) => {
      console.log(`❌ ${name}\n   → ${e.message}`);
      failed++;
      failures.push({ name, message: e.message });
    });
}

function writeFileDeep(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

(async () => {
  // ── 1. buildLaunchArgs ────────────────────────────────────────────────────
  await test("buildLaunchArgs includes debug port + user-data-dir and never disables Keychain", () => {
    const args = sb.buildLaunchArgs({ userDataDir: "/tmp/clone-x", port: 9333 });
    assert.ok(args.includes("--user-data-dir=/tmp/clone-x"), "missing user-data-dir");
    assert.ok(args.includes("--remote-debugging-port=9333"), "missing debug port");
    assert.ok(args.includes("--no-first-run"), "missing --no-first-run");
    assert.ok(
      args.some((a) => a.startsWith("--remote-allow-origins")),
      "missing remote-allow-origins",
    );
    assert.ok(
      !args.some((a) => a.includes("--password-store=basic")),
      "must never pass --password-store=basic (breaks Keychain cookie decryption)",
    );
  });

  await test("buildLaunchArgs honours custom port + extra args", () => {
    const args = sb.buildLaunchArgs({ userDataDir: "/tmp/y", port: 9444, extra: ["--lang=en-AU", ""] });
    assert.ok(args.includes("--remote-debugging-port=9444"));
    assert.ok(args.includes("--lang=en-AU"));
    assert.strictEqual(args.filter((a) => a === "").length, 0, "empty extra args must be dropped");
  });

  // ── 2. decideStrategy table ───────────────────────────────────────────────
  await test("decideStrategy: live CDP always wins (zero-risk attach)", () => {
    const d = sb.decideStrategy({
      cdpLive: true,
      browserRunning: true,
      consent: false,
      allowProfileLaunch: false,
      cloneExists: false,
    });
    assert.strictEqual(d.strategy, "attach");
  });

  await test("decideStrategy: clone when consent given and no clone yet", () => {
    const d = sb.decideStrategy({
      cdpLive: false,
      browserRunning: true,
      consent: true,
      allowProfileLaunch: false,
      cloneExists: false,
    });
    assert.strictEqual(d.strategy, "clone");
  });

  await test("decideStrategy: reuses an existing clone WITHOUT consent", () => {
    const d = sb.decideStrategy({
      cdpLive: false,
      browserRunning: true,
      consent: false,
      allowProfileLaunch: false,
      cloneExists: true,
    });
    assert.strictEqual(d.strategy, "clone");
  });

  await test("decideStrategy: real-profile launch only when browser quit + consent + allowed", () => {
    const ok = sb.decideStrategy({
      cdpLive: false,
      browserRunning: false,
      consent: true,
      allowProfileLaunch: true,
      cloneExists: false,
    });
    assert.strictEqual(ok.strategy, "profile");
    const stillRunning = sb.decideStrategy({
      cdpLive: false,
      browserRunning: true,
      consent: true,
      allowProfileLaunch: true,
      cloneExists: false,
    });
    assert.notStrictEqual(
      stillRunning.strategy,
      "profile",
      "must not launch real profile while browser runs (single-instance lock)",
    );
    const noPerm = sb.decideStrategy({
      cdpLive: false,
      browserRunning: false,
      consent: true,
      allowProfileLaunch: false,
      cloneExists: false,
    });
    assert.strictEqual(noPerm.strategy, "clone", "without allowProfileLaunch it must fall back to clone");
  });

  await test("decideStrategy: refuses (never silent) when nothing is possible", () => {
    const d = sb.decideStrategy({
      cdpLive: false,
      browserRunning: true,
      consent: false,
      allowProfileLaunch: false,
      cloneExists: false,
    });
    assert.strictEqual(d.strategy, "none");
    assert.strictEqual(d.code, "CONSENT_REQUIRED");
    assert.ok(d.reason && d.reason.length > 10, "refusal must explain itself");
  });

  // ── 3. cloneProfile ───────────────────────────────────────────────────────
  await test("cloneProfile copies session files, skips caches, and never mutates the source", () => {
    const src = mkTmp("sb-src-");
    const dst = mkTmp("sb-dst-");
    writeFileDeep(src, "Local State", '{"os_crypt":"v10"}');
    writeFileDeep(src, "Default/Cookies", "COOKIEDB");
    writeFileDeep(src, "Default/Login Data", "LOGINS");
    writeFileDeep(src, "Default/Local Storage/leveldb/000003.log", "TOKENS");
    writeFileDeep(src, "Default/Cache/big.bin", Buffer.alloc(4096, 1).toString());
    writeFileDeep(src, "Default/Code Cache/js/huge", "x");

    const before = JSON.stringify(fs.readdirSync(src).sort());
    const r = sb.cloneProfile(src, dst);

    assert.strictEqual(r.ok, true, `clone failed: ${r.code} ${r.error || ""}`);
    assert.ok(fs.existsSync(path.join(dst, "Local State")), "Local State must be cloned (cookie key metadata)");
    assert.ok(fs.existsSync(path.join(dst, "Default/Cookies")), "Cookies must be cloned");
    assert.ok(fs.existsSync(path.join(dst, "Default/Login Data")), "Login Data must be cloned");
    assert.ok(
      fs.existsSync(path.join(dst, "Default/Local Storage/leveldb/000003.log")),
      "Local Storage tokens must be cloned",
    );
    assert.ok(!fs.existsSync(path.join(dst, "Default/Cache")), "Cache must be skipped");
    assert.ok(!fs.existsSync(path.join(dst, "Default/Code Cache")), "Code Cache must be skipped");
    assert.strictEqual(
      JSON.stringify(fs.readdirSync(src).sort()),
      before,
      "source profile must be byte-identical after clone",
    );
  });

  await test("cloneProfile on a missing profile returns a structured error (never throws)", () => {
    const r = sb.cloneProfile("/definitely/not/a/profile", mkTmp("sb-x-"));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, "NO_PROFILE");
  });

  // ── 4. isBrowserRunning ───────────────────────────────────────────────────
  await test("isBrowserRunning: pgrep exit 1 (no match) is FALSE, not a crash", () => {
    const deps = {
      execSync: () => {
        const e = new Error("exit 1");
        e.status = 1;
        throw e;
      },
      platform: "darwin",
    };
    assert.strictEqual(sb.isBrowserRunning("Google Chrome", deps), false);
  });

  await test("isBrowserRunning: a successful match is TRUE", () => {
    const deps = { execSync: () => "12345\n", platform: "darwin" };
    assert.strictEqual(sb.isBrowserRunning("Google Chrome", deps), true);
  });

  // ── 5. waitForCdp timeout ─────────────────────────────────────────────────
  await test("waitForCdp times out with an actionable nextStep instead of hanging", async () => {
    // Port 1 is never a CDP endpoint.
    const r = await sb.waitForCdp(1, 700, 150);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, "CDP_NOT_READY");
    assert.ok(typeof r.nextStep === "string" && r.nextStep.length > 10, "must return a next step for the user");
  });

  // ── 6. openLoggedInBrowser — refusal + adapter routing ───────────────────
  await test("openLoggedInBrowser: unknown browser lists what IS available", async () => {
    const r = await sb.openLoggedInBrowser({ browser: "netscape-navigator" });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, "UNKNOWN_BROWSER");
    assert.ok(Array.isArray(r.available) && r.available.length > 0, "must list installed browsers");
    assert.ok(r.nextStep, "must tell the user what to do");
  });

  await test("openLoggedInBrowser: non-CDP browser routes to the right adapter", async () => {
    // Inject discovery: this asserts ROUTING, not which browsers this host has.
    const deps = { platform: "darwin", exists: () => true, which: () => "/usr/bin/x" };
    const safari = await sb.openLoggedInBrowser({ browser: "safari", deps });
    assert.strictEqual(safari.ok, false);
    assert.strictEqual(safari.code, "NON_CDP_BROWSER");
    assert.match(safari.nextStep, /AppleScript|Apple Events/i, "Safari must route to the AppleScript adapter");

    const ff = await sb.openLoggedInBrowser({ browser: "firefox", deps });
    assert.strictEqual(ff.ok, false);
    assert.strictEqual(ff.code, "NON_CDP_BROWSER");
    assert.match(ff.nextStep, /BiDi|WebDriver|Remote Agent/i, "Firefox must route to the BiDi adapter");
  });

  await test("openLoggedInBrowser: no consent → structured CONSENT_REQUIRED with the exact question to ask", async () => {
    const home = mkTmp("sb-home-");
    const deps = {
      platform: "darwin",
      exists: () => true,
      which: () => "/usr/bin/x",
      homedir: home,
      execSync: () => {
        const e = new Error("exit 1");
        e.status = 1;
        throw e;
      }, // browser NOT running
      isCdpLive: async () => false, // nothing live on the port
      describeEndpointOwner: () => ({ known: false, yoyOwned: false }),
    };
    const r = await sb.openLoggedInBrowser({
      browser: "chrome",
      consent: false,
      deps,
      cloneRoot: path.join(home, "clones"),
    });
    // Must refuse loudly, never silently do nothing.
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, "CONSENT_REQUIRED");
    assert.match(r.nextStep, /May YOY|consent|approve/i, "must contain the question to ask the user");
    assert.ok(r.plan && r.plan.clone && r.plan.attach, "must explain the available strategies");
  });

  // ── 7. pruneClones ────────────────────────────────────────────────────────
  await test("pruneClones removes stale clones and keeps fresh ones", () => {
    const root = mkTmp("sb-clones-");
    const oldDir = path.join(root, "chrome-profile-old");
    const newDir = path.join(root, "chrome-profile-new");
    fs.mkdirSync(oldDir, { recursive: true });
    fs.mkdirSync(newDir, { recursive: true });
    const tenDaysAgo = (Date.now() - 10 * 86400_000) / 1000;
    fs.utimesSync(oldDir, tenDaysAgo, tenDaysAgo);

    const r = sb.pruneClones(root, 7);
    assert.strictEqual(r.ok, true);
    assert.ok(r.removed.includes("chrome-profile-old"), "stale clone must be removed");
    assert.ok(!fs.existsSync(oldDir), "stale clone dir still on disk");
    assert.ok(fs.existsSync(newDir), "fresh clone must be kept");
  });

  // ── 8. describeAvailability ───────────────────────────────────────────────
  await test("describeAvailability explains all three tiers (Telegram-friendly)", () => {
    const d = sb.describeAvailability();
    assert.strictEqual(d.ok, true);
    assert.ok(Array.isArray(d.installed));
    for (const k of ["attach", "clone", "profile"]) {
      assert.ok(d.tiers[k] && d.tiers[k].length > 10, `tier ${k} must be described`);
    }
  });

  // ── 9. YOY-owned endpoint guard (the false-positive killer) ───────────────
  await test("describeEndpointOwner flags YOY's own headless Chromium as yoyOwned", () => {
    const deps = {
      platform: "darwin",
      execSync: (cmd) => {
        if (cmd.indexOf("lsof") === 0) return "67429\n";
        if (cmd.indexOf("ps -o command") === 0) {
          return "/Users/x/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell --remote-debugging-port=9222 --user-data-dir=/tmp/yoy-chrome-profile --headless\n";
        }
        throw new Error("unexpected cmd: " + cmd);
      },
    };
    const owner = sb.describeEndpointOwner(9222, deps);
    assert.strictEqual(owner.known, true);
    assert.strictEqual(owner.yoyOwned, true, "headless shell must be identified as YOY-owned");
    assert.strictEqual(owner.pid, "67429");
  });

  await test("describeEndpointOwner does NOT flag the user's real Chrome", () => {
    const deps = {
      platform: "darwin",
      execSync: (cmd) => {
        if (cmd.indexOf("lsof") === 0) return "1234\n";
        if (cmd.indexOf("ps -o command") === 0) {
          return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222\n";
        }
        throw new Error("unexpected cmd: " + cmd);
      },
    };
    const owner = sb.describeEndpointOwner(9222, deps);
    assert.strictEqual(owner.known, true);
    assert.strictEqual(owner.yoyOwned, false, "a real user Chrome must never be misclassified");
  });

  await test("openLoggedInBrowser REFUSES to pass off YOY's own endpoint as the user's session", async () => {
    const home = mkTmp("sb-home2-");
    const deps = {
      platform: "darwin",
      exists: () => true,
      which: () => "/usr/bin/x",
      homedir: home,
      execSync: () => {
        const e = new Error("exit 1");
        e.status = 1;
        throw e;
      },
      isCdpLive: async () => true, // 9222 answers…
      describeEndpointOwner: () => ({ known: true, pid: "67429", yoyOwned: true }), // …but it is OURS
    };
    const r = await sb.openLoggedInBrowser({
      browser: "chrome",
      consent: false,
      deps,
      cloneRoot: path.join(home, "clones"),
    });
    assert.notStrictEqual(r.strategy, "attach", "must NOT claim the user's session via YOY's own headless browser");
    assert.strictEqual(r.skippedOwnEndpoint, true, "must report that it skipped its own endpoint");
    assert.strictEqual(r.ok, false);
  });

  // ── summary ───────────────────────────────────────────────────────────────
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log("FAILURES:");
    for (const f of failures) console.log(` • ${f.name}: ${f.message}`);
    // Set the exit code instead of a force-exit: force-exiting truncates the
    // FAILURES list above while stdout is still buffered on a pipe (losing the
    // only diagnostic CI keeps), and hard-kills the loop instead of letting
    // open handles settle. Node then exits naturally with code 1.
    process.exitCode = 1;
  }
})();
