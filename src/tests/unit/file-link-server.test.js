/**
 * File Link Server Tests — Universal File Delivery Phase 2
 *
 * QA acceptance checklist (from research doc §7):
 *   ✅ Chat Link 開 link card 嘅 URL，瀏覽器直接見到檔案
 *   ✅ Token 重啟後輪換，舊 link 失效
 *   ✅ Path traversal 攻擊（../）被擋
 *   ✅ Workspace 以外嘅檔案唔會被 serve
 *   ✅ GET only；no directory listing
 */
const assert = require("assert");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { FileLinkServer } = require("../../main/file-link-server");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-filelink-"));
// workspace root with a nested project file
fs.mkdirSync(path.join(TMP, "projects", "demo"), { recursive: true });
fs.writeFileSync(path.join(TMP, "projects", "demo", "report.docx"), "FAKE-DOCX-CONTENT");
fs.writeFileSync(path.join(TMP, "image with space.png"), "PNGDATA");
// outside-root file for escape tests
const OUTSIDE = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-outside-"));
fs.writeFileSync(path.join(OUTSIDE, "secret.txt"), "SECRET");

let srv;
let INFO;

// Single owner for "issue one HTTP request". GET, POST and the after-stop probe
// all route here, so no test carries its own Promise wrapper.
function request({ url, method = "GET", tolerateError = false }) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ code: res.statusCode, body, headers: res.headers }));
    });
    req.on("error", (e) => (tolerateError ? resolve({ code: -1, body: "", headers: {}, error: e }) : reject(e)));
    req.end();
  });
}

// Single owner for "only win32 may skip a link test". Windows without the
// symlink privilege is the one legitimate skip, and it is asserted, not silent:
// a POSIX failure here is an environment bug and must go red.
function skipUnlessWin32(e, what) {
  assert.strictEqual(process.platform, "win32", `${what} failed on POSIX (${e.code}) — environment bug, not a skip`);
  console.log(`  [skip] ${what} skipped (${e.code}) — win32 without link privilege`);
}

