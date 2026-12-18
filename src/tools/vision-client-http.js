// ── Vision client HTTP transport + response parsing ──────────────
// Extracted from vision-client.js (AME u307). The method block below is
// BYTE-VERBATIM from the host class body; the host grafts these onto
// VisionClient.prototype via Object.getOwnPropertyDescriptors, so `this`
// binding and behaviour are identical.

const https = require("https");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { parseExternalJson } = require("../runtime/safe-json");

// W58: a provider HTTP body is external input — a gateway HTML error page or a
// truncated stream used to surface as a bare SyntaxError from deep in the
// client. Label it so the failure names the provider boundary.
function parseProviderResponse(body, label) {
  return parseExternalJson(body, `vision-client:${label}`);
}

// [LaneB 2026-11-09] 2xx bodies / JSON-ish responses that fail to parse used
// to degrade SILENTLY (raw string / { raw }). Count + warn once per process;
// the fail-open parsing contracts are UNCHANGED. Counters stay module-private
// because the host grafts this prototype verbatim.
const laneBCounters = { nonJson2xxBody: 0, unparseableJsonish: 0, registryModelFallback: 0 };

// [W1110 A126] Wire-id resolution used to fail SILENTLY. The registry maps a
// UI model id to the exact wire id a provider expects (deepseek-v4.1-flash ->
// deepseek-flash). When that lookup threw — or simply carried no `apiName` —
// the raw UI id went out on the wire and the provider answered HTTP 400 on
// EVERY perception turn, with nothing in the logs connecting the 400 to the
// lookup. The fallback itself is intentional and stays byte-identical; it just
// leaves a bounded (once per process) trail now. Counters stay module-private
// because the host grafts this prototype verbatim.
const noteRegistryModelFallback = (kind, err) => {
  laneBCounters.registryModelFallback++;
  if (globalThis.__yoyVisionRegistryFbWarned) return;
  globalThis.__yoyVisionRegistryFbWarned = true;
  console.warn(
    `[VisionHTTP] ⚠️ registry wire-id unresolved (${kind}) — sending client model id as-is:`,
    (err && err.message) || err || "(finder returned no apiName)",
  );
};

