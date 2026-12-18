// W1109 — account-tz-activation.js: every swallowed degradation is now answerable.
//
// Before: 6 census findings (4 EMPTY + 2 SILENT) on the renderer's timezone
// selector, activation gate and usage tracker. Two of those sat on the worst
// possible paths: a locked-down localStorage killed the timezone selector
// outright (setItem was called OUTSIDE any try/catch), and a failed
// startSession left the whole window untracked with zero trace in the log.
//
// After: one bounded, deduped, redacted trail line per (site, code) — cap 6 per
// page lifetime — and NO behaviour change to any return value.
//
// The trail reporter is also proven to be un-breakable: if console.warn itself
// throws, every caller still returns exactly what it returned before.
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../renderer/js/account-tz-activation.js");
const src = fs.readFileSync(SRC, "utf8");

// ── Harness: run the real renderer file in a stubbed browser scope ──────
function load(opts = {}) {
  const warns = [];
  const els = opts.els || {};
  const created = [];
  const document = {
    getElementById: (id) => (Object.prototype.hasOwnProperty.call(els, id) ? els[id] : null),
    querySelector: (sel) => (opts.app && sel === ".app" ? opts.app : null),
    createElement: () => {
      const el = { style: {}, textContent: "", onclick: null, appendChild() {} };
      created.push(el);
      return el;
    },
  };
  const localStorage = opts.localStorage || {
    _m: Object.create(null),
    getItem(k) {
      return k in this._m ? this._m[k] : null;
    },
    setItem(k, v) {
      this._m[k] = String(v);
    },
    removeItem(k) {
      delete this._m[k];
    },
  };
  const consoleStub = {
    warn: (...a) => {
      if (opts.warnThrows) throw new Error("warn exploded");
      warns.push(a.join(" "));
    },
    log() {},
    error() {},
  };
  const win = { addEventListener() {}, YOY: opts.YOY, location: { reload() {} } };
  const IntlStub = opts.Intl;
  const factory = new Function(
    "window",
    "document",
    "localStorage",
    "console",
    "Intl",
    src +
      "\n;return { accPopulateTimezones, accTickTimezoneClock, accTimezoneChanged," +
      " showActivationScreen, _startUsageTracking, _endUsageTracking, _trackTabView," +
      " _accTrail, _ACC_TRAIL_CAP, _accTrailSeen, emitted: () => _accTrailEmitted };",
  );
  const api = factory(win, document, localStorage, consoleStub, IntlStub);
  return { api, warns, created, localStorage, win };
}

const okIntl = {
  supportedValuesOf: () => ["Australia/Sydney", "Asia/Tokyo"],
  DateTimeFormat: function () {
    return {
      formatToParts: () => [{ type: "timeZoneName", value: "GMT+11" }],
      format: () => "09:41",
      resolvedOptions: () => ({ timeZone: "Australia/Sydney" }),
    };
  },
};

function selEl(value = "Asia/Tokyo") {
  return { value, innerHTML: "" };
}

describe("W1109 — account-tz-activation source guards (real file)", () => {
  it("has zero empty catch bodies anywhere in the file", () => {
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
    expect(src).not.toMatch(/catch\s*\{\s*\}/);
  });

  it("every catch names the error instead of swallowing it anonymously", () => {
    const anonymous = src.match(/catch\s*\(_\s*\)/g) || [];
    // only the trail reporter's own last-resort guards may stay anonymous
    expect(anonymous.length).toBeLessThanOrEqual(2);
    const named = src.match(/catch\s*\(err\s*\)/g) || [];
    expect(named.length).toBeGreaterThanOrEqual(9);
  });

  it("declares the bounded dedupe trail (cap 6, own-property map, code reader)", () => {
    expect(src).toMatch(/const _ACC_TRAIL_CAP = 6;/);
    expect(src).toMatch(/const _accTrailSeen = Object\.create\(null\);/);
    expect(src).toMatch(/let _accTrailEmitted = 0;/);
    expect(src).toMatch(/function _accTrailCode\(err\)/);
    expect(src).toMatch(/function _accTrail\(site, err\)/);
  });

  it("the code reader NEVER reads err.message (it can carry user paths/payloads)", () => {
    const fn = src.slice(src.indexOf("function _accTrailCode"));
    const body = fn.slice(0, fn.indexOf("\n}\n") + 3);
    expect(body).not.toMatch(/\.message/);
    expect(body).toMatch(/err\.code \|\| err\.name/);
    expect(body).toMatch(/slice\(0, 40\)/);
  });

  it("marks a site as seen even when the cap blocks the line (no retry storm)", () => {
    expect(src).toMatch(/_accTrailSeen\[key\] = true; \/\/ seen even when the cap blocks the line/);
  });

  it("localStorage is never touched unguarded in this family", () => {
    // every read/write must go through the safe wrappers
    const direct = src.match(/(?<!function )localStorage\.(getItem|setItem|removeItem)/g) || [];
    expect(direct.length).toBe(2); // exactly the two wrappers themselves
    expect(src).toMatch(/function _accSafeGet\(key\)/);
    expect(src).toMatch(/function _accSafeSet\(key, value\)/);
  });
});

