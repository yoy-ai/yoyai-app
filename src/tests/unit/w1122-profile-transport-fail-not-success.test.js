/**
 * w1122 — Edit Profile: an IPC transport failure must NOT render success.
 *
 * DEFECT (A1 account:edit-profile-false-success-swallow, 2026-11-22, FAIL ledger rows)
 * ---------------------------------------------------------------------------------
 * accSaveProfile() did `.catch((e) => ({ _localOnly: true }))`, discarding the
 * rejection reason. The very next gate `if (result?.error) throw` could then
 * never fire, so a failed `account:updateProfile` call fell straight through to
 * `sucEl.style.display = "block"` — the user was told "個人檔案已儲存 ✓" while
 * nothing durable was written (only the localStorage copy existed).
 *
 * FIX: preserve the reason (`error: e.message`) so the existing gate rejects it
 * and the existing catch renders "Could not save — <reason>".
 *
 * This test EXECUTES the real accSaveProfile() source text (no hand-copied
 * logic), with only the four ambient globals faked: document, localStorage,
 * window.electronAPI, and the two UI helpers it calls at the end.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const SRC_PATH = path.join(ROOT, "src/renderer/js/account-profile.js");
const SRC = fs.readFileSync(SRC_PATH, "utf8");

function extractAccSaveProfile() {
  const start = SRC.indexOf("async function accSaveProfile() {");
  const end = SRC.indexOf("function accEpOnCountryChange(", start);
  if (start < 0 || end < 0) throw new Error("accSaveProfile not found in account-profile.js");
  return SRC.slice(start, end);
}

/** minimal fake DOM: every id resolves to a stub element, values controlled per-test */
function makeDom(values, stubs) {
  return {
    getElementById(id) {
      if (!stubs[id]) {
        stubs[id] = { value: values[id] ?? "", textContent: "", style: { display: "" }, disabled: false };
      }
      return stubs[id];
    },
  };
}

function build(values) {
  const stubs = {};
  const document = makeDom(values, stubs);
  const localStorage = {
    store: {},
    getItem(k) {
      return this.store[k] ?? null;
    },
    setItem(k, v) {
      this.store[k] = String(v);
    },
  };
  const calls = { clearDirty: 0, closeEdit: 0 };
  const factory = new Function(
    "window",
    "document",
    "localStorage",
    "console",
    "setTimeout",
    "accEpClearDirty",
    "accCloseEditProfile",
    `${extractAccSaveProfile()}\nreturn accSaveProfile;`,
  );
  const run = (electronAPI) =>
    factory(
      { electronAPI },
      document,
      localStorage,
      { warn() {}, error() {}, log() {} },
      (fn) => fn(),
      () => {
        calls.clearDirty++;
      },
      () => {
        calls.closeEdit++;
      },
    )();
  return { run, stubs, localStorage, calls };
}

const FILLED = {
  "acc-ep-fname": "Andy",
  "acc-ep-lname": "Tse",
  "acc-ep-displayname": "Andy Tse",
  "acc-ep-phone-prefix": "+61",
  "acc-ep-phone": "412345678",
  "acc-ep-city": "Sydney",
  "acc-ep-country": "AU",
  "acc-ep-state": "NSW",
};

describe("w1122 accSaveProfile — transport failure is not success", () => {
  it("IPC rejection renders the ERROR line and never the success tick", async () => {
    const { run, stubs, calls } = build(FILLED);
    await run({ invoke: () => Promise.reject(new Error("SIMULATED_IPC_TRANSPORT_FAILURE")) });

    expect(stubs["acc-ep-success"].style.display).not.toBe("block");
    expect(stubs["acc-ep-error"].style.display).toBe("block");
    expect(stubs["acc-ep-error"].textContent).toContain("Could not save");
    expect(stubs["acc-ep-error"].textContent).toContain("SIMULATED_IPC_TRANSPORT_FAILURE");
    // dirty state + panel must survive a failure (no fake "saved" cleanup)
    expect(calls.clearDirty).toBe(0);
    expect(calls.closeEdit).toBe(0);
  });

  it("handler-level error ({error}) also renders the error line, not success", async () => {
    const { run, stubs } = build(FILLED);
    await run({ invoke: () => Promise.resolve({ error: "Not logged in" }) });

    expect(stubs["acc-ep-success"].style.display).not.toBe("block");
    expect(stubs["acc-ep-error"].style.display).toBe("block");
    expect(stubs["acc-ep-error"].textContent).toContain("Not logged in");
  });

  it("happy path (durable write OK) still shows the success tick", async () => {
    const { run, stubs, calls } = build(FILLED);
    await run({ invoke: () => Promise.resolve({ ok: true }) });

    expect(stubs["acc-ep-success"].style.display).toBe("block");
    expect(stubs["acc-ep-error"].style.display).not.toBe("block");
    expect(calls.clearDirty).toBe(1);
    expect(calls.closeEdit).toBe(1);
  });

  it("true local-only mode (no electronAPI at all) keeps the old benign path", async () => {
    const { run, stubs } = build(FILLED);
    await run(undefined);

    expect(stubs["acc-ep-error"].style.display).not.toBe("block");
    expect(stubs["acc-ep-success"].style.display).toBe("block");
  });
});
