// Browser Agent CAPTCHA + Confirm gates — extracted from index.html
// Self-contained IIFE registering window.YOY callbacks
      // ── Browser Agent CAPTCHA Gate ────────────────────────────────────────────
      // Fires when automation hits a CAPTCHA. Shows a modal instructing the user
      // to solve it manually, then click Done to let the agent resume.
      (function initBrowserAgentCaptchaGate() {
        if (
          !window.YOY ||
          typeof window.YOY.onBrowserAgentCaptcha !== "function"
        )
          return;

        window.YOY.onBrowserAgentCaptcha((data) => {
          const { requestId, captchaType, url } = data;

          function respond(solved) {
            const modal = document.getElementById(
              "browser-agent-captcha-modal",
            );
            if (modal) modal.style.display = "none";
            if (window.YOY?.respondBrowserAgentCaptcha) {
              window.YOY.respondBrowserAgentCaptcha(requestId, solved);
            }
          }

          const typeEl = document.getElementById("bac-captcha-type");
          const urlEl = document.getElementById("bac-captcha-url");
          if (typeEl) typeEl.textContent = captchaType || "CAPTCHA";
          if (urlEl) urlEl.textContent = url || "";

          const doneBtn = document.getElementById("bac-captcha-done-btn");
          const cancelBtn = document.getElementById("bac-captcha-cancel-btn");
          if (doneBtn) {
            doneBtn.onclick = () => respond(true);
          }
          if (cancelBtn) {
            cancelBtn.onclick = () => respond(false);
          }

          const modal = document.getElementById("browser-agent-captcha-modal");
          if (modal) {
            modal.style.display = "flex";
            modal.onclick = (e) => {
              if (e.target === modal) respond(false);
            };
          }
        });
      })();

      // ── Browser Agent Confirmation Gate ───────────────────────────────────────
      // Fires when web_agent_confirm is called by the AI. Shows the user exactly
      // what action is about to happen (Buy, Book, Submit, Pay) and waits for
      // their explicit Approve or Cancel before the agent continues.
      (function initBrowserAgentConfirmGate() {
        if (
          !window.YOY ||
          typeof window.YOY.onBrowserAgentConfirm !== "function"
        )
          return;

        window.YOY.onBrowserAgentConfirm((data) => {
          const { requestId, action, summary, details } = data;

          function respond(approved) {
            const modal = document.getElementById(
              "browser-agent-confirm-modal",
            );
            if (modal) modal.style.display = "none";
            if (window.YOY?.respondBrowserAgentConfirm) {
              window.YOY.respondBrowserAgentConfirm(requestId, approved);
            }
          }

          // Populate modal fields
          const actionEl = document.getElementById("bac-action");
          const summaryEl = document.getElementById("bac-summary");
          const detailsEl = document.getElementById("bac-details");
          if (actionEl) actionEl.textContent = action || "Browser Action";
          if (summaryEl)
            summaryEl.textContent =
              summary || "YOY is about to perform an action in your browser.";

          // Render details as key-value table rows
          if (detailsEl) {
            const entries =
              details && typeof details === "object"
                ? Object.entries(details)
                : [];
            if (entries.length > 0) {
              detailsEl.innerHTML = entries
                .map(
                  ([k, v]) =>
                    `<tr><td style="padding:4px 10px 4px 0;color:var(--gray);font-weight:600;white-space:nowrap;font-size:12px;">${String(k).replace(/[&<>"']/g, function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];})}</td><td style="padding:4px 0;font-size:13px;">${String(v).replace(/</g, "&lt;")}</td></tr>`,
                )
                .join("");
              detailsEl.closest("#bac-details-wrap").style.display = "block";
            } else {
              detailsEl.closest("#bac-details-wrap").style.display = "none";
            }
          }

          // Wire buttons
          const approveBtn = document.getElementById("bac-approve-btn");
          const cancelBtn = document.getElementById("bac-cancel-btn");
          if (approveBtn) {
            approveBtn.onclick = () => respond(true);
          }
          if (cancelBtn) {
            cancelBtn.onclick = () => respond(false);
          }

          // Show modal
          const modal = document.getElementById("browser-agent-confirm-modal");
          if (modal) {
            modal.style.display = "flex";
            modal.onclick = (e) => {
              if (e.target === modal) respond(false);
            };
          }
        });
      })();



// ── Auto-export to window (for cross-file scope sharing) ──
//
// [D28-F001] The extraction tooling appended three assignments here that read
// identifiers which never existed at this scope:
//
//   window.initBrowserAgentCaptchaGate = initBrowserAgentCaptchaGate;  // ReferenceError
//   window.initBrowserAgentConfirmGate = initBrowserAgentConfirmGate;  // ReferenceError
//   window.respond                     = respond;                      // ReferenceError
//
// `initBrowserAgentCaptchaGate` / `initBrowserAgentConfirmGate` were NAMED
// FUNCTION EXPRESSIONS (`(function initX() { … })()` above) — a named function
// expression's name is bound only inside that expression, never in the
// enclosing scope. `respond` was likewise only a callback-local helper inside
// the two event handlers. Reading an undeclared identifier throws
// ReferenceError in a classic script even in sloppy mode, so this file aborted
// at the first line above on EVERY app start.
//
// They are not re-exported because there is no consumer anywhere in the repo
// (verified by repo-wide grep of all .js/.html), and because `window.respond` is
// already a LIVE cross-file global owned by connect-tab.js (the
// permission-overlay helper). Exporting a generic `respond` from here would
// clobber that global and break the tool-permission approval overlay.
//
// Both gates above are self-registering IIFEs; they need no export. Guarded by
// src/tests/unit/d28-browser-agent-gates-load.test.js so a future re-extraction
// that reintroduces these dead bindings fails the suite.
