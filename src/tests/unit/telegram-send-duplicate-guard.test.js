/**
 * [P2-15 2026-10-25] Telegram duplicate-send prevention
 *
 * Boss reported duplicate/triplicate document reports + charts on Telegram.
 * Root cause chain:
 *   1. _sendPhotoBuffer/_sendDocumentBuffer had 15s timeouts — a big upload
 *      that DELIVERS but takes >15s aborts client-side.
 *   2. _fetchRetry treated "aborted"/"ETIMEDOUT" as transient → blind-retried
 *      the POST up to 4× (no idempotency key!) → up to 4 delivered copies.
 *   3. photo→document / video→document fallbacks fired on the false "failure"
 *      → yet another copy.
 *
 * Fix: sends only retry PROVEN non-delivery (DNS/refused). Ambiguous timeouts
 * are tagged _tgAmbiguous, thrown immediately, and callers skip duplicate-risk
 * fallbacks (notify instead). Downloads keep the full transient retry list.
 */
const fs = require("fs");
const path = require("path");
const safety = require("../../chatroom/telegram-send-safety");
const { TelegramHandler } = require("../../chatroom/telegram");

function abortError() {
  const e = new Error("The operation was aborted due to timeout");
  e.name = "TimeoutError";
  return e;
}

describe("telegram-send-safety — classification", () => {
  it("DNS/refused failures are SAFE to retry in send mode", () => {
    expect(safety.isSafeSendRetry("getaddrinfo ENOTFOUND api.telegram.org")).toBe(true);
    expect(safety.isSafeSendRetry("EAI_AGAIN")).toBe(true);
    expect(safety.isSafeSendRetry("connect ECONNREFUSED 149.154.167.220:443")).toBe(true);
  });

  it("ambiguous delivery failures are NEVER safe to retry in send mode", () => {
    expect(safety.isSafeSendRetry("The operation was aborted due to timeout")).toBe(false);
    expect(safety.isSafeSendRetry("fetch failed")).toBe(false);
    expect(safety.isSafeSendRetry("read ECONNRESET")).toBe(false);
    expect(safety.isSafeSendRetry("socket hang up")).toBe(false);
  });

  it("markAmbiguous tags the error object", () => {
    const e = new Error("timeout");
    safety.markAmbiguous(e);
    expect(e._tgAmbiguous).toBe(true);
  });
});

describe("_fetchRetry — sendMode semantics", () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  function handler() {
    const h = Object.create(TelegramHandler.prototype);
    h.botToken = "TEST:TOKEN";
    h.chatId = "12345";
    return h;
  }

  it("send mode: ambiguous abort gets NO retry and is tagged", async () => {
    let calls = 0;
    global.fetch = async () => {
      calls++;
      throw abortError();
    };
    const h = handler();
    await expect(h._fetchRetry("https://x.test/a", {}, "send", 4, true)).rejects.toMatchObject({ _tgAmbiguous: true });
    expect(calls).toBe(1); // the duplicate-source bug: this used to retry x4
  });

  it("send mode: DNS failure still retries (proven non-delivery)", async () => {
    let calls = 0;
    global.fetch = async () => {
      calls++;
      if (calls < 2) {
        const e = new Error("fetch failed");
        e.cause = { code: "ENOTFOUND" };
        throw e;
      }
      return { ok: true, json: async () => ({ ok: true }) };
    };
    const h = handler();
    await h._fetchRetry("https://x.test/a", {}, "send", 4, true);
    expect(calls).toBe(2);
  });

  it("download mode: transient abort still retries (GET is idempotent)", async () => {
    let calls = 0;
    global.fetch = async () => {
      calls++;
      if (calls < 2) {
        const e = new Error("The operation was aborted due to timeout");
        throw e;
      }
      return { ok: true, json: async () => ({ ok: true }) };
    };
    const h = handler();
    await h._fetchRetry("https://x.test/file", {}, "download", 4, false);
    expect(calls).toBe(2);
  });
});

describe("_sendPhotoBuffer / _sendDocumentBuffer — ambiguous rethrow", () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  function handler() {
    const h = Object.create(TelegramHandler.prototype);
    h.botToken = "TEST:TOKEN";
    h.chatId = "12345";
    return h;
  }

  it("photo buffer: ambiguous timeout THROWS (was: return false -> doc fallback duplicate)", async () => {
    global.fetch = async () => {
      throw abortError();
    };
    const h = handler();
    await expect(h._sendPhotoBuffer(Buffer.from("x"), "image/jpeg", "chart.png", "cap")).rejects.toMatchObject({
      _tgAmbiguous: true,
    });
  });

  it("document buffer: ambiguous timeout THROWS instead of false", async () => {
    global.fetch = async () => {
      throw abortError();
    };
    const h = handler();
    await expect(h._sendDocumentBuffer(Buffer.from("x"), "application/pdf", "report.pdf")).rejects.toMatchObject({
      _tgAmbiguous: true,
    });
  });
});

