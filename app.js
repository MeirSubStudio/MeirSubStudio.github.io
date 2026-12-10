import {
  uid, parseTimeToSec, formatSrtTime, formatShortClock,
  readSubtitleFileSmart, parseSubtitleText, createEmptyCue,
  fixHebrewTypography, smartWrapHebrew,
  exportToSrt, exportToAss, exportToVtt,
  analyzeSubtitlesQa, inspectMkvTracks
} from "./subtitle-engine.js";
import { loadAiSettings, saveAiSettings, translateCueBatch, testAiConnection } from "./translator-engine.js";
import {
  BROWSER_MUX_SAFE_LIMIT_BYTES, triggerBlobDownload,
  muxMkvInBrowser, exportUnlimitedMkvMuxBundle
} from "./mkv-exporter.js";

const AUTOSAVE_KEY = "meir_substudio_autosave_v1";
const $ = (id) => document.getElementById(id);

const state = {
  videoFile: null,
  videoObjectUrl: null,
  videoTracks: [],
  subFileName: "",
  cues: [],
  extraSubTracks: [],
  activeCueId: null,
  editingCueId: null,
  wasPlayingBeforeEdit: false,
  drawerOpen: false, // חלון הצד סגור כברירת מחדל!
  autoFollow: true,
  subVisible: true,
  globalStyle: {
    fontFamily: "Heebo",
    fontSize: 28,
    color: "#ffffff",
    outlineColor: "#000000",
    bgBox: true
  },
  undoStack: [],
  redoStack: [],
  aiAbortCtrl: null
};

// =========================================================================
// 🔔 התראות, Undo/Redo ושמירה אוטומטית
// =========================================================================
function showToast(msg, type = "info") {
  const host = $("toastContainer");
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => { el.style.opacity = "0"; setTimeout(() => el.remove(), 220); }, 3600);
}

function setBusy(on) {
  $("globalLoader")?.classList.toggle("hidden", !on);
}

function pushUndo() {
  state.undoStack.push(JSON.stringify(state.cues));
  if (state.undoStack.length > 40) state.undoStack.shift();
  state.redoStack = [];
  updateUndoButtons();
}

function updateUndoButtons() {
  $("btnUndo").disabled = state.undoStack.length === 0;
  $("btnRedo").disabled = state.redoStack.length === 0;
}

function undo() {
  if (!state.undoStack.length) return;
  state.redoStack.push(JSON.stringify(state.cues));
  state.cues = JSON.parse(state.undoStack.pop());
  updateUndoButtons();
  persistAutosave();
  refreshAllViews();
  showToast("↩️ הפעולה בוטלה", "info");
}

function redo() {
  if (!state.redoStack.length) return;
  state.undoStack.push(JSON.stringify(state.cues));
  state.cues = JSON.parse(state.redoStack.pop());
  updateUndoButtons();
  persistAutosave();
  refreshAllViews();
  showToast("↪️ הפעולה שוחזרה", "info");
}

let saveTimer = null;
function persistAutosave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({
        subFileName: state.subFileName,
        globalStyle: state.globalStyle,
        cues: state.cues
      }));
    } catch {}
  }, 350);
}

function loadAutosave() {
  try {
    const raw = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || "null");
    if (raw && Array.isArray(raw.cues) && raw.cues.length) {
      state.cues = raw.cues;
      state.subFileName = raw.subFileName || "";
      if (raw.globalStyle) state.globalStyle = { ...state.globalStyle, ...raw.globalStyle };
    }
  } catch {}
}

