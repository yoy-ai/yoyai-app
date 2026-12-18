/**
 * YOY Perception Router — Unified Screen Understanding
 *
 * Strategy: A11y-first → Vision-fallback
 * - Try a11y tree (fast, free, structured) first
 * - Fall back to GPT-4o vision (slower, costs tokens, sees everything)
 * - Cache results for 3 seconds (invalidate after any action)
 *
 * Architecture:
 *   perceive(description?) → { source, elements, screenshot }
 *   - No description: return full screen context
 *   - With description: find specific element + return position
 */

const path = require("path");
const fs = require("fs");

// [PERCEPTION-GOVERNOR 2026-11-09] Shared cross-lane perception registry.
// Browser and desktop lanes now answer "what is on screen right now?" through
// ONE cached source ladder. Before this wiring the governor module existed with
// passing unit tests and no production caller — the registry was never consulted,
// so every lane re-derived the same state and the screenshot share was unmeasurable.
const perceptionGovernor = require("./perception-governor");

/**
 * Read a thrown value as text, never as an empty string.
 *
 * [P3-103 2026-10-30 fleet audit] `e.message` is allowed to be an empty string
 * (a bare `new Error()`, a library that fills the message in later, a thrown
 * string), and interpolating it produced sentences that stopped at the colon —
 * `the capture file could not be read ()`. Callers pass a fallback so the
 * sentence always carries a fact.
 *
 * @param {*} e thrown value
 * @param {string} fallback text to use when the value carries no message
 * @returns {string} non-empty description of the failure
 */
function errorText(e, fallback = "no message") {
  const tail = fallback ? ` (${fallback})` : "";
  if (e === null || e === undefined) return fallback ? `nothing was thrown${tail}` : "";
  if (typeof e === "string") return e.trim() || (fallback ? `an empty string was thrown${tail}` : "");
  const raw = e.message !== null && e.message !== undefined ? String(e.message).trim() : "";
  if (raw) return raw.length > 300 ? `${raw.slice(0, 300)}…` : raw;
  const named = [e.name, e.code || e.errno].filter(Boolean).join(" ");
  if (named) return `${named}${tail}`;
  return fallback ? `an error with no message${tail}` : "";
}

/**
 * First file:line in a stack, so a blank error still names where it was thrown.
 * @param {*} e thrown value
 * @returns {string} e.g. `vision-client.js:832:13`, or ''
 */
function firstStackFrame(e) {
  const stack = e && typeof e === "object" && typeof e.stack === "string" ? e.stack : "";
  if (!stack) return "";
  for (const line of stack.split("\n")) {
    const m = line.match(/([^\s()]+:\d+:\d+)\)?\s*$/);
    if (m && !/^node:/.test(m[1])) return m[1].slice(-120);
  }
  return "";
}

/**
 * [P3-103 2026-10-30 fleet audit] A vision failure must always arrive with a
 * CAUSE — never a bare `Vision analysis failed: `.
 *
 * GraceRoy `2026-10-29T13:15:51.741Z` logged exactly that: the sentence ended at
 * the colon, 2.6 s after the call started, and only `elapsedMs: 2607` +
 * `source: "vision-error"` survived. Four earlier rows (Brian 2026-10-26) had
 * the same blank tail. A blank cause is worse than a wrong one: a rejected API
 * key and a dropped socket read identically, so the model's only move is to
 * re-send the same perceive call and burn another turn.
 *
 * The provider boundary in `vision-client` always builds a message
 * (`HTTP 400: …`, `socket hang up`, `getaddrinfo ENOTFOUND …`), so a BLANK
 * message means the throw came from somewhere else — which is precisely when
 * the stack frame is the only diagnostic left. One frame is kept: it is
 * offline, carries no image bytes and no credentials.
 *
 * @param {*} e thrown value
 * @param {{imageBytes?: number, description?: string}} [ctx] facts already in hand
 * @returns {string} a non-empty cause plus the step that actually fixes it
 */
