const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "./test",
  testMatch: "**/*.spec.js",
  timeout: 90000,          // 90s per test (AI calls take 20-40s)
  globalTimeout: 1200000,  // 20min total suite
  workers: 1,              // Serial — one Electron instance shared per file
  retries: 0,
  reporter: [["list"], ["json", { outputFile: "test/e2e-report.json" }]],
  use: { trace: "off" },

  projects: [
    {
      name: "chat-ui",
      testMatch: "**/e2e-chat.spec.js",
      timeout: 90000,
    },
    {
      name: "ipc-wiring",
      testMatch: "**/e2e-electron.spec.js",
      timeout: 90000,
    },
    {
      name: "chat-link",
      testMatch: "**/e2e-chat-link.spec.js",
      timeout: 60000,
    },
  ],
});
