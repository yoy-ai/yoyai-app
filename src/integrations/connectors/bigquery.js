// ============================================
// YOYAI Google BigQuery Connector
// Serverless data warehouse — run SQL at scale
// Auth: OAuth Access Token or Service Account
// API: https://cloud.google.com/bigquery/docs/reference/rest
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class BigQueryConnector extends BaseConnector {
  constructor() {
    super("bigquery", {
      name: "Google BigQuery",
      category: "data",
      authType: "apikey",
      description: "Run SQL queries, list datasets/tables and insert data into Google BigQuery.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "ya29.xxx...",
          help: "OAuth 2.0 access token with bigquery.readonly + bigquery.insertdata scopes. Or use gcloud auth print-access-token.",
        },
        {
          key: "projectId",
          label: "Project ID",
          type: "text",
          placeholder: "my-gcp-project",
          help: "Your Google Cloud project ID (visible in GCP Console header).",
        },
      ],
      tools: [
        {
          name: "run_query",
          description: "Run a synchronous SQL query on BigQuery.",
          parameters: {
            type: "object",
            properties: {
              sql: { type: "string" },
              timeoutMs: { type: "number", default: 30000 },
              maxResults: { type: "number", default: 100 },
              datasetId: {
                type: "string",
                description: "Default dataset for unqualified table names",
              },
            },
            required: ["sql"],
          },
        },
        {
          name: "list_datasets",
          description: "List all datasets in the project.",
          parameters: {
            type: "object",
            properties: { maxResults: { type: "number", default: 50 } },
            required: [],
          },
        },
        {
          name: "list_tables",
          description: "List all tables in a dataset.",
          parameters: {
            type: "object",
            properties: {
              datasetId: { type: "string" },
              maxResults: { type: "number", default: 50 },
            },
            required: ["datasetId"],
          },
        },
        {
          name: "get_table",
          description: "Get schema and metadata for a table.",
          parameters: {
            type: "object",
            properties: {
              datasetId: { type: "string" },
              tableId: { type: "string" },
            },
            required: ["datasetId", "tableId"],
          },
        },
        {
          name: "insert_rows",
          description: "Insert rows into a BigQuery table (streaming insert).",
          parameters: {
            type: "object",
            properties: {
              datasetId: { type: "string" },
              tableId: { type: "string" },
              rows: { type: "array", description: "Array of row objects" },
            },
            required: ["datasetId", "tableId", "rows"],
          },
        },
        {
          name: "create_table",
          description: "Create a new table with a schema definition.",
          parameters: {
            type: "object",
            properties: {
              datasetId: { type: "string" },
              tableId: { type: "string" },
              schema: {
                type: "array",
                description: "Array of {name, type, mode} field objects",
              },
            },
            required: ["datasetId", "tableId", "schema"],
          },
        },
        {
          name: "list_jobs",
          description: "List recent BigQuery jobs.",
          parameters: {
            type: "object",
            properties: {
              maxResults: { type: "number", default: 20 },
              stateFilter: {
                type: "string",
                enum: ["done", "pending", "running"],
              },
            },
            required: [],
          },
        },
        {
          name: "get_job",
          description: "Get status and statistics of a specific job.",
          parameters: {
            type: "object",
            properties: {
              jobId: { type: "string" },
              location: { type: "string", default: "US" },
            },
            required: ["jobId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "bigquery.googleapis.com",
        port: 443,
        path,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid or expired access token."));
            if (res.statusCode === 403) return reject(new Error("Insufficient permissions. Check BigQuery IAM roles."));
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || `BigQuery error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid BigQuery API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(60000, () => {
        req.destroy();
        reject(new Error("BigQuery API timeout (60s)"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _proj() {
    return this.credentials?.projectId || "";
  }

  _rowsToObjects(schema, rows) {
    if (!rows || !schema) return [];
    return rows.map((row) => {
      const obj = {};
      (row.f || []).forEach((cell, i) => {
        obj[schema[i].name] = cell.v;
      });
      return obj;
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      if (!this.credentials?.projectId) return { success: false, message: "Project ID is required." };
      const d = await this._request("GET", `/bigquery/v2/projects/${this._proj()}/datasets?maxResults=1`);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `BigQuery connected: project "${this._proj()}". ${d.datasets?.length ? "Datasets found." : "No datasets yet."}`,
      };
    } catch (e) {
      return { success: false, message: `BigQuery: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "BigQuery is not connected." };
    const proj = this._proj();
    try {
      switch (toolName) {
        case "run_query": {
          const body = {
            query: args.sql,
            timeoutMs: args.timeoutMs || 30000,
            maxResults: args.maxResults || 100,
            useLegacySql: false,
            location: "US",
          };
          if (args.datasetId)
            body.defaultDataset = {
              projectId: proj,
              datasetId: args.datasetId,
            };
          const d = await this._request("POST", `/bigquery/v2/projects/${proj}/queries`, body);
          if (!d.jobComplete)
            return {
              success: true,
              jobComplete: false,
              jobId: d.jobReference?.jobId,
              message: "Query is still running. Use get_job to check status.",
            };
          const schema = d.schema?.fields || [];
          return {
            success: true,
            rows: this._rowsToObjects(schema, d.rows),
            rowCount: parseInt(d.totalRows || 0, 10),
            bytesProcessed: d.statistics?.totalBytesProcessed,
            cacheHit: d.cacheHit,
          };
        }
        case "list_datasets": {
          const d = await this._request(
            "GET",
            `/bigquery/v2/projects/${proj}/datasets?maxResults=${args.maxResults || 50}`,
          );
          return {
            success: true,
            datasets: (d.datasets || []).map((ds) => ({
              id: ds.datasetReference?.datasetId,
              location: ds.location,
              friendly: ds.friendlyName,
            })),
          };
        }
        case "list_tables": {
          const d = await this._request(
            "GET",
            `/bigquery/v2/projects/${proj}/datasets/${args.datasetId}/tables?maxResults=${args.maxResults || 50}`,
          );
          return {
            success: true,
            tables: (d.tables || []).map((t) => ({
              id: t.tableReference?.tableId,
              type: t.type,
              created: t.creationTime,
            })),
          };
        }
        case "get_table": {
          const d = await this._request(
            "GET",
            `/bigquery/v2/projects/${proj}/datasets/${args.datasetId}/tables/${args.tableId}`,
          );
          return {
            success: true,
            table: {
              id: d.id,
              rows: d.numRows,
              bytes: d.numBytes,
              created: d.creationTime,
              schema: d.schema?.fields?.map((f) => ({
                name: f.name,
                type: f.type,
                mode: f.mode,
              })),
            },
          };
        }
        case "insert_rows": {
          const rows = (args.rows || []).map((r) => ({
            insertId: String(Date.now() + Math.random()),
            json: r,
          }));
          const d = await this._request(
            "POST",
            `/bigquery/v2/projects/${proj}/datasets/${args.datasetId}/tables/${args.tableId}/insertAll`,
            { rows },
          );
          const errors = d.insertErrors || [];
          return {
            success: errors.length === 0,
            inserted: args.rows.length - errors.length,
            errors: errors.length,
            details: errors.slice(0, 3),
          };
        }
        case "create_table": {
          const body = {
            tableReference: {
              projectId: proj,
              datasetId: args.datasetId,
              tableId: args.tableId,
            },
            schema: { fields: args.schema },
          };
          const d = await this._request(
            "POST",
            `/bigquery/v2/projects/${proj}/datasets/${args.datasetId}/tables`,
            body,
          );
          return {
            success: true,
            tableId: d.tableReference?.tableId,
            message: `Table ${args.tableId} created in ${args.datasetId}.`,
          };
        }
        case "list_jobs": {
          let q = `/bigquery/v2/projects/${proj}/jobs?maxResults=${args.maxResults || 20}&projection=minimal`;
          if (args.stateFilter) q += `&stateFilter=${args.stateFilter}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            jobs: (d.jobs || []).map((j) => ({
              id: j.id,
              status: j.status?.state,
              type: j.configuration?.jobType,
              created: j.statistics?.creationTime,
              error: j.status?.errorResult?.message,
            })),
          };
        }
        case "get_job": {
          const d = await this._request(
            "GET",
            `/bigquery/v2/projects/${proj}/jobs/${args.jobId}?location=${args.location || "US"}`,
          );
          return {
            success: true,
            job: {
              id: d.id,
              status: d.status?.state,
              type: d.configuration?.jobType,
              bytesProcessed: d.statistics?.totalBytesProcessed,
              duration: d.statistics?.endTime
                ? parseInt(d.statistics.endTime, 10) - parseInt(d.statistics.startTime, 10)
                : null,
              error: d.status?.errorResult?.message,
            },
          };
        }
        default:
          return { error: `Unknown BigQuery tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `BigQuery error: ${e.message}` };
    }
  }
}

module.exports = BigQueryConnector;
