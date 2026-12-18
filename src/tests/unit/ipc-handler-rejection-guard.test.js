/**
 * IPC handler rejection guard — ratchet against a class of launch blocker.
 *
 * WHY THIS EXISTS
 * ---------------
 * Sibling of ipc-channel-parity.test.js. That guard proves every channel the UI
 * can `invoke()` has an `ipcMain.handle()` behind it. It does NOT prove the
 * handler can safely FAIL.
 *
 * Electron semantics: if a handler throws/rejects, the renderer's
 * `ipcRenderer.invoke()` promise REJECTS. A renderer call site with no
 * try/catch then produces an uncaught promise rejection: no toast, no error
 * row, no recovery — the UI just stops doing what it was asked. Same silent
 * failure mode as the ghost-tool bug, but on the IPC reply path.
 *
 * WHAT THIS LOCKS
 * ---------------
 * A handler whose callback body has NO try/catch AND performs `await` can turn
 * any downstream throw into a renderer rejection. We pin the audited surface as
 * a baseline: a NEW such handler fails this test, forcing the author to either
 * add try/catch or consciously extend the allowlist with a reason.
 *
 * Audited 2026-10-18: every renderer-reachable caller of these channels sits
 * inside try/catch (verified by hand — advanced-tab.js try@493, api-keys.js
 * try@1193 which also re-enables its button in catch). So the baseline is
 * "known-acceptable surface", NOT "known-broken".
 *
 * FLOOR ASSERTION
 * ---------------
 * If the scanner degrades (regex rots, refactor moves files) it would find ~0
 * handlers and vacuously pass — the exact failure that made Sync & Drift Check
 * green-but-useless in 6a110d59. So a hard floor is asserted on both the parsed
 * handler count and the guarded count.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../..");

/** Channels with an unguarded (no try/catch) async handler — audited, callers guarded. */
const BASELINE_UNGUARDED_ASYNC = new Set([
  "ai:learn-voice",
  "api-health:check-all",
  "cliany.scan",
  "consolidation-daily",
  "consolidation-weekly",
  "integration-connect",
  "integration-test",
  "kb-browse-folder",
  "load-memory",
  "oauth.connect",
  "oauth.connect-microsoft",
  "oauth.refresh",
  "ollama.isRunning",
  "ollama.listModels",
  "ollama.loadedModels",
  "open-file-dialog",
  "open-log-file",
  "sc.healthCheck",
  "sc.runPowerShell",
  "sc.scan",
  "search-memory",
  "select-directory",
  "select-directory-2",
]);

const IPC_HANDLE_RE = /ipcMain\.handle\s*\(\s*(['"`])([^'"`]+)\1\s*,\s*/g;

function listJsFiles(dirPath, out = []) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const p = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (/node_modules|\.git|tests/.test(p)) continue;
      listJsFiles(p, out);
    } else if (entry.name.endsWith(".js")) {
      out.push(p);
    }
  }
  return out;
}

/** Index of the bracket closing the one opened at `start`, skipping strings/comments. */
function findMatchingBrace(s, start) {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      if (depth === 0) return i;
    } else if (c === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") i++;
    } else if (c === "/" && s[i + 1] === "*") {
      i = s.indexOf("*/", i) + 1;
    } else if (c === '"' || c === "'" || c === "`") {
      const q = c;
      i++;
      while (i < s.length && s[i] !== q) {
        if (s[i] === "\\") i++;
        i++;
      }
    }
  }
  return -1;
}

