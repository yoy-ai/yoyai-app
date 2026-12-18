// renderer/qr-undefined-url-no-fetch (2026-11-26, Fay)
//
// Defect class: the QR slot must never be able to fetch a picture of the
// ONE-TIME device-invite secret off-device. When the main process has no
// qrDataUrl (undefined), the user must see, in the DOM:
//   - the stale (now-wrong) QR pixels GONE, and
//   - a visible error pointing at Copy Link,
// and zero network requests must be attempted.
//
// This is a BEHAVIOURAL pin, not a source-regex pin: it executes the REAL
// `_renderQRInSection` body lifted from src/renderer/js/channel-functions.js
// and the REAL `qrSourceFor` from src/renderer/js/qr-source.js inside jsdom,
// then reads back what the user would see.

import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const rendererPath = path.join(ROOT, "src/renderer/js/channel-functions.js");
const qrSourcePath = path.join(ROOT, "src/renderer/js/qr-source.js");

const INVITE_URL = "https://chat.yoy.ai/invite?room=r1&invite=tok_SECRET_ONE_TIME&exp=9999";

/** Lift the real function body out of the renderer source by brace balance. */
function extractFunctionBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`function ${name} not found in ${rendererPath}`);
  const bodyStart = source.indexOf("{", start);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces while extracting ${name}`);
}

function loadRealRenderer(source) {
  const body = extractFunctionBody(source, "_renderQRInSection");
  // eslint-disable-next-line no-new-func
  const factory = new Function("document", "window", "showToast", "console", `${body}\nreturn _renderQRInSection;`);
  return factory;
}

function loadRealQrSourceFor(source) {
  const win = {};
  // eslint-disable-next-line no-new-func
  const factory = new Function("window", "module", `${source}\nreturn window.qrSourceFor;`);
  return factory(win, undefined);
}

let dom;
let toasts;
let fetchCalls;
let container;

beforeEach(() => {
  dom = new JSDOM(
    `<!doctype html><html><body>
       <div id="yoy-link-qr">
         <canvas id="yoy-link-qr-canvas" width="240" height="240"></canvas>
       </div>
       <div id="yoy-chat-link">${INVITE_URL}</div>
     </body></html>`,
    { url: "file:///app/index.html" },
  );
  toasts = [];
  fetchCalls = [];
  container = dom.window.document.getElementById("yoy-link-qr");

  // Any attempt to reach the network is a defect — record it, don't allow it.
  dom.window.fetch = (...args) => {
    fetchCalls.push(args[0]);
    return Promise.reject(new Error("network fetch attempted — forbidden"));
  };
  dom.window.XMLHttpRequest = function blocked() {
    fetchCalls.push("xhr");
    throw new Error("XHR attempted — forbidden");
  };
});

afterEach(() => {
  dom?.window?.close();
  dom = null;
});

describe("_renderQRInSection — undefined qrDataUrl must not fetch, must show the failure", () => {
  it("clears the stale QR and shows a Copy-Link error, with zero network calls", () => {
    const renderer = fs.readFileSync(rendererPath, "utf8");
    const qrSource = fs.readFileSync(qrSourcePath, "utf8");

    const QrRendererFactory = loadRealRenderer(renderer);
    const qrSourceFor = loadRealQrSourceFor(qrSource);
    dom.window.qrSourceFor = qrSourceFor;

    const showToast = (msg, type) => toasts.push({ msg, type });
    const renderQR = QrRendererFactory(dom.window.document, dom.window, showToast, console);

    // Precondition: stale QR really is on screen before the call.
    expect(container.querySelector("canvas")).not.toBeNull();

    renderQR(undefined, INVITE_URL);

    // 1. stale QR pixels gone
    expect(container.querySelector("canvas")).toBeNull();

    // 2. visible, honest error inside the QR slot pointing at Copy Link
    const errEl = container.querySelector(".yoy-qr-error");
    expect(errEl).not.toBeNull();
    expect(errEl.textContent).toMatch(/Copy Link/i);

    // 3. the user is told about it
    expect(toasts.length).toBe(1);
    expect(toasts[0].type).toBe("error");
    expect(toasts[0].msg).toMatch(/Copy Link/i);

    // 4. nothing was fetched, and nothing in the slot points at a URL
    expect(fetchCalls).toEqual([]);
    const withRemoteSrc = [...container.querySelectorAll("[src]")].filter((el) =>
      /^https?:/i.test(el.getAttribute("src") || ""),
    );
    expect(withRemoteSrc).toEqual([]);
    expect(container.innerHTML).not.toMatch(/https?:\/\//);
  });

  it("does not leave the invite secret anywhere in the QR slot HTML", () => {
    const renderer = fs.readFileSync(rendererPath, "utf8");
    const qrSource = fs.readFileSync(qrSourcePath, "utf8");
    const QrRendererFactory = loadRealRenderer(renderer);
    dom.window.qrSourceFor = loadRealQrSourceFor(qrSource);

    const renderQR = QrRendererFactory(dom.window.document, dom.window, () => {}, console);
    renderQR(undefined, INVITE_URL);

    expect(container.innerHTML).not.toContain("tok_SECRET_ONE_TIME");
    expect(fetchCalls).toEqual([]);
  });

  it("second-render failure: a stale <img class=yoy-qr-img> is removed too, not left on screen", () => {
    // Realistic path: a QR rendered once before (the slot now holds an <img>,
    // not a canvas), then the user presses Add Device again and the local
    // render fails. The user must not be left staring at the PREVIOUS QR —
    // that is the silent failure that made this defect invisible.
    container.innerHTML =
      '<img class="yoy-qr-img" src="data:image/png;base64,STALE_QR_PIXELS" width="240" height="240">' +
      '<p style="font-size:11px;color:#888;margin-top:8px">Point your phone camera at this code</p>';
    expect(container.querySelector("img.yoy-qr-img")).not.toBeNull();

    const renderer = fs.readFileSync(rendererPath, "utf8");
    const qrSource = fs.readFileSync(qrSourcePath, "utf8");
    const QrRendererFactory = loadRealRenderer(renderer);
    dom.window.qrSourceFor = loadRealQrSourceFor(qrSource);
    const showToast = (msg, type) => toasts.push({ msg, type });
    const renderQR = QrRendererFactory(dom.window.document, dom.window, showToast, console);

    renderQR(undefined, INVITE_URL);

    // stale QR <img> gone — no leftover pixels from the previous invite
    expect(container.querySelector("img.yoy-qr-img")).toBeNull();
    expect(container.innerHTML).not.toContain("STALE_QR_PIXELS");
    // honest, visible failure that names the way out
    expect(container.querySelector(".yoy-qr-error")?.textContent).toMatch(/Copy Link/i);
    expect(toasts.length).toBe(1);
    expect(toasts[0].type).toBe("error");
    // still zero network activity
    expect(fetchCalls).toEqual([]);
  });

  it("control: a real local data URL still renders an image and stays silent", () => {
    const renderer = fs.readFileSync(rendererPath, "utf8");
    const qrSource = fs.readFileSync(qrSourcePath, "utf8");
    const QrRendererFactory = loadRealRenderer(renderer);
    dom.window.qrSourceFor = loadRealQrSourceFor(qrSource);

    const showToast = (msg, type) => toasts.push({ msg, type });
    const renderQR = QrRendererFactory(dom.window.document, dom.window, showToast, console);
    renderQR("data:image/png;base64,AAA", INVITE_URL);

    const img = container.querySelector("img.yoy-qr-img");
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AAA");
    expect(container.querySelector(".yoy-qr-error")).toBeNull();
    expect(toasts).toEqual([]);
    expect(fetchCalls).toEqual([]);
  });
});
