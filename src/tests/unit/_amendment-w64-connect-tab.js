/**
 * _amendment-w64-connect-tab.js — declared lineage amendments for the
 * connect-tab.js pre-split artifact (W64, 2026-10-18).
 *
 * WHY THIS FILE EXISTS
 * -------------------
 * R18/R19/R20 prove a *lossless split*: the live files reassemble into the
 * pinned pre-split blob from git `76076987^` (266,146 B / 5,701 lines /
 * sha256 0246af4e…7e07fa). That pin is load-bearing and stays hard: it is
 * what makes "the extraction changed no semantics" a fact rather than a claim.
 *
 * The pin also freezes connect-tab.js, so a real bug inside it cannot be
 * fixed without going red — which is exactly how 4 silent-failure sites in
 * the onboarding wizard survived for weeks. Following W61
 * (`_lineage-amendments.js`), the answer is NOT to relax the guard but to
 * make the change an *auditable lineage amendment*: every byte of drift must
 * be declared here, with an id and a reason, or the guard fails.
 *
 * HOW THE GUARD USES THIS
 * -----------------------
 *   expectedBytes = PRE_SPLIT_BYTES  + deltaBytes(AMENDMENTS)
 *   expectedLines = PRE_SPLIT_LINES  + deltaLines(AMENDMENTS)
 * and additionally, each amendment's `to` must be present in the rebuilt
 * artifact while its `from` must be absent. The delta is *derived from the
 * ledger*, never hardcoded, so an undeclared edit produces a byte count that
 * no declared amendment accounts for → red.
 *
 * A fresh sha256 pin per reconstruction (POST_AMENDMENT_SHA256) sits on top,
 * so a future undeclared same-length edit also fails.
 *
 * Each `from` must be unique in the artifact (checked by the guard): an
 * ambiguous anchor would let one declared amendment silently cover two
 * different edits.
 */

