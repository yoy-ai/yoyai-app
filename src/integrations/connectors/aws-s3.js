// ============================================
// YOYAI AWS S3 Connector
// Object storage — the backbone of the internet
// Auth: Access Key ID + Secret Access Key
// API: AWS REST API (SigV4 signed) — no SDK needed
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const http = require("http");
const crypto = require("crypto");
const path = require("path");
const boundary = require("../../runtime/util/boundary-fs");

class AWSS3Connector extends BaseConnector {
  constructor() {
    super("aws-s3", {
      name: "AWS S3",
      category: "storage",
      authType: "apikey",
      description: "List buckets, read and write files, manage objects and get presigned URLs in Amazon S3.",
      requiredFields: [
        {
          key: "accessKeyId",
          label: "Access Key ID",
          type: "text",
          placeholder: "AKIAIOSFODNN7EXAMPLE",
          help: "AWS Console → IAM → Users → Your User → Security Credentials → Create Access Key",
        },
        {
          key: "secretAccessKey",
          label: "Secret Access Key",
          type: "password",
          placeholder: "wJalrXUtnFEMI...",
          help: "The secret key shown when you created the Access Key (save it; it is only shown once)",
        },
        {
          key: "region",
          label: "Region",
          type: "text",
          placeholder: "ap-southeast-2",
          help: "AWS region for your S3 bucket (e.g. ap-southeast-2, us-east-1)",
        },
        {
          key: "defaultBucket",
          label: "Default Bucket",
          type: "text",
          placeholder: "my-bucket",
          help: "Default S3 bucket name (can be overridden per request)",
        },
      ],
      tools: [
        {
          name: "list_buckets",
          description: "List all S3 buckets in your account.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_objects",
          description: "List files in a bucket/prefix.",
          parameters: {
            type: "object",
            properties: {
              bucket: { type: "string" },
              prefix: {
                type: "string",
                description: "Folder prefix (e.g. images/)",
              },
              maxKeys: { type: "number", default: 100 },
            },
            required: [],
          },
        },
        {
          name: "get_object_info",
          description: "Get metadata (size, type, modified) for an object.",
          parameters: {
            type: "object",
            properties: { bucket: { type: "string" }, key: { type: "string" } },
            required: ["key"],
          },
        },
        {
          name: "upload_text",
          description: "Upload a text string as a file to S3.",
          parameters: {
            type: "object",
            properties: {
              bucket: { type: "string" },
              key: { type: "string", description: "File path/name in bucket" },
              content: { type: "string" },
              contentType: { type: "string", default: "text/plain" },
            },
            required: ["key", "content"],
          },
        },
        {
          name: "upload_local",
          description: "Upload a local file from disk to S3.",
          parameters: {
            type: "object",
            properties: {
              bucket: { type: "string" },
              key: { type: "string" },
              localPath: { type: "string" },
            },
            required: ["key", "localPath"],
          },
        },
        {
          name: "delete_object",
          description: "Delete an object from S3.",
          parameters: {
            type: "object",
            properties: { bucket: { type: "string" }, key: { type: "string" } },
            required: ["key"],
          },
        },
        {
          name: "get_presigned_url",
          description: "Generate a presigned URL for temporary public access to an object.",
          parameters: {
            type: "object",
            properties: {
              bucket: { type: "string" },
              key: { type: "string" },
              expiresIn: {
                type: "number",
                default: 3600,
                description: "URL validity in seconds",
              },
            },
            required: ["key"],
          },
        },
        {
          name: "copy_object",
          description: "Copy an object within or between buckets.",
          parameters: {
            type: "object",
            properties: {
              sourceBucket: { type: "string" },
              sourceKey: { type: "string" },
              destBucket: { type: "string" },
              destKey: { type: "string" },
            },
            required: ["sourceKey", "destKey"],
          },
        },
      ],
    });
  }

  _region() {
    return this.credentials?.region || "us-east-1";
  }
  _bucket(b) {
    return b || this.credentials?.defaultBucket || "";
  }

  _hmac(key, data) {
    return crypto.createHmac("sha256", key).update(data).digest();
  }
  _hash(data) {
    return crypto.createHash("sha256").update(data).digest("hex");
  }

  _signingKey(dateStamp) {
    const c = this.credentials;
    const kDate = this._hmac(`AWS4${c.secretAccessKey}`, dateStamp);
    const kRegion = this._hmac(kDate, this._region());
    const kService = this._hmac(kRegion, "s3");
    return this._hmac(kService, "aws4_request");
  }

  _sign(method, bucket, key, queryParams, headers, payload, amzDate, dateStamp) {
    const host = bucket ? `${bucket}.s3.${this._region()}.amazonaws.com` : `s3.${this._region()}.amazonaws.com`;
    const canonPath = `/${key || ""}`;
    const canonQuery = queryParams;
    const signedHeaders = Object.keys(headers).sort().join(";");
    const canonHeaders = Object.keys(headers)
      .sort()
      .map((k) => `${k}:${headers[k]}\n`)
      .join("");
    const payloadHash = this._hash(payload);
    const canonReq = [method, canonPath, canonQuery, canonHeaders, signedHeaders, payloadHash].join("\n");
    const scope = `${dateStamp}/${this._region()}/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${this._hash(canonReq)}`;
    const sig = this._hmac(this._signingKey(dateStamp), stringToSign).toString("hex");
    return { host, sig, signedHeaders, scope, payloadHash };
  }

