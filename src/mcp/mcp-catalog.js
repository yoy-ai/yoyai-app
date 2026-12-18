/**
 * MCP Server Catalog — single source of truth for installable MCP apps.
 * Consumers:
 *   - main IPC  : "mcp-catalog" handler (mcp-manager.getCatalog)
 *   - LLM tool  : mcp_setup (runtime/sdk/tools.js) — chatroom setup
 *   - Renderer  : extensions-tab.js — Available Apps grid + one-click connect
 *
 * setup types:
 *   instant — zero credentials; connect works immediately
 *   key     — needs an API key / token (prompted in UI or asked in chat)
 *   oauth   — remote OAuth flow; open docs to authorize, token pasted back
 *   manual  — complex setup; docs link shown, custom form pre-filled
 *
 * __KEY__ placeholder in install.args/env/headers is replaced with the actual
 * key at connect time (UI prompt or LLM chat flow). Config persists locally
 * via MCPManager._saveServerConfigs — same trust level as .mcp.json files.
 *
 * Verified 2026-09-09 against vendor docs (101 official servers).
 * NOTE: Brave Search / Fetch / Puppeteer / Playwright MCP deliberately
 * EXCLUDED — they duplicate YOY's built-in web_search, open_url and
 * browser automation. Web capability is core, not an extension.
 * ArchiCAD: no official Graphisoft MCP (third-party add-on only) — excluded.
 */

const { MCP_CATALOG_BATCHES } = require("./mcp-catalog-batches");
const { MCP_CATALOG_CORE_P2 } = require("./mcp-catalog-core-p2");

const { MCP_CATALOG_CORE_A } = require("./mcp-catalog-core-a");

