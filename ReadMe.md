# FFWrapped Legacy Score

A lightweight, local-only Chrome extension (Manifest V3) that adds a customizable **0-100 Legacy Score** card to the bottom of [FFWrapped](https://ffwrapped.com) League History (Record Book) pages.

> **Disclaimer:** Unofficial community extension. Not affiliated with or endorsed by FFWrapped.

---

## Features

- **0-100 Legacy Score Index:** Combines seven weighted pillars—Championships & Podiums, Overall Win %, Scoring Power (PPG z-score), Final Placements, Playoff Performance, Extras, and Tenure.
- **Playoff-Only Isolation:** Cross-references Career Standings, Final Placements, and All-Time H2H to isolate playoff-only W-L and exclude consolation games (zero consolation credit). Includes an **Auto / 4 / 6 / 8** playoff field selector.
- **Extras Sub-Weights:** Splits the low-impact Extras pillar into **40% Records** (including Weekly High/Low appearances), **35% Manager Efficiency**, and **25% Luck (WAE)**.
- **Customizable Weights & Presets:** Drag sliders or switch between **Balanced**, **Ring Chaser**, **Pure Averages**, and **Points King**. Preferences are saved automatically.
- **Expandable Manager Breakdowns:** Click any manager row to inspect pillar scores, playoff isolation notes, extras details, and championship years.
- **League- & Season-Scoped:** Scopes display and cutoff overrides strictly to the active platform, league, and season filter, displaying the detected league name (no numeric ID).
- **One-Click Share & Auto-Theme:** Copy formatted rankings to your clipboard and automatically match FFWrapped's light or dark theme.

---

## Installation (Chrome, Edge, Brave, Arc)

Because this extension is distributed directly from GitHub, install it as an unpacked extension:

1. **Download the files:**
   - **Option 1 (Easiest):** Open the **Releases** tab on the right side of this page, download the latest `.zip` file, and unzip it.
   - **Option 2:** Click the green **Code** button above, select **Download ZIP**, and unzip it.
   - **Option 3 (Git):** Run:

        git clone https://github.com/<your-username>/ffwrapped-legacy-score.git

   Put the unzipped folder somewhere permanent (such as `Documents/ffwrapped-legacy-score`). Do not move or delete it after loading, or the browser will disable the extension.

2. **Open your browser's extensions page:**
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`

3. **Enable Developer mode** using the toggle in the top-right corner (left sidebar on Edge).

4. **Click Load unpacked** and select the folder that directly contains `manifest.json` and `content.js`.

5. **Open FFWrapped:** Navigate to (or refresh) your League History / Record Book page on `ffwrapped.com` and scroll to the very bottom to view your **Legacy Score** card.

---

## Updating to a New Version

Unpacked extensions do not update automatically. When a new version is released:

1. Download the new `.zip` and replace `manifest.json` and `content.js` inside your existing folder (or run `git pull` if you used Git).
2. Return to `chrome://extensions` and click the **Reload** icon on the **FFWrapped Legacy Score** card.
3. Refresh your FFWrapped tab.

---

## Privacy & Permissions

- **100% local execution:** Runs only on `https://ffwrapped.com/*` and `https://www.ffwrapped.com/*` pages.
- **Zero external network requests:** Never sends your league data anywhere.
- **Zero cookies read:** Requests no special browser permissions beyond running its content script on FFWrapped.
- **Minimal local storage:** Saves only your custom pillar weights and playoff field overrides in `localStorage` on `ffwrapped.com`.

---

## Troubleshooting

- **Legacy Score card doesn't appear:** Make sure you are on the **League History -> Record Book** view (where Career Standings is visible), then refresh the page.
- **"Manifest file is missing or unreadable":** When clicking **Load unpacked**, make sure you picked the inner folder that directly contains `manifest.json`, not an outer wrapper folder.