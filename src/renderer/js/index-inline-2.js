      // ═══ Topics Feature — Initialize after DOM ready ═══
      // Global HTML escaper — prevents XSS in user messages
      function _escapeHTML(str) {
        const div = document.createElement("div");
        div.textContent = String(str || "");
        return div.innerHTML;
      }
      window._escapeHTML = _escapeHTML;
      // IMPORTANT: defer scripts (incl. topic-sidebar.js) execute AFTER parsing
      // completes but BEFORE DOMContentLoaded. Running init immediately would
      // find TopicSidebar undefined. Wait for DOMContentLoaded to guarantee
      // topic-sidebar.js has loaded.
      let __topicsInitStarted = false;
      async function _initTopics() {
        // DOMContentLoaded + 3s safety-net BOTH fire — init exactly once.
        if (__topicsInitStarted) return;
        // [FIX] Latch ONLY after the readiness check. Latching before it meant a
        // load race (TopicSidebar not yet defined) set the flag and returned, so
        // every later retry — including the safety net below — early-returned and
        // Topics were永久 disabled for the session.
        if (typeof TopicSidebar === 'undefined') {
          console.warn('[Topics] topic-sidebar.js not loaded — will retry on safety net');
          return;
        }
        __topicsInitStarted = true;
        try {
          await TopicSidebar.init();
          console.log('[Topics] Sidebar initialized, waiting for user to toggle');
          
          // Keyboard shortcut: Ctrl+Shift+T - u010: aligned with hamburger toggle button (same mismatch as Windows #129)
          document.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'T') {
              e.preventDefault();
              if (window.HamburgerMenu) {
                window.HamburgerMenu.toggle();
              } else if (!TopicSidebar._el) {
                TopicSidebar.init();
              } else {
                TopicSidebar.toggle();
              }
            }
          });
        } catch (err) {
          console.error('[Topics] Init failed:', err);
        }
      }
      // Run after DOM fully loaded — guarantees defer scripts (topic-sidebar.js)
      // have executed. Fallback timer for safety.
      if (document.readyState === 'complete' || document.readyState === 'interactive') {
        _initTopics();
      } else {
        document.addEventListener('DOMContentLoaded', _initTopics);
        setTimeout(_initTopics, 3000); // safety net
      }
