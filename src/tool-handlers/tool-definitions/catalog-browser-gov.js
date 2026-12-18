/**
 * Tool catalog — W4/W5 Browser governance (TabGovernor / IdentityCard / Safari / Firefox)
 * [AME u210] byte-verbatim slice of tool-definitions.js L1717-1856 (sha 086f37fbd5732f5a)
 */
module.exports = [
  // ── [W4/W5 2026-10-23] Browser governance — TabGovernor / IdentityCard / Safari / Firefox
  {
    type: "function",
    function: {
      name: "browser_tab_arbitrate",
      description:
        "Before opening any browser tab, consult the tab governor: decides reuse-existing-tab (same origin/identity) vs reuse-blank vs create-new. Prevents tab spam and login-wall re-hits.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "The URL you want to end up on" },
          account: { type: "string", description: "Optional: specific login identity wanted (e.g. email/handle)" },
          why: { type: "string", description: "One-line reason if you believe a NEW tab is required" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_identity",
      description:
        "Login identity cards: who is logged in on an origin (account, confidence), all known accounts, or assert the current account. High-confidence = user-asserted or DOM marker.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["check", "list", "assert"],
            description: "check=read card for url; list=all cards; assert=user states current account",
          },
          url: { type: "string", description: "Page URL (origin extracted from it)" },
          account: { type: "string", description: "For assert: the account now logged in" },
        },
        required: ["action", "url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_trusted_input",
      description:
        "TRUSTED input (isTrusted=true via CDP Input domain) for hard targets that ignore web_click: admin consoles, React SPAs with isTrusted checks, shadow-DOM buttons. Actions: click(selector), click_coords(x,y), type(text, CJK-safe), key_seq(keys).",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["click", "click_coords", "type", "key_seq"], description: "Input action" },
          selector: { type: "string", description: "CSS selector (shadow-piercing)" },
          x: { type: "number", description: "click_coords viewport X" },
          y: { type: "number", description: "click_coords viewport Y" },
          text: { type: "string", description: "type: text (CJK safe)" },
          keys: { type: "array", items: { type: "string" }, description: "key_seq keys e.g. ['Enter']" },
          double: { type: "boolean", description: "Double-click" },
          button: { type: "string", enum: ["left", "right", "middle"] },
          append: { type: "boolean", description: "type: append not replace" },
          settleMs: { type: "number", description: "Post-action settle ms" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_render_control",
      description:
        "RENDER DISCIPLINE for heavy SPAs. wait_settled: block until network-quiet + DOM-stable BEFORE acting (stops clicks on stale nodes). fresh_nav: leave the page and come back to re-mount the app, then settle — use when a control never appears (zombie render); two fresh loads beat waiting. chain: run open→act→confirm as ONE uninterrupted script with targets re-resolved before each press — required for dialogs/popovers living <10s.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["wait_settled", "fresh_nav", "chain"], description: "Render verb" },
          url: { type: "string", description: "fresh_nav: target URL" },
          passes: { type: "number", description: "fresh_nav remount passes (1-3, default 1)" },
          budgetMs: { type: "number", description: "Settle budget ms (default 4000)" },
          steps: {
            type: "array",
            items: { type: "object" },
            description:
              "chain: [{action:'click',selector},{action:'click_coords',x,y},{action:'type',selector,text},{action:'key_seq',keys:['Enter']},{action:'wait',ms}] max 12",
          },
          gapMs: { type: "number", description: "chain gap between steps ms (default 80)" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_bridge",
      description:
        "CROSS-ORIGIN IFRAME lane via the YOY Bridge Chrome extension (resources/extensions/yoy-bridge). Reaches embedded apps CDP cannot (Shopify T&C, embedded checkout, widgets). status: sidecar/token/connection diagnostics. call: send ping|query|click|type to every frame or frames matching frameUrlContains. React-safe pointer sequence + native value setter. Install: load the extension unpacked, set bridgeToken from status output.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["status", "call"],
            description: "status = diagnostics + token; call = run a frame command",
          },
          command: { type: "string", enum: ["ping", "query", "click", "type"], description: "Frame verb for call" },
          selector: { type: "string", description: "CSS selector (open shadow roots pierced)" },
          text: { type: "string", description: "For type: text to enter (CJK safe)" },
          submit: { type: "boolean", description: "For type: press Enter after" },
          frameUrlContains: { type: "string", description: "Only frames whose URL contains this" },
          allFrames: { type: "boolean", description: "Act in every frame (default top only)" },
          timeoutMs: { type: "number", description: "Deadline per call (default 15000)" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "safari_control",
      description:
        "Drive the user's REAL Safari via JXA (never auto-launches; returns safari-not-running if closed): navigate front tab, get url/title, opt-in JS eval.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["navigate", "get_state", "do_js", "activate"], description: "What to do" },
          url: { type: "string", description: "For navigate" },
          js: { type: "string", description: "For do_js (opt-in, may be denied by Safari prefs)" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "firefox_control",
      description:
        "Drive the user's REAL Firefox via RemoteAgent (never auto-launches; returns firefox-remote-not-running if closed): navigate (reuses same-origin tab first), list tabs, activate.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["navigate", "get_state", "list_tabs", "activate"],
            description: "What to do",
          },
          url: { type: "string", description: "For navigate" },
          tabId: { type: "string", description: "For activate (from list_tabs)" },
        },
        required: ["action"],
      },
    },
  },
];
