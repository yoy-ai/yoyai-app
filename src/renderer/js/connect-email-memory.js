// === connect-email-memory.js — extracted from connect-tab.js (AME Cycle 14, 2026-10-18) ===
// Verbatim email-memory panel family (14 fns: panel show + proactive benefits + folder
// picker + sync lifecycle) + trailing SC/QA riders (YOY_showMilestone, integrations-QA
// flags, scDisconnectApp). Flat classic script: bare-name refs (connectState, renderScGroups,
// safetygateShow, showToast) resolve via global lexical scope — MUST load AFTER
// connect-email-wizard.js and BEFORE connect-tail.js (its auto-export block binds this family).
      // ── Email Memory ──────────────────────────────────────────────────────
      function showEmailMemoryPanel() {
        const panel = document.getElementById("email-memory-panel");
        if (!panel) return;
        // Only show if email is connected
        const emailConn =
          connectState.email ||
          connectState.gmail ||
          connectState.outlook ||
          connectState.imap ||
          connectState.email;
        if (emailConn) {
          panel.style.display = "block";
          // Check for existing sync state
          loadEmailMemoryState();
        } else {
          panel.style.display = "none";
        }
        // Also update the proactive benefits callout
        updateConnectProactiveBenefits();
      }

      // ── Calendar Proactive Panel ──────────────────────────────────────
      function showCalendarProactivePanel() {
        const panel = document.getElementById("calendar-proactive-panel");
        if (!panel) return;
        const calConn =
          connectState.gcalendar ||
          connectState["outlook-calendar"] ||
          connectState.caldav ||
          connectState.calendar;
        if (calConn) {
          panel.style.display = "block";
        } else {
          panel.style.display = "none";
        }
        updateConnectProactiveBenefits();
      }

      // ── Proactive Benefits Callout (Connect tab) ──────────────────────
      function updateConnectProactiveBenefits() {
        const callout = document.getElementById("connect-proactive-benefits");
        const featuresEl = document.getElementById("connect-proactive-features");
        if (!callout || !featuresEl) return;

        const emailConn =
          connectState.email || connectState.gmail || connectState.outlook || connectState.imap;
        const calConn =
          connectState.gcalendar || connectState["outlook-calendar"] || connectState.caldav || connectState.calendar;

        const features = [];
        if (emailConn) {
          features.push({ emoji: "📧", label: "Morning email digest" });
          features.push({ emoji: "🔍", label: "Follow-up detection" });
          features.push({ emoji: "📌", label: "Important email alerts" });
        }
        if (calConn) {
          features.push({ emoji: "🔔", label: "Meeting reminders" });
          features.push({ emoji: "📋", label: "Pre-meeting brief" });
          features.push({ emoji: "🔄", label: "Schedule change alerts" });
        }

        if (features.length > 0) {
          callout.style.display = "block";
          featuresEl.innerHTML = features
            .map(
              (f) =>
                `<span style="font-size:11px;padding:4px 10px;border-radius:999px;background:#fff;border:1px solid var(--border);color:var(--text);display:inline-flex;align-items:center;gap:4px">${f.emoji} ${f.label}</span>`
            )
            .join("");
        } else {
          callout.style.display = "none";
        }
      }

      // ── Email Folder Picker ──────────────────────────────────────────
      async function loadEmailFolders() {
        const pickerDiv = document.getElementById("email-folder-picker");
        const listDiv = document.getElementById("email-folder-list");
        const warnDiv = document.getElementById("email-duplicate-warning");
        if (!pickerDiv || !listDiv) return;

        pickerDiv.style.display = "block";
        listDiv.innerHTML = '<div style="font-size:11px;color:var(--gray);text-align:center;padding:8px;">Loading folders...</div>';

        try {
          const result = await window.YOY.emailMemory.listFolders();
          if (result.error) {
            listDiv.innerHTML = '<div style="font-size:11px;color:#dc2626;text-align:center;padding:8px;">' + result.error + '</div>';
            return;
          }

          const folders = result.folders || [];
          if (folders.length === 0) {
            listDiv.innerHTML = '<div style="font-size:11px;color:var(--gray);text-align:center;padding:8px;">No folders found</div>';
            return;
          }

          let hasDuplicate = false;
          let html = '';
          folders.forEach((f, i) => {
            const isSystem = f.type === 'system';
            const warning = f.duplicateWarning;
            if (warning) hasDuplicate = true;
            html += '<label style="display:flex;align-items:flex-start;gap:6px;padding:4px 0;font-size:12px;cursor:pointer;' + (i > 0 ? 'border-top:1px solid #f3f4f6;' : '') + '">' +
              '<input type="checkbox" class="email-folder-cb" data-folder-id="' + f.id + '" data-folder-name="' + f.name + '" ' + (f.checked ? 'checked' : '') +
              ' onchange="refreshEmailEstimate()" style="margin-top:2px;accent-color:#0891b2;">' +
              '<div>' +
                '<span style="font-weight:' + (isSystem ? '600' : '400') + ';">' + f.name + '</span>' +
                (warning ? '<div style="font-size:9px;color:#d97706;margin-top:1px;">\xe2\x9a\xa0 ' + warning + '</div>' : '') +
              '</div>' +
            '</label>';
          });
          listDiv.innerHTML = html;
          if (hasDuplicate) warnDiv.style.display = 'block';
          else warnDiv.style.display = 'none';

          // Auto-refresh estimate
          refreshEmailEstimate();
        } catch (e) {
          // expected: folder list unavailable — the picker surfaces the error inline; panel stays usable
          listDiv.innerHTML = '<div style="font-size:11px;color:#dc2626;text-align:center;padding:8px;">Error: ' + e.message + '</div>';
        }
      }

      function getSelectedFolders() {
        const checkboxes = document.querySelectorAll('.email-folder-cb:checked');
        return Array.from(checkboxes).map(cb => cb.dataset.folderId);
      }

      async function refreshEmailEstimate() {
        const estDiv = document.getElementById("email-sync-estimate");
        const estText = document.getElementById("email-estimate-text");
        if (!estDiv || !estText) return;

        const selected = getSelectedFolders();
        if (selected.length === 0) {
          estDiv.style.display = 'none';
          return;
        }

        estDiv.style.display = 'block';
        estText.textContent = 'Calculating...';

        try {
          const result = await window.YOY.emailMemory.estimateSync({ labels: selected });
          if (result.estimate) {
            const e = result.estimate;
            estText.textContent = '~' + e.totalEmails.toLocaleString() + ' emails \xc2\xb7 ' + e.sizeStr + ' \xc2\xb7 ~' + e.timeStr;
          } else {
            estDiv.style.display = 'none';
          }
        } catch (e) {
          // expected: estimate is best-effort decoration — hide the box, folder selection unaffected
          estDiv.style.display = 'none';
        }
      }

      // ── Email Sync Pause / Cancel ──────────────────────────────────
      async function pauseEmailSync() {
        try {
          const state = await window.YOY.emailMemory.getState();
          if (state?.running) {
            await window.YOY.emailMemory.cancelSync(); // GmailSync.pause() via cancel IPC
            const btn = document.getElementById("email-pause-btn");
            if (btn) btn.textContent = "\xe2\x96\xb6 Resume";
            if (btn) btn.setAttribute("onclick", "resumeEmailSync()");
            showToast("Sync paused", "info");
          }
        } catch (e) {
          showToast("Pause failed: " + e.message, "error");
        }
      }

      async function resumeEmailSync() {
        try {
          // Restart sync — GmailSync auto-resumes from checkpoint
          await startEmailMemorySync();
          const btn = document.getElementById("email-pause-btn");
          if (btn) btn.textContent = "\xe2\x8f\xb8 Pause";
          if (btn) btn.setAttribute("onclick", "pauseEmailSync()");
          showToast("Sync resumed", "info");
        } catch (e) {
          showToast("Resume failed: " + e.message, "error");
        }
      }

      async function cancelEmailSync() {
        if (!confirm("Cancel email sync? Progress will be saved and can resume later.")) return;
        try {
          await window.YOY.emailMemory.cancelSync();
          const setupEl = document.getElementById("email-memory-setup");
          const progressEl = document.getElementById("email-memory-progress");
          const statusEl = document.getElementById("email-memory-status");
          if (setupEl) setupEl.style.display = "block";
          if (progressEl) progressEl.style.display = "none";
          if (statusEl) statusEl.style.display = "none";
          const startBtn = document.getElementById("email-memory-start-btn");
          if (startBtn) startBtn.disabled = false;
          showToast("Sync cancelled. Progress saved.", "info");
        } catch (e) {
          showToast("Cancel failed: " + e.message, "error");
        }
      }

      async function loadEmailMemoryState() {
        // Auto-load folder picker when email is connected
        loadEmailFolders();
        try {
          const countData = await window.YOY.emailMemory?.getCount();
          if (countData && countData.count > 0) {
            document.getElementById("email-memory-setup").style.display =
              "none";
            document.getElementById("email-memory-progress").style.display =
              "none";
            document.getElementById("email-memory-status").style.display =
              "block";
            document.getElementById("email-memory-preview").style.display =
              "block";
            document.getElementById("email-memory-status-text").textContent =
              "Indexed";
            document.getElementById("email-memory-status-detail").textContent =
              countData.count.toLocaleString() +
              " emails in Knowledge Base · Last sync " +
              (countData.lastSync
                ? new Date(countData.lastSync).toLocaleDateString()
                : "just now");
          }
        } catch (e) {
          /* expected: no state yet — show setup panel (first run) */
        }
      }

      // Single owner of the sync failure UI reset — was 3 duplicated
      // show-setup/hide-progress/enable-start trios in startEmailMemorySync.
      function resetEmailSyncPanel() {
        const setupEl = document.getElementById("email-memory-setup");
        const progressEl = document.getElementById("email-memory-progress");
        const startBtn = document.getElementById("email-memory-start-btn");
        if (setupEl) setupEl.style.display = "block";
        if (progressEl) progressEl.style.display = "none";
        if (startBtn) startBtn.disabled = false;
      }

      async function startEmailMemorySync() {
        const range =
          document.getElementById("email-memory-range")?.value || "3y";
        const syncInterval =
          document.getElementById("email-memory-sync")?.value || "12h";
        const setupEl = document.getElementById("email-memory-setup");
        const progressEl = document.getElementById("email-memory-progress");
        const statusEl = document.getElementById("email-memory-status");
        const previewEl = document.getElementById("email-memory-preview");
        const startBtn = document.getElementById("email-memory-start-btn");

        if (startBtn) startBtn.disabled = true;

        // Show progress, hide setup
        if (setupEl) setupEl.style.display = "none";
        if (statusEl) statusEl.style.display = "none";
        if (progressEl) progressEl.style.display = "block";
        if (previewEl) previewEl.style.display = "block";

        updateEmailProgress(
          "Connecting to email server…",
          "Authenticating",
          0,
          0,
        );

        // Listen for live progress events from backend
        const progressHandler = (data) => {
          if (data) {
            const pct = data.total
              ? Math.round((data.processed / data.total) * 100)
              : 0;
            updateEmailProgress(
              data.phase || "Syncing…",
              data.current ? "Latest: " + data.current : "Processing emails",
              Math.max(pct, 5),
              data.processed || 0,
            );
          }
        };
        if (window.YOY?.emailMemory?.onProgress)
          window.YOY.emailMemory.onProgress(progressHandler);

        try {
          // Save sync settings
          await window.YOY.emailMemory.saveSettings({
            since: range,
            autoSync: syncInterval !== "off",
            syncInterval,
          });

          // Start the sync — pass selected folders if available
          const selectedFolders = getSelectedFolders();
          const syncOpts = {
            since: range,
            maxMessages: 50000,
          };
          if (selectedFolders.length > 0) syncOpts.folders = selectedFolders;
          const result = await window.YOY.emailMemory.startSync(syncOpts);
          if (result && !result.error) {
            updateEmailProgress(
              "Sync started",
              "Downloading emails…",
              5,
              result.processed || 0,
            );
            // Sync is synchronous (IPC handler blocks until done) — result is the final output
            if (result.processed > 0 || result.skipped > 0) {
              // Sync completed
              finishEmailMemorySync(result);
            }
          } else {
            const err =
              (result?.error) ||
              "Could not start sync. Check your email connection.";
            showToast(err, "error");
            resetEmailSyncPanel();
          }
        } catch (e) {
          if (window.YOY?.emailMemory?.offProgress)
            window.YOY.emailMemory.offProgress();
          showToast("Sync failed: " + (e.message || "Unknown error"), "error");
          resetEmailSyncPanel();
        }
      }

      function updateEmailProgress(text, detail, pct, count) {
        const textEl = document.getElementById("email-memory-progress-text");
        const detailEl = document.getElementById(
          "email-memory-progress-detail",
        );
        const barEl = document.getElementById("email-memory-progress-bar");
        const countEl = document.getElementById("email-memory-progress-count");
        const pctEl = document.getElementById("email-memory-progress-pct");
        if (textEl) textEl.textContent = text;
        if (detailEl) detailEl.textContent = detail;
        if (barEl) barEl.style.width = pct + "%";
        if (countEl) countEl.textContent = count + " emails";
        if (pctEl) pctEl.textContent = pct + "%";
      }

      function finishEmailMemorySync(result) {
        // Clean up progress listener
        if (window.YOY?.emailMemory?.offProgress)
          window.YOY.emailMemory.offProgress();

        const progressEl = document.getElementById("email-memory-progress");
        const statusEl = document.getElementById("email-memory-status");
        const previewEl = document.getElementById("email-memory-preview");
        const startBtn = document.getElementById("email-memory-start-btn");

        if (progressEl) progressEl.style.display = "none";
        if (statusEl) {
          statusEl.style.display = "block";
          document.getElementById("email-memory-status-text").textContent =
            "Indexed";
          document.getElementById("email-memory-status-detail").textContent =
            (result.processed || 0).toLocaleString() +
            " emails indexed · " +
            (result.skipped || 0).toLocaleString() +
            " skipped" +
            (result.errors ? " · " + result.errors + " errors" : "") +
            " · Last sync just now";
        }
        if (previewEl) previewEl.style.display = "block";
        if (startBtn) startBtn.disabled = false;

        const total = result.processed || 0;
        showToast(
          "✅ Email Memory indexed " + total.toLocaleString() + " emails",
          "success",
        );

        // Refresh KB stats in Memory tab
        if (typeof loadKBStats === "function") loadKBStats();
      }

      async function pollEmailMemoryProgress() {
        let attempts = 0;
        const maxAttempts = 1200; // 20 min at 1s intervals
        const poll = async () => {
          if (attempts++ >= maxAttempts) return;
          try {
            const state = await window.YOY.emailMemory?.getState();
            if (!state) {
              setTimeout(poll, 2000);
              return;
            }
            if (state.status === "syncing") {
              const pct = state.total
                ? Math.round((state.processed / state.total) * 100)
                : 0;
              updateEmailProgress(
                "Indexing emails…",
                state.detail || "Processing",
                pct,
                state.processed || 0,
              );
              setTimeout(poll, 1000);
            } else if (state.status === "complete" || state.status === "idle") {
              // Done!
              const progressEl = document.getElementById(
                "email-memory-progress",
              );
              const statusEl = document.getElementById("email-memory-status");
              const previewEl = document.getElementById("email-memory-preview");
              if (progressEl) progressEl.style.display = "none";
              if (statusEl) {
                statusEl.style.display = "block";
                document.getElementById(
                  "email-memory-status-text",
                ).textContent = "Indexed";
                document.getElementById(
                  "email-memory-status-detail",
                ).textContent =
                  (state.totalIndexed || 0).toLocaleString() +
                  " emails in Knowledge Base · Last sync just now";
              }
              if (previewEl) previewEl.style.display = "block";
              showToast(
                "✅ Email Memory indexed " +
                  (state.totalIndexed || 0).toLocaleString() +
                  " emails",
                "success",
              );
              // Refresh KB stats
              if (typeof loadKBStats === "function") loadKBStats();
            } else if (state.status === "error") {
              showToast(
                "Email sync error: " + (state.error || "Unknown"),
                "error",
              );
              const setupEl = document.getElementById("email-memory-setup");
              const progressEl = document.getElementById(
                "email-memory-progress",
              );
              const startBtn = document.getElementById(
                "email-memory-start-btn",
              );
              if (setupEl) setupEl.style.display = "block";
              if (progressEl) progressEl.style.display = "none";
              if (startBtn) startBtn.disabled = false;
            }
          } catch (e) {
            // expected: transient getState failure — 2s backoff retry keeps the poll alive
            setTimeout(poll, 2000);
          }
        };
        poll();
      }

      window.YOY_showMilestone = showMilestone;

      window.__YOY_INTEGRATIONS_QA__ = { ok: true, reason: "loaded" };

      window.getIntegrationsQaState = () => window.__YOY_INTEGRATIONS_QA__ || null;

      window.scDisconnectApp = (appId) => {
        safetygateShow({
          icon: "🔴",
          title: "Disconnect " + appId + "?",
          message:
            "This will remove the connection. You can reconnect at any time.",
          confirmLabel: "Disconnect",
          confirmStyle: "danger",
          onConfirm: () => {
            window.YOY.invoke("sc.disconnect", appId).then(() => {
              window.YOY.invoke("sc.getConfig").then((cfg) => {
                window._scConnectedCfg = cfg.connected || {};
                renderScGroups();
              });
            });
          },
        });
      };
