/**
 * R27 — channel-functions.js channel-save family split lineage guard (AME Cycle 21)
 * 契約: channel-functions.js 原檔（pinned commit 19c07ddb3748 = Cycle 20）lines 848-1288
 *       （17 個 channel-save 家族函數宣告）係 channel-save-functions.js 檔頭
 *       註釋之後嘅 byte-verbatim 區段；head 原位刪除該區段（無 seam 回注 —
 *       函數係 classic-script global declarations，經 global lexical scope 橋接）。
 * 幾何: 中段家族抽取（同 Cycle 13/14 middle-cut 同族；fossil-indent 檔案）。
 * 跨檔語義: 兩檔都係 defer classic script，part 標籤排 head 標籤之前
 *       （index.html load-order load-bearing）：head 的 window.X = X export
 *       riders 在 head load 時刻經 global lexical scope 解析到 part 已建的
 *       global bindings。part 消費嘅外部符號（confirmAndSaveChannel
 *       @channel-device、showToast/restoreChatInput@ui-utilities）defer 更早。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA + zone sha256。
 * 制度（Cycle 19 起）: 所有 SHA 由 git rev-parse 於手術時 runtime-derive。
 */
// [Charles 11:05 2026-11-13 pin-hardening 4/14] live-file byte-equal pins are
// now sha256 content snapshots (helpers/pin-snapshot.js): a reviewed refactor
// re-pins in the SAME PR instead of redding main. Structural guards + the
// amendment ledger stay unconditional.
import { execSync } from "child_process";
import { pinnedSource } from "./helpers/lineage-common.js";
import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { applyAmendments } from "./_lineage-amendments";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";

