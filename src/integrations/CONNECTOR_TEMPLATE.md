# YOYAI Connector Template — For MiniMax Fleet

## How to build a new connector

Every connector follows the EXACT same pattern. Copy an existing connector and modify.

### File Location
`src/integrations/connectors/{id}.js`

### Structure
```javascript
const BaseConnector = require('../base-connector');
const https = require('https');  // Use Node built-in https — NO external npm packages

class {Name}Connector extends BaseConnector {
  constructor() {
    super('{id}', {
      name: '{Display Name}',
      category: '{category}',  // business, finance, ecommerce, social, devops, apps
      authType: '{authType}',  // apikey, oauth2, token, smtp
      description: '{What YOYAI can do with this integration}',
      requiredFields: [
        { key: '{field}', label: '{Label}', type: 'password|text|email|number', placeholder: '{hint}', help: '{How to get this value}' }
      ],
      tools: [
        {
          name: '{tool_name}',  // snake_case, NO integration prefix (base adds it automatically)
          description: '{What this tool does}',
          parameters: {
            type: 'object',
            properties: {
              // ... parameters the AI passes
            },
            required: ['{required_param}']
          }
        }
      ]
    });
  }

  // REQUIRED: Test if credentials work
  async testConnection() {
    try {
      if (!this.credentials?.{mainField}) {
        return { success: false, message: '{Main field} is required.' };
      }
      // Make a lightweight API call to verify
      const result = await this._apiRequest('GET', '{test-endpoint}');
      return { success: true, message: 'Connected!' };
    } catch (e) {
      return { success: false, message: `Connection failed: ${e.message}` };
    }
  }

  // REQUIRED: Route tool calls
  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.{mainField}) {
      return { error: '{Name} is not configured.' };
    }
    try {
      switch (toolName) {
        case '{tool_name}':
          return await this._{methodName}(args);
        default:
          return { error: `Unknown tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `{Name} error: ${e.message}` };
    }
  }

  // API helper — use Node https, NOT axios/node-fetch
  _apiRequest(method, endpoint, data = null) {
    return new Promise((resolve, reject) => {
      const options = {
        hostname: '{api.example.com}',
        path: `/v1/${endpoint}`,
        method: method,
        headers: {
          'Authorization': `Bearer ${this.credentials.apiKey}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        }
      };

      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          try {
            const json = JSON.parse(body);
            if (res.statusCode >= 400) {
              reject(new Error(json.message || json.error?.message || `HTTP ${res.statusCode}`));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error('Invalid API response'));
          }
        });
      });

      req.on('error', reject);
      req.setTimeout(15000, () => { req.destroy(); reject(new Error('API timeout')); });
      
      if (data && method !== 'GET') req.write(JSON.stringify(data));
      req.end();
    });
  }

  // Tool implementations
  async _{methodName}(args) {
    const result = await this._apiRequest('GET', '{endpoint}');
    return { success: true, data: result };
  }
}

module.exports = {Name}Connector;
```

## CRITICAL RULES

1. **Use ONLY Node.js built-in `https` module** — do NOT use axios, node-fetch, or any npm package for HTTP
2. **Extend BaseConnector** — always call `super('{id}', {...})` in constructor
3. **Tool names are snake_case** — base class auto-prefixes with `{id}_`
4. **Always implement `testConnection()`** — must make a real API call to verify
5. **Always implement `executeTool()`** — must switch on toolName and route to methods
6. **Always call `this.loadCredentials()`** at start of executeTool
7. **15 second timeout** on all API calls
8. **Return format**: `{ success: true, ... }` or `{ error: 'message' }`
9. **No console.error in normal flow** — only in catch blocks
10. **File name = integration id** (e.g., `stripe.js`, `xero.js`, `hubspot.js`)

## REFERENCE CONNECTORS (study these!)
- `gmail.js` — SMTP-based, uses nodemailer (exception: only email uses npm package)
- `stripe.js` — API key auth, REST API, multiple tools
- `google-calendar.js` — API key auth, Google APIs, read-only

## REGISTRATION
After creating the connector, add it to `manager.js`:
```javascript
const {Name}Connector = require('./connectors/{id}');
this.register(new {Name}Connector());
```

## TESTING
Run this to verify syntax:
```
node -e "const C = require('./src/integrations/connectors/{id}.js'); const c = new C(); console.log(c.getInfo())"
```
