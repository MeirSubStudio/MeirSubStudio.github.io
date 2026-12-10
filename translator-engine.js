// =========================================================================
// ✨ מנוע תרגום AI מקצועי לעברית קולנועית (Gemini / OpenRouter / Groq / חינמי)
// =========================================================================
import { fixHebrewTypography } from "./subtitle-engine.js";

const SETTINGS_KEY = "meir_substudio_settings_v1";
const PROVIDERS = new Set(["gemini", "openrouter", "groq", "free"]);
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const normalizeKey = (value) => String(value ?? "").trim().replace(/^(?:Bearer\s+|["'])|["']$/gi, "").trim();

class AiRequestError extends Error {
  constructor(message, { status = 0, retryable = false } = {}) {
    super(message);
    this.name = "AiRequestError";
    this.status = status;
    this.retryable = retryable;
  }
}

function providerError(provider, status) {
  const causes = {
    400: "הספק דחה את הבקשה. בדוק את המפתח ואת המודל שנבחר.",
    401: "המפתח אינו תקין או שפג תוקפו.",
    402: "אין לספק יתרת שימוש מספקת.",
    403: "אין למפתח הרשאה. בדוק את הגבלות המפתח, החשבון והאזור.",
    404: "המודל לא זמין לחשבון או הוסר. בחר מודל אחר.",
    405: "השרת לא מקבל את שיטת הבקשה. אם הדף ישן, רענן אחרי הפריסה.",
    429: "הגעת למכסת השימוש או לקצב הבקשות המותר. נסה שוב מאוחר יותר."
  };
  return new AiRequestError(`${provider}: HTTP ${status}. ${causes[status] || "הספק לא השלים את הבקשה."}`, {
    status, retryable: status >= 500
  });
}

async function requestJson(url, init, provider) {
  const controller = new AbortController();
  const relay = () => controller.abort(init.signal.reason);
  if (init.signal?.aborted) relay();
  else init.signal?.addEventListener("abort", relay, { once: true });
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal, redirect: "error", referrerPolicy: "strict-origin-when-cross-origin" });
    if (!res.ok) throw providerError(provider, res.status);
    try { return await res.json(); }
    catch { throw new AiRequestError(`${provider}: התגובה מהשרת אינה JSON תקין.`); }
  } catch (err) {
    if (init.signal?.aborted) throw init.signal.reason;
    if (err instanceof AiRequestError) throw err;
    if (controller.signal.aborted) throw new AiRequestError(`${provider}: חלף זמן ההמתנה.`, { retryable: true });
    throw new AiRequestError(`${provider}: לא נוצר חיבור. בדוק רשת, הרחבות חוסמות וגישת דפדפן לספק.`, { retryable: true });
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", relay);
  }
}

export function loadAiSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    return {
      provider: PROVIDERS.has(raw.provider) ? raw.provider : "gemini",
      geminiKey: normalizeKey(raw.geminiKey),
      geminiModel: String(raw.geminiModel || "gemini-2.5-flash").trim(),
      openRouterKey: normalizeKey(raw.openRouterKey),
      groqKey: normalizeKey(raw.groqKey)
    };
  } catch {
    return { provider: "gemini", geminiKey: "", geminiModel: "gemini-2.5-flash", openRouterKey: "", groqKey: "" };
  }
}

export function saveAiSettings(patch = {}) {
  const merged = { ...loadAiSettings(), ...patch };
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged)); } catch {}
  return merged;
}

const GENRE_GUIDES = {
  natural: "עברית מדוברת, חיה וטבעית של ימינו כמו בנטפליקס/יס/הוט. תרגם סלנג וניבים לביטויים מקבילים אותנטיים בעברית ולא תרגום מילולי יבש.",
  comedy: "קומדיה שנונה וחדה: שמור על פאנצ'ים, משחקי מילים וסלנג ישראלי חי וקולח.",
  drama: "דרמה/מתח: שפה מדויקת, קצבית, קולחת ובעלת משקל רגשי, בלי קלישאות תרגום אנגליות.",
  scifi: "מדע בדיוני/פנטזיה/אנימה: עקביות מוחלטת במונחי עולם, שמות ודרגות, עם זרימה עברית טבעית.",
  doc: "תיעודי/מדעי: עברית תקנית, בהירה, עשירה ומדויקת.",
  kids: "לכל המשפחה: עברית ברורה, נעימה, חמה וללא קללות או גסויות."
};