function describeVisionError(e, ctx = {}) {
  const raw = errorText(e, "");
  // A "blank" error is one that carries no MESSAGE — the name/code still count
  // as diagnostics, but they are not a cause, so they must not stop the
  // blank-branch guidance from firing.
  const hasMessage =
    (typeof e === "string" && !!e.trim()) ||
    (!!e && typeof e === "object" && e.message != null && !!String(e.message).trim());
  const blank = !hasMessage;
  let detail = raw;
  if (blank) {
    const frame = firstStackFrame(e);
    const named = [e && e.name, e && (e.code || e.errno)].filter(Boolean).join(" ");
    detail = `${named || "an error with no message"}`;
    if (frame) detail += ` thrown at ${frame}`;
    detail += " — no message was attached";
  }

  const hay = `${detail} ${(e && (e.code || e.errno)) || ""}`;
  // The capture is proven good before this catch is reachable, so say so — it
  // stops the model from going off to fix a screen that was never the problem.
  const captureNote = ctx.imageBytes
    ? ` The screen capture itself was fine (${ctx.imageBytes} bytes), so this is the vision call, not the capture.`
    : "";

  let guidance;
  if (/HTTP (401|403)/i.test(hay)) {
    guidance =
      " The provider rejected the key — check YOY Settings → API keys for the vision provider; re-sending the same call cannot fix an auth failure.";
  } else if (/HTTP 429|quota|insufficient|rate.?limit/i.test(hay)) {
    guidance =
      " The key is rate-limited or out of quota — wait for the reset window (or switch provider) instead of retrying now.";
  } else if (/timed out|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(hay)) {
    guidance =
      " The request timed out: the endpoint is slow or unreachable — retry once, then use a11y_snapshot for this step.";
  } else if (/ECONNRESET|ECONNREFUSED|socket hang up|ENOTFOUND|EAI_AGAIN|fetch failed|network error/i.test(hay)) {
    guidance =
      " That is a network/DNS failure between YOY and the vision endpoint, not a problem with the screen — check connectivity before retrying, and use a11y_snapshot in the meantime.";
  } else if (/^HTTP 5\d\d/i.test(hay)) {
    guidance =
      " The provider failed on its side (5xx) — retry once later, with the same description and the same capture.";
  } else if (/^HTTP 4\d\d/i.test(hay)) {
    guidance =
      " The provider rejected the request (4xx) — the payload or the model id is wrong, so re-describing the target will not help.";
  } else if (blank) {
    guidance =
      " That is a blank client-side failure: the vision client threw without a provider answer, so the screen was never analysed. Do not keep re-describing the target — use a11y_snapshot for this step and report the blank error as a defect.";
  }

  const clean = detail.replace(/[.\s]+$/, "");
  return `${clean}.${captureNote}${guidance || ""}`;
}

class PerceptionRouter {
  constructor(options = {}) {
    this._a11yBridge = options.a11yBridge || null;
    this._takeScreenshot = options.takeScreenshot || null; // () => Promise<Buffer>
    this._visionClient = options.visionClient || null; // VisionClient instance
    this._logger = options.logger || console;

    // Screen context cache
    this._cache = {
      a11y: null, // Last a11y snapshot result
      screenshot: null, // Last screenshot buffer
      timestamp: 0, // When cache was created
      elements: null, // Flattened element list
    };
    this._cacheTTL = options.cacheTTL || 3000; // 3 seconds
    this._actionCount = 0; // Incremented on each action to invalidate
  }

  // ── Main API: perceive ─────────────────────────────────────────────────

