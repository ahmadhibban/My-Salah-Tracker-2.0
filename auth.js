/*
 * Google Sheet sync via a tiny Apps Script web app (no developer server,
 * no OAuth client setup, no passwords).
 *
 * The developer deploys google-sheet-apps-script.js once in their own
 * Google Sheet and pastes the resulting Web app URL (/exec) below.
 * Each user then just taps "Enable Sheet Sync" in the app — optionally
 * typing the same name on every device so they share one record.
 * Data lives only on the device (localStorage) + that Google Sheet.
 */
const SHEET_WEBAPP_URL = (typeof window !== 'undefined' && window.SHEET_WEBAPP_URL) || 'https://script.google.com/macros/s/AKfycbzPSiFBG91xRQshCBwocP7fpJGEZFX7PTBKKBb0vGHBL1MOdlbeUt4YUY-U3AC8Z30q/exec';
const SHEET_ENABLED_KEY = 'sheet_sync_enabled';
const SHEET_NAME_KEY = 'sheet_sync_name';
const SHEET_DEVICE_KEY = 'sheet_device_key';
const SHEET_META_KEY = 'sheet_sync_meta_v1';

let sheetSyncEnabledFlag = false;
let sheetDeviceKey = '';
let sheetSyncPromise = null;
let sheetSyncQueued = false;
let sheetPushTimer = null;
let sheetComponent = null;
let sheetDaySnapshot = {};
let sheetTasbihSnapshot = '';

function sheetStorageGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
function sheetStorageSet(key, val) { try { localStorage.setItem(key, val); } catch (e) {} }
function sheetStorageRemove(key) { try { localStorage.removeItem(key); } catch (e) {} }

function sheetSafeParse(raw, fallback) {
    try { const v = raw ? JSON.parse(raw) : fallback; return v == null ? fallback : v; }
    catch (e) { return fallback; }
}

function slugifySyncName(name) {
    return String(name || '').toLowerCase().trim()
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
}

function generateSheetDeviceKey() {
    let rand = '';
    try {
        const bytes = new Uint8Array(6);
        (window.crypto || {}).getRandomValues && window.crypto.getRandomValues(bytes);
        rand = Array.from(bytes).map(b => b.toString(36).padStart(2, '0')).join('');
    } catch (e) {}
    if (!rand) rand = Math.random().toString(36).slice(2, 10);
    return 'dev-' + rand;
}

function resolveSheetDeviceKey(name) {
    const slug = slugifySyncName(name);
    if (slug) return 'user-' + slug;
    const existing = sheetStorageGet(SHEET_DEVICE_KEY);
    if (existing) return existing;
    const fresh = generateSheetDeviceKey();
    sheetStorageSet(SHEET_DEVICE_KEY, fresh);
    return fresh;
}

function loadSheetMeta() {
    const p = sheetSafeParse(sheetStorageGet(SHEET_META_KEY), {});
    return {
        dayTs: (p && p.dayTs && typeof p.dayTs === 'object' && !Array.isArray(p.dayTs)) ? p.dayTs : {},
        tasbihTs: (p && Number.isFinite(+p.tasbihTs)) ? +p.tasbihTs : 0,
        lastSyncAt: (p && typeof p.lastSyncAt === 'string') ? p.lastSyncAt : ''
    };
}
let sheetSyncMeta = loadSheetMeta();
function saveSheetMeta() { sheetStorageSet(SHEET_META_KEY, JSON.stringify(sheetSyncMeta)); }

function snapshotSheetState(db, tasbih) {
    sheetDaySnapshot = {};
    Object.keys(db || {}).forEach(k => { sheetDaySnapshot[k] = JSON.stringify(db[k]); });
    sheetTasbihSnapshot = JSON.stringify(tasbih || []);
}
function baselineSheetSnapshots() {
    const app = window.appRef;
    if (app) snapshotSheetState(app.db || {}, app.tasbihState || []);
}

function scheduleSheetPush() {
    if (!sheetSyncEnabledFlag) return;
    clearTimeout(sheetPushTimer);
    sheetPushTimer = setTimeout(() => { runSheetSync().catch(() => {}); }, 900);
}