describe("P2-15 — wiring source guards", () => {
  const headSrc = fs.readFileSync(path.join(__dirname, "../../chatroom/telegram.js"), "utf8");
  // [AME C632] P2-15 send-safety family (5 methods) moved byte-verbatim to
  // telegram-send-safety-family.js — read-set is the concatenation.
  const partSrc =
    fs.readFileSync(path.join(__dirname, "../../chatroom/telegram-media-methods.js"), "utf8") +
    fs.readFileSync(path.join(__dirname, "../../chatroom/telegram-send-safety-family.js"), "utf8") +
    // [AME b2 #498] send/API family moved byte-verbatim to
    // telegram-send-parts.js (zone f78fedf8538cdac0) — read-set is the concatenation.
    fs.readFileSync(path.join(__dirname, "../../chatroom/telegram-send-parts.js"), "utf8");
  const wiringSrc = fs.readFileSync(path.join(__dirname, "../../chatroom/relay-yar-delivery-wiring.js"), "utf8");

  it("media upload timeouts are generous (60s photo, 120s document)", () => {
    // [P1-8 2026-10-26] formatter wraps the args one-per-line; assert with \s*
    expect(partSrc).toMatch(/"sendPhotoBuffer",\s*4,\s*true/);
    expect(partSrc).toMatch(/_sendPhotoBuffer[\s\S]{0,900}AbortSignal\.timeout\(60000\)/);
    expect(partSrc).toMatch(/_sendDocumentBuffer[\s\S]{0,900}AbortSignal\.timeout\(120000\)/);
    // the duplicate-era pattern (multipart UPLOAD with 15s budget) must be gone;
    // 15s on plain GET downloads is legitimate and stays.
    expect(partSrc).not.toMatch(/body: form,\s*signal: AbortSignal\.timeout\(15000\)/);
  });

  it("all outbound POSTs run in send mode", () => {
    // [row 4.0 2026-11-19] sendMessage/sendMessage-plain/tgApi were three verbatim copies of one
    // send-mode POST; they now route through a single owner. The pin follows the mechanism
    // (r62-G1 precedent): the owner must carry send mode, and a single raw _fetchRetry site means
    // no call site can opt out of it.
    const sendPartsSrc = fs.readFileSync(path.join(__dirname, "../../chatroom/telegram-send-parts.js"), "utf8");
    expect(sendPartsSrc).toMatch(/async _postJSON\(url, body, label\)[\s\S]{0,400}\blabel,\s*\n\s*4,\s*\n\s*true,/);
    expect((sendPartsSrc.match(/await this\._fetchRetry\(/g) || []).length).toBe(1);
    expect((sendPartsSrc.match(/this\._postJSON\(/g) || []).length).toBe(3);
    expect(partSrc).toMatch(/"sendPhoto",\s*4,\s*true/);
    expect(partSrc).toMatch(/"sendVideoBuffer",\s*4,\s*true/);
  });

  it("photo→document fallback is skipped on ambiguous (no duplicate)", () => {
    expect(wiringSrc).toContain('return "ambiguous"');
    expect(wiringSrc).toContain('if (_phOk === "ambiguous")');
  });

  it("video blind retry / doc fallback is skipped on ambiguous", () => {
    expect(wiringSrc).toContain("_ve._tgAmbiguous");
  });

  it("both files stay under the r37 G5 red line", () => {
    // [re-anchor 2026-12-16, PR site-consent-one-tap] telegram.js touched: the
    // "always"/"once" tap outcomes are now handled in _handleConsentCallback.
    // Measured 39785 bytes (< 40960, 1175 headroom) — red line still holds.
    // [2026-12-24 re-anchor, Grace] draft card Edit/Next wiring (+145 B) -> 39785 B.
    // [2026-12-23 re-anchor, Grace] enquiry-watch + secure-input/reply-card wiring -> 39640 B; red line still holds.
    // re-anchor 2026-12-20: telegram.js slash whitelist gained regenerate|retry|tokenstats (+52 B).
    expect(fs.statSync(path.join(__dirname, "../../chatroom/telegram.js")).size).toBeLessThan(40960);
    expect(fs.statSync(path.join(__dirname, "../../chatroom/telegram-media-methods.js")).size).toBeLessThan(40960);
  });
});