  /**
   * Unified screen perception — combines a11y tree + vision.
   * @param {Object} args
   * @param {string} [args.description] - Optional: what to find
   * @param {string} [args.app] - Optional: target app name
   * @param {boolean} [args.forceRefresh] - Force cache refresh
   * @returns {Promise<Object>} Perception result with source, elements, actions
   */
  async perceive(args = {}) {
    const startTime = Date.now();

    // Check cache validity
    if (!args.forceRefresh && this._isCacheValid()) {
      return this._fromCache(args);
    }

    // [PERCEPTION-GOVERNOR 2026-11-09] Cross-lane reuse — one shared answer.
    if (!args.forceRefresh) {
      const shared = this._readSharedPerception(args, startTime);
      if (shared) return shared;
    }

    // ── Strategy 1: A11y Tree (fast, free, structured) ──
    if (this._a11yBridge) {
      // null = a11y didn't answer (bridge absent is handled here, unavailable /
      // no tree / description miss inside) — fall through to vision, exactly as
      // the old inline ladder did.
      const viaA11y = await this._perceiveViaA11y(args, startTime);
      if (viaA11y) return viaA11y;
    }

    // ── Strategy 2: GPT-4o Vision (slower, costs tokens, sees everything) ──
    if (this._visionClient) {
      // Vision failures RETURN here — they never fall through to screenshot-only;
      // only an absent vision client reaches Strategy 3.
      return this._perceiveViaVision(args, startTime);
    }

    // ── Strategy 3: Screenshot only (no understanding) ──
    return this._perceiveScreenshotOnly(startTime);
  }

  /**
   * [PERCEPTION-GOVERNOR 2026-11-09] Cross-lane reuse. If this surface+target
   * was already perceived moments ago (by another lane, or an earlier step)
   * and no action has invalidated it, answer from that entry instead of paying
   * a second capture. This is the "one shared answer" the governor exists for.
   */
  _readSharedPerception(args, startTime) {
    const shared = perceptionGovernor.read("desktop", { key: args.app || "*" });
    if (shared && shared.payload) {
      return { ...shared.payload, cached: true, shared: true, elapsed: Date.now() - startTime };
    }
    return null;
  }

  /**
   * Strategy 1: A11y tree (fast, free, structured). Returns the answer when
   * a11y produces one; returns null when it doesn't (bridge unavailable, no
   * tree, description miss, or bridge throw) so perceive() falls through to
   * vision — the same ladder as before the extraction.
   */
  async _perceiveViaA11y(args, startTime) {
    try {
      const a11yAvailable = await this._a11yBridge.isAvailable();
      if (!a11yAvailable) return null;

      const tree = await this._a11yBridge.snapshot({
        app: args.app,
        depth: 5,
        interactive: true,
      });
      if (!tree) return null;

      const elements = this._flattenTree(tree);
      // [PERCEPTION-GOVERNOR 2026-11-09] Lazy capture.
      // The a11y tree already answers everything this call can return
      // (elements, positions, refs). The old code captured a full-screen PNG
      // here and only ever exposed `screenshot: !!screenshot` — so every
      // perceive paid 200-600 ms + 1-4 MB of PNG for a boolean nobody read.
      // Capture now happens only when a later step genuinely needs pixels
      // (vision fallback / zoom crop), via the thunk below.
      const screenshot = null;

      // Update cache
      this._cache = {
        a11y: tree,
        screenshot,
        screenshotLoader: async () => {
          if (this._cache && this._cache.screenshot) return this._cache.screenshot;
          const shot = await this._safeScreenshot();
          if (this._cache) this._cache.screenshot = shot;
          return shot;
        },
        timestamp: Date.now(),
        elements,
      };

      // If looking for specific element, find it
      if (args.description) {
        const found = await this._a11yBridge.findElement(args.description, { app: args.app });
        if (found) {
          return {
            success: true,
            source: "a11y",
            element: this._formatElement(found),
            allElements: elements.length,
            cached: false,
            elapsed: Date.now() - startTime,
            message: `Found "${args.description}" via accessibility tree at (${found.position ? Math.round(found.position[0] + found.size[0] / 2) : "?"}, ${found.position ? Math.round(found.position[1] + found.size[1] / 2) : "?"})`,
          };
        }
        // Element not found in a11y — try vision fallback
      }

      const _a11yResult = {
        success: true,
        source: "a11y",
        elements: this._formatElementsForAI(elements),
        elementCount: elements.length,
        screenshot: !!screenshot,
        cached: false,
        elapsed: Date.now() - startTime,
        message: `Screen perceived: ${elements.length} interactive elements found via accessibility tree.`,
      };
      // [PERCEPTION-GOVERNOR] Publish this tree so the other lane (and the
      // next step) can read it without a second capture.
      perceptionGovernor.record({
        surface: "desktop",
        source: "a11y",
        key: args.app || "*",
        elements: elements.length,
        elapsedMs: Date.now() - startTime,
        payload: _a11yResult,
      });
      return _a11yResult;
    } catch (e) {
      this._logger.warn("[PerceptionRouter] A11y failed, trying vision:", e.message);
      return null;
    }
  }

