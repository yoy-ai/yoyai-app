// merge-provider-options.js — extracted from agent.js static _mergeProviderOptions (AME C254 knife-X).
// Merge rule: cache options and thinking options share ONE providerOptions bag in SDK v6.
// Direct assignment (old line: streamArgs.providerOptions = providerOptions) silently dropped
// cache flags whenever thinking was active — merge preserves both. Pure function, zero deps.
function mergeProviderOptions(cacheOpts, thinkingOpts) {
  const c = cacheOpts || {};
  const t = thinkingOpts || {};
  // Same provider key present in both (e.g. openai cache + openai thinking)?
  // Shallow-merge those sub-objects too, else thinking replaces cache keys.
  const out = {};
  for (const k of new Set([...Object.keys(c), ...Object.keys(t)])) {
    out[k] = { ...(c[k] || {}), ...(t[k] || {}) };
  }
  return Object.keys(out).length ? out : undefined;
}

module.exports = { mergeProviderOptions };