function updateSheetDayTimestamps(dayKeyHint) {
    const app = window.appRef;
    if (!app) return;
    const now = Date.now();
    const changed = new Set();
    if (dayKeyHint) changed.add(dayKeyHint);
    Object.keys(app.db || {}).forEach(k => {
        const s = JSON.stringify(app.db[k]);
        if (sheetDaySnapshot[k] !== s) { changed.add(k); sheetDaySnapshot[k] = s; }
    });
    Object.keys(sheetDaySnapshot).forEach(k => { if (!(k in (app.db || {}))) delete sheetDaySnapshot[k]; });
    if (!changed.size) return;
    changed.forEach(k => { sheetSyncMeta.dayTs[k] = now; });
    saveSheetMeta();
    scheduleSheetPush();
}

function updateSheetTasbihTimestamp() {
    const app = window.appRef;
    if (!app) return;
    const s = JSON.stringify(app.tasbihState || []);
    if (s === sheetTasbihSnapshot) return;
    sheetTasbihSnapshot = s;
    sheetSyncMeta.tasbihTs = Date.now();
    saveSheetMeta();
    scheduleSheetPush();
}

async function fetchSheetJson(url) {
    if (!SHEET_WEBAPP_URL) throw new Error('NOT_CONFIGURED');
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('Sheet sync failed (HTTP ' + res.status + ')');
    const text = await res.text();
    const parsed = sheetSafeParse(text, null);
    if (!parsed || parsed.ok === false) {
        throw new Error((parsed && parsed.error) ? ('Sheet: ' + parsed.error) : 'Sheet script response invalid — check the deployment.');
    }
    return parsed;
}

function mergeSyncPayloads(localDb, localTasbih, localDayTs, localTasbihTs, cloud) {
    const cloudDb = (cloud && cloud.data) || {};
    const result = {};
    const resultTs = {};
    const keys = new Set([...Object.keys(localDb || {}), ...Object.keys(cloudDb)]);
    keys.forEach(k => {
        const inLocal = Object.prototype.hasOwnProperty.call(localDb || {}, k);
        const inCloud = Object.prototype.hasOwnProperty.call(cloudDb, k);
        const lt = +(localDayTs && localDayTs[k]) || 0;
        const ct = +(cloud && cloud.dayTs && cloud.dayTs[k]) || 0;
        resultTs[k] = Math.max(lt, ct);
        if (inLocal && (!inCloud || lt >= ct)) result[k] = localDb[k];
        else result[k] = cloudDb[k];
    });
    const localTTs = +localTasbihTs || 0;
    const cloudTTs = +((cloud && cloud.tasbihTs) || 0);
    return {
        data: result,
        dayTs: resultTs,
        tasbih: localTTs >= cloudTTs ? localTasbih : cloud.tasbih,
        tasbihTs: Math.max(localTTs, cloudTTs)
    };
}

async function pullSheetData() {
    const url = SHEET_WEBAPP_URL + '?action=data&key=' + encodeURIComponent(sheetDeviceKey) + '&_=' + Date.now();
    const raw = await fetchSheetJson(url);
    const data = {};
    const dayTs = {};
    (Array.isArray(raw.prayers) ? raw.prayers : []).forEach(r => {
        if (r && r.date && r.day && typeof r.day === 'object') {
            data[r.date] = r.day;
            dayTs[r.date] = +r.updatedAt || 0;
        }
    });
    const tasbihObj = (raw.tasbih && typeof raw.tasbih === 'object') ? raw.tasbih : {};
    return {
        data, dayTs,
        tasbih: Array.isArray(tasbihObj.state) ? tasbihObj.state : [],
        tasbihTs: +tasbihObj.updatedAt || 0
    };
}

async function saveDayToSheet(date, day, updatedAt) {
    const url = SHEET_WEBAPP_URL + '?action=saveDay'
        + '&key=' + encodeURIComponent(sheetDeviceKey)
        + '&date=' + encodeURIComponent(date)
        + '&updatedAt=' + updatedAt
        + '&day=' + encodeURIComponent(JSON.stringify(day));
    await fetchSheetJson(url);
}

