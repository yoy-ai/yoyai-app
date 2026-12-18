/**
 * connect-scope-parity — the OAuth scope set must actually grant what the
 * connectors advertise (2026-11-11)
 *
 * Why this exists: "sign in with Microsoft" felt complete but the scope list
 * was narrower than the tool list. Two real symptoms were sitting there:
 *
 *   1. microsoft365 advertises send_email, but scopes only carried Mail.Read →
 *      Graph answers 403 the moment a user asks YOY to send an Outlook mail.
 *   2. onedrive ships upload_file / delete_file / create_folder / move / copy,
 *      but scopes carried Files.Read.All (read-only) → every write 403s.
 *
 * A user experiences that as "YOY says it connected but nothing works", which
 * is worse than an honest missing capability. These tests fail loudly if the
 * scope set ever drifts below the advertised tool set again.
 *
 * Google is asserted differently on purpose: YOY ships NON-SENSITIVE scopes by
 * default (drive.file) and only unlocks restricted scopes (drive.readonly,
 * gmail.readonly) behind YOY_GOOGLE_EXTENDED_SCOPES=1 — because restricted
 * scopes trigger Google verification + annual CASA. That gate must hold.
 */

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { PROVIDERS } = require("../../integrations/oauth.js");

const scopesOf = (id) => (PROVIDERS[id]?.scopes || []).map(String);
const has = (id, needle) => scopesOf(id).some((s) => s.includes(needle));

describe("Microsoft Graph scope parity", () => {
  it("microsoft + outlook can both READ and SEND mail", () => {
    for (const id of ["microsoft", "outlook"]) {
      expect(PROVIDERS[id], `${id} provider missing`).toBeTruthy();
      expect(has(id, "Mail.Read"), `${id} cannot read mail`).toBe(true);
      expect(has(id, "Mail.Send"), `${id} advertises send_email but has no Mail.Send scope`).toBe(true);
    }
  });

  it("microsoft + outlook can write the calendar", () => {
    for (const id of ["microsoft", "outlook"]) {
      expect(has(id, "Calendars.ReadWrite")).toBe(true);
    }
  });

  it("onedrive can WRITE files (upload/delete/move/copy are advertised)", () => {
    const s = scopesOf("onedrive");
    expect(s.length).toBeGreaterThan(0);
    const writable = s.some((x) => x.includes("Files.ReadWrite") || x.includes("Files.ReadWrite.All"));
    expect(writable, "onedrive ships write tools but only read scopes").toBe(true);
    // read capability must survive the upgrade
    expect(s.some((x) => x.includes("Files.Read"))).toBe(true);
  });

  it("every Microsoft provider keeps offline_access so tokens can refresh", () => {
    for (const id of ["microsoft", "outlook", "onedrive", "microsoft-todo"]) {
      expect(has(id, "offline_access"), `${id} without offline_access cannot refresh`).toBe(true);
    }
  });
});

describe("Google restricted-scope gate", () => {
  it("default install requests drive.file, not drive.readonly", () => {
    const s = scopesOf("google-drive");
    expect(s.some((x) => x.includes("drive.file"))).toBe(true);
    expect(
      s.some((x) => x.includes("auth/drive.readonly")),
      "restricted drive scope must stay behind YOY_GOOGLE_EXTENDED_SCOPES",
    ).toBe(false);
  });

  it("gmail does not request gmail.readonly by default (IMAP path instead)", () => {
    const s = scopesOf("gmail");
    expect(s.some((x) => x.includes("gmail.readonly"))).toBe(false);
  });

  it("identity scopes are always present so the account email can be shown", () => {
    for (const id of ["gmail", "google-calendar"]) {
      expect(has(id, "userinfo.email"), `${id} needs userinfo.email`).toBe(true);
    }
  });
});

describe("connector ↔ token bridge", () => {
  it("Microsoft connectors adopt the OAuth token instead of demanding a paste", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    for (const f of ["microsoft365.js", "onedrive.js"]) {
      const src = fs.readFileSync(path.join(process.cwd(), "src/integrations/connectors", f), "utf8");
      expect(src, `${f} must read the OAuth store`).toMatch(/getStoredConnection|getValidAccessToken/);
    }
  });
});
