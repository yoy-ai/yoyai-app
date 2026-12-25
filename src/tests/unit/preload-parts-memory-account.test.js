/**
 * Contract: preload.js ⇄ preload-parts/memory-account.js split (AME Cycle 18)
 *
 * WHY: preload.js (52KB/963 lines) was a megafile on the AME queue. A contiguous
 * pure-ipcRenderer zone (kb / emailSync / emailMemory / chat-history /
 * account / billing / softwareControl / appCtrl / ollama namespaces + flat
 * chat-history keys, 185 lines, 117 invokes) was moved BYTE-VERBATIM into
 * src/preload-parts/memory-account.js. The zone is injected back via a single
 * spread `...memoryAccountBridge(ipcRenderer)` at the original seam, preserving
 * window.YOY key order.
 *
 * GUARDS (pinned-SHA, fixture-free — clean clone friendly):
 *   G1 lineage — the pinned 8be73a24 zone still hashes ZONE_SHA256 (history
 *      lock, never changes); the part's orchestrator body hashes ORCH_SHA256
 *      (re-pinned 2026-11-20 row 268 longfn split) and every pinned zone ipc
 *      line is present verbatim in the part (move-not-rewrite proof).
 *   G2 behavior — requiring the part with a mock ipcRenderer yields exactly
 *      the expected namespace keys; sample methods route to the right channel.
 *   G3 structure — preload requires the part exactly once, spreads it at the
 *      seam, part never touches require("electron"), preload still owns
 *      get-build-info (build-info.test.js contract).
 *   G4 conservation — union of invoke/send channel literals across
 *      preload.js + part equals the pinned 8be73a24 set (zero lost / new).
 *
 * The pin is locked both ways: if history is rewritten so 8be73a24 vanishes,
 * G1's merge-base --is-ancestor check fails loudly instead of silently
 * skipping (ghost-pin protection, same pattern as r21 G7).
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const vm = require("vm");
const { _trimBack } = require("./helpers/lineage-common");

const ROOT = path.resolve(__dirname, "../../..");
const PIN = "8be73a24";
const PRELOAD = path.join(ROOT, "src/preload.js");
const PART = path.join(ROOT, "src/preload-parts/memory-account.js");

const START_ANCHOR = "    // Knowledge Base (FileAgent Layer 2 — Memory Tab)";
const END_ANCHOR = "    // === MISSING WIRES — added v1.5.212 fix ===";
const ZONE_SHA256 = "8c57a2549e2b874dbdbbb4d102cfee0d6efa51e039f82d72662ed6217287bf7d";
/**
 * Orchestrator body pin — re-pinned 2026-11-20 (queue row 268 longfn split,
 * YOY_PIN_UPDATE sanctioned): the 189-line byte-verbatim body became a
 * 34-line orchestrator delegating to 9 module-level single-owner namespace
 * builders (_kbBridge/_emailSyncBridge/_emailMemoryBridge/_accountBridge/
 * _billingBridge/_softwareControlBridge/_appControlBridge/_appCtrlBridge/
 * _ollamaBridge) + 2 flat chat-history keys. Every pinned zone ipc line
 * moved verbatim (was Cycle-18 line-for-line zone pin 8c57a254).
 */
const ORCH_SHA256 = "0cb30ce9270490dd042f88c1e4f367426fb4dc3e0d1689bbc5c9e2b11e07f853";

/**
 * Channels legitimately added to preload.js AFTER the 8be73a24 split pin.
 *
 * G4's job is to prove the AME Cycle 18 move was byte-honest — it never
 * invented a channel — NOT to freeze the preload surface forever. Enforcing
 * literal equality turned every later feature into a red guard, and a guard
 * that cries wolf on legitimate work gets deleted instead of respected.
 *
 * So: losing a pinned channel still fails (unless declared in
 * POST_PIN_REMOVALS below), and adding an UNDECLARED channel still fails. A new
 * feature must register here with the commit that added it, which keeps the
 * audit trail that G4 exists to provide.
 */
