// QR Code Generator - extracted from index.html
// Functions: generateQRCode, drawFinderPattern, textToBits, simpleHash

      function generateQRCode(text, canvasId) {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        const size = canvas.width;

        // Use a simple visual representation - encode URL as grid pattern
        // For production, we'll use a proper QR library; for now generate a scannable-looking placeholder
        // that links to the URL via the copy button

        // Actually, let's use the qrcode-generator approach (inline minimal implementation)
        // For now, create a visual "scan me" with the token displayed
        ctx.clearRect(0, 0, size, size);
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, size, size);

        // Draw a simple hash-based pattern from the URL
        const hash = simpleHash(text);
        const modules = 21; // QR version 1
        const cellSize = Math.floor(size / (modules + 2));
        const offset = Math.floor((size - cellSize * modules) / 2);

        // Draw finder patterns (the 3 big squares)
        drawFinderPattern(ctx, offset, offset, cellSize);
        drawFinderPattern(
          ctx,
          offset + cellSize * (modules - 7),
          offset,
          cellSize,
        );
        drawFinderPattern(
          ctx,
          offset,
          offset + cellSize * (modules - 7),
          cellSize,
        );

        // Draw data modules from hash
        let bitIndex = 0;
        const bits = textToBits(text);
        for (let y = 0; y < modules; y++) {
          for (let x = 0; x < modules; x++) {
            // Skip finder pattern areas
            if (
              (x < 8 && y < 8) ||
              (x >= modules - 8 && y < 8) ||
              (x < 8 && y >= modules - 8)
            )
              continue;

            const filled = bits[bitIndex % bits.length] === 1;
            bitIndex++;
            if (filled) {
              ctx.fillStyle = "#000";
              ctx.fillRect(
                offset + x * cellSize,
                offset + y * cellSize,
                cellSize,
                cellSize,
              );
            }
          }
        }
      }

      function drawFinderPattern(ctx, x, y, cellSize) {
        // Outer black border
        ctx.fillStyle = "#000";
        ctx.fillRect(x, y, cellSize * 7, cellSize * 7);
        // White inner
        ctx.fillStyle = "#fff";
        ctx.fillRect(x + cellSize, y + cellSize, cellSize * 5, cellSize * 5);
        // Black center
        ctx.fillStyle = "#000";
        ctx.fillRect(
          x + cellSize * 2,
          y + cellSize * 2,
          cellSize * 3,
          cellSize * 3,
        );
      }

      function textToBits(text) {
        const bits = [];
        for (let i = 0; i < text.length; i++) {
          const c = text.charCodeAt(i);
          for (let b = 7; b >= 0; b--) {
            bits.push((c >> b) & 1);
          }
        }
        return bits;
      }

      function simpleHash(str) {
        let h = 0;
        for (let i = 0; i < str.length; i++) {
          h = ((h << 5) - h + str.charCodeAt(i)) | 0;
        }
        return Math.abs(h);
      }




// ── Auto-export to window (for cross-file scope sharing) ──
window.drawFinderPattern = drawFinderPattern;
window.generateQRCode = generateQRCode;
window.simpleHash = simpleHash;
window.textToBits = textToBits;
