import {
  uid, parseTimeToSec, formatSrtTime, formatShortClock,
  readSubtitleFileSmart, parseSubtitleText, createEmptyCue,
  fixHebrewTypography, smartWrapHebrew,
  exportToSrt, exportToAss, exportToVtt,
  analyzeSubtitlesQa, isAssSource, parseAssDocument, exportAssDocument, isIntentionalOverlap
} from "./subtitle-engine.js";
import { loadAiSettings, saveAiSettings, translateCueBatch, testAiConnection, AI_MODELS, aiModelLabel, aiSelectionNotice, resolveAiConfig } from "./translator-engine.js";
import {
  BROWSER_MUX_SAFE_LIMIT_BYTES, triggerBlobDownload,
  muxMkvInBrowser, exportUnlimitedMkvMuxBundle
} from "./mkv-exporter.js";
import {
  requestPersistentStorage, saveActiveSession, loadActiveSession,
  saveVideoSource, loadVideoSource, clearVideoHandle,
  saveProjectArchive, listProjectArchives, deleteProjectArchive
} from "./storage-db.js";

import { createAssPreview } from "./ass-preview.js";
import { readProjectBackup, encodeBackupFonts, MAX_PROJECT_SIZE } from "./project-backup.js";
import { bindMediaControls, japaneseAudioIndex } from "./media-controls.js";

const AUTOSAVE_KEY = "meir_substudio_autosave_v1";
const VIDEO_POSITION_KEY = "meir_substudio_position_v1";
const VIDEO_COPY_LIMIT = 512 * 1024 * 1024;
const sameVideo = (saved, file) => saved?.name === file?.name && saved?.size === file?.size && (saved?.lastModified == null || saved.lastModified === file.lastModified);
const $ = (id) => document.getElementById(id);

const state = {
  videoFile: null,
  videoHandle: null,
  videoObjectUrl: null,
  videoTracks: [],
  assDoc: null,
  assFonts: [],
  lastVideoMeta: null,
  pendingSeekTime: 0,
  restoringSeek: false,
  rememberVideo: true,
  mediaRevision: 0,
  subFileName: "",
  cues: [],
  extraSubTracks: [],
  activeCueId: null,
  editingCueId: null,
  editingCueSnapshot: null,
  editorDrafts: new Map(),
  wasPlayingBeforeEdit: false,
  isMuxing: false,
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

const committedCues = () => state.editingCueId && state.editingCueSnapshot
  ? state.cues.map((cue) => cue.id === state.editingCueId ? state.editingCueSnapshot : cue)
  : state.cues;
const makeUndo = (cues = committedCues()) => ({ cues: JSON.stringify(cues), assDoc: state.assDoc, assFonts: state.assFonts });
function restoreUndo(entry) {
  state.cues = JSON.parse(entry.cues);
  state.assDoc = entry.assDoc;
  state.assFonts = entry.assFonts;
}
function pushUndo() {
  state.undoStack.push(makeUndo());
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
  if (state.editingCueId) closeOnVideoEditor(false, true, true);
  state.redoStack.push(makeUndo());
  restoreUndo(state.undoStack.pop());
  updateUndoButtons();
  persistAutosave();
  refreshAllViews();
  showToast("↩️ הפעולה בוטלה", "info");
}

function redo() {
  if (!state.redoStack.length) return;
  if (state.editingCueId) closeOnVideoEditor(false, true, true);
  state.undoStack.push(makeUndo());
  restoreUndo(state.redoStack.pop());
  updateUndoButtons();
  persistAutosave();
  refreshAllViews();
  showToast("↪️ הפעולה שוחזרה", "info");
}

function buildSessionSnapshot() {
  const video = $("videoPlayer");
  const curTime = state.videoFile ? (state.restoringSeek ? state.pendingSeekTime : Number((video?.currentTime || 0).toFixed(2))) : Number(state.lastVideoMeta?.currentTime || 0);
  const videoMeta = state.videoFile && state.rememberVideo
    ? {
        name: state.videoFile.name,
        size: state.videoFile.size,
        lastModified: state.videoFile.lastModified,
        currentTime: curTime,
        preferences: mediaControls.preferences(),
        playbackRate: Number($("playbackRateSel")?.value || 1),
        tracks: state.videoTracks || []
      }
    : (state.rememberVideo && state.lastVideoMeta ? { ...state.lastVideoMeta, currentTime: curTime } : null);

  state.lastVideoMeta = videoMeta;

  return {
    subFileName: state.subFileName,
    expBaseName: $("expBaseName")?.value || "subtitles_he",
    globalStyle: state.globalStyle,
    cues: committedCues(),
    assDoc: state.assDoc,
    assFonts: state.assFonts,
    extraSubTracks: state.extraSubTracks,
    videoMeta,
    ui: {
      drawerOpen: state.drawerOpen,
      autoFollow: state.autoFollow,
      subVisible: state.subVisible
    },
    aiContext: {
      title: $("aiContextTitle")?.value || "",
      genre: $("aiContextGenre")?.value || "natural",
      glossary: $("aiGlossaryInput")?.value || "",
      criticPass: $("aiCheckCriticPass")?.checked !== false,
      nikud: Boolean($("aiCheckNikud")?.checked),
      onlyUntranslated: $("aiCheckOnlyUntranslated")?.checked !== false,
      autoRtl: $("aiCheckAutoRtl")?.checked !== false,
      batchSize: $("aiBatchSize")?.value || "35"
    }
  };
}

let saveTimer = null;
function persistAutosave(immediate = false) {
  const runSave = () => {
    const snap = buildSessionSnapshot();
    saveActiveSession(snap).catch(() => {});
    // גיבוי משני קל ב-localStorage (רק אם נכנס בגבול)
    try {
      const tiny = JSON.stringify({ subFileName: snap.subFileName, globalStyle: snap.globalStyle, cues: snap.cues, assDoc: snap.assDoc });
      if (tiny.length < 3500000) localStorage.setItem(AUTOSAVE_KEY, tiny);
    } catch {}
  };
  clearTimeout(saveTimer);
  if (immediate) runSave();
  else saveTimer = setTimeout(runSave, 250);
}

async function loadAutosave() {
  let snap = null;
  try { snap = await loadActiveSession(); } catch {}

  // מיגרציה חלקה אם היו נתונים ישנים ב-localStorage
  if (!snap) {
    try {
      const legacy = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || "null");
      if (legacy && Array.isArray(legacy.cues)) snap = legacy;
    } catch {}
  }

  if (snap) {
    if (Array.isArray(snap.cues)) state.cues = snap.cues;
    restoreAssSource(snap);
    state.subFileName = snap.subFileName || "";
    if (snap.expBaseName && $("expBaseName")) $("expBaseName").value = snap.expBaseName;
    if (snap.globalStyle) state.globalStyle = { ...state.globalStyle, ...snap.globalStyle };
    if (Array.isArray(snap.extraSubTracks)) state.extraSubTracks = snap.extraSubTracks;
    if (snap.videoMeta) {
      state.lastVideoMeta = snap.videoMeta;
      state.videoTracks = Array.isArray(snap.videoMeta.tracks) ? snap.videoMeta.tracks : [];
      state.pendingSeekTime = Number(snap.videoMeta.currentTime || 0);
      if (snap.videoMeta.playbackRate && $("playbackRateSel")) {
        $("playbackRateSel").value = String(snap.videoMeta.playbackRate);
      }
    }
    if (snap.ui) {
      setDrawerOpen(snap.ui.drawerOpen === true);
      state.autoFollow = snap.ui.autoFollow !== false;
      state.subVisible = snap.ui.subVisible !== false;
      $("btnDrawerAutoFollow")?.classList.toggle("active-soft", state.autoFollow);
      $("btnToggleSubVisible")?.classList.toggle("active-soft", state.subVisible);
    }
    if (snap.aiContext) {
      if ($("aiContextTitle")) $("aiContextTitle").value = snap.aiContext.title || "";
      if ($("aiContextGenre")) $("aiContextGenre").value = snap.aiContext.genre || "natural";
      if ($("aiGlossaryInput")) $("aiGlossaryInput").value = snap.aiContext.glossary || "";
      if ($("aiCheckCriticPass")) $("aiCheckCriticPass").checked = snap.aiContext.criticPass !== false;
      if ($("aiCheckNikud")) $("aiCheckNikud").checked = Boolean(snap.aiContext.nikud);
      if ($("aiCheckOnlyUntranslated")) $("aiCheckOnlyUntranslated").checked = snap.aiContext.onlyUntranslated !== false;
      if ($("aiCheckAutoRtl")) $("aiCheckAutoRtl").checked = snap.aiContext.autoRtl !== false;
      if ($("aiBatchSize")) $("aiBatchSize").value = String(snap.aiContext.batchSize || "35");
    }
  }

  try {
    const position = JSON.parse(localStorage.getItem(VIDEO_POSITION_KEY) || "null");
    if (position && (!state.lastVideoMeta || sameVideo(state.lastVideoMeta, position))) {
      state.lastVideoMeta = { ...state.lastVideoMeta, ...position };
      state.pendingSeekTime = Math.max(0, Number(position.currentTime) || 0);
      if (position.playbackRate) $("playbackRateSel").value = String(position.playbackRate);
    }
  } catch {}
  const restoreRevision = state.mediaRevision;
  if (restoreRevision !== 0) return;
  try {
    const source = await loadVideoSource();
    if (restoreRevision !== state.mediaRevision) return;
    state.videoHandle = source?.handle || null;
    if (source?.file instanceof File && (!state.lastVideoMeta || sameVideo(state.lastVideoMeta, source.file))) {
      await loadVideoFile(source.file, state.videoHandle, true);
      if (state.videoFile === source.file && !$("videoPlayer").error) setVideoMemoryStatus("הסרטון שוחזר מאחסון מקומי בנקודה האחרונה. לחץ נגן להמשך.");
      return;
    }
    if (state.videoHandle && await state.videoHandle.queryPermission?.({ mode: "read" }) === "granted") {
      const f = await state.videoHandle.getFile();
      if (restoreRevision !== state.mediaRevision) return;
      if (state.lastVideoMeta && !sameVideo(state.lastVideoMeta, f)) throw new Error("file changed");
      await loadVideoFile(f, state.videoHandle, true);
      if (state.videoFile === f && !$("videoPlayer").error) setVideoMemoryStatus("הסרטון שוחזר מהקובץ בנקודה האחרונה. לחץ נגן להמשך.");
      return;
    }
  } catch {}
  if (restoreRevision !== state.mediaRevision) return;
  if (state.lastVideoMeta || state.videoHandle) showReconnectVideoBanner(state.lastVideoMeta?.name || state.videoHandle?.name || "וידאו שמור");
}