  /**
   * Strategy 2: GPT-4o vision (slower, costs tokens, sees everything).
   * Always returns: every failure mode (capture failure, element not found,
   * vision throw) is answered here — it never falls through to screenshot-only.
   */
  async _perceiveViaVision(args, startTime) {
    // Declared outside the try so the catch can still report how many bytes of
    // screen the failing call was holding (P3-103).
    let capturedBytes = 0;
    try {
      const capture = await this._resolveCapture();
      const screenshot = capture.buffer;
      capturedBytes = screenshot ? screenshot.length : 0;
      if (!screenshot) {
        return {
          success: false,
          // [P3-71] Name the capture failure. The old message was "Cannot take
          // screenshot for vision analysis." with no reason, so the model
          // could not tell a permission problem from a 0-byte file.
          error: `Cannot take screenshot for vision analysis — ${capture.reason}. Fix the capture (take_screenshot shows the same reason) before retrying perceive.`,
          source: "none",
          elapsed: Date.now() - startTime,
        };
      }

      // If we have a description, find that specific element.
      // W106: use the TWO-STAGE locate when available (coarse labelled grid
      // -> crop + upscale -> fine labelled grid -> mapped back to original
      // space). This is the difference between GUESSING a coordinate on a
      // dense screenshot and actually zooming onto the right thing; the old
      // single-pass finder is why a sweep kept landing near the top-left of
      // the target rather than on it.
      if (args.description) {
        let result;
        if (typeof this._visionClient.locateWithZoom === "function") {
          // [P3-71] Always real bytes → real base64. `String(object)` was
          // reaching the provider as "[object Object]".
          const b64 = screenshot.toString("base64");
          result = await this._visionClient.locateWithZoom(b64, args.description, {});
        } else {
          result = await this._visionClient.findElement(screenshot, args.description);
        }

        // Update cache with vision data
        this._cache = {
          a11y: null,
          screenshot,
          timestamp: Date.now(),
          elements: result.elements || [],
        };

        if (result.found) {
          const sc = result.suggestedCapture || null;
          // [PERCEPTION-GOVERNOR] Count the pixel read. Vision results are not
          // cached as shared payloads (they carry zoom geometry a later step
          // must not silently inherit) — but the cost is now on the record.
          perceptionGovernor.record({
            surface: "desktop",
            source: "vision",
            key: args.app || "*",
            elements: result.elements ? result.elements.length : 0,
            elapsedMs: Date.now() - startTime,
          });
          return {
            success: true,
            source: "vision",
            element: result.element,
            confidence: result.confidence,
            // Two-stage telemetry: coarse pass + fine pass, so a caller can
            // see whether this came from a real zoom or a lucky guess.
            zoomed: !!result.zoomed,
            stages: result.stages || null,
            // Exact numbers to hand straight to take_screenshot({...}) for a
            // sharp, human-readable read of the located element.
            suggestedCapture: sc,
            allElements: result.elements ? result.elements.length : 0,
            cached: false,
            elapsed: Date.now() - startTime,
            message:
              `Found "${args.description}" via GPT-4o vision at (${result.element.x}, ${result.element.y})` +
              (result.zoomed ? " [two-stage zoom]" : " [single pass]") +
              (sc
                ? ` — sharpen it: take_screenshot({x: ${sc.x}, y: ${sc.y}, width: ${sc.width}, height: ${sc.height}, scale: 3})`
                : ""),
          };
        }

        return {
          success: false,
          source: "vision",
          error: `Element "${args.description}" not found via vision.`,
          elements: result.elements || [],
          elapsed: Date.now() - startTime,
        };
      }

      // No description — full screen analysis
      const analysis = await this._visionClient.analyzeScreenshot(screenshot);

      this._cache = {
        a11y: null,
        screenshot,
        timestamp: Date.now(),
        elements: analysis.elements || [],
      };

      perceptionGovernor.record({
        surface: "desktop",
        source: "vision",
        key: args.app || "*",
        elements: analysis.elements ? analysis.elements.length : 0,
        elapsedMs: Date.now() - startTime,
      });
      return {
        success: true,
        source: "vision",
        elements: analysis.elements,
        elementCount: analysis.elements ? analysis.elements.length : 0,
        description: analysis.description,
        cached: false,
        elapsed: Date.now() - startTime,
        message: `Screen perceived via GPT-4o vision: ${analysis.elements ? analysis.elements.length : 0} elements found.`,
      };
    } catch (e) {
      this._logger.warn("[PerceptionRouter] Vision failed:", errorText(e));
      return {
        success: false,
        error: `Vision analysis failed: ${describeVisionError(e, { imageBytes: capturedBytes, description: args.description })}`,
        source: "vision-error",
        elapsed: Date.now() - startTime,
      };
    }
  }