function escapeHtml(s = "") {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// =========================================================================
// 🎥 טעינת וידאו ענק מיידית (Zero-Copy) + זיהוי רצועות MKV
// =========================================================================
async function loadVideoFile(file) {
  if (!file) return;
  if (state.videoObjectUrl) URL.revokeObjectURL(state.videoObjectUrl);
  state.videoFile = file;
  state.videoObjectUrl = URL.createObjectURL(file);

  const video = $("videoPlayer");
  video.src = state.videoObjectUrl;
  video.classList.remove("hidden");
  $("emptyDropZone").classList.add("hidden");
  $("subtitleOverlayLayer").classList.remove("hidden");

  const gb = (file.size / (1024 ** 3)).toFixed(2);
  const sizeLabel = file.size >= 1024 ** 3 ? `${gb} GB` : `${(file.size / (1024 ** 2)).toFixed(1)} MB`;
  $("projectStatusSub").textContent = `${file.name} (${sizeLabel})${state.subFileName ? ` • ${state.subFileName}` : ""}`;
  $("expBaseName").value = file.name.replace(/\.[^.]+$/, "") + "_HE";

  // סריקה מהירה (<20ms) של רצועות שמע וכתוביות בקבצי MKV גם אם הקובץ שוקל 20GB
  state.videoTracks = await inspectMkvTracks(file);
  const audios = state.videoTracks.filter((t) => t.type === 2);
  const subs = state.videoTracks.filter((t) => t.type === 17);
  const summaryParts = [`📁 ${file.name} (${sizeLabel})`];
  if (audios.length) summaryParts.push(`🔊 ${audios.length} רצועות שמע (${audios.map((a) => a.lang).join(", ")})`);
  if (subs.length) summaryParts.push(`💬 ${subs.length} כתוביות מובנות`);
  $("videoTrackSummary").textContent = summaryParts.join(" • ");

  showToast(`🎥 הווידאו נטען מיידית (${sizeLabel})`, "success");
}

async function loadSubtitleFile(file) {
  if (!file) return;
  setBusy(true);
  try {
    const raw = await readSubtitleFileSmart(file);
    const parsed = parseSubtitleText(raw, file.name);
    if (!parsed.length) {
      showToast("❌ לא נמצאו שורות כתוביות תקינות בקובץ", "error");
      return;
    }
    pushUndo();
    state.cues = parsed;
    state.subFileName = file.name;
    if (!state.videoFile) {
      $("expBaseName").value = file.name.replace(/\.[^.]+$/, "") + "_HE";
    }
    $("projectStatusSub").textContent = `${state.videoFile ? state.videoFile.name + " • " : ""}${file.name} (${parsed.length} שורות)`;
    $("subtitleOverlayLayer").classList.remove("hidden");
    persistAutosave();
    refreshAllViews();
    showToast(`📝 נטענו ${parsed.length} שורות כתוביות (${file.name})`, "success");
  } catch (err) {
    showToast(`❌ שגיאה בטעינת הכתוביות: ${err.message}`, "error");
  } finally {
    setBusy(false);
  }
}

// =========================================================================
// 💬 רינדור הכתובית החיה על הווידאו + עריכה ישירה על הווידאו בזמן צפייה
// =========================================================================
function findCueAtTime(t) {
  return state.cues.find((c) => t >= c.start && t <= c.end) || null;
}

function renderActiveSubtitleOnVideo() {
  const layer = $("subtitleOverlayLayer");
  const box = $("activeSubDisplay");
  if (!layer || !box) return;

  if (!state.subVisible || !state.cues.length) {
    box.innerHTML = "";
    box.classList.add("hidden");
    return;
  }

  const video = $("videoPlayer");
  const now = video.currentTime || 0;
  const cue = state.editingCueId
    ? state.cues.find((c) => c.id === state.editingCueId)
    : findCueAtTime(now);

  const prevActive = state.activeCueId;
  state.activeCueId = cue ? cue.id : null;

  if (!cue) {
    box.innerHTML = "";
    box.classList.add("hidden");
  } else {
    box.classList.remove("hidden");
    const gs = state.globalStyle;
    const st = cue.style || {};
    const align = Number(st.align) || 2;
    layer.setAttribute("data-align", String(align));

    const txtColor = st.color || gs.color || "#ffffff";
    const outCol = gs.outlineColor || "#000000";
    box.style.fontFamily = `"${gs.fontFamily || "Heebo"}", sans-serif`;
    box.style.fontSize = `${Number(gs.fontSize) || 28}px`;
    box.style.color = txtColor;
    box.style.fontWeight = st.bold ? "800" : "600";
    box.style.fontStyle = st.italic ? "italic" : "normal";
    box.style.textDecoration = st.underline ? "underline" : "none";
    box.style.transform = st.rotate ? `rotate(${-Number(st.rotate)}deg)` : "";
    box.style.textShadow = `0 2px 6px ${outCol}, -1.5px -1.5px 0 ${outCol}, 1.5px -1.5px 0 ${outCol}, -1.5px 1.5px 0 ${outCol}, 1.5px 1.5px 0 ${outCol}`;
    box.classList.toggle("has-bg", Boolean(gs.bgBox));
    box.textContent = cue.text || cue.original || "";
  }

  if (prevActive !== state.activeCueId && state.drawerOpen) {
    highlightActiveDrawerCue();
  }
}

function openOnVideoEditor(cueId = null) {
  const video = $("videoPlayer");
  let cue = cueId ? state.cues.find((c) => c.id === cueId) : findCueAtTime(video.currentTime || 0);
  if (!cue && state.cues.length) {
    // מוצא את הכתובית הקרובה ביותר לזמן הנוכחי
    const t = video.currentTime || 0;
    cue = state.cues.reduce((best, c) => (Math.abs(c.start - t) < Math.abs(best.start - t) ? c : best), state.cues[0]);
  }
  if (!cue) {
    cue = addCueAtCurrentTime(false);
  }

  state.wasPlayingBeforeEdit = !video.paused;
  if (!video.paused) video.pause();

  state.editingCueId = cue.id;
  const idx = state.cues.findIndex((c) => c.id === cue.id);
  const st = cue.style || { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2 };
  cue.style = st;

  $("oveCueBadge").textContent = `#${idx + 1}`;
  $("oveTimeRange").textContent = `${formatSrtTime(cue.start)} → ${formatSrtTime(cue.end)}`;
  $("oveTextInput").value = cue.text || "";

  const origEl = $("oveOrigPreview");
  if (cue.original && cue.original !== cue.text) {
    origEl.textContent = `EN: ${cue.original}`;
    origEl.classList.remove("hidden");
  } else {
    origEl.classList.add("hidden");
  }

  document.querySelectorAll("[data-ove-toggle]").forEach((b) => {
    b.classList.toggle("active", Boolean(st[b.dataset.oveToggle]));
  });
  $("oveColorInput").value = st.color || state.globalStyle.color || "#ffffff";
  $("oveRotateRange").value = Number(st.rotate) || 0;
  $("oveRotateVal").textContent = `${Number(st.rotate) || 0}°`;
  $("oveAlignSelect").value = String(st.align || 2);

  updateOveCps(cue);
  $("onVideoEditor").classList.remove("hidden");
  renderActiveSubtitleOnVideo();
  setTimeout(() => $("oveTextInput").focus(), 30);
}

function updateOveCps(cue) {
  const dur = Math.max(0.1, cue.end - cue.start);
  const cps = ((cue.text || "").replace(/\n/g, "").length / dur).toFixed(1);
  const badge = $("oveCpsBadge");
  badge.textContent = `${cps} CPS`;
  badge.className = `badge ${Number(cps) > 22 ? "badge-warn" : "badge-ok"}`;
}

function closeOnVideoEditor(resumePlayback = false) {
  $("onVideoEditor").classList.add("hidden");
  state.editingCueId = null;
  renderActiveSubtitleOnVideo();
  if (state.drawerOpen) renderDrawerList();
  if (resumePlayback && state.wasPlayingBeforeEdit && state.videoFile) {
    $("videoPlayer").play().catch(() => {});
  }
}

function addCueAtCurrentTime(openEditor = true) {
  const t = Number(($("videoPlayer").currentTime || 0).toFixed(2));
  pushUndo();
  const cue = createEmptyCue(t, t + 3, "", "");
  state.cues.push(cue);
  state.cues.sort((a, b) => a.start - b.start);
  persistAutosave();
  refreshAllViews();
  if (openEditor) openOnVideoEditor(cue.id);
  return cue;
}

// =========================================================================
// 📋 חלון הצד (רשימת כתוביות לפי זמן — סגור כברירת מחדל)
// =========================================================================
function setDrawerOpen(open) {
  state.drawerOpen = Boolean(open);
  $("subtitleDrawer").classList.toggle("closed", !state.drawerOpen);
  $("btnToggleDrawer").classList.toggle("is-open", state.drawerOpen);
  if (state.drawerOpen) {
    renderDrawerList();
    highlightActiveDrawerCue();
  }
}

function renderDrawerList() {
  $("cueCountBadge").textContent = String(state.cues.length);
  $("drawerSummaryBadge").textContent = `${state.cues.length} שורות`;
  if (!state.drawerOpen) return;

  const listEl = $("drawerCueList");
  const q = ($("drawerSearchInput")?.value || "").trim().toLowerCase();
  const filter = $("drawerFilterSel")?.value || "all";

  const filtered = state.cues
    .map((c, idx) => ({ c, idx }))
    .filter(({ c, idx }) => {
      if (q && !(c.text + " " + c.original).toLowerCase().includes(q)) return false;
      if (filter === "untranslated") return !/[\u0590-\u05FF]/.test(c.text || "");
      if (filter === "styled") return Boolean(c.style?.italic || c.style?.bold || c.style?.rotate || c.style?.color || (c.style?.align && c.style.align !== 2));
      if (filter === "qa") {
        const dur = Math.max(0.01, c.end - c.start);
        const cps = (c.text || "").length / dur;
        const ov = idx > 0 && c.start < state.cues[idx - 1].end - 0.01;
        return cps > 22 || dur < 0.7 || ov || (c.text || "").split("\n").some((l) => l.length > 44);
      }
      return true;
    });

  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-drawer">אין שורות תואמות לחיפוש / לסינון הנוכחי.</div>`;
    return;
  }

  listEl.innerHTML = filtered.map(({ c, idx }) => {
    const dur = Math.max(0.01, c.end - c.start);
    const cps = ((c.text || "").replace(/\n/g, "").length / dur).toFixed(1);
    const styleBadges = [
      c.style?.bold ? "B" : "",
      c.style?.italic ? "I" : "",
      c.style?.rotate ? `${c.style.rotate}°` : "",
      c.style?.color ? "🎨" : ""
    ].filter(Boolean).join(" ");

    return `
      <div class="cue-card ${c.id === state.activeCueId ? "is-active" : ""}" data-cue-id="${c.id}">
        <div class="cue-card-head">
          <div style="display:flex;align-items:center;gap:5px;">
            <button type="button" class="btn btn-xs btn-glass" data-jump-cue="${c.id}" title="קפוץ לנקודת הזמן בסרטון">▶ #${idx + 1}</button>
            <span class="badge ${Number(cps) > 22 ? "badge-warn" : ""}">${cps} CPS</span>
            ${styleBadges ? `<span class="badge badge-accent">${escapeHtml(styleBadges)}</span>` : ""}
          </div>
          <div class="cue-time-inputs">
            <input type="text" class="cue-time-inp" data-time-start="${c.id}" value="${formatSrtTime(c.start)}" />
            <span>→</span>
            <input type="text" class="cue-time-inp" data-time-end="${c.id}" value="${formatSrtTime(c.end)}" />
          </div>
        </div>
        ${c.original ? `<div class="cue-orig">${escapeHtml(c.original)}</div>` : ""}
        <textarea class="cue-edit-area" rows="2" dir="rtl" data-edit-text="${c.id}">${escapeHtml(c.text || "")}</textarea>
        <div class="cue-card-foot">
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn btn-xs btn-glass" data-open-ove="${c.id}" title="ערוך על הווידאו ועצב סגנון">🎨 ערוך/עצב</button>
            <button type="button" class="btn btn-xs btn-primary" data-ai-single="${c.id}" title="תרגם/שפר שורה זו עם AI">✨ AI</button>
            <button type="button" class="btn btn-xs btn-glass" data-split-cue="${c.id}" title="פצל לשתי שורות">✂️</button>
          </div>
          <button type="button" class="btn btn-xs btn-danger" data-del-cue="${c.id}" title="מחק שורה">🗑️</button>
        </div>
      </div>
    `;
  }).join("");

  listEl.querySelectorAll("[data-jump-cue]").forEach((b) => {
    b.onclick = () => {
      const c = state.cues.find((x) => x.id === b.dataset.jumpCue);
      if (c) {
        $("videoPlayer").currentTime = c.start + 0.02;
        renderActiveSubtitleOnVideo();
      }
    };
  });

  listEl.querySelectorAll("[data-edit-text]").forEach((ta) => {
    ta.onfocus = () => { ta.dataset.before = ta.value; };
    ta.oninput = () => {
      const c = state.cues.find((x) => x.id === ta.dataset.editText);
      if (c) {
        c.text = ta.value;
        persistAutosave();
        if (c.id === state.activeCueId) renderActiveSubtitleOnVideo();
      }
    };
    ta.onblur = () => {
      if (ta.dataset.before !== undefined && ta.dataset.before !== ta.value) {
        state.undoStack.push(JSON.stringify(state.cues.map((x) => x.id === ta.dataset.editText ? { ...x, text: ta.dataset.before } : x)));
        updateUndoButtons();
      }
    };
  });

  listEl.querySelectorAll("[data-time-start], [data-time-end]").forEach((inp) => {
    inp.onchange = () => {
      const isStart = Boolean(inp.dataset.timeStart);
      const id = inp.dataset.timeStart || inp.dataset.timeEnd;
      const c = state.cues.find((x) => x.id === id);
      if (!c) return;
      pushUndo();
      const sec = parseTimeToSec(inp.value);
      if (isStart) c.start = Math.max(0, Math.min(sec, c.end - 0.1));
      else c.end = Math.max(c.start + 0.1, sec);
      state.cues.sort((a, b) => a.start - b.start);
      persistAutosave();
      refreshAllViews();
    };
  });

  listEl.querySelectorAll("[data-open-ove]").forEach((b) => {
    b.onclick = () => {
      const c = state.cues.find((x) => x.id === b.dataset.openOve);
      if (c) {
        $("videoPlayer").currentTime = c.start + 0.05;
        openOnVideoEditor(c.id);
      }
    };
  });

  listEl.querySelectorAll("[data-ai-single]").forEach((b) => {
    b.onclick = () => translateSingleCueById(b.dataset.aiSingle, b);
  });

  listEl.querySelectorAll("[data-split-cue]").forEach((b) => {
    b.onclick = () => {
      const idx = state.cues.findIndex((x) => x.id === b.dataset.splitCue);
      if (idx === -1) return;
      pushUndo();
      const c = state.cues[idx];
      const mid = Number(((c.start + c.end) / 2).toFixed(3));
      const lines = (c.text || "").split("\n");
      const firstTxt = lines.length > 1 ? lines[0] : c.text;
      const secondTxt = lines.length > 1 ? lines.slice(1).join("\n") : "";
      const copy = { ...JSON.parse(JSON.stringify(c)), id: uid("cue"), start: mid, text: secondTxt };
      c.end = mid;
      c.text = firstTxt;
      state.cues.splice(idx + 1, 0, copy);
      persistAutosave();
      refreshAllViews();
      showToast("✂️ השורה פוצלה לשתיים", "info");
    };
  });

  listEl.querySelectorAll("[data-del-cue]").forEach((b) => {
    b.onclick = () => {
      pushUndo();
      state.cues = state.cues.filter((x) => x.id !== b.dataset.delCue);
      persistAutosave();
      refreshAllViews();
      showToast("🗑️ השורה נמחקה", "info");
    };
  });
}

