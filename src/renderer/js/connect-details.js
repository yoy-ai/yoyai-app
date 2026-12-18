// === connect-details.js — extracted from connect-tab.js (AME Cycle 91, 2026-10-20) ===
// Verbatim capability-details + milestone + onboarding-providers family
// (2 fns: showCapabilityDetails, showMilestone; top-level data: DETAILS,
// OB_PROVIDERS). Flat classic script: bare-name refs (showToast,
// cancelMilestone) resolve via global lexical scope — MUST load AFTER
// connect-tab.js (head owns those symbols) and BEFORE connect-email-wizard.js
// (connect-email-memory.js window.YOY_showMilestone + connect-tail.js auto-export bind this family).
        const DETAILS = {
          "email-assistant": {
            icon: "📧",
            name: "Email Assistant",
            tier: "essential",
            what: "Connect your email so YOY can read your inbox, draft replies, and keep you on top of messages — without you having to open every email.",
            benefits: [
              "Get your inbox summarized every morning",
              "Find any email in seconds by asking",
              "Draft replies in your own voice",
              "Know exactly what needs your attention",
              "Send messages with your review and approval",
            ],
            providers: [
              "Gmail",
              "Outlook / Microsoft 365",
              "Apple Mail (iCloud)",
              "Yahoo Mail",
              "ProtonMail",
              "Zoho Mail",
              "Fastmail",
              "Any email provider via IMAP",
            ],
            needs:
              "Your email address and either an OAuth sign-in (Gmail, Outlook) or password/app password (Yahoo, iCloud, others). No emails are ever read without your request.",
            steps: [
              "Tap your email provider on the card (Gmail, Outlook, Yahoo, etc.)",
              "For Gmail/Outlook: sign in with your Google or Microsoft account in the browser",
              "For other providers: enter your email address and password (or App Password)",
              "YOY confirms connection — done",
            ],
            privacy:
              "YOY is designed to only read emails when you ask, and to request your approval before sending anything. Your credentials are stored locally on this device.",
            examples: [
              "Summarise my unread emails",
              "Find the last email from David",
              "Draft a reply to this message",
              "What emails need my attention today?",
              "Any important emails from last week?",
            ],
          },
          "calendar-scheduling": {
            icon: "📅",
            name: "Calendar & Schedule",
            tier: "essential",
            what: "Connect your calendar so YOY always knows what's on and can help you manage your time, never miss a meeting, and plan your days.",
            benefits: [
              "See today's and tomorrow's full schedule instantly",
              "Create events by just asking",
              "Move and reschedule appointments",
              "Get prepared before important meetings",
              "Spot scheduling gaps and conflicts",
            ],
            providers: [
              "Google Calendar",
              "Outlook / Microsoft 365 Calendar",
              "Apple Calendar (iCloud)",
              "Fastmail Calendar",
              "Nextcloud Calendar",
              "Any calendar via CalDAV",
              "ProtonMail Calendar",
            ],
            needs:
              "Your Google or Microsoft account (OAuth sign-in), or CalDAV credentials for iCloud/Fastmail/Nextcloud. iCloud requires an App-Specific Password from appleid.apple.com.",
            steps: [
              "Tap your calendar provider on the card",
              "For Google: sign in with Google in the browser",
              "For Outlook: sign in with Microsoft in the browser",
              "For Apple/Fastmail/others: enter your username, app password, and server URL",
              "YOY confirms connection — done",
            ],
            privacy:
              "YOY is designed to only read or create calendar events when you ask. Calendar credentials are stored locally on this device.",
            examples: [
              "What's on my calendar today?",
              "Create a meeting on Friday at 3pm",
              "Move my 2pm to 4pm",
              "Do I have anything on this weekend?",
              "What time is my next meeting?",
            ],
          },
          "notes-knowledge": {
            icon: "📝",
            name: "Notes & Knowledge",
            tier: "essential",
            what: "Connect your notes app so YOY can save ideas for you, find what you wrote, and help you build a personal knowledge base that grows over time.",
            benefits: [
              "Save any idea, summary, or thought instantly by asking",
              "Find notes and information you wrote weeks ago",
              "Create and update pages with your content",
              "Build a personal knowledge base",
              "Never lose a good idea again",
            ],
            providers: [
              "Notion (available now)",
              "Microsoft OneNote (coming soon)",
              "Evernote (coming soon)",
              "Obsidian — local files (coming soon)",
              "Apple Notes (coming soon)",
            ],
            needs:
              "For Notion: a free or paid Notion account and an Integration Token from notion.so → Settings → Integrations.",
            steps: [
              "Tap Notion on the card",
              "Go to notion.so → Settings → Integrations → Create new integration",
              "Copy the integration token (starts with secret_)",
              "Paste it in YOY — done in under 2 minutes",
            ],
            privacy:
              "YOY only accesses Notion pages and databases you explicitly share with the integration.",
            examples: [
              "Save this idea to my notes",
              "Find my notes about the project budget",
              "Create a new page called Weekly Review",
              "What did I write about marketing last month?",
              "Add a note: remember to follow up with James",
            ],
          },
          "tasks-planning": {
            icon: "✅",
            name: "Tasks & To-Do",
            tier: "essential",
            what: "Connect your task manager so you can add tasks, check what's due, and plan your day just by talking to YOY.",
            benefits: [
              "Add tasks instantly from conversation — no typing",
              "Check what's due today, this week, or overdue",
              "Mark tasks as done",
              "Organise your priorities by asking",
              "Get a daily plan prepared for you each morning",
            ],
            providers: [
              "Todoist (available now)",
              "Google Tasks (available now — free with Gmail)",
              "Microsoft To Do (available now — free with Microsoft)",
              "TickTick (available now — 30M+ users globally)",
              "Apple Reminders (coming soon)",
              "Any.do (coming soon)",
            ],
            needs:
              "For Todoist/TickTick: a free account and API token. For Google Tasks: sign in with Google. For Microsoft To Do: sign in with Microsoft.",
            steps: [
              "Tap your task app on the card (Todoist, Google Tasks, Microsoft To Do, TickTick)",
              "For Google Tasks: uses your existing Google sign-in",
              "For Microsoft To Do: uses your Microsoft account sign-in",
              "For Todoist/TickTick: paste your API token from the app settings",
              "YOY confirms — ready to use",
            ],
            privacy:
              "YOY is designed to only read or create tasks when you ask.",
            examples: [
              "Add a task: call the plumber tomorrow",
              "What tasks are due today?",
              "Mark the proposal as done",
              "What should I focus on this week?",
              "Create a task for the 9am meeting notes",
            ],
          },
          "files-documents": {
            icon: "📁",
            name: "Files & Documents",
            tier: "essential",
            what: "Connect your cloud storage so YOY can search and find your files for you — no more hunting through folders.",
            benefits: [
              "Find any file by name or content — just ask",
              "List recent documents instantly",
              "Get direct links to files",
              "Search across your entire cloud storage",
              "Ground YOY answers in your real documents",
            ],
            providers: [
              "Google Drive (available now — 3B+ users)",
              "Microsoft OneDrive (available now)",
              "Dropbox (available now — 700M users)",
              "iCloud Drive (not available — Apple does not offer a public API)",
              "Box (coming soon)",
              "pCloud (coming soon)",
            ],
            needs:
              "For Google Drive: your Google account sign-in. For OneDrive: your Microsoft account. For Dropbox: an access token from dropbox.com/developers.",
            steps: [
              "Tap your file provider on the card (Google Drive, OneDrive, or Dropbox)",
              "For Google Drive: uses your existing Google sign-in",
              "For OneDrive: uses your Microsoft account sign-in",
              "For Dropbox: get an access token from dropbox.com/developers → App Console",
              "YOY confirms — start searching your files",
            ],
            privacy:
              "YOY is designed to only access files when you ask. File credentials are stored locally on this device.",
            examples: [
              "Find my project proposal from March",
              "List my recent documents",
              "Search for any file about the budget",
              "What spreadsheets do I have in my Drive?",
              "Find the contract I saved last week",
            ],
          },
          "team-communication": {
            icon: "💬",
            name: "Team Chat",
            tier: "pro",
            what: "Connect your team messaging tools so YOY can catch you up on conversations, draft updates, and help you stay aligned without reading every message.",
            benefits: [
              "Summarize long threads so you can catch up fast",
              "Draft professional team updates",
              "Flag action items from conversations",
              "Stay aligned without checking Slack constantly",
              "Get caught up after time away",
            ],
            providers: [
              "Slack (available with PRO)",
              "Microsoft Teams (coming soon)",
              "Discord (coming soon)",
            ],
            needs: "A Slack workspace. Available with YOY PRO subscription.",
            steps: [
              "Upgrade to YOY PRO",
              "Connect your Slack workspace via OAuth",
              "YOY will confirm access to your channels",
            ],
            privacy:
              "YOY only reads channels and messages you explicitly authorize.",
            examples: [
              "Summarize what happened in #general today",
              "Draft a team update about our sprint progress",
              "What actions came out of the standup thread?",
              "Catch me up on what I missed in Slack",
            ],
          },
          "finance-accounting": {
            icon: "💰",
            name: "Finance & Accounting",
            tier: "pro",
            what: "Connect your accounting software so YOY can help you stay on top of invoices, cash flow, and what's outstanding.",
            benefits: [
              "Know which invoices are outstanding",
              "Get a cash flow summary on demand",
              "Identify overdue payments",
              "Check monthly or quarterly expenses",
              "Prepare finance summaries quickly",
            ],
            providers: [
              "Xero (popular in Australia, NZ, UK)",
              "QuickBooks (US and global)",
              "MYOB (Australia / NZ)",
              "FreshBooks (coming soon)",
            ],
            needs:
              "An active Xero or QuickBooks account. Available with YOY PRO subscription.",
            steps: [
              "Upgrade to YOY PRO",
              "Connect Xero or QuickBooks via their API credentials",
              "YOY confirms access — read-only by default",
            ],
            privacy:
              "Financial data is accessed read-only for summaries. Nothing is modified without explicit approval.",
            examples: [
              "What invoices are outstanding this month?",
              "How is cash flow looking this quarter?",
              "Which clients owe me money?",
              "Summarize last month's expenses",
            ],
          },
          "sales-crm": {
            icon: "🤝",
            name: "Sales & CRM",
            tier: "pro",
            what: "Connect your CRM so YOY can help you stay on top of your pipeline, follow up with leads, and never lose a deal.",
            benefits: [
              "See which deals are closing this month",
              "Know who needs follow-up",
              "Prepare personalized follow-up messages",
              "Track deal progress and pipeline health",
              "Update contacts and notes by asking",
            ],
            providers: [
              "HubSpot (free tier available)",
              "Salesforce (enterprise)",
              "Pipedrive (popular globally)",
              "Zoho CRM (coming soon)",
            ],
            needs:
              "An active CRM account. Available with YOY PRO subscription.",
            steps: [
              "Upgrade to YOY PRO",
              "Connect via API key or OAuth for your CRM",
              "YOY confirms access to your pipeline",
            ],
            privacy:
              "CRM data is accessed only when you ask. Use at your own discretion.",
            examples: [
              "What deals are closing this month?",
              "Who have I not followed up with in 2 weeks?",
              "Prepare a follow-up email for my top 5 leads",
              "What's the status of the Johnson deal?",
            ],
          },
          "commerce-orders": {
            icon: "🛒",
            name: "Commerce & Orders",
            tier: "pro",
            what: "Connect your store or payment tools so YOY can tell you how the business is performing and what's happening with orders.",
            benefits: [
              "Check today's orders and revenue instantly",
              "Track refunds and disputes",
              "Monitor store performance by asking",
              "Get daily or weekly commerce summaries",
              "Know your best-selling products",
            ],
            providers: [
              "Shopify (4M+ stores globally)",
              "Stripe (global payments)",
              "WooCommerce (coming soon)",
              "PayPal (coming soon)",
            ],
            needs:
              "An active Shopify or Stripe account. Available with YOY PRO subscription.",
            steps: [
              "Upgrade to YOY PRO",
              "Connect via API key from your Shopify or Stripe dashboard",
              "YOY confirms access — read-only for revenue data",
            ],
            privacy:
              "Payment and order data is accessed read-only for summaries. No transactions are executed without your explicit confirmation.",
            examples: [
              "How many orders did I get today?",
              "What's my revenue this week?",
              "Any refund requests this month?",
              "What are my top selling products?",
            ],
          },
          "projects-operations": {
            icon: "⚙️",
            name: "Projects & Dev",
            tier: "pro",
            what: "Connect your project management tools so YOY can help you stay on top of work, track blockers, and prepare status updates.",
            benefits: [
              "Get a current sprint or project summary instantly",
              "Create and update issues by asking",
              "Flag what's blocking progress",
              "Prepare status reports automatically",
              "Stay informed across multiple projects",
            ],
            providers: [
              "Jira (65K+ companies)",
              "GitHub (100M developers)",
              "Trello",
              "Asana (139K companies)",
              "ClickUp (coming soon)",
            ],
            needs:
              "An active project management account. Available with YOY PRO subscription.",
            steps: [
              "Upgrade to YOY PRO",
              "Connect via API key or OAuth for your project tool",
              "YOY confirms access to your boards and projects",
            ],
            privacy:
              "Only accesses boards and repositories you explicitly authorize.",
            examples: [
              "What's blocking the current sprint?",
              "Create an issue for the login bug",
              "Summarize this week's GitHub activity",
              "What tasks are open in Jira?",
            ],
          },
          "marketing-communication": {
            icon: "📣",
            name: "Marketing",
            tier: "pro",
            what: "Connect your marketing tools so YOY can help you draft campaigns, review performance, and keep your marketing engine running.",
            benefits: [
              "Draft email campaign content by asking",
              "Review how your last campaign performed",
              "Prepare social posts for review",
              "Get marketing performance summaries",
              "Stay on top of your content calendar",
            ],
            providers: [
              "Mailchimp (13M+ users)",
              "Klaviyo (coming soon)",
              "HubSpot Marketing (coming soon)",
            ],
            needs:
              "An active Mailchimp account and API key. Available with YOY PRO subscription.",
            steps: [
              "Upgrade to YOY PRO",
              "Get your Mailchimp API key from Account → Extras → API Keys",
              "Paste it in YOY",
              "YOY confirms — start drafting campaigns",
            ],
            privacy:
              "YOY is designed to create campaigns as drafts for your review. Nothing is sent without your explicit approval.",
            examples: [
              "Draft a newsletter about our new product",
              "How did my last campaign perform?",
              "Summarize my subscriber growth this month",
              "Create a subject line for this week's email",
            ],
          },
        };

      function showCapabilityDetails(groupId) {
        const detail = DETAILS[groupId];
        if (!detail) {
          showToast("More details coming soon.", "info");
          return;
        }

        const modal = document.getElementById("capability-detail-modal");
        const body = document.getElementById("capability-detail-body");
        if (!modal || !body) {
          showToast(detail.what, "info");
          return;
        }

        const isPro = detail.tier === "pro";
        const proWarning = isPro
          ? `
        <div style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:10px;padding:12px 14px;margin-bottom:16px;display:flex;align-items:center;gap:10px;">
          <div style="font-size:20px;">⭐</div>
          <div>
            <div style="font-size:13px;font-weight:700;color:#0c4a6e;">PRO Feature</div>
            <div style="font-size:12px;color:var(--primary);margin-top:2px;">This capability is available with a YOY PRO subscription.</div>
          </div>
        </div>`
          : "";

        body.innerHTML = `
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px;">
          <div style="font-size:36px;">${detail.icon}</div>
          <div>
            <div style="font-size:18px;font-weight:800;color:#0F172A;">${detail.name}</div>
            <div style="font-size:13px;color:var(--text-secondary);margin-top:3px;">${detail.what}</div>
          </div>
        </div>
        ${proWarning}
        <div style="margin-bottom:16px;">
          <div style="font-size:12px;font-weight:700;color:#0F172A;margin-bottom:8px;">✅ What YOY can help with</div>
          <ul style="padding:0;margin:0;list-style:disc;">${(detail.benefits || []).map((b) => `<li style="margin:0 0 6px 18px;color:#334155;font-size:13px;line-height:1.55;">${b}</li>`).join("")}</ul>
        </div>
        <div style="margin-bottom:16px;">
          <div style="font-size:12px;font-weight:700;color:#0F172A;margin-bottom:8px;">🔗 Works with</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">${(detail.providers || []).map((p) => `<span style="font-size:12px;color:var(--text-secondary);background:var(--background);border:1px solid var(--border);padding:4px 10px;border-radius:999px;">${p}</span>`).join("")}</div>
        </div>
        <div style="margin-bottom:16px;">
          <div style="font-size:12px;font-weight:700;color:#0F172A;margin-bottom:8px;">🔧 What you need</div>
          <div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">${detail.needs}</div>
        </div>
        <div style="margin-bottom:16px;">
          <div style="font-size:12px;font-weight:700;color:#0F172A;margin-bottom:8px;">📋 How to set up</div>
          <ol style="padding:0;margin:0;">${(detail.steps || []).map((s, i) => `<li style="margin:0 0 6px 18px;color:#334155;font-size:13px;line-height:1.55;">${s}</li>`).join("")}</ol>
        </div>
        <div style="margin-bottom:16px;background:var(--success-light);border:1px solid var(--success-border);border-radius:10px;padding:12px;">
          <div style="font-size:12px;font-weight:700;color:var(--success-dark);margin-bottom:4px;">🔒 Privacy & control</div>
          <div style="font-size:12px;color:var(--success-dark);line-height:1.6;">${detail.privacy}</div>
        </div>
        <div>
          <div style="font-size:12px;font-weight:700;color:#0F172A;margin-bottom:8px;">💬 Example things to say to YOY</div>
          ${(detail.examples || []).map((e) => `<div style="font-size:12px;color:var(--text-secondary);background:var(--background);border:1px solid var(--border);border-radius:8px;padding:8px 12px;margin-bottom:6px;font-style:italic;">"${e}"</div>`).join("")}
        </div>
      `;
        modal.style.display = "flex";
      }

      function showMilestone(config) {
        return new Promise((resolve) => {
          _milestoneResolve = resolve;
          _milestoneCtx = config;
          const icons = {
            send: "📨",
            delete: "🗑",
            buy: "💳",
            book: "📅",
            submit: "📤",
            download: "📥",
            batch: "📦",
          };
          document.getElementById("milestone-icon").textContent =
            icons[config.type] || "❗";
          document.getElementById("milestone-subtitle").textContent =
            config.subtitle || "Action required";
          document.getElementById("milestone-action-desc").textContent =
            config.action || "Confirm this action";
          document.getElementById("milestone-details").innerHTML =
            config.details || "";
          const pb = document.getElementById("milestone-preview-box");
          const pp = document.getElementById("milestone-preview");
          if (config.preview) {
            pb.style.display = "block";
            pp.innerHTML = config.preview;
          } else pb.style.display = "none";
          document.getElementById("milestone-trust-prompt").style.display =
            "none";
          document.getElementById("milestone-confirm-btn").disabled = false;
          document.getElementById("milestone-confirm-btn").textContent =
            "✅ Confirm";
          document.getElementById("milestone-overlay").style.display = "flex";
          let t = 120;
          document.getElementById("milestone-countdown").textContent = t;
          document.getElementById("milestone-countdown-label").textContent = t;
          // Re-entry guard (W-family, 2026-11-09): opening a second milestone
          // while a countdown still runs would overwrite the handle and leak
          // the old interval; its stale zero tick would then fire the cancel
          // path and kill the NEW milestone early. Clear the old timer first.
          if (window._milestoneInterval) clearInterval(window._milestoneInterval);
          _milestoneInterval = setInterval(() => {
            t--;
            document.getElementById("milestone-countdown").textContent = t;
            document.getElementById("milestone-countdown-label").textContent =
              t;
            if (t <= 0) cancelMilestone();
          }, 1000);
        });
      }

      // ── Onboarding Provider List ─────────────────────────────────────────────
      const OB_PROVIDERS = [
        {
          id: "google",
          emoji: "🔵",
          name: "Google Gemini",
          tag: "★ Recommended",
          tagBg: "var(--primary-100)",
          tagColor: "var(--primary-hover)",
          configKey: "googleKey",
          url: "https://aistudio.google.com/apikey",
          urlLabel: "aistudio.google.com → Get API Key",
          keyHint: "starts with AIza...",
          steps: [
            "Go to aistudio.google.com and sign in with Google",
            "Click Get API Key → Create API Key",
            "Copy the key and paste it below",
          ],
          note: "Free tier available — generous daily limits. Gemini models with vision, great for first-time users. Same key unlocks image generation.",
        },
        {
          id: "openai",
          emoji: "🟢",
          name: "OpenAI (ChatGPT)",
          tag: "Most Popular",
          tagBg: "#D1FAE5",
          tagColor: "#065F46",
          configKey: "openaiKey",
          url: "https://platform.openai.com/api-keys",
          urlLabel: "platform.openai.com → API Keys",
          keyHint: "starts with sk-...",
          steps: [
            "Go to platform.openai.com and sign up",
            "Click API Keys → Create new secret key",
            "Copy the key and paste it below",
          ],
          note: "Start with low-cost models (GPT-5 Mini, 4o-mini) to build confidence — cents per day. Same key unlocks DALL-E images and Whisper voice.",
        },
        {
          id: "x-ai",
          emoji: "𝕏",
          name: "xAI Grok",
          tag: "$25 Free Credits",
          tagBg: "#FEF3C7",
          tagColor: "#92400E",
          configKey: "xaiKey",
          url: "https://console.x.ai",
          urlLabel: "console.x.ai → API Keys",
          keyHint: "starts with xai-...",
          steps: [
            "Go to console.x.ai and sign up",
            "Create API Key → Copy the key",
            "Paste the key below",
          ],
          note: "$25 free monthly credits on sign-up. Grok models with vision — zero cost to start.",
        },
        {
          id: "deepseek",
          emoji: "💎",
          name: "DeepSeek",
          tag: "Best Value",
          tagBg: "#F0FDF4",
          tagColor: "#166534",
          configKey: "deepseekKey",
          url: "https://platform.deepseek.com/api_keys",
          urlLabel: "platform.deepseek.com → API Keys",
          keyHint: "starts with sk-...",
          steps: [
            "Go to platform.deepseek.com and sign up",
            "Click API Keys → Create API Key",
            "Copy the key and paste it below",
          ],
          note: "Ultra cheap: $0.28/1M tokens. V4 Pro with 1M context. 1/40th the cost of GPT-5.",
        },
        {
          id: "anthropic",
          emoji: "🔶",
          name: "Anthropic Claude",
          tag: "Premium — Priciest",
          tagBg: "#FEE2E2",
          tagColor: "#991B1B",
          configKey: "anthropicKey",
          url: "https://console.anthropic.com/settings/keys",
          urlLabel: "console.anthropic.com → API Keys",
          keyHint: "starts with sk-ant-...",
          steps: [
            "Go to console.anthropic.com and sign up (free)",
            "Click Settings → API Keys → Create Key",
            "Copy the key and paste it below",
          ],
          note: "Top-tier reasoning, but the most expensive per token. Try it after the free options above.",
        },
        {
          id: "qwen",
          emoji: "🟣",
          name: "Qwen (Alibaba)",
          tag: "Generous Free Quota",
          tagBg: "#F5F3FF",
          tagColor: "#5B21B6",
          configKey: "qwenKey",
          url: "https://bailian.console.aliyun.com/?apiKey=1",
          urlLabel: "bailian.console.aliyun.com → API Keys",
          keyHint: "starts with sk-...",
          steps: [
            "Go to bailian.console.aliyun.com and sign up",
            "API Keys → Create API Key",
            "Copy the key and paste it below",
          ],
          note: "Qwen3 series via DashScope. Generous free quota on sign-up, popular across Asia.",
        },
      ];