  /**
   * Strategy 3: screenshot only (no understanding) — both a11y and vision are
   * unavailable. A blind capture is the last rung of the ladder, not an error.
   */
  async _perceiveScreenshotOnly(args, startTime) {
    const screenshot = await this._safeScreenshot();
    // [PERCEPTION-GOVERNOR] A blind capture is the most expensive answer on the
    // ladder — it must be visible in telemetry, not silent.
    perceptionGovernor.record({
      surface: "desktop",
      source: "screenshot",
      key: args.app || "*",
      elements: 0,
      elapsedMs: Date.now() - startTime,
    });
    return {
      success: true,
      source: "screenshot-only",
      screenshot: !!screenshot,
      elementCount: 0,
      message:
        "Screen captured but no perception engine available (a11y + vision both unavailable). Use take_screenshot for raw image.",
      elapsed: Date.now() - startTime,
    };
  }

  // ── Invalidate cache (call after every action) ─────────────────────────

  invalidateCache() {
    this._actionCount++;
    this._cache.timestamp = 0; // Force refresh on next perceive
    // [PERCEPTION-GOVERNOR] Local cache AND the shared registry both drop — a
    // stale tree is worse than none, and the other lane must not inherit it.
    perceptionGovernor.invalidate("perception-router:invalidateCache");
  }

  // ── Get cached element by description ──────────────────────────────────

  async findCached(description) {
    if (!this._isCacheValid() || !this._cache.elements) return null;

    const descLower = description.toLowerCase();
    for (const el of this._cache.elements) {
      const label = (el.label || "").toLowerCase();
      const role = (el.role || "").toLowerCase();
      if (label.includes(descLower) || descLower.includes(label)) {
        return el;
      }
    }
    return null;
  }

  // ── Private methods ─────────────────────────────────────────────────────

  _isCacheValid() {
    return this._cache.timestamp > 0 && Date.now() - this._cache.timestamp < this._cacheTTL;
  }

  _fromCache(args) {
    if (args.description && this._cache.elements) {
      const found = this._cache.elements.find((el) => {
        const label = (el.label || "").toLowerCase();
        return label.includes(args.description.toLowerCase());
      });
      if (found) {
        return {
          success: true,
          source: "cache",
          element: this._formatElement(found),
          allElements: this._cache.elements.length,
          cached: true,
          elapsed: Date.now() - this._cache.timestamp,
          message: `Found "${args.description}" in cached screen context.`,
        };
      }
    }

    return {
      success: true,
      source: "cache",
      elements: this._formatElementsForAI(this._cache.elements || []),
      elementCount: (this._cache.elements || []).length,
      cached: true,
      elapsed: Date.now() - this._cache.timestamp,
      message: `Cached screen context: ${(this._cache.elements || []).length} elements.`,
    };
  }