function highlightActiveDrawerCue() {
  const listEl = $("drawerCueList");
  listEl.querySelectorAll(".cue-card.is-active").forEach((el) => el.classList.remove("is-active"));
  if (!state.activeCueId) return;
  const activeEl = listEl.querySelector(`.cue-card[data-cue-id="${state.activeCueId}"]`);
  if (activeEl) {
    activeEl.classList.add("is-active");
    if (state.autoFollow && document.activeElement?.closest(".cue-card") !== activeEl) {
      activeEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }
}

function refreshAllViews() {
  $("cueCountBadge").textContent = String(state.cues.length);
  renderActiveSubtitleOnVideo();
  if (state.drawerOpen) renderDrawerList();
}

// =========================================================================
// ✨ תרגום AI (שורה בודדת + תרגום מלא באצוות עם חלון הקשר)
// =========================================================================
function getCurrentAiTranslateOpts() {
  return {
    provider: $("aiProviderQuick")?.value || loadAiSettings().provider,
    title: $("aiContextTitle")?.value.trim() || state.videoFile?.name || "",
    genre: $("aiContextGenre")?.value || "natural",
    glossary: $("aiGlossaryInput")?.value.trim() || "",
    criticPass: $("aiCheckCriticPass")?.checked !== false,
    nikud: Boolean($("aiCheckNikud")?.checked),
    onlyUntranslated: $("aiCheckOnlyUntranslated")?.checked !== false,
    autoRtl: $("aiCheckAutoRtl")?.checked !== false,
    batchSize: Number($("aiBatchSize")?.value || 35)
  };
}

async function translateSingleCueById(cueId, btnEl = null) {
  const idx = state.cues.findIndex((c) => c.id === cueId);
  if (idx === -1) return;
  const cue = state.cues[idx];
  const srcText = cue.original || cue.text;
  if (!srcText.trim()) return showToast("אין טקסט לתרגום בשורה זו", "error");

  const origLabel = btnEl?.textContent;
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = "⏳"; }
  setBusy(true);

  try {
    const prevCtx = state.cues.slice(Math.max(0, idx - 3), idx).map((c) => c.text || c.original);
    const nextCtx = state.cues.slice(idx + 1, idx + 4).map((c) => c.original || c.text);
    const res = await translateCueBatch({
      items: [{ i: idx, en: srcText, dur: Number((cue.end - cue.start).toFixed(2)) }],
      prevContext: prevCtx,
      nextContext: nextCtx,
      opts: getCurrentAiTranslateOpts()
    });
    if (res?.[0]?.he) {
      pushUndo();
      if (!cue.original) cue.original = srcText;
      cue.text = res[0].he;
      if (state.editingCueId === cue.id) {
        $("oveTextInput").value = cue.text;
        updateOveCps(cue);
      }
      persistAutosave();
      refreshAllViews();
      showToast("✨ השורה תורגמה ושופרה בהצלחה!", "success");
    }
  } catch (err) {
    showToast(`❌ שגיאת AI: ${err.message}`, "error");
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origLabel; }
    setBusy(false);
  }
}

