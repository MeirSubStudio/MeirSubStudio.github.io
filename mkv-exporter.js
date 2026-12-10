// =========================================================================
// 🎞️ מנוע ייצוא MKV עם כתוביות צמודות (Soft-Subs, Lossless -c copy)
// מצב 1: איחוד ישירות בדפדפן (FFmpeg.wasm) לקבצים עד ~1.5GB
// מצב 2: סקריפט אקספרס 1-Click לקבצי ענק (4GB–100GB+) ללא הגבלת RAM
// =========================================================================

export const BROWSER_MUX_SAFE_LIMIT_BYTES = 1.5 * 1024 * 1024 * 1024; // 1.5 GB

export function triggerBlobDownload(content, filename, mime = "application/octet-stream") {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// איחוד ישיר בדפדפן באמצעות FFmpeg.wasm (מצב Single-Thread — עובד על GitHub Pages ללא Headers מיוחדים!)
let ffmpegInstance = null;

async function ensureFfmpegLoaded(onProgress) {
  if (ffmpegInstance) return ffmpegInstance;
  onProgress?.(5, "טוען מנוע FFmpeg.wasm (חד-פעמי)...");

  const { FFmpeg } = await import("[https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm/index.js](https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm/index.js)");
  const { toBlobURL } = await import("[https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.10/dist/esm/index.js](https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.10/dist/esm/index.js)");

  const ff = new FFmpeg();
  ff.on("progress", ({ progress }) => {
    const pct = Math.min(98, Math.max(12, Math.round(12 + (progress || 0) * 85)));
    onProgress?.(pct, "מאחד רצועות וידאו, שמע וכתוביות (Lossless Copy)...");
  });

  const base = "[https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm](https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm)";
  await ff.load({
    coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript"),
    wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm")
  });
  ffmpegInstance = ff;
  return ff;
}

export async function muxMkvInBrowser({
  videoFile,
  mainSubContent,
  mainSubExt = "ass",
  origEnSubContent = "",
  extraSubTracks = [],
  existingTracks = [],
  defaultSubChoice = "new_he",
  defaultAudioChoice = "keep",
  outputBaseName = "video_he",
  onProgress
}) {
  if (!videoFile) throw new Error("יש לטעון קובץ וידאו תחילה");
  if (videoFile.size > BROWSER_MUX_SAFE_LIMIT_BYTES) {
    throw new Error(`הקובץ שוקל ${(videoFile.size / (1024 ** 3)).toFixed(2)}GB — מעל מגבלת הזיכרון של דפדפן (~1.5GB). השתמש בכפתור "🚀 איחוד MKV מהיר לכל גודל" כדי לאחד קבצי 4GB+ תוך שניות!`);
  }

  const ff = await ensureFfmpegLoaded(onProgress);
  onProgress?.(10, "קורא קובץ וידאו לזיכרון המנוע...");

  const vExt = (videoFile.name.split(".").pop() || "mkv").toLowerCase();
  const inVidName = `input.${vExt}`;
  const vBuf = new Uint8Array(await videoFile.arrayBuffer());
  await ff.writeFile(inVidName, vBuf);

  const enc = new TextEncoder();
  const subFiles = [];
  const mainSubName = `sub_he.${mainSubExt}`;
  await ff.writeFile(mainSubName, enc.encode(mainSubContent));
  subFiles.push({ id: "new_he", file: mainSubName, lang: "heb", title: "עברית (Meir SubStudio)" });

  if (origEnSubContent) {
    await ff.writeFile("sub_orig_en.srt", enc.encode(origEnSubContent));
    subFiles.push({ id: "orig_en", file: "sub_orig_en.srt", lang: "eng", title: "English (Original)" });
  }

  for (let i = 0; i < extraSubTracks.length; i++) {
    const tr = extraSubTracks[i];
    const fName = `sub_extra_${i}.${tr.ext || "srt"}`;
    await ff.writeFile(fName, enc.encode(tr.content));
    subFiles.push({ id: tr.id, file: fName, lang: tr.lang || "und", title: tr.title || tr.name });
  }

  const args = ["-i", inVidName];
  subFiles.forEach((sf) => args.push("-i", sf.file));

  // העתקת וידאו ושמע ללא קידוד מחדש; המרת mov_text בלבד אם המקור הוא MP4
  args.push("-map", "0");
  subFiles.forEach((_, idx) => args.push("-map", String(idx + 1)));
  args.push("-c:v", "copy", "-c:a", "copy");
  if (vExt === "mp4" || vExt === "m4v" || vExt === "mov") {
    args.push("-c:s", "subrip");
    const existingSubCnt = existingTracks.filter((t) => t.type === 17).length;
    subFiles.forEach((sf, idx) => {
      args.push(`-c:s:${existingSubCnt + idx}`, sf.file.endsWith(".ass") ? "ass" : "subrip");
    });
  } else {
    args.push("-c:s", "copy");
  }

  const existingSubCount = existingTracks.filter((t) => t.type === 17).length;
  const totalSubCount = existingSubCount + subFiles.length;

  // איפוס דגל ברירת מחדל לכל רצועות הכתוביות והגדרת השפה שנבחרה כברירת מחדל
  for (let s = 0; s < totalSubCount; s++) {
    args.push(`-disposition:s:${s}`, "0");
  }

  subFiles.forEach((sf, idx) => {
    const outSubIdx = existingSubCount + idx;
    args.push(`-metadata:s:s:${outSubIdx}`, `language=${sf.lang}`);
    args.push(`-metadata:s:s:${outSubIdx}`, `title=${sf.title}`);
    if (defaultSubChoice === sf.id) {
      args.push(`-disposition:s:${outSubIdx}`, "default");
    }
  });

  if (defaultSubChoice.startsWith("existing_sub_")) {
    const exIdx = Number(defaultSubChoice.replace("existing_sub_", ""));
    if (Number.isFinite(exIdx) && exIdx >= 0) {
      args.push(`-disposition:s:${exIdx}`, "default");
    }
  }

  // בחירת שפת שמע ברירת מחדל אם נבחרה
  const existingAudios = existingTracks.filter((t) => t.type === 2);
  if (defaultAudioChoice.startsWith("existing_audio_") && existingAudios.length > 0) {
    const targetAIdx = Number(defaultAudioChoice.replace("existing_audio_", ""));
    existingAudios.forEach((_, aIdx) => {
      args.push(`-disposition:a:${aIdx}`, aIdx === targetAIdx ? "default" : "0");
    });
  }

  const outName = "output.mkv";
  args.push("-y", outName);

  await ff.exec(args);
  onProgress?.(99, "מכין הורדה...");
  const outData = await ff.readFile(outName);
  const blob = new Blob([outData.buffer], { type: "video/x-matroska" });

  // ניקוי זיכרון המנוע
  try {
    await ff.deleteFile(inVidName);
    await ff.deleteFile(outName);
    for (const sf of subFiles) await ff.deleteFile(sf.file);
  } catch {}

  triggerBlobDownload(blob, `${outputBaseName}.mkv`, "video/x-matroska");
  onProgress?.(100, "הסתיים בהצלחה!");
}

// =========================================================================
// 🚀 מחולל איחוד MKV מהיר ללא הגבלת גודל (4GB–100GB+, 3–5 שניות, 0 איבוד איכות)
// מוריד את קבצי הכתוביות + סקריפט אוטומטי ל-Windows (.bat) או Mac/Linux (.sh)
// =========================================================================
export function exportUnlimitedMkvMuxBundle({
  platform = "win",
  videoFileName = "movie.mkv",
  mainSubContent,
  mainSubExt = "ass",
  origEnSubContent = "",
  extraSubTracks = [],
  existingTracks = [],
  defaultSubChoice = "new_he",
  defaultAudioChoice = "keep",
  outputBaseName = "movie_HE"
}) {
  const safeBase = outputBaseName.replace(/[\\/:*?"<>|]/g, "_");
  const mainSubFile = `${safeBase}_HE.${mainSubExt}`;
  const outMkvFile = `${safeBase}.mkv`;

  // 1) הורדת קובץ הכתובית העברית המתוקן
  triggerBlobDownload(mainSubContent, mainSubFile, "text/plain;charset=utf-8");

  const extraFiles = [];
  if (origEnSubContent) {
    const enFile = `${safeBase}_EN_orig.srt`;
    setTimeout(() => triggerBlobDownload(origEnSubContent, enFile, "text/plain;charset=utf-8"), 350);
    extraFiles.push({ id: "orig_en", file: enFile, lang: "eng", title: "English (Original)" });
  }

  extraSubTracks.forEach((tr, i) => {
    const ef = `${safeBase}_${tr.lang || "sub"}_${i + 1}.${tr.ext || "srt"}`;
    setTimeout(() => triggerBlobDownload(tr.content, ef, "text/plain;charset=utf-8"), 650 + i * 300);
    extraFiles.push({ id: tr.id, file: ef, lang: tr.lang || "und", title: tr.title || tr.name });
  });

  const allAddedSubs = [{ id: "new_he", file: mainSubFile, lang: "heb", title: "עברית (Meir SubStudio)" }, ...extraFiles];
  const existingSubs = existingTracks.filter((t) => t.type === 17);
  const existingSubCount = existingSubs.length;
  const existingAudios = existingTracks.filter((t) => t.type === 2);
  const vExt = (videoFileName.split(".").pop() || "mkv").toLowerCase();
  const isMp4Like = vExt === "mp4" || vExt === "m4v" || vExt === "mov";

  // בניית פקודת FFmpeg (Lossless -c:v copy -c:a copy + תמיכה בטוחה ב-MP4->MKV)
  const ffInputs = [`-i "${videoFileName}"`, ...allAddedSubs.map((s) => `-i "${s.file}"`)].join(" ");
  const ffMaps = ["-map 0", ...allAddedSubs.map((_, i) => `-map ${i + 1}`)].join(" ");
  const ffCodecs = ["-c:v copy -c:a copy"];
  if (isMp4Like) {
    ffCodecs.push("-c:s subrip");
    allAddedSubs.forEach((s, i) => ffCodecs.push(`-c:s:${existingSubCount + i} ${s.file.endsWith(".ass") ? "ass" : "subrip"}`));
  } else {
    ffCodecs.push("-c:s copy");
  }

  const ffMeta = [];
  for (let s = 0; s < existingSubCount + allAddedSubs.length; s++) {
    ffMeta.push(`-disposition:s:${s} 0`);
  }
  allAddedSubs.forEach((s, i) => {
    const idx = existingSubCount + i;
    ffMeta.push(`-metadata:s:s:${idx} language=${s.lang}`);
    ffMeta.push(`-metadata:s:s:${idx} title="${s.title}"`);
    if (defaultSubChoice === s.id) ffMeta.push(`-disposition:s:${idx} default`);
  });
  if (defaultSubChoice.startsWith("existing_sub_")) {
    ffMeta.push(`-disposition:s:${defaultSubChoice.replace("existing_sub_", "")} default`);
  }
  if (defaultAudioChoice.startsWith("existing_audio_") && existingAudios.length) {
    const targetA = Number(defaultAudioChoice.replace("existing_audio_", ""));
    existingAudios.forEach((_, aIdx) => ffMeta.push(`-disposition:a:${aIdx} ${aIdx === targetA ? "default" : "0"}`));
  }

  // בניית פקודת mkvmerge (כולל איפוס דגל ברירת מחדל מרצועות קיימות ובחירת שפת שמע)
  const mkvExistingFlags = [];
  existingSubs.forEach((s, i) => {
    const tid = Math.max(0, (s.number || i + 1) - 1);
    const isDef = defaultSubChoice === `existing_sub_${i}` ? "yes" : "no";
    mkvExistingFlags.push(`--default-track-flag ${tid}:${isDef}`);
  });
  if (defaultAudioChoice.startsWith("existing_audio_") && existingAudios.length) {
    const targetA = Number(defaultAudioChoice.replace("existing_audio_", ""));
    existingAudios.forEach((a, i) => {
      const tid = Math.max(0, (a.number || i + 1) - 1);
      mkvExistingFlags.push(`--default-track-flag ${tid}:${i === targetA ? "yes" : "no"}`);
    });
  }
  const mkvSubFlags = allAddedSubs.map((s) => {
    const isDef = defaultSubChoice === s.id ? "yes" : "no";
    return `--language 0:${s.lang} --track-name "0:${s.title}" --default-track-flag 0:${isDef} "${s.file}"`;
  }).join(" ");
  const mkvCmdArgs = `-o "${outMkvFile}" ${mkvExistingFlags.join(" ")} "${videoFileName}" ${mkvSubFlags}`;

  const escBat = (str) => String(str).replace(/%/g, "%%");

  if (platform === "win") {
    const bat = [
      "@echo off",
      "chcp 65001 >nul",
      "echo ============================================================",
      "echo   Meir SubStudio — Fast Lossless MKV Soft-Subtitle Muxer",
      "echo ============================================================",
      `echo Place this script + subtitle files in the SAME folder as: "${escBat(videoFileName)}"`,
      "echo.",
      `if not exist "${escBat(videoFileName)}" (`,
      `  echo [ERROR] Video file "${escBat(videoFileName)}" not found in this folder!`,
      "  pause",
      "  exit /b 1",
      ")",
      "where ffmpeg >nul 2>nul",
      "if %errorlevel%==0 (",
      "  echo [OK] Running FFmpeg lossless copy...",
      `  ffmpeg -y ${escBat(ffInputs)} ${ffMaps} ${ffCodecs.join(" ")} ${escBat(ffMeta.join(" "))} "${escBat(outMkvFile)}"`,
      "  goto :done",
      ")",
      "where mkvmerge >nul 2>nul",
      "if %errorlevel%==0 (",
      "  echo [OK] Running MKVToolNix mkvmerge...",
      `  mkvmerge ${escBat(mkvCmdArgs)}`,
      "  goto :done",
      ")",
      'if exist "C:\\Program Files\\MKVToolNix\\mkvmerge.exe" (',
      `  "C:\\Program Files\\MKVToolNix\\mkvmerge.exe" ${escBat(mkvCmdArgs)}`,
      "  goto :done",
      ")",
      "echo [INFO] Please install FFmpeg (winget install Gyan.FFmpeg) or MKVToolNix (winget install MoritzBunkus.MKVToolNix) once.",
      "pause",
      "exit /b 1",
      ":done",
      "echo.",
      `echo [SUCCESS] Created lossless soft-sub MKV: "${outMkvFile}"`,
      "pause"
    ].join("\r\n");

    setTimeout(() => triggerBlobDownload(bat, `Mux_${safeBase}.bat`, "application/x-bat"), 950);
  } else {
    const sh = [
      "#!/usr/bin/env bash",
      "set -e",
      `VIDEO="${videoFileName}"`,
      `OUT="${outMkvFile}"`,
      'if [ ! -f "$VIDEO" ]; then echo "Put this script in the same folder as $VIDEO"; exit 1; fi',
      "if command -v ffmpeg >/dev/null 2>&1; then",
      `  ffmpeg -y ${ffInputs} ${ffMaps} ${ffCodecs.join(" ")} ${ffMeta.join(" ")} "$OUT"`,
      "elif command -v mkvmerge >/dev/null 2>&1; then",
      `  mkvmerge ${mkvCmdArgs}`,
      "else",
      '  echo "Install ffmpeg (brew install ffmpeg / sudo apt install ffmpeg) or mkvtoolnix once."; exit 1',
      "fi",
      'echo "Done! Created: $OUT"'
    ].join("\n");

    setTimeout(() => triggerBlobDownload(sh, `Mux_${safeBase}.sh`, "text/x-shellscript"), 950);
  }
}
