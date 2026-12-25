/**
 * SET-05 — Settings › Channels tab audit (AME p23). Guard for the defects fixed here:
 *
 *  1. The connected card's Edit button dead-ended for every channel outside
 *     telegram/wecom/dingtalk/qq: editCurrentChannel() answered
 *     "requires YOY Pro to manage" even though those channels each have a
 *     settings card on this very tab. Guarded by asserting the wired button
 *     routes through editCurrentChannelCard() and that its card-prefix map
 *     covers EVERY card that exists in #content-channels.
 *  2. The save toast told users to restart the app, but ipc/channel-handlers
 *     "save-channel" restarts the live handler in-process. Guarded on both
 *     sides so neither the copy nor the hot-reload can drift apart silently.
 *  3. Copy on this tab (12 difficulty subtitles, the "Live" pill, the
 *     "no messaging app connected" line, the BotFather link) was hardcoded even
 *     though the i18n keys already existed in every pack. Guarded by requiring
 *     every data-i18n key on the tab to exist in all packs AND by failing on any
 *     newly hardcoded difficulty subtitle.
 *
 * Plus a coverage floor: every button/link on the tab must have an inline
 * handler that resolves to a function defined in the renderer.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const HTML = path.join(REPO, "renderer", "index.html");
const RJS = path.join(REPO, "renderer", "js");
const PACKS = path.join(REPO, "renderer", "i18n", "packs");

function channelsTab() {
  const lines = fs.readFileSync(HTML, "utf8").split("\n");
  const start = lines.findIndex((l) => l.includes('id="content-channels"'));
  if (start < 0) throw new Error("#content-channels not found in index.html");
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].includes('class="tab-content"')) {
      end = i;
      break;
    }
  }
  return { text: lines.slice(start, end).join("\n"), start, end };
}

function rendererSources() {
  const files = fs.readdirSync(RJS).filter((f) => f.endsWith(".js"));
  return files.map((f) => ({ f, s: fs.readFileSync(path.join(RJS, f), "utf8") }));
}

function definedFns() {
  const defined = new Set();
  const html = fs.readFileSync(HTML, "utf8");
  const inline = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
  const all =
    rendererSources()
      .map((j) => j.s)
      .join("\n") +
    "\n" +
    inline;
  for (const m of all.matchAll(/(?:^|\n)\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) defined.add(m[1]);
  for (const m of all.matchAll(
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>)/g,
  ))
    defined.add(m[1]);
  for (const m of all.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=/g)) defined.add(m[1]);
  return defined;
}

function packKeys() {
  const out = {};
  for (const f of fs.readdirSync(PACKS).filter((f) => f.endsWith(".js"))) {
    const s = fs.readFileSync(path.join(PACKS, f), "utf8");
    const set = new Set();
    for (const m of s.matchAll(/^\s*["']?([A-Za-z0-9_]+)["']?\s*:/gm)) set.add(m[1]);
    out[f.replace(/\.js$/, "")] = set;
  }
  return out;
}

describe("SET-05 settings › Channels tab", () => {
  const tab = channelsTab();
  const tabText = tab.text;

  test("G1: every button/link on the tab resolves to a defined renderer function", () => {
    const defined = definedFns();
    const missing = [];
    for (const m of tabText.matchAll(/<(button|a)\b([^>]*)>/g)) {
      const onclick = (m[2].match(/\bonclick\s*=\s*"([^"]*)"/) || [])[1];
      if (!onclick) {
        // links/buttons with no onclick are allowed only when they are inert markup
        if (/\bid\s*=/.test(m[2])) missing.push(`<${m[1]} ${m[2].trim().slice(0, 60)}> has an id but no onclick`);
        continue;
      }
      for (const call of onclick.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
        const fn = call[1];
        if (["if", "return", "typeof", "window", "document"].includes(fn)) continue;
        if (!defined.has(fn)) missing.push(`${fn} (from onclick="${onclick.trim().slice(0, 50)}")`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("G2: every data-i18n key on the tab exists in every locale pack", () => {
    const used = new Set();
    for (const m of tabText.matchAll(/data-i18n(?:-placeholder)?\s*=\s*"([^"]+)"/g)) used.add(m[1]);
    expect(used.size).toBeGreaterThan(150); // coverage floor: the tab was fully wired on 2026-11-02
    const packs = packKeys();
    const locales = Object.keys(packs);
    expect(locales.length).toBeGreaterThanOrEqual(20);
    const gaps = [];
    for (const [lang, set] of Object.entries(packs)) {
      for (const k of used) if (!set.has(k)) gaps.push(`${lang}:${k}`);
    }
    expect(gaps).toEqual([]);
  });

  test("G3: no hardcoded difficulty subtitle left on the tab (SET-05 wired them to i18n)", () => {
    const offenders = [];
    // The attribute lives on the owning tag, not on the text line — resolve the
    // enclosing opening tag for every "Easy/Medium/Hard — ..." text run.
    for (const m of tabText.matchAll(/(Easy|Medium|Hard)\s*(?:&mdash;|—|–)\s*/g)) {
      const open = tabText.lastIndexOf("<", m.index);
      const close = tabText.indexOf(">", open);
      if (open < 0 || close < 0 || close > m.index) continue; // plain text, no owner
      const tag = tabText.slice(open, close + 1);
      if (/data-i18n/.test(tag)) continue;
      const line = tab.start + tabText.slice(0, m.index).split("\n").length;
      offenders.push(`${line}: ${tag.replace(/\s+/g, " ").slice(0, 60)}`);
    }
    expect(offenders).toEqual([]);
  });

  test("G4: connected-card Edit routes through editCurrentChannelCard(), not the dead-end helper", () => {
    expect(tabText).toContain('onclick="editCurrentChannelCard()"');
    expect(tabText).not.toContain('onclick="editCurrentChannel()"');

    const src = fs.readFileSync(path.join(RJS, "channel-tools-integrations.js"), "utf8");
    expect(src).toMatch(/(?:^|\n)\s*function editCurrentChannelCard\s*\(/);
    expect(src).toContain("window.editCurrentChannelCard = editCurrentChannelCard;");

    // every channel card present on the tab must be reachable from the map
    const cardPrefixes = [...tabText.matchAll(/id="([a-z]+)-card-body"/g)].map((m) => m[1]);
    expect(cardPrefixes.length).toBe(12); // 2026-12-25: Weixin card removed from channels tab
    const mapBlock = src.slice(
      src.indexOf("const CHANNEL_CARD_PREFIX"),
      src.indexOf("};", src.indexOf("const CHANNEL_CARD_PREFIX")),
    );
    const mapped = [...mapBlock.matchAll(/^\s*([a-z]+)\s*:\s*"([a-z]+)"/gm)].map((m) => m[2]);
    for (const p of cardPrefixes) expect(mapped).toContain(p);
  });

  test("G5: channel save copy matches the in-process hot reload (no phantom restart)", () => {
    const device = fs.readFileSync(path.join(RJS, "channel-device.js"), "utf8");
    expect(device).not.toMatch(/connected! Restart app to apply/);
    const handlers = fs.readFileSync(path.join(REPO, "ipc", "channel-handlers.js"), "utf8");
    expect(handlers).toMatch(/Restart channel handler with new config/);
    expect(handlers).toContain(".restart(freshConfig, getChatroomRelay())");
  });

  test("G6: previously hardcoded channels-tab copy is now i18n-driven", () => {
    for (const key of [
      "any_live",
      "any_no_messaging_app_connected_choose_one_",
      "any_easy_about_5_minutes",
      "any_medium_about_10_minutes",
      "any_open_botfather_in_telegram",
    ]) {
      expect(tabText).toContain(`data-i18n="${key}"`);
    }
  });
});
