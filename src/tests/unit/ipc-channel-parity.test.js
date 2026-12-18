/**
 * IPC Channel Parity Guard â€” renderer/preload â†’ main dispatch
 *
 * WHY: on 2026-10-18 an audit of the IPC surface found that no test compares
 * what the renderer CALLS against what main actually REGISTERS. That is the
 * exact same failure class as the 2026-10-17 "ghost tool" bug
 * (see tool-definition-dispatch-parity.test.js): a channel can be advertised
 * to the UI, permission-gated, and shipped â€” yet have no `ipcMain.handle`
 * behind it. `ipcRenderer.invoke()` on such a channel never resolves, so the
 * UI hangs with no error and no toast. Nothing caught it because nobody
 * diffed the two sides.
 *
 * MEASURED SURFACE AT WRITE TIME (2026-10-18):
 *   398 preload invoke channels, 6 send channels, 508 ipcMain.handle,
 *   6 ipcMain.on, 427 unique channels called from renderer+preload.
 *   Ghosts: 0.
 *
 * SCANNER NOTES â€” five false-positive classes this scanner handles, because
 * a naive single-line grep gets ALL THREE wrong (each was verified by hand):
 *   1. MULTI-LINE registration: `ipcMain.handle(\n  "send-message",` â€” the
 *      channel literal is on the NEXT line. Line-based scanning reports a
 *      ghost that does not exist.
 *   2. WRAPPER registration: `_safeHandle("tts:native-speak", fn)` where
 *      `_safeHandle` internally calls `ipcMain.handle(channel, fn)`. This is
 *      how all 3 tts:* channels are registered (tts.js:401/527/581).
 *   3. `webContents.send(...)` is mainâ†’renderer and must NOT be treated as a
 *      registration for a rendererâ†’main invoke.
 *   4. TEMPLATE-LITERAL registration (found 2026-10-21, C125): ipcMain.handle(`account-${provider}-sign-in`, â€¦)
 *      inside `for (const provider of SOCIAL_PROVIDERS)` (main-ipc-handlers.js:248).
 *      The literal array lives one require-hop away (account-manager.js:712).
 *      dynamicRegistrations() below expands loop-bound templates using the
 *      array literal values; a floor assertion + W123 pin lock the four
 *      social channels explicitly so the expansion can never silently rot.
 *
 *   5. VARIABLE-INDIRECT registration (found 2026-11-13, C1008): a callback
 *      channel is built at runtime and registered through a local variable:
 *      const _chan = `tool-approval-response-${requestId}`; ipcMain.once(_chan, fn)
 *      (init-subsystems.js W1109-A3, chatroom/relay-init-wiring.js W1109-A4).
 *      variableIndirectOnTemplates() resolves the const template prefixes; a
 *      floor assertion + C1008 pin lock the three approval-gate channels so
 *      the resolution can never silently rot.
 * FLOOR ASSERTIONS: the scan itself is guarded. If a refactor moves the
 * preload or renderer files, the extraction would return ~0 channels and a
 * naive `ghosts === 0` would pass vacuously â€” the exact "green job, zero
 * comparison" bug fixed in sync-check (commit 6a110d59). Floors make a
 * degraded scan FAIL LOUDLY instead.
 */

const fs = require("fs");
const path = require("path");
const { boundCatchLog } = require("../helpers/bound-catch-log.js");

const ROOT = path.resolve(__dirname, "../../..");

const PRELOAD_FILES = [
  "src/preload.js",
  "src/preload-parts/memory-account.js", // AME Cycle 18 split â€” keep part in ghost-scan
  "src/preload-parts/ipc-events.js", // AME C646 split — keep part in ghost-scan
  "src/account/preload-billing.js",
  "src/account/preload-methods.js",
]
  .map((f) => path.join(ROOT, f))
  .filter((f) => fs.existsSync(f));