async function saveTasbihToSheet(tasbih, updatedAt) {
    const url = SHEET_WEBAPP_URL + '?action=saveTasbih'
        + '&key=' + encodeURIComponent(sheetDeviceKey)
        + '&updatedAt=' + updatedAt
        + '&state=' + encodeURIComponent(JSON.stringify(tasbih || []));
    await fetchSheetJson(url);
}

function adoptMergedSheetState(merged) {
    const app = window.appRef;
    if (!app) return;
    const normalizeDay = (typeof window.normalizeDayData === 'function') ? window.normalizeDayData : ((v) => v);
    const cleanDb = {};
    Object.keys(merged.data || {}).forEach(k => { cleanDb[k] = normalizeDay(merged.data[k]); });
    let cleanTasbih = Array.isArray(merged.tasbih) ? merged.tasbih : [];
    if (typeof window.normalizeTasbihState === 'function' && Array.isArray(app.defaultDuas)) {
        cleanTasbih = window.normalizeTasbihState(cleanTasbih, app.defaultDuas.length);
    }
    app.db = cleanDb;
    app.tasbihState = cleanTasbih;
    try { localStorage.setItem('prayer_db', JSON.stringify(cleanDb)); } catch (e) {}
    try { localStorage.setItem('tasbih_data', JSON.stringify(cleanTasbih)); } catch (e) {}
    sheetSyncMeta.dayTs = merged.dayTs || {};
    sheetSyncMeta.tasbihTs = merged.tasbihTs || 0;
    saveSheetMeta();
    snapshotSheetState(cleanDb, cleanTasbih);
}

async function syncSheetNowInternal() {
    const app = window.appRef;
    if (!app || !sheetSyncEnabledFlag || !sheetDeviceKey) return;
    const cloud = await pullSheetData();
    const merged = mergeSyncPayloads(app.db || {}, app.tasbihState || [], sheetSyncMeta.dayTs, sheetSyncMeta.tasbihTs, cloud);
    adoptMergedSheetState(merged);
    const changedDays = Object.keys(merged.data).filter(k =>
        !cloud.data[k] || JSON.stringify(merged.data[k]) !== JSON.stringify(cloud.data[k]));
    for (const k of changedDays) {
        await saveDayToSheet(k, merged.data[k], merged.dayTs[k] || Date.now());
    }
    if (JSON.stringify(merged.tasbih) !== JSON.stringify(cloud.tasbih)) {
        await saveTasbihToSheet(merged.tasbih, merged.tasbihTs || Date.now());
    }
    sheetSyncMeta.lastSyncAt = new Date().toISOString();
    saveSheetMeta();
    if (sheetComponent) {
        sheetComponent.isSyncEnabled = true;
        sheetComponent.syncError = '';
        sheetComponent.lastSyncTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }
}

function runSheetSync() {
    if (!sheetSyncEnabledFlag || !SHEET_WEBAPP_URL) return Promise.resolve();
    if (sheetSyncPromise) { sheetSyncQueued = true; return sheetSyncPromise; }
    sheetSyncPromise = (async () => {
        if (sheetComponent) sheetComponent.isSyncing = true;
        try {
            do {
                sheetSyncQueued = false;
                await syncSheetNowInternal();
            } while (sheetSyncQueued);
        } catch (e) {
            if (sheetComponent) {
                sheetComponent.syncError = (e && e.message === 'NOT_CONFIGURED')
                    ? 'Google Sheet is not configured yet (see README).'
                    : 'Sheet sync failed — your data is still saved on this device and will retry.';
            }
        } finally {
            sheetSyncPromise = null;
            if (sheetComponent) sheetComponent.isSyncing = false;
        }
    })();
    return sheetSyncPromise;
}

