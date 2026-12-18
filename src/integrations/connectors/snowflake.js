// ============================================
// YOYAI Snowflake Connector
// Cloud data platform — SQL API v2 (REST-based)
// Auth: Basic auth (username:password) + X-Snowflake-Authorization-Token-Type: BASIC
// API: https://{account}.snowflakecomputing.com/api/v2/statements
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SnowflakeConnector extends BaseConnector {
  constructor() {
    super("snowflake", {
      name: "Snowflake",
      category: "data",
      authType: "apikey",
      description: "Execute SQL queries, manage databases, tables and warehouses in Snowflake via SQL API v2.",
      requiredFields: [
        {
          key: "account",
          label: "Account Identifier",
          type: "text",
          placeholder: "xy12345.us-east-1",
          help: "Your Snowflake account identifier (e.g. xy12345.us-east-1). Found in the URL: {account}.snowflakecomputing.com",
        },
        {
          key: "username",
          label: "Username",
          type: "text",
          placeholder: "JOHN",
          help: "Your Snowflake login username.",
        },
        {
          key: "password",
          label: "Password",
          type: "password",
          placeholder: "••••••••",
          help: "Your Snowflake login password.",
        },
        {
          key: "warehouse",
          label: "Warehouse",
          type: "text",
          placeholder: "COMPUTE_WH",
          help: "Default virtual warehouse name (e.g. COMPUTE_WH).",
        },
        {
          key: "database",
          label: "Database",
          type: "text",
          placeholder: "MY_DB",
          help: "Default database name.",
        },
        {
          key: "schema",
          label: "Schema",
          type: "text",
          placeholder: "PUBLIC",
          help: "Default schema name (e.g. PUBLIC).",
          default: "PUBLIC",
        },
      ],
      tools: [
        {
          name: "execute_query",
          description: "Execute a SQL SELECT query on Snowflake.",
          parameters: {
            type: "object",
            properties: {
              sql: { type: "string", description: "SQL SELECT statement" },
              warehouse: {
                type: "string",
                description: "Override warehouse name",
              },
            },
            required: ["sql"],
          },
        },
        {
          name: "list_databases",
          description: "List all accessible Snowflake databases.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_tables",
          description: "List all tables in a database.",
          parameters: {
            type: "object",
            properties: {
              database: {
                type: "string",
                description: "Database name (defaults to configured database)",
              },
            },
            required: [],
          },
        },
        {
          name: "describe_table",
          description: "Describe the schema/columns of a table.",
          parameters: {
            type: "object",
            properties: {
              table: {
                type: "string",
                description: "Fully qualified table name e.g. DB.SCHEMA.TABLE or just TABLE",
              },
            },
            required: ["table"],
          },
        },
        {
          name: "get_query_result",
          description: "Retrieve results of an async query by statement handle.",
          parameters: {
            type: "object",
            properties: {
              statementHandle: {
                type: "string",
                description: "Statement handle returned from a previous execute_query call",
              },
            },
            required: ["statementHandle"],
          },
        },
        {
          name: "list_warehouses",
          description: "List all virtual warehouses in the account.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_warehouse_status",
          description: "Get the status of a specific virtual warehouse.",
          parameters: {
            type: "object",
            properties: {
              warehouse: { type: "string", description: "Warehouse name" },
            },
            required: ["warehouse"],
          },
        },
        {
          name: "run_dml",
          description: "Execute a DML statement (INSERT, UPDATE, DELETE).",
          parameters: {
            type: "object",
            properties: {
              sql: { type: "string", description: "DML SQL statement" },
              warehouse: {
                type: "string",
                description: "Override warehouse name",
              },
            },
            required: ["sql"],
          },
        },
      ],
    });
  }

  _authHeader() {
    const raw = `${this.credentials?.username || ""}:${this.credentials?.password || ""}`;
    return `Basic ${Buffer.from(raw).toString("base64")}`;
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const account = (this.credentials?.account || "").toLowerCase().trim();
      const hostname = `${account}.snowflakecomputing.com`;
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname,
        port: 443,
        path,
        method,
        headers: {
          Authorization: this._authHeader(),
          "X-Snowflake-Authorization-Token-Type": "BASIC",
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      if (method !== "GET" && post) opts.headers["Content-Length"] = Buffer.byteLength(post);
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401 || res.statusCode === 403)
              return reject(new Error("Snowflake auth failed. Check account/username/password."));
            if (res.statusCode === 422) return reject(new Error(json.message || "Snowflake SQL error"));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.error || `Snowflake API error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Snowflake API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(60000, () => {
        req.destroy();
        reject(new Error("Snowflake API timeout (60s)"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _statementBody(sql, warehouseOverride) {
    const wh = warehouseOverride || this.credentials?.warehouse || "";
    const db = this.credentials?.database || "";
    const sch = this.credentials?.schema || "PUBLIC";
    const body = { statement: sql, timeout: 60 };
    if (wh) body.warehouse = wh;
    if (db) body.database = db;
    if (sch) body.schema = sch;
    return body;
  }

  _parseResults(d) {
    const fields = (d.resultSetMetaData?.rowType || []).map((f) => f.name);
    const rawRows = d.data || [];
    const rows = rawRows.map((r) => {
      const obj = {};
      fields.forEach((f, i) => {
        obj[f] = r[i];
      });
      return obj;
    });
    return {
      fields,
      rows,
      rowCount: rows.length,
      statementHandle: d.statementHandle,
    };
  }

  async _runStatement(sql, warehouseOverride) {
    const d = await this._request("POST", "/api/v2/statements", this._statementBody(sql, warehouseOverride));
    return this._parseResults(d);
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.account)
        return {
          success: false,
          message: "Snowflake account identifier is required.",
        };
      if (!this.credentials?.username) return { success: false, message: "Snowflake username is required." };
      if (!this.credentials?.password) return { success: false, message: "Snowflake password is required." };
      const res = await this._runStatement("SELECT CURRENT_USER(), CURRENT_ACCOUNT(), CURRENT_WAREHOUSE()");
      const row = res.rows[0] || {};
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Snowflake connected. User: ${row["CURRENT_USER()"] || "?"} | Account: ${row["CURRENT_ACCOUNT()"] || "?"} | Warehouse: ${row["CURRENT_WAREHOUSE()"] || "?"}`,
      };
    } catch (e) {
      return { success: false, message: `Snowflake: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Snowflake is not connected." };
    try {
      switch (toolName) {
        case "execute_query": {
          return { success: true, ...(await this._runStatement(args.sql, args.warehouse)) };
        }
        case "list_databases": {
          const r = await this._runStatement("SHOW DATABASES");
          return {
            success: true,
            databases: r.rows.map((row) => ({
              name: row.name || row.NAME,
              origin: row.origin || row.ORIGIN,
              owner: row.owner || row.OWNER,
            })),
            total: r.rowCount,
          };
        }
        case "list_tables": {
          const db = args.database || this.credentials?.database || "";
          const sql = db ? `SHOW TABLES IN DATABASE ${db}` : "SHOW TABLES";
          const r = await this._runStatement(sql);
          return {
            success: true,
            tables: r.rows.map((row) => ({
              name: row.name || row.NAME,
              databaseName: row.database_name || row.DATABASE_NAME,
              schemaName: row.schema_name || row.SCHEMA_NAME,
              tableType: row.kind || row.KIND,
            })),
            total: r.rowCount,
          };
        }
        case "describe_table": {
          const r = await this._runStatement(`DESCRIBE TABLE ${args.table}`);
          return {
            success: true,
            table: args.table,
            columns: r.rows.map((row) => ({
              name: row.name || row.NAME,
              type: row.type || row.TYPE,
              nullable: row["null?"] || row["NULL?"],
              default: row.default || row.DEFAULT,
            })),
            total: r.rowCount,
          };
        }
        case "get_query_result": {
          const d = await this._request("GET", `/api/v2/statements/${args.statementHandle}`);
          return { success: true, ...this._parseResults(d), status: d.status };
        }
        case "list_warehouses": {
          const r = await this._runStatement("SHOW WAREHOUSES");
          return {
            success: true,
            warehouses: r.rows.map((row) => ({
              name: row.name || row.NAME,
              state: row.state || row.STATE,
              size: row.size || row.SIZE,
              type: row.type || row.TYPE,
            })),
            total: r.rowCount,
          };
        }
        case "get_warehouse_status": {
          const r = await this._runStatement(`SHOW WAREHOUSES LIKE '${args.warehouse}'`);
          const wh = r.rows[0] || {};
          return {
            success: true,
            warehouse: {
              name: wh.name || wh.NAME,
              state: wh.state || wh.STATE,
              size: wh.size || wh.SIZE,
              running: wh.running || wh.RUNNING,
              queued: wh.queued || wh.QUEUED,
            },
          };
        }
        case "run_dml": {
          const d = await this._request("POST", "/api/v2/statements", this._statementBody(args.sql, args.warehouse));
          return {
            success: true,
            statementHandle: d.statementHandle,
            rowsAffected: d.data?.[0]?.[0] || 0,
            message: "DML executed successfully.",
          };
        }
        default:
          return { error: `Unknown Snowflake tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Snowflake error: ${e.message}` };
    }
  }
}

module.exports = SnowflakeConnector;
