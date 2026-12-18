/**
 * MCP Catalog — core data part 2 (Database & Data / Web & CMS / Automation).
 * AME u313: byte-verbatim extraction from mcp-catalog.js L699-863.
 * 100% pure data, zero logic, zero requires, no reordering.
 * Order contract: mcp-catalog.js spreads this AFTER the Developer & DevOps category
 * and BEFORE MCP_CATALOG_BATCHES — identical entry order to the pre-split single array.
 */
const MCP_CATALOG_CORE_P2 = [
  // ── Database & Data (official vendor servers) ─────────────────────────
  {
    name: "PostgreSQL",
    id: "postgres",
    cat: "Database & Data",
    desc: "Query and explore PostgreSQL databases",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/postgres",
    setup: "key",
    keyHint: "Connection string (postgres://user:pass@host/db)",
    install: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-postgres", "__KEY__"],
    },
  },
  {
    name: "SQLite",
    id: "sqlite",
    cat: "Database & Data",
    desc: "Read and query SQLite databases",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/sqlite",
    setup: "manual",
  },
  {
    name: "MySQL",
    id: "mysql",
    cat: "Database & Data",
    desc: "Query MySQL and MariaDB databases",
    docs: "https://github.com/designcomputer/mysql_mcp_server",
    setup: "manual",
  },
  {
    name: "Supabase",
    id: "supabase",
    cat: "Database & Data",
    desc: "Manage Supabase projects and data",
    docs: "https://github.com/supabase/mcp-server-supabase",
    setup: "key",
    keyHint: "Supabase personal access token",
    install: {
      command: "npx",
      args: ["-y", "@supabase/mcp-server-supabase@latest", "--read-only"],
      env: { SUPABASE_ACCESS_TOKEN: "__KEY__" },
    },
  },
  {
    name: "MongoDB",
    id: "mongodb",
    cat: "Database & Data",
    desc: "Query MongoDB and Atlas clusters (official mongodb-js MCP)",
    docs: "https://github.com/mongodb-js/mongodb-mcp-server",
    setup: "key",
    keyHint: "MongoDB connection string (mongodb://… or mongodb+srv://…)",
    install: {
      transport: "stdio",
      command: "npx",
      args: ["-y", "mongodb-mcp-server", "--connectionString", "__KEY__"],
    },
  },
  {
    name: "Redis",
    id: "redis",
    cat: "Database & Data",
    desc: "Manage and search data in Redis (official Redis MCP)",
    docs: "https://github.com/redis/mcp-redis",
    setup: "manual",
  },
  {
    name: "Prisma",
    id: "prisma",
    cat: "Database & Data",
    desc: "Database schema and queries via Prisma ORM (official hosted MCP)",
    docs: "https://github.com/prisma/mcp",
    setup: "oauth",
    install: {
      transport: "http",
      url: "https://mcp.prisma.io/mcp",
    },
  },
  {
    name: "Neon",
    id: "neon",
    cat: "Database & Data",
    desc: "Serverless Postgres — branches and data (official Neon MCP)",
    docs: "https://github.com/neondatabase/mcp-server-neon",
    setup: "key",
    keyHint: "Neon API key",
    install: {
      command: "npx",
      args: ["-y", "@neondatabase/mcp-server-neon"],
      env: { NEON_API_KEY: "__KEY__" },
    },
  },
  {
    name: "Elasticsearch",
    id: "elasticsearch",
    cat: "Database & Data",
    desc: "Search and analytics on Elasticsearch (official Elastic MCP)",
    docs: "https://www.elastic.co/docs/explore-analyze/ai-features",
    setup: "manual",
  },

  // ── Web & CMS (official vendor servers) ───────────────────────────────
  {
    name: "WordPress",
    id: "wordpress",
    cat: "Web & CMS",
    desc: "Manage WordPress sites — posts, media (official MCP Adapter)",
    docs: "https://developer.wordpress.org/news/2026/02/from-abilities-to-ai-agents-introducing-the-wordpress-mcp-adapter/",
    setup: "manual",
  },
  {
    name: "Webflow",
    id: "webflow",
    cat: "Web & CMS",
    desc: "Manage Webflow sites and CMS content (official Webflow MCP)",
    docs: "https://help.webflow.com/hc/en-us/articles/52536562285203-Webflow-MCP-server-overview",
    setup: "oauth",
    install: { transport: "http", url: "https://mcp.webflow.com/mcp" },
  },
  {
    name: "Wix",
    id: "wix",
    cat: "Web & CMS",
    desc: "Manage Wix sites — content, stores (official Wix MCP)",
    docs: "https://www.wix.com/studio/developers/mcp-server",
    setup: "oauth",
    install: { transport: "http", url: "https://mcp.wix.com/mcp" },
  },
  {
    name: "Squarespace",
    id: "squarespace",
    cat: "Web & CMS",
    desc: "Manage Squarespace sites (official Squarespace MCP)",
    docs: "https://developers.squarespace.com/mcp/mcp",
    setup: "oauth",
    install: { transport: "http", url: "https://mcp.squarespace.com/mcp" },
  },
  {
    name: "Google Maps",
    id: "gmaps",
    cat: "Web & CMS",
    desc: "Maps, places, routes and geocoding (official Google Maps Platform MCP)",
    docs: "https://mapsplatform.google.com/resources/blog/announcing-code-assist-toolkit-bring-google-maps-platform-expertise-to-your-ai-coding-assistant/",
    setup: "manual",
  },
  {
    name: "Shopify Storefront",
    id: "shopify-storefront",
    cat: "Web & CMS",
    desc: "Shop storefront products, cart and checkout (official Storefront MCP)",
    docs: "https://shopify.dev/docs/apps/build/storefront-mcp/servers/storefront",
    setup: "manual",
    keyHint: "Your shop domain ({shop}.myshopify.com)",
  },

  // ── Automation (official vendor servers) ──────────────────────────────
  {
    name: "Zapier",
    id: "zapier",
    cat: "Automation",
    desc: "8,000+ app actions via Zapier (official Zapier Agents MCP)",
    docs: "https://docs.zapier.com/mcp/home",
    setup: "oauth",
    install: { transport: "http", url: "https://agents.zapier.com/mcp" },
  },
];

module.exports = { MCP_CATALOG_CORE_P2 };
