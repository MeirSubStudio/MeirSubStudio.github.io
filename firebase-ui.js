import {FIREBASE_CONFIG} from './firebase-config.js';
import {configuredFirebase, firebaseStore, signInFirebase, refreshFirebase, validAccount, FirebaseError} from './firebase-store.js';
import {packFirebase, parseFirebase} from './firebase-backup.js';
import {loadFirebaseRecovery} from './storage-db.js';

const SESSION_KEY = 'meir-substudio-firebase-session-v1';
const OWNER_KEY = 'meir-substudio-firebase-owner-v1';
const NOW = 400, NORMAL = 12000;
const localeTime = (iso) => new Date(iso).toLocaleString('he-IL', {dateStyle:'short',timeStyle:'medium'});
const unavailable = {
  INVALID_BACKUP:'עותק הענן לא עבר בדיקת תקינות. דבר לא שוחזר.',
  PERMISSION_DENIED:'אין הרשאה ל-Firestore. בדוק את החשבון, את מסד הנתונים (default) ואת החוקים.',
  RESOURCE_EXHAUSTED:'Firebase הגביל את הבקשות או המכסה. הגיבוי המקומי ממשיך.',
  INVALID_LOGIN_CREDENTIALS:'ההתחברות נכשלה. בדוק את כתובת הדוא״ל והסיסמה.',
  INVALID_PASSWORD:'ההתחברות נכשלה. בדוק את כתובת הדוא״ל והסיסמה.',
  EMAIL_NOT_FOUND:'ההתחברות נכשלה. בדוק שחשבון Firebase נוצר בפרויקט הנכון.',
  USER_DISABLED:'החשבון מושבת ב-Firebase.',
  OPERATION_NOT_ALLOWED:'הפעל Email/Password ב-Firebase Authentication.',
  INVALID_ARGUMENT:'Firebase דחה את הבקשה. בדוק את הגדרת האתר ואת גרסת החוקים.'
};

