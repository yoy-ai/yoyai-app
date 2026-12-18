/**
 * voice-learning.test.js
 * Unit tests for VoiceLearning module
 *
 * Covers:
 *   init, learnVoice, getProfile, getStylePrompt,
 *   _analyseTone, _analyseFormality, _extractGreetings, _extractSignoffs
 *
 * Run: npm test
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const { describe, it, expect, beforeEach, afterEach } = global;

// ── Helpers ──────────────────────────────────────────────────────────────

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-vl-test-"));
}

/** Mock sent emails for voice learning */
function makeMockSentEmails(count = 10) {
  return Array(count)
    .fill(null)
    .map((_, i) => ({
      id: `sent-${i}`,
      from: "me@yoy.ai",
      to: `contact${i}@example.com`,
      subject: `Re: Project update ${i}`,
      body: `Hi there,\n\nThanks for the update. I'll review the document and get back to you by Friday.\n\nBest regards,\nEric`,
      date: new Date(Date.now() - i * 86400000).toISOString(),
      direction: "sent",
    }));
}

/**
 * Write mock .email.json files into the CANONICAL email-store directory.
 *
 * [Fix 2026-10-18] This helper used to write straight into `dataDir`. But
 * VoiceLearning._fetchSentEmails() reads getPath("emailStore", dataDir), which
 * resolves to `<dataDir>/email-store` (see src/runtime/paths.js). So the store
 * directory never existed, _fetchSentEmails() returned [], learnVoice() always
 * returned {success:false,"Not enough..."}, and the two learnVoice assertions
 * below could never fail — one asserted only that an object existed, the other
 * was wrapped in `if (result.success)` and silently skipped every run.
 * Fixing the fixture is what makes the assertions real: they now exercise the
 * success path instead of a permanent early-return.
 */
function createMockEmailFiles(dataDir, count = 10) {
  const storeDir = path.join(dataDir, "email-store");
  fs.mkdirSync(storeDir, { recursive: true });
  const emails = makeMockSentEmails(count);
  emails.forEach((email, i) => {
    fs.writeFileSync(path.join(storeDir, `email-${i}.email.json`), JSON.stringify(email, null, 2));
  });
  return emails;
}

/** Config with the user's own address, so sent-detection matches on address. */
const MOCK_CONFIG = { integrations: { email: { email: "me@yoy.ai" } } };

// ── Tests ────────────────────────────────────────────────────────────────

