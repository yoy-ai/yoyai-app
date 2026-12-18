// ============================================
// YOYAI Spotify Connector
// Music streaming control + playlist management
// Auth: Client Credentials (read) + OAuth (write/playback)
// API: https://developer.spotify.com/documentation/web-api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SpotifyConnector extends BaseConnector {
  constructor() {
    super("spotify", {
      name: "Spotify",
      category: "content",
      authType: "apikey",
      description: "Search music, manage playlists, get recommendations and control playback via Spotify Web API.",
      requiredFields: [
        {
          key: "clientId",
          label: "Client ID",
          type: "text",
          placeholder: "abc123...",
          help: "developer.spotify.com → Your App → Settings → Client ID",
        },
        {
          key: "clientSecret",
          label: "Client Secret",
          type: "password",
          placeholder: "xyz789...",
          help: "developer.spotify.com → Your App → Settings → Client Secret",
        },
        {
          key: "accessToken",
          label: "Access Token (optional)",
          type: "password",
          placeholder: "BQA...",
          help: "OAuth Access Token with user scopes. Required for playlist modifications and playback control. Leave blank for search/browse only.",
        },
      ],
      tools: [
        {
          name: "search",
          description: "Search for tracks, albums, artists or playlists.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              type: {
                type: "string",
                enum: ["track", "album", "artist", "playlist"],
                default: "track",
              },
              limit: { type: "number", default: 10 },
            },
            required: ["query"],
          },
        },
        {
          name: "get_track",
          description: "Get track details (name, artist, album, duration).",
          parameters: {
            type: "object",
            properties: { trackId: { type: "string" } },
            required: ["trackId"],
          },
        },
        {
          name: "get_artist",
          description: "Get artist info and top tracks.",
          parameters: {
            type: "object",
            properties: { artistId: { type: "string" } },
            required: ["artistId"],
          },
        },
        {
          name: "get_recommendations",
          description: "Get track recommendations based on seeds.",
          parameters: {
            type: "object",
            properties: {
              seedTracks: {
                type: "array",
                items: { type: "string" },
                description: "Track IDs (max 5)",
              },
              seedArtists: { type: "array", items: { type: "string" } },
              seedGenres: { type: "array", items: { type: "string" } },
              limit: { type: "number", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "list_playlists",
          description: "List your Spotify playlists (requires OAuth).",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "create_playlist",
          description: "Create a new playlist (requires OAuth).",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              isPublic: { type: "boolean", default: false },
            },
            required: ["name"],
          },
        },
        {
          name: "add_tracks",
          description: "Add tracks to a playlist (requires OAuth).",
          parameters: {
            type: "object",
            properties: {
              playlistId: { type: "string" },
              trackUris: {
                type: "array",
                items: { type: "string" },
                description: "Spotify track URIs e.g. spotify:track:xxx",
              },
            },
            required: ["playlistId", "trackUris"],
          },
        },
        {
          name: "get_new_releases",
          description: "Get new album releases in a market.",
          parameters: {
            type: "object",
            properties: {
              market: {
                type: "string",
                default: "AU",
                description: "ISO 3166-1 country code",
              },
              limit: { type: "number", default: 10 },
            },
            required: [],
          },
        },
      ],
    });
    this._clientToken = null;
    this._clientTokenExpiry = 0;
  }

  async _getClientToken() {
    if (this._clientToken && Date.now() < this._clientTokenExpiry) return this._clientToken;
    return new Promise((resolve, reject) => {
      const auth = Buffer.from(`${this.credentials.clientId}:${this.credentials.clientSecret}`).toString("base64");
      const post = "grant_type=client_credentials";
      const opts = {
        hostname: "accounts.spotify.com",
        port: 443,
        path: "/api/token",
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": Buffer.byteLength(post),
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.error) return reject(new Error(json.error_description || "Spotify auth failed"));
            this._clientToken = json.access_token;
            this._clientTokenExpiry = Date.now() + (json.expires_in - 60) * 1000;
            resolve(json.access_token);
          } catch (e) {
            reject(new Error("Invalid Spotify auth response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Spotify auth timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  async _request(method, path, body = null, useUserToken = false) {
    const token =
      useUserToken && this.credentials?.accessToken ? this.credentials.accessToken : await this._getClientToken();
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.spotify.com",
        port: 443,
        path: `/v1${path}`,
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
            if (res.statusCode === 401) return reject(new Error("Spotify token invalid or expired."));
            if (res.statusCode === 403)
              return reject(
                new Error("Spotify: insufficient scope. Provide an OAuth token with the required permissions."),
              );
            const json = JSON.parse(data);
            if (json.error) return reject(new Error(json.error.message || `Spotify error ${json.error.status}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Spotify API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Spotify API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.clientId || !this.credentials?.clientSecret)
        return {
          success: false,
          message: "Client ID and Client Secret are required.",
        };
      await this._getClientToken();
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      const mode = this.credentials?.accessToken ? "read/write (OAuth)" : "read-only (Client Credentials)";
      return { success: true, message: `Spotify connected in ${mode} mode.` };
    } catch (e) {
      return { success: false, message: `Spotify: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Spotify is not connected." };
    try {
      switch (toolName) {
        case "search": {
          const q = encodeURIComponent(args.query);
          const d = await this._request("GET", `/search?q=${q}&type=${args.type || "track"}&limit=${args.limit || 10}`);
          const key = `${args.type || "track"}s`;
          const items = d[key]?.items || [];
          return {
            success: true,
            results: items.map((i) => ({
              id: i.id,
              name: i.name,
              artist: i.artists?.map((a) => a.name).join(", ") || i.owner?.display_name,
              album: i.album?.name,
              duration: i.duration_ms
                ? `${Math.floor(i.duration_ms / 60000)}:${String(Math.floor((i.duration_ms % 60000) / 1000)).padStart(2, "0")}`
                : undefined,
              popularity: i.popularity,
              uri: i.uri,
              previewUrl: i.preview_url,
            })),
          };
        }
        case "get_track": {
          const d = await this._request("GET", `/tracks/${args.trackId}`);
          return {
            success: true,
            track: {
              id: d.id,
              name: d.name,
              artist: d.artists?.map((a) => a.name).join(", "),
              album: d.album?.name,
              duration: `${Math.floor(d.duration_ms / 60000)}:${String(Math.floor((d.duration_ms % 60000) / 1000)).padStart(2, "0")}`,
              popularity: d.popularity,
              uri: d.uri,
              previewUrl: d.preview_url,
            },
          };
        }
        case "get_artist": {
          const d = await this._request("GET", `/artists/${args.artistId}`);
          const t = await this._request("GET", `/artists/${args.artistId}/top-tracks?market=AU`);
          return {
            success: true,
            artist: {
              id: d.id,
              name: d.name,
              genres: d.genres,
              followers: d.followers?.total,
              popularity: d.popularity,
            },
            topTracks: (t.tracks || []).slice(0, 5).map((t) => ({ name: t.name, album: t.album?.name, uri: t.uri })),
          };
        }
        case "get_recommendations": {
          const params = [`limit=${args.limit || 10}`];
          if (args.seedTracks?.length) params.push(`seed_tracks=${args.seedTracks.slice(0, 5).join(",")}`);
          if (args.seedArtists?.length) params.push(`seed_artists=${args.seedArtists.slice(0, 5).join(",")}`);
          if (args.seedGenres?.length) params.push(`seed_genres=${args.seedGenres.slice(0, 5).join(",")}`);
          if (!params.slice(1).length)
            return {
              error: "Provide at least one seed (seedTracks, seedArtists, or seedGenres).",
            };
          const d = await this._request("GET", `/recommendations?${params.join("&")}`);
          return {
            success: true,
            tracks: (d.tracks || []).map((t) => ({
              id: t.id,
              name: t.name,
              artist: t.artists?.map((a) => a.name).join(", "),
              uri: t.uri,
            })),
          };
        }
        case "list_playlists": {
          const d = await this._request("GET", `/me/playlists?limit=${args.limit || 20}`, null, true);
          return {
            success: true,
            playlists: (d.items || []).map((p) => ({
              id: p.id,
              name: p.name,
              tracks: p.tracks?.total,
              public: p.public,
              uri: p.uri,
            })),
          };
        }
        case "create_playlist": {
          const me = await this._request("GET", "/me", null, true);
          const d = await this._request(
            "POST",
            `/users/${me.id}/playlists`,
            {
              name: args.name,
              description: args.description || "",
              public: args.isPublic || false,
            },
            true,
          );
          return {
            success: true,
            playlistId: d.id,
            name: d.name,
            uri: d.uri,
            url: d.external_urls?.spotify,
          };
        }
        case "add_tracks": {
          await this._request("POST", `/playlists/${args.playlistId}/tracks`, { uris: args.trackUris }, true);
          return {
            success: true,
            message: `${args.trackUris.length} track(s) added to playlist ${args.playlistId}.`,
          };
        }
        case "get_new_releases": {
          const d = await this._request(
            "GET",
            `/browse/new-releases?country=${args.market || "AU"}&limit=${args.limit || 10}`,
          );
          return {
            success: true,
            albums: (d.albums?.items || []).map((a) => ({
              id: a.id,
              name: a.name,
              artist: a.artists?.map((x) => x.name).join(", "),
              releaseDate: a.release_date,
              uri: a.uri,
            })),
          };
        }
        default:
          return { error: `Unknown Spotify tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Spotify error: ${e.message}` };
    }
  }
}

module.exports = SpotifyConnector;
