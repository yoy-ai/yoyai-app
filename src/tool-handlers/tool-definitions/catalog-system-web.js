/**
 * Tool catalog — System / Memory / Web Browser / Scheduler / Research / Browser Agent
 * [AME u210] byte-verbatim slice of tool-definitions.js L1223-1716 (sha db560970dd7e5a5b)
 */
module.exports = [
  // ── System ──
  {
    type: "function",
    function: {
      name: "yoy_health_check",
      description: "Check tool availability and health.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "request_user_confirmation",
      description: "Ask user to approve irreversible action. Returns {approved: bool}.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            description: "One-sentence action summary",
          },
          details: {
            type: "string",
            description: "What changes, what's irreversible",
          },
          risk: {
            type: "string",
            enum: ["low", "medium", "high"],
            description: "Risk level",
          },
        },
        required: ["action", "details"],
      },
    },
  },
  // ── Memory ──
  {
    type: "function",
    function: {
      name: "memory_read",
      description: "Read persistent memory by key.",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string", description: "Memory key" },
        },
        required: ["key"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "memory_write",
      description: "Save to persistent memory for future conversations.",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string", description: "Memory key" },
          value: { type: "string", description: "Value (text or JSON)" },
          domain: {
            type: "string",
            enum: ["yoy_ai", "code", "project", "personal", "lessons"],
            description: "Domain",
          },
          priority: {
            type: "string",
            enum: ["critical", "high", "normal", "reference"],
            description: "Priority",
          },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Tags",
          },
        },
        required: ["key", "value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "recall_context",
      description: "Search long-term memory for relevant past context.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to recall" },
          limit: { type: "number", description: "Max results (default 5)" },
        },
        required: ["query"],
      },
    },
  },

  // ── Web Browser ──
  {
    type: "function",
    function: {
      name: "web_navigate",
      description: "Navigate browser to URL. Call before web_click/web_type.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL to navigate to" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_screenshot",
      description: "Capture browser page screenshot.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "web_get_text",
      description: "Extract text from current browser page.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "web_click",
      description: "Click web element by CSS selector.",
      parameters: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector" },
        },
        required: ["selector"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_type",
      description: "Type into web field by CSS selector.",
      parameters: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector" },
          text: { type: "string", description: "Text to type" },
        },
        required: ["selector", "text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_search",
      description: "Search web. Returns titles, URLs, snippets.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query" },
          count: {
            type: "number",
            description: "Results 1-10 (default 5)",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_fetch",
      description: "Fetch webpage as text.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL to fetch" },
        },
        required: ["url"],
      },
    },
  },

  // ── Scheduler ──
  {
    type: "function",
    function: {
      name: "manage_schedule",
      description:
        "Schedule, list, or cancel tasks. action: create (natural-language schedule e.g. 'daily at 9am'), list, cancel (job_id).",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["create", "list", "cancel", "cancel_all", "idle"],
            description: "What to do with the scheduler",
          },
          task: {
            type: "string",
            description:
              "Task description in plain English (required for create) — e.g. 'check the weather in your city'",
          },
          schedule: {
            type: "string",
            description:
              "When to run in plain English (required for create) — e.g. 'daily at 9am', 'in 10 minutes', 'every hour'",
          },
          prompt: {
            type: "string",
            description:
              "LLM-crafted rich prompt to execute when the task fires. Include full context, specific instructions, and desired output format.",
          },
          job_id: {
            type: "string",
            description: "Job ID to cancel (required for cancel — get IDs from action='list')",
          },
        },
        required: ["action"],
      },
    },
  },

  // ── Research ──
  {
    type: "function",
    function: {
      name: "research_topic",
      description:
        "Multi-agent deep research: decomposes query → parallel sub-agents → source scoring → gap detection → cross-validation → synthesis. Tiers: quick (fast), standard (balanced), deep (thorough), ultra (maximum depth).",
      parameters: {
        type: "object",
        properties: {
          topic: { type: "string", description: "Topic to research" },
          depth: {
            type: "string",
            enum: ["quick", "standard", "deep", "ultra"],
            description: "Research depth. Omit to auto-select by query complexity (recommended).",
          },
        },
        required: ["topic"],
      },
    },
  },

  // ── Browser Agent ──
  {
    type: "function",
    function: {
      name: "web_agent_start",
      description: "Start browser agent for headed web automation.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "Starting URL" },
          headless: {
            type: "boolean",
            description: "Run headless (default false)",
          },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_navigate",
      description: "Navigate browser agent to URL.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_screenshot",
      description: "Screenshot browser agent page. Sensitive fields auto-redacted.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_click",
      description: "Click element in browser agent.",
      parameters: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector" },
        },
        required: ["selector"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_autofill",
      description: "Autofill form fields. Passwords/cards never read by YOY.",
      parameters: {
        type: "object",
        properties: {
          fields: { type: "object", description: "selector → value pairs" },
        },
        required: ["fields"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_type",
      description: "Type text into browser agent element.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Text to type" },
          selector: {
            type: "string",
            description: "Optional CSS selector to focus",
          },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_confirm",
      description: "HITL gate — confirm irreversible action before proceeding.",
      parameters: {
        type: "object",
        properties: {
          confirmation: {
            type: "string",
            description: "What you're confirming",
          },
        },
        required: ["confirmation"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_status",
      description: "Get browser agent status — URL, title, state.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_stop",
      description: "Stop browser agent session.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_check_captcha",
      description: "Check for CAPTCHA on current page.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_downloads",
      description:
        "List downloads observed in this browser agent session (URL, filename). CHECK this list before clicking any download button again — never re-trigger an already-completed download.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_extract",
      description:
        "Extract a structured list from the browser agent page in ONE call — CSS selector of the repeating item (e.g. 'table tbody tr') plus optional {field: sub-selector}. Returns every row's text/href at once. Read-only; bounded (limit, default 20, max 100).",
      parameters: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector of the repeating item" },
          fields: { type: "object", description: "field name -> sub-selector; '@attr' = attribute" },
          limit: { type: "number", description: "Max items (default 20, cap 100)" },
        },
        required: ["selector"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_batch",
      description:
        "Run several browser-agent steps in ONE call (max 12) — e.g. navigate -> extract -> scroll -> extract, or fill a multi-field form. steps: [{tool, args}]. Batchable: navigate, screenshot, type, autofill, select, extract, scroll, downloads. web_agent_click is NOT batchable (may be irreversible: Buy/Book/Submit/Pay) — do web_agent_confirm then web_agent_click(force=true) yourself. Stops at the first failed step and returns the full trail.",
      parameters: {
        type: "object",
        properties: {
          steps: {
            type: "array",
            description: "Ordered steps [{ tool, args }]",
            items: {
              type: "object",
              properties: {
                tool: { type: "string", description: "Batchable web_agent_* tool name" },
                args: { type: "object", description: "Arguments for that tool" },
              },
              required: ["tool"],
            },
          },
        },
        required: ["steps"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_fill_profile",
      description: "Fill form from saved profile. Never touches passwords/cards.",
      parameters: {
        type: "object",
        properties: {
          profile: { type: "object", description: "Profile data" },
        },
        required: ["profile"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_checkpoint",
      description: "Save browser agent state for later resume.",
      parameters: {
        type: "object",
        properties: {
          label: { type: "string", description: "Checkpoint label" },
        },
        required: ["label"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_resume",
      description: "Resume browser agent from checkpoint.",
      parameters: {
        type: "object",
        properties: {
          label: { type: "string", description: "Checkpoint label" },
        },
        required: ["label"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_smart_fill",
      description: "Auto-detect form fields and fill with provided data.",
      parameters: {
        type: "object",
        properties: {
          data: {
            type: "object",
            description: "Keys match field labels/names",
          },
        },
        required: ["data"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_select",
      description: "Select dropdown option in browser agent.",
      parameters: {
        type: "object",
        properties: {
          selector: {
            type: "string",
            description: "CSS selector of <select>",
          },
          value: { type: "string", description: "Value to select" },
        },
        required: ["selector", "value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_scroll",
      description: "Scroll browser agent page.",
      parameters: {
        type: "object",
        properties: {
          direction: {
            type: "string",
            enum: ["up", "down"],
            description: "Direction",
          },
          amount: { type: "number", description: "Pixels (default 500)" },
        },
        required: ["direction"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_agent_price_monitor",
      description: "Monitor price on page, alert on change.",
      parameters: {
        type: "object",
        properties: {
          selector: {
            type: "string",
            description: "CSS selector of price element",
          },
          target: { type: "number", description: "Target price" },
          url: { type: "string", description: "URL to monitor" },
        },
        required: ["selector"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "situation_record",
      description:
        "Record work you COMPLETED for this user (what you did, where, outcome) into the persistent user-situation ledger so future sessions know what was already done and never redo it or re-ask for the same access.",
      parameters: {
        type: "object",
        properties: {
          summary: {
            type: "string",
            description: "One line: what you did (e.g. 'configured SMTP app password')",
          },
          site: { type: "string", description: "Site or app (e.g. liteco.com.au)" },
          account: { type: "string", description: "Account used (email/username), never a password" },
          outcome: {
            type: "string",
            enum: ["ok", "partial", "failed"],
            description: "What happened",
          },
          type: { type: "string", description: "Category: action | config | credential | other" },
        },
        required: ["summary"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "request_secure_login",
      description:
        "Ask the user to enter a website login WITHOUT the agent ever seeing it. Sends a card with a one-time local form; what the user types goes straight into the encrypted credential vault. Use this instead of asking for a password in chat.",
      parameters: {
        type: "object",
        properties: {
          site: { type: "string", description: "Site or app the login is for (e.g. liteco.com.au)" },
          account: { type: "string", description: "Account / email, if known (never a password)" },
          url: { type: "string", description: "Login page URL, optional" },
          purpose: { type: "string", description: "One line: why you need it" },
        },
        required: ["site"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "request_secure_code",
      description:
        "Ask the user to enter a ONE-TIME verification code (SMS / email 2FA) WITHOUT the agent ever seeing it in chat. Sends a card with a one-time local form; the code goes straight into the encrypted credential vault (secretType token). Use this at a 2FA prompt instead of asking for the code in chat.",
      parameters: {
        type: "object",
        properties: {
          site: { type: "string", description: "Site or app the code is for (e.g. liteco.com.au)" },
          account: { type: "string", description: "Account / email, if known (never a secret)" },
          url: { type: "string", description: "Page URL, optional" },
          purpose: {
            type: "string",
            description: "One line: why you need it (e.g. '2FA code just sent to your phone')",
          },
        },
        required: ["site"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "request_secure_details",
      description:
        "Ask the user to enter personal details (name, phone, address, company/ABN…) WITHOUT the agent ever seeing them in chat. Sends a card with a one-time local form; what the user types goes straight into the encrypted credential vault as one record (secretType detail, JSON of the fields). Reuse later with credential_lookup(site).",
      parameters: {
        type: "object",
        properties: {
          site: {
            type: "string",
            description: "What these details are for (e.g. 'profile', 'delivery address', 'liteco.com.au')",
          },
          fields: {
            type: "array",
            items: { type: "string" },
            description:
              "Field labels the user should fill in, e.g. ['Full name','Phone','Address']. Omit for the default set (Full name, Phone, Email, Address, Company / ABN). Max 8.",
          },
          account: { type: "string", description: "Account / email, if known (never a secret)" },
          url: { type: "string", description: "Page URL, optional" },
          purpose: { type: "string", description: "One line: why you need it" },
        },
        required: ["site"],
      },
    },
  },
];