describe("W1109 — each degraded site emits its own accurate line", () => {
  it("tz-label: unformattable zone still returns the raw id, and says why", () => {
    const intl = {
      supportedValuesOf: () => ["Asia/Tokyo"],
      DateTimeFormat: function (loc, opts) {
        if (opts && opts.timeZone) {
          const e = new Error("invalid time zone");
          e.name = "RangeError";
          throw e;
        }
        return { resolvedOptions: () => ({ timeZone: "Asia/Tokyo" }) };
      },
    };
    const { api, warns } = load({ Intl: intl, els: { "acc-timezone-select": selEl("Asia/Tokyo") } });
    api.accPopulateTimezones();
    expect(warns.filter((w) => w.includes("tz-label")).length).toBe(1);
    expect(warns.join("\n")).toMatch(/\[acc-degraded\] tz-label failed \(RangeError\)/);
  });

  it("tz-zones: curated fallback list is announced, never silent", () => {
    const intl = {
      supportedValuesOf: () => {
        throw new TypeError("no supportedValuesOf");
      },
      DateTimeFormat: okIntl.DateTimeFormat,
    };
    const { api, warns } = load({ Intl: intl, els: { "acc-timezone-select": selEl() } });
    api.accPopulateTimezones();
    expect(warns.join("\n")).toMatch(/\[acc-degraded\] tz-zones failed \(TypeError\)/);
  });

  it("tz-resolve: a broken system-zone probe falls back to UTC and is deduped to one line", () => {
    const intl = {
      supportedValuesOf: () => ["Australia/Sydney"],
      DateTimeFormat: function (loc, opts) {
        if (!opts)
          return {
            resolvedOptions: () => {
              throw new Error("nope");
            },
          };
        return {
          formatToParts: () => [{ type: "timeZoneName", value: "GMT+11" }],
          format: () => "09:41",
          resolvedOptions: () => ({ timeZone: "UTC" }),
        };
      },
    };
    const { api, warns } = load({ Intl: intl, els: { "acc-timezone-select": selEl() } });
    api.accPopulateTimezones();
    // two call sites share the site name — one line, not two
    expect(warns.filter((w) => w.includes("tz-resolve")).length).toBe(1);
  });

  it("tz-clock: clock shows --:-- and the failure is recorded", () => {
    const intl = {
      supportedValuesOf: okIntl.supportedValuesOf,
      DateTimeFormat: function () {
        return {
          format: () => {
            throw new RangeError("bad zone");
          },
          resolvedOptions: () => ({ timeZone: "UTC" }),
        };
      },
    };
    const clock = { textContent: "" };
    const { api, warns } = load({
      Intl: intl,
      els: { "acc-timezone-select": selEl("Asia/Tokyo"), "acc-timezone-clock": clock },
    });
    api.accTickTimezoneClock();
    expect(clock.textContent).toBe("--:--");
    expect(warns.join("\n")).toMatch(/tz-clock failed \(RangeError\)/);
  });

  it("tz-profile-parse: a corrupt YOY-profile is rebuilt, not fatal", () => {
    const ls = {
      _m: { "YOY-profile": "{ this is not json" },
      getItem(k) {
        return k in this._m ? this._m[k] : null;
      },
      setItem(k, v) {
        this._m[k] = String(v);
      },
    };
    const { api, warns, localStorage } = load({
      Intl: okIntl,
      localStorage: ls,
      els: { "acc-timezone-select": selEl("Asia/Tokyo"), "acc-timezone-hint": { textContent: "" } },
    });
    api.accTimezoneChanged();
    expect(warns.join("\n")).toMatch(/tz-profile-parse failed \(SyntaxError\)/);
    expect(JSON.parse(localStorage._m["YOY-profile"]).timezone).toBe("Asia/Tokyo");
  });

  it("tz-profile-write is defence-in-depth (source-guarded: unreachable via JSON.parse output)", () => {
    expect(src).toMatch(/_accTrail\("tz-profile-write", err\)/);
  });

  it("activation-contact: Contact Support records why the mailto never opened", () => {
    const els = {
      "activation-gate-screen": { style: {} },
      "ag-icon": { textContent: "" },
      "ag-title": { textContent: "" },
      "ag-message": { textContent: "" },
      "ag-actions": { innerHTML: "", appendChild() {} },
    };
    // no window.YOY ⇒ openExternal access throws
    const { api, warns, created } = load({ Intl: okIntl, els });
    api.showActivationScreen({ title: "t", message: "m", showContact: true });
    const btn = created.find((c) => c.textContent === "Contact Support");
    expect(btn).toBeTruthy();
    btn.onclick();
    expect(warns.join("\n")).toMatch(/activation-contact failed \(TypeError\)/);
  });

  it("usage-start: a failed startSession is no longer invisible", async () => {
    const { api, warns } = load({
      Intl: okIntl,
      YOY: {
        account: {
          startSession: async () => {
            throw new Error("ipc down");
          },
        },
      },
    });
    await api._startUsageTracking();
    expect(warns.join("\n")).toMatch(/usage-start failed \(Error\)/);
    expect(api._ACC_TRAIL_CAP).toBe(6);
  });

  it("usage-end: a failed endSession records that session totals were lost", async () => {
    const { api, warns, win } = load({
      Intl: okIntl,
      YOY: {
        account: {
          endSession: async () => {
            throw new Error("ipc down");
          },
        },
      },
    });
    win._usageSessionId = "sess-1";
    await api._endUsageTracking();
    expect(warns.join("\n")).toMatch(/usage-end failed \(Error\)/);
  });

  it("usage-tab-event: a rejected logEvent is recorded, not dropped", async () => {
    const { api, warns, win } = load({
      Intl: okIntl,
      YOY: { account: { logEvent: () => Promise.reject(new Error("ipc down")) } },
    });
    win._usageSessionId = "sess-1";
    api._trackTabView("settings");
    await new Promise((r) => setTimeout(r, 0));
    expect(warns.join("\n")).toMatch(/usage-tab-event failed \(Error\)/);
  });
});

