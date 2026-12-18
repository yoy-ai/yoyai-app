/**
 * fetch-og-handler.js — Open Graph link-preview IPC handler
 * Carved from tts-stt-utility-handlers.js (C640 monster-clearance).
 * Handler body byte-verbatim; channel name unchanged (preload unaffected).
 */

function register(ipcMain) {
  // ── LINK PREVIEW ─ fetch Open Graph metadata for URL preview cards ──
  ipcMain.handle("fetch-og", async (event, url) => {
    try {
      const https = require("https");
      const http = require("http");

      // Limit OG fetches to safe HTTP(S) URLs only
      if (!/^https?:\/\//i.test(url)) return null;

      const parsedUrl = new URL(url);
      // NEVER fetch private/LAN/loopback IPs — chat links can carry stale LAN
      // addresses after a router re-DHCP; fetching them just errors out.
      const host = parsedUrl.hostname;
      const isPrivate =
        /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|169\.254\.)/.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
        host === "::1" ||
        host === "[::1]" ||
        host.endsWith(".local");
      if (isPrivate) return null;
      // [Link-Preview Fix] Reject mangled hostnames (backticks/CJK punctuation
      // glued onto URLs from chat text produce xn-- punycode garbage that
      // hits DNS as invalid hosts — e.g. mcp.calendly.xn--com`...). A valid
      // hostname only ever contains ASCII letters, digits, dots, hyphens, underscores.
      if (!/^[a-z0-9._-]+$/i.test(parsedUrl.hostname)) return null;
      const lib = parsedUrl.protocol === "https:" ? https : http;
      const favicon = `https://www.google.com/s2/favicons?domain=${parsedUrl.hostname}&sz=32`;

      // ONE body collector for direct + redirect responses (was two byte-identical mechanisms)
      const collectBody = (res) =>
        new Promise((resolve) => {
          let data = "";
          res.on("data", (c) => {
            data += c;
            if (data.length > 32000) res.destroy();
          });
          res.on("end", () => resolve(data));
        });
      const ogHeaders = {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      };

      // ONE owner for GET request options — direct + redirect were two byte-shaped copies
      const getOptions = (u) => ({
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers: ogHeaders,
        timeout: 8000,
      });
      const rawHtml = await new Promise((resolve, reject) => {
        const req = lib.get(getOptions(parsedUrl), (res) => {
          // Follow single redirect
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            const redirectUrl = res.headers.location.startsWith("http")
              ? res.headers.location
              : `${parsedUrl.protocol}//${parsedUrl.hostname}${res.headers.location}`;
            const rParsed = new URL(redirectUrl);
            (redirectUrl.startsWith("https") ? https : http)
              .get(getOptions(rParsed), (rRes) => resolve(collectBody(rRes)))
              .on("error", reject);
            return;
          }
          resolve(collectBody(res));
        });
        req.on("error", reject);
        req.on("timeout", () => {
          req.destroy();
          reject(new Error("OG fetch timeout"));
        });
      });

      // Extract OG / meta tags
      const get = (patterns) => {
        for (const p of patterns) {
          const m = rawHtml.match(p);
          if (m?.[1]) return m[1].trim();
        }
        return "";
      };
      const title = get([
        /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
        /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i,
        /<title[^>]*>([^<]+)<\/title>/i,
      ]);
      const description = get([
        /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i,
        /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i,
        /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i,
        /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i,
      ]);
      const image = get([
        /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
        /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i,
      ]);

      const decodeEntities = (s) =>
        s
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&#39;/g, "'")
          .replace(/&quot;/g, '"');

      return {
        title: decodeEntities(title),
        description: decodeEntities(description),
        image: decodeEntities(image),
        favicon,
        url: parsedUrl.href, // og-cards render og.url AND og.domain together
        domain: parsedUrl.hostname,
      };
    } catch (err) {
      console.error("[Fetch-OG] Error:", err.message);
      return null;
    }
  });
}

module.exports = { register };
