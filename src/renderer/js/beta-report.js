(() => {
  const overlay = document.getElementById("beta-report-overlay");
  const cancelBtn = document.getElementById("beta-report-cancel");
  const submitBtn = document.getElementById("beta-report-submit");
  const statusEl = document.getElementById("beta-report-status");
  const titleInput = document.getElementById("beta-report-title");
  const descInput = document.getElementById("beta-report-desc");
  const typeSelect = document.getElementById("beta-report-type");

  function showOverlay() {
    overlay.style.display = "flex";
    titleInput.value = "";
    descInput.value = "";
    typeSelect.value = "bug";
    statusEl.style.display = "none";
    submitBtn.disabled = false;
    setTimeout(() => titleInput.focus(), 100);
  }

  function hideOverlay() {
    overlay.style.display = "none";
  }

  // Listen for keyboard shortcut IPC
  if (window.electronAPI?.onBetaReport) {
    window.electronAPI.onBetaReport(() => showOverlay());
  }

  // Desktop Safety — listen for automation pause/resume/abort events
  if (window.electronAPI?.onAutomationSafetyPaused) {
    window.electronAPI.onAutomationSafetyPaused((data) => {
      console.log("[Safety] Automation paused:", data.reason);
      updateSafetyStatusUI(true, data.reason);
    });
  }
  if (window.electronAPI?.onAutomationSafetyResumed) {
    window.electronAPI.onAutomationSafetyResumed((data) => {
      console.log("[Safety] Automation resumed:", data.reason);
      updateSafetyStatusUI(false);
    });
  }
  if (window.electronAPI?.onAutomationSafetyAborted) {
    window.electronAPI.onAutomationSafetyAborted((data) => {
      console.log("[Safety] Automation aborted:", data.reason);
      updateSafetyStatusUI(true, data.reason);
    });
  }

  cancelBtn.addEventListener("click", hideOverlay);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) hideOverlay();
  });

  submitBtn.addEventListener("click", async () => {
    const title = titleInput.value.trim();
    const desc = descInput.value.trim();
    const type = typeSelect.value;

    if (title.length < 5) {
      titleInput.focus();
      return;
    }
    if (desc.length < 10) {
      descInput.focus();
      return;
    }

    submitBtn.disabled = true;
    statusEl.style.display = "block";
    statusEl.textContent = "Submitting...";
    statusEl.style.color = "var(--text-secondary,#94a3b8)";

    try {
      const result = await window.electronAPI.submitBetaReport({ type, title, description: desc, source: "shortcut" });
      if (result?.success) {
        statusEl.textContent = "✅ Report submitted! ID: " + (result.id || "pending");
        statusEl.style.color = "#4ade80";
        setTimeout(hideOverlay, 2000);
      } else {
        statusEl.textContent = "❌ Failed: " + (result?.error || "Unknown error");
        statusEl.style.color = "#f87171";
        submitBtn.disabled = false;
      }
    } catch (e) {
      statusEl.textContent = "❌ Error: " + e.message;
      statusEl.style.color = "#f87171";
      submitBtn.disabled = false;
    }
  });

  // Enter key in title field moves to description
  titleInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      descInput.focus();
    }
  });
  // Escape to close
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay.style.display === "flex") hideOverlay();
  });
  // ── Auto-export to window (in-scope) ──
  window.hideOverlay = hideOverlay;
  window.showOverlay = showOverlay;
})();
