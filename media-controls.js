import { inspectMkvTracks } from "./subtitle-engine.js";
import { prepareAudioPreview, probeMediaTracks, extractEmbeddedSubtitle } from "./mkv-exporter.js";

const $ = (id) => document.getElementById(id);
const isJapanese = (t) => /^(ja|jpn)(?:[-_]|$)/i.test(t?.lang || "") || /(?:japanese|日本語|יפנית)/i.test(t?.name || "");
export const japaneseAudioIndex = (tracks) => tracks.findIndex(isJapanese);
const langs = new Map(Object.entries({ ja: "יפנית", jpn: "יפנית", eng: "אנגלית", en: "אנגלית", heb: "עברית", he: "עברית", und: "שפה לא מסומנת" }));
const trackLabel = (t, i) => {
  const code = (t.lang || "und").toLowerCase();
  const language = langs.get(code) || langs.get(code.split(/[-_]/)[0]) || code.toUpperCase();
  return `${i + 1}. ${language}${t.name ? ` · ${t.name}` : ""}${t.isDefault ? " ★" : ""}`;
};

export function bindMediaControls({ onTracks, onSubtitle }) {
  const video = $("videoPlayer"), audio = $("previewAudio"), select = $("audioTrackSelect"), subSelect = $("embeddedSubSelect");
  const status = $("mediaTrackStatus"), discover = $("btnDiscoverTracks"), subButton = $("btnImportEmbedded");
  let file = null, tracks = [], fileCtrl, audioCtrl, subCtrl, refreshing = false, loadingSubtitle = false;
  let audioUrl = null, selection = "original", pending = "", originalMuted = false, originalNative = [];
  const audios = () => tracks.filter((t) => t.type === 2);
  const subs = () => tracks.filter((t) => t.type === 17);
  const native = () => Array.from(video.audioTracks || []);
  const origOption = "ברירת המחדל של הקובץ";
  const setStatus = (message = "") => { status.textContent = message; };

  const eligibleSub = (t) => /^(?:S_TEXT\/(?:ASS|SSA|UTF8|WEBVTT)|ass|ssa|subrip|mov_text|webvtt|text)$/i.test(t.codec || "");
  function paint() {
    const a = audios(), s = subs().filter(eligibleSub);
    select.replaceChildren(new Option(origOption, "original"), ...a.map((t, i) => new Option(trackLabel(t, i), String(i))));
    select.value = pending || selection;
    select.disabled = !a.length;
    const oldSub = subSelect.value;
    subSelect.replaceChildren(...s.map((t) => new Option(trackLabel(t, subs().indexOf(t)), String(subs().indexOf(t)))));
    if ([...subSelect.options].some((o) => o.value === oldSub)) subSelect.value = oldSub;
    else if (s.length) subSelect.value = String(subs().indexOf(s.find((t) => t.isDefault) || s[0]));
    $("embeddedSubControls").classList.toggle("hidden", !s.length);
    subButton.disabled = refreshing || loadingSubtitle || !s.length;
    discover.disabled = refreshing || !file;
    $("mediaTrackControls").classList.toggle("hidden", !file);
  }

  function stopPreview() {
    if (!audioUrl) return;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(audioUrl);
    audioUrl = null;
    video.muted = originalMuted;
  }

  function sync(force = false) {
    if (!audioUrl || audio.readyState < 1) return;
    const t = video.currentTime;
    if (Number.isFinite(audio.duration) && t >= audio.duration - 0.01) { audio.pause(); return; }
    audio.playbackRate = video.playbackRate;
    audio.volume = video.volume;
    if (force || Math.abs(audio.currentTime - t) > 0.22) audio.currentTime = t;
    if (video.paused || video.seeking || video.ended || video.readyState < 3) audio.pause();
    else if (audio.paused) audio.play().catch((err) => {
      if (err.name !== "AbortError" && audioUrl) setStatus("נבחרה רצועת שמע, אבל הדפדפן חסם השמעה. השהה ולחץ שוב על נגן.");
    });
  }
  for (const e of ["playing", "seeked", "ratechange", "volumechange"]) video.addEventListener(e, () => sync(true));
  video.addEventListener("timeupdate", () => sync());
  for (const e of ["pause", "waiting", "seeking", "ended", "emptied"]) video.addEventListener(e, () => audio.pause());
  audio.addEventListener("loadedmetadata", () => sync(true));
  audio.addEventListener("error", () => {
    if (!audioUrl) return;
    stopPreview();
    selection = "original";
    paint();
    setStatus("הדפדפן לא ניגן את שמע התצוגה. הוחזרה רצועת ברירת המחדל.");
  });

  function restoreNative() {
    const list = native();
    if (originalNative.length === list.length) list.forEach((t, i) => { t.enabled = originalNative[i]; });
  }
  function nativeIndexFor(i) {
    const list = native(), all = audios(), wanted = all[i];
    if (!wanted || !list.length) return -1;
    const direct = list.findIndex((t) => wanted.nativeId != null && wanted.nativeId === t.id && wanted.nativePos === list.indexOf(t));
    if (direct >= 0) return direct;
    // Don't guess when the browser hides tracks or reports a different order.
    if (list.length !== all.length || !list.every((t, n) => !t.language || t.language === all[n].lang || (isJapanese({ lang: t.language }) && isJapanese(all[n])))) return -1;
    return i;
  }

  async function choose(value) {
    audioCtrl?.abort();
    const owner = file;
    if (!owner) return;
    const ctrl = audioCtrl = new AbortController();
    const alive = () => owner === file && audioCtrl === ctrl && !ctrl.signal.aborted;
    if (value === "original") {
      pending = "";
      stopPreview(); restoreNative();
      selection = value;
      paint(); setStatus("מנגן את רצועת ברירת המחדל של הקובץ.");
      return;
    }
    const idx = Number(value), chosen = audios()[idx];
    if (!Number.isInteger(idx) || !chosen) return;
    const label = trackLabel(chosen, idx);
    if (video.error) {
      pending = ""; paint(); setStatus("הדפדפן לא מצליח לפתוח את הווידאו הזה. אפשר לבחור את רצועת השמע ב-VLC או בייצוא MKV.");
      return;
    }
    const nativeIdx = nativeIndexFor(idx);
    if (nativeIdx >= 0 && !video.error) {
      stopPreview();
      const list = native();
      list.forEach((t, i) => { t.enabled = i === nativeIdx; });
      if (list[nativeIdx].enabled) {
        pending = "";
        selection = value;
        paint(); setStatus(`רצועה פעילה: ${label}`);
        return;
      }
      restoreNative();
    }
    pending = value;
    paint(); setStatus(`מכין שמע במכשיר: ${label}. אפשר להמשיך לצפות בינתיים.`);
    try {
      const blob = await prepareAudioPreview(owner, idx, (pct) => {
        if (alive()) setStatus(`מכין שמע במכשיר: ${label} (${pct}%).`);
      }, ctrl.signal);
      if (!alive()) return;
      stopPreview(); restoreNative();
      const probeUrl = URL.createObjectURL(blob);
      originalMuted = video.muted;
      audioUrl = probeUrl;
      audio.src = probeUrl;
      video.muted = true;
      selection = value;
      if (!video.paused) audio.play().catch(() => {});
      setStatus(`רצועה פעילה: ${label} (שמע מקומי מסונכרן).`);
    } catch (err) {
      if (alive()) setStatus(`${err.message} רצועת השמע הקודמת נשארה פעילה.`);
    } finally {
      if (alive()) { pending = ""; paint(); }
    }
  }

  function saveTrackList(next) {
    tracks = next;
    paint();
    onTracks(tracks);
  }
  function preferJapanese() {
    const ja = japaneseAudioIndex(audios());
    if (ja < 0 || selection !== "original" || pending || video.error) return;
    if (audios().length === 1 && !video.error) {
      setStatus(`שמע יחיד בקובץ: ${trackLabel(audios()[ja], ja)}.`);
      return;
    }
    // Wait for metadata before attempting native selection, otherwise Chrome etc. use local extraction.
    if (video.readyState >= 1 || video.error) void choose(String(ja));
  }
  async function refresh() {
    if (!file || refreshing || pending || loadingSubtitle) return;
    const owner = file, ctrl = fileCtrl;
    refreshing = true; paint(); setStatus("סורק רצועות במכשיר...");
    try {
      const result = await probeMediaTracks(owner, ctrl.signal);
      if (file !== owner || ctrl.signal.aborted) return;
      const hadAudio = audios().length;
      saveTrackList(result);
      if (!hadAudio || selection === "original") preferJapanese();
      if (!pending && selection === "original") setStatus(result.length ? "הסריקה הסתיימה. אפשר לבחור רצועה מהתפריט." : "לא נמצאו רצועות ניתנות לבחירה.");
    } catch (err) {
      if (file === owner && !ctrl.signal.aborted) setStatus(err.message);
    } finally {
      if (file === owner && !ctrl.signal.aborted) { refreshing = false; paint(); }
    }
  }
  discover.onclick = refresh;
  select.onchange = () => void choose(select.value);
  subButton.onclick = async () => {
    if (!file || loadingSubtitle || refreshing || !subSelect.value) return;
    const owner = file, idx = Number(subSelect.value), ctrl = subCtrl = new AbortController();
    loadingSubtitle = true; paint();
    const alive = () => file === owner && subCtrl === ctrl && !ctrl.signal.aborted;
    try {
      const result = await extractEmbeddedSubtitle(owner, idx, (pct) => { if (alive()) setStatus(`מחלץ כתוביות במכשיר (${pct}%).`); }, ctrl.signal);
      if (!alive()) return;
      const ok = await onSubtitle(result.file, result.fonts, alive);
      if (alive() && ok) setStatus(`נטענה רצועת כתוביות ${idx + 1}${result.fonts.length ? ` עם ${result.fonts.length} גופנים מהווידאו` : ""}.`);
      else if (alive()) setStatus("הרצועה לא נטענה. הכתוביות הקודמות נשארו בפרויקט.");
    } catch (err) {
      if (alive()) setStatus(err.message);
    } finally {
      if (alive()) { loadingSubtitle = false; paint(); }
    }
  };
  function loaded() {
    if (!file) return;
    const list = native();
    originalNative = list.map((t) => t.enabled);
    if (!tracks.length && list.length) saveTrackList(list.map((t, i) => ({
      type: 2, number: i + 1, lang: t.language || "und", name: t.label || "", isDefault: t.enabled, nativeId: t.id, nativePos: i
    })));
    preferJapanese();
  }
  video.addEventListener("loadedmetadata", loaded);
  video.addEventListener("error", preferJapanese);

  return {
    reset(nextFile) {
      fileCtrl?.abort(); audioCtrl?.abort(); subCtrl?.abort();
      stopPreview(); restoreNative();
      file = nextFile;
      fileCtrl = new AbortController();
      refreshing = false; loadingSubtitle = false;
      tracks = []; selection = "original"; pending = ""; originalNative = [];
      paint(); setStatus();
    },
    async inspect(nextFile) {
      const ctrl = fileCtrl;
      const found = await inspectMkvTracks(nextFile);
      if (ctrl !== fileCtrl || ctrl.signal.aborted) return;
      if (found.length) { saveTrackList(found); preferJapanese(); }
      else if (nextFile.size <= 2_000_000_000) await refresh();
      else if (!tracks.length) setStatus("לא נמצאה טבלת רצועות מהירה. לחץ על סריקת רצועות כדי לקרוא את הרצועות מהקובץ.");
    }
  };
}
