/**
 * reader-shared.js — single owner for the readers' direct-fetch + HTML-to-text.
 * ROOT CAUSE: jina-reader.js and urltomarkdown-reader.js each held a
 * byte-identical copy (47 dup lines), so the 12000-char ceiling, the entity
 * table and the binary guard had to be edited twice. The fetch impl is INJECTED
 * because a dynamic import from another module bypasses vi.mock("node-fetch")
 * (safe-fetch.js documents it; p214 asserts each caller keeps its own wrap).
 */
const MAX_BODY_CHARS = 12000;
const MIN_BODY_CHARS = 50;

async function directFetch(fetchImpl, url, { timeout = 12000 } = {}) {
  // Direct fetch — works in China for Chinese-hosted sites; no external relay.
  try {
    const resp = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeout),
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        Accept: "text/html,application/xhtml+xml,text/plain,*/*",
      },
      redirect: "follow",
    });
    if (!resp.ok) return { success: false, error: "Direct HTTP " + resp.status };
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("image/") || ct.includes("video/") || ct.includes("audio/"))
      return { success: false, error: "Binary content type: " + ct };
    let body = await resp.text();
    if (!body || body.length < MIN_BODY_CHARS)
      return { success: false, error: "Direct fetch returned empty body" };
    if (ct.includes("html") || /^<!doctype html|^<html/i.test(body.slice(0, 200))) body = htmlToText(body);
    let title = "";
    const tm = body.match(/^# (.+)$/m);
    if (tm) title = tm[1].trim();
    if (body.length > MAX_BODY_CHARS) body = body.substring(0, MAX_BODY_CHARS);
    return { success: true, content: body, title, via: "direct" };
  } catch (e) {
    return { success: false, error: "Direct fetch failed: " + e.message };
  }
}

function htmlToText(html) {
  let t = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const tm = t.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = tm ? tm[1].trim() : "";
  t = t.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n\n").replace(/<\/h[1-6]>/gi, "\n\n");
  t = t.replace(/<[^>]+>/g, " ");
  t = t
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  t = t.replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
  return (title ? "# " + title + "\n\n" : "") + t;
}

module.exports = { directFetch, htmlToText, MAX_BODY_CHARS, MIN_BODY_CHARS };
