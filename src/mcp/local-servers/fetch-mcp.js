#!/usr/bin/env node
// fetch-mcp — zero-dependency MCP server (pure Node, JSON-RPC over stdio)
// Reads any http(s) URL and returns clean readable text. No SDK, no npm install.

const SERVER_INFO = { name: "fetch", version: "1.0.0" };

const TOOLS = [
  {
    name: "fetch_url",
    title: "Fetch URL",
    description: "Fetch any http(s) URL and return its content as clean readable text (HTML stripped, links preserved). Great for web pages, docs, and APIs.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The http(s) URL to fetch" },
        maxLength: { type: "number", description: "Max characters to return (default 20000)" },
        raw: { type: "boolean", description: "Return raw body instead of cleaned text" },
      },
      required: ["url"],
    },
  },
];

// ---- HTML → readable text (no deps) ----
function htmlToText(html) {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  s = s.replace(/<svg[\s\S]*?<\/svg>/gi, " ");
  s = s.replace(/<\/(p|div|section|article|header|footer|nav|aside|main|li|tr|h[1-6]|blockquote|pre|table|ul|ol)>/gi, "\n");
  s = s.replace(/<(br|hr)\s*\/?>/gi, "\n");
  s = s.replace(/<h1[^>]*>/gi, "\n# ").replace(/<h2[^>]*>/gi, "\n## ").replace(/<h3[^>]*>/gi, "\n### ");
  s = s.replace(/<li[^>]*>/gi, "• ");
  s = s.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, txt) => {
    const t = txt.replace(/<[^>]+>/g, "").trim();
    return t && href && !href.startsWith("#") ? `${t} (${href})` : (t || "");
  });
  s = s.replace(/<[^>]+>/g, " ");
  const ents = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&nbsp;": " ", "&mdash;": "—", "&ndash;": "–", "&hellip;": "…", "&copy;": "©", "&reg;": "®", "&trade;": "™" };
  s = s.replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(parseInt(d, 10)));
  s = s.replace(/&[a-z#0-9]+;/gi, (m) => ents[m.toLowerCase()] || " ");
  s = s.replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
  return s;
}

async function fetchUrl({ url, maxLength = 20000, raw = false }) {
  let response;
  try {
    response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(30000),
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) YOY-Fetch-MCP/1.0",
        Accept: "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.7",
      },
    });
  } catch (e) {
    return `Fetch failed: ${e.message}`;
  }
  const ct = response.headers.get("content-type") || "";
  // A body read failure used to be swallowed into "" and reported as a normal
  // 200 response with empty content -- the caller could not tell "no body" from
  // "transport died mid-body". Surface it instead of failing open.
  let body;
  try {
    body = await response.text();
  } catch (e) {
    return `URL: ${url}\nStatus: ${response.status} ${response.statusText}\nFetch failed while reading body: ${e.message}`;
  }
  if (!raw && (ct.includes("html") || /^\s*</.test(body))) body = htmlToText(body);
  const total = body.length;
  const truncated = body.length > maxLength;
  if (truncated) body = body.slice(0, maxLength);
  return [
    `URL: ${url}`,
    `Status: ${response.status} ${response.statusText}`,
    `Content-Type: ${ct || "unknown"}`,
    truncated ? `Content (truncated to ${maxLength} of ${total} chars):` : "Content:",
    "",
    body,
  ].join("\n");
}

async function callTool(name, args) {
  if (name === "fetch_url") return fetchUrl(args || {});
  throw new Error(`Unknown tool: ${name}`);
}

// ---- JSON-RPC stdio loop ----
// Harness is owned by stdio-rpc-server (single owner). This file states only
// what makes it different: SERVER_INFO, TOOLS, callTool.
require("./stdio-rpc-server").serve({ serverInfo: SERVER_INFO, tools: TOOLS, callTool });
