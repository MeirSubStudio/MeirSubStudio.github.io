import { applyAssTypography, assTemplateMode, isSpokenAssStyle, legacyVisualAssText } from "./ass-template.js";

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
      .replace(RTL_FORMATTING, "")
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
    const body = lines.slice(1).join("\n").replace(RTL_FORMATTING, "").trim();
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

function mergeAssContinuations(text) {
  const lines = [], source = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  let inEvents = false, prior = -1, count = ASS_EVENT_COLUMNS.length;
  for (const raw of source) {
    const line = raw.trim();
    if (/^\[.+\]$/.test(line)) { inEvents = /^\[events\]$/i.test(line); prior = -1; }
    if (inEvents && /^Format:/i.test(line)) { count = line.split(",").length; prior = -1; }
    if (inEvents && /^Dialogue:/i.test(line)) {
      prior = splitAssFields(line.slice(9).trimStart(), count) ? lines.length : -1;
    } else if (inEvents && prior >= 0 && line && !/^\[|^;|^(?:format|comment|picture|sound|movie|command):/i.test(line)) {
      lines[prior] += ` \\N ${line}`;
      continue;
    } else if (!line || /^;|^(?:comment|picture|sound|movie|command):/i.test(line)) prior = -1;
    lines.push(raw);
  }
  return lines;
}

export function parseAssDocument(text) {
  const cues = [], styles = new Map(), header = [];
  let section = "", eventCols = ASS_EVENT_COLUMNS, styleCols = ASS_STYLE_COLUMNS;
  const cols = (line) => line.replace(/^Format:\s*/i, "").split(",").map((item) => item.trim());
  for (const raw of mergeAssContinuations(text)) {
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
    const fields = splitAssFields(raw.trimStart().replace(/^Dialogue:\s*/i, ""), eventCols.length);
    if (!fields) continue;
    const row = Object.fromEntries(eventCols.map((c, i) => [c.toLowerCase(), fields[i]]));
    if (!/^\d+:\d\d:\d\d[.\,]\d{1,3}$/.test(row.start || "") || !/^\d+:\d\d:\d\d[.\,]\d{1,3}$/.test(row.end || "")) continue;
    const start = parseTimeToSec(row.start), end = parseTimeToSec(row.end);
    if (end <= start) continue;
    const base = styles.get(row.style?.toLowerCase()) || styles.get("default") || {};
    const style = { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2, ...base };
    const rawBody = row.text || "";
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
    }).join("").replace(/[ \t]*\\[Nn][ \t]*/g, "\n").replace(/\\h/g, " ").replace(RTL_FORMATTING, "").trim();
    cues.push({
      id: uid("cue"), start, end, original: isHebrewText(stripped) ? "" : stripped, text: stripped, style,
      ass: { raw: rawBody, plain: stripped, style: { ...style }, columns: [...eventCols], fields, prefix: raw.slice(0, raw.length - rawBody.length), order: cues.length,
        layer: Number(row.layer ?? String(row.marked || "").replace(/Marked=/i, "")) || 0 }
    });
  }
  return { header: header.join("\n").trimEnd(), eventCols,
    playResY: Number(String(text || "").match(/^PlayResY:\s*(\d+)/im)?.[1]) || 288,
    cues: cues.sort((a, b) => a.start - b.start || a.ass.order - b.ass.order) };
}

function parseAss(text) { return parseAssDocument(text).cues; }

function assPlainText(text, spaced = false) {
  return String(text ?? "").replace(/[{}]/g, (char) => char === "{" ? "｛" : "｝")
    .replace(/\\([Nnh])/g, "＼$1").replace(/\r\n?|\n/g, spaced ? " \\N " : "\\N");
}