/**
 * Channels legitimately REMOVED from preload.js AFTER the 8be73a24 split pin.
 *
 * Symmetric with POST_PIN_CHANNELS: a deletion is as auditable as an addition.
 * [2026-11-22 Charles] autoloop-abort went with the AutoLoop engine deletion
 * (#4324) — its main-process handler was deleted in the same commit.
 * [2026-12-16] save-subagents / get-subagents REMOVED with the Sub-agent Pro
 * reserve (chore/reserve-pro-subagent-1216) — the dials left the free tree;
 * both channels moved to POST_PIN_REMOVALS below.
 */
// [2026-12-12, Brian — Boss directive 16:07] account-navigate-pricing went with the pricing page
// (no paid plan ships). Its IPC handler (account-navigate-pricing in window-startup-handlers.js)
// and the preload bridge method were deleted in the same change.
const POST_PIN_REMOVALS = Object.freeze({
  // [2026-12-21] Learn-My-Style (voice-learning) removed: ai:learn-voice and
  // ai:get-voice-profile left preload.js + email-handlers.js in the same commit.
  "ai:learn-voice": "remove-learn-my-style-1221",
  "ai:get-voice-profile": "remove-learn-my-style-1221",
  // [2026-12-20] trust ladder removed (Boss directive): the 6 IPC channels
  // ai:get-trust-level / ai:set-trust-level / ai:get-trusted-senders /
  // ai:add-trusted-sender / ai:remove-trusted-sender / ai:cancel-auto-send
  // left preload.js + email-handlers.js in the same commit.
  "ai:get-trust-level": "remove-trust-ladder-1220",
  "ai:set-trust-level": "remove-trust-ladder-1220",
  "ai:get-trusted-senders": "remove-trust-ladder-1220",
  "ai:add-trusted-sender": "remove-trust-ladder-1220",
  "ai:remove-trusted-sender": "remove-trust-ladder-1220",
  "ai:cancel-auto-send": "remove-trust-ladder-1220",
  "save-subagents": "reserve-pro-subagent-1216",
  "get-subagents": "reserve-pro-subagent-1216",
  "autoloop-abort": "4324",
  "account-navigate-pricing": "remove-paid-surfaces-1212",
});

