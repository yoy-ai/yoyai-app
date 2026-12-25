/**
 * [FIX C 2026-12-25] Pins for the PID-aware (System Events) window lane.
 *
 * The app-level AppleScript lane addresses ONE Chrome instance; when the user
 * runs two instances (two profiles) the other one is invisible. This lane lists
 * windows by unix id (titles only — Chrome exposes no URL to AX).
 */
const { _parseWindowRows } = require("../../tools/desktop-browser-inventory");

const ROW = (pid, w, title) => `${pid}\t${w}\t${title}`;

describe("desktop-browser-inventory :: _parseWindowRows (pid lane)", () => {
  it("parses pid / window / title rows", () => {
    const out = [ROW(16208, 1, "SSL.com - Google Chrome"), ROW(68379, 2, "Inbox - Google Chrome")].join("\n");
    const rows = _parseWindowRows(out);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: "app:Google Chrome:pid:16208:w:1",
      browser: "Google Chrome",
      pid: 16208,
      windowIndex: 1,
      tabIndex: 0,
      title: "SSL.com - Google Chrome",
      url: "",
      source: "user-sysevents",
    });
    expect(rows[1]).toMatchObject({ pid: 68379, windowIndex: 2 });
  });

  it("ignores malformed rows instead of throwing", () => {
    expect(_parseWindowRows("garbage\n\nnope\tnope\tT\n")).toEqual([]);
    expect(_parseWindowRows("")).toEqual([]);
    expect(_parseWindowRows(null)).toEqual([]);
  });

  it("keeps a title containing a tab intact", () => {
    const rows = _parseWindowRows(ROW(1, 1, "a\tb"));
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("a\tb");
  });

  it("rejects a non-positive pid", () => {
    expect(_parseWindowRows(ROW(0, 1, "x"))).toEqual([]);
  });
});