describe("W1109 — bounds, redaction, silence-when-healthy, self-protection", () => {
  it("dedupes: 3 failures at the same site ⇒ exactly 1 line", () => {
    const { api, warns } = load({ Intl: okIntl });
    const err = Object.assign(new Error("x"), { code: "EPERM" });
    api._accTrail("probe", err);
    api._accTrail("probe", err);
    api._accTrail("probe", err);
    expect(warns.length).toBe(1);
    expect(warns[0]).toBe("[acc-degraded] probe failed (EPERM)");
  });

  it("caps: 12 distinct codes ⇒ exactly 6 lines, and the rest stay marked seen", () => {
    const { api, warns } = load({ Intl: okIntl });
    for (let i = 1; i <= 12; i++) {
      api._accTrail("probe", Object.assign(new Error("x"), { code: "E" + i }));
    }
    expect(warns.length).toBe(6);
    expect(api.emitted()).toBe(6);
    const seen = Object.keys(api._accTrailSeen).length;
    expect(seen).toBe(12); // still marked seen — a blocked key never retries
  });

  it("redacts: err.message with a user path / secret NEVER reaches the log", () => {
    const { api, warns } = load({ Intl: okIntl });
    const err = new Error("failed at /Users/boss/secret SECRET-USER-PATH-123");
    err.code = "EACCES";
    api._accTrail("probe", err);
    const out = warns.join("\n");
    expect(out).toMatch(/EACCES/);
    expect(out).not.toMatch(/SECRET-USER-PATH-123/);
    expect(out).not.toMatch(/\/Users\/boss/);
  });

  it("healthy path emits ZERO noise and produces the correct values", () => {
    const ls = {
      _m: {},
      getItem(k) {
        return k in this._m ? this._m[k] : null;
      },
      setItem(k, v) {
        this._m[k] = String(v);
      },
    };
    const clock = { textContent: "" };
    const hint = { textContent: "" };
    const sel = selEl("Asia/Tokyo");
    const { api, warns, localStorage } = load({
      Intl: okIntl,
      localStorage: ls,
      els: {
        "acc-timezone-select": sel,
        "acc-timezone-clock": clock,
        "acc-timezone-hint": hint,
      },
    });
    api.accPopulateTimezones();
    api.accTickTimezoneClock();
    api.accTimezoneChanged();
    expect(warns).toEqual([]);
    expect(sel.innerHTML).toMatch(/Asia\/Tokyo/);
    expect(clock.textContent).toBe("09:41");
    expect(localStorage._m["YOY-timezone"]).toBe("Asia/Tokyo");
    expect(hint.textContent).toMatch(/Saved|Matches/);
  });

  it("merges: an existing profile keeps its other keys", () => {
    const ls = {
      _m: { "YOY-profile": JSON.stringify({ name: "Boss", timezone: "Asia/Tokyo" }) },
      getItem(k) {
        return k in this._m ? this._m[k] : null;
      },
      setItem(k, v) {
        this._m[k] = String(v);
      },
    };
    const { api, localStorage } = load({
      Intl: okIntl,
      localStorage: ls,
      els: { "acc-timezone-select": selEl("Europe/London"), "acc-timezone-hint": { textContent: "" } },
    });
    api.accTimezoneChanged();
    const p = JSON.parse(localStorage._m["YOY-profile"]);
    expect(p.name).toBe("Boss");
    expect(p.timezone).toBe("Europe/London");
  });

  it("lockdown: a localStorage that throws on every call cannot kill the timezone UI", () => {
    const hostile = {
      getItem() {
        throw Object.assign(new Error("denied"), { name: "SecurityError" });
      },
      setItem() {
        throw Object.assign(new Error("denied"), { name: "SecurityError" });
      },
    };
    const hint = { textContent: "" };
    const sel = selEl("Asia/Tokyo");
    const { api, warns } = load({
      Intl: okIntl,
      localStorage: hostile,
      els: { "acc-timezone-select": sel, "acc-timezone-hint": hint },
    });
    expect(() => api.accPopulateTimezones()).not.toThrow();
    expect(() => api.accTimezoneChanged()).not.toThrow();
    expect(sel.innerHTML).toMatch(/Asia\/Tokyo/);
    expect(hint.textContent).toMatch(/Saved|Matches/); // the function still finished
    expect(warns.join("\n")).toMatch(/storage-read failed \(SecurityError\)/);
    expect(warns.join("\n")).toMatch(/storage-write failed \(SecurityError\)/);
  });

  it("self-protection: even with console.warn throwing, callers return correct results", async () => {
    const ls = {
      _m: {},
      getItem() {
        return null;
      },
      setItem() {
        throw new Error("boom");
      },
    };
    const clock = { textContent: "" };
    const intl = {
      supportedValuesOf: () => ["Asia/Tokyo"],
      DateTimeFormat: function () {
        return {
          format: () => {
            throw new RangeError("bad");
          },
          resolvedOptions: () => ({ timeZone: "UTC" }),
        };
      },
    };
    const { api } = load({
      Intl: intl,
      localStorage: ls,
      warnThrows: true,
      els: { "acc-timezone-select": selEl(), "acc-timezone-clock": clock },
    });
    expect(() => api.accTickTimezoneClock()).not.toThrow();
    expect(clock.textContent).toBe("--:--");
    expect(() => api.accTimezoneChanged()).not.toThrow();
    await expect(api._startUsageTracking()).resolves.toBeUndefined();
  });
});
