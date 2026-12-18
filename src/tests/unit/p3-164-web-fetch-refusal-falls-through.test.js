/**
 * [P3-164 2026-11-01] A refused web_fetch must fall through to the reader, and
 * the failure must say why — never dead-end on "HTTP 403: Forbidden".
 *
 * Fleet evidence (24 h window opened 2026-11-01T07:30Z, Fay): seven `web_fetch`
 * rows, all `HTTP 403: Forbidden`, all public government pages
 * (nsw.gov.au, sa.gov.au, cbos.tas.gov.au, buildingstandards.tas.gov.au,
 * environment.nt.gov.au, nt.gov.au, vba.vic.gov.au) across 20 hours. The reader
 * fallback (r.jina.ai) already existed in _webFetch but only in the `catch`
 * branch — and `fetch()` does NOT throw on 403, it resolves, so the one path
 * that could have returned the page was skipped for every single refusal.
 *
 * Contract locked here:
 *   1. a refusal status (401/403/406/429/451/5xx) tries the reader FIRST, and a
 *      successful reader answer is a SUCCESS that names itself as such,
 *   2. when the reader also fails, the error explains that nothing was read, that
 *      re-sending the same url will not help, and what to do instead,
 *   3. a genuine 404/410 miss does NOT invoke the reader and does NOT carry the
 *      refusal advice (no invented noise, no wasted fallback call),
 *   4. a plain 200 keeps working exactly as before.
 */
const path = require("path");

const SOCIAL_PATH = require.resolve(path.resolve(__dirname, "../../tools/social-readers.js"));
const U2MD_PATH = require.resolve(path.resolve(__dirname, "../../tools/urltomarkdown-reader.js"));

function patchModule(modPath, mods) {
  const mod = require(modPath);
  const orig = {};
  for (const [k, v] of Object.entries(mods)) {
    orig[k] = mod[k];
    mod[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(orig)) mod[k] = v;
  };
}

function loadWebFetch() {
  const { applyWebMixin } = require("../../tool-handlers/web-tools.js");
  class FakeExecutor {}
  applyWebMixin(FakeExecutor);
  return Object.create(FakeExecutor.prototype);
}

const REFUSAL_ADVICE_FRAGMENTS = ["NOTHING WAS READ", "do not spend another turn", "browser lane"];

describe("P3-164 web_fetch refusal handling", () => {
  let restoreSocial;
  let restoreJina;
  let originalFetch;
  let readerCalls;

  function stubFetch(resp) {
    global.fetch = async () => ({
      ok: resp.ok,
      status: resp.status,
      statusText: resp.statusText,
      headers: { get: () => resp.contentType || "text/html" },
      text: async () => resp.body || "",
      json: async () => JSON.parse(resp.body || "{}"),
    });
  }

  function stubReader(result) {
    readerCalls = [];
    restoreJina = patchModule(U2MD_PATH, {
      fetch: async (url, opts) => {
        readerCalls.push({ url, opts });
        return result;
      },
    });
  }

  beforeEach(() => {
    originalFetch = global.fetch;
    restoreSocial = patchModule(SOCIAL_PATH, { readSocial: async () => null });
  });

  afterEach(() => {
    if (restoreJina) restoreJina();
    restoreSocial();
    global.fetch = originalFetch;
  });

  test("403 falls through to the reader and the success names the reader", async () => {
    stubFetch({ ok: false, status: 403, statusText: "Forbidden" });
    stubReader({
      success: true,
      content: "# Categories of work\n\nBuilding licences are issued by NSW Fair Trading under the Home Building Act.",
    });

    const res = await loadWebFetch()._webFetch("https://www.nsw.gov.au/licences/categories");

    expect(readerCalls).toHaveLength(1);
    expect(readerCalls[0].url).toBe("https://www.nsw.gov.au/licences/categories");
    expect(res.success).toBe(true);
    expect(res.message).toMatch(/urltomarkdown reader/);
    expect(res.message).toMatch(/refused with HTTP 403/);
    expect(res.message).toMatch(/Building licences/);
  });

  test("403 + dead reader explains the refusal instead of dead-ending", async () => {
    stubFetch({ ok: false, status: 403, statusText: "Forbidden" });
    stubReader({ success: false, error: "Jina HTTP 403" });

    const res = await loadWebFetch()._webFetch("https://www.vba.vic.gov.au/contact");

    expect(readerCalls).toHaveLength(1); // the reader really was tried
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/^HTTP 403: Forbidden/);
    for (const frag of REFUSAL_ADVICE_FRAGMENTS) {
      expect(res.error).toContain(frag);
    }
  });

  test("429 and 5xx are refusals too and get the same fallback", async () => {
    for (const status of [429, 503]) {
      stubFetch({ ok: false, status, statusText: "nope" });
      stubReader({ success: true, content: "x".repeat(120) });

      const res = await loadWebFetch()._webFetch("https://example.com/page");

      expect(readerCalls).toHaveLength(1);
      expect(res.success).toBe(true);
      expect(res.message).toContain(`HTTP ${status}`);
      restoreJina();
      restoreJina = null;
    }
  });

  test("a real 404 miss is left alone: no reader call, no refusal advice", async () => {
    stubFetch({ ok: false, status: 404, statusText: "Not Found" });
    stubReader({ success: true, content: "should never be used" });

    const res = await loadWebFetch()._webFetch("https://example.com/missing");

    expect(readerCalls).toHaveLength(0);
    expect(res.success).toBe(false);
    expect(res.error).toBe("HTTP 404: Not Found");
  });

  test("200 still returns content and never touches the reader", async () => {
    stubFetch({
      ok: true,
      status: 200,
      statusText: "OK",
      content: "text/html",
      body: "<html><body><p>hello world " + "lorem ipsum dolor sit amet ".repeat(40) + "</p></body></html>",
    });
    stubReader({ success: true, content: "should never be used" });

    const res = await loadWebFetch()._webFetch("https://example.com/ok");

    expect(readerCalls).toHaveLength(0);
    expect(res.success).toBe(true);
    expect(res.message).toContain("hello world");
  });
});