async function runBatchAiTranslation() {
  if (!state.cues.length) return showToast("טען קודם קובץ כתוביות", "error");
  const opts = getCurrentAiTranslateOpts();
  const targets = state.cues
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => {
      if (!opts.onlyUntranslated) return true;
      return !/[\u0590-\u05FF]/.test(c.text || "");
    });

  if (!targets.length) return showToast("✅ כל השורות כבר מתורגמות לעברית!", "info");

  pushUndo();
  state.aiAbortCtrl = new AbortController();
  $("aiProgressBox").classList.remove("hidden");
  $("btnAiStartRun").disabled = true;
  $("btnAiCancelRun").classList.remove("hidden");
  setBusy(true);

  const batchSize = opts.batchSize;
  let doneCount = 0;

  try {
    for (let start = 0; start < targets.length; start += batchSize) {
      if (state.aiAbortCtrl.signal.aborted) break;
      const slice = targets.slice(start, start + batchSize);
      const firstIdx = slice[0].idx;
      const lastIdx = slice[slice.length - 1].idx;

      const prevCtx = state.cues.slice(Math.max(0, firstIdx - 4), firstIdx).map((c) => c.text || c.original);
      const nextCtx = state.cues.slice(lastIdx + 1, lastIdx + 4).map((c) => c.original || c.text);
      const items = slice.map(({ c, idx }) => ({
        i: idx,
        en: c.original || c.text,
        dur: Number((c.end - c.start).toFixed(2))
      }));

      $("aiProgressLabel").textContent = `מתרגם שורות ${start + 1}–${Math.min(targets.length, start + batchSize)} מתוך ${targets.length}...`;

      let translated = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          translated = await translateCueBatch({ items, prevContext: prevCtx, nextContext: nextCtx, opts, signal: state.aiAbortCtrl.signal });
          break;
        } catch (err) {
          if (state.aiAbortCtrl.signal.aborted || attempt === 2) throw err;
          $("aiProgressLog").textContent = `⏳ מנסה שוב בעוד ${(attempt + 1) * 2} שניות (${err.message})...`;
          await new Promise((r) => setTimeout(r, (attempt + 1) * 2000));
        }
      }

      if (Array.isArray(translated)) {
        translated.forEach((row) => {
          const targetCue = state.cues[row.i];
          if (targetCue && row.he) {
            if (!targetCue.original) targetCue.original = targetCue.text;
            targetCue.text = row.he;
          }
        });
      }

      doneCount += slice.length;
      const pct = Math.round((doneCount / targets.length) * 100);
      $("aiProgressPct").textContent = `${pct}%`;
      $("aiProgressFill").style.width = `${pct}%`;
      $("aiProgressLog").textContent = `✅ הושלמו ${doneCount} מתוך ${targets.length} שורות`;
      persistAutosave();
      refreshAllViews();
    }

    if (!state.aiAbortCtrl.signal.aborted) {
      showToast(`🎉 התרגום הושלם! (${doneCount} שורות תורגמו לעברית תקנית)`, "success");
    }
  } catch (err) {
    if (!state.aiAbortCtrl?.signal.aborted) {
      showToast(`❌ התרגום נעצר: ${err.message}`, "error");
    }
  } finally {
    state.aiAbortCtrl = null;
    $("btnAiStartRun").disabled = false;
    $("btnAiCancelRun").classList.add("hidden");
    setBusy(false);
  }
}

// =========================================================================
// 🔍 בקרת איכות QA + מודאל ייצוא ו-MKV
// =========================================================================
function openQaModal() {
  const report = analyzeSubtitlesQa(state.cues);
  $("qaStatsBar").innerHTML = `
    <div class="qa-stat"><strong>${report.total}</strong><span>סה״כ שורות</span></div>
    <div class="qa-stat"><strong>${report.untranslated}</strong><span>טרם תורגמו</span></div>
    <div class="qa-stat"><strong>${report.overlaps}</strong><span>חפיפות זמנים</span></div>
    <div class="qa-stat"><strong>${report.maxCps}</strong><span>מקסימום CPS</span></div>
    <div class="qa-stat"><strong>${report.issueCount}</strong><span>הערות QA</span></div>
  `;

  const list = $("qaIssueList");
  if (!report.issues.length) {
    list.innerHTML = `<div class="info-callout">✅ מעולה! לא נמצאו שום שגיאות תזמון, חפיפות או חריגות קריאה — הכתוביות מאושרות!</div>`;
  } else {
    list.innerHTML = report.issues.slice(0, 120).map((iss) => `
      <div class="qa-row" data-qa-jump="${iss.cueId}">
        <div>
          <strong>#${iss.index + 1} (${formatSrtTime(iss.start)})</strong>
          <div class="small-note">${escapeHtml(iss.text.slice(0, 70))}</div>
        </div>
        <span class="badge badge-warn">${escapeHtml(iss.reasons.join(" • "))}</span>
      </div>
    `).join("");

    list.querySelectorAll("[data-qa-jump]").forEach((row) => {
      row.onclick = () => {
        const c = state.cues.find((x) => x.id === row.dataset.qaJump);
        $("qaModal").classList.add("hidden");
        if (c) {
          $("videoPlayer").currentTime = c.start + 0.02;
          openOnVideoEditor(c.id);
        }
      };
    });
  }
  $("qaModal").classList.remove("hidden");
}