class VisionClientHttpMethods {
  /**
   * OpenAI-compatible vision call (OpenAI, Z.AI, and any OpenAI-compatible endpoint)
   */
  async _callOpenAIVision(prompt, imageBase64, imageMime = null) {
    // ONLY TRUTH: registry apiName = exact wire id the provider API expects
    // (UI id may differ, e.g. deepseek-v4.1-flash -> deepseek-flash)
    let wireModel = this._model;
    try {
      const rl = require("../ai/registry-loader");
      if (rl && typeof rl.findModel === "function") {
        const e = rl.findModel(this._model);
        if (e && typeof e.apiName === "string" && e.apiName) wireModel = e.apiName;
        else noteRegistryModelFallback("no_apiName");
      }
    } catch (e) {
      // Expected: registry-loader is optional (absent in stripped builds) and an
      // unknown UI id is not an error — the fallback below is intentional and
      // non-fatal, but it now leaves the bounded trail above instead of dying here.
      noteRegistryModelFallback("loader_threw", e);
    }
    const buildBody = (params) =>
      JSON.stringify({
        model: wireModel,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              {
                type: "image_url",
                image_url: { url: `data:${imageMime || "image/png"};base64,${imageBase64}` },
              },
            ],
          },
        ],
        ...params,
      });

    const url = new URL(`${this._baseUrl}/chat/completions`);
    // [P3-77 2026-10-29 fleet audit] The vision call hardcoded `max_tokens`, but
    // the newest OpenAI-family wire models reject it outright:
    //   HTTP 400 "Unsupported parameter: 'max_tokens' is not supported with this
    //   model. Use 'max_completion_tokens' instead."
    // That is not a retryable user error — the whole perception turn died on a
    // parameter NAME, and every later screenshot paid it again. Repair the
    // payload from the provider's own 400 and remember the answer per client.
    let params = { temperature: 0.1 };
    params[this._tokenParamKey()] = this._maxTokens;
    let response = null;
    for (let attempt = 0; ; attempt++) {
      try {
        response = await this._httpsRequest(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this._apiKey}`,
          },
          body: buildBody(params),
        });
        break;
      } catch (e) {
        const repaired = attempt < 2 ? this._repairPayloadFromError(e, params) : null;
        if (!repaired) throw e;
        params = repaired;
      }
    }

    const data = typeof response === "string" ? parseProviderResponse(response, "openai") : response;
    const content = data.choices?.[0]?.message?.content;
    if (Array.isArray(content)) {
      return content.map((c) => c.text || "").join("");
    }
    return content || "";
  }

  /**
   * Google Gemini vision call
   */
  async _callGoogleVision(prompt, imageBase64, imageMime = null) {
    // CRITICAL FIX: Validate model belongs to Google — prevent cross-provider contamination
    const _googleVisionModels = ["gemini-1.5", "gemini-2.0", "gemini-2.5", "gemini-pro", "gemini-flash"];
    const model = (this._model && _googleVisionModels.some(function(k) { return this._model.toLowerCase().includes(k); }, this)) ? this._model : "gemini-2.0-flash";
    const body = JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inlineData: { mimeType: imageMime || "image/png", data: imageBase64 } },
          ],
        },
      ],
      generationConfig: { maxOutputTokens: this._maxTokens, temperature: 0.1 },
    });

    const url = new URL(`${this._baseUrl}/models/${model}:generateContent`);
    url.searchParams.set("key", this._apiKey);

    const response = await this._httpsRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

    const data = typeof response === "string" ? parseProviderResponse(response, "google") : response;
    const parts = data.candidates?.[0]?.content?.parts || [];
    return parts.map((p) => p.text || "").join("");
  }

  // ── Private: HTTP helper ───────────────────────────────────────────────

  _httpsRequest(url, opts) {
    return new Promise((resolve, reject) => {
      const urlObj = typeof url === "string" ? new URL(url) : url;
      const reqOpts = {
        hostname: urlObj.hostname,
        port: urlObj.port || 443,
        path: urlObj.pathname + urlObj.search,
        method: opts.method || "POST",
        headers: {
          ...opts.headers,
          "Content-Length": Buffer.byteLength(opts.body || ""),
        },
      };

      const req = https.request(reqOpts, (res) => {
        let raw = "";
        res.on("data", (d) => {
          raw += d;
        });
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(raw));
            } catch (e) {
              // [LaneB 2026-11-09] a 2xx body that isn't JSON (gateway HTML,
              // truncated stream) used to resolve raw SILENTLY. Count + warn
              // once; raw-string fail-open contract UNCHANGED.
              laneBCounters.nonJson2xxBody++;
              if (!globalThis.__yoyVisionNonJson2xxWarned) {
                globalThis.__yoyVisionNonJson2xxWarned = true;
                console.warn("[VisionHTTP] ⚠️ 2xx body is not JSON — resolving raw string:", (e && e.message) || e);
              }
              resolve(raw);
            }
          } else {
            reject(
              new Error(`HTTP ${res.statusCode}: ${raw.substring(0, 200)}`),
            );
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(this._timeout, () => {
        req.destroy(new Error("Vision request timed out"));
      });
      if (opts.body) req.write(opts.body);
      req.end();
    });
  }

  // ── Private: Image helpers ─────────────────────────────────────────────

  _prepareImage(screenshot) {
    // D08-F001: guard payload size + unreadable paths.
    // Vision APIs reject inline images above ~20MB (OpenAI/Gemini), and an
    // unreadable path (directory/permission) made the bare readFileSync THROW —
    // crashing findElement()/describeImage() instead of returning the null
    // "could not process" signal their callers already handle.
    const MAX_RAW_BYTES = 20 * 1024 * 1024; // 20MB raw
    const tooBig = (bytes) => bytes > MAX_RAW_BYTES;

    if (Buffer.isBuffer(screenshot)) {
      if (tooBig(screenshot.length)) {
        this._logger.warn?.(`[VisionClient] Image too large (${screenshot.length} bytes) — skipping`);
        return null;
      }
      return screenshot.toString("base64");
    }
    if (typeof screenshot === "string") {
      if (fs.existsSync(screenshot)) {
        try {
          const buf = fs.readFileSync(screenshot);
          if (tooBig(buf.length)) {
            this._logger.warn?.(`[VisionClient] Image file too large (${buf.length} bytes) — skipping`);
            return null;
          }
          return buf.toString("base64");
        } catch (e) {
          this._logger.warn?.("[VisionClient] Could not read image file:", e.message);
          return null;
        }
      }
      // Not a path — treated as an already-encoded base64 string. Guard its
      // implied raw size (base64 is ~4/3 of raw) before passing it upstream.
      if (tooBig(Math.floor(screenshot.length * 0.75))) {
        this._logger.warn?.("[VisionClient] Base64 image too large — skipping");
        return null;
      }
      return screenshot;
    }
    return null;
  }

  // ── Private: Response parsing ──────────────────────────────────────────

  _parseJsonResponse(text) {
    if (!text) return {};
    const cleaned = text
      .replace(/```json\s*/gi, "")
      .replace(/```\s*/g, "")
      .trim();
    try {
      return JSON.parse(cleaned);
    } catch (e) {
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          return JSON.parse(match[0]);
        } catch (e2) {
          // [LaneB 2026-11-09] brace-recovery failed too — this used to be a
          // silent give-up returning { raw }. Count + warn once; the { raw }
          // fail-open return is UNCHANGED.
          laneBCounters.unparseableJsonish++;
          if (!globalThis.__yoyVisionParseGiveUpWarned) {
            globalThis.__yoyVisionParseGiveUpWarned = true;
            console.warn("[VisionHTTP] ⚠️ response looked JSON-ish but wouldn't parse — returning { raw }:", (e2 && e2.message) || e2);
          }
        }
      }
      return { raw: text };
    }
  }

  _parseElementResponse(text) {
    const parsed = this._parseJsonResponse(text);
    return {
      found: parsed.found !== undefined ? parsed.found : false,
      element: parsed.element || null,
      elements: parsed.elements || [],
      confidence: parsed.confidence || 0,
      description: parsed.description || "",
    };
  }
}

// [LaneB 2026-11-09] test seams for pin tests (additive, no behaviour change).
module.exports = VisionClientHttpMethods.prototype;
module.exports.__getLaneBCountersForTest = () => ({ ...laneBCounters });
module.exports.__setLaneBCountersForTest = (c) => { Object.assign(laneBCounters, c); };