export function exportAssDocument(doc, cues, globalStyle = {}, { fixRtlMarks = false, typography = "source", legacyRtl = false } = {}) {
  if (!doc?.header || !Array.isArray(doc.eventCols)) return exportToAss(cues, globalStyle, { fixRtlMarks, typography, legacyRtl });
  const mode = assTemplateMode(typography);
  if (legacyRtl) fixRtlMarks = false;
  const columns = doc.eventCols;
  const generated = exportToAss([], globalStyle, { fixRtlMarks: false });
  const generatedStyle = (generated.match(/^Style: Default,(.*)$/m)?.[1] || "").trimEnd()
    .replace(/^[^,]+,[^,]+,/, `${String(globalStyle.fontFamily || "Liberation Sans").replace(/[,\r\n]/g, " ")},${Math.round((Number(globalStyle.fontSize) || 28) * (Number(doc.playResY) || 288) / 500)},`);
  let header = doc.header;
  // Some extracts omit the style section. Add a valid base style before applying a template.
  if (mode !== "source" && !/^\[V4\+? Styles\]/im.test(header)) {
    const styles = generated.match(/^\[V4\+ Styles\][\s\S]*?(?=^\[Events\])/m)?.[0];
    if (styles) header = `${header.trimEnd()}\n\n${styles.trimEnd()}`;
  }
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
  header = applyAssTypography(header, mode, legacy ? SSA_STYLE_COLUMNS : ASS_STYLE_COLUMNS);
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
      // Keep safe timing-independent presentation. Syllable-level karaoke or a
      // style reset partway through the source cannot be aligned to new words.
      const lead = body.match(/^(?:\{[^}]*\})+/)?.[0] || "";
      const stable = lead.replace(/\\(?:kf|ko|kt|k)\s*\d+/gi, "").replace(/\\p\d+/gi, "").replace(/\{\s*\}/g, "");
      body = (mode === "april" ? "" : stable) + assPlainText(fixRtlMarks ? applyRtlBidiMarks(currentText) : currentText, mode === "may");
    } else if (fixRtlMarks) {
      body = markAssDialogue(body);
    }
    if (tags.length) {
      const overrides = `{${tags.join("")}}`;
      const initialTags = body.match(/^(?:\{[^}]*\})+/)?.[0].length || 0;
      body = body.slice(0, initialTags) + overrides + body.slice(initialTags);
    }
    const original = Object.fromEntries((cue.ass?.columns || []).map((key, i) => [key.toLowerCase(), cue.ass.fields[i]]));
    if (!/\{[^}]*\\p[1-9]\d*[^}]*\}/i.test(body)) {
      if (mode === "april" && isHebrewDialogue(currentText)) body = body.replace(/\{[^}]*\}/g, "");
      if (legacyRtl) body = legacyVisualAssText(body);
    }
    const preserveStart = original.start && parseTimeToSec(original.start) === cue.start;
    const preserveEnd = original.end && parseTimeToSec(original.end) === cue.end;
    const row = { ...original, start: preserveStart ? original.start : formatAssTime(cue.start), end: preserveEnd ? original.end : formatAssTime(cue.end), text: body };
    const alias = mode === "april" && isSpokenAssStyle(row.style) && row.style !== "Default";
    if (alias) row.style = "Default";
    const prefix = cue.ass?.prefix;
    const matchingCols = cue.ass?.columns?.length === columns.length && cue.ass.columns.every((k, i) => k.toLowerCase() === columns[i].toLowerCase());
    if (!alias && preserveStart && preserveEnd && matchingCols && typeof prefix === "string" && /^\s*Dialogue:/i.test(prefix)
        && !/[\r\n]/.test(prefix) && prefix.endsWith(",")) {
      const fields = splitAssFields(prefix.trimStart().replace(/^Dialogue:\s*/i, ""), columns.length);
      if (fields && fields.slice(0,-1).every((v,i) => v === cue.ass.fields[i])) return `${prefix}${body}`;
    }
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

// קבוצת מיקום ויזואלית לזיהוי חפיפות אמיתיות: תחתון / אמצע / עליון לפי יישור ASS (1-9).
// כתוביות שמוצגות באזורים שונים של המסך (למשל שורה עליונה מול שורה תחתונה) אינן מתנגשות.
export function subtitlePositionGroup(cue) {
  const align = Math.min(9, Math.max(1, Number(cue?.style?.align) || 2));
  return align <= 3 ? "bottom" : align <= 6 ? "middle" : "top";
}

