# My Salah Tracker 2.0 🕌✨
### Web & Progressive Web Application (PWA) with 3D Neumorphic Prayer Dashboard

> 🌐 **Live Web Application**: [https://ahmadhibban.github.io/My-Salah-Tracker-2.0/](https://ahmadhibban.github.io/My-Salah-Tracker-2.0/) — *Open and use directly in any browser without installation.*
> 📱 **Download Android APK**: [Latest Release v1.0.0](https://github.com/ahmadhibban/My-Salah-Tracker-2.0/releases/download/v1.0.0/My-Salah-Tracker-2.0.adk)

---

## 🌟 Key Features

- **Interactive 3D Neumorphic Dashboard**: Tactile prayer tracking cards with smooth neumorphic elevation and responsive state animations.
- **Dynamic Daily Prayer Logging**: Track Fajr, Dhuhr, Asr, Maghrib, Isha and Witr — plus Sunnah, extras, Jamaat/Alone, stats and Tasbih — with daily consistency tracking.
- **Local-first, offline capable**: Everything works offline from browser storage; the PWA Service Worker caches the app shell.
- **Google Sheet sync (no server, no OAuth setup)**: Optionally enable sync and your data auto-saves to a Google Sheet through a tiny Apps Script the developer deploys once in their own Sheet. No Google Cloud Console, no OAuth Client ID, no SHA-1, no password database.
- **Lightweight & privacy first**: No trackers, no analytics. The developer only sees what lands in their own Sheet.

---

## 📊 Google Sheet sync — how it works

- The developer deploys `google-sheet-apps-script.js` once inside their Google Sheet (steps below) and pastes the Web app URL into `SHEET_WEBAPP_URL` in `auth.js`.
- In the app, each user taps the profile icon and **Enable Sheet Sync**. They may type a name / sync ID — using the **same name on all their devices** makes those devices share one record. Without a name, the app creates a random device ID automatically.
- On every change (debounced) the app pulls the Sheet rows for that ID, merges per-day by `updatedAt` timestamp (newer edit of a day wins; offline edits are never silently overwritten), and writes back only the days that changed.
- The Script auto-creates two sheets on first sync:
  - `PrayerData` — one row per person per day: `DeviceKey | Date | Fajr | Dhuhr | Asr | Maghrib | Isha | Witr | DayJSON | UpdatedAt`
  - `TasbihData` — one row per person: `DeviceKey | TasbihJSON | UpdatedAt`
- Turning sync off only affects that device; local data and Sheet rows stay untouched.
- Until the Script URL is configured, the app simply works local-only.
- **Privacy note:** the Web app is deployed as “Anyone” (that is what makes it setup-free), so anyone who knows the Script URL can call it. Treat the URL as a private endpoint and share the app only with trusted people. Use a unique sync name (e.g. name + a few digits) per person.

### Setup (developer, ~2 minutes)

1. Create a new Google Sheet (for example titled *My Salah Tracker Data*).
2. In the Sheet open **Extensions → Apps Script**, delete the editor content, paste the whole `google-sheet-apps-script.js` file, and Save.
3. **Deploy → New deployment → Web app**: Execute as **Me**, Who has access **Anyone**, then Deploy and authorise (Advanced → Go to project → Allow).
4. Copy the **Web app URL** (ends with `/exec`) and paste it into `SHEET_WEBAPP_URL` at the top of `auth.js`.
5. Commit/push — the live web app updates automatically; rebuild the APK with `./build_apk.sh` for the Android offline copy.

No Google Cloud Console project, OAuth consent screen, Client ID or SHA-1 fingerprint is needed for this.

**Migrating from the old Firebase version:** data already in the browser (localStorage) is preserved and will be uploaded to the Sheet on first sync. The old Firebase database is no longer used.

---

## 🛠️ Architecture & Tech Stack

| Layer | Technology |
|---|---|
| Frontend | HTML5, CSS3 (custom properties, 3D neumorphic), Vanilla JavaScript (ES6+) |
| UI reactivity | Alpine.js 3 (local `alpine.min.js`, works offline) |
| Local storage | `localStorage` (offline cache) |
| Cloud sync | Google Sheet via Apps Script web app (`doGet` upsert/read by sync ID) — no backend server to run |
| PWA | Service Worker (`sw.js`, stale-while-revalidate; bump `CACHE_NAME` on releases), Web App Manifest (`manifest.json`) |
| Android client | Java `WebView` wrapper (`com.ahmadhibban.salahtracker2`) that loads the live web app with a bundled offline fallback in `assets/` |
| Fonts | Google Fonts (Outfit, Plus Jakarta Sans, Amiri) |

Source layout:

- `index.html` — app shell, modals, Service Worker registration
- `prayer-core.js` — prayer/Tasbih/calendar/stats logic
- `ui-components.js` — UI templates & styles injected into the shell
- `auth.js` — Google Sheet sync/merge logic
- `google-sheet-apps-script.js` — paste this into your Sheet's Apps Script editor (not served by the web app)
- `sw.js`, `manifest.json` — PWA

---

## 📦 Android Build & Installation

```bash
./build_apk.sh
```

The script first copies the web files into `assets/` (so the offline fallback always matches the web version), then builds with the standalone CLI toolchain (`aapt`, `javac`, `d8`, `apksigner`). Override the SDK jar location with the `ANDROID_JAR` environment variable if needed. The signed APK is generated at `apk/My-Salah-Tracker-2.0.apk`.

Keep signing keystores local and uncommitted (`.gitignore` covers `*.keystore`); use a private release keystore for distributed builds.

> **Release note:** whenever web assets change, bump `CACHE_NAME` in `sw.js` (e.g. `v2` → `v3`) so installed PWAs pick up the new version.

---

## 👨‍💻 Developer & Attribution

* **Developer**: Ahmad Hibban
* **Location**: Dhaka, Bangladesh
* **GitHub Profile**: [@ahmadhibban](https://github.com/ahmadhibban)
