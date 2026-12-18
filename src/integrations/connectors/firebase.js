// ============================================
// YOYAI Firebase Connector
// Firestore + Realtime Database + Auth
// Auth: Service Account JSON key
// API: Firebase REST API (no Admin SDK needed)
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class FirebaseConnector extends BaseConnector {
  constructor() {
    super("firebase", {
      name: "Firebase",
      category: "storage",
      authType: "apikey",
      description: "Read and write Firestore documents, Realtime Database paths, and query Firebase Auth users.",
      requiredFields: [
        {
          key: "projectId",
          label: "Project ID",
          type: "text",
          placeholder: "my-project-12345",
          help: "Firebase Console → Project Settings → General → Project ID",
        },
        {
          key: "apiKey",
          label: "Web API Key",
          type: "password",
          placeholder: "AIzaSy...",
          help: "Firebase Console → Project Settings → General → Web API Key. Used for Realtime Database access.",
        },
        {
          key: "serviceKey",
          label: "Service Account JSON",
          type: "password",
          placeholder: '{"type":"service_account",...}',
          help: "Firebase Console → Project Settings → Service Accounts → Generate New Private Key. Paste the full JSON here. Used for Firestore admin access.",
        },
      ],
      tools: [
        {
          name: "firestore_get",
          description: "Get a Firestore document.",
          parameters: {
            type: "object",
            properties: {
              collection: { type: "string" },
              documentId: { type: "string" },
            },
            required: ["collection", "documentId"],
          },
        },
        {
          name: "firestore_list",
          description: "List documents in a Firestore collection.",
          parameters: {
            type: "object",
            properties: {
              collection: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: ["collection"],
          },
        },
        {
          name: "firestore_set",
          description: "Create or overwrite a Firestore document.",
          parameters: {
            type: "object",
            properties: {
              collection: { type: "string" },
              documentId: { type: "string" },
              data: { type: "object" },
            },
            required: ["collection", "documentId", "data"],
          },
        },
        {
          name: "firestore_update",
          description: "Partially update a Firestore document.",
          parameters: {
            type: "object",
            properties: {
              collection: { type: "string" },
              documentId: { type: "string" },
              fields: { type: "object" },
            },
            required: ["collection", "documentId", "fields"],
          },
        },
        {
          name: "firestore_delete",
          description: "Delete a Firestore document.",
          parameters: {
            type: "object",
            properties: {
              collection: { type: "string" },
              documentId: { type: "string" },
            },
            required: ["collection", "documentId"],
          },
        },
        {
          name: "rtdb_get",
          description: "Read a Realtime Database path.",
          parameters: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "Database path e.g. /users/abc",
              },
            },
            required: ["path"],
          },
        },
        {
          name: "rtdb_set",
          description: "Write data to a Realtime Database path.",
          parameters: {
            type: "object",
            properties: { path: { type: "string" }, data: { type: "object" } },
            required: ["path", "data"],
          },
        },
        {
          name: "rtdb_delete",
          description: "Delete a Realtime Database path.",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });
    this._firestoreToken = null;
    this._tokenExpiry = 0;
  }

  async _getFirestoreToken() {
    if (this._firestoreToken && Date.now() < this._tokenExpiry) return this._firestoreToken;
    try {
      const svc = JSON.parse(this.credentials.serviceKey);
      const now = Math.floor(Date.now() / 1000);
      const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
      const payload = Buffer.from(
        JSON.stringify({
          iss: svc.client_email,
          sub: svc.client_email,
          aud: "https://oauth2.googleapis.com/token",
          iat: now,
          exp: now + 3600,
          scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase",
        }),
      ).toString("base64url");
      const unsigned = `${header}.${payload}`;
      const crypto = require("crypto");
      const sign = crypto.createSign("RSA-SHA256");
      sign.update(unsigned);
      const sig = sign.sign(svc.private_key, "base64url");
      const jwt = `${unsigned}.${sig}`;
      const token = await this._exchangeJWT(jwt);
      this._firestoreToken = token;
      this._tokenExpiry = (now + 3500) * 1000;
      return token;
    } catch (e) {
      throw new Error(`Firebase JWT error: ${e.message}`);
    }
  }

  _exchangeJWT(jwt) {
    return new Promise((resolve, reject) => {
      const post = `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(jwt)}`;
      const opts = {
        hostname: "oauth2.googleapis.com",
        port: 443,
        path: "/token",
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          // W51: a non-JSON body (HTML error page, captcha, proxy block, truncated
          // response) must NOT throw inside this event callback. A throw here does not
          // reject the promise: it dies as an uncaughtException (main.js:1010) and this
          // OAuth flow hangs forever with no error surfaced.
          let json;
          try {
            json = JSON.parse(data);
          } catch (e) {
            return reject(
              new Error(
                `Token endpoint returned non-JSON (HTTP ${res.statusCode}): ${String(data).slice(0, 200)}`,
              ),
            );
          }
          if (json.error) return reject(new Error(json.error_description || json.error));
          resolve(json.access_token);
        });
      });
      req.on("error", reject);
      // W53: W51 fixed the non-JSON body crash here, but a stalled token endpoint
      // still hung the awaited OAuth flow forever with zero error surfaced.
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Firebase token endpoint timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  _firestoreRequest(method, path, body = null) {
    // biome-ignore lint/suspicious/noAsyncPromiseExecutor: requires await inside executor; refactor is a larger change — eslint-disable in place
    return new Promise(async (resolve, reject) => {
      try {
        const token = await this._getFirestoreToken();
        const post = body ? JSON.stringify(body) : "";
        const proj = this.credentials.projectId;
        const opts = {
          hostname: "firestore.googleapis.com",
          port: 443,
          path: `/v1/projects/${proj}/databases/(default)/documents${path}`,
          method,
          headers: {
            Authorization: `Bearer ${token}`,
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
              if (res.statusCode === 404) return reject(new Error("Document not found."));
              if (res.statusCode >= 400)
                return reject(new Error(json.error?.message || `Firestore error ${res.statusCode}`));
              resolve(json);
            } catch (e) {
              reject(new Error("Invalid Firestore response"));
            }
          });
        });
        req.on("error", reject);
        req.setTimeout(15000, () => {
          req.destroy();
          reject(new Error("Firestore timeout"));
        });
        if (post) req.write(post);
        req.end();
      } catch (e) {
        reject(e);
      }
    });
  }

  _rtdbRequest(method, dbPath, data = null) {
    return new Promise((resolve, reject) => {
      const proj = this.credentials.projectId;
      const key = this.credentials.apiKey;
      const post = data ? JSON.stringify(data) : "";
      const safePath = dbPath.startsWith("/") ? dbPath : `/${dbPath}`;
      const opts = {
        hostname: `${proj}-default-rtdb.firebaseio.com`,
        port: 443,
        path: `${safePath}.json?auth=${key}`,
        method,
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve(null);
            const json = JSON.parse(data);
            if (json?.error) return reject(new Error(json.error));
            if (res.statusCode >= 400) return reject(new Error(`Realtime DB error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Realtime Database response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Realtime Database timeout"));
      });
      if (post) req.write(post);
      req.end();
    });
  }

  // Convert Firestore value objects to plain JS
  _fromFirestore(fields) {
    if (!fields) return {};
    const out = {};
    for (const [k, v] of Object.entries(fields)) {
      if ("stringValue" in v) out[k] = v.stringValue;
      else if ("integerValue" in v) out[k] = parseInt(v.integerValue, 10);
      else if ("doubleValue" in v) out[k] = v.doubleValue;
      else if ("booleanValue" in v) out[k] = v.booleanValue;
      else if ("nullValue" in v) out[k] = null;
      else if ("arrayValue" in v) out[k] = (v.arrayValue.values || []).map((x) => this._fromFirestore({ _: x })._);
      else if ("mapValue" in v) out[k] = this._fromFirestore(v.mapValue.fields);
      else out[k] = JSON.stringify(v);
    }
    return out;
  }

  // Convert plain JS to Firestore value objects
  _toFirestore(obj) {
    const fields = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined) fields[k] = { nullValue: null };
      else if (typeof v === "boolean") fields[k] = { booleanValue: v };
      else if (typeof v === "number" && Number.isInteger(v)) fields[k] = { integerValue: String(v) };
      else if (typeof v === "number") fields[k] = { doubleValue: v };
      else if (typeof v === "string") fields[k] = { stringValue: v };
      else if (Array.isArray(v))
        fields[k] = {
          arrayValue: {
            values: v.map((x) => this._toFirestore({ _: x })._),
          },
        };
      else if (typeof v === "object") fields[k] = { mapValue: { fields: this._toFirestore(v) } };
      else fields[k] = { stringValue: String(v) };
    }
    return fields;
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const c = this.credentials;
      if (!c?.projectId) return { success: false, message: "Project ID is required." };
      // Test RTDB if API key provided
      if (c.apiKey) {
        await this._rtdbRequest("GET", "/.info/connected");
      }
      // Test Firestore if service key provided
      if (c.serviceKey) {
        await this._getFirestoreToken();
      }
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      const modes = [];
      if (c.apiKey) modes.push("Realtime Database");
      if (c.serviceKey) modes.push("Firestore");
      return {
        success: true,
        message: `Firebase connected to project "${c.projectId}" — ${modes.join(" + ") || "No mode configured"}.`,
      };
    } catch (e) {
      return { success: false, message: `Firebase: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Firebase is not connected." };
    try {
      switch (toolName) {
        case "firestore_get": {
          const d = await this._firestoreRequest("GET", `/${args.collection}/${args.documentId}`);
          return {
            success: true,
            id: args.documentId,
            data: this._fromFirestore(d.fields),
          };
        }
        case "firestore_list": {
          const d = await this._firestoreRequest("GET", `/${args.collection}?pageSize=${args.limit || 20}`);
          const docs = (d.documents || []).map((doc) => ({
            id: doc.name.split("/").pop(),
            data: this._fromFirestore(doc.fields),
          }));
          return {
            success: true,
            collection: args.collection,
            documents: docs,
            count: docs.length,
          };
        }
        case "firestore_set": {
          const body = { fields: this._toFirestore(args.data) };
          await this._firestoreRequest("PATCH", `/${args.collection}/${args.documentId}`, body);
          return {
            success: true,
            message: `Document ${args.documentId} written to ${args.collection}.`,
          };
        }
        case "firestore_update": {
          const fieldPaths = Object.keys(args.fields)
            .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
            .join("&");
          const body = { fields: this._toFirestore(args.fields) };
          await this._firestoreRequest("PATCH", `/${args.collection}/${args.documentId}?${fieldPaths}`, body);
          return {
            success: true,
            message: `Document ${args.documentId} updated in ${args.collection}.`,
          };
        }
        case "firestore_delete": {
          await this._firestoreRequest("DELETE", `/${args.collection}/${args.documentId}`);
          return {
            success: true,
            message: `Document ${args.documentId} deleted from ${args.collection}.`,
          };
        }
        case "rtdb_get": {
          const d = await this._rtdbRequest("GET", args.path);
          return { success: true, path: args.path, data: d };
        }
        case "rtdb_set": {
          await this._rtdbRequest("PUT", args.path, args.data);
          return { success: true, message: `Data written to ${args.path}.` };
        }
        case "rtdb_delete": {
          await this._rtdbRequest("DELETE", args.path);
          return { success: true, message: `Path ${args.path} deleted.` };
        }
        default:
          return { error: `Unknown Firebase tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Firebase error: ${e.message}` };
    }
  }
}

module.exports = FirebaseConnector;