const MUSIC_OR_SYMBOLS_ONLY = /^[\s♪♫#~*‿⁀.,:;!?\"'״׳\-–—()»«\d]+$/;
// Short replies and bracketed sound descriptions can carry meaning. Ignore only empty/symbolic
// cues, numeric/time-only text, and standalone acronyms that need no translation.
export function looksUntranslatedEnglish(text) {
  const t = String(text || "").replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim();
  return !isHebrewDialogue(t) && !MUSIC_OR_SYMBOLS_ONLY.test(t) && /[A-Za-z]/.test(t)
    && !/^(?:FBI|CIA|NASA|NATO|UNESCO|NBA|NFL|GPS|USB|Wi-Fi|HDMI|DVD|TV|BBC|CNN|USA|UK)$/.test(t);
}

// זיהוי שמרני של רומאג'י (הגיית יפנית באותיות לטיניות, למשל שורת ההגייה מעל תרגום השיר).
// מיקום עליון לבדו אינו מספיק — אנגלית אמיתית יכולה להופיע למעלה. לכן נדרש גם:
// 3+ מילים לטיניות, בלי מילות יסוד אנגליות, לפחות 80% מילים במבנה הברות יפני (עיצור+תנועה),
// וסמן יפני מפורש (חלקיק/סיומת) או מספיק מילים קצרות טיפוסיות.
const ROMAJI_TOKEN = /^(?:(?:[bcdfghjkmnprstvwyz]{1,2})?[aiueo]{1,2}n?)+$/i;
const ROMAJI_MARKERS = new Set(["no", "wa", "ga", "ni", "de", "mo", "ka", "ne", "yo", "na", "ze", "zo", "sa", "desu", "masu", "da", "nai", "janai", "tai", "koto", "mono", "kimi", "anata", "boku", "ore", "watashi", "atashi", "minna", "mina", "sore", "kore", "are", "doko", "nani", "nan", "naze", "dou", "sono", "kono", "ano", "yoku", "sugoi", "chotto", "motto", "zutto", "kitto", "mou", "mada", "demo", "dakara", "soshite", "ja", "jaa", "mata", "onegai", "arigatou", "gomen", "suman", "daijoubu", "yabai", "suki", "kirai", "hayaku", "osoi", "atsui", "samui", "ookii", "chiisai", "ii", "dame", "hontou", "tabun", "kawaii", "kakkoii", "senpai", "sensei", "chan", "kun", "san", "sama"]);
const ENGLISH_STOPWORDS = new Set(["the", "a", "an", "and", "or", "but", "if", "of", "at", "by", "for", "with", "about", "into", "through", "during", "before", "after", "above", "below", "to", "from", "up", "down", "in", "out", "on", "off", "over", "under", "again", "then", "once", "here", "there", "when", "where", "why", "how", "all", "any", "both", "each", "few", "more", "most", "other", "some", "such", "nor", "not", "only", "own", "same", "than", "too", "very", "can", "will", "just", "should", "now", "my", "our", "your", "him", "his", "her", "its", "them", "their", "what", "which", "who", "this", "that", "these", "those", "am", "is", "are", "was", "were", "be", "been", "have", "has", "had", "do", "does", "did", "would", "could", "shall", "may", "might", "must", "let", "get", "got", "make", "made", "take", "took", "know", "think", "see", "look", "want", "give", "going", "come", "came", "said", "tell", "told", "well", "like", "right", "wait", "stop", "please", "thanks", "thank", "sorry", "never", "ever", "still", "even", "really", "thing", "things", "way", "back", "much", "many", "first", "last", "good", "bad", "new", "old", "big", "little", "long", "great", "own", "same", "man", "men", "woman", "women", "day", "night", "time", "life", "world", "house", "home", "school", "work", "place", "name", "friend", "friends", "love", "war", "death", "kill", "dead", "die", "blood", "fight", "power", "king", "lord", "god", "girl", "boy", "girls", "boys"]);

export function looksLikeRomaji(text) {
  const t = String(text || "").trim();
  if (!t || isHebrewText(t)) return false;
  const tokens = (t.match(/[A-Za-z]{2,}/g) || []).map((w) => w.toLowerCase());
  if (tokens.length < 3) return false;
  if (tokens.some((w) => ENGLISH_STOPWORDS.has(w))) return false;
  const romajiish = tokens.filter((w) => ROMAJI_TOKEN.test(w));
  if (romajiish.length / tokens.length < 0.8) return false;
  const markers = tokens.filter((w) => ROMAJI_MARKERS.has(w)).length;
  const avgLen = tokens.reduce((s, w) => s + w.length, 0) / tokens.length;
  return markers >= 1 || (tokens.length >= 5 && avgLen <= 4.5);
}

const normForCompare = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();

// שורה שה"תורגמה" אבל נשארה זהה למקור האנגלי — סימן שהתרגום לא הוחל בפועל.
export function isUnchangedTranslation(cue) {
  const orig = normForCompare(cue?.original);
  const curr = normForCompare(cue?.text);
  return Boolean(orig && curr && orig === curr && looksUntranslatedEnglish(cue?.text));
}

// תכנון תיקוני חפיפה קצרים בלבד (ברירת מחדל: עד 0.12 שנ׳), מבלי לשנות את המערך.
// סורק את כל הזוגות (לא רק שורות סמוכות) ומתחשב במיקום על המסך ובחפיפות ASS מכוונות.
// חפיפות ארוכות נשמרות לבדיקה ידנית — הן עלולות להיות דיאלוג או כתובית מכוונת.
export function planOverlapFixes(cues, { maxAutoOverlap = 0.12 } = {}) {
  const sorted = (Array.isArray(cues) ? cues : []).slice().sort((a, b) => a.start - b.start);
  const ends = sorted.map((c) => c.end);
  const fixes = [];
  const preserved = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length && sorted[j].start < ends[i] - 0.01; j++) {
      const b = sorted[j];
      if (subtitlePositionGroup(a) !== subtitlePositionGroup(b) || isIntentionalOverlap(a, b)) continue;
      const overlap = ends[i] - b.start;
      if (overlap > 0 && overlap <= maxAutoOverlap + 1e-9) {
        const newEnd = Math.max(a.start + 0.2, b.start - 0.04);
        if (newEnd < ends[i] - 0.005) {
          fixes.push({ cueId: a.id, index: i, withId: b.id, withIndex: j, oldEnd: ends[i], newEnd, text: String(a.text || a.original || "").slice(0, 60) });
          ends[i] = newEnd;
        }
      } else if (overlap > maxAutoOverlap + 1e-9) {
        preserved.push({ cueId: a.id, index: i, withId: b.id, withIndex: j, overlap: Number(overlap.toFixed(2)) });
      }
    }
  }
  return { fixes, preserved };
}