function setVideoMemoryStatus(text) { $("videoMemoryStatus").textContent = text; }

let videoWrites = Promise.resolve();
function queueVideoWrite(run) {
  const job = videoWrites.then(run);
  videoWrites = job.catch(() => {});
  return job;
}
async function rememberVideoSource(file, handle, revision) {
  if (state.mediaRevision !== revision || !state.rememberVideo) return;
  setVideoMemoryStatus("שומר את הסרטון במכשיר לרענון הבא. הוא לא יועלה לשרת.");
  try { await saveVideoSource(null, null); await clearVideoHandle(); } catch {}
  if (state.mediaRevision !== revision || !state.rememberVideo) return;
  if (file.size <= VIDEO_COPY_LIMIT) {
    try {
      await saveVideoSource(handle, file).catch(() => saveVideoSource(null, file));
      if (state.mediaRevision === revision && !$("videoPlayer").error) setVideoMemoryStatus("נשמר עותק מקומי לרענון. ניתן להסיר אותו בהגדרות.");
      return;
    } catch {}
  }
  if (state.mediaRevision !== revision || !state.rememberVideo) return;
  if (handle) {
    try {
      await saveVideoSource(handle, null);
      if (state.mediaRevision === revision && !$("videoPlayer").error) setVideoMemoryStatus("נשמר קישור לקובץ, ללא העתק. הדפדפן עשוי לבקש שוב הרשאה אחרי רענון.");
      return;
    } catch {}
  }
  if (state.mediaRevision === revision && !$("videoPlayer").error) setVideoMemoryStatus(file.size > VIDEO_COPY_LIMIT
    ? "הקובץ גדול מ-512 MB ולא נשמר עותק. לאחר רענון בחר שוב את אותו הקובץ; מיקום הצפייה והכתוביות יישמרו אם אחסון הדפדפן זמין."
    : "הדפדפן לא אפשר לשמור את הווידאו. אחרי רענון בחר מחדש את אותו הקובץ. בדוק שטח אחסון ומצב גלישה.");
}

async function forgetVideoSource() {
  state.mediaRevision++;
  state.rememberVideo = false;
  state.videoHandle = null;
  state.lastVideoMeta = null;
  state.pendingSeekTime = 0;
  state.restoringSeek = false;
  try { localStorage.removeItem(VIDEO_POSITION_KEY); } catch {}
  try {
    await queueVideoWrite(async () => { await saveVideoSource(null, null); await clearVideoHandle(); });
    await saveActiveSession(buildSessionSnapshot());
    $("reconnectVideoBanner").classList.add("hidden");
    setVideoMemoryStatus("הווידאו לא ישוחזר ברענון. הכתוביות נשמרו.");
    showToast("העותק המקומי וקישור הווידאו הוסרו. הכתוביות נשמרו.", "success");
  } catch {
    showToast("לא ניתן לאשר שהדפדפן הסיר את הווידאו. בדוק את אחסון האתר בהגדרות הדפדפן לפני שיתוף המכשיר.", "error");
  }
}

function savePlaybackPosition() {
  if (!state.videoFile || !state.rememberVideo || state.restoringSeek) return;
  const video = $("videoPlayer");
  if (!Number.isFinite(video.currentTime) || video.readyState < 1) return;
  const { name, size, lastModified } = state.videoFile;
  try { localStorage.setItem(VIDEO_POSITION_KEY, JSON.stringify({ name, size, lastModified, currentTime: video.currentTime, preferences: mediaControls.preferences(), playbackRate: video.playbackRate })); } catch {}
}

function showReconnectVideoBanner(fileName) {
  const banner = $("reconnectVideoBanner");
  if (!banner) return;
  const timeTxt = state.pendingSeekTime > 1 ? ` • עצרת ב-${formatShortClock(state.pendingSeekTime)}` : "";
  $("reconnectVideoName").textContent = `${fileName}${timeTxt}`;
  banner.classList.remove("hidden");
}

function escapeHtml(s = "") {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// =========================================================================
// 🎥 טעינת וידאו ענק מיידית (Zero-Copy) + זיהוי רצועות MKV
// =========================================================================
async function pickVideoFileWithHandle() {
  if (typeof window.showOpenFilePicker === "function") {
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [{
          description: "קבצי וידאו",
          accept: { "video/*": [".mkv", ".mp4", ".webm", ".mov", ".avi", ".m4v"] }
        }]
      });
      if (!handle) return;
      const file = await handle.getFile();
      await loadVideoFile(file, handle, false);
      return;
    } catch (err) {
      if (err?.name === "AbortError") return;
    }
  }
  $("fileInputVideo").click();
}

async function loadVideoFile(file, handle = null, isAutoRestore = false) {
  if (!file) return;
  const revision = ++state.mediaRevision;
  const prior = state.lastVideoMeta;
  const matches = sameVideo(prior, file);
  state.rememberVideo = true;
  state.pendingSeekTime = matches ? (isAutoRestore ? state.pendingSeekTime : Number(prior.currentTime || 0)) : 0;
  state.restoringSeek = state.pendingSeekTime > 0;
  mediaControls.reset(file, matches ? prior.preferences : undefined);
  delete $("mkvDefaultAudioSel").dataset.changed;
  state.videoTracks = [];
  if (state.videoObjectUrl) URL.revokeObjectURL(state.videoObjectUrl);
  state.videoFile = file;
  state.videoHandle = handle || null;
  state.videoObjectUrl = URL.createObjectURL(file);

  const video = $("videoPlayer");
  video.src = state.videoObjectUrl;
  video.playbackRate = Number($("playbackRateSel")?.value || 1);
  video.classList.remove("hidden");
  $("emptyDropZone").classList.add("hidden");
  $("reconnectVideoBanner")?.classList.add("hidden");
  $("subtitleOverlayLayer").classList.remove("hidden");

  const gb = (file.size / (1024 ** 3)).toFixed(2);
  const sizeLabel = file.size >= 1024 ** 3 ? `${gb} GB` : `${(file.size / (1024 ** 2)).toFixed(1)} MB`;
  $("projectStatusSub").textContent = `${file.name} (${sizeLabel})${state.subFileName ? ` • ${state.subFileName}` : ""}`;
  if (!isAutoRestore || !$("expBaseName").value) {
    $("expBaseName").value = file.name.replace(/\.[^.]+$/, "") + "_HE";
  }

  updateVideoTrackSummary([]);
  if (!isAutoRestore) void queueVideoWrite(() => rememberVideoSource(file, handle, revision));
  await mediaControls.inspect(file);
  if (state.videoFile !== file) return;
  persistAutosave(true);
  if (!isAutoRestore && !video.error) showToast(`🎥 הווידאו נבחר מהמכשיר (${sizeLabel})`, "success");
}

function updateVideoTrackSummary(tracks) {
  state.videoTracks = tracks;
  const a = tracks.filter((t) => t.type === 2), s = tracks.filter((t) => t.type === 17);
  const parts = [state.videoFile?.name || "אין קובץ וידאו טעון"];
  if (a.length) parts.push(`🔊 ${a.length} רצועות שמע (${a.map((t) => t.lang).join(", ")})`);
  if (s.length) parts.push(`💬 ${s.length} רצועות כתוביות בקובץ`);
  $("videoTrackSummary").textContent = parts.join(" • ");
  if (!$("exportModal").classList.contains("hidden")) renderExportModalState();
  if (state.videoFile) persistAutosave(true);
}

function restoreAssSource(snapshot = {}) {
  state.assDoc = snapshot.assDoc?.header && Array.isArray(snapshot.assDoc.eventCols) ? snapshot.assDoc : null;
  state.assFonts = Array.isArray(snapshot.assFonts) ? snapshot.assFonts.filter((font) => font instanceof Uint8Array) : [];
}

let subLoadRevision = 0;
async function loadSubtitleFile(file, fonts = [], isCurrent = () => true) {
  if (!file) return false;
  const revision = ++subLoadRevision;
  setBusy(true);
  try {
    const raw = await readSubtitleFileSmart(file);
    const ass = isAssSource(raw, file.name) ? parseAssDocument(raw) : null;
    const parsed = ass ? ass.cues : parseSubtitleText(raw, file.name);
    if (!isCurrent() || revision !== subLoadRevision) return false;
    if (!parsed.length) {
      showToast("❌ לא נמצאו שורות כתוביות תקינות בקובץ", "error");
      return false;
    }
    // מגבה אוטומטית את הפרויקט הקודם לארכיון המקומי כדי ששום עבודה לא תאבד לעולם
    if (state.cues.length > 0) {
      await saveProjectArchive({
        id: uid("proj"),
        name: state.subFileName || state.videoFile?.name || "פרויקט קודם",
        cueCount: state.cues.length,
        snapshot: buildSessionSnapshot()
      }).catch(() => {});
    }
    if (!isCurrent() || revision !== subLoadRevision) return false;
    if (state.editingCueId) closeOnVideoEditor(false, false);
    pushUndo();
    state.cues = parsed;
    state.editorDrafts.clear();
    state.assDoc = ass ? { header: ass.header, eventCols: ass.eventCols, playResY: ass.playResY } : null;
    state.assFonts = ass ? fonts : [];
    state.subFileName = file.name;
    if (!state.videoFile) {
      $("expBaseName").value = file.name.replace(/\.[^.]+$/, "") + "_HE";
    }
    $("projectStatusSub").textContent = `${state.videoFile ? state.videoFile.name + " • " : ""}${file.name} (${parsed.length} שורות)`;
    $("subtitleOverlayLayer").classList.remove("hidden");
    persistAutosave();
    refreshAllViews();
    showToast(`📝 נטענו ${parsed.length} שורות כתוביות (${file.name})`, "success");
    return true;
  } catch (err) {
    showToast(`❌ שגיאה בטעינת הכתוביות: ${err.message}`, "error");
    return false;
  } finally {
    if (revision === subLoadRevision) setBusy(false);
  }
}