const AuthCSS = `<style>
.a-bg{background:linear-gradient(135deg,#FFF,#E8E8E8)} .a-bg-dark{background:linear-gradient(145deg,#F9F9F9,#E3E3E3)}

/* 1. Modal Centering & Native Keyboard Handling Fix */
.a-overlay{position:fixed;inset:0;overflow-y:auto;background:rgba(0,0,0,0.65);backdrop-filter:blur(8px);display:flex;justify-content:center;align-items:center;z-index:99999;padding:15px;box-sizing:border-box;}
.a-card{position:relative;border-radius:22px;padding:26px;width:100%;max-width:320px;box-shadow:0 20px 45px rgba(0,0,0,0.35),inset 0 2px 5px #FFF;text-align:center;border:1.5px solid rgba(255,255,255,0.8);max-height:95%;overflow-y:auto;margin:auto;box-sizing:border-box;}

.a-btn,.a-close,.a-copy-btn{display:flex;justify-content:center;align-items:center;cursor:pointer;border:none;transition:0.1s}
.a-close{position:absolute;top:12px;right:12px;width:32px;height:32px;border-radius:10px;background:linear-gradient(135deg,#FFF,#DFDBD2);box-shadow:inset 2px 2px 3px #FFF,inset -1px -1px 2px rgba(0,0,0,0.05),1px 1px 0 #BCB4A4,2px 2px 0 #BCB4A4,3px 4px 6px rgba(0,0,0,0.12)}
.a-close:active,.a-copy-btn:active{transform:scale(0.92);box-shadow:inset 2px 3px 5px rgba(0,0,0,0.15),inset -1px -1px 2px rgba(255,255,255,0.5)}
.a-circle{width:55px;height:55px;margin:0 auto 15px;border-radius:50%;display:flex;align-items:center;justify-content:center}
.a-c-def{background:rgba(0,0,0,0.05);box-shadow:inset 2px 3px 5px rgba(0,0,0,0.2),inset -1px -1px 3px #FFF}
.a-c-log{background:linear-gradient(135deg,#159C4C,#0F783A);box-shadow:inset 1px 2px 3px rgba(255,255,255,0.4),inset -2px -2px 4px rgba(0,0,0,0.3),0 3px 6px rgba(16,137,62,0.4)}
.a-c-dan{background:linear-gradient(135deg,#E74C3C,#B03A2E);box-shadow:inset 2px 2px 3px rgba(255,255,255,0.4),inset -2px -2px 4px rgba(0,0,0,0.2),1px 1px 0 #641E16,2px 2px 0 #641E16,4px 5px 10px rgba(0,0,0,0.3); color:#FFF; border-top:1px solid rgba(255,255,255,0.3); border-left:1px solid rgba(255,255,255,0.2)}
.a-title{color:#2D3748;margin:0 0 22px;font-size:24px;font-weight:900;font-family:'Outfit',sans-serif;text-shadow:1px 1px 0 #FFF,2px 3px 0 rgba(0,0,0,0.1),3px 5px 8px rgba(0,0,0,0.2);letter-spacing:0.5px}
.a-input{width:100%;height:50px;border-radius:14px;border:none;padding:0 16px;box-sizing:border-box;font-size:15px;font-weight:800;color:#4A5568;text-shadow:1px 1px 0 #FFF;box-shadow:inset 2px 3px 6px rgba(0,0,0,0.15),inset -1px -1px 3px #FFF;border-top:1px solid #FFF;border-left:1px solid #FFF;outline:none;margin-bottom:16px;font-family:'Plus Jakarta Sans',sans-serif}
.a-input:focus{box-shadow:inset 3px 4px 8px rgba(0,0,0,0.2),inset -1px -1px 3px #FFF}
.a-btn{width:100%;height:48px;border-radius:14px;font-weight:800;font-size:15px;font-family:'Plus Jakarta Sans',sans-serif;margin-bottom:12px;border-top:1px solid rgba(255,255,255,0.3);border-left:1px solid rgba(255,255,255,0.2)}
.a-btn-pri{background:linear-gradient(135deg,#4A89DF,#1A4B96);color:#FFF;box-shadow:inset 2px 2px 3px rgba(255,255,255,0.5),inset -2px -2px 4px rgba(0,0,0,0.2),1px 1px 0 #133366,2px 2px 0 #133366,4px 5px 10px rgba(0,0,0,0.3);text-shadow:1px 2px 2px rgba(0,0,0,0.5)}
.a-btn-sec{background:linear-gradient(135deg,#FFF,#D4D1C7);color:#444E51;box-shadow:inset 2px 3px 4px #FFF,inset -1px -1px 3px rgba(0,0,0,0.05),1px 1px 0 #BCB8A7,2px 2px 0 #BCB8A7,3px 3px 0 #BCB8A7,4px 5px 10px rgba(0,0,0,0.15);text-shadow:1px 1px 1px #FFF}
.a-btn:active{transform:scale(0.96)} .a-btn-sec:active{transform:translateY(3px) scale(0.98);box-shadow:inset 2px 3px 6px rgba(0,0,0,0.12),inset -2px -2px 4px rgba(255,255,255,0.8),0 0 0 #BCB8A7,1px 2px 4px rgba(0,0,0,0.1)}
.a-btn-pri:active,.a-c-dan:active{box-shadow:inset 2px 3px 6px rgba(0,0,0,0.3),inset -1px -1px 2px rgba(255,255,255,0.2),1px 1px 0 currentColor}
.a-link{font-size:13px;font-weight:800;color:#6C7A80;cursor:pointer;margin-top:6px;text-shadow:1px 1px 0 #FFF} .a-link span{color:#1A4B96;text-decoration:underline} .a-link:active{transform:scale(0.95)}
.a-sync{border-radius:16px;padding:14px;margin-bottom:24px;box-shadow:inset 2px 2px 3px #FFF,inset -1px -1px 2px rgba(0,0,0,0.05),1px 1px 0 #C9C9C9,2px 2px 0 #C9C9C9,3px 4px 8px rgba(0,0,0,0.15);border-top:1px solid #FFF;border-left:1px solid #FFF}
</style>`;

