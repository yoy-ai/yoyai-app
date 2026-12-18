// Emoji + file upload — extracted from index.html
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



// ── Auto-export to window (for cross-file scope sharing) ──
window.insertEmoji = insertEmoji;