// =========================================================================
// 💬 רינדור הכתובית החיה על הווידאו + עריכה ישירה על הווידאו בזמן צפייה
// =========================================================================
function findCueAtTime(t) {
  const active = state.cues.filter((c) => t >= c.start && t < c.end && (c.text || c.original));
  return active.find((c) => Number(c.style?.align || 2) <= 3) || active[0] || null;
}

let mediaControls, assPreview, previewSource, assContent = null;
let lastFallback = "", previewTimer = null, assReady = false;
function updateAssPreview() {
  const video = $("videoPlayer");
  const newDocument = state.assDoc !== previewSource;
  previewSource = state.assDoc;
  if (state.assDoc && state.cues.length && state.videoFile && video.videoWidth) {
    assContent = exportAssDocument(state.assDoc, state.cues, state.globalStyle);
  } else assContent = null;
  assReady = assPreview.update(assContent, state.assFonts, state.subVisible && !state.editingCueId, newDocument);
}

function renderActiveSubtitleOnVideo(tick = false) {
  const box = $("activeSubDisplay"), overlay = $("subtitleOverlayLayer"), video = $("videoPlayer");
  if (!box || !overlay) return;
  if (!tick) {
    clearTimeout(previewTimer);
    // Avoid recompiling a long ASS script for every key stroke.
    if (state.assDoc && !state.editingCueId && state.subVisible && state.assDoc === previewSource && assReady) {
      previewTimer = setTimeout(() => { updateAssPreview(); paintCaptions(); }, 80);
    } else updateAssPreview();
  }
  paintCaptions();

  function paintCaptions() {
    const now = video.currentTime || 0;
    const active = !state.subVisible ? [] : state.editingCueId
      ? state.cues.filter((c) => c.id === state.editingCueId)
      : state.cues.filter((c) => c.start <= now && now < c.end && (c.text || c.original));
    const prevActive = state.activeCueId;
    state.activeCueId = (active.find((c) => Number(c.style?.align || 2) <= 3) || active[0])?.id || null;
    if (prevActive !== state.activeCueId && state.drawerOpen) highlightActiveDrawerCue();
    if (assReady && !state.editingCueId && state.subVisible) {
      box.classList.add("hidden");
      lastFallback = "";
      return;
    }
    const gs = state.globalStyle;
    const shouldHide = !active.length;
    box.classList.toggle("hidden", shouldHide);
    if (shouldHide) return;
    const key = JSON.stringify([active.map((c) => [c.id, c.text, c.original, c.style]), gs]);
    if (key === lastFallback) return;
    lastFallback = key;
    const groups = new Map();
    for (const cue of active) {
      const st = cue.style || {}, align = Math.min(9, Math.max(1, Number(st.align) || 2));
      let group = groups.get(align);
      if (!group) {
        group = document.createElement("div");
        group.className = "sub-live-group";
        group.dataset.align = String(align);
        groups.set(align, group);
      }
      const node = document.createElement("button");
      node.type = "button";
      node.className = "sub-live-box";
      node.classList.toggle("has-bg", Boolean(gs.bgBox));
      node.title = "לחץ לעריכת השורה";
      node.textContent = cue.text ?? cue.original ?? "";
      node.dir = "auto";
      node.style.fontFamily = `"${String(st.fontFamily || gs.fontFamily || "Heebo").replace(/["\\]/g, "")}", sans-serif`;
      node.style.fontSize = `${Number(gs.fontSize) || 28}px`;
      node.style.color = st.color || gs.color || "#ffffff";
      node.style.fontWeight = st.bold ? "800" : "600";
      node.style.fontStyle = st.italic ? "italic" : "normal";
      node.style.textDecoration = st.underline ? "underline" : "none";
      node.style.transform = st.rotate ? `rotate(${-Number(st.rotate)}deg)` : "";
      const outline = st.outlineColor || gs.outlineColor || "#000000";
      node.style.textShadow = `0 2px 6px ${outline}, -1.5px -1.5px 0 ${outline}, 1.5px -1.5px 0 ${outline}, -1.5px 1.5px 0 ${outline}, 1.5px 1.5px 0 ${outline}`;
      node.onclick = () => openOnVideoEditor(cue.id);
      group.append(node);
    }
    box.replaceChildren(...groups.values());
  }
}

function positionSubtitleOverlay() {
  const video = $("videoPlayer"), layer = $("subtitleOverlayLayer"), stage = $("videoStage");
  if (!video.videoWidth || !video.clientWidth || !video.clientHeight) return layer.style.removeProperty("inset");
  const ratio = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
  const padX = (video.clientWidth - video.videoWidth * ratio) / 2;
  const padY = (video.clientHeight - video.videoHeight * ratio) / 2;
  const v = video.getBoundingClientRect(), st = stage.getBoundingClientRect();
  const left = v.left - st.left - stage.clientLeft + padX, top = v.top - st.top - stage.clientTop + padY;
  layer.style.inset = `${top}px ${stage.clientWidth - left - video.videoWidth * ratio}px ${stage.clientHeight - top - video.videoHeight * ratio}px ${left}px`;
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
  state.editingCueSnapshot = JSON.parse(JSON.stringify(cue));
  const draft = state.editorDrafts.get(cue.id);
  if (draft) Object.assign(cue, JSON.parse(JSON.stringify(draft)));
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

function closeOnVideoEditor(resumePlayback = false, revert = false, keepDraft = false, forcePlay = false) {
  if (state.editingCueId) {
    const current = state.cues.find((cue) => cue.id === state.editingCueId);
    if (keepDraft && current && state.editingCueSnapshot && JSON.stringify(current) !== JSON.stringify(state.editingCueSnapshot)) {
      state.editorDrafts.set(current.id, JSON.parse(JSON.stringify(current)));
    } else state.editorDrafts.delete(state.editingCueId);
  }
  if (revert && state.editingCueId && state.editingCueSnapshot) {
    const idx = state.cues.findIndex((c) => c.id === state.editingCueId);
    if (idx !== -1) state.cues[idx] = JSON.parse(JSON.stringify(state.editingCueSnapshot));
    persistAutosave(true);
  } else if (!revert && state.editingCueId && state.editingCueSnapshot) {
    const cur = state.cues.find((c) => c.id === state.editingCueId);
    if (cur && JSON.stringify(cur) !== JSON.stringify(state.editingCueSnapshot)) {
      const prevCues = state.cues.map((c) => (c.id === cur.id ? state.editingCueSnapshot : c));
      state.undoStack.push(makeUndo(prevCues));
      if (state.undoStack.length > 40) state.undoStack.shift();
      state.redoStack = [];
      updateUndoButtons();
      state.cues.sort((a, b) => a.start - b.start);
      persistAutosave(true);
    }
  }
  $("onVideoEditor").classList.add("hidden");
  state.editingCueId = null;
  state.editingCueSnapshot = null;
  renderActiveSubtitleOnVideo();
  if (state.drawerOpen) renderDrawerList();
  if (resumePlayback && (forcePlay || state.wasPlayingBeforeEdit) && state.videoFile) {
    $("videoPlayer").play().catch(() => showToast("לא ניתן להמשיך בניגון. לחץ שוב על נגן.", "error"));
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
        const ov = idx > 0 && c.start < state.cues[idx - 1].end - 0.01 && !isIntentionalOverlap(state.cues[idx - 1], c);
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

    const safeId = escapeHtml(c.id);
    return `
      <div class="cue-card ${c.id === state.activeCueId ? "is-active" : ""}" data-cue-id="${safeId}">
        <div class="cue-card-head">
          <div style="display:flex;align-items:center;gap:5px;">
            <button type="button" class="btn btn-xs btn-glass" data-jump-cue="${safeId}" title="קפוץ לנקודת הזמן בסרטון">▶ #${idx + 1}</button>
            <span class="badge ${Number(cps) > 22 ? "badge-warn" : ""}">${cps} CPS</span>
            ${styleBadges ? `<span class="badge badge-accent">${escapeHtml(styleBadges)}</span>` : ""}
          </div>
          <div class="cue-time-inputs">
            <input type="text" class="cue-time-inp" data-time-start="${safeId}" value="${formatSrtTime(c.start)}" />
            <span>→</span>
            <input type="text" class="cue-time-inp" data-time-end="${safeId}" value="${formatSrtTime(c.end)}" />
          </div>
        </div>
        ${c.original ? `<div class="cue-orig">${escapeHtml(c.original)}</div>` : ""}
        <textarea class="cue-edit-area" rows="2" dir="rtl" data-edit-text="${safeId}">${escapeHtml(c.text || "")}</textarea>
        <div class="cue-card-foot">
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn btn-xs btn-glass" data-open-ove="${safeId}" title="ערוך על הווידאו ועצב סגנון">🎨 ערוך/עצב</button>
            <button type="button" class="btn btn-xs btn-primary" data-ai-single="${safeId}" title="תרגם/שפר שורה זו עם AI">✨ AI</button>
            <button type="button" class="btn btn-xs btn-glass" data-split-cue="${safeId}" title="פצל לשתי שורות">✂️</button>
            <button type="button" class="btn btn-xs btn-glass" data-merge-cue="${safeId}" title="אחד עם השורה הבאה">🔗</button>
          </div>
          <button type="button" class="btn btn-xs btn-danger" data-del-cue="${safeId}" title="מחק שורה">🗑️</button>
        </div>
      </div>
    `;
  }).join("");
}

