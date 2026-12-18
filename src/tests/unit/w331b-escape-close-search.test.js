/**
 * W331b — Escape closes the search bar.
 *
 * W328b per-control sweep found ✕ closes the bar but Escape did nothing —
 * a keyboard dead-end for the most common dismiss gesture. This drives the
 * REAL search-bar.js in jsdom: Escape on an open bar closes it; Escape with
 * the bar hidden must not throw or resurrect it.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { JSDOM, VirtualConsole } from "jsdom";

const ROOT = path.resolve(__dirname, "../../..");
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/search-bar.js"), "utf8");

function boot() {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <button id="menu-btn"></button>
      <div id="search-bar" style="display:none">
        <input id="search-input" />
        <span id="search-count"></span>
        <button id="search-up-btn"></button>
        <button id="search-down-btn"></button>
      </div>
      <div id="msgs"><p>hello world hello</p></div>
    </body></html>`,
    { runScripts: "outside-only", virtualConsole: new VirtualConsole() },
  );
  dom.window.eval(SRC);
  return dom;
}

function pressEscape(dom) {
  const e = new dom.window.KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  dom.window.document.dispatchEvent(e);
  return e;
}

describe("W331b Escape closes search bar", () => {
  it("Escape on an OPEN bar closes it", () => {
    const dom = boot();
    dom.window.toggleSearchBar();
    expect(dom.window.document.getElementById("search-bar").style.display).toBe("flex");
    pressEscape(dom);
    expect(dom.window.document.getElementById("search-bar").style.display).toBe("none");
  });

  it("Escape on a HIDDEN bar is a no-op (no throw, stays hidden)", () => {
    const dom = boot();
    expect(() => pressEscape(dom)).not.toThrow();
    expect(dom.window.document.getElementById("search-bar").style.display).toBe("none");
  });

  it("Escape does not fire when another key is pressed while open", () => {
    const dom = boot();
    dom.window.toggleSearchBar();
    const e = new dom.window.KeyboardEvent("keydown", {
      key: "a",
      bubbles: true,
      cancelable: true,
    });
    dom.window.document.dispatchEvent(e);
    expect(dom.window.document.getElementById("search-bar").style.display).toBe("flex");
  });
});
