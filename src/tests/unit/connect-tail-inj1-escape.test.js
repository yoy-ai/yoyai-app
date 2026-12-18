// w-inj1: email-account rows must not execute HTML injected via label/email.
// connect-tail.js _renderEmailAccounts builds innerHTML from
// window.YOY.emailAccountsList() rows. a.label is user-editable, a.email is
// provider data. Neither may reach innerHTML unescaped.
// Safe contexts: ternary conditions (a.email ?), comparisons (a.id !== "primary").
// Dangerous context: bare string concatenation into innerHTML (+ a.email +).
const path = require("path");
const fs = require("fs");

describe("w-inj1 connect-tail email accounts rendering", () => {
  test("every user-controlled account field reaches innerHTML escaped", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "renderer", "js", "connect-tail.js"), "utf8");
    const mapStart = src.indexOf("listEl.innerHTML = r.accounts.map");
    expect(mapStart).toBeGreaterThan(-1);
    const template = src.slice(mapStart, mapStart + 1600);
    for (const field of ["a.label", "a.email", "a.id", "a.provider"]) {
      const fieldEsc = field.replace(".", "\\.");
      // 1. an escape helper must wrap this field at least once
      const escapedRe = new RegExp("_\\w*[Ee]sc\\w*\\s*\\(\\s*" + fieldEsc + "\\s*\\)");
      expect((template.match(new RegExp(escapedRe, "g")) || []).length).toBeGreaterThan(0);
      // 2. after stripping escaped calls + safe contexts (ternary/comparison),
      //    no bare occurrence may remain
      const stripped = template
        .replace(new RegExp(escapedRe, "g"), "«ESC»")
        .replace(new RegExp("\\(\\s*" + fieldEsc + "\\s*\\?"), "(«T")
        .replace(new RegExp(fieldEsc + "\\s*(===|!==|&&|\\|\\|)"), "«C");
      expect(stripped.includes(field)).toBe(false);
    }
  });
});