const AuthHTML = `
<div x-show="isAuthModalOpen" class="a-overlay" style="display:none;" x-transition.opacity x-cloak @click.self="isAuthModalOpen=false">
  <div class="a-card a-bg-dark" @click.stop>
    <button type="button" class="a-close" @click="isAuthModalOpen=false" x-show="!isSyncOffConfirmOpen">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#6C7A80" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="filter:drop-shadow(1px 1px 0px #FFF)"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
    </button>

    <div x-show="!isSyncOffConfirmOpen">
      <div class="a-circle" :class="isSyncEnabled?'a-c-log':'a-c-def'">
        <svg x-show="!isSyncEnabled" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#6C7A80" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"></path></svg>
        <svg x-show="isSyncEnabled" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#FFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"></path></svg>
      </div>
      <h3 class="a-title" x-text="isSyncEnabled?'Google Sheet Sync':'Connect Google Sheet'"></h3>
      <p class="a-note">Your data is saved in a Google Sheet via Apps Script. Use the same name on all your devices so they share one record.</p>
      <input x-show="!isSyncEnabled" class="a-input a-bg" x-model="syncName" placeholder="Your name / sync ID — same on all devices (optional)">

      <div class="a-sync a-bg">
        <div style="display:flex;align-items:center;justify-content:center;gap:8px;margin-bottom:6px;">
          <span :style="isOnline?'background:#159C4C;box-shadow:0 0 5px #159C4C;':'background:#e74c3c;box-shadow:0 0 5px #e74c3c;'" style="width:8px;height:8px;border-radius:50%;display:inline-block;"></span>
          <span style="font-size:13px;font-weight:900;color:#4A5568;text-shadow:1px 1px 0 #FFF;" x-text="isSyncing?'Syncing...':(!isOnline?'Offline Mode':(isSyncEnabled?'Sheet Sync Active':'Sheet Sync Off'))"></span>
        </div>
        <p style="font-size:11px;font-weight:700;color:#8A9499;margin:0 0 4px 0;text-shadow:1px 1px 0 #FFF;" x-show="syncKeyDisplay" x-text="'ID: ' + syncKeyDisplay"></p>
        <p style="font-size:11px;font-weight:700;color:#8A9499;margin:0;text-shadow:1px 1px 0 #FFF;">Last Synced: <span x-text="lastSyncTime"></span></p>
        <p class="a-err" x-show="syncError" x-text="syncError"></p>
      </div>

      <button type="button" class="a-btn a-btn-pri" x-show="!isSyncEnabled" @click.prevent="enableSheetSync()" x-text="isSyncing?'Connecting...':'Enable Sheet Sync'"></button>
      <button type="button" class="a-btn a-btn-sec" x-show="isSyncEnabled" @click.prevent="syncSheetNow()" x-text="isSyncing?'Syncing...':'Sync Now'"></button>
      <button type="button" class="a-btn a-c-dan" style="margin-bottom:0;" x-show="isSyncEnabled" @click="isSyncOffConfirmOpen=true;">Turn Off Sync</button>
    </div>

    <div x-show="isSyncOffConfirmOpen">
      <div class="a-circle a-c-dan"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#FFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.83 2.11h16.7A2 2 0 0 0 22.18 18L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg></div>
      <h3 class="a-title" style="margin-bottom:8px;font-size:20px;">Turn Off Sync?</h3>
      <p style="color:#6C7A80;font-size:13px;font-weight:700;margin:0 0 24px;line-height:1.4;">This stops syncing on this device only. Data on this device and in the Sheet stay untouched.</p>
      <div style="display:flex;gap:10px;">
        <button type="button" class="a-btn a-btn-sec" style="margin-bottom:0;" @click="isSyncOffConfirmOpen=false;">Cancel</button>
        <button type="button" class="a-btn a-c-dan" style="margin-bottom:0;" @click="disableSheetSync()">Yes, Turn Off</button>
      </div>
    </div>
  </div>
</div>`;
if (typeof document !== 'undefined') {
    document.addEventListener("DOMContentLoaded", () => document.body.insertAdjacentHTML('beforeend', AuthCSS + AuthHTML));
}
window.sheetSyncUtils = { mergeSyncPayloads, slugifySyncName };