function scan() {
  const handlers = [];
  for (const file of listJsFiles(SRC)) {
    const source = fs.readFileSync(file, "utf8");
    IPC_HANDLE_RE.lastIndex = 0;
    let m;
    while ((m = IPC_HANDLE_RE.exec(source)) !== null) {
      const channel = m[2];
      const afterArgs = m.index + m[0].length;
      const bodyStart = source.indexOf("{", afterArgs);
      // Guard against runaway matching when the callback is not inline.
      if (bodyStart < 0 || bodyStart - afterArgs > 400) continue;
      const bodyEnd = findMatchingBrace(source, bodyStart);
      if (bodyEnd < 0) continue;
      const body = source.slice(bodyStart, bodyEnd + 1);
      // [T2-BE 2026-11-16] A handler wrapped in the repo's own guard helper is guarded even when its
      // body has no try/catch of its own — the wrapper owns the try/catch and returns
      // {success:false,error}. plugin-handlers.js wraps all four of its channels that way
      // (`_guard("channel", async (...) => ...)`), and this scanner was calling them unguarded purely
      // because the `try` lived one level out. Recognise the wrapper by name.
      const beforeCallback = source.slice(afterArgs, bodyStart);
      const wrappedByGuard = /(^|[^\w.])_guard\s*\(\s*["'`]/.test(beforeCallback);
      handlers.push({
        channel,
        file: path.relative(SRC, file),
        line: source.slice(0, m.index).split("\n").length,
        guarded: wrappedByGuard || /try\s*\{/.test(body),
        hasAwait: /\bawait\b/.test(body),
      });
    }
  }
  return handlers;
}

describe("IPC handler rejection guard", () => {
  const handlers = scan();
  const unguardedAsync = handlers.filter((h) => !h.guarded && h.hasAwait);

  it("scanner is actually finding handlers (anti-vacuous-pass floor)", () => {
    // Floor set well under observed (509) so normal refactors don't trip it,
    // but a collapse to near-zero fails loudly instead of passing green.
    expect(handlers.length).toBeGreaterThan(400);
    expect(handlers.filter((h) => h.guarded).length).toBeGreaterThan(150);
  });

  it("no NEW unguarded async ipcMain.handle channel was introduced", () => {
    const newcomers = unguardedAsync
      .filter((h) => !BASELINE_UNGUARDED_ASYNC.has(h.channel))
      .map((h) => `${h.channel} (${h.file}:${h.line})`);

    expect(
      newcomers,
      `New unguarded async ipcMain.handle channel(s) — a throw here becomes an uncaught renderer rejection with no user feedback. Wrap the body in try/catch returning a structured error, or add to BASELINE_UNGUARDED_ASYNC with a justification: ${newcomers.join(", ")}`,
    ).toEqual([]);
  });

  it("the _guard wrapper really does own a try/catch (the carve-out cannot be faked)", () => {
    // [T2-BE] The scanner now accepts `_guard("channel", …)` as guarded. That carve-out is only
    // honest while _guard itself catches. Pin the wrapper's contract, so someone cannot satisfy the
    // ratchet by inventing a guard that swallows nothing.
    const pluginSrc = fs.readFileSync(path.join(SRC, "ipc", "plugin-handlers.js"), "utf8");
    const i = pluginSrc.indexOf("const _guard");
    expect(i).toBeGreaterThan(-1);
    const wrapper = pluginSrc.slice(i, pluginSrc.indexOf("\n    };", i) + 6);
    expect(wrapper).toMatch(/try\s*\{/);
    expect(wrapper).toMatch(/catch\s*\(/);
    expect(wrapper).toMatch(/success:\s*false/);
  });

  it("baseline entries still exist (stops stale allowlist rot)", () => {
    const live = new Set(handlers.map((h) => h.channel));
    const stale = [...BASELINE_UNGUARDED_ASYNC].filter((c) => !live.has(c));
    // Not a hard failure: a channel may be legitimately removed. Surfaced so the
    // allowlist gets pruned rather than silently rotting.
    if (stale.length > 0) {
      console.info(`[ipc-handler-rejection-guard] stale baseline entries: ${stale.join(", ")}`);
    }
    expect(stale.length).toBeLessThan(BASELINE_UNGUARDED_ASYNC.size);
  });
});
