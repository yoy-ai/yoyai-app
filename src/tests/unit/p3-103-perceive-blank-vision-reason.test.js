/**
 * P3-103 — a vision failure must never arrive as `Vision analysis failed: `
 * with nothing after the colon.
 *
 * FAIL-FIRST PROOF (fleet evidence, before this fix):
 *   GraceRoy 2026-10-29T13:15:51.741Z, `perceive` with a description
 *   ("What is currently open on screen - browser tabs, Shopify admin, T&A
 *   editor") produced literally:
 *
 *       { "error": "Vision analysis failed: ", "source": "vision-error",
 *         "elapsedMs": 2607 }
 *
 *   Four earlier rows (Brian 2026-10-26) had the same blank tail. `e.message`
 *   was the empty string, so the sentence carried no cause at all: an expired
 *   API key, a dropped socket and a 400 all read identically, and the model's
 *   only move is to re-send the same perceive call.
 *
 * Fix under test: `describeVisionError()` always returns a non-empty cause
 * (falling back to the error name/code and the first stack frame), names the
 * capture as healthy when bytes were in hand, and appends the step that
 * actually fixes that class of failure — while leaving real provider messages
 * (which already name the cause) intact.
 */
const { PerceptionRouter, describeVisionError } = require("../../tools/perception-router.js");

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0x41)]);

const silent = { warn() {}, debug() {}, log() {}, error() {} };

/** Router whose vision client rejects with the given thrown value. */
function routerThrowing(thrown) {
  return new PerceptionRouter({
    takeScreenshot: async () => PNG,
    visionClient: {
      locateWithZoom: async () => {
        throw thrown instanceof Error || typeof thrown === "string" ? thrown : thrown();
      },
    },
    logger: silent,
  });
}

describe("P3-103 — blank vision error keeps a cause", () => {
  it("never returns a sentence that stops at the colon (the logged defect)", async () => {
    const out = await routerThrowing(new Error("")).perceive({ description: "payment form" });

    expect(out.success).toBe(false);
    expect(out.source).toBe("vision-error");
    expect(out.error).not.toMatch(/failed:\s*$/);
    expect(out.error.trim().length).toBeGreaterThan("Vision analysis failed:".length + 20);
  });

  it("names the throw site from the stack when the message is empty", async () => {
    const thrower = () => {
      throw new Error();
    };
    const out = await routerThrowing(thrower).perceive({ description: "tabs" });

    expect(out.error).toMatch(/with no message|no message/);
    expect(out.error).toMatch(/p3-103-perceive-blank-vision-reason\.test\.js:\d+:\d+/);
  });

  it("keeps the error code when the message is empty", () => {
    const err = Object.assign(new Error(""), { code: "ECONNRESET" });
    const reason = describeVisionError(err, {});

    expect(reason).toContain("ECONNRESET");
    expect(reason).toMatch(/network\/DNS failure/);
    expect(reason).not.toContain("blank client-side failure");
  });

  it("says the capture was healthy, because the catch is only reachable with bytes", async () => {
    const out = await routerThrowing(new Error("")).perceive({ description: "tabs" });

    expect(out.error).toContain(`The screen capture itself was fine (${PNG.length} bytes)`);
    expect(out.error).toMatch(/a11y_snapshot/);
  });

  it("treats a blank error as a client defect, not as 'no elements found'", () => {
    const reason = describeVisionError(new Error(""), { imageBytes: 10 });
    expect(reason).toMatch(/blank client-side failure/);
    expect(reason).toMatch(/never analysed/);
  });
});

describe("P3-103 — real causes stay verbatim, guidance is class-specific", () => {
  it("passes a provider message through and adds the 4xx action", () => {
    const reason = describeVisionError(new Error("HTTP 400: unsupported image payload"), {});
    expect(reason).toContain("HTTP 400: unsupported image payload");
    expect(reason).toMatch(/rejected the request \(4xx\)/);
  });

  it("names the key, not the screen, on 401/403", () => {
    for (const msg of ["HTTP 401: invalid api key", "HTTP 403: forbidden"]) {
      const reason = describeVisionError(new Error(msg), { imageBytes: 5 });
      expect(reason).toContain(msg);
      expect(reason).toMatch(/provider rejected the key/);
      expect(reason).toMatch(/cannot fix an auth failure/);
    }
  });

  it("tells the model to wait (not retry) on quota / rate limit", () => {
    const reason = describeVisionError(new Error("HTTP 429: rate limit exceeded"), {});
    expect(reason).toMatch(/out of quota|rate-limited/);
    expect(reason).toMatch(/instead of retrying now/);
  });

  it("blames the provider on 5xx and says the description is not the problem", () => {
    const reason = describeVisionError(new Error("HTTP 503: upstream unavailable"), {});
    expect(reason).toMatch(/failed on its side \(5xx\)/);
    expect(reason).toMatch(/same description/);
  });

  it("keeps the timeout action: retry once, then a11y", () => {
    const reason = describeVisionError(new Error("Vision request timed out"), {});
    expect(reason).toContain("Vision request timed out");
    expect(reason).toMatch(/retry once/);
    expect(reason).toMatch(/a11y_snapshot/);
  });

  it("accepts a thrown string without turning it into 'undefined'", () => {
    const reason = describeVisionError("HTTP 500: gateway boomed", {});
    expect(reason).toContain("HTTP 500: gateway boomed");
    expect(reason).not.toContain("undefined");
  });

  it("truncates a giant provider body instead of pasting it whole", () => {
    const huge = `HTTP 400: ${"x".repeat(2000)}`;
    const reason = describeVisionError(new Error(huge), {});
    expect(reason.length).toBeLessThan(700);
    expect(reason).toContain("…");
  });
});

describe("P3-103 — the capture-layer reasons are blank-safe too", () => {
  it("a screenshot tool that throws a blank error still reports a cause", async () => {
    const router = new PerceptionRouter({
      takeScreenshot: async () => {
        throw new Error("");
      },
      visionClient: { locateWithZoom: async () => ({ found: false }) },
      logger: silent,
    });

    const out = await router.perceive({ description: "anything" });

    expect(out.success).toBe(false);
    expect(out.error).not.toMatch(/threw:\s*$/);
    expect(out.error).toMatch(/no message/);
    expect(out.error).toMatch(/Fix the capture/);
  });
});

describe("P3-103 — success path untouched", () => {
  it("still reports a found element with the same shape", async () => {
    const router = new PerceptionRouter({
      takeScreenshot: async () => PNG,
      visionClient: {
        locateWithZoom: async () => ({
          found: true,
          element: { x: 12, y: 34 },
          elements: [{ label: "Save" }],
          confidence: 0.9,
        }),
      },
      logger: silent,
    });

    const out = await router.perceive({ description: "Save button" });

    expect(out.success).toBe(true);
    expect(out.source).toBe("vision");
    expect(out.element).toEqual({ x: 12, y: 34 });
    expect(out.elapsed).toBeTypeOf("number");
    expect(out.error).toBeUndefined();
  });

  it("does not leak the image bytes into the failure text", async () => {
    const out = await routerThrowing(new Error("")).perceive({ description: "x" });
    expect(out.error).not.toContain(PNG.toString("base64").slice(0, 16));
  });
});
