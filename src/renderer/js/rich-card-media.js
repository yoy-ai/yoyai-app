// Rich Card + Media Viewer + Attachment Handlers — extracted from index.html Block 1a
// Functions: addRichCard -> rich-card-add-family.js [C580]; initDragDrop +
// paste handler + pendingAttachments -> rich-card-dragdrop-family.js [C582];
// pickAttachment/handleFilePick/normalizeAttachmentForYOY/showAttachmentPreview
// -> rich-card-attachment-family.js. Remaining here: openMediaViewer,
// preprocessImageClient.

      // Media viewer overlay for full-size images
      function openMediaViewer(src, type) {
        // Handle data URIs (base64 images from generation)
        if (src.startsWith("data:")) {
          // For data URIs, create a temporary file and open it
          // This is handled by opening in browser/preview for now
          const overlay = document.createElement("div");
          overlay.style.cssText =
            "position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.85);z-index:9999;display:flex;align-items:center;justify-content:center;cursor:zoom-out;";
          overlay.onclick = () => overlay.remove();
          if (type === "image") {
            const img = document.createElement("img");
            img.src = src;
            img.style.cssText =
              "max-width:90vw;max-height:90vh;border-radius:8px;box-shadow:0 8px 32px rgba(0,0,0,0.5);";
            overlay.appendChild(img);
          }
          document.body.appendChild(overlay);
          return;
        }

        // For file URLs or local paths, open in native OS app via window.YOY.openFile
        if (window.YOY?.openFile) {
          window.YOY.openFile(src)
            .then((result) => {
              if (!result?.success && result?.error) {
                console.error("[Media] Failed to open file:", result.error);
                showToast(
                  "Could not open file — no default app set for this type.",
                  "warning",
                );
              }
            })
            .catch((err) => {
              console.error("[Media] IPC error opening file:", err);
            });
        } else {
          // Fallback for web-based Chat Link: open in new tab
          window.open(src, "_blank");
        }
      }

      // --- Attachment / File Picker ---

      // v1.5.96: Client-side image preprocessing to reduce TPM
      // [2026-11-21 17:40 launch-backlog row 65] ROOT CAUSE FOUND — it was the RENDERER, not the backend.
      // This function re-encoded EVERY attached image to JPEG quality 0.75, capped at 512×512, unconditionally. Measured
      // tonight: a PNG became a JPEG (tEXt/metadata destroyed), a real 8,119-byte JPEG was stored as 5,432 bytes, and
      // screenshot text was resampled away before the model ever saw it. Four field captures all pointed at the backend;
      // the destroyer sat here.
      //
      // Shrinking large screenshots is legitimate. Doing it to every image is not. New rule: keep the ORIGINAL bytes
      // unless the image genuinely needs shrinking, and when it does, keep PNG sources lossless instead of force-feeding
      // everything through JPEG.
      const IMG_MAX_DIM = 1568; // beyond this every provider downsamples anyway
      const IMG_MAX_BYTES = 2_000_000; // ~2MB decoded: past this a screenshot really is too big to ship whole
      function _imageNeedsOptimising(w, h, base64Len) {
        const approxBytes = Math.round((base64Len || 0) * 0.75); // base64 → bytes
        return w > IMG_MAX_DIM || h > IMG_MAX_DIM || approxBytes > IMG_MAX_BYTES;
      }
      async function preprocessImageClient(base64Data) {
        return new Promise((resolve) => {
          // [D19-F001] Idempotent settle — this promise must ALWAYS resolve.
          // A throw inside img.onload (canvas.getContext('2d') === null under
          // memory pressure, a 0×0 decode, toDataURL quota/security errors) used
          // to escape as an unhandled window error, so neither resolve nor reject
          // ran → the await in the paste/drop/picker handler hung FOREVER and the
          // file silently became no attachment at all (no preview, no delivery).
          let settled = false;
          const done = (v) => { if (!settled) { settled = true; resolve(v); } };
          const img = new Image();
          img.onload = () => {
            try {
              // ── THE GATE ─────────────────────────────────────────────────────────────
              // Skip the whole optimiser unless this image genuinely needs it. This single check is the fix: everything
              // below used to run for every image, which is how a PNG became a JPEG and an 8KB file lost a third of its
              // bytes. A screenshot under the ceiling keeps its original bytes, format and metadata.
              if (!_imageNeedsOptimising(img.width, img.height, base64Data.length)) {
                done(base64Data);
                return;
              }
              const canvas = document.createElement("canvas");
              const ctx = canvas.getContext("2d");
              if (!ctx) { done(base64Data); return; } // no 2d context → keep original
              // Downscale only to the ceiling (was a hard 512, which threw away text legibility for no reason)
              let w = img.width,
                h = img.height;
              if (!w || !h) { done(base64Data); return; } // 0×0 decode → avoid "data:,"
              if (w > IMG_MAX_DIM || h > IMG_MAX_DIM) {
                const ratio = Math.min(IMG_MAX_DIM / w, IMG_MAX_DIM / h);
                w = Math.round(w * ratio);
                h = Math.round(h * ratio);
              }
              canvas.width = w;
              canvas.height = h;
              ctx.drawImage(img, 0, 0, w, h);
              // Preserve the source format when it is lossless: a PNG screenshot re-encoded as JPEG loses exactly the
              // small text people attach screenshots to read. JPEG sources stay JPEG (already lossy, quality 0.9).
              const _srcIsPng = /^data:image\/png/i.test(base64Data);
              const optimized = _srcIsPng
                ? canvas.toDataURL("image/png")
                : canvas.toDataURL("image/jpeg", 0.9);
              if (!optimized || optimized.length < 8 || optimized === "data:,") {
                done(base64Data); // blank/failed encode → keep original
                return;
              }
              const origKB = Math.round(base64Data.length / 1024);
              const optKB = Math.round(optimized.length / 1024);
              console.log(
                "[ImagePreprocess] Client: " + origKB + "KB → " + optKB + "KB",
              );
              done(optimized);
            } catch (err) {
              console.warn("[ImagePreprocess] client preprocess failed — using original:", err?.message || err);
              done(base64Data);
            }
          };
          img.onerror = () => done(base64Data); // Fallback to original
          img.src = base64Data;
        });
      }



      // -- Account Functions (v2.0 - Beta Program + Full Redesign) --

// ── Window exports for HTML onclick access ──


// ── Auto-export to window (for cross-file scope sharing) ──
// NOTE: initDragDrop is a self-running IIFE (line ~456) — the name is scoped
// inside itself, so it CANNOT be re-referenced here. It already initialized on
// load; no external callers exist. The old broken export line threw a
// ReferenceError at load and killed every export below it.
window.openMediaViewer = openMediaViewer;
window.preprocessImageClient = preprocessImageClient;

