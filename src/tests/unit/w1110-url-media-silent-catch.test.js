/**
 * [W1110 pin] src/tool-handlers/file-ops-url-media.js — silent-catch 3 SILENT → 0.
 *
 * WHY THIS EXISTS
 * C493 extracted _openUrl/_cacheRemoteImageLocally into this module. Three
 * catches had zero trail: (a) logger-require fallback silently degraded every
 * future trail to console; (b) URL parse failure fed the protocol guard with
 * no marker that it is the intended path; (c) the structured-data extractor
 * degrade (JSON-LD/OG) vanished completely — a site whose structured extraction
 * was broken looked identical to one with none.
 *
 * PINNED CONTRACT (behaviour must not drift):
 *   1. census contract — audit-silent-catch reports ZERO findings for this file
 *   2. sentinel contract — all 3 ack sites carry expected/non-fatal vocabulary
 *   3. malformed URL — explicit "[Invalid URL]" error (catch→guard path intact)
 *   4. file:// guard — still blocked with the shell_exec/read_file hint
 *   5. structured degrade — logger.debug trail + markdown-only fallback kept
 *   6. mixin shape — attaches _openUrl + _cacheRemoteImageLocally;
 *      non-http image URL returns null without throwing
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
// NOTE: vitest globals (describe/it/expect/vi) come from the repo vitest config —
// do NOT require("vitest") from a CommonJS test file.

const REPO = path.join(__dirname, "..", "..", "..");
const MODULE = path.join(REPO, "src", "tool-handlers", "file-ops-url-media.js");

function loadFresh() {
  vi.resetModules();
  delete require.cache[require.resolve(MODULE)];
  return require(MODULE);
}

function harness() {
  const { applyUrlMediaMixin } = loadFresh();
  class FakeExec {
    constructor() {
      this.dataDir = "/tmp/yoy-pin-url-media";
    }
  }
  applyUrlMediaMixin(FakeExec);
  return new FakeExec();
}

describe("file-ops-url-media silent-catch (W1110)", () => {
  it("A1 census contract: audit-silent-catch reports zero findings for this file", () => {
    const out = execFileSync("node", [path.join(REPO, "scripts", "audit-silent-catch.cjs")], {
      encoding: "utf8",
      timeout: 60000,
    });
    const lines = out.split("\n").filter((l) => l.includes("file-ops-url-media"));
    expect(lines.length).toBe(0);
  }, 90000);

  it("A2 sentinel contract: all 3 ack sites carry expected/non-fatal vocabulary", () => {
    const src = fs.readFileSync(MODULE, "utf8");
    expect(src).toMatch(/expected: runtime\/logger unavailable at module load[^\n]*non-fatal/);
    expect(src).toMatch(/expected: malformed URL[^\n]*non-fatal/);
    expect(src).toMatch(/expected: optional structured-data seam[^\n]*non-fatal/);
  });

  it("B1 malformed URL: explicit [Invalid URL] error via catch→guard path", async () => {
    const exec = harness();
    const res = await exec._openUrl("not a url at all");
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/^\[Invalid URL\]/);
    expect(res.error).toContain("http:// or https://");
  });

  it("B2 file:// guard still blocks with shell_exec/read_file hint", async () => {
    const exec = harness();
    const res = await exec._openUrl("file:///etc/hosts");
    expect(res.success).toBe(false);
    expect(res.error).toContain("shell_exec or read_file");
  });

  it("B3 structured degrade keeps logger.debug trail + markdown-only fallback (source pin)", () => {
    const src = fs.readFileSync(MODULE, "utf8");
    const m = src.match(
      /catch \(_structErr\) \{\s*\n\s*\/\/ expected: optional structured-data seam[^\n]*\n\s*logger\.debug\([^\n]*_structErr\.message\)/,
    );
    expect(m).not.toBeNull();
    // markdown-only fallback survives the catch body
    const after = src.slice(src.indexOf("catch (_structErr)"));
    expect(after.slice(0, 400)).toContain("pageSummary = extracted.markdown;");
  });

  it("B4 mixin shape: both methods attach; non-http image URL returns null (no throw)", async () => {
    const exec = harness();
    expect(typeof exec._openUrl).toBe("function");
    expect(typeof exec._cacheRemoteImageLocally).toBe("function");
    const res = await exec._cacheRemoteImageLocally("ftp://example.com/img.png");
    expect(res).toBeNull();
  });
});