describe("VoiceLearning", () => {
  let tmpDir, VoiceLearning;

  beforeEach(() => {
    tmpDir = makeTempDir();
    delete require.cache[require.resolve("../../email/voice-learning")];
    VoiceLearning = require("../../email/voice-learning");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── init ─────────────────────────────────────────────────────────────

  describe("init", () => {
    it("initializes with dataDir and config", () => {
      VoiceLearning.init({ dataDir: tmpDir, config: {} });
      expect(VoiceLearning._initialized).toBe(true);
      expect(VoiceLearning._dataDir).toBe(tmpDir);
    });

    it("loads existing voice profile from disk", () => {
      const profile = {
        tone: { primary: "professional", secondary: "friendly" },
        formality: { level: "semi-formal", score: 6 },
        greetings: { preferred: ["Hi", "Hey"] },
        signoffs: { preferred: ["Best regards", "Cheers"] },
      };
      fs.writeFileSync(path.join(tmpDir, "voice-profile.json"), JSON.stringify(profile));
      VoiceLearning.init({ dataDir: tmpDir, config: {} });
      expect(VoiceLearning._profile).toBeDefined();
      expect(VoiceLearning._profile.tone.primary).toBe("professional");
    });

    it("starts with empty profile when no file exists", () => {
      VoiceLearning.init({ dataDir: tmpDir, config: {} });
      expect(VoiceLearning._profile).toBeFalsy();
    });

    it("drops a stale profile when re-initialised against a different dataDir", () => {
      const profile = { tone: { primary: "casual" } };
      fs.writeFileSync(path.join(tmpDir, "voice-profile.json"), JSON.stringify(profile));
      VoiceLearning.init({ dataDir: tmpDir, config: {} });
      expect(VoiceLearning.getProfile().tone.primary).toBe("casual");

      const emptyDir = makeTempDir();
      try {
        VoiceLearning.init({ dataDir: emptyDir, config: {} });
        // A previous dataDir's profile must not leak into the new one.
        expect(VoiceLearning.getProfile()).toBeFalsy();
      } finally {
        fs.rmSync(emptyDir, { recursive: true, force: true });
      }
    });
  });

  // ── getProfile ───────────────────────────────────────────────────────

  describe("getProfile", () => {
    it("returns null before learning", () => {
      VoiceLearning.init({ dataDir: tmpDir, config: {} });
      expect(VoiceLearning.getProfile()).toBeFalsy();
    });

    it("returns profile after loading from disk", () => {
      const profile = { tone: { primary: "casual" } };
      fs.writeFileSync(path.join(tmpDir, "voice-profile.json"), JSON.stringify(profile));
      VoiceLearning.init({ dataDir: tmpDir, config: {} });
      expect(VoiceLearning.getProfile()).toBeDefined();
      expect(VoiceLearning.getProfile().tone.primary).toBe("casual");
    });
  });

  // ── getStylePrompt ───────────────────────────────────────────────────

  describe("getStylePrompt", () => {
    it("returns empty string without profile", () => {
      VoiceLearning.init({ dataDir: tmpDir, config: {} });
      expect(VoiceLearning.getStylePrompt()).toBe("");
    });

    it("returns prompt with tone and formality", () => {
      const profile = {
        tone: { primary: "professional", secondary: "warm" },
        formality: { level: "semi-formal", score: 6 },
        greetings: { preferred: ["Hi", "Hey", "Hello"] },
        signoffs: { preferred: ["Best regards", "Cheers"] },
      };
      fs.writeFileSync(path.join(tmpDir, "voice-profile.json"), JSON.stringify(profile));
      VoiceLearning.init({ dataDir: tmpDir, config: {} });
      const prompt = VoiceLearning.getStylePrompt();
      expect(prompt).toContain("professional");
      expect(prompt).toContain("semi-formal");
    });
  });

  // ── learnVoice ───────────────────────────────────────────────────────

  describe("learnVoice", () => {
    it("fails gracefully with not enough emails", async () => {
      createMockEmailFiles(tmpDir, 2);
      VoiceLearning.init({ dataDir: tmpDir, config: MOCK_CONFIG });
      const result = await VoiceLearning.learnVoice();
      expect(result.success).toBe(false);
      expect(result.message).toContain("Not enough");
    });

    it("reports not-enough when the email store directory is missing entirely", async () => {
      VoiceLearning.init({ dataDir: tmpDir, config: MOCK_CONFIG });
      const result = await VoiceLearning.learnVoice();
      expect(result.success).toBe(false);
      expect(result.message).toContain("Not enough");
    });

    it("learns voice from sent emails and returns a real profile", async () => {
      createMockEmailFiles(tmpDir, 10);
      VoiceLearning.init({ dataDir: tmpDir, config: MOCK_CONFIG });

      const result = await VoiceLearning.learnVoice();

      // Unconditional: this test exists to cover the success path.
      expect(result.success).toBe(true);
      expect(result.sampleCount).toBe(10);
      expect(result.profile).toBeDefined();
      expect(result.profile.sampleCount).toBe(10);

      // Analysis must actually have run on the bodies, not returned a stub.
      expect(result.profile.tone.primary).toBe("friendly"); // "thanks" + "appreciate"...
      expect(result.profile.formality.score).toBeGreaterThanOrEqual(1);
      expect(result.profile.formality.score).toBeLessThanOrEqual(10);
      expect(result.profile.greetings.preferred).toContain("hi there");
      expect(result.profile.signoffs.preferred).toContain("regards");
      expect(result.profile.avgEmailLength).toBeGreaterThan(10);
    });

    it("saves profile to disk on success and reloads it on next init", async () => {
      createMockEmailFiles(tmpDir, 10);
      VoiceLearning.init({ dataDir: tmpDir, config: MOCK_CONFIG });

      const result = await VoiceLearning.learnVoice();
      expect(result.success).toBe(true); // guard, so the rest cannot be skipped

      const profilePath = path.join(tmpDir, "voice-profile.json");
      expect(fs.existsSync(profilePath)).toBe(true);

      const saved = JSON.parse(fs.readFileSync(profilePath, "utf-8"));
      expect(saved.sampleCount).toBe(10);
      expect(saved.tone.primary).toBe(result.profile.tone.primary);

      // Round-trip: a fresh init must pick the persisted profile back up.
      delete require.cache[require.resolve("../../email/voice-learning")];
      const Fresh = require("../../email/voice-learning");
      Fresh.init({ dataDir: tmpDir, config: MOCK_CONFIG });
      expect(Fresh.getProfile()).toBeDefined();
      expect(Fresh.getProfile().tone.primary).toBe("friendly");
    });

    it("never treats inbound (received) mail as the user's own voice", async () => {
      createMockEmailFiles(tmpDir, 10);
      // 3 inbound emails that must NOT be learned from.
      const storeDir = path.join(tmpDir, "email-store");
      for (let i = 0; i < 3; i++) {
        fs.writeFileSync(
          path.join(storeDir, `inbound-${i}.email.json`),
          JSON.stringify({
            id: `in-${i}`,
            from: `stranger${i}@elsewhere.com`,
            to: "me@yoy.ai",
            subject: "Cold outreach",
            body: "Hey!! lol btw wanna sync asap?? gonna be quick, haha cheers",
            date: new Date().toISOString(),
          })
        );
      }
      VoiceLearning.init({ dataDir: tmpDir, config: MOCK_CONFIG });

      const result = await VoiceLearning.learnVoice();

      expect(result.success).toBe(true);
      expect(result.sampleCount).toBe(10); // 10 sent, 3 inbound ignored
      expect(result.profile.sampleCount).toBe(10);
    });

    it("does not match every stored email when no user address is configured", async () => {
      createMockEmailFiles(tmpDir, 10);
      // config without an email address: an empty userEmail must not
      // `from.includes("")`-match every email in the store.
      VoiceLearning.init({ dataDir: tmpDir, config: {} });

      const result = await VoiceLearning.learnVoice();

      expect(result.success).toBe(false);
      expect(result.message).toContain("Not enough");
    });

    it("ignores unreadable / corrupt email files instead of throwing", async () => {
      createMockEmailFiles(tmpDir, 10);
      fs.writeFileSync(path.join(tmpDir, "email-store", "corrupt.email.json"), "{not json");
      VoiceLearning.init({ dataDir: tmpDir, config: MOCK_CONFIG });

      const result = await VoiceLearning.learnVoice();

      expect(result.success).toBe(true);
      expect(result.sampleCount).toBe(10);
    });

    it("honours maxSamples", async () => {
      createMockEmailFiles(tmpDir, 10);
      VoiceLearning.init({ dataDir: tmpDir, config: MOCK_CONFIG });

      const result = await VoiceLearning.learnVoice({ maxSamples: 4 });

      expect(result.success).toBe(true);
      expect(result.sampleCount).toBe(4);
    });
  });
});