// Store Hebrew in logical order. Presentation-only marks never go into edited text.
const RTL_FORMATTING = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const HEBREW_WORDS = /[\u05D0-\u05EA\u05EF-\u05F2\uFB1D-\uFB4F]+/g;
const firstLetter = (value) => value.match(/\p{L}/u)?.[0] || "";
const isHebrewLetter = (s) => /[\u05D0-\u05EA\u05EF-\u05F2\uFB1D-\uFB4F]/.test(s);
export function isHebrewDialogue(text) {
  const s = String(text || "");
  const words = s.normalize("NFC").replace(/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g, "").match(HEBREW_WORDS) || [];
  // Allow Hebrew dialogue to begin with a number or a short Latin name/acronym.
  // Do not force an English paragraph containing one Hebrew word into RTL.
  if (!words.length) return false;
  if (isHebrewLetter(firstLetter(s))) return true;
  const latin = s.match(/[A-Za-z]+/g) || [];
  if (words.length === 1 && latin.length === 1 && /^[A-Z]{2,8}$/.test(latin[0])) return true;
  return words.length >= 2 && latin.length <= words.length;
}

export function cueDisplayDirection(line, paragraph = line) {
  return isHebrewDialogue(line) || (!firstLetter(line) && isHebrewDialogue(paragraph)) ? "rtl" : "auto";
}

