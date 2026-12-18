import { describe, it, expect, vi } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { AccountManager } = require("../../account/account-manager.js");

describe("A1 account:display-name-length-bound", () => {
  it("clamps durable profile writes to 100 Unicode code points", async () => {
    const updates = [];
    const manager = Object.create(AccountManager.prototype);
    manager.client = {
      user: { id: "u-a1-display-name" },
      update: vi.fn(async (_table, row) => {
        updates.push(row);
        return { data: row };
      }),
    };
    manager.profile = {};

    const value = "😀".repeat(100) + "TAIL";
    await manager.updateProfile({ display_name: value, city: "Sydney" });

    expect(updates).toHaveLength(1);
    expect(updates[0].display_name).toBe("😀".repeat(100));
    expect(Array.from(updates[0].display_name)).toHaveLength(100);
    expect(updates[0].city).toBe("Sydney");
    expect(manager.profile.display_name).toBe("😀".repeat(100));
    expect(updates[0].display_name.endsWith("\uFFFD")).toBe(false);
  });
});
