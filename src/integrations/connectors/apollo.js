// ============================================
// YOYAI Apollo.io Connector
// Auth: X-Api-Key header + api_key in body
// Tools: search_people, get_person, search_organizations, enrich_person,
//        enrich_organization, list_sequences, add_contact_to_sequence, create_contact
// ============================================

const BaseConnector = require("../base-connector");

class ApolloConnector extends BaseConnector {
  constructor() {
    super("apollo", {
      name: "Apollo",
      category: "sales",
      authType: "apikey",
      description:
        "Sales intelligence: search people & companies, enrich contacts, and manage sequences via Apollo.io.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "apollo-api-key",
          help: "Apollo.io → Settings → Integrations → API → Create API key",
        },
      ],
      tools: [
        {
          name: "search_people",
          description: "Search for people/contacts by keyword or title.",
          parameters: {
            type: "object",
            properties: {
              keywords: { type: "string", description: "Search keywords" },
              title: { type: "string", description: "Job title filter" },
            },
            required: [],
          },
        },
        {
          name: "get_person",
          description: "Get a person record by ID.",
          parameters: {
            type: "object",
            properties: { person_id: { type: "string" } },
            required: ["person_id"],
          },
        },
        {
          name: "search_organizations",
          description: "Search for organizations by name.",
          parameters: {
            type: "object",
            properties: { org_name: { type: "string" } },
            required: ["org_name"],
          },
        },
        {
          name: "enrich_person",
          description: "Enrich a contact record by email address.",
          parameters: {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
        {
          name: "enrich_organization",
          description: "Enrich an organization record by domain.",
          parameters: {
            type: "object",
            properties: { domain: { type: "string" } },
            required: ["domain"],
          },
        },
        {
          name: "list_sequences",
          description: "List email sequences/campaigns.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "add_contact_to_sequence",
          description: "Add a contact to an email sequence.",
          parameters: {
            type: "object",
            properties: {
              sequence_id: { type: "string" },
              contact_id: { type: "string" },
            },
            required: ["sequence_id", "contact_id"],
          },
        },
        {
          name: "create_contact",
          description: "Create a new contact in Apollo.",
          parameters: {
            type: "object",
            properties: {
              first_name: { type: "string" },
              last_name: { type: "string" },
              email: { type: "string" },
              organization_name: { type: "string" },
            },
            required: ["first_name", "last_name", "email"],
          },
        },
      ],
    });
  }

  _apiRequest(method, path, body = null) {
    const payload = body
      ? JSON.stringify({ ...body, api_key: this.credentials.apiKey })
      : JSON.stringify({ api_key: this.credentials.apiKey });
    const isGet = method === "GET";
    const options = {
      hostname: "api.apollo.io",
      path: `/v1${path}`,
      method: method,
      headers: {
        "X-Api-Key": this.credentials.apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };
    if (isGet) {
      options.path += `?api_key=${encodeURIComponent(this.credentials.apiKey)}`;
    }
    // Transport owner: BaseConnector._requestJson (payload is never written on GET there).
    return this._requestJson(options, {
      payload,
      timeoutMs: 20000,
      invalidMsg: "Invalid Apollo API response",
      timeoutMsg: "Apollo API timeout",
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiKey) return { success: false, message: "Apollo API key is required." };
      const d = await this._apiRequest("POST", "/people/search", {
        q_keywords: "test",
        page: 1,
      });
      return {
        success: true,
        message: `Apollo connected. Found ${d.pagination?.total_entries || 0} total people records.`,
      };
    } catch (e) {
      return {
        success: false,
        message: `Apollo connection failed: ${e.message}`,
      };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiKey) {
      return { error: "Apollo is not configured. Please add your API key." };
    }
    try {
      switch (toolName) {
        case "search_people": {
          const body = { page: 1 };
          if (args.keywords) body.q_keywords = args.keywords;
          if (args.title) body.person_titles = [args.title];
          const d = await this._apiRequest("POST", "/people/search", body);
          return {
            success: true,
            people: (d.people || []).map((p) => ({
              id: p.id,
              name: p.name,
              title: p.title,
              organization: p.organization?.name,
              email: p.email,
              linkedin: p.linkedin_url,
            })),
            total: d.pagination?.total_entries,
          };
        }
        case "get_person": {
          const d = await this._apiRequest("GET", `/people/${args.person_id}`);
          const p = d.person || d;
          return {
            success: true,
            person: {
              id: p.id,
              name: p.name,
              title: p.title,
              email: p.email,
              phone: p.sanitized_phone,
              organization: p.organization?.name,
              linkedin: p.linkedin_url,
            },
          };
        }
        case "search_organizations": {
          const d = await this._apiRequest("POST", "/organizations/search", {
            q_organization_name: args.org_name,
          });
          return {
            success: true,
            organizations: (d.organizations || []).map((o) => ({
              id: o.id,
              name: o.name,
              domain: o.website_url,
              industry: o.industry,
              employees: o.estimated_num_employees,
            })),
          };
        }
        case "enrich_person": {
          const d = await this._apiRequest("POST", "/people/match", {
            email: args.email,
          });
          const p = d.person || {};
          return {
            success: true,
            person: {
              id: p.id,
              name: p.name,
              title: p.title,
              email: p.email,
              organization: p.organization?.name,
              linkedin: p.linkedin_url,
              seniority: p.seniority,
            },
          };
        }
        case "enrich_organization": {
          const d = await this._apiRequest("POST", "/organizations/enrich", {
            domain: args.domain,
          });
          const o = d.organization || {};
          return {
            success: true,
            organization: {
              id: o.id,
              name: o.name,
              domain: o.website_url,
              industry: o.industry,
              employees: o.estimated_num_employees,
              founded: o.founded_year,
            },
          };
        }
        case "list_sequences": {
          const d = await this._apiRequest("GET", `/emailer_campaigns`);
          return {
            success: true,
            sequences: (d.emailer_campaigns || []).map((s) => ({
              id: s.id,
              name: s.name,
              active: s.active,
              contacts: s.active_contact_count,
            })),
          };
        }
        case "add_contact_to_sequence": {
          const d = await this._apiRequest("POST", `/emailer_campaigns/${args.sequence_id}/add_contact_ids`, {
            contact_ids: [args.contact_id],
          });
          return {
            success: true,
            message: `Contact ${args.contact_id} added to sequence ${args.sequence_id}.`,
            result: d,
          };
        }
        case "create_contact": {
          const body = {
            first_name: args.first_name,
            last_name: args.last_name,
            email: args.email,
          };
          if (args.organization_name) body.organization_name = args.organization_name;
          const d = await this._apiRequest("POST", "/contacts", body);
          const c = d.contact || {};
          return {
            success: true,
            contact: {
              id: c.id,
              name: `${c.first_name} ${c.last_name}`,
              email: c.email,
            },
            message: `Contact created: ${args.first_name} ${args.last_name}`,
          };
        }
        default:
          return { error: `Unknown Apollo tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Apollo error: ${e.message}` };
    }
  }
}

module.exports = ApolloConnector;
