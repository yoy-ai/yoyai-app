// === connect-capability.js — extracted from connect-tab.js (AME Cycle 92, 2026-10-20) ===
// debt L229 (fay queue 2026-11-20): buildCapabilityGroups was 636 lines — split into 11
// single-owner _cap*Group(byId) helpers + _capEmailProviders(). Group literals moved
// verbatim by script; behaviour proven identical by vm deep-compare (frozen shape+bytes).
// MUST load AFTER connect-tab.js (its only runtime caller renderResolvedIntegrationRegistry
// is head-owned) and BEFORE connect-tail.js (auto-export rider window.buildCapabilityGroups
// = ... at tail L387). Flat classic script: bare-name refs resolve via global lexical scope.

      // email-assistant providerOptions — pure data, single owner (debt L229 split)
      function _capEmailProviders() {
        return [
          {
            id: "gmail",
            name: "Gmail",
            icon: "📧",
            badge: "Most popular",
            authType: "google-oauth",
            sub: "1.5B users",
          },
          {
            id: "outlook",
            name: "Outlook",
            icon: "📨",
            badge: "Microsoft",
            authType: "microsoft-oauth",
            sub: "Office / 365",
          },
          {
            id: "imap",
            name: "Apple Mail",
            icon: "🍎",
            badge: "iPhone users",
            authType: "imap",
            sub: "iCloud",
          },
          {
            id: "imap",
            name: "Yahoo Mail",
            icon: "📮",
            badge: "",
            authType: "imap",
            sub: "225M users",
          },
          {
            id: "imap",
            name: "ProtonMail",
            icon: "🔒",
            badge: "Private",
            authType: "imap",
            sub: "Privacy-first",
          },
          {
            id: "imap",
            name: "Zoho Mail",
            icon: "✉️",
            badge: "",
            authType: "imap",
            sub: "Business email",
          },
          {
            id: "imap",
            name: "Fastmail",
            icon: "⚡",
            badge: "",
            authType: "imap",
            sub: "Fast & private",
          },
          {
            id: "imap",
            name: "Any email ↓",
            icon: "📮",
            badge: "Universal",
            authType: "imap",
            sub: "IMAP — works with any email",
          },
        ];
      }

      // group: email-assistant — single owner (body moved verbatim, mechanical split debt L229)
      function _capEmailAssistantGroup(byId) {
        return {
          id: "email-assistant",
          name: "Email Assistant",
          tagline:
            "Read your emails, draft replies, and stay on top — without opening your inbox.",
          bullets: [
            "Summarize your inbox daily",
            "Find any email in seconds",
            "Draft replies in your voice",
            "Alert you to what needs attention",
            "Send messages with your approval",
          ],
          providerOptions: _capEmailProviders(),
          items: [byId.gmail, byId.outlook, byId.imap].filter(Boolean),
        };
      }

      // group: calendar-scheduling — single owner (body moved verbatim, mechanical split debt L229)
      function _capCalendarSchedulingGroup(byId) {
        return {
          id: "calendar-scheduling",
          name: "Calendar & Schedule",
          tagline:
            "Know what's on, never miss a meeting, and let YOY handle scheduling for you.",
          bullets: [
            "See today's agenda instantly",
            "Create events by asking",
            "Move and update appointments",
            "Prepare for upcoming meetings",
            "Spot scheduling conflicts",
          ],
          providerOptions: [
            {
              id: "google-calendar",
              name: "Google Calendar",
              icon: "📅",
              badge: "Most popular",
              authType: "google-oauth",
              sub: "500M+ users",
            },
            {
              id: "outlook",
              name: "Outlook Calendar",
              icon: "📨",
              badge: "Microsoft",
              authType: "microsoft-oauth",
              sub: "Outlook / 365",
            },
            {
              id: "caldav",
              name: "Apple Calendar",
              icon: "🍎",
              badge: "iPhone users",
              authType: "caldav",
              sub: "iCloud CalDAV",
            },
            {
              id: "caldav",
              name: "Fastmail",
              icon: "⚡",
              badge: "",
              authType: "caldav",
              sub: "CalDAV",
            },
            {
              id: "caldav",
              name: "Nextcloud",
              icon: "☁️",
              badge: "Self-hosted",
              authType: "caldav",
              sub: "Open source",
            },
            {
              id: "caldav",
              name: "Any calendar ↓",
              icon: "📆",
              badge: "Universal",
              authType: "caldav",
              sub: "CalDAV — works with most calendars",
            },
          ],
          items: [
            byId.calendar,
            byId["google-calendar"],
            byId.caldav,
          ].filter(Boolean),
        };
      }

      // group: notes-knowledge — single owner (body moved verbatim, mechanical split debt L229)
      function _capNotesKnowledgeGroup(byId) {
        return {
          id: "notes-knowledge",
          name: "Notes & Knowledge",
          tagline:
            "Save ideas, find what you wrote, and build a memory that grows with you.",
          bullets: [
            "Save notes from conversation",
            "Find information you wrote down",
            "Update and organize pages",
            "Build your personal knowledge base",
            "Never lose a good idea",
          ],
          providerOptions: [
            {
              id: "notion",
              name: "Notion",
              icon: "📝",
              badge: "Most popular",
              authType: "token",
              sub: "30M+ users",
            },
            {
              id: "coming",
              name: "OneNote",
              icon: "📓",
              badge: "Microsoft",
              authType: "coming-soon",
              sub: "Office / 365",
            },
            {
              id: "coming",
              name: "Evernote",
              icon: "🐘",
              badge: "",
              authType: "coming-soon",
              sub: "250M users",
            },
            {
              id: "coming",
              name: "Obsidian",
              icon: "💎",
              badge: "Local files",
              authType: "coming-soon",
              sub: "Privacy-first",
            },
            {
              id: "coming",
              name: "Apple Notes",
              icon: "🍎",
              badge: "iPhone users",
              authType: "coming-soon",
              sub: "Built-in",
            },
          ],
          items: [byId.notion].filter(Boolean),
        };
      }

      // group: tasks-planning — single owner (body moved verbatim, mechanical split debt L229)
      function _capTasksPlanningGroup(byId) {
        return {
          id: "tasks-planning",
          name: "Tasks & To-Do",
          tagline:
            "Create tasks by talking, know what's due, and never let things slip through.",
          bullets: [
            "Add tasks instantly from conversation",
            "Check what's due today or this week",
            "Update and complete tasks",
            "Organise your priorities",
            "Get daily planning help",
          ],
          providerOptions: [
            {
              id: "todoist",
              name: "Todoist",
              icon: "✅",
              badge: "Most popular",
              authType: "token",
              sub: "40M+ users",
            },
            {
              id: "google-tasks",
              name: "Google Tasks",
              icon: "📋",
              badge: "Google users",
              authType: "google-oauth",
              sub: "Free with Gmail",
            },
            {
              id: "microsoft-todo",
              name: "Microsoft To Do",
              icon: "☑️",
              badge: "Microsoft",
              authType: "microsoft-oauth",
              sub: "Free with Microsoft",
            },
            {
              id: "ticktick",
              name: "TickTick",
              icon: "⏱️",
              badge: "Global hit",
              authType: "token",
              sub: "30M+ users",
            },
            {
              id: "coming",
              name: "Apple Reminders",
              icon: "🍎",
              badge: "iPhone users",
              authType: "coming-soon",
              sub: "Built-in iOS / Mac",
            },
            {
              id: "coming",
              name: "Any.do",
              icon: "📌",
              badge: "",
              authType: "coming-soon",
              sub: "30M users",
            },
          ],
          items: [
            byId.todoist,
            byId["google-tasks"],
            byId["microsoft-todo"],
            byId.ticktick,
          ].filter(Boolean),
        };
      }

      // group: files-documents — single owner (body moved verbatim, mechanical split debt L229)
      function _capFilesDocumentsGroup(byId) {
        return {
          id: "files-documents",
          name: "Files & Documents",
          tagline:
            "Ask YOY to find any file or document — across all your cloud storage.",
          bullets: [
            "Search files by name or content",
            "List recent documents",
            "Find what you saved months ago",
            "Get file details and links",
            "Access files across providers",
          ],
          providerOptions: [
            {
              id: "google-drive",
              name: "Google Drive",
              icon: "📁",
              badge: "Most popular",
              authType: "google-oauth",
              sub: "3B+ users",
            },
            {
              id: "onedrive",
              name: "OneDrive",
              icon: "💼",
              badge: "Microsoft",
              authType: "microsoft-oauth",
              sub: "Windows / 365",
            },
            {
              id: "dropbox",
              name: "Dropbox",
              icon: "📦",
              badge: "",
              authType: "token",
              sub: "700M users",
            },
            {
              id: "coming",
              name: "iCloud Drive",
              icon: "🍎",
              badge: "iPhone users",
              authType: "coming-soon",
              sub: "No public API (Apple does not open iCloud Drive)",
            },
            {
              id: "coming",
              name: "Box",
              icon: "🗂️",
              badge: "Enterprise",
              authType: "coming-soon",
              sub: "100K+ companies",
            },
            {
              id: "coming",
              name: "pCloud",
              icon: "☁️",
              badge: "",
              authType: "coming-soon",
              sub: "European privacy",
            },
          ],
          items: [byId["google-drive"], byId.onedrive, byId.dropbox].filter(
            Boolean,
          ),
        };
      }

      // group: team-communication — single owner (body moved verbatim, mechanical split debt L229)
      function _capTeamCommunicationGroup(byId) {
        return {
          id: "team-communication",
          name: "Team Chat",
          tagline:
            "Catch up on team conversations and stay aligned without reading every message.",
          bullets: [
            "Summarize long threads",
            "Draft team updates",
            "Flag action items",
            "Get caught up after time away",
          ],
          providerOptions: [
            {
              id: "slack",
              name: "Slack",
              icon: "💬",
              badge: "Most popular",
              authType: "token",
              sub: "20M+ daily users",
            },
            {
              id: "coming",
              name: "Microsoft Teams",
              icon: "🟦",
              badge: "Microsoft",
              authType: "coming-soon",
              sub: "320M users",
            },
            {
              id: "coming",
              name: "Discord",
              icon: "🎮",
              badge: "",
              authType: "coming-soon",
              sub: "196M users",
            },
          ],
          items: [byId.slack].filter(Boolean),
        };
      }

      // group: finance-accounting — single owner (body moved verbatim, mechanical split debt L229)
      function _capFinanceAccountingGroup(byId) {
        return {
          id: "finance-accounting",
          name: "Finance & Accounting",
          tagline:
            "Know your numbers — invoices, cash flow, and what's outstanding.",
          bullets: [
            "Review outstanding invoices",
            "Summarize cash flow",
            "Identify overdue payments",
            "Check monthly expenses",
            "Prepare finance summaries",
          ],
          providerOptions: [
            {
              id: "xero",
              name: "Xero",
              icon: "💰",
              badge: "Australia / NZ",
              authType: "token",
              sub: "Popular globally",
            },
            {
              id: "quickbooks",
              name: "QuickBooks",
              icon: "📊",
              badge: "Most popular",
              authType: "token",
              sub: "US + global",
            },
            {
              id: "coming",
              name: "MYOB",
              icon: "🧾",
              badge: "Australia",
              authType: "coming-soon",
              sub: "AU / NZ",
            },
            {
              id: "coming",
              name: "FreshBooks",
              icon: "📗",
              badge: "",
              authType: "coming-soon",
              sub: "30M users",
            },
          ],
          items: [byId.xero, byId.quickbooks].filter(Boolean),
        };
      }

      // group: sales-crm — single owner (body moved verbatim, mechanical split debt L229)
      function _capSalesCrmGroup(byId) {
        return {
          id: "sales-crm",
          name: "Sales & CRM",
          tagline:
            "Stay on top of your pipeline, contacts, and follow-ups without losing a lead.",
          bullets: [
            "Review pipeline and deals",
            "Update contacts",
            "Prepare follow-up messages",
            "Track deal progress",
            "See who needs attention",
          ],
          providerOptions: [
            {
              id: "hubspot",
              name: "HubSpot",
              icon: "🤝",
              badge: "Free tier",
              authType: "token",
              sub: "228K+ companies",
            },
            {
              id: "salesforce",
              name: "Salesforce",
              icon: "☁️",
              badge: "Enterprise",
              authType: "token",
              sub: "World's #1 CRM",
            },
            {
              id: "pipedrive",
              name: "Pipedrive",
              icon: "📈",
              badge: "Popular",
              authType: "token",
              sub: "100K+ companies",
            },
            {
              id: "coming",
              name: "Zoho CRM",
              icon: "🔵",
              badge: "",
              authType: "coming-soon",
              sub: "250K users",
            },
          ],
          items: [byId.hubspot, byId.salesforce, byId.pipedrive].filter(
            Boolean,
          ),
        };
      }

      // group: commerce-orders — single owner (body moved verbatim, mechanical split debt L229)
      function _capCommerceOrdersGroup(byId) {
        return {
          id: "commerce-orders",
          name: "Commerce & Orders",
          tagline:
            "Track orders, revenue, and store activity — ask YOY how the business is doing.",
          bullets: [
            "Check today's orders and revenue",
            "Review transactions",
            "Track refunds",
            "Monitor store performance",
            "Get daily commerce summaries",
          ],
          providerOptions: [
            {
              id: "shopify",
              name: "Shopify",
              icon: "🛒",
              badge: "Most popular",
              authType: "token",
              sub: "4M+ stores",
            },
            {
              id: "stripe",
              name: "Stripe",
              icon: "💳",
              badge: "Payments",
              authType: "token",
              sub: "Global payments",
            },
            {
              id: "coming",
              name: "WooCommerce",
              icon: "🌐",
              badge: "",
              authType: "coming-soon",
              sub: "6M+ sites",
            },
            {
              id: "coming",
              name: "PayPal",
              icon: "🅿️",
              badge: "",
              authType: "coming-soon",
              sub: "430M users",
            },
          ],
          items: [byId.shopify, byId.stripe].filter(Boolean),
        };
      }

      // group: projects-operations — single owner (body moved verbatim, mechanical split debt L229)
      function _capProjectsOperationsGroup(byId) {
        return {
          id: "projects-operations",
          name: "Projects & Dev",
          tagline:
            "Know where your projects stand and what's blocking progress.",
          bullets: [
            "Summarize sprint or project status",
            "Create and update issues",
            "Flag blockers",
            "Track work across teams",
            "Prepare status reports",
          ],
          providerOptions: [
            {
              id: "jira",
              name: "Jira",
              icon: "⚙️",
              badge: "Most popular",
              authType: "token",
              sub: "65K+ companies",
            },
            {
              id: "github",
              name: "GitHub",
              icon: "🐙",
              badge: "Developers",
              authType: "token",
              sub: "100M developers",
            },
            {
              id: "trello",
              name: "Trello",
              icon: "📋",
              badge: "",
              authType: "token",
              sub: "50M+ users",
            },
            {
              id: "asana",
              name: "Asana",
              icon: "🎯",
              badge: "",
              authType: "token",
              sub: "139K companies",
            },
            {
              id: "coming",
              name: "ClickUp",
              icon: "🚀",
              badge: "",
              authType: "coming-soon",
              sub: "10M users",
            },
          ],
          items: [byId.jira, byId.github, byId.trello, byId.asana].filter(
            Boolean,
          ),
        };
      }

      // group: marketing-communication — single owner (body moved verbatim, mechanical split debt L229)
      function _capMarketingCommunicationGroup(byId) {
        return {
          id: "marketing-communication",
          name: "Marketing",
          tagline:
            "Draft campaigns, review performance, and keep your marketing moving.",
          bullets: [
            "Draft campaign content",
            "Review campaign results",
            "Schedule content for review",
            "Summarize marketing performance",
            "Prepare social posts",
          ],
          providerOptions: [
            {
              id: "mailchimp",
              name: "Mailchimp",
              icon: "📣",
              badge: "Most popular",
              authType: "token",
              sub: "13M users",
            },
            {
              id: "coming",
              name: "Klaviyo",
              icon: "📊",
              badge: "E-commerce",
              authType: "coming-soon",
              sub: "Fast growing",
            },
            {
              id: "coming",
              name: "HubSpot Marketing",
              icon: "🤝",
              badge: "",
              authType: "coming-soon",
              sub: "Full suite",
            },
          ],
          items: [byId.mailchimp].filter(Boolean),
        };
      }

      function buildCapabilityGroups(items) {
        const byId = Object.fromEntries(
          (items || []).map((item) => [item.id, item]),
        );

        // Group literals live in the single-owner helpers above (debt L229).
        return {
          essential: [
            _capEmailAssistantGroup(byId),
            _capCalendarSchedulingGroup(byId),
            _capNotesKnowledgeGroup(byId),
            _capTasksPlanningGroup(byId),
            _capFilesDocumentsGroup(byId),
          ],
          business: [
            _capTeamCommunicationGroup(byId),
            _capFinanceAccountingGroup(byId),
            _capSalesCrmGroup(byId),
            _capCommerceOrdersGroup(byId),
            _capProjectsOperationsGroup(byId),
            _capMarketingCommunicationGroup(byId),
          ],
        };
      }