function renderExportModalState() {
  // רצועות קיימות שזוהו ב-MKV
  const tracksBox = $("mkvTracksContainer");
  const audios = state.videoTracks.filter((t) => t.type === 2);
  const subs = state.videoTracks.filter((t) => t.type === 17);

  if (state.videoTracks.length) {
    tracksBox.innerHTML = state.videoTracks.map((t) => {
      const icon = t.type === 1 ? "🎞️" : t.type === 2 ? "🔊" : "💬";
      return `<span class="track-pill">${icon} #${t.number} ${escapeHtml(t.lang.toUpperCase())} ${t.name ? `(${escapeHtml(t.name)})` : ""} ${t.isDefault ? "★" : ""}</span>`;
    }).join("");
  } else {
    tracksBox.innerHTML = `<span class="muted small-note">${state.videoFile ? "קובץ וידאו טעון — כל רצועות השמע והווידאו המקוריות יישמרו במלואן." : "טען קובץ וידאו כדי לייצא קובץ MKV עם כתוביות צמודות."}</span>`;
  }

  // תפריט בחירת שפת כתובית ברירת מחדל
  const subSel = $("mkvDefaultSubSel");
  const subOpts = [`<option value="new_he">🇮🇱 עברית (הכתובית הערוכה החדשה — ברירת מחדל)</option>`];
  if ($("mkvIncludeOrigEn").checked && state.cues.some((c) => c.original)) {
    subOpts.push(`<option value="orig_en">🇬🇧 English (רצועת המקור)</option>`);
  }
  state.extraSubTracks.forEach((tr) => {
    subOpts.push(`<option value="${escapeHtml(tr.id)}">🌍 ${escapeHtml(tr.lang.toUpperCase())} — ${escapeHtml(tr.title)}</option>`);
  });
  subs.forEach((s, i) => {
    subOpts.push(`<option value="existing_sub_${i}">📦 קיימת בווידאו: ${escapeHtml(s.lang.toUpperCase())} ${escapeHtml(s.name)}</option>`);
  });
  subSel.innerHTML = subOpts.join("");

  // תפריט בחירת שפת שמע ברירת מחדל
  const audioSel = $("mkvDefaultAudioSel");
  const audioOpts = [`<option value="keep">שמור שפת שמע ברירת מחדל מקורית</option>`];
  audios.forEach((a, i) => {
    audioOpts.push(`<option value="existing_audio_${i}">🔊 רצועה ${i + 1}: ${escapeHtml(a.lang.toUpperCase())} ${a.name ? `— ${escapeHtml(a.name)}` : ""}</option>`);
  });
  audioSel.innerHTML = audioOpts.join("");

  // רשימת כתוביות נוספות שצורפו
  $("extraTracksList").innerHTML = state.extraSubTracks.map((tr) => `
    <div class="extra-track-row">
      <span>💬 <strong>${escapeHtml(tr.lang.toUpperCase())}</strong> — ${escapeHtml(tr.name)}</span>
      <button type="button" class="btn btn-xs btn-danger" data-rm-extra="${escapeHtml(tr.id)}">✕</button>
    </div>
  `).join("");
  $("extraTracksList").querySelectorAll("[data-rm-extra]").forEach((b) => {
    b.onclick = () => {
      state.extraSubTracks = state.extraSubTracks.filter((x) => x.id !== b.dataset.rmExtra);
      renderExportModalState();
    };
  });

  // הודעת התאמה חכמה לגודל הווידאו
  const notice = $("mkvSizeNotice");
  const isLarge = Boolean(state.videoFile && state.videoFile.size > BROWSER_MUX_SAFE_LIMIT_BYTES);
  notice.className = `info-callout ${isLarge ? "is-large" : ""}`;
  if (!state.videoFile) {
    notice.textContent = "💡 ניתן להוריד כבר עכשיו את קבצי הכתוביות (.ASS / .SRT / .VTT), או לטעון וידאו לאיחוד MKV.";
  } else if (isLarge) {
    const gb = (state.videoFile.size / (1024 ** 3)).toFixed(2);
    notice.textContent = `🚀 זוהה וידאו גדול (${gb} GB)! בגלל מגבלת זיכרון של דפדפנים (~1.5GB), לחץ על "איחוד MKV מהיר לכל גודל" — תקבל את קבצי הכתוביות + סקריפט מוכן ללחיצה כפולה שמאחד את הקובץ המלא תוך ~4 שניות עם בחירת שפות ברירת המחדל ו-0 איבוד איכות.`;
  } else {
    notice.textContent = `⚡ הווידאו מתאים לאיחוד ישיר בדפדפן (${(state.videoFile.size / (1024 ** 2)).toFixed(1)} MB) — או באמצעות איחוד אקספרס על המחשב.`;
  }
  $("btnMuxBrowserMkv").disabled = !state.videoFile || isLarge;
}

function getMainSubExportPayload(ext) {
  const rtl = $("expFixRtlMarks")?.checked !== false;
  if (ext === "ass") return exportToAss(state.cues, state.globalStyle);
  if (ext === "vtt") return exportToVtt(state.cues);
  return exportToSrt(state.cues, { fixRtlMarks: rtl });
}

