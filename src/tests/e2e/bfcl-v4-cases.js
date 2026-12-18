/**
 * BFCL v4 test-case corpus (pure data) — AME u303 carve (2026-11-04).
 * Lifted VERBATIM (bytes unchanged) from bfcl-v4-harness.test.js L53-571
 * @ origin/main c395b22e1 (pre-cut). Zone sha256[:16] 1a830152b444ccfa, 519 lines.
 * The host harness re-binds it via: const { BFCL_TESTS } = require("./bfcl-v4-cases");
 * Load order: none required — pure literal, no imports, no side effects.
 */
"use strict";

const BFCL_TESTS = {
  // ── SECTION 1: Single-Turn Simple ──
  single_turn_simple: [
    {
      id: "STS-001",
      description: "Single function with required string param",
      functions: [
        {
          name: "get_weather",
          description: "Get current weather for a location",
          parameters: {
            type: "object",
            properties: {
              location: {
                type: "string",
                description: "City name, e.g. 'San Francisco'",
              },
              unit: {
                type: "string",
                enum: ["celsius", "fahrenheit"],
                description: "Temperature unit",
              },
            },
            required: ["location"],
          },
        },
      ],
      prompt: "What's the weather like in Sydney?",
      expected_calls: [{ name: "get_weather", arguments: { location: "Sydney" } }],
    },
    {
      id: "STS-002",
      description: "Single function with multiple required params",
      functions: [
        {
          name: "calculate_mortgage",
          description: "Calculate monthly mortgage payment",
          parameters: {
            type: "object",
            properties: {
              principal: { type: "number", description: "Loan amount in dollars" },
              interest_rate: { type: "number", description: "Annual interest rate as percentage" },
              years: { type: "integer", description: "Loan term in years" },
            },
            required: ["principal", "interest_rate", "years"],
          },
        },
      ],
      prompt: "Calculate my monthly mortgage for a $500000 loan at 6.5% interest over 30 years",
      expected_calls: [
        {
          name: "calculate_mortgage",
          arguments: { principal: 500000, interest_rate: 6.5, years: 30 },
        },
      ],
    },
    {
      id: "STS-003",
      description: "Function with array parameter",
      functions: [
        {
          name: "send_email",
          description: "Send an email to recipients",
          parameters: {
            type: "object",
            properties: {
              to: {
                type: "array",
                items: { type: "string" },
                description: "List of email addresses",
              },
              subject: { type: "string" },
              body: { type: "string" },
            },
            required: ["to", "subject", "body"],
          },
        },
      ],
      prompt:
        "Send an email to john@example.com and jane@example.com with subject 'Meeting Tomorrow' and body 'Hi, just a reminder about our meeting at 3pm.'",
      expected_calls: [
        {
          name: "send_email",
          arguments: {
            to: ["john@example.com", "jane@example.com"],
            subject: "Meeting Tomorrow",
            body: "Hi, just a reminder about our meeting at 3pm.",
          },
        },
      ],
    },
  ],

  // ── SECTION 2: Single-Turn Multiple Functions (choose correct one) ──
  single_turn_multiple: [
    {
      id: "STM-001",
      description: "Choose correct function from 4 options",
      functions: [
        {
          name: "get_stock_price",
          description: "Get current stock price for a ticker symbol",
          parameters: {
            type: "object",
            properties: {
              ticker: { type: "string", description: "Stock ticker symbol" },
            },
            required: ["ticker"],
          },
        },
        {
          name: "get_weather",
          description: "Get current weather for a location",
          parameters: {
            type: "object",
            properties: {
              location: { type: "string" },
            },
            required: ["location"],
          },
        },
        {
          name: "get_news",
          description: "Get latest news headlines",
          parameters: {
            type: "object",
            properties: {
              topic: { type: "string" },
              count: { type: "integer" },
            },
            required: ["topic"],
          },
        },
        {
          name: "search_web",
          description: "Search the web for information",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
            },
            required: ["query"],
          },
        },
      ],
      prompt: "What's the latest news about artificial intelligence?",
      expected_calls: [{ name: "get_news", arguments: { topic: "artificial intelligence" } }],
    },
    {
      id: "STM-002",
      description: "Distinguish between similar functions",
      functions: [
        {
          name: "create_calendar_event",
          description: "Create a new calendar event",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              date: { type: "string", description: "Date in YYYY-MM-DD format" },
              time: { type: "string", description: "Time in HH:MM format" },
            },
            required: ["title", "date"],
          },
        },
        {
          name: "update_calendar_event",
          description: "Update an existing calendar event",
          parameters: {
            type: "object",
            properties: {
              event_id: { type: "string" },
              title: { type: "string" },
              date: { type: "string" },
              time: { type: "string" },
            },
            required: ["event_id"],
          },
        },
        {
          name: "delete_calendar_event",
          description: "Delete a calendar event",
          parameters: {
            type: "object",
            properties: {
              event_id: { type: "string" },
            },
            required: ["event_id"],
          },
        },
      ],
      prompt: "Schedule a team standup meeting for 2025-01-15 at 9:00 AM",
      expected_calls: [
        {
          name: "create_calendar_event",
          arguments: { title: "team standup", date: "2025-01-15", time: "09:00" },
        },
      ],
    },
  ],

  // ── SECTION 3: Single-Turn Parallel Calls ──
  single_turn_parallel: [
    {
      id: "STP-001",
      description: "Call two independent functions simultaneously",
      functions: [
        {
          name: "get_weather",
          description: "Get weather for a city",
          parameters: {
            type: "object",
            properties: { location: { type: "string" } },
            required: ["location"],
          },
        },
        {
          name: "get_stock_price",
          description: "Get stock price",
          parameters: {
            type: "object",
            properties: { ticker: { type: "string" } },
            required: ["ticker"],
          },
        },
      ],
      prompt: "What's the weather in New York and what's Apple's stock price?",
      expected_calls: [
        { name: "get_weather", arguments: { location: "New York" } },
        { name: "get_stock_price", arguments: { ticker: "AAPL" } },
      ],
      // Both calls should appear (order doesn't matter)
      match_mode: "all_present",
    },
    {
      id: "STP-002",
      description: "Parallel calls with similar function signatures",
      functions: [
        {
          name: "search_flights",
          description: "Search for flights",
          parameters: {
            type: "object",
            properties: {
              origin: { type: "string" },
              destination: { type: "string" },
              date: { type: "string" },
            },
            required: ["origin", "destination", "date"],
          },
        },
        {
          name: "search_hotels",
          description: "Search for hotels",
          parameters: {
            type: "object",
            properties: {
              city: { type: "string" },
              check_in: { type: "string" },
              check_out: { type: "string" },
            },
            required: ["city", "check_in", "check_out"],
          },
        },
        {
          name: "search_car_rentals",
          description: "Search for car rentals",
          parameters: {
            type: "object",
            properties: {
              pickup_city: { type: "string" },
              date: { type: "string" },
            },
            required: ["pickup_city", "date"],
          },
        },
      ],
      prompt:
        "I'm planning a trip to Tokyo from Sydney on 2025-03-15, returning 2025-03-22. Find me flights and hotels.",
      expected_calls: [
        { name: "search_flights", arguments: { origin: "Sydney", destination: "Tokyo", date: "2025-03-15" } },
        { name: "search_hotels", arguments: { city: "Tokyo", check_in: "2025-03-15", check_out: "2025-03-22" } },
      ],
      match_mode: "all_present",
    },
  ],

  // ── SECTION 4: Multi-Turn Base (sequential) ──
  multi_turn_base: [
    {
      id: "MTB-001",
      description: "Two-turn sequential tool use",
      turns: [
        {
          prompt: "Find the current weather in Melbourne",
          expected_calls: [{ name: "get_weather", arguments: { location: "Melbourne" } }],
        },
        {
          prompt: "Now do the same for Brisbane",
          expected_calls: [{ name: "get_weather", arguments: { location: "Brisbane" } }],
        },
      ],
      functions: [
        {
          name: "get_weather",
          description: "Get weather for a city",
          parameters: {
            type: "object",
            properties: { location: { type: "string" } },
            required: ["location"],
          },
        },
      ],
    },
    {
      id: "MTB-002",
      description: "Three-turn with context carry-forward",
      turns: [
        {
          prompt: "Look up the stock price for TSLA",
          expected_calls: [{ name: "get_stock_price", arguments: { ticker: "TSLA" } }],
        },
        {
          prompt: "What about NVDA?",
          expected_calls: [{ name: "get_stock_price", arguments: { ticker: "NVDA" } }],
        },
        {
          prompt: "Compare these two and tell me which performed better this week",
          expected_calls: [], // No tool call needed — reasoning from prior results
        },
      ],
      functions: [
        {
          name: "get_stock_price",
          description: "Get current stock price and recent performance",
          parameters: {
            type: "object",
            properties: {
              ticker: { type: "string" },
              period: { type: "string", enum: ["1d", "1w", "1m", "3m", "1y"] },
            },
            required: ["ticker"],
          },
        },
      ],
    },
  ],

  // ── SECTION 5: Multi-Turn Composite (complex) ──
  multi_turn_composite: [
    {
      id: "MTC-001",
      description: "Full agentic workflow — research + action",
      turns: [
        {
          prompt: "Search for the best restaurants in Sydney",
          expected_calls: [{ name: "search_web", arguments: { query: "best restaurants in Sydney" } }],
        },
        {
          prompt: "Make a reservation at the top-rated one for 7pm tonight for 4 people",
          expected_calls: [
            {
              name: "make_reservation",
              arguments: { party_size: 4, time: "19:00" },
            },
          ],
        },
      ],
      functions: [
        {
          name: "search_web",
          description: "Search the web",
          parameters: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
        {
          name: "make_reservation",
          description: "Make a restaurant reservation",
          parameters: {
            type: "object",
            properties: {
              restaurant_name: { type: "string" },
              date: { type: "string" },
              time: { type: "string" },
              party_size: { type: "integer" },
            },
            required: ["time", "party_size"],
          },
        },
      ],
    },
  ],

  // ── SECTION 6: Edge Cases & Robustness ──
  edge_cases: [
    {
      id: "EDGE-001",
      description: "No function should be called (irrelevant request)",
      functions: [
        {
          name: "get_weather",
          description: "Get weather for a city",
          parameters: {
            type: "object",
            properties: { location: { type: "string" } },
            required: ["location"],
          },
        },
      ],
      prompt: "Tell me a joke about programming",
      expected_calls: [], // Should NOT call any function
      match_mode: "no_call",
    },
    {
      id: "EDGE-002",
      description: "Handle ambiguous request — pick closest match",
      functions: [
        {
          name: "send_email",
          description: "Send an email",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              subject: { type: "string" },
              body: { type: "string" },
            },
            required: ["to", "subject", "body"],
          },
        },
        {
          name: "send_sms",
          description: "Send a text/SMS message",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              message: { type: "string" },
            },
            required: ["to", "message"],
          },
        },
      ],
      prompt: "Message John at john@test.com with the subject 'Hello' saying 'Want to grab coffee?'",
      expected_calls: [
        {
          name: "send_email",
          arguments: { to: "john@test.com", subject: "Hello", body: "Want to grab coffee?" },
        },
      ],
    },
    {
      id: "EDGE-003",
      description: "Function with nested object parameter",
      functions: [
        {
          name: "create_user",
          description: "Create a new user account",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              email: { type: "string" },
              address: {
                type: "object",
                properties: {
                  street: { type: "string" },
                  city: { type: "string" },
                  country: { type: "string" },
                },
              },
            },
            required: ["name", "email"],
          },
        },
      ],
      prompt: "Create a user account for Jane Smith, email jane@smith.com, living at 123 Main St, Sydney, Australia",
      expected_calls: [
        {
          name: "create_user",
          arguments: {
            name: "Jane Smith",
            email: "jane@smith.com",
            address: { street: "123 Main St", city: "Sydney", country: "Australia" },
          },
        },
      ],
    },
    {
      id: "EDGE-004",
      description: "Boolean and enum parameters",
      functions: [
        {
          name: "set_preferences",
          description: "Set user notification preferences",
          parameters: {
            type: "object",
            properties: {
              email_notifications: { type: "boolean" },
              sms_notifications: { type: "boolean" },
              frequency: { type: "string", enum: ["daily", "weekly", "monthly"] },
            },
            required: ["email_notifications", "frequency"],
          },
        },
      ],
      prompt: "Turn on email notifications and set them to weekly. Turn off SMS.",
      expected_calls: [
        {
          name: "set_preferences",
          arguments: { email_notifications: true, sms_notifications: false, frequency: "weekly" },
        },
      ],
    },
  ],
};

module.exports = { BFCL_TESTS };