const AMENDMENTS = [
  {
    id: "EMAILAUTO-A1",
    appliesTo: ["r18", "r19"],
    why: "2026-12-22 email wizard: removed the Download-range question (1m/3m/6m/1y/all select + Start Downloading Emails + Set Up Later) after connect — a connected mailbox is indexed automatically (last 6 months) so the user is never asked again. Declared r18+r19 because wizBody is spliced into both.",
    from: "Build a searchable knowledge base from your emails.</div>' +\n            '<div style=\"margin-bottom:10px;\">' +\n              '<label style=\"font-size:12px;font-weight:600;display:block;margin-bottom:4px;\">Download range</label>' +\n              '<select id=\"email-sync-range\" style=\"width:100%;padding:10px;border:2px solid var(--border);border-radius:8px;font-size:13px;outline:none;\">' +\n                '<option value=\"1m\">Last 1 month</option>' +\n                '<option value=\"3m\" selected>Last 3 months</option>' +\n                '<option value=\"6m\">Last 6 months</option>' +\n                '<option value=\"1y\">Last 1 year</option>' +\n                '<option value=\"all\">All emails</option>' +\n              '</select>' +\n            '</div>' +\n            '<button onclick=\"startEmailSyncFromWizard()\" style=\"width:100%;padding:12px;background:linear-gradient(135deg,#0891b2,#0e7490);color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;\">Start Downloading Emails</button>' +\n            '<button onclick=\"closeConnectWizard()\" style=\"margin-top:8px;width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;color:var(--gray);\">Set Up Later</button>' +\n          '</div>';",
    to: 'YOY is now checking your recent emails and building your memory in the background. Nothing to set up.</div>\' +\n            \'<button onclick="closeConnectWizard()" style="width:100%;padding:12px;background:linear-gradient(135deg,#0891b2,#0e7490);color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;">Done</button>\' +\n          \'</div>\';\n        // [auto-index] No download-range question: a connected mailbox is indexed\n        // automatically (last 6 months) so the user is never asked again.\n        try {\n          if (window.YOY?.emailMemory?.startSync) window.YOY.emailMemory.startSync({ since: "6m" });\n        } catch (e) { console.warn("[email-wizard] auto-index kick-off non-fatal:", e?.message || e); }',
  },
  {
    id: "VIPUI-A1",
    appliesTo: ["r18", "r19"],
    why: "2026-12-21 VIP list UI: the connected-email settings screen grew a VIP Senders section (list + add + remove calling emailMemory.vipList/vipAdd/vipRemove). The backend IPC (email:vip-list/-add/-remove) existed since v1 but the renderer only called vipAdd from the account-row ✦ button — a VIP could be added and never seen or removed. Declared r18+r19 because wizBody is spliced into both.",
    from: "              '<button onclick=\"fireDigestNow()\" style=\"width:100%;padding:8px;background:#fff;color:#6b7280;border:1px solid var(--border);border-radius:8px;font-size:11px;cursor:pointer;\">Send me a briefing now (test)</button>' +\n            '</div>' +\n            '<div style=\"border-top:1px solid var(--border);padding-top:14px;\">' +\n              '<div style=\"font-weight:700;font-size:13px;margin-bottom:10px;\">Actions</div>' +",
    to: '              \'<button onclick="fireDigestNow()" style="width:100%;padding:8px;background:#fff;color:#6b7280;border:1px solid var(--border);border-radius:8px;font-size:11px;cursor:pointer;">Send me a briefing now (test)</button>\' +\n            \'</div>\' +\n            \'<div style="border-top:1px solid var(--border);padding-top:14px;margin-bottom:16px;">\' +\n              \'<div style="font-weight:700;font-size:13px;margin-bottom:8px;">VIP Senders &#11088;</div>\' +\n              \'<div style="font-size:11px;color:#6b7280;margin-bottom:10px;">VIP senders skip the schedule \\\\u2014 you get an instant chat ping the moment they email you.</div>\' +\n              \'<div id="vip-senders-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:8px;"></div>\' +\n              \'<div style="display:flex;gap:8px;">\' +\n                \'<input id="vip-sender-add" type="text" placeholder="name@domain.com" style="flex:1;padding:8px;border:1px solid var(--border);border-radius:6px;font-size:12px;" />\' +\n                \'<button onclick="addVipSender()" style="padding:8px 12px;font-size:11px;border:1px solid var(--border);border-radius:6px;background:var(--bg-2);cursor:pointer;">Add VIP</button>\' +\n              \'</div>\' +\n            \'</div>\' +\n            \'<div style="border-top:1px solid var(--border);padding-top:14px;">\' +\n              \'<div style="font-weight:700;font-size:13px;margin-bottom:10px;">Actions</div>\' +',
  },
  {
    id: "VIPUI-A2",
    appliesTo: ["r18", "r19"],
    why: "2026-12-21 VIP list UI: the new _vipEsc/_renderVipList/addVipSender/removeVipSender functions + the _renderVipList() call after the connected-screen innerHTML. Same feature as VIPUI-A1; declared r18+r19.",
    from: "          '</div>';\n      }\n\n      async function startEmailSyncFromSettings() {",
    to: '          \'</div>\';\n        _renderVipList();\n        _renderOpenItems();\n      }\n\n      // ── VIP Senders (list + add + remove) — backend email:vip-list/-add/-remove existed\n      // since v1 but the renderer only ever called vipAdd from the ✦ account-row button, so\n      // a VIP could be added and never seen or removed. Single owner for the escaping.\n      function _vipEsc(s) {\n        return String(s == null ? "" : s)\n          .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")\n          .replace(/"/g, "&quot;").replace(/\'/g, "&#39;");\n      }\n\n      async function _renderVipList() {\n        const el = document.getElementById("vip-senders-list");\n        if (!el) return;\n        try {\n          const r = await window.YOY.emailMemory.vipList();\n          const list = (r && Array.isArray(r.vipSenders)) ? r.vipSenders : [];\n          if (!list.length) {\n            el.innerHTML = \'<div style="font-size:11px;color:#9ca3af;">No VIP senders yet.</div>\';\n            return;\n          }\n          el.innerHTML = list.map((a) =>\n            \'<div style="display:flex;align-items:center;gap:8px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;">\' +\n              \'<span style="flex:1;min-width:0;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">\' + _vipEsc(a) + \'</span>\' +\n              \'<button onclick="removeVipSender(\\\'\' + _vipEsc(a) + \'\\\')" style="border:none;background:none;color:#ef4444;cursor:pointer;font-size:12px;padding:2px;" title="Remove from VIP">\\u2715</button>\' +\n            \'</div>\'\n          ).join("");\n        } catch (e) {\n          el.innerHTML = \'<div style="font-size:11px;color:#9ca3af;">\' + _vipEsc((e && e.message) || "VIP list unavailable") + \'</div>\';\n        }\n      }\n\n      async function addVipSender() {\n        const inp = document.getElementById("vip-sender-add");\n        const addr = String((inp && inp.value) || "").trim().toLowerCase();\n        if (!addr) { showToast("Enter an email address or domain", "error"); return; }\n        try {\n          const r = await window.YOY.emailMemory.vipAdd(addr);\n          if (r && r.success) {\n            if (inp) inp.value = "";\n            showToast("\\u2b50 " + addr + " added to VIP list", "success");\n            _renderVipList();\n          } else {\n            showToast((r && r.error) || "VIP add failed", "error");\n          }\n        } catch (e) { showToast("VIP add failed: " + ((e && e.message) || e), "error"); }\n      }\n\n      async function removeVipSender(addr) {\n        try {\n          const r = await window.YOY.emailMemory.vipRemove(addr);\n          if (r && r.success) {\n            showToast(addr + " removed from VIP list", "success");\n            _renderVipList();\n          } else {\n            showToast((r && r.error) || "VIP remove failed", "error");\n          }\n        } catch (e) { showToast("VIP remove failed: " + ((e && e.message) || e), "error"); }\n      }\n\n      async function startEmailSyncFromSettings() {',
  },
  {
    id: "W64-A1",
    why:
      "wizFixAll(): a rejected permissionOpenPane() aborted the whole pane " +
      "loop, so remaining panes never opened AND the 3s auto-confirm poll " +
      "was never started — onboarding froze with no error shown.",
    from: `        for (const name of missing) {
          await window.YOY.softwareControl.permissionOpenPane(name);
        }
        document.getElementById("wiz-subtitle").textContent =
          "Opening Settings panes… grant each one, I'll auto-confirm here.";`,
    to: `        const _paneFail = [];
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
        }`,
  },
  {
    id: "W64-A2",
    why:
      "wizFixAll() 3s poll: the callback awaited permissionStatus() bare, so a " +
      "rejection threw out of the timer every 3s forever, skipped _wizRender(), " +
      "and could never reach its own cleanup branch — a permanent timer leak.",
    from: `        _wizPollTimer = setInterval(async () => {
          tries++;
          _wizState = await window.YOY.softwareControl.permissionStatus();
          const still = Object.values(_wizState.permissions).filter((r) => !r.granted).length;`,
    to: `        _wizPollTimer = setInterval(async () => {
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
          const still = Object.values(_wizState.permissions).filter((r) => !r.granted).length;`,
  },
  {
    id: "W64-A3",
    why:
      "scDisconnectApp(): a rejected sc.disconnect/sc.getConfig skipped " +
      "renderScGroups(), so the integration card kept showing 'connected' " +
      "with zero error surfaced to the user.",
    from: `    await window.YOY.invoke("sc.disconnect", appId);
    const cfg = await window.YOY.invoke("sc.getConfig");
    window._scConnectedCfg = cfg.connected || {};
    renderScGroups();`,
    // [C762 re-pin] The three frozen .bak snapshots (2026-10-18) still hold the
    // PRE-reformat shape of this site: connect-tab.js was uniformly 8-space
    // indented inside the IIFE body at freeze time. Commit 23e50563c (Prettier
    // reformat) flattened the live head to 4-space BEFORE C743 re-anchored this
    // amendment to the live shape, so `from` matches HEAD but no longer matches
    // the .bak lineage. `fromBak` is the byte-exact frozen pre-image; the
    // bak-path applyAmendments() below falls back to it, keeping the frozen
    // snapshots replayable without touching live-side semantics or the delta.
    fromBak: `        await window.YOY.invoke("sc.disconnect", appId);
        const cfg = await window.YOY.invoke("sc.getConfig");
        window._scConnectedCfg = cfg.connected || {};
        renderScGroups();`,
    to: `  try {
    await window.YOY.invoke("sc.disconnect", appId);
    const cfg = await window.YOY.invoke("sc.getConfig");
    window._scConnectedCfg = cfg.connected || {};
    renderScGroups();
  } catch (e) {
    showToast("Disconnect error: " + (e.message || "Unknown error"), "error");
  }`,
  },
  {
    id: "W64-A4",
    why:
      "wizFixOne() 3s poll: identical leak/freeze class as W64-A2 — the callback " +
      "awaited permissionStatus() bare, so a rejection threw out of the timer and " +
      "never reached the tries>=40 cleanup branch.",
    from: `          _wizPollTimer = setInterval(async () => {
            tries++;
            _wizState = await window.YOY.softwareControl.permissionStatus();
            const p = _wizState.permissions[name];`,
    to: `          _wizPollTimer = setInterval(async () => {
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
            const p = _wizState.permissions[name];`,
  },
  {
    id: "AME-C582-A1",
    // Only r18's artifact reassembles connect-tail.js; r19/r20 pin earlier
    // pre-split blobs that END at the email-memory body, so this amendment is
    // out of their scope. deltaBytes/deltaLines must not count it there.
    appliesTo: ["r18"],
    why:
      "SET-11 settings audit: markAccountVip() awaited window.YOY.email.vipAdd(domain), " +
      "but the preload bridge has no `email` namespace at all — the method is " +
      "emailMemory.vipAdd (preload-parts/memory-account.js → channel email:vip-add). " +
      "Every click on the ✦ Mark-VIP button for an email account threw " +
      "\"Cannot read properties of undefined (reading 'vipAdd')\" and toasted " +
      '"VIP add failed", so the control was wired to nothing. Verified against the ' +
      "deployed tree before the fix; re-anchor declared per AME C582.",
    from: `    const r = await window.YOY.email.vipAdd(domain);`,
    to: `    // AME C582 (SET-11): was window.YOY.email.vipAdd — there is no \`email\` namespace on the
    // preload bridge, so every click threw "Cannot read properties of undefined (reading
    // 'vipAdd')" and the ✦ Mark-VIP button never worked. The live method is emailMemory.vipAdd
    // (preload-parts/memory-account.js → channel email:vip-add).
    const r = await window.YOY.emailMemory.vipAdd(domain);`,
  },
  {
    // [C762 re-pin 2026-11-07] Not a from/to patch: an EPOCH declaration.
    // Commit 23e50563c ran a whole-tree Prettier pass over the live connect
    // family AFTER these .bak snapshots were frozen (2026-10-18):
    //   (a) global re-indent 8-space -> 4-space + re-wrap to printWidth,
    //   (b) trailingComma:"none" — every trailing "," before ) ] } deleted,
    //   (c) redundant parens removed ((x)=> ... -> x=> ...),
    //   (d) single-quoted strings normalized to double quotes.
    // Char-class inventory of frozen-vs-live (r19/r20 dumps, C762): 43 edits,
    // ALL of classes (b)/(c)/(d) plus whitespace — zero token-level drift.
    // The live-side pin (bytes/sha256/amendment loop) still guards HEAD
    // byte-exactly; this entry only licenses the frozen-epoch compare below.
    id: "C762-R1",
    type: "EPOCH",
    why:
      "23e50563c Prettier epoch (re-indent + re-wrap + trailingComma:none + " +
      "redundant-paren removal + single->double quote normalization) applied " +
      "to the live connect family after the 2026-10-18 .bak freeze; " +
      "verified char-class-only drift (43 edits, r19/r20 C762 dumps), " +
      "no token-level change.",
  },
  {
    id: "W1109-A1",
    why:
      "connect-details.js showMilestone() re-entry guard (2026-11-09): opening " +
      "a second milestone while a countdown still ran overwrote " +
      "_milestoneInterval, leaking the old setInterval AND letting its stale " +
      "zero-tick cancelMilestone() kill the NEW milestone early. The guard " +
      "clears the old timer before re-arming (+397B/+5L flows into every " +
      "artifact that reassembles the details zone: r18/r19/r20).",
    from: `          document.getElementById("milestone-countdown-label").textContent = t;
          _milestoneInterval = setInterval(() => {`,
    to: `          document.getElementById("milestone-countdown-label").textContent = t;
          // Re-entry guard (W-family, 2026-11-09): opening a second milestone
          // while a countdown still runs would overwrite the handle and leak
          // the old interval; its stale zero tick would then fire the cancel
          // path and kill the NEW milestone early. Clear the old timer first.
          if (window._milestoneInterval) clearInterval(window._milestoneInterval);
          _milestoneInterval = setInterval(() => {`,
  },
  ,
  {
    id: "W1110-A53a",
    why:
      "connect-email-memory silent-catch census fix (W1110-A53): loadEmailFolders() " +
      "catch already surfaced e.message inline in the picker; comment documents it so " +
      "the census separates audited degrade from nobody-looked. Comment-only, zero behavior.",
    from: `        } catch (e) {
          listDiv.innerHTML = '<div style="font-size:11px;color:#dc2626;text-align:center;padding:8px;">Error: ' + e.message + '</div>';
        }`,
    to: `        } catch (e) {
          // expected: folder list unavailable — the picker surfaces the error inline; panel stays usable
          listDiv.innerHTML = '<div style="font-size:11px;color:#dc2626;text-align:center;padding:8px;">Error: ' + e.message + '</div>';
        }`,
  },
  {
    id: "W1110-A53b",
    why:
      "W1110-A53: refreshEmailEstimate() catch hides the best-effort estimate box on " +
      "fetch failure — folder selection unaffected. Comment-only.",
    from: `        } catch (e) {
          estDiv.style.display = 'none';
        }`,
    to: `        } catch (e) {
          // expected: estimate is best-effort decoration — hide the box, folder selection unaffected
          estDiv.style.display = 'none';
        }`,
  },
  {
    id: "W1110-A53c",
    why:
      "W1110-A53: loadEmailMemoryState() EMPTY catch is the first-run path — no state " +
      "yet means the setup panel IS the handler. Vocabulary alignment only.",
    from: `        } catch (e) {
          /* no state yet — show setup */
        }`,
    to: `        } catch (e) {
          /* expected: no state yet — show setup panel (first run) */
        }`,
  },
  {
    id: "W1110-A53d",
    why:
      "W1110-A53: pollEmailMemoryProgress() transient getState failure re-arms the 2s " +
      "backoff retry — poll loop resilience is the design. Comment-only.",
    from: `          } catch (e) {
            setTimeout(poll, 2000);
          }`,
    to: `          } catch (e) {
            // expected: transient getState failure — 2s backoff retry keeps the poll alive
            setTimeout(poll, 2000);
          }`,
  },
  {
    id: "W1110-A68",
    // Only r20 still pins the pre-#1698 artifact: r18/r19 re-based their base
    // constant to the MEASURED live reassembly (see their byte-attribution
    // tables), so declaring this growth there would double-count it.
    appliesTo: ["r20"],
    why:
      "#1698 (55dbee965) is NOT comment-only on connect-generic.js — it " +
      "hardened the API-key save path: the old code set connectState[connId] " +
      "BEFORE awaiting window.YOY.setupIntegration() and ignored the resolved " +
      'result, so a rejected key still rendered the green "Connected!" screen ' +
      "AND left a truthy connectState entry behind (connect-cards.js / " +
      "connect-render.js read it as pure truthiness, so the card stayed green). " +
      "The fix snapshots/restores prior state, commits state only after the " +
      "backend confirms {success:false}, and renders a retry screen instead. " +
      "Real behaviour on main — declared here, never reverse-stripped.",
    from: `          connectState[connId] = { connected: true, method: 'api-key', connectedAt: Date.now() };
          // Persist via integration setup
          const result = await window.YOY.setupIntegration(connId, { apiKey });`,
    to: `          // Persist via integration setup. NOTE the contract (see
          // src/integrations/manager.js#setupIntegration): this bridge NEVER
          // throws on bad credentials — it RESOLVES { success: false, error }.
          // This path previously only guarded with try/catch and ignored
          // \`result\`, so a rejected API key still rendered the green
          // "Connected!" screen AND left a truthy connectState[connId] behind
          // (connect-cards.js / connect-render.js read that as pure truthiness,
          // so the card stayed green too). State is now committed only after
          // the backend confirms.
          const result = await window.YOY.setupIntegration(connId, { apiKey });
          if (!result || result.success === false) {
            restoreConnState();
            const errMsg = result?.error
              ? result.error
              : 'Could not connect. Please check the API key.';
            showToast('Connection failed: ' + errMsg, 'error');
            body.innerHTML = '<div style="text-align:center;padding:20px;">' +
              '<div style="font-size:48px;margin-bottom:12px;">❌</div>' +
              '<div style="font-weight:700;font-size:17px;">Connection failed</div>' +
              '<div style="font-size:13px;color:var(--danger);margin:8px 0 16px;">' + _ctEscape(errMsg) + '</div>' +
              '<button onclick="window._connGenericRetry()" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;background:#fff;cursor:pointer;font-size:13px;">← Try Again</button>' +
              '<button onclick="closeConnectWizard()" style="margin-top:8px;width:100%;padding:8px;border:none;background:none;cursor:pointer;font-size:12px;color:var(--gray);">Cancel</button>' +
            '</div>';
            return;
          }
          connectState[connId] = { connected: true, method: 'api-key', connectedAt: Date.now() };`,
  },
  {
    id: "A1847-1",
    // PR #1847 (af9ff4d3c, Brian Lee, 2026-11-12, merged c83f5fe6c): honest-copy
    // pass — Apple offers no public iCloud Drive API, so the "coming soon"
    // promise was replaced by the factual label. Two single-line string
    // replacements, zero line-count change. Product copy, never sweep noise.
    why:
      "#1847 honest label: 'coming soon' promised an iCloud Drive integration " +
      "that cannot ship (no public API). connect-details.js providers list now " +
      "states 'not available — Apple does not offer a public API'.",
    from: `              "iCloud Drive (coming soon)",`,
    to: `              "iCloud Drive (not available — Apple does not offer a public API)",`,
  },
  {
    id: "A1847-2",
    why:
      "#1847 honest label (card side): connect-capability.js iCloud Drive card " +
      "sub-label 'Apple ecosystem' -> 'No public API (Apple does not open " +
      "iCloud Drive)' so the registry card and the details list agree.",
    // [L229 re-anchor 2026-11-20, fay debt beat] buildCapabilityGroups
    // 636L->24L split moved the iCloud Drive card literal into
    // _capFilesDocumentsGroup() — the sub-label now sits at 14sp helper
    // indent, not the 18sp in-zone indent. from/to re-anchored to the live
    // shape (byte delta UNCHANGED: both sides lose the same 4 indent bytes);
    // the frozen .bak epoch keeps the old 18sp pre-image via fromBak (same
    // idiom as the C762 re-pins). Live `to` unique (count=1), live `from`
    // absent — verified by grep before this edit.
    from: `              sub: "Apple ecosystem",`,
    fromBak: `                  sub: "Apple ecosystem",`,
    to: `              sub: "No public API (Apple does not open iCloud Drive)",`,
  },
  {
    id: "W1119-A1",
    appliesTo: ["r18", "r19"],
    // r20 does NOT declare this: cc373fc0e already re-pinned its snapshot pin
    // file directly (__pins__/r20-connect-email-memory.json) — counting +43B
    // there too would double-count the same commit. r18/r19 derive their
    // expected size from THIS ledger, so the drift must be declared here.
    why:
      "3db019435 (2026-11-19) deduped startEmailMemorySync's three duplicated " +
      "show-setup/hide-progress/enable-start reset trios into one " +
      "resetEmailSyncPanel() owner and deleted the unreachable " +
      "else-if(result.error) branch under the !result.error guard (+13/-11 " +
      "lines, net +43B/+2L into every artifact that reassembles the memBody " +
      "zone). from/to below are the byte-exact git diff span of the whole " +
      "commit: old.replace(from, to) reproduces the post-commit file exactly " +
      "(single-replace replay verified, from unique in the pre-image).",
    from: `async function startEmailMemorySync() {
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
            } else if (result.error) {
              showToast(result.error, "error");
              if (setupEl) setupEl.style.display = "block";
              if (progressEl) progressEl.style.display = "none";
              if (startBtn) startBtn.disabled = false;
            }
          } else {
            const err =
              (result?.error) ||
              "Could not start sync. Check your email connection.";
            showToast(err, "error");
            if (setupEl) setupEl.style.display = "block";
            if (progressEl) progressEl.style.display = "none";
            if (startBtn) startBtn.disabled = false;
          }
        } catch (e) {
          if (window.YOY?.emailMemory?.offProgress)
            window.YOY.emailMemory.offProgress();
          showToast("Sync failed: " + (e.message || "Unknown error"), "error");
          if (setupEl) setupEl.style.display = "block";
          if (progressEl) progressEl.style.display = "none";
          if (startBtn) startBtn.disabled = false`,
    to: `// Single owner of the sync failure UI reset — was 3 duplicated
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
          resetEmailSyncPanel()`,
  },
  {
    id: "D1131-A1",
    appliesTo: [],
    why:
      "debt beat 1131 lane (d): collapsed the three inline account-row " +
      "failure-toast twins (toggleEmailAccount / markAccountVip / " +
      'removeEmailAccount catch sites, each showToast("<label> failed: " + ' +
      'e.message, "error")) into ONE owner _tailToastFail(label, e) ' +
      "defined immediately above toggleEmailAccount. Named _tailToastFail, " +
      "not _toastFail: hardware-mlx.js already owns a _toastFail on the same " +
      "page (classic scripts share global scope; index.html L17155/L17187). " +
      "Pure substitution — labels stay verbatim at call sites, output " +
      "byte-identical, zero logging delta. +210B/+6L into the tail zone, " +
      "which only r18 reassembles (r19/r20 rebuilds end before tailBody). " +
      "from/to = byte-exact span _renderEmailAccounts-fallback .. digest " +
      "marker; replayed last, so AME-C582-A1 (inside markAccountVip, inside " +
      "this span) is already applied in the pre-image.",
    from: `    listEl.innerHTML = '<div style="font-size:11px;color:#9ca3af;">' + e.message + '</div>';
  }
}

async function toggleEmailAccount(id, enabled) {
  try {
    await window.YOY.emailAccountsSetEnabled(id, enabled);
    showToast(enabled ? "\\u2705 Account active" : "\\u23F8 Account paused \\u2014 excluded from digests", "success");
    _renderEmailAccounts();
  } catch (e) { showToast("Toggle failed: " + e.message, "error"); }
}

async function markAccountVip(email) {
  if (!email) { showToast("No sender email on this account", "error"); return; }
  const domain = email.split("@")[1] || email;
  if (!confirm("Mark " + domain + " as VIP?\\nVIP senders bypass the digest schedule — you get instant push the moment their email lands.")) return;
  try {
    // AME C582 (SET-11): was window.YOY.email.vipAdd — there is no \`email\` namespace on the
    // preload bridge, so every click threw "Cannot read properties of undefined (reading
    // 'vipAdd')" and the ✦ Mark-VIP button never worked. The live method is emailMemory.vipAdd
    // (preload-parts/memory-account.js → channel email:vip-add).
    const r = await window.YOY.emailMemory.vipAdd(domain);
    if (r && r.success) { showToast("\\u2b50 " + domain + " added to VIP list", "success"); }
    else { showToast((r && r.error) || "VIP add failed", "error"); }
  } catch (e) { showToast("VIP add failed: " + e.message, "error"); }
}

async function removeEmailAccount(id) {
  if (!confirm("Remove this email account? (Archived emails stay on disk)")) return;
  try {
    await window.YOY.emailAccountsRemove(id);
    showToast("\\u2705 Account removed", "success");
    _renderEmailAccounts();
  } catch (e) { showToast("Remove failed: " + e.message, "error"); }
}

`,
    to: `    listEl.innerHTML = '<div style="font-size:11px;color:#9ca3af;">' + e.message + '</div>';
  }
}

// Single owner for the three account-row failure toasts (debt lane d, beat 1131):
// identical envelope, only the label differs — labels stay verbatim at call sites.
function _tailToastFail(label, e) {
  showToast(label + e.message, "error");
}

async function toggleEmailAccount(id, enabled) {
  try {
    await window.YOY.emailAccountsSetEnabled(id, enabled);
    showToast(enabled ? "\\u2705 Account active" : "\\u23F8 Account paused \\u2014 excluded from digests", "success");
    _renderEmailAccounts();
  } catch (e) { _tailToastFail("Toggle failed: ", e); }
}

async function markAccountVip(email) {
  if (!email) { showToast("No sender email on this account", "error"); return; }
  const domain = email.split("@")[1] || email;
  if (!confirm("Mark " + domain + " as VIP?\\nVIP senders bypass the digest schedule — you get instant push the moment their email lands.")) return;
  try {
    // AME C582 (SET-11): was window.YOY.email.vipAdd — there is no \`email\` namespace on the
    // preload bridge, so every click threw "Cannot read properties of undefined (reading
    // 'vipAdd')" and the ✦ Mark-VIP button never worked. The live method is emailMemory.vipAdd
    // (preload-parts/memory-account.js → channel email:vip-add).
    const r = await window.YOY.emailMemory.vipAdd(domain);
    if (r && r.success) { showToast("\\u2b50 " + domain + " added to VIP list", "success"); }
    else { showToast((r && r.error) || "VIP add failed", "error"); }
  } catch (e) { _tailToastFail("VIP add failed: ", e); }
}

async function removeEmailAccount(id) {
  if (!confirm("Remove this email account? (Archived emails stay on disk)")) return;
  try {
    await window.YOY.emailAccountsRemove(id);
    showToast("\\u2705 Account removed", "success");
    _renderEmailAccounts();
  } catch (e) { _tailToastFail("Remove failed: ", e); }
}

`,
  },
  {
    id: "W64-A10",
    appliesTo: ["r18", "r19", "r20"],
    why:
      "Row 46 step 2 (r46b): renderObProviderGrid() was the dead wizard-v2 ob-provider-grid " +
      "renderer — its only consumer, showOnboardingModal() in connect-oauth-test.js, rendered a " +
      "grid into #ob-provider-grid which the v3 wizard (onboarding-wizard.js) replaced. Dead code " +
      "deleted with its call site; the guard-asserts that pinned it were converted to stay-deleted " +
      "asserts in r90/r91/r92/r101/r120. Deletion is declared here so the lossless-split pin " +
      "stays hard instead of being relaxed.",
    from: '      function renderObProviderGrid() {\n        const grid = document.getElementById("ob-provider-grid");\n        if (!grid) return;\n        grid.innerHTML = OB_PROVIDERS.map(\n          (p) => `\n        <div id="ob-p-${p.id}" onclick="selectObProvider(\'${p.id}\')"\n          style="padding:12px;border:2px solid #E2E8F0;border-radius:12px;cursor:pointer;transition:all 0.2s;background:#fff;user-select:none;"\n          onmouseenter="if(\'${p.id}\'!==(_obSelectedProvider||\'\'))this.style.borderColor=\'#A5B4FC\'"\n          onmouseleave="if(\'${p.id}\'!==(_obSelectedProvider||\'\'))this.style.borderColor=\'#E2E8F0\'">\n          <div style="font-size:24px;">${p.emoji}</div>\n          <div style="font-weight:700;font-size:13px;margin-top:4px;">${p.name}</div>\n          <div style="display:inline-block;font-size:10px;font-weight:600;padding:2px 7px;border-radius:10px;margin-top:4px;background:${p.tagBg};color:${p.tagColor};">${p.tag}</div>\n        </div>`,\n        ).join("");\n      }\n\n',
    to: "",
  },
  {
    id: "W64-A11",
    appliesTo: ["r18", "r19", "r20"],
    why:
      "Row 46 step 2 (r46b): the showOnboardingModal() call site of the deleted v2 grid renderer. " +
      "Kept as a separate amendment because it lands in connect-oauth-test.js, not " +
      "connect-render.js — one anchor per edit, so a future revert of either half reds loudly.",
    from: "        renderObProviderGrid();\n",
    to: "",
  },
  {
    id: "W64-A12",
    appliesTo: ["r18"],
    why:
      "Row 46 step 2 (r46b): connect-tail.js auto-export rider for the deleted renderer. Scoped to " +
      "r18 only — r19/r20 reassemble blobs that end before the rider block.",
    from: "window.renderObProviderGrid = renderObProviderGrid;\n",
    to: "",
  },
  // [2026-11-22 Charles] R46B-C2/O2/T1 were removed from this ledger: #4340 and
  // #4341 were duplicate merges of the same r46b deletion, so the same three
  // edits were declared twice (W64-A10/A11/A12 above + R46B-C2/O2/T1). The
  // guard derives its expected size from the ledger, so the duplicate declarations
  // double-counted Δ-1062B/-18L and r18/r19 went red with the artifact itself
  // unchanged. One declaration per byte remains: W64-A10/A11/A12 (r20 needs A10/A11
  // too — the R46B copies were scoped to r18/r19 only).
  {
    id: "R46B-C1",
    why: "r46b #4340 (row 46 step 2): dead renderObProviderGrid mention removed from connect-render.js header comment. File headers are new-file docs, not part of the reassembled pre-cut artifact — no byte delta there; declared for audit only.",
    from: " * connectViaMCP / renderMacApps / renderObProviderGrid /",
    to: " * connectViaMCP / renderMacApps /",
    appliesTo: [],
  },
  {
    id: "R46B-O1",
    why: "r46b #4340 (row 46 step 2): dead renderObProviderGrid bare-name removed from connect-oauth-test.js header comment. Header is new-file doc, not artifact content — audit only.",
    from: "// renderObProviderGrid, renderResolvedIntegrationRegistry) resolve via global",
    to: "// renderResolvedIntegrationRegistry) resolve via global",
    appliesTo: [],
  },
  {
    id: "R46C-R1",
    why: "r46c (2026-11-22): the three ob-* auto-export riders (obConnectKey/obKeyInputChanged/obNextStep, −177B/−3L) left connect-tail.js when dead connect-onboarding.js was deleted — their functions no longer exist, so the riders are dead exports. Declared once, r18 only (tailBody is r18's artifact, C582).",
    from: "      window.obConnectKey                 = obConnectKey;\n      window.obKeyInputChanged            = obKeyInputChanged;\n      window.obNextStep                   = obNextStep;\n",
    to: "",
    appliesTo: ["r18"],
  },
  {
    id: "R46E-R1",
    why: "r46e (2026-11-22, row 46 step 4): wizard-v2 ob- duo deleted from connect-tab.js head — obSetStep + obToggleKeyVisibility (dead ids: zero ob-step-*/ob-dot-*/ob-success/ob-api-key-input/ob-key-toggle elements exist in src; wizard v3 owns the modal). Declared r18+r19 (both reassemble the head region).",
    from: 'function obSetStep(n) {\n  _obCurrentStep = n;\n  [1, 2, 3].forEach((i) => {\n    const el = document.getElementById("ob-step-" + i);\n    if (el) el.style.display = i === n ? "block" : "none";\n    const dot = document.getElementById("ob-dot-" + i);\n    if (dot) {\n      dot.style.width = i === n ? "24px" : "8px";\n      dot.style.background = i <= n ? "#fff" : "rgba(255,255,255,0.4)";\n    }\n  });\n  const successEl = document.getElementById("ob-success");\n  if (successEl) successEl.style.display = "none";\n}\n\nfunction obToggleKeyVisibility() {\n  const input = document.getElementById("ob-api-key-input");\n  const btn = document.getElementById("ob-key-toggle");\n  if (!input) return;\n  input.type = input.type === "password" ? "text" : "password";\n  if (btn) btn.textContent = input.type === "password" ? "👁" : "🙈";\n}\n\n',
    to: "",
    appliesTo: ["r18", "r19"],
  },
  {
    id: "R46E-R2",
    why: "r46e (2026-11-22, row 46 step 4): third head deletion — selectObProvider (dead ob-provider-grid/ob-p-*/ob-next-1 ids). Same declaration class as R46E-R1.",
    from: 'function selectObProvider(id) {\n  _obSelectedProvider = id;\n  document.querySelectorAll("#ob-provider-grid > div").forEach((el) => {\n    const pid = el.id.replace("ob-p-", "");\n    el.style.borderColor = pid === id ? "#0284c7" : "#E2E8F0";\n    el.style.background = pid === id ? "#EBF5FF" : "#fff";\n    el.style.transform = pid === id ? "scale(1.02)" : "scale(1)";\n  });\n  const nextBtn = document.getElementById("ob-next-1");\n  if (nextBtn) {\n    nextBtn.disabled = false;\n    nextBtn.style.opacity = "1";\n  }\n}\n\n',
    to: "",
    appliesTo: ["r18", "r19"],
  },
  {
    id: "R46E-R3",
    why: "r46e (2026-11-22, row 46 step 4): showOnboardingModal structural-fallback comment rewritten to record the trio deletion (audit trail in the live oauth part; carried into r18/r19 reassembly).",
    from: "        // The ob-step DOM path below remains as a structural fallback.\n",
    to: "        // [r46e 2026-11-22, row 46 step 4] wizard-v2 ob- trio deleted from the\n        // head: zero ob-step-*/ob-api-key-input ids exist anywhere in src;\n        // index.html paints this modal as wizard-v3 obw-*.\n",
    // 2026-11-23 21:05 retired: #4460 rewrote the whole showOnboardingModal body (gate re-check at the boundary), so this
    // comment no longer exists in ANY artifact. Keeping it applied to r19 asserted a line that was deliberately deleted —
    // the pin was measuring history, not the tree. The body it described is now covered by the re-pinned baseline.
    appliesTo: [],
  },
  {
    id: "R46E-R4",
    why: "r46e (2026-11-22, row 46 step 4): the three dead fallback call-sites (obSetStep(1) etc.) removed from showOnboardingModal — the ob- functions no longer exist; the calls were unreachable dead references.",
    from: "        _obCurrentStep = 1;\n        _obSelectedProvider = null;\n        obSetStep(1);\n",
    to: "",
    appliesTo: ["r18", "r19"],
  },
  {
    id: "R46E-R5",
    why: "r46e (2026-11-22, row 46 step 4): the trio's auto-export riders left connect-tail.js with the functions (dead exports of deleted symbols). Declared once, r18 only (tailBody is r18's artifact, C582) — same governance as R46C-R1.",
    from: "      window.obToggleKeyVisibility        = obToggleKeyVisibility;\nwindow.obSetStep = obSetStep;\nwindow.selectObProvider = selectObProvider;\n",
    to: "",
    appliesTo: ["r18"],
  },
  {
    id: "R4402-R1",
    why: "3c4fbd9df (#4402, 2026-11-22 23:29) first-impression pass, defect F4: 'Skip for now' was undone because the async first-run boot hook (checkFirstRunOnboarding) could already be in flight when obwDismiss hid the modal, so it re-showed it. The fix is a 6-line bail-out (+504B/+6L) when #onboarding-modal already carries obw-show. Real behaviour on main (Boss field report 23:13), declared r18+r19 (both reassemble the connect-tab head zone); r20's blob ends before it (C582). [scope fix 2026-11-23 00:4x, David: entry landed in 1532d6685 with appliesTo r18-only, contradicting this why-note; r19 G2 measured +504B red (231875 vs 231371) -> adds r19, measured.]",
    from: '    if (localStorage.getItem("YOY-onboarding-dismissed") === "1") return;\n    const keys = (await window.YOY.loadApiKeys()) || [];',
    to: '    if (localStorage.getItem("YOY-onboarding-dismissed") === "1") return;\n    // [2026-11-22 Boss] Skip race: if the user just pressed "Skip for now", obwDismiss set the\n    // flag AND hid the modal — but this async boot path may already be in flight from before\n    // the click. Re-showing here is what made Skip read as broken ("dismissed, it came back").\n    // A modal that is currently shown must never be re-shown by the boot hook.\n    var _obwModal = document.getElementById("onboarding-modal");\n    if (_obwModal && _obwModal.classList.contains("obw-show")) return;\n    const keys = (await window.YOY.loadApiKeys()) || [];',
    appliesTo: ["r18", "r19"],
  },
  {
    id: "R4538-R1",
    appliesTo: ["r18"],
    why:
      "a9e28d244 (#4538, 2026-11-24 04:20): 'Always Allow' in the HITL approval gate claimed permanence it had not " +
      "stored. saveApprovedTool answers {success:false} on an unwritable config (read-only dir, locked keyring, full " +
      "disk); the old catch only console.warn'd, then unconditionally answered \"always\" and toasted 'permanently " +
      "trusted — won't ask again', so the next turn asked again and the app looked like it forgot the choice. Now the " +
      "scope is 'always' only when the save was confirmed, otherwise the click is honoured for this turn ('once') " +
      "with an honest error toast (+1252B/+19L, measured against f5e81587b). Declared once, r18 only — tailBody is " +
      "r18's artifact (C582).",
    from: '              // Save to permanent approved list, then approve this request\n              try {\n                if (window.YOY?.saveApprovedTool)\n                  // [2026-11-24 #4563] pass the arguments the user was actually shown: the main\n                  // process persists a SCOPED key for argument-scoped tools, so "Always Allow" on\n                  // `ls -la` stops authorising every later command forever.\n                  assertIpcOk(await window.YOY.saveApprovedTool(toolName, args), "save approved tool");\n              } catch (e) { console.warn("[renderer:connect-tab:5270]", e); }\n              respond(true, "always");\n              const toolLabel = label.replace(/^[^\\s]+\\s/, "");\n              showToast(\n                `\u2b50 ${toolLabel} is now permanently trusted \u2014 won\'t ask again`,\n                "success",\n              );\n',
    to: '              // Save to permanent approved list, then approve this request.\n              // The toast must not claim more than was stored: saveApprovedTool answers {success:false}\n              // when the config write fails (read-only dir, locked keyring, full disk). Previously the\n              // catch only console.warn\'d, the request was still answered "always", and the user was told\n              // "permanently trusted \u2014 won\'t ask again" \u2014 so the NEXT turn asked again and the app looked\n              // like it forgot. That is the same silent-lie family approval-memory.js exists to stop; this\n              // is the renderer half. On failure we still honour the click for this turn ("once"), but we\n              // say so honestly instead of promising permanence.\n              let savedPermanently = false;\n              if (window.YOY?.saveApprovedTool) {\n                try {\n                  // [2026-11-24 #4563] pass the arguments the user was actually shown: the main\n                  // process persists a SCOPED key for argument-scoped tools, so "Always Allow" on\n                  // `ls -la` stops authorising every later command forever.\n                  assertIpcOk(await window.YOY.saveApprovedTool(toolName, args), "save approved tool");\n                  savedPermanently = true;\n                } catch (e) { console.warn("[renderer:connect-tab:5270]", e); }\n              } else {\n                console.warn("[renderer:connect-tab:5270] saveApprovedTool is unavailable in preload");\n              }\n              respond(true, savedPermanently ? "always" : "once");\n              const toolLabel = label.replace(/^[^\\s]+\\s/, "");\n              if (savedPermanently) {\n                showToast(\n                  `\u2b50 ${toolLabel} is now permanently trusted \u2014 won\'t ask again`,\n                  "success",\n                );\n              } else {\n                showToast(\n                  `\u26a0\ufe0f ${toolLabel} allowed this time, but the setting could not be saved \u2014 you will be asked again`,\n                  "error",\n                );\n              }\n',
  },
  {
    id: "W68-A1",
    appliesTo: ["r18", "r19"],
    why:
      "w68 (2026-11-25, PR #4680 rebase): the email connect wizard rendered 'connected' for a config write it never " +
      "confirmed. The primary connect site now routes saveConfig through the shared assertIpcOk() guard " +
      "(ipc-result.js), so a {success:false} answer throws into the existing catch instead of painting a green " +
      "connected state. No logic removed; +2 comment lines. Declared for r18 AND r19 because wizBody is spliced " +
      "into both pre-split artifacts (C582).",
    from: `              email: email,
              connected: true,
            });
            await window.YOY.saveConfig(cfg);
            updateConnectSummary();`,
    to: `              email: email,
              connected: true,
            });
            // [W68-saveConfig-guard] A {success:false} answer is a FAILURE, not a save.
            // Ignoring it painted "connected" for a connection that was never persisted.
            assertIpcOk(await window.YOY.saveConfig(cfg), "save email connection");
            updateConnectSummary();`,
  },
  {
    id: "W68-A2",
    appliesTo: ["r18", "r19"],
    why:
      "w68: the IMAP branch of the same defect class — an unconfirmed saveConfig (read-only data dir, locked " +
      "keyring, full disk) still rendered 'IMAP (host)' as connected. Same guard, no behaviour removed.",
    from: `            cfg.connectors.email = { provider: "imap", email, connected: true, imapHost, imapPort, smtpHost, smtpPort };
            await window.YOY.saveConfig(cfg);`,
    to: `            cfg.connectors.email = { provider: "imap", email, connected: true, imapHost, imapPort, smtpHost, smtpPort };
            assertIpcOk(await window.YOY.saveConfig(cfg), "save IMAP connection");`,
  },
  {
    id: "W68-A3",
    appliesTo: ["r18", "r19"],
    why:
      "w68: the Gmail OAuth branch — same silent-lie class; an unpersisted OAuth result must not render " +
      "'Gmail (OAuth)' as connected.",
    from: `              email: result.email,
              connected: true,
            });
            await window.YOY.saveConfig(cfg);`,
    to: `              email: result.email,
              connected: true,
            });
            assertIpcOk(await window.YOY.saveConfig(cfg), "save Gmail connection");`,
  },
  {
    id: "W68-A4",
    appliesTo: ["r18", "r19"],
    why:
      "w68: disconnect — the wizard cleared its own state even when the config write failed, so the next launch " +
      "re-showed a connection the user had just removed. Guarded like the other three sites.",
    from: `          await window.YOY.saveConfig(cfg);
          delete connectState.email;`,
    to: `          assertIpcOk(await window.YOY.saveConfig(cfg), "save email disconnect");
          delete connectState.email;`,
  },
  {
    id: "W64-A13",
    appliesTo: ["r18"],
    why:
      "w-inj1: _ctEsc() helper inserted — email-account rows render a.label (user-editable), a.email, " +
      "a.provider, a.id into innerHTML. None were escaped, so a crafted account label could execute " +
      "script in the renderer (XSS). Helper must live in the artifact for the row-template amendment to reference.",
    from: `      // ================================================
      // FEEDBACK FAB (Phase 3B — Beta Program)
      // ================================================`,
    to: `// [w-inj1] renderer innerHTML hardening — account rows (label/email/provider/id)
// are user- or provider-controlled; escape before interpolation.
function _ctEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

      // ================================================
      // FEEDBACK FAB (Phase 3B — Beta Program)
      // ================================================`,
  },
  {
    id: "W64-A14",
    appliesTo: ["r18"],
    why:
      "w-inj1: _renderEmailAccounts() row template — a.label/a.email/a.provider/a.id wrapped with " +
      "_ctEsc() before innerHTML concat. Safe contexts (ternary condition, !== comparison) left bare. " +
      "RED proof: connect-tail-inj1-escape.test.js fails on the unamended artifact (bare field in concat).",
    from: `          '<div style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + a.label + (a.email ? ' <span style="color:#6b7280;font-weight:400;">\\u00b7 ' + a.email + '</span>' : '') + '</div>' +
          '<div style="font-size:10px;color:#6b7280;">' + a.provider + (a.enabled ? "" : " \\u00b7 paused") + '</div>' +`,
    to: `          '<div style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + _ctEsc(a.label) + (a.email ? ' <span style="color:#6b7280;font-weight:400;">\\u00b7 ' + _ctEsc(a.email) + '</span>' : '') + '</div>' +
          '<div style="font-size:10px;color:#6b7280;">' + _ctEsc(a.provider) + (a.enabled ? "" : " \\u00b7 paused") + '</div>' +`,
  },
  {
    id: "W64-A15",
    appliesTo: ["r18"],
    why:
      "w-inj1: onclick handler args in email-account rows — a.id/a.email flowed into inline " +
      "onclick attribute strings unescaped. Same XSS class as A14, different template lines.",
    from: `          '<input type="checkbox" ' + (a.enabled ? "checked" : "") + ' onchange="toggleEmailAccount(\\'' + a.id + '\\', this.checked)" style="cursor:pointer;">' +`,
    to: `          '<input type="checkbox" ' + (a.enabled ? "checked" : "") + ' onchange="toggleEmailAccount(\\'' + _ctEsc(a.id) + '\\', this.checked)" style="cursor:pointer;">' +`,
  },
  {
    id: "W64-A16",
    appliesTo: ["r18"],
    why:
      "w-inj1: markAccountVip/removeEmailAccount onclick args — a.email/a.id into inline " +
      "attribute strings unescaped. Completes the w-inj1 escape coverage for this template.",
    from: `        '<button onclick="markAccountVip(\\'' + a.email + '\\')" style="border:none;background:none;color:#f59e0b;cursor:pointer;font-size:12px;padding:2px;" title="Mark sender domain as VIP — instant push, never wait for digest">\\u2726</button>' +
        (a.id !== "primary" ? '<button onclick="removeEmailAccount(\\'' + a.id + '\\')" style="border:none;background:none;color:#ef4444;cursor:pointer;font-size:12px;padding:2px;" title="Remove">\\u2715</button>' : '<span style="font-size:10px;color:#9ca3af;padding:0 4px;">primary</span>') +`,
    to: `        '<button onclick="markAccountVip(\\'' + _ctEsc(a.email) + '\\')" style="border:none;background:none;color:#f59e0b;cursor:pointer;font-size:12px;padding:2px;" title="Mark sender domain as VIP — instant push, never wait for digest">\\u2726</button>' +
        (a.id !== "primary" ? '<button onclick="removeEmailAccount(\\'' + _ctEsc(a.id) + '\\')" style="border:none;background:none;color:#ef4444;cursor:pointer;font-size:12px;padding:2px;" title="Remove">\\u2715</button>' : '<span style="font-size:10px;color:#9ca3af;padding:0 4px;">primary</span>') +`,
  },
  {
    id: "W64-A17",
    appliesTo: ["r18"],
    why:
      "A6 internal:tool-approval-denied-path (2026-12-10): connect-tail.js respond() removed the approval " +
      "overlay BEFORE answering main. The overlay is the only surface carrying the click handler, so the " +
      "answer was fire-and-forget and a throw inside the preload bridge escaped the click handler after " +
      "the dialog was already gone: the user's answer was lost — no dialog on screen, main waited " +
      "out its 60s timeout and auto-rejected, and the Deny was never recorded as the user's decision. " +
      "Now the bridge is called while " +
      "the dialog is still up, a failing bridge is reported (console sentinel) instead of thrown, and " +
      "the overlay is dismissed afterwards (main's gate is settle-once, so no double answer). " +
      "RED proof: a6-tool-approval-denied-path.test.js fails on the unamended artifact " +
      "(overlayPresentAtCall false; Allow with a throwing bridge throws out of the handler). " +
      "r18 only: connect-tail.js is reassembled solely by r18 (AME C582 scoping).",
    from: `          function respond(approved, remember) {
            const el = document.getElementById(
              \`devmode-approval-overlay-\${requestId}\`,
            );
            if (el) el.remove();
            if (window.YOY?.respondToolApproval) {
              window.YOY.respondToolApproval(
                requestId,
                approved,
                remember || "once",
              );
            }
          }`,
    to: `          function respond(approved, remember) {
            // [A6 internal:tool-approval-denied-path 2026-12-10] Answer FIRST, dismiss SECOND.
            // This overlay is the only surface that carries the click handler. The old order
            // (el.remove(), then respondToolApproval) made the answer fire-and-forget: a throw
            // inside the preload bridge escaped the click handler after the dialog was already
            // gone, so the user's answer was lost — no dialog left, main waited out its 60s
            // timeout and auto-rejected, and the Deny was never recorded as the user's decision.
            // The bridge is now called while the dialog is still on screen, and a failing
            // bridge is reported instead of thrown. Main's gate is settle-once, so removing the
            // overlay afterwards (and any later backdrop click) can never double-answer.
            const el = document.getElementById(
              \`devmode-approval-overlay-\${requestId}\`,
            );
            const respondFn = window.YOY?.respondToolApproval;
            if (typeof respondFn === "function") {
              try {
                respondFn.call(
                  window.YOY,
                  requestId,
                  approved,
                  remember || "once",
                );
              } catch (e) {
                // Keep the console sentinel: the answer was NOT delivered.
                console.warn(
                  "[renderer:connect-tab:5270] tool-approval response not delivered:",
                  (e && e.message) || e,
                );
              }
            } else {
              console.warn(
                "[renderer:connect-tab:5270] respondToolApproval is unavailable in preload",
              );
            }
            if (el) el.remove();
          }`,
  },
  {
    id: "OPENITEMS-A1",
    appliesTo: ["r18", "r19"],
    why: "2026-12-21 'Needs your reply' section in the connected-email settings screen: a new block AFTER the Actions block that renders the EmailMemory open items (what still needs the user's reply). The email:memory-open-items IPC handler existed but had no preload bridge method, so the renderer could never read the index. Declared r18+r19 because wizBody is spliced into both.",
    from: "              '<button onclick=\"disconnectEmail()\" style=\"width:100%;padding:10px;background:#fff;color:#dc2626;border:1.5px solid #fecaca;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;\">Disconnect Email</button>' +\n            '</div>' +\n          '</div>';",
    to: "              '<button onclick=\"disconnectEmail()\" style=\"width:100%;padding:10px;background:#fff;color:#dc2626;border:1.5px solid #fecaca;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;\">Disconnect Email</button>' +\n            '</div>' +\n            '<div style=\"border-top:1px solid var(--border);padding-top:14px;margin-top:14px;\">' +\n              '<div style=\"font-weight:700;font-size:13px;margin-bottom:8px;\">Needs your reply</div>' +\n              '<div style=\"font-size:11px;color:#6b7280;margin-bottom:10px;\">What YOY found in your mailbox that is still waiting on you.</div>' +\n              '<div id=\"email-open-items-list\" style=\"display:flex;flex-direction:column;gap:6px;\"></div>' +\n            '</div>' +\n          '</div>';",
  },
  {
    // [2026-12-22 Hugo] W5 open-items aging folded into OPENITEMS-A2's `to`
    id: "OPENITEMS-A2",
    appliesTo: ["r18", "r19"],
    why: "2026-12-21 'Needs your reply': the new _renderOpenItems() function, placed after startEmailSyncFromSettings (outside the VIPUI-A2 declaration region). Reads YOY.emailMemory.memoryOpenItems({limit:5}) and renders up to 5 unresolved asks/promises. Same feature as OPENITEMS-A1; declared r18+r19.",
    from: '      async function startEmailSyncFromSettings() {\n        closeConnectWizard();\n        showToast("Starting email sync...", "info");\n        try {\n          await window.YOY.emailMemory.startSync({ since: "3m" });\n        } catch (e) { _emailErr("Sync error: ", e.message); }\n      }\n',
    to: '      async function startEmailSyncFromSettings() {\n        closeConnectWizard();\n        showToast("Starting email sync...", "info");\n        try {\n          await window.YOY.emailMemory.startSync({ since: "3m" });\n        } catch (e) { _emailErr("Sync error: ", e.message); }\n      }\n\n      // ── Needs your reply (EmailMemory open items) — 2026-12-21 ─────────────\n      // email:memory-open-items shipped in email-handlers.js and the LLM could call it\n      // via the email_memory tool, but the preload bridge never exposed it, so the user\n      // had no way to see what is still waiting on them. Read-only list.\n      async function _renderOpenItems() {\n        const el = document.getElementById("email-open-items-list");\n        if (!el) return;\n        try {\n          if (typeof window.YOY?.emailMemory?.memoryOpenItems !== "function") {\n            el.innerHTML = \'<div style="font-size:11px;color:#9ca3af;">Unavailable in this build.</div>\';\n            return;\n          }\n          const r = await window.YOY.emailMemory.memoryOpenItems({ limit: 5 });\n          const items = (r && Array.isArray(r.items)) ? r.items : [];\n          if (!items.length) {\n            el.innerHTML = \'<div style="font-size:11px;color:#9ca3af;">Nothing waiting on you.</div>\';\n            return;\n          }\n          el.innerHTML = items.map((it) => {\n            const who = _vipEsc(it.address || "");\n            const txt = _vipEsc(it.text || "");\n            const kind = it.kind === "promise" ? "You promised" : "They asked";\n            const age = typeof it.ageDays === "number" ? (it.ageDays === 0 ? "today" : it.ageDays + "d ago") : "";\n            const meta = [who, kind, age].filter(Boolean).join(" \\u00b7 ");\n            const stale = it.stale === true;\n            return \'<div style="border:1px solid var(--border);border-radius:8px;padding:8px 10px;\' + (stale ? \'opacity:0.6;\' : \'\') + \'">\' +\n              \'<div style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">\' + txt + \'</div>\' +\n              \'<div style="font-size:11px;color:#6b7280;">\' + meta + (stale ? \' \\u00b7 stale\' : \'\') + \'</div>\' +\n            \'</div>\';\n          }).join("");\n        } catch (e) {\n          el.innerHTML = \'<div style="font-size:11px;color:#9ca3af;">Open items unavailable</div>\';\n        }\n      }\n',
  },
  {
    // [2026-12-22 Hugo] Extensions 6-bug fix bundle — email connect refresh
    id: "EXT6BUG-A1",
    appliesTo: ["r18", "r19"],
    why: "2026-12-22 Extensions 6-bug fix: after a successful email connect the wizard now calls extRefreshAccounts() so the accounts-first panel repaints (the Email card kept reading 'No email account connected yet' until a manual Refresh / reopen). Declared r18+r19 because wizBody is spliced into both.",
    from: '        } catch (e) { console.warn("[email-wizard] auto-index kick-off non-fatal:", e?.message || e); }\n      }',
    to: '        } catch (e) { console.warn("[email-wizard] auto-index kick-off non-fatal:", e?.message || e); }\n        // [ext-refresh-fix] repaint the accounts-first panel right away — without\n        // this the Email card still read "No email account connected yet" until\n        // a manual Refresh / reopening Settings.\n        try {\n          if (typeof extRefreshAccounts === "function") extRefreshAccounts();\n        } catch (e) { console.warn("[email-wizard] ext refresh non-fatal:", e?.message || e); }\n      }',
  },
  {
    id: "VIDMODEL-A1",
    appliesTo: ["r18", "r19"],
    why: "2026-12-23 capability video model lists were stale vs the only-truth registry (src/ai/ai-model-registry.json, audited 2026-12-15): openai sora-1 era was removed and sora-2/sora-2-pro are hidden/retired (D41-F001) — offering them produced 404s for every user; runway gen-4/gen-3-alpha replaced by gen4_5/gen4_turbo; google veo-2 replaced by veo-3.1-generate-preview. Declared r18+r19 because connect-tab.js is reassembled by both.",
    from: `    videogen: {
      openai: ["sora-1"],
      minimax: ["video-01", "hailuo-02"],
      runway: ["gen-4", "gen-3-alpha"],
      kling: ["kling-v2"],
      google: ["veo-2"],`,
    to: `    videogen: {
      // Registry truth (2026-12-15): no selectable OpenAI video models (sora-2/pro hidden).
      openai: [],
      minimax: ["video-01", "hailuo-02"],
      runway: ["gen4_5", "gen4_turbo"],
      kling: ["kling-v2"],
      google: ["veo-3.1-generate-preview"],`,
  },
];

