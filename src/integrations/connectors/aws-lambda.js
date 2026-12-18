// ============================================
// YOYAI AWS Lambda Connector
// Serverless function invocation and management
// Auth: AWS Access Key + Secret (SigV4)
// API: https://docs.aws.amazon.com/lambda/latest/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const crypto = require("crypto");

// Single owner: 5 tools hand-copied this identical functionName parameter
// schema. Fresh object per call — no shared-reference mutation risk through
// manager.getTools() spread.
const _fnNameParams = () => ({
  type: "object",
  properties: { functionName: { type: "string" } },
  required: ["functionName"],
});

class AWSLambdaConnector extends BaseConnector {
  constructor() {
    super("aws-lambda", {
      name: "AWS Lambda",
      category: "developer",
      authType: "apikey",
      description: "Invoke, list, update and monitor AWS Lambda serverless functions.",
      requiredFields: [
        {
          key: "accessKeyId",
          label: "Access Key ID",
          type: "text",
          placeholder: "AKIAIOSFODNN7EXAMPLE",
          help: "AWS Console → IAM → Users → Security credentials → Create access key.",
        },
        {
          key: "secretAccessKey",
          label: "Secret Access Key",
          type: "password",
          placeholder: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
          help: "The secret key from your AWS access key pair.",
        },
        {
          key: "region",
          label: "AWS Region",
          type: "text",
          placeholder: "ap-southeast-2",
          help: "e.g. us-east-1, ap-southeast-2, eu-west-1",
        },
      ],
      tools: [
        {
          name: "list_functions",
          description: "List all Lambda functions.",
          parameters: {
            type: "object",
            properties: { maxItems: { type: "number", default: 50 } },
            required: [],
          },
        },
        {
          name: "get_function",
          description: "Get configuration and code details of a function.",
          parameters: _fnNameParams(),
        },
        {
          name: "invoke",
          description: "Invoke a Lambda function and return the result.",
          parameters: {
            type: "object",
            properties: {
              functionName: { type: "string" },
              payload: {
                type: "object",
                description: "JSON payload to pass to the function",
              },
              invocationType: {
                type: "string",
                enum: ["RequestResponse", "Event", "DryRun"],
                default: "RequestResponse",
              },
            },
            required: ["functionName"],
          },
        },
        {
          name: "list_aliases",
          description: "List aliases for a Lambda function.",
          parameters: _fnNameParams(),
        },
        {
          name: "get_policy",
          description: "Get the resource-based policy for a function.",
          parameters: _fnNameParams(),
        },
        {
          name: "list_event_sources",
          description: "List event source mappings (triggers) for a function.",
          parameters: _fnNameParams(),
        },
        {
          name: "get_function_config",
          description: "Get function runtime, memory, timeout and environment.",
          parameters: _fnNameParams(),
        },
        {
          name: "list_layers",
          description: "List available Lambda layers in the region.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _region() {
    return this.credentials?.region || "us-east-1";
  }
  _host() {
    return `lambda.${this._region()}.amazonaws.com`;
  }

  _sign(method, path, body, service, region, date, datetime) {
    const bodyHash = crypto
      .createHash("sha256")
      .update(body || "")
      .digest("hex");
    const headers = {
      host: this._host(),
      "x-amz-date": datetime,
      "x-amz-content-sha256": bodyHash,
    };
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonicalHeaders = `host:${headers.host}\nx-amz-content-sha256:${bodyHash}\nx-amz-date:${datetime}\n`;
    const canonicalRequest = [method, path, "", canonicalHeaders, signedHeaders, bodyHash].join("\n");
    const scope = `${date}/${region}/${service}/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      datetime,
      scope,
      crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
    ].join("\n");
    const kDate = crypto.createHmac("sha256", `AWS4${this.credentials.secretAccessKey}`).update(date).digest();
    const kRegion = crypto.createHmac("sha256", kDate).update(region).digest();
    const kService = crypto.createHmac("sha256", kRegion).update(service).digest();
    const kSigning = crypto.createHmac("sha256", kService).update("aws4_request").digest();
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
    const authHeader = `AWS4-HMAC-SHA256 Credential=${this.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return { authorization: authHeader, ...headers };
  }

  _request(method, path, body = null, contentType = "application/json") {
    return new Promise((resolve, reject) => {
      const bodyStr = body ? JSON.stringify(body) : "";
      const now = new Date();
      const datetime =
        now
          .toISOString()
          .replace(/[:-]|\.\d{3}/g, "")
          .slice(0, 15) + "Z";
      const date = datetime.slice(0, 8);
      const region = this._region();
      const hdrs = this._sign(method, path, bodyStr, "lambda", region, date, datetime);
      const opts = {
        hostname: this._host(),
        port: 443,
        path,
        method,
        headers: {
          ...hdrs,
          "Content-Type": contentType,
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = data ? JSON.parse(data) : {};
            if (res.statusCode === 403) return reject(new Error("Access denied. Check IAM permissions for Lambda."));
            if (res.statusCode >= 400)
              return reject(new Error(json.Message || json.message || `Lambda error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Lambda API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(30000, () => {
        req.destroy();
        reject(new Error("Lambda API timeout"));
      });
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessKeyId || !this.credentials?.secretAccessKey)
        return {
          success: false,
          message: "Access Key ID and Secret Access Key are required.",
        };
      const d = await this._request("GET", "/2015-03-31/functions?MaxItems=1");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `AWS Lambda connected (${this._region()}). Functions found: ${d.Functions?.length >= 0 ? "yes" : "unknown"}`,
      };
    } catch (e) {
      return { success: false, message: `AWS Lambda: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "AWS Lambda is not connected." };
    try {
      switch (toolName) {
        case "list_functions": {
          const d = await this._request("GET", `/2015-03-31/functions?MaxItems=${args.maxItems || 50}`);
          return {
            success: true,
            functions: (d.Functions || []).map((f) => ({
              name: f.FunctionName,
              runtime: f.Runtime,
              memory: f.MemorySize,
              timeout: f.Timeout,
              lastModified: f.LastModified,
              state: f.State,
            })),
          };
        }
        case "get_function": {
          const d = await this._request("GET", `/2015-03-31/functions/${encodeURIComponent(args.functionName)}`);
          const c = d.Configuration;
          return {
            success: true,
            function: {
              name: c.FunctionName,
              arn: c.FunctionArn,
              runtime: c.Runtime,
              handler: c.Handler,
              memory: c.MemorySize,
              timeout: c.Timeout,
              description: c.Description,
              state: c.State,
              lastModified: c.LastModified,
            },
          };
        }
        case "invoke": {
          const payload = args.payload ? Buffer.from(JSON.stringify(args.payload)).toString("base64") : undefined;
          const d = await this._request(
            "POST",
            `/2015-03-31/functions/${encodeURIComponent(args.functionName)}/invocations`,
            args.payload || {},
          );
          return {
            success: true,
            functionName: args.functionName,
            statusCode: d.StatusCode || 200,
            result: d,
          };
        }
        case "list_aliases": {
          const d = await this._request(
            "GET",
            `/2015-03-31/functions/${encodeURIComponent(args.functionName)}/aliases`,
          );
          return {
            success: true,
            aliases: (d.Aliases || []).map((a) => ({
              name: a.Name,
              version: a.FunctionVersion,
              description: a.Description,
            })),
          };
        }
        case "get_policy": {
          const d = await this._request("GET", `/2015-03-31/functions/${encodeURIComponent(args.functionName)}/policy`);
          try {
            return { success: true, policy: JSON.parse(d.Policy) };
          } catch {
            return { success: true, policy: d.Policy };
          }
        }
        case "list_event_sources": {
          const d = await this._request(
            "GET",
            `/2015-03-31/event-source-mappings?FunctionName=${encodeURIComponent(args.functionName)}`,
          );
          return {
            success: true,
            eventSources: (d.EventSourceMappings || []).map((e) => ({
              uuid: e.UUID,
              source: e.EventSourceArn,
              state: e.State,
              startingPosition: e.StartingPosition,
            })),
          };
        }
        case "get_function_config": {
          const d = await this._request(
            "GET",
            `/2015-03-31/functions/${encodeURIComponent(args.functionName)}/configuration`,
          );
          return {
            success: true,
            config: {
              name: d.FunctionName,
              runtime: d.Runtime,
              memory: d.MemorySize,
              timeout: d.Timeout,
              environment: d.Environment?.Variables ? Object.keys(d.Environment.Variables) : [],
              layers: d.Layers?.map((l) => l.Arn),
            },
          };
        }
        case "list_layers": {
          const d = await this._request("GET", "/2015-03-31/layers");
          return {
            success: true,
            layers: (d.Layers || []).map((l) => ({
              name: l.LayerName,
              arn: l.LatestMatchingVersion?.LayerVersionArn,
              description: l.LatestMatchingVersion?.Description,
            })),
          };
        }
        default:
          return { error: `Unknown AWS Lambda tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `AWS Lambda error: ${e.message}` };
    }
  }
}

module.exports = AWSLambdaConnector;