function bindDrawerDelegation() {
  const listEl = $("drawerCueList");
  if (!listEl || listEl.dataset.delegated) return;
  listEl.dataset.delegated = "1";

  listEl.addEventListener("click", (e) => {
    const jump = e.target.closest("[data-jump-cue]");
    if (jump) {
      const c = state.cues.find((x) => x.id === jump.dataset.jumpCue);
      if (c) { $("videoPlayer").currentTime = c.start + 0.02; renderActiveSubtitleOnVideo(); }
      return;
    }
    const ove = e.target.closest("[data-open-ove]");
    if (ove) {
      const c = state.cues.find((x) => x.id === ove.dataset.openOve);
      if (c) { $("videoPlayer").currentTime = c.start + 0.05; openOnVideoEditor(c.id); }
      return;
    }
    const aiBtn = e.target.closest("[data-ai-single]");
    if (aiBtn) { translateSingleCueById(aiBtn.dataset.aiSingle, aiBtn); return; }

    const splitBtn = e.target.closest("[data-split-cue]");
    if (splitBtn) {
      const idx = state.cues.findIndex((x) => x.id === splitBtn.dataset.splitCue);
      if (idx === -1) return;
      pushUndo();
      const c = state.cues[idx];
      const mid = Number(((c.start + c.end) / 2).toFixed(3));
      const lines = (c.text || "").split("\n");
      const firstTxt = lines.length > 1 ? lines[0] : c.text;
      const secondTxt = lines.length > 1 ? lines.slice(1).join("\n") : "";
      const copy = { ...JSON.parse(JSON.stringify(c)), id: uid("cue"), start: mid, text: secondTxt };
      c.end = mid; c.text = firstTxt;
      state.cues.splice(idx + 1, 0, copy);
      persistAutosave(); refreshAllViews();
      showToast("✂️ השורה פוצלה לשתיים", "info");
      return;
    }

    const mergeBtn = e.target.closest("[data-merge-cue]");
    if (mergeBtn) {
      const idx = state.cues.findIndex((x) => x.id === mergeBtn.dataset.mergeCue);
      if (idx === -1 || idx >= state.cues.length - 1) return showToast("אין שורה נוספת לאיחוד", "info");
      pushUndo();
      const cur = state.cues[idx];
      const nxt = state.cues[idx + 1];
      cur.end = Math.max(cur.end, nxt.end);
      cur.text = [cur.text, nxt.text].filter(Boolean).join("\n");
      if (cur.original || nxt.original) cur.original = [cur.original, nxt.original].filter(Boolean).join("\n");
      state.cues.splice(idx + 1, 1);
      persistAutosave(); refreshAllViews();
      showToast("🔗 השורות אוחדו בהצלחה", "info");
      return;
    }

    const delBtn = e.target.closest("[data-del-cue]");
    if (delBtn) {
      pushUndo();
      state.cues = state.cues.filter((x) => x.id !== delBtn.dataset.delCue);
      persistAutosave(); refreshAllViews();
      showToast("🗑️ השורה נמחקה", "info");
    }
  });

  listEl.addEventListener("focusin", (e) => {
    const ta = e.target.closest("[data-edit-text]");
    if (ta) ta.dataset.before = ta.value;
  });

  listEl.addEventListener("input", (e) => {
    const ta = e.target.closest("[data-edit-text]");
    if (!ta) return;
    const c = state.cues.find((x) => x.id === ta.dataset.editText);
    if (!c) return;
    c.text = ta.value;
    const card = ta.closest(".cue-card");
    const cpsEl = card?.querySelector(".cue-card-head .badge");
    if (cpsEl) {
      const cps = ((c.text || "").replace(/\n/g, "").length / Math.max(0.01, c.end - c.start)).toFixed(1);
      cpsEl.textContent = `${cps} CPS`;
      cpsEl.classList.toggle("badge-warn", Number(cps) > 22);
    }
    persistAutosave();
    if (c.id === state.activeCueId) renderActiveSubtitleOnVideo();
  });

  listEl.addEventListener("focusout", (e) => {
    const ta = e.target.closest("[data-edit-text]");
    if (!ta || ta.dataset.before === undefined || ta.dataset.before === ta.value) return;
    const prevVal = ta.dataset.before;
    const id = ta.dataset.editText;
    state.undoStack.push(makeUndo(committedCues().map((x) => (x.id === id ? { ...x, text: prevVal } : x))));
    state.redoStack = [];
    updateUndoButtons();
  });

  listEl.addEventListener("change", (e) => {
    const inp = e.target.closest("[data-time-start], [data-time-end]");
    if (!inp) return;
    const isStart = Boolean(inp.dataset.timeStart);
    const id = inp.dataset.timeStart || inp.dataset.timeEnd;
    const c = state.cues.find((x) => x.id === id);
    if (!c) return;
    pushUndo();
    const sec = parseTimeToSec(inp.value);
    if (isStart) c.start = Math.max(0, Math.min(sec, c.end - 0.1));
    else c.end = Math.max(c.start + 0.1, sec);
    state.cues.sort((a, b) => a.start - b.start);
    persistAutosave(); refreshAllViews();
  });
}

