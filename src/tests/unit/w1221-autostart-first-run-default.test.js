// w1221-autostart-first-run-default.test.js
//
// 2026-12-21 Boss directive: YOY should start with the machine by default.
// Before this, a fresh install had no `startWithWindows` key in
// localStorage["YOY-app-behaviour"], so `!!undefined` painted the switch OFF
// and the OS login item was never registered — autostart was opt-in by accident.
//
// Pinned here:
//   D1  absent key -> default ON is written AND pushed to the OS exactly once
//   D2  an existing choice (true OR false) is never overwritten (write-once)
//   D3  later boots are a no-op — no repeated IPC
//   D4  fail-soft: a losing bridge still records the preference and warns once
//   D5  the module is really loaded by index.html (after account.js)

import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const MOD = path.join(ROOT, "src/renderer/js/autostart-default.js");
const HTML = path.join(ROOT, "src/renderer/index.html");
const KEY = "YOY-app-behaviour";

function load(store, invokeImpl) {
  const calls = [];
  const warns = [];
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
  };
  const win = {
    localStorage,
    document: {}, // a real renderer always has one — the module self-applies only then
    electronAPI: {
      invoke: (channel, payload) => {
        calls.push([channel, payload]);
        return invokeImpl ? invokeImpl(channel, payload) : Promise.resolve({ success: true });
      },
    },
    console: { warn: (...a) => warns.push(a.join(" ")) },
  };
  win.window = win;
  const code = fs.readFileSync(MOD, "utf8");
  vm.runInNewContext(code, { window: win, localStorage, console: win.console, JSON }, { filename: MOD });
  return { win, calls, warns, store };
}

describe("W1221 — first-run autostart default", () => {
  it("D1: absent key -> default ON written and pushed to the OS exactly once", () => {
    const store = {};
    const { calls } = load(store);
    const beh = JSON.parse(store[KEY]);
    expect(beh.startWithWindows).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0][0]).toBe("app:set-behaviour");
    expect(calls[0][1]).toEqual({ startWithWindows: true });
  });

  it("D2: an existing false is never overwritten", () => {
    const store = { [KEY]: JSON.stringify({ startWithWindows: false, minimiseToTray: true }) };
    const { calls } = load(store);
    const beh = JSON.parse(store[KEY]);
    expect(beh.startWithWindows).toBe(false);
    expect(beh.minimiseToTray).toBe(true);
    expect(calls.length).toBe(0);
  });

  it("D2b: an existing true is left alone and no IPC fires", () => {
    const store = { [KEY]: JSON.stringify({ startWithWindows: true }) };
    const { calls } = load(store);
    expect(calls.length).toBe(0);
  });

  it("D3: second boot is a no-op (no repeated IPC)", () => {
    const store = {};
    load(store);
    const second = load(store);
    expect(second.calls.length).toBe(0);
    expect(JSON.parse(store[KEY]).startWithWindows).toBe(true);
  });

  it("D4: a rejecting bridge is fail-soft — preference still recorded, warned once", () => {
    const store = {};
    const { warns } = load(store, () => Promise.reject(new Error("bridge down")));
    expect(JSON.parse(store[KEY]).startWithWindows).toBe(true);
    return new Promise((r) => setTimeout(r, 0)).then(() => {
      expect(warns.some((w) => w.includes("autostart-default:ipc"))).toBe(true);
    });
  });

  it("D5: index.html really loads the module, after account.js", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const iAcct = html.indexOf('src="js/account.js"');
    const iAuto = html.indexOf('src="js/autostart-default.js"');
    expect(iAuto).toBeGreaterThan(-1);
    expect(iAcct).toBeGreaterThan(-1);
    expect(iAuto).toBeGreaterThan(iAcct);
    expect(fs.existsSync(MOD)).toBe(true);
  });
});
