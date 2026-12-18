// ============================================
// YOYAI OpenWeatherMap Connector
// Auth: API key
// Tools: current_weather, forecast_5day, weather_by_city
// ============================================

const BaseConnector = require("../base-connector");

class OpenWeatherMapConnector extends BaseConnector {
  constructor() {
    super("openweathermap", {
      name: "OpenWeatherMap",
      category: "apps",
      authType: "apikey",
      description: "Get current weather, forecasts, and weather by city name.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "xxx",
          help: "OpenWeatherMap → My API Keys → Sign up free at openweathermap.org",
        },
      ],
      tools: [
        {
          name: "current_weather",
          description: "Get current weather for a location.",
          parameters: {
            type: "object",
            properties: {
              city: { type: "string", description: "City name (e.g., Sydney, London)" },
              lat: { type: "number", description: "Latitude (alternative to city)" },
              lon: { type: "number", description: "Longitude (alternative to city)" },
            },
            required: ["city"],
          },
        },
        {
          name: "forecast_5day",
          description: "Get 5-day weather forecast (3-hour intervals).",
          parameters: {
            type: "object",
            properties: {
              city: { type: "string", description: "City name" },
              lat: { type: "number", description: "Latitude" },
              lon: { type: "number", description: "Longitude" },
            },
            required: ["city"],
          },
        },
        {
          name: "weather_by_city",
          description: "Get weather for any city by name.",
          parameters: {
            type: "object",
            properties: {
              city: { type: "string", description: "City name (e.g., Melbourne, AU)" },
            },
            required: ["city"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const apiKey = this.credentials.apiKey;
    const params = data
      ? Object.keys(data)
          .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(data[k])}`)
          .join("&")
      : "";
    const options = {
      hostname: "api.openweathermap.org",
      path: `/data/2.5/${endpoint}${params ? "?" + params + "&" : "?"}appid=${apiKey}`,
      method,
      headers: { Accept: "application/json" },
    };
    return this._requestJson(options, {
      invalidMsg: "Invalid OpenWeatherMap API response",
      timeoutMsg: "OpenWeatherMap API timeout",
      errorOf: BaseConnector.errorOfEnvelope("message", "error.message"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiKey) {
        return { success: false, message: "OpenWeatherMap API key is required." };
      }
      const result = await this._apiRequest("GET", "weather", { q: "Sydney" });
      return {
        success: true,
        message: `Connected! Current temperature in Sydney: ${Math.round(result.main.temp - 273.15)}\u00B0C`,
      };
    } catch (e) {
      return { success: false, message: `OpenWeatherMap connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiKey) {
      return { error: "OpenWeatherMap is not configured. Please add your API key." };
    }

    try {
      switch (toolName) {
        case "current_weather":
          return await this._currentWeather(args.city, args.lat, args.lon);
        case "forecast_5day":
          return await this._forecast5day(args.city, args.lat, args.lon);
        case "weather_by_city":
          return await this._weatherByCity(args.city);
        default:
          return { error: `Unknown OpenWeatherMap tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `OpenWeatherMap error: ${e.message}` };
    }
  }

  async _currentWeather(city, lat, lon) {
    const params = city ? { q: city } : { lat, lon };
    const data = await this._apiRequest("GET", "weather", params);
    return {
      success: true,
      weather: {
        city: data.name,
        country: data.sys.country,
        temperature: Math.round(data.main.temp - 273.15) + "\u00B0C",
        feels_like: Math.round(data.main.feels_like - 273.15) + "\u00B0C",
        humidity: data.main.humidity + "%",
        description: data.weather[0].description,
        icon: data.weather[0].icon,
        wind_speed: data.wind.speed + " m/s",
        timestamp: new Date(data.dt * 1000).toISOString(),
      },
    };
  }

  async _forecast5day(city, lat, lon) {
    const params = city ? { q: city } : { lat, lon };
    const data = await this._apiRequest("GET", "forecast", params);
    const forecasts = data.list.slice(0, 40).map((item) => ({
      datetime: item.dt_txt,
      temperature: Math.round(item.main.temp - 273.15) + "\u00B0C",
      description: item.weather[0].description,
      icon: item.weather[0].icon,
      humidity: item.main.humidity + "%",
    }));
    return { success: true, city: data.city.name, country: data.city.country, forecasts };
  }

  async _weatherByCity(city) {
    const data = await this._apiRequest("GET", "weather", { q: city });
    return {
      success: true,
      weather: {
        city: data.name,
        country: data.sys.country,
        temperature: Math.round(data.main.temp - 273.15) + "\u00B0C",
        description: data.weather[0].description,
        icon: data.weather[0].icon,
        humidity: data.main.humidity + "%",
        pressure: data.main.pressure + " hPa",
      },
    };
  }
}

module.exports = OpenWeatherMapConnector;