function highlightActiveDrawerCue() {
  const listEl = $("drawerCueList");
  listEl.querySelectorAll(".cue-card.is-active").forEach((el) => el.classList.remove("is-active"));
  if (!state.activeCueId) return;
  const activeEl = listEl.querySelector(`.cue-card[data-cue-id="${CSS.escape(String(state.activeCueId))}"]`);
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
const QUICK_MODEL = { row: "aiQuickModelRow", select: "aiModelQuick", custom: "aiModelCustom", customLabel: "aiModelCustomLabel", notice: "aiQuickNotice" };
const SETTINGS_MODEL = { row: "setAiModelRow", select: "setAiModel", custom: "setAiCustomModel", customLabel: "setAiCustomLabel", notice: "setAiNotice" };
const CUSTOM_MODEL = "__custom__";

function readModelPicker(picker, provider) {
  const value = $(picker.select).value;
  return provider === "free" ? "" : value === CUSTOM_MODEL ? $(picker.custom).value.trim() : value;
}

function redrawModelPicker(picker, provider, model) {
  const select = $(picker.select), custom = $(picker.custom);
  const models = AI_MODELS[provider];
  $(picker.row).classList.toggle("hidden", !models.length);
  select.replaceChildren(...models.map((id) => new Option(id, id)), new Option("מודל מותאם אישית…", CUSTOM_MODEL));
  select.value = models.includes(model) ? model : (model ? CUSTOM_MODEL : models[0] || CUSTOM_MODEL);
  custom.value = model && !models.includes(model) ? model : "";
  updateModelNotice(picker, provider);
}

function updateModelNotice(picker, provider) {
  const isCustom = $(picker.select).value === CUSTOM_MODEL && provider !== "free";
  $(picker.custom).classList.toggle("hidden", !isCustom);
  $(picker.customLabel).classList.toggle("hidden", !isCustom);
  const model = readModelPicker(picker, provider).replace(/^models\//, "");
  $(picker.notice).textContent = aiSelectionNotice({ provider, model }) || (isCustom && !model ? "הזן את מזהה המודל כפי שהוא מופיע אצל הספק." : "");
}

function configFromPicker(picker, provider, settings = loadAiSettings()) {
  const model = readModelPicker(picker, provider);
  if (provider !== "free" && !model) throw new Error("בחר מודל או הזן מזהה מודל מותאם אישית לפני הבדיקה או התרגום.");
  return resolveAiConfig({ ...settings, [`${provider}Model`]: model }, provider);
}

function syncQuickAi(settings = loadAiSettings()) {
  $("aiProviderQuick").value = settings.provider;
  redrawModelPicker(QUICK_MODEL, settings.provider, settings[`${settings.provider}Model`]);
  $("aiQuickResult").textContent = "";
}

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
  const editorSnapshot = state.editingCueId === cueId ? state.editingCueSnapshot : null;
  const srcRevision = cue.text;
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = "⏳"; }
  setBusy(true);

  try {
    const prevCtx = state.cues.slice(Math.max(0, idx - 3), idx).map((c) => c.text || c.original);
    const nextCtx = state.cues.slice(idx + 1, idx + 4).map((c) => c.original || c.text);
    const res = await translateCueBatch({
      items: [{ i: idx, en: srcText, dur: Number((cue.end - cue.start).toFixed(2)) }],
      prevContext: prevCtx,
      nextContext: nextCtx,
      opts: getCurrentAiTranslateOpts(),
      config: configFromPicker(QUICK_MODEL, $("aiProviderQuick").value)
    });
    if (res?.[0]?.he) {
      if (!state.cues.includes(cue) || cue.text !== srcRevision || (editorSnapshot && editorSnapshot !== state.editingCueSnapshot)) {
        return showToast("השורה השתנתה לפני קבלת התרגום, ולכן התרגום לא החליף את העריכה שלך.", "info");
      }
      if (!editorSnapshot) pushUndo();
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
  if (state.aiAbortCtrl) return;
  const opts = getCurrentAiTranslateOpts();
  let config;
  try { config = configFromPicker(QUICK_MODEL, opts.provider); }
  catch (err) { $("aiQuickResult").textContent = err.message; return; }
  const targets = state.cues
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => {
      if (!(c.original || c.text || "").trim()) return false;
      if (!opts.onlyUntranslated) return true;
      return !/[\u0590-\u05FF]/.test(c.text || "");
    });

  if (!targets.length) return showToast("אין שורות עם טקסט שממתינות לתרגום.", "info");

  pushUndo();
  state.aiAbortCtrl = new AbortController();
  $("aiQuickResult").textContent = "";
  $("aiProgressBox").classList.remove("hidden");
  $("aiProgressPct").textContent = "0%";
  $("aiProgressFill").style.width = "0%";
  $("aiProgressLog").textContent = `מודל: ${aiModelLabel(config)}`;
  $("btnAiStartRun").disabled = true;
  $("btnAiCancelRun").classList.remove("hidden");
  setBusy(true);

  const batchSize = Math.min(50, Math.max(1, Number(opts.batchSize) || 35));
  let doneCount = 0, skippedCount = 0;

  try {
    for (let start = 0; start < targets.length; start += batchSize) {
      if (state.aiAbortCtrl.signal.aborted) break;
      const slice = targets.slice(start, start + batchSize);
      const firstIdx = slice[0].idx;
      const lastIdx = slice[slice.length - 1].idx;

      const prevCtx = state.cues.slice(Math.max(0, firstIdx - 4), firstIdx).map((c) => c.text || c.original);
      const nextCtx = state.cues.slice(lastIdx + 1, lastIdx + 4).map((c) => c.original || c.text);
      // אינדקס יחסי 0..N-1 בתוך כל אצווה — מבטיח שה-AI לעולם לא יתבלבל במספרים גדולים
      const startedText = slice.map(({ c }) => c.text);
      const items = slice.map(({ c }, localIdx) => ({
        i: localIdx,
        en: c.original || c.text,
        dur: Number((c.end - c.start).toFixed(2))
      }));

      $("aiProgressLabel").textContent = `מתרגם ${start + 1}–${Math.min(targets.length, start + batchSize)} מתוך ${targets.length} · ${aiModelLabel(config)}`;

      let translated = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          translated = await translateCueBatch({ items, prevContext: prevCtx, nextContext: nextCtx, opts, config, signal: state.aiAbortCtrl.signal });
          break;
        } catch (err) {
          if (state.aiAbortCtrl.signal.aborted || err.retryable !== true || attempt === 2) throw err;
          $("aiProgressLog").textContent = `⏳ מנסה שוב בעוד ${(attempt + 1) * 2} שניות (${err.message})...`;
          await new Promise((r) => setTimeout(r, (attempt + 1) * 2000));
        }
      }

      if (state.aiAbortCtrl.signal.aborted) break;
      if (Array.isArray(translated)) {
        translated.forEach((row) => {
          const entry = slice[row.i];
          const targetCue = entry && state.cues.includes(entry.c) ? entry.c : null;
          if (targetCue && row.he && targetCue.id !== state.editingCueId && targetCue.text === startedText[row.i]) {
            if (!targetCue.original) targetCue.original = targetCue.text;
            targetCue.text = row.he;
            doneCount++;
          } else skippedCount++;
        });
      }
      const pct = Math.round(((doneCount + skippedCount) / targets.length) * 100);
      $("aiProgressPct").textContent = `${pct}%`;
      $("aiProgressFill").style.width = `${pct}%`;
      $("aiProgressLog").textContent = `✅ הושלמו ${doneCount} מתוך ${targets.length} שורות`;
      persistAutosave();
      refreshAllViews();
    }

    if (!state.aiAbortCtrl.signal.aborted) {
      showToast(`🎉 תורגמו ${doneCount} שורות${skippedCount ? `. ${skippedCount} שורות שהשתנו לא הוחלפו` : ""}.`, "success");
    }
  } catch (err) {
    if (!state.aiAbortCtrl?.signal.aborted) {
      const error = `❌ התרגום נעצר: ${err.message} ${doneCount ? `נשמרו ${doneCount} שורות מאצוות שהושלמו.` : "לא נשמרו שורות מההרצה."}`;
      $("aiProgressLog").textContent = error;
      showToast(error, "error");
    }
  } finally {
    if (state.aiAbortCtrl.signal.aborted) $("aiProgressLog").textContent = `התרגום בוטל. נשמרו ${doneCount} שורות מאצוות שהושלמו.`;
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
      <div class="qa-row" data-qa-jump="${escapeHtml(iss.cueId)}">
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
      return `<span class="track-pill">${icon} #${Number(t.number) || 0} ${escapeHtml(t.lang.toUpperCase())} ${t.name ? `(${escapeHtml(t.name)})` : ""} ${t.isDefault ? "★" : ""}</span>`;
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
  const previousSub = subSel.value;
  subSel.innerHTML = subOpts.join("");
  if ([...subSel.options].some((option) => option.value === previousSub)) subSel.value = previousSub;

  // תפריט בחירת שפת שמע ברירת מחדל
  const audioSel = $("mkvDefaultAudioSel");
  const audioOpts = [`<option value="keep">שמור שפת שמע ברירת מחדל מקורית</option>`];
  audios.forEach((a, i) => {
    audioOpts.push(`<option value="existing_audio_${i}">🔊 רצועה ${i + 1}: ${escapeHtml(a.lang.toUpperCase())} ${a.name ? `— ${escapeHtml(a.name)}` : ""}</option>`);
  });
  const previousAudio = audioSel.value;
  audioSel.innerHTML = audioOpts.join("");
  const japanese = japaneseAudioIndex(audios);
  audioSel.value = [...audioSel.options].some((option) => option.value === previousAudio) && audioSel.dataset.changed === "yes"
    ? previousAudio : japanese >= 0 ? `existing_audio_${japanese}` : "keep";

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
      persistAutosave(true);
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
    notice.textContent = `🚀 זוהה וידאו גדול (${gb} GB)! בגלל מגבלת זיכרון של דפדפנים (~1.5GB), לחץ על "איחוד מקומי עם FFmpeg" — תקבל את קבצי הכתוביות + סקריפט מוכן ללחיצה כפולה שמאחד את הקובץ המלא בלי לקודד מחדש את התמונה או השמע. משך האיחוד תלוי במכשיר ובגודל הקובץ.`;
  } else {
    notice.textContent = `⚡ הווידאו מתאים לאיחוד ישיר בדפדפן (${(state.videoFile.size / (1024 ** 2)).toFixed(1)} MB) — או באמצעות איחוד אקספרס על המחשב.`;
  }
  $("btnMuxBrowserMkv").disabled = !state.videoFile || isLarge;
}

function getMainSubExportPayload(ext) {
  const rtl = $("expFixRtlMarks")?.checked !== false;
  if (ext === "ass") return state.assDoc ? exportAssDocument(state.assDoc, state.cues, state.globalStyle, { fixRtlMarks: rtl }) : exportToAss(state.cues, state.globalStyle, { fixRtlMarks: rtl });
  if (ext === "vtt") return exportToVtt(state.cues);
  return exportToSrt(state.cues, { fixRtlMarks: rtl });
}

