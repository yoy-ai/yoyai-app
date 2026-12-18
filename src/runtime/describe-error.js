// describe-error.js — ONE owner for rendering provider/turn errors.
//
// WHY (2026-11-21, launch debt row 27.0): 285 log lines read exactly
// `data: { error: [Object] }` — the error was stringified one level too
// shallow (util.inspect depth-2 renders the nested error object as
// `[Object]`), so every one of those lines lost the root cause, right next
// to the 429/billing errors we could not diagnose. The raw-HTTP provider
// lane then FLATTENED the envelope to a bare `data.error?.message` string
// before throwing, dropping name/status/provider/model/request-id.
//
// Contract (launch row): always renders name, message, statusCode, provider,
// model, and request id when present; never `[Object]`; never throws.
// Accepted shapes: AI_APICallError-like objects, plain Error, strings,
// provider envelopes `{ response, data }` / `{ error: {...} }`, null.

const MAX_MSG = 600; // bounded log line — a 12 KB provider body must not flood the sink

function _str(v, max) {
  if (v === undefined || v === null) return null;
  const s = typeof v === "string" ? v : String(v);
  return s.length > max ? s.slice(0, max) + "…" : s;
}

// _ctxPrefix — the `[status=… provider=… model=…]` head for SHAPES THAT CARRY
// NO ERROR OBJECT (strings/holes). Extracted so the context formatting is
// shared instead of duplicated inside describeError's hot path.
function _ctxPrefix(c) {
  const parts = [];
  if (typeof c.status === "number") parts.push(`status=${c.status}`);
  const cprovider = _str(c.provider, 40);
  if (cprovider) parts.push(`provider=${cprovider}`);
  const cmodel = _str(c.model && (c.model.modelId || c.model), 80);
  if (cmodel) parts.push(`model=${cmodel}`);
  return parts.length ? `[${parts.join(" ")}]` : "";
}

// _describeEmpty — strings/holes still carry the turn's provider/model/status
// context; the row requires it for EVERY shape, not just Error objects.
function _describeEmpty(e, c) {
  const head = _ctxPrefix(c);
  const s = _str(e || "[no error]", MAX_MSG);
  return (head ? `${head} ${s}` : s).trim();
}

function describeError(err, ctx) {
  try {
    const c = ctx || {};
    // unwrap one level: provider envelopes nest the payload under `error`/`data`
    let e = err;
    if (e && typeof e === "object" && !(e instanceof Error) && !e.message && !e.name) {
      if (e.error && typeof e.error === "object") e = e.error;
      else if (e.data && typeof e.data === "object" && e.data.error) e = e.data.error;
    }

    if (typeof e === "string" || e === null || e === undefined) {
      return _describeEmpty(e, c);
    }

    const parts = [];
    const name = _str(e.name, 80);
    if (name && name !== "Error") parts.push(name);
    const status = e.statusCode || e.status || (e.response && e.response.status) || c.status;
    if (typeof status === "number") parts.push(`status=${status}`);

    const provider = _str(c.provider ?? e.provider, 40);
    if (provider) parts.push(`provider=${provider}`);
    const model = _str(c.model && (c.model.modelId || c.model), 80) || _str(e.model, 80);
    if (model) parts.push(`model=${model}`);
    const reqId = _str(e.requestId || e.request_id || (e.headers && e.headers["x-request-id"]), 120);
    if (reqId) parts.push(`reqId=${reqId}`);

    const msg = _str(e.message, MAX_MSG);
    const head = parts.length ? `[${parts.join(" ")}]` : "";
    return (msg ? `${head} ${msg}` : head || "[unknown error]").trim();
  } catch (_never) {
    // a diagnostic must never break the run it is describing
    return "[describeError failed]";
  }
}

// providerError — build the Error the engine THROWS on `!response.ok`.
// Message is describeError output (human/log-readable, never `[Object]`);
// statusCode/provider/model/requestId ride ON the object so failover and
// api-error-dump keep their machine-readable fields (no classification loss
// vs the old bare-message throw, which carried none of them).
function providerError(data, ctx) {
  const c = ctx || {};
  const err = new Error(describeError(data, c));
  // The rendered message is human/log-readable, but it is NOT the whole truth:
  // a GLM quota death arrives as HTTP 429 with the machine code in the body
  // ({"error":{"code":1310}}) while the transport message degrades to
  // "429 status code (no body)". Dropping the payload here left every downstream
  // classifier (failover.classifyError) unable to tell a drained account from a
  // transient rate limit — it retried the dead key instead of failing over.
  // Keep the envelope addressable as a machine field; the message is unchanged.
  if (data !== undefined && data !== null) err.body = data;
  if (typeof c.status === "number") err.statusCode = c.status;
  if (c.provider) err.provider = c.provider;
  const model = c.model && (c.model.modelId || c.model);
  if (model) err.model = model;
  const reqId = (data && (data.error?.request_id || data.request_id || data.requestId)) || c.requestId;
  if (reqId) err.requestId = String(reqId);
  return err;
}

module.exports = { describeError, providerError };