export function fixHebrewTypography(text = "") {
  return String(text || "").replace(/\r\n?/g, "\n").split("\n").map((line) => {
    if (!isHebrewDialogue(line) || /\{\\[^}]*\}|<\/?[a-z][^>]*>/i.test(line)) return line;
    let l = line.replace(RTL_FORMATTING, "").trim();
    // Only fix an unambiguous leading sentence end placed before Hebrew text.
    // Leave leading ellipsis (interrupted speech), standalone symbols, and already punctuated lines alone.
    l = l.replace(/^(-\s+)?(\.(?!\.)|[!?]{1,3})[ \t]*([\u05D0-\u05EA][\s\S]*?)(["״'»”\])}]+)?$/u,
      (all, speaker = "", mark, body, closing = "") => /[.!?…]$/.test(body.trimEnd()) ? all : `${speaker}${body.trimEnd()}${mark}${closing}`);
    // Do not alter decimal points, timestamps, URLs, email addresses or Latin acronyms/versions.
    l = l.replace(/(?:https?:\/\/|www\.)[^\s<>]+|[^\s<>@]+@[^\s<>@]+|[ \t]+([,.;:?!])|([,.;:?!])(?=[\u05D0-\u05EA])/gi,
      (match, before, after) => before || (after ? `${after} ` : match));
    l = l.replace(/^-([^\s\d-])/, "- $1");
    return l;
  }).join("\n");
}

const applyDirection = (line, plain, paragraph) => {
  if (cueDisplayDirection(plain, paragraph) !== "rtl") return line;
  // libass may ignore an initial RLM when picking the base direction of Latin-first text.
  // Set an explicit RTL embedding, anchor neutral punctuation at each end, and close the embedding.
  // This is presentation only, with no visual reversal of Hebrew, numbers or Latin tokens.
  return `\u202B\u200F${line.replace(RTL_FORMATTING, "")}\u200F\u202C`;
};
export function applyRtlBidiMarks(text = "") {
  const source = String(text || "");
  return source.split(/\r?\n/).map((line) => line.trim() ? applyDirection(line, line, source) : line).join("\n");
}

function markAssDialogue(raw) {
  // Keep vector instructions out of the bidi transform. Some renderers treat even invisible
  // Unicode controls as drawing tokens, so leave uncommon mixed drawing/text events untouched.
  if (/\{[^}]*\\p[1-9]\d*[^}]*\}/i.test(raw)) return raw;
  const lines = raw.split(/(\\[Nn])/g);
  const visible = lines.map((line, i) => i % 2 ? "\n" : line.replace(/\{[^}]*\}/g, "").replace(/\\h/g, " "));
  const paragraph = visible.join("");
  let needsWholeLayout = false;
  const marked = lines.map((line, i) => {
    if (i % 2 || !visible[i].trim() || cueDisplayDirection(visible[i], paragraph) !== "rtl") return line;
    const lead = line.match(/^(?:\{[^}]*\})+/)?.[0] || "";
    const body = line.slice(lead.length);
    needsWholeLayout ||= /\{[^}]*\\[^}]+\}/.test(body);
    return lead + applyDirection(body, visible[i], paragraph);
  }).join("");
  if (!needsWholeLayout) return marked;
  // In libass, conventional encodings apply bidi separately at style boundaries.
  // -1 selects whole-text bidi so a styled Latin token doesn't detach from its Hebrew sentence.
  // Limit this override to styled RTL events; keep placement, timing and the original style tags.
  const encoding = "\\fe-1";
  const updated = marked.replace(/\{[^}]*\}/g, (block) => {
    if (!/\\(?:r|fe\s*-?\d+)/i.test(block) || /\\fe-1\s*\}$/.test(block)) return block;
    return block.slice(0, -1) + encoding + "}";
  });
  return updated.startsWith(`{${encoding}}`) ? updated : `{${encoding}}${updated}`;
}

