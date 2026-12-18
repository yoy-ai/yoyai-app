/**
 * relay-slash-language-family.js — [AME C663] /language slash family.
 * Byte-verbatim zone cut from relay-slash-commands.js L543-614 @ git cf79935d5
 * (C663 baseline, zone sha256-b91a42149c22bae9) — fourth split of the slash deck (C33
 * stats, C663 language). Zero behavioral delta: same handler code, same
 * dispatcher-delegate contract (C33 pattern): invoked as
 *   applySlashLanguageMethods.call(relay, msgText, channelName)
 * from inside the async slash dispatcher; returns { success, response } when
 * handled, undefined = fall through. Zone body byte-verbatim (this = relay).
 */
const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const { getPath } = require("../runtime/paths");

async function applySlashLanguageMethods(msgText, channelName) {
  // ── /language — Toggle or switch response language ─────────────────────────
  if (msgText === "/language" || msgText.startsWith("/language ")) {
    try {
      const configPath = getPath("config", this.dataDir || ".");
      const cfg = chatroomFs.existsSync(configPath) ? JSON.parse(chatroomFs.readFileSync(configPath, "utf8")) : {};
      const supportedLangs = [
        "en",
        "zh",
        "ja",
        "ko",
        "es",
        "fr",
        "de",
        "pt",
        "ru",
        "ar",
        "hi",
        "th",
        "vi",
        "id",
        "it",
        "nl",
      ];
      const langNames = {
        en: "English",
        zh: "中文",
        ja: "日本語",
        ko: "한국어",
        es: "Español",
        fr: "Français",
        de: "Deutsch",
        pt: "Português",
        ru: "Русский",
        ar: "العربية",
        hi: "हिन्दी",
        th: "ไทย",
        vi: "Tiếng Việt",
        id: "Bahasa Indonesia",
        it: "Italiano",
        nl: "Nederlands",
      };

      if (msgText === "/language") {
        // Toggle between English and the most recent non-English language, or show current
        const currentLang = cfg.responseLanguage || "en";
        const listLines = supportedLangs
          .map((l) => `${l === currentLang ? "→ " : "  "}${l} — ${langNames[l]}`)
          .join("\n");
        const langMsg = `🌐 **Response Language:** ${langNames[currentLang]} (${currentLang})\n\n**Available:**\n${listLines}\n\nUse \`/language zh\` to switch.`;
        await this._sendCommandResponse(channelName, langMsg);
        return { success: true, response: langMsg };
      }

      // /language <code> — switch to specific language
      const code = msgText.split(" ")[1]?.toLowerCase();
      if (!supportedLangs.includes(code)) {
        const errMsg = `❌ Unknown language. Supported: ${supportedLangs.join(", ")}`;
        await this._sendCommandResponse(channelName, errMsg);
        return { success: true, response: errMsg };
      }
      cfg.responseLanguage = code;
      chatroomFs.writeFileSync(configPath, JSON.stringify(cfg, null, 2));
      const langSwitchMsg = `🌐 **Language switched to ${langNames[code]}** (${code})`;
      await this._sendCommandResponse(channelName, langSwitchMsg);
      return { success: true, response: langSwitchMsg };
    } catch (e) {
      const errMsg = `❌ Error switching language: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  }

}

module.exports = { applySlashLanguageMethods };
