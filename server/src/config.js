// Central config: which target languages to run, ports, and the admin auth token.
// All values are overridable via .env (see .env.example).

export const PORT = Number(process.env.PORT) || 8080;
export const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";
export const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
export const ECHO_TARGET_LANGUAGE = process.env.ECHO_TARGET_LANGUAGE !== "false";

// Display labels for common BCP-47 codes supported by Gemini Live Translate.
// Add more here as needed -- see the "Supported languages" table in
// https://ai.google.dev/gemini-api/docs/live-api/live-translate
const LANGUAGE_LABELS = {
  es: "Español",
  fr: "Français",
  hi: "हिन्दी",
  "zh-Hans": "中文（简体）",
  "zh-Hant": "中文（繁體）",
  ar: "العربية",
  "pt-BR": "Português (Brasil)",
  "pt-PT": "Português (Portugal)",
  ja: "日本語",
  de: "Deutsch",
  ru: "Русский",
  ko: "한국어",
  it: "Italiano",
  tr: "Türkçe",
  vi: "Tiếng Việt",
  th: "ไทย",
  id: "Indonesia",
  ta: "தமிழ்",
  te: "తెలుగు",
  bn: "Bengali (বাংলা)",
  ur: "اردو",
  pl: "Polski",
  nl: "Nederlands",
  sw: "Kiswahili",
  fil: "Filipino",
  en: "English",
  kn: "ಕನ್ನಡ",
  ml: "Malayalam (മലയാളം)",
  mr: "Marathi (मराठी)",
  or: "Odia (ଓଡ଼ିଆ)",
  ne: "Nepali (नेपाली)",
};

function parseTargetLanguages() {
  const raw = process.env.TARGET_LANGUAGES || "ta,te,kn,hi,ml,mr,or,ne,bn,en";
  const codes = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // De-dupe while preserving order.
  const seen = new Set();
  const unique = codes.filter((c) => {
    if (seen.has(c)) return false;
    seen.add(c);
    return true;
  });

  return unique.map((code) => ({
    code,
    label: LANGUAGE_LABELS[code] || code,
  }));
}

export const TARGET_LANGUAGES = parseTargetLanguages();