/**
 * Amendments that apply to a given test's artifact.
 *
 * AME C582: r18, r19 and r20 pin three DIFFERENT pre-split blobs sharing one
 * ledger. A fix that lands in a file only one artifact reassembles (say
 * connect-tail.js, which r19/r20's blobs end before) must not count toward the
 * other two, or their expected size drifts by exactly the fix's byte count and
 * they go red for a change that never touched their lineage. Entries without
 * `appliesTo` apply everywhere (the W64 originals).
 */
function amendmentsFor(testId) {
  return AMENDMENTS.filter((a) => !a.appliesTo || a.appliesTo.includes(testId));
}

/** Net UTF-8 byte growth of the declared amendments. */
function deltaBytes(amendmentList = AMENDMENTS) {
  return amendmentList.reduce(
    (n, a) =>
      a.type === "EPOCH"
        ? n // epoch declarations carry no byte delta by construction
        : n + Buffer.byteLength(a.to, "utf8") - Buffer.byteLength(a.from, "utf8"),
    0,
  );
}

/** Net newline growth of the declared amendments. */
function deltaLines(amendmentList = AMENDMENTS) {
  const nl = (s) => (s.match(/\n/g) || []).length;
  return amendmentList.reduce((n, a) => (a.type === "EPOCH" ? n : n + nl(a.to) - nl(a.from)), 0);
}

