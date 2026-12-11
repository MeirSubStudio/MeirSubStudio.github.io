// Only translations applied by this version are attributable to AI. Never guess from language or from "original".
export function hasAiTranslation(cue) {
  return typeof cue.aiTranslation?.before === "string" && cue.aiTranslation.applied === cue.text;
}

export function applyAiTranslation(cue, translated) {
  const before = hasAiTranslation(cue) ? cue.aiTranslation.before : (cue.text ?? "");
  if (!cue.original) cue.original = cue.text || "";
  cue.text = translated;
  if (translated !== before) cue.aiTranslation = { before, applied: translated };
  else delete cue.aiTranslation;
}

export function setManualCueText(cue, next) {
  if (cue.text !== next) delete cue.aiTranslation;
  cue.text = next;
}

export function removeAiTranslation(cue) {
  if (!hasAiTranslation(cue)) return false;
  cue.text = cue.aiTranslation.before;
  delete cue.aiTranslation;
  return true;
}
