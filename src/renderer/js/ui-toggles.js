// UI toggle functions — extracted from index.html
      function toggleVoice() {
        // Legacy no-op — mic button now wired directly to startSTT() / stopSTT()
        console.warn(
          "[STT] toggleVoice() called — use startSTT() / stopSTT() instead",
        );
      }

      function insertEmoji() {
        const emojis = [
          "📧",
          "📅",
          "📊",
          "💬",
          "🤖",
          "💻",
          "📝",
          "🛒",
          "💰",
          "👥",
        ];
        const input = document.getElementById("message-input");
        const random = emojis[Math.floor(Math.random() * emojis.length)];
        input.value += random;
        input.focus();
      }

      function renameChat() {
        // Removed no chat title element
      }

      function newChat() {
        // Removed chat history persists, no clear button
      }

      function toggleTheme() {
        const root = document.documentElement;
        const isDark = root.style.getPropertyValue("--primary") === "#0ea5e9";
        if (isDark) {
          root.style.setProperty("--primary", "#0284c7");
          root.style.setProperty("--primary-light", "#EBF5FF");
          root.style.setProperty("--background", "#F1F5F9");
          root.style.setProperty("--dark", "#0F172A");
        } else {
          root.style.setProperty("--primary", "#0ea5e9");
          root.style.setProperty("--primary-light", "#1F1F2E");
          root.style.setProperty("--background", "#0F0F1A");
          root.style.setProperty("--dark", "var(--border)");
        }
        showToast(isDark ? "Light mode" : "Dark mode");
      }


      // Font size control
      function changeFontSize(size) {
        document.documentElement.style.setProperty("--chat-font-size", size);
        localStorage.setItem("YOY-font-size", size);
        // Also apply to textarea input
        const input = document.getElementById("message-input");
        if (input) input.style.fontSize = size;
        showToast("Font size: " + size);
      }

      // ── Input height adjuster (S/M/L/XL) ────────────────────────────────────
      const INPUT_ROW_HEIGHTS = { 1: 60, 3: 100, 6: 180, 10: 320 };
      function changeInputHeight(rows) {
        const textarea = document.getElementById("message-input");
        if (!textarea) return;
        const targetH = INPUT_ROW_HEIGHTS[rows] || 100;
        textarea.style.height = targetH + "px";
        localStorage.setItem("YOY-input-height", rows);
        showToast(
          "Input height: " + { 1: "S", 3: "M", 6: "L", 10: "XL" }[rows],
        );
      }
      function loadInputHeight() {
        const saved = localStorage.getItem("YOY-input-height") || "3";
        const select = document.getElementById("input-height-select");
        if (select) select.value = saved;
        changeInputHeight(saved);
      }

      function loadFontSize() {
        // Migrate legacy 15px to 16px (Large) — closest match
        let savedSize = localStorage.getItem("YOY-font-size") || "16px";
        if (savedSize === "15px") savedSize = "16px";
        const select = document.getElementById("font-size-select");
        if (select) select.value = savedSize;
        // Set CSS custom property — all message bubbles inherit this
        document.documentElement.style.setProperty(
          "--chat-font-size",
          savedSize,
        );
        // Also apply to textarea input
        const input = document.getElementById("message-input");
        if (input) input.style.fontSize = savedSize;
      }

      function toggleAutoScroll() {
        autoScroll = !autoScroll;
        document.getElementById("auto-scroll-btn").textContent = autoScroll
          ? "🔽"
          : "🔼";
        showToast(autoScroll ? "Auto-scroll ON" : "Auto-scroll OFF");
      }


// ── Auto-export to window (for cross-file scope sharing) ──
window.changeFontSize = changeFontSize;
window.changeInputHeight = changeInputHeight;
window.insertEmoji = insertEmoji;
window.loadFontSize = loadFontSize;
window.loadInputHeight = loadInputHeight;
window.newChat = newChat;
window.renameChat = renameChat;
window.toggleAutoScroll = toggleAutoScroll;
window.toggleTheme = toggleTheme;
window.toggleVoice = toggleVoice;