const MCP_CATALOG = [
  ...MCP_CATALOG_CORE_A,
  // ── Marketing & SEO (official vendor servers) ─────────────────────────
  {
    name: "Semrush",
    id: "semrush",
    cat: "Marketing & SEO",
    desc: "SEO and competitive research data (official Semrush MCP)",
    docs: "https://developer.semrush.com/api/v3/introduction/semrush-mcp/",
    setup: "oauth",
    install: { transport: "http", url: "https://mcp.semrush.com/v2/mcp" },
  },
  {
    name: "Adobe Target",
    id: "adobe-target",
    cat: "Marketing & SEO",
    desc: "A/B testing and personalization (official Adobe Target MCP)",
    docs: "https://experienceleague.adobe.com/en/docs/target/using/mcp/target-mcp-get-started",
    setup: "manual",
  },

  // ── HR & Recruiting (official vendor servers) ─────────────────────────
  {
    name: "Greenhouse",
    id: "greenhouse",
    cat: "HR & Recruiting",
    desc: "Candidates, jobs and hiring pipeline (official Greenhouse MCP)",
    docs: "https://support.greenhouse.io/hc/en-us/articles/52090956642075-Greenhouse-MCP",
    setup: "oauth",
    install: { transport: "http", url: "https://mcp.greenhouse.io/mcp" },
  },
  {
    name: "Deel",
    id: "deel",
    cat: "HR & Recruiting",
    desc: "Global payroll, contracts and HR (official Deel MCP)",
    docs: "https://developer.deel.com/mcp/introduction",
    setup: "oauth",
    install: { transport: "http", url: "https://api.letsdeel.com/mcp" },
  },

  // ── Security (official vendor servers) ────────────────────────────────
  {
    name: "1Password",
    id: "1password",
    cat: "Security",
    desc: "Secure secrets and environments for agents (official 1Password MCP)",
    docs: "https://1password.com/blog/the-1password-environments-mcp-server-is-now-on-cursor-marketplace",
    setup: "manual",
  },
  {
    name: "Okta",
    id: "okta",
    cat: "Security",
    desc: "Auth and identity for AI agents (official Okta MCP platform)",
    docs: "https://developer.okta.com/docs/api/secures-ai/mcp-servers",
    setup: "manual",
  },

  // ── Developer & DevOps (official vendor servers) ──────────────────────
  {
    name: "GitHub",
    id: "github",
    cat: "Developer & DevOps",
    desc: "Search repos, read files, manage issues and PRs",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/github",
    setup: "key",
    keyHint: "GitHub personal access token (ghp_…)",
    install: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: "__KEY__" },
    },
  },
  {
    name: "GitLab",
    id: "gitlab",
    cat: "Developer & DevOps",
    desc: "Browse projects, manage merge requests",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/gitlab",
    setup: "key",
    keyHint: "GitLab personal access token",
    install: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-gitlab"],
      env: { GITLAB_PERSONAL_ACCESS_TOKEN: "__KEY__" },
    },
  },
  {
    name: "Sentry",
    id: "sentry",
    cat: "Developer & DevOps",
    desc: "Track errors and performance issues",
    docs: "https://mcp.sentry.dev/",
    setup: "oauth",
    // Batch 19: official hosted mcp.sentry.dev (401 live) replaces npx local
    install: {
      transport: "http",
      url: "https://mcp.sentry.dev/mcp",
    },
  },
  {
    name: "Vercel",
    id: "vercel",
    cat: "Developer & DevOps",
    desc: "Deploy and manage frontends",
    docs: "https://github.com/vercel/mcp-server-for-vercel",
    setup: "key",
    keyHint: "Vercel API token",
    install: {
      command: "npx",
      args: ["-y", "@vercel/mcp-adapter"],
      env: { VERCEL_API_TOKEN: "__KEY__" },
    },
  },
  {
    name: "Netlify",
    id: "netlify",
    cat: "Developer & DevOps",
    desc: "Deploy and manage sites (official Netlify MCP)",
    docs: "https://github.com/netlify/netlify-mcp",
    setup: "key",
    keyHint: "Netlify auth token",
    install: {
      command: "npx",
      args: ["-y", "netlify-mcp"],
      env: { NETLIFY_AUTH_TOKEN: "__KEY__" },
    },
  },
  {
    name: "Cloudflare Docs",
    id: "cloudflare",
    cat: "Developer & DevOps",
    desc: "Search official Cloudflare developer docs — Workers, R2, DNS, Pages, cache",
    docs: "https://developers.cloudflare.com/mcp/",
    setup: "instant",
    install: {
      transport: "http",
      url: "https://docs.mcp.cloudflare.com/mcp",
    },
  },
  {
    name: "AWS",
    id: "aws",
    cat: "Developer & DevOps",
    desc: "Manage AWS resources (official AWS MCP Server, GA)",
    docs: "https://aws.amazon.com/about-aws/whats-new/2026/05/aws-mcp-server/",
    setup: "manual",
  },
  {
    name: "DigitalOcean",
    id: "digitalocean",
    cat: "Developer & DevOps",
    desc: "Manage droplets and cloud resources (official DigitalOcean MCP)",
    docs: "https://docs.digitalocean.com/reference/mcp/",
    setup: "oauth",
    install: { transport: "http", url: "https://mcp.digitalocean.com/mcp" },
  },
  {
    name: "Docker",
    id: "docker",
    cat: "Developer & DevOps",
    desc: "Manage containers and images (official Docker MCP)",
    docs: "https://github.com/docker/mcp-servers",
    setup: "manual",
  },
  {
    name: "Replit",
    id: "replit",
    cat: "Developer & DevOps",
    desc: "Create and manage apps on Replit (official Replit MCP)",
    docs: "https://docs.replit.com/platforms/mcp-server",
    setup: "oauth",
    install: { transport: "http", url: "https://replit-mcp.com/server/mcp" },
  },
  {
    name: "Hugging Face",
    id: "huggingface",
    cat: "Developer & DevOps",
    desc: "AI models, datasets and Spaces — search the Hub, read files, manage collections",
    docs: "https://huggingface.co/docs/hub/en/agents-mcp",
    setup: "key",
    keyHint: "Hugging Face access token (hf_…)",
    install: {
      transport: "http",
      url: "https://huggingface.co/mcp",
      headers: { Authorization: "Bearer __KEY__" },
    },
  },
  {
    name: "Terraform",
    id: "terraform",
    cat: "Developer & DevOps",
    desc: "Infrastructure as code — plan and manage (official HashiCorp, GA)",
    docs: "https://www.hashicorp.com/en/blog/terraform-mcp-server-is-now-generally-available",
    setup: "manual",
  },
  {
    name: "Datadog",
    id: "datadog",
    cat: "Developer & DevOps",
    desc: "Monitors, logs, traces and observability (official hosted MCP)",
    docs: "https://docs.datadoghq.com/mcp_server/",
    setup: "oauth",
    install: {
      transport: "http",
      url: "https://mcp.datadoghq.com/v1/mcp",
    },
  },
  {
    name: "Grafana",
    id: "grafana",
    cat: "Developer & DevOps",
    desc: "Dashboards and observability (official Grafana MCP)",
    docs: "https://grafana.com/docs/grafana-cloud/ai-tools/mcp-servers/oss-mcp/set-up/",
    setup: "oauth",
    install: { transport: "http", url: "https://mcp.grafana.com/mcp" },
  },
  {
    name: "PagerDuty",
    id: "pagerduty",
    cat: "Developer & DevOps",
    desc: "Incidents and on-call management (official PagerDuty MCP)",
    docs: "https://www.pagerduty.com/eng/lessons-learned-while-building-pagerduty-mcp-server/",
    setup: "oauth",
    install: { transport: "http", url: "https://mcp.pagerduty.com/mcp" },
  },
  {
    name: "Twilio",
    id: "twilio",
    cat: "Developer & DevOps",
    desc: "SMS, voice and messaging (official Twilio MCP, beta)",
    docs: "https://www.twilio.com/docs/ai/mcp",
    setup: "manual",
    keyHint: "Twilio account SID + auth token",
  },
  {
    name: "Resend",
    id: "resend",
    cat: "Developer & DevOps",
    desc: "Transactional email API (official Resend MCP)",
    docs: "https://www.resend.com/changelog/mcp",
    setup: "key",
    keyHint: "Resend API key (re_…)",
    install: { transport: "http", url: "https://mcp.resend.com/mcp", headers: { Authorization: "Bearer __KEY__" } },
  },
  {
    name: "Shopify Dev",
    id: "shopify-dev",
    cat: "Developer & DevOps",
    desc: "Shopify Polaris, Liquid, and dev docs assistant",
    docs: "https://shopify.dev/docs/apps/build/ai-toolkit",
    setup: "instant",
    install: { command: "npx", args: ["-y", "@shopify/dev-mcp@latest"] },
  },
  ...MCP_CATALOG_CORE_P2,

  ...MCP_CATALOG_BATCHES,
];

module.exports = { MCP_CATALOG };
