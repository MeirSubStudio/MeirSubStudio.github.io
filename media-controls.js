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

export function bindMediaControls({ onTracks, onSubtitle, onPreference }) {
  const video = $("videoPlayer"), audio = $("previewAudio"), select = $("audioTrackSelect"), subSelect = $("embeddedSubSelect");
  const status = $("mediaTrackStatus"), discover = $("btnDiscoverTracks"), subButton = $("btnImportEmbedded");
  let file = null, tracks = [], fileCtrl, audioCtrl, subCtrl, refreshing = false, loadingSubtitle = false;
  let audioUrl = null, selection = "original", pending = "", originalNative = [];
  const prefsKey = "meir_substudio_player_audio_v1";
  let volume = 1, muted = false, restoreVolume = 1;
  try {
    const saved = JSON.parse(localStorage.getItem(prefsKey) || "null");
    if (Number.isFinite(saved?.volume) && saved.volume >= 0 && saved.volume <= 1) volume = saved.volume;
    if (Number.isFinite(saved?.restoreVolume) && saved.restoreVolume > 0 && saved.restoreVolume <= 1) restoreVolume = saved.restoreVolume;
    muted = saved?.muted === true;
  } catch {}
  const muteButton = $("btnMuteVideo"), slider = $("playerVolume"), pct = $("playerVolumePct");
  // Some mobile browsers (notably iOS) reserve output level for the hardware buttons.
  video.volume = 0.5;
  const canSetVolume = video.volume === 0.5;
  video.volume = 1;
  slider.disabled = !canSetVolume;
  if (!canSetVolume) {
    slider.setAttribute("aria-describedby", "playerHardwareVolumeHint");
    $("playerHardwareVolumeHint").classList.remove("hidden");
  }
  function applySound(save = false) {
    // The video is always hardware-muted while external audio is active. The user's mute state is separate.
    if (canSetVolume) {
      video.volume = volume;
      audio.volume = volume;
    }
    video.muted = Boolean(audioUrl) || muted || volume === 0;
    audio.muted = muted || volume === 0;
    const silent = muted || volume === 0;
    muteButton.setAttribute("aria-label", silent ? "בטל השתקה" : "השתק שמע");
    muteButton.setAttribute("aria-pressed", String(silent));
    slider.value = String(Math.round(volume * 100));
    pct.textContent = canSetVolume ? `${slider.value}%` : "";
    if (save) {
      try { localStorage.setItem(prefsKey, JSON.stringify({ volume, muted, restoreVolume })); } catch {}
    }
  }
  function setVolume(next) {
    volume = Math.round(Math.max(0, Math.min(1, next)) * 100) / 100;
    if (volume > 0) restoreVolume = volume;
    muted = false;
    applySound(true);
  }
  muteButton.onclick = () => {
    if (muted || volume === 0) {
      muted = false;
      if (!volume) volume = restoreVolume;
    } else muted = true;
    applySound(true);
  };
  slider.oninput = () => setVolume(Number(slider.value) / 100);
  applySound();
  let wantedAudio = null, wantedSubtitle = null, restoringAudio = false;
  const trackKey = (t) => t && { number: t.number, lang: t.lang || "und", name: t.name || "" };
  function findTrack(list, wanted) {
    if (!wanted || wanted === "original") return -1;
    const direct = list.findIndex((t) => t.number === wanted.number && t.lang === wanted.lang && (t.name || "") === wanted.name);
    if (direct >= 0) return direct;
    const matches = list.map((t, i) => ({ t, i })).filter(({ t }) => t.lang === wanted.lang && (t.name || "") === wanted.name);
    return matches.length === 1 ? matches[0].i : -1;
  }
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
    const restoredSub = findTrack(subs(), wantedSubtitle);
    if (restoredSub >= 0 && s.includes(subs()[restoredSub])) subSelect.value = String(restoredSub);
    else if ([...subSelect.options].some((o) => o.value === oldSub)) subSelect.value = oldSub;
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
    applySound();
  }

  function sync(force = false) {
    if (!audioUrl || audio.readyState < 1) return;
    const t = video.currentTime;
    if (Number.isFinite(audio.duration) && t >= audio.duration - 0.01) { audio.pause(); return; }
    audio.playbackRate = video.playbackRate;
    if (force || Math.abs(audio.currentTime - t) > 0.22) audio.currentTime = t;
    if (video.paused || video.seeking || video.ended || video.readyState < 3) audio.pause();
    else if (audio.paused) audio.play().catch((err) => {
      if (err.name !== "AbortError" && audioUrl) setStatus("נבחרה רצועת שמע, אבל הדפדפן חסם השמעה. השהה ולחץ שוב על נגן.");
    });
  }
  for (const e of ["playing", "seeked", "ratechange"]) video.addEventListener(e, () => sync(true));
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
      audioUrl = probeUrl;
      applySound();
      audio.src = probeUrl;
      selection = value;
      sync(true);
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
  function restoreOrPreferAudio() {
    if (!file || pending || restoringAudio || video.error || video.readyState < 1 || !audios().length) return;
    if (wantedAudio === "original") return;
    const idx = wantedAudio ? findTrack(audios(), wantedAudio) : japaneseAudioIndex(audios());
    if (idx < 0) {
      if (wantedAudio && !refreshing) setStatus("רצועת השמע שבחרת לא זוהתה. בינתיים מתנגנת הרצועה המקורית.");
      return;
    }
    if (selection === String(idx) || (!wantedAudio && selection !== "original")) return;
    if (audios().length === 1) {
      setStatus(`שמע יחיד בקובץ: ${trackLabel(audios()[idx], idx)}.`);
      return;
    }
    restoringAudio = true;
    const ctrl = fileCtrl;
    void choose(String(idx)).finally(() => { if (ctrl === fileCtrl) restoringAudio = false; });
  }
  async function refresh() {
    if (!file || refreshing || pending || loadingSubtitle) return;
    const owner = file, ctrl = fileCtrl;
    refreshing = true; paint(); setStatus("סורק רצועות במכשיר...");
    try {
      const result = await probeMediaTracks(owner, ctrl.signal);
      if (file !== owner || ctrl.signal.aborted) return;
      if (result.length) {
        const prior = audios()[Number(selection)];
        if (prior) {
          const index = findTrack(result.filter((t) => t.type === 2), trackKey(prior));
          if (index >= 0) selection = String(index);
        }
        saveTrackList(result);
      }
      if (!pending) setStatus(result.length ? "הסריקה הסתיימה. בחירת השמע נשמרה." : "לא נמצאו רצועות נוספות בסריקה.");
    } catch (err) {
      if (file === owner && !ctrl.signal.aborted) setStatus(err.message);
    } finally {
      if (file === owner && !ctrl.signal.aborted) { refreshing = false; paint(); restoreOrPreferAudio(); }
    }
  }
  discover.onclick = refresh;
  select.onchange = () => {
    const value = select.value;
    wantedAudio = value === "original" ? value : trackKey(audios()[Number(value)]);
    onPreference?.();
    void choose(value);
  };
  subSelect.onchange = () => { wantedSubtitle = trackKey(subs()[Number(subSelect.value)]); onPreference?.(); };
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
    restoreOrPreferAudio();
  }
  video.addEventListener("loadedmetadata", loaded);

  return {
    adjustVolume: (delta) => { if (canSetVolume) setVolume(volume + delta); },
    resetSound: () => { muted = false; restoreVolume = 1; setVolume(1); },
    preferences: () => ({ audio: wantedAudio, subtitle: wantedSubtitle || (subSelect.value ? trackKey(subs()[Number(subSelect.value)]) : null) }),
    reset(nextFile, preferences = {}) {
      fileCtrl?.abort(); audioCtrl?.abort(); subCtrl?.abort();
      stopPreview(); restoreNative();
      file = nextFile;
      fileCtrl = new AbortController();
      refreshing = false; loadingSubtitle = false; restoringAudio = false;
      wantedAudio = preferences?.audio || null;
      wantedSubtitle = preferences?.subtitle || null;
      tracks = []; selection = "original"; pending = ""; originalNative = [];
      paint(); setStatus();
    },
    async inspect(nextFile) {
      const ctrl = fileCtrl;
      const found = await inspectMkvTracks(nextFile);
      if (ctrl !== fileCtrl || ctrl.signal.aborted) return;
      if (found.length) { saveTrackList(found); restoreOrPreferAudio(); }
      else if (nextFile.size <= 2_000_000_000) await refresh();
      else if (!tracks.length) setStatus("לא נמצאה טבלת רצועות מהירה. לחץ על סריקת רצועות כדי לקרוא את הרצועות מהקובץ.");
    }
  };
}