  /**
   * [P3-71 2026-10-29 fleet audit] Resolve a capture result into RAW IMAGE BYTES.
   *
   * `takeScreenshot` is wired (tool-executor.js) to `ToolExecutor._takeScreenshot`,
   * which resolves a RESULT OBJECT — `{success, path, message}` or
   * `{success:false, error}` — and NEVER a Buffer, even though this constructor
   * documents `() => Promise<Buffer>`. The old `_safeScreenshot()` returned that
   * object verbatim, so `String(screenshot)` handed the vision API the literal
   * text `"[object Object]"` as base64.
   *
   * Fleet evidence (Brian, 2026-10-29T02:13:51Z + 02:13:59Z, two identical
   * calls 8s apart): `Vision analysis failed: HTTP 400 … You uploaded an
   * unsupported image`. Nothing in that message points at the capture layer, so
   * the model retried the same perception blind — the classic white turn. The
   * object is also truthy, so `screenshot: !!screenshot` reported a capture that
   * never produced a pixel.
   *
   * One normaliser here fixes every caller (locateWithZoom / findElement /
   * analyzeScreenshot) instead of trusting each to know the shape.
   *
   * @returns {{buffer: Buffer|null, reason: string|null}}
   */
  _captureToBuffer(capture) {
    const MAX_RAW_BYTES = 20 * 1024 * 1024; // vision APIs reject inline images over ~20MB
    const done = (buffer) => {
      if (!buffer || !buffer.length) return { buffer: null, reason: "the capture produced no bytes (0-byte image)" };
      if (buffer.length > MAX_RAW_BYTES)
        return {
          buffer: null,
          reason: `the capture is ${Math.round(buffer.length / 1048576)}MB — over the 20MB vision limit`,
        };
      return { buffer, reason: null };
    };

    if (capture === null || capture === undefined)
      return { buffer: null, reason: "the screenshot tool returned nothing" };
    if (Buffer.isBuffer(capture)) return done(capture);
    if (capture instanceof Uint8Array) return done(Buffer.from(capture));

    if (typeof capture === "string") {
      if (/^data:image\/[a-z+.-]+;base64,/i.test(capture)) {
        const raw = capture.slice(capture.indexOf(",") + 1);
        return done(Buffer.from(raw, "base64"));
      }
      // A real path that exists on disk. The path is data (whatever the capture
      // layer reported), not a caller-supplied filesystem primitive.
      if (fs.existsSync(capture)) {
        try {
          return done(fs.readFileSync(capture));
        } catch (e) {
          return { buffer: null, reason: `the capture file could not be read (${errorText(e)})` };
        }
      }
      // Already-encoded base64 (no filesystem hit, not path-shaped).
      if (!/[\\/]/.test(capture) && capture.length > 64) return done(Buffer.from(capture, "base64"));
      return { buffer: null, reason: `the capture path does not exist (${capture})` };
    }

    if (typeof capture === "object") {
      // Result-object shape from _takeScreenshot / _doTakeScreenshotRegion.
      if (capture.success === false)
        return { buffer: null, reason: `the capture failed: ${capture.error || capture.message || "no reason given"}` };
      for (const key of ["buffer", "image", "data", "b64", "base64"]) {
        if (capture[key]) return this._captureToBuffer(capture[key]);
      }
      for (const key of ["path", "filepath", "filePath", "file", "filename"]) {
        if (typeof capture[key] === "string" && capture[key]) return this._captureToBuffer(capture[key]);
      }
      return { buffer: null, reason: "the capture result carries no image path or bytes" };
    }

    return { buffer: null, reason: `the capture returned an unsupported ${typeof capture}` };
  }

