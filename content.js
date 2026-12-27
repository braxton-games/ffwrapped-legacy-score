/**
 * FFWrapped Legacy Score — Chrome Extension Content Script (MV3)
 *
 * Runs locally on ffwrapped.com League History (Record Book) pages.
 * - Scopes all settings & displayed data strictly to (platform, leagueId, seasonFilter).
 * - Displays the detected league name in the header and copied rankings (no numeric ID).
 * - Cross-references Career Standings, Final Placements, All-Time H2H, and Weekly Scoring Records.
 * - Isolates playoff-only W-L for playoff-eligible seasons and gives ZERO credit for consolation games.
 * - Extras sub-weights: 40% Records / 35% Manager Efficiency / 25% Luck (WAE).
 * - Appends a dedicated, theme-matching Legacy Score (0–100) card at the very bottom of the page.
 * - Zero external network requests, zero cookies read, zero alert()/confirm() calls.
 */
(() => {
  'use strict';

  const ROOT_ID = 'ffwls-root';
  const STYLE_ID = 'ffwls-styles';
  const WEIGHTS_STORAGE_KEY = 'ffwls_weights_v1';
  const CUTOFF_PREFIX = 'ffwls_cutoff_v1::';

  // Default pillar weights (sum = 100):
  // Per-game/per-season averages dominate, with mild tenure & low-impact efficiency/luck/records.
  const DEFAULT_WEIGHTS = {
    titles: 25,     // Championships & podium finishes per completed season (+ modest count edge)
    record: 18,     // Playoff-filtered overall Win % (mild Bayesian smoothing)
    scoring: 18,    // PPG z-score vs league mean
    placements: 15, // Average final placement percentile (falls back to live reg rank)
    playoffs: 12,   // Playoff appearance rate + playoff-only W-L (zero consolation credit)
    extras: 7,      // Low-impact: Records (40%), Manager Efficiency (35%), Luck/WAE (25%)
    tenure: 5       // Mild longevity / volume factor
  };

  const PRESETS = {
    balanced: { ...DEFAULT_WEIGHTS },
    rings: { titles: 38, record: 12, scoring: 12, placements: 14, playoffs: 14, extras: 5, tenure: 5 },
    averages: { titles: 16, record: 24, scoring: 24, placements: 18, playoffs: 10, extras: 8, tenure: 0 },
    points: { titles: 12, record: 16, scoring: 36, placements: 14, playoffs: 10, extras: 7, tenure: 5 }
  };

  const PILLAR_META = [
    { key: 'titles', label: 'Championships & Podiums', short: 'Titles', color: '#f59e0b' },
    { key: 'record', label: 'Overall Win % (No Cons.)', short: 'Win %', color: '#10b981' },
    { key: 'scoring', label: 'Scoring Power (PPG)', short: 'PPG', color: '#38bdf8' },
    { key: 'placements', label: 'Final Placements', short: 'Finish', color: '#818cf8' },
    { key: 'playoffs', label: 'Playoff Performance', short: 'Playoffs', color: '#f472b6' },
    { key: 'extras', label: 'Records, Eff & Luck', short: 'Extras', color: '#fb7185' },
    { key: 'tenure', label: 'Tenure & Volume', short: 'Tenure', color: '#94a3b8' }
  ];

  const GENERIC_TITLES_RE = /^(league history|highlights|record book|trophy room|league story|all seasons|seasons\s*&\s*streaks|single[- ]game records?|career standings|final placements?|head[- ]to[- ]head( results)?|all[- ]time h2h.*|weekly scoring records?|all[- ]time weekly.*|matchup margins|closest matchups?|biggest blowouts?|legacy score|ffwrapped|fantasy football.*|dashboard|overview|standings|records|playoffs?|settings|menu|home|sign in|log in|account)$/i;

  const WEEKLY_HIGH_RE = /all[\s-]*time\s+weekly\s+high|weekly\s+high(?:\s+score)?s?|highest\s+weekly(?:\s+score)?s?|top\s*\d*\s*(?:weekly\s*)?highs?|single[\s-]*week\s+highs?|weekly\s+best|best\s+weeks?|high\s+scores?/i;
  const WEEKLY_LOW_RE = /all[\s-]*time\s+weekly\s+low|weekly\s+low(?:\s+score)?s?|lowest\s+weekly(?:\s+score)?s?|top\s*\d*\s*(?:weekly\s*)?lows?|bottom\s*\d*\s*(?:weekly\s*)?(?:lows?|weeks?|scores?)?|single[\s-]*week\s+lows?|weekly\s+worst|worst\s+weeks?|low\s+scores?/i;
  const WEEKLY_SECTION_RE = /weekly\s+scoring\s+records?|all[\s-]*time\s+weekly|scoring\s+records?|high(?:est)?\s*(?:&|and|\/)\s*low(?:est)?/i;

  const STATE = {
    weights: loadWeights(),
    showSettings: false,
    expandedTeamKey: null,
    lastDataSig: null,
    lastModel: null,
    lastUrl: location.href,
    debounceTimer: null,
    toastTimer: null
  };

  /* -----------------------------------------------------------------------
   * Utility Helpers
   * ----------------------------------------------------------------------- */
  function esc(val) {
    if (val === null || val === undefined) return '';
    return String(val).replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function normSpaces(str) {
    return String(str || '')
      .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normName(str) {
    return normSpaces(str)
      .replace(/[’‘]/g, "'")
      .replace(/^\s*#?\d{1,2}\s*[.)]\s+/, '')
      .toLowerCase();
  }

  function isElementVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.offsetParent !== null) return true;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    return el.getClientRects().length > 0;
  }

  /**
   * Extracts text while inserting spaces between sibling elements so flex/grid
   * rows (e.g. <span>1</span><span>Team</span><span>188.52</span>) don't jam together,
   * while re-joining split decimals ("119" + ".89" -> "119.89"), percentages, and signs.
   */
  function getSpacedText(node, skipHidden = true) {
    if (!node) return '';
    const parts = [];
    const walk = (cur) => {
      if (cur.nodeType === 3) {
        const t = cur.nodeValue;
        if (t && t.trim()) parts.push(t);
        return;
      }
      if (cur.nodeType !== 1) return;
      const tag = cur.tagName;
      if (tag === 'SVG' || tag === 'IMG' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
      if (skipHidden && cur.getAttribute('aria-hidden') === 'true') return;
      for (const child of cur.childNodes) {
        walk(child);
      }
      if (parts.length && /^(DIV|P|SPAN|LI|TD|TH|STRONG|EM|B|I|SMALL|A|H[1-6]|SECTION|ARTICLE|TIME|LABEL)$/i.test(tag)) {
        parts.push(' ');
      }
    };
    walk(node);
    let out = normSpaces(parts.join(''));
    // Rejoin split decimals, percentages, commas, and unary signs
    out = out
      .replace(/(\d)\s+\.\s*(\d)/g, '$1.$2')
      .replace(/(\d)\s+\./g, '$1.')
      .replace(/(\d)\s+%/g, '$1%')
      .replace(/(\d)\s*,\s*(\d{3}\b)/g, '$1,$2')
      .replace(/([\u2212\u2013\u2014\-+])\s+(\d)/g, '$1$2')
      .replace(/(\d)\s*([-\u2013\u2014\u2212])\s*(\d)/g, '$1 - $3');
    return normSpaces(out);
  }

  function cleanTeamLabel(cell) {
    if (!cell) return '';
    const clone = cell.cloneNode(true);
    clone.querySelectorAll('svg, img, script, style, [aria-hidden="true"], .sr-only').forEach(el => el.remove());
    let text = getSpacedText(clone, false);
    // Strip leading standings rank like "1. " or "#11. " (keeps trailing numbers like "808")
    text = text.replace(/^\s*#?\d{1,2}\s*[.)]\s+/, '').trim();
    return text;
  }

  function parseRecord(text) {
    const m = normSpaces(text).match(/(?<!\d)(\d+)\s*[-\u2013\u2014\u2212]\s*(\d+)(?:\s*[-\u2013\u2014\u2212]\s*(\d+))?(?!\d)/);
    if (!m) return null;
    return { w: parseInt(m[1], 10), l: parseInt(m[2], 10), t: m[3] ? parseInt(m[3], 10) : 0 };
  }

  function parseFloatSafe(text, fallback = null) {
    if (text === null || text === undefined) return fallback;
    let cleaned = normSpaces(text)
      .replace(/[\u2212\u2013\u2014]/g, '-')
      .replace(/[%,+$]/g, '')
      .replace(/,/g, '')
      .replace(/-\s+(\d)/g, '-$1');
    const m = cleaned.match(/-?\d+(?:\.\d+)?/);
    if (!m) return fallback;
    const n = parseFloat(m[0]);
    return Number.isFinite(n) ? n : fallback;
  }

  function parseEfficiencyValue(rawText, headerText = '') {
    const txt = normSpaces(rawText);
    if (!txt || /^[-—–]+$/.test(txt)) return null;
    // Handle ratio syntax like "1,234.5 / 1,550.2"
    const ratio = txt.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
    if (ratio) {
      const den = parseFloat(ratio[2]);
      if (den > 0) return (parseFloat(ratio[1]) / den) * 100;
    }
    const n = parseFloatSafe(txt, null);
    if (n === null) return null;
    // If displayed as a decimal fraction (e.g. 0.773 without '%'), convert to percentage
    if (!txt.includes('%') && !/%/.test(headerText) && n > 0 && n <= 1) {
      return n * 100;
    }
    return n >= 0 && n <= 150 ? n : null;
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function mean(arr) {
    return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  }

  function stdDev(arr) {
    if (arr.length < 2) return 1;
    const m = mean(arr);
    const variance = arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1);
    return Math.max(Math.sqrt(variance), 0.001);
  }

  function fmtNum(val, dec = 1) {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    return Number(val).toFixed(dec);
  }

  function fmtRec(w, l, t = 0) {
    return t > 0 ? `${w}-${l}-${t}` : `${w}-${l}`;
  }

  function loadWeights() {
    try {
      const raw = localStorage.getItem(WEIGHTS_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_WEIGHTS };
      const parsed = JSON.parse(raw);
      const merged = { ...DEFAULT_WEIGHTS };
      Object.keys(merged).forEach(k => {
        const v = Number(parsed[k]);
        if (Number.isFinite(v) && v >= 0 && v <= 100) merged[k] = v;
      });
      return merged;
    } catch {
      return { ...DEFAULT_WEIGHTS };
    }
  }

  function saveWeights() {
    try {
      localStorage.setItem(WEIGHTS_STORAGE_KEY, JSON.stringify(STATE.weights));
    } catch {
      // Ignore storage restrictions
    }
  }

  function loadCutoffOverride(leagueKey) {
    try {
      const raw = localStorage.getItem(CUTOFF_PREFIX + leagueKey);
      if (!raw || raw === 'auto') return 'auto';
      const n = parseInt(raw, 10);
      return Number.isInteger(n) && n >= 2 && n <= 16 ? n : 'auto';
    } catch {
      return 'auto';
    }
  }

  function saveCutoffOverride(leagueKey, val) {
    try {
      if (val === 'auto') localStorage.removeItem(CUTOFF_PREFIX + leagueKey);
      else localStorage.setItem(CUTOFF_PREFIX + leagueKey, String(val));
    } catch {
      // Ignore storage restrictions
    }
  }

  function copyToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return fallbackCopy(text);
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch { /* noop */ }
    ta.remove();
    return Promise.resolve();
  }

  /* -----------------------------------------------------------------------
   * URL Context, League Name & Theme Detection
   * ----------------------------------------------------------------------- */
  function isGoodLeagueName(candidate, leagueId) {
    const s = normSpaces(candidate);
    if (!s || s.length < 2 || s.length > 64) return false;
    if (GENERIC_TITLES_RE.test(s)) return false;
    if (/^(19|20)\d{2}(\s*season)?$/i.test(s)) return false;
    if (/^\d+$/.test(s)) return false;
    if (leagueId && leagueId !== 'unknown' && s.replace(/[#\s]/g, '') === String(leagueId)) return false;
    if (/^league\s*#?\d+$/i.test(s)) return false;
    if (/^(espn|sleeper|yahoo|cbs|nfl|mfl|fleaflicker)(\s+league)?$/i.test(s)) return false;
    if (/^\d+\s*(teams?|seasons?|managers?)$/i.test(s)) return false;
    return true;
  }

  function detectLeagueName(leagueId) {
    // 1. Explicit data attributes if present
    const attrEl = document.querySelector('[data-league-name], [data-leaguename]');
    if (attrEl) {
      const val = attrEl.getAttribute('data-league-name') || attrEl.getAttribute('data-leaguename');
      if (isGoodLeagueName(val, leagueId)) return normSpaces(val);
    }

    // 2. Main heading candidates above the Record Book section
    const headings = Array.from(document.querySelectorAll('h1, h2, header a, header span, header div, [class*="league-name"], [class*="leagueName"]'));
    for (const el of headings) {
      if (el.closest(`#${ROOT_ID}`) || !isElementVisible(el)) continue;
      if (el.children.length > 2) continue;
      const txt = getSpacedText(el);
      if (isGoodLeagueName(txt, leagueId)) return txt;
    }

    // 3. Page <title> segments (e.g. "My League | League History | ffwrapped")
    const titleParts = String(document.title || '').split(/\s*[|•—–]\s*|\s+-\s+/);
    for (const part of titleParts) {
      if (isGoodLeagueName(part, leagueId)) return normSpaces(part);
    }

    // 4. Text node immediately beside the numeric leagueId or platform badge
    if (leagueId && leagueId !== 'unknown') {
      const candidates = Array.from(document.querySelectorAll('p, span, div')).slice(0, 120);
      for (const el of candidates) {
        if (el.closest(`#${ROOT_ID}`) || el.children.length > 0) continue;
        const txt = normSpaces(el.textContent || '');
        if (txt.includes(String(leagueId))) {
          const parentText = el.parentElement ? getSpacedText(el.parentElement) : '';
          const cleaned = normSpaces(
            parentText
              .replace(String(leagueId), '')
              .replace(/\b(id|league|espn|sleeper|yahoo|season|all seasons|#|:|•|\|)\b/gi, '')
          );
          if (isGoodLeagueName(cleaned, leagueId)) return cleaned;
        }
      }
    }

    return leagueId && leagueId !== 'unknown' ? 'Fantasy League' : 'League';
  }

  function getPageContext() {
    const params = new URLSearchParams(location.search);
    const leagueId = params.get('leagueId') || params.get('league_id') || params.get('league') || 'unknown';
    let platform = (params.get('platform') || '').toLowerCase();
    if (!platform) {
      const known = ['espn', 'sleeper', 'yahoo', 'mfl', 'cbs', 'fleaflicker', 'nfl'];
      for (const p of known) {
        if (params.has(p)) { platform = p; break; }
      }
    }
    if (!platform) platform = 'league';

    const seasonParam = params.get('season') || '';
    const viewParam = (params.get('view') || '').toLowerCase();
    const historySection = (params.get('historySection') || '').toLowerCase();

    // Read the active season filter text shown on the page (e.g., "All seasons" or "2025")
    let seasonLabel = '';
    const btns = Array.from(document.querySelectorAll('button, select, [role="combobox"]'));
    for (const el of btns) {
      if (el.closest(`#${ROOT_ID}`)) continue;
      const t = el.tagName === 'SELECT'
        ? normSpaces(el.options[el.selectedIndex]?.text || '')
        : normSpaces(el.textContent || '');
      if (/^all\s+seasons$/i.test(t) || /^(19|20)\d{2}\s*(season)?$/i.test(t)) {
        seasonLabel = t;
        break;
      }
    }

    const leagueName = detectLeagueName(leagueId);
    const leagueKey = `${platform}::${leagueId}`;
    const scopeKey = `${leagueKey}::${seasonLabel || seasonParam || 'all'}`;
    return { platform, leagueId, leagueName, seasonParam, seasonLabel: seasonLabel || 'All seasons', viewParam, historySection, leagueKey, scopeKey };
  }

  function detectTheme(refEl) {
    let el = refEl || document.body;
    while (el && el !== document.documentElement) {
      const bg = window.getComputedStyle(el).backgroundColor;
      const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (m) {
        const a = m[4] === undefined ? 1 : parseFloat(m[4]);
        if (a > 0.45) {
          const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
          return lum > 155 ? 'light' : 'dark';
        }
      }
      el = el.parentElement;
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  /* -----------------------------------------------------------------------
   * Scoped Styles (Auto-matches Dark or Light FFWrapped Theme)
   * ----------------------------------------------------------------------- */
  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${ROOT_ID} {
        --ls-bg: #111827;
        --ls-surface: #182235;
        --ls-surface-hover: #1f2d46;
        --ls-border: #2c3c5a;
        --ls-text: #f8fafc;
        --ls-sub: #cbd5e1;
        --ls-muted: #94a3b8;
        --ls-track: #253249;
        --ls-amber-bg: rgba(245, 158, 11, 0.18);
        --ls-amber-fg: #fcd34d;
        --ls-amber-bd: rgba(251, 191, 36, 0.4);
        --ls-green-bg: rgba(16, 185, 129, 0.18);
        --ls-green-fg: #6ee7b7;
        --ls-blue-bg: rgba(56, 189, 248, 0.18);
        --ls-blue-fg: #7dd3fc;
        --ls-pink-bg: rgba(244, 114, 182, 0.18);
        --ls-pink-fg: #f9a8d4;
        --ls-slate-bg: rgba(148, 163, 184, 0.16);
        --ls-slate-fg: #cbd5e1;
        --ls-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
        font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
        color: var(--ls-text);
        width: 100%;
        margin: 28px 0 24px;
        box-sizing: border-box;
      }

      #${ROOT_ID}[data-ffwls-theme="light"] {
        --ls-bg: #ffffff;
        --ls-surface: #f8fafc;
        --ls-surface-hover: #f1f5f9;
        --ls-border: #e2e8f0;
        --ls-text: #0f172a;
        --ls-sub: #334155;
        --ls-muted: #64748b;
        --ls-track: #e2e8f0;
        --ls-amber-bg: rgba(245, 158, 11, 0.14);
        --ls-amber-fg: #b45309;
        --ls-amber-bd: rgba(245, 158, 11, 0.35);
        --ls-green-bg: rgba(16, 185, 129, 0.14);
        --ls-green-fg: #047857;
        --ls-blue-bg: rgba(14, 165, 233, 0.14);
        --ls-blue-fg: #0369a1;
        --ls-pink-bg: rgba(219, 39, 119, 0.12);
        --ls-pink-fg: #be185d;
        --ls-slate-bg: rgba(100, 116, 139, 0.14);
        --ls-slate-fg: #475569;
        --ls-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
      }

      #${ROOT_ID} *, #${ROOT_ID} *::before, #${ROOT_ID} *::after {
        box-sizing: border-box;
      }

      .ffwls-card {
        background: var(--ls-bg);
        border: 1px solid var(--ls-border);
        border-radius: 16px;
        padding: 20px;
        box-shadow: var(--ls-shadow);
      }

      .ffwls-header {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 16px;
      }

      .ffwls-title-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }

      .ffwls-title {
        margin: 0;
        font-size: 1.25rem;
        font-weight: 800;
        letter-spacing: -0.02em;
        color: var(--ls-text);
        line-height: 1.2;
      }

      .ffwls-subtitle {
        margin: 4px 0 0;
        font-size: 0.83rem;
        color: var(--ls-muted);
        line-height: 1.4;
      }

      .ffwls-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }

      .ffwls-btn, .ffwls-select {
        appearance: none;
        background: var(--ls-surface);
        color: var(--ls-text);
        border: 1px solid var(--ls-border);
        border-radius: 8px;
        padding: 6px 11px;
        font-size: 0.78rem;
        font-weight: 600;
        font-family: inherit;
        cursor: pointer;
        line-height: 1.2;
        transition: background-color 0.14s ease, border-color 0.14s ease;
      }

      .ffwls-btn:hover, .ffwls-select:hover {
        background: var(--ls-surface-hover);
      }

      .ffwls-btn-primary {
        background: #f59e0b;
        color: #0f172a;
        border-color: #f59e0b;
        font-weight: 700;
      }

      .ffwls-btn-primary:hover {
        background: #d97706;
        border-color: #d97706;
      }

      .ffwls-select option {
        background: var(--ls-bg);
        color: var(--ls-text);
      }

      .ffwls-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 0.7rem;
        font-weight: 700;
        letter-spacing: 0.02em;
        white-space: nowrap;
        border: 1px solid transparent;
      }

      .ffwls-badge-amber { background: var(--ls-amber-bg); color: var(--ls-amber-fg); border-color: var(--ls-amber-bd); }
      .ffwls-badge-green { background: var(--ls-green-bg); color: var(--ls-green-fg); }
      .ffwls-badge-blue { background: var(--ls-blue-bg); color: var(--ls-blue-fg); }
      .ffwls-badge-pink { background: var(--ls-pink-bg); color: var(--ls-pink-fg); }
      .ffwls-badge-slate { background: var(--ls-slate-bg); color: var(--ls-slate-fg); }

      .ffwls-settings {
        background: var(--ls-surface);
        border: 1px solid var(--ls-border);
        border-radius: 12px;
        padding: 14px;
        margin-bottom: 16px;
      }

      .ffwls-presets {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 12px;
      }

      .ffwls-slider-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
        gap: 12px;
      }

      .ffwls-slider-label {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 0.76rem;
        color: var(--ls-sub);
        margin-bottom: 4px;
      }

      .ffwls-dot {
        display: inline-block;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        margin-right: 5px;
      }

      .ffwls-range {
        width: 100%;
        accent-color: #f59e0b;
        cursor: pointer;
        margin: 0;
      }

      .ffwls-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 10px 14px;
        font-size: 0.73rem;
        color: var(--ls-muted);
        margin-bottom: 12px;
      }

      .ffwls-legend-item {
        display: inline-flex;
        align-items: center;
      }

      .ffwls-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .ffwls-row {
        background: var(--ls-surface);
        border: 1px solid var(--ls-border);
        border-radius: 12px;
        padding: 12px 14px;
        cursor: pointer;
        transition: background-color 0.14s ease, border-color 0.14s ease;
      }

      .ffwls-row:hover {
        background: var(--ls-surface-hover);
      }

      .ffwls-row-top {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 8px;
      }

      .ffwls-row-left {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
        flex: 1 1 260px;
      }

      .ffwls-rank {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.82rem;
        font-weight: 800;
        min-width: 34px;
        text-align: center;
        padding: 4px 7px;
        border-radius: 8px;
        background: var(--ls-slate-bg);
        color: var(--ls-sub);
      }

      .ffwls-rank-1 { background: var(--ls-amber-bg); color: var(--ls-amber-fg); border: 1px solid var(--ls-amber-bd); }
      .ffwls-rank-2 { background: var(--ls-blue-bg); color: var(--ls-blue-fg); }
      .ffwls-rank-3 { background: var(--ls-pink-bg); color: var(--ls-pink-fg); }

      .ffwls-name-wrap {
        min-width: 0;
      }

      .ffwls-name {
        font-size: 0.96rem;
        font-weight: 700;
        color: var(--ls-text);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        line-height: 1.25;
      }

      .ffwls-meta {
        font-size: 0.76rem;
        color: var(--ls-muted);
        margin-top: 2px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px 10px;
      }

      .ffwls-score-wrap {
        text-align: right;
        flex-shrink: 0;
      }

      .ffwls-score {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 1.45rem;
        font-weight: 900;
        line-height: 1;
        color: var(--ls-amber-fg);
        font-variant-numeric: tabular-nums;
      }

      .ffwls-score-lbl {
        font-size: 0.66rem;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        font-weight: 700;
        color: var(--ls-muted);
        margin-top: 2px;
      }

      .ffwls-bar {
        width: 100%;
        height: 9px;
        border-radius: 999px;
        background: var(--ls-track);
        overflow: hidden;
        display: flex;
      }

      .ffwls-bar-seg {
        height: 100%;
        transition: width 0.2s ease;
      }

      .ffwls-detail {
        margin-top: 12px;
        padding-top: 12px;
        border-top: 1px solid var(--ls-border);
        font-size: 0.78rem;
        color: var(--ls-sub);
      }

      .ffwls-detail-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 8px;
        margin-bottom: 10px;
      }

      .ffwls-mini-box {
        background: var(--ls-bg);
        border: 1px solid var(--ls-border);
        border-radius: 8px;
        padding: 8px 10px;
      }

      .ffwls-mini-label {
        font-size: 0.69rem;
        color: var(--ls-muted);
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.03em;
      }

      .ffwls-mini-val {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.88rem;
        font-weight: 800;
        color: var(--ls-text);
        margin-top: 2px;
      }

      .ffwls-footnote {
        margin-top: 14px;
        padding-top: 10px;
        border-top: 1px solid var(--ls-border);
        font-size: 0.73rem;
        color: var(--ls-muted);
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 8px;
        line-height: 1.45;
      }

      .ffwls-toast {
        font-size: 0.76rem;
        font-weight: 700;
        color: var(--ls-green-fg);
      }

      @media (max-width: 600px) {
        .ffwls-card { padding: 14px; }
        .ffwls-score { font-size: 1.25rem; }
      }
    `;
    document.head.appendChild(style);
  }

  /* -----------------------------------------------------------------------
   * Header Extraction (2D rowspan/colspan aware) & Team Matching
   * ----------------------------------------------------------------------- */
  function readHeaderCellInfo(cell) {
    const clone = cell.cloneNode(true);
    const metaParts = [];
    if (cell.getAttribute('title')) metaParts.push(cell.getAttribute('title'));
    if (cell.getAttribute('aria-label')) metaParts.push(cell.getAttribute('aria-label'));
    if (cell.getAttribute('abbr')) metaParts.push(cell.getAttribute('abbr'));
    clone.querySelectorAll('[title], [aria-label], abbr, svg title').forEach(el => {
      if (el.tagName === 'TITLE') metaParts.push(el.textContent || '');
      else {
        if (el.getAttribute('title')) metaParts.push(el.getAttribute('title'));
        if (el.getAttribute('aria-label')) metaParts.push(el.getAttribute('aria-label'));
      }
    });
    clone.querySelectorAll('svg, img, [aria-hidden="true"], .sr-only').forEach(el => el.remove());
    const text = getSpacedText(clone, false);
    const meta = normSpaces(metaParts.join(' '));
    return { text, meta, combined: normSpaces(`${text} ${meta}`).toLowerCase() };
  }

  function getTableHeaderInfo(table) {
    const theadRows = table.tHead ? Array.from(table.tHead.rows) : [];
    let candidateRows = theadRows;
    if (!candidateRows.length) {
      const firstTwo = Array.from(table.querySelectorAll('tr')).slice(0, 2);
      candidateRows = firstTwo.filter((tr, i) => i === 0 || tr.querySelectorAll('th').length >= 2);
    }
    if (!candidateRows.length) return { row: null, headerRows: [], headers: [], headerInfos: [] };

    // Expand rowspan / colspan into a 2D matrix so column indices stay aligned
    const grid = [];
    candidateRows.forEach((tr, rIdx) => {
      if (!grid[rIdx]) grid[rIdx] = [];
      let cIdx = 0;
      const cells = Array.from(tr.cells || tr.querySelectorAll('th, td'));
      const nonBanner = !(cells.length === 1 && (parseInt(cells[0].getAttribute('colspan') || '1', 10) >= 3));
      if (!nonBanner && candidateRows.length > 1) return;

      for (const cell of cells) {
        while (grid[rIdx][cIdx]) cIdx++;
        const info = readHeaderCellInfo(cell);
        const cs = Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10));
        const rs = Math.max(1, parseInt(cell.getAttribute('rowspan') || '1', 10));
        for (let r = 0; r < rs; r++) {
          if (!grid[rIdx + r]) grid[rIdx + r] = [];
          for (let c = 0; c < cs; c++) {
            grid[rIdx + r][cIdx + c] = info;
          }
        }
        cIdx += cs;
      }
    });

    // Pick the deepest populated header row as the primary row
    let bestRowIdx = 0;
    let bestCount = 0;
    grid.forEach((rowArr, idx) => {
      if (!rowArr) return;
      const cnt = rowArr.filter(Boolean).length;
      if (cnt >= bestCount) { bestCount = cnt; bestRowIdx = idx; }
    });

    const numCols = Math.max(0, ...grid.filter(Boolean).map(r => r.length));
    const headerInfos = [];
    for (let c = 0; c < numCols; c++) {
      const leaf = grid[bestRowIdx]?.[c];
      const top = bestRowIdx > 0 ? grid[bestRowIdx - 1]?.[c] : null;
      const text = leaf?.text || top?.text || '';
      const meta = normSpaces([top?.meta, leaf?.meta].filter(Boolean).join(' '));
      const combined = normSpaces([top?.text, leaf?.text, meta].filter(Boolean).join(' ')).toLowerCase();
      headerInfos.push({ text, meta, combined });
    }

    return {
      row: candidateRows[Math.min(bestRowIdx, candidateRows.length - 1)] || candidateRows[0],
      headerRows: candidateRows,
      headers: headerInfos.map(h => h.text),
      headerInfos
    };
  }

  function getTableHeaders(table) {
    return getTableHeaderInfo(table).headers;
  }

  function getTableBodyRows(table, hdrInfo) {
    if (table.tBodies && table.tBodies.length) {
      const out = [];
      Array.from(table.tBodies).forEach(tb => {
        Array.from(tb.rows).forEach(tr => out.push(tr));
      });
      return out;
    }
    const skip = new Set(hdrInfo?.headerRows || []);
    const all = Array.from(table.querySelectorAll('tr'));
    if (skip.size) return all.filter(tr => !skip.has(tr));
    return all.length > 1 ? all.slice(1) : [];
  }

  function getNearestHeadingText(el, extraMatchRe = null) {
    // Check table <caption> first
    if (el && el.tagName === 'TABLE' && el.caption) {
      const cap = getSpacedText(el.caption);
      if (cap && (!extraMatchRe || extraMatchRe.test(cap))) return cap;
    }
    let cur = el;
    for (let depth = 0; depth < 6 && cur; depth++) {
      let sib = cur.previousElementSibling;
      let steps = 0;
      while (sib && steps < 4) {
        const tag = sib.tagName;
        if (/^H[1-6]$/.test(tag)) {
          const t = getSpacedText(sib);
          if (t && (!extraMatchRe || extraMatchRe.test(t))) return t;
        }
        const nested = sib.querySelector && sib.querySelector('h1, h2, h3, h4, h5, h6');
        if (nested) {
          const t = getSpacedText(nested);
          if (t && (!extraMatchRe || extraMatchRe.test(t))) return t;
        }
        // Check concise label siblings (e.g. <div class="font-semibold">All Time Weekly High Score</div>)
        const raw = getSpacedText(sib);
        if (raw && raw.length >= 4 && raw.length <= 90) {
          if (!extraMatchRe || extraMatchRe.test(raw)) {
            if (extraMatchRe || /^(career|final|head|all[\s-]*time|weekly)/i.test(raw)) return raw;
          }
        }
        sib = sib.previousElementSibling;
        steps++;
      }
      cur = cur.parentElement;
    }
    return '';
  }

  function extractTeamAliases(careerRows) {
    const counts = new Map();
    const register = (raw, key) => {
      const a = normName(raw);
      if (!a || a.length < 2) return;
      if (!counts.has(a)) counts.set(a, new Set());
      counts.get(a).add(key);
    };
    for (const r of careerRows) {
      register(r.name, r.key);
      // Split parenthetical manager names e.g. "Team Alpha (Alex)"
      const paren = r.name.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
      if (paren) {
        register(paren[1], r.key);
        register(paren[2], r.key);
      }
      // Split stacked lines captured in extraAliases
      if (Array.isArray(r.extraAliases)) {
        r.extraAliases.forEach(al => register(al, r.key));
      }
    }
    const entries = [];
    counts.forEach((keySet, alias) => {
      if (keySet.size === 1) {
        entries.push({ alias, key: Array.from(keySet)[0] });
      }
    });
    entries.sort((a, b) => b.alias.length - a.alias.length);
    return entries;
  }

  function matchTeamKey(rawName, knownKeys, aliasEntries = []) {
    const k = normName(rawName);
    if (!k) return null;
    if (knownKeys.has(k)) return k;
    for (const ent of aliasEntries) {
      if (k === ent.alias) return ent.key;
    }
    const matches = [];
    for (const cand of knownKeys) {
      if (cand.includes(k) || k.includes(cand)) matches.push(cand);
    }
    if (matches.length === 1) return matches[0];
    // Tie-break by longest overlap if unambiguous
    if (matches.length > 1) {
      matches.sort((a, b) => b.length - a.length);
      if (matches[0].length > matches[1].length + 2) return matches[0];
    }
    return null;
  }

  function findTeamKeyInText(rawText, knownKeys, aliasEntries = []) {
    const hay = normName(rawText);
    if (!hay) return null;
    // Try longest known aliases first (unambiguous across tables)
    for (const ent of aliasEntries) {
      if (ent.alias.length >= 2 && hay.includes(ent.alias)) return ent.key;
    }
    const sortedKeys = Array.from(knownKeys).sort((a, b) => b.length - a.length);
    for (const k of sortedKeys) {
      if (k.length >= 2 && hay.includes(k)) return k;
    }
    return null;
  }

  function stripOpponentTail(text) {
    return String(text || '')
      .replace(/\b(?:lost\s+to|def\.?|defeated|beat|beats|vs\.?|versus)\b.*$/i, '')
      .trim();
  }

  /* -----------------------------------------------------------------------
   * Table Discovery & DOM Parsing (Matches FFWrapped Record Book Markup)
   * ----------------------------------------------------------------------- */
  function findCareerStandingsTable(tables) {
    const ranked = tables.map(t => {
      const info = getTableHeaderInfo(t);
      const joined = info.headerInfos.map(h => h.combined).join(' | ');
      const heading = getNearestHeadingText(t).toLowerCase();
      let score = 0;
      if (/compiled\s*record|\brecord\b/.test(joined)) score += 3;
      if (/points\s*per\s*game|\bppg\b/.test(joined)) score += 3;
      if (/wins?\s*above\s*expected|\bwae\b|efficiency|\beff\b/.test(joined)) score += 2;
      if (/career\s+standings/.test(heading)) score += 4;
      if (isElementVisible(t)) score += 1;
      return { table: t, hdrInfo: info, score };
    });
    ranked.sort((a, b) => b.score - a.score);
    return ranked.length && ranked[0].score >= 4 ? ranked[0] : null;
  }

  function parseCareerStandings(found) {
    if (!found) return { rows: [], diag: {} };
    const { table, hdrInfo } = found;
    const hInfos = hdrInfo.headerInfos;
    const headers = hInfos.map(h => h.combined);

    const findIdx = (re, excludeSet = new Set()) => {
      for (let i = 0; i < headers.length; i++) {
        if (excludeSet.has(i)) continue;
        if (re.test(headers[i])) return i;
      }
      return -1;
    };

    const used = new Set();
    let teamIdx = findIdx(/\b(team|manager|owner|name|franchise)\b/);
    if (teamIdx < 0) teamIdx = 0;
    used.add(teamIdx);

    let recIdx = findIdx(/compiled\s*record|overall\s*record|\brecord\b|\bw\s*-\s*l\b/, used);
    if (recIdx < 0) recIdx = 1;
    used.add(recIdx);

    let ppgIdx = findIdx(/points?\s*per\s*game|\bppg\b|avg\s*pts|pts\/g/, used);
    if (ppgIdx >= 0) used.add(ppgIdx);

    let effIdx = findIdx(/manager\s*eff|lineup\s*eff|efficiency|\beff\s*%|\beff\b|optimal/, used);
    if (effIdx >= 0) used.add(effIdx);

    let seaIdx = findIdx(/\bseasons?\b|\byears?\b/, used);
    if (seaIdx >= 0) used.add(seaIdx);

    let waeIdx = findIdx(
      /wins?\s*above\s*expected|w\s*\.?\s*a\s*\.?\s*e\s*\.?|above\s*expected|\bluck\b|\bw\s*[-\u2212\u2013]\s*exp\b|\bw\s*vs\.?\s*exp\b|\bw\s*[-\u2212]\s*xw\b|\bexp\.?\s*diff\b|\bwin\s*diff\b|all[\s-]*play\s*diff/,
      used
    );
    let waeIsExpectedWins = false;
    let waeSource = waeIdx >= 0 ? 'header' : 'none';

    if (waeIdx < 0) {
      const expIdx = findIdx(/expected\s*wins?|\bxw\b|\bexp\.?\s*w\b/, used);
      if (expIdx >= 0) {
        waeIdx = expIdx;
        waeIsExpectedWins = true;
        waeSource = 'expected-wins';
      }
    }

    const bodyRows = getTableBodyRows(table, hdrInfo);

    // Data-shape fallback for unlabeled / icon-only WAE column (signed decimals in [-15, 15])
    if (waeIdx < 0 && bodyRows.length >= 2) {
      const maxCols = Math.max(...bodyRows.map(tr => tr.cells.length));
      for (let c = 0; c < maxCols; c++) {
        if (used.has(c)) continue;
        const vals = [];
        let hasNegOrPlus = false;
        let bad = false;
        for (const tr of bodyRows.slice(0, 12)) {
          const cell = tr.cells[c];
          if (!cell) continue;
          const raw = normSpaces(cell.textContent || '');
          if (!raw || /^[-—–]+$/.test(raw)) continue;
          if (/%/.test(raw) || /\b(19|20)\d{2}\b/.test(raw) || parseRecord(raw)) { bad = true; break; }
          if (/^[\u2212\u2013\-+]/.test(raw)) hasNegOrPlus = true;
          const num = parseFloatSafe(raw, null);
          if (num === null || Math.abs(num) > 15) { bad = true; break; }
          vals.push(num);
        }
        if (!bad && vals.length >= 2 && hasNegOrPlus) {
          waeIdx = c;
          waeSource = 'shape-fallback';
          break;
        }
      }
    }

    if (waeIdx >= 0) used.add(waeIdx);

    const rows = [];
    let waeParsedCount = 0;
    let effParsedCount = 0;

    for (const tr of bodyRows) {
      const cells = Array.from(tr.cells || tr.querySelectorAll('td, th'));
      if (cells.length < 2) continue;

      const teamCell = cells[teamIdx];
      const name = cleanTeamLabel(teamCell);
      const rec = cells[recIdx] ? parseRecord(getSpacedText(cells[recIdx])) : null;
      if (!name || !rec) continue;

      // Capture stacked lines inside team cell as extra cross-table aliases
      const extraAliases = [];
      if (teamCell) {
        Array.from(teamCell.querySelectorAll('div, span, p, small')).forEach(el => {
          if (el.children.length === 0) {
            const t = normSpaces(el.textContent || '').replace(/^\s*#?\d{1,2}\s*[.)]\s+/, '');
            if (t && t.length >= 2 && t !== name && !/^\d+$/.test(t)) extraAliases.push(t);
          }
        });
      }

      const ppg = ppgIdx >= 0 && cells[ppgIdx] ? parseFloatSafe(getSpacedText(cells[ppgIdx]), null) : null;

      let wae = 0;
      let waeParsed = false;
      if (waeIdx >= 0 && cells[waeIdx]) {
        const waeTxt = getSpacedText(cells[waeIdx]);
        const parenDiff = waeTxt.match(/\(([+\-\u2212\u2013]\s*\d+(?:\.\d+)?)\)/);
        if (waeIsExpectedWins) {
          if (parenDiff) {
            wae = parseFloatSafe(parenDiff[1], 0);
            waeParsed = true;
          } else {
            const expW = parseFloatSafe(waeTxt, null);
            if (expW !== null) {
              wae = rec.w - expW;
              waeParsed = true;
            }
          }
        } else {
          const parsedWae = parseFloatSafe(waeTxt, null);
          if (parsedWae !== null) {
            wae = parsedWae;
            waeParsed = true;
          }
        }
      }
      if (waeParsed) waeParsedCount++;

      let eff = null;
      if (effIdx >= 0 && cells[effIdx]) {
        eff = parseEfficiencyValue(getSpacedText(cells[effIdx]), hInfos[effIdx]?.text || '');
      }
      if (eff !== null) effParsedCount++;

      const seasonText = seaIdx >= 0 && cells[seaIdx] ? getSpacedText(cells[seaIdx]) : '';
      const years = Array.from(new Set((seasonText.match(/(?:19|20)\d{2}/g) || []).map(Number))).sort((a, b) => a - b);

      rows.push({
        name,
        key: normName(name),
        extraAliases,
        regW: rec.w,
        regL: rec.l,
        regT: rec.t,
        regGames: rec.w + rec.l + rec.t,
        ppg,
        wae,
        waeParsed,
        eff,
        years
      });
    }

    return {
      rows,
      diag: {
        headers: hInfos.map(h => h.text || h.meta).filter(Boolean),
        waeHeader: waeIdx >= 0 ? (hInfos[waeIdx]?.text || hInfos[waeIdx]?.meta || `col ${waeIdx}`) : 'none',
        waeSource,
        waeParsedCount,
        effHeader: effIdx >= 0 ? (hInfos[effIdx]?.text || hInfos[effIdx]?.meta || `col ${effIdx}`) : 'none',
        effParsedCount
      }
    };
  }

  function extractYearFromHeader(hdrText) {
    const m = String(hdrText || '').match(/(?:^|[^\d])((?:19|20)\d{2})(?:[^\d]|$)/);
    return m ? parseInt(m[1], 10) : null;
  }

  function findFinalPlacementsTable(tables, careerTable) {
    const ranked = [];
    for (const t of tables) {
      if (t === careerTable) continue;
      const hdrInfo = getTableHeaderInfo(t);
      const hdrs = hdrInfo.headers;
      const yearCount = hdrs.filter(h => extractYearFromHeader(h) !== null).length;
      const heading = getNearestHeadingText(t).toLowerCase();
      let score = 0;
      if (yearCount >= 1) score += 3;
      if (hdrs.some(x => /\b(avg|average)\b/i.test(x))) score += 2;
      if (/final\s*placements?|season\s*finish/.test(heading)) score += 4;
      if (isElementVisible(t)) score += 1;
      if (score >= 4) ranked.push({ table: t, hdrInfo, headers: hdrs, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    return ranked[0] || null;
  }

  function parsePlacementCell(rawTxt) {
    const txt = normSpaces(rawTxt);
    if (!txt || /^[-—–]+$/.test(txt)) return null;
    const isTBD = /\btbd\b/i.test(txt);
    const finM = txt.match(/^\s*#?(\d{1,2})(?:st|nd|rd|th)?\b/i);
    const regM = txt.match(/\(\s*#?(\d{1,2})(?:st|nd|rd|th)?\s*\)/i);
    const finalRank = (!isTBD && finM) ? parseInt(finM[1], 10) : null;
    const regRank = regM ? parseInt(regM[1], 10) : null;
    if (finalRank === null && regRank === null) return null;
    return { finalRank, regRank, isTBD };
  }

  function parseFinalPlacements(found, knownKeys, aliasEntries) {
    if (!found) return { rows: [], yearCols: [], source: 'none' };
    const { table, hdrInfo, headers } = found;
    const teamIdx = Math.max(0, headers.findIndex(h => /team|manager|name|owner/i.test(h)));
    const avgIdx = headers.findIndex(h => /\b(avg|average)\b/i.test(h));
    const yearCols = [];
    headers.forEach((h, idx) => {
      const yr = extractYearFromHeader(h);
      if (yr !== null) {
        yearCols.push({ idx, year: yr, isLive: /live|current|progress|active/i.test(h) });
      }
    });

    const rows = [];
    for (const tr of getTableBodyRows(table, hdrInfo)) {
      const cells = Array.from(tr.cells || tr.querySelectorAll('td, th'));
      if (cells.length < 2) continue;
      const name = cleanTeamLabel(cells[teamIdx]);
      if (!name) continue;
      const key = matchTeamKey(name, knownKeys, aliasEntries) || normName(name);
      const finishes = [];
      for (const yc of yearCols) {
        if (!cells[yc.idx]) continue;
        const parsed = parsePlacementCell(getSpacedText(cells[yc.idx]));
        if (!parsed) continue;
        finishes.push({
          year: yc.year,
          finalRank: parsed.finalRank,
          regRank: parsed.regRank,
          isComplete: !yc.isLive && !parsed.isTBD && parsed.finalRank !== null,
          isLive: yc.isLive || parsed.isTBD
        });
      }
      const avgRank = avgIdx >= 0 && cells[avgIdx] ? parseFloatSafe(getSpacedText(cells[avgIdx]), null) : null;
      rows.push({ name, key, finishes, avgRank });
    }
    return { rows, yearCols, source: 'table' };
  }

  function parseFinalPlacementsFromDivGrid(knownKeys, aliasEntries) {
    const grids = Array.from(document.querySelectorAll('[role="table"], [role="grid"]')).filter(g => !g.closest(`#${ROOT_ID}`) && isElementVisible(g));
    for (const grid of grids) {
      const heading = getNearestHeadingText(grid).toLowerCase();
      if (!/final\s*placements?|season\s*finish/.test(heading)) continue;
      const rowEls = Array.from(grid.querySelectorAll('[role="row"]'));
      if (rowEls.length < 2) continue;
      const hdrCells = Array.from(rowEls[0].querySelectorAll('[role="columnheader"], [role="cell"]'));
      const headers = hdrCells.map(c => getSpacedText(c));
      const teamIdx = Math.max(0, headers.findIndex(h => /team|manager|name/i.test(h)));
      const avgIdx = headers.findIndex(h => /\b(avg|average)\b/i.test(h));
      const yearCols = [];
      headers.forEach((h, idx) => {
        const yr = extractYearFromHeader(h);
        if (yr !== null) yearCols.push({ idx, year: yr, isLive: /live|current|progress/i.test(h) });
      });
      if (!yearCols.length) continue;

      const rows = [];
      for (const rEl of rowEls.slice(1)) {
        const cells = Array.from(rEl.querySelectorAll('[role="cell"], [role="rowheader"]'));
        if (cells.length < 2) continue;
        const name = cleanTeamLabel(cells[teamIdx]);
        if (!name) continue;
        const key = matchTeamKey(name, knownKeys, aliasEntries) || normName(name);
        const finishes = [];
        for (const yc of yearCols) {
          if (!cells[yc.idx]) continue;
          const parsed = parsePlacementCell(getSpacedText(cells[yc.idx]));
          if (!parsed) continue;
          finishes.push({
            year: yc.year,
            finalRank: parsed.finalRank,
            regRank: parsed.regRank,
            isComplete: !yc.isLive && !parsed.isTBD && parsed.finalRank !== null,
            isLive: yc.isLive || parsed.isTBD
          });
        }
        const avgRank = avgIdx >= 0 && cells[avgIdx] ? parseFloatSafe(getSpacedText(cells[avgIdx]), null) : null;
        rows.push({ name, key, finishes, avgRank });
      }
      if (rows.length) return { rows, yearCols, source: 'role-grid' };
    }
    return { rows: [], yearCols: [], source: 'none' };
  }

  function findH2HTable(tables, careerTable, placementsTable) {
    const ranked = [];
    for (const t of tables) {
      if (t === careerTable || t === placementsTable) continue;
      const hdrInfo = getTableHeaderInfo(t);
      const rows = getTableBodyRows(t, hdrInfo);
      if (rows.length < 2) continue;
      const firstCells = Array.from(rows[0].cells || rows[0].querySelectorAll('td, th')).slice(1);
      if (firstCells.length < 2) continue;
      const recCells = firstCells.filter(c => parseRecord(getSpacedText(c)));
      if (recCells.length < Math.min(2, firstCells.length)) continue;
      const heading = getNearestHeadingText(t).toLowerCase();
      let score = recCells.length;
      if (/h2h|head[- ]to[- ]head|matchups?/.test(heading)) score += 10;
      if (isElementVisible(t)) score += 2;
      ranked.push({ table: t, hdrInfo, headers: hdrInfo.headers, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    return ranked[0] || null;
  }

  function parseH2HTable(found, knownKeys, aliasEntries) {
    if (!found) return [];
    const { table, hdrInfo, headers } = found;
    const colKeys = headers.slice(1).map(h => matchTeamKey(h, knownKeys, aliasEntries) || normName(h));
    const rows = [];

    for (const tr of getTableBodyRows(table, hdrInfo)) {
      const cells = Array.from(tr.cells || tr.querySelectorAll('td, th'));
      if (cells.length < 3) continue;
      const name = cleanTeamLabel(cells[0]);
      const key = matchTeamKey(name, knownKeys, aliasEntries) || normName(name);
      if (!name) continue;
      let w = 0, l = 0, t = 0;
      for (let i = 1; i < cells.length; i++) {
        const oppKey = colKeys[i - 1];
        if (oppKey && oppKey === key) continue;
        const rec = parseRecord(getSpacedText(cells[i]));
        if (!rec) continue;
        w += rec.w;
        l += rec.l;
        t += rec.t;
      }
      rows.push({ name, key, h2hW: w, h2hL: l, h2hT: t });
    }
    return rows;
  }

  /* -----------------------------------------------------------------------
   * Weekly Scoring Records (Top-10 Highs & Bottom-10 Lows) Parser
   * ----------------------------------------------------------------------- */
  function parseWeeklyHighLowBonus(tables, knownKeys, skipTables, aliasEntries) {
    const map = {};
    let totalHighs = 0;
    let totalLows = 0;
    const sources = [];

    const add = (key, field) => {
      if (!key) return false;
      if (!map[key]) map[key] = { highs: 0, lows: 0 };
      map[key][field]++;
      if (field === 'highs') totalHighs++;
      else totalLows++;
      return true;
    };

    const isBadHeading = (h) => /career\s+standings|final\s+placements?|head[- ]to[- ]head|h2h|matchup\s+margins?|closest\s+matchups?|biggest\s+blowouts?|single[- ]game\s+records?|seasons?\s*&\s*streaks/i.test(h);

    // Helper: pick the team key from a table row (handles rank-first or team-first)
    const extractRowTeamKey = (cells, tr) => {
      for (let i = 0; i < Math.min(3, cells.length); i++) {
        const candidate = cleanTeamLabel(cells[i]);
        if (!candidate || /^#?\d+(?:\.\d+)?$/.test(candidate)) continue;
        const k = matchTeamKey(stripOpponentTail(candidate), knownKeys, aliasEntries);
        if (k) return k;
      }
      return findTeamKeyInText(stripOpponentTail(getSpacedText(tr)), knownKeys, aliasEntries);
    };

    // Pass A: HTML <table> elements (prefers visible tables, skips duplicate sections)
    const candTables = tables
      .filter(t => !skipTables.has(t))
      .sort((a, b) => Number(isElementVisible(b)) - Number(isElementVisible(a)));

    for (const t of candTables) {
      const hdrInfo = getTableHeaderInfo(t);
      const captionOrHigh = getNearestHeadingText(t, WEEKLY_HIGH_RE);
      const captionOrLow = getNearestHeadingText(t, WEEKLY_LOW_RE);
      const nearestAny = getNearestHeadingText(t);

      // Ignore unrelated record tables (e.g. closest/blowout matchup tables)
      if (!captionOrHigh && !captionOrLow && isBadHeading(nearestAny)) continue;

      const bodyRows = getTableBodyRows(t, hdrInfo);
      if (bodyRows.length < 2) continue;

      // Case A2: Single table holding both High and Low sections split by divider rows
      let dividerHits = 0;
      for (const tr of bodyRows) {
        const cells = Array.from(tr.cells || tr.querySelectorAll('td, th'));
        if (cells.length === 1) {
          const txt = getSpacedText(cells[0]);
          if (WEEKLY_HIGH_RE.test(txt) || WEEKLY_LOW_RE.test(txt)) dividerHits++;
        }
      }

      if (dividerHits >= 2 && (totalHighs === 0 || totalLows === 0)) {
        let mode = null;
        let localH = 0, localL = 0;
        for (const tr of bodyRows) {
          if (tr === hdrInfo.row) continue;
          const cells = Array.from(tr.cells || tr.querySelectorAll('td, th'));
          if (cells.length === 1) {
            const txt = getSpacedText(cells[0]);
            if (WEEKLY_HIGH_RE.test(txt) && !WEEKLY_LOW_RE.test(txt)) mode = 'highs';
            else if (WEEKLY_LOW_RE.test(txt) && !WEEKLY_HIGH_RE.test(txt)) mode = 'lows';
            continue;
          }
          if (!mode) continue;
          if (mode === 'highs' && totalHighs > 0 && localH === 0) continue;
          if (mode === 'lows' && totalLows > 0 && localL === 0) continue;
          const k = extractRowTeamKey(cells, tr);
          if (k && add(k, mode)) {
            if (mode === 'highs') localH++; else localL++;
          }
        }
        if (localH > 0 || localL > 0) sources.push('table-stacked');
        continue;
      }

      // Case A1: Dedicated High or Low table
      const joinedHdr = hdrInfo.headerInfos.map(h => h.combined).join(' ');
      const looksLikeScoringTable = /point|score|pts|week|wk|season/.test(joinedHdr) || /\b\d{2,3}\.\d{1,2}\b/.test(getSpacedText(bodyRows[0]));
      if (!looksLikeScoringTable) continue;

      const isHigh = Boolean(captionOrHigh) && !Boolean(captionOrLow);
      const isLow = Boolean(captionOrLow) && !Boolean(captionOrHigh);

      // Disambiguate if an ancestor heading contains both words ("Weekly High & Low") by picking closest sibling
      let field = isHigh ? 'highs' : isLow ? 'lows' : null;
      if (!field && captionOrHigh && captionOrLow) {
        const directHeading = (t.caption ? getSpacedText(t.caption) : '') || getNearestHeadingText(t);
        if (WEEKLY_HIGH_RE.test(directHeading) && !WEEKLY_LOW_RE.test(directHeading)) field = 'highs';
        else if (WEEKLY_LOW_RE.test(directHeading) && !WEEKLY_HIGH_RE.test(directHeading)) field = 'lows';
      }
      if (!field) continue;
      if (field === 'highs' && totalHighs > 0) continue;
      if (field === 'lows' && totalLows > 0) continue;

      let localCount = 0;
      for (const tr of bodyRows.slice(0, 12)) {
        const cells = Array.from(tr.cells || tr.querySelectorAll('td, th'));
        if (cells.length < 2) continue;
        const k = extractRowTeamKey(cells, tr);
        if (k && add(k, field)) localCount++;
      }
      if (localCount > 0) sources.push(`table-${field === 'highs' ? 'high' : 'low'}(${localCount})`);
    }

    // Pass B: Flex/Grid/List card layout fallback if either Highs or Lows is still 0
    if (totalHighs === 0 || totalLows === 0) {
      const labelEls = Array.from(document.querySelectorAll('h2, h3, h4, h5, h6, button[role="tab"], div, p, span, strong')).filter(el => {
        if (el.closest(`#${ROOT_ID}`) || el.closest('table')) return false;
        if (el.children.length > 2) return false;
        const txt = getSpacedText(el);
        if (txt.length < 4 || txt.length > 68) return false;
        return WEEKLY_HIGH_RE.test(txt) || WEEKLY_LOW_RE.test(txt) || WEEKLY_SECTION_RE.test(txt);
      });

      const extractListItems = (container) => {
        const items = [];
        const rows = Array.from(container.querySelectorAll('li, [role="row"], tr, div')).filter(el => {
          if (el === container || el.children.length > 8) return false;
          // Prefer leaf-ish row elements (avoid giant wrapper containers)
          const t = getSpacedText(el);
          if (t.length < 8 || t.length > 140) return false;
          if (!/\b\d{2,3}(?:\.\d{1,2})?\b/.test(t)) return false;
          const k = findTeamKeyInText(stripOpponentTail(t), knownKeys, aliasEntries);
          if (!k) return false;
          // Avoid counting parent wrappers that contain child matching rows
          const hasChildMatch = Array.from(el.children).some(ch => {
            const ct = getSpacedText(ch);
            return /\b\d{2,3}(?:\.\d{1,2})?\b/.test(ct) && Boolean(findTeamKeyInText(stripOpponentTail(ct), knownKeys, aliasEntries));
          });
          return !hasChildMatch;
        });
        for (const r of rows.slice(0, 12)) {
          const k = findTeamKeyInText(stripOpponentTail(getSpacedText(r)), knownKeys, aliasEntries);
          if (k) items.push(k);
        }
        return items;
      };

      for (const hEl of labelEls) {
        const txt = getSpacedText(hEl);
        const hIsHigh = WEEKLY_HIGH_RE.test(txt) && !WEEKLY_LOW_RE.test(txt);
        const hIsLow = WEEKLY_LOW_RE.test(txt) && !WEEKLY_HIGH_RE.test(txt);
        if (!hIsHigh && !hIsLow) continue;
        if (hIsHigh && totalHighs > 0) continue;
        if (hIsLow && totalLows > 0) continue;

        let cur = hEl.parentElement;
        let foundItems = [];
        for (let up = 0; up < 4 && cur && cur !== document.body; up++) {
          const cTxt = getSpacedText(cur);
          // Stop before merging both High and Low cards together
          if (WEEKLY_HIGH_RE.test(cTxt) && WEEKLY_LOW_RE.test(cTxt)) break;
          const items = extractListItems(cur);
          if (items.length >= 2) {
            foundItems = items;
            break;
          }
          cur = cur.parentElement;
        }
        if (foundItems.length >= 2) {
          const field = hIsHigh ? 'highs' : 'lows';
          foundItems.forEach(k => add(k, field));
          sources.push(`cards-${field === 'highs' ? 'high' : 'low'}(${foundItems.length})`);
        }
      }
    }

    return {
      map,
      totalHighs,
      totalLows,
      source: sources.length ? sources.join(', ') : 'none'
    };
  }

  function parseRecordCardsBonus(knownTeams, aliasEntries) {
    const bonus = {};
    const add = (key, delta, label) => {
      if (!bonus[key]) bonus[key] = { delta: 0, notes: [] };
      bonus[key].delta += delta;
      bonus[key].notes.push(label);
    };
    const labelRules = [
      { re: /^most points in a season$/i, delta: 1.0, tag: 'Season PF High' },
      { re: /^best record$/i, delta: 1.0, tag: 'Best Season Record' },
      { re: /^longest win streak$/i, delta: 0.75, tag: 'Longest Win Streak' },
      { re: /^fewest points in a season$/i, delta: -0.6, tag: 'Season PF Low' },
      { re: /^worst record$/i, delta: -0.6, tag: 'Worst Season Record' },
      { re: /^longest losing streak$/i, delta: -0.5, tag: 'Longest Losing Streak' }
    ];

    const knownKeys = new Set(knownTeams.map(t => t.key));
    const allLabels = Array.from(document.querySelectorAll('div, span, p, h3, h4, dt'));
    const seen = new Set();

    for (const el of allLabels) {
      if (el.closest(`#${ROOT_ID}`) || el.children.length > 0) continue;
      const txt = normSpaces(el.textContent || '');
      if (txt.length < 8 || txt.length > 36) continue;
      const rule = labelRules.find(r => r.re.test(txt));
      if (!rule || seen.has(rule.tag)) continue;
      const card = el.parentElement?.parentElement || el.parentElement;
      if (!card || card.textContent.length > 260) continue;
      const hitKey = findTeamKeyInText(getSpacedText(card), knownKeys, aliasEntries);
      if (hitKey) {
        seen.add(rule.tag);
        add(hitKey, rule.delta, rule.tag);
      }
    }
    return bonus;
  }

  /* -----------------------------------------------------------------------
   * Playoff Cutoff Inference & Playoff-Only Extra Games Reconstruction
   * ----------------------------------------------------------------------- */
  function inferPlayoffCutoffs(placementsRows) {
    const byYear = {};
    for (const row of placementsRows) {
      for (const f of row.finishes) {
        if (!byYear[f.year]) byYear[f.year] = [];
        byYear[f.year].push(f);
      }
    }

    const years = Object.keys(byYear).map(Number).sort((a, b) => a - b);
    const completedYearSets = [];

    for (const yr of years) {
      const entries = byYear[yr];
      const complete = entries.filter(e => e.isComplete && e.regRank !== null && e.finalRank !== null);
      if (complete.length >= 4) completedYearSets.push({ yr, entries, complete });
    }

    // Choose a league-wide primary cutoff that stays closed across ALL completed years
    let primaryCutoff = null;
    if (completedYearSets.length) {
      const maxField = Math.max(...completedYearSets.map(y => Math.max(y.entries.length, ...y.entries.map(e => Math.max(e.regRank || 0, e.finalRank || 0)))));
      for (const K of [4, 6, 8, 2]) {
        if (K >= maxField) continue;
        const closedAll = completedYearSets.every(({ complete }) =>
          complete.every(e => (e.regRank <= K) === (e.finalRank <= K))
        );
        if (closedAll) { primaryCutoff = K; break; }
      }
    }

    const cutoffs = {};
    for (const yr of years) {
      const entries = byYear[yr];
      const complete = entries.filter(e => e.isComplete && e.regRank !== null && e.finalRank !== null);
      const fieldSize = Math.max(entries.length, ...entries.map(e => Math.max(e.regRank || 0, e.finalRank || 0)));

      let inferred = primaryCutoff;
      if (inferred === null && complete.length >= 4) {
        for (const K of [4, 6, 8, 2]) {
          if (K >= fieldSize) continue;
          const closed = complete.every(e => (e.regRank <= K) === (e.finalRank <= K));
          if (closed) { inferred = K; break; }
        }
      }
      if (inferred === null) {
        inferred = fieldSize >= 10 ? 6 : fieldSize >= 6 ? 4 : 2;
      }
      cutoffs[yr] = { cutoff: inferred, fieldSize, inferredFromComplete: complete.length >= 4 };
    }

    return { cutoffs, byYear, primaryCutoff: primaryCutoff || 6 };
  }

  function bracketExpectedWL(regRank, finalRank, cutoff) {
    if (cutoff === 4) {
      if (finalRank === 1) return { w: 2, l: 0 };
      if (finalRank === 2) return { w: 1, l: 1 };
      if (finalRank === 3) return { w: 1, l: 1 };
      if (finalRank === 4) return { w: 0, l: 2 };
      return { w: 0, l: 1 };
    }
    if (cutoff === 6) {
      const hasBye = regRank !== null && regRank <= 2;
      if (hasBye) {
        if (finalRank === 1) return { w: 2, l: 0 };
        if (finalRank === 2) return { w: 1, l: 1 };
        if (finalRank === 3) return { w: 1, l: 1 };
        if (finalRank === 4) return { w: 0, l: 2 };
        return { w: 0, l: 1 };
      }
      if (finalRank === 1) return { w: 3, l: 0 };
      if (finalRank === 2) return { w: 2, l: 1 };
      if (finalRank === 3) return { w: 2, l: 1 };
      if (finalRank === 4) return { w: 1, l: 2 };
      if (finalRank === 5) return { w: 1, l: 1 };
      if (finalRank === 6) return { w: 0, l: 2 };
      return { w: 0, l: 1 };
    }
    if (cutoff === 8) {
      if (finalRank === 1) return { w: 3, l: 0 };
      if (finalRank === 2) return { w: 2, l: 1 };
      if (finalRank === 3) return { w: 2, l: 1 };
      if (finalRank === 4) return { w: 1, l: 2 };
      if (finalRank === 5) return { w: 2, l: 1 };
      if (finalRank === 6) return { w: 1, l: 2 };
      if (finalRank === 7) return { w: 1, l: 2 };
      if (finalRank === 8) return { w: 0, l: 3 };
    }
    return { w: finalRank === 1 ? 1 : 0, l: finalRank === 1 ? 0 : 1 };
  }

  /* -----------------------------------------------------------------------
   * Build Unified League Model & Legacy Scores (0–100)
   * ----------------------------------------------------------------------- */
  function buildModel(ctx) {
    const tables = Array.from(document.querySelectorAll('table')).filter(t => !t.closest(`#${ROOT_ID}`));
    const careerFound = findCareerStandingsTable(tables);
    if (!careerFound) return null;

    const careerParsed = parseCareerStandings(careerFound);
    const careerRows = careerParsed.rows;
    if (!careerRows.length) return null;

    const knownKeys = new Set(careerRows.map(r => r.key));
    const aliasEntries = extractTeamAliases(careerRows);

    const placementsFound = findFinalPlacementsTable(tables, careerFound.table);
    let placements = parseFinalPlacements(placementsFound, knownKeys, aliasEntries);
    if (!placements.rows.length) {
      const gridFallback = parseFinalPlacementsFromDivGrid(knownKeys, aliasEntries);
      if (gridFallback.rows.length) placements = gridFallback;
    }

    const h2hFound = findH2HTable(tables, careerFound.table, placementsFound?.table);
    const h2hRows = parseH2HTable(h2hFound, knownKeys, aliasEntries);

    const skipTables = new Set([careerFound.table, placementsFound?.table, h2hFound?.table].filter(Boolean));
    const weeklyResult = parseWeeklyHighLowBonus(tables, knownKeys, skipTables, aliasEntries);
    const cardBonus = parseRecordCardsBonus(careerRows, aliasEntries);

    const cutoffOverride = loadCutoffOverride(ctx.leagueKey);
    const cutoffInfo = inferPlayoffCutoffs(placements.rows);
    const activeCutoff = cutoffOverride === 'auto' ? cutoffInfo.primaryCutoff : cutoffOverride;

    const plMap = {};
    placements.rows.forEach(r => {
      const k = matchTeamKey(r.name, knownKeys, aliasEntries) || r.key;
      plMap[k] = r;
    });
    const h2hMap = {};
    h2hRows.forEach(r => {
      const k = matchTeamKey(r.name, knownKeys, aliasEntries) || r.key;
      h2hMap[k] = r;
    });

    const teams = careerRows.map(c => {
      const pl = plMap[c.key] || { finishes: [], avgRank: null };
      const h2h = h2hMap[c.key] || null;
      const wb = weeklyResult.map[c.key] || { highs: 0, lows: 0 };
      const cb = cardBonus[c.key] || { delta: 0, notes: [] };

      const rawExtraW = h2h ? Math.max(0, h2h.h2hW - c.regW) : 0;
      const rawExtraL = h2h ? Math.max(0, h2h.h2hL - c.regL) : 0;
      const rawExtraT = h2h ? Math.max(0, h2h.h2hT - c.regT) : 0;

      let titles = 0, runnerUps = 0, thirds = 0;
      let completeSeasons = 0, completePOApps = 0, livePOApps = 0;
      let completeConsSeasons = 0, liveConsSeasons = 0;
      let knownPOW = 0, knownPOL = 0;
      const finishPcts = [];
      const liveFinishPcts = [];
      const completedRanks = [];
      const titleYears = [];

      for (const f of pl.finishes) {
        const yMeta = cutoffInfo.cutoffs[f.year] || { cutoff: activeCutoff, fieldSize: careerRows.length };
        const co = cutoffOverride === 'auto' ? yMeta.cutoff : cutoffOverride;
        const fieldSize = Math.max(2, yMeta.fieldSize || careerRows.length);

        if (f.isComplete && f.finalRank !== null) {
          completeSeasons++;
          completedRanks.push(f.finalRank);
          finishPcts.push(1 - (f.finalRank - 1) / (fieldSize - 1));
          if (f.finalRank === 1) { titles++; titleYears.push(f.year); }
          if (f.finalRank === 2) runnerUps++;
          if (f.finalRank === 3) thirds++;

          const madePO = f.finalRank <= co || (f.regRank !== null && f.regRank <= co);
          if (madePO) {
            completePOApps++;
            const b = bracketExpectedWL(f.regRank, f.finalRank, co);
            knownPOW += b.w;
            knownPOL += b.l;
          } else {
            completeConsSeasons++;
          }
        } else if (f.regRank !== null) {
          liveFinishPcts.push(1 - (f.regRank - 1) / (fieldSize - 1));
          if (f.regRank <= co) livePOApps++;
          else liveConsSeasons++;
        }
      }

      // Strictly isolate Playoff W-L from Consolation games
      const totalPOApps = completePOApps + livePOApps;
      const totalCons = completeConsSeasons + liveConsSeasons;
      let estPOW = 0, estPOL = 0, estPOT = 0, poSource = 'none';

      if (!h2h) {
        estPOW = knownPOW;
        estPOL = knownPOL;
        poSource = completePOApps > 0 ? 'bracket' : 'none';
      } else if (totalPOApps === 0) {
        estPOW = 0; estPOL = 0; estPOT = 0;
        poSource = (rawExtraW + rawExtraL > 0) ? 'consolation-excluded' : 'none';
      } else if (totalCons === 0) {
        estPOW = rawExtraW; estPOL = rawExtraL; estPOT = rawExtraT;
        poSource = 'exact-all-po';
      } else {
        const baseW = Math.min(knownPOW, rawExtraW);
        const baseL = Math.min(knownPOL, rawExtraL);
        const remW = Math.max(0, rawExtraW - baseW);
        const remL = Math.max(0, rawExtraL - baseL);

        if (livePOApps === 0) {
          estPOW = baseW;
          estPOL = baseL;
          poSource = 'bracket-filtered';
        } else {
          const share = livePOApps / (livePOApps + Math.max(1, completeConsSeasons));
          estPOW = baseW + Math.round(remW * share);
          estPOL = baseL + Math.round(remL * share);
          poSource = 'mixed-est';
        }
      }

      const eligibleGames = c.regGames + estPOW + estPOL + estPOT;
      const eligibleW = c.regW + estPOW;
      const eligibleT = c.regT + estPOT;
      const seasonsPlayed = Math.max(c.years.length, pl.finishes.length, 1);
      const computedAvgRank = completedRanks.length ? mean(completedRanks) : null;

      return {
        ...c,
        h2hW: h2h?.h2hW ?? null,
        h2hL: h2h?.h2hL ?? null,
        h2hT: h2h?.h2hT ?? null,
        rawExtraW, rawExtraL, rawExtraT,
        estPOW, estPOL, estPOT, poSource,
        eligibleGames,
        eligibleW,
        eligibleL: c.regL + estPOL,
        eligibleT,
        overallWinPct: eligibleGames ? (eligibleW + eligibleT * 0.5) / eligibleGames : 0,
        titles, titleYears, runnerUps, thirds,
        completeSeasons,
        completePOApps,
        livePOApps,
        totalPOApps,
        totalCons,
        avgRank: pl.avgRank !== null ? pl.avgRank : computedAvgRank,
        avgFinishPct: finishPcts.length ? mean(finishPcts) : null,
        liveFinishPct: liveFinishPcts.length ? mean(liveFinishPcts) : null,
        seasonsPlayed,
        weeklyHighs: wb.highs,
        weeklyLows: wb.lows,
        recordDelta: cb.delta,
        recordNotes: cb.notes
      };
    });

    const diag = {
      standingsCount: careerRows.length,
      placementsMatched: placements.rows.filter(r => r.finishes.length > 0).length,
      placementYears: placements.yearCols.map(yc => yc.year),
      placementsSource: placements.source,
      h2hMatched: h2hRows.length,
      waeParsedCount: careerParsed.diag.waeParsedCount,
      waeHeader: careerParsed.diag.waeHeader,
      waeSource: careerParsed.diag.waeSource,
      effParsedCount: careerParsed.diag.effParsedCount,
      effHeader: careerParsed.diag.effHeader,
      weeklyHighs: weeklyResult.totalHighs,
      weeklyLows: weeklyResult.totalLows,
      weeklySource: weeklyResult.source,
      standingsHeaders: careerParsed.diag.headers
    };

    const sigParts = [
      ctx.scopeKey,
      ctx.leagueName,
      activeCutoff,
      weeklyResult.totalHighs,
      weeklyResult.totalLows,
      teams.map(t =>
        `${t.key}:${t.regW}-${t.regL}:${t.h2hW ?? 'x'}-${t.h2hL ?? 'x'}:${t.ppg}:${t.wae}:${t.eff}:${t.titles}:${t.totalPOApps}:${t.avgRank}:${t.weeklyHighs}/${t.weeklyLows}`
      ).join('|')
    ];

    return {
      ctx,
      careerTable: careerFound.table,
      teams,
      hasH2H: Boolean(h2hFound),
      hasPlacements: placements.rows.length > 0,
      activeCutoff,
      cutoffOverride,
      autoCutoff: cutoffInfo.primaryCutoff,
      hasCompletedSeasons: teams.some(t => t.completeSeasons > 0),
      diag,
      dataSig: sigParts.join('##')
    };
  }

  function scoreModel(model, weights) {
    const teams = model.teams;
    const ppgs = teams.map(t => t.ppg).filter(v => v !== null);
    const ppgMean = mean(ppgs), ppgStd = stdDev(ppgs);

    const effs = teams.map(t => t.eff).filter(v => v !== null);
    const effMean = mean(effs), effStd = stdDev(effs);

    const maxAbsWAE = Math.max(1, ...teams.map(t => Math.abs(t.wae || 0)));
    const maxSeasons = Math.max(1, ...teams.map(t => t.seasonsPlayed));
    const maxGames = Math.max(1, ...teams.map(t => t.eligibleGames));
    const maxPOW = Math.max(1, ...teams.map(t => t.estPOW));
    const maxTitlePts = Math.max(1, ...teams.map(t => t.titles * 1.0 + t.runnerUps * 0.5 + t.thirds * 0.25));

    // If a league has zero completed seasons yet, redistribute Titles weight cleanly across active pillars
    const effWeights = { ...weights };
    if (!model.hasCompletedSeasons) effWeights.titles = 0;
    const wSum = Object.values(effWeights).reduce((s, v) => s + Number(v), 0) || 1;

    const scored = teams.map(t => {
      // 1. Championships & Podiums (rate per completed season + slight count edge)
      const podiumPts = t.titles * 1.0 + t.runnerUps * 0.5 + t.thirds * 0.25;
      const podiumRate = t.completeSeasons > 0 ? clamp(podiumPts / t.completeSeasons, 0, 1) : 0;
      const cTitles = model.hasCompletedSeasons
        ? clamp(podiumRate * 0.72 + (podiumPts / maxTitlePts) * 0.28, 0, 1)
        : 0;

      // 2. Overall Win % (excludes consolation games, mildly smoothed with K=6 pseudo-games)
      const smoothWin = (t.eligibleW + t.eligibleT * 0.5 + 3) / (t.eligibleGames + 6);
      const cRecord = clamp((smoothWin - 0.25) / 0.50, 0, 1);

      // 3. Scoring Power (PPG z-score relative to league)
      const ppgZ = t.ppg !== null ? (t.ppg - ppgMean) / ppgStd : 0;
      const cScoring = clamp(0.5 + ppgZ * 0.30, 0, 1);

      // 4. Final Placements (avg finish percentile; falls back gently to live regular season rank)
      let cPlacements = 0.5;
      if (t.avgFinishPct !== null) cPlacements = t.avgFinishPct;
      else if (t.liveFinishPct !== null) cPlacements = t.liveFinishPct * 0.9;

      // 5. Playoff Performance (strictly playoff seasons & playoff-only W-L)
      const poAppRate = clamp(t.totalPOApps / t.seasonsPlayed, 0, 1);
      const poG = t.estPOW + t.estPOL + t.estPOT;
      const poWinRate = poG > 0 ? (t.estPOW + t.estPOT * 0.5) / poG : 0;
      const poVol = t.estPOW / maxPOW;
      const cPlayoffs = t.totalPOApps === 0
        ? 0
        : clamp(poAppRate * 0.55 + (poG > 0 ? (poWinRate * 0.55 + poVol * 0.45) : 0.25) * 0.45, 0, 1);

      // 6. Extras (Low-impact: Records 40%, Manager Efficiency 35%, Luck 25%)
      const effZ = t.eff !== null ? (t.eff - effMean) / effStd : 0;
      const cEff = clamp(0.5 + effZ * 0.26, 0, 1);
      const cLuck = clamp(0.5 + (-t.wae / maxAbsWAE) * 0.38, 0, 1); // negative WAE = unlucky => tiny boost
      const recRaw = t.recordDelta + (t.weeklyHighs * 0.18) - (t.weeklyLows * 0.12);
      const cRecords = clamp(0.5 + recRaw * 0.22, 0, 1);
      const cExtras = clamp(cEff * 0.35 + cLuck * 0.25 + cRecords * 0.40, 0, 1);

      // 7. Tenure / Volume (gentle longevity credit)
      const cTenure = clamp((t.seasonsPlayed / maxSeasons) * 0.6 + (t.eligibleGames / maxGames) * 0.4, 0, 1);

      const pillars = {
        titles: cTitles,
        record: cRecord,
        scoring: cScoring,
        placements: cPlacements,
        playoffs: cPlayoffs,
        extras: cExtras,
        tenure: cTenure
      };

      const contrib = {};
      let rawSum = 0;
      for (const p of PILLAR_META) {
        const val = (pillars[p.key] * effWeights[p.key] / wSum) * 100;
        contrib[p.key] = val;
        rawSum += val;
      }

      const score = Math.round(clamp(rawSum, 0, 100) * 10) / 10;
      return {
        ...t,
        legacy: {
          score,
          pillars,
          contrib,
          effSub: { eff: cEff, luck: cLuck, records: cRecords },
          tier: getTier(score)
        }
      };
    });

    scored.sort((a, b) => b.legacy.score - a.legacy.score || (b.ppg || 0) - (a.ppg || 0));
    return { scored, effWeights, wSum };
  }

  function getTier(score) {
    if (score >= 82) return { label: 'Dynasty', cls: 'ffwls-badge-amber' };
    if (score >= 68) return { label: 'Inner Circle', cls: 'ffwls-badge-pink' };
    if (score >= 54) return { label: 'Contender', cls: 'ffwls-badge-green' };
    if (score >= 40) return { label: 'Established', cls: 'ffwls-badge-blue' };
    return { label: 'Rebuilding', cls: 'ffwls-badge-slate' };
  }

  function poExplanation(t) {
    if (t.poSource === 'exact-all-po') return 'All extra H2H games occurred in playoff seasons.';
    if (t.poSource === 'consolation-excluded') return `Excluded ${fmtRec(t.rawExtraW, t.rawExtraL, t.rawExtraT)} consolation record (0 playoff appearances).`;
    if (t.poSource === 'bracket-filtered') return `Reconstructed from completed playoff bracket; excluded remaining consolation games from ${fmtRec(t.rawExtraW, t.rawExtraL, t.rawExtraT)} extra H2H.`;
    if (t.poSource === 'mixed-est') return `Completed bracket W-L locked + live playoff share of remaining ${fmtRec(t.rawExtraW, t.rawExtraL, t.rawExtraT)} extra H2H games.`;
    return t.totalPOApps > 0 ? 'Estimated from completed playoff bracket placement.' : 'No playoff games recorded.';
  }

  /* -----------------------------------------------------------------------
   * Container Selection & Rendering (Always Very Bottom of Page)
   * ----------------------------------------------------------------------- */
  function findBottomContainer(careerTable) {
    const main = careerTable.closest('main');
    if (main) return main;
    let node = careerTable.parentElement;
    let best = node;
    while (node && node !== document.body) {
      if (node.querySelectorAll('table').length >= 2) best = node;
      const disp = window.getComputedStyle(node).display;
      if (disp === 'flex' && window.getComputedStyle(node).flexDirection === 'row') break;
      node = node.parentElement;
    }
    return best || document.body;
  }

  function ensureRootMounted(container) {
    let root = document.getElementById(ROOT_ID);
    if (!root) {
      root = document.createElement('section');
      root.id = ROOT_ID;
      root.setAttribute('aria-label', 'Legacy Score');
    }
    if (root.parentElement !== container || container.lastElementChild !== root) {
      container.appendChild(root);
    }
    root.setAttribute('data-ffwls-theme', detectTheme(container));
    return root;
  }

  function removeRoot() {
    const root = document.getElementById(ROOT_ID);
    if (root) root.remove();
    STATE.lastDataSig = null;
  }

  function renderFullCard(model) {
    ensureStyles();
    const container = findBottomContainer(model.careerTable);
    const root = ensureRootMounted(container);
    const { scored, effWeights, wSum } = scoreModel(model, STATE.weights);

    const ctx = model.ctx;
    const d = model.diag;
    const scopeText = `${ctx.platform.toUpperCase()} • ${ctx.leagueName} • ${ctx.seasonLabel}`;
    const yearsTxt = d.placementYears.length ? `: ${d.placementYears.join(', ')}` : '';
    const diagLine = `Detected: Standings (${d.standingsCount}) • Placements (${d.placementsMatched}/${d.standingsCount}${yearsTxt}) • H2H (${d.h2hMatched}) • Luck (${d.waeParsedCount}/${d.standingsCount}: ${d.waeHeader}) • Wk High/Low (${d.weeklyHighs}/${d.weeklyLows})`;
    const diagTitle = `Standings headers: [${d.standingsHeaders.join(', ')}] | Luck source: ${d.waeSource} | Eff: ${d.effParsedCount}/${d.standingsCount} (${d.effHeader}) | Placements source: ${d.placementsSource} | Weekly source: ${d.weeklySource}`;

    root.innerHTML = `
      <div class="ffwls-card">
        <div class="ffwls-header">
          <div>
            <div class="ffwls-title-row">
              <h2 class="ffwls-title">Legacy Score</h2>
              <span class="ffwls-badge ffwls-badge-amber">0–100</span>
              <span class="ffwls-badge ffwls-badge-blue" title="Scoped strictly to this league and season filter">${esc(scopeText)}</span>
            </div>
            <p class="ffwls-subtitle">
              Weighted on per-game/per-season averages, podiums, and playoff-only performance (consolation excluded). Click any manager for the exact breakdown.
            </p>
          </div>
          <div class="ffwls-actions">
            <span id="ffwls-toast" class="ffwls-toast"></span>
            <select id="ffwls-cutoff" class="ffwls-select" title="Playoff bracket size used to separate playoff vs consolation games">
              <option value="auto" ${model.cutoffOverride === 'auto' ? 'selected' : ''}>PO Field: Auto (${model.autoCutoff})</option>
              <option value="4" ${model.cutoffOverride === 4 ? 'selected' : ''}>PO Field: 4 Teams</option>
              <option value="6" ${model.cutoffOverride === 6 ? 'selected' : ''}>PO Field: 6 Teams</option>
              <option value="8" ${model.cutoffOverride === 8 ? 'selected' : ''}>PO Field: 8 Teams</option>
            </select>
            <button id="ffwls-toggle-settings" class="ffwls-btn" type="button">⚙ Weights</button>
            <button id="ffwls-copy-btn" class="ffwls-btn ffwls-btn-primary" type="button">Copy Rankings</button>
          </div>
        </div>

        <div id="ffwls-settings-panel" class="ffwls-settings" style="display:${STATE.showSettings ? 'block' : 'none'};">
          <div class="ffwls-presets">
            <div style="font-size:0.78rem;font-weight:700;color:var(--ls-sub);">Customize Formula Weights (auto-normalized to 100%)</div>
            <div class="ffwls-actions">
              <button class="ffwls-btn" data-preset="balanced" type="button">Balanced</button>
              <button class="ffwls-btn" data-preset="rings" type="button">Ring Chaser</button>
              <button class="ffwls-btn" data-preset="averages" type="button">Pure Averages</button>
              <button class="ffwls-btn" data-preset="points" type="button">Points King</button>
            </div>
          </div>
          <div class="ffwls-slider-grid">
            ${PILLAR_META.map(p => `
              <div>
                <div class="ffwls-slider-label">
                  <span><span class="ffwls-dot" style="background:${p.color};"></span>${esc(p.label)}</span>
                  <strong data-wlabel="${p.key}">${Math.round((effWeights[p.key] / wSum) * 100)}%</strong>
                </div>
                <input class="ffwls-range" type="range" min="0" max="50" value="${STATE.weights[p.key]}" data-wkey="${p.key}" ${!model.hasCompletedSeasons && p.key === 'titles' ? 'disabled' : ''} />
              </div>
            `).join('')}
          </div>
          <div style="font-size:0.72rem;color:var(--ls-muted);margin-top:10px;">
            Extras pillar split: <strong>40%</strong> Records • <strong>35%</strong> Manager Efficiency • <strong>25%</strong> Luck (WAE).
          </div>
        </div>

        <div class="ffwls-legend">
          ${PILLAR_META.map(p => `<span class="ffwls-legend-item"><span class="ffwls-dot" style="background:${p.color};"></span>${esc(p.short)} ${Math.round((effWeights[p.key] / wSum) * 100)}%</span>`).join('')}
        </div>

        <div id="ffwls-list" class="ffwls-list"></div>

        <div class="ffwls-footnote">
          <span title="${esc(diagTitle)}">${esc(diagLine)}</span>
          <span>Updates automatically whenever FFWrapped refreshes.</span>
        </div>
      </div>
    `;

    renderListOnly(model, scored);
    bindCardEvents(model);
  }

  function renderListOnly(model, scored) {
    const listEl = document.getElementById('ffwls-list');
    if (!listEl) return;

    listEl.innerHTML = scored.map((t, idx) => {
      const rank = idx + 1;
      const rankCls = rank === 1 ? 'ffwls-rank-1' : rank === 2 ? 'ffwls-rank-2' : rank === 3 ? 'ffwls-rank-3' : '';
      const trophies = (t.titles ? '🏆'.repeat(Math.min(t.titles, 4)) + (t.titles > 4 ? `×${t.titles}` : '') : '')
        + (t.runnerUps ? `<span title="${t.runnerUps} Runner-Up">🥈${t.runnerUps > 1 ? t.runnerUps : ''}</span>` : '')
        + (t.thirds ? `<span title="${t.thirds} 3rd Place">🥉${t.thirds > 1 ? t.thirds : ''}</span>` : '');

      const poLabel = t.totalPOApps === 0
        ? '0 PO'
        : `PO ${fmtRec(t.estPOW, t.estPOL, t.estPOT)}${t.poSource === 'mixed-est' ? '*' : ''}`;
      const isExpanded = STATE.expandedTeamKey === t.key;

      return `
        <div class="ffwls-row" data-tkey="${esc(t.key)}">
          <div class="ffwls-row-top">
            <div class="ffwls-row-left">
              <span class="ffwls-rank ${rankCls}">#${rank}</span>
              <div class="ffwls-name-wrap">
                <div class="ffwls-name">
                  <span>${esc(t.name)}</span>
                  ${trophies}
                  <span class="ffwls-badge ${t.legacy.tier.cls}">${t.legacy.tier.label}</span>
                  ${t.seasonsPlayed === 1 ? '<span class="ffwls-badge ffwls-badge-slate">1 yr</span>' : ''}
                </div>
                <div class="ffwls-meta">
                  <span>Reg ${fmtRec(t.regW, t.regL, t.regT)}</span>
                  <span>•</span>
                  <span title="${esc(poExplanation(t))}">${esc(poLabel)}</span>
                  <span>•</span>
                  <span>${t.ppg !== null ? `${fmtNum(t.ppg, 2)} PPG` : '—'}</span>
                  <span>•</span>
                  <span>Avg ${t.avgRank !== null ? fmtNum(t.avgRank, 1) : (t.liveFinishPct !== null ? 'Live' : '—')}</span>
                  ${t.eff !== null ? `<span>•</span><span>${fmtNum(t.eff, 1)}% Eff</span>` : ''}
                </div>
              </div>
            </div>
            <div class="ffwls-score-wrap">
              <div class="ffwls-score">${fmtNum(t.legacy.score, 1)}</div>
              <div class="ffwls-score-lbl">Legacy</div>
            </div>
          </div>

          <div class="ffwls-bar" title="Pillar contributions toward 0–100 score">
            ${PILLAR_META.map(p => {
              const pts = t.legacy.contrib[p.key];
              return `<div class="ffwls-bar-seg" style="width:${Math.min(100, pts).toFixed(2)}%;background:${p.color};" title="${esc(p.label)}: +${fmtNum(pts, 1)} pts"></div>`;
            }).join('')}
          </div>

          ${isExpanded ? `
            <div class="ffwls-detail">
              <div class="ffwls-detail-grid">
                ${PILLAR_META.map(p => `
                  <div class="ffwls-mini-box">
                    <div class="ffwls-mini-label"><span class="ffwls-dot" style="background:${p.color};"></span>${esc(p.short)}</div>
                    <div class="ffwls-mini-val">${Math.round(t.legacy.pillars[p.key] * 100)} / 100 <span style="color:var(--ls-muted);font-weight:600;font-size:0.75rem;">(+${fmtNum(t.legacy.contrib[p.key], 1)})</span></div>
                  </div>
                `).join('')}
              </div>
              <div style="line-height:1.55;">
                <strong>Playoff Isolation:</strong> ${esc(poExplanation(t))}
                ${t.h2hW !== null ? ` (Total H2H: ${fmtRec(t.h2hW, t.h2hL, t.h2hT)} − Reg: ${fmtRec(t.regW, t.regL, t.regT)} = ${fmtRec(t.rawExtraW, t.rawExtraL, t.rawExtraT)} extra.)` : ''}
                <br/>
                <strong>Extras Breakdown (40% Rec / 35% Eff / 25% Luck):</strong>
                ${t.eff !== null ? `Eff: ${fmtNum(t.eff, 1)}% (${Math.round(t.legacy.effSub.eff * 100)}/100) • ` : ''}
                WAE (Luck): ${t.wae >= 0 ? '+' : ''}${fmtNum(t.wae, 2)} • Top-10 Wk Highs: ${t.weeklyHighs} • Top-10 Wk Lows: ${t.weeklyLows}
                ${t.recordNotes.length ? ` • Records: ${esc(t.recordNotes.join(', '))}` : ''}
                ${t.titleYears.length ? `<br/><strong>Championship Years:</strong> ${t.titleYears.join(', ')}` : ''}
              </div>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.ffwls-row').forEach(row => {
      row.addEventListener('click', () => {
        const k = row.getAttribute('data-tkey');
        STATE.expandedTeamKey = STATE.expandedTeamKey === k ? null : k;
        renderListOnly(model, scored);
      });
    });
  }

  function refreshScoresInPlace(model) {
    const { scored, effWeights, wSum } = scoreModel(model, STATE.weights);
    PILLAR_META.forEach(p => {
      const lbl = document.querySelector(`#${ROOT_ID} [data-wlabel="${p.key}"]`);
      if (lbl) lbl.textContent = `${Math.round((effWeights[p.key] / wSum) * 100)}%`;
    });
    const legend = document.querySelector(`#${ROOT_ID} .ffwls-legend`);
    if (legend) {
      legend.innerHTML = PILLAR_META.map(p => `<span class="ffwls-legend-item"><span class="ffwls-dot" style="background:${p.color};"></span>${esc(p.short)} ${Math.round((effWeights[p.key] / wSum) * 100)}%</span>`).join('');
    }
    renderListOnly(model, scored);
  }

  function showToast(msg) {
    const el = document.getElementById('ffwls-toast');
    if (!el) return;
    el.textContent = msg;
    clearTimeout(STATE.toastTimer);
    STATE.toastTimer = setTimeout(() => { if (el) el.textContent = ''; }, 2400);
  }

  function bindCardEvents(model) {
    const toggleBtn = document.getElementById('ffwls-toggle-settings');
    const panel = document.getElementById('ffwls-settings-panel');
    if (toggleBtn && panel) {
      toggleBtn.addEventListener('click', () => {
        STATE.showSettings = !STATE.showSettings;
        panel.style.display = STATE.showSettings ? 'block' : 'none';
      });
    }

    const cutoffSel = document.getElementById('ffwls-cutoff');
    if (cutoffSel) {
      cutoffSel.addEventListener('change', () => {
        saveCutoffOverride(model.ctx.leagueKey, cutoffSel.value);
        STATE.lastDataSig = null;
        runUpdate(true);
      });
    }

    document.querySelectorAll(`#${ROOT_ID} [data-preset]`).forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-preset');
        if (!PRESETS[key]) return;
        STATE.weights = { ...PRESETS[key] };
        saveWeights();
        document.querySelectorAll(`#${ROOT_ID} [data-wkey]`).forEach(inp => {
          inp.value = STATE.weights[inp.getAttribute('data-wkey')];
        });
        refreshScoresInPlace(model);
      });
    });

    document.querySelectorAll(`#${ROOT_ID} [data-wkey]`).forEach(inp => {
      inp.addEventListener('input', () => {
        const k = inp.getAttribute('data-wkey');
        STATE.weights[k] = Number(inp.value);
        saveWeights();
        refreshScoresInPlace(model);
      });
    });

    const copyBtn = document.getElementById('ffwls-copy-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        const { scored } = scoreModel(model, STATE.weights);
        const lines = [
          `👑 Legacy Score Rankings (${model.ctx.leagueName} | ${model.ctx.seasonLabel})`,
          ...scored.map((t, i) => {
            const rings = t.titles ? ` ${'🏆'.repeat(t.titles)}` : '';
            const poStr = t.totalPOApps > 0 ? `PO ${fmtRec(t.estPOW, t.estPOL, t.estPOT)}` : '0 PO';
            return `${i + 1}. ${t.name}${rings} — ${fmtNum(t.legacy.score, 1)} (${fmtRec(t.regW, t.regL, t.regT)}, ${poStr}, ${fmtNum(t.ppg, 1)} PPG)`;
          })
        ];
        copyToClipboard(lines.join('\n')).then(() => showToast('Copied!'));
      });
    }
  }

  /* -----------------------------------------------------------------------
   * SPA Watcher (Handles Tab Switches, Season Changes & Async Loads)
   * ----------------------------------------------------------------------- */
  function runUpdate(force = false) {
    const ctx = getPageContext();
    const isHistoryPage = !ctx.viewParam || ctx.viewParam === 'league-history';
    const isRecordsOrHasTable = !ctx.historySection || ctx.historySection === 'records';

    if (!isHistoryPage || !isRecordsOrHasTable) {
      const hasCareer = Boolean(findCareerStandingsTable(Array.from(document.querySelectorAll('table')).filter(t => !t.closest(`#${ROOT_ID}`))));
      if (!hasCareer) {
        removeRoot();
        return;
      }
    }

    const model = buildModel(ctx);
    if (!model) {
      removeRoot();
      return;
    }

    const existingRoot = document.getElementById(ROOT_ID);
    const container = findBottomContainer(model.careerTable);
    const stillAtBottom = existingRoot && existingRoot.parentElement === container && container.lastElementChild === existingRoot;

    if (!force && model.dataSig === STATE.lastDataSig && stillAtBottom) {
      existingRoot.setAttribute('data-ffwls-theme', detectTheme(container));
      return;
    }

    STATE.lastDataSig = model.dataSig;
    STATE.lastModel = model;
    renderFullCard(model);
  }

  function scheduleUpdate(delay = 200) {
    clearTimeout(STATE.debounceTimer);
    STATE.debounceTimer = setTimeout(() => runUpdate(false), delay);
  }

  function init() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', init, { once: true });
      return;
    }

    const observer = new MutationObserver(mutations => {
      const relevant = mutations.some(m => {
        const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        return !(target && target.closest && target.closest(`#${ROOT_ID}`));
      });
      if (relevant) scheduleUpdate(220);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    window.addEventListener('popstate', () => scheduleUpdate(150));
    setInterval(() => {
      if (location.href !== STATE.lastUrl) {
        STATE.lastUrl = location.href;
        STATE.expandedTeamKey = null;
        scheduleUpdate(200);
      }
    }, 500);

    runUpdate(false);
  }

  init();
})();