const POST_PIN_CHANNELS = Object.freeze({
  // [2026-12-24] read-file-b64 — binary-safe read for inline 3D previews
  // (rich-card-3d.js). The utf8 read-file handler mangles every byte >= 0x80, so
  // binary STL / GLB could never be previewed. Handler: file-shell-handlers.js.
  "read-file-b64": "feat-chatroom-3d-preview-1224",
  // [2026-12-21] email:memory-build / -summary / -search / -open-items — the 4 EmailMemory
  // IPC handlers shipped in email-handlers.js (build/summary/search/open-items) but had NO
  // preload bridge method, so the renderer could never read the long-term index (open items
  // = what still needs the user's reply). Exposed on YOY.emailMemory.memory* + surfaced in
  // the email wizard in the SAME commit.
  "email:memory-build": "feat-email-open-items-ui-1221",
  "email:memory-summary": "feat-email-open-items-ui-1221",
  "email:memory-search": "feat-email-open-items-ui-1221",
  "email:memory-open-items": "feat-email-open-items-ui-1221",
  // [2026-12-19] mcp-set-enabled — Extensions MCP on/off persisted (config.enabled):
  // handler in integration-mcp-handlers.js writes the flag then starts/stops. The old
  // mcp-toggle-server was start/stop only (and compared against a status the real
  // manager never emits), so the switch could not pause a server or survive a restart.
  // Lands in the SAME commit as this declaration.
  "mcp-set-enabled": "mcp-toggle-enable-persist-1219",
  // [2026-12-20] calendar-set-ics-url / calendar-get-ics-url — Google Calendar
  // no-OAuth path: write/read the secret iCal address (config.calendar.icsUrl).
  // Google sign-in only grants identity scopes and cannot read calendar events.
  "calendar-set-ics-url": "google-connectors-honest-no-oauth-1220",
  "calendar-get-ics-url": "google-connectors-honest-no-oauth-1220",
  // [2026-12-07 PR #5000 Brian] 14-day sign-in ASK (never a wall): the renderer asks the main process
  // whether to show the non-blocking prompt, and reports that it was shown. shouldBlock() is false in
  // every state by construction, so these channels can never gate a turn.
  "login-wall-evaluate": "5000",
  "login-wall-later": "5000",
  // [2026-12-06 #4970] registry.refresh — apply a registry merge to a running agent without a restart
  // (the weekly cache otherwise holds a merged update for up to 7 days).
  "registry.refresh": "#4970",
  // U6 (PR #4792) — CAPTCHA solver settings surface in Settings → Security.
  // Save/load the {enabled, provider} intent plus the provider secret; the
  // secret never travels through save-api-keys (that path rebuilds
  // routing.priorityList and would corrupt provider failover).
  // [2026-11-30] components.repair — one-click repair surface for the
  // Component Manager (row components-repair-ipc-reachability). The manager's
  // repair() shipped in #4812; this channel makes it user-reachable. Lands in
  // the SAME commit as this declaration (a hash cannot reference its own
  // commit), see git blame.
  "components.repair": "components-repair-ipc-reachability",
  // [2026-12-12] import-memory-paste — the Memory tab's paste lane (Muse / Claude / Gemini
  // copy-prompt flow): text in, no file dialog. Handler in src/ipc/memory-import-handlers.js.
  // Lands in the SAME commit as this declaration (a hash cannot reference its own commit).
  "import-memory-paste": "memory-import-paste-lane",
  "captcha-settings-save": "f55942eba",
  "captcha-settings-load": "f55942eba",
  "captcha-key-save": "f55942eba",
  // W88 — persistent Deep Task meter + 3-choice limit wall (display only)
  "entitlement-get-meter": "84b680b5",
  "entitlement-get-wall": "84b680b5",
  "entitlement-get-referral": "84b680b5",
  // W89 — wall choice (b): one-time 30-day Pro trial
  "entitlement-start-trial": "8461ad5a",
  // W104 — capped-unit refund + cap-notice ack (refundCapped/ackCapNotice IPC)
  "entitlement-refund-capped": "b21632d8",
  "entitlement-ack-cap-notice": "b21632d8",
  // W105 — promo banner nudge channel (0a60881d)
  "entitlement-get-nudge": "0a60881d",
  // U-B1 (2026-11-10) — close account = ban + full data retention.
  // "account-close" lands in the SAME commit as this declaration
  // (a hash cannot reference its own commit), see git blame.
  "account-close": "u-b1",
  // POPUP-GUARD c136e9d2f — was wrongly added INSIDE the byte-pinned part
  // (broke G1); relocated to preload.js late-key-wins layer per W123/W148.
  "sc.openVoiceSetup": "c136e9d2f",
  // W112 — referral bridge status + drain (a35fad5e)
  "referral-bridge-status": "a35fad5e",
  "referral-bridge-drain": "a35fad5e",
  // W118 — admin pre-launch audit surfaced in the UI (14618909)
  "admin-launch-readiness": "14618909",
  // W310 u3 — revoke-all-invites panic button (renderer Security options)
  "yoy-link-revoke-invites": "0b3fe07d",
  // W123 (fd9e6a3e) — Facebook sign-in channel. That commit added the channel
  // to preload WITHOUT declaring it here, so G4 was already red at HEAD before
  // W124 touched anything. Declared with its real commit to restore the guard.
  "account-facebook-sign-in": "fd9e6a3e",
  // W124 — referral award inbox: list + mark-seen for the notifier's cards
  "entitlement-referral-notifications": "67828c4a",
  "entitlement-referral-notifications-seen": "67828c4a",
  // W131 — the anti-abuse review queue finally has a resolver (Bible §6/§9.1).
  // A held referral used to be a dead end: the notifier promised "a human will
  // review it" and nothing could ever release it.
  "entitlement-referral-review-queue": "4a4f67ac",
  "entitlement-referral-review-resolve": "4a4f67ac",
  // W147 (f4a0cfa6) — the LAZY REGISTRATION funnel finally has a door
  // (Bible §3). signup-funnel.js had zero non-test consumers: evaluateOffer /
  // recordDecline / bindEmail / markVerified were unreachable, so all four
  // natural moments could never fire and the account offer never appeared.
  // Five channels, one door. Production contact: a new bridge file + preload
  // methods + renderer surface; main.js untouched (r75 G6 zero-slack).
  "signup-funnel-evaluate": "f4a0cfa6",
  "signup-funnel-decline": "f4a0cfa6",
  "signup-funnel-state": "f4a0cfa6",
  "signup-funnel-bind-email": "f4a0cfa6",
  "signup-funnel-mark-verified": "f4a0cfa6",
  // W148 (e4dcaf45) — email one-time link: send + verify channels (Bible §3).
  // Same late-key-wins account-namespace pattern as W123's Facebook channel;
  // the pinned part is untouched. Declared by AME C147 (guards-follow-code).
  "account-send-magic-link": "e4dcaf45",
  "account-verify-magic-link": "e4dcaf45",
  // [ROW259 2026-11-21] diagnostics:export-local — renderer "Export diagnostics"
  // button reached a bridge method nothing exposed (diagnosticsExportLocal added
  // to preload.js + main handler). Declared with its real commit to keep G4's
  // audit trail (same guards-follow-code rule as W123/W148).
  "diagnostics:export-local": "d23109439",
  // [ROW54 2026-11-21] NOTE: "topic:append-turn" (rescue-path persistence) is
  // deliberately NOT here — this map mirrors literal ipcRenderer.invoke("...")s
  // only, and the new channel flows through the generic allowlist wrapper (like
  // every other topic:* channel). Its guards are the preload _wl entry itself,
  // the topic-handlers-ipc-smoke handler census, and
  // turn-persists-without-bubble.test.js which exercises the seam end-to-end.
  // [2026-11-24] approval-scope-notice:take — #4624 (eb8d36a4e) added the
  // take-once channel to preload.js + qa-handlers.js but not here, so G4 went
  // red on main (undeclared channel added to preload). Declared with its real
  // commit; the pinned part is untouched (late-key-wins preload.js layer).
  "approval-scope-notice:take": "eb8d36a4e",
  // [2026-11-28] vision-resolve:runtime — row 837 (#4738, b480f281a) added the
  // runtime-owned vision badge. The renderer asks the runtime which provider can
  // actually serve vision instead of trusting a key-scan; the channel returns
  // {provider, model} only and never raw key bytes. Declared with its real commit;
  // the pinned part is untouched (late-key-wins preload.js layer).
  "vision-resolve:runtime": "b480f281a",
  // [2026-11-29 components-manager] The on-demand Component Manager: the
  // installer stops bundling third-party binaries (bundled gh alone was 122 MB
  // of a 386 MB DMG) and the user installs what they need from the named
  // official publisher. The renderer only ASKS the registry what is installed;
  // no channel here fetches anything on its own — network I/O happens solely
  // inside an install/verify the user pressed. Six invoke channels:
  //   list          -> registry + install state (never downloads)
  //   install/verify-> sha256-checked download from the declared source URL
  //   remove        -> delete <dataDir>/components/<id>/ only
  //   missingMessage-> the plain-English "this feature needs X" copy, so the
  //                    feature can point at Settings -> Components instead of
  //                    surfacing ENOENT
  //   installDir    -> where components live (nothing goes in the app bundle)
  // 427f84737 is the feat(components) branch commit that added this surface
  // (PR #4802); declared by its short hash per the gate requirement.
  "components.list": "427f84737",
  "components.install": "427f84737",
  "components.verify": "427f84737",
  "components.remove": "427f84737",
  "components.missingMessage": "427f84737",
  "components.installDir": "427f84737",
});

