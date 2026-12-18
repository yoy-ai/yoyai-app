/**
 * scm-v2-test-data.js - shared test corpus for scm-v2-comprehensive.test.js
 * -----------------------------------------------------------------------------
 * u304 carve: TEST_MESSAGES lifted byte-verbatim out of the host suite
 * (host zone 135L, sha256[:16] c9430708af022f7d).
 * Pure data literal - no imports, no side effects.
 */
const TEST_MESSAGES = {
  // Decision messages (should score HIGH on decision signal)
  decisions: [
    { content: "Decision: We will use PostgreSQL for the database", expectedDecision: true },
    { content: "DECISION: Moving to React 19 for the frontend", expectedDecision: true },
    { content: "We decided to go with the microservices approach", expectedDecision: true },
    { content: "Decided: deploy on Friday after all tests pass", expectedDecision: true },
    { content: "We will use OAuth2 for authentication", expectedDecision: true },
    { content: "Going with the REST API design over GraphQL", expectedDecision: true },
    { content: "Final choice: use Redis for caching layer", expectedDecision: true },
    { content: "Agreed on the color scheme: blue + white", expectedDecision: true },
    { content: "Let me think about it", expectedDecision: false },
    { content: "Can you help me with something?", expectedDecision: false },
  ],

  // Emphasis messages (should score HIGH on emphasis signal)
  emphasis: [
    { content: "This is critical — we must fix this before release", expectedEmphasis: true },
    { content: "Crucial: the API key must never be committed to git", expectedEmphasis: true },
    { content: "IMPORTANT: Update the production database first", expectedEmphasis: true },
    { content: "This is a blocker — nothing else can proceed", expectedEmphasis: true },
    { content: "Urgent: the site is down and customers are complaining", expectedEmphasis: true },
    { content: "This is essential for the project to succeed", expectedEmphasis: true },
    { content: "Deadline is ASAP — tomorrow end of day", expectedEmphasis: true },
    { content: "Key insight: the bug is in the auth middleware", expectedEmphasis: true },
    { content: "The weather is nice today", expectedEmphasis: false },
    { content: "I like the design", expectedEmphasis: false },
  ],

  // Realistic multi-turn conversation about building a feature
  featureConversation: [
    { role: "user", content: "I want to build a user authentication system" },
    {
      role: "assistant",
      content: "I'll help you build a user auth system. Let me start by planning the architecture.",
    },
    { role: "user", content: "Decision: We will use JWT tokens with refresh token rotation" },
    {
      role: "assistant",
      content: "Good choice. JWT with refresh rotation is secure. I'll set up the token generation flow.",
    },
    { role: "user", content: "This is critical — tokens must expire in 15 minutes" },
    { role: "assistant", content: "Setting token expiration to 15 minutes. Refresh tokens will have a 7-day expiry." },
    { role: "user", content: "Can you also add rate limiting to the login endpoint?" },
    { role: "assistant", content: "Yes. I'll add rate limiting: 5 attempts per minute per IP address." },
    { role: "user", content: "Decision: Use bcrypt with 12 rounds for password hashing" },
    {
      role: "assistant",
      content: "bcrypt with 12 rounds configured. That gives ~250ms per hash — good security/performance balance.",
    },
    { role: "user", content: "This is essential — passwords must never be logged or stored in plaintext" },
    {
      role: "assistant",
      content:
        "Absolutely. Passwords are hashed before storage, never logged, and the hash comparison uses constant-time comparison.",
    },
    { role: "user", content: "What about OAuth2 integration?" },
    {
      role: "assistant",
      content: "We can add OAuth2 as a second phase. Google and GitHub providers would be the most common.",
    },
    { role: "user", content: "Agreed on OAuth2 as phase 2 — focus on email/password first" },
    { role: "assistant", content: "Confirmed. Phase 1: email/password with JWT. Phase 2: OAuth2 providers." },
    { role: "user", content: "The login page needs a 'forgot password' flow too" },
    {
      role: "assistant",
      content: "Adding forgot password flow: email with reset link, link expires in 1 hour, single-use token.",
    },
    { role: "user", content: "Decision: Send password reset emails via SendGrid" },
    {
      role: "assistant",
      content: "SendGrid configured for transactional emails. I'll use the dynamic template API for branded emails.",
    },
    { role: "user", content: "ok sounds good" },
  ],

  // Mixed conversation with topic shifts
  topicShiftConversation: [
    { role: "user", content: "Build the login page" },
    { role: "assistant", content: "Building login page with React components." },
    { role: "user", content: "Add form validation" },
    { role: "assistant", content: "Adding validation: email format, password strength, required fields." },
    { role: "user", content: "What's the weather like?" }, // TOPIC SHIFT
    { role: "assistant", content: "I don't have access to weather data, but I can help you with the login page!" },
    { role: "user", content: "Tell me a joke" }, // TOPIC SHIFT
    { role: "assistant", content: "Why do programmers prefer dark mode? Because light attracts bugs!" },
    { role: "user", content: "Anyway, make the login form responsive" }, // BACK TO ORIGINAL
    { role: "assistant", content: "Making the login form responsive with CSS Grid and media queries." },
  ],

  // Messages with various importance levels
  importanceLevels: [
    { content: "Decision: Use React for the frontend", expectedHigh: true },
    { content: "This is critical — fix the security vulnerability NOW", expectedHigh: true },
    { content: "We decided to use TypeScript", expectedHigh: true },
    { content: "Must have unit tests for all API endpoints", expectedHigh: true },
    { content: "Can you check the docs?", expectedHigh: false },
    { content: "Thanks, that looks good", expectedHigh: false },
    { content: "ok", expectedHigh: false },
    { content: "Let me know when you're done", expectedHigh: false },
  ],

  // Budget pressure scenarios
  budgetScenarios: [
    { utilization: 0.1, intent: "chat", description: "Light chat, low pressure" },
    { utilization: 0.3, intent: "code", description: "Normal code task" },
    { utilization: 0.5, intent: "task", description: "Medium task" },
    { utilization: 0.7, intent: "search", description: "Heavy search" },
    { utilization: 0.85, intent: "code", description: "High pressure code" },
    { utilization: 0.92, intent: "general", description: "Emergency pressure" },
    { utilization: 0.99, intent: "chat", description: "Near capacity" },
    { utilization: 1.0, intent: "code", description: "At capacity" },
  ],

  // History sizes for summarization
  historySizes: {
    single: [{ role: "user", content: "Hello" }],
    small: Array.from({ length: 5 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Message ${i + 1}: This is test message number ${i + 1} with some content.`,
    })),
    medium: Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Turn ${i + 1}: ${i % 3 === 0 ? "Decision: " : ""}Working on feature ${Math.floor(i / 4) + 1}. ${i % 5 === 0 ? "This is critical. " : ""}Some detailed content about the implementation including code patterns, architecture decisions, and testing strategies.`,
    })),
    large: Array.from({ length: 50 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Message ${i + 1}: ${["Building the API", "Decision: Use REST", "This is essential", "Adding tests", "Refactoring code", "Fixing bug in auth", "Deploy to staging", "Review PR"][i % 8]}. Detailed content about step ${i + 1} with specifics about the implementation.`,
    })),
    oversized: Array.from({ length: 100 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Turn ${i + 1}: ${"Very long message content. ".repeat(10)}End of message ${i + 1}.`,
    })),
  },
};

module.exports = { TEST_MESSAGES };