  /**
   * Sniff the container so a non-image (or a mislabelled file) is named here
   * rather than bouncing back as an opaque provider 400.
   * @returns {string|null} 'png' | 'jpeg' | 'gif' | 'webp' | null
   */
  _imageKind(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "png";
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpeg";
    if (buffer.slice(0, 3).toString("ascii") === "GIF") return "gif";
    if (buffer.slice(0, 4).toString("ascii") === "RIFF" && buffer.slice(8, 12).toString("ascii") === "WEBP")
      return "webp";
    return null;
  }

  async _safeScreenshot() {
    if (!this._takeScreenshot) return null;
    try {
      const { buffer } = this._captureToBuffer(await this._takeScreenshot());
      return buffer;
    } catch {
      return null;
    }
  }

  /**
   * Like `_safeScreenshot()` but keeps the reason on failure, so callers can
   * return an actionable sentence instead of "Cannot take screenshot".
   * @returns {Promise<{buffer: Buffer|null, reason: string|null}>}
   */
  async _resolveCapture() {
    if (!this._takeScreenshot) return { buffer: null, reason: "no screenshot provider is wired for this agent" };
    try {
      const resolved = this._captureToBuffer(await this._takeScreenshot());
      if (!resolved.buffer) return resolved;
      const kind = this._imageKind(resolved.buffer);
      if (!kind)
        return {
          buffer: null,
          reason: `the capture is not a PNG/JPEG/GIF/WEBP image (first bytes \`${resolved.buffer
            .slice(0, 8)
            .toString("hex")}\`) — re-capture instead of re-analysing`,
        };
      return resolved;
    } catch (e) {
      return { buffer: null, reason: `the screenshot tool threw: ${errorText(e)}` };
    }
  }

  _flattenTree(node, depth = 0) {
    if (!node) return [];
    let elements = [];

    // Only include interactive elements
    const interactiveRoles = [
      "AXButton",
      "AXCheckBox",
      "AXRadioButton",
      "AXPopUpButton",
      "AXTextField",
      "AXTextArea",
      "AXSearchField",
      "AXSlider",
      "AXLink",
      "AXTabGroup",
      "AXMenuItem",
      "AXMenuBarItem",
      "AXComboBox",
      "AXDisclosureTriangle",
    ];

    if (interactiveRoles.includes(node.role) || depth === 0) {
      elements.push({
        ref: node.ref || "",
        role: node.role || "",
        label: node.label || "",
        value: node.value || "",
        position: node.position || null,
        size: node.size || null,
        enabled: node.enabled !== false,
        depth,
      });
    }

    if (node.children) {
      for (const child of node.children) {
        elements = elements.concat(this._flattenTree(child, depth + 1));
      }
    }

    return elements;
  }

  _formatElement(el) {
    const result = {
      role: el.role,
      label: el.label,
      ref: el.ref || undefined,
    };
    if (el.position && el.size) {
      result.x = Math.round(el.position[0] + el.size[0] / 2);
      result.y = Math.round(el.position[1] + el.size[1] / 2);
      result.width = Math.round(el.size[0]);
      result.height = Math.round(el.size[1]);
    }
    if (el.value) result.value = String(el.value).substring(0, 100);
    return result;
  }

  _formatElementsForAI(elements) {
    if (!elements || elements.length === 0) return [];

    return elements
      .filter((el) => el.role !== "AXWindow" && el.role !== "AXScrollArea" && el.role !== "AXGroup")
      .slice(0, 50) // Cap at 50 for LLM context
      .map((el, i) => {
        let desc = `${i + 1}. ${el.role}`;
        if (el.label) desc += ` "${el.label}"`;
        if (el.value) desc += ` = "${String(el.value).substring(0, 60)}"`;
        if (el.position && el.size) {
          desc += ` @(${Math.round(el.position[0] + el.size[0] / 2)},${Math.round(el.position[1] + el.size[1] / 2)})`;
        }
        return desc;
      });
  }
}

module.exports = { PerceptionRouter, describeVisionError };