function pinnedPreload() {
  try {
    return execFileSync("git", ["show", `${PIN}:src/preload.js`], {
      timeout: 120000,
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

/** Extract [startAnchor, endAnchor) zone, trimming trailing blank lines. */
function extractZone(lines) {
  const s = lines.indexOf(START_ANCHOR);
  const cands = [];
  for (let i = 0; i < lines.length; i++) if (lines[i] === END_ANCHOR) cands.push(i);
  if (s < 0 || cands.length === 0 || !(s < cands[0])) return null;
  return lines.slice(s, _trimBack(lines, cands[0], s));
}

function sha256(s) {
  return require("crypto").createHash("sha256").update(s).digest("hex");
}

describe("preload-parts/memory-account split (AME Cycle 18)", () => {
  const pinSrc = pinnedPreload();

  it("G0: pin is reachable (ghost-pin protection)", () => {
    // If this fails, history was rewritten — update PIN + ZONE_SHA256 together.
    expect(pinSrc, `pinned commit ${PIN} not readable via git show`).not.toBeNull();
    let ancestor = false;
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", PIN, "HEAD"], { timeout: 120000, cwd: ROOT });
      ancestor = true;
    } catch {
      ancestor = false;
    }
    expect(ancestor, `${PIN} must remain an ancestor of HEAD`).toBe(true);
  });

  it("G1: part is byte-honest from the pin (orchestrator sha + verbatim zone lines)", () => {
    const zone = extractZone(pinSrc.split("\n"));
    expect(zone, "anchors must resolve inside pinned preload").not.toBeNull();
    expect(zone.length).toBe(185);
    expect(sha256(zone.join("\n") + "\n")).toBe(ZONE_SHA256);

    const part = fs.readFileSync(PART, "utf8").split("\n");
    // the orchestrator is the LAST bridge — the 9 single-owner helpers precede it
    const fi = part.indexOf("function memoryAccountBridge(ipcRenderer) {");
    const ri = part.indexOf("  return {", fi);
    const ci = part.indexOf("  };", ri);
    expect(fi).toBeGreaterThan(-1);
    expect(ri).toBeGreaterThan(fi);
    expect(ci).toBeGreaterThan(ri);
    const body = part.slice(ri + 1, ci);
    expect(body.length, "orchestrator body must stay under 40 lines").toBeLessThanOrEqual(40);
    expect(sha256(body.join("\n") + "\n")).toBe(ORCH_SHA256);

    // move-not-rewrite proof at line granularity: every ipc line in the pinned
    // zone still exists verbatim (indent-normalised) somewhere in the part.
    const trim = (l) => l.replace(/^\s+/, "");
    const partLines = new Set(part.map(trim));
    const ipcLines = zone.map(trim).filter((l) => /ipcRenderer\.(invoke|send|on|removeAllListeners)\(/.test(l));
    expect(ipcLines.length).toBeGreaterThanOrEqual(128);
    // A pinned zone line may legitimately disappear with its feature — but only
    // when the channel is declared in POST_PIN_REMOVALS (same audit trail as G4).
    // Undeclared: still a failure. Declared-but-still-present: the declaration is stale.
    // A zone line is 'key: () => ipcRenderer.invoke("<channel>"),', so match on the channel literal,
    // and only on a line that is an invoke of exactly that declared channel.
    const isDeclaredRemoval = (line) =>
      Object.keys(POST_PIN_REMOVALS).some((c) => line.includes(`ipcRenderer.invoke("${c}")`));
    const missing = ipcLines.filter((l) => !partLines.has(l) && !isDeclaredRemoval(l));
    expect(missing, "zone ipc lines must move verbatim — not be rewritten").toEqual([]);
    const staleRemovals = ipcLines.filter((l) => isDeclaredRemoval(l) && partLines.has(l));
    expect(staleRemovals, "declared removal is still in the part — delete its POST_PIN_REMOVALS entry").toEqual([]);
  });

  it("G2: part behaves — namespaces, flat keys, channel routing", () => {
    const calls = [];
    const mock = {
      invoke: (...a) => {
        calls.push(["invoke", ...a]);
        return Promise.resolve("ok");
      },
      send: (...a) => {
        calls.push(["send", ...a]);
      },
      on: () => {},
      removeAllListeners: () => {},
    };
    const bridge = require(PART);
    expect(typeof bridge).toBe("function");
    const ns = bridge(mock);
    for (const k of ["kb", "emailSync", "emailMemory", "account", "billing", "softwareControl", "appCtrl", "ollama"]) {
      expect(typeof ns[k], `namespace ${k}`).toBe("object");
    }
    expect(typeof ns.getChatHistory).toBe("function");
    expect(typeof ns.clearChatHistory).toBe("function");
    // spot-check routing through the mock
    ns.billing.getPlans();
    ns.account.signIn("a", "b");
    ns.ollama.trackUse();
    expect(calls.map((c) => c[1])).toEqual(["billing-get-plans", "account-sign-in", "ollama.trackUse"]);
    // every routed call went through the injected mock — no hidden electron import
    expect(calls.every((c) => c[0] === "invoke" || c[0] === "send")).toBe(true);
  });

  it("G3: structure — one require, seam spread, no electron in part, get-build-info stays", () => {
    const preload = fs.readFileSync(PRELOAD, "utf8");
    const part = fs.readFileSync(PART, "utf8");
    expect(preload.match(/require\("\.\/preload-parts\/memory-account\.js"\)/g)).toHaveLength(1);
    expect(preload).toContain("...memoryAccountBridge(ipcRenderer),");
    expect(part).not.toContain('require("electron")');
    // seam comment references the moved families
    expect(preload).toContain("[AME Cycle 18] kb/emailSync/emailMemory/chat-history/account/billing/");
    // build-info.test.js textual contract still satisfied by preload itself
    expect(preload).toContain("get-build-info");
  });

  it("G4: channel conservation — preload ∪ part === pin (zero lost / new)", () => {
    const cur =
      fs.readFileSync(PRELOAD, "utf8") +
      "\n" +
      fs.readFileSync(PART, "utf8") +
      "\n" +
      fs.readFileSync(path.join(ROOT, "src/preload-parts/ipc-events.js"), "utf8"); // C646: ipc-events part joins the conservation family
    const pinInvokes = new Set([...pinSrc.matchAll(/ipcRenderer\.invoke\(\s*"([^"]+)"/g)].map((m) => m[1]));
    const curInvokes = new Set([...cur.matchAll(/ipcRenderer\.invoke\(\s*"([^"]+)"/g)].map((m) => m[1]));
    const pinSends = new Set([...pinSrc.matchAll(/ipcRenderer\.send\(\s*"([^"]+)"/g)].map((m) => m[1]));
    const curSends = new Set([...cur.matchAll(/ipcRenderer\.send\(\s*"([^"]+)"/g)].map((m) => m[1]));
    expect([...pinInvokes].filter((c) => !curInvokes.has(c) && !(c in POST_PIN_REMOVALS))).toEqual([]);
    // Additions are allowed ONLY when declared above with their commit.
    const undeclared = [...curInvokes].filter((c) => !pinInvokes.has(c) && !(c in POST_PIN_CHANNELS));
    expect(undeclared, "undeclared channel added to preload — declare it in POST_PIN_CHANNELS with its commit").toEqual(
      [],
    );
    expect([...pinSends].filter((c) => !curSends.has(c))).toEqual([]);
    expect([...curSends].filter((c) => !pinSends.has(c))).toEqual([]);
    expect(pinInvokes.size).toBeGreaterThanOrEqual(390); // floor vs vacuous pass
  });

  it("G4b: the post-pin allowlist is not stale", () => {
    const cur =
      fs.readFileSync(PRELOAD, "utf8") +
      "\n" +
      fs.readFileSync(PART, "utf8") +
      "\n" +
      fs.readFileSync(path.join(ROOT, "src/preload-parts/ipc-events.js"), "utf8"); // C646: ipc-events part joins the conservation family
    const curInvokes = new Set([...cur.matchAll(/ipcRenderer\.invoke\(\s*"([^"]+)"/g)].map((m) => m[1]));
    // A declared channel that no longer exists means the allowlist rotted and
    // is silently widening the guard's blind spot.
    const stale = Object.keys(POST_PIN_CHANNELS).filter((c) => !curInvokes.has(c));
    expect(stale, "allowlist entry no longer in preload — delete it").toEqual([]);
  });
});
