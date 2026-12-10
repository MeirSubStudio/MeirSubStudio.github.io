// =========================================================================
// 📝 מנוע כתוביות מלא: SRT / ASS / SSA / VTT / SBV + RTL + QA + EBML MKV Reader
// =========================================================================

export function uid(prefix = "cue") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

// המרת זמן לשניות ולהיפך
export function parseTimeToSec(raw = "") {
  const s = String(raw || "").trim().replace(",", ".");
  const parts = s.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return Number(parts[0]) || 0;
}

export function formatSrtTime(sec) {
  const totalMs = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function formatVttTime(sec) {
  return formatSrtTime(sec).replace(",", ".");
}

export function formatAssTime(sec) {
  const totalCs = Math.max(0, Math.round((Number(sec) || 0) * 100));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

export function formatShortClock(sec) {
  const safe = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// המרת צבעי HTML (#RRGGBB) <-> ASS (&H00BBGGRR&)
export function hexToAssColor(hex = "#ffffff", alphaHex = "00") {
  const clean = String(hex || "#ffffff").replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `&H${alphaHex}FFFFFF`;
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  return `&H${alphaHex}${b}${g}${r}`;
}

export function assColorToHex(assColor = "") {
  const m = String(assColor || "").match(/&H([0-9A-Fa-f]{1,8})&?/i);
  if (!m) return "";
  const hex = m[1].padStart(6, "0").slice(-6);
  const b = hex.slice(0, 2);
  const g = hex.slice(2, 4);
  const r = hex.slice(4, 6);
  return `#${r}${g}${b}`.toLowerCase();
}

// זיהוי קידוד אוטומטי (UTF-8, UTF-16, Windows-1255 עברית ישנה)
export async function readSubtitleFileSmart(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return new TextDecoder("utf-16le").decode(buf);
  }
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    return new TextDecoder("utf-16be").decode(buf);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("windows-1255").decode(buf);
  }
}

export function createEmptyCue(start = 0, end = 3, text = "", original = "") {
  return {
    id: uid("cue"),
    start: Math.max(0, Number(start) || 0),
    end: Math.max((Number(start) || 0) + 0.5, Number(end) || (Number(start) || 0) + 3),
    original: String(original || ""),
    text: String(text || ""),
    style: {
      bold: false,
      italic: false,
      underline: false,
      color: "",
      rotate: 0,
      align: 2
    }
  };
}

function isHebrewText(str = "") {
  return /[\u0590-\u05FF]/.test(str);
}

// פענוח SRT / VTT / SBV / ASS / SSA
export function parseSubtitleText(rawText, filename = "") {
  const text = String(rawText || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const ext = (filename.split(".").pop() || "").toLowerCase();

  if (ext === "ass" || ext === "ssa" || /\[Events\]/i.test(text)) {
    return parseAss(text);
  }
  if (ext === "sbv" || /^\d+:\d{2}:\d{2}\.\d{3},\d+:\d{2}:\d{2}\.\d{3}/m.test(text)) {
    return parseSbv(text);
  }
  return parseSrtOrVtt(text);
}

function parseSrtOrVtt(text) {
  const clean = text.replace(/^WEBVTT[^\n]*\n+/i, "");
  const blocks = clean.split(/\n[ \t]*\n+/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "");
    if (!lines.length || /^NOTE\b|^STYLE\b/i.test(lines[0])) continue;
    const timeIdx = lines.findIndex((l) => /-->/.test(l));
    if (timeIdx === -1) continue;

    const tm = lines[timeIdx].match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/);
    if (!tm) continue;
    const start = parseTimeToSec(tm[1]);
    const end = Math.max(start + 0.2, parseTimeToSec(tm[2]));
    const rawBody = lines.slice(timeIdx + 1).join("\n");

    const style = { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2 };
    if (/<i>|\{\\i1\}/i.test(rawBody)) style.italic = true;
    if (/<b>|\{\\b1\}/i.test(rawBody)) style.bold = true;
    if (/<u>|\{\\u1\}/i.test(rawBody)) style.underline = true;
    const colM = rawBody.match(/color=["']?(#[0-9a-fA-F]{6})["']?/i);
    const assColM = rawBody.match(/\\(?:1?c)(&H[0-9A-Fa-f]{6,8}&?)/);
    if (colM) style.color = colM[1].toLowerCase();
    else if (assColM) style.color = assColorToHex(assColM[1]);
    const anM = rawBody.match(/\{\\an([1-9])\}/i);
    if (anM) style.align = Number(anM[1]);
    const rotM = rawBody.match(/\{\\frz(-?\d+(?:\.\d+)?)\}/i);
    if (rotM) style.rotate = Math.round(Number(rotM[1]));

    const stripped = rawBody
      .replace(/\{\\[^}]+\}/g, "")
      .replace(/<\/?(?:i|b|u|font|c)[^>]*>/gi, "")
      .replace(/[\u202A-\u202E\u200E\u200F]/g, "")
      .trim();

    if (!stripped) continue;
    const isHe = isHebrewText(stripped);
    cues.push({
      id: uid("cue"),
      start,
      end,
      original: isHe ? "" : stripped,
      text: stripped,
      style
    });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

function parseSbv(text) {
  const blocks = text.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter(Boolean);
    if (lines.length < 2) continue;
    const tm = lines[0].match(/([\d:.]+),([\d:.]+)/);
    if (!tm) continue;
    const start = parseTimeToSec(tm[1]);
    const end = Math.max(start + 0.2, parseTimeToSec(tm[2]));
    const body = lines.slice(1).join("\n").trim();
    if (!body) continue;
    cues.push(createEmptyCue(start, end, body, isHebrewText(body) ? "" : body));
  }
  return cues.sort((a, b) => a.start - b.start);
}

function splitAssFields(body, size) {
  const fields = [];
  let start = 0;
  for (let i = 1; i < size; i++) {
    const comma = body.indexOf(",", start);
    if (comma < 0) return null;
    fields.push(body.slice(start, comma).trim());
    start = comma + 1;
  }
  fields.push(body.slice(start));
  return fields;
}

export function isAssSource(text, filename = "") {
  return /\.(ass|ssa)$/i.test(filename) || /^\s*\[Events\]/im.test(text);
}

const ASS_EVENT_COLUMNS = ["Layer", "Start", "End", "Style", "Name", "MarginL", "MarginR", "MarginV", "Effect", "Text"];
const ASS_STYLE_COLUMNS = ["Name", "Fontname", "Fontsize", "PrimaryColour", "SecondaryColour", "OutlineColour", "BackColour", "Bold", "Italic", "Underline", "StrikeOut", "ScaleX", "ScaleY", "Spacing", "Angle", "BorderStyle", "Outline", "Shadow", "Alignment", "MarginL", "MarginR", "MarginV", "Encoding"];
const SSA_STYLE_COLUMNS = ["Name", "Fontname", "Fontsize", "PrimaryColour", "SecondaryColour", "TertiaryColour", "BackColour", "Bold", "Italic", "BorderStyle", "Outline", "Shadow", "Alignment", "MarginL", "MarginR", "MarginV", "AlphaLevel", "Encoding"];
const SSA_ALIGN = { 1: 1, 2: 2, 3: 3, 5: 7, 6: 8, 7: 9, 9: 4, 10: 5, 11: 6 };

export function parseAssDocument(text) {
  const cues = [], styles = new Map(), header = [];
  let section = "", eventCols = ASS_EVENT_COLUMNS, styleCols = ASS_STYLE_COLUMNS;
  const cols = (line) => line.replace(/^Format:\s*/i, "").split(",").map((item) => item.trim());
  for (const raw of String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (/^\[.+\]$/.test(line)) {
      section = line.toLowerCase();
      if (section === "[v4 styles]") styleCols = SSA_STYLE_COLUMNS;
      else if (section === "[v4+ styles]") styleCols = ASS_STYLE_COLUMNS;
    }
    if (section !== "[events]") {
      header.push(raw);
      if (section === "[v4+ styles]" || section === "[v4 styles]") {
        if (/^Format:/i.test(line)) styleCols = cols(line);
        if (/^Style:/i.test(line)) {
          const parts = splitAssFields(line.replace(/^Style:\s*/i, ""), styleCols.length);
          if (parts) {
            const row = Object.fromEntries(styleCols.map((c, i) => [c.toLowerCase(), parts[i]]));
            const align = Number(row.alignment);
            const intColor = Number(row.primarycolour);
            const assColor = /^-?\d+$/.test(row.primarycolour || "") && Number.isFinite(intColor)
              ? `&H${(intColor >>> 0).toString(16).padStart(8, "0")}` : row.primarycolour;
            styles.set(row.name?.toLowerCase(), {
              bold: Boolean(Number(row.bold)), italic: Boolean(Number(row.italic)), underline: Boolean(Number(row.underline)),
              color: assColorToHex(assColor), align: (section === "[v4 styles]" ? SSA_ALIGN[align] : align) || 2,
              rotate: Number(row.angle) || 0, fontFamily: row.fontname, fontSize: Number(row.fontsize),
              outlineColor: assColorToHex(row.outlinecolour || row.tertiarycolour), outline: Number(row.outline),
              marginL: Number(row.marginl), marginR: Number(row.marginr), marginV: Number(row.marginv)
            });
          }
        }
      }
      continue;
    }
    if (/^Format:/i.test(line)) { eventCols = cols(line); continue; }
    if (!/^Dialogue:/i.test(line) || eventCols.at(-1)?.toLowerCase() !== "text") continue;
    const fields = splitAssFields(line.replace(/^Dialogue:\s*/i, ""), eventCols.length);
    if (!fields) continue;
    const row = Object.fromEntries(eventCols.map((c, i) => [c.toLowerCase(), fields[i]]));
    if (!/^\d+:\d\d:\d\d[.\,]\d{1,3}$/.test(row.start || "") || !/^\d+:\d\d:\d\d[.\,]\d{1,3}$/.test(row.end || "")) continue;
    const start = parseTimeToSec(row.start), end = parseTimeToSec(row.end);
    if (end <= start || !row.text) continue;
    const base = styles.get(row.style?.toLowerCase()) || styles.get("default") || {};
    const style = { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2, ...base };
    const rawBody = row.text;
    const tagBlocks = [...rawBody.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).join("");
    const align = tagBlocks.match(/\\an([1-9])(?!\d)/);
    const ssaAlign = tagBlocks.match(/\\a(\d+)(?!\d)/);
    const color = tagBlocks.match(/\\(?:1?c)\s*(&H[0-9a-f]{1,8}&?)/i);
    const rotation = tagBlocks.match(/\\frz?(-?\d+(?:\.\d+)?)/i);
    if (align) style.align = Number(align[1]);
    else if (ssaAlign && SSA_ALIGN[Number(ssaAlign[1])]) style.align = SSA_ALIGN[Number(ssaAlign[1])];
    if (color) style.color = assColorToHex(color[1]) || style.color;
    if (rotation) style.rotate = Number(rotation[1]);
    for (const [tag, key] of [["b", "bold"], ["i", "italic"], ["u", "underline"]]) {
      const m = tagBlocks.match(new RegExp(`\\\\${tag}(-?\\d+)(?![a-z])`, "i"));
      if (m) style[key] = Number(m[1]) !== 0;
    }
    for (const m of ["L", "R", "V"]) {
      const x = Number(row[`margin${m.toLowerCase()}`]);
      if (x > 0) style[`margin${m}`] = x;
    }
    let drawing = false;
    const stripped = rawBody.split(/(\{[^}]*\})/).map((part) => {
      if (part.startsWith("{") && part.endsWith("}")) {
        const mode = [...part.matchAll(/\\p(\d+)/gi)].at(-1);
        if (mode) drawing = Number(mode[1]) > 0;
        return "";
      }
      return drawing ? "" : part;
    }).join("").replace(/\\N|\\n/g, "\n").replace(/\\h/g, " ").trim();
    cues.push({
      id: uid("cue"), start, end, original: isHebrewText(stripped) ? "" : stripped, text: stripped, style,
      ass: { raw: rawBody, plain: stripped, style: { ...style }, columns: [...eventCols], fields, order: cues.length,
        layer: Number(row.layer ?? String(row.marked || "").replace(/Marked=/i, "")) || 0 }
    });
  }
  return { header: header.join("\n").trimEnd(), eventCols,
    playResY: Number(String(text || "").match(/^PlayResY:\s*(\d+)/im)?.[1]) || 288,
    cues: cues.sort((a, b) => a.start - b.start || a.ass.order - b.ass.order) };
}

function parseAss(text) { return parseAssDocument(text).cues; }

function assPlainText(text) {
  return String(text ?? "").replace(/[{}]/g, (char) => char === "{" ? "｛" : "｝")
    .replace(/\\([Nnh])/g, "＼$1").replace(/\r\n?|\n/g, "\\N");
}

export function exportAssDocument(doc, cues, globalStyle = {}, { fixRtlMarks = false } = {}) {
  if (!doc?.header || !Array.isArray(doc.eventCols)) return exportToAss(cues, globalStyle, { fixRtlMarks });
  const columns = doc.eventCols;
  const generated = exportToAss([], globalStyle, { fixRtlMarks: false });
  const generatedStyle = (generated.match(/^Style: Default,(.*)$/m)?.[1] || "").trimEnd()
    .replace(/^[^,]+,[^,]+,/, `${String(globalStyle.fontFamily || "Liberation Sans").replace(/[,\r\n]/g, " ")},${Math.round((Number(globalStyle.fontSize) || 28) * (Number(doc.playResY) || 288) / 500)},`);
  let header = doc.header;
  const legacy = /^\[V4 Styles\]/im.test(header);
  const appStyle = !legacy && /^\[V4\+ Styles\]/im.test(header) ? "SubStudio_Added_7D39" : "Default";
  if (appStyle !== "Default" && cues.some((c) => !c.ass)) {
    header = header.replace(/(^\[V4\+ Styles\][\s\S]*?)(?=^\[|(?![\s\S]))/im, (section) => {
      const m = section.match(/^Format:\s*(.+)$/im);
      if (!m || !generatedStyle) return section;
      const values = [appStyle, ...generatedStyle.split(",")];
      const lookup = Object.fromEntries(ASS_STYLE_COLUMNS.map((key, i) => [key.toLowerCase(), values[i]]));
      const line = m[1].split(",").map((key) => lookup[key.trim().toLowerCase()] || "").join(",");
      return `${section.trimEnd()}\nStyle: ${line}\n\n`;
    });
  }
  const events = cues.slice().sort((a, b) => (a.ass?.order ?? 1e9) - (b.ass?.order ?? 1e9) || a.start - b.start).map((cue) => {
    const st = cue.style || {}, base = cue.ass?.style || {};
    const currentText = String(cue.text ?? cue.original ?? "");
    const edited = !cue.ass || currentText !== cue.ass.plain;
    const tags = [];
    if (!cue.ass || st.align !== base.align) tags.push(`\\an${Math.max(1, Math.min(9, Number(st.align) || 2))}`);
    for (const [tag, key] of [["b", "bold"], ["i", "italic"], ["u", "underline"]]) {
      if (Boolean(st[key]) !== Boolean(base[key])) tags.push(`\\${tag}${st[key] ? 1 : 0}`);
    }
    const color = /^#[\da-f]{6}$/i.test(st.color || "") ? st.color : globalStyle.color;
    if ((st.color !== base.color || !cue.ass) && /^#[\da-f]{6}$/i.test(color || "")) tags.push(`\\c${hexToAssColor(color, "")}&`);
    if ((Number(st.rotate) || 0) !== (Number(base.rotate) || 0)) tags.push(`\\frz${Number(st.rotate) || 0}`);
    let body = cue.ass?.raw || "";
    if (edited) {
      // Preserve the source's initial static formatting; word-specific karaoke tags do not map to new text.
      const lead = body.match(/^(?:\{[^}]*\})+/)?.[0] || "";
      const stable = lead.replace(/\\(?:kf|ko|kt|k)\s*\d+/gi, "").replace(/\\p\d+/gi, "").replace(/\{\s*\}/g, "");
      body = stable + assPlainText(fixRtlMarks ? applyRtlBidiMarks(currentText) : currentText);
    }
    if (tags.length) {
      const overrides = `{${tags.join("")}}`;
      const initialTags = body.match(/^(?:\{[^}]*\})+/)?.[0].length || 0;
      body = body.slice(0, initialTags) + overrides + body.slice(initialTags);
    }
    const original = Object.fromEntries((cue.ass?.columns || []).map((key, i) => [key.toLowerCase(), cue.ass.fields[i]]));
    const row = { ...original, start: formatAssTime(cue.start), end: formatAssTime(cue.end), text: body };
    if (!cue.ass) Object.assign(row, { layer: "0", marked: "Marked=0", style: appStyle, marginl: "0", marginr: "0", marginv: "0" });
    return `Dialogue: ${columns.map((key) => row[key.toLowerCase()] ?? "").join(",")}`;
  });
  return `${header.trimEnd()}\n\n[Events]\nFormat: ${columns.join(", ")}\n${events.join("\n")}\n`;
}

export function isIntentionalOverlap(a, b) {
  if (!a?.ass || !b?.ass) return false;
  return a.ass.layer !== b.ass.layer || Number(a.style?.align || 2) !== Number(b.style?.align || 2)
    || /\\(?:pos|move|p[1-9]|k[oft]?\d)/i.test(`${a.ass.raw} ${b.ass.raw}`);
}

// תיקון פיסוק וטיפוגרפיה עברית תקנית
export function fixHebrewTypography(text = "") {
  return String(text || "")
    .split("\n")
    .map((line) => {
      let l = line.trim();
      l = l.replace(/\s+([,.;:?!])/g, "$1");
      l = l.replace(/([,.;:?!])([^\s"״'.?!,)\]])/g, (m, p1, p2, offset, full) => {
        const prev = offset > 0 ? full[offset - 1] : "";
        if ((p1 === "." || p1 === "," || p1 === ":") && /\d/.test(prev) && /\d/.test(p2)) {
          return `${p1}${p2}`;
        }
        return `${p1} ${p2}`;
      });
      l = l.replace(/\.{4,}/g, "...");
      l = l.replace(/^-([^\s-])/, "- $1");
      l = l.replace(/\s{2,}/g, " ");
      return l;
    })
    .join("\n")
    .trim();
}

// הוספת סימני כיוון RTL בטוחים לנגנים חיצוניים (VLC / טלוויזיות)
export function applyRtlBidiMarks(text = "") {
  const RLE = "\u202B";
  const PDF = "\u202C";
  return String(text || "")
    .split("\n")
    .map((line) => (isHebrewText(line) ? `${RLE}${line}${PDF}` : line))
    .join("\n");
}

// שבירת שורות חכמה ומאוזנת (עד ~42 תווים בשורה)
export function smartWrapHebrew(text = "", maxChars = 42) {
  const flat = String(text || "").replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  if (flat.length <= maxChars || flat.includes("- ")) return text;
  const words = flat.split(" ");
  if (words.length < 3) return flat;

  let bestIdx = Math.floor(words.length / 2);
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i++) {
    const leftLen = words.slice(0, i).join(" ").length;
    const rightLen = words.slice(i).join(" ").length;
    if (leftLen <= maxChars + 4 && rightLen <= maxChars + 4) {
      const diff = Math.abs(leftLen - rightLen);
      if (diff < bestDiff) { bestDiff = diff; bestIdx = i; }
    }
  }
  return `${words.slice(0, bestIdx).join(" ")}\n${words.slice(bestIdx).join(" ")}`;
}

// ייצוא ל-SRT
export function exportToSrt(cues, { useOriginal = false, fixRtlMarks = true } = {}) {
  return cues
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((cue, idx) => {
      let body = useOriginal ? (cue.original || cue.text) : (cue.text || cue.original);
      if (!useOriginal && fixRtlMarks) body = applyRtlBidiMarks(body);
      const st = cue.style || {};
      if (!useOriginal) {
        if (st.bold) body = `<b>${body}</b>`;
        if (st.italic) body = `<i>${body}</i>`;
        if (st.underline) body = `<u>${body}</u>`;
        if (st.color && st.color.toLowerCase() !== "#ffffff") {
          body = `<font color="${st.color}">${body}</font>`;
        }
        if (st.align && Number(st.align) !== 2) {
          body = `{\\an${st.align}}${body}`;
        }
      }
      return `${idx + 1}\r\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\r\n${body}\r\n`;
    })
    .join("\r\n");
}

// ייצוא ל-VTT
export function exportToVtt(cues, { useOriginal = false } = {}) {
  const body = cues
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((cue) => {
      let text = useOriginal ? (cue.original || cue.text) : (cue.text || cue.original);
      if (!useOriginal && cue.style?.italic) text = `<i>${text}</i>`;
      if (!useOriginal && cue.style?.bold) text = `<b>${text}</b>`;
      return `${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}\n${text}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

// ייצוא ל-ASS (משמר 100% צבעים, זוויות/הטיה, נטוי, מודגש, גופן ומיקום 9 נקודות)
export function exportToAss(cues, globalStyle = {}, { useOriginal = false, fixRtlMarks = true } = {}) {
  const font = globalStyle.fontFamily || "Heebo";
  const fontSize = Math.round((Number(globalStyle.fontSize) || 28) * 2.15);
  const primaryCol = hexToAssColor(globalStyle.color || "#ffffff", "00");
  const hasBox = Boolean(globalStyle.bgBox);
  // ב-libass/VLC: ב-BorderStyle=3 (תיבת רקע) צבע התיבה נקבע מ-OutlineColour והריפוד מ-Outline
  const outlineCol = hasBox ? "&H66000000" : hexToAssColor(globalStyle.outlineColor || "#000000", "00");
  const backCol = "&H80000000";
  const borderStyle = hasBox ? 3 : 1;
  const outlineSize = hasBox ? 8 : 2.8;
  const shadowSize = hasBox ? 0 : 1.5;

  const header = [
    "[Script Info]",
    "; Generated by Meir SubStudio",
    "ScriptType: v4.00+",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${font},${fontSize},${primaryCol},&H000000FF,${outlineCol},${backCol},0,0,0,0,100,100,0,0,${borderStyle},${outlineSize},${shadowSize},2,60,60,55,177`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
  ];

  const lines = cues
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((cue) => {
      const raw = useOriginal ? (cue.original || cue.text) : (cue.text || cue.original);
      const st = cue.style || {};
      const tags = [];
      if (!useOriginal) {
        if (st.align && Number(st.align) !== 2) tags.push(`\\an${st.align}`);
        if (st.bold) tags.push("\\b1");
        if (st.italic) tags.push("\\i1");
        if (st.underline) tags.push("\\u1");
        if (st.color && st.color.toLowerCase() !== (globalStyle.color || "#ffffff").toLowerCase()) {
          tags.push(`\\c${hexToAssColor(st.color, "")}&`);
        }
        if (st.rotate && Number(st.rotate) !== 0) {
          tags.push(`\\frz${Number(st.rotate)}`);
        }
      }
      const prefix = tags.length ? `{${tags.join("")}}` : "";
      const bidiText = (!useOriginal && fixRtlMarks) ? applyRtlBidiMarks(raw || "") : String(raw || "");
      const assText = assPlainText(bidiText);
      return `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${prefix}${assText}`;
    });

  return "\uFEFF" + [...header, ...lines].join("\r\n") + "\r\n";
}

// ניתוח בקרת איכות (מבקר כתוביות)
export function analyzeSubtitlesQa(cues) {
  const issues = [];
  let maxCps = 0;
  let untranslated = 0;
  let overlaps = 0;

  cues.forEach((cue, i) => {
    const dur = Math.max(0.01, cue.end - cue.start);
    const txt = (cue.text || "").trim();
    const charCount = txt.replace(/\n/g, "").length;
    const cps = charCount / dur;
    if (cps > maxCps) maxCps = cps;

    const cueIssues = [];
    if (!txt) cueIssues.push("שורה ריקה");
    else if (!isHebrewText(txt) && /[A-Za-z]{3,}/.test(txt)) {
      untranslated++;
      cueIssues.push("טרם תורגמה לעברית");
    }
    if (cps > 22) cueIssues.push(`קצב קריאה מהיר מדי (${cps.toFixed(1)} תווים/שנ׳)`);
    if (dur < 0.7) cueIssues.push(`משך קצר מדי (${dur.toFixed(2)} שנ׳)`);
    if (dur > 7.5) cueIssues.push(`משך ארוך מדי (${dur.toFixed(1)} שנ׳)`);
    const lines = txt.split("\n");
    if (lines.length > 2) cueIssues.push(`יותר מ-2 שורות (${lines.length})`);
    if (lines.some((l) => l.length > 44)) cueIssues.push("שורה ארוכה מ-44 תווים");
    if (i > 0 && cue.start < cues[i - 1].end - 0.01 && !isIntentionalOverlap(cues[i - 1], cue)) {
      overlaps++;
      cueIssues.push(`חפיפת זמן עם שורה #${i}`);
    }

    if (cueIssues.length) {
      issues.push({ index: i, cueId: cue.id, start: cue.start, text: txt, cps: Number(cps.toFixed(1)), reasons: cueIssues });
    }
  });

  return {
    total: cues.length,
    untranslated,
    overlaps,
    maxCps: Number(maxCps.toFixed(1)),
    issueCount: issues.length,
    issues
  };
}

// =========================================================================
// 🔬 קורא מהיר לרצועות קבצי MKV בגודל בלתי מוגבל (EBML Binary Header Reader)
// קורא רק 2MB מהדיסק באמצעות file.slice() — עובד תוך <20ms גם על קבצי 50GB!
// =========================================================================
function readVint(u8, pos, keepMarker = false) {
  if (pos >= u8.length) return null;
  const first = u8[pos];
  if (first === 0) return null;
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && (first & mask) === 0) { len++; mask >>= 1; }
  if (len > 8 || pos + len > u8.length) return null;
  let val = keepMarker ? first : (first & (mask - 1));
  for (let i = 1; i < len; i++) val = val * 256 + u8[pos + i];
  return { val, len };
}

function parseTrackEntries(u8, start, end) {
  const tracks = [];
  let p = start;
  const dec = new TextDecoder("utf-8");

  while (p < end) {
    const id = readVint(u8, p, true);
    if (!id) break;
    p += id.len;
    const sz = readVint(u8, p, false);
    if (!sz) break;
    p += sz.len;
    const entryEnd = Math.min(end, p + sz.val);

    if (id.val === 0xAE) { // TrackEntry
      const tr = { number: tracks.length + 1, type: 0, lang: "und", name: "", codec: "", isDefault: true };
      let ep = p;
      while (ep < entryEnd) {
        const cid = readVint(u8, ep, true);
        if (!cid) break;
        ep += cid.len;
        const csz = readVint(u8, ep, false);
        if (!csz) break;
        ep += csz.len;
        const cEnd = Math.min(entryEnd, ep + csz.val);

        const readUint = () => {
          let v = 0;
          for (let i = ep; i < cEnd; i++) v = v * 256 + u8[i];
          return v;
        };
        if (cid.val === 0xD7) tr.number = readUint();
        else if (cid.val === 0x83) tr.type = readUint(); // 1=video, 2=audio, 17=subtitle
        else if (cid.val === 0x88) tr.isDefault = readUint() !== 0;
        else if (cid.val === 0x22B59C) tr.lang = dec.decode(u8.subarray(ep, cEnd)).replace(/\0/g, "").trim() || tr.lang;
        else if (cid.val === 0x22B59D) tr.langIetf = dec.decode(u8.subarray(ep, cEnd)).replace(/\0/g, "").trim();
        else if (cid.val === 0x536E) tr.name = dec.decode(u8.subarray(ep, cEnd)).replace(/\0/g, "").trim();
        else if (cid.val === 0x86) tr.codec = dec.decode(u8.subarray(ep, cEnd)).replace(/\0/g, "").trim();
        ep = cEnd;
      }
      if (tr.type === 1 || tr.type === 2 || tr.type === 17) tracks.push({ ...tr, lang: tr.langIetf || tr.lang });
    }
    p = entryEnd;
  }
  return tracks;
}

function findTracksInBuffer(u8) {
  for (let i = 0; i < u8.length - 12; i++) {
    if (u8[i] === 0x16 && u8[i + 1] === 0x54 && u8[i + 2] === 0xAE && u8[i + 3] === 0x6B) {
      const sz = readVint(u8, i + 4, false);
      if (!sz) continue;
      const bodyStart = i + 4 + sz.len;
      const bodyEnd = Math.min(u8.length, bodyStart + sz.val);
      const tracks = parseTrackEntries(u8, bodyStart, bodyEnd);
      if (tracks.length) return tracks;
    }
  }
  return [];
}

export async function inspectMkvTracks(file) {
  if (!file) return [];
  try {
    const headLen = Math.min(file.size, 2621440);
    const headBuf = new Uint8Array(await file.slice(0, headLen).arrayBuffer());
    // בדיקת חתימת EBML (MKV/WebM)
    if (headBuf[0] !== 0x1A || headBuf[1] !== 0x45 || headBuf[2] !== 0xDF || headBuf[3] !== 0xA3) return [];

    const headTracks = findTracksInBuffer(headBuf);
    if (headTracks.length) return headTracks;

    // אם קובץ ה-MKV שומר את טבלת הרצועות בסופו — סורק גם את 2MB האחרונים (ללא קריאת הווידאו ל-RAM)
    if (file.size > headLen) {
      const tailStart = Math.max(headLen, file.size - 2097152);
      const tailBuf = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
      return findTracksInBuffer(tailBuf);
    }
    return [];
  } catch {
    return [];
  }
}