/**
 * Apply every declared amendment to a PRE-amendment artifact (e.g. a frozen
 * legacy .bak snapshot), producing the expected post-amendment bytes.
 *
 * Added 2026-10-18 (W64 follow-up fix): the optional local `.bak` comparison
 * in r18/r19/r20 was written BEFORE any amendment existed, so after W64 the
 * frozen snapshot could never match the rebuilt (amended) artifact — the
 * three guards went permanently red on any machine holding a .bak and were
 * mislabeled "environment red". Comparing against applyAmendments(bak)
 * restores the check's original meaning: "the split is still lossless,
 * modulo every DECLARED amendment".
 *
 * Throws if a pre-image is missing (a .bak that predates an amendment's
 * `from` text is a lineage anomaly worth failing loudly on).
 */
function applyAmendments(artifact, amendmentList = AMENDMENTS) {
  let out = artifact;
  for (const a of amendmentList) {
    if (a.type === "EPOCH") continue; // declared epoch, no pre-image to patch
    // [C762 re-pin] An amendment re-anchored to the live (post-reformat) shape
    // may declare `fromBak` — the byte-exact pre-image in the FROZEN snapshot
    // epoch — so replaying a .bak still finds its pre-image. Only the frozen
    // epoch carries the old shape, so fall back only when `from` is absent and
    // `fromBak` is present and found; anything else stays a loud lineage error.
    let pre = a.from;
    if (!out.includes(pre) && a.fromBak && out.includes(a.fromBak)) pre = a.fromBak;
    if (!out.includes(pre)) {
      throw new Error(`amendment ${a.id}: pre-image not found in artifact — lineage anomaly`);
    }
    out = out.replace(pre, a.to);
  }
  return out;
}