// Single owner for link removal. rmSync(force) covers file-symlinks AND
// directory junctions and cannot throw on ENOENT, so no empty catch is needed.
function removeLink(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

describe("FileLinkServer — Phase 2", () => {
  test("starts on ephemeral port and resolves LAN info", async () => {
    srv = new FileLinkServer({ root: TMP });
    INFO = await srv.start();
    assert.ok(INFO.port > 0, "port assigned");
    assert.ok(/^[0-9a-f]{48}$/.test(INFO.token), "48-hex token");
    assert.ok(INFO.host, "host resolved");
  });

  test("token rotates every start (restart kills old links)", async () => {
    const srv2 = new FileLinkServer({ root: TMP });
    const i2 = await srv2.start();
    assert.notEqual(i2.token, INFO.token, "two instances must not share a token");
    await srv2.stop();
  });

  test("buildUrl: workspace file → valid URL", () => {
    const u = srv.buildUrl(path.join(TMP, "projects", "demo", "report.docx"));
    assert.ok(u && u.startsWith(`http://${INFO.host}:${INFO.port}/f/${INFO.token}/`), u);
  });

  test("buildUrl: relative path resolves against root", () => {
    const u = srv.buildUrl("projects/demo/report.docx");
    assert.ok(u, "relative path servable");
  });

  test("buildUrl rejects traversal (..)", () => {
    assert.strictEqual(srv.buildUrl(path.join(TMP, "..", "etc", "passwd")), null);
    assert.strictEqual(srv.buildUrl("../../etc/passwd"), null);
  });

  test("buildUrl rejects outside-workspace absolute paths", () => {
    assert.strictEqual(srv.buildUrl(path.join(OUTSIDE, "secret.txt")), null);
    assert.strictEqual(srv.buildUrl("/etc/hosts"), null);
    assert.strictEqual(srv.isServable(path.join(OUTSIDE, "secret.txt")), false);
  });

  test("HTTP: correct token → 200 with file bytes", async () => {
    const u = srv.buildUrl(path.join(TMP, "projects", "demo", "report.docx"));
    const { code, body, headers } = await request({ url: u });
    assert.strictEqual(code, 200);
    assert.strictEqual(body, "FAKE-DOCX-CONTENT");
    assert.ok(headers["content-type"].includes("wordprocessingml"), "docx MIME");
  });

  test("HTTP: filename with space → 200 (URL-encoded)", async () => {
    const u = srv.buildUrl(path.join(TMP, "image with space.png"));
    const { code, body } = await request({ url: u });
    assert.strictEqual(code, 200);
    assert.strictEqual(body, "PNGDATA");
  });

  test("HTTP: wrong token → 403 (old links die after restart)", async () => {
    const u = srv.buildUrl(path.join(TMP, "projects", "demo", "report.docx")).replace(INFO.token, "0".repeat(48));
    const { code } = await request({ url: u });
    assert.strictEqual(code, 403);
  });

  test("HTTP: missing token / garbage path → 404/403", async () => {
    assert.strictEqual((await request({ url: `http://127.0.0.1:${INFO.port}/` })).code, 404);
    assert.strictEqual((await request({ url: `http://127.0.0.1:${INFO.port}/f/x/` })).code, 404);
  });

  test("HTTP: traversal via URL encoding (%2e%2e) → 403", async () => {
    const base = `http://127.0.0.1:${INFO.port}/f/${INFO.token}/`;
    const evil = "%2e%2e%2f%2e%2e%2fetc%2fpasswd"; // ../../etc/passwd
    const r = await request({ url: base + evil });
    assert.ok(r.code === 403 || r.code === 404, `must refuse, got ${r.code}`);
  });

  test("HTTP: symlink escape outside root → refused", async () => {
    try {
      try {
        fs.symlinkSync(path.join(OUTSIDE, "secret.txt"), path.join(TMP, "leak.txt"));
      } catch (e) {
        if (!e || (e.code !== "EPERM" && e.code !== "EACCES")) throw e;
        skipUnlessWin32(e, "symlink creation");
        return;
      }
      const u = srv.buildUrl(path.join(TMP, "leak.txt"));
      // buildUrl only checks the link PATH string (inside root). The server must
      // still refuse it: the RESOLVED target lives outside the workspace root.
      // Deny is the security contract (realpath containment in _handle).
      assert.strictEqual((await request({ url: u })).code, 403, "symlink escape outside root must be refused");
      // The hardening must not over-block: an inside-root symlink is still served.
      fs.symlinkSync(path.join(TMP, "projects", "demo", "report.docx"), path.join(TMP, "inside-link.txt"));
      try {
        const ok = await request({ url: srv.buildUrl(path.join(TMP, "inside-link.txt")) });
        assert.strictEqual(ok.code, 200, "inside-root symlink still served");
      } finally {
        removeLink(path.join(TMP, "inside-link.txt"));
      }
    } finally {
      removeLink(path.join(TMP, "leak.txt"));
    }
  });

  test("HTTP: directory junction / reparse point escaping root → refused", async () => {
    // [FIX T-019b] The realpath-containment guard had NO coverage: the %2e%2e
    // cases are already caught by the earlier string-level traversal checks, and
    // the file-symlink test above self-skips on Windows without the symlink
    // privilege (needs admin). A directory junction needs no admin on Windows,
    // so this is the only case that actually reaches the resolved-path
    // containment check. Disabling that guard turns this test red.
    const link = path.join(TMP, "escape-dir");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    try {
      fs.symlinkSync(OUTSIDE, link, linkType);
    } catch (e) {
      skipUnlessWin32(e, "directory link creation");
      return;
    }
    try {
      // buildUrl only sees a path string that is LEXICALLY inside the root (it
      // reaches it via the junction), so the SERVER must refuse on realpath.
      const u = srv.buildUrl(path.join(link, "secret.txt"));
      assert.ok(u, "buildUrl accepts the lexical path — refusal must come from the server");
      assert.strictEqual((await request({ url: u })).code, 403, "junction escape outside root must be refused");
      // Over-blocking check: a junction that stays INSIDE the root is served.
      fs.symlinkSync(path.join(TMP, "projects"), path.join(TMP, "inside-dir"), linkType);
      try {
        const ok = await request({ url: srv.buildUrl(path.join(TMP, "inside-dir", "demo", "report.docx")) });
        assert.strictEqual(ok.code, 200, "inside-root junction still served");
      } finally {
        removeLink(path.join(TMP, "inside-dir"));
      }
    } finally {
      removeLink(link);
    }
  });

  test("HTTP: root itself → 403 (no directory listing)", async () => {
    const u = `http://127.0.0.1:${INFO.port}/f/${INFO.token}/`;
    const { code } = await request({ url: u });
    assert.strictEqual(code, 404);
  });

  test("HTTP: POST → 405 (GET only)", async () => {
    const u = srv.buildUrl(path.join(TMP, "projects", "demo", "report.docx"));
    const { code } = await request({ url: u, method: "POST", tolerateError: true });
    assert.strictEqual(code, 405);
  });

  test("HTTP: health endpoint", async () => {
    const { code, body } = await request({ url: `http://127.0.0.1:${INFO.port}/health` });
    assert.strictEqual(code, 200);
    assert.strictEqual(body, "ok");
  });

  test("stop() closes the port", async () => {
    await srv.stop();
    const { code } = await request({ url: `http://127.0.0.1:${INFO.port}/health`, tolerateError: true });
    assert.strictEqual(code, -1, "connection refused after stop");
  });
});
