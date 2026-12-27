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

## Quick Install (Downloading `manifest.json` and `content.js` Separately)

If you are downloading or receiving `manifest.json` and `content.js` as two separate files, follow these steps:

### 1. Create a folder for the extension
Make a new folder somewhere permanent on your computer—for example:

    Documents/ffwrapped-legacy-score

Keep it there permanently. Do **not** move or delete this folder after installing, or your browser will turn the extension off.

### 2. Download both files into that same folder
- **If someone sent you the two files directly (Discord, email, Google Drive, etc.):** Download or move both `manifest.json` and `content.js` into your `ffwrapped-legacy-score` folder.
- **If downloading individually from GitHub:**
  1. Open `manifest.json` in the repository.
  2. Click the **Download raw file** button (downward arrow icon in the top-right corner of the code box) and save it into your `ffwrapped-legacy-score` folder. *(Alternatively, click **Raw**, then press `Ctrl+S` on Windows or `Cmd+S` on Mac.)*
  3. Go back, open `content.js`, and download it the same way into the **exact same folder**.
  4. **Important:** Do *not* right-click filenames in the GitHub file list and click "Save link as..."—that saves a webpage instead of the code file.

### 3. Double-check the folder contents and filenames
Open your `ffwrapped-legacy-score` folder and verify:
- Both files are sitting **directly inside** the same folder (not separated into subfolders).
- Their names are **exactly** `manifest.json` and `content.js`:
  - Remove any browser numbers like `manifest (1).json` or `content (1).js`.
  - Make sure Windows/Notepad didn't add `.txt` to the end (like `manifest.json.txt` or `content.js.txt`). If you're on Windows, open File Explorer, click **View → Show → File name extensions** to check.

### 4. Load the folder into your browser
1. Open your browser's extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
   - Arc: `arc://extensions`
2. Turn on **Developer mode** using the toggle in the top-right corner (or left sidebar on Edge).
3. Click **Load unpacked**.
4. Select your **`ffwrapped-legacy-score` folder** and click **Select Folder** (or **Open**).
   - *Note:* When picking the folder, you usually won't see `manifest.json` or `content.js` listed inside the popup—that is normal. Just select the folder that holds both of them.
5. You should now see **FFWrapped Legacy Score** appear in your extensions list with its toggle switched **on**.

### 5. Use it on FFWrapped
1. Go to [ffwrapped.com](https://ffwrapped.com) (or refresh the tab if you already have it open).
2. Open your league and go to **League History → Record Book** (the view showing **Career Standings**).
3. Scroll to the very bottom of the page to find the **Legacy Score** card.
4. From there, you can:
   - **Click any manager row** to expand their pillar scores, playoff isolation notes, extras breakdown, and championship years.
   - **Click `⚙ Weights`** to drag sliders or pick a preset (**Balanced**, **Ring Chaser**, **Pure Averages**, or **Points King**). Your changes save automatically.
   - **Change the `PO Field` dropdown** (`Auto`, `4`, `6`, or `8` teams) if the extension needs a different playoff cutoff for your league.
   - **Click `Copy Rankings`** to copy formatted rankings straight to your clipboard to paste into your league chat.

---

## Alternative Installation Options (ZIP or Git)

If you prefer grabbing everything at once instead of separate files:

1. **Option 1 (Releases ZIP):** Open the **Releases** tab on GitHub, download the latest `.zip`, and unzip it into a permanent folder.
2. **Option 2 (Code ZIP):** Click the green **Code** button on GitHub, select **Download ZIP**, and unzip it.
3. **Option 3 (Git):** Run:

        git clone https://github.com/<your-username>/ffwrapped-legacy-score.git

Then follow **Step 4** and **Step 5** above, making sure you pick the inner folder that directly contains both `manifest.json` and `content.js`.

---

## Updating to a New Version

Unpacked extensions do not update automatically. When a new version is released:

1. Download the updated `manifest.json` and `content.js` (or new `.zip`) and replace the old files inside your existing `ffwrapped-legacy-score` folder (or run `git pull` if you used Git).
2. Return to `chrome://extensions` (or your browser's extensions page) and click the **Reload** icon (circular arrow) on the **FFWrapped Legacy Score** card.
3. Refresh your FFWrapped tab.

---

## Privacy & Permissions

- **100% local execution:** Runs only on `https://ffwrapped.com/*` and `https://www.ffwrapped.com/*` pages.
- **Zero external network requests:** Never sends your league data anywhere.
- **Zero cookies read:** Requests no special browser permissions beyond running its content script on FFWrapped.
- **Minimal local storage:** Saves only your custom pillar weights and playoff field overrides in `localStorage` on `ffwrapped.com`.

---

## Troubleshooting

- **"Manifest file is missing or unreadable":**
  - Make sure you selected the folder that directly contains `manifest.json`, not an outer wrapper folder.
  - Check that `manifest.json` wasn't renamed to `manifest (1).json` or `manifest.json.txt`.
  - If you downloaded it from GitHub, open it in a text editor and verify it starts with `{` (not `<!DOCTYPE html>`). If it has HTML, re-download using **Download raw file**.
- **"Could not load javascript 'content.js' for script":**
  - Confirm `content.js` is inside the **exact same folder** as `manifest.json`.
  - Check that it wasn't renamed to `content (1).js` or `content.js.txt`.
- **Legacy Score card doesn't appear on FFWrapped:**
  - Make sure you are on **League History → Record Book** (where **Career Standings** is visible), then refresh the page.
  - Check your extensions page to confirm **FFWrapped Legacy Score** is toggled **on**.