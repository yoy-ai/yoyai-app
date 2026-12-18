# YOY Bridge — MV3 extension (P1 scaffold, 2026-10-24)

**Purpose:** act inside EVERY frame of the user's real browser — including the
cross-origin iframes that CDP cannot reach (Shopify Terms & Conditions apps,
embedded checkouts, third-party widgets).

## Why an extension when we already have CDP
| Capability | CDP | YOY Bridge |
|---|---|---|
| Top-level page DOM | ✅ | ✅ |
| Same-origin iframes | ✅ | ✅ |
| **Cross-origin iframes (OOPIF)** | ⚠️ needs per-target attach | ✅ `all_frames:true` |
| Real user logins/cookies | ✅ (browserMode user) | ✅ (same browser) |
| `isTrusted=true` events | ✅ Input domain | ❌ synthetic (spec) |
| Works headless / hidden | ✅ | ❌ needs a visible tab |

So: **CDP is the primary weapon; the Bridge is the cross-frame specialist.**
Use CDP trusted input for hostile top-level controls; drop to the Bridge when the
target lives inside someone else's iframe.

## Install (dev, 2 minutes)
1. `chrome://extensions` → Developer mode ON → *Load unpacked* → pick this folder.
2. In the extension's service-worker console:
   `chrome.storage.local.set({ bridgeToken: "<random-32-hex>" })`
3. Start the YOY sidecar (below). The worker reconnects automatically (4s → 30s backoff).

## Protocol
```
YOY → worker  { id, action:"click"|"type"|"query"|"frames"|"ping",
                selector?, text?, frameUrlContains?, allFrames? }
worker → YOY  { id, ok, results:[{ frameId, url, ok, data|error }] }
```
`frameUrlContains` is the practical selector: you usually know the app's host
(e.g. `terms-conditions` / `shopifyapps`), not its frame id.

## YOY side (not built yet — 40 lines, honest status)
The worker dials `ws://127.0.0.1:8771/bridge?token=...`. A YOY-side sidecar must:
1. listen on 127.0.0.1:8771 only,
2. reject any connection whose token is absent/unknown,
3. expose `bridgeCall({action, selector, ...})` to the tool layer,
4. be started/stopped by the browser-control subsystem (never by a web page).

Until that sidecar ships, the extension idles safely (`no bridgeToken → idle`).
The content-script execution logic is complete and is the part that is hard to
get right (shadow pierce + full pointer sequence + React native setter).

## Security rules (non-negotiable)
- Loopback bind only. Never expose the socket on 0.0.0.0.
- Token gate on connect; rotate it per install.
- No `eval`, no remote code, no `chrome.debugger` permission (MV3 policy + attack surface).
- The extension never reads page data on its own initiative — only answers commands.
