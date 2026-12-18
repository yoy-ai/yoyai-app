// ── Local AI Setup Progress Listener ──
(() => {
  const bannerDismissed = false;
  let bannerTimer = null;

  function showLocalAIBanner(msg, progress, icon, autoDismissMs) {
    if (bannerDismissed) return;
    const banner = document.getElementById("local-ai-setup-banner");
    const msgEl = document.getElementById("local-ai-banner-msg");
    const iconEl = document.getElementById("local-ai-banner-icon");
    const bar = document.getElementById("local-ai-banner-bar");
    const barWrap = document.getElementById("local-ai-banner-bar-wrap");
    if (!banner) return;
    banner.style.display = "block";
    if (msgEl) msgEl.textContent = msg;
    if (iconEl) iconEl.textContent = icon || "⏳";
    if (bar) bar.style.width = (progress ?? 0) + "%";
    if (barWrap) barWrap.style.display = progress !== null && progress !== undefined ? "block" : "none";
    if (bannerTimer) clearTimeout(bannerTimer);
    if (autoDismissMs) {
      bannerTimer = setTimeout(() => {
        banner.style.display = "none";
      }, autoDismissMs);
    }
  }

  if (window.YOY?.onLocalAiSetup) {
    window.YOY.onLocalAiSetup((data) => {
      if (data.step === "downloading") {
        const pct = data.progress ?? 0;
        const msg =
          pct > 0 ? `Downloading Qwen 3 — 1.7B — ${pct}%` : "Downloading Qwen 3 — 1.7B (first-time only, ~1GB)...";
        showLocalAIBanner(msg, pct, "⬇️", null);
      } else if (data.step === "complete") {
        if (data.status === "already_installed") {
          // Silently do nothing — already installed
        } else {
          showLocalAIBanner("✅ Local AI ready — Qwen 3 installed!", 100, "✅", 5000);
          // Refresh Skills tab local AI status if visible
          if (typeof checkLocalAIStatus === "function")
            checkLocalAIStatus().catch((e) =>
              console.warn(
                "[renderer:local-ai] status refresh failed:",
                e?.message ? e.message : String(e).slice(0, 80),
              ),
            );
        }
      } else if (data.step === "ollama-missing") {
        // Don't show any banner — user hasn't installed Ollama yet, that's fine
      } else if (data.step === "error") {
        showLocalAIBanner("⚠️ Local AI setup failed — retry in Settings → Advanced", null, "⚠️", 8000);
      }
    });
  }
  // ── Auto-export to window (in-scope) ──
  window.showLocalAIBanner = showLocalAIBanner;
})();
