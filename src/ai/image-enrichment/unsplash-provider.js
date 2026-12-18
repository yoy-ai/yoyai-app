"use strict";

// Unsplash fallback provider family. Dependencies are injected by the facade so
// provider behavior remains explicit and testable.
module.exports = function createUnsplashProvider({ https, fs, path, CFG }) {
  const os = require("os");
  function resolveUnsplashKey() {
    if (process.env.UNSPLASH_ACCESS_KEY) return process.env.UNSPLASH_ACCESS_KEY;
    try {
      // Key-file fallback: a generic per-user location only.
      const p = path.join(os.homedir(), ".config", "yoy", ".env.unsplash");
      if (fs.existsSync(p)) {
        return (fs.readFileSync(p, "utf8").match(/UNSPLASH_ACCESS_KEY=(\S+)/) || [])[1] || null;
      }
    } catch (e) {
      // [LaneB 2026-11-09] unreadable key file ≠ "no key" — surface once.
      // Fail-open: returns null → provider skipped gracefully (unchanged).
      console.warn("[Unsplash] ⚠️ key file unreadable:", e && e.message);
    }
    return null;
  }

  // Unsplash search → normalized to Pixabay-like hit shape (webformatURL etc.)
  function search(key, query) {
    const url =
      "https://api.unsplash.com/search/photos?client_id=" +
      encodeURIComponent(key) +
      "&query=" +
      encodeURIComponent(query) +
      "&per_page=" +
      CFG.CANDIDATES +
      "&orientation=landscape&content_filter=high";
    return new Promise((resolve) => {
      const req = https.get(url, { timeout: CFG.TIMEOUT_MS }, (res) => {
        let buf = "";
        res.on("data", (c) => (buf += c));
        res.on("end", () => {
          try {
            const d = JSON.parse(buf);
            const hits = (d.results || []).map((r) => ({
              webformatURL: r.urls?.regular,
              previewURL: r.urls?.thumb,
              pageURL: r.links?.html,
              dlLocation: r.links?.download_location,
              user: r.user?.name,
              imageWidth: r.width,
              imageHeight: r.height,
              favorites: r.likes || 0,
              tags: r.alt_description || "",
              _provider: "unsplash",
            }));
            resolve({ hits });
          } catch {
            resolve(null);
          }
        });
      });
      req.on("timeout", () => {
        req.destroy();
        resolve(null);
      });
      req.on("error", () => resolve(null));
    });
  }

  // U4 test seam: tests assert the injected https is actually wired in.
  return { resolveUnsplashKey, search, _httpsRef: () => https };
};
