/**
 * [W305] Files Cabinet — unit tests
 * Mission: m-chatlink-rnd-20261024 / Chat Link v2
 * Scope: deploy/chat-web — 📁 Files tab
 *  A. Source assertions: entry points exist (menu row, page, tabs, module)
 *  B. Logic: extract the W305 IIFE from chat.js, run it in a stub
 *     DOM + IndexedDB context, verify collect → dedup → group → render.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHAT_WEB = path.resolve(__dirname, "../../../deploy/chat-web");
const chatJs = fs.readFileSync(path.join(CHAT_WEB, "chat.js"), "utf8");
const indexHtml = fs.readFileSync(path.join(CHAT_WEB, "index.html"), "utf8");

// Extract the W305 module (from its banner to EOF)
const W305_MARK = "// ── [W305 2026-11-02] 📁 FILES CABINET";
const w305Start = chatJs.indexOf(W305_MARK);
const w305Module = w305Start >= 0 ? chatJs.slice(w305Start) : "";

// ── Stub DOM ────────────────────────────────────────────────────────────────
function makeStubDom() {
  const els = {};
  function el(id) {
    if (!els[id]) {
      els[id] = {
        id,
        innerHTML: "",
        textContent: "",
        style: {},
        dataset: {},
        _listeners: [],
        addEventListener(t, f) {
          this._listeners.push([t, f]);
        },
      };
    }
    return els[id];
  }
  const document = {
    getElementById: (id) => el(id),
    querySelectorAll: (sel) => {
      if (sel === ".fc-n") {
        return ["image", "media", "doc"].map((g) => {
          const o = { dataset: { n: g }, textContent: "" };
          return o;
        });
      }
      if (sel === ".fc-tab") {
        return ["image", "media", "doc"].map((g) => ({ dataset: { g }, style: {} }));
      }
      return [];
    },
    addEventListener: () => {},
    body: el("body"),
  };
  return { document, el };
}

// ── Stub IndexedDB (in-memory, token-indexed) ───────────────────────────────
function makeStubIdb(records) {
  function makeGetAllReq(room) {
    const rq = {};
    setTimeout(() => {
      const rows = records.filter((r) => r.token === room);
      if (rq.onsuccess) rq.onsuccess({ target: { result: rows } });
    }, 0);
    return rq;
  }
  function makeStore() {
    return { index: () => ({ getAll: makeGetAllReq }) };
  }
  function makeTx() {
    return { objectStore: makeStore };
  }
  function makeDb() {
    return { transaction: () => makeTx() };
  }
  return {
    open: (name, ver) => {
      if (name !== "yoy-history" || ver !== 2) throw new Error("unexpected DB " + name + " v" + ver);
      const req = {};
      setTimeout(() => {
        if (req.onsuccess) req.onsuccess({ target: { result: makeDb() } });
      }, 0);
      return req;
    },
  };
}

function runW305(records, roomToken) {
  const { document } = makeStubDom();
  const sandbox = {
    document,
    indexedDB: makeStubIdb(records),
    token: roomToken,
    formatSize: (b) =>
      b > 1048576 ? (b / 1048576).toFixed(1) + "MB" : b > 1024 ? Math.round(b / 1024) + "KB" : b + "B",
    openLB: () => {},
    // [C602 fix] the module registers a window listener; the sandbox must expose the API.
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    Promise,
    setTimeout,
    console,
    // [C602 fix] the W305 region also arms timers; the sandbox must expose the timer API.
    setInterval: () => 0,
    clearInterval: () => {},
    clearTimeout: () => {},
    queueMicrotask: (f) => setTimeout(f, 0),
  };
  sandbox.window = sandbox; // module sets window.* → sandbox
  vm.createContext(sandbox);
  const glue =
    "\n;globalThis.__exports = { openFilesPage: window.openFilesPage, closeFilesPage: window.closeFilesPage, _fcSwitch: window._fcSwitch };";
  vm.runInContext(w305Module + glue, sandbox, { timeout: 5000 });
  return { sandbox, document };
}

const settle = () => new Promise((r) => setTimeout(r, 25));

// ── A. Source assertions ────────────────────────────────────────────────────
describe("[W305] A. source assertions", () => {
  it("A1 ☰ menu has 📁 Files entry calling openFilesPage", () => {
    expect(indexHtml).toMatch(/📁[^<]*<\/span>\s*<span[^>]*>Files<\/span>/);
    expect(indexHtml).toContain("window.openFilesPage()");
  });

  it("A2 files-page exists with 3 group tabs (image/media/doc)", () => {
    expect(indexHtml).toContain('id="files-page"');
    for (const g of ["image", "media", "doc"]) {
      expect(indexHtml).toMatch(new RegExp('class="fc-tab" data-g="' + g + '"'));
    }
  });

  it("A3 W305 module present in chat.js (banner + collect + dedup + render)", () => {
    expect(w305Start).toBeGreaterThan(0);
    for (const frag of [
      "openFilesPage",
      "closeFilesPage",
      "_fcSwitch",
      "yoy-history",
      "index('token')",
      "_stripped",
      "tooLarge",
      "openLB",
    ]) {
      expect(w305Module).toContain(frag);
    }
  });

  it("A4 reads the SAME store as chat history (persistence inherited)", () => {
    expect(chatJs).toContain("const DB_NAME = 'yoy-history'");
    expect(w305Module).toContain("indexedDB.open('yoy-history', 2)");
  });
});

// ── B. Logic (stubbed DOM + IndexedDB) ──────────────────────────────────────
describe("[W305] B. collect → dedup → group → render", () => {
  const ROOM = "roomtok123";
  const records = () => [
    {
      token: ROOM,
      ts: 1000,
      role: "a",
      text: "",
      media: { type: "image", url: "https://x/img1.png", name: "img1.png", size: 50000 },
    },
    {
      token: ROOM,
      ts: 2000,
      role: "u",
      text: "",
      media: { type: "image", url: "https://x/img1.png", name: "img1-dup.png", size: 50000 },
    }, // same URL → dedup
    {
      token: ROOM,
      ts: 3000,
      role: "a",
      text: "",
      media: { type: "video", url: "https://x/clip.mp4", name: "clip.mp4", size: 9000000 },
    },
    {
      token: ROOM,
      ts: 4000,
      role: "a",
      text: "",
      media: { type: "pdf", url: "https://x/report.pdf", name: "report.pdf", size: 200000 },
    },
    {
      token: ROOM,
      ts: 5000,
      role: "u",
      text: "",
      media: { type: "image", name: "big-photo.jpg", size: 3000000, _stripped: true },
    }, // no src → offline badge
    { token: ROOM, ts: 6000, role: "a", text: "plain text, no media" },
    {
      token: "OTHERROOM",
      ts: 7000,
      role: "a",
      text: "",
      media: { type: "image", url: "https://x/other.png", name: "other.png" },
    }, // wrong room → excluded
  ];

  it("B1 open → groups populated, dedup by URL, other-room excluded", async () => {
    const { sandbox, document } = runW305(records(), ROOM);
    sandbox.__exports.openFilesPage();
    await settle();
    const imgs = document.getElementById("fc-list").innerHTML;
    expect(imgs).toContain("img1.png");
    // dedup: other.png never appears
    expect(imgs).not.toContain("other.png");
    // offline stripped image still listed
    expect(imgs).toContain("big-photo.jpg");
    expect(imgs).toContain("on desktop");
    // count chip
    expect(document.getElementById("fc-count").textContent).toContain("4 files");
  });

  it("B2 tab switch media → rows render with Open link", async () => {
    const { sandbox, document } = runW305(records(), ROOM);
    sandbox.__exports.openFilesPage();
    await settle();
    sandbox.__exports._fcSwitch("media");
    const html = document.getElementById("fc-list").innerHTML;
    expect(html).toContain("clip.mp4");
    expect(html).toContain('download="clip.mp4"');
    expect(html).not.toContain("report.pdf");
  });

  it("B3 doc tab → report.pdf listed", async () => {
    const { sandbox, document } = runW305(records(), ROOM);
    sandbox.__exports.openFilesPage();
    await settle();
    sandbox.__exports._fcSwitch("doc");
    const html = document.getElementById("fc-list").innerHTML;
    expect(html).toContain("report.pdf");
    expect(html).not.toContain("clip.mp4");
  });

  it("B4 empty room → friendly empty state", async () => {
    const { sandbox, document } = runW305([], ROOM);
    sandbox.__exports.openFilesPage();
    await settle();
    expect(document.getElementById("fc-list").innerHTML).toContain("No files yet");
  });
});