// =========================================================================
// 🔌 חיבור כל האירועים וקיצורי המקלדת
// =========================================================================
function bindEvents() {
  const video = $("videoPlayer");

  // טעינת קבצים (כפתורים + גרירה לכל מקום בדף)
  $("btnLoadVideo").onclick = () => $("fileInputVideo").click();
  $("btnHeroVideo").onclick = () => $("fileInputVideo").click();
  $("btnLoadSubs").onclick = () => $("fileInputSubs").click();
  $("btnHeroSubs").onclick = () => $("fileInputSubs").click();
  $("btnCreateBlankSub").onclick = () => {
    $("emptyDropZone").classList.add("hidden");
    $("subtitleOverlayLayer").classList.remove("hidden");
    addCueAtCurrentTime(true);
  };

  $("fileInputVideo").onchange = (e) => { if (e.target.files?.[0]) loadVideoFile(e.target.files[0]); e.target.value = ""; };
  $("fileInputSubs").onchange = (e) => { if (e.target.files?.[0]) loadSubtitleFile(e.target.files[0]); e.target.value = ""; };
  $("btnAddExtraSubTrack").onclick = () => $("fileInputExtraSub").click();
  $("fileInputExtraSub").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const content = await readSubtitleFileSmart(f);
    const lang = prompt("קוד שפה בן 3 אותיות (למשל eng / heb / jpn / spa / rus):", "eng") || "und";
    state.extraSubTracks.push({ id: uid("ext"), name: f.name, title: `${lang.toUpperCase()} (${f.name})`, lang: lang.trim().toLowerCase(), ext: (f.name.split(".").pop() || "srt").toLowerCase(), content });
    renderExportModalState();
    e.target.value = "";
  };

  // Drag & Drop גלובלי
  let dragDepth = 0;
  document.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; $("dragOverlay").classList.remove("hidden"); });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $("dragOverlay").classList.add("hidden"); });
  document.addEventListener("drop", async (e) => {
    e.preventDefault(); dragDepth = 0; $("dragOverlay").classList.add("hidden");
    for (const file of Array.from(e.dataTransfer?.files || [])) {
      if (/\.(srt|ass|ssa|vtt|sbv|sub)$/i.test(file.name)) await loadSubtitleFile(file);
      else if (file.type.startsWith("video/") || /\.(mkv|mp4|webm|mov|avi|m4v)$/i.test(file.name)) await loadVideoFile(file);
    }
  });

  // אירועי וידאו
  video.addEventListener("timeupdate", () => {
    $("curTimeLbl").textContent = formatShortClock(video.currentTime);
    if (video.duration) $("videoScrubber").value = Math.round((video.currentTime / video.duration) * 1000);
    renderActiveSubtitleOnVideo();
  });
  video.addEventListener("loadedmetadata", () => {
    $("durTimeLbl").textContent = formatShortClock(video.duration);
    renderActiveSubtitleOnVideo();
  });
  video.addEventListener("play", () => { $("btnPlayPause").textContent = "⏸️"; });
  video.addEventListener("pause", () => { $("btnPlayPause").textContent = "▶️"; });
  video.addEventListener("error", () => {
    showToast("⚠️ הדפדפן אינו מפענח חלק מקודקי הווידאו/שמע בקובץ זה — עדיין ניתן לערוך כתוביות ולאחד MKV בצורה מלאה!", "error");
  });

  $("videoScrubber").oninput = (e) => {
    if (video.duration) video.currentTime = (Number(e.target.value) / 1000) * video.duration;
  };
  $("btnPlayPause").onclick = () => { if (!state.videoFile) return; video.paused ? video.play().catch(() => {}) : video.pause(); };
  $("btnSeekBack").onclick = () => { video.currentTime = Math.max(0, video.currentTime - 3); };
  $("btnSeekFwd").onclick = () => { video.currentTime = Math.min(video.duration || 99999, video.currentTime + 3); };
  $("playbackRateSel").onchange = (e) => { video.playbackRate = Number(e.target.value) || 1; };
  $("btnFullscreen").onclick = () => {
    const stage = $("videoStage");
    if (document.fullscreenElement) document.exitFullscreen();
    else stage.requestFullscreen?.();
  };
  $("btnToggleSubVisible").onclick = (e) => {
    state.subVisible = !state.subVisible;
    e.currentTarget.classList.toggle("active-soft", state.subVisible);
    renderActiveSubtitleOnVideo();
  };

  // ניווט בין כתוביות
  $("btnPrevCue").onclick = () => {
    const t = video.currentTime || 0;
    const prev = state.cues.slice().reverse().find((c) => c.start < t - 0.35);
    if (prev) { video.currentTime = prev.start + 0.02; renderActiveSubtitleOnVideo(); }
  };
  $("btnNextCue").onclick = () => {
    const t = video.currentTime || 0;
    const next = state.cues.find((c) => c.start > t + 0.15);
    if (next) { video.currentTime = next.start + 0.02; renderActiveSubtitleOnVideo(); }
  };

  // עריכה ישירה על הווידאו!
  $("activeSubDisplay").onclick = () => openOnVideoEditor();
  $("btnEditCurrentOnVideo").onclick = () => openOnVideoEditor();
  $("btnAddCueHere").onclick = () => addCueAtCurrentTime(true);

  const getEditingCue = () => state.cues.find((c) => c.id === state.editingCueId);

  $("oveTextInput").oninput = () => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.text = $("oveTextInput").value;
    updateOveCps(cue);
    renderActiveSubtitleOnVideo();
  };

  document.querySelectorAll("[data-ove-toggle]").forEach((btn) => {
    btn.onclick = () => {
      const cue = getEditingCue();
      if (!cue) return;
      pushUndo();
      const prop = btn.dataset.oveToggle;
      cue.style[prop] = !cue.style[prop];
      btn.classList.toggle("active", cue.style[prop]);
      renderActiveSubtitleOnVideo();
      persistAutosave();
    };
  });

  $("btnOveQuotes").onclick = () => {
    const cue = getEditingCue();
    if (!cue) return;
    pushUndo();
    const t = ($("oveTextInput").value || "").trim().replace(/^["״']|["״']$/g, "");
    cue.text = `״${t}״`;
    $("oveTextInput").value = cue.text;
    renderActiveSubtitleOnVideo();
    persistAutosave();
  };

  $("btnOveRtlFix").onclick = () => {
    const cue = getEditingCue();
    if (!cue) return;
    pushUndo();
    cue.text = fixHebrewTypography($("oveTextInput").value);
    $("oveTextInput").value = cue.text;
    renderActiveSubtitleOnVideo();
    persistAutosave();
  };

  $("oveColorInput").oninput = (e) => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style.color = e.target.value;
    renderActiveSubtitleOnVideo();
    persistAutosave();
  };

  $("oveRotateRange").oninput = (e) => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style.rotate = Number(e.target.value) || 0;
    $("oveRotateVal").textContent = `${cue.style.rotate}°`;
    renderActiveSubtitleOnVideo();
    persistAutosave();
  };

  $("oveAlignSelect").onchange = (e) => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style.align = Number(e.target.value) || 2;
    renderActiveSubtitleOnVideo();
    persistAutosave();
  };

  $("btnOveResetStyle").onclick = () => {
    const cue = getEditingCue();
    if (!cue) return;
    pushUndo();
    cue.style = { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2 };
    openOnVideoEditor(cue.id);
    persistAutosave();
  };

  document.querySelectorAll("[data-nudge-start], [data-nudge-end]").forEach((btn) => {
    btn.onclick = () => {
      const cue = getEditingCue();
      if (!cue) return;
      const ds = Number(btn.dataset.nudgeStart || 0) / 1000;
      const de = Number(btn.dataset.nudgeEnd || 0) / 1000;
      if (ds) cue.start = Math.max(0, Math.min(cue.end - 0.15, cue.start + ds));
      if (de) cue.end = Math.max(cue.start + 0.15, cue.end + de);
      $("oveTimeRange").textContent = `${formatSrtTime(cue.start)} → ${formatSrtTime(cue.end)}`;
      updateOveCps(cue);
      persistAutosave();
    };
  });

  $("btnOveAiLine").onclick = () => { if (state.editingCueId) translateSingleCueById(state.editingCueId, $("btnOveAiLine")); };
  $("btnOveSwapOrig").onclick = () => {
    const cue = getEditingCue();
    if (!cue || !cue.original) return showToast("אין טקסט מקור נפרד לשורה זו", "info");
    pushUndo();
    const tmp = cue.text;
    cue.text = cue.original;
    cue.original = tmp;
    $("oveTextInput").value = cue.text;
    renderActiveSubtitleOnVideo();
    persistAutosave();
  };
  $("btnOveDeleteCue").onclick = () => {
    if (!state.editingCueId) return;
    pushUndo();
    state.cues = state.cues.filter((c) => c.id !== state.editingCueId);
    persistAutosave();
    closeOnVideoEditor(false);
    refreshAllViews();
    showToast("🗑️ הכתובית נמחקה", "info");
  };
  $("btnOveCancel").onclick = () => closeOnVideoEditor(false);
  $("btnOveSaveResume").onclick = () => { persistAutosave(); closeOnVideoEditor(true); };

  // סגנון גלובלי מהיר
  const syncGlobalStyle = () => {
    state.globalStyle = {
      fontFamily: $("globalFontSel").value,
      fontSize: Number($("globalFontSize").value) || 28,
      color: $("globalTextColor").value,
      outlineColor: $("globalOutlineColor").value,
      bgBox: $("globalBgBoxCheck").checked
    };
    $("globalFontSizeVal").textContent = `${state.globalStyle.fontSize}px`;
    persistAutosave();
    renderActiveSubtitleOnVideo();
  };
  ["globalFontSel", "globalFontSize", "globalTextColor", "globalOutlineColor", "globalBgBoxCheck"].forEach((id) => {
    $(id).addEventListener("input", syncGlobalStyle);
    $(id).addEventListener("change", syncGlobalStyle);
  });

  // חלון צד מתקפל
  $("btnToggleDrawer").onclick = () => setDrawerOpen(!state.drawerOpen);
  $("btnCloseDrawer").onclick = () => setDrawerOpen(false);
  $("drawerSearchInput").oninput = renderDrawerList;
  $("drawerFilterSel").onchange = renderDrawerList;
  $("btnDrawerAddCue").onclick = () => addCueAtCurrentTime(true);
  $("btnDrawerAutoFollow").onclick = (e) => {
    state.autoFollow = !state.autoFollow;
    e.currentTarget.classList.toggle("active-soft", state.autoFollow);
  };

  // סנכרון זמן גלובלי + חיפוש והחלפה
  $("btnDrawerShiftTime").onclick = () => {
    $("utilModalTitle").textContent = "⏱️ הזזת סנכרון זמנים לכל הכתוביות";
    $("utilModalBody").innerHTML = `
      <div class="form-group">
        <label for="utilShiftMs">הזזה במילישניות (חיובי = איחור, שלילי = הקדמה. למשל: 500 או -1200)</label>
        <input type="number" id="utilShiftMs" class="input-glass" dir="ltr" value="0" step="100" />
      </div>
    `;
    $("btnUtilApply").onclick = () => {
      const ms = Number($("utilShiftMs").value || 0);
      if (!ms) return;
      pushUndo();
      const dSec = ms / 1000;
      state.cues.forEach((c) => {
        c.start = Math.max(0, c.start + dSec);
        c.end = Math.max(c.start + 0.2, c.end + dSec);
      });
      persistAutosave();
      refreshAllViews();
      $("utilityModal").classList.add("hidden");
      showToast(`⏱️ כל הכתוביות הוזזו ב-${ms}ms`, "success");
    };
    $("utilityModal").classList.remove("hidden");
  };

  $("btnDrawerFindReplace").onclick = () => {
    $("utilModalTitle").textContent = "🔁 חיפוש והחלפה בכל הכתוביות";
    $("utilModalBody").innerHTML = `
      <div class="form-group"><label for="utilFindTxt">חפש טקסט</label><input type="text" id="utilFindTxt" class="input-glass" /></div>
      <div class="form-group"><label for="utilRepTxt">החלף ב-</label><input type="text" id="utilRepTxt" class="input-glass" /></div>
    `;
    $("btnUtilApply").onclick = () => {
      const find = $("utilFindTxt").value;
      const rep = $("utilRepTxt").value;
      if (!find) return;
      pushUndo();
      let count = 0;
      state.cues.forEach((c) => {
        if ((c.text || "").includes(find)) {
          c.text = c.text.split(find).join(rep);
          count++;
        }
      });
      persistAutosave();
      refreshAllViews();
      $("utilityModal").classList.add("hidden");
      showToast(`🔁 הוחלף ב-${count} שורות`, "success");
    };
    $("utilityModal").classList.remove("hidden");
  };

  // Undo / Redo
  $("btnUndo").onclick = undo;
  $("btnRedo").onclick = redo;

  // מודאלים: AI, QA, ייצוא והגדרות
  $("btnOpenAiModal").onclick = () => {
    $("aiProviderQuick").value = loadAiSettings().provider;
    $("aiTranslateModal").classList.remove("hidden");
  };
  $("btnAiOpenKeys").onclick = () => {
    $("aiTranslateModal").classList.add("hidden");
    openSettingsModal();
  };
  $("btnAiStartRun").onclick = runBatchAiTranslation;
  $("btnAiCancelRun").onclick = () => { state.aiAbortCtrl?.abort(); showToast("⏹ התרגום נעצר", "info"); };

  $("btnOpenQaModal").onclick = openQaModal;
  $("btnQaFixOverlaps").onclick = () => {
    pushUndo();
    let fixed = 0;
    for (let i = 1; i < state.cues.length; i++) {
      if (state.cues[i].start < state.cues[i - 1].end) {
        state.cues[i - 1].end = Math.max(state.cues[i - 1].start + 0.2, state.cues[i].start - 0.04);
        fixed++;
      }
    }
    persistAutosave(); refreshAllViews(); openQaModal();
    showToast(`🛠️ תוקנו ${fixed} חפיפות זמן`, "success");
  };
  $("btnQaFixPunct").onclick = () => {
    pushUndo();
    state.cues.forEach((c) => { c.text = fixHebrewTypography(c.text); });
    persistAutosave(); refreshAllViews(); openQaModal();
    showToast("🛠️ פיסוק, רווחים ודיאלוגים תוקנו בכל הקובץ!", "success");
  };
  $("btnQaWrapLines").onclick = () => {
    pushUndo();
    state.cues.forEach((c) => { c.text = smartWrapHebrew(c.text, 42); });
    persistAutosave(); refreshAllViews(); openQaModal();
    showToast("↩️ שורות ארוכות פוצלו בצורה מאוזנת!", "success");
  };

  $("btnOpenExportModal").onclick = () => { renderExportModalState(); $("exportModal").classList.remove("hidden"); };
  $("mkvIncludeOrigEn").onchange = renderExportModalState;

  $("btnExportAss").onclick = () => {
    if (!state.cues.length) return showToast("אין כתוביות לייצוא", "error");
    triggerBlobDownload(getMainSubExportPayload("ass"), `${$("expBaseName").value.trim() || "subtitles_he"}.ass`, "text/plain;charset=utf-8");
    showToast("🎨 קובץ ASS מעוצב הורד בהצלחה!", "success");
  };
  $("btnExportSrt").onclick = () => {
    if (!state.cues.length) return showToast("אין כתוביות לייצוא", "error");
    triggerBlobDownload("\uFEFF" + getMainSubExportPayload("srt"), `${$("expBaseName").value.trim() || "subtitles_he"}.srt`, "text/plain;charset=utf-8");
    showToast("📄 קובץ SRT עברי תקני הורד בהצלחה!", "success");
  };
  $("btnExportVtt").onclick = () => {
    if (!state.cues.length) return showToast("אין כתוביות לייצוא", "error");
    triggerBlobDownload(getMainSubExportPayload("vtt"), `${$("expBaseName").value.trim() || "subtitles_he"}.vtt`, "text/vtt;charset=utf-8");
    showToast("🌐 קובץ VTT הורד בהצלחה!", "success");
  };

  const buildMkvOpts = () => {
    const ext = $("mkvSubFormatSel").value || "ass";
    const includeEn = $("mkvIncludeOrigEn").checked && state.cues.some((c) => c.original);
    return {
      videoFile: state.videoFile,
      videoFileName: state.videoFile?.name || "movie.mkv",
      mainSubContent: getMainSubExportPayload(ext),
      mainSubExt: ext,
      origEnSubContent: includeEn ? exportToSrt(state.cues, { useOriginal: true, fixRtlMarks: false }) : "",
      extraSubTracks: state.extraSubTracks,
      existingTracks: state.videoTracks,
      defaultSubChoice: $("mkvDefaultSubSel").value || "new_he",
      defaultAudioChoice: $("mkvDefaultAudioSel").value || "keep",
      outputBaseName: $("expBaseName").value.trim() || "video_HE"
    };
  };

  $("btnMuxBrowserMkv").onclick = async () => {
    if (!state.cues.length || !state.videoFile) return showToast("יש לטעון גם וידאו וגם כתוביות", "error");
    $("mkvMuxProgressBox").classList.remove("hidden");
    $("btnMuxBrowserMkv").disabled = true;
    setBusy(true);
    try {
      await muxMkvInBrowser({
        ...buildMkvOpts(),
        onProgress: (pct, msg) => {
          $("mkvMuxPctLbl").textContent = `${pct}%`;
          $("mkvMuxFill").style.width = `${pct}%`;
          $("mkvMuxStatusLbl").textContent = msg;
        }
      });
      showToast("🎉 קובץ ה-MKV עם הכתוביות הצמודות הורד בהצלחה!", "success");
    } catch (err) {
      showToast(`⚠️ ${err.message}`, "error");
    } finally {
      $("btnMuxBrowserMkv").disabled = false;
      setBusy(false);
    }
  };

  $("btnMuxScriptWin").onclick = () => {
    if (!state.cues.length) return showToast("אין כתוביות לייצוא", "error");
    exportUnlimitedMkvMuxBundle({ ...buildMkvOpts(), platform: "win" });
    showToast("🚀 הורדו קבצי הכתוביות + סקריפט האיחוד ל-Windows (שים בתיקיית הסרט והפעל בלחיצה כפולה!)", "success");
  };
  $("btnMuxScriptUnix").onclick = () => {
    if (!state.cues.length) return showToast("אין כתוביות לייצוא", "error");
    exportUnlimitedMkvMuxBundle({ ...buildMkvOpts(), platform: "unix" });
    showToast("🍎 הורדו קבצי הכתוביות + סקריפט האיחוד ל-Mac/Linux!", "success");
  };

  // הגדרות
  const openSettingsModal = () => {
    const s = loadAiSettings();
    $("setGeminiKey").value = s.geminiKey;
    $("setGeminiModel").value = s.geminiModel;
    $("setOpenRouterKey").value = s.openRouterKey;
    $("setGroqKey").value = s.groqKey;
    $("aiTestResult").textContent = "";
    $("settingsModal").classList.remove("hidden");
  };
  $("btnOpenSettings").onclick = openSettingsModal;
  $("btnSaveSettings").onclick = () => {
    saveAiSettings({
      geminiKey: $("setGeminiKey").value.trim(),
      geminiModel: $("setGeminiModel").value,
      openRouterKey: $("setOpenRouterKey").value.trim(),
      groqKey: $("setGroqKey").value.trim()
    });
    showToast("💾 הגדרות ה-AI נשמרו!", "success");
  };
  $("btnTestAiKey").onclick = async () => {
    $("btnSaveSettings").click();
    $("aiTestResult").textContent = "⏳ בודק...";
    try {
      const sample = await testAiConnection($("aiProviderQuick").value || loadAiSettings().provider);
      $("aiTestResult").textContent = `✅ עובד! דוגמה: "${sample}"`;
    } catch (err) {
      $("aiTestResult").textContent = `❌ ${err.message}`;
    }
  };

  // גיבוי וטעינת פרויקט JSON
  $("btnExportProjectJson").onclick = () => {
    triggerBlobDownload(JSON.stringify({ app: "Meir SubStudio", version: 1, subFileName: state.subFileName, globalStyle: state.globalStyle, cues: state.cues }, null, 2), `${$("expBaseName").value || "project"}_substudio.json`, "application/json");
    showToast("📦 קובץ הפרויקט הורד", "success");
  };
  $("btnImportProjectJson").onclick = () => $("fileInputProjectJson").click();
  $("fileInputProjectJson").onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      if (!Array.isArray(parsed.cues)) throw new Error("קובץ פרויקט לא תקין");
      pushUndo();
      state.cues = parsed.cues;
      state.subFileName = parsed.subFileName || f.name;
      if (parsed.globalStyle) state.globalStyle = { ...state.globalStyle, ...parsed.globalStyle };
      applyGlobalStyleToInputs();
      persistAutosave();
      refreshAllViews();
      $("settingsModal").classList.add("hidden");
      showToast(`📥 נטען פרויקט (${state.cues.length} שורות)`, "success");
    } catch (err) { showToast(`❌ ${err.message}`, "error"); }
    finally { e.target.value = ""; }
  };
  $("btnClearProject").onclick = () => {
    if (!confirm("לנקות את כל שורות הכתוביות הנוכחיות?")) return;
    pushUndo();
    state.cues = [];
    state.subFileName = "";
    localStorage.removeItem(AUTOSAVE_KEY);
    refreshAllViews();
    $("settingsModal").classList.add("hidden");
    showToast("🧹 הכתוביות נוקו", "info");
  };

  // סגירת מודאלים
  document.querySelectorAll("[data-close-modal]").forEach((b) => {
    b.onclick = () => $(b.dataset.closeModal)?.classList.add("hidden");
  });
  document.querySelectorAll(".modal-overlay").forEach((ov) => {
    ov.addEventListener("click", (e) => { if (e.target === ov) ov.classList.add("hidden"); });
  });

  // קיצורי מקלדת
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !$("onVideoEditor").classList.contains("hidden")) {
      e.preventDefault();
      $("btnOveSaveResume").click();
      return;
    }
    if (e.key === "Escape") {
      if (!$("onVideoEditor").classList.contains("hidden")) { closeOnVideoEditor(false); return; }
      document.querySelectorAll(".modal-overlay:not(.hidden)").forEach((m) => m.classList.add("hidden"));
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
      e.preventDefault(); undo(); return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y" && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
      e.preventDefault(); redo(); return;
    }
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (document.querySelector(".modal-overlay:not(.hidden)")) return;

    if (e.code === "Space") { e.preventDefault(); $("btnPlayPause").click(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); $("btnSeekBack").click(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); $("btnSeekFwd").click(); }
    else if (e.key === "[") $("btnPrevCue").click();
    else if (e.key === "]") $("btnNextCue").click();
    else if (e.key.toLowerCase() === "e") { e.preventDefault(); openOnVideoEditor(); }
    else if (e.key.toLowerCase() === "l") { e.preventDefault(); setDrawerOpen(!state.drawerOpen); }
    else if (e.key.toLowerCase() === "f") { e.preventDefault(); $("btnFullscreen").click(); }
  });
}

function applyGlobalStyleToInputs() {
  $("globalFontSel").value = state.globalStyle.fontFamily || "Heebo";
  $("globalFontSize").value = state.globalStyle.fontSize || 28;
  $("globalFontSizeVal").textContent = `${state.globalStyle.fontSize || 28}px`;
  $("globalTextColor").value = state.globalStyle.color || "#ffffff";
  $("globalOutlineColor").value = state.globalStyle.outlineColor || "#000000";
  $("globalBgBoxCheck").checked = state.globalStyle.bgBox !== false;
}

(function boot() {
  loadAutosave();
  applyGlobalStyleToInputs();
  bindEvents();
  if (state.cues.length) {
    $("subtitleOverlayLayer").classList.remove("hidden");
    $("projectStatusSub").textContent = `שוחזר פרויקט אחרון: ${state.subFileName || "כתוביות"} (${state.cues.length} שורות)`;
  }
  refreshAllViews();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
})();