/** Registration helper names: any function whose body calls ipcMain.handle/on. */
function registrationHelperNames() {
  const names = new Set();
  for (const file of walk(path.join(ROOT, "src"), [], true)) {
    let src;
    try {
      src = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    // Three helper shapes must be detected (2026-11-14 red-light re-pin):
    //   a) const _safeHandle = (channel, fn) => { ... ipcMain.handle(channel, fn) ... }
    //      (brace-bodied arrow — original shape, tts.js)
    //   b) const registerImportLane = (channel, ...) => ipcMain.handle(channel, ...)
    //      (EXPRESSION-bodied arrow, no brace — ipc/memory-import-handlers.js,
    //      five import-*-memory lanes; DEBT-1114 split)
    //   c) function _handle(channel, fn) { ... ipcMain.handle(channel, fn) ... }
    //      (function DECLARATION — ipc/file-shell-handlers.js, DEBT-1114 split:
    //      open-url/read-file/write-file/run-command + native-*). A lazy window
    //      from an OUTER declaration swallows the inner helper's ipcMain call
    //      before the inner declaration is ever matched (registers only the
    //      outer name). Bound each declaration's window at the NEXT
    //      declaration start so nested helpers are found too.
    const shapes = [
      /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*)?\([^)]*\)\s*(?:=>\s*)?\{[\s\S]{0,600}?ipcMain\s*\.\s*(?:handle|handleOnce|on|once)\s*\(\s*[A-Za-z_$]/g,
      /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>\s*ipcMain\s*\.\s*(?:handle|handleOnce|on|once)\s*\(\s*[A-Za-z_$]/g,
    ];
    for (const re of shapes) {
      let m;
      while ((m = re.exec(src)) !== null) names.add(m[1]);
      re.lastIndex = 0;
    }
    const declRe = /function\s+([A-Za-z_$][\w$]*)\s*\(/g;
    const decls = [];
    let d;
    while ((d = declRe.exec(src)) !== null) decls.push({ name: d[1], start: d.index });
    const ipcVarRe = /ipcMain\s*\.\s*(?:handle|handleOnce|on|once)\s*\(\s*[A-Za-z_$]/;
    for (let i = 0; i < decls.length; i++) {
      const end =
        i + 1 < decls.length ? Math.min(decls[i + 1].start, decls[i].start + 600) : decls[i].start + 600;
      if (ipcVarRe.test(src.slice(decls[i].start, end))) names.add(decls[i].name);
    }
  }
  return names;
}

function walk(dir, out = [], skipTests = false) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === "releases" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, skipTests);
    else if (e.name.endsWith(".js")) {
      if (skipTests && p.includes(`${path.sep}tests${path.sep}`)) continue;
      out.push(p);
    }
  }
  return out;
}

/**
 * Class-4 scanner: TEMPLATE-LITERAL registrations. For every file, find
 * for (const VAR of ARRAY) loops and ipcMain.handle(`â€¦${VAR}â€¦`) templates;
 * resolve ARRAY to its string-literal values (same file, or one require-hop
 * via a destructured require). Unresolvable templates are SKIPPED (never
 * guessed) â€” they contribute nothing, and the W123 pin below fails loudly
 * if a channel we know exists stops resolving.
 */
function resolveArrayLiteral(ref, file, src) {
  const name = ref.split(".").pop();
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  const litRe = new RegExp("(?:const|let|var)\\s+" + name + "\\s*=\\s*(?:Object\\.freeze\\s*\\(\\s*)?\\[([^\\]]+)\\]");
  const m = src.match(litRe);
  if (m) {
    const vals = [...m[1].matchAll(/["\x27]([^"\x27]+)["\x27]/g)].map((x) => x[1]);
    if (vals.length) return vals;
  }
  const reqRe = /(\{[^{}]*\})\s*=\s*require\(\s*["\x27]([^"\x27]+)["\x27]\s*\)/g;
  let rm;
  while ((rm = reqRe.exec(src)) !== null) {
    if (!new RegExp("\\b" + name + "\\b").test(rm[1])) continue;
    const dep = path.resolve(path.dirname(file), rm[2] + (rm[2].endsWith(".js") ? "" : ".js"));
    if (fs.existsSync(dep)) {
      try {
        const dsrc = fs.readFileSync(dep, "utf8");
        const dm = dsrc.match(litRe);
        if (dm) {
          const vals = [...dm[1].matchAll(/["\x27]([^"\x27]+)["\x27]/g)].map((x) => x[1]);
          if (vals.length) return vals;
        }
      } catch (_err) {
        // Bounded log: unreadable dep source falls through to the next resolution path.
        boundCatchLog("ipc-channel-parity", _err, "dep literal read failed:", dep);
      }
    }
  }
  return null;
}

function dynamicRegistrations(files) {
  const expanded = { handle: new Set(), on: new Set() };
  for (const file of files) {
    let src;
    try {
      src = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const loops = [];
    const loopRe = /for\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+of\s+([A-Za-z_$][\w$.]*)\s*\)/g;
    let lm;
    while ((lm = loopRe.exec(src)) !== null) loops.push({ varName: lm[1], arrayRef: lm[2] });
    if (!loops.length) continue;
    const tRe = /ipcMain\s*\.\s*(handle|handleOnce|on|once)\s*\(\s*`([^`]+)`/g;
    let tm;
    while ((tm = tRe.exec(src)) !== null) {
      const kind = tm[1];
      const tpl = tm[2];
      const vars = [...tpl.matchAll(/\$\{([A-Za-z_$][\w$]*)\}/g)].map((m) => m[1]);
      if (!vars.length) continue;
      for (const L of loops) {
        if (!vars.includes(L.varName)) continue;
        const values = resolveArrayLiteral(L.arrayRef, file, src);
        if (!values) continue;
        for (const v of values) {
          const ch = tpl.split("${" + L.varName + "}").join(v);
          (kind === "handle" || kind === "handleOnce" ? expanded.handle : expanded.on).add(ch);
        }
      }
    }
  }
  return expanded;
}

/**
 * Class-5 scanner: VARIABLE-INDIRECT on/once registrations. The channel is
 * built at runtime and registered through a local variable:
 *   const _chan = `tool-approval-response-${requestId}`;
 *   ctx.ipcMain.once(_chan, _onResponse);   // init-subsystems.js
 *   ipcMain.once(_chan, _onResponse);       // chatroom/relay-init-wiring.js
 * requestId is Date.now()-derived, so there is NO loop to expand (class 4)
 * and no channel literal at the registration site (class 1). Resolution:
 * for every `ipcMain.on/once(VAR,` use, collect every string/template literal
 * assigned to VAR in the same file. Plain strings are exact registrations;
 * templates contribute the prefix before their first ${ interpolation, and a
 * send site is covered when its channel startsWith that prefix (deliberate,
 * documented over-approximation confined to these callback families).
 * Unresolvable VARs are skipped (never guessed) - the C1008 pin below fails
 * loudly if a known one stops resolving.
 */
function variableIndirectOnTemplates(files) {
  const exact = new Set();
  const prefixes = new Set();
  const useRe = /\b(?:ctx\.)?ipcMain\s*\.\s*(?:on|once)\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g;
  for (const file of files) {
    let src;
    try {
      src = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    let m;
    useRe.lastIndex = 0;
    while ((m = useRe.exec(src)) !== null) {
      const defRe = new RegExp(
        "(?:const|let)\\s+" + m[1] + "\\s*=\\s*(?:\"([^\"]+)\"|'([^']+)'|`([^`]+)`)",
        "g",
      );
      let d;
      while ((d = defRe.exec(src)) !== null) {
        const lit = d[1] ?? d[2] ?? d[3];
        if (!lit) continue;
        const cut = lit.indexOf("${");
        if (cut === -1) exact.add(lit);
        else if (cut > 0) prefixes.add(lit.slice(0, cut));
      }
    }
  }
  return { exact: [...exact], prefixes: [...prefixes] };
}

/** main-side registered channels: direct + via wrapper helpers. */
function registeredChannels() {
  const helpers = registrationHelperNames();
  const handle = new Set();
  const on = new Set();

  const direct = /ipcMain\s*\.\s*(handle|handleOnce|on|once)\s*\(\s*["'`]([^"'`]+)["'`]/g;

  for (const file of walk(path.join(ROOT, "src"), [], true)) {
    let src;
    try {
      src = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    let m;
    while ((m = direct.exec(src)) !== null) {
      const kind = m[1];
      (kind === "handle" || kind === "handleOnce" ? handle : on).add(m[2]);
    }
    direct.lastIndex = 0;

    for (const h of helpers) {
      const wrapper = new RegExp(
        `\\b${h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\(\\s*["'\`]([^"'\`]+)["'\`]`,
        "g",
      );
      let w;
      while ((w = wrapper.exec(src)) !== null) handle.add(w[1]);
    }
  }
  const dyn = dynamicRegistrations(walk(path.join(ROOT, "src"), [], true));
  for (const ch of dyn.handle) handle.add(ch);
  for (const ch of dyn.on) on.add(ch);
  // Class 5: exact-literal indirect registrations merge into `on`; template
  // prefixes stay separate for startsWith coverage in the ghost test.
  const indirect = variableIndirectOnTemplates(walk(path.join(ROOT, "src"), [], true));
  for (const ch of indirect.exact) on.add(ch);
  return {
    handle,
    on,
    helpers,
    dynamicCount: dyn.handle.size + dyn.on.size,
    onPrefixes: indirect.prefixes,
  };
}

/** All rendererâ†’main call sites across preload + renderer JS. */
function callSites() {
  const sites = [];
  const files = [...PRELOAD_FILES, ...walk(path.join(ROOT, "src", "renderer"))];

  const patterns = [
    // window.YOY.invoke("x") / YOY.send("x") / window.api.invoke(...)
    /(?:window\.YOY|window\.api|YOY|api)\s*\.\s*(invoke|sendSync|send)\s*\(\s*["'`]([^"'`]+)["'`]/g,
    // ipcRenderer.invoke("x")
    /ipcRenderer\s*\.\s*(invoke|sendSync|send)\s*\(\s*["'`]([^"'`]+)["'`]/g,
  ];

  for (const file of files) {
    let src;
    try {
      src = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const rel = path.relative(ROOT, file);
    for (const pattern of patterns) {
      let m;
      while ((m = pattern.exec(src)) !== null) {
        const kind = m[1] === "send" ? "send" : "invoke";
        const line = src.slice(0, m.index).split("\n").length;
        sites.push({ channel: m[2], kind, loc: `${rel}:${line}` });
      }
      pattern.lastIndex = 0;
    }
  }
  return sites;
}

describe("IPC channel parity (renderer/preload â†’ main)", () => {
  const { handle, on, helpers, dynamicCount, onPrefixes } = registeredChannels();
  const sites = callSites();
  const unique = new Set(sites.map((s) => `${s.kind}:${s.channel}`));

  it("scan floors hold (prevents a vacuous green)", () => {
    expect(PRELOAD_FILES.length).toBeGreaterThanOrEqual(2);
    expect(sites.length).toBeGreaterThan(250);
    expect(unique.size).toBeGreaterThan(200);
    expect(handle.size).toBeGreaterThan(300);
    expect(on.size).toBeGreaterThanOrEqual(1);
    expect(helpers.size).toBeGreaterThanOrEqual(1); // _safeHandle must be detected
    expect(
      dynamicCount,
      "class-4 template-literal expansion must resolve real channels (account-${provider}-sign-in loop)",
    ).toBeGreaterThanOrEqual(4);
    expect(
      onPrefixes.length,
      "class-5 variable-indirect on/once prefixes must resolve (approval-gate response channels)",
    ).toBeGreaterThanOrEqual(3);
  });

  it("every rendererâ†’main channel has a main-side handler (zero ghosts)", () => {
    const ghosts = [];
    const seen = new Set();
    for (const s of sites) {
      const key = `${s.kind}:${s.channel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ok =
        s.kind === "send"
          ? on.has(s.channel) || onPrefixes.some((p) => s.channel.startsWith(p))
          : handle.has(s.channel);
      if (!ok) ghosts.push(`[${s.kind}] "${s.channel}" called at ${s.loc}`);
    }
    expect(
      ghosts,
      `Ghost IPC channels (caller exists, no ipcMain handler â†’ invoke() hangs forever):\n${ghosts.join("\n")}`,
    ).toEqual([]);
  });

  it("wrapper-registered channels are not reported as ghosts", () => {
    // Regression lock for the 3 tts:* channels registered via _safeHandle().
    if (helpers.size === 0) return;
    for (const ch of ["tts:native-speak", "tts:native-voices", "tts:enhanced-speak"]) {
      if (unique.has(`invoke:${ch}`)) {
        expect(handle.has(ch), `${ch} is called by the renderer but not found registered`).toBe(true);
      }
    }
  });

  it("C1008 lock: approval-gate response channels resolve via class-5 indirect expansion", () => {
    // init-subsystems.js (W1109-A3) and chatroom/relay-init-wiring.js (W1109-A4)
    // register the three approval-gate response channels as RUNTIME templates:
    //   const _chan = `tool-approval-response-${requestId}`;
    //   ctx.ipcMain.once(_chan, _onResponse);
    // requestId is Date.now()-derived: no loop to expand (class 4), no literal
    // at the registration site (class 1). If this pin goes red the const/once
    // shape moved - fix variableIndirectOnTemplates(), do NOT delete the pin.
    for (const p of [
      "tool-approval-response-",
      "browser-agent-confirm-response-",
      "browser-agent-captcha-response-",
    ]) {
      expect(onPrefixes.includes(p), p + " not resolved - class-5 indirect expansion broken").toBe(true);
    }
  });

  it("W123 lock: social sign-in channels resolve via template-literal expansion (class 4)", () => {
    // main-ipc-handlers.js registers all four social channels in ONE loop:
    //   for (const provider of SOCIAL_PROVIDERS)
    //     ipcMain.handle(`account-${provider}-sign-in`, â€¦)
    // SOCIAL_PROVIDERS = ["google", "apple", "microsoft", "facebook"] lives in
    // account-manager.js (one require-hop). w123-social-signin D1/D3 pin the loop
    // EXISTS in source; THIS pin guarantees the parity scanner RESOLVES it â€”
    // complementary locks, not duplicates. If this goes red, the loop or array
    // moved â€” fix dynamicRegistrations(), do NOT delete the pin.
    for (const ch of [
      "account-google-sign-in",
      "account-apple-sign-in",
      "account-microsoft-sign-in",
      "account-facebook-sign-in",
    ]) {
      expect(handle.has(ch), ch + " not resolved â€” dynamic registration expansion broken").toBe(true);
    }
  });
});
