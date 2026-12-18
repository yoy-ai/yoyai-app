/**
 * turndown-extractor.js — YOY Local HTML-to-Markdown Extractor
 *
 * Replaces Jina Reader dependency for web content extraction.
 * Pipeline: Readability (article extraction) → Turndown (HTML→Markdown)
 *
 * Zero external API calls. Zero privacy risk. ~94KB total deps.
 *
 * License: MIT (turndown) + Apache 2.0 (Readability)
 */

const TurndownService = require("turndown");
const { gfm } = require("turndown-plugin-gfm");

// ── Singleton Turndown instance ───────────────────────────────────────────────
let _td = null;

function getTurndown() {
  if (_td) return _td;
  _td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    strongDelimiter: "**",
    linkStyle: "inlined",
  });

  // GFM plugin: proper tables, strikethrough, task lists
  _td.use(gfm);

  // Custom rule: remove script/style/noscript tags entirely
  _td.remove(["script", "style", "noscript", "iframe", "nav", "footer"]);

  // Custom rule: preserve <pre><code> blocks with language detection
  _td.addRule("fencedCodeBlock", {
    filter: (node) => (
        node.nodeName === "PRE" &&
        node.firstChild &&
        node.firstChild.nodeName === "CODE"
      ),
    replacement: (content, node) => {
      const code = node.firstChild;
      const className = code.getAttribute("class") || "";
      const langMatch = className.match(/language-(\w+)/);
      const lang = langMatch ? langMatch[1] : "";
      const codeText = code.textContent.replace(/\n$/, "");
      return "\n\n```" + lang + "\n" + codeText + "\n```\n\n";
    },
  });

  return _td;
}

/**
 * Convert raw HTML to clean Markdown using Turndown only (no Readability).
 * Use for simple pages or when Readability is not available.
 *
 * @param {string} html — Raw HTML string
 * @param {object} opts — { maxChars: 12000 }
 * @returns {{ success: boolean, markdown: string, title: string }}
 */
function convertHTML(html, opts = {}) {
  const maxChars = opts.maxChars || 12000;
  if (!html || html.length < 50) {
    return { success: false, markdown: "", title: "" };
  }

  try {
    const td = getTurndown();
    let markdown = td.turndown(html);

    // Extract title from first H1
    let title = "";
    const titleMatch = markdown.match(/^#\s+(.+)$/m);
    if (titleMatch) title = titleMatch[1].trim();

    if (markdown.length > maxChars) {
      markdown = markdown.substring(0, maxChars) + "\n\n...[truncated]";
    }

    return { success: true, markdown, title };
  } catch (e) {
    return { success: false, markdown: "", title: "", error: e.message };
  }
}

/**
 * Full extraction pipeline: Readability → Turndown → fallback.
 *
 * Uses Mozilla Readability to extract the main article content (strips ads,
 * nav, sidebars, cookie banners), then converts the clean HTML to proper
 * Markdown via Turndown (preserves tables, code blocks, lists, links).
 *
 * @param {string} html — Raw HTML from fetch
 * @param {string} url — Source URL (for Readability link resolution)
 * @param {object} opts — { maxChars: 12000 }
 * @returns {{ success: boolean, markdown: string, title: string, method: string }}
 */
function extractFromHTML(html, url, opts = {}) {
  const maxChars = opts.maxChars || 12000;

  if (!html || html.length < 50) {
    return { success: false, markdown: "", title: "", method: "none" };
  }

  let title = "";
  let markdown = "";
  let method = "";

  // ── Step 1: Try Readability + Turndown (best quality) ────────────────────
  try {
    let JSDOM, Readability;
    try {
      const jsdomModule = require("jsdom");
      JSDOM = jsdomModule.JSDOM;
      Readability = require("@mozilla/readability").Readability;
    } catch {
      // jsdom/Readability not available — skip to Turndown-only
      throw new Error("jsdom not available");
    }

    const dom = new JSDOM(html, { url });
    const reader = new Readability(dom.window.document);
    const article = reader.parse();

    if (article) {
      // Use article.content (clean HTML) → Turndown → proper Markdown
      if (article.content && article.content.length > 100) {
        const td = getTurndown();
        markdown = td.turndown(article.content);
        title = article.title || "";
        method = "readability+turndown";
      } else if (article.textContent && article.textContent.length > 100) {
        // Readability extracted text but no HTML — use as-is
        markdown = article.textContent.replace(/\n{3,}/g, "\n\n").trim();
        title = article.title || "";
        method = "readability-text";
      }
    }
  } catch {
    // Readability failed — expected, non-fatal: fallback to Turndown-only on raw HTML (degradation step 2/3)
  }

  // ── Step 2: Turndown-only fallback (no Readability) ──────────────────────
  if (!markdown || markdown.length < 200) {
    try {
      const td = getTurndown();
      // Strip obvious junk before conversion
      const cleanHTML = html
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<style[\s\S]*?<\/style>/gi, "")
        .replace(/<nav[\s\S]*?<\/nav>/gi, "")
        .replace(/<footer[\s\S]*?<\/footer>/gi, "")
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
        .replace(/<!--[\s\S]*?-->/g, "");

      markdown = td.turndown(cleanHTML);
      method = "turndown-only";

      // Extract title from <title> tag if not already set
      if (!title) {
        const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
        title = titleMatch ? titleMatch[1].trim() : "";
      }
    } catch {
      // Turndown also failed — expected, non-fatal: final fallback to basic tag stripping (degradation step 3/3)
    }
  }

  // ── Step 3: Last resort — basic tag stripping ────────────────────────────
  if (!markdown || markdown.length < 100) {
    markdown = html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    method = "tag-strip";
  }

  // ── Truncate ─────────────────────────────────────────────────────────────
  if (markdown.length > maxChars) {
    markdown = markdown.substring(0, maxChars) + "\n\n...[truncated]";
  }

  if (!title) {
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    title = titleMatch ? titleMatch[1].trim() : "";
  }

  return {
    success: markdown.length > 50,
    markdown,
    title,
    method,
  };
}

module.exports = {
  extractFromHTML,
  };