const REPO = path.join(__dirname, "..", "..");
const HEAD_FILE = path.join(REPO, "renderer/js/channel-functions.js");
const PART = path.join(REPO, "renderer/js/channel-save-functions.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "19c07ddb374806986db17848cce277e39429bbfe"; // pre-split base (Cycle 20, runtime-derived)
const BLOB_PIN = "6958bec3a97da1e749ea237e6c8331a68431c424"; // channel-functions.js blob at base
const ZONE_SHA = "741e356e26013377e1a073745827d53b1977b0d9cc4c64a14f87b4dbf0b61b5d"; // sha256 of pinned lines 848-1288 (joined form)

const ZONE_START = 848; // 1-based: '      async function saveDiscord() {'
const ZONE_END = 1288; // 1-based: closing '      }' of saveTwilio

// ── Declared lineage amendments (W61) ──────────────────────────────────
const AMENDMENTS = [
  {
    id: "W60-saveWhatsApp-guard",
    why: "W60 renderer-await-safety: await window.YOY.saveChannel('whatsapp') had no try/catch, so a failed save skipped the error toast and left the save button flashed + chat input unrestored while the UI implied the channel was connected.",
    from:
      '        await window.YOY.saveChannel("whatsapp", config);\n' +
      '        showToast("✅ WhatsApp connected!", "success");\n',
    to:
      "        try {\n" +
      '          await window.YOY.saveChannel("whatsapp", config);\n' +
      "        } catch (e) {\n" +
      '          console.error("saveWhatsApp failed:", e);\n' +
      '          showToast("❌ WhatsApp save failed: " + (e?.message || e), "error");\n' +
      "          restoreChatInput();\n" +
      "          return;\n" +
      "        }\n" +
      '        showToast("✅ WhatsApp connected!", "success");\n',
  },
];

// ── Declared HEAD amendments (W67, 2026-10-18) ─────────────────────────
// These edits live in the HEAD file, OUTSIDE the 848-1288 split zone, so they
// are NOT applied to the zone pin in G3 — they are applied to the rebuilt head
// in G4. Any UNDECLARED head edit still fails G4.
const HEAD_AMENDMENTS = [
  {
    id: "D4026-tunnel-catch-log",
    why: "PR #4026 debt row: checkTunnelStatus catch was a bare /* ignore */ — a failed tunnel status probe vanished with zero trail. Bounded one-line console.log (verbatim form of superseded #3968).",
    from: "        } catch (e) {\n          /* ignore */\n        }\n",
    to: '        } catch (e) {\n          console.log(\"[channels] tunnel status check failed:\", e && e.message);\n        }\n',
  },
  {
    id: "D4026-qr-single-owner",
    why: "PR #4026 debt row: _renderQRInSection built the same 7-line createElement(img) literal twice (if/else). Hoisted single owner above the branch; both branches just place it (same transform as superseded #3968).",
    from: '        if (existing) {\n          // Replace canvas/old-img with a clean <img>\n          const img = document.createElement(\"img\");\n          img.src = src;\n          img.width = 240;\n          img.height = 240;\n          img.className = \"yoy-qr-img\";\n          img.style.cssText = \"display:block;margin:0 auto;border-radius:4px;\";\n          img.alt = \"YOY Chat QR Code\";\n          existing.replaceWith(img);\n        } else {\n          // Edge case: neither canvas nor img found — append fresh img\n          const img = document.createElement(\"img\");\n          img.src = src;\n          img.width = 240;\n          img.height = 240;\n          img.className = \"yoy-qr-img\";\n          img.style.cssText = \"display:block;margin:0 auto;border-radius:4px;\";\n          img.alt = \"YOY Chat QR Code\";\n          const loadingDiv = container.querySelector(\"#yoy-link-loading\");\n',
    to: '        // Single owner: one img built here, both branches just place it\n        const img = document.createElement(\"img\");\n        img.src = src;\n        img.width = 240;\n        img.height = 240;\n        img.className = \"yoy-qr-img\";\n        img.style.cssText = \"display:block;margin:0 auto;border-radius:4px;\";\n        img.alt = \"YOY Chat QR Code\";\n        if (existing) {\n          // Replace canvas/old-img with a clean <img>\n          existing.replaceWith(img);\n        } else {\n          // Edge case: neither canvas nor img found — append fresh img\n          const loadingDiv = container.querySelector(\"#yoy-link-loading\");\n',
  },
  {
    id: "W67-qr-no-third-party-doc",
    why: "#4692 part 2: the doc comment above the QR render still advertised the removed third-party fallback. A comment that describes deleted behaviour is how the next reader reintroduces it.",
    from: `       * Fallback: free public QR API (no auth) if no local data URL provided.`,
    to: `       * NO third-party fallback: the link is a one-time secret; if the local
       * render fails we show an honest error and let the user Copy Link.`,
  },
  {
    id: "W67-qr-no-third-party",
    why: "#4692 (security): the QR slot fell back to https://api.qrserver.com with the one-time device-invite URL as the `data` parameter whenever the local render failed — a device secret POSTed to a public third party, invisible to the user, in a product whose claim is that data never leaves the machine. The fallback is now gone: a failed render paints a visible error inside the QR slot and the invite URL stays available for Copy Link. No invite material can leave the process on this path.",
    from: `        const src =
          qrDataUrl ||
          "https://api.qrserver.com/v1/create-qr-code/?size=240x240&ecc=M&data=" +
            encodeURIComponent(linkUrl || "");
`,
    to: `        const resolved =
          typeof window.qrSourceFor === "function"
            ? window.qrSourceFor(qrDataUrl)
            : { ok: !!qrDataUrl, src: qrDataUrl || null, error: "QR unavailable" };
        if (!resolved.ok) {
          // Visible failure, inside the QR slot. The invite URL is still in
          // #yoy-chat-link for Copy Link, so the user is never stuck.
          const errEl = document.createElement("div");
          errEl.className = "yoy-qr-error";
          errEl.style.cssText =
            "padding:16px;text-align:center;color:#F87171;font-size:13px;line-height:1.5;";
          errEl.textContent = resolved.error;
          if (existing) existing.replaceWith(errEl);
          else container.replaceChildren(errEl);
          if (typeof showToast === "function") showToast("❌ " + resolved.error, "error");
          console.error("[YOY Link] QR unavailable:", resolved.error, linkUrl ? "(link present)" : "(no link)");
          return;
        }
        const src = resolved.src;
`,
  },
  {
    id: "W67-stopTunnel-guard",
    why: 'W67 renderer-await-safety + W67-stopTunnel-guard: stopTunnel() awaited window.YOY.tunnelStop() with no try/catch (a rejected stop threw out of the handler, so the UI rewrite never ran and the panel kept claiming the tunnel was LIVE), AND it never read the resolved value — IPC answers {success:false} instead of throwing, so a stop the tunnel refused (process.kill() === false) still painted "Not running" + a green toast over a tunnel that was still up. Now: guard the await, read res.success, bail before any DOM write.',
    from: `async function stopTunnel() {
        await window.YOY.tunnelStop();
`,
    to: `async function stopTunnel() {
        try {
          const res = await window.YOY.tunnelStop();
          // IPC answers {success:false} instead of throwing, so an unread result
          // paints the panel as stopped over a tunnel that is still up (W67).
          if (!res || res.success === false) {
            showToast("\\u274c Stop failed: " + ((res && res.error) || "tunnel still running"), "error");
            return;
          }
        } catch (e) {
          showToast("\\u274c Stop failed: " + e.message, "error");
          return;
        }
`,
  },
  {
    id: "W67-testTelegram-guard",
    why: "W67 renderer-await-safety: testTelegram() awaited window.YOY.testTelegram(token) unguarded, so a rejected probe made the Test button do NOTHING at all — no success toast, no error toast, no state change.",
    from: `        const result = await window.YOY.testTelegram(token);
`,
    to: `        let result;
        try {
          result = await window.YOY.testTelegram(token);
        } catch (e) {
          showToast("\\u274c Test failed: " + e.message, "error");
          return;
        }
`,
  },
  // [2026-11-05] W310-u3-revoke-button REMOVED: the f248 extraction (#499)
  // moved that region (with the revoke block) to channel-functions-yoylink-device.js.
  // The export-rider amendment stays: window.revokeAllYOYInvites still binds here.

  {
    id: "W310-u3-revoke-export",
    why: "W310 u3: export revokeAllYOYInvites for the onclick binding in index.html.",
    from: "window.regenerateYOYLink = regenerateYOYLink;\nwindow.saveTelegram = saveTelegram;",
    to: "window.regenerateYOYLink = regenerateYOYLink;\nwindow.revokeAllYOYInvites = revokeAllYOYInvites;\nwindow.saveTelegram = saveTelegram;",
  },
  {
    id: "f248-restore-1",
    why: "f248 (#499) + confirm-helper restore (2026-11-05): YOY-link device family extracted to channel-functions-yoylink-device.js; the in-app confirm helpers (_yoyConfirm 2-arg + _confirmResolve) were RESTORED into head after the extraction left index.html onclicks + exports dangling (G7 cascade).",
    from: '      // ── Add Device (one QR = one device) ─────────────────────────────────────\n      async function showAddDevicePanel() {\n        const devs = await YOY.yoyLinkGetDevices().catch(() => []);\n        if (devs.length >= YOY_MAX_DEVICES) {\n          showToast("Maximum 5 devices reached. Remove one first.", "info");\n          return;\n        }\n        // Generate a single-use invite URL\n        let result;\n        try {\n          result = await YOY.yoyLinkGenerateInvite();\n        } catch (e) {\n          showToast("Could not generate invite. Is YOY running?", "error");\n          return;\n        }\n        if (result && result.error === "max_devices") {\n          showToast("Maximum 5 devices reached. Remove one first.", "info");\n          return;\n        }\n        if (!result?.url) {\n          showToast("Could not generate invite link", "error");\n          return;\n        }\n        // Show panel\n        const panel = document.getElementById("yoy-add-panel");\n        const addWrap = document.getElementById("yoy-add-device-wrap");\n        if (panel) panel.style.display = "block";\n        if (addWrap) addWrap.style.display = "none";\n        // Show QR\n        document.getElementById("yoy-chat-link").value = result.url;\n        _renderQRInSection(result.qrDataUrl, result.url);\n        // Start countdown timer\n        _startInviteTimer(result.expiresAt);\n      }\n\n      function closeAddDevicePanel() {\n        const panel = document.getElementById("yoy-add-panel");\n        const addWrap = document.getElementById("yoy-add-device-wrap");\n        if (panel) panel.style.display = "none";\n        if (addWrap) addWrap.style.display = "block";\n        _stopInviteTimer();\n      }\n\n      function _startInviteTimer(expiresAt) {\n        _stopInviteTimer();\n        const el = document.getElementById("yoy-invite-timer");\n        _inviteTimerInterval = setInterval(() => {\n          const remaining = Math.max(0, expiresAt - Date.now());\n          const mins = Math.floor(remaining / 60000);\n          const secs = Math.floor((remaining % 60000) / 1000);\n          if (el) el.textContent = mins + ":" + String(secs).padStart(2, "0");\n          if (remaining <= 0) {\n            _stopInviteTimer();\n            closeAddDevicePanel();\n            showToast(\n              "Invite expired. Tap Add Device to generate a new one.",\n              "info",\n            );\n          }\n        }, 1000);\n      }\n\n      function _stopInviteTimer() {\n        if (_inviteTimerInterval) {\n          clearInterval(_inviteTimerInterval);\n          _inviteTimerInterval = null;\n        }\n      }\n\n      // Auto-close QR panel when a new device registers (e2e confirmed from phone)\n      async function _onNewDeviceRegistered() {\n        closeAddDevicePanel();\n        await renderDeviceCards();\n        // Get the most recently registered device for a specific toast\n        try {\n          const devs = await YOY.yoyLinkGetDevices().catch(() => []);\n          const newest = devs?.length ? devs[devs.length - 1] : null;\n          if (newest) {\n            const locStr = newest.location ? " · " + newest.location : "";\n            const platStr = newest.platform ? " · " + newest.platform : "";\n            showToast(\n              "📱 " +\n                (newest.deviceName || "Device") +\n                " connected" +\n                locStr +\n                platStr,\n              "success",\n            );\n          } else {\n            showToast("📱 New device connected!", "success");\n          }\n        } catch (e) {\n          showToast("📱 New device connected!", "success");\n        }\n      }\n\n      // Legacy stubs\n      function refreshDeviceList() {\n        renderDeviceCards();\n      }\n      async function addNewChatLinkDevice() {\n        showAddDevicePanel();\n      }\n      async function saveNewDevice() {}\n      function cancelNewDevice() {\n        closeAddDevicePanel();\n      }\n      async function deleteDevice(id) {\n        removeDevice(id);\n      }\n\n      // selectChannel — for "More Channels" grid buttons\n      function selectChannel(type) {\n        const sel = document.getElementById("new-channel-type");\n        if (sel) {\n          sel.value = type;\n          showChannelForm();\n        }\n      }\n',
    to: "      // [f248 #499 2026-11-05] removeDevice/regenerateYOYLink/revokeAllYOYInvites/\n      // saveTelegram-and-friends YOY-link device family extracted to\n      // channel-functions-yoylink-device.js (classic-script globals). Declared\n      // in r27 G4 (W310-u3 revoke block moved with it; lineage continues there).\n",
  },
  {
    id: "W322-real-reset",
    why: "4841d2f90 (2026-11-06): reset button must truly clear devices — regenerateToken() disconnects ALL devices first; old GenerateInvite call left them linked.",
    from: "          const result = await YOY.yoyLinkGenerateInvite();",
    to: '          const result = await YOY.yoyLinkRegenerate(); // [W322 2026-11-06] REAL reset: regenerateToken() clears ALL devices first. Old call was GenerateInvite — dialog promised "disconnect ALL" but never disconnected (Boss hit this 2026-11-06).',
  },
  {
    id: "4841-rename-confirm-cb",
    why: "4841d2f90: _confirmResolveCallback renamed _confirmResolveCbCf (module-scope collision after yoylink-device family extraction) — block half.",
    from: '      let _confirmResolveCallback = null;\n      function _confirmResolve(result) {\n        const overlay = document.getElementById("yoy-confirm-overlay");\n        if (overlay) overlay.classList.remove("active");\n        if (_confirmResolveCallback) {\n          _confirmResolveCallback(result);\n          _confirmResolveCallback = null;\n        }\n      }',
    to: '      let _confirmResolveCbCf = null;\n      function _confirmResolve(result) {\n        const overlay = document.getElementById("yoy-confirm-overlay");\n        if (overlay) overlay.classList.remove("active");\n        if (_confirmResolveCbCf) {\n          _confirmResolveCbCf(result);\n          _confirmResolveCbCf = null;\n        }\n      }',
  },
  {
    id: "4841-rename-confirm-cb-2",
    why: "4841d2f90: second half of the _confirmResolveCallback → _confirmResolveCbCf rename (Promise resolver assignment inside _yoyConfirm).",
    from: "          _confirmResolveCallback = resolve;",
    to: "          _confirmResolveCbCf = resolve;",
  },
  {
    id: "row47-verdict-owners",
    why: "row47 (queue 4.0): testCurrentConnection CC 35 -> 0 warnings — the two inline channel-verdict ladders (discord/whatsapp toasts) moved to single-owner reporters reportDiscord/reportWhatsapp; toast strings verbatim, awaits unchanged.",
    from: `      // Test whichever channel is currently connected
      async function testCurrentConnection() {
`,
    to: `      // Test whichever channel is currently connected
      // row47: verdict owners extracted from testCurrentConnection — each
      // channel gets a single-owner reporter; await sites call them in place.
      const reportDiscord = (data) =>
        data.username
          ? showToast("✅ Discord connected: " + data.username, "success")
          : showToast("❌ Discord: Invalid token", "error");
      const reportWhatsapp = (ok) =>
        ok
          ? showToast("✅ WhatsApp Business API connected", "success")
          : showToast("❌ WhatsApp: Invalid credentials", "error");

      async function testCurrentConnection() {
`,
  },
  {
    id: "row47-discord-ladder",
    why: "row47: discord verdict ladder replaced by reportDiscord(await res.json()) — same toasts, single owner.",
    from: `                  const data = await res.json();
                  if (data.username) {
                    showToast(
                      "✅ Discord connected: " + data.username,
                      "success",
                    );
                  } else {
                    showToast("❌ Discord: Invalid token", "error");
                  }
`,
    to: `                  reportDiscord(await res.json());
`,
  },
  {
    id: "row47-whatsapp-ladder",
    why: "row47: whatsapp verdict ladder replaced by reportWhatsapp(res.ok) — same toasts, single owner.",
    from: `                  if (res.ok) {
                    showToast("✅ WhatsApp Business API connected", "success");
                  } else {
                    showToast("❌ WhatsApp: Invalid credentials", "error");
                  }
`,
    to: `                  reportWhatsapp(res.ok);
`,
  },
];

function zoneOf(pinned) {
  const lines = pinned.split("\n");
  return lines.slice(ZONE_START - 1, ZONE_END).join("\n");
}

describe("R27 channel-save split lineage (Cycle 21)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/renderer/js/channel-functions.js");
  const zone = zoneOf(pinned);
  const head = fs.readFileSync(HEAD_FILE, "utf8");
  const part = fs.readFileSync(PART, "utf8");

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: pinned blob sha matches PIN constant (self-check of this guard's own pin)", () => {
    const blob = execSync(`git -C "${REPO}" rev-parse ${PIN}:src/renderer/js/channel-functions.js`).toString().trim();
    expect(blob).toBe(BLOB_PIN);
  });

  test("G3: zone sha256 matches surgery record + part is exactly header + zone + newline", () => {
    expect(createHash("sha256").update(zone).digest("hex")).toBe(ZONE_SHA);
    const marker = "\n */\n";
    const at = part.indexOf(marker);
    expect(at).toBeGreaterThan(0);
    const amended = applyAmendments(zone, AMENDMENTS);
    expect(amended.errors).toEqual([]);
    expect(amended.applied.length).toBe(AMENDMENTS.length);
    const partBody = part.slice(at + marker.length);
    // [2026-11-23 20:05 re-pin] channel-save-functions.js 16,551 -> 16,609B (+58B, same line count). #4451
    // (Twilio) + #4452 (WhatsApp) wrapped saveChannel in assertIpcOk() — 1 line swapped each.
    expectPinSnapshot("r27-channel-save-functions-part", snapshotOf(partBody), {
      context: {
        pin_commit: PIN,
        zone_sha256: ZONE_SHA,
        note: "channel-save-functions.js body after header banner (C21 zone + W60 amendment)",
      },
    });
    // Unconditional shape guard: same line count as the amended pinned zone.
    expect(partBody.split("\n").length).toBe((amended.text + "\n").split("\n").length);
    expect(part.indexOf(amended.text, at + marker.length + 1)).toBe(-1);
  });

  test("G4: head lossless — head === pinned with zone lines removed verbatim", () => {
    const pinnedLines = pinned.split("\n");
    const rebuilt = pinnedLines
      .slice(0, ZONE_START - 1)
      .concat(pinnedLines.slice(ZONE_END))
      .join("\n");
    const amended = applyAmendments(rebuilt, HEAD_AMENDMENTS);
    expect(amended.errors).toEqual([]);
    expect(amended.applied.length).toBe(HEAD_AMENDMENTS.length);
    expectPinSnapshot("r27-channel-functions-head", snapshotOf(head), {
      context: {
        pin_commit: PIN,
        zone: `L${ZONE_START}-${ZONE_END} cut`,
        note: "channel-functions.js head = pinned file with the channel-save zone removed",
      },
    });
    // [2026-11-25] Byte equality is the real invariant; line count was a proxy that
    // broke on formatter reflow (#4692). If the amendments are complete, the
    // reconstruction must equal the head exactly — that is the stronger statement.
    expect(head).toBe(amended.text);
  });

  test("G5: index.html defer chain — ui-utilities < channel-save-functions < channel-functions", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const iUtils = html.indexOf('<script defer src="js/ui-utilities.js"></script>');
    const iPart = html.indexOf('<script defer src="js/channel-save-functions.js"></script>');
    const iHead = html.indexOf('<script defer src="js/channel-functions.js"></script>');
    expect(iUtils).toBeGreaterThan(-1);
    expect(iPart).toBeGreaterThan(iUtils);
    expect(iHead).toBeGreaterThan(iPart);
  });

  test("G6: knip registers channel-save-functions.js as an entry", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/channel-save-functions.js");
  });

  test("G7: family moved whole — declarations gone from head, export riders stay in head", () => {
    const familyDecls = [
      "async function saveDiscord() {",
      "async function saveSlack() {",
      "async function saveMatrix() {",
      "async function saveLINE() {",
      "async function saveWeCom() {",
      "async function startWeixinQR() {",
      "function pollWeixinQRStatus() {",
      "function cancelWeixinQR() {",
      "async function saveWhatsAppBusiness() {",
      "async function saveTwilio() {",
    ];
    for (const anchor of familyDecls) {
      expect(part).toContain(anchor);
      expect(head).not.toContain(anchor);
    }
    const riders = [
      "window.saveDiscord = saveDiscord;",
      "window.saveTwilio = saveTwilio;",
      "window.saveWeCom = saveWeCom;",
      "window.saveWhatsAppBusiness = saveWhatsAppBusiness;",
      "window.saveWeixin = saveWeixin;",
    ];
    for (const r of riders) {
      expect(head).toContain(r);
    }
  });

  test("G8: every declared HEAD amendment is applied and its pre-image is gone", () => {
    for (const a of HEAD_AMENDMENTS) {
      expect(a.why, `amendment ${a.id} needs a recorded reason`).toBeTruthy();
      expect(head, `amendment ${a.id} not applied`).toContain(a.to);
      expect(head, `amendment ${a.id} pre-image still present`).not.toContain(a.from);
    }
  });
});