// =========================================================================
// 🔌 חיבור כל האירועים וקיצורי המקלדת
// =========================================================================
function bindEvents() {
  const video = $("videoPlayer");
  assPreview = createAssPreview(video, (ready, error) => {
    assReady = ready;
    if (error) showToast("תצוגת ASS המלאה לא נטענה. מוצגות כתוביות בסיסיות במקום.", "error");
    renderActiveSubtitleOnVideo(true);
  });
  mediaControls = bindMediaControls({ onTracks: updateVideoTrackSummary, onPreference: () => { savePlaybackPosition(); persistAutosave(true); }, onSubtitle: loadSubtitleFile });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(positionSubtitleOverlay).observe(video);
  window.addEventListener("resize", positionSubtitleOverlay);

 // טעינת קבצים (כפתורים עם FileSystemHandle קבוע + גרירה לכל מקום בדף)
  $("btnLoadVideo").onclick = pickVideoFileWithHandle;
  $("btnHeroVideo").onclick = pickVideoFileWithHandle;

  $("btnReconnectVideo").onclick = async () => {
    if (!state.videoHandle) return pickVideoFileWithHandle();
    try {
      const perm = await state.videoHandle.requestPermission({ mode: "read" });
      if (perm === "granted") {
        const f = await state.videoHandle.getFile();
        if (state.lastVideoMeta && !sameVideo(state.lastVideoMeta, f)) throw new Error("file changed");
        await loadVideoFile(f, state.videoHandle, true);
        setVideoMemoryStatus("הקובץ חובר מחדש. לחץ נגן להמשך.");
      } else {
        showToast("⚠️ יש לאשר גישת קריאה לקובץ כדי להמשיך", "error");
      }
    } catch {
      showToast("⚠️ הקובץ הוזז או נמחק מהדיסק — בחר אותו מחדש", "error");
      pickVideoFileWithHandle();
    }
  };
  $("btnForgetVideoHandle").onclick = forgetVideoSource;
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
    e.target.value = "";
    $("utilModalTitle").textContent = "🌍 שפת רצועת הכתוביות הנוספת";
    $("utilModalBody").innerHTML = `
      <div class="form-group">
        <label for="utilExtraLang">קוד שפה (3 אותיות ISO-639-2: eng / heb / jpn / rus / ara / spa)</label>
        <input type="text" id="utilExtraLang" class="input-glass" dir="ltr" value="eng" maxlength="5" />
      </div>
      <div class="form-group">
        <label for="utilExtraTitle">שם הרצועה בנגן</label>
        <input type="text" id="utilExtraTitle" class="input-glass" value="${escapeHtml(f.name.replace(/\.[^.]+$/, ""))}" />
      </div>
    `;
    $("btnUtilApply").onclick = () => {
      const lang = ($("utilExtraLang").value || "und").trim().toLowerCase();
      const title = ($("utilExtraTitle").value || f.name).trim();
      state.extraSubTracks.push({ id: uid("ext"), name: f.name, title, lang, ext: (f.name.split(".").pop() || "srt").toLowerCase(), content });
      persistAutosave(true);
      renderExportModalState();
      $("utilityModal").classList.add("hidden");
      showToast(`🌍 נוספה רצועת כתוביות (${lang.toUpperCase()})`, "success");
    };
    $("utilityModal").classList.remove("hidden");
  };
  // Drag & Drop גלובלי
  let dragDepth = 0;
  document.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; $("dragOverlay").classList.remove("hidden"); });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $("dragOverlay").classList.add("hidden"); });
  document.addEventListener("drop", async (e) => {
    e.preventDefault(); dragDepth = 0; $("dragOverlay").classList.add("hidden");
    const items = Array.from(e.dataTransfer?.items || []);
    const files = Array.from(e.dataTransfer?.files || []);

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (/\.(srt|ass|ssa|vtt|sbv|sub)$/i.test(file.name)) {
        await loadSubtitleFile(file);
      } else if (file.type.startsWith("video/") || /\.(mkv|mp4|webm|mov|avi|m4v)$/i.test(file.name)) {
        let handle = null;
        try {
          if (items[i]?.getAsFileSystemHandle) {
            const h = await items[i].getAsFileSystemHandle();
            if (h && h.kind === "file") handle = h;
          }
        } catch {}
        await loadVideoFile(file, handle, false);
      }
    }
  });

  // אירועי וידאו + שמירת מיקום צפייה מדויק
  let lastSavedTimeTick = 0;
  video.addEventListener("timeupdate", () => {
    $("curTimeLbl").textContent = formatShortClock(video.currentTime);
    if (video.duration) $("videoScrubber").value = Math.round((video.currentTime / video.duration) * 1000);
    renderActiveSubtitleOnVideo(true);
    if (Date.now() - lastSavedTimeTick > 2500) {
      lastSavedTimeTick = Date.now();
      savePlaybackPosition();
      persistAutosave(false);
    }
  });
  video.addEventListener("loadedmetadata", () => {
    $("durTimeLbl").textContent = formatShortClock(video.duration);
    if (state.restoringSeek && Number.isFinite(video.duration)) video.currentTime = Math.min(state.pendingSeekTime, video.duration);
    state.restoringSeek = false;
    state.pendingSeekTime = 0;
    $("curTimeLbl").textContent = formatShortClock(video.currentTime);
    $("videoScrubber").value = video.duration > 0 ? Math.round(video.currentTime / video.duration * 1000) : 0;
    positionSubtitleOverlay();
    renderActiveSubtitleOnVideo();
  });
  video.addEventListener("seeked", () => { savePlaybackPosition(); persistAutosave(true); renderActiveSubtitleOnVideo(true); });
  video.addEventListener("play", () => { $("btnPlayPause").textContent = "⏸️"; });
  video.addEventListener("pause", () => { $("btnPlayPause").textContent = "▶️"; savePlaybackPosition(); persistAutosave(true); });
  video.addEventListener("error", () => {
    setVideoMemoryStatus("הדפדפן לא יכול לנגן את פורמט הסרטון. נסה לפתוח אותו ב-VLC או לטעון גרסה נתמכת.");
    showToast("⚠️ הדפדפן אינו מפענח חלק מקודקי הווידאו/שמע בקובץ זה — עדיין ניתן לערוך כתוביות ולאחד MKV בצורה מלאה!", "error");
  });

  $("videoScrubber").oninput = (e) => {
    if (Number.isFinite(video.duration) && video.duration > 0) video.currentTime = (Number(e.target.value) / 1000) * video.duration;
  };
  $("btnPlayPause").onclick = () => { if (!state.videoFile) return; video.paused ? video.play().catch(() => {}) : video.pause(); };
  function clickVideo() {
    if (!$("onVideoEditor").classList.contains("hidden")) return;
    $("btnPlayPause").click();
  }
  video.addEventListener("click", clickVideo);
  $("videoStage").addEventListener("click", (event) => {
    const canvas = event.target.closest(".JASSUB canvas");
    if (!canvas || !assReady) return;
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return clickVideo();
    const x = Math.floor((event.clientX - r.left) * canvas.width / r.width);
    const y = Math.floor((event.clientY - r.top) * canvas.height / r.height);
    const ctx = canvas.getContext("2d");
    const tile = ctx?.getImageData(Math.max(0, x - 4), Math.max(0, y - 4), 9, 9).data;
    if (!tile?.some((v, i) => i % 4 === 3 && v > 70)) return clickVideo();
    const active = state.cues.filter((c) => c.start <= video.currentTime && video.currentTime < c.end && (c.text || c.original));
    const row = Math.min(2, Math.floor((1 - y / canvas.height) * 3));
    const pick = active.find((c) => Math.floor(((Number(c.style?.align) || 2) - 1) / 3) === row) || findCueAtTime(video.currentTime);
    if (pick) openOnVideoEditor(pick.id);
  });
  $("videoStage").addEventListener("dblclick", (event) => {
    if (!event.target.closest("video, .JASSUB canvas")) return;
    if (!$("onVideoEditor").classList.contains("hidden")) return;
    $("btnFullscreen").click();
  });
  $("btnSeekBack").onclick = () => { video.currentTime = Math.max(0, video.currentTime - 3); };
  $("btnSeekFwd").onclick = () => { video.currentTime = Math.min(video.duration || 99999, video.currentTime + 3); };
  $("playbackRateSel").onchange = (e) => { video.playbackRate = Number(e.target.value) || 1; savePlaybackPosition(); persistAutosave(true); };
  $("btnFullscreen").onclick = () => {
    const stage = $("videoStage");
    const action = document.fullscreenElement ? document.exitFullscreen?.() : stage.requestFullscreen?.();
    action?.catch(() => showToast("לא ניתן לעבור למסך מלא בדפדפן זה.", "info"));
  };
  $("btnToggleSubVisible").onclick = (e) => {
    state.subVisible = !state.subVisible;
    e.currentTarget.classList.toggle("active-soft", state.subVisible);
    persistAutosave(false);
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

  const syncOveStyleControls = (st) => {
    document.querySelectorAll("[data-ove-toggle]").forEach((b) => {
      b.classList.toggle("active", Boolean(st[b.dataset.oveToggle]));
    });
    $("oveColorInput").value = st.color || state.globalStyle.color || "#ffffff";
    $("oveRotateRange").value = Number(st.rotate) || 0;
    $("oveRotateVal").textContent = `${Number(st.rotate) || 0}°`;
    $("oveAlignSelect").value = String(st.align || 2);
  };

  document.querySelectorAll("[data-ove-toggle]").forEach((btn) => {
    btn.onclick = () => {
      const cue = getEditingCue();
      if (!cue) return;
      const prop = btn.dataset.oveToggle;
      cue.style[prop] = !cue.style[prop];
      btn.classList.toggle("active", cue.style[prop]);
      renderActiveSubtitleOnVideo();
    };
  });

  $("btnOveQuotes").onclick = () => {
    const cue = getEditingCue();
    if (!cue) return;
    const t = ($("oveTextInput").value || "").trim().replace(/^["״']|["״']$/g, "");
    cue.text = `״${t}״`;
    $("oveTextInput").value = cue.text;
    updateOveCps(cue);
    renderActiveSubtitleOnVideo();
  };

  $("btnOveRtlFix").onclick = () => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.text = fixHebrewTypography($("oveTextInput").value);
    $("oveTextInput").value = cue.text;
    updateOveCps(cue);
    renderActiveSubtitleOnVideo();
  };

  $("oveColorInput").oninput = (e) => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style.color = e.target.value;
    renderActiveSubtitleOnVideo();
  };

  $("oveRotateRange").oninput = (e) => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style.rotate = Number(e.target.value) || 0;
    $("oveRotateVal").textContent = `${cue.style.rotate}°`;
    renderActiveSubtitleOnVideo();
  };

  $("oveAlignSelect").onchange = (e) => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style.align = Number(e.target.value) || 2;
    renderActiveSubtitleOnVideo();
  };

  $("btnOveResetStyle").onclick = () => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style = { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2 };
    syncOveStyleControls(cue.style);
    renderActiveSubtitleOnVideo();
  };

  const stepOnVideoEditor = (delta) => {
    const curIdx = state.cues.findIndex((c) => c.id === state.editingCueId);
    if (curIdx === -1) return;
    const nextIdx = curIdx + delta;
    if (nextIdx < 0 || nextIdx >= state.cues.length) {
      return showToast(delta < 0 ? "זו השורה הראשונה" : "זו השורה האחרונה", "info");
    }
    const preservePlay = state.wasPlayingBeforeEdit;
    const targetId = state.cues[nextIdx].id;
    closeOnVideoEditor(false, false);
    const targetCue = state.cues.find((c) => c.id === targetId);
    if (!targetCue) return;
    video.currentTime = targetCue.start + 0.03;
    openOnVideoEditor(targetCue.id);
    state.wasPlayingBeforeEdit = preservePlay;
  };
  $("btnOvePrevCue").onclick = () => stepOnVideoEditor(-1);
  $("btnOveNextCue").onclick = () => stepOnVideoEditor(1);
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
    const tmp = cue.text;
    cue.text = cue.original;
    cue.original = tmp;
    $("oveTextInput").value = cue.text;
    updateOveCps(cue);
    renderActiveSubtitleOnVideo();
  };
  $("btnOveDeleteCue").onclick = () => {
    if (!state.editingCueId) return;
    pushUndo();
    state.cues = state.cues.filter((c) => c.id !== state.editingCueId);
    state.editingCueSnapshot = null;
    persistAutosave(true);
    closeOnVideoEditor(false, false);
    refreshAllViews();
    showToast("🗑️ הכתובית נמחקה", "info");
  };
  $("btnOveCancel").onclick = () => closeOnVideoEditor(false, true);
  $("btnOveSaveResume").onclick = () => closeOnVideoEditor(true, false, false, true);
  document.addEventListener("click", (event) => {
    const editor = $("onVideoEditor");
    if (editor.classList.contains("hidden") || event.composedPath().includes(editor)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const cueId = state.editingCueId;
    closeOnVideoEditor(true, true, true, true);
    if (state.editorDrafts.has(cueId)) showToast("השינוי נשאר בטיוטה בכרטיסייה זו. פתח שוב את השורה כדי לשמור.", "info");
  }, true);
  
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
  $("btnToggleDrawer").onclick = () => { setDrawerOpen(!state.drawerOpen); persistAutosave(false); };
  $("btnCloseDrawer").onclick = () => { setDrawerOpen(false); persistAutosave(false); };

  // שמירה אוטומטית של כל שדות ההקשר, מילון ה-AI ושם הקובץ לייצוא
  ["aiContextTitle", "aiContextGenre", "aiGlossaryInput", "aiCheckCriticPass", "aiCheckNikud", "aiCheckOnlyUntranslated", "aiCheckAutoRtl", "aiBatchSize", "expBaseName", "playbackRateSel"].forEach((id) => {
    $(id)?.addEventListener("input", () => persistAutosave(false));
    $(id)?.addEventListener("change", () => persistAutosave(false));
  });
  let drawerSearchTimer = null;
  $("drawerSearchInput").oninput = () => {
    clearTimeout(drawerSearchTimer);
    drawerSearchTimer = setTimeout(renderDrawerList, 120);
  };
  $("drawerFilterSel").onchange = renderDrawerList;
  $("btnDrawerAddCue").onclick = () => addCueAtCurrentTime(true);
  $("btnDrawerAutoFollow").onclick = (e) => {
    state.autoFollow = !state.autoFollow;
    e.currentTarget.classList.toggle("active-soft", state.autoFollow);
    persistAutosave(false);
  };
  let aiTestController;
  function resetAiTest() {
    aiTestController?.abort();
    $("aiTestResult").textContent = "";
    $("aiQuickResult").textContent = "";
  }
  async function runAiTest(button, status, getConfig) {
    resetAiTest();
    const ctrl = aiTestController = new AbortController();
    try {
      const config = getConfig();
      button.disabled = true;
      const label = aiModelLabel(config);
      status.textContent = `⏳ בודק את ${label}...`;
      const sample = await testAiConnection(config, ctrl.signal);
      if (!ctrl.signal.aborted) status.textContent = `${label} החזיר תרגום: "${sample}"`;
    } catch (err) {
      if (!ctrl.signal.aborted) status.textContent = `שגיאה: ${err.message}`;
    } finally { button.disabled = false; }
  }
  $("aiProviderQuick").onchange = () => {
    resetAiTest();
    syncQuickAi(saveAiSettings({ provider: $("aiProviderQuick").value }));
  };
  const saveQuickModel = () => {
    resetAiTest();
    const provider = $("aiProviderQuick").value;
    updateModelNotice(QUICK_MODEL, provider);
    const model = readModelPicker(QUICK_MODEL, provider);
    if (provider !== "free" && model) saveAiSettings({ provider, [`${provider}Model`]: model });
  };
  $("aiModelQuick").onchange = saveQuickModel;
  $("aiModelCustom").oninput = saveQuickModel;
  $("btnQuickAiTest").onclick = (e) => runAiTest(e.currentTarget, $("aiQuickResult"), () => configFromPicker(QUICK_MODEL, $("aiProviderQuick").value));

  // סנכרון זמן גלובלי (כולל חישוב אוטומטי ממיקום הווידאו הנוכחי!) + חיפוש והחלפה
  $("btnDrawerShiftTime").onclick = () => {
    const firstCue = state.cues[0];
    const vidNow = Number((video.currentTime || 0).toFixed(2));
    $("utilModalTitle").textContent = "⏱️ סנכרון והזזת זמנים לכל הכתוביות";
    $("utilModalBody").innerHTML = `
      <div class="form-group">
        <label for="utilShiftMs">הזזה במילישניות (חיובי = איחור, שלילי = הקדמה. למשל: 500 או -1200)</label>
        <input type="number" id="utilShiftMs" class="input-glass" dir="ltr" value="0" step="100" />
      </div>
      ${firstCue ? `
        <button type="button" id="btnUtilSyncFirstToNow" class="btn btn-xs btn-glass" style="align-self:flex-start;">
          🎯 סנכרן שורה #1 (${formatSrtTime(firstCue.start)}) לרגע הנוכחי בווידאו (${formatShortClock(vidNow)})
        </button>
      ` : ""}
    `;
    $("btnUtilSyncFirstToNow")?.addEventListener("click", () => {
      const diffMs = Math.round((vidNow - firstCue.start) * 1000);
      $("utilShiftMs").value = String(diffMs);
    });
    $("btnUtilApply").onclick = () => {
      const ms = Number($("utilShiftMs").value || 0);
      if (!ms) return;
      pushUndo();
      const dSec = ms / 1000;
      state.cues.forEach((c) => {
        c.start = Math.max(0, c.start + dSec);
        c.end = Math.max(c.start + 0.2, c.end + dSec);
      });
      persistAutosave(true);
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
      <label class="toggle-card"><input type="checkbox" id="utilCaseInsensitive" checked /><span>התעלם מאותיות גדולות/קטנות (באנגלית)</span></label>
    `;
    $("btnUtilApply").onclick = () => {
      const find = $("utilFindTxt").value;
      const rep = $("utilRepTxt").value;
      if (!find) return;
      const ci = Boolean($("utilCaseInsensitive")?.checked);
      const esc = find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(esc, ci ? "gi" : "g");
      pushUndo();
      let count = 0;
      state.cues.forEach((c) => {
        if (re.test(c.text || "")) {
          c.text = (c.text || "").replace(re, () => rep);
          count++;
        }
        re.lastIndex = 0;
      });
      persistAutosave(true);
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
    syncQuickAi();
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
      const prev = state.cues[i - 1], cur = state.cues[i];
      if (cur.start < prev.end && cur.start > prev.start + 0.2 && !isIntentionalOverlap(prev, cur)) {
        prev.end = cur.start;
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
  $("mkvDefaultAudioSel").onchange = (e) => { e.currentTarget.dataset.changed = "yes"; };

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
    if (state.isMuxing) return;
    state.isMuxing = true;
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
      showToast(`⚠️ ${err.message || String(err)}`, "error");
    } finally {
      state.isMuxing = false;
      $("btnMuxBrowserMkv").disabled = false;
      setBusy(false);
    }
  };

  const localMux = (platform) => {
    if (!state.cues.length || !state.videoFile) return showToast("יש לטעון גם וידאו וגם כתוביות", "error");
    try {
      exportUnlimitedMkvMuxBundle({ ...buildMkvOpts(), platform });
      showToast("מוריד סקריפט FFmpeg וכתוביות. אפשר הורדת כמה קבצים ושמור אותם ליד הווידאו המקורי.", "success");
    } catch (err) { showToast(err.message, "error"); }
  };
  $("btnMuxScriptWin").onclick = () => localMux("win");
  $("btnMuxScriptUnix").onclick = () => localMux("unix");

  async function renderSavedProjectsList() {
    const host = $("savedProjectsList");
    if (!host) return;
    const list = await listProjectArchives().catch(() => []);
    if (!list.length) {
      host.innerHTML = `<div class="muted small-note">עדיין אין עותקים שמורים בארכיון — לחץ "💾 שמור עותק" או טען קובץ חדש והקודם יישמר כאן אוטומטית.</div>`;
      return;
    }
    host.innerHTML = list.map((p) => `
      <div class="saved-project-row">
        <div>
          <strong>${escapeHtml(p.name || "פרויקט")}</strong>
          <div class="muted small-note">${Number(p.cueCount) || 0} שורות • ${escapeHtml((p.updatedAt || "").slice(0, 16).replace("T", " "))}</div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-xs btn-primary" data-load-proj="${escapeHtml(p.id)}">📂 טען</button>
          <button type="button" class="btn btn-xs btn-danger" data-del-proj="${escapeHtml(p.id)}" title="מחק פרויקט זה בלבד">🗑️</button>
        </div>
      </div>
    `).join("");

    host.querySelectorAll("[data-load-proj]").forEach((b) => {
      b.onclick = async () => {
        const hit = list.find((x) => x.id === b.dataset.loadProj);
        if (!hit?.snapshot) return;
        pushUndo();
        const sn = hit.snapshot;
        state.cues = Array.isArray(sn.cues) ? sn.cues : [];
        state.editorDrafts.clear();
        restoreAssSource(sn);
        state.subFileName = sn.subFileName || hit.name || "";
        if (sn.globalStyle) state.globalStyle = { ...state.globalStyle, ...sn.globalStyle };
        if (Array.isArray(sn.extraSubTracks)) state.extraSubTracks = sn.extraSubTracks;
        applyGlobalStyleToInputs();
        persistAutosave(true);
        refreshAllViews();
        $("settingsModal").classList.add("hidden");
        showToast(`📂 נטען הפרויקט "${hit.name}" (${state.cues.length} שורות)`, "success");
      };
    });

    host.querySelectorAll("[data-del-proj]").forEach((b) => {
      b.onclick = async () => {
        const hit = list.find((x) => x.id === b.dataset.delProj);
        if (!confirm(`למחוק מהארכיון המקומי רק את "${hit?.name || "הפרויקט"}"?`)) return;
        await deleteProjectArchive(b.dataset.delProj);
        renderSavedProjectsList();
        showToast("🗑️ הפרויקט הספציפי נמחק מהארכיון", "info");
      };
    });
  }

  // הגדרות
  let settingsDraft;
  const openSettingsModal = async () => {
    const s = loadAiSettings();
    $("setGeminiKey").value = s.geminiKey;
    settingsDraft = { ...s };
    redrawModelPicker(SETTINGS_MODEL, s.provider, s[`${s.provider}Model`]);
    $("setAiProvider").value = s.provider;
    $("setOpenRouterKey").value = s.openRouterKey;
    $("setGroqKey").value = s.groqKey;
    resetAiTest();
    await renderSavedProjectsList();
    $("settingsModal").classList.remove("hidden");
  };

  $("btnSaveArchiveNow").onclick = () => {
    if (!state.cues.length) return showToast("אין כרגע כתוביות לשמירה בארכיון", "error");
    const defName = state.subFileName || state.videoFile?.name || "פרויקט כתוביות";
    $("utilModalTitle").textContent = "💾 שמירת פרויקט בארכיון המקומי";
    $("utilModalBody").innerHTML = `
      <div class="form-group">
        <label for="utilArchiveName">שם הפרויקט בארכיון</label>
        <input type="text" id="utilArchiveName" class="input-glass" value="${escapeHtml(defName)}" />
      </div>
    `;
    $("btnUtilApply").onclick = async () => {
      const name = ($("utilArchiveName").value || defName).trim();
      await saveProjectArchive({ id: uid("proj"), name, cueCount: state.cues.length, snapshot: buildSessionSnapshot() });
      $("utilityModal").classList.add("hidden");
      await renderSavedProjectsList();
      showToast(`💾 הפרויקט "${name}" נשמר בארכיון המקומי!`, "success");
    };
    $("utilityModal").classList.remove("hidden");
  };

  $("btnClearVideoLink").onclick = async () => {
    if (confirm("להסיר את העותק וקישור הווידאו השמורים? הכתוביות והקובץ המקורי לא יימחקו.")) await forgetVideoSource();
  };

  $("btnClearAiGlossary").onclick = () => {
    if (!confirm("למחוק רק את שם הסרט ומילון הדמויות של ה-AI? (הכתוביות נשארות שמורות)")) return;
    if ($("aiContextTitle")) $("aiContextTitle").value = "";
    if ($("aiGlossaryInput")) $("aiGlossaryInput").value = "";
    persistAutosave(true);
    showToast("🗑️ הקשר ומילון ה-AI נוקו", "info");
  };
  $("btnOpenSettings").onclick = openSettingsModal;
  function updateSettingsModel() {
    resetAiTest();
    const provider = settingsDraft.provider;
    updateModelNotice(SETTINGS_MODEL, provider);
    if (provider !== "free") settingsDraft[`${provider}Model`] = readModelPicker(SETTINGS_MODEL, provider);
  }
  $("setAiModel").onchange = updateSettingsModel;
  $("setAiCustomModel").oninput = updateSettingsModel;
  $("setAiProvider").onchange = () => {
    resetAiTest();
    const provider = settingsDraft.provider = $("setAiProvider").value;
    redrawModelPicker(SETTINGS_MODEL, provider, settingsDraft[`${provider}Model`]);
  };
  for (const id of ["setGeminiKey", "setOpenRouterKey", "setGroqKey"]) $(id).oninput = resetAiTest;
  function saveSettingsForm() {
    const keys = { geminiKey: $("setGeminiKey").value, openRouterKey: $("setOpenRouterKey").value, groqKey: $("setGroqKey").value };
    const provider = $("setAiProvider").value;
    const config = configFromPicker(SETTINGS_MODEL, provider, { ...settingsDraft, ...keys });
    if (provider !== "free") settingsDraft[`${provider}Model`] = config.model;
    syncQuickAi(saveAiSettings({ ...settingsDraft, ...keys, provider }));
    return config;
  }
  $("btnSaveSettings").onclick = () => {
    try { saveSettingsForm(); showToast("💾 הגדרות ה-AI נשמרו!", "success"); }
    catch (err) { $("aiTestResult").textContent = `❌ ${err.message}`; }
  };
  $("btnTestAiKey").onclick = (e) => runAiTest(e.currentTarget, $("aiTestResult"), saveSettingsForm);

  // גיבוי נייד: ללא וידאו, מפתחות או הרשאות לקובץ.
  $("btnExportProjectJson").onclick = () => {
    const { assFonts, videoMeta: _localMedia, ...snapshot } = buildSessionSnapshot();
    if (snapshot.assDoc) {
      const { cues: _duplicate, ...doc } = snapshot.assDoc;
      snapshot.assDoc = doc;
    }
    const fonts = encodeBackupFonts(assFonts);
    const fullSnap = { app: "Meir SubStudio", version: 4, ...snapshot, assFontsBase64: fonts.data };
    let blob = new Blob([JSON.stringify(fullSnap)], { type: "application/json" });
    if (blob.size > MAX_PROJECT_SIZE && fonts.data.length) {
      fullSnap.assFontsBase64 = [];
      fonts.omitted = true;
      blob = new Blob([JSON.stringify(fullSnap)], { type: "application/json" });
    }
    if (blob.size > MAX_PROJECT_SIZE) return showToast("הפרויקט גדול ממגבלת הגיבוי (64 MB). ייצא את הכתוביות בנפרד.", "error");
    triggerBlobDownload(blob, `${$("expBaseName").value || "project"}_substudio.json`);
    showToast(fonts.omitted ? "הגיבוי הורד ללא הגופנים. שמור גם את ה-MKV המקורי לשחזורם." : "הגיבוי הורד. וידאו ומפתחות API לא נכללו.", fonts.omitted ? "info" : "success");
  };
  $("btnImportProjectJson").onclick = () => $("fileInputProjectJson").click();
  $("fileInputProjectJson").onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      if (f.size > MAX_PROJECT_SIZE) throw new Error("קובץ הגיבוי גדול מהמגבלה (64 MB). הפרויקט הפתוח לא שונה.");
      let json;
      try { json = JSON.parse(await f.text()); }
      catch { throw new Error("הקובץ אינו JSON תקין. הפרויקט הפתוח לא שונה."); }
      const parsed = readProjectBackup(json);
      if (state.editingCueId) closeOnVideoEditor(false, true);
      pushUndo();
      state.cues = parsed.cues;
      state.editorDrafts.clear();
      restoreAssSource(parsed);
      state.subFileName = parsed.subFileName || f.name;
      $("expBaseName").value = parsed.expBaseName;
      state.globalStyle = parsed.globalStyle;
      state.extraSubTracks = parsed.extraSubTracks;
      $("aiContextTitle").value = parsed.aiContext.title;
      $("aiContextGenre").value = parsed.aiContext.genre;
      $("aiGlossaryInput").value = parsed.aiContext.glossary;
      $("aiCheckCriticPass").checked = parsed.aiContext.criticPass;
      $("aiCheckNikud").checked = parsed.aiContext.nikud;
      $("aiCheckOnlyUntranslated").checked = parsed.aiContext.onlyUntranslated;
      $("aiCheckAutoRtl").checked = parsed.aiContext.autoRtl;
      $("aiBatchSize").value = parsed.aiContext.batchSize;
      applyGlobalStyleToInputs();
      persistAutosave(true);
      refreshAllViews();
      $("settingsModal").classList.add("hidden");
      showToast(`נטען גיבוי (${state.cues.length} שורות${state.assFonts.length ? `, ${state.assFonts.length} גופנים` : ""}).`, "success");
    } catch (err) { showToast(`❌ ${err.message}`, "error"); }
    finally { e.target.value = ""; }
  };
  $("btnClearProject").onclick = () => {
    if (!confirm("למחוק רק את שורות הכתוביות בפרויקט הפתוח? (הארכיון ומפתחות ה-AI לא יימחקו)")) return;
    pushUndo();
    state.cues = [];
    state.editorDrafts.clear();
    restoreAssSource();
    state.subFileName = "";
    localStorage.removeItem(AUTOSAVE_KEY);
    persistAutosave(true);
    refreshAllViews();
    $("settingsModal").classList.add("hidden");
    showToast("🗑️ הכתוביות בפרויקט הפתוח נמחקו", "info");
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
      if (!$("onVideoEditor").classList.contains("hidden")) { closeOnVideoEditor(false, true); return; }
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

(async function boot() {
  bindEvents();
  bindDrawerDelegation();
  syncQuickAi();

  // הגנת יציאה מדף בזמן תרגום AI או איחוד MKV פעיל
  window.addEventListener("beforeunload", (e) => {
    savePlaybackPosition();
    if (state.aiAbortCtrl || state.isMuxing) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  // סגירת חלונות/מגירה בלחיצת כפתור "חזור" במובייל
  let backArmed = false;
  const armBack = () => {
    if (backArmed) return;
    backArmed = true;
    try { history.pushState({ subStudioGuard: true }, "", location.href); } catch {}
  };
  window.addEventListener("pointerdown", armBack, { passive: true });
  window.addEventListener("popstate", () => {
    if (!$("onVideoEditor").classList.contains("hidden")) { closeOnVideoEditor(false, true); backArmed = false; armBack(); return; }
    const openModal = Array.from(document.querySelectorAll(".modal-overlay:not(.hidden)")).pop();
    if (openModal) { openModal.classList.add("hidden"); backArmed = false; armBack(); return; }
    if (state.drawerOpen) { setDrawerOpen(false); backArmed = false; armBack(); }
  });

  const isPersisted = await requestPersistentStorage();
  const badge = $("storagePersistBadge");
  if (badge) {
    badge.textContent = isPersisted ? "🔒 זיכרון קבוע מאושר" : "💾 זיכרון מקומי פעיל";
  }

  await loadAutosave();
  applyGlobalStyleToInputs();

  if (state.cues.length) {
    $("subtitleOverlayLayer").classList.remove("hidden");
    if (!state.videoFile) {
      $("projectStatusSub").textContent = `שוחזר מהזיכרון המקומי: ${state.subFileName || "כתוביות"} (${state.cues.length} שורות)`;
    }
  }
  refreshAllViews();

  // שמירה מיידית לפני סגירת דפדפן, מעבר לשונית או כיבוי מחשב
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { savePlaybackPosition(); persistAutosave(true); }
  });
  window.addEventListener("pagehide", () => { savePlaybackPosition(); persistAutosave(true); });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
})();
