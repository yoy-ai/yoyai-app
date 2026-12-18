/**
 * AME Cycle 134 (2026-10-21): connect-perm-wizard.js — extracted from connect-tab.js.
 * Zone: L57-238 (182 lines / 8,444B line-block) — the v1.6.9 Permission Wizard
 * guided one-click flow: wizard metadata/state/poll-timer, row/render/refresh helpers,
 * and the open/close + per-item/bulk-fix/recheck entry points. Defer-chained after
 * connect-oauth.js; index.html onclick handlers call these as globals at click time —
 * zero load-order deps, zero cross-file identifiers (c133 needle: zone-decl leak = 0).
 * Riders: the software-control bridge surface + DOM lookups only (sibling pattern).
 */
      // ================================================
      // v1.6.9 — Permission Wizard (guided one-click flow)
      // ================================================
      const _WIZ_META = {
        Accessibility: { icon: "♿", desc: "Read UI elements + control mouse/keyboard" },
        ScreenRecording: { icon: "📷", desc: "Take screenshots of your screen" },
        Automation: { icon: "🤖", desc: "Control other apps (AppleEvents)" },
      };

      let _wizState = null; // { platform, permissions: {...} }
      let _wizPollTimer = null;

      function _wizRowHtml(name, granted) {
        const meta = _WIZ_META[name] || { icon: "❓", desc: "" };
        const badge = granted
          ? '<span style="color:var(--success);font-weight:600">✓ Granted</span>'
          : '<span style="color:var(--danger);font-weight:600">✗ Missing</span>';
        return (
          '<div style="display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid var(--border-color,#e5e7eb);border-radius:10px">' +
          '<span style="font-size:22px">' + meta.icon + "</span>" +
          '<div style="flex:1"><div style="font-weight:600">' + name + "</div>" +
          '<div style="font-size:12px;color:var(--text-muted,#888)">' + meta.desc + "</div></div>" +
          badge +
          (!granted
            ? '<button onclick="wizFixOne(\'' + name + '\')" class="btn" style="font-size:12px;padding:4px 12px">Fix →</button>'
            : "") +
          "</div>"
        );
      }

      function _wizRender() {
        if (!_wizState) return;
        const body = document.getElementById("wiz-body");
        const isWin = _wizState.platform !== "darwin";
        const perms = _wizState.permissions || {};

        if (isWin) {
          body.innerHTML =
            '<div style="padding:16px;border-radius:10px;background:var(--success-light,#ecfdf5);color:var(--success,#059669);font-size:13.5px">' +
            "✅ <strong>Windows:</strong> UI Automation works out of the box — no OS permissions needed.</div>";
          document.getElementById("wiz-fixall-btn").style.display = "none";
          document.getElementById("wiz-recheck-btn").style.display = "none";
          document.getElementById("wiz-subtitle").textContent = "All set — nothing to configure";
          return;
        }

        const rows = Object.entries(perms).map(([name, r]) =>
          _wizRowHtml(name, !!(r && r.granted)),
        );
        body.innerHTML = rows.join("");
        const missing = Object.entries(perms).filter(([, r]) => !r.granted);
        const missingCount = missing.length;

        const fixAllBtn = document.getElementById("wiz-fixall-btn");
        const subtitle = document.getElementById("wiz-subtitle");
        if (missingCount === 0) {
          fixAllBtn.style.display = "none";
          subtitle.innerHTML =
            '🎉 <span style="color:var(--success)">All permissions granted — Desktop Automation is fully operational.</span>';
        } else {
          fixAllBtn.style.display = "block";
          fixAllBtn.textContent = "Fix " + missingCount + " Missing Permission" + (missingCount > 1 ? "s" : "");
          subtitle.textContent =
            missingCount + " permission" + (missingCount > 1 ? "s are" : " is") +
            " blocking Desktop Automation. Click Fix to open the right Settings pane.";
        }
      }

      async function _wizRefresh() {
        try {
          _wizState = await window.YOY.softwareControl.permissionStatus();
          _wizRender();
        } catch (e) {
          document.getElementById("wiz-subtitle").textContent = "Detection failed: " + e.message;
        }
      }

      function openPermissionWizard() {
        const overlay = document.getElementById("perm-wizard-overlay");
        overlay.style.display = "flex";
        document.getElementById("wiz-subtitle").textContent = "Detecting current permissions…";
        document.getElementById("wiz-body").innerHTML = "";
        document.getElementById("wiz-fixall-btn").style.display = "none";
        _wizRefresh();
      }

      function closePermissionWizard() {
        document.getElementById("perm-wizard-overlay").style.display = "none";
        if (_wizPollTimer) { clearInterval(_wizPollTimer); _wizPollTimer = null; }
      }

      async function wizFixOne(name) {
        try {
          await window.YOY.softwareControl.permissionOpenPane(name);
          document.getElementById("wiz-subtitle").innerHTML =
            '⏳ Waiting for <strong>' + name + "</strong> grant… check the Settings pane I just opened, " +
            "then I'll auto-confirm here.";
          // Poll every 3s for up to 2 min
          let tries = 0;
          if (_wizPollTimer) clearInterval(_wizPollTimer);
          _wizPollTimer = setInterval(async () => {
            tries++;
            try {
              _wizState = await window.YOY.softwareControl.permissionStatus();
            } catch (e) {
              // same class as W64-A2: a rejection here would throw out of the
              // timer every 3s and never reach the tries>=40 cleanup branch
              clearInterval(_wizPollTimer); _wizPollTimer = null;
              console.warn("wizFixOne poll failed:", e);
              const _oe = document.getElementById("wiz-subtitle");
              if (_oe) _oe.textContent = "Could not read permission status — click Re-check.";
              return;
            }
            const p = _wizState.permissions[name];
            if (p && p.granted) {
              clearInterval(_wizPollTimer); _wizPollTimer = null;
              _wizRender();
              document.getElementById("wiz-subtitle").innerHTML =
                '✅ <strong>' + name + "</strong> granted — live-confirmed, no restart needed.";
            } else if (tries >= 40) {
              clearInterval(_wizPollTimer); _wizPollTimer = null;
              document.getElementById("wiz-subtitle").textContent =
                "Timed out — grant it in Settings then click Re-check.";
            }
          }, 3000);
        } catch (e) {
          console.warn("wizFixOne failed:", e);
        }
      }

      async function wizFixAll() {
        if (!_wizState) return;
        const missing = Object.entries(_wizState.permissions)
          .filter(([, r]) => !r.granted)
          .map(([name]) => name);
        const _paneFail = [];
        for (const name of missing) {
          try {
            await window.YOY.softwareControl.permissionOpenPane(name);
          } catch (e) {
            // one unopenable pane must not abort the rest of onboarding
            _paneFail.push(name);
            console.warn("wizFixAll: cannot open pane", name, e);
          }
        }
        const _subEl = document.getElementById("wiz-subtitle");
        if (_subEl) {
          _subEl.textContent = _paneFail.length
            ? "Opening Settings panes… " + _paneFail.length + " could not open — grant manually, then Re-check."
            : "Opening Settings panes… grant each one, I'll auto-confirm here.";
        }
        let tries = 0;
        if (_wizPollTimer) clearInterval(_wizPollTimer);
        _wizPollTimer = setInterval(async () => {
          tries++;
          try {
            _wizState = await window.YOY.softwareControl.permissionStatus();
          } catch (e) {
            // without this the timer throws every 3s forever and the wizard freezes
            clearInterval(_wizPollTimer); _wizPollTimer = null;
            console.warn("wizFixAll poll failed:", e);
            const _pe = document.getElementById("wiz-subtitle");
            if (_pe) _pe.textContent = "Could not read permission status — click Re-check.";
            return;
          }
          const still = Object.values(_wizState.permissions).filter((r) => !r.granted).length;
          _wizRender();
          if (still === 0) {
            clearInterval(_wizPollTimer); _wizPollTimer = null;
            document.getElementById("wiz-subtitle").innerHTML =
              '🎉 <span style="color:var(--success)">All granted — Desktop Automation fully operational.</span>';
          } else if (tries >= 60) {
            clearInterval(_wizPollTimer); _wizPollTimer = null;
          }
        }, 3000);
      }

      async function wizRecheck() {
        document.getElementById("wiz-subtitle").textContent = "Re-checking…";
        await _wizRefresh();
      }