function buildSystemPrompt(opts = {}) {
  const toneGuide = GENRE_GUIDES[opts.genre || "natural"] || GENRE_GUIDES.natural;
  return [
    "אתה מתרגם ומבקר כתוביות בכיר (QC Editor) מאנגלית לעברית עבור סרטים וסדרות.",
    `סגנון וטון: ${toneGuide}`,
    opts.title ? `הקשר הכותר: ${opts.title}` : "",
    opts.glossary ? `מילון שמות, מגדרים ומונחים קבועים (חובה לציית ב-100%!):\n${opts.glossary}` : "",
    "חוקי ברזל לתרגום מושלם:",
    "1. עברית תקנית, טבעית וקולחת בלבד — לעולם לא תרגומית/מילולית (לדוגמה: 'No way' -> 'אין מצב', 'You're kidding me' -> 'אתה צוחק עליי', 'Piece of cake' -> 'קלי קלות').",
    "2. התאמה מלאה של מין (זכר/נקבה) ומספר לפי ההקשר והדובר.",
    "3. שמירה על תמציתיות קריאה לכתוביות (רצוי עד 2 שורות, עד ~42 תווים בשורה, מתאים לזמן התצוגה).",
    "4. פיסוק עברי מושלם: סימני שאלה/קריאה, שלוש נקודות (...), מרכאות עבריות (״...״) ודיאלוג שני דוברים עם מקף ורווח ('- ').",
    opts.nikud
      ? "5. הוסף ניקוד עזר חלקי אך ורק במילים דו-משמעיות שעלולות לבלבל את הקורא (כגון אַתְּ/אֶת, סֵפֶר/סַפָּר, שָׁם/שֵׁם)."
      : "5. ללא ניקוד מיותר, למעט מילים נדירות שדורשות הבהרה.",
    opts.criticPass
      ? "6. לפני ההחזרה בצע ביקורת עורך עצמית: ודא שכל שורה נשמעת כמו דיבור ישראלי אמיתי, שאין מילים באנגלית שנשכחו ושזרימת המשפטים בין שורות עוקבות מושלמת."
      : "",
    'פורמט פלט מחייב: החזר JSON תקין בלבד (ללא ```json וללא הסברים) כמערך אובייקטים בדיוק עם אותם אינדקסים: [{"i":0,"he":"תרגום"}]'
  ].filter(Boolean).join("\n");
}

function extractJsonArray(rawText) {
  const clean = String(rawText || "").replace(/```json|```/gi, "").trim();
  try {
    const direct = JSON.parse(clean);
    if (Array.isArray(direct)) return direct;
    if (direct && typeof direct === "object") {
      const firstArr = Object.values(direct).find((v) => Array.isArray(v));
      if (firstArr) return firstArr;
    }
  } catch {}
  const s = clean.indexOf("[");
  const e = clean.lastIndexOf("]");
  if (s === -1 || e === -1 || e <= s) throw new Error("תגובת ה-AI לא הכילה מערך JSON תקין");
  return JSON.parse(clean.slice(s, e + 1));
}