/**
 * [C762 re-pin] Frozen-epoch replay: after applying every classic amendment to
 * the frozen .bak, the result and the live rebuild must agree at TOKEN level,
 * modulo the punctuation classes licensed by C762-R1 (whitespace/indent/re-wrap,
 * string quotes, redundant parens, trailing commas). canon() deletes exactly
 * those char classes from BOTH sides; anything else — a renamed identifier, a
 * changed literal, reordered tokens — still diverges and reds with a windowed
 * message. The live-side pin above stays byte-exact; this is the frozen-side
 * counterpart, so the lineage chain stays provable across a formatting epoch.
 */
function canon(s) {
  return s.replace(/[\s'"`()]/g, "").replace(/,/g, "");
}
function replayFrozen(rebuilt, frozen, amendmentList = AMENDMENTS, opts = {}) {
  // [Ring 96 2026-11-11] The frozen snapshots predate the #1698 comment sweep
  // (55dbee965), so a raw compare can never pass again on a chain that sweep
  // touched. opts.strip lets a caller pass the reverse-map (stripSweep) so BOTH
  // sides are reduced by the same allowlisted-comment function: the compare
  // stays symmetric, and any genuine code delta still diverges loudly (only
  // exact allowlisted comment text is skipped, never a regex guess).
  const strip = typeof opts.strip === "function" ? opts.strip : (x) => x;
  const amended = strip(applyAmendments(frozen, amendmentList));
  const A = canon(strip(rebuilt));
  const B = canon(amended);
  if (A !== B) {
    let i = 0;
    while (i < Math.min(A.length, B.length) && A[i] === B[i]) i++;
    throw new Error(
      `frozen-epoch replay diverges at canon offset ${i} (lens ${A.length} live vs ${B.length} frozen):\n  live  ="${A.slice(Math.max(0, i - 40), i + 60)}"\n  frozen="${B.slice(Math.max(0, i - 40), i + 60)}"`,
    );
  }
  return true;
}

module.exports = { AMENDMENTS, deltaBytes, deltaLines, applyAmendments, amendmentsFor, replayFrozen };
