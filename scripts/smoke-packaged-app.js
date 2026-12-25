#!/usr/bin/env node
/**
 * smoke-packaged-app.js — launch the packaged app and prove it actually runs.
 *
 * WHY THIS EXISTS (2026-12-02): the 1.7.0 DMG built cleanly, signed with the Developer ID, passed
 * `hdiutil verify`, reported CFBundleShortVersionString 1.7.0 … and died on launch with
 *
 *     FATAL:electron_main_delegate_mac.mm(65) Unable to find helper app   (SIGTRAP)
 *
 * because the brand patch had forced `CFBundleName = "YOY AI"` while every helper bundle was named
 * "YOY AI AGENT Helper.app". A build that exits 0 and a bundle that verifies say NOTHING about
 * whether the product starts. This script is the missing check: it boots the packaged bundle with a
 * throw-away user-data dir and a debug port, waits for a renderer, and reads what is on screen.
 *
 * Usage:  node scripts/smoke-packaged-app.js [--dir dist] [--timeout 90]
 * Exit 0 only if a renderer came up AND produced real text.
 */
"use strict";

const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const argv = process.argv.slice(2);
const getArg = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const DIST = path.resolve(ROOT, getArg("--dir", "dist"));
const TIMEOUT_S = parseInt(getArg("--timeout", "90"), 10);

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function findAppBundle() {
  if (!fs.existsSync(DIST)) return null;
  for (const sub of fs.readdirSync(DIST)) {
    const dir = path.join(DIST, sub);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith(".app")) return path.join(dir, entry);
    }
  }
  return null;
}

function httpGetJson(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let d = "";
      res.on("data", (c) => (d += c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(d));
        } catch {
          resolve(null);
        }
      });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

function cdpEval(wsUrl, expression, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      resolve(null);
    }, timeoutMs);
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      );
    ws.onmessage = (m) => {
      clearTimeout(timer);
      try {
        const o = JSON.parse(m.data);
        const r = o.result && o.result.result;
        resolve(r && r.value !== undefined ? r.value : null);
      } catch {
        resolve(null);
      }
      try {
        ws.close();
      } catch {}
    };
    ws.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const app = findAppBundle();
  if (!app) {
    console.error(`SMOKE FAIL: no .app bundle found under ${DIST} — nothing to launch`);
    return 1;
  }
  const infoPlist = path.join(app, "Contents", "Info.plist");
  const exeName = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleExecutable", infoPlist], {
    encoding: "utf8",
  }).trim();
  const bundleName = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleName", infoPlist], {
    encoding: "utf8",
  }).trim();

  // Electron resolves helpers as `<CFBundleName> Helper.app`; if the name and the on-disk helper
  // disagree the app cannot start at all. Fail here with the reason instead of a mystery SIGTRAP.
  const helpers = fs
    .readdirSync(path.join(app, "Contents", "Frameworks"))
    .filter((f) => f.endsWith("Helper.app") || f.startsWith("YOY"));
  const expectedHelper = `${bundleName} Helper.app`;
  if (helpers.length && !helpers.includes(expectedHelper)) {
    console.error(
      `SMOKE FAIL: CFBundleName is "${bundleName}" so Electron will look for "${expectedHelper}", ` +
        `but Frameworks holds: ${helpers.join(", ")}`,
    );
    return 1;
  }

  const udArg = getArg("--userdata", process.env.YOY_SMOKE_USERDATA || "");
  const ud = udArg ? (fs.mkdirSync(path.resolve(udArg), { recursive: true }), path.resolve(udArg))
    : fs.mkdtempSync(path.join(os.tmpdir(), "yoy-smoke-"));
  const cleanupUd = !udArg; // a caller-supplied data dir is reused on purpose (second-boot checks)
  const logPath = path.join(ud, "launch.log");
  const logFd = fs.openSync(logPath, "w");
  const port = await freePort();
  console.log(`SMOKE: launching ${path.basename(app)} (port ${port}, userData ${ud})`);

  // WHY (2026-12-25): a packaged build must boot exactly like a USER's install. On a dev/HQ
  // machine the parent shell carries YOY_BUILD_CONFIG / YOY_DATA_ROOT, which point the packaged
  // app at a LIVE HQ instance's data root — its instance lock is held, so the app exits at once
  // and this gate reports a phantom "no renderer" failure on a perfectly good build. Strip the HQ
  // env for the child only (the harness itself keeps it).
  const childEnv = { ...process.env };
  for (const k of Object.keys(childEnv)) {
    if (k === "YOY_BUILD_CONFIG" || k === "YOY_DATA_ROOT") delete childEnv[k];
  }
  const child = spawn(path.join(app, "Contents", "MacOS", exeName), [
    `--user-data-dir=${ud}`,
    `--remote-debugging-port=${port}`,
  ], { stdio: ["ignore", logFd, logFd], detached: true, env: childEnv });

  let exitCode = null;
  child.on("exit", (code, signal) => (exitCode = code === null ? signal : code));

  let page = null;
  const deadline = Date.now() + TIMEOUT_S * 1000;
  while (Date.now() < deadline) {
    await sleep(1500);
    if (exitCode !== null) break;
    const tabs = await httpGetJson(`http://127.0.0.1:${port}/json/list`);
    if (Array.isArray(tabs)) {
      page = tabs.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) break;
    }
  }

  let verdict = 0;
  const logText = () => {
    try {
      return fs.readFileSync(logPath, "utf8");
    } catch {
      return "";
    }
  };

  if (!page) {
    const log = logText();
    const fatal = (log.match(/FATAL:[^\n]*/) || [])[0];
    console.error(
      `SMOKE FAIL: no renderer within ${TIMEOUT_S}s` +
        (exitCode !== null ? ` (process exited: ${exitCode})` : "") +
        (fatal ? `\n  ${fatal}` : "") +
        (log ? `\n  log tail:\n${log.split("\n").slice(-8).join("\n")}` : ""),
    );
    verdict = 1;
  } else {
    // A renderer that exists but has not painted yet is normal on a cold first run (the app does
    // first-run setup before the window fills). Asserting "renders" means rendering EVENTUALLY, so
    // poll for real text instead of sampling once — a single sample turns a slow start into a false
    // release blocker, which is how a gate gets switched off.
    let text = null;
    const textDeadline = Date.now() + 25000;
    while (Date.now() < textDeadline) {
      text = await cdpEval(
        page.webSocketDebuggerUrl,
        "document.body ? document.body.innerText.replace(/\\s+/g,' ').trim().slice(0,200) : ''",
      );
      if (text && String(text).length >= 10) break;
      await sleep(1500);
    }
    if (!text || String(text).length < 10) {
      const log = logText();
      console.error(
        `SMOKE FAIL: renderer up but the page stayed blank for 25s (text: ${JSON.stringify(text)})` +
          (log ? `\n  log tail:\n${log.split("\n").slice(-8).join("\n")}` : ""),
      );
      verdict = 1;
    } else {
      console.log(`SMOKE OK: "${String(text).slice(0, 120)}…"`);
      const log = logText();
      if (/FATAL:/.test(log)) {
        console.error(`SMOKE FAIL: renderer came up but the log carries a FATAL:\n  ${(log.match(/FATAL:[^\n]*/) || [])[0]}`);
        verdict = 1;
      }
    }
  }

  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
  fs.closeSync(logFd);
  if (cleanupUd) {
    try {
      fs.rmSync(ud, { recursive: true, force: true });
    } catch {}
  }
  return verdict;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error("SMOKE FAIL (script error):", e && e.message);
    process.exit(1);
  });