async function callGemini(systemPrompt, userPrompt, settings, signal) {
  if (!settings.geminiKey) throw new AiRequestError("לא הוגדר מפתח Google Gemini.");
  const model = settings.geminiModel || "gemini-2.5-flash";
  const json = await requestJson(`${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": settings.geminiKey },
    signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      generationConfig: { temperature: 0.3, responseMimeType: "application/json" }
    })
  }, "Gemini");
  const text = json?.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
  if (!text) throw new AiRequestError("Gemini: התקבלה תגובה ללא טקסט. ייתכן שהתוכן נחסם או שהמודל לא השלים את התגובה.");
  return text;
}

async function callOpenAiCompat(url, apiKey, model, systemPrompt, userPrompt, signal, provider) {
  if (!apiKey) throw new AiRequestError(`לא הוגדר מפתח ${provider}.`);
  const json = await requestJson(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    signal,
    body: JSON.stringify({
      model,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ]
    })
  }, provider);
  const text = json?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new AiRequestError(`${provider}: תגובת המודל ריקה.`);
  return text.trim();
}

async function callFreeSingle(text, signal) {
  if (!String(text || "").trim()) return "";
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=iw&dt=t&q=${encodeURIComponent(text)}`;
  const data = await requestJson(url, { signal }, "תרגום חינמי");
  const translated = Array.isArray(data?.[0]) ? data[0].map((seg) => seg?.[0] || "").join("").trim() : "";
  if (!translated) throw new AiRequestError("תרגום חינמי: התקבלה תגובה ללא תרגום.");
  return translated;
}

async function callFreeBatchFallback(items, signal) {
  const out = [];
  const chunkSize = 12;
  const sep = "\n###SUBSEP###\n";

  for (let start = 0; start < items.length; start += chunkSize) {
    const chunk = items.slice(start, start + chunkSize);
    const joined = chunk.map((it) => String(it.en || "").replace(/\n/g, " ⏎ ")).join(sep);

    if (joined.length <= 1600) {
      try {
        const translatedBlock = await callFreeSingle(joined, signal);
        const parts = translatedBlock.split(/\s*###\s*SUBSEP\s*###\s*/i);
        if (parts.length === chunk.length && parts.every((p) => p.trim())) {
          chunk.forEach((it, idx) => {
            out.push({ i: it.i, he: parts[idx].replace(/\s*⏎\s*/g, "\n").trim() });
          });
          continue;
        }
      } catch (err) {
        if (signal?.aborted || err.status === 429) throw err;
      }
    }

    for (const item of chunk) {
      const he = await callFreeSingle(item.en, signal);
      out.push({ i: item.i, he });
    }
  }
  return out;
}

export async function translateCueBatch({ items, prevContext = [], nextContext = [], opts = {}, signal }) {
  const settings = loadAiSettings();
  const provider = opts.provider || settings.provider || "gemini";

  if (provider === "free") {
    const res = await callFreeBatchFallback(items, signal);
    return res.map((x) => ({ i: x.i, he: opts.autoRtl !== false ? fixHebrewTypography(x.he) : x.he }));
  }

  const sysPrompt = buildSystemPrompt(opts);
  const payload = {
    previous_lines_for_context_only: prevContext,
    translate_these_lines: items,
    next_lines_for_context_only: nextContext
  };
  const userPrompt = `תרגם את השורות במערך translate_these_lines לעברית תקנית ומדויקת לפי ההקשר:\n${JSON.stringify(payload)}`;

  let raw;
  if (provider === "gemini") {
    raw = await callGemini(sysPrompt, userPrompt, settings, signal);
  } else if (provider === "openrouter") {
    raw = await callOpenAiCompat(OPENROUTER_URL, settings.openRouterKey, "google/gemini-3.8-flash", sysPrompt, userPrompt, signal, "OpenRouter");
  } else if (provider === "groq") {
    raw = await callOpenAiCompat(GROQ_URL, settings.groqKey, "openai/gpt-oss-120b", sysPrompt, userPrompt, signal, "Groq");
  } else {
    throw new Error("ספק AI לא מוכר");
  }

  let parsed;
  try { parsed = extractJsonArray(raw); }
  catch { throw new AiRequestError("המודל לא החזיר JSON תקין. האצווה לא נשמרה.", { retryable: true }); }
  const expected = new Set(items.map((item) => Number(item.i)));
  const seen = new Set();
  const output = parsed.map((row) => {
    const i = (typeof row?.i === "number" || /^\d+$/.test(String(row?.i))) ? Number(row.i) : NaN;
    const he = typeof row?.he === "string" ? row.he.trim() : "";
    if (!expected.has(i) || seen.has(i) || !he) throw new AiRequestError("המודל החזיר שורה חסרה או אינדקס שגוי. האצווה לא נשמרה.", { retryable: true });
    seen.add(i);
    return { i, he: opts.autoRtl !== false ? fixHebrewTypography(he) : he };
  });
  if (seen.size !== expected.size) throw new AiRequestError("המודל לא החזיר תרגום לכל השורות. האצווה לא נשמרה.", { retryable: true });
  return output;
}

export async function testAiConnection(provider) {
  const res = await translateCueBatch({
    items: [{ i: 0, en: "Piece of cake, let's roll!", dur: 2.1 }],
    opts: { provider, genre: "natural", criticPass: true }
  });
  const sample = res?.[0]?.he;
  if (!sample || !/[\u05D0-\u05EA]/.test(sample)) throw new AiRequestError("הספק ענה, אבל לא החזיר דוגמת תרגום תקינה לעברית.");
  return sample;
}
