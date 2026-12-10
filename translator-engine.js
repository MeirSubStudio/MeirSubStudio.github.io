// =========================================================================
// ✨ מנוע תרגום AI מקצועי לעברית קולנועית (Gemini / OpenRouter / Groq / חינמי)
// =========================================================================
import { fixHebrewTypography } from "./subtitle-engine.js";

const SETTINGS_KEY = "meir_substudio_settings_v1";

export function loadAiSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    return {
      provider: raw.provider || "gemini",
      geminiKey: String(raw.geminiKey || "").trim(),
      geminiModel: raw.geminiModel || "gemini-2.5-flash",
      openRouterKey: String(raw.openRouterKey || "").trim(),
      groqKey: String(raw.groqKey || "").trim()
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
  if (!settings.geminiKey) throw new Error("לא הוגדר מפתח Google Gemini (לחץ '🔑 הגדר מפתח API')");
  const models = [settings.geminiModel || "gemini-2.5-flash", "gemini-2.5-flash-lite"];
  let lastErr = "Gemini error";

  for (const model of models) {
    const res = await fetch(
      `[https://generativelanguage.googleapis.com/v1beta/models/$](https://generativelanguage.googleapis.com/v1beta/models/$){encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.3, responseMimeType: "application/json" }
        })
      }
    );
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim();
      if (text) return text;
    }
    lastErr = json?.error?.message || `HTTP ${res.status}`;
    if (res.status === 400 || res.status === 401 || res.status === 403) break;
  }
  throw new Error(lastErr);
}

async function callOpenAiCompat(url, apiKey, model, systemPrompt, userPrompt, extraHeaders, signal) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`, ...extraHeaders },
    signal,
    body: JSON.stringify({
      model,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ]
    })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
  const text = json?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("תגובה ריקה משרת ה-AI");
  return text;
}

async function callFreeSingle(text, signal) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=iw&dt=t&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Free translate HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data?.[0]) ? data[0].map((seg) => seg?.[0] || "").join("").trim() : text;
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
        if (parts.length === chunk.length) {
          chunk.forEach((it, idx) => {
            out.push({ i: it.i, he: parts[idx].replace(/\s*⏎\s*/g, "\n").trim() });
          });
          continue;
        }
      } catch {}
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
    if (!settings.openRouterKey) throw new Error("לא הוגדר מפתח OpenRouter");
    raw = await callOpenAiCompat(
      "[https://openrouter.ai/api/v1/chat/completions](https://openrouter.ai/api/v1/chat/completions)",
      settings.openRouterKey,
      "google/gemini-2.5-flash",
      sysPrompt,
      userPrompt,
      { "HTTP-Referer": location.origin, "X-Title": "Meir SubStudio" },
      signal
    );
  } else if (provider === "groq") {
    if (!settings.groqKey) throw new Error("לא הוגדר מפתח Groq");
    raw = await callOpenAiCompat(
      "[https://api.groq.com/openai/v1/chat/completions](https://api.groq.com/openai/v1/chat/completions)",
      settings.groqKey,
      "llama-3.3-70b-versatile",
      sysPrompt,
      userPrompt,
      {},
      signal
    );
  } else {
    throw new Error("ספק AI לא מוכר");
  }

  const parsed = extractJsonArray(raw);
  return parsed.map((row) => ({
    i: Number(row.i),
    he: opts.autoRtl !== false ? fixHebrewTypography(row.he || "") : String(row.he || "").trim()
  }));
}

export async function testAiConnection(provider) {
  const res = await translateCueBatch({
    items: [{ i: 0, en: "Piece of cake, let's roll!", dur: 2.1 }],
    opts: { provider, genre: "natural", criticPass: true }
  });
  return res?.[0]?.he || "תקין";
}