window.getAuthLogic = () => ({
    isAuthModalOpen: false,
    isSyncOffConfirmOpen: false,
    isSyncEnabled: false,
    isSyncing: false,
    syncName: sheetStorageGet(SHEET_NAME_KEY) || '',
    syncKeyDisplay: '',
    lastSyncTime: sheetSyncMeta.lastSyncAt ? new Date(sheetSyncMeta.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Never',
    syncError: '',
    isOnline: (typeof navigator !== 'undefined' && navigator.onLine !== undefined) ? navigator.onLine : true,

    initAuth() {
        sheetComponent = this;
        baselineSheetSnapshots();
        sheetDeviceKey = sheetStorageGet(SHEET_DEVICE_KEY) || '';
        this.syncKeyDisplay = sheetDeviceKey;
        window.addEventListener('online', () => { this.isOnline = true; if (sheetSyncEnabledFlag) this.syncSheetNow(); });
        window.addEventListener('offline', () => { this.isOnline = false; });
        sheetSyncEnabledFlag = sheetStorageGet(SHEET_ENABLED_KEY) === '1' && !!SHEET_WEBAPP_URL && !!sheetDeviceKey;
        if (sheetSyncEnabledFlag) {
            this.isSyncEnabled = true;
            this.syncSheetNow();
        }
    },
    openAuthModal() {
        this.isAuthModalOpen = true;
        this.isSyncOffConfirmOpen = false;
        this.syncError = '';
    },
    enableSheetSync() {
        this.syncError = '';
        if (!SHEET_WEBAPP_URL) {
            this.syncError = 'Google Sheet is not configured yet. Deploy the Apps Script and paste its URL in auth.js (see README).';
            return;
        }
        const name = (this.syncName || '').trim();
        sheetStorageSet(SHEET_NAME_KEY, name);
        sheetDeviceKey = resolveSheetDeviceKey(name);
        if (slugifySyncName(name)) sheetStorageSet(SHEET_DEVICE_KEY, sheetDeviceKey);
        this.syncKeyDisplay = sheetDeviceKey;
        sheetSyncEnabledFlag = true;
        sheetStorageSet(SHEET_ENABLED_KEY, '1');
        this.isSyncEnabled = true;
        this.syncSheetNow();
    },
    syncSheetNow() { return runSheetSync(); },
    sheetTouchDays(dayKey) { updateSheetDayTimestamps(dayKey); },
    sheetTouchTasbih() { updateSheetTasbihTimestamp(); },
    disableSheetSync() {
        sheetSyncEnabledFlag = false;
        sheetStorageRemove(SHEET_ENABLED_KEY);
        this.isSyncEnabled = false;
        this.isSyncOffConfirmOpen = false;
        this.isAuthModalOpen = false;
    }
});