  _makeHeaders(method, bucket, key, query = "", payload = "", contentType = "application/xml") {
    const now = new Date();
    const amzDate =
      now
        .toISOString()
        .replace(/[:-]|\.\d{3}/g, "")
        .slice(0, 16) + "Z";
    const dateStamp = amzDate.slice(0, 8);
    const headers = {
      host: bucket ? `${bucket}.s3.${this._region()}.amazonaws.com` : `s3.${this._region()}.amazonaws.com`,
      "x-amz-date": amzDate,
      "x-amz-content-sha256": this._hash(payload),
    };
    if (contentType && method !== "GET" && method !== "HEAD" && method !== "DELETE")
      headers["content-type"] = contentType;
    const { host, sig, signedHeaders, scope } = this._sign(
      method,
      bucket,
      key,
      query,
      headers,
      payload,
      amzDate,
      dateStamp,
    );
    const auth = `AWS4-HMAC-SHA256 Credential=${this.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`;
    return { ...headers, Authorization: auth };
  }

  _s3Request(method, bucket, key, query = "", payload = Buffer.from(""), contentType = "application/xml") {
    return new Promise((resolve, reject) => {
      const host = bucket ? `${bucket}.s3.${this._region()}.amazonaws.com` : `s3.${this._region()}.amazonaws.com`;
      const hdrs = this._makeHeaders(method, bucket, key, query, payload, contentType); // INTEGR-03 fix: keep Buffer — toString() corrupts binary SigV4 hash
      const fullPath = `/${key || ""}${query ? `?${query}` : ""}`;
      const opts = {
        hostname: host,
        port: 443,
        path: fullPath,
        method,
        headers: hdrs,
      };
      const req = https.request(opts, (res) => {
        let data = Buffer.alloc(0);
        res.on("data", (c) => {
          data = Buffer.concat([data, c]);
        });
        res.on("end", () => {
          const body = data.toString();
          if (res.statusCode === 404) return reject(new Error("Object or bucket not found."));
          if (res.statusCode === 403) return reject(new Error("Access denied. Check IAM permissions for S3."));
          if (res.statusCode >= 400) {
            const match = body.match(/<Message>([^<]+)<\/Message>/);
            return reject(new Error(match ? match[1] : `S3 error ${res.statusCode}`));
          }
          resolve({ body, headers: res.headers, statusCode: res.statusCode });
        });
      });
      req.on("error", reject);
      req.setTimeout(30000, () => {
        req.destroy();
        reject(new Error("AWS S3 request timeout"));
      });
      if (payload.length) req.write(payload);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const c = this.credentials;
      if (!c?.accessKeyId || !c?.secretAccessKey)
        return {
          success: false,
          message: "Access Key ID and Secret Access Key are required.",
        };
      if (!c?.region) return { success: false, message: "Region is required." };
      const d = await this._s3Request("GET", "", "", "");
      const buckets = [...d.body.matchAll(/<Name>([^<]+)<\/Name>/g)].map((m) => m[1]);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `AWS S3 connected. ${buckets.length} bucket(s) found: ${buckets.slice(0, 3).join(", ")}${buckets.length > 3 ? "..." : ""}`,
      };
    } catch (e) {
      return { success: false, message: `AWS S3: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "AWS S3 is not connected." };
    try {
      switch (toolName) {
        case "list_buckets": {
          const d = await this._s3Request("GET", "", "", "");
          const buckets = [...d.body.matchAll(/<Name>([^<]+)<\/Name>/g)].map((m) => m[1]);
          return { success: true, buckets };
        }
        case "list_objects": {
          const bucket = this._bucket(args.bucket);
          if (!bucket) return { error: "Bucket name is required." };
          let q = `list-type=2&max-keys=${args.maxKeys || 100}`;
          if (args.prefix) q += `&prefix=${encodeURIComponent(args.prefix)}`;
          const d = await this._s3Request("GET", bucket, "", q);
          const objs = [...d.body.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
          return { success: true, bucket, objects: objs, count: objs.length };
        }
        case "get_object_info": {
          const bucket = this._bucket(args.bucket);
          if (!bucket) return { error: "Bucket name is required." };
          const d = await this._s3Request("HEAD", bucket, args.key);
          return {
            success: true,
            key: args.key,
            size: parseInt(d.headers["content-length"] || 0, 10),
            contentType: d.headers["content-type"],
            lastModified: d.headers["last-modified"],
            etag: d.headers.etag,
          };
        }
        case "upload_text": {
          const bucket = this._bucket(args.bucket);
          if (!bucket) return { error: "Bucket name is required." };
          const payload = Buffer.from(args.content);
          await this._s3Request("PUT", bucket, args.key, "", payload, args.contentType || "text/plain");
          return {
            success: true,
            key: args.key,
            bucket,
            size: payload.length,
            url: `https://${bucket}.s3.${this._region()}.amazonaws.com/${args.key}`,
          };
        }
        case "upload_local": {
          const bucket = this._bucket(args.bucket);
          if (!bucket) return { error: "Bucket name is required." };
          if (!boundary.exists(args.localPath)) return { error: `File not found: ${args.localPath}` };
          const payload = boundary.read(args.localPath);
          const mime =
            {
              ".png": "image/png",
              ".jpg": "image/jpeg",
              ".pdf": "application/pdf",
              ".json": "application/json",
              ".txt": "text/plain",
            }[path.extname(args.localPath).toLowerCase()] || "application/octet-stream";
          await this._s3Request("PUT", bucket, args.key, "", payload, mime);
          return {
            success: true,
            key: args.key,
            bucket,
            size: payload.length,
            url: `https://${bucket}.s3.${this._region()}.amazonaws.com/${args.key}`,
          };
        }
        case "delete_object": {
          const bucket = this._bucket(args.bucket);
          if (!bucket) return { error: "Bucket name is required." };
          await this._s3Request("DELETE", bucket, args.key);
          return {
            success: true,
            message: `Object ${args.key} deleted from ${bucket}.`,
          };
        }
        case "get_presigned_url": {
          const bucket = this._bucket(args.bucket);
          if (!bucket) return { error: "Bucket name is required." };
          const exp = args.expiresIn || 3600;
          const now = new Date();
          const amzDate =
            now
              .toISOString()
              .replace(/[:-]|\.\d{3}/g, "")
              .slice(0, 16) + "Z";
          const dateStamp = amzDate.slice(0, 8);
          const host = `${bucket}.s3.${this._region()}.amazonaws.com`;
          const c = this.credentials;
          const scope = `${dateStamp}/${this._region()}/s3/aws4_request`;
          const cred = `${c.accessKeyId}/${scope}`;
          const q = `X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${encodeURIComponent(cred)}&X-Amz-Date=${amzDate}&X-Amz-Expires=${exp}&X-Amz-SignedHeaders=host`;
          const headers = { host };
          const canonReq = ["GET", `/${args.key}`, q, `host:${host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
          const sts = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${this._hash(canonReq)}`;
          const sig = this._hmac(this._signingKey(dateStamp), sts).toString("hex");
          const url = `https://${host}/${args.key}?${q}&X-Amz-Signature=${sig}`;
          return {
            success: true,
            url,
            expiresIn: exp,
            expiresAt: new Date(Date.now() + exp * 1000).toISOString(),
          };
        }
        case "copy_object": {
          const destBucket = this._bucket(args.destBucket);
          const srcBucket = this._bucket(args.sourceBucket);
          if (!destBucket || !srcBucket) return { error: "Source and destination buckets are required." };
          const srcHeader = `/${srcBucket}/${args.sourceKey}`;
          const extraHeaders = { "x-amz-copy-source": srcHeader };
          // For copy, use a simplified request
          const now = new Date();
          const amzDate =
            now
              .toISOString()
              .replace(/[:-]|\.\d{3}/g, "")
              .slice(0, 16) + "Z";
          const dateStamp = amzDate.slice(0, 8);
          const host = `${destBucket}.s3.${this._region()}.amazonaws.com`;
          const hdrs = {
            host: host,
            "x-amz-date": amzDate,
            "x-amz-copy-source": srcHeader,
            "x-amz-content-sha256": this._hash(""),
          };
          const signedHdrs = Object.keys(hdrs).sort().join(";");
          const canonReq = [
            "PUT",
            `/${args.destKey}`,
            "",
            Object.keys(hdrs)
              .sort()
              .map((k) => `${k}:${hdrs[k]}\n`)
              .join(""),
            signedHdrs,
            this._hash(""),
          ].join("\n");
          const scope = `${dateStamp}/${this._region()}/s3/aws4_request`;
          const sts = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${this._hash(canonReq)}`;
          const sig = this._hmac(this._signingKey(dateStamp), sts).toString("hex");
          hdrs.Authorization = `AWS4-HMAC-SHA256 Credential=${this.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHdrs}, Signature=${sig}`;
          await new Promise((resolve, reject) => {
            const req = https.request(
              {
                hostname: host,
                port: 443,
                path: `/${args.destKey}`,
                method: "PUT",
                headers: hdrs,
              },
              (res) => {
                let body = "";
                res.on("data", (c) => (body += c));
                res.on("end", () => {
                  if (res.statusCode >= 400) reject(new Error(`S3 copy error ${res.statusCode}`));
                  else resolve();
                });
              },
            );
            req.on("error", reject);
            // W53: http client has no default timeout; a stalled S3 peer hung the
            // awaited copy tool forever. 30s covers a large server-side copy.
            req.setTimeout(30000, () => {
              req.destroy();
              reject(new Error("S3 copy timeout"));
            });
            req.end();
          });
          return {
            success: true,
            message: `Copied ${srcBucket}/${args.sourceKey} → ${destBucket}/${args.destKey}`,
          };
        }
        default:
          return { error: `Unknown AWS S3 tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `AWS S3 error: ${e.message}` };
    }
  }
}

module.exports = AWSS3Connector;