export function bindFirebaseUi({providers, capture, canConnect, canReplace, apply, downloadRecovery}) {
  const $ = id => document.getElementById(id);
  const config = FIREBASE_CONFIG;
  const configured = configuredFirebase(config);
  const supported = window.isSecureContext && !!crypto.subtle && !!navigator.locks?.request
    && typeof CompressionStream === 'function' && typeof DecompressionStream === 'function' && !!AbortSignal.any;
  let account = null, head = null, enabled = false, inspected = false, attempted = '', status = '', tone = 'info';
  let busy = false, online = navigator.onLine, controller, lockRelease, timer, scheduledAt = 0, backoff = 0, rev = 0, pending = false, priorityPending = false;
  const namespace = () => `${config.projectId}:${account?.uid}`;
  const canUse = () => configured && supported;
  function readSession() {
    try { const s = JSON.parse(sessionStorage.getItem(SESSION_KEY)); return s?.project === config.projectId && validAccount(s.account) ? s : null; }
    catch { return null; }
  }
  function saveSession() {
    try {
      if (!account) sessionStorage.removeItem(SESSION_KEY);
      else sessionStorage.setItem(SESSION_KEY, JSON.stringify({project:config.projectId,account,
        continue:enabled, base:head?.digest || '', attempted}));
    } catch { /* Backup works while the page is open even if session persistence is disabled. */ }
  }
  function render() {
    $('fbSignIn').hidden = !!account || !canUse();
    $('fbActions').hidden = !account;
    $('fbSignInButton').disabled = busy;
    $('fbSave').disabled = busy || !inspected;
    $('fbRestore').disabled = busy || !head || !inspected;
    $('fbCheck').disabled = busy;
    $('fbSignOut').disabled = busy;
    $('fbAccount').textContent = account?.email || '';
    $('fbLast').textContent = head ? `עותק אחרון שאומת ב-Firebase: ${localeTime(head.savedAt)}` : '';
    for (const id of ['fbStatus','fbAiStatus']) {
      const el = $(id); el.textContent = status; el.dataset.tone = tone;
    }
    $('fbAiStatus').hidden = !configured;
  }
  function note(text, kind = 'info') { status = text; tone = kind; render(); }
  function failure(error) {
    if ((error.status === 401 && account) || error.code === 'TOKEN_EXPIRED') {
      end('החיבור ל-Firebase פג. התחבר שוב. השינויים האחרונים עשויים להישמר רק במכשיר.'); return;
    }
    const message = unavailable[error?.code] || (error instanceof FirebaseError
      ? 'לא ניתן לאשר את הפעולה ב-Firebase.' : !navigator.onLine || error instanceof TypeError || error?.name === 'TimeoutError'
        ? 'לא ניתן להגיע ל-Firebase כרגע.' : error?.message || 'פעולת Firebase לא הושלמה.');
    note(`${message} השינויים האחרונים עשויים להישמר רק במכשיר.`, 'error');
  }
  function end(text) {
    controller?.abort(); controller = null; lockRelease?.(); lockRelease = null;
    clearTimeout(timer); scheduledAt = 0; pending = false; priorityPending = false; backoff = 0;
    account = null; head = null; enabled = false; inspected = false; attempted = '';
    saveSession(); note(text);
  }
  function takeLock() {
    return new Promise((resolve,reject) => {
      navigator.locks.request('meir-substudio-firebase-exclusive-v1',{ifAvailable:true}, lock => {
        if (!lock) { reject(new Error('גיבוי Firebase פעיל בכרטיסייה אחרת. השתמש בה או סגור אותה.')); return; }
        return new Promise(release => { lockRelease = release; resolve(); });
      }).catch(reject);
    });
  }
  async function store() {
    const here = account, sig = controller.signal;
    if (here.expires - Date.now() < 60000) {
      const next = await refreshFirebase(config, here, sig);
      if (sig.aborted) throw sig.reason;
      account = next; saveSession();
    }
    return firebaseStore(config, account.uid, account.token, sig);
  }
  function inspectStatus() {
    if (enabled) note('גיבוי Firebase אוטומטי פעיל.');
    else if (head) note('יש עותק בענן. בחר לשחזר אותו או לגבות במקומו את העבודה שבמכשיר. לא בוצעה העלאה.');
    else note('אין עותק בחשבון הזה. לחץ ״הפעל גיבוי אוטומטי״ כדי לגבות את העבודה שבמכשיר.');
    $('fbSave').textContent = enabled ? 'גבה עכשיו' : head ? 'השתמש בעבודה שבמכשיר' : 'הפעל גיבוי אוטומטי';
  }
  async function open(resume, credential) {
    if (busy || account || !canUse()) return;
    if (!canConnect()) return note('כבה תחילה את גיבוי Google Drive כדי להתחבר ל-Firebase.');
    busy = true; note('מתחבר ל-Firebase…');
    let held = false;
    try {
      await takeLock(); held = true;
      controller = new AbortController();
      account = resume?.account || await signInFirebase(config,credential.email,credential.password,controller.signal);
      let owner;
      try { owner = localStorage.getItem(OWNER_KEY); } catch { throw new Error('לא ניתן לוודא את שיוך החשבון במכשיר. הגיבוי לא הופעל.'); }
      if (owner && owner !== namespace()) throw new Error('המכשיר משויך לחשבון Firebase אחר. כדי שלא לערבב פרויקטים, פתח פרופיל דפדפן נפרד.');
      if (!resume) saveSession();
      const remote = await (await store()).head();
      const digest = remote?.digest || '';
      head = remote; inspected = true;
      enabled = owner === namespace() && resume?.continue === true && (digest === resume.base || (digest && digest === resume.attempted));
      attempted = ''; saveSession(); inspectStatus();
      if (enabled) schedule(NOW);
    } catch (error) {
      // Keep a legitimate account after a transient initial read failure so it can be retried without sign-in.
      if (!account || !(error instanceof TypeError || error instanceof FirebaseError || error.name === 'TimeoutError') || [400,401].includes(error.status)) {
        if (held) end('גיבוי Firebase לא מחובר.');
      }
      failure(error);
    } finally { busy = false; render(); }
  }
  function schedule(delay) {
    if (!enabled || !account || controller.signal.aborted) return;
    pending = true;
    if (delay <= NOW) priorityPending = true;
    if (!online || busy) return;
    const at = Math.max(Date.now() + (priorityPending ? NOW : delay), backoff);
    if (scheduledAt && scheduledAt <= at) return;
    clearTimeout(timer); scheduledAt = at;
    timer = setTimeout(() => { scheduledAt = 0; void flush(); }, Math.max(0,at-Date.now()));
  }
  async function reconcile(service) {
    const current = await service.head();
    const remote = current?.digest || '';
    if (remote === (head?.digest || '') || (remote && remote === attempted)) {
      head = current; attempted = ''; saveSession(); return true;
    }
    head = current; enabled = false; attempted = ''; pending = false; priorityPending = false;
    saveSession(); inspectStatus(); return false;
  }
  async function flush() {
    if (!enabled || busy || !account || !online) return;
    clearTimeout(timer); scheduledAt = 0;
    busy = true; pending = false; priorityPending = false;
    const sig = controller.signal;
    note('מכין גיבוי Firebase. השמירה בענן עדיין לא אושרה.');
    try {
      const service = await store();
      if (attempted && !await reconcile(service)) return;
      const packed = await packFirebase(await capture());
      if (sig.aborted) return;
      if (head?.digest === packed.digest) { note('אין שינויים מאז הגיבוי האחרון ב-Firebase.', 'success'); return; }
      attempted = packed.digest; saveSession();
      head = await service.put(head, packed);
      if (sig.aborted) return;
      attempted = ''; saveSession(); backoff = 0;
      note('Firebase אישר את שמירת הגיבוי.', 'success');
    } catch (error) {
      if (!sig.aborted) {
        if (attempted && [409,412].includes(error.status)) {
          try {
            if (!await reconcile(await store())) return;
            note('Firebase אישר את הגיבוי הקודם. בודק אם נשארו שינויים.', 'success');
            pending = true;
          } catch (e) { failure(e); pending = true; }
        } else { failure(error); pending = Boolean(attempted || error instanceof TypeError || error.name === 'TimeoutError'); }
        backoff = Date.now() + (error.status === 429 ? 120000 : 45000);
      }
    } finally {
      busy = false; render();
      if (pending) schedule(NORMAL);
    }
  }
  function bindOwner() {
    const previous = localStorage.getItem(OWNER_KEY);
    if (previous && previous !== namespace()) throw new Error('התגלה חשבון Firebase אחר במכשיר. דבר לא הועלה.');
    localStorage.setItem(OWNER_KEY, namespace());
  }
  $('fbSignIn').onsubmit = (e) => {
    e.preventDefault();
    const email = $('fbEmail').value.trim(), password = $('fbPassword').value;
    $('fbPassword').value = '';
    void open(null,{email,password});
  };
  $('fbSignOut').onclick = () => end('גיבוי Firebase נעצר. עותק הענן והעבודה במכשיר לא נמחקו.');
  $('fbCheck').onclick = async () => {
    if (!account || busy) return;
    const sig = controller.signal;
    busy = true; render();
    try {
      const service = await store();
      if (enabled) await reconcile(service);
      else head = await service.head();
      if (sig.aborted) return;
      inspected = true; inspectStatus();
    } catch (error) { if (!sig.aborted) failure(error); }
    finally { busy = false; render(); if (pending) schedule(NORMAL); }
  };
  $('fbSave').onclick = async () => {
    if (!account || busy || !inspected) return;
    try {
      if (!enabled) {
        const question = head ? `להחליף את העותק שנבדק (${localeTime(head.savedAt)}) בעבודה ובארכיון שבמכשיר ולהפעיל גיבוי אוטומטי עבור ${account.email}?`
          : `להעלות את הפרויקט, ההגדרות והארכיון שבמכשיר אל ${account.email} ולהמשיך לגבות אוטומטית?`;
        if (!confirm(question)) return;
        bindOwner(); enabled = true; saveSession(); inspectStatus();
      }
      if (!online) { schedule(NOW); note('אין חיבור. הגיבוי עדיין לא אושר ב-Firebase.'); return; }
      backoff = 0; await flush();
    } catch (error) { failure(error); }
  };
  $('fbRestore').onclick = async () => {
    if (!account || busy || !head) return;
    if (!canReplace()) return note('השהה את הסרטון וסיים פעולות וטיוטות פתוחות לפני שחזור.');
    const sig = controller.signal, startRev = rev;
    busy = true; note('קורא ובודק את עותק Firebase…');
    try {
      const service = await store(), selected = head;
      const data = parseFirebase(await service.get(selected),providers);
      if (sig.aborted) return;
      const checked = await service.head();
      if (sig.aborted) return;
      if (checked?.updateTime !== selected.updateTime) { head = checked; enabled = false; saveSession(); return inspectStatus(); }
      if (!canReplace() || startRev !== rev) return note('העבודה השתנתה בזמן הבדיקה. דבר לא שוחזר; נסה שוב לאחר השהיה.');
      const {project} = data.active;
      if (!confirm(`לשחזר את העותק מ-${localeTime(selected.savedAt)}? ${project.subFileName || 'פרויקט כתוביות'} · ${project.cues.length} כתוביות · ${data.archives.length} פריטי ארכיון. הפרויקט הפתוח וההגדרות יוחלפו, הארכיון ימוזג ויישמר עותק בטיחות מקומי של המצב הקודם. גיבוי אוטומטי יופעל מחדש ויכלול את הארכיון הממוזג.`)) return inspectStatus();
      bindOwner();
      await apply(data, () => !sig.aborted && startRev === rev);
      if (sig.aborted) return;
      head = selected; enabled = true; attempted = ''; saveSession();
      $('fbRecovery').hidden = false;
      inspectStatus(); note('העותק שוחזר. גיבוי אוטומטי פעיל. אפשר להוריד את העותק המקומי מלפני השחזור.', 'success');
    } catch (error) { if (!sig.aborted) failure(error); }
    finally { busy = false; render(); if (pending) schedule(NORMAL); }
  };
  $('fbRecovery').onclick = async () => {
    try { const saved = await loadFirebaseRecovery(); if (saved) downloadRecovery(saved); }
    catch { note('לא ניתן לקרוא את עותק הבטיחות המקומי.', 'error'); }
  };
  void loadFirebaseRecovery().then(saved => { $('fbRecovery').hidden = !saved; }).catch(() => {});
  window.addEventListener('online', () => { online = true; if (enabled) { backoff = 0; schedule(NOW); } });
  window.addEventListener('offline', () => { online = false; if (enabled) note('אין חיבור. גיבוי Firebase יחכה; העריכה ממשיכה מקומית.'); });
  $('fbSetup').hidden = canUse();
  note(canUse() ? 'גיבוי Firebase כבוי עד להתחברות והפעלה.' : configured ? 'הדפדפן אינו תומך בגיבוי Firebase. העריכה המקומית זמינה.' : 'Firebase עדיין לא הוגדר באתר. עריכה וגיבוי מקומי ממשיכים כרגיל.');
  const resume = canUse() && readSession();
  if (resume) void open(resume);
  return {
    dirty(priority = false) { rev++; if (!enabled) return; schedule(priority ? NOW : NORMAL); },
    active: () => !!account || busy
  };
}
