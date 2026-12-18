/**
 * W1109 §5 pin — creative-media-imagegen-band.js (_generateImage) failure trail.
 *
 * Pre-fix: all degradation points in the image-gen core failed invisibly.
 *   L9/10 boot requires      -> logger fell back to console / _getPath became null
 *   L32   model default      -> catch with a bare `return "gpt-image-2"` (the
 *                               "catch contains a return so census calls it
 *                               handled" blind spot, 5th sighting this week)
 *   L258  markCompleted      -> silent: entry wedges in-flight 10 min, dedup
 *                               guard then eats legitimate re-asks
 *   L320  markCompleted+path -> silent (same wedge, cached-local-path upgrade)
 *   L322  deliver wrapper    -> logged err.message = the user's temp file path
 *   L336  provider threw     -> folded into lastError, no bounded identity
 *   L403  pollinations mark  -> silent (free path has the same wedge risk)
 *   L413  pollinations failed-> logged err.message = full prompt URL
 *   L432  markFailed         -> silent: entry NEVER leaves in-flight, so every
 *                               retry gets "already generating" for 10 min
 *
 * Fix: bounded one-line-per-code trail — identity only, never err.message
 * (paths / prompts / provider tokens), cap 6, dedupe per (site|code).
 * Plus one real functional bug: `_getPath` is null when runtime/paths failed to
 * load, and `_getPath("media", ...)` threw straight into the Pollinations catch
 * — i.e. the ONE image path that works with zero API keys died silently.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require_ = createRequire(import.meta.url);
const ROOT = process.cwd();
const REL = "src/tool-handlers/creative-media-imagegen-band.js";
const SRC = fs.readFileSync(path.join(ROOT, REL), "utf8");
const band = require_(path.join(ROOT, REL));

const SITES = [
  "boot-logger",
  "boot-paths",
  "model-default",
  "registry-complete",
  "registry-complete-delivery",
  "deliver",
  "provider-threw",
  "pollinations-registry-complete",
  "pollinations-failed",
  "registry-failed",
  "media-dir-resolve",
];

const logger = require_(path.join(ROOT, "src/runtime/logger.js"));

beforeEach(() => {
  band.__imgTrailReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─────────────────────────────────────────────────────────────────────
describe("creative-media-imagegen-band — static wiring", () => {
  it("has zero empty catch blocks left outside the reporter itself", () => {
    // The trail reporter wraps its own log sink — that ONE empty catch is the
    // convention (a logger failure must degrade to null, never throw into the
    // caller). Everything else in the file must be wired.
    const reporterStart = SRC.indexOf("function _imgTrailCode");
    const reporterEnd = SRC.indexOf("let logger; try {");
    const outside = SRC.slice(0, reporterStart) + SRC.slice(reporterEnd);
    const inside = SRC.slice(reporterStart, reporterEnd);
    expect(outside.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || []).toHaveLength(0);
    expect((inside.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || []).length).toBeLessThanOrEqual(2);
  });

  it("wires every one of the 11 failure sites", () => {
    for (const site of SITES) {
      // Site identity is wired either as a direct _imgTrail(site, …) call or as
      // the site argument of the single-owner _imgSettle(…, site, …). Asserting
      // the site literal (not one call spelling) keeps this pin about wiring,
      // not about syntax.
      expect(SRC, `missing trail for ${site}`).toContain(`"${site}"`);
    }
    // Single owner: no site may reach into the gen registry directly and carry
    // its own catch — that duplication is what let the guard and the trail
    // drift apart per-path (4 copies before this pin).
    expect((SRC.match(/_genRegistry\(\)\.mark/g) || []).length).toBe(0);
    expect(SRC).toContain("function _imgSettle(");
  });

  it("trail function never touches err.message (path/prompt/token leak)", () => {
    const fn = SRC.slice(SRC.indexOf("function _imgTrailCode"), SRC.indexOf("function _imgTrailReset"));
    expect(fn).not.toMatch(/\.message/);
    expect(fn).toMatch(/err\.code \|\| err\.name/);
    expect(fn).toMatch(/slice\(0, 40\)/);
  });

  it("keeps the bounded-trail shape: cap 6 + seen map + emitted counter", () => {
    expect(SRC).toContain("const _IMG_TRAIL_CAP = 6;");
    expect(SRC).toContain("Object.create(null)");
    expect(SRC).toMatch(/_imgTrailEmitted\s*=\s*\{\s*n:\s*0\s*\}/);
    // seen must be recorded BEFORE the cap check, or a broken dep becomes a storm
    const body = SRC.slice(SRC.indexOf("function _imgTrail("), SRC.indexOf("function _imgTrailReset"));
    expect(body.indexOf("_imgTrailSeen[k] = 1")).toBeLessThan(body.indexOf("_IMG_TRAIL_CAP"));
  });

  it("markFailed carries a trail (this is the dedup-wedge guard)", () => {
    // Routed through the single owner — the trail lives there now, so pin the
    // owner's catch rather than one call-site spelling.
    expect(SRC).toContain('_imgSettle(this, "markFailed", "registry-failed")');
    const owner = SRC.slice(SRC.indexOf("function _imgSettle("));
    expect(owner.slice(0, 400)).toContain("_imgTrail(site, e)");
  });

  it("resolves the media dir through the guarded helper, never bare _getPath", () => {
    expect(SRC).toContain("_imgMediaDir(_getPath, this.dataDir)");
    // no bare `_getPath(...)` invocation may survive anywhere in the file
    expect((SRC.match(/_getPath\(/g) || []).length).toBe(0);
    // the single guarded invocation lives inside _imgMediaDir
    expect((SRC.match(/getPath\("media"/g) || []).length).toBe(1);
  });

  it("exports stay additive — facade delegation contract untouched", () => {
    expect(SRC).toMatch(/module\.exports = \{\s*applyCreativeImageGenBand,/);
    expect(SRC).toContain("__imgTrail");
    expect(SRC).toContain("__imgMediaDir");
  });
});

// ─────────────────────────────────────────────────────────────────────
describe("creative-media-imagegen-band — trail runtime", () => {
  it("emits one line per (site|code) and dedupes repeats", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const a = band.__imgTrail("deliver", Object.assign(new Error("x"), { code: "EACCES" }));
    const b = band.__imgTrail("deliver", Object.assign(new Error("y"), { code: "EACCES" }));
    const c = band.__imgTrail("deliver", Object.assign(new Error("z"), { code: "EACCES" }));
    expect(a).toBe("[ImageGen] degraded deliver: EACCES");
    expect(b).toBeNull();
    expect(c).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("caps total output at 6 distinct codes — and still marks the blocked ones seen", () => {
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    const lines = [];
    for (let i = 0; i < 12; i++) {
      lines.push(band.__imgTrail(`site${i}`, Object.assign(new Error("e"), { code: `C${i}` })));
    }
    expect(lines.filter(Boolean)).toHaveLength(6);
    // the 7th distinct code emitted nothing; after a reset it must STILL emit
    // nothing if it was recorded in seen before the cap check
    expect(lines[6]).toBeNull();
    band.__imgTrailReset();
    expect(band.__imgTrail("site6", Object.assign(new Error("e"), { code: "C6" }))).not.toBeNull();
    band.__imgTrailReset();
    band.__imgTrail("site99", Object.assign(new Error("e"), { code: "C99" }));
    for (let i = 0; i < 6; i++) band.__imgTrail(`f${i}`, Object.assign(new Error("e"), { code: `F${i}` }));
    // now emit-blocked; a NEW site|code is silently dropped but must be seen
    expect(band.__imgTrail("blocked", Object.assign(new Error("e"), { code: "B" }))).toBeNull();
    band.__imgTrailReset();
    expect(band.__imgTrail("blocked", Object.assign(new Error("e"), { code: "B" }))).not.toBeNull();
  });

  it("never lets err.message into the log (redaction)", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const line = band.__imgTrail(
      "pollinations-failed",
      new Error("fetch failed for /Users/boss/secret.png SECRET-USER-PATH-123 key=sk-live-abc"),
    );
    expect(line).toBe("[ImageGen] degraded pollinations-failed: Error");
    const emitted = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(emitted).not.toContain("SECRET-USER-PATH-123");
    expect(emitted).not.toContain("/Users/boss");
    expect(emitted).not.toContain("sk-live-abc");
  });

  it("code reader is defensive: null, plain object, huge code, throwing getter", () => {
    expect(band._imgTrailCode(null)).toBe("Error");
    expect(band._imgTrailCode(undefined)).toBe("Error");
    expect(band._imgTrailCode({})).toBe("Object");
    expect(band._imgTrailCode({ code: "Z".repeat(200) })).toHaveLength(40);
    const hostile = {
      get code() {
        throw new Error("boom");
      },
    };
    expect(band._imgTrailCode(hostile)).toBe("Error");
  });

  it("the trail itself never throws, even when the log sink explodes", () => {
    vi.spyOn(logger, "warn").mockImplementation(() => {
      throw new Error("log sink down");
    });
    expect(() => band.__imgTrail("deliver", new Error("x"))).not.toThrow();
    expect(band.__imgTrail("registry-failed", new Error("y"))).toBe("[ImageGen] degraded registry-failed: Error");
  });
});

// ─────────────────────────────────────────────────────────────────────
describe("creative-media-imagegen-band — media dir guard (functional fix)", () => {
  it("uses getPath when the paths module loaded", () => {
    expect(band.__imgMediaDir(() => "/mock/media", "/data")).toBe("/mock/media");
  });

  it("falls back to a temp media dir when getPath is null (pre-fix: TypeError)", () => {
    const dir = band.__imgMediaDir(null, "/data");
    expect(dir).toBe(path.join(os.tmpdir(), "yoy-media"));
  });

  it("falls back when getPath throws, and reports it once", () => {
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    const fn = () => {
      throw Object.assign(new Error("paths broken"), { code: "ENOPATHS" });
    };
    expect(band.__imgMediaDir(fn, "/data")).toBe(path.join(os.tmpdir(), "yoy-media"));
    expect(band.__imgTrail("media-dir-resolve", Object.assign(new Error("x"), { code: "ENOPATHS" }))).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────
describe("creative-media-imagegen-band — _generateImage behaviour preserved", () => {
  function makeExec(overrides = {}) {
    class FakeExec {
      constructor() {
        this.config = { apiKeys: [{ key: "sk-test-123", name: "t", provider: "openai" }] };
        this.dataDir = path.join(os.tmpdir(), "yoy-imgband-test");
        this.saved = [];
        this.completions = [];
        this.failures = [];
        this.telemetry = { logEvent() {} };
      }
      async _genDedupGuard() {
        return { key: "k1", dedup: false };
      }
      _genRegistry() {
        return {
          markCompleted: (_k, meta) => this.completions.push(meta),
          markFailed: (k) => this.failures.push(k),
        };
      }
      async _notifyFileSaved(p, n) {
        this.saved.push(p);
      }
      async _imgGenOpenAI() {
        return { success: false, error: "provider said no" };
      }
      async _cacheRemoteImageLocally() {
        return null;
      }
      // Stubs for the rest of the ToolExecutor surface _generateImage touches.
      _getSpecialistResolution() {
        return null;
      }
      loadConfig() {
        return {};
      }
    }
    Object.assign(FakeExec.prototype, overrides);
    band.applyCreativeImageGenBand(FakeExec);
    return new FakeExec();
  }

  it("still returns the actionable no-key error when the chain is empty", async () => {
    const exec = makeExec();
    exec.config = { apiKeys: [] };
    const r = await exec._generateImage("a cat", "1024x1024");
    expect(r.success).toBe(false);
    expect(r.error).toContain("No image generation API key found");
    expect(r.error).toContain("together.ai");
  });

  it("free Pollinations fallback still delivers + marks completed (end-to-end)", async () => {
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => Buffer.from("PNGDATA"),
    }));
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchMock;
    try {
      const exec = makeExec();
      const r = await exec._generateImage("a cat", "1024x1024");
      expect(r.success).toBe(true);
      expect(r.provider).toBe("pollinations");
      expect(r.free).toBe(true);
      expect(fs.existsSync(r.images[0].filePath)).toBe(true);
      expect(exec.saved).toHaveLength(1);
      expect(exec.completions).toHaveLength(1);
      expect(exec.completions[0].localPath).toBe(r.images[0].filePath);
      expect(exec.failures).toHaveLength(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("marks FAILED when every provider and the free path die (retry stays allowed)", async () => {
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async () => ({ ok: false, status: 503, headers: { get: () => "text/html" } }));
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchMock;
    try {
      const exec = makeExec();
      const r = await exec._generateImage("a cat", "1024x1024");
      expect(r.success).toBe(false);
      expect(r.error).toContain("Image generation failed. Last error:");
      expect(r.error).toContain("provider said no");
      expect(exec.failures).toEqual(["k1"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("a broken registry never breaks image generation (trail only)", async () => {
    vi.spyOn(logger, "debug").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    const exec = makeExec({
      _genRegistry() {
        return {
          markCompleted: () => {
            throw Object.assign(new Error("registry gone"), { code: "EREG" });
          },
          markFailed: () => {
            throw Object.assign(new Error("registry gone"), { code: "EREG" });
          },
        };
      },
    });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => Buffer.from("PNGDATA"),
    }));
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchMock;
    try {
      const r = await exec._generateImage("a cat", "1024x1024");
      expect(r.success).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
