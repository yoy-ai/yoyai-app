// api-error-dump.js — capture a FULL 400 payload when a provider rejects a turn.
//
// WHY (2026-11-12, Fay "bad request"): the app logged AI_APICallError but the
// logger truncates each line at ~8 KB, so requestBodyValues was always cut
// mid-messages and the provider's responseBody (the actual reason!) was never
// written anywhere. Every diagnosis had to be reconstructed by hand-replaying
// the API — expensive and indirect.
//
// This writes the complete request + response to <logsDir>/api-400-<ts>.json
// exactly once per failing turn, and only for 4xx (the interesting class).
// Never throws: a diagnostic must never break the run it is describing.

const fs = require("fs");
const path = require("path");

const MAX_DUMP_BYTES = 12 * 1024 * 1024; // 12 MB ceiling — a huge history is still bounded

function shouldDump(err) {
  if (!err) return false;
  const status = err.statusCode || err.status || (err.cause && err.cause.statusCode);
  if (typeof status === "number") {
    // 408/429 are transient (timeout / rate limit) — they say nothing about the
    // payload we sent, so dumping them would only add noise.
    if (status === 408 || status === 429) return false;
    if (status >= 400 && status < 500) return true;
  }
  const msg = String(err.message || "");
  return /bad request|invalid_request/i.test(msg);
}

function dumpApiError(err, streamArgs, logsDir) {
  try {
    if (!shouldDump(err)) return null;
    const dir = logsDir || path.join(process.cwd(), "system", "logs");
    fs.mkdirSync(dir, { recursive: true });

    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(dir, `api-400-${ts}.json`);

    const payload = {
      capturedAt: new Date().toISOString(),
      status: err.statusCode || err.status || null,
      message: String(err.message || "").slice(0, 4000),
      responseBody: err.responseBody || err.cause?.responseBody || null,
      url: err.url || null,
      requestBodyValues: err.requestBodyValues || null,
      // what WE sent (SDK args), so ordering/shape can be inspected directly
      sentMessages: streamArgs && streamArgs.messages ? streamArgs.messages : null,
      sentTools: streamArgs && streamArgs.tools ? Object.keys(streamArgs.tools) : null,
      sentParams: streamArgs
        ? {
            model: streamArgs.model && (streamArgs.model.modelId || streamArgs.model),
            maxTokens: streamArgs.maxTokens,
            temperature: streamArgs.temperature,
            maxRetries: streamArgs.maxRetries,
          }
        : null,
    };

    let json = JSON.stringify(payload, null, 1);
    if (json.length > MAX_DUMP_BYTES) {
      json = json.slice(0, MAX_DUMP_BYTES) + "\n...TRUNCATED AT 12MB...";
    }
    fs.writeFileSync(file, json);

    // keep only the last 5 dumps so this can never fill a disk
    try {
      const all = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith("api-400-") && f.endsWith(".json"))
        .sort();
      for (const old of all.slice(0, Math.max(0, all.length - 5))) {
        fs.unlinkSync(path.join(dir, old));
      }
    } catch (_) {
      /* pruning is best-effort */
    }
    return file;
  } catch (_) {
    return null; // diagnostics must never break the run
  }
}

module.exports = { dumpApiError, shouldDump };