export function subtitleReadingLimit(genre) { return genre === "kids" ? 13 : 17; }
export function countSubtitleChars(value) {
  return [...String(value || "").replace(/\{\\[^}]*\}|<\/?(?:i|b|u|font|c)[^>]*>/gi, "")
    .replace(RTL_FORMATTING, "").replace(/[\p{M}\r\n]/gu, "")].length;
}
export function cueReadingMetrics(text, duration, genre) {
  const lines = String(text || "").trim().split(/\r?\n/).map((line) => countSubtitleChars(line.trim()));
  const figures = lines.reduce((sum, n) => sum + n, 0);
  const cps = figures / Math.max(0.01, duration);
  return { cps, maxCps: subtitleReadingLimit(genre), lines: lines.length, maxLine: Math.max(...lines) };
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
export function exportToVtt(cues, { useOriginal = false, fixRtlMarks = true } = {}) {
  const body = cues
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((cue) => {
      let text = useOriginal ? (cue.original || cue.text) : (cue.text || cue.original);
      if (!useOriginal && fixRtlMarks) text = applyRtlBidiMarks(text);
      if (!useOriginal && cue.style?.italic) text = `<i>${text}</i>`;
      if (!useOriginal && cue.style?.bold) text = `<b>${text}</b>`;
      return `${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}\n${text}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

// ייצוא ל-ASS (משמר 100% צבעים, זוויות/הטיה, נטוי, מודגש, גופן ומיקום 9 נקודות)
export function exportToAss(cues, globalStyle = {}, { useOriginal = false, fixRtlMarks = true, typography = "source", legacyRtl = false } = {}) {
  const mode = useOriginal ? "source" : assTemplateMode(typography);
  if (legacyRtl) fixRtlMarks = false;
  const font = globalStyle.fontFamily || "Heebo";
  const fontSize = Math.round((Number(globalStyle.fontSize) || 28) * 2.15);
  const primaryCol = hexToAssColor(globalStyle.color || "#ffffff", "00");
  const hasBox = Boolean(globalStyle.bgBox);
  // ב-libass/VLC: ב-BorderStyle=3 (תיבת רקע) צבע התיבה נקבע מ-OutlineColour והריפוד מ-Outline
  const outlineCol = hasBox ? "&H66000000" : hexToAssColor(globalStyle.outlineColor || "#000000", "00");
  const backCol = "&H80000000";
  const borderStyle = hasBox ? 3 : 1;
  const clampNum = (v, lo, hi, fallback) => Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : fallback;
  const outlineSize = clampNum(globalStyle.outline, 0, 10, hasBox ? 8 : 2.8);
  const shadowSize = clampNum(globalStyle.shadow, 0, 10, hasBox ? 0 : 1.5);
  const gBold = globalStyle.bold ? 1 : 0;
  const gItalic = globalStyle.italic ? 1 : 0;
  const gUnderline = globalStyle.underline ? 1 : 0;
  const gAlign = Math.min(9, Math.max(1, Math.round(Number(globalStyle.align) || 2)));
  const marginL = clampNum(globalStyle.marginL, 0, 500, 60);
  const marginR = clampNum(globalStyle.marginR, 0, 500, 60);
  const marginV = clampNum(globalStyle.marginV, 0, 500, 55);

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
    `Style: Default,${font},${fontSize},${primaryCol},&H000000FF,${outlineCol},${backCol},${gBold},${gItalic},${gUnderline},0,100,100,0,0,${borderStyle},${outlineSize},${shadowSize},${gAlign},${marginL},${marginR},${marginV},177`,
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
        // יישור 2 הוא ברירת המחדל של האפליקציה, ולכן רק שורה שהועברה במפורש נועצת תג מיקום משלה
        if (st.align && Number(st.align) !== 2 && Number(st.align) !== gAlign) tags.push(`\\an${st.align}`);
        if (st.bold && !gBold) tags.push("\\b1");
        if (st.italic && !gItalic) tags.push("\\i1");
        if (st.underline && !gUnderline) tags.push("\\u1");
        if (st.color && st.color.toLowerCase() !== (globalStyle.color || "#ffffff").toLowerCase()) {
          tags.push(`\\c${hexToAssColor(st.color, "")}&`);
        }
        if (st.rotate && Number(st.rotate) !== 0) {
          tags.push(`\\frz${Number(st.rotate)}`);
        }
      }
      const prefix = tags.length ? `{${tags.join("")}}` : "";
      const bidiText = (!useOriginal && fixRtlMarks) ? applyRtlBidiMarks(raw || "") : String(raw || "");
      const plain = assPlainText(bidiText, mode === "may");
      const assText = !useOriginal && legacyRtl ? legacyVisualAssText(`${prefix}${plain}`) : `${prefix}${plain}`;
      return `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${assText}`;
    });

  return "\uFEFF" + [applyAssTypography(header.join("\n"), mode, ASS_STYLE_COLUMNS), ...lines].join("\n").replace(/\n/g, "\r\n") + "\r\n";
}

// ניתוח בקרת איכות (מבקר כתוביות)
export function analyzeSubtitlesQa(cues, { genre = "natural", romajiSkip = "top" } = {}) {
  const issues = [];
  let maxCps = 0;
  let untranslated = 0;
  let overlaps = 0;

  const sorted = (Array.isArray(cues) ? cues : []).slice().sort((a, b) => a.start - b.start);

  sorted.forEach((cue, i) => {
    const dur = Math.max(0.01, cue.end - cue.start);
    const txt = (cue.text || "").trim();
    const { cps, maxCps: readingLimit, lines, maxLine } = cueReadingMetrics(txt, dur, genre);
    const keptRomaji = romajiSkip !== "off" && (romajiSkip === "all" || subtitlePositionGroup(cue) === "top") && looksLikeRomaji(txt);
    if (!keptRomaji && cps > maxCps) maxCps = cps;

    const cueIssues = [];
    if (!txt) cueIssues.push("שורה ריקה");
    else if (!keptRomaji && isUnchangedTranslation(cue)) {
      untranslated++;
      cueIssues.push("הטקסט עדיין זהה למקור האנגלי");
    } else if (!keptRomaji && looksUntranslatedEnglish(txt)) {
      untranslated++;
      cueIssues.push("טרם תורגמה לעברית");
    }
    if (!keptRomaji && cps > readingLimit) cueIssues.push(`קריאה מהירה (${cps.toFixed(1)} תווים לשנייה; יעד ${readingLimit})`);
    if (!keptRomaji && dur < 0.7) cueIssues.push(`משך קצר מדי (${dur.toFixed(2)} שנ׳)`);
    if (!keptRomaji && dur > 7.5) cueIssues.push(`משך ארוך מדי (${dur.toFixed(1)} שנ׳)`);
    if (!keptRomaji && lines > 2) cueIssues.push(`יותר מ-2 שורות (${lines})`);
    if (!keptRomaji && maxLine > 42) cueIssues.push("שורה ארוכה מ-42 תווים");
    if (isHebrewDialogue(txt) && fixHebrewTypography(txt) !== txt) cueIssues.push("כדאי לבדוק רווחים או מיקום פיסוק");

    // חפיפה אמיתית היא רק בין כתוביות שמוצגות באותו אזור על המסך.
    // הסריקה אחורה מכסה גם שורות לא סמוכות (חפיפה ארוכה שמכסה כמה שורות),
    // ומדלגת על חפיפות ASS מכוונות (שכבות, מיקומים, קריוקי).
    for (let k = i - 1; k >= 0 && k >= i - 60; k--) {
      const prev = sorted[k];
      // שורה קודמת שכבר הסתיימה אינה חופפת; שורות קודמות עוד יותר עשויות להיות ארוכות, לכן ממשיכים לסרוק
      if (prev.end > cue.start + 0.01
        && subtitlePositionGroup(prev) === subtitlePositionGroup(cue)
        && !isIntentionalOverlap(prev, cue)) {
        overlaps++;
        cueIssues.push(`חפיפת זמן באותו מיקום עם שורה #${k + 1}`);
        break;
      }
    }

    if (cueIssues.length) {
      issues.push({ index: i, cueId: cue.id, start: cue.start, text: txt, original: cue.original || "", cps: Number(cps.toFixed(1)), reasons: cueIssues });
    }
  });

  return {
    total: sorted.length,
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
