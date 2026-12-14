/**
 * My Salah Tracker — Google Sheet backend (Apps Script)
 * =======================================================
 * HOW TO INSTALL (about 2 minutes, no Google Cloud Console needed):
 * 1. Create a new Google Sheet (e.g. titled "My Salah Tracker Data").
 * 2. In the Sheet: Extensions -> Apps Script.
 * 3. Delete everything in the editor, paste this whole file, Save.
 * 4. Deploy -> New deployment -> Web app
 *      - Description: My Salah Tracker
 *      - Execute as: Me
 *      - Who has access: Anyone
 *    Click Deploy -> authorise (Advanced -> Go to project -> Allow).
 * 5. Copy the Web app URL (ends with /exec) and paste it into
 *    SHEET_WEBAPP_URL in auth.js of this project.
 *
 * The script auto-creates two sheets on first sync:
 *   PrayerData : DeviceKey | Date | Fajr | Dhuhr | Asr | Maghrib | Isha |
 *                Witr | DayJSON | UpdatedAt   (one row per user per day)
 *   TasbihData : DeviceKey | TasbihJSON | UpdatedAt (one row per user)
 *
 * NOTE: a Web app deployed as "Anyone" can be called by anyone who knows
 * the URL. Treat the URL like a private endpoint and use this for
 * personal/trusted use.
 */

var PRAYER_SHEET = 'PrayerData';
var TASBIH_SHEET = 'TasbihData';
var PRAYER_HEADERS = ['DeviceKey', 'Date', 'Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha', 'Witr', 'DayJSON', 'UpdatedAt'];
var TASBIH_HEADERS = ['DeviceKey', 'TasbihJSON', 'UpdatedAt'];

function getOrCreateSheet_(name, headers) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) sh.appendRow(headers);
  return sh;
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    if (p.action === 'data') return jsonOut_(readData_(p.key || ''));
    if (p.action === 'saveDay') return jsonOut_(saveDay_(p));
    if (p.action === 'saveTasbih') return jsonOut_(saveTasbih_(p));
    return jsonOut_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

function readData_(key) {
  var prayers = [];
  var psh = getOrCreateSheet_(PRAYER_SHEET, PRAYER_HEADERS);
  var pvals = psh.getDataRange().getValues();
  for (var i = 1; i < pvals.length; i++) {
    if (String(pvals[i][0]) !== String(key)) continue;
    var day = null;
    try { day = JSON.parse(String(pvals[i][8])); } catch (err) { day = null; }
    if (day) prayers.push({ date: String(pvals[i][1]), day: day, updatedAt: Number(pvals[i][9]) || 0 });
  }
  var tasbih = { state: [], updatedAt: 0 };
  var tsh = getOrCreateSheet_(TASBIH_SHEET, TASBIH_HEADERS);
  var tvals = tsh.getDataRange().getValues();
  for (var j = 1; j < tvals.length; j++) {
    if (String(tvals[j][0]) !== String(key)) continue;
    try { tasbih.state = JSON.parse(String(tvals[j][1])); } catch (err) { tasbih.state = []; }
    tasbih.updatedAt = Number(tvals[j][2]) || 0;
    break;
  }
  return { ok: true, prayers: prayers, tasbih: tasbih };
}

function findRow_(sheet, keyColValue, dateColValue) {
  var vals = sheet.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) {
    if (String(vals[i][0]) === String(keyColValue) && String(vals[i][1]) === String(dateColValue)) return i + 1;
  }
  return -1;
}

function saveDay_(p) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getOrCreateSheet_(PRAYER_SHEET, PRAYER_HEADERS);
    var day = JSON.parse(p.day || '{}');
    var core = day.core || {};
    var row = [
      p.key || '', p.date || '',
      !!core.fajr, !!core.dhuhr, !!core.asr, !!core.maghrib, !!core.isha, !!core.witr,
      JSON.stringify(day), Number(p.updatedAt) || Date.now()
    ];
    var rowNum = findRow_(sheet, row[0], row[1]);
    if (rowNum > 0) sheet.getRange(rowNum, 1, 1, row.length).setValues([row]);
    else sheet.appendRow(row);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function saveTasbih_(p) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getOrCreateSheet_(TASBIH_SHEET, TASBIH_HEADERS);
    var row = [p.key || '', String(p.state || '[]'), Number(p.updatedAt) || Date.now()];
    var vals = sheet.getDataRange().getValues();
    var rowNum = -1;
    for (var i = 1; i < vals.length; i++) {
      if (String(vals[i][0]) === String(row[0])) { rowNum = i + 1; break; }
    }
    if (rowNum > 0) sheet.getRange(rowNum, 1, 1, row.length).setValues([row]);
    else sheet.appendRow(row);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}
