/**
 * foreman-report-card.js - Foreman Safety Report Card & Dossier Book Engine
 *
 * Replaces the legacy single-week Foreman Tailgate sheet with a Foreman-first
 * Report Card Book supporting:
 * - Fiscal Year (Oct 1 – Sep 30, default) and Calendar Year (Jan 1 – Dec 31) views
 * - Accurate workday-weighted JHA, Weekly Safety, and Monthly Inspection percentages
 *   (mutually exclusive % On-Time / % Late / % Missing summing to 100%, plus % Submitted)
 * - Monthly Inspection 4-consecutive-weeks qualification threshold and 1st-week-of-next-month
 *   (through the 7th) on-time grace window calculated against Monthly Checklist Log
 * - Split-shift sub-crew roll-up (e.g., "040-26 (Fri-Sat)" -> "040-26") and canonical foreman
 *   name normalization via EmployeeNameResolver
 * - Page 1: Foreman Cover Page (YTD totals, weighted report card, YTD Site Audits & Incidents,
 *   clickable Job Index)
 * - Page 2: Deduplicated Current State Page for active foremen (all 9 equipment tables +
 *   60-day expiring certifications across all active crew members, deduplicated across multi-job foremen)
 * - Pages 3..N: Individual Job Report Cards (Active -> On Hold -> Completed) with inline
 *   Job Tracking status management (Active / On Hold / Completed)
 * - Dossier-style book paging (floating chevrons, header/footer nav, page jump menu, keyboard
 *   arrows, touch swipe, 3D page-turn animations)
 * - Multi-scope Print & Electron printToPDF export (Current Page, Full Foreman Packet, All Foremen)
 */

class ForemanReportCardEngine {
  constructor(db) {
    this._db = db;
    this.periodMode = 'fiscal'; // 'fiscal' | 'calendar'
    this.selectedYear = null;   // numeric FY (e.g. 2027) or CY (e.g. 2026)
    this.selectedForeman = '';  // canonical foreman name
    this.viewMode = 'cards';    // 'cards' (overview grid) | 'book' (detail report card book)
    this.roleFilter = 'all';    // 'all' | 'current' | 'former_role' | 'previous'
    this.searchQuery = '';      // cards grid live filter (foreman name / job # / city)
    this.cardSortBy = 'role';   // 'role' | 'name' | 'jha_asc' | 'jha_desc' | 'days_desc'
    this.currentPageIndex = 0;
    this.statusFilters = {
      Active: true,
      'On Hold': true,
      Completed: true
    };
    this.includeExcludedJobs = false;
    this.cachedModel = null;
    this._listenersInitialized = false;
    this._isAnimatingTurn = false;
    this._turnToken = 0;
    this._turnTimers = [];
    this._lastBookForeman = '';
    this._lastBookPrintScope = 'foreman';
    this._autoSwitchedPrintScope = false;
    this._eqAuditsLoadTriggered = false;

    if (typeof window !== 'undefined') {
      window.foremanReportCardEngine = this;
    }
  }

  get db() {
    return this._db || (typeof window !== 'undefined' ? window.localDB : null);
  }

  set db(val) {
    this._db = val;
  }

  cancelPendingPageTurn() {
    this._turnToken++;
    if (Array.isArray(this._turnTimers) && this._turnTimers.length > 0) {
      this._turnTimers.forEach(id => clearTimeout(id));
      this._turnTimers = [];
    }
    this._isAnimatingTurn = false;
  }

  init() {
    this.initBookNavigationListeners();
    if (this.db && typeof this.db.subscribe === 'function') {
      this.db.subscribe(() => {
        this.cancelPendingPageTurn();
        this.cachedModel = null;
        if (this.isWorkspaceVisible()) {
          this.renderWorkspace({ preservePage: true });
        }
      });
    }
  }

  isWorkspaceVisible() {
    if (typeof document === 'undefined') return false;
    const view = document.getElementById('tailgate-generator-view');
    return Boolean(view && view.classList.contains('active'));
  }

  // =========================================================================
  // Date, String, Name & Normalization Helpers
  // =========================================================================

  escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  escapeJs(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  parseDate(val) {
    if (!val || val === 'N/A' || val === '—' || val === '-') return null;
    if (val instanceof Date) {
      return isNaN(val.getTime()) ? null : new Date(val.getFullYear(), val.getMonth(), val.getDate(), 12, 0, 0);
    }
    const s = String(val).trim();
    if (!s) return null;

    // ISO YYYY-MM-DD or YYYY-MM-DDTHH:mm...
    const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoMatch) {
      const y = parseInt(isoMatch[1], 10);
      const m = parseInt(isoMatch[2], 10) - 1;
      const d = parseInt(isoMatch[3], 10);
      const dt = new Date(y, m, d, 12, 0, 0);
      return isNaN(dt.getTime()) ? null : dt;
    }

    // US MM/DD/YYYY (with optional timestamp)
    const usMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (usMatch) {
      const m = parseInt(usMatch[1], 10) - 1;
      const d = parseInt(usMatch[2], 10);
      let y = parseInt(usMatch[3], 10);
      if (y < 100) y += 2000;
      const dt = new Date(y, m, d, 12, 0, 0);
      return isNaN(dt.getTime()) ? null : dt;
    }

    // Dash US MM-DD-YYYY
    const dashUs = s.match(/^(\d{1,2})-(\d{1,2})-(\d{2,4})$/);
    if (dashUs) {
      const m = parseInt(dashUs[1], 10) - 1;
      const d = parseInt(dashUs[2], 10);
      let y = parseInt(dashUs[3], 10);
      if (y < 100) y += 2000;
      const dt = new Date(y, m, d, 12, 0, 0);
      return isNaN(dt.getTime()) ? null : dt;
    }

    const parsed = new Date(s);
    if (isNaN(parsed.getTime())) return null;
    return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 12, 0, 0);
  }

  formatDateUs(dt) {
    if (!dt || !(dt instanceof Date) || isNaN(dt.getTime())) return '—';
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    const yyyy = dt.getFullYear();
    return `${mm}/${dd}/${yyyy}`;
  }

  formatShortDate(dt) {
    if (!dt || !(dt instanceof Date) || isNaN(dt.getTime())) return '—';
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  formatIsoDate(dt) {
    if (!dt || !(dt instanceof Date) || isNaN(dt.getTime())) return '';
    const yyyy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  dateKey(dt) {
    return this.formatIsoDate(dt);
  }

  monthKey(dt) {
    if (!dt || !(dt instanceof Date) || isNaN(dt.getTime())) return '';
    const yyyy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    return `${yyyy}-${mm}`;
  }

  formatMonthShort(mKey) {
    const [y, m] = String(mKey || '').split('-').map(Number);
    if (!y || !m) return mKey;
    const dt = new Date(y, m - 1, 15, 12, 0, 0);
    return dt.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
  }

  getBaseJobNumber(raw) {
    if (!raw) return '';
    let s = String(raw).trim();
    if (!s) return '';
    // Strip leading "Job #" / "Crew "
    s = s.replace(/^(?:job\s*#?\s*|crew\s+)/i, '').trim();
    // Strip split-shift parenthetical or dash sub-crew suffix: "040-26 (Fri-Sat)" -> "040-26"
    s = s.replace(/\s*\([^)]*\)\s*$/g, '').trim();
    s = s.replace(/\s+-\s+.*$/g, '').trim();
    // Strip employee rank suffix: "022-27.1" -> "022-27"
    s = s.replace(/\.\d+.*$/, '').trim();
    return s;
  }

  isExcludedJob(baseJob) {
    if (!baseJob) return true;
    const lower = baseJob.toLowerCase();
    if (lower === 'job number' || lower === 'job #' || lower === 'crew' || lower === 'status') return true;
    if (this.includeExcludedJobs) return false;
    // Exclude 000- (Vacation/Unassigned placeholder) and 002- (Lost/Destroyed/Testing),
    // but KEEP 005- (Office/Shop/Management — e.g. Sydney Wade 005-27) since Weekly Safety is tracked!
    return /^(000|002)-/i.test(baseJob) || lower === '000' || lower === '002';
  }

  isNonForemanLabel(name) {
    if (!name) return true;
    const s = String(name).trim().toLowerCase();
    if (!s || s.length < 2) return true;
    if (/^\d+(?:-\d+)?(?:\.\d+)?$/.test(s)) return true; // Job number mistakenly placed in Foreman column
    const blockedExact = new Set([
      'n/a', 'na', 'none', 'unknown', 'unassigned', 'tbd', 'open', 'vacant', 'null', 'undefined',
      'no work', 'no crew', 'complete', 'completed', 'done', 'closed', 'on hold', 'hold',
      'pending', 'pending start', 'active', 'inactive', 'office', 'shop', 'yard', 'warehouse',
      'lost', 'on shelf', 'in testing', 'destroyed', 'failed', 'vacation', 'leave', 'light duty',
      'previous employee', 'foreman', 'crew lead', 'lead'
    ]);
    if (blockedExact.has(s)) return true;
    if (/\b(no work|shoe fly|complete|completed|on hold|pending|unassigned|vacant|tbd|on shelf|in testing|previous employee)\b/i.test(s)) {
      return true;
    }
    return false;
  }

  normalizeJobStatus(rawStatus) {
    const s = String(rawStatus || '').trim().toLowerCase();
    if (!s || s === 'active' || s === 'open' || s === 'in progress') return 'Active';
    if (s === 'on hold' || s === 'hold' || s === 'paused') return 'On Hold';
    if (s === 'completed' || s === 'complete' || s === 'closed' || s === 'finished') return 'Completed';
    if (s === 'pending start' || s === 'pending' || s === 'scheduled') return 'Pending Start';
    return String(rawStatus).trim();
  }

  buildEmployeeAliasLookup() {
    const aliasMap = new Map(); // normalized -> canonicalName

    const register = (key, canonical) => {
      const k = String(key || '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (k && !aliasMap.has(k)) aliasMap.set(k, canonical);
    };

    const commonNicknames = {
      matthew: ['matt'],
      benjamin: ['ben'],
      christian: ['chris'],
      christopher: ['chris'],
      james: ['jim', 'jimmy'],
      jimmy: ['jim', 'james'],
      joshua: ['josh'],
      nicholas: ['nick'],
      michael: ['mike'],
      robert: ['rob', 'bob', 'bobby'],
      william: ['will', 'bill', 'billy'],
      joseph: ['joe'],
      anthony: ['tony'],
      daniel: ['dan', 'danny'],
      jonathan: ['jon'],
      timothy: ['tim'],
      thomas: ['tom', 'tommy'],
      david: ['dave'],
      zachary: ['zach', 'zack'],
      andrew: ['andy', 'drew'],
      sydney: ['syd']
    };

    const registerNameAndNicknames = (canonical, altRaw = '') => {
      if (!canonical) return;
      register(canonical, canonical);
      const noHyphen = canonical.replace(/[-_]+/g, ' ');
      register(noHyphen, canonical);

      if (altRaw) {
        altRaw.split(/[;,/]+/).forEach(a => register(a, canonical));
      }

      const parts = canonical.split(/\s+/);
      if (parts.length >= 2) {
        const first = parts[0].toLowerCase();
        const rest = parts.slice(1).join(' ');
        if (commonNicknames[first]) {
          commonNicknames[first].forEach(nick => register(`${nick} ${rest}`, canonical));
        }
        // Also handle 3-part names like "Jimmy James Bailey" -> "Jimmy Bailey" / "James Bailey"
        if (parts.length === 3) {
          register(`${parts[0]} ${parts[2]}`, canonical);
          register(`${parts[1]} ${parts[2]}`, canonical);
        }
      }
    };

    const empTable = this.db ? this.db.getTable('employees') : null;
    if (empTable && Array.isArray(empTable.rows)) {
      empTable.rows.forEach(r => {
        const canonical = String(r['Employee Name'] || r['Name'] || '').trim();
        if (!canonical) return;
        const altRaw = String(
          r['Alternate Names'] || r['Alternative Names'] || r['Alt Names'] || r['AKA'] || ''
        ).trim();
        registerNameAndNicknames(canonical, altRaw);
      });
    }

    // Also register former employees (after active employees so active names win ties)
    ['previous_employees', 'employee_history'].forEach(tblKey => {
      const tbl = this.db ? this.db.getTable(tblKey) : null;
      if (!tbl || !Array.isArray(tbl.rows)) return;
      tbl.rows.forEach(r => {
        const canonical = String(r['Employee Name'] || r['Name'] || '').trim();
        if (!canonical || this.isNonForemanLabel(canonical)) return;
        const altRaw = String(
          r['Alternate Names'] || r['Alternative Names'] || r['Alt Names'] || r['AKA'] || ''
        ).trim();
        registerNameAndNicknames(canonical, altRaw);
      });
    });

    return aliasMap;
  }

  resolveCanonicalName(rawName, fallbackAliasMap = null) {
    if (!rawName) return '';
    const cleaned = String(rawName)
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned === '—' || cleaned === '-' || cleaned.toLowerCase() === 'unknown' || cleaned.toLowerCase() === 'unassigned') {
      return '';
    }

    if (typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.getCanonicalName === 'function') {
      const resolved = window.employeeResolver.getCanonicalName(cleaned);
      if (resolved && resolved !== cleaned) return resolved;
      // Still check fallback map for common nickname variants if resolver returned raw or empty
      if (fallbackAliasMap) {
        const hit = fallbackAliasMap.get(String(resolved || cleaned).toLowerCase());
        if (hit) return hit;
      }
      return resolved || cleaned;
    }

    if (fallbackAliasMap) {
      const hit = fallbackAliasMap.get(cleaned.toLowerCase());
      if (hit) return hit;
    }

    return cleaned;
  }

  getFyAliasMap() {
    let aliasMap = {};
    try {
      const snap = (this.db && typeof this.db.getSnapshot === 'function')
        ? this.db.getSnapshot()
        : this.db?.snapshot;
      if (snap?.configs?.FY_TRANSITION_ALIAS_MAP && typeof snap.configs.FY_TRANSITION_ALIAS_MAP === 'object') {
        Object.assign(aliasMap, snap.configs.FY_TRANSITION_ALIAS_MAP);
      }
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('FY_TRANSITION_ALIAS_MAP');
        if (raw) Object.assign(aliasMap, JSON.parse(raw));
      }
    } catch (e) {}
    return aliasMap;
  }

  /**
   * Strips "No JHA <date(s)>" submission-absence clauses so EcoOnline Field iD
   * is strictly a JHA Quality metric (App Safety Compliance always wins on missing JHAs).
   */
  parseJhaFailureComments(rawComments, refDate = null) {
    const raw = String(rawComments || '').replace(/\s+/g, ' ').trim();
    if (!raw) {
      return { rawComments: '', qualityComments: '', hasQualityIssue: false, categories: [], affectedDates: [] };
    }

    let stripped = raw.replace(
      /(?:^|[\s,;.-]+)(?:no|missing)\s+jha'?s?(?:\s+(?:submitted|received|turned\s+in|on|for))?(?:\s*(?:[:\-]\s*)?(?:(?:and|&)\s+)?\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?(?:\s*(?:,|&|and|\-|to)\s*\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)*)?(?:\s*\([^)]*\))?(?=\s*(?:$|[,;.]|\b(?:no\s+(?:job|site|photo|pic|paperwork|sign|tailgate|ems)|crew|missing|incomplete|hazard|ppe|signature|sign|blank|wrong|did|not|only|need|please|identify|photo|paperwork)\b|[A-Z]))/gi,
      ' '
    );
    stripped = stripped
      .replace(/^[,;:\-\s]+/, '')
      .replace(/[,;:\-\s]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();

    const hasQualityIssue = stripped.length > 0;
    const categories = [];
    const addCat = (lbl) => { if (!categories.includes(lbl)) categories.push(lbl); };

    if (hasQualityIssue) {
      if (/photo|pic(?:ture)?|image/i.test(stripped)) addCat('Missing Photo');
      if (/paperwork|attach|pdf|upload|doc(?:ument)?/i.test(stripped)) addCat('Missing Paperwork');
      if (/dut(?:y|ies)|position|role|crew\s+member/i.test(stripped)) addCat('Crew Duties');
      if (/sign(?:ature|ed|ing)?|initial/i.test(stripped)) addCat('Missing Signature');
      if (/\bems\b|emergency|ph(?:one)?\s*#/i.test(stripped)) addCat('Missing EMS Info');
      if (/hazard|control|mitigat|ppe|tailgate|brief|incomplete|blank|detail|identify/i.test(stripped) && categories.length === 0) {
        addCat('Incomplete / Quality');
      }
      if (categories.length === 0) addCat('Quality Issue');
    } else {
      addCat('No JHA Only');
    }

    const affectedDates = [];
    if (hasQualityIssue) {
      const refDt = refDate instanceof Date && !isNaN(refDate.getTime()) ? refDate : new Date();
      const baseYear = refDt.getFullYear();
      const refMonth = refDt.getMonth() + 1;
      const dateRe = /\b(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?\b/g;
      let dm;
      while ((dm = dateRe.exec(stripped)) !== null) {
        const mm = parseInt(dm[1], 10);
        const dd = parseInt(dm[2], 10);
        if (mm < 1 || mm > 12 || dd < 1 || dd > 31) continue;
        let yy = baseYear;
        if (dm[3]) {
          yy = parseInt(dm[3], 10);
          if (yy < 100) yy += 2000;
        } else {
          if (refMonth === 1 && mm === 12) yy = baseYear - 1;
          else if (refMonth === 12 && mm === 1) yy = baseYear + 1;
        }
        const fmt = `${String(mm).padStart(2, '0')}/${String(dd).padStart(2, '0')}/${yy}`;
        if (!affectedDates.includes(fmt)) affectedDates.push(fmt);
      }
    }

    return { rawComments: raw, qualityComments: stripped, hasQualityIssue, categories, affectedDates };
  }

  // =========================================================================
  // Period Calculation (Fiscal Year Oct 1–Sep 30 Default, Calendar Year Option)
  // =========================================================================

  getCurrentFiscalYear(refDate = new Date()) {
    const m = refDate.getMonth(); // 0=Jan .. 9=Oct
    const y = refDate.getFullYear();
    return m >= 9 ? y + 1 : y;
  }

  getPeriodBounds(periodMode = this.periodMode, yearNum = this.selectedYear, refDate = new Date()) {
    const today = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate(), 12, 0, 0);
    const mode = periodMode === 'calendar' ? 'calendar' : 'fiscal';
    const yr = yearNum || (mode === 'fiscal' ? this.getCurrentFiscalYear(today) : today.getFullYear());

    let start, end, shortLabel, fullLabel, rangeStr;
    if (mode === 'fiscal') {
      start = new Date(yr - 1, 9, 1, 0, 0, 0, 0);        // Oct 1 of yr-1
      end = new Date(yr, 8, 30, 23, 59, 59, 999);       // Sep 30 of yr
      shortLabel = `FY${String(yr).slice(-2)}`;
      fullLabel = `Fiscal Year ${shortLabel}`;
      rangeStr = `Oct 1, ${yr - 1} – Sep 30, ${yr}`;
    } else {
      start = new Date(yr, 0, 1, 0, 0, 0, 0);           // Jan 1 of yr
      end = new Date(yr, 11, 31, 23, 59, 59, 999);      // Dec 31 of yr
      shortLabel = `CY ${yr}`;
      fullLabel = `Calendar Year ${yr}`;
      rangeStr = `Jan 1, ${yr} – Dec 31, ${yr}`;
    }

    const isYtd = today >= start && today <= end;
    const effectiveEnd = today < end ? today : end;
    const displayRangeStr = isYtd
      ? `${this.formatShortDate(start)} – ${this.formatShortDate(today)} (YTD)`
      : rangeStr;

    return {
      mode,
      year: yr,
      start,
      end,
      effectiveEnd,
      today,
      isYtd,
      shortLabel,
      fullLabel,
      rangeStr,
      displayRangeStr
    };
  }

  getAvailableYears(periodMode = this.periodMode, refDate = new Date()) {
    const mode = periodMode === 'calendar' ? 'calendar' : 'fiscal';
    const years = new Set();
    const curYr = mode === 'fiscal' ? this.getCurrentFiscalYear(refDate) : refDate.getFullYear();
    years.add(curYr);

    const addDate = (dt) => {
      if (!dt) return;
      if (mode === 'fiscal') {
        years.add(dt.getMonth() >= 9 ? dt.getFullYear() + 1 : dt.getFullYear());
      } else {
        years.add(dt.getFullYear());
      }
    };

    const scTable = this.db ? this.db.getTable('safety_compliance') : null;
    if (scTable && Array.isArray(scTable.rows)) {
      scTable.rows.forEach(r => {
        const ws = this.parseDate(r['Week Start'] || r['Week']);
        if (ws) {
          addDate(ws);
          // Also check Thursday of the week for boundary weeks (e.g. Sep 27 -> Oct 1)
          const mid = new Date(ws.getTime() + 4 * 86400000);
          addDate(mid);
        }
      });
    }

    const jtTable = this.db ? this.db.getTable('job_tracking') : null;
    if (jtTable && Array.isArray(jtTable.rows)) {
      jtTable.rows.forEach(r => {
        const st = this.parseDate(r['Start Date']);
        const en = this.parseDate(r['Actual End Date']);
        if (st) addDate(st);
        if (en) addDate(en);
      });
    }

    return Array.from(years)
      .filter(y => y >= 2022 && y <= curYr + 1)
      .sort((a, b) => b - a);
  }

  // =========================================================================
  // Compliance Cell Classification & Largest-Remainder Percentages
  // =========================================================================

  classifyDayCell(val) {
    const s = String(val || '').trim();
    if (!s || s === 'N/A' || s === '—' || s === '-') return 'na';
    const upper = s.toUpperCase();
    if (upper === 'DNW' || upper === '❌W' || s.includes('❌W')) return 'dnw';
    if (s.includes('🏖') || upper.includes('HOLIDAY')) return 'holiday';
    if (s.includes('⏰') || upper.includes('STALLED')) return 'late';
    if (s.includes('✅L') || /✅\s*L/i.test(s) || (s.includes('✅') && upper.includes('LATE'))) return 'late';
    if (s.includes('✅')) return 'onTime';
    if (s.includes('❌') && !s.includes('⏳')) return 'missing';
    if (s.includes('⏳')) return 'pending';
    return 'na';
  }

  classifyWeeklyCell(val) {
    const s = String(val || '').trim();
    if (!s || s === 'N/A' || s === '—' || s === '-') return 'na';
    const upper = s.toUpperCase();
    if (upper === 'DNW' || upper === '❌W' || s.includes('❌W')) return 'dnw';
    if (s.includes('⏰') || upper.includes('STALLED')) return 'late';
    if (s.includes('✅L') || /✅\s*L/i.test(s) || (s.includes('✅') && upper.includes('LATE'))) return 'late';
    if (s.includes('✅')) return 'onTime';
    if (s.includes('❌') && !s.includes('⏳')) return 'missing';
    if (s.includes('⏳')) return 'pending';
    return 'na';
  }

  // =========================================================================
  // Foreman Grading Engine (A, A-, B+, B, B-, C+, C, C-, D+, D, F)
  // =========================================================================

  getDefaultGradingWeights() {
    return {
      jhaWeight: 35,
      qualityWeight: 30,
      weeklyWeight: 20,
      monthlyWeight: 15,
      lateCreditPct: 65,
      minDaysForFullConfidence: 8
    };
  }

  getGradingWeights() {
    const defaults = this.getDefaultGradingWeights();
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('sa_frc_grading_weights');
        if (raw) {
          const parsed = JSON.parse(raw);
          const clamp = (v, min, max, fb) => {
            const n = Number(v);
            return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fb;
          };
          return {
            jhaWeight: clamp(parsed.jhaWeight, 0, 100, defaults.jhaWeight),
            qualityWeight: clamp(parsed.qualityWeight, 0, 100, defaults.qualityWeight),
            weeklyWeight: clamp(parsed.weeklyWeight, 0, 100, defaults.weeklyWeight),
            monthlyWeight: clamp(parsed.monthlyWeight, 0, 100, defaults.monthlyWeight),
            lateCreditPct: clamp(parsed.lateCreditPct, 0, 100, defaults.lateCreditPct),
            minDaysForFullConfidence: clamp(parsed.minDaysForFullConfidence, 1, 30, defaults.minDaysForFullConfidence)
          };
        }
      }
    } catch (e) {}
    return defaults;
  }

  saveGradingWeights(weights) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('sa_frc_grading_weights', JSON.stringify(weights));
      }
    } catch (e) {}
  }

  scoreToLetterGrade(score) {
    if (score === null || score === undefined || isNaN(score)) {
      return {
        letter: 'N/A',
        color: '#64748b',
        bg: '#f1f5f9',
        border: '#cbd5e1',
        darkBg: 'rgba(100,116,139,0.2)',
        darkText: '#cbd5e1',
        darkBorder: 'rgba(148,163,184,0.4)'
      };
    }
    const s = Math.round(score);
    if (s >= 93) return { letter: 'A',  color: '#15803d', bg: '#dcfce7', border: '#4ade80', darkBg: 'rgba(22,163,74,0.24)',  darkText: '#86efac', darkBorder: 'rgba(74,222,128,0.55)' };
    if (s >= 90) return { letter: 'A-', color: '#16a34a', bg: '#dcfce7', border: '#86efac', darkBg: 'rgba(22,163,74,0.20)',  darkText: '#86efac', darkBorder: 'rgba(74,222,128,0.45)' };
    if (s >= 87) return { letter: 'B+', color: '#0369a1', bg: '#e0f2fe', border: '#38bdf8', darkBg: 'rgba(14,165,233,0.22)', darkText: '#7dd3fc', darkBorder: 'rgba(56,189,248,0.55)' };
    if (s >= 83) return { letter: 'B',  color: '#1d4ed8', bg: '#dbeafe', border: '#60a5fa', darkBg: 'rgba(37,99,235,0.22)',  darkText: '#93c5fd', darkBorder: 'rgba(96,165,250,0.5)' };
    if (s >= 80) return { letter: 'B-', color: '#2563eb', bg: '#dbeafe', border: '#93c5fd', darkBg: 'rgba(37,99,235,0.18)',  darkText: '#93c5fd', darkBorder: 'rgba(96,165,250,0.4)' };
    if (s >= 77) return { letter: 'C+', color: '#b45309', bg: '#fef3c7', border: '#f59e0b', darkBg: 'rgba(245,158,11,0.22)', darkText: '#fde68a', darkBorder: 'rgba(251,191,36,0.55)' };
    if (s >= 73) return { letter: 'C',  color: '#b45309', bg: '#fef3c7', border: '#fcd34d', darkBg: 'rgba(245,158,11,0.18)', darkText: '#fde68a', darkBorder: 'rgba(251,191,36,0.45)' };
    if (s >= 70) return { letter: 'C-', color: '#a16207', bg: '#fef9c3', border: '#fde047', darkBg: 'rgba(234,179,8,0.18)',  darkText: '#fef08a', darkBorder: 'rgba(250,204,21,0.45)' };
    if (s >= 67) return { letter: 'D+', color: '#c2410c', bg: '#ffedd5', border: '#fb923c', darkBg: 'rgba(249,115,22,0.22)', darkText: '#fdba74', darkBorder: 'rgba(251,146,60,0.55)' };
    if (s >= 60) return { letter: 'D',  color: '#c2410c', bg: '#ffedd5', border: '#fdba74', darkBg: 'rgba(249,115,22,0.18)', darkText: '#fdba74', darkBorder: 'rgba(251,146,60,0.45)' };
    return { letter: 'F', color: '#b91c1c', bg: '#fee2e2', border: '#f87171', darkBg: 'rgba(220,38,38,0.24)', darkText: '#fca5a5', darkBorder: 'rgba(248,113,113,0.55)' };
  }

  /**
   * Computes weighted A–F Foreman/Job Grade across Daily JHA, Field iD JHA Quality,
   * Weekly Safety Meeting, and Monthly Inspection Checklist.
   * On-Time = 100%, Late = lateCreditPct (default 65%), Missing = 0%.
   * Dynamically renormalizes weights across applicable categories (e.g. Monthly Exempt or Weekly-Only).
   */
  computeForemanGrade({ ytdJha, jhaQuality, ytdWeekly, ytdMonthly, daysWorked = 0, weeklyExpected = 0 } = {}, weightsOverride = null) {
    const w = weightsOverride || this.getGradingWeights();
    const lateFactor = (w.lateCreditPct || 0) / 100;

    const scoreMetric = (m) => {
      if (!m || !m.expected || m.expected <= 0) return null;
      return ((m.onTime * 1.0 + m.late * lateFactor) / m.expected) * 100;
    };

    const jhaRaw = scoreMetric(ytdJha);
    const qualRaw = (jhaQuality && jhaQuality.evaluatedWeeks > 0 && jhaQuality.passRatePct !== null)
      ? jhaQuality.passRatePct
      : null;
    const wkRaw = scoreMetric(ytdWeekly);
    const moRaw = scoreMetric(ytdMonthly);

    const candidates = [
      {
        key: 'jha',
        label: 'Daily JHA',
        score: jhaRaw,
        weight: w.jhaWeight,
        detail: ytdJha && ytdJha.expected > 0
          ? `${ytdJha.onTime} OT · ${ytdJha.late} Late · ${ytdJha.missing} Miss`
          : 'N/A'
      },
      {
        key: 'quality',
        label: 'JHA Quality',
        score: qualRaw,
        weight: w.qualityWeight,
        detail: jhaQuality && jhaQuality.evaluatedWeeks > 0
          ? `${jhaQuality.passedWeeks}/${jhaQuality.evaluatedWeeks} clean (${jhaQuality.failedWeeks} fail${jhaQuality.failedWeeks === 1 ? '' : 's'})`
          : 'N/A'
      },
      {
        key: 'weekly',
        label: 'Weekly Mtg',
        score: wkRaw,
        weight: w.weeklyWeight,
        detail: ytdWeekly && ytdWeekly.expected > 0
          ? `${ytdWeekly.onTime} OT · ${ytdWeekly.late} Late · ${ytdWeekly.missing} Miss`
          : 'N/A'
      },
      {
        key: 'monthly',
        label: 'Monthly Insp.',
        score: moRaw,
        weight: w.monthlyWeight,
        detail: ytdMonthly && ytdMonthly.expected > 0
          ? `${ytdMonthly.onTime} OT · ${ytdMonthly.late} Late · ${ytdMonthly.missing} Miss`
          : (ytdMonthly && ytdMonthly.exempt > 0 ? 'Exempt (<4w)' : 'N/A')
      }
    ];

    const activeParts = candidates.filter(c => c.score !== null && c.weight > 0);
    const weightSum = activeParts.reduce((s, c) => s + c.weight, 0);

    let finalScore = null;
    const breakdown = candidates.map(c => {
      const isApplied = c.score !== null && c.weight > 0 && weightSum > 0;
      const effWeight = isApplied ? Math.round((c.weight / weightSum) * 100) : 0;
      const roundedScore = c.score !== null ? Math.round(c.score) : null;
      return {
        ...c,
        score: roundedScore,
        isApplied,
        effectiveWeight: effWeight
      };
    });

    if (activeParts.length > 0 && weightSum > 0) {
      const exact = activeParts.reduce((s, c) => s + c.score * (c.weight / weightSum), 0);
      finalScore = Math.max(0, Math.min(100, Math.round(exact)));
    }

    const meta = this.scoreToLetterGrade(finalScore);
    const minDays = w.minDaysForFullConfidence || 8;
    const isWeeklyOnly = daysWorked === 0 && weeklyExpected > 0;
    const isLowSample = finalScore !== null && (
      isWeeklyOnly ? weeklyExpected < 2 : (daysWorked > 0 && daysWorked < minDays)
    );

    const tooltipParts = breakdown
      .filter(b => b.isApplied)
      .map(b => `${b.label}: ${b.score}% (${b.effectiveWeight}% wt · ${b.detail})`);
    const tooltip = finalScore !== null
      ? `Grade ${meta.letter} (${finalScore}/100)${isLowSample ? ' · Low sample' : ''}\n${tooltipParts.join('\n')}\nLate credit: ${w.lateCreditPct}%`
      : 'Not enough compliance data to calculate a grade';

    return {
      score: finalScore,
      ...meta,
      isLowSample,
      isWeeklyOnly,
      breakdown,
      weights: w,
      tooltip
    };
  }

  mergeCellState(a, b) {
    const rank = { onTime: 6, late: 5, missing: 4, pending: 3, holiday: 2, dnw: 1, na: 0 };
    const ra = rank[a] ?? 0;
    const rb = rank[b] ?? 0;
    return ra >= rb ? a : b;
  }

  stateToIcon(state) {
    switch (state) {
      case 'onTime': return '✅';
      case 'late': return '✅L';
      case 'missing': return '❌';
      case 'pending': return '⏳';
      case 'holiday': return '🏖️';
      case 'dnw': return 'DNW';
      default: return '—';
    }
  }

  /**
   * Computes mutually exclusive On-Time / Late / Missing percentages summing to 100%,
   * plus headline Submitted % (On-Time + Late).
   */
  computeMetricStats(onTime, late, missing, pending = 0, exempt = 0) {
    const expected = onTime + late + missing;
    if (expected <= 0) {
      return {
        onTime,
        late,
        missing,
        pending,
        exempt,
        expected: 0,
        submitted: 0,
        onTimePct: null,
        latePct: null,
        missingPct: null,
        submittedPct: null
      };
    }

    const exacts = [
      { key: 'onTimePct', exact: (onTime / expected) * 100 },
      { key: 'latePct', exact: (late / expected) * 100 },
      { key: 'missingPct', exact: (missing / expected) * 100 }
    ];
    const items = exacts.map(x => ({
      key: x.key,
      val: Math.floor(x.exact),
      rem: x.exact - Math.floor(x.exact)
    }));
    let diff = 100 - items.reduce((sum, x) => sum + x.val, 0);
    const sorted = [...items].sort((a, b) => b.rem - a.rem);
    for (let i = 0; i < diff; i++) {
      sorted[i].val += 1;
    }
    const map = {};
    items.forEach(x => { map[x.key] = x.val; });

    return {
      onTime,
      late,
      missing,
      pending,
      exempt,
      expected,
      submitted: onTime + late,
      onTimePct: map.onTimePct,
      latePct: map.latePct,
      missingPct: map.missingPct,
      submittedPct: map.onTimePct + map.latePct
    };
  }

  // =========================================================================
  // Core Data Model Builder (Foreman -> Cover + Current State + Job Cards)
  // =========================================================================

  buildDataModel(options = {}) {
    const refDate = options.refDate ? new Date(options.refDate) : new Date();
    const periodMode = options.periodMode || this.periodMode || 'fiscal';
    const availableYears = this.getAvailableYears(periodMode, refDate);
    const yearNum = options.selectedYear || this.selectedYear || availableYears[0];
    const period = this.getPeriodBounds(periodMode, yearNum, refDate);

    const aliasMap = this.buildEmployeeAliasLookup();
    const fyAliasMap = this.getFyAliasMap(); // oldJob -> newJob
    const fyReverseAlias = new Map();        // newJob -> Set(oldJobs)
    Object.entries(fyAliasMap).forEach(([oldJ, newJ]) => {
      const ob = this.getBaseJobNumber(oldJ);
      const nb = this.getBaseJobNumber(newJ);
      if (ob && nb && ob !== nb) {
        if (!fyReverseAlias.has(nb)) fyReverseAlias.set(nb, new Set());
        fyReverseAlias.get(nb).add(ob);
      }
    });

    // -----------------------------------------------------------------------
    // 1. Index Employees & Classification Ranks
    // -----------------------------------------------------------------------
    const CLASS_RANK = {
      'SUP': 1, 'GF': 2, 'F': 3, 'GTO F': 4, 'JRY': 5, 'JRY OP': 6,
      'WT': 7, 'GTO': 8, 'EO 1': 9, 'EO 2': 10,
      'AP 7': 11, 'AP 6': 12, 'AP 5': 13, 'AP 4': 14, 'AP 3': 15, 'AP 2': 16, 'AP 1': 17,
      'GM': 18
    };
    const STATUS_LOCS = new Set(['vacation', 'light duty', 'weeds', 'leave', 'previous employee', 'medical', "worker's comp", 'unknown']);

    const empTable = this.db ? this.db.getTable('employees') : null;
    const empByCanonical = new Map(); // canonical -> emp info
    const activeEmployeesByJob = new Map(); // baseJob -> Set(canonicalName)

    if (empTable && Array.isArray(empTable.rows)) {
      empTable.rows.forEach(r => {
        const rawName = String(r['Employee Name'] || r['Name'] || '').trim();
        if (!rawName) return;
        const canonical = this.resolveCanonicalName(rawName, aliasMap) || rawName;
        const rawLoc = String(r['Location'] || '').trim();
        const cleanLoc = rawLoc.replace(/\s*\([^)]*\)\s*/g, '').trim();
        const empStatus = String(r['Status'] || 'Active').trim();
        const isPrev = empStatus.toLowerCase().includes('previous') ||
          empStatus.toLowerCase().includes('terminated') ||
          empStatus.toLowerCase().includes('inactive') ||
          rawLoc.toLowerCase().includes('previous employee');

        const rawPrimaryJob = String(r['Job Number'] || r['Job #'] || '').trim();
        const rawSecondaryJob = String(r['Secondary Job Number'] || r['Secondary Job #'] || '').trim();
        const primaryJob = this.getBaseJobNumber(rawPrimaryJob);
        const secondaryJob = this.getBaseJobNumber(rawSecondaryJob);
        const parseDotRank = (s) => {
          const m = String(s || '').match(/\.(\d+)/);
          return m ? parseInt(m[1], 10) : 99;
        };
        const primaryJobRank = parseDotRank(rawPrimaryJob);
        const secondaryJobRank = parseDotRank(rawSecondaryJob);
        const classification = String(r['Job Classification'] || r['Classification'] || r['Role'] || '').trim();
        const isCrewLead = /^(yes|true|y|1)$/i.test(String(r['Crew Lead'] || '').trim());

        const statusAndLocLow = `${empStatus} ${rawLoc}`.toLowerCase();
        let conditionTag = '';
        if (statusAndLocLow.includes('vacation')) conditionTag = '🏖️ Vacation';
        else if (statusAndLocLow.includes('light duty')) conditionTag = '🩺 Light Duty';
        else if (statusAndLocLow.includes('medical') || statusAndLocLow.includes("worker's comp")) conditionTag = '🏥 Medical';
        else if (statusAndLocLow.includes('leave')) conditionTag = '🌴 Leave';
        else if (statusAndLocLow.includes('weeds')) conditionTag = '🌿 Weeds';

        const info = {
          name: canonical,
          location: STATUS_LOCS.has(cleanLoc.toLowerCase()) ? '' : cleanLoc,
          rawLocation: rawLoc,
          status: empStatus,
          conditionTag,
          isActive: !isPrev,
          primaryJob,
          secondaryJob,
          primaryJobRank,
          secondaryJobRank,
          classification,
          classRank: CLASS_RANK[classification.toUpperCase()] || 50,
          isCrewLead,
          hireDate: this.parseDate(r['Hire Date']),
          lastDay: this.parseDate(r['Last Day'])
        };
        empByCanonical.set(canonical, info);

        if (info.isActive) {
          [primaryJob, secondaryJob].forEach(bj => {
            if (bj && !this.isExcludedJob(bj)) {
              if (!activeEmployeesByJob.has(bj)) activeEmployeesByJob.set(bj, new Set());
              activeEmployeesByJob.get(bj).add(canonical);
            }
          });
        }
      });
    }

    // Build set of valid people (current + former employees) so accidental notes typed into
    // Job Tracking or Safety Compliance Foreman cells (e.g. "Shoe Fly Complete", "No work")
    // never create phantom foreman report cards or trigger false Handed Off badges.
    const validPeopleSet = new Set(empByCanonical.keys());
    const prevPeopleSet = new Set();
    const prevEmpMeta = new Map(); // canonical -> { hireDate, lastDay, primaryJob }
    empByCanonical.forEach((info, canonical) => {
      if (!info.isActive) prevPeopleSet.add(canonical);
    });
    ['previous_employees', 'employee_history'].forEach(tblKey => {
      const tbl = this.db ? this.db.getTable(tblKey) : null;
      if (!tbl || !Array.isArray(tbl.rows)) return;
      tbl.rows.forEach(r => {
        const raw = String(r['Employee Name'] || r['Name'] || '').trim();
        if (!raw || this.isNonForemanLabel(raw)) return;
        const canonical = this.resolveCanonicalName(raw, aliasMap);
        if (canonical && !this.isNonForemanLabel(canonical)) {
          validPeopleSet.add(canonical);
          if (!empByCanonical.has(canonical)) prevPeopleSet.add(canonical);
          if (tblKey === 'previous_employees') {
            prevEmpMeta.set(canonical, {
              hireDate: this.parseDate(r['Hire Date']),
              lastDay: this.parseDate(r['Last Day']),
              primaryJob: this.getBaseJobNumber(r['Job Number'] || r['Job #'] || '')
            });
          }
        }
      });
    });

    const isValidForemanName = (name) => {
      if (!name || name === 'Unassigned' || this.isNonForemanLabel(name)) return false;
      if (validPeopleSet.size > 0 && !validPeopleSet.has(name)) return false;
      return true;
    };

    // -----------------------------------------------------------------------
    // 2. Index Job Tracking (deduplicated by Base Job Number)
    // -----------------------------------------------------------------------
    const jtTable = this.db ? this.db.getTable('job_tracking') : null;
    const jtByBaseJob = new Map(); // baseJob -> normalized JT record

    if (jtTable && Array.isArray(jtTable.rows)) {
      jtTable.rows.forEach(r => {
        const baseJob = this.getBaseJobNumber(r['Job Number'] || r['Job #'] || '');
        if (!baseJob || this.isExcludedJob(baseJob)) return;
        const status = this.normalizeJobStatus(r['Status']);
        const foremanRaw = String(r['Foreman'] || r['Crew Lead'] || '').trim();
        let foreman = this.resolveCanonicalName(foremanRaw, aliasMap);
        if (!isValidForemanName(foreman)) foreman = '';
        // If Job Tracking.Foreman is blank (or non-employee text) on an Active/On Hold job, infer from active Employees on that job
        if (!foreman && (status === 'Active' || status === 'On Hold')) {
          const crewSet = activeEmployeesByJob.get(baseJob);
          if (crewSet && crewSet.size > 0) {
            const candidates = Array.from(crewSet)
              .map(n => empByCanonical.get(n))
              .filter(Boolean)
              .sort((a, b) => {
                const rankA = a.primaryJob === baseJob ? a.primaryJobRank : a.secondaryJobRank;
                const rankB = b.primaryJob === baseJob ? b.primaryJobRank : b.secondaryJobRank;
                if (rankA !== rankB) return rankA - rankB;
                if (a.isCrewLead !== b.isCrewLead) return a.isCrewLead ? -1 : 1;
                if (a.classRank !== b.classRank) return a.classRank - b.classRank;
                return a.name.localeCompare(b.name);
              });
            if (candidates.length > 0) foreman = candidates[0].name;
          }
        }
        const rawLoc = String(r['Location'] || '').trim();
        const cleanLoc = rawLoc.replace(/\s*\([^)]*\)\s*/g, '').trim();
        const loc = STATUS_LOCS.has(cleanLoc.toLowerCase()) ? '' : cleanLoc;

        const record = {
          jobNumber: baseJob,
          jobName: String(r['Job Name'] || '').trim(),
          location: loc,
          foreman,
          status,
          startDate: this.parseDate(r['Start Date']),
          startDateStr: String(r['Start Date'] || '').trim(),
          putOnHoldDate: this.parseDate(r['Put On Hold Date']),
          putOnHoldDateStr: String(r['Put On Hold Date'] || '').trim(),
          estimatedReturn: this.parseDate(r['Estimated Return']),
          estimatedReturnStr: String(r['Estimated Return'] || '').trim(),
          estEndDate: this.parseDate(r['Est. End Date']),
          actualEndDate: this.parseDate(r['Actual End Date']),
          actualEndDateStr: String(r['Actual End Date'] || '').trim(),
          workSchedule: String(r['Work Schedule'] || r['Schedule'] || '').trim(),
          crewType: String(r['Crew Type'] || '').trim(),
          skipMonthlyChecklist: r['Skip Monthly Checklist'] === true || String(r['Skip Monthly Checklist'] || '').toLowerCase() === 'true',
          skipWeeklyMeeting: r['Skip Weekly Meeting'] === true || String(r['Skip Weekly Meeting'] || '').toLowerCase() === 'true',
          _rawRow: r
        };

        // Keep Active over Completed if duplicate row exists in raw snapshot
        const prev = jtByBaseJob.get(baseJob);
        if (!prev || (prev.status !== 'Active' && record.status === 'Active')) {
          jtByBaseJob.set(baseJob, record);
        }
      });
    }

    // -----------------------------------------------------------------------
    // 3. Index Monthly Checklist Log (for exact On-Time vs Late evaluation)
    // -----------------------------------------------------------------------
    const monthlyLogTable = this.db ? this.db.getTable('monthly_checklist_log') : null;
    const monthlyLogByJobMonth = new Map(); // `${baseJob}|${YYYY-MM}` -> Array of submissions
    const monthlyLogByForemanMonth = new Map(); // `${canonicalForeman}|${YYYY-MM}` -> Array of submissions (for sibling-job credit)

    if (monthlyLogTable && Array.isArray(monthlyLogTable.rows)) {
      monthlyLogTable.rows.forEach(r => {
        const status = String(r['Status'] || '').trim().toLowerCase();
        if (status === 'duplicate' || status === 'error') return;

        const reportDt = this.parseDate(r['Report Date'] || r['Date Created'] || r['Date Received'] || r['Date Recieved']);
        if (!reportDt) return;
        const receivedDt = this.parseDate(r['Date Received'] || r['Date Recieved']);
        const mKey = this.monthKey(reportDt);
        if (!mKey) return;

        const credJob = this.getBaseJobNumber(r['Credited To'] || '');
        const origJob = this.getBaseJobNumber(r['Job Number'] || '');
        if (status && status !== 'credited' && !credJob) return;

        const targetJobs = new Set();
        if (credJob) targetJobs.add(credJob);
        if (origJob && (!credJob || origJob === credJob)) targetJobs.add(origJob);
        // Also propagate alias mapping (e.g. 022-26 -> 022-27)
        Array.from(targetJobs).forEach(j => {
          const mapped = fyAliasMap[j] ? this.getBaseJobNumber(fyAliasMap[j]) : '';
          if (mapped) targetJobs.add(mapped);
        });

        const primaryJob = credJob || origJob;
        let logForeman = this.resolveCanonicalName(r['Foreman'] || '', aliasMap);
        if (!isValidForemanName(logForeman)) logForeman = '';
        if (!logForeman && primaryJob) {
          const jtOwner = jtByBaseJob.get(primaryJob);
          if (jtOwner && isValidForemanName(jtOwner.foreman)) {
            logForeman = jtOwner.foreman;
          }
        }

        const entry = {
          reportDate: reportDt,
          dateReceived: receivedDt,
          foreman: logForeman,
          sourceJob: primaryJob,
          vehicleNumber: String(r['Vehicle Number'] || r['Equipment Number'] || '').trim(),
          emailSubject: String(r['Email Subject'] || '').trim(),
          status: String(r['Status'] || '').trim()
        };

        targetJobs.forEach(bj => {
          if (!bj || this.isExcludedJob(bj)) return;
          const k = `${bj}|${mKey}`;
          if (!monthlyLogByJobMonth.has(k)) monthlyLogByJobMonth.set(k, []);
          monthlyLogByJobMonth.get(k).push(entry);
        });

        if (logForeman && isValidForemanName(logForeman)) {
          const fk = `${logForeman}|${mKey}`;
          if (!monthlyLogByForemanMonth.has(fk)) monthlyLogByForemanMonth.set(fk, []);
          monthlyLogByForemanMonth.get(fk).push(entry);
        }
      });
    }

    // -----------------------------------------------------------------------
    // 3b. Index JHA Log & Weekly Safety Log for Foreman Attribution Cross-Check
    // -----------------------------------------------------------------------
    // Build set of legitimate leaders/foremen so random crew members or malformed
    // values (e.g. a job number parsed into Foreman column) never override SC.
    const LEADER_CLASSES = new Set(['SUP', 'GF', 'F', 'GTO F']);
    const knownLeaders = new Set();
    empByCanonical.forEach((info, name) => {
      if (LEADER_CLASSES.has(info.classification.toUpperCase()) || info.isCrewLead) {
        knownLeaders.add(name);
      }
    });
    jtByBaseJob.forEach(jt => {
      if (jt.foreman) knownLeaders.add(jt.foreman);
    });

    const scTable = this.db ? this.db.getTable('safety_compliance') : null;
    if (scTable && Array.isArray(scTable.rows)) {
      scTable.rows.forEach(r => {
        const fm = this.resolveCanonicalName(r['Foreman'] || r['Crew Lead'] || r['Lead'] || '', aliasMap);
        if (isValidForemanName(fm)) knownLeaders.add(fm);
      });
    }

    // jhaForemanByJobWeek: `${baseJob}|${weekStartKey}` -> Map(canonicalForeman -> Set(uniqueDateKeys))
    // IMPORTANT: Only use PDF-parsed (or non-'subject') JHA Log rows for cross-checking!
    // Rows with Source === 'subject' never read the foreman off the PDF — they were auto-stamped
    // from whatever stale foreman happened to sit in Employees/Job Tracking at email-parse time
    // (causing false overwrites during handoffs, e.g. 011-27 Josh Marquez overwriting JT Kale).
    const jhaForemanByJobWeek = new Map();
    const jhaLogTable = this.db ? this.db.getTable('jha_log') : null;
    if (jhaLogTable && Array.isArray(jhaLogTable.rows)) {
      jhaLogTable.rows.forEach(r => {
        const st = String(r['Status'] || '').trim().toLowerCase();
        if (st === 'duplicate' || st === 'error') return;
        if (String(r['Email ID'] || '').trim().toUpperCase().startsWith('MANUAL_')) return;
        const src = String(r['Source'] || '').trim().toLowerCase();
        if (src === 'subject' || src.startsWith('manual')) return;
        const dt = this.parseDate(r['Date Created'] || r['Date Received'] || r['Date Recieved']);
        if (!dt) return;
        const sun = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - dt.getDay(), 12, 0, 0);
        const wsKey = this.dateKey(sun);
        const bj = this.getBaseJobNumber(r['Credited To'] || r['Job Number'] || '');
        if (!bj || this.isExcludedJob(bj)) return;
        const fm = this.resolveCanonicalName(r['Foreman'] || '', aliasMap);
        if (!isValidForemanName(fm) || !knownLeaders.has(fm)) return;

        const key = `${bj}|${wsKey}`;
        if (!jhaForemanByJobWeek.has(key)) jhaForemanByJobWeek.set(key, new Map());
        const fmMap = jhaForemanByJobWeek.get(key);
        if (!fmMap.has(fm)) fmMap.set(fm, new Set());
        fmMap.get(fm).add(this.dateKey(dt));
      });
    }

    // weeklyForemanByJobWeek: `${baseJob}|${weekStartKey}` -> Set(canonicalForeman)
    const weeklyForemanByJobWeek = new Map();
    const weeklyLogTable = this.db ? this.db.getTable('weekly_safety_log') : null;
    if (weeklyLogTable && Array.isArray(weeklyLogTable.rows)) {
      weeklyLogTable.rows.forEach(r => {
        const st = String(r['Status'] || '').trim().toLowerCase();
        if (st === 'duplicate' || st === 'error') return;
        if (String(r['Email ID'] || '').trim().toUpperCase().startsWith('MANUAL_')) return;
        const dt = this.parseDate(r['Week Of'] || r['Date Received'] || r['Date Recieved']);
        if (!dt) return;
        const sun = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - dt.getDay(), 12, 0, 0);
        const wsKey = this.dateKey(sun);
        const bj = this.getBaseJobNumber(r['Credited To'] || r['Job Number'] || '');
        if (!bj || this.isExcludedJob(bj)) return;
        const fm = this.resolveCanonicalName(r['Foreman'] || '', aliasMap);
        if (!isValidForemanName(fm) || !knownLeaders.has(fm)) return;

        const key = `${bj}|${wsKey}`;
        if (!weeklyForemanByJobWeek.has(key)) weeklyForemanByJobWeek.set(key, new Set());
        weeklyForemanByJobWeek.get(key).add(fm);
      });
    }

    // -----------------------------------------------------------------------
    // 4. Parse ALL Safety Compliance Rows (full history for 4-week streaks + period filtering)
    // -----------------------------------------------------------------------
    const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    // 4a. Per-job complete weekly timeline (for consecutive-week streak across job lifetime)
    // baseJob -> Map(weekStartKey -> { weekStart, mondayDate, monthKey, isActiveWeek, monthlyRawStates: Set, foremenCount: Map })
    const jobFullWeeks = new Map();

    // 4b. Merged split-shift rows keyed by `${foreman}|${baseJob}|${weekStartKey}`
    const mergedForemanJobWeeks = new Map();

    if (scTable && Array.isArray(scTable.rows)) {
      scTable.rows.forEach(r => {
        const ws = this.parseDate(r['Week Start'] || r['Week']);
        if (!ws) return;
        const baseJob = this.getBaseJobNumber(r['Job Number'] || r['Crew'] || r['Job #'] || '');
        if (!baseJob || this.isExcludedJob(baseJob)) return;

        const jt = jtByBaseJob.get(baseJob);
        const rawForeman = String(r['Foreman'] || r['Crew Lead'] || r['Lead'] || '').trim();
        let foreman = this.resolveCanonicalName(rawForeman, aliasMap);
        if (!isValidForemanName(foreman)) foreman = '';
        if (!foreman && jt && isValidForemanName(jt.foreman)) foreman = jt.foreman;
        if (!foreman) foreman = 'Unassigned';

        const wsKey = this.dateKey(ws);

        // JHA Log Foreman Cross-Check:
        // If Safety Compliance stamped an outdated foreman (0 JHA days submitted by them)
        // while a known leader submitted >=2 unique JHA days (or >=1 JHA day + Weekly Mtg)
        // for this exact (baseJob, week), credit the week to the actual submitting foreman.
        let reattributedFrom = '';
        const jwKey = `${baseJob}|${wsKey}`;
        const jhaFmMap = jhaForemanByJobWeek.get(jwKey);
        const wmFmSet = weeklyForemanByJobWeek.get(jwKey);
        if (jhaFmMap && jhaFmMap.size > 0) {
          const scDays = jhaFmMap.has(foreman) ? jhaFmMap.get(foreman).size : 0;
          if (scDays === 0) {
            let bestFm = '';
            let bestDays = 0;
            jhaFmMap.forEach((dateSet, candFm) => {
              if (dateSet.size > bestDays || (dateSet.size === bestDays && wmFmSet && wmFmSet.has(candFm))) {
                bestDays = dateSet.size;
                bestFm = candFm;
              }
            });
            const corroboratedByWeekly = Boolean(wmFmSet && wmFmSet.has(bestFm));
            if (bestFm && bestFm !== foreman && (bestDays >= 2 || (bestDays >= 1 && corroboratedByWeekly))) {
              reattributedFrom = foreman;
              foreman = bestFm;
            }
          }
        }

        const monDt = new Date(ws.getTime() + 86400000);
        const wkMonthKey = this.monthKey(monDt);

        const dayStates = {};
        let hasActiveWorkday = false;
        DAYS.forEach(d => {
          const st = this.classifyDayCell(r[d]);
          dayStates[d] = st;
          if (st === 'onTime' || st === 'late' || st === 'missing' || st === 'pending' || st === 'holiday') {
            hasActiveWorkday = true;
          }
        });
        const weeklyState = this.classifyWeeklyCell(r['Weekly Meeting']);
        const monthlyRaw = String(r['Monthly Checklist'] || '').trim();
        const isActiveWeek = hasActiveWorkday || (weeklyState !== 'na');

        // Record in full job timeline (used for 4 consecutive weeks calculation)
        if (!jobFullWeeks.has(baseJob)) jobFullWeeks.set(baseJob, new Map());
        const jMap = jobFullWeeks.get(baseJob);
        if (!jMap.has(wsKey)) {
          jMap.set(wsKey, {
            weekStart: ws,
            weekStartKey: wsKey,
            mondayDate: monDt,
            monthKey: wkMonthKey,
            isActiveWeek: false,
            monthlyCells: [],
            foremenInWeek: new Set()
          });
        }
        const jWk = jMap.get(wsKey);
        if (isActiveWeek) jWk.isActiveWeek = true;
        if (monthlyRaw) jWk.monthlyCells.push(monthlyRaw);
        if (foreman && foreman !== 'Unassigned') jWk.foremenInWeek.add(foreman);

        // Merge split-shift rows for `(foreman, baseJob, wsKey)`
        const fjKey = `${foreman}|${baseJob}|${wsKey}`;
        if (!mergedForemanJobWeeks.has(fjKey)) {
          mergedForemanJobWeeks.set(fjKey, {
            foreman,
            baseJob,
            weekStart: ws,
            weekStartKey: wsKey,
            mondayDate: monDt,
            monthKey: wkMonthKey,
            days: { ...dayStates },
            weekly: weeklyState,
            monthlyCells: monthlyRaw ? [monthlyRaw] : [],
            status: String(r['Status'] || '').trim(),
            reattributedFrom
          });
        } else {
          const existing = mergedForemanJobWeeks.get(fjKey);
          DAYS.forEach(d => {
            existing.days[d] = this.mergeCellState(existing.days[d], dayStates[d]);
          });
          existing.weekly = this.mergeCellState(existing.weekly, weeklyState);
          if (monthlyRaw) existing.monthlyCells.push(monthlyRaw);
          if (reattributedFrom && !existing.reattributedFrom) existing.reattributedFrom = reattributedFrom;
        }
      });
    }

    // -----------------------------------------------------------------------
    // 5. Compute Consecutive Active-Week Streaks per Job (for 4-Week Monthly Rule)
    // -----------------------------------------------------------------------
    // jobMonthEval: Map(`${baseJob}|${monthKey}` -> { qualified, maxStreak, weeksInMonth, attributedForeman, monthlyResult })
    const jobMonthEval = new Map();

    jobFullWeeks.forEach((weekMap, baseJob) => {
      // Include contiguous predecessor weeks from explicit FY_TRANSITION_ALIAS_MAP
      // AND auto-linked same-prefix prior FY jobs (e.g. 021-26 -> 021-27)
      const combinedWeeks = new Map(weekMap);
      const predSet = new Set(fyReverseAlias.get(baseJob) || []);
      const fyMatch = String(baseJob).match(/^(\d+)-(\d{2})$/);
      if (fyMatch) {
        const prevFyNum = parseInt(fyMatch[2], 10) - 1;
        if (prevFyNum >= 0) {
          const prevCandidate = `${fyMatch[1]}-${String(prevFyNum).padStart(2, '0')}`;
          if (prevCandidate !== baseJob && jobFullWeeks.has(prevCandidate)) {
            predSet.add(prevCandidate);
          }
        }
      }
      predSet.forEach(oldJob => {
        const oldMap = jobFullWeeks.get(oldJob);
        if (!oldMap) return;
        oldMap.forEach((wkObj, wkKey) => {
          if (!combinedWeeks.has(wkKey) && wkObj.isActiveWeek) {
            combinedWeeks.set(wkKey, { ...wkObj, _fromPredecessor: true });
          }
        });
      });

      const sortedActiveWeeks = Array.from(combinedWeeks.values())
        .filter(w => w.isActiveWeek)
        .sort((a, b) => a.weekStart.getTime() - b.weekStart.getTime());

      let streak = 0;
      let prevTime = null;
      const monthStats = new Map(); // monthKey -> { maxStreak, ownWeeks: [], foremanWeeks: Map, latestForeman, monthlyCells: [] }

      sortedActiveWeeks.forEach(wk => {
        if (prevTime !== null) {
          const diffDays = Math.round((wk.weekStart.getTime() - prevTime) / 86400000);
          streak = (diffDays >= 6 && diffDays <= 8) ? (streak + 1) : 1;
        } else {
          streak = 1;
        }
        prevTime = wk.weekStart.getTime();

        // Only evaluate months belonging to THIS baseJob (not predecessor-only historical months)
        if (wk._fromPredecessor) return;

        const mKey = wk.monthKey;
        if (!monthStats.has(mKey)) {
          monthStats.set(mKey, {
            monthKey: mKey,
            maxStreak: 0,
            weeksCount: 0,
            foremanWeeks: new Map(),
            latestForeman: '',
            monthlyCells: []
          });
        }
        const ms = monthStats.get(mKey);
        if (streak > ms.maxStreak) ms.maxStreak = streak;
        ms.weeksCount += 1;
        ms.monthlyCells.push(...wk.monthlyCells);
        wk.foremenInWeek.forEach(fm => {
          ms.foremanWeeks.set(fm, (ms.foremanWeeks.get(fm) || 0) + 1);
          ms.latestForeman = fm;
        });
      });

      const jt = jtByBaseJob.get(baseJob);

      monthStats.forEach((ms, mKey) => {
        const [yNum, mNum] = mKey.split('-').map(Number);
        const monthFirst = new Date(yNum, mNum - 1, 1, 12, 0, 0);
        // Only include months falling inside the selected period
        if (monthFirst < period.start || monthFirst > period.end) return;

        // Attribute month to the foreman who led the most weeks in that month (tie-breaker: latest)
        let attributedForeman = ms.latestForeman || (jt && jt.foreman) || 'Unassigned';
        let bestCount = -1;
        ms.foremanWeeks.forEach((cnt, fm) => {
          if (cnt > bestCount || (cnt === bestCount && fm === ms.latestForeman)) {
            bestCount = cnt;
            attributedForeman = fm;
          }
        });

        // Grace deadline: 1st week of following month (through the 7th at 23:59:59)
        const graceDeadline = new Date(yNum, mNum, 7, 23, 59, 59, 999);
        const monthLastDayStart = new Date(yNum, mNum, 0, 0, 0, 0);
        const allCellsNa = ms.monthlyCells.length > 0 && ms.monthlyCells.every(c => {
          const t = String(c || '').trim().toUpperCase();
          return !t || t === 'N/A' || t === '—' || t === '-' || t === 'DNW' || t === '❌W';
        });
        const anyCellCheckmark = ms.monthlyCells.some(c => {
          const s = String(c || '');
          return s.includes('✅') || s.includes('⏰');
        });
        const anyCellOnTime = ms.monthlyCells.some(c => {
          const s = String(c || '');
          return s.includes('✅') && !s.includes('✅L');
        });
        const anyCellLate = ms.monthlyCells.some(c => {
          const s = String(c || '');
          return s.includes('✅L') || s.includes('⏰');
        });
        const directLogEntries = monthlyLogByJobMonth.get(`${baseJob}|${mKey}`) || [];
        const isSkippedByConfig = (allCellsNa || Boolean(jt && jt.skipMonthlyChecklist)) && directLogEntries.length === 0 && !anyCellCheckmark;

        // Multi-job sibling credit: if this non-skipped job has no direct Monthly Checklist Log entry,
        // check whether the same foreman submitted one on another job in the same calendar month
        // so On-Time vs Late evaluation uses the real submission receipt timestamp.
        let siblingLogEntries = [];
        if (directLogEntries.length === 0 && !isSkippedByConfig && attributedForeman && attributedForeman !== 'Unassigned') {
          siblingLogEntries = monthlyLogByForemanMonth.get(`${attributedForeman}|${mKey}`) || [];
        }
        const logEntries = directLogEntries.length > 0 ? directLogEntries : siblingLogEntries;
        const usedSiblingMonthly = directLogEntries.length === 0 && siblingLogEntries.length > 0;

        // Check earliest submission in Monthly Checklist Log
        let earliestLog = null;
        if (logEntries.length > 0) {
          const sortedLogs = [...logEntries].sort((a, b) => {
            const ta = a.dateReceived ? a.dateReceived.getTime() : Number.MAX_SAFE_INTEGER;
            const tb = b.dateReceived ? b.dateReceived.getTime() : Number.MAX_SAFE_INTEGER;
            return ta - tb;
          });
          earliestLog = sortedLogs[0];
        }

        // Evaluate status
        let outcome = 'missing'; // 'onTime' | 'late' | 'missing' | 'pending' | 'exempt_short' | 'skipped'
        let receivedDate = earliestLog ? earliestLog.dateReceived : null;
        let daysPastGrace = 0;
        const sharedFromJob = (usedSiblingMonthly && earliestLog && earliestLog.sourceJob && earliestLog.sourceJob !== baseJob)
          ? earliestLog.sourceJob
          : null;

        const isCompletedBeforeMonthEnd = Boolean(
          !earliestLog &&
          !anyCellCheckmark &&
          jt &&
          jt.status === 'Completed' &&
          jt.actualEndDate &&
          jt.actualEndDate.getTime() < monthLastDayStart.getTime()
        );
        const isSkipped = isSkippedByConfig || isCompletedBeforeMonthEnd;
        const meetsFourWeekRule = ms.maxStreak >= 4;

        if (isSkipped) {
          outcome = 'skipped';
        } else if (!meetsFourWeekRule) {
          outcome = 'exempt_short';
        } else if (earliestLog) {
          if (receivedDate) {
            if (receivedDate.getTime() <= graceDeadline.getTime()) {
              outcome = 'onTime';
            } else {
              outcome = 'late';
              daysPastGrace = Math.max(1, Math.ceil((receivedDate.getTime() - graceDeadline.getTime()) / 86400000));
            }
          } else {
            outcome = 'onTime';
          }
        } else if (anyCellCheckmark) {
          outcome = (anyCellLate && !anyCellOnTime) ? 'late' : 'onTime';
        } else if (period.today.getTime() <= graceDeadline.getTime()) {
          outcome = 'pending';
        } else {
          outcome = 'missing';
        }

        jobMonthEval.set(`${baseJob}|${mKey}`, {
          baseJob,
          monthKey: mKey,
          monthLabel: this.formatMonthShort(mKey),
          maxStreak: ms.maxStreak,
          weeksInMonth: ms.weeksCount,
          attributedForeman,
          outcome,
          graceDeadline,
          receivedDate,
          daysPastGrace,
          sharedFromJob,
          submittedAnyway: !meetsFourWeekRule && Boolean(earliestLog || anyCellCheckmark)
        });
      });
    });

    // -----------------------------------------------------------------------
    // Helper to locate FY-transitioned successor job (e.g. 009-26 -> 009-27, 021-26 -> 021-27)
    const findFySuccessor = (baseJob) => {
      if (!baseJob) return null;
      const mapped = fyAliasMap[baseJob] ? this.getBaseJobNumber(fyAliasMap[baseJob]) : '';
      if (mapped && mapped !== baseJob && jtByBaseJob.has(mapped)) {
        return jtByBaseJob.get(mapped);
      }
      const m = String(baseJob).match(/^(\d+)-(\d{2})$/);
      if (m) {
        const nextFy = String(parseInt(m[2], 10) + 1).padStart(2, '0');
        const candidate = `${m[1]}-${nextFy}`;
        if (jtByBaseJob.has(candidate)) {
          return jtByBaseJob.get(candidate);
        }
      }
      return null;
    };

    // Build chronological Safety Compliance foreman index by job for accurate Job-#-first attribution
    // of Incident Reports and Site Audits (crews routinely write their Area Superintendent such as
    // Sydney Wade / Cory Mahana / Joshua Roberts or Safety Director in the PDF "Supervisor Name" box).
    const scWeeksByJobForLookup = new Map(); // baseJob -> Array<{ weekStart, weekStartKey, foreman }>
    mergedForemanJobWeeks.forEach(wk => {
      if (!wk.baseJob || !isValidForemanName(wk.foreman)) return;
      if (!scWeeksByJobForLookup.has(wk.baseJob)) scWeeksByJobForLookup.set(wk.baseJob, []);
      scWeeksByJobForLookup.get(wk.baseJob).push({
        weekStart: wk.weekStart,
        weekStartKey: wk.weekStartKey,
        foreman: wk.foreman
      });
    });

    const resolveJobForemanOnDate = (baseJob, dt) => {
      if (!baseJob) return '';
      const wks = scWeeksByJobForLookup.get(baseJob);
      if (wks && wks.length > 0 && dt) {
        const sun = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - dt.getDay(), 12, 0, 0);
        const wsKey = this.dateKey(sun);
        const exact = wks.find(w => w.weekStartKey === wsKey);
        if (exact) return exact.foreman;

        // Nearest prior (or closest overall) SC week for that exact job (handles FY rollover week e.g. 09/29 on 021-26)
        let best = null;
        let bestDist = Infinity;
        wks.forEach(w => {
          const diff = dt.getTime() - w.weekStart.getTime();
          const dist = Math.abs(diff);
          // Slightly prefer prior week over future week on tie
          const weighted = diff >= 0 ? dist : dist + 86400000;
          if (weighted < bestDist) {
            bestDist = weighted;
            best = w;
          }
        });
        if (best) return best.foreman;
      }
      const jt = jtByBaseJob.get(baseJob);
      if (jt && isValidForemanName(jt.foreman)) return jt.foreman;
      const succ = findFySuccessor(baseJob);
      if (succ && isValidForemanName(succ.foreman)) return succ.foreman;
      return '';
    };

    // -----------------------------------------------------------------------
    // 6. Index Site Audits & Incident Reports in Period (Job-#-First Attribution)
    // -----------------------------------------------------------------------
    const auditsByJob = new Map();      // baseJob -> Array
    const auditsByForeman = new Map();  // canonicalForeman -> Array (jobless fallback only)
    let rawAudits = [];
    if (typeof window !== 'undefined' && window.siteAuditsEngine && typeof window.siteAuditsEngine.loadAudits === 'function') {
      try { rawAudits = window.siteAuditsEngine.loadAudits() || []; } catch (e) { rawAudits = []; }
    } else {
      const saTable = this.db ? this.db.getTable('site_audits') : null;
      if (saTable && Array.isArray(saTable.rows)) {
        rawAudits = saTable.rows.map(r => ({
          dateObj: this.parseDate(r['Audit Date'] || r['Date Received'] || r['Date']),
          jobNumber: r['Job #'] || r['Job Number'] || '',
          foremanPrimary: r['Foreman'] || '',
          foremanDisplay: r['Foreman'] || '',
          location: r['Location'] || '',
          inspector: r['Inspector'] || '',
          siteInspection: r['Site Inspection'] || '',
          correctionsNeeded: r['Corrections Needed'] || '',
          hasCorrections: /^yes\b/i.test(String(r['Corrections Needed'] || '').trim()),
          emailId: r['Email ID'] || '',
          pdfFilename: r['PDF Filename'] || ''
        }));
      }
    }

    rawAudits.forEach(sa => {
      const dt = sa.dateObj instanceof Date ? sa.dateObj : this.parseDate(sa.auditDate || sa.dateReceived || sa['Audit Date']);
      if (!dt || dt < period.start || dt > period.end) return;
      const baseJob = this.getBaseJobNumber(sa.jobNumber || sa['Job #'] || sa['Job Number'] || '');
      const jt = baseJob ? (jtByBaseJob.get(baseJob) || findFySuccessor(baseJob)) : null;
      const fmRaw = sa.foremanPrimary || sa.foremanDisplay || sa['Foreman'] || '';
      const reportedForeman = this.resolveCanonicalName(fmRaw, aliasMap);
      const jobForeman = baseJob ? resolveJobForemanOnDate(baseJob, dt) : '';
      const foreman = jobForeman || reportedForeman;

      const cleanAuditLoc = (val) => {
        const s = String(val || '').trim();
        return (s && s.toLowerCase() !== 'unassigned') ? s : '';
      };

      const item = {
        date: dt,
        dateStr: this.formatDateUs(dt),
        jobNumber: baseJob,
        jobName: jt ? jt.jobName : '',
        location: cleanAuditLoc(sa.locationPrimary) || cleanAuditLoc(sa.locationDisplay) || cleanAuditLoc(sa.location) || cleanAuditLoc(sa['Location']) || (jt ? jt.location : '') || '',
        foreman,
        reportedSupervisor: reportedForeman,
        inspector: String(sa.inspector || sa['Inspector'] || '').trim(),
        summary: String(sa.siteInspection || sa['Site Inspection'] || '').trim(),
        correctionsNeeded: String(sa.correctionsNeeded || sa['Corrections Needed'] || 'No').trim(),
        hasCorrections: Boolean(sa.hasCorrections || /^yes\b/i.test(String(sa.correctionsNeeded || sa['Corrections Needed'] || '').trim())),
        emailId: String(sa.emailId || sa['Email ID'] || '').trim(),
        pdfFilename: String(sa.pdfFilename || sa['PDF Filename'] || '').trim(),
        id: String(sa.id || '').trim()
      };

      if (baseJob) {
        if (!auditsByJob.has(baseJob)) auditsByJob.set(baseJob, []);
        auditsByJob.get(baseJob).push(item);
      } else if (foreman) {
        if (!auditsByForeman.has(foreman)) auditsByForeman.set(foreman, []);
        auditsByForeman.get(foreman).push(item);
      }
    });

    const incidentsByJob = new Map();
    const incidentsByForeman = new Map(); // jobless fallback only
    const incTable = this.db ? this.db.getTable('incident_reports') : null;
    let rawIncidents = (incTable && Array.isArray(incTable.rows)) ? incTable.rows : [];
    if (rawIncidents.length === 0 && typeof window !== 'undefined' && window.incidentReportsEngine && typeof window.incidentReportsEngine.loadIncidents === 'function') {
      try { rawIncidents = window.incidentReportsEngine.loadIncidents() || []; } catch (e) { rawIncidents = []; }
    }

    rawIncidents.forEach(inc => {
      const dt = this.parseDate(inc['Date of Incident'] || inc['Date Received'] || inc['Date'] || inc.incidentDate || inc.date);
      if (!dt || dt < period.start || dt > period.end) return;
      const baseJob = this.getBaseJobNumber(inc['Job #'] || inc['Job Number'] || inc.jobNumber || inc.job || '');
      const jt = baseJob ? (jtByBaseJob.get(baseJob) || findFySuccessor(baseJob)) : null;

      // Job-Number-First Attribution:
      // The PDF form asks for "Supervisor Name", where crews routinely list their Area Superintendent
      // (e.g. Sydney Wade, Cory Mahana, Joshua Roberts) or Safety Director (Cody Bechdol).
      // Assign incidents by Job # + Incident Date -> crew foreman running that job that week!
      const rawSupStr = String(inc['Foreman'] || inc.supervisorListed || inc.foreman || '').trim();
      const reportedSupervisor = this.resolveCanonicalName(rawSupStr, aliasMap);
      const jobForeman = baseJob ? resolveJobForemanOnDate(baseJob, dt) : '';
      const foreman = jobForeman || (baseJob ? '' : reportedSupervisor);

      const cleanDesc = String(inc['Brief Explanation'] || inc['Explanation'] || inc.explanation || inc.description || '')
        .replace(/Address of Incident\s*:\s*[^\n\r"']+/gi, '')
        .replace(/Incident Type\s*:\s*[^\n\r"']+/gi, '')
        .replace(/Date of Incident\s*:\s*[^\n\r"']+/gi, '')
        .replace(/Involved Employee\(s\)\s*Name\s*:\s*[^\n\r"']+/gi, '')
        .replace(/\s+/g, ' ')
        .trim();

      const cleanInvolved = String(inc['Involved Employee(s)'] || inc['Involved Employees'] || inc.involvedEmployees || '')
        .replace(/Incident Type\s*:\s*[^\n\r]+/gi, '')
        .trim();

      const item = {
        date: dt,
        dateStr: this.formatDateUs(dt),
        time: String(inc['Time'] || inc.time || '').trim(),
        jobNumber: baseJob,
        jobName: jt ? jt.jobName : '',
        foreman,
        reportedSupervisor: reportedSupervisor || rawSupStr,
        rawForeman: rawSupStr,
        involvedEmployees: cleanInvolved,
        type: String(inc['Incident Type'] || inc.incidentType || 'Incident').trim(),
        location: String(inc['Address / Location'] || inc['Location'] || inc.address || inc.location || (jt ? jt.location : '') || '').trim(),
        unitNumber: String(inc['Unit #'] || inc.unitNumber || '').trim(),
        ticketNumber: String(inc['Ticket #'] || inc.ticketNumber || '').trim(),
        description: cleanDesc,
        prevention: String(inc['Avoidable / Prevention'] || inc.avoidablePrevention || inc.prevention || '').trim(),
        photoCount: parseInt(inc['Photo Count'] || inc.photoCount || 0, 10) || 0,
        emailId: String(inc['Email ID'] || inc.emailId || '').trim(),
        pdfFilename: String(inc['PDF Filename'] || inc.pdfFilename || '').trim(),
        id: String(inc.id || '').trim(),
        status: String(inc['Status'] || inc.status || '').trim()
      };

      if (baseJob) {
        if (!incidentsByJob.has(baseJob)) incidentsByJob.set(baseJob, []);
        incidentsByJob.get(baseJob).push(item);
      } else if (foreman) {
        if (!incidentsByForeman.has(foreman)) incidentsByForeman.set(foreman, []);
        incidentsByForeman.get(foreman).push(item);
      }
    });

    // 6c. Index EcoOnline Field iD JHA Quality Failures (Quality Only — strip "No JHA" clauses; App wins on missing JHAs)
    const jhaFailsByJob = new Map();
    const jhaFailsByForeman = new Map();
    const jfTable = this.db ? this.db.getTable('jha_failures') : null;
    const rawJhaFails = (jfTable && Array.isArray(jfTable.rows)) ? jfTable.rows : [];

    rawJhaFails.forEach(jf => {
      const weekDt = this.parseDate(jf['Week Start'] || jf['Week'] || '');
      const dueDt = this.parseDate(jf['Due Date'] || '') || weekDt;
      if (!weekDt && !dueDt) return;
      const sundayDt = weekDt
        ? new Date(weekDt.getFullYear(), weekDt.getMonth(), weekDt.getDate() - weekDt.getDay(), 12, 0, 0)
        : new Date(dueDt.getFullYear(), dueDt.getMonth(), dueDt.getDate() - dueDt.getDay(), 12, 0, 0);
      // Match period by Due Date (Monday of reviewed week) or Week Start
      const checkDt = dueDt || sundayDt;
      if (checkDt < period.start || checkDt > period.end) return;

      let baseJob = this.getBaseJobNumber(jf['Job #'] || jf['Job Number'] || '');
      const rawComments = String(jf['Raw Comments'] || jf['Comments'] || '').trim();
      const parsed = this.parseJhaFailureComments(rawComments || jf['Quality Comments'] || '', dueDt || sundayDt);
      const sheetFlag = String(jf['Has Quality Issue'] || '').trim().toLowerCase();
      const qualityComments = parsed.qualityComments;
      const hasQualityIssue = Boolean(qualityComments) && sheetFlag !== 'no' && sheetFlag !== 'false';
      if (!hasQualityIssue) return;

      // Resolve FY-adjacent job number if EcoOnline used -27 while SC/JT still uses -26 (e.g. 036-27 -> 036-26)
      // or EcoOnline used -26 during FY rollover week while SC already rolled to -27 (e.g. 010-26 -> 010-27)
      const wsKeyCheck = this.dateKey(sundayDt);
      const jobHasExactScWeek = (jn) => {
        const wks = scWeeksByJobForLookup.get(jn);
        return Boolean(wks && wks.some(w => w.weekStartKey === wsKeyCheck));
      };
      if (baseJob && !jobHasExactScWeek(baseJob)) {
        const jp = baseJob.match(/^(\d{2,4})-(\d{2})$/);
        if (jp) {
          const yy = parseInt(jp[2], 10);
          const sibs = [
            `${jp[1]}-${String(yy + 1).padStart(2, '0')}`,
            `${jp[1]}-${String(Math.max(0, yy - 1)).padStart(2, '0')}`
          ];
          const matchedSib = sibs.find(s => jobHasExactScWeek(s))
            || (!jtByBaseJob.has(baseJob) && !scWeeksByJobForLookup.has(baseJob) ? sibs.find(s => jtByBaseJob.has(s) || scWeeksByJobForLookup.has(s)) : null);
          if (matchedSib) baseJob = matchedSib;
        }
      }

      const jt = baseJob ? (jtByBaseJob.get(baseJob) || findFySuccessor(baseJob)) : null;
      const storedFm = this.resolveCanonicalName(jf['Foreman'] || '', aliasMap);
      const jobForeman = baseJob ? resolveJobForemanOnDate(baseJob, dueDt || sundayDt) : '';
      const foreman = jobForeman || storedFm;

      const rawCats = String(jf['Failure Categories'] || '').trim();
      const categories = (parsed.categories && parsed.categories.length > 0 && parsed.categories[0] !== 'No JHA Only')
        ? parsed.categories
        : (rawCats && rawCats.toLowerCase() !== 'no jha only'
            ? rawCats.split(',').map(s => s.trim()).filter(Boolean)
            : ['Quality Issue']);
      const affectedDates = parsed.affectedDates.length > 0
        ? parsed.affectedDates
        : String(jf['Affected Dates'] || '').split(',').map(s => s.trim()).filter(Boolean);

      const item = {
        weekStart: sundayDt,
        weekStartStr: this.formatDateUs(sundayDt),
        dueDateStr: dueDt ? this.formatDateUs(dueDt) : this.formatDateUs(sundayDt),
        date: dueDt || sundayDt,
        dateStr: this.formatDateUs(sundayDt),
        jobNumber: baseJob,
        jobName: String((jt && jt.jobName) || jf['Job Name'] || '').trim(),
        location: String((jt && jt.location) || jf['Location'] || '').trim(),
        foreman,
        rawComments,
        qualityComments,
        hadNoJhaStripped: rawComments.toLowerCase() !== qualityComments.toLowerCase(),
        categories,
        affectedDates,
        ecoLink: String(jf['EcoOnline Link'] || '').trim(),
        emailDate: String(jf['Email Date'] || '').trim(),
        emailId: String(jf['Email ID'] || '').trim()
      };

      if (baseJob) {
        if (!jhaFailsByJob.has(baseJob)) jhaFailsByJob.set(baseJob, []);
        jhaFailsByJob.get(baseJob).push(item);
      } else if (foreman) {
        if (!jhaFailsByForeman.has(foreman)) jhaFailsByForeman.set(foreman, []);
        jhaFailsByForeman.get(foreman).push(item);
      }
    });

    // 6d. Index Crew Equipment Audits (Drafts, Submitted, Archived) in Period
    // Informational/documentation highlight only — does NOT affect the foreman's compliance grade.
    const eqAuditsByJob = new Map();     // baseJob -> Array
    const eqAuditsByForeman = new Map(); // canonicalForeman -> Array
    let rawEqAudits = [];
    if (typeof window !== 'undefined' && window.equipmentAuditsEngine && typeof window.equipmentAuditsEngine.getAuditsSummaryForReportCards === 'function') {
      try { rawEqAudits = window.equipmentAuditsEngine.getAuditsSummaryForReportCards() || []; } catch (e) { rawEqAudits = []; }
    }

    rawEqAudits.forEach(ea => {
      const dt = ea.date instanceof Date ? ea.date : this.parseDate(ea.dateIso || ea.dateStr);
      if (!dt || dt < period.start || dt > period.end) return;
      const baseJob = this.getBaseJobNumber(ea.baseJobNumber || ea.jobNumber || '');
      const jt = baseJob ? (jtByBaseJob.get(baseJob) || findFySuccessor(baseJob)) : null;
      const listedForeman = this.resolveCanonicalName(ea.foremanName || '', aliasMap);
      const jobForeman = baseJob ? resolveJobForemanOnDate(baseJob, dt) : '';
      const foreman = listedForeman || jobForeman;

      const item = {
        id: String(ea.id || '').trim(),
        date: dt,
        dateStr: ea.dateStr || this.formatDateUs(dt),
        jobNumber: baseJob,
        jobName: jt ? jt.jobName : '',
        location: String(ea.location || (jt ? jt.location : '') || '').trim(),
        foreman,
        campaignName: String(ea.campaignName || 'Crew Equipment Audit').trim(),
        status: ea.status || 'draft', // 'archived' | 'submitted' | 'draft'
        isArchived: Boolean(ea.isArchived),
        isSubmitted: Boolean(ea.isSubmitted),
        isDraft: Boolean(ea.isDraft),
        itemCount: Number(ea.itemCount || 0),
        counts: ea.counts || null,
        submittedBy: String(ea.submittedBy || foreman || '').trim(),
        auditorNotes: String(ea.auditorNotes || '').trim()
      };

      if (baseJob) {
        if (!eqAuditsByJob.has(baseJob)) eqAuditsByJob.set(baseJob, []);
        eqAuditsByJob.get(baseJob).push(item);
      }
      if (foreman) {
        if (!eqAuditsByForeman.has(foreman)) eqAuditsByForeman.set(foreman, []);
        eqAuditsByForeman.get(foreman).push(item);
      }
    });

    // -----------------------------------------------------------------------
    // 7. Assemble Per-Foreman, Per-Job Report Cards inside Selected Period
    // -----------------------------------------------------------------------
    // foremanMap: canonicalForeman -> Map(baseJob -> jobAccumulator)
    const foremanJobsMap = new Map();

    const ensureForemanJob = (foreman, baseJob) => {
      if (!isValidForemanName(foreman) || !baseJob || this.isExcludedJob(baseJob)) return null;
      if (!foremanJobsMap.has(foreman)) foremanJobsMap.set(foreman, new Map());
      const jMap = foremanJobsMap.get(foreman);
      if (!jMap.has(baseJob)) {
        const jt = jtByBaseJob.get(baseJob);
        const fySuccessor = !jt ? findFySuccessor(baseJob) : null;
        const isFyTransition = Boolean(!jt && fySuccessor);
        const isHandedOff = Boolean(
          jt && jt.foreman && jt.foreman !== foreman &&
          (jt.status === 'Active' || jt.status === 'On Hold')
        );
        const effectiveStatus = isFyTransition
          ? 'FY Transition'
          : (isHandedOff ? 'Handed Off' : (jt ? jt.status : 'Completed'));
        jMap.set(baseJob, {
          foreman,
          jobNumber: baseJob,
          jobName: jt ? jt.jobName : (fySuccessor ? fySuccessor.jobName : ''),
          location: jt ? jt.location : (fySuccessor ? fySuccessor.location : ''),
          status: effectiveStatus,
          isHandedOff,
          isFyTransition,
          transitionedToJob: fySuccessor ? fySuccessor.jobNumber : '',
          currentOwnerForeman: jt ? jt.foreman : (fySuccessor ? fySuccessor.foreman : ''),
          globalJobStatus: jt ? jt.status : (fySuccessor ? fySuccessor.status : 'Completed'),
          startDate: jt ? jt.startDate : null,
          putOnHoldDate: jt ? jt.putOnHoldDate : null,
          estimatedReturn: jt ? jt.estimatedReturn : null,
          actualEndDate: jt ? jt.actualEndDate : null,
          workSchedule: jt ? jt.workSchedule : (fySuccessor ? fySuccessor.workSchedule : ''),
          crewType: jt ? jt.crewType : (fySuccessor ? fySuccessor.crewType : ''),
          inJobTracking: Boolean(jt),
          jhaOnTime: 0,
          jhaLate: 0,
          jhaMissing: 0,
          jhaPending: 0,
          weeklyOnTime: 0,
          weeklyLate: 0,
          weeklyMissing: 0,
          weeklyPending: 0,
          monthlyOnTime: 0,
          monthlyLate: 0,
          monthlyMissing: 0,
          monthlyPending: 0,
          monthlyExempt: 0,
          monthlyDetails: [],
          weeks: [],
          firstWorkDate: null,
          lastWorkDate: null
        });
      }
      return jMap.get(baseJob);
    };

    // 7a. Populate from merged Safety Compliance weeks inside period
    mergedForemanJobWeeks.forEach(wk => {
      // Check if any day in this week OR Monday of this week falls inside period
      const weekEnd = new Date(wk.weekStart.getTime() + 6 * 86400000);
      if (weekEnd < period.start || wk.weekStart > period.end) return;

      const dayCellsInPeriod = {};
      let anyInPeriod = false;
      let jhaOnTimeW = 0, jhaLateW = 0, jhaMissingW = 0, jhaPendingW = 0;
      let firstD = null, lastD = null;

      DAYS.forEach((d, idx) => {
        const dDt = new Date(wk.weekStart.getTime() + idx * 86400000);
        const st = wk.days[d];
        if (dDt < period.start || dDt > period.end) {
          dayCellsInPeriod[d] = 'out';
          return;
        }
        dayCellsInPeriod[d] = st;
        if (st === 'onTime') { jhaOnTimeW++; anyInPeriod = true; }
        else if (st === 'late') { jhaLateW++; anyInPeriod = true; }
        else if (st === 'missing') { jhaMissingW++; anyInPeriod = true; }
        else if (st === 'pending') { jhaPendingW++; anyInPeriod = true; }
        else if (st === 'holiday') { anyInPeriod = true; }

        if (st === 'onTime' || st === 'late' || st === 'missing' || st === 'pending') {
          if (!firstD || dDt < firstD) firstD = dDt;
          if (!lastD || dDt > lastD) lastD = dDt;
        }
      });

      const monInPeriod = wk.mondayDate >= period.start && wk.mondayDate <= period.end;
      const weeklyStateInPeriod = monInPeriod ? wk.weekly : 'out';
      if (monInPeriod && wk.weekly !== 'na') anyInPeriod = true;

      if (!anyInPeriod) return;

      const acc = ensureForemanJob(wk.foreman, wk.baseJob);
      if (!acc) return;

      acc.jhaOnTime += jhaOnTimeW;
      acc.jhaLate += jhaLateW;
      acc.jhaMissing += jhaMissingW;
      acc.jhaPending += jhaPendingW;

      if (weeklyStateInPeriod === 'onTime') acc.weeklyOnTime++;
      else if (weeklyStateInPeriod === 'late') acc.weeklyLate++;
      else if (weeklyStateInPeriod === 'missing') acc.weeklyMissing++;
      else if (weeklyStateInPeriod === 'pending') acc.weeklyPending++;

      const effFirst = firstD || (monInPeriod && wk.weekly !== 'na' ? wk.mondayDate : null);
      const effLast = lastD || (monInPeriod && wk.weekly !== 'na' ? wk.mondayDate : null);
      if (effFirst && (!acc.firstWorkDate || effFirst < acc.firstWorkDate)) acc.firstWorkDate = effFirst;
      if (effLast && (!acc.lastWorkDate || effLast > acc.lastWorkDate)) acc.lastWorkDate = effLast;

      acc.weeks.push({
        weekStart: wk.weekStart,
        weekStartStr: this.formatDateUs(wk.weekStart),
        days: dayCellsInPeriod,
        weekly: weeklyStateInPeriod,
        status: wk.status,
        reattributedFrom: wk.reattributedFrom || '',
        jhaSummary: `${jhaOnTimeW + jhaLateW}/${jhaOnTimeW + jhaLateW + jhaMissingW}`
      });
    });

    // 7b. Ensure Active & On Hold (and overlapping Completed) Job Tracking rows appear even before first compliance week
    jtByBaseJob.forEach(jt => {
      if (!jt.foreman || jt.status === 'Pending Start') return;
      const overlapsPeriod = (() => {
        if (jt.status === 'Active' || jt.status === 'On Hold') {
          // Always show currently Active or On Hold jobs when viewing current YTD period
          if (period.isYtd) return true;
          const st = jt.startDate;
          return !st || st <= period.end;
        }
        if (jt.status === 'Completed') {
          const st = jt.startDate;
          const en = jt.actualEndDate;
          if (en && en >= period.start && en <= period.end) return true;
          if (st && st >= period.start && st <= period.end) return true;
          if (st && en && st <= period.end && en >= period.start) return true;
        }
        return false;
      })();

      if (overlapsPeriod) {
        ensureForemanJob(jt.foreman, jt.jobNumber);
      }
    });

    // 7c. Attach Monthly Inspection results to attributed foreman/job
    jobMonthEval.forEach(ev => {
      const fm = ev.attributedForeman;
      if (!fm || fm === 'Unassigned') return;
      const acc = ensureForemanJob(fm, ev.baseJob);
      if (!acc) return;

      acc.monthlyDetails.push(ev);
      if (ev.outcome === 'onTime') acc.monthlyOnTime++;
      else if (ev.outcome === 'late') acc.monthlyLate++;
      else if (ev.outcome === 'missing') acc.monthlyMissing++;
      else if (ev.outcome === 'pending') acc.monthlyPending++;
      else if (ev.outcome === 'exempt_short') acc.monthlyExempt++;
    });

    // 7d. Ensure jobs with Incidents or Site Audits inside the selected period are never silently dropped
    // (e.g., an October FY27 incident logged on a -26 job whose last SC week was in September FY26)
    const ensureJobsFromRecords = (recordsByJobMap) => {
      recordsByJobMap.forEach((list, baseJob) => {
        list.forEach(rec => {
          if (rec.foreman && isValidForemanName(rec.foreman)) {
            ensureForemanJob(rec.foreman, baseJob);
          }
        });
      });
    };
    ensureJobsFromRecords(incidentsByJob);
    ensureJobsFromRecords(auditsByJob);
    ensureJobsFromRecords(jhaFailsByJob);

    // -----------------------------------------------------------------------
    // 8. Index All 9 Equipment Tables & Swap Pick Lists + 60-Day Expiring Certs
    // -----------------------------------------------------------------------
    const EQUIPMENT_SPECS = [
      { key: 'gloves', swapKey: 'glove_swaps', label: 'Rubber Gloves', shortLabel: 'Gloves', icon: '🧤', idCols: ['Glove', 'Glove #', 'Item #'], specCols: ['Size', 'Class'], dateCols: ['Change Out Date'] },
      { key: 'sleeves', swapKey: 'sleeve_swaps', label: 'Rubber Sleeves', shortLabel: 'Sleeves', icon: '🦾', idCols: ['Sleeve', 'Sleeve #', 'Item #'], specCols: ['Size', 'Class'], dateCols: ['Change Out Date'] },
      { key: 'blankets', swapKey: 'blanket_swaps', label: 'Rubber Blankets', shortLabel: 'Blankets', icon: '🔲', idCols: ['Blanket', 'Blanket #', 'Item #'], specCols: ['Type', 'Class'], dateCols: ['Change Out Date'] },
      { key: 'macks', swapKey: 'mack_swaps', label: 'MACKs', shortLabel: 'MACKs', icon: '🧱', idCols: ['MACK', 'MACK #', 'Item #'], specCols: ['KV', 'Size', 'Length'], dateCols: ['Change Out Date'] },
      { key: 'hv_testers', swapKey: 'hv_tester_swaps', label: 'HV Testers', shortLabel: 'HV Tester', icon: '⚡', idCols: ['HVT #', 'Item #', 'Serial #'], specCols: ['Model', 'KV'], dateCols: ['Change Out Date'] },
      { key: 'phasing_sets', swapKey: 'phasing_set_swaps', label: 'Phasing Sets', shortLabel: 'Phasing Set', icon: '⚡', idCols: ['Phasing Set', 'Phasing Set #', 'Item #'], specCols: ['Model', 'KV'], dateCols: ['Replacement Date', 'Change Out Date'] },
      { key: 'grounds', swapKey: 'ground_swaps', label: 'Grounds', shortLabel: 'Grounds', icon: '🔌', idCols: ['Serial #', 'Ground #', 'Item #'], specCols: ['Type', 'Size', 'Length'], dateCols: ['Change Out Date'] },
      { key: 'hot_sticks', swapKey: 'hot_stick_swaps', label: 'Hot Sticks', shortLabel: 'Hot Stick', icon: '🔴', idCols: ['Item #', 'Serial #'], specCols: ['Type', 'Length'], dateCols: ['Change Out Date'] },
      { key: 'aed', swapKey: 'aed_swaps', label: 'AED Units', shortLabel: 'AED', icon: '🏥', idCols: ['AED', 'AED #', 'Item #', 'Serial #'], specCols: ['Model'], dateCols: ['Pad Expiration', 'Change Out Date'] }
    ];

    const NON_PERSON_HOLDERS = new Set([
      '', 'on shelf', 'in stock', 'shelf', 'storage', 'available', 'unassigned',
      'in testing', 'arnett', 'jm test', 'arnett / jm test', 'lab', 'testing',
      'packed for testing', 'packed for delivery', 'failed rubber', 'failed',
      'not repairable', 'destroyed', 'lost', 'previous employee', 'new',
      'brand new', 'brand new (on shelf)', 'on shelf (new purchase)', 'n/a', 'none', 'unknown'
    ]);

    // Pick-list map: `${equipKey}|${itemNumLower}` -> pickItemNum
    const swapPickMap = new Map();
    EQUIPMENT_SPECS.forEach(spec => {
      const swTbl = this.db ? this.db.getTable(spec.swapKey) : null;
      if (!swTbl || !Array.isArray(swTbl.rows)) return;
      swTbl.rows.forEach(r => {
        const stg = String(r['Status'] || r['Stage'] || '').toLowerCase();
        if (stg.includes('complete') || stg.includes('archived') || stg.includes('swapped')) return;
        const curItem = String(
          r['Current Glove #'] || r['Current Sleeve #'] || r['Current Blanket #'] ||
          r['Current MACK #'] || r['Current HV Tester #'] || r['Current Phasing Set #'] ||
          r['Current AED #'] || r['Current Hot Stick #'] || r['Current Item #'] ||
          r['Serial #'] || r['Item #'] || ''
        ).trim();
        const pickItem = String(
          r['Pick List Item #'] || r['Pick List Glove #'] || r['Pick List Sleeve #'] || r['Pick List Blanket #'] ||
          r['Pick List MACK #'] || r['Pick List HV Tester #'] || r['Pick List Phasing Set #'] ||
          r['Pick List AED #'] || r['Pick List Serial #'] ||
          r['Pick List'] || ''
        ).trim();
        if (curItem && pickItem && pickItem !== '—' && pickItem !== '-') {
          swapPickMap.set(`${spec.key}|${curItem.toLowerCase()}`, pickItem);
        }
      });
    });

    // Equipment map: canonicalEmployeeName -> Array of assigned items
    const equipmentByEmployee = new Map();
    const todayNoon = period.today;

    EQUIPMENT_SPECS.forEach(spec => {
      const tbl = this.db ? this.db.getTable(spec.key) : null;
      if (!tbl || !Array.isArray(tbl.rows)) return;
      tbl.rows.forEach(r => {
        const rawAssigned = String(r['Assigned To'] || '').trim();
        const rawStatus = String(r['Status'] || '').trim().toLowerCase();
        if (!rawAssigned || NON_PERSON_HOLDERS.has(rawAssigned.toLowerCase())) return;
        if (['lost', 'failed rubber', 'failed', 'destroyed', 'on shelf', 'in stock', 'in testing', 'retired'].includes(rawStatus)) return;

        const canonical = this.resolveCanonicalName(rawAssigned, aliasMap);
        if (!canonical || NON_PERSON_HOLDERS.has(canonical.toLowerCase())) return;

        let itemNum = '';
        for (const col of spec.idCols) {
          if (r[col] !== undefined && String(r[col]).trim() !== '') {
            itemNum = String(r[col]).trim();
            break;
          }
        }
        if (!itemNum) return;

        const specParts = [];
        spec.specCols.forEach(col => {
          const val = String(r[col] || '').trim();
          if (val && val !== '—' && val !== 'N/A') {
            if (col === 'Class') specParts.push(`Cl ${val}`);
            else if (col === 'Size') specParts.push(`Sz ${val}`);
            else specParts.push(val);
          }
        });

        let changeOutRaw = '';
        for (const col of spec.dateCols) {
          if (r[col] !== undefined && String(r[col]).trim() !== '') {
            changeOutRaw = r[col];
            break;
          }
        }
        const changeOutDt = this.parseDate(changeOutRaw);
        const diffDays = changeOutDt
          ? Math.round((changeOutDt.getTime() - todayNoon.getTime()) / 86400000)
          : null;

        let urgency = 'current';
        if (diffDays === null) urgency = 'unknown';
        else if (diffDays < 0) urgency = 'overdue';
        else if (diffDays <= 30) urgency = 'due_soon';
        else if (diffDays <= 60) urgency = 'upcoming';

        const pickItem = swapPickMap.get(`${spec.key}|${itemNum.toLowerCase()}`) || null;

        if (!equipmentByEmployee.has(canonical)) equipmentByEmployee.set(canonical, []);
        equipmentByEmployee.get(canonical).push({
          categoryKey: spec.key,
          categoryLabel: spec.label,
          shortLabel: spec.shortLabel,
          icon: spec.icon,
          itemNum,
          specText: specParts.join(' · ') || '—',
          changeOutDate: changeOutDt,
          changeOutStr: changeOutDt ? this.formatDateUs(changeOutDt) : '—',
          diffDays,
          urgency,
          pickItem
        });
      });
    });

    // Expiring Certs (<= 60 days, including expired) by canonical employee
    const certsByEmployee = new Map();
    const certTable = this.db ? this.db.getTable('expiring_certs') : null;
    if (certTable && Array.isArray(certTable.rows)) {
      certTable.rows.forEach(r => {
        const rawEmp = String(r['Employee Name'] || r['Name'] || '').trim();
        const certName = String(r['Item Type'] || r['Cert Type'] || '').trim();
        const expRaw = r['Expiration Date'] || r['Expires'];
        if (!rawEmp || !certName || !expRaw || expRaw === 'N/A' || expRaw === 'No Date Set') return;
        const expDt = this.parseDate(expRaw);
        if (!expDt) return;
        const diffDays = Math.round((expDt.getTime() - todayNoon.getTime()) / 86400000);
        if (diffDays > 60) return;

        const canonical = this.resolveCanonicalName(rawEmp, aliasMap);
        if (!canonical) return;

        if (!certsByEmployee.has(canonical)) certsByEmployee.set(canonical, []);
        certsByEmployee.get(canonical).push({
          employee: canonical,
          cert: certName,
          expirationDate: expDt,
          expirationStr: this.formatDateUs(expDt),
          diffDays,
          isExpired: diffDays < 0,
          isUrgent: diffDays <= 30
        });
      });
    }

    // -----------------------------------------------------------------------
    // 8b. Index All-Roles Workday History (Crew Roster Snapshots + Employee History + SC)
    //     Allows showing both "Days as Foreman" (matching JHA denominator) AND a secondary
    //     "All roles: XXXd" count across Foreman + Journeyman/Operator/Apprentice roles.
    // -----------------------------------------------------------------------
    const scDaysByJobWeek = new Map(); // `${baseJob}|${wsKey}` -> { Sun..Sat: 'worked'|'holiday' }
    const allScWeeksMap = new Map();   // wsKey -> Date(Sunday noon)
    if (scTable && Array.isArray(scTable.rows)) {
      scTable.rows.forEach(r => {
        const ws = this.parseDate(r['Week Start'] || r['Week']);
        if (!ws) return;
        const sun = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() - ws.getDay(), 12, 0, 0);
        const wsKey = this.dateKey(sun);
        if (!allScWeeksMap.has(wsKey)) allScWeeksMap.set(wsKey, sun);
        const bj = this.getBaseJobNumber(r['Job Number'] || r['Crew'] || r['Job #'] || '');
        if (!bj) return;
        const k = `${bj}|${wsKey}`;
        if (!scDaysByJobWeek.has(k)) scDaysByJobWeek.set(k, {});
        const entry = scDaysByJobWeek.get(k);
        DAYS.forEach(d => {
          const st = this.classifyDayCell(r[d]);
          if (st === 'onTime' || st === 'late' || st === 'missing') entry[d] = 'worked';
          else if (!entry[d] && st === 'holiday') entry[d] = 'holiday';
        });
      });
    }
    const periodScWeeks = Array.from(allScWeeksMap.entries())
      .filter(([, sun]) => {
        const sat = new Date(sun.getTime() + 6 * 86400000);
        return sat >= period.start && sun <= period.end;
      })
      .sort((a, b) => a[1].getTime() - b[1].getTime());

    const snapshotObj = this.db
      ? (typeof this.db.getSnapshot === 'function' ? this.db.getSnapshot() : this.db.snapshot)
      : null;

    const holidaysDateSet = new Set();
    const rawHols = (snapshotObj && snapshotObj.configs && snapshotObj.configs.holidays) || [];
    if (Array.isArray(rawHols)) {
      rawHols.forEach(h => {
        const d = this.parseDate((h && typeof h === 'object') ? h.date : h);
        if (d) holidaysDateSet.add(this.dateKey(d));
      });
    }

    // Index Job Tracking skip-day schedules for fallback when a field job predates SC rows
    const jtSkipByJob = new Map();
    const DEFAULT_WORKWEEK_SKIP = { Sun: true, Mon: false, Tue: false, Wed: false, Thu: false, Fri: true, Sat: true };
    if (jtTable && Array.isArray(jtTable.rows)) {
      jtTable.rows.forEach(r => {
        const bj = this.getBaseJobNumber(r['Job Number'] || r['Job #'] || '');
        if (!bj) return;
        const skipMap = {};
        DAYS.forEach(d => {
          const v = r[`Skip ${d}`];
          skipMap[d] = v === true || String(v || '').toLowerCase() === 'true';
        });
        if (Object.values(skipMap).some(Boolean)) jtSkipByJob.set(bj, skipMap);
      });
    }

    // Index Crew Roster History weekly snapshots (when present for a week)
    // wsKey -> Map(canonicalName -> { job, isOff, skipMap })
    const rosterByWeek = new Map();
    const rawRosterHist = (snapshotObj && snapshotObj.configs && snapshotObj.configs.crew_roster_history) || null;
    if (rawRosterHist && typeof rawRosterHist === 'object') {
      Object.entries(rawRosterHist).forEach(([wkRaw, wkData]) => {
        if (!wkData || typeof wkData !== 'object') return;
        const wd = this.parseDate(wkData.weekDate || wkRaw);
        if (!wd) return;
        const sun = new Date(wd.getFullYear(), wd.getMonth(), wd.getDate() - wd.getDay(), 12, 0, 0);
        const wsKey = this.dateKey(sun);
        const empMap = new Map();
        if (Array.isArray(wkData.crews)) {
          wkData.crews.forEach(c => {
            const bj = this.getBaseJobNumber(c.jobNumber || '');
            const cSkip = {
              Sun: Boolean(c.isSkipSun), Mon: Boolean(c.isSkipMon), Tue: Boolean(c.isSkipTue),
              Wed: Boolean(c.isSkipWed), Thu: Boolean(c.isSkipThu), Fri: Boolean(c.isSkipFri), Sat: Boolean(c.isSkipSat)
            };
            const hasSkip = Object.values(cSkip).some(Boolean);
            (c.members || []).forEach(m => {
              const nm = this.resolveCanonicalName(m && m.name ? m.name : '', aliasMap);
              if (!nm) return;
              empMap.set(nm, { job: bj, isOff: false, skipMap: hasSkip ? cSkip : null });
            });
          });
        }
        if (wkData.sidePane && typeof wkData.sidePane === 'object') {
          const offBuckets = ['vacation', 'leave', 'quit', 'terminated', 'medical', 'workersComp'];
          offBuckets.forEach(bk => {
            const arr = wkData.sidePane[bk];
            if (!Array.isArray(arr)) return;
            arr.forEach(m => {
              const nm = this.resolveCanonicalName(typeof m === 'string' ? m : (m && m.name ? m.name : ''), aliasMap);
              if (nm && !empMap.has(nm)) empMap.set(nm, { job: '', isOff: true, skipMap: null });
            });
          });
        }
        if (empMap.size > 0) rosterByWeek.set(wsKey, empMap);
      });
    }

    // Index Employee History chronological events per canonical employee
    const OFF_LOC_RE = /\b(vacation|leave|medical|worker'?s?\s*comp|previous\s*employee|terminated|quit|layoff|laid\s*off|inactive)\b/i;
    const OFF_EVT_RE = /\b(vacation|time\s*off|terminated|termination|quit|layoff|laid\s*off)\b/i;
    const empHistByCanonical = new Map();
    const ehTable = this.db ? this.db.getTable('employee_history') : null;
    if (ehTable && Array.isArray(ehTable.rows)) {
      ehTable.rows.forEach(r => {
        const nm = this.resolveCanonicalName(r['Employee Name'] || r['Name'] || '', aliasMap);
        const dt = this.parseDate(r['Date']);
        if (!nm || !dt) return;
        if (!empHistByCanonical.has(nm)) empHistByCanonical.set(nm, []);
        empHistByCanonical.get(nm).push({
          date: dt,
          rowIdx: r._rowIdx || 0,
          job: this.getBaseJobNumber(r['Job Number'] || r['Job #'] || ''),
          loc: String(r['Location'] || '').trim(),
          evt: String(r['Event Type'] || '').trim()
        });
      });
      empHistByCanonical.forEach(list => list.sort((a, b) => (a.date.getTime() - b.date.getTime()) || (a.rowIdx - b.rowIdx)));
    }

    const computeAllRolesDaysForForeman = (foremanName, jobsList, empInfoObj) => {
      const foremanDateSet = new Set();
      const foremanWeekSet = new Set();
      jobsList.forEach(j => {
        (j.weeks || []).forEach(w => {
          const wsKey = this.dateKey(w.weekStart);
          DAYS.forEach((d, idx) => {
            const st = w.days && w.days[d];
            if (st === 'onTime' || st === 'late' || st === 'missing') {
              const dDt = new Date(w.weekStart.getTime() + idx * 86400000);
              foremanDateSet.add(this.dateKey(dDt));
              foremanWeekSet.add(wsKey);
            }
          });
        });
      });

      const allRoleDates = new Set(foremanDateSet);
      const prevMeta = prevEmpMeta.get(foremanName);
      const rawHire = (empInfoObj && empInfoObj.hireDate) || (prevMeta && prevMeta.hireDate) || null;
      const lastDayDt = (empInfoObj && empInfoObj.lastDay) || (prevMeta && prevMeta.lastDay) || null;
      const curJob = (empInfoObj && empInfoObj.primaryJob) || (prevMeta && prevMeta.primaryJob) || '';
      const events = empHistByCanonical.get(foremanName) || [];
      const earliestEvDt = events.length > 0 ? events[0].date : null;
      const effectiveHire = (rawHire && earliestEvDt && earliestEvDt < rawHire) ? earliestEvDt : rawHire;
      const maxDay = period.today < period.end ? period.today : period.end;

      periodScWeeks.forEach(([wsKey, sun]) => {
        if (foremanWeekSet.has(wsKey)) return;
        const sat = new Date(sun.getTime() + 6 * 86400000);
        if (effectiveHire && sat < effectiveHire) return;
        if (lastDayDt && sun > lastDayDt) return;

        let assignedJob = '';
        let isOff = false;
        let rosterSkip = null;

        const wkRoster = rosterByWeek.get(wsKey);
        if (wkRoster && wkRoster.has(foremanName)) {
          const rInfo = wkRoster.get(foremanName);
          assignedJob = rInfo.job;
          isOff = rInfo.isOff;
          rosterSkip = rInfo.skipMap;
        } else {
          const cutDt = new Date(sun.getTime() + 4 * 86400000);
          let latest = null;
          for (let i = 0; i < events.length; i++) {
            if (events[i].date <= cutDt) latest = events[i];
            else break;
          }
          if (!latest && events.length > 0 && effectiveHire && effectiveHire <= sun && effectiveHire < new Date(2025, 11, 1)) {
            latest = events[0];
          }
          if (latest) {
            assignedJob = latest.job;
            if (OFF_LOC_RE.test(latest.loc) || OFF_EVT_RE.test(latest.evt)) isOff = true;
          } else if (curJob && effectiveHire && effectiveHire <= sun) {
            assignedJob = curJob;
          }
        }

        if (isOff || !assignedJob || assignedJob.startsWith('002-')) return;

        let scEntry = scDaysByJobWeek.get(`${assignedJob}|${wsKey}`);
        if (!scEntry) {
          const jp = assignedJob.match(/^(\d{2,4})-(\d{2})$/);
          if (jp) {
            const yy = parseInt(jp[2], 10);
            scEntry = scDaysByJobWeek.get(`${jp[1]}-${String(yy + 1).padStart(2, '0')}|${wsKey}`)
              || scDaysByJobWeek.get(`${jp[1]}-${String(Math.max(0, yy - 1)).padStart(2, '0')}|${wsKey}`);
          }
        }

        if (scEntry) {
          DAYS.forEach((d, idx) => {
            const dDt = new Date(sun.getTime() + idx * 86400000);
            if (dDt < period.start || dDt > period.end) return;
            if (effectiveHire && dDt < effectiveHire) return;
            if (lastDayDt && dDt > lastDayDt) return;
            if (scEntry[d] === 'worked') allRoleDates.add(this.dateKey(dDt));
          });
        } else if (!assignedJob.startsWith('005-')) {
          const skipMap = rosterSkip || jtSkipByJob.get(assignedJob) || DEFAULT_WORKWEEK_SKIP;
          DAYS.forEach((d, idx) => {
            if (skipMap[d]) return;
            const dDt = new Date(sun.getTime() + idx * 86400000);
            if (dDt < period.start || dDt > maxDay) return;
            if (effectiveHire && dDt < effectiveHire) return;
            if (lastDayDt && dDt > lastDayDt) return;
            const dk = this.dateKey(dDt);
            if (holidaysDateSet.has(dk)) return;
            allRoleDates.add(dk);
          });
        }
      });

      return {
        foremanUniqueDays: foremanDateSet.size,
        totalDaysAllRoles: allRoleDates.size
      };
    };

    // -----------------------------------------------------------------------
    // 9. Build Final Foreman Packets (Cover + Current State + Sorted Job Cards)
    // -----------------------------------------------------------------------
    const STATUS_SORT = { 'Active': 1, 'On Hold': 2, 'Handed Off': 3, 'FY Transition': 4, 'Completed': 5, 'Pending Start': 6 };
    const foremen = [];

    foremanJobsMap.forEach((jMap, foremanName) => {
      const empInfo = empByCanonical.get(foremanName);
      const jobs = [];

      const makeIncidentDedupKey = (inc) => {
        const empToks = String(inc.involvedEmployees || '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim()
          .split(/\s+/)
          .filter(t => t.length > 2)
          .slice(0, 4)
          .sort()
          .join('_');
        if (inc.dateStr && inc.jobNumber && empToks) {
          return `${inc.dateStr}|${inc.jobNumber}|${empToks}`;
        }
        return `${inc.dateStr}|${inc.jobNumber}|${inc.type}|${inc.description.slice(0, 40)}`;
      };
      const isBetterIncRevision = (cand, prev) => {
        const candMod = /modified/i.test(cand.pdfFilename || '');
        const prevMod = /modified/i.test(prev.pdfFilename || '');
        if (candMod !== prevMod) return candMod;
        return (cand.description || '').length > (prev.description || '').length;
      };

      jMap.forEach(acc => {
        acc.weeks.sort((a, b) => b.weekStart.getTime() - a.weekStart.getTime()); // newest week first
        acc.monthlyDetails.sort((a, b) => a.monthKey.localeCompare(b.monthKey));

        const jha = this.computeMetricStats(acc.jhaOnTime, acc.jhaLate, acc.jhaMissing, acc.jhaPending);
        const weekly = this.computeMetricStats(acc.weeklyOnTime, acc.weeklyLate, acc.weeklyMissing, acc.weeklyPending);
        const monthly = this.computeMetricStats(acc.monthlyOnTime, acc.monthlyLate, acc.monthlyMissing, acc.monthlyPending, acc.monthlyExempt);

        // Site audits & incidents on this job in period (attributed by Job # + date to the foreman running it; deduplicated across PDF revisions)
        const jobAudits = (auditsByJob.get(acc.jobNumber) || []).filter(a => !a.foreman || a.foreman === foremanName);
        const rawJobIncidents = (incidentsByJob.get(acc.jobNumber) || []).filter(i => !i.foreman || i.foreman === foremanName);
        const dedupJobIncMap = new Map();
        rawJobIncidents.forEach(inc => {
          const dk = makeIncidentDedupKey(inc);
          const prev = dedupJobIncMap.get(dk);
          if (!prev || isBetterIncRevision(inc, prev)) {
            dedupJobIncMap.set(dk, inc);
          }
        });
        const jobIncidents = Array.from(dedupJobIncMap.values());
        const rawJobJhaFails = (jhaFailsByJob.get(acc.jobNumber) || []).filter(jf => !jf.foreman || jf.foreman === foremanName);
        const dedupJobFailMap = new Map();
        rawJobJhaFails.forEach(jf => {
          const fk = `${jf.weekStartStr}|${jf.jobNumber}`;
          const prev = dedupJobFailMap.get(fk);
          if (!prev || (jf.qualityComments || '').length > (prev.qualityComments || '').length) {
            dedupJobFailMap.set(fk, jf);
          }
        });
        const jobJhaFailures = Array.from(dedupJobFailMap.values()).sort((a, b) => b.weekStart.getTime() - a.weekStart.getTime());
        const jhaFailByWeekStr = new Map(jobJhaFailures.map(jf => [jf.weekStartStr, jf]));

        // Finalized weeks where Daily JHAs were scheduled/finalized (excludes weekly-only 005-* crews)
        const finalizedJhaWeeks = acc.weeks.filter(w =>
          DAYS.some(d => w.days[d] === 'onTime' || w.days[d] === 'late' || w.days[d] === 'missing')
        ).length;
        const jhaEvalWeeks = Math.max(finalizedJhaWeeks, jobJhaFailures.length);
        const jhaPassedWeeks = Math.max(0, jhaEvalWeeks - jobJhaFailures.length);
        const jhaQuality = {
          evaluatedWeeks: jhaEvalWeeks,
          passedWeeks: jhaPassedWeeks,
          failedWeeks: jobJhaFailures.length,
          passRatePct: jhaEvalWeeks > 0 ? Math.round((jhaPassedWeeks / jhaEvalWeeks) * 100) : null
        };

        jobAudits.sort((a, b) => b.date.getTime() - a.date.getTime());
        jobIncidents.sort((a, b) => b.date.getTime() - a.date.getTime());
        const jobEqAudits = (eqAuditsByJob.get(acc.jobNumber) || [])
          .filter(a => !a.foreman || a.foreman === foremanName)
          .sort((a, b) => b.date.getTime() - a.date.getTime());

        const jobGrade = this.computeForemanGrade({
          ytdJha: jha,
          jhaQuality,
          ytdWeekly: weekly,
          ytdMonthly: monthly,
          daysWorked: jha.expected,
          weeklyExpected: weekly.expected
        });

        jobs.push({
          ...acc,
          daysWorked: jha.expected, // finalized scheduled workdays (onTime + late + missing)
          weeksWorked: acc.weeks.length,
          jha,
          weekly,
          monthly,
          siteAudits: jobAudits,
          siteAuditCorrections: jobAudits.filter(a => a.hasCorrections).length,
          equipmentAudits: jobEqAudits,
          incidents: jobIncidents,
          jhaFailures: jobJhaFailures,
          jhaFailByWeekStr,
          jhaQuality,
          grade: jobGrade
        });
      });

      // Sort jobs: Active -> On Hold -> Handed Off -> Completed (newest work date first within status)
      jobs.sort((a, b) => {
        const sa = STATUS_SORT[a.status] || 9;
        const sb = STATUS_SORT[b.status] || 9;
        if (sa !== sb) return sa - sb;
        const ta = (a.lastWorkDate || a.actualEndDate || a.startDate || new Date(0)).getTime();
        const tb = (b.lastWorkDate || b.actualEndDate || b.startDate || new Date(0)).getTime();
        if (tb !== ta) return tb - ta;
        return a.jobNumber.localeCompare(b.jobNumber, undefined, { numeric: true });
      });

      // Weighted YTD Cover Page Totals across ALL jobs in period
      const allRolesStats = computeAllRolesDaysForForeman(foremanName, jobs, empInfo);
      const totals = {
        daysWorked: 0,
        foremanUniqueDays: allRolesStats.foremanUniqueDays,
        totalDaysAllRoles: allRolesStats.totalDaysAllRoles,
        totalJobs: jobs.length,
        activeJobsCount: 0,
        onHoldJobsCount: 0,
        handedOffJobsCount: 0,
        fyTransitionJobsCount: 0,
        completedJobsCount: 0,
        jhaOnTime: 0, jhaLate: 0, jhaMissing: 0, jhaPending: 0,
        weeklyOnTime: 0, weeklyLate: 0, weeklyMissing: 0, weeklyPending: 0,
        monthlyOnTime: 0, monthlyLate: 0, monthlyMissing: 0, monthlyPending: 0, monthlyExempt: 0,
        siteAuditsCount: 0,
        siteAuditCorrectionsCount: 0,
        equipmentAuditsCount: 0,
        equipmentAuditsCompletedCount: 0,
        equipmentAuditsDraftCount: 0,
        incidentsCount: 0,
        jhaFailsCount: 0
      };

      jobs.forEach(j => {
        totals.daysWorked += j.daysWorked;
        if (j.status === 'Active') totals.activeJobsCount++;
        else if (j.status === 'On Hold') totals.onHoldJobsCount++;
        else if (j.status === 'Handed Off') totals.handedOffJobsCount++;
        else if (j.status === 'FY Transition') totals.fyTransitionJobsCount++;
        else if (j.status === 'Completed') totals.completedJobsCount++;

        totals.jhaOnTime += j.jha.onTime;
        totals.jhaLate += j.jha.late;
        totals.jhaMissing += j.jha.missing;
        totals.jhaPending += j.jha.pending;

        totals.weeklyOnTime += j.weekly.onTime;
        totals.weeklyLate += j.weekly.late;
        totals.weeklyMissing += j.weekly.missing;
        totals.weeklyPending += j.weekly.pending;

        totals.monthlyOnTime += j.monthly.onTime;
        totals.monthlyLate += j.monthly.late;
        totals.monthlyMissing += j.monthly.missing;
        totals.monthlyPending += j.monthly.pending;
        totals.monthlyExempt += j.monthly.exempt;
      });

      // Deduplicated YTD audits & incidents for Cover Page across this foreman's jobs + direct foreman matches
      const seenAuditKeys = new Set();
      const foremanAudits = [];
      const addAudit = (a) => {
        const k = `${a.dateStr}|${a.jobNumber}|${a.inspector}|${a.summary.slice(0, 40)}`;
        if (!seenAuditKeys.has(k)) {
          seenAuditKeys.add(k);
          foremanAudits.push(a);
        }
      };
      jobs.forEach(j => j.siteAudits.forEach(addAudit));
      (auditsByForeman.get(foremanName) || []).forEach(addAudit);
      totals.siteAuditsCount = foremanAudits.length;
      totals.siteAuditCorrectionsCount = foremanAudits.filter(a => a.hasCorrections).length;

      const seenEqAuditIds = new Set();
      const foremanEqAudits = [];
      const addEqAudit = (ea) => {
        const k = ea.id || `${ea.dateStr}|${ea.jobNumber}|${ea.campaignName}`;
        if (!seenEqAuditIds.has(k)) {
          seenEqAuditIds.add(k);
          foremanEqAudits.push(ea);
        }
      };
      jobs.forEach(j => (j.equipmentAudits || []).forEach(addEqAudit));
      (eqAuditsByForeman.get(foremanName) || []).forEach(addEqAudit);
      foremanEqAudits.sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));
      totals.equipmentAuditsCount = foremanEqAudits.length;
      totals.equipmentAuditsCompletedCount = foremanEqAudits.filter(a => a.isArchived || a.isSubmitted).length;
      totals.equipmentAuditsDraftCount = foremanEqAudits.filter(a => a.isDraft).length;

      const seenIncMap = new Map();
      const addInc = (inc) => {
        const k = makeIncidentDedupKey(inc);
        const prev = seenIncMap.get(k);
        if (!prev || isBetterIncRevision(inc, prev)) {
          seenIncMap.set(k, inc);
        }
      };
      jobs.forEach(j => j.incidents.forEach(addInc));
      (incidentsByForeman.get(foremanName) || []).forEach(addInc);
      const foremanIncidents = Array.from(seenIncMap.values());
      totals.incidentsCount = foremanIncidents.length;

      const seenJhaFailMap = new Map();
      const addJhaFail = (jf) => {
        const k = `${jf.weekStartStr}|${jf.jobNumber}`;
        const prev = seenJhaFailMap.get(k);
        if (!prev || (jf.qualityComments || '').length > (prev.qualityComments || '').length) {
          seenJhaFailMap.set(k, jf);
        }
      };
      jobs.forEach(j => (j.jhaFailures || []).forEach(addJhaFail));
      (jhaFailsByForeman.get(foremanName) || []).forEach(addJhaFail);
      const foremanJhaFailures = Array.from(seenJhaFailMap.values())
        .sort((a, b) => b.weekStart.getTime() - a.weekStart.getTime());
      totals.jhaFailsCount = foremanJhaFailures.length;

      const catCountMap = new Map();
      foremanJhaFailures.forEach(jf => {
        (jf.categories || []).forEach(cat => {
          catCountMap.set(cat, (catCountMap.get(cat) || 0) + 1);
        });
      });
      const jhaFailCategories = Array.from(catCountMap.entries())
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

      const fmEvalWeeks = Math.max(
        jobs.reduce((s, j) => s + (j.jhaQuality ? j.jhaQuality.evaluatedWeeks : 0), 0),
        foremanJhaFailures.length
      );
      const fmPassedWeeks = Math.max(0, fmEvalWeeks - foremanJhaFailures.length);
      const jhaQuality = {
        evaluatedWeeks: fmEvalWeeks,
        passedWeeks: fmPassedWeeks,
        failedWeeks: foremanJhaFailures.length,
        passRatePct: fmEvalWeeks > 0 ? Math.round((fmPassedWeeks / fmEvalWeeks) * 100) : null
      };

      const ytdJha = this.computeMetricStats(totals.jhaOnTime, totals.jhaLate, totals.jhaMissing, totals.jhaPending);
      const ytdWeekly = this.computeMetricStats(totals.weeklyOnTime, totals.weeklyLate, totals.weeklyMissing, totals.weeklyPending);
      const ytdMonthly = this.computeMetricStats(totals.monthlyOnTime, totals.monthlyLate, totals.monthlyMissing, totals.monthlyPending, totals.monthlyExempt);

      const isPreviousEmployee = Boolean(
        (empInfo && !empInfo.isActive) || (!empInfo && prevPeopleSet.has(foremanName))
      );

      // Build Current State (active employees only — never treat stale Active/On Hold JT rows on Previous Employees as live crews):
      // 1) Active-first: if foreman has >= 1 Active job, build Current State strictly from Active job(s)
      //    (noting any On Hold jobs in the header only, so bounced/stale On Hold crews don't mix in).
      // 2) On-Hold fallback: if foreman has 0 Active jobs and >= 1 On Hold job (e.g. vacation week),
      //    fall back to On Hold job(s) so their crew's equipment and expiring certs still appear.
      const activeJobs = [];
      const onHoldJobs = [];
      if (!isPreviousEmployee) {
        jtByBaseJob.forEach(jt => {
          if (jt.foreman !== foremanName) return;
          if (jt.status === 'Active') activeJobs.push(jt);
          else if (jt.status === 'On Hold') onHoldJobs.push(jt);
        });
      }

      // Sort jobs: primary job (from Employees.Job Number) first
      const empPrimaryJob = empInfo ? empInfo.primaryJob : '';
      const sortByPrimary = (a, b) => {
        if (a.jobNumber === empPrimaryJob && b.jobNumber !== empPrimaryJob) return -1;
        if (b.jobNumber === empPrimaryJob && a.jobNumber !== empPrimaryJob) return 1;
        return a.jobNumber.localeCompare(b.jobNumber, undefined, { numeric: true });
      };
      activeJobs.sort(sortByPrimary);
      onHoldJobs.sort(sortByPrimary);
      const onHoldJobNumbers = onHoldJobs.map(j => j.jobNumber);

      const currentStateMode = activeJobs.length > 0 ? 'active' : (onHoldJobs.length > 0 ? 'on_hold' : null);
      const stateJobs = currentStateMode === 'active' ? activeJobs : (currentStateMode === 'on_hold' ? onHoldJobs : []);
      const secondaryOnHoldJobs = currentStateMode === 'active' ? onHoldJobs : [];

      let currentState = null;
      if (stateJobs.length > 0) {
        const memberJobsMap = new Map(); // canonicalEmpName -> Set(jobNumbers)

        // Ensure foreman is included and linked to all current-state jobs
        memberJobsMap.set(foremanName, new Set(stateJobs.map(a => a.jobNumber)));

        stateJobs.forEach(sj => {
          const crewSet = activeEmployeesByJob.get(sj.jobNumber);
          if (crewSet) {
            crewSet.forEach(mName => {
              if (!memberJobsMap.has(mName)) memberJobsMap.set(mName, new Set());
              memberJobsMap.get(mName).add(sj.jobNumber);
            });
          }
        });

        const members = [];
        let totalItems = 0, overdueItems = 0, dueSoonItems = 0, currentItems = 0;
        const expiringCerts = [];

        memberJobsMap.forEach((jobSet, mName) => {
          const mEmp = empByCanonical.get(mName);
          const rawItems = equipmentByEmployee.get(mName) || [];
          const sortedItems = [...rawItems].sort((a, b) => {
            const urgOrder = { overdue: 0, due_soon: 1, upcoming: 2, current: 3, unknown: 4 };
            const ua = urgOrder[a.urgency] ?? 9;
            const ub = urgOrder[b.urgency] ?? 9;
            if (ua !== ub) return ua - ub;
            if (a.diffDays !== null && b.diffDays !== null && a.diffDays !== b.diffDays) {
              return a.diffDays - b.diffDays;
            }
            return a.categoryLabel.localeCompare(b.categoryLabel);
          });

          sortedItems.forEach(it => {
            totalItems++;
            if (it.urgency === 'overdue') overdueItems++;
            else if (it.urgency === 'due_soon') dueSoonItems++;
            else currentItems++;
          });

          const mCerts = certsByEmployee.get(mName) || [];
          mCerts.forEach(c => expiringCerts.push({ ...c, jobs: Array.from(jobSet) }));

          members.push({
            name: mName,
            isForeman: mName === foremanName,
            classification: mEmp ? mEmp.classification : (mName === foremanName ? 'F' : ''),
            classRank: mName === foremanName ? 0 : (mEmp ? mEmp.classRank : 50),
            location: mEmp ? mEmp.location : '',
            conditionTag: mEmp ? (mEmp.conditionTag || '') : '',
            activeJobs: Array.from(jobSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
            equipment: sortedItems,
            overdueCount: sortedItems.filter(i => i.urgency === 'overdue').length,
            dueSoonCount: sortedItems.filter(i => i.urgency === 'due_soon').length
          });
        });

        members.sort((a, b) => {
          if (a.isForeman !== b.isForeman) return a.isForeman ? -1 : 1;
          if (a.classRank !== b.classRank) return a.classRank - b.classRank;
          return a.name.localeCompare(b.name);
        });

        expiringCerts.sort((a, b) => a.diffDays - b.diffDays || a.employee.localeCompare(b.employee));

        currentState = {
          mode: currentStateMode, // 'active' | 'on_hold'
          stateJobs,
          activeJobs,
          onHoldJobs: secondaryOnHoldJobs,
          activeJobCount: activeJobs.length,
          stateJobCount: stateJobs.length,
          members,
          memberCount: members.length,
          equipmentSummary: {
            total: totalItems,
            overdue: overdueItems,
            dueSoon: dueSoonItems,
            current: currentItems
          },
          expiringCerts,
          expiredCertsCount: expiringCerts.filter(c => c.isExpired).length,
          urgentCertsCount: expiringCerts.filter(c => !c.isExpired && c.isUrgent).length
        };
      }

      const homeLocation = (activeJobs[0] && activeJobs[0].location) ||
        (onHoldJobs[0] && onHoldJobs[0].location) ||
        (empInfo && empInfo.location) ||
        (jobs.find(j => j.location)?.location) || '—';

      const isCurrentForeman = !isPreviousEmployee && (activeJobs.length > 0 || onHoldJobNumbers.length > 0);
      const roleGroup = isCurrentForeman ? 'current' : (isPreviousEmployee ? 'previous' : 'former_role');
      const roleStatus = isCurrentForeman
        ? (activeJobs.length > 0 ? 'active_foreman' : 'on_hold_foreman')
        : (isPreviousEmployee ? 'previous_employee' : 'not_currently_foreman');
      const currentEmployeeJob = (empInfo && empInfo.isActive)
        ? (empInfo.primaryJob || empInfo.secondaryJob || '')
        : '';

      foremanAudits.sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));
      foremanIncidents.sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));

      const foremanGrade = this.computeForemanGrade({
        ytdJha,
        jhaQuality,
        ytdWeekly,
        ytdMonthly,
        daysWorked: totals.daysWorked,
        weeklyExpected: ytdWeekly.expected
      });

      foremen.push({
        name: foremanName,
        location: homeLocation,
        classification: empInfo ? empInfo.classification : 'F',
        hasActiveJob: activeJobs.length > 0,
        isCurrentForeman,
        isPreviousEmployee,
        roleGroup,
        roleStatus,
        currentEmployeeJob,
        conditionTag: empInfo ? (empInfo.conditionTag || '') : '',
        activeJobNumbers: activeJobs.map(a => a.jobNumber),
        onHoldJobNumbers,
        jobs,
        siteAudits: foremanAudits,
        equipmentAudits: foremanEqAudits,
        incidents: foremanIncidents,
        jhaFailures: foremanJhaFailures,
        jhaFailCategories,
        jhaQuality,
        grade: foremanGrade,
        totals,
        ytdJha,
        ytdWeekly,
        ytdMonthly,
        currentState
      });
    });

    // Global lookup of each person's current employment & foreman status (even if not in selected period)
    const currentActiveJobsByPerson = new Map();
    const currentHoldJobsByPerson = new Map();
    jtByBaseJob.forEach(jt => {
      if (!jt.foreman) return;
      if (jt.status === 'Active') {
        if (!currentActiveJobsByPerson.has(jt.foreman)) currentActiveJobsByPerson.set(jt.foreman, []);
        currentActiveJobsByPerson.get(jt.foreman).push(jt.jobNumber);
      } else if (jt.status === 'On Hold') {
        if (!currentHoldJobsByPerson.has(jt.foreman)) currentHoldJobsByPerson.set(jt.foreman, []);
        currentHoldJobsByPerson.get(jt.foreman).push(jt.jobNumber);
      }
    });

    const getPersonRoleStatus = (personName) => {
      const emp = empByCanonical.get(personName);
      const isPrev = Boolean((emp && !emp.isActive) || (!emp && prevPeopleSet.has(personName)));
      if (isPrev) return { roleStatus: 'previous_employee', roleGroup: 'previous', isCurrentForeman: false, isPreviousEmployee: true };
      const act = currentActiveJobsByPerson.get(personName) || [];
      const hld = currentHoldJobsByPerson.get(personName) || [];
      if (act.length > 0) return { roleStatus: 'active_foreman', roleGroup: 'current', isCurrentForeman: true, isPreviousEmployee: false };
      if (hld.length > 0) return { roleStatus: 'on_hold_foreman', roleGroup: 'current', isCurrentForeman: true, isPreviousEmployee: false };
      return { roleStatus: 'not_currently_foreman', roleGroup: 'former_role', isCurrentForeman: false, isPreviousEmployee: false };
    };

    // Build chronological Job Leadership History (Foreman Handoff Chain) across connected FY jobs (e.g. 011-26 -> 011-27)
    const weeksByBaseJobFull = new Map();
    mergedForemanJobWeeks.forEach(wk => {
      if (!isValidForemanName(wk.foreman)) return;
      if (!weeksByBaseJobFull.has(wk.baseJob)) weeksByBaseJobFull.set(wk.baseJob, []);
      weeksByBaseJobFull.get(wk.baseJob).push(wk);
    });

    const foremenInPeriodSet = new Set(foremen.map(f => f.name));
    const handoffCache = new Map();

    const getConnectedJobFamily = (baseJob) => {
      const set = new Set([baseJob]);
      // Follow forward via findFySuccessor
      let cur = baseJob;
      for (let i = 0; i < 3; i++) {
        const succ = findFySuccessor(cur);
        if (succ && succ.jobNumber && !set.has(succ.jobNumber)) {
          set.add(succ.jobNumber);
          cur = succ.jobNumber;
        } else break;
      }
      // Follow backward: explicit fyAliasMap or migrated in-place previous FY job (not in JT separately)
      let back = baseJob;
      for (let i = 0; i < 3; i++) {
        let prevJob = '';
        Object.keys(fyAliasMap).forEach(k => {
          if (this.getBaseJobNumber(fyAliasMap[k]) === back) {
            const bk = this.getBaseJobNumber(k);
            if (bk && bk !== back) prevJob = bk;
          }
        });
        if (!prevJob) {
          const m = String(back).match(/^(\d+)-(\d{2})$/);
          if (m) {
            const prevFyNum = parseInt(m[2], 10) - 1;
            if (prevFyNum >= 20) {
              const cand = `${m[1]}-${String(prevFyNum).padStart(2, '0')}`;
              if (!jtByBaseJob.has(cand) && (jobFullWeeks.has(cand) || weeksByBaseJobFull.has(cand))) {
                prevJob = cand;
              }
            }
          }
        }
        if (prevJob && !set.has(prevJob)) {
          set.add(prevJob);
          back = prevJob;
        } else break;
      }
      return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    };

    const getJobForemanHistory = (baseJob) => {
      const family = getConnectedJobFamily(baseJob);
      const cacheKey = family.join('|');
      if (handoffCache.has(cacheKey)) return handoffCache.get(cacheKey);

      const byFm = new Map();
      const latestJobInFamily = family[family.length - 1];
      const latestJt = jtByBaseJob.get(latestJobInFamily) || jtByBaseJob.get(baseJob);

      family.forEach(jn => {
        const wks = weeksByBaseJobFull.get(jn) || [];
        wks.forEach(wk => {
          if (!byFm.has(wk.foreman)) {
            byFm.set(wk.foreman, {
              foreman: wk.foreman,
              jobNumbers: new Set(),
              firstDate: wk.weekStart,
              lastDate: wk.weekStart,
              weeksCount: 0,
              primaryJobNumber: jn
            });
          }
          const rec = byFm.get(wk.foreman);
          rec.jobNumbers.add(jn);
          rec.weeksCount++;
          if (wk.weekStart < rec.firstDate) rec.firstDate = wk.weekStart;
          if (wk.weekStart >= rec.lastDate) {
            rec.lastDate = wk.weekStart;
            rec.primaryJobNumber = jn;
          }
        });
      });

      if (latestJt && latestJt.foreman && isValidForemanName(latestJt.foreman)) {
        if (!byFm.has(latestJt.foreman)) {
          const dt = latestJt.startDate || period.today;
          byFm.set(latestJt.foreman, {
            foreman: latestJt.foreman,
            jobNumbers: new Set([latestJt.jobNumber]),
            firstDate: dt,
            lastDate: dt,
            weeksCount: 0,
            primaryJobNumber: latestJt.jobNumber
          });
        } else {
          const rec = byFm.get(latestJt.foreman);
          rec.jobNumbers.add(latestJt.jobNumber);
          rec.primaryJobNumber = latestJt.jobNumber;
        }
      }

      const chain = Array.from(byFm.values()).map(rec => {
        const isCurrentOwner = Boolean(
          latestJt && latestJt.foreman === rec.foreman &&
          (latestJt.status === 'Active' || latestJt.status === 'On Hold')
        );
        const roleMeta = getPersonRoleStatus(rec.foreman);
        return {
          foreman: rec.foreman,
          jobNumbers: Array.from(rec.jobNumbers).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
          primaryJobNumber: rec.primaryJobNumber,
          firstDate: rec.firstDate,
          lastDate: rec.lastDate,
          firstDateStr: this.formatDateUs(rec.firstDate),
          lastDateStr: isCurrentOwner ? 'Present' : this.formatDateUs(rec.lastDate),
          weeksCount: rec.weeksCount,
          isCurrentOwner,
          inCurrentPeriod: foremenInPeriodSet.has(rec.foreman),
          fallbackCalendarYear: rec.lastDate ? rec.lastDate.getFullYear() : period.year,
          ...roleMeta
        };
      });

      chain.sort((a, b) => {
        if (a.isCurrentOwner !== b.isCurrentOwner) return a.isCurrentOwner ? 1 : -1;
        const ta = a.firstDate ? a.firstDate.getTime() : 0;
        const tb = b.firstDate ? b.firstDate.getTime() : 0;
        if (ta !== tb) return ta - tb;
        return a.foreman.localeCompare(b.foreman);
      });

      const result = chain.length > 1 ? chain : [];
      handoffCache.set(cacheKey, result);
      return result;
    };

    foremen.forEach(fm => {
      fm.jobs.forEach(j => {
        j.foremanHistory = getJobForemanHistory(j.jobNumber);
      });
    });

    // Sort Foremen: Active Foremen -> On Hold Foremen -> Active (Not Currently Foreman) -> Previous Employees
    const ROLE_SORT = {
      active_foreman: 1,
      on_hold_foreman: 2,
      not_currently_foreman: 3,
      previous_employee: 4
    };
    foremen.sort((a, b) => {
      const ra = ROLE_SORT[a.roleStatus] || 9;
      const rb = ROLE_SORT[b.roleStatus] || 9;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });

    const roleCounts = {
      all: foremen.length,
      current: foremen.filter(f => f.roleGroup === 'current').length,
      former_role: foremen.filter(f => f.roleGroup === 'former_role').length,
      previous: foremen.filter(f => f.roleGroup === 'previous').length
    };

    // Company-wide weighted averages for the selected period (for benchmark markers on every report card)
    let coJhaOT = 0, coJhaL = 0, coJhaM = 0, coJhaP = 0;
    let coWkOT = 0, coWkL = 0, coWkM = 0, coWkP = 0;
    let coMoOT = 0, coMoL = 0, coMoM = 0, coMoP = 0, coMoEx = 0;
    let coDaysSum = 0, coDaysForemen = 0;
    let coJobsSum = 0, coAuditsSum = 0, coEqAuditsSum = 0, coIncSum = 0;
    let coJhaFailsSum = 0, coJhaEvalWeeksSum = 0;

    foremen.forEach(f => {
      coJhaOT += f.totals.jhaOnTime;
      coJhaL += f.totals.jhaLate;
      coJhaM += f.totals.jhaMissing;
      coJhaP += f.totals.jhaPending;

      coWkOT += f.totals.weeklyOnTime;
      coWkL += f.totals.weeklyLate;
      coWkM += f.totals.weeklyMissing;
      coWkP += f.totals.weeklyPending;

      coMoOT += f.totals.monthlyOnTime;
      coMoL += f.totals.monthlyLate;
      coMoM += f.totals.monthlyMissing;
      coMoP += f.totals.monthlyPending;
      coMoEx += f.totals.monthlyExempt;

      if (f.totals.daysWorked > 0) {
        coDaysSum += f.totals.daysWorked;
        coDaysForemen++;
      }
      coJobsSum += f.totals.totalJobs;
      coAuditsSum += f.totals.siteAuditsCount;
      coEqAuditsSum += (f.totals.equipmentAuditsCount || 0);
      coIncSum += f.totals.incidentsCount;
      coJhaFailsSum += (f.totals.jhaFailsCount || 0);
      coJhaEvalWeeksSum += (f.jhaQuality ? f.jhaQuality.evaluatedWeeks : 0);
    });

    const round1 = (v) => Math.round(v * 10) / 10;
    const fmCount = foremen.length || 1;
    const jhaFailDenom = coDaysForemen > 0 ? coDaysForemen : fmCount;
    const coJhaStats = this.computeMetricStats(coJhaOT, coJhaL, coJhaM, coJhaP);
    const coWeeklyStats = this.computeMetricStats(coWkOT, coWkL, coWkM, coWkP);
    const coMonthlyStats = this.computeMetricStats(coMoOT, coMoL, coMoM, coMoP, coMoEx);
    const coJhaQualPct = coJhaEvalWeeksSum > 0
      ? Math.round((Math.max(0, coJhaEvalWeeksSum - coJhaFailsSum) / coJhaEvalWeeksSum) * 100)
      : null;
    const gradedForemen = foremen.filter(f => f.grade && f.grade.score !== null && !f.grade.isLowSample);
    const fallbackGraded = gradedForemen.length > 0 ? gradedForemen : foremen.filter(f => f.grade && f.grade.score !== null);
    const avgGradeScore = fallbackGraded.length > 0
      ? Math.round(fallbackGraded.reduce((s, f) => s + f.grade.score, 0) / fallbackGraded.length)
      : null;
    const companyGradeMeta = this.scoreToLetterGrade(avgGradeScore);

    const companyAverages = {
      foremenCount: foremen.length,
      fieldForemenCount: coDaysForemen,
      jha: coJhaStats,
      weekly: coWeeklyStats,
      monthly: coMonthlyStats,
      avgDaysWorked: coDaysForemen > 0 ? Math.round(coDaysSum / coDaysForemen) : 0,
      avgJobsWorked: foremen.length > 0 ? round1(coJobsSum / fmCount) : 0,
      avgSiteAudits: foremen.length > 0 ? round1(coAuditsSum / fmCount) : 0,
      avgEquipmentAudits: foremen.length > 0 ? round1(coEqAuditsSum / fmCount) : 0,
      avgIncidents: foremen.length > 0 ? round1(coIncSum / fmCount) : 0,
      totalJhaFails: coJhaFailsSum,
      avgJhaFails: foremen.length > 0 ? round1(coJhaFailsSum / jhaFailDenom) : 0,
      jhaQualityPassPct: coJhaQualPct,
      avgGradeScore,
      grade: { score: avgGradeScore, ...companyGradeMeta }
    };

    const model = {
      period,
      availableYears,
      foremen,
      foremenMap: new Map(foremen.map(f => [f.name, f])),
      roleCounts,
      companyAverages,
      generatedAt: refDate
    };
    if (options.cache !== false) {
      this.cachedModel = model;
    }
    return model;
  }

  // =========================================================================
  // Page List Builder (for Selected Foreman)
  // =========================================================================

  getFilteredJobsForForeman(foremanPacket, { includeAllStatuses = false } = {}) {
    if (!foremanPacket) return [];
    if (includeAllStatuses) return [...foremanPacket.jobs];
    return foremanPacket.jobs.filter(j => {
      if (j.status === 'Active') return this.statusFilters['Active'] !== false;
      if (j.status === 'On Hold') return this.statusFilters['On Hold'] !== false;
      if (j.status === 'Completed' || j.status === 'Handed Off' || j.status === 'FY Transition') return this.statusFilters['Completed'] !== false;
      return true;
    });
  }

  buildPagesForForeman(foremanPacket, { includeAllStatuses = false } = {}) {
    if (!foremanPacket) return [];
    const filteredJobs = this.getFilteredJobsForForeman(foremanPacket, { includeAllStatuses });
    const pages = [];

    // Page 1: Foreman Cover Page
    pages.push({
      id: 'cover',
      type: 'cover',
      title: 'Cover Page — YTD Summary',
      shortLabel: 'Cover Page',
      badge: 'YTD Summary'
    });

    // Page 2: Current State
    // - Active mode: shown when Active filter is enabled (or includeAllStatuses)
    // - On-Hold fallback mode: shown when On Hold filter is enabled (or includeAllStatuses)
    const cs = foremanPacket.currentState;
    const showCurrentState = Boolean(
      cs && (
        includeAllStatuses ||
        (cs.mode === 'active' && this.statusFilters['Active'] !== false) ||
        (cs.mode === 'on_hold' && this.statusFilters['On Hold'] !== false)
      )
    );
    if (showCurrentState) {
      pages.push({
        id: 'current_state',
        type: 'current_state',
        title: cs.mode === 'on_hold'
          ? 'Current State — Crew On Hold, Equipment & Certs'
          : 'Current State — Active Crew, Equipment & Certs',
        shortLabel: 'Current State',
        badge: cs.mode === 'on_hold'
          ? `${cs.stateJobCount} On Hold`
          : `${cs.activeJobCount} Active`
      });
    }

    // Pages 3..N: Individual Job Report Cards
    filteredJobs.forEach(job => {
      pages.push({
        id: `job:${job.jobNumber}`,
        type: 'job',
        jobNumber: job.jobNumber,
        job,
        title: `Job ${job.jobNumber}${job.jobName ? ` — ${job.jobName}` : ''} (${job.status})`,
        shortLabel: `Job ${job.jobNumber}`,
        badge: job.status
      });
    });

    return pages;
  }

  // =========================================================================
  // Permission Helper (Job Tracking Status Editing)
  // =========================================================================

  canEditJobStatus() {
    if (typeof window === 'undefined') return false;
    if (window.currentRoleMode === 'view_only') return false;
    if (window.supabaseSync) {
      if (typeof window.supabaseSync.isAdmin === 'function' && window.supabaseSync.isAdmin()) return true;
      if (typeof window.supabaseSync.canEdit === 'function') {
        return window.supabaseSync.canEdit('sheets-view', 'job_tracking');
      }
    }
    return true;
  }

  // =========================================================================
  // Workspace Rendering & Interactive Toolbar Controls
  // =========================================================================

  getFilteredForemen(model) {
    if (!model || !Array.isArray(model.foremen)) return [];
    let list = (!this.roleFilter || this.roleFilter === 'all')
      ? [...model.foremen]
      : model.foremen.filter(f => f.roleGroup === this.roleFilter);

    const q = String(this.searchQuery || '').trim().toLowerCase();
    if (q) {
      list = list.filter(f => {
        if (f.name.toLowerCase().includes(q)) return true;
        if ((f.location || '').toLowerCase().includes(q)) return true;
        if (f.jobs.some(j => (j.jobNumber || '').toLowerCase().includes(q) || (j.jobName || '').toLowerCase().includes(q) || (j.location || '').toLowerCase().includes(q))) {
          return true;
        }
        return false;
      });
    }

    if (this.viewMode === 'cards' && this.cardSortBy && this.cardSortBy !== 'role') {
      const scoreOf = (f) => (f.ytdJha && f.ytdJha.expected > 0)
        ? f.ytdJha.submittedPct
        : ((f.ytdWeekly && f.ytdWeekly.expected > 0) ? f.ytdWeekly.submittedPct : -1);
      const gradeOf = (f) => (f.grade && f.grade.score !== null) ? f.grade.score : -1;
      if (this.cardSortBy === 'name') {
        list.sort((a, b) => a.name.localeCompare(b.name));
      } else if (this.cardSortBy === 'grade_desc') {
        list.sort((a, b) => {
          const ga = gradeOf(a), gb = gradeOf(b);
          if (ga !== gb) return gb - ga;
          return (b.totals.daysWorked - a.totals.daysWorked) || a.name.localeCompare(b.name);
        });
      } else if (this.cardSortBy === 'grade_asc') {
        list.sort((a, b) => {
          const ga = gradeOf(a), gb = gradeOf(b);
          if (ga < 0 && gb < 0) return a.name.localeCompare(b.name);
          if (ga < 0) return 1;
          if (gb < 0) return -1;
          if (ga !== gb) return ga - gb;
          return a.name.localeCompare(b.name);
        });
      } else if (this.cardSortBy === 'jha_asc') {
        list.sort((a, b) => {
          const sa = scoreOf(a), sb = scoreOf(b);
          if (sa < 0 && sb < 0) return a.name.localeCompare(b.name);
          if (sa < 0) return 1;
          if (sb < 0) return -1;
          if (sa !== sb) return sa - sb;
          return a.name.localeCompare(b.name);
        });
      } else if (this.cardSortBy === 'jha_desc') {
        list.sort((a, b) => {
          const sa = scoreOf(a), sb = scoreOf(b);
          if (sa !== sb) return sb - sa;
          return a.name.localeCompare(b.name);
        });
      } else if (this.cardSortBy === 'days_desc') {
        list.sort((a, b) => (b.totals.daysWorked - a.totals.daysWorked) || a.name.localeCompare(b.name));
      }
    }

    return list;
  }

  renderForemanOverviewCardHtml(fm, period, companyAverages = null) {
    const co = companyAverages || (this.cachedModel ? this.cachedModel.companyAverages : null);
    const t = fm.totals;
    const roleCardClass = fm.roleStatus === 'active_foreman'
      ? 'role-active'
      : (fm.roleStatus === 'on_hold_foreman'
          ? 'role-on-hold'
          : (fm.roleStatus === 'previous_employee' ? 'role-previous' : 'role-former'));

    const rolePillHtml = (() => {
      if (fm.roleStatus === 'active_foreman') {
        return `<span class="frc-card-role-pill" style="background:rgba(16,185,129,0.16);color:#6ee7b7;border:1px solid rgba(52,211,153,0.45);">● CURRENT FOREMAN</span>`;
      }
      if (fm.roleStatus === 'on_hold_foreman') {
        return `<span class="frc-card-role-pill" style="background:rgba(245,158,11,0.16);color:#fde68a;border:1px solid rgba(251,191,36,0.45);">⏸ ON HOLD</span>`;
      }
      if (fm.roleStatus === 'previous_employee') {
        return `<span class="frc-card-role-pill" style="background:rgba(148,163,184,0.14);color:#cbd5e1;border:1px solid rgba(148,163,184,0.35);">⊘ PREVIOUS</span>`;
      }
      return `<span class="frc-card-role-pill" style="background:rgba(99,102,241,0.18);color:#c7d2fe;border:1px solid rgba(129,140,248,0.45);">○ NOT FOREMAN</span>`;
    })();

    // Job pills / current status line in header
    const onHoldObjs = fm.jobs.filter(j => j.status === 'On Hold');
    let subRightHtml = '';
    if (fm.activeJobNumbers.length > 0) {
      subRightHtml = fm.activeJobNumbers
        .map(jn => `<span class="frc-card-job-badge">${this.escapeHtml(jn)}</span>`)
        .join('');
    } else if (fm.onHoldJobNumbers && fm.onHoldJobNumbers.length > 0) {
      subRightHtml = fm.onHoldJobNumbers.map(jn => {
        const obj = onHoldObjs.find(j => j.jobNumber === jn);
        let retHtml = '';
        if (obj && obj.estimatedReturn) {
          const isDue = obj.estimatedReturn.getTime() <= period.today.getTime();
          retHtml = `<span style="font-size:10px;font-weight:800;color:${isDue ? '#fca5a5' : '#fde68a'};">${isDue ? '⚠️ Return Due ' : '↩ '}${this.formatDateUs(obj.estimatedReturn)}</span>`;
        }
        return `<span class="frc-card-job-badge" style="color:#fbbf24;border-color:rgba(251,191,36,0.4);">${this.escapeHtml(jn)}</span>${retHtml}`;
      }).join(' ');
    } else if (fm.isPreviousEmployee) {
      subRightHtml = `<span style="color:#94a3b8;font-size:11px;">Former Employee</span>`;
    } else {
      const empJobStr = fm.currentEmployeeJob ? `Active on ${fm.currentEmployeeJob}` : 'Active Employee';
      subRightHtml = `<span style="color:#a5b4fc;font-size:11px;">${this.escapeHtml(empJobStr)}</span>`;
    }

    const isWeeklyOnly = t.daysWorked === 0 && fm.ytdWeekly && fm.ytdWeekly.expected > 0;
    const statusMixShort = [
      t.activeJobsCount > 0 ? `${t.activeJobsCount} Act` : '',
      t.onHoldJobsCount > 0 ? `${t.onHoldJobsCount} Hold` : '',
      t.handedOffJobsCount > 0 ? `${t.handedOffJobsCount} H/O` : '',
      t.fyTransitionJobsCount > 0 ? `${t.fyTransitionJobsCount} FY` : '',
      t.completedJobsCount > 0 ? `${t.completedJobsCount} Comp` : ''
    ].filter(Boolean).slice(0, 2).join(' · ') || '—';

    const renderMiniMetric = (label, stats, unitShort, coMetric) => {
      const hasAvg = Boolean(coMetric && coMetric.expected > 0 && coMetric.submittedPct !== null);
      const avgPct = hasAvg ? Math.max(0, Math.min(100, coMetric.submittedPct)) : null;
      const avgTitle = hasAvg
        ? `Company Avg (${period.shortLabel}): ${avgPct}% Submitted (${coMetric.onTimePct}% On-Time · ${coMetric.latePct}% Late · ${coMetric.missingPct}% Missing)`
        : '';
      const avgPinHtml = hasAvg
        ? `<div class="frc-card-avg-pin" style="left:${avgPct}%;" title="${this.escapeHtml(avgTitle)}"></div>`
        : '';

      if (!stats || stats.expected === 0) {
        const emptyLbl = stats && stats.exempt > 0
          ? `Exempt (<4w)`
          : (stats && stats.pending > 0 ? `⏳ ${stats.pending} pending` : 'N/A');
        return `
          <div class="frc-card-metric-row" title="${this.escapeHtml(avgTitle)}">
            <div class="frc-card-metric-top">
              <span class="frc-card-metric-lbl">${this.escapeHtml(label)}</span>
              <span class="frc-card-metric-pct" style="color:#64748b;font-weight:700;font-size:10.5px;">${this.escapeHtml(emptyLbl)}${hasAvg ? ` <span style="color:#38bdf8;font-size:9.5px;margin-left:3px;">◆ Avg ${avgPct}%</span>` : ''}</span>
            </div>
            <div class="frc-card-bar-wrap">
              <div class="frc-card-bar"></div>
              ${avgPinHtml}
            </div>
          </div>
        `;
      }
      const pctColor = stats.submittedPct >= 95 ? '#4ade80' : (stats.submittedPct >= 80 ? '#fbbf24' : '#f87171');
      const delta = hasAvg ? (stats.submittedPct - avgPct) : null;
      const deltaHtml = delta !== null
        ? `<span style="color:${delta > 0 ? '#4ade80' : (delta < 0 ? '#f87171' : '#94a3b8')};font-weight:800;margin-left:4px;" title="${this.escapeHtml(avgTitle)}">${delta > 0 ? `+${delta}%` : (delta < 0 ? `${delta}%` : 'avg')}</span>`
        : '';
      return `
        <div class="frc-card-metric-row" title="${this.escapeHtml(avgTitle)}">
          <div class="frc-card-metric-top">
            <span class="frc-card-metric-lbl">${this.escapeHtml(label)}</span>
            <span class="frc-card-metric-pct" style="color:${pctColor};">${stats.submittedPct}% <span style="font-size:9.5px;font-weight:600;color:#94a3b8;">sub</span>${deltaHtml}</span>
          </div>
          <div class="frc-card-bar-wrap">
            <div class="frc-card-bar">
              ${stats.onTimePct > 0 ? `<div style="width:${stats.onTimePct}%;background:#16a34a;"></div>` : ''}
              ${stats.latePct > 0 ? `<div style="width:${stats.latePct}%;background:#f59e0b;"></div>` : ''}
              ${stats.missingPct > 0 ? `<div style="width:${stats.missingPct}%;background:#dc2626;"></div>` : ''}
            </div>
            ${avgPinHtml}
          </div>
          <div class="frc-card-metric-detail">
            <span><span style="color:#86efac;">${stats.onTimePct}% OT</span> · <span style="color:#fde68a;">${stats.latePct}% L</span> · <span style="color:#fca5a5;">${stats.missingPct}% M</span></span>
            <span>${stats.submitted}/${stats.expected} ${this.escapeHtml(unitShort)}${hasAvg ? ` · <span style="color:#7dd3fc;">◆ ${avgPct}%</span>` : ''}</span>
          </div>
        </div>
      `;
    };

    // Footer left summary: Current State preview if active/on-hold, else period job list
    let footerLeftHtml = '';
    if (fm.currentState) {
      const cs = fm.currentState;
      const overdueBit = cs.equipmentSummary.overdue > 0
        ? ` · <span style="color:#f87171;font-weight:800;">${cs.equipmentSummary.overdue} overdue</span>`
        : '';
      const certBit = cs.expiringCerts.length > 0
        ? ` · <span style="color:#fbbf24;font-weight:700;">${cs.expiringCerts.length} cert${cs.expiringCerts.length === 1 ? '' : 's'} ≤60d</span>`
        : '';
      footerLeftHtml = `<span>${cs.mode === 'on_hold' ? '⏸' : '⚡'} ${cs.memberCount} crew · ${cs.equipmentSummary.total} items${overdueBit}${certBit}</span>`;
    } else {
      const jobList = fm.jobs.slice(0, 4).map(j => j.jobNumber).join(', ');
      const extra = fm.jobs.length > 4 ? ` +${fm.jobs.length - 4}` : '';
      footerLeftHtml = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Jobs: <strong style="color:#cbd5e1;">${this.escapeHtml(jobList + extra || '—')}</strong></span>`;
    }

    return `
      <div class="frc-foreman-card ${roleCardClass}"
           role="button"
           tabindex="0"
           onclick="window.foremanReportCardEngine.openForemanBook('${this.escapeJs(fm.name)}')"
           onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();window.foremanReportCardEngine.openForemanBook('${this.escapeJs(fm.name)}');}"
           title="Open full Report Card Book for ${this.escapeHtml(fm.name)}">
        <div class="frc-card-hdr">
          <div class="frc-card-hdr-top">
            <div style="display:flex;align-items:center;gap:7px;min-width:0;">
              ${(() => {
                const g = fm.grade;
                if (!g) return '';
                return `
                  <span class="frc-card-grade-badge"
                        style="background:${g.darkBg};color:${g.darkText};border-color:${g.darkBorder};"
                        title="${this.escapeHtml(g.tooltip)}">
                    <span>${this.escapeHtml(g.letter)}</span>
                    ${g.score !== null ? `<span class="frc-card-grade-score">${g.score}</span>` : ''}
                    ${g.isLowSample ? '<span style="font-size:8.5px;opacity:0.85;" title="Low sample size (<8 scheduled workdays)">*</span>' : ''}
                  </span>
                `;
              })()}
              <span class="frc-card-name">${this.escapeHtml(fm.name)}</span>
            </div>
            ${rolePillHtml}
          </div>
          <div class="frc-card-sub">
            <span>📍 ${this.escapeHtml(fm.location)}</span>
            <span style="color:#475569;">·</span>
            ${subRightHtml}
          </div>
        </div>

        <div class="frc-card-body">
          <!-- Cover Page 4 KPI Tiles -->
          <div class="frc-card-kpis">
            <div class="frc-card-kpi" title="${isWeeklyOnly ? 'Weekly-only reporting role' : `${t.daysWorked} scheduled workdays as Foreman${t.totalDaysAllRoles > 0 ? ` · ${t.totalDaysAllRoles} total workdays across all roles` : ''}${co && co.avgDaysWorked > 0 ? ` · Company Avg: ${co.avgDaysWorked}d as Foreman` : ''}`}">
              <div class="frc-card-kpi-lbl">${isWeeklyOnly ? 'Weeks' : 'Foreman'}</div>
              <div class="frc-card-kpi-val">${isWeeklyOnly ? fm.ytdWeekly.expected : `${t.daysWorked}d`}</div>
              <div class="frc-card-kpi-sub">${isWeeklyOnly ? 'Weekly-only' : (t.totalDaysAllRoles > t.daysWorked ? `All: ${t.totalDaysAllRoles}d` : (co && co.avgDaysWorked > 0 ? `◆ Avg ${co.avgDaysWorked}d` : 'Scheduled'))}</div>
            </div>
            <div class="frc-card-kpi" title="${co ? `Company Avg: ${co.avgJobsWorked} jobs per foreman` : ''}">
              <div class="frc-card-kpi-lbl">Jobs</div>
              <div class="frc-card-kpi-val" style="color:#60a5fa;">${t.totalJobs}</div>
              <div class="frc-card-kpi-sub">${this.escapeHtml(statusMixShort)}</div>
            </div>
            <div class="frc-card-kpi is-clickable is-clickable-audit"
                 onclick="event.stopPropagation(); window.foremanReportCardEngine.openRecordsModal('audits', '${this.escapeJs(fm.name)}')"
                 title="Click to view ${t.siteAuditsCount} site audit${t.siteAuditsCount === 1 ? '' : 's'} for ${this.escapeHtml(fm.name)}${co ? ` (Company Avg: ${co.avgSiteAudits})` : ''}">
              <div class="frc-card-kpi-lbl">Audits</div>
              <div class="frc-card-kpi-val" style="color:${t.siteAuditCorrectionsCount > 0 ? '#fbbf24' : '#38bdf8'};">${t.siteAuditsCount}</div>
              <div class="frc-card-kpi-sub">${t.siteAuditsCount === 0 ? (co ? `◆ Avg ${co.avgSiteAudits}` : 'None') : (t.siteAuditCorrectionsCount > 0 ? `${t.siteAuditCorrectionsCount} corr.` : 'View list →')}</div>
            </div>
            <div class="frc-card-kpi is-clickable"
                 onclick="event.stopPropagation(); window.foremanReportCardEngine.openRecordsModal('incidents', '${this.escapeJs(fm.name)}')"
                 title="Click to view ${t.incidentsCount} incident report${t.incidentsCount === 1 ? '' : 's'} for ${this.escapeHtml(fm.name)}${co ? ` (Company Avg: ${co.avgIncidents})` : ''}">
              <div class="frc-card-kpi-lbl">Incidents</div>
              <div class="frc-card-kpi-val" style="color:${t.incidentsCount > 0 ? '#f87171' : '#4ade80'};">${t.incidentsCount}</div>
              <div class="frc-card-kpi-sub">${t.incidentsCount === 0 ? (co ? `◆ Avg ${co.avgIncidents}` : 'Clean ✓') : 'View list →'}</div>
            </div>
          </div>

          <!-- Cover Page Weighted Compliance Bars with Company Avg Markers -->
          <div class="frc-card-metrics">
            ${renderMiniMetric('Daily JHA', fm.ytdJha, 'd', co ? co.jha : null)}
            ${renderMiniMetric('Weekly Safety', fm.ytdWeekly, 'w', co ? co.weekly : null)}
            ${renderMiniMetric('Monthly Inspection', fm.ytdMonthly, 'mo', co ? co.monthly : null)}
            ${(() => {
              const jq = fm.jhaQuality;
              const hasQ = Boolean(jq && jq.evaluatedWeeks > 0 && !isWeeklyOnly);
              const hasCoQ = Boolean(co && co.jhaQualityPassPct !== null);
              const coQ = hasCoQ ? Math.max(0, Math.min(100, co.jhaQualityPassPct)) : null;
              const topReason = (fm.jhaFailCategories && fm.jhaFailCategories[0]) ? fm.jhaFailCategories[0].label : '';
              const failCount = t.jhaFailsCount || 0;
              if (!hasQ) {
                return `
                  <div class="frc-card-metric-row" style="opacity:0.75;">
                    <div class="frc-card-metric-top">
                      <span class="frc-card-metric-lbl">JHA Quality</span>
                      <span class="frc-card-metric-pct" style="color:#64748b;font-weight:700;font-size:10.5px;">N/A</span>
                    </div>
                  </div>
                `;
              }
              const qPct = jq.passRatePct;
              const qColor = failCount === 0 ? '#4ade80' : (qPct >= 75 ? '#fbbf24' : '#f87171');
              const delta = hasCoQ ? (qPct - coQ) : null;
              const deltaHtml = delta !== null
                ? `<span style="color:${delta > 0 ? '#4ade80' : (delta < 0 ? '#f87171' : '#94a3b8')};font-weight:800;margin-left:4px;">${delta > 0 ? `+${delta}%` : (delta < 0 ? `${delta}%` : 'avg')}</span>`
                : '';
              const qTitle = `JHA Quality: ${jq.passedWeeks}/${jq.evaluatedWeeks} clean weeks (${failCount} JHA quality fail${failCount === 1 ? '' : 's'}). Click to view failure list.`;
              return `
                <div class="frc-card-metric-row" style="cursor:pointer;"
                     onclick="event.stopPropagation(); window.foremanReportCardEngine.openRecordsModal('jha_failures', '${this.escapeJs(fm.name)}')"
                     title="${this.escapeHtml(qTitle)}">
                  <div class="frc-card-metric-top">
                    <span class="frc-card-metric-lbl">JHA Quality <span style="color:#fbbf24;font-weight:700;">${failCount > 0 ? `(${failCount} fail${failCount === 1 ? '' : 's'})` : ''}</span></span>
                    <span class="frc-card-metric-pct" style="color:${qColor};">${qPct}% <span style="font-size:9.5px;font-weight:600;color:#94a3b8;">clean</span>${deltaHtml}</span>
                  </div>
                  <div class="frc-card-bar-wrap">
                    <div class="frc-card-bar">
                      ${qPct > 0 ? `<div style="width:${qPct}%;background:#16a34a;"></div>` : ''}
                      ${qPct < 100 ? `<div style="width:${100 - qPct}%;background:#f59e0b;"></div>` : ''}
                    </div>
                    ${hasCoQ ? `<div class="frc-card-avg-pin" style="left:${coQ}%;" title="Company Avg JHA Quality: ${coQ}% clean weeks (Avg ${co.avgJhaFails} fails)"></div>` : ''}
                  </div>
                  <div class="frc-card-metric-detail">
                    <span style="color:${failCount > 0 ? '#fde68a' : '#86efac'};">${failCount === 0 ? '✓ Zero quality fails' : `🚩 ${this.escapeHtml(topReason || 'Quality fail')}${fm.jhaFailCategories.length > 1 ? ` +${fm.jhaFailCategories.length - 1}` : ''} · <span style="text-decoration:underline;">View →</span>`}</span>
                    <span>${jq.passedWeeks}/${jq.evaluatedWeeks} w${hasCoQ ? ` · <span style="color:#7dd3fc;">◆ ${coQ}%</span>` : ''}</span>
                  </div>
                </div>
              `;
            })()}
          </div>
        </div>

        <div class="frc-card-footer">
          <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${footerLeftHtml}</div>
          <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;" onclick="event.stopPropagation();">
            ${(() => {
              const sentRec = this.getReportSentInfo(fm.name, period);
              const smsTitle = sentRec && sentRec.smsDate ? `SMS full report card PDF link (last sent ${sentRec.smsDate})` : `SMS all pages (PDF link) to ${fm.name}`;
              const emailTitle = sentRec && sentRec.emailDate ? `Email full report card PDF (last sent ${sentRec.emailDate})` : `Email all pages (PDF attachment) to ${fm.name}`;
              return `
                ${(t.equipmentAuditsCount || 0) > 0 ? `<button type="button" class="btn btn-secondary" style="padding:2px 7px;font-size:10.5px;font-weight:700;border-color:rgba(167,139,250,0.45);color:#c4b5fd;background:rgba(109,40,217,0.18);" onclick="window.foremanReportCardEngine.openRecordsModal('equipment_audits', '${this.escapeJs(fm.name)}')" title="View ${t.equipmentAuditsCount} Equipment Audit${t.equipmentAuditsCount === 1 ? '' : 's'} / PDF for ${this.escapeHtml(fm.name)}">🧰 ${t.equipmentAuditsCount}</button>` : ''}
                <button type="button" class="btn btn-secondary" style="padding:2px 7px;font-size:10.5px;font-weight:700;border-color:${sentRec && sentRec.smsDate ? 'rgba(52,211,153,0.45)' : 'rgba(56,189,248,0.4)'};color:${sentRec && sentRec.smsDate ? '#6ee7b7' : '#7dd3fc'};background:rgba(15,23,42,0.55);" onclick="window.foremanReportCardEngine.openSmsReportModal('${this.escapeJs(fm.name)}')" title="${this.escapeHtml(smsTitle)}">💬${sentRec && sentRec.smsDate ? ` ${this.escapeHtml(sentRec.smsDate)}` : ''}</button>
                <button type="button" class="btn btn-secondary" style="padding:2px 7px;font-size:10.5px;font-weight:700;border-color:${sentRec && sentRec.emailDate ? 'rgba(52,211,153,0.45)' : 'rgba(129,140,248,0.45)'};color:${sentRec && sentRec.emailDate ? '#6ee7b7' : '#c7d2fe'};background:rgba(15,23,42,0.55);" onclick="window.foremanReportCardEngine.openEmailReportModal('${this.escapeJs(fm.name)}')" title="${this.escapeHtml(emailTitle)}">📧${sentRec && sentRec.emailDate ? ` ${this.escapeHtml(sentRec.emailDate)}` : ''}</button>
              `;
            })()}
            <span class="frc-card-open-cue" onclick="window.foremanReportCardEngine.openForemanBook('${this.escapeJs(fm.name)}')">Open →</span>
          </div>
        </div>
      </div>
    `;
  }

  renderCompanyAvgSummaryBarHtml(model) {
    const co = model && model.companyAverages ? model.companyAverages : null;
    if (!co) return '';
    const fmtPct = (m) => (m && m.expected > 0)
      ? `<strong style="color:#38bdf8;">${m.submittedPct}%</strong> <span style="color:#94a3b8;font-weight:600;">(${m.onTimePct}% OT)</span>`
      : `<span style="color:#64748b;">N/A</span>`;
    return `
      <div class="frc-company-avg-bar" title="Workday/week/month-weighted averages across all ${co.foremenCount} foremen in ${this.escapeHtml(model.period.shortLabel)}. Marked with a vertical white/blue pin (◆) on every metric bar.">
        <div style="display:flex;align-items:center;gap:6px;font-weight:800;color:#7dd3fc;white-space:nowrap;">
          <span style="color:#38bdf8;">◆</span>
          <span>${this.escapeHtml(model.period.shortLabel)} Company Averages:</span>
        </div>
        <div class="frc-company-avg-items">
          ${co.grade && co.grade.score !== null ? `
            <span class="frc-company-avg-pill" style="cursor:pointer;border-color:${co.grade.darkBorder};background:${co.grade.darkBg};" onclick="window.foremanReportCardEngine.openGradingWeightsModal()" title="Company Average Foreman Grade across full-sample foremen. Click to adjust grading weights.">
              Avg Grade: <strong style="color:${co.grade.darkText};">${this.escapeHtml(co.grade.letter)} (${co.grade.score})</strong>
            </span>
          ` : ''}
          <span class="frc-company-avg-pill">Daily JHA: ${fmtPct(co.jha)}</span>
          <span class="frc-company-avg-pill">Weekly Safety: ${fmtPct(co.weekly)}</span>
          <span class="frc-company-avg-pill">Monthly Insp.: ${fmtPct(co.monthly)}</span>
          ${co.jhaQualityPassPct !== null ? `<span class="frc-company-avg-pill">JHA Quality: <strong style="color:#fbbf24;">${co.jhaQualityPassPct}%</strong> <span style="color:#94a3b8;font-weight:600;">(Avg ${co.avgJhaFails} fails)</span></span>` : ''}
          <span class="frc-company-avg-pill">Days: <strong style="color:#f8fafc;">${co.avgDaysWorked}</strong></span>
          <span class="frc-company-avg-pill">Audits: <strong style="color:#38bdf8;">${co.avgSiteAudits}</strong></span>
          <span class="frc-company-avg-pill">Incidents: <strong style="color:#fca5a5;">${co.avgIncidents}</strong></span>
        </div>
      </div>
    `;
  }

  renderForemanCardsGridBodyHtml(model, visibleForemen) {
    if (visibleForemen.length === 0) {
      return `
        <div style="text-align:center;padding:56px 20px;color:#94a3b8;background:rgba(30,41,59,0.5);border:1px dashed rgba(148,163,184,0.28);border-radius:10px;">
          <div style="font-size:32px;margin-bottom:8px;">🔍</div>
          <div style="font-size:14px;font-weight:700;color:#e2e8f0;margin-bottom:4px;">No foremen match your filter</div>
          <div style="font-size:12px;">Try clearing the search box or selecting a different role group.</div>
        </div>
      `;
    }

    const useSections = this.roleFilter === 'all' && this.cardSortBy === 'role' && !String(this.searchQuery || '').trim();
    if (!useSections) {
      return `<div class="frc-cards-grid">${visibleForemen.map(fm => this.renderForemanOverviewCardHtml(fm, model.period, model.companyAverages)).join('')}</div>`;
    }

    const sections = [
      { key: 'current', dot: 'frc-dot-active', title: 'Current Foremen (Active / On Hold)', items: visibleForemen.filter(f => f.roleGroup === 'current') },
      { key: 'former_role', dot: 'frc-dot-former', title: 'Active Employees — Not Currently Foreman', items: visibleForemen.filter(f => f.roleGroup === 'former_role') },
      { key: 'previous', dot: 'frc-dot-previous', title: 'Previous Employees', items: visibleForemen.filter(f => f.roleGroup === 'previous') }
    ].filter(s => s.items.length > 0);

    return sections.map(sec => `
      <div>
        <div class="frc-cards-section-hdr">
          <div class="frc-cards-section-title">
            <span class="frc-dot ${sec.dot}"></span>
            <span>${this.escapeHtml(sec.title)}</span>
            <span style="font-size:11px;font-weight:700;color:#64748b;">(${sec.items.length})</span>
          </div>
          <span style="font-size:11px;color:#64748b;font-weight:600;">${this.escapeHtml(model.period.shortLabel)} · ◆ Pin = Company Avg · Click any card for full report card</span>
        </div>
        <div class="frc-cards-grid">
          ${sec.items.map(fm => this.renderForemanOverviewCardHtml(fm, model.period, model.companyAverages)).join('')}
        </div>
      </div>
    `).join('');
  }

  renderWorkspace(opts = {}) {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('tailgate-workspace-content');
    if (!container) return;

    // Silently hydrate Equipment Audits from Supabase once if the user opened Report Cards before visiting Equipment Audits
    if (!this._eqAuditsLoadTriggered && typeof window !== 'undefined' && window.equipmentAuditsEngine && typeof window.equipmentAuditsEngine.ensureDataLoaded === 'function') {
      const hasAuditsLoaded = Array.isArray(window.equipmentAuditsEngine.requests) && window.equipmentAuditsEngine.requests.length > 0;
      if (!hasAuditsLoaded) {
        this._eqAuditsLoadTriggered = true;
        window.equipmentAuditsEngine.ensureDataLoaded().then((ok) => {
          if (ok && Array.isArray(window.equipmentAuditsEngine.requests) && window.equipmentAuditsEngine.requests.length > 0) {
            this.cachedModel = null;
            if (this.isWorkspaceVisible()) {
              this.renderWorkspace({ preservePage: true });
            }
          }
        }).catch(() => {});
      }
    }

    const model = opts.reuseCache && this.cachedModel ? this.cachedModel : this.buildDataModel();
    this.periodMode = model.period.mode;
    this.selectedYear = model.period.year;

    // If the active role filter matches 0 foremen in this period (ignoring search), reset to 'all'
    const roleScoped = (!this.roleFilter || this.roleFilter === 'all')
      ? model.foremen
      : model.foremen.filter(f => f.roleGroup === this.roleFilter);
    if (roleScoped.length === 0 && model.foremen.length > 0 && this.roleFilter !== 'all') {
      this.roleFilter = 'all';
    }

    const visibleForemen = this.getFilteredForemen(model);

    if (model.foremen.length === 0) {
      this.syncToolbarControls(model);
      container.innerHTML = `
        <div style="text-align: center; padding: 70px 20px; color: #94a3b8;">
          <div style="font-size: 44px; margin-bottom: 12px;">📋</div>
          <h3 style="font-size: 16px; color: #f8fafc; margin-bottom: 8px;">No Foreman Compliance Data for ${this.escapeHtml(model.period.shortLabel)}</h3>
          <p style="font-size: 13px; max-width: 480px; margin: 0 auto 16px auto;">
            No jobs or safety compliance entries were found for <strong>${this.escapeHtml(model.period.rangeStr)}</strong>.
            Try switching between <strong>Fiscal Year</strong> and <strong>Calendar Year</strong>, or picking another year above.
          </p>
          <button class="btn btn-secondary" onclick="window.foremanReportCardEngine.setPeriodMode('${model.period.mode === 'fiscal' ? 'calendar' : 'fiscal'}')">
            Switch to ${model.period.mode === 'fiscal' ? 'Calendar Year' : 'Fiscal Year'}
          </button>
        </div>
      `;
      return;
    }

    const rc = model.roleCounts || { all: model.foremen.length, current: 0, former_role: 0, previous: 0 };

    // -----------------------------------------------------------------------
    // MODE A: FOREMAN OVERVIEW CARDS GRID (DEFAULT LANDING VIEW)
    // -----------------------------------------------------------------------
    if (this.viewMode === 'cards') {
      this.syncToolbarControls(model);
      container.innerHTML = `
        <div class="frc-cards-shell">
          <div class="frc-roster-bar">
            <div class="frc-role-chips">
              <span class="frc-bar-label">Foremen:</span>
              <button type="button" class="frc-role-chip ${this.roleFilter === 'all' ? 'is-active' : ''}" onclick="window.foremanReportCardEngine.setRoleFilter('all')" title="Show all foremen who ran jobs in ${this.escapeHtml(model.period.shortLabel)}">
                All (${rc.all})
              </button>
              <button type="button" class="frc-role-chip frc-role-current ${this.roleFilter === 'current' ? 'is-active' : ''}" onclick="window.foremanReportCardEngine.setRoleFilter('current')" title="Foremen currently leading an Active or On Hold crew">
                <span class="frc-dot frc-dot-active"></span> Current Foremen (${rc.current})
              </button>
              <button type="button" class="frc-role-chip frc-role-former ${this.roleFilter === 'former_role' ? 'is-active' : ''}" onclick="window.foremanReportCardEngine.setRoleFilter('former_role')" title="Active employees who ran a job in this period but are not currently leading a crew">
                <span class="frc-dot frc-dot-former"></span> Not Currently Foreman (${rc.former_role})
              </button>
              <button type="button" class="frc-role-chip frc-role-previous ${this.roleFilter === 'previous' ? 'is-active' : ''}" onclick="window.foremanReportCardEngine.setRoleFilter('previous')" title="Previous employees who ran a job in this period">
                <span class="frc-dot frc-dot-previous"></span> Previous Employees (${rc.previous})
              </button>
            </div>
            <div class="frc-cards-controls-right">
              <input type="search"
                     id="frc-cards-search-input"
                     class="frc-cards-search"
                     value="${this.escapeHtml(this.searchQuery)}"
                     placeholder="🔍 Search foreman, job #, city..."
                     aria-label="Search foremen"
                     oninput="window.foremanReportCardEngine.onCardsSearchInput(this.value)">
              <select class="frc-cards-sort" aria-label="Sort foreman cards" onchange="window.foremanReportCardEngine.onCardsSortChange(this.value)">
                <option value="role" ${this.cardSortBy === 'role' ? 'selected' : ''}>Sort: Role &amp; Status</option>
                <option value="grade_desc" ${this.cardSortBy === 'grade_desc' ? 'selected' : ''}>Sort: Grade (High → Low)</option>
                <option value="grade_asc" ${this.cardSortBy === 'grade_asc' ? 'selected' : ''}>Sort: Grade (Low → High)</option>
                <option value="name" ${this.cardSortBy === 'name' ? 'selected' : ''}>Sort: Name (A–Z)</option>
                <option value="jha_asc" ${this.cardSortBy === 'jha_asc' ? 'selected' : ''}>Sort: JHA Compliance (Low → High)</option>
                <option value="jha_desc" ${this.cardSortBy === 'jha_desc' ? 'selected' : ''}>Sort: JHA Compliance (High → Low)</option>
                <option value="days_desc" ${this.cardSortBy === 'days_desc' ? 'selected' : ''}>Sort: Most Days Worked</option>
              </select>
            </div>
          </div>

          ${this.renderCompanyAvgSummaryBarHtml(model)}

          <div id="frc-cards-grid-body" style="display:flex;flex-direction:column;gap:18px;">
            ${this.renderForemanCardsGridBodyHtml(model, visibleForemen)}
          </div>
        </div>
      `;
      return;
    }

    // -----------------------------------------------------------------------
    // MODE B: FULL FOREMAN REPORT CARD BOOK (DETAIL VIEW)
    // -----------------------------------------------------------------------
    // Ensure a valid foreman is selected inside the visible filtered list
    const bookList = roleScoped.length > 0 ? roleScoped : model.foremen;
    if (!this.selectedForeman || !bookList.some(f => f.name === this.selectedForeman)) {
      this.selectedForeman = bookList.length > 0 ? bookList[0].name : '';
      this.currentPageIndex = 0;
    }

    this.syncToolbarControls(model);

    const foreman = model.foremenMap.get(this.selectedForeman);
    const pages = this.buildPagesForForeman(foreman);

    if (!opts.preservePage) {
      if (this.currentPageIndex >= pages.length) this.currentPageIndex = 0;
    } else if (opts.targetPageId) {
      const idx = pages.findIndex(p => p.id === opts.targetPageId);
      this.currentPageIndex = idx >= 0 ? idx : Math.min(this.currentPageIndex, Math.max(0, pages.length - 1));
    } else {
      this.currentPageIndex = Math.max(0, Math.min(this.currentPageIndex, pages.length - 1));
    }

    const activePage = pages[this.currentPageIndex] || pages[0];
    const prevPage = this.currentPageIndex > 0 ? pages[this.currentPageIndex - 1] : null;
    const nextPage = this.currentPageIndex < pages.length - 1 ? pages[this.currentPageIndex + 1] : null;

    // Status filter chips bar + book navigation bar + white-paper page with floating dossier chevrons
    const activeCount = foreman.jobs.filter(j => j.status === 'Active').length;
    const holdCount = foreman.jobs.filter(j => j.status === 'On Hold').length;
    const compCount = foreman.jobs.filter(j => j.status === 'Completed' || j.status === 'Handed Off' || j.status === 'FY Transition').length;

    const viewingPill = (() => {
      if (foreman.roleStatus === 'active_foreman') {
        return `<span class="frc-current-viewing-pill" style="background:rgba(22,163,74,0.18);border:1px solid rgba(74,222,128,0.5);color:#86efac;">🟢 Current Foreman · ${this.escapeHtml(foreman.activeJobNumbers.join(', '))}</span>`;
      }
      if (foreman.roleStatus === 'on_hold_foreman') {
        return `<span class="frc-current-viewing-pill" style="background:rgba(245,158,11,0.18);border:1px solid rgba(251,191,36,0.5);color:#fde68a;">⏸️ Current Foreman (On Hold) · ${this.escapeHtml(foreman.onHoldJobNumbers.join(', '))}</span>`;
      }
      if (foreman.roleStatus === 'previous_employee') {
        return `<span class="frc-current-viewing-pill" style="background:rgba(148,163,184,0.18);border:1px solid rgba(203,213,225,0.45);color:#e2e8f0;">⚪ Previous Employee · Historical Record</span>`;
      }
      const curNote = foreman.currentEmployeeJob ? ` · Active on ${foreman.currentEmployeeJob}` : '';
      return `<span class="frc-current-viewing-pill" style="background:rgba(99,102,241,0.2);border:1px solid rgba(129,140,248,0.55);color:#c7d2fe;">🔵 Active Employee · Not Currently Foreman${this.escapeHtml(curNote)}</span>`;
    })();

    let pageBodyHtml = '';
    if (activePage.type === 'cover') {
      pageBodyHtml = this.renderCoverPageHtml(foreman, model.period, pages, { isPrint: false, companyAverages: model.companyAverages });
    } else if (activePage.type === 'current_state') {
      pageBodyHtml = this.renderCurrentStatePageHtml(foreman, model.period, { isPrint: false });
    } else {
      pageBodyHtml = this.renderJobReportCardHtml(foreman, activePage.job, model.period, { isPrint: false, companyAverages: model.companyAverages });
    }

    container.innerHTML = `
      <div class="frc-workspace-shell">
        <!-- Back to Cards + Foreman Role Filter Strip -->
        <div class="frc-roster-bar">
          <div class="frc-role-chips">
            <button type="button" class="frc-back-to-cards-btn" onclick="window.foremanReportCardEngine.setViewMode('cards')" title="Return to Foreman Overview Cards grid (Esc)">
              ← All Foremen (${rc.all})
            </button>
            <button type="button" class="frc-role-chip ${this.roleFilter === 'all' ? 'is-active' : ''}" onclick="window.foremanReportCardEngine.setRoleFilter('all')" title="Show all foremen who ran jobs in ${this.escapeHtml(model.period.shortLabel)}">
              All (${rc.all})
            </button>
            <button type="button" class="frc-role-chip frc-role-current ${this.roleFilter === 'current' ? 'is-active' : ''}" onclick="window.foremanReportCardEngine.setRoleFilter('current')" title="Foremen currently leading an Active or On Hold crew">
              <span class="frc-dot frc-dot-active"></span> Current (${rc.current})
            </button>
            <button type="button" class="frc-role-chip frc-role-former ${this.roleFilter === 'former_role' ? 'is-active' : ''}" onclick="window.foremanReportCardEngine.setRoleFilter('former_role')" title="Active employees who ran a job in this period but are not currently leading a crew">
              <span class="frc-dot frc-dot-former"></span> Not Foreman (${rc.former_role})
            </button>
            <button type="button" class="frc-role-chip frc-role-previous ${this.roleFilter === 'previous' ? 'is-active' : ''}" onclick="window.foremanReportCardEngine.setRoleFilter('previous')" title="Previous employees who ran a job in this period">
              <span class="frc-dot frc-dot-previous"></span> Previous (${rc.previous})
            </button>
          </div>
          <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
            ${(() => {
              const allPagesCount = this.buildPagesForForeman(foreman, { includeAllStatuses: true }).length;
              const sentRec = this.getReportSentInfo(foreman.name, model.period);
              const smsSentBit = sentRec && sentRec.smsDate ? ` · ${sentRec.smsDate}` : '';
              const emailSentBit = sentRec && sentRec.emailDate ? ` · ${sentRec.emailDate}` : '';
              return `
                <button type="button" id="frc-book-sms-btn" class="btn btn-secondary"
                        style="font-size:11.5px;font-weight:700;padding:4px 10px;border-color:${sentRec && sentRec.smsDate ? 'rgba(52,211,153,0.55)' : 'rgba(56,189,248,0.5)'};color:${sentRec && sentRec.smsDate ? '#6ee7b7' : '#7dd3fc'};background:${sentRec && sentRec.smsDate ? 'rgba(16,185,129,0.14)' : 'rgba(14,165,233,0.14)'};display:inline-flex;align-items:center;gap:5px;"
                        onclick="window.foremanReportCardEngine.openSmsReportModal('${this.escapeJs(foreman.name)}')"
                        title="Generate PDF of all ${allPagesCount} pages for ${this.escapeHtml(foreman.name)}, upload shareable Drive link, and open SMS dialog">
                  <span>💬</span> SMS Report (${allPagesCount}p${this.escapeHtml(smsSentBit)})
                </button>
                <button type="button" id="frc-book-email-btn" class="btn btn-secondary"
                        style="font-size:11.5px;font-weight:700;padding:4px 10px;border-color:${sentRec && sentRec.emailDate ? 'rgba(52,211,153,0.55)' : 'rgba(129,140,248,0.55)'};color:${sentRec && sentRec.emailDate ? '#6ee7b7' : '#c7d2fe'};background:${sentRec && sentRec.emailDate ? 'rgba(16,185,129,0.14)' : 'rgba(99,102,241,0.16)'};display:inline-flex;align-items:center;gap:5px;"
                        onclick="window.foremanReportCardEngine.openEmailReportModal('${this.escapeJs(foreman.name)}')"
                        title="Email PDF of all ${allPagesCount} pages directly to ${this.escapeHtml(foreman.name)} via Gmail">
                  <span>📧</span> Email Report (${allPagesCount}p${this.escapeHtml(emailSentBit)})
                </button>
              `;
            })()}
            ${viewingPill}
          </div>
        </div>

        <!-- Top Book Control Strip (Status Filters + Dossier Paging Bar) -->
        <div class="frc-top-bar">
          <div class="frc-status-chips">
            <span class="frc-bar-label">Jobs:</span>
            <button type="button" class="frc-chip frc-chip-active ${this.statusFilters['Active'] ? 'is-on' : ''}" onclick="window.foremanReportCardEngine.toggleStatusFilter('Active')">
              <span class="frc-dot frc-dot-active"></span> Active (${activeCount})
            </button>
            <button type="button" class="frc-chip frc-chip-hold ${this.statusFilters['On Hold'] ? 'is-on' : ''}" onclick="window.foremanReportCardEngine.toggleStatusFilter('On Hold')">
              <span class="frc-dot frc-dot-hold"></span> On Hold (${holdCount})
            </button>
            <button type="button" class="frc-chip frc-chip-completed ${this.statusFilters['Completed'] ? 'is-on' : ''}" onclick="window.foremanReportCardEngine.toggleStatusFilter('Completed')">
              <span class="frc-dot frc-dot-completed"></span> Completed / Past (${compCount})
            </button>
          </div>

          <div class="dossier-book-nav-container frc-book-nav">
            <button type="button" class="dossier-nav-btn" ${!prevPage ? 'disabled' : ''} onclick="window.foremanReportCardEngine.turnPage(-1)" title="${prevPage ? `Previous: ${this.escapeHtml(prevPage.shortLabel)} (← Arrow)` : 'First page'}">
              <span>◀</span> <span>${prevPage ? this.escapeHtml(prevPage.shortLabel) : 'Prev'}</span>
            </button>

            <div class="frc-page-jump-wrap">
              <select class="frc-page-jump-select" aria-label="Jump to report card page" onchange="window.foremanReportCardEngine.goToPage(parseInt(this.value, 10))">
                ${pages.map((p, idx) => `
                  <option value="${idx}" ${idx === this.currentPageIndex ? 'selected' : ''}>
                    Page ${idx + 1} of ${pages.length} · ${this.escapeHtml(p.shortLabel)}${p.badge ? ` (${this.escapeHtml(p.badge)})` : ''}
                  </option>
                `).join('')}
              </select>
            </div>

            <button type="button" class="dossier-nav-btn" ${!nextPage ? 'disabled' : ''} onclick="window.foremanReportCardEngine.turnPage(1)" title="${nextPage ? `Next: ${this.escapeHtml(nextPage.shortLabel)} (→ Arrow)` : 'Last page'}">
              <span>${nextPage ? this.escapeHtml(nextPage.shortLabel) : 'Next'}</span> <span>▶</span>
            </button>
            <span class="dossier-desktop-hint" style="font-size: 11px; color: #64748b; margin-left: 4px;">
              <span class="dossier-kbd">←</span> <span class="dossier-kbd">→</span>
            </span>
          </div>
        </div>

        <!-- Book Stage with Floating Dossier Chevrons + White Paper Sheet -->
        <div class="frc-book-stage" id="frc-book-stage">
          <button type="button" class="dossier-floating-nav-btn frc-floating-prev" ${!prevPage ? 'disabled' : ''} onclick="window.foremanReportCardEngine.turnPage(-1)" aria-label="Previous page">
            <span class="dossier-chevron">‹</span>
            <span class="dossier-nav-tooltip">${prevPage ? `Prev: ${this.escapeHtml(prevPage.shortLabel)}` : 'Start'}</span>
          </button>

          <div class="frc-paper-sheet" id="frc-paper-sheet">
            <div class="frc-paper-inner">
              ${pageBodyHtml}
            </div>
          </div>

          <button type="button" class="dossier-floating-nav-btn frc-floating-next" ${!nextPage ? 'disabled' : ''} onclick="window.foremanReportCardEngine.turnPage(1)" aria-label="Next page">
            <span class="dossier-chevron">›</span>
            <span class="dossier-nav-tooltip">${nextPage ? `Next: ${this.escapeHtml(nextPage.shortLabel)}` : 'End'}</span>
          </button>
        </div>

        <!-- Bottom Footer Navigation Bar -->
        <div class="frc-bottom-bar">
          <button type="button" class="dossier-nav-btn" ${!prevPage ? 'disabled' : ''} onclick="window.foremanReportCardEngine.turnPage(-1)">
            ◀ Previous${prevPage ? ` (${this.escapeHtml(prevPage.shortLabel)})` : ''}
          </button>
          <div class="frc-bottom-dots">
            ${pages.map((p, idx) => `
              <button type="button" class="frc-page-pill-dot ${idx === this.currentPageIndex ? 'is-current' : ''}" onclick="window.foremanReportCardEngine.goToPage(${idx})" title="${this.escapeHtml(p.title)}">
                ${p.type === 'cover' ? '🏠 Cover' : (p.type === 'current_state' ? '⚡ Current State' : this.escapeHtml(p.jobNumber))}
              </button>
            `).join('')}
          </div>
          <button type="button" class="dossier-nav-btn" ${!nextPage ? 'disabled' : ''} onclick="window.foremanReportCardEngine.turnPage(1)">
            Next${nextPage ? ` (${this.escapeHtml(nextPage.shortLabel)})` : ''} ▶
          </button>
        </div>
      </div>
    `;

    this.bindTouchSwipe();
  }

  syncToolbarControls(model) {
    if (typeof document === 'undefined') return;

    // Cards vs Book mode buttons
    const btnCards = document.getElementById('frc-view-cards');
    const btnBook = document.getElementById('frc-view-book');
    if (btnCards) btnCards.classList.toggle('is-active', this.viewMode === 'cards');
    if (btnBook) btnBook.classList.toggle('is-active', this.viewMode === 'book');

    // Foreman select grouped by Current Foremen / Active (Not Currently Foreman) / Previous Employees
    const fmSelect = document.getElementById('frc-foreman-select');
    if (fmSelect) {
      const visible = (!this.roleFilter || this.roleFilter === 'all')
        ? model.foremen
        : model.foremen.filter(f => f.roleGroup === this.roleFilter);
      const selectedVal = this.viewMode === 'cards' ? '' : this.selectedForeman;

      const formatOption = (f) => {
        let label = '';
        if (f.roleStatus === 'active_foreman') {
          label = `🟢 ${f.name} — ${f.activeJobNumbers.join(', ')}`;
        } else if (f.roleStatus === 'on_hold_foreman') {
          label = `⏸️ ${f.name} — ${f.onHoldJobNumbers.join(', ')} (On Hold)`;
        } else if (f.roleStatus === 'previous_employee') {
          label = `⚪ ${f.name} — ${f.totals.totalJobs} job${f.totals.totalJobs === 1 ? '' : 's'} (Previous)`;
        } else {
          label = `🔵 ${f.name} — ${f.totals.totalJobs} job${f.totals.totalJobs === 1 ? '' : 's'} (Not Foreman)`;
        }
        return `<option value="${this.escapeHtml(f.name)}" ${f.name === selectedVal ? 'selected' : ''}>${this.escapeHtml(label)}</option>`;
      };

      const overviewOpt = `<option value="" ${selectedVal === '' ? 'selected' : ''}>🗂️ All Foremen Overview (${visible.length})</option>`;

      const groups = [
        { key: 'current', label: '🟢 Current Foremen (Active / On Hold)', items: visible.filter(f => f.roleGroup === 'current') },
        { key: 'former_role', label: '🔵 Active Employees — Not Currently Foreman', items: visible.filter(f => f.roleGroup === 'former_role') },
        { key: 'previous', label: '⚪ Previous Employees', items: visible.filter(f => f.roleGroup === 'previous') }
      ].filter(g => g.items.length > 0);

      if (groups.length > 1) {
        fmSelect.innerHTML = overviewOpt + groups.map(g => `
          <optgroup label="${this.escapeHtml(g.label)} (${g.items.length})">
            ${g.items.map(formatOption).join('')}
          </optgroup>
        `).join('');
      } else {
        fmSelect.innerHTML = overviewOpt + visible.map(formatOption).join('');
      }
    }

    // Period mode buttons
    const btnFiscal = document.getElementById('frc-mode-fiscal');
    const btnCal = document.getElementById('frc-mode-calendar');
    if (btnFiscal) btnFiscal.classList.toggle('is-active', this.periodMode === 'fiscal');
    if (btnCal) btnCal.classList.toggle('is-active', this.periodMode === 'calendar');

    // Year select
    const yrSelect = document.getElementById('frc-year-select');
    if (yrSelect) {
      yrSelect.innerHTML = model.availableYears.map(y => {
        const lbl = this.periodMode === 'fiscal'
          ? `FY${String(y).slice(-2)} (Oct ${y - 1}–Sep ${y})`
          : `CY ${y} (Jan–Dec ${y})`;
        return `<option value="${y}" ${y === this.selectedYear ? 'selected' : ''}>${lbl}</option>`;
      }).join('');
    }

    // Print / Save PDF scope selector (disable single-foreman scopes while on Cards Grid)
    const scopeSelect = document.getElementById('frc-print-scope-select');
    if (scopeSelect) {
      const foremanOpt = scopeSelect.querySelector('option[value="foreman"]');
      const currentOpt = scopeSelect.querySelector('option[value="current"]');
      if (this.viewMode === 'cards') {
        if (scopeSelect.value && scopeSelect.value !== 'all') {
          this._lastBookPrintScope = scopeSelect.value;
          this._autoSwitchedPrintScope = true;
        }
        if (foremanOpt) foremanOpt.disabled = true;
        if (currentOpt) currentOpt.disabled = true;
        scopeSelect.value = 'all';
      } else {
        if (foremanOpt) foremanOpt.disabled = false;
        if (currentOpt) currentOpt.disabled = false;
        if (this._autoSwitchedPrintScope && scopeSelect.value === 'all') {
          scopeSelect.value = this._lastBookPrintScope || 'foreman';
          this._autoSwitchedPrintScope = false;
        }
      }
    }

    // Badge
    this.updateCardsBadge(model);
  }

  updateCardsBadge(model) {
    if (typeof document === 'undefined' || !model) return;
    const badge = document.getElementById('tailgate-badge');
    if (!badge) return;
    if (this.viewMode === 'cards') {
      const visible = this.getFilteredForemen(model);
      const total = model.foremen.length;
      const word = total === 1 ? 'Foreman' : 'Foremen';
      badge.textContent = visible.length !== total
        ? `${model.period.shortLabel} · ${visible.length} of ${total} ${word}`
        : `${model.period.shortLabel} · ${total} ${word}`;
    } else {
      const fm = model.foremenMap.get(this.selectedForeman);
      badge.textContent = fm
        ? `${model.period.shortLabel} · ${fm.totals.totalJobs} Job${fm.totals.totalJobs === 1 ? '' : 's'}`
        : model.period.shortLabel;
    }
  }

  ensureJobStatusVisible(jobStatus) {
    if (jobStatus === 'Active') this.statusFilters['Active'] = true;
    else if (jobStatus === 'On Hold') this.statusFilters['On Hold'] = true;
    else if (jobStatus === 'Completed' || jobStatus === 'Handed Off' || jobStatus === 'FY Transition') {
      this.statusFilters['Completed'] = true;
    }
  }

  setViewMode(mode) {
    const next = mode === 'book' ? 'book' : 'cards';
    if (next === this.viewMode) return;
    this.cancelPendingPageTurn();
    this.viewMode = next;
    if (next === 'cards') {
      if (this.selectedForeman) this._lastBookForeman = this.selectedForeman;
      this.selectedForeman = '';
    } else if (!this.selectedForeman) {
      const model = this.cachedModel || this.buildDataModel();
      const roleScoped = (!this.roleFilter || this.roleFilter === 'all')
        ? model.foremen
        : model.foremen.filter(f => f.roleGroup === this.roleFilter);
      const bookList = roleScoped.length > 0 ? roleScoped : model.foremen;
      if (this._lastBookForeman && bookList.some(f => f.name === this._lastBookForeman)) {
        this.selectedForeman = this._lastBookForeman;
      } else {
        const visible = this.getFilteredForemen(model);
        const pick = visible.find(f => bookList.some(b => b.name === f.name)) || bookList[0];
        if (pick) this.selectedForeman = pick.name;
      }
    }
    this.renderWorkspace({ reuseCache: true, preservePage: next === 'book' });
  }

  openForemanBook(foremanName, targetJobNumber = '') {
    if (!foremanName) return;
    this.cancelPendingPageTurn();
    const model = this.cachedModel || this.buildDataModel();
    const fm = model.foremenMap.get(foremanName);
    if (fm && this.roleFilter !== 'all' && fm.roleGroup !== this.roleFilter) {
      this.roleFilter = 'all';
    }
    if (fm && targetJobNumber) {
      const tJob = fm.jobs.find(j => j.jobNumber === targetJobNumber);
      if (tJob) this.ensureJobStatusVisible(tJob.status);
    }
    this.selectedForeman = foremanName;
    this._lastBookForeman = foremanName;
    this.viewMode = 'book';
    this.currentPageIndex = 0;
    const opts = { reuseCache: true };
    if (targetJobNumber) {
      opts.preservePage = true;
      opts.targetPageId = `job:${targetJobNumber}`;
    }
    this.renderWorkspace(opts);
  }

  onCardsSearchInput(val) {
    this.searchQuery = String(val || '');
    const model = this.cachedModel || this.buildDataModel();
    const gridBody = document.getElementById('frc-cards-grid-body');
    if (gridBody) {
      const visible = this.getFilteredForemen(model);
      gridBody.innerHTML = this.renderForemanCardsGridBodyHtml(model, visible);
      this.updateCardsBadge(model);
    } else {
      this.renderWorkspace({ reuseCache: true });
    }
  }

  onCardsSortChange(val) {
    this.cardSortBy = val || 'role';
    const model = this.cachedModel || this.buildDataModel();
    const gridBody = document.getElementById('frc-cards-grid-body');
    if (gridBody) {
      const visible = this.getFilteredForemen(model);
      gridBody.innerHTML = this.renderForemanCardsGridBodyHtml(model, visible);
    } else {
      this.renderWorkspace({ reuseCache: true });
    }
  }

  setRoleFilter(roleKey) {
    const valid = new Set(['all', 'current', 'former_role', 'previous']);
    const next = valid.has(roleKey) ? roleKey : 'all';
    if (next === this.roleFilter) return;
    this.cancelPendingPageTurn();
    this.roleFilter = next;
    this.currentPageIndex = 0;
    this.renderWorkspace({ reuseCache: true });
  }

  jumpToForemanJob(targetForeman, targetJobNumber = '', fallbackCalendarYear = null) {
    if (!targetForeman) return;
    this.cancelPendingPageTurn();
    this.roleFilter = 'all';
    this.viewMode = 'book';
    let model = this.cachedModel || this.buildDataModel();

    const hasTargetJob = (m) => {
      const f = m.foremenMap.get(targetForeman);
      if (!f) return false;
      return !targetJobNumber || f.jobs.some(j => j.jobNumber === targetJobNumber);
    };

    // If the target foreman (or the specific historical job) only ran outside the current period
    // (e.g. 011-26 while in FY27), automatically switch to Calendar Year for that job's year!
    if (!hasTargetJob(model) && fallbackCalendarYear) {
      this.periodMode = 'calendar';
      this.selectedYear = parseInt(fallbackCalendarYear, 10) || this.selectedYear;
      this.cachedModel = null;
      model = this.buildDataModel();
    }

    if (!model.foremenMap.has(targetForeman)) {
      this.showPageToast(`No report card rows found for ${targetForeman}`);
      return;
    }

    this.selectedForeman = targetForeman;
    this._lastBookForeman = targetForeman;
    const fm = model.foremenMap.get(targetForeman);
    if (targetJobNumber) {
      const tJob = fm.jobs.find(j => j.jobNumber === targetJobNumber);
      if (tJob) this.ensureJobStatusVisible(tJob.status);
    }
    const pages = this.buildPagesForForeman(fm);
    const jobIdx = targetJobNumber
      ? pages.findIndex(p => p.type === 'job' && p.jobNumber === targetJobNumber)
      : -1;
    this.currentPageIndex = jobIdx >= 0 ? jobIdx : 0;
    this.renderWorkspace({ reuseCache: true, preservePage: true });
  }

  onForemanChange(foremanName) {
    this.cancelPendingPageTurn();
    if (!foremanName) {
      if (this.selectedForeman) this._lastBookForeman = this.selectedForeman;
      this.selectedForeman = '';
      this.viewMode = 'cards';
      this.renderWorkspace({ reuseCache: true });
      return;
    }
    this.selectedForeman = foremanName;
    this._lastBookForeman = foremanName;
    this.viewMode = 'book';
    this.currentPageIndex = 0;
    this.renderWorkspace({ reuseCache: true });
  }

  setPeriodMode(mode) {
    const nextMode = mode === 'calendar' ? 'calendar' : 'fiscal';
    if (nextMode === this.periodMode) return;
    this.cancelPendingPageTurn();
    this.periodMode = nextMode;
    const years = this.getAvailableYears(nextMode);
    this.selectedYear = years[0];
    this.currentPageIndex = 0;
    this.cachedModel = null;
    this.renderWorkspace();
  }

  onYearChange(yearVal) {
    const num = parseInt(yearVal, 10);
    if (isNaN(num)) return;
    this.cancelPendingPageTurn();
    this.selectedYear = num;
    this.currentPageIndex = 0;
    this.cachedModel = null;
    this.renderWorkspace();
  }

  toggleStatusFilter(statusKey) {
    this.cancelPendingPageTurn();
    this.statusFilters[statusKey] = !this.statusFilters[statusKey];
    // Prevent all 3 from being unchecked at once
    if (!this.statusFilters['Active'] && !this.statusFilters['On Hold'] && !this.statusFilters['Completed']) {
      this.statusFilters[statusKey] = true;
      return;
    }
    this.currentPageIndex = 0;
    this.renderWorkspace({ reuseCache: true });
  }

  refresh() {
    this.cancelPendingPageTurn();
    this.cachedModel = null;
    this.renderWorkspace({ preservePage: true });
  }

  // =========================================================================
  // Dossier-Style Page Turning, Keyboard & Touch Listeners
  // =========================================================================

  initBookNavigationListeners() {
    if (this._listenersInitialized || typeof window === 'undefined') return;
    this._listenersInitialized = true;

    window.addEventListener('keydown', (e) => {
      if (!this.isWorkspaceVisible()) return;

      // Always let Escape close Foreman Report Card modals even when focus is inside an input/select
      const recordsModal = document.getElementById('frc-records-modal');
      if (recordsModal) {
        if (e.key === 'Escape') {
          e.preventDefault();
          recordsModal.remove();
        }
        return;
      }

      const statusModal = document.getElementById('frc-job-status-modal');
      if (statusModal) {
        if (e.key === 'Escape') {
          e.preventDefault();
          statusModal.remove();
        }
        return;
      }

      const activeEl = document.activeElement;
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT')) {
        return;
      }

      // Don't hijack arrows/Escape when another modal overlay is open
      if (document.querySelector('#job-lifecycle-sheet-modal, .modal-overlay.active')) {
        return;
      }

      if (this.viewMode !== 'book') return;

      if (e.key === 'Escape') {
        e.preventDefault();
        this.setViewMode('cards');
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        this.turnPage(-1);
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        this.turnPage(1);
      }
    });
  }

  bindTouchSwipe() {
    const sheet = document.getElementById('frc-paper-sheet');
    if (!sheet || sheet._frcSwipeBound) return;
    sheet._frcSwipeBound = true;

    let startX = 0, startY = 0, startTime = 0, tracking = false;
    sheet.addEventListener('touchstart', (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      if (e.target && e.target.closest('button, input, select, textarea, a')) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTime = Date.now();
      tracking = true;
    }, { passive: true });

    sheet.addEventListener('touchend', (e) => {
      if (!tracking || !e.changedTouches || e.changedTouches.length === 0) return;
      tracking = false;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      const elapsed = Date.now() - startTime;
      if (elapsed < 800 && Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        this.turnPage(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
  }

  turnPage(direction) {
    if (this._isAnimatingTurn) return;
    const model = this.cachedModel || this.buildDataModel();
    const foreman = model.foremenMap.get(this.selectedForeman);
    if (!foreman) return;
    const pages = this.buildPagesForForeman(foreman);
    const nextIdx = this.currentPageIndex + direction;

    if (nextIdx < 0) {
      this.showPageToast('Reached Cover Page');
      return;
    }
    if (nextIdx >= pages.length) {
      this.showPageToast('Reached last job report card');
      return;
    }

    this.goToPage(nextIdx, direction);
  }

  goToPage(targetIndex, forcedDirection = null) {
    if (this._isAnimatingTurn) return;
    const idx = parseInt(targetIndex, 10);
    if (isNaN(idx)) return;
    const model = this.cachedModel || this.buildDataModel();
    const foreman = model.foremenMap.get(this.selectedForeman);
    if (!foreman) return;
    const pages = this.buildPagesForForeman(foreman);
    if (idx < 0 || idx >= pages.length || idx === this.currentPageIndex) return;

    const dir = forcedDirection !== null ? forcedDirection : (idx > this.currentPageIndex ? 1 : -1);
    const sheet = typeof document !== 'undefined' ? document.getElementById('frc-paper-sheet') : null;
    if (!sheet) {
      this.currentPageIndex = idx;
      this.renderWorkspace({ reuseCache: true, preservePage: true });
      return;
    }

    const myToken = ++this._turnToken;
    this._isAnimatingTurn = true;
    const turnClass = dir > 0 ? 'dossier-turn-forward' : 'dossier-turn-backward';
    const enterClass = dir > 0 ? 'dossier-enter-forward' : 'dossier-enter-backward';

    sheet.classList.remove('dossier-turn-forward', 'dossier-turn-backward', 'dossier-enter-forward', 'dossier-enter-backward');
    sheet.classList.add(turnClass);

    const t1 = setTimeout(() => {
      if (myToken !== this._turnToken || this.viewMode !== 'book') {
        this._isAnimatingTurn = false;
        return;
      }
      try {
        this.currentPageIndex = idx;
        this.renderWorkspace({ reuseCache: true, preservePage: true });
        const wsContent = document.getElementById('tailgate-workspace-content');
        if (wsContent) wsContent.scrollTop = 0;

        const newSheet = document.getElementById('frc-paper-sheet');
        if (newSheet) {
          newSheet.classList.add(enterClass);
          const t2 = setTimeout(() => {
            if (myToken !== this._turnToken) return;
            newSheet.classList.remove(enterClass);
            this._isAnimatingTurn = false;
          }, 230);
          this._turnTimers.push(t2);
        } else {
          this._isAnimatingTurn = false;
        }
      } catch (err) {
        this._isAnimatingTurn = false;
        throw err;
      }
    }, 125);
    this._turnTimers.push(t1);
  }

  jumpToJobPage(jobNumber) {
    const model = this.cachedModel || this.buildDataModel();
    const foreman = model.foremenMap.get(this.selectedForeman);
    if (!foreman) return;
    const pages = this.buildPagesForForeman(foreman);
    const idx = pages.findIndex(p => p.type === 'job' && p.jobNumber === jobNumber);
    if (idx >= 0) this.goToPage(idx, 1);
  }

  showPageToast(message) {
    const stage = document.getElementById('frc-book-stage');
    if (!stage) return;
    const old = stage.querySelector('.dossier-turn-toast');
    if (old) old.remove();
    const toast = document.createElement('div');
    toast.className = 'dossier-turn-toast';
    toast.textContent = message;
    stage.appendChild(toast);
    setTimeout(() => toast.remove(), 950);
  }

  // =========================================================================
  // Shared HTML Render Helpers (Report Card Metric Cards & Badges)
  // =========================================================================

  renderStatusBadgeHtml(status, currentOwnerForeman = '', transitionedToJob = '') {
    const map = {
      'Active': { bg: '#dcfce7', color: '#166534', border: '#86efac', icon: '●' },
      'On Hold': { bg: '#fef3c7', color: '#92400e', border: '#fcd34d', icon: '⏸' },
      'Handed Off': { bg: '#e0e7ff', color: '#3730a3', border: '#a5b4fc', icon: '↪' },
      'FY Transition': { bg: '#cffafe', color: '#155e75', border: '#67e8f9', icon: '🔄' },
      'Completed': { bg: '#e2e8f0', color: '#334155', border: '#cbd5e1', icon: '✓' },
      'Pending Start': { bg: '#dbeafe', color: '#1e40af', border: '#93c5fd', icon: '◷' }
    };
    const st = map[status] || map['Completed'];
    let label = status;
    if (status === 'Handed Off' && currentOwnerForeman) {
      label = `Handed Off → ${currentOwnerForeman}`;
    } else if (status === 'FY Transition' && transitionedToJob) {
      label = `FY Transition → ${transitionedToJob}`;
    }
    return `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:12px;font-size:10.5px;font-weight:800;background:${st.bg};color:${st.color};border:1px solid ${st.border};white-space:nowrap;">${st.icon} ${this.escapeHtml(label)}</span>`;
  }

  renderMetricCardHtml(title, unitSingular, unitPlural, stats, subtitleNote = '', companyAvg = null) {
    const hasData = stats && stats.expected > 0;
    const unitLabel = stats && stats.expected === 1 ? unitSingular : unitPlural;
    const hasAvg = Boolean(companyAvg && companyAvg.expected > 0 && companyAvg.submittedPct !== null);
    const avgPct = hasAvg ? Math.max(0, Math.min(100, companyAvg.submittedPct)) : null;
    const avgLabelLeft = hasAvg ? Math.max(14, Math.min(86, avgPct)) : 50;
    const avgTooltip = hasAvg
      ? `Company Average: ${avgPct}% Submitted (${companyAvg.onTimePct}% On-Time · ${companyAvg.latePct}% Late · ${companyAvg.missingPct}% Missing across ${companyAvg.expected} ${unitPlural})`
      : '';

    const renderAvgMarkerOnBar = (barHeightPx) => {
      if (!hasAvg) return '';
      return `
        <div style="position:absolute;top:-13px;left:${avgLabelLeft}%;transform:translateX(-50%);font-size:8.5px;font-weight:800;color:#0369a1;white-space:nowrap;line-height:1;letter-spacing:0.1px;" title="${this.escapeHtml(avgTooltip)}">◆ Avg ${avgPct}%</div>
        <div style="position:absolute;top:-4px;left:${avgPct}%;transform:translateX(-50%);width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-top:5px solid #0284c7;z-index:3;" title="${this.escapeHtml(avgTooltip)}"></div>
        <div style="position:absolute;top:-1px;left:${avgPct}%;transform:translateX(-50%);width:2.5px;height:${barHeightPx + 4}px;background:#0f172a;box-shadow:0 0 0 1px #ffffff;border-radius:1px;z-index:2;" title="${this.escapeHtml(avgTooltip)}"></div>
      `;
    };

    if (!hasData) {
      let emptyReason = `No finalized ${unitPlural} in period`;
      if (stats && stats.exempt > 0 && stats.pending === 0) {
        emptyReason = `Exempt (< 4 consecutive wks)`;
      } else if (stats && stats.pending > 0) {
        emptyReason = `${stats.pending} ${stats.pending === 1 ? unitSingular : unitPlural} in progress (Pending)`;
      }
      return `
        <div style="border:1.5px solid #cbd5e1;border-radius:6px;padding:12px 14px;background:#f8fafc;">
          <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:${hasAvg ? '15px' : '6px'};">
            <div style="font-size:11.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.4px;color:#0f172a;">${this.escapeHtml(title)}</div>
            <div style="font-size:14px;font-weight:800;color:#64748b;">N/A</div>
          </div>
          <div style="position:relative;margin-bottom:9px;">
            <div style="height:10px;border-radius:5px;background:#e2e8f0;border:1px solid #cbd5e1;"></div>
            ${renderAvgMarkerOnBar(10)}
          </div>
          <div style="font-size:11px;color:#475569;font-weight:600;">${this.escapeHtml(emptyReason)}</div>
          ${hasAvg ? `<div style="font-size:9.5px;color:#0369a1;font-weight:700;margin-top:4px;">◆ Co. Avg: ${avgPct}% Sub (${companyAvg.onTimePct}% OT)</div>` : ''}
          ${subtitleNote ? `<div style="font-size:10px;color:#64748b;margin-top:3px;">${this.escapeHtml(subtitleNote)}</div>` : ''}
        </div>
      `;
    }

    const subColor = stats.submittedPct >= 95 ? '#15803d' : (stats.submittedPct >= 80 ? '#b45309' : '#b91c1c');
    const pendingTag = stats.pending > 0 ? ` · ⏳ ${stats.pending} pending` : '';
    const exemptTag = stats.exempt > 0 ? ` · ${stats.exempt} exempt (<4w)` : '';
    const delta = hasAvg ? (stats.submittedPct - avgPct) : null;
    const deltaBadge = delta !== null
      ? (() => {
          const bg = delta > 0 ? '#dcfce7' : (delta < 0 ? '#fee2e2' : '#f1f5f9');
          const fg = delta > 0 ? '#166534' : (delta < 0 ? '#991b1b' : '#475569');
          const bd = delta > 0 ? '#86efac' : (delta < 0 ? '#fca5a5' : '#cbd5e1');
          const txt = delta > 0 ? `+${delta}% vs avg` : (delta < 0 ? `${delta}% vs avg` : 'At Co. Avg');
          return `<span style="background:${bg};color:${fg};border:1px solid ${bd};border-radius:10px;padding:0 5px;font-size:9px;font-weight:800;white-space:nowrap;">${txt}</span>`;
        })()
      : '';

    return `
      <div style="border:1.5px solid #1e293b;border-radius:6px;padding:12px 14px;background:#ffffff;">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:${hasAvg ? '15px' : '6px'};">
          <div style="font-size:11.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.4px;color:#0f172a;">${this.escapeHtml(title)}</div>
          <div style="text-align:right;">
            <span style="font-size:17px;font-weight:900;color:${subColor};">${stats.submittedPct}%</span>
            <span style="font-size:10px;font-weight:700;color:#475569;text-transform:uppercase;margin-left:3px;">Submitted</span>
          </div>
        </div>

        <!-- Mutually Exclusive Stacked Bar (Green / Amber / Red = 100%) + Company Average Marker -->
        <div style="position:relative;margin-bottom:10px;">
          <div style="display:flex;height:11px;border-radius:5px;overflow:hidden;background:#e2e8f0;border:1px solid #94a3b8;">
            ${stats.onTimePct > 0 ? `<div style="width:${stats.onTimePct}%;background:#16a34a;" title="On-Time: ${stats.onTimePct}%"></div>` : ''}
            ${stats.latePct > 0 ? `<div style="width:${stats.latePct}%;background:#f59e0b;" title="Late: ${stats.latePct}%"></div>` : ''}
            ${stats.missingPct > 0 ? `<div style="width:${stats.missingPct}%;background:#dc2626;" title="Missing: ${stats.missingPct}%"></div>` : ''}
          </div>
          ${renderAvgMarkerOnBar(11)}
        </div>

        <!-- Mutually Exclusive Percentages Grid -->
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;text-align:center;margin-bottom:7px;">
          <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:4px;padding:4px 3px;">
            <div style="font-size:13px;font-weight:900;color:#15803d;">${stats.onTimePct}%</div>
            <div style="font-size:9.5px;font-weight:700;color:#166534;">On-Time (${stats.onTime})</div>
          </div>
          <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:4px;padding:4px 3px;">
            <div style="font-size:13px;font-weight:900;color:#b45309;">${stats.latePct}%</div>
            <div style="font-size:9.5px;font-weight:700;color:#92400e;">Late (${stats.late})</div>
          </div>
          <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:4px;padding:4px 3px;">
            <div style="font-size:13px;font-weight:900;color:#b91c1c;">${stats.missingPct}%</div>
            <div style="font-size:9.5px;font-weight:700;color:#991b1b;">Missing (${stats.missing})</div>
          </div>
        </div>

        <div style="font-size:10px;color:#475569;display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;">
          <span><strong>${stats.submitted}/${stats.expected}</strong> ${unitLabel} submitted</span>
          <span>${this.escapeHtml((pendingTag + exemptTag).replace(/^\s*·\s*/, ''))}</span>
        </div>
        ${hasAvg ? `
          <div style="font-size:9.5px;color:#0369a1;font-weight:700;margin-top:4px;padding-top:4px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:4px;flex-wrap:wrap;">
            <span>◆ Co. Avg: <strong>${avgPct}%</strong> Sub (${companyAvg.onTimePct}% OT)</span>
            ${deltaBadge}
          </div>
        ` : ''}
        ${subtitleNote ? `<div style="font-size:9.5px;color:#64748b;margin-top:3px;">${this.escapeHtml(subtitleNote)}</div>` : ''}
      </div>
    `;
  }

  renderCompactPctCell(stats) {
    if (!stats || stats.expected === 0) {
      if (stats && stats.exempt > 0) return '<span style="color:#64748b;font-size:10px;font-weight:600;">Exempt (&lt;4w)</span>';
      if (stats && stats.pending > 0) return '<span style="color:#64748b;font-size:10px;font-weight:600;">⏳ Pending</span>';
      return '<span style="color:#94a3b8;font-size:10.5px;">—</span>';
    }
    const c = stats.submittedPct >= 95 ? '#15803d' : (stats.submittedPct >= 80 ? '#b45309' : '#b91c1c');
    return `
      <div style="font-weight:800;color:${c};font-size:11.5px;">${stats.onTimePct}% <span style="font-size:9.5px;font-weight:600;color:#64748b;">OT</span></div>
      <div style="font-size:9.5px;color:#475569;">${stats.latePct}%L · ${stats.missingPct}%M</div>
    `;
  }

  renderForemanRoleBadgeHtml(foreman, { compact = false } = {}) {
    const pad = compact ? '1px 6px' : '3px 9px';
    const fs = compact ? '9.5px' : '10.5px';
    const rs = foreman ? foreman.roleStatus : '';
    if (rs === 'active_foreman') {
      return `<span style="display:inline-flex;align-items:center;gap:4px;padding:${pad};border-radius:12px;font-size:${fs};font-weight:800;background:#dcfce7;color:#166534;border:1px solid #86efac;white-space:nowrap;letter-spacing:0.2px;">● CURRENT FOREMAN</span>`;
    }
    if (rs === 'on_hold_foreman') {
      return `<span style="display:inline-flex;align-items:center;gap:4px;padding:${pad};border-radius:12px;font-size:${fs};font-weight:800;background:#fef3c7;color:#92400e;border:1px solid #fcd34d;white-space:nowrap;letter-spacing:0.2px;">⏸ CURRENT FOREMAN · ON HOLD</span>`;
    }
    if (rs === 'previous_employee') {
      return `<span style="display:inline-flex;align-items:center;gap:4px;padding:${pad};border-radius:12px;font-size:${fs};font-weight:800;background:#f1f5f9;color:#475569;border:1px solid #94a3b8;white-space:nowrap;letter-spacing:0.2px;">⊘ PREVIOUS EMPLOYEE</span>`;
    }
    return `<span style="display:inline-flex;align-items:center;gap:4px;padding:${pad};border-radius:12px;font-size:${fs};font-weight:800;background:#e0e7ff;color:#3730a3;border:1px solid #a5b4fc;white-space:nowrap;letter-spacing:0.2px;">○ NOT CURRENTLY FOREMAN</span>`;
  }

  // =========================================================================
  // PAGE 1: Foreman Cover Page HTML
  // =========================================================================

  renderCoverPageHtml(foreman, period, pages, { isPrint = false, companyAverages = null } = {}) {
    const canEdit = !isPrint && this.canEditJobStatus();
    const filteredJobs = this.getFilteredJobsForForeman(foreman);
    const coAvg = companyAverages || (this.cachedModel ? this.cachedModel.companyAverages : null);

    // Recompute displayed YTD totals respecting status filters only if subset? No — Cover Page shows true YTD totals for the foreman across the period!
    const t = foreman.totals;
    const onHoldObjs = foreman.jobs.filter(j => j.status === 'On Hold');
    const hasOnHold = foreman.onHoldJobNumbers && foreman.onHoldJobNumbers.length > 0;
    const onHoldHeaderList = foreman.onHoldJobNumbers.map(jn => {
      const obj = onHoldObjs.find(j => j.jobNumber === jn);
      if (obj && obj.estimatedReturn) {
        const due = obj.estimatedReturn.getTime() <= period.today.getTime();
        return `${jn} (${due ? '⚠️ Return Due ' : 'Est. Return '}${this.formatDateUs(obj.estimatedReturn)})`;
      }
      return jn;
    });
    const anyReturnDue = onHoldObjs.some(j => j.estimatedReturn && j.estimatedReturn.getTime() <= period.today.getTime());
    const activeBadgeStr = foreman.activeJobNumbers.length > 0
      ? `ACTIVE JOB${foreman.activeJobNumbers.length > 1 ? 'S' : ''}: ${foreman.activeJobNumbers.join(', ')}`
      : (hasOnHold
          ? `ON HOLD JOB${foreman.onHoldJobNumbers.length > 1 ? 'S' : ''}: ${onHoldHeaderList.join(', ')}`
          : (foreman.isPreviousEmployee
              ? 'FORMER EMPLOYEE · HISTORICAL REPORT CARD'
              : `ACTIVE EMPLOYEE${foreman.currentEmployeeJob ? ` (${foreman.classification ? `${foreman.classification} · ` : ''}${foreman.currentEmployeeJob})` : ''} · NOT CURRENTLY LEADING A CREW`));
    const activeBadgeColor = foreman.hasActiveJob
      ? '#15803d'
      : (hasOnHold
          ? (anyReturnDue ? '#b91c1c' : '#b45309')
          : (foreman.isPreviousEmployee ? '#64748b' : '#3730a3'));

    const statusMix = [
      t.activeJobsCount > 0 ? `${t.activeJobsCount} Active` : '',
      t.onHoldJobsCount > 0 ? `${t.onHoldJobsCount} On Hold` : '',
      t.handedOffJobsCount > 0 ? `${t.handedOffJobsCount} Handed Off` : '',
      t.fyTransitionJobsCount > 0 ? `${t.fyTransitionJobsCount} FY Trans.` : '',
      t.completedJobsCount > 0 ? `${t.completedJobsCount} Completed` : ''
    ].filter(Boolean).join(' · ') || '0 Jobs';

    return `
      <!-- Cover Page Header -->
      <div style="border:2px solid #0f172a;padding:14px 18px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;gap:12px;background:#f8fafc;border-radius:4px;">
        <div>
          <div style="font-size:10.5px;font-weight:800;letter-spacing:1.1px;color:#475569;text-transform:uppercase;">
            MOUNTAIN POWER · FOREMAN SAFETY REPORT CARD
          </div>
          <div style="display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-top:2px;">
            <span style="font-size:21px;font-weight:900;color:#0f172a;letter-spacing:-0.4px;">
              ${this.escapeHtml(foreman.name)}
            </span>
            ${this.renderForemanRoleBadgeHtml(foreman)}
          </div>
          <div style="font-size:11.5px;font-weight:700;color:#334155;margin-top:4px;">
            📍 ${this.escapeHtml(foreman.location)} &nbsp;·&nbsp; <span style="color:${activeBadgeColor};">${this.escapeHtml(activeBadgeStr)}</span>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:14px;">
          ${(() => {
            const g = foreman.grade;
            if (!g) return '';
            const coGradeStr = (coAvg && coAvg.grade && coAvg.grade.score !== null)
              ? `Co. avg: ${coAvg.grade.letter} (${coAvg.grade.score})`
              : '';
            return `
              <div ${!isPrint ? `onclick="window.foremanReportCardEngine.openGradingWeightsModal()" style="cursor:pointer;border:2px solid ${g.border};background:${g.bg};border-radius:8px;padding:6px 14px;text-align:center;min-width:86px;"` : `style="border:2px solid ${g.border};background:${g.bg};border-radius:8px;padding:6px 14px;text-align:center;min-width:86px;"`}
                   title="${this.escapeHtml(g.tooltip)}${!isPrint ? '\nClick to customize grading weights' : ''}">
                <div style="font-size:8.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.6px;color:#475569;">Overall Grade</div>
                <div style="font-size:26px;font-weight:900;line-height:1.05;color:${g.color};letter-spacing:-0.5px;">${this.escapeHtml(g.letter)}</div>
                <div style="font-size:10px;font-weight:800;color:#334155;">${g.score !== null ? `${g.score} / 100` : 'No Data'}${g.isLowSample ? ' · Low*' : ''}</div>
                ${coGradeStr ? `<div style="font-size:8.5px;font-weight:700;color:#0369a1;margin-top:1px;">◆ ${this.escapeHtml(coGradeStr)}</div>` : ''}
              </div>
            `;
          })()}
          <div style="text-align:right;">
            <div style="display:inline-block;background:#0f172a;color:#ffffff;padding:4px 10px;border-radius:4px;font-size:12px;font-weight:800;letter-spacing:0.3px;">
              ${this.escapeHtml(period.shortLabel)} REPORT CARD
            </div>
            <div style="font-size:11px;font-weight:700;color:#334155;margin-top:4px;">
              ${this.escapeHtml(period.displayRangeStr)}
            </div>
            <div style="font-size:9.5px;color:#64748b;margin-top:2px;">
              Generated ${this.escapeHtml(this.formatDateUs(period.today))} · Page 1 (Cover)
            </div>
          </div>
        </div>
      </div>

      <!-- YTD KPI Summary Strip -->
      <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:7px;margin-bottom:16px;">
        ${(() => {
          const isWeeklyOnlyCover = t.daysWorked === 0 && foreman.ytdWeekly.expected > 0;
          const allRolesDays = t.totalDaysAllRoles || 0;
          const hasMultiJobOverlap = !isWeeklyOnlyCover && allRolesDays > 0 && allRolesDays < t.daysWorked;
          const subLabel = isWeeklyOnlyCover
            ? 'Weekly-only'
            : (allRolesDays > 0
                ? (hasMultiJobOverlap ? `All roles: ${allRolesDays} cal days` : `All roles: ${allRolesDays}d`)
                : `Workdays (${period.shortLabel})`);
          const tileTooltip = isWeeklyOnlyCover
            ? `${foreman.ytdWeekly.expected} active weekly-only reporting weeks in ${period.shortLabel}`
            : `${t.daysWorked} scheduled workday${t.daysWorked === 1 ? '' : 's'} as Foreman${hasMultiJobOverlap ? ` (${t.foremanUniqueDays || allRolesDays} unique calendar days across overlapping jobs)` : ''}${allRolesDays > 0 ? ` · ${allRolesDays} total scheduled workdays across all roles in ${period.shortLabel}` : ''}`;
          return `
            <div style="border:1.5px solid #cbd5e1;border-radius:6px;padding:9px 7px;background:#ffffff;text-align:center;" title="${this.escapeHtml(tileTooltip)}">
              <div style="font-size:9px;font-weight:800;text-transform:uppercase;color:#64748b;">${isWeeklyOnlyCover ? 'Weeks Tracked' : 'Days as Foreman'}</div>
              <div style="font-size:20px;font-weight:900;color:#0f172a;margin:2px 0;">${isWeeklyOnlyCover ? foreman.ytdWeekly.expected : t.daysWorked}</div>
              <div style="font-size:9px;color:#475569;font-weight:700;">${this.escapeHtml(subLabel)}</div>
              ${coAvg && coAvg.avgDaysWorked > 0 && !isWeeklyOnlyCover ? `<div style="font-size:8.5px;color:#0369a1;font-weight:700;margin-top:3px;">◆ Co. avg: ${coAvg.avgDaysWorked}d</div>` : ''}
            </div>
          `;
        })()}
        <div style="border:1.5px solid #cbd5e1;border-radius:6px;padding:9px 7px;background:#ffffff;text-align:center;">
          <div style="font-size:9px;font-weight:800;text-transform:uppercase;color:#64748b;">Jobs Worked</div>
          <div style="font-size:20px;font-weight:900;color:#1d4ed8;margin:2px 0;">${t.totalJobs}</div>
          <div style="font-size:9px;color:#475569;font-weight:600;">${this.escapeHtml(statusMix)}</div>
          ${coAvg && coAvg.avgJobsWorked > 0 ? `<div style="font-size:8.5px;color:#0369a1;font-weight:700;margin-top:3px;">◆ Co. avg: ${coAvg.avgJobsWorked}</div>` : ''}
        </div>
        <div class="${!isPrint ? 'frc-paper-clickable-kpi' : ''}"
             ${!isPrint ? `onclick="window.foremanReportCardEngine.openRecordsModal('jha_failures', '${this.escapeJs(foreman.name)}')" title="Click to view JHA Quality Fails in ${this.escapeHtml(period.shortLabel)}"` : ''}
             style="border:1.5px solid ${(t.jhaFailsCount || 0) > 0 ? '#fcd34d' : '#cbd5e1'};border-radius:6px;padding:9px 7px;background:${(t.jhaFailsCount || 0) > 0 ? '#fffbeb' : '#ffffff'};text-align:center;">
          <div style="font-size:9px;font-weight:800;text-transform:uppercase;color:#64748b;">JHA Quality Fails</div>
          <div style="font-size:20px;font-weight:900;color:${(t.jhaFailsCount || 0) > 0 ? '#b45309' : '#15803d'};margin:2px 0;">${t.jhaFailsCount || 0}</div>
          <div style="font-size:9px;color:${(t.jhaFailsCount || 0) > 0 ? '#b45309' : '#15803d'};font-weight:700;">
            ${(t.jhaFailsCount || 0) === 0 ? (foreman.jhaQuality && foreman.jhaQuality.evaluatedWeeks > 0 ? '100% clean ✓' : 'None logged') : `${foreman.jhaQuality && foreman.jhaQuality.passRatePct !== null ? `${foreman.jhaQuality.passRatePct}% clean` : 'JHA Quality'}`}${!isPrint && (t.jhaFailsCount || 0) > 0 ? ' · <span style="color:#b45309;text-decoration:underline;">View →</span>' : ''}
          </div>
          ${coAvg && coAvg.jhaQualityPassPct !== null ? `<div style="font-size:8.5px;color:#0369a1;font-weight:700;margin-top:3px;">◆ Avg: ${coAvg.avgJhaFails} (${coAvg.jhaQualityPassPct}%)</div>` : ''}
        </div>
        <div class="${!isPrint ? 'frc-paper-clickable-kpi' : ''}"
             ${!isPrint ? `onclick="window.foremanReportCardEngine.openRecordsModal('audits', '${this.escapeJs(foreman.name)}')" title="Click to view site audits logged in ${this.escapeHtml(period.shortLabel)}"` : ''}
             style="border:1.5px solid #cbd5e1;border-radius:6px;padding:9px 7px;background:#ffffff;text-align:center;">
          <div style="font-size:9px;font-weight:800;text-transform:uppercase;color:#64748b;">Site Audits</div>
          <div style="font-size:20px;font-weight:900;color:#0369a1;margin:2px 0;">${t.siteAuditsCount}</div>
          <div style="font-size:9px;color:${t.siteAuditCorrectionsCount > 0 ? '#b45309' : '#15803d'};font-weight:700;">
            ${t.siteAuditsCount === 0 ? 'None logged' : (t.siteAuditCorrectionsCount > 0 ? `${t.siteAuditCorrectionsCount} w/ corr.` : 'All clean ✓')}${!isPrint && t.siteAuditsCount > 0 ? ' · <span style="color:#2563eb;text-decoration:underline;">View →</span>' : ''}
          </div>
          ${coAvg ? `<div style="font-size:8.5px;color:#0369a1;font-weight:700;margin-top:3px;">◆ Co. avg: ${coAvg.avgSiteAudits}</div>` : ''}
        </div>
        ${(() => {
          const eqCount = t.equipmentAuditsCount || 0;
          const eqComp = t.equipmentAuditsCompletedCount || 0;
          const eqDraft = t.equipmentAuditsDraftCount || 0;
          const eqSub = eqCount === 0
            ? 'None logged'
            : (eqComp > 0 && eqDraft > 0
                ? `${eqComp} done · ${eqDraft} draft`
                : (eqComp > 0 ? `${eqComp} completed ✓` : `${eqDraft} draft`));
          return `
            <div class="${!isPrint ? 'frc-paper-clickable-kpi' : ''}"
                 ${!isPrint ? `onclick="window.foremanReportCardEngine.openRecordsModal('equipment_audits', '${this.escapeJs(foreman.name)}')" title="Click to view crew Equipment Audits &amp; PDFs in ${this.escapeHtml(period.shortLabel)} (informational — does not impact grade)"` : ''}
                 style="border:1.5px solid ${eqCount > 0 ? '#c4b5fd' : '#cbd5e1'};border-radius:6px;padding:9px 7px;background:${eqCount > 0 ? '#faf5ff' : '#ffffff'};text-align:center;">
              <div style="font-size:9px;font-weight:800;text-transform:uppercase;color:#64748b;">Equipment Audits</div>
              <div style="font-size:20px;font-weight:900;color:${eqCount > 0 ? '#6d28d9' : '#64748b'};margin:2px 0;">${eqCount}</div>
              <div style="font-size:9px;color:${eqDraft > 0 && eqComp === 0 ? '#b45309' : (eqCount > 0 ? '#6d28d9' : '#64748b')};font-weight:700;">
                ${this.escapeHtml(eqSub)}${!isPrint && eqCount > 0 ? ' · <span style="color:#6d28d9;text-decoration:underline;">PDF →</span>' : ''}
              </div>
              ${coAvg && coAvg.avgEquipmentAudits > 0 ? `<div style="font-size:8.5px;color:#0369a1;font-weight:700;margin-top:3px;">◆ Co. avg: ${coAvg.avgEquipmentAudits}</div>` : ''}
            </div>
          `;
        })()}
        <div class="${!isPrint ? 'frc-paper-clickable-kpi is-incident' : ''}"
             ${!isPrint ? `onclick="window.foremanReportCardEngine.openRecordsModal('incidents', '${this.escapeJs(foreman.name)}')" title="Click to view incident reports logged in ${this.escapeHtml(period.shortLabel)}"` : ''}
             style="border:1.5px solid ${t.incidentsCount > 0 ? '#fca5a5' : '#cbd5e1'};border-radius:6px;padding:9px 7px;background:${t.incidentsCount > 0 ? '#fff5f5' : '#ffffff'};text-align:center;">
          <div style="font-size:9px;font-weight:800;text-transform:uppercase;color:#64748b;">Incident Reports</div>
          <div style="font-size:20px;font-weight:900;color:${t.incidentsCount > 0 ? '#b91c1c' : '#15803d'};margin:2px 0;">${t.incidentsCount}</div>
          <div style="font-size:9px;color:${t.incidentsCount > 0 ? '#b91c1c' : '#15803d'};font-weight:700;">
            ${t.incidentsCount === 0 ? 'Clean record ✓' : `In ${this.escapeHtml(period.shortLabel)}`}${!isPrint && t.incidentsCount > 0 ? ' · <span style="color:#b91c1c;text-decoration:underline;">View →</span>' : ''}
          </div>
          ${coAvg ? `<div style="font-size:8.5px;color:#0369a1;font-weight:700;margin-top:3px;">◆ Co. avg: ${coAvg.avgIncidents}</div>` : ''}
        </div>
      </div>

      <!-- Foreman YTD Overall Compliance Report Card -->
      <div style="font-size:12px;font-weight:900;text-transform:uppercase;letter-spacing:0.4px;border-bottom:2px solid #0f172a;padding-bottom:4px;margin-bottom:10px;color:#0f172a;display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:6px;">
        <span>1. Foreman Overall Compliance Report Card (${this.escapeHtml(period.shortLabel)} Weighted Totals)</span>
        <span style="font-size:10px;font-weight:600;color:#64748b;text-transform:none;"><strong style="color:#0369a1;">◆ = Co. Avg</strong> &nbsp;·&nbsp; On-Time % + Late % + Missing % = 100%</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:10px;">
        ${this.renderMetricCardHtml('Daily JHA Compliance', 'day', 'days', foreman.ytdJha, 'Weighted by scheduled days worked', coAvg ? coAvg.jha : null)}
        ${this.renderMetricCardHtml('Weekly Safety Meeting', 'week', 'weeks', foreman.ytdWeekly, 'Weighted by active crew weeks', coAvg ? coAvg.weekly : null)}
        ${this.renderMetricCardHtml('Monthly Inspection', 'month', 'months', foreman.ytdMonthly, '≥4 consec. wks · On-time thru 7th of next mo', coAvg ? coAvg.monthly : null)}
      </div>

      ${foreman.grade && foreman.grade.score !== null ? `
        <!-- Transparent Weighted Grade Breakdown Strip -->
        <div style="border:1px solid ${foreman.grade.border};background:#f8fafc;border-radius:6px;padding:7px 11px;margin-bottom:${(foreman.jhaFailures && foreman.jhaFailures.length > 0) ? '10px' : '16px'};display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:10px;color:#334155;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:4px;background:${foreman.grade.bg};border:1px solid ${foreman.grade.border};color:${foreman.grade.color};font-weight:900;font-size:11px;">
              Grade ${this.escapeHtml(foreman.grade.letter)} (${foreman.grade.score}/100)
            </span>
            ${foreman.grade.breakdown.filter(b => b.isApplied).map(b => `
              <span><strong>${this.escapeHtml(b.label)}:</strong> ${b.score}% <span style="color:#64748b;">(${b.effectiveWeight}% wt)</span></span>
            `).join('<span style="color:#cbd5e1;">·</span>')}
            <span style="color:#64748b;">(On-Time 100% · Late ${foreman.grade.weights.lateCreditPct}% · Missing 0%)</span>
            ${foreman.grade.isLowSample ? '<span style="color:#b45309;font-weight:800;">*Low sample (&lt;' + foreman.grade.weights.minDaysForFullConfidence + 'd)</span>' : ''}
          </div>
          ${!isPrint ? '<button type="button" class="frc-no-print" onclick="window.foremanReportCardEngine.openGradingWeightsModal()" style="background:none;border:none;color:#2563eb;font-size:10px;font-weight:700;cursor:pointer;text-decoration:underline;padding:0;">⚖️ Weights</button>' : ''}
        </div>
      ` : ''}

      ${foreman.jhaFailures && foreman.jhaFailures.length > 0 ? `
        <!-- JHA Quality Fail Summary Strip (Separate Quality Metric) -->
        <div class="${!isPrint ? 'frc-paper-clickable-kpi' : ''}"
             ${!isPrint ? `onclick="window.foremanReportCardEngine.openRecordsModal('jha_failures', '${this.escapeJs(foreman.name)}')" title="Click to view all JHA Quality Fail details"` : ''}
             style="border:1.5px solid #fcd34d;background:#fffbeb;border-radius:6px;padding:8px 12px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:11px;color:#78350f;">
            <strong style="color:#92400e;">🚩 JHA Quality Fail (${foreman.jhaQuality.passRatePct !== null ? `${foreman.jhaQuality.passRatePct}% Clean · ` : ''}${foreman.jhaFailures.length} Fail${foreman.jhaFailures.length === 1 ? '' : 's'}):</strong>
            ${(foreman.jhaFailCategories || []).map(c => `
              <span style="display:inline-flex;align-items:center;gap:3px;padding:1px 7px;border-radius:10px;background:#fef3c7;border:1px solid #f59e0b;color:#92400e;font-size:10px;font-weight:800;">
                ${this.escapeHtml(c.label)} (${c.count})
              </span>
            `).join('')}
          </div>
          ${!isPrint ? '<span style="font-size:10.5px;font-weight:800;color:#b45309;text-decoration:underline;white-space:nowrap;">View fail details →</span>' : ''}
        </div>
      ` : ''}

      <!-- Quick Callout to Page 2 Current State if Active or On-Hold Fallback -->
      ${foreman.currentState && pages.some(p => p.type === 'current_state') && !isPrint ? `
        <div style="border:1.5px solid ${foreman.currentState.mode === 'on_hold' ? '#d97706' : '#2563eb'};background:${foreman.currentState.mode === 'on_hold' ? '#fffbeb' : '#eff6ff'};border-radius:6px;padding:9px 14px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <div style="font-size:11.5px;color:${foreman.currentState.mode === 'on_hold' ? '#92400e' : '#1e3a8a'};">
            <strong>${foreman.currentState.mode === 'on_hold' ? '⏸ Current State Ready — Crew On Hold (Page 2):' : '⚡ Current State Ready (Page 2):'}</strong>
            ${foreman.currentState.memberCount} crew member${foreman.currentState.memberCount === 1 ? '' : 's'} ·
            ${foreman.currentState.equipmentSummary.total} assigned items
            ${foreman.currentState.equipmentSummary.overdue > 0 ? `(<strong style="color:#b91c1c;">${foreman.currentState.equipmentSummary.overdue} overdue</strong>)` : '(all current)'} ·
            ${foreman.currentState.expiringCerts.length} cert${foreman.currentState.expiringCerts.length === 1 ? '' : 's'} expiring ≤60d
          </div>
          <button type="button" class="frc-inline-btn" style="${foreman.currentState.mode === 'on_hold' ? 'background:#d97706;' : ''}" onclick="window.foremanReportCardEngine.goToPage(1, 1)">
            Open Current State →
          </button>
        </div>
      ` : ''}

      <!-- Job Report Cards Directory -->
      <div style="font-size:12px;font-weight:900;text-transform:uppercase;letter-spacing:0.4px;border-bottom:2px solid #0f172a;padding-bottom:4px;margin-bottom:10px;color:#0f172a;display:flex;justify-content:space-between;align-items:baseline;">
        <span>2. Individual Job Report Cards (${filteredJobs.length} Job${filteredJobs.length === 1 ? '' : 's'})</span>
        ${!isPrint ? '<span style="font-size:10px;font-weight:600;color:#2563eb;text-transform:none;">Click any job row to flip to its report card →</span>' : ''}
      </div>

      ${filteredJobs.length === 0 ? `
        <div style="border:1px solid #cbd5e1;border-radius:5px;padding:14px;text-align:center;color:#64748b;font-size:11.5px;background:#f8fafc;">
          No jobs match the selected status filters.
        </div>
      ` : `
        <table style="width:100%;border-collapse:collapse;font-size:11px;color:#0f172a;">
          <thead>
            <tr style="background:#f1f5f9;">
              <th style="border:1px solid #0f172a;padding:6px 7px;text-align:left;font-weight:800;">Job # & Name</th>
              <th style="border:1px solid #0f172a;padding:6px 7px;text-align:center;font-weight:800;">Status</th>
              <th style="border:1px solid #0f172a;padding:6px 7px;text-align:center;font-weight:800;">Days</th>
              <th style="border:1px solid #0f172a;padding:6px 7px;text-align:center;font-weight:800;">JHA</th>
              <th style="border:1px solid #0f172a;padding:6px 7px;text-align:center;font-weight:800;">Weekly</th>
              <th style="border:1px solid #0f172a;padding:6px 7px;text-align:center;font-weight:800;">Monthly</th>
              <th style="border:1px solid #0f172a;padding:6px 7px;text-align:center;font-weight:800;">Audits / Inc / Fails</th>
              ${canEdit ? '<th style="border:1px solid #0f172a;padding:6px 7px;text-align:center;font-weight:800;" class="frc-no-print">Manage</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${filteredJobs.map(j => {
              const spanStart = j.firstWorkDate || j.startDate;
              const spanEnd = j.status === 'Active'
                ? null
                : (j.isHandedOff
                    ? j.lastWorkDate
                    : (j.status === 'On Hold' ? (j.lastWorkDate || j.putOnHoldDate) : (j.actualEndDate || j.lastWorkDate)));
              const spanStr = spanStart
                ? `${this.formatDateUs(spanStart)} – ${j.status === 'Active' ? 'Present' : (spanEnd ? this.formatDateUs(spanEnd) : '—')}`
                : '';
              const rowClick = !isPrint ? `onclick="window.foremanReportCardEngine.jumpToJobPage('${this.escapeJs(j.jobNumber)}')"` : '';
              return `
                <tr class="${!isPrint ? 'frc-clickable-row' : ''}" ${rowClick}>
                  <td style="border:1px solid #cbd5e1;padding:6px 8px;">
                    <div style="font-weight:800;color:#1d4ed8;font-size:12px;">${this.escapeHtml(j.jobNumber)}</div>
                    <div style="font-size:10px;color:#334155;font-weight:600;">${this.escapeHtml(j.jobName || j.location || '—')}</div>
                    ${spanStr ? `<div style="font-size:9.5px;color:#64748b;">${this.escapeHtml(spanStr)}</div>` : ''}
                  </td>
                  <td style="border:1px solid #cbd5e1;padding:6px 6px;text-align:center;">
                    ${this.renderStatusBadgeHtml(j.status, j.currentOwnerForeman, j.transitionedToJob)}
                    ${j.status === 'On Hold' && j.estimatedReturn ? (() => {
                      const isDue = j.estimatedReturn.getTime() <= period.today.getTime();
                      return `<div style="font-size:9px;font-weight:${isDue ? '800' : '700'};color:${isDue ? '#b91c1c' : '#92400e'};margin-top:3px;white-space:nowrap;">${isDue ? '⚠️ Return Due ' : '↩ Ret. '}${this.formatDateUs(j.estimatedReturn)}</div>`;
                    })() : ''}
                  </td>
                  <td style="border:1px solid #cbd5e1;padding:6px 6px;text-align:center;font-weight:800;font-size:12px;">
                    ${j.weeksWorked === 0 && j.daysWorked === 0 && j.status === 'Completed' ? `
                      <span style="color:#94a3b8;" title="No Safety Compliance rows recorded (job completed before Safety Compliance tracking)">—</span>
                      <div style="font-size:9px;font-weight:600;color:#94a3b8;">No SC rows</div>
                    ` : (j.daysWorked === 0 && j.jha.pending === 0 && j.weeksWorked > 0 ? `
                      <span style="color:#64748b;" title="Weekly-only tracking (JHAs N/A)">—</span>
                      <div style="font-size:9.5px;font-weight:600;color:#64748b;">${j.weeksWorked} wk${j.weeksWorked === 1 ? '' : 's'}</div>
                    ` : `
                      ${j.daysWorked}
                      <div style="font-size:9.5px;font-weight:600;color:#64748b;">${j.weeksWorked} wk${j.weeksWorked === 1 ? '' : 's'}</div>
                    `)}
                  </td>
                  <td style="border:1px solid #cbd5e1;padding:6px 6px;text-align:center;">
                    ${this.renderCompactPctCell(j.jha)}
                  </td>
                  <td style="border:1px solid #cbd5e1;padding:6px 6px;text-align:center;">
                    ${this.renderCompactPctCell(j.weekly)}
                  </td>
                  <td style="border:1px solid #cbd5e1;padding:6px 6px;text-align:center;">
                    ${this.renderCompactPctCell(j.monthly)}
                  </td>
                  <td style="border:1px solid #cbd5e1;padding:6px 6px;text-align:center;font-size:10.5px;font-weight:700;white-space:nowrap;">
                    <span ${!isPrint && j.siteAudits.length > 0 ? `onclick="event.stopPropagation(); window.foremanReportCardEngine.openRecordsModal('audits', '${this.escapeJs(foreman.name)}', '${this.escapeJs(j.jobNumber)}')" style="color:#0369a1;cursor:pointer;text-decoration:underline dotted;" title="Click to view ${j.siteAudits.length} site audit(s) on ${this.escapeHtml(j.jobNumber)}"` : `title="Site Audits" style="color:#0369a1;"`}>📋 ${j.siteAudits.length}</span>
                    ${(j.equipmentAudits || []).length > 0 ? `&nbsp;/&nbsp;<span ${!isPrint ? `onclick="event.stopPropagation(); window.foremanReportCardEngine.openRecordsModal('equipment_audits', '${this.escapeJs(foreman.name)}', '${this.escapeJs(j.jobNumber)}')" style="color:#6d28d9;cursor:pointer;text-decoration:underline dotted;" title="Click to view ${j.equipmentAudits.length} Equipment Audit(s) / PDF on ${this.escapeHtml(j.jobNumber)}"` : `title="Equipment Audits" style="color:#6d28d9;"`}>🧰 ${j.equipmentAudits.length}</span>` : ''}
                    &nbsp;/&nbsp;
                    <span ${!isPrint && j.incidents.length > 0 ? `onclick="event.stopPropagation(); window.foremanReportCardEngine.openRecordsModal('incidents', '${this.escapeJs(foreman.name)}', '${this.escapeJs(j.jobNumber)}')" style="color:#b91c1c;cursor:pointer;text-decoration:underline dotted;" title="Click to view ${j.incidents.length} incident report(s) on ${this.escapeHtml(j.jobNumber)}"` : `title="Incident Reports" style="color:${j.incidents.length > 0 ? '#b91c1c' : '#64748b'};"`}>⚠️ ${j.incidents.length}</span>
                    &nbsp;/&nbsp;
                    <span ${!isPrint && (j.jhaFailures || []).length > 0 ? `onclick="event.stopPropagation(); window.foremanReportCardEngine.openRecordsModal('jha_failures', '${this.escapeJs(foreman.name)}', '${this.escapeJs(j.jobNumber)}')" style="color:#b45309;cursor:pointer;text-decoration:underline dotted;" title="Click to view ${j.jhaFailures.length} JHA Quality Fail(s) on ${this.escapeHtml(j.jobNumber)}"` : `title="JHA Quality Fails" style="color:${(j.jhaFailures || []).length > 0 ? '#b45309' : '#64748b'};"`}>🚩 ${(j.jhaFailures || []).length}</span>
                  </td>
                  ${canEdit ? `
                    <td style="border:1px solid #cbd5e1;padding:6px 6px;text-align:center;" class="frc-no-print" onclick="event.stopPropagation();">
                      ${j.isFyTransition ? `
                        <span style="font-size:9.5px;font-weight:700;color:#0e7490;" title="Migrated in-place to ${this.escapeHtml(j.transitionedToJob)} during Fiscal Year Transition">→ ${this.escapeHtml(j.transitionedToJob)}</span>
                      ` : (j.isHandedOff ? `
                        <span style="font-size:9.5px;font-weight:700;color:#4338ca;" title="Currently owned by ${this.escapeHtml(j.currentOwnerForeman)} (${this.escapeHtml(j.globalJobStatus)})">Owned by ${this.escapeHtml(j.currentOwnerForeman)}</span>
                      ` : `
                        <button type="button" class="frc-edit-status-btn" onclick="window.foremanReportCardEngine.openJobStatusModal('${this.escapeJs(j.jobNumber)}')" title="Change job status (Active / On Hold / Completed)">
                          ✏️ Status
                        </button>
                      `)}
                    </td>
                  ` : ''}
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `}

      <div style="margin-top:16px;padding-top:8px;border-top:1px solid #cbd5e1;font-size:9.5px;color:#64748b;display:flex;justify-content:space-between;">
        <span>Mountain Power Safety & Compliance · Foreman Report Card</span>
        <span>${this.escapeHtml(foreman.name)} · ${this.escapeHtml(period.shortLabel)} Cover Page</span>
      </div>
    `;
  }

  // =========================================================================
  // PAGE 2: Current State Page HTML (Active Foremen Only — Deduplicated)
  // =========================================================================

  renderCurrentStatePageHtml(foreman, period, { isPrint = false } = {}) {
    const cs = foreman.currentState;
    if (!cs) {
      return `<div style="padding:24px;text-align:center;color:#64748b;">No active or on-hold jobs for ${this.escapeHtml(foreman.name)}.</div>`;
    }

    const isOnHoldFallback = cs.mode === 'on_hold';
    const stateJobs = cs.stateJobs || cs.activeJobs || [];
    const secondaryOnHold = cs.onHoldJobs || [];
    const eqSum = cs.equipmentSummary;
    const renderUrgencyPill = (it) => {
      if (it.urgency === 'overdue') {
        const d = Math.abs(it.diffDays);
        return `<span style="background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;padding:1px 6px;border-radius:10px;font-size:9.5px;font-weight:800;white-space:nowrap;">OVERDUE (${d}d)</span>`;
      }
      if (it.urgency === 'due_soon') {
        return `<span style="background:#fef3c7;color:#92400e;border:1px solid #fcd34d;padding:1px 6px;border-radius:10px;font-size:9.5px;font-weight:800;white-space:nowrap;">Due ${it.diffDays}d</span>`;
      }
      if (it.urgency === 'upcoming') {
        return `<span style="background:#e0f2fe;color:#075985;border:1px solid #7dd3fc;padding:1px 6px;border-radius:10px;font-size:9.5px;font-weight:700;white-space:nowrap;">Due ${it.diffDays}d</span>`;
      }
      if (it.urgency === 'current') {
        return `<span style="background:#dcfce7;color:#166534;border:1px solid #86efac;padding:1px 6px;border-radius:10px;font-size:9.5px;font-weight:700;white-space:nowrap;">Current ✓</span>`;
      }
      return `<span style="background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;padding:1px 6px;border-radius:10px;font-size:9.5px;font-weight:600;white-space:nowrap;">No Date</span>`;
    };

    const jobPillBg = isOnHoldFallback ? '#fef3c7' : '#dcfce7';
    const jobPillColor = isOnHoldFallback ? '#92400e' : '#166534';
    const jobPillBorder = isOnHoldFallback ? '#fcd34d' : '#86efac';

    return `
      <!-- Header -->
      <div style="border:2px solid #0f172a;padding:12px 16px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;gap:12px;background:${isOnHoldFallback ? '#fffbeb' : '#f8fafc'};border-radius:4px;">
        <div>
          <div style="font-size:10px;font-weight:800;letter-spacing:1px;color:${isOnHoldFallback ? '#b45309' : '#15803d'};text-transform:uppercase;">
            ${isOnHoldFallback ? '⏸ CURRENT STATE · CREW ON HOLD — EQUIPMENT & CERTIFICATIONS' : '⚡ CURRENT STATE · ACTIVE CREW, EQUIPMENT & CERTIFICATIONS'}
          </div>
          <div style="font-size:18px;font-weight:900;color:#0f172a;margin-top:2px;">
            FOREMAN: ${this.escapeHtml(foreman.name)}
          </div>
          <div style="font-size:11px;font-weight:700;color:#334155;margin-top:3px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            <span>${isOnHoldFallback ? 'On Hold Job' : 'Active Job'}${stateJobs.length > 1 ? 's' : ''}:</span>
            ${stateJobs.map((aj, i) => `
              <span style="background:${jobPillBg};color:${jobPillColor};border:1px solid ${jobPillBorder};padding:1px 7px;border-radius:10px;font-size:10.5px;font-weight:800;">
                ${isOnHoldFallback ? '⏸ ' : ''}${this.escapeHtml(aj.jobNumber)}${aj.jobName ? ` · ${this.escapeHtml(aj.jobName)}` : ''}${isOnHoldFallback && aj.estimatedReturn ? ` · Est. Return ${this.formatDateUs(aj.estimatedReturn)}` : ''}${stateJobs.length > 1 && i === 0 ? ' (Primary)' : ''}
              </span>
            `).join('')}
          </div>
          ${secondaryOnHold.length > 0 ? `
            <div style="font-size:10px;font-weight:600;color:#64748b;margin-top:4px;">
              ⏸ Also On Hold: <strong>${secondaryOnHold.map(h => `${this.escapeHtml(h.jobNumber)}${h.estimatedReturn ? ` (Ret. ${this.formatDateUs(h.estimatedReturn)})` : ''}`).join(', ')}</strong> <span style="font-weight:500;">(roster &amp; equipment below reflect Active job${stateJobs.length > 1 ? 's' : ''} only)</span>
            </div>
          ` : ''}
        </div>
        <div style="text-align:right;font-size:11px;color:#334155;">
          <div style="font-weight:800;color:#0f172a;">As of ${this.escapeHtml(this.formatDateUs(period.today))}</div>
          <div style="font-size:10px;color:#64748b;margin-top:2px;">
            ${cs.memberCount} Crew · ${eqSum.total} Items · ${cs.expiringCerts.length} Certs ≤60d
          </div>
        </div>
      </div>

      ${isOnHoldFallback ? (() => {
        const dueJobs = stateJobs.filter(j => j.estimatedReturn && j.estimatedReturn.getTime() <= period.today.getTime());
        const upcomingRetJobs = stateJobs.filter(j => j.estimatedReturn && j.estimatedReturn.getTime() > period.today.getTime());
        if (dueJobs.length > 0) {
          return `
            <div style="font-size:10.5px;background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;border-radius:4px;padding:6px 10px;margin-bottom:12px;">
              <strong>⚠️ Return Date Reached:</strong> ${dueJobs.map(j => `<strong>${this.escapeHtml(j.jobNumber)}</strong> (Est. Return ${this.formatDateUs(j.estimatedReturn)})`).join(', ')} ${dueJobs.length === 1 ? 'is' : 'are'} due to return from hold. Update job status back to <strong>Active</strong> when the crew resumes work.
            </div>
          `;
        }
        const retSuffix = upcomingRetJobs.length > 0
          ? ` (Est. Return ${upcomingRetJobs.map(j => this.formatDateUs(j.estimatedReturn)).join(', ')})`
          : '';
        return `
          <div style="font-size:10.5px;background:#fef3c7;border:1px solid #fcd34d;color:#92400e;border-radius:4px;padding:6px 10px;margin-bottom:12px;">
            <strong>⏸ Crew Currently On Hold:</strong> ${this.escapeHtml(foreman.name)} has no other active job assigned right now. Current crew equipment change-out status and 60-day expiring certifications for <strong>${stateJobs.map(j => this.escapeHtml(j.jobNumber)).join(', ')}</strong>${this.escapeHtml(retSuffix)} are shown below.
          </div>
        `;
      })() : (stateJobs.length > 1 ? `
        <div style="font-size:10.5px;background:#eff6ff;border:1px solid #93c5fd;color:#1e3a8a;border-radius:4px;padding:6px 10px;margin-bottom:12px;">
          <strong>Deduplicated Multi-Job View:</strong> ${this.escapeHtml(foreman.name)} currently leads <strong>${stateJobs.length} active jobs</strong> (${stateJobs.map(a => this.escapeHtml(a.jobNumber)).join(', ')}). Crew members and assigned gear are listed once below with job badges so nothing is duplicated.
        </div>
      ` : '')}

      <!-- Quick Status Strip -->
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:14px;">
        <div style="border:1px solid #cbd5e1;border-radius:5px;padding:7px 10px;text-align:center;background:#fff;">
          <div style="font-size:9.5px;font-weight:800;text-transform:uppercase;color:#64748b;">Assigned Equipment</div>
          <div style="font-size:17px;font-weight:900;color:#0f172a;">${eqSum.total}</div>
        </div>
        <div style="border:1px solid ${eqSum.overdue > 0 ? '#fca5a5' : '#86efac'};border-radius:5px;padding:7px 10px;text-align:center;background:${eqSum.overdue > 0 ? '#fef2f2' : '#f0fdf4'};">
          <div style="font-size:9.5px;font-weight:800;text-transform:uppercase;color:${eqSum.overdue > 0 ? '#991b1b' : '#166534'};">Overdue Swaps</div>
          <div style="font-size:17px;font-weight:900;color:${eqSum.overdue > 0 ? '#b91c1c' : '#15803d'};">${eqSum.overdue}</div>
        </div>
        <div style="border:1px solid ${eqSum.dueSoon > 0 ? '#fcd34d' : '#cbd5e1'};border-radius:5px;padding:7px 10px;text-align:center;background:${eqSum.dueSoon > 0 ? '#fffbeb' : '#fff'};">
          <div style="font-size:9.5px;font-weight:800;text-transform:uppercase;color:#92400e;">Due ≤ 30 Days</div>
          <div style="font-size:17px;font-weight:900;color:${eqSum.dueSoon > 0 ? '#b45309' : '#0f172a'};">${eqSum.dueSoon}</div>
        </div>
        <div style="border:1px solid ${cs.expiringCerts.length > 0 ? '#fca5a5' : '#86efac'};border-radius:5px;padding:7px 10px;text-align:center;background:${cs.expiringCerts.length > 0 ? '#fef2f2' : '#f0fdf4'};">
          <div style="font-size:9.5px;font-weight:800;text-transform:uppercase;color:${cs.expiringCerts.length > 0 ? '#991b1b' : '#166534'};">Certs Expiring ≤ 60d</div>
          <div style="font-size:17px;font-weight:900;color:${cs.expiringCerts.length > 0 ? '#b91c1c' : '#15803d'};">${cs.expiringCerts.length}</div>
        </div>
      </div>

      <!-- Section 1: Expiring Certifications (<= 60 Days) -->
      <div style="font-size:11.5px;font-weight:900;text-transform:uppercase;letter-spacing:0.4px;border-bottom:2px solid #0f172a;padding-bottom:3px;margin-bottom:8px;color:#0f172a;">
        1. Expiring &amp; Expired Certifications — Next 60 Days (${cs.expiringCerts.length})
      </div>
      ${cs.expiringCerts.length === 0 ? `
        <div style="font-size:11px;padding:7px 10px;border:1px solid #86efac;border-radius:4px;background:#f0fdf4;color:#166534;font-weight:700;margin-bottom:14px;">
          ✓ All crew certifications are current (> 60 days remaining).
        </div>
      ` : `
        <table style="width:100%;border-collapse:collapse;font-size:10.5px;margin-bottom:14px;color:#0f172a;">
          <thead>
            <tr style="background:#f1f5f9;">
              <th style="border:1px solid #0f172a;padding:5px 7px;text-align:left;font-weight:800;">Crew Member</th>
              <th style="border:1px solid #0f172a;padding:5px 7px;text-align:left;font-weight:800;">Certification</th>
              <th style="border:1px solid #0f172a;padding:5px 7px;text-align:center;font-weight:800;">Expiration</th>
              <th style="border:1px solid #0f172a;padding:5px 7px;text-align:right;font-weight:800;">Status</th>
            </tr>
          </thead>
          <tbody>
            ${cs.expiringCerts.map(c => `
              <tr style="background:${c.isExpired ? '#fef2f2' : (c.isUrgent ? '#fffbeb' : '#ffffff')};">
                <td style="border:1px solid #cbd5e1;padding:4px 7px;font-weight:800;">${this.escapeHtml(c.employee)}</td>
                <td style="border:1px solid #cbd5e1;padding:4px 7px;font-weight:600;">${this.escapeHtml(c.cert)}</td>
                <td style="border:1px solid #cbd5e1;padding:4px 7px;text-align:center;font-weight:700;">${this.escapeHtml(c.expirationStr)}</td>
                <td style="border:1px solid #cbd5e1;padding:4px 7px;text-align:right;font-weight:800;color:${c.isExpired || c.isUrgent ? '#b91c1c' : '#92400e'};">
                  ${c.isExpired ? `EXPIRED (${Math.abs(c.diffDays)}d ago)` : `${c.diffDays} days left`}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `}

      <!-- Section 2: Full Assigned Equipment by Crew Member (All 9 Categories) -->
      <div style="font-size:11.5px;font-weight:900;text-transform:uppercase;letter-spacing:0.4px;border-bottom:2px solid #0f172a;padding-bottom:3px;margin-bottom:10px;color:#0f172a;">
        2. Assigned PPE &amp; Equipment Inventory — Foreman &amp; Current Crew (${cs.memberCount} Members · ${eqSum.total} Items)
      </div>

      ${cs.members.map(m => `
        <div class="frc-member-block" style="border:1px solid #94a3b8;border-radius:5px;margin-bottom:10px;overflow:hidden;break-inside:avoid;">
          <div style="background:${m.isForeman ? '#0f172a' : '#f1f5f9'};color:${m.isForeman ? '#ffffff' : '#0f172a'};padding:6px 10px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
              <span style="font-weight:900;font-size:11.5px;">${m.isForeman ? '👷 ' : ''}${this.escapeHtml(m.name)}</span>
              ${m.classification ? `<span style="font-size:9.5px;font-weight:800;padding:1px 6px;border-radius:4px;background:${m.isForeman ? 'rgba(255,255,255,0.18)' : '#e2e8f0'};color:${m.isForeman ? '#f8fafc' : '#334155'};">${this.escapeHtml(m.classification)}</span>` : ''}
              ${m.activeJobs.map(jn => `<span style="font-size:9.5px;font-weight:700;padding:1px 6px;border-radius:4px;background:${m.isForeman ? (isOnHoldFallback ? 'rgba(245,158,11,0.3)' : 'rgba(34,197,94,0.28)') : jobPillBg};color:${m.isForeman ? (isOnHoldFallback ? '#fde68a' : '#bbf7d0') : jobPillColor};">${this.escapeHtml(jn)}</span>`).join('')}
              ${m.conditionTag ? `<span style="font-size:9.5px;font-weight:800;padding:1px 6px;border-radius:4px;background:${m.isForeman ? 'rgba(56,189,248,0.25)' : '#e0f2fe'};color:${m.isForeman ? '#bae6fd' : '#075985'};border:1px solid ${m.isForeman ? 'rgba(125,211,252,0.4)' : '#7dd3fc'};">${this.escapeHtml(m.conditionTag)}</span>` : ''}
            </div>
            <div style="font-size:10px;font-weight:700;color:${m.isForeman ? '#cbd5e1' : '#475569'};">
              ${m.equipment.length} item${m.equipment.length === 1 ? '' : 's'}
              ${m.overdueCount > 0 ? ` · <span style="color:${m.isForeman ? '#fca5a5' : '#b91c1c'};font-weight:800;">${m.overdueCount} overdue</span>` : ''}
              ${m.dueSoonCount > 0 ? ` · <span style="color:${m.isForeman ? '#fde68a' : '#b45309'};font-weight:800;">${m.dueSoonCount} due ≤30d</span>` : ''}
            </div>
          </div>

          ${m.equipment.length === 0 ? `
            <div style="padding:6px 10px;font-size:10.5px;color:#64748b;font-style:italic;background:#ffffff;">
              No tracked rubber PPE or test equipment currently assigned.
            </div>
          ` : `
            <table style="width:100%;border-collapse:collapse;font-size:10.5px;color:#0f172a;background:#ffffff;">
              <thead>
                <tr style="background:#f8fafc;">
                  <th style="border-bottom:1px solid #cbd5e1;padding:4px 8px;text-align:left;font-weight:700;color:#475569;width:22%;">Category</th>
                  <th style="border-bottom:1px solid #cbd5e1;padding:4px 8px;text-align:left;font-weight:700;color:#475569;width:16%;">Item #</th>
                  <th style="border-bottom:1px solid #cbd5e1;padding:4px 8px;text-align:left;font-weight:700;color:#475569;width:22%;">Spec / Size</th>
                  <th style="border-bottom:1px solid #cbd5e1;padding:4px 8px;text-align:center;font-weight:700;color:#475569;width:15%;">Change-Out</th>
                  <th style="border-bottom:1px solid #cbd5e1;padding:4px 8px;text-align:right;font-weight:700;color:#475569;width:25%;">Status / Swap Pick</th>
                </tr>
              </thead>
              <tbody>
                ${m.equipment.map(it => `
                  <tr style="background:${it.urgency === 'overdue' ? '#fef2f2' : (it.urgency === 'due_soon' ? '#fffbeb' : '#ffffff')};">
                    <td style="border-top:1px solid #e2e8f0;padding:4px 8px;font-weight:700;">${it.icon} ${this.escapeHtml(it.shortLabel)}</td>
                    <td style="border-top:1px solid #e2e8f0;padding:4px 8px;font-family:monospace;font-weight:800;">${this.escapeHtml(it.itemNum)}</td>
                    <td style="border-top:1px solid #e2e8f0;padding:4px 8px;color:#334155;">${this.escapeHtml(it.specText)}</td>
                    <td style="border-top:1px solid #e2e8f0;padding:4px 8px;text-align:center;font-weight:700;color:${it.urgency === 'overdue' ? '#b91c1c' : '#0f172a'};">${this.escapeHtml(it.changeOutStr)}</td>
                    <td style="border-top:1px solid #e2e8f0;padding:4px 8px;text-align:right;">
                      ${renderUrgencyPill(it)}
                      ${it.pickItem ? `<span style="margin-left:4px;font-size:9.5px;font-weight:700;color:#1d4ed8;">Picked: #${this.escapeHtml(it.pickItem)}</span>` : ''}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          `}
        </div>
      `).join('')}

      <div style="margin-top:14px;padding-top:8px;border-top:1px solid #cbd5e1;font-size:9.5px;color:#64748b;display:flex;justify-content:space-between;">
        <span>Mountain Power Safety &amp; Compliance · Current State (All 9 Equipment Categories + 60-Day Certs)</span>
        <span>${this.escapeHtml(foreman.name)} · As of ${this.escapeHtml(this.formatDateUs(period.today))}</span>
      </div>
    `;
  }

  // =========================================================================
  // PAGES 3..N: Individual Job Report Card HTML
  // =========================================================================

  renderJobReportCardHtml(foreman, job, period, { isPrint = false, companyAverages = null } = {}) {
    const canEdit = !isPrint && this.canEditJobStatus();
    const coAvg = companyAverages || (this.cachedModel ? this.cachedModel.companyAverages : null);
    const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    const dateBadges = [];
    if (job.startDate) dateBadges.push(`Start: ${this.formatDateUs(job.startDate)}`);
    if (job.status === 'On Hold' && job.putOnHoldDate) dateBadges.push(`On Hold: ${this.formatDateUs(job.putOnHoldDate)}`);
    if (job.status === 'On Hold' && job.estimatedReturn) dateBadges.push(`Est. Return: ${this.formatDateUs(job.estimatedReturn)}`);
    if (job.status === 'Completed' && job.actualEndDate) dateBadges.push(`Completed: ${this.formatDateUs(job.actualEndDate)}`);
    if (job.workSchedule) dateBadges.push(`Schedule: ${job.workSchedule}`);

    const renderMonthBadge = (md) => {
      let bg = '#f1f5f9', border = '#cbd5e1', color = '#475569', icon = '—', detail = '';
      if (md.outcome === 'onTime') {
        bg = '#dcfce7'; border = '#86efac'; color = '#166534'; icon = '✅';
        detail = md.receivedDate ? `Rcvd ${this.formatDateUs(md.receivedDate)}` : 'On-Time';
      } else if (md.outcome === 'late') {
        bg = '#fef3c7'; border = '#fcd34d'; color = '#92400e'; icon = '✅L';
        detail = md.receivedDate ? `Late: ${this.formatDateUs(md.receivedDate)} (+${md.daysPastGrace}d)` : 'Late';
      } else if (md.outcome === 'missing') {
        bg = '#fee2e2'; border = '#fca5a5'; color = '#991b1b'; icon = '❌';
        detail = 'Missing';
      } else if (md.outcome === 'pending') {
        bg = '#e0f2fe'; border = '#7dd3fc'; color = '#075985'; icon = '⏳';
        detail = `Due ${this.formatDateUs(md.graceDeadline)}`;
      } else if (md.outcome === 'exempt_short') {
        if (md.submittedAnyway) {
          bg = '#f0fdf4'; border = '#bbf7d0'; color = '#166534'; icon = '✅';
          detail = md.receivedDate
            ? `Rcvd ${this.formatDateUs(md.receivedDate)} (Exempt <4w)`
            : `Submitted (Exempt <4w)`;
        } else {
          bg = '#f8fafc'; border = '#cbd5e1'; color = '#64748b'; icon = '—';
          detail = `Exempt (${md.maxStreak} wk${md.maxStreak === 1 ? '' : 's'} < 4)`;
        }
      } else if (md.outcome === 'skipped') {
        bg = '#f8fafc'; border = '#e2e8f0'; color = '#94a3b8'; icon = 'N/A';
        detail = 'Skipped';
      }
      return `
        <div style="border:1px solid ${border};background:${bg};color:${color};border-radius:5px;padding:5px 8px;min-width:105px;">
          <div style="font-size:11px;font-weight:800;display:flex;justify-content:space-between;gap:6px;">
            <span>${this.escapeHtml(md.monthLabel)}</span>
            <span>${icon}</span>
          </div>
          <div style="font-size:9.5px;font-weight:600;margin-top:2px;">${this.escapeHtml(detail)}</div>
        </div>
      `;
    };

    const renderDayIconCell = (st, weekStartStr = '', colKey = '') => {
      if (st === 'out') return '<span style="color:#cbd5e1;font-size:9px;">·</span>';
      if (st === 'onTime') return '<span style="color:#15803d;font-weight:800;">✅</span>';
      if (st === 'late') return '<span style="color:#b45309;font-weight:900;">✅L</span>';
      if (st === 'missing') {
        if (canEdit && weekStartStr && colKey) {
          return `<button type="button" class="frc-dnw-cell-btn" onclick="window.foremanReportCardEngine.toggleComplianceCellDnw('${this.escapeJs(job.jobNumber)}', '${this.escapeJs(weekStartStr)}', '${this.escapeJs(colKey)}')" title="Click to mark Did Not Work (DNW) if crew was off this day"><span style="color:#b91c1c;font-weight:900;">❌</span></button>`;
        }
        return '<span style="color:#b91c1c;font-weight:900;">❌</span>';
      }
      if (st === 'pending') return '<span style="color:#0369a1;">⏳</span>';
      if (st === 'holiday') return '<span title="Holiday">🏖️</span>';
      if (st === 'dnw') {
        if (canEdit && weekStartStr && colKey) {
          return `<button type="button" class="frc-dnw-cell-btn" onclick="window.foremanReportCardEngine.toggleComplianceCellDnw('${this.escapeJs(job.jobNumber)}', '${this.escapeJs(weekStartStr)}', '${this.escapeJs(colKey)}')" title="Marked Did Not Work (excluded from Missing). Click to restore back to ❌ Missing."><span style="color:#64748b;font-size:9px;font-weight:800;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:3px;padding:0 3px;">DNW</span></button>`;
        }
        return '<span style="color:#64748b;font-size:9px;font-weight:700;">DNW</span>';
      }
      return '<span style="color:#94a3b8;">—</span>';
    };

    return `
      <!-- Job Report Card Header -->
      <div style="border:2px solid #0f172a;padding:12px 16px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;background:#f8fafc;border-radius:4px;">
        <div>
          <div style="font-size:10px;font-weight:800;letter-spacing:1px;color:#475569;text-transform:uppercase;">
            JOB COMPLIANCE REPORT CARD · ${this.escapeHtml(period.shortLabel)}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:3px;">
            <span style="font-size:20px;font-weight:900;color:#1d4ed8;">JOB ${this.escapeHtml(job.jobNumber)}</span>
            ${this.renderStatusBadgeHtml(job.status, job.currentOwnerForeman, job.transitionedToJob)}
            ${canEdit && !job.isHandedOff && !job.isFyTransition ? `
              <button type="button" class="frc-edit-status-btn frc-no-print" onclick="window.foremanReportCardEngine.openJobStatusModal('${this.escapeJs(job.jobNumber)}')" title="Update Active / On Hold / Completed status">
                ✏️ Change Status
              </button>
            ` : ''}
          </div>
          <div style="font-size:11.5px;font-weight:700;color:#0f172a;margin-top:3px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span>${job.jobName ? `${this.escapeHtml(job.jobName)} · ` : ''}📍 ${this.escapeHtml(job.location || foreman.location)} · Foreman: ${this.escapeHtml(foreman.name)}</span>
            ${this.renderForemanRoleBadgeHtml(foreman, { compact: true })}
          </div>
          ${job.isFyTransition ? `
            <div style="font-size:10px;color:#155e75;background:#ecfeff;border:1px solid #a5f3fc;border-radius:4px;padding:3px 7px;margin-top:5px;font-weight:700;display:inline-block;">
              🔄 Fiscal Year Transition · Continued as Job <strong>${this.escapeHtml(job.transitionedToJob)}</strong> (Job Name inherited from ${this.escapeHtml(job.transitionedToJob)})
            </div>
          ` : ''}
          ${job.isHandedOff ? `
            <div style="font-size:10px;color:#3730a3;background:#eef2ff;border:1px solid #c7d2fe;border-radius:4px;padding:3px 7px;margin-top:5px;font-weight:700;display:inline-block;">
              ↪ Reassigned to ${this.escapeHtml(job.currentOwnerForeman)} (${this.escapeHtml(job.globalJobStatus)}) · Scored only on ${this.escapeHtml(foreman.name)}'s weeks${job.firstWorkDate && job.lastWorkDate ? ` (${this.formatDateUs(job.firstWorkDate)} – ${this.formatDateUs(job.lastWorkDate)})` : ''}
            </div>
          ` : ''}
          ${job.status === 'On Hold' && job.estimatedReturn && job.estimatedReturn.getTime() <= period.today.getTime() ? `
            <div style="font-size:10px;color:#991b1b;background:#fef2f2;border:1px solid #fca5a5;border-radius:4px;padding:3px 7px;margin-top:5px;font-weight:800;display:inline-block;">
              ⚠️ Return Date Reached (${this.formatDateUs(job.estimatedReturn)}) — Ready to switch back to Active
            </div>
          ` : ''}
          ${dateBadges.length > 0 ? `
            <div style="font-size:10px;color:#475569;margin-top:4px;font-weight:600;">
              ${dateBadges.map(b => this.escapeHtml(b)).join(' &nbsp;|&nbsp; ')}
            </div>
          ` : ''}
        </div>

        ${(() => {
          const isWeeklyOnlyJob = job.daysWorked === 0 && job.weeksWorked > 0;
          const jg = job.grade;
          return `
            <div style="text-align:right;display:flex;align-items:center;gap:8px;flex-shrink:0;">
              ${jg && jg.score !== null ? `
                <div style="border:1.5px solid ${jg.border};background:${jg.bg};border-radius:6px;padding:4px 10px;text-align:center;min-width:62px;" title="${this.escapeHtml(jg.tooltip)}">
                  <div style="font-size:8px;font-weight:800;text-transform:uppercase;color:#475569;">Job Grade</div>
                  <div style="font-size:19px;font-weight:900;line-height:1.05;color:${jg.color};">${this.escapeHtml(jg.letter)}</div>
                  <div style="font-size:9px;font-weight:800;color:#334155;">${jg.score}/100</div>
                </div>
              ` : ''}
              <div>
                <div style="background:#0f172a;color:#ffffff;padding:5px 10px;border-radius:5px;display:inline-block;">
                  <div style="font-size:18px;font-weight:900;line-height:1.1;">${isWeeklyOnlyJob ? job.weeksWorked : job.daysWorked}</div>
                  <div style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;color:#cbd5e1;">${isWeeklyOnlyJob ? 'Weeks Tracked' : 'Days Worked'}</div>
                </div>
                <div style="font-size:10px;font-weight:700;color:#475569;margin-top:4px;">
                  ${isWeeklyOnlyJob ? 'Weekly-only schedule' : `${job.weeksWorked} Active Week${job.weeksWorked === 1 ? '' : 's'}`}
                </div>
              </div>
            </div>
          `;
        })()}
      </div>

      ${job.foremanHistory && job.foremanHistory.length > 1 ? `
        <!-- Job Foreman Handoff History (Chronological Leadership Chain) -->
        <div style="border:1px solid #cbd5e1;background:#f8fafc;border-radius:5px;padding:7px 11px;margin-bottom:13px;">
          <div style="font-size:9.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.4px;color:#475569;margin-bottom:5px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>👥 Job Leadership History (${job.foremanHistory.length} Foremen)</span>
            ${!isPrint ? '<span style="font-weight:600;color:#2563eb;text-transform:none;">Click any foreman to open their report card →</span>' : ''}
          </div>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            ${job.foremanHistory.map((h, idx) => {
              const isSelf = h.foreman === foreman.name;
              const dot = h.roleStatus === 'active_foreman' ? '🟢'
                : (h.roleStatus === 'on_hold_foreman' ? '⏸️'
                    : (h.roleStatus === 'previous_employee' ? '⚪' : '🔵'));
              const roleShort = h.roleStatus === 'previous_employee'
                ? 'Prev'
                : (h.roleStatus === 'not_currently_foreman' ? 'Not Fm' : (h.isCurrentOwner ? 'Current' : ''));
              const shortSpan = (h.firstDateStr && h.lastDateStr)
                ? `${h.firstDateStr.slice(0, 5)}–${h.lastDateStr === 'Present' ? 'Present' : h.lastDateStr.slice(0, 5)}`
                : '';
              const jobTag = h.jobNumbers.length > 0 && (h.jobNumbers.length > 1 || h.jobNumbers[0] !== job.jobNumber)
                ? `${h.jobNumbers.join('/')} · `
                : '';
              const metaStr = [jobTag + shortSpan, roleShort].filter(Boolean).join(' · ');
              const arrow = idx > 0 ? '<span style="color:#94a3b8;font-weight:800;font-size:11px;">→</span>' : '';
              if (isPrint) {
                return `${arrow}<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:4px;font-size:9.5px;font-weight:700;border:1px solid ${isSelf ? '#1d4ed8' : '#cbd5e1'};background:${isSelf ? '#dbeafe' : '#ffffff'};color:${isSelf ? '#1e3a8a' : '#1e293b'};">${dot} ${this.escapeHtml(h.foreman)} <span style="font-weight:600;color:#64748b;">(${this.escapeHtml(metaStr)})</span></span>`;
              }
              return `${arrow}<button type="button" class="frc-handoff-pill ${isSelf ? 'is-selected' : ''}" onclick="window.foremanReportCardEngine.jumpToForemanJob('${this.escapeJs(h.foreman)}', '${this.escapeJs(h.primaryJobNumber)}', ${h.fallbackCalendarYear || period.year})" title="Open ${this.escapeHtml(h.foreman)}'s report card (${this.escapeHtml(h.jobNumbers.join(', '))}${!h.inCurrentPeriod ? ` — switches to CY ${h.fallbackCalendarYear}` : ''})">
                <span>${dot}</span>
                <span>${this.escapeHtml(h.foreman)}</span>
                <span style="font-size:9px;font-weight:600;color:#64748b;">(${this.escapeHtml(metaStr)})</span>
              </button>`;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <!-- 3-Column Job Compliance Percentages -->
      <div style="font-size:11.5px;font-weight:900;text-transform:uppercase;letter-spacing:0.4px;border-bottom:2px solid #0f172a;padding-bottom:3px;margin-bottom:10px;color:#0f172a;display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:6px;">
        <span>1. Compliance Breakdown — Job ${this.escapeHtml(job.jobNumber)}</span>
        <span style="font-size:10px;font-weight:600;color:#64748b;text-transform:none;"><strong style="color:#0369a1;">◆ = Co. Avg</strong> &nbsp;·&nbsp; On-Time % + Late % + Missing % = 100%</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px;">
        ${this.renderMetricCardHtml('Daily JHA', 'day', 'days', job.jha, `${job.daysWorked} scheduled workday${job.daysWorked === 1 ? '' : 's'}`, coAvg ? coAvg.jha : null)}
        ${this.renderMetricCardHtml('Weekly Safety', 'week', 'weeks', job.weekly, `${job.weekly.expected} finalized week${job.weekly.expected === 1 ? '' : 's'}`, coAvg ? coAvg.weekly : null)}
        ${this.renderMetricCardHtml('Monthly Inspection', 'month', 'months', job.monthly, '≥4 consec. wks · Due by 7th of next mo', coAvg ? coAvg.monthly : null)}
      </div>

      <!-- Job Site Audits, Equipment Audits, Incident Reports & JHA Quality Fails Strip -->
      <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-bottom:14px;">
        <div class="${!isPrint ? 'frc-paper-clickable-kpi' : ''}"
             ${!isPrint ? `onclick="window.foremanReportCardEngine.openRecordsModal('audits', '${this.escapeJs(foreman.name)}', '${this.escapeJs(job.jobNumber)}')" title="Click to view site audits for Job ${this.escapeHtml(job.jobNumber)}"` : ''}
             style="border:1px solid #cbd5e1;border-radius:5px;padding:8px 11px;background:#f8fafc;">
          <div style="font-size:10.5px;font-weight:800;color:#0369a1;text-transform:uppercase;display:flex;justify-content:space-between;align-items:center;">
            <span>📋 Site Audits (${this.escapeHtml(period.shortLabel)})</span>
            <span>${job.siteAudits.length}${!isPrint && job.siteAudits.length > 0 ? ' · <span style="font-size:9.5px;color:#2563eb;text-transform:none;text-decoration:underline;">View →</span>' : ''}</span>
          </div>
          ${job.siteAudits.length === 0 ? `
            <div style="font-size:10.5px;color:#64748b;margin-top:4px;">No site audits logged on this job in ${this.escapeHtml(period.shortLabel)}.</div>
          ` : `
            <div style="margin-top:5px;display:flex;flex-direction:column;gap:3px;">
              ${job.siteAudits.slice(0, 4).map(a => `
                <div style="font-size:10px;color:#334155;">
                  <strong>${this.escapeHtml(a.dateStr)}</strong>${a.inspector ? ` (${this.escapeHtml(a.inspector)})` : ''} —
                  <span style="font-weight:700;color:${a.hasCorrections ? '#b45309' : '#15803d'};">${a.hasCorrections ? 'Corrections Needed' : 'Clean ✓'}</span>
                </div>
              `).join('')}
              ${job.siteAudits.length > 4 ? `<div style="font-size:9.5px;color:#64748b;">+ ${job.siteAudits.length - 4} more</div>` : ''}
            </div>
          `}
        </div>

        <div class="${!isPrint ? 'frc-paper-clickable-kpi' : ''}"
             ${!isPrint ? `onclick="window.foremanReportCardEngine.openRecordsModal('equipment_audits', '${this.escapeJs(foreman.name)}', '${this.escapeJs(job.jobNumber)}')" title="Click to view Equipment Audits &amp; PDFs for Job ${this.escapeHtml(job.jobNumber)}"` : ''}
             style="border:1px solid ${(job.equipmentAudits || []).length > 0 ? '#c4b5fd' : '#cbd5e1'};border-radius:5px;padding:8px 11px;background:${(job.equipmentAudits || []).length > 0 ? '#faf5ff' : '#f8fafc'};">
          <div style="font-size:10.5px;font-weight:800;color:#6d28d9;text-transform:uppercase;display:flex;justify-content:space-between;align-items:center;">
            <span>🧰 Equipment Audits (${this.escapeHtml(period.shortLabel)})</span>
            <span>${(job.equipmentAudits || []).length}${!isPrint && (job.equipmentAudits || []).length > 0 ? ' · <span style="font-size:9.5px;color:#6d28d9;text-transform:none;text-decoration:underline;">View / PDF →</span>' : ''}</span>
          </div>
          ${(job.equipmentAudits || []).length === 0 ? `
            <div style="font-size:10.5px;color:#64748b;margin-top:4px;">No crew equipment audits logged on this job in ${this.escapeHtml(period.shortLabel)}.</div>
          ` : `
            <div style="margin-top:5px;display:flex;flex-direction:column;gap:3px;">
              ${job.equipmentAudits.slice(0, 4).map(ea => {
                const stText = ea.isArchived ? 'Archived ✓' : (ea.isSubmitted ? 'Submitted' : 'Draft');
                const stColor = ea.isArchived ? '#15803d' : (ea.isSubmitted ? '#0369a1' : '#b45309');
                return `
                  <div style="font-size:10px;color:#334155;${!isPrint ? 'cursor:pointer;' : ''}"
                       ${!isPrint ? `onclick="event.stopPropagation(); if(window.equipmentAuditsEngine && typeof window.equipmentAuditsEngine.openAuditReportModal === 'function'){ window.equipmentAuditsEngine.openAuditReportModal({ requestId: '${this.escapeJs(ea.id)}' }); }"` : ''}>
                    <strong>${this.escapeHtml(ea.dateStr)}</strong> · ${this.escapeHtml(ea.campaignName)} —
                    <span style="font-weight:700;color:${stColor};">${stText}</span>
                    <span style="color:#64748b;">(${ea.itemCount} item${ea.itemCount === 1 ? '' : 's'})</span>
                  </div>
                `;
              }).join('')}
              ${job.equipmentAudits.length > 4 ? `<div style="font-size:9.5px;color:#6d28d9;">+ ${job.equipmentAudits.length - 4} more</div>` : ''}
            </div>
          `}
        </div>

        <div class="${!isPrint ? 'frc-paper-clickable-kpi is-incident' : ''}"
             ${!isPrint ? `onclick="window.foremanReportCardEngine.openRecordsModal('incidents', '${this.escapeJs(foreman.name)}', '${this.escapeJs(job.jobNumber)}')" title="Click to view incident reports for Job ${this.escapeHtml(job.jobNumber)}"` : ''}
             style="border:1px solid ${job.incidents.length > 0 ? '#fca5a5' : '#cbd5e1'};border-radius:5px;padding:8px 11px;background:${job.incidents.length > 0 ? '#fef2f2' : '#f8fafc'};">
          <div style="font-size:10.5px;font-weight:800;color:${job.incidents.length > 0 ? '#b91c1c' : '#15803d'};text-transform:uppercase;display:flex;justify-content:space-between;align-items:center;">
            <span>⚠️ Incident Reports (${this.escapeHtml(period.shortLabel)})</span>
            <span>${job.incidents.length}${!isPrint && job.incidents.length > 0 ? ' · <span style="font-size:9.5px;color:#b91c1c;text-transform:none;text-decoration:underline;">View list →</span>' : ''}</span>
          </div>
          ${job.incidents.length === 0 ? `
            <div style="font-size:10.5px;color:#166534;font-weight:600;margin-top:4px;">✓ Zero incidents reported on this job.</div>
          ` : `
            <div style="margin-top:5px;display:flex;flex-direction:column;gap:3px;">
              ${job.incidents.slice(0, 4).map(inc => `
                <div style="font-size:10px;color:#7f1d1d;">
                  <strong>${this.escapeHtml(inc.dateStr)}</strong> · <strong>${this.escapeHtml(inc.type)}</strong>${inc.description ? `: ${this.escapeHtml(inc.description.slice(0, 80))}${inc.description.length > 80 ? '…' : ''}` : ''}
                </div>
              `).join('')}
              ${job.incidents.length > 4 ? `<div style="font-size:9.5px;color:#991b1b;">+ ${job.incidents.length - 4} more</div>` : ''}
            </div>
          `}
        </div>

        <div class="${!isPrint ? 'frc-paper-clickable-kpi' : ''}"
             ${!isPrint ? `onclick="window.foremanReportCardEngine.openRecordsModal('jha_failures', '${this.escapeJs(foreman.name)}', '${this.escapeJs(job.jobNumber)}')" title="Click to view JHA Quality Fails for Job ${this.escapeHtml(job.jobNumber)}"` : ''}
             style="border:1px solid ${(job.jhaFailures || []).length > 0 ? '#fcd34d' : '#cbd5e1'};border-radius:5px;padding:8px 11px;background:${(job.jhaFailures || []).length > 0 ? '#fffbeb' : '#f8fafc'};">
          <div style="font-size:10.5px;font-weight:800;color:${(job.jhaFailures || []).length > 0 ? '#b45309' : '#15803d'};text-transform:uppercase;display:flex;justify-content:space-between;align-items:center;">
            <span>🚩 JHA Quality Fails</span>
            <span>${(job.jhaFailures || []).length}${!isPrint && (job.jhaFailures || []).length > 0 ? ' · <span style="font-size:9.5px;color:#b45309;text-transform:none;text-decoration:underline;">View →</span>' : ''}</span>
          </div>
          ${(job.jhaFailures || []).length === 0 ? `
            <div style="font-size:10.5px;color:#166534;font-weight:600;margin-top:4px;">${job.jhaQuality && job.jhaQuality.evaluatedWeeks > 0 ? `✓ 100% clean (${job.jhaQuality.evaluatedWeeks} wk${job.jhaQuality.evaluatedWeeks === 1 ? '' : 's'}).` : 'No JHA Quality Fails logged.'}</div>
          ` : `
            <div style="margin-top:5px;display:flex;flex-direction:column;gap:3px;">
              ${job.jhaFailures.slice(0, 3).map(jf => `
                <div style="font-size:10px;color:#78350f;">
                  <strong>Wk ${this.escapeHtml(jf.weekStartStr.slice(0, 5))}</strong>: ${this.escapeHtml(jf.qualityComments.slice(0, 72))}${jf.qualityComments.length > 72 ? '…' : ''}
                </div>
              `).join('')}
              ${job.jhaFailures.length > 3 ? `<div style="font-size:9.5px;color:#92400e;">+ ${job.jhaFailures.length - 3} more</div>` : ''}
            </div>
          `}
        </div>
      </div>

      <!-- Monthly Inspection Breakdown Strip -->
      ${job.monthlyDetails.length > 0 ? `
        <div style="font-size:11px;font-weight:900;text-transform:uppercase;letter-spacing:0.4px;border-bottom:1.5px solid #0f172a;padding-bottom:3px;margin-bottom:8px;color:#0f172a;">
          2. Monthly Inspection Qualification &amp; Receipt Log
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:7px;margin-bottom:14px;">
          ${job.monthlyDetails.map(md => renderMonthBadge(md)).join('')}
        </div>
      ` : ''}

      <!-- Week-by-Week Compliance History Table -->
      <div style="font-size:11px;font-weight:900;text-transform:uppercase;letter-spacing:0.4px;border-bottom:1.5px solid #0f172a;padding-bottom:3px;margin-bottom:8px;color:#0f172a;display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <span>${job.monthlyDetails.length > 0 ? '3' : '2'}. Weekly Compliance Detail (${job.weeks.length} Week${job.weeks.length === 1 ? '' : 's'} in ${this.escapeHtml(period.shortLabel)})</span>
        <span style="font-size:9.5px;font-weight:600;color:#64748b;text-transform:none;">✅ On-Time · ✅L Late · ❌ Missing · DNW Did Not Work · 🏖️ Holiday${canEdit ? ' · <strong style="color:#2563eb;">Click ❌ to mark DNW</strong>' : ''}</span>
      </div>

      ${job.weeks.length === 0 ? `
        <div style="border:1px solid #cbd5e1;border-radius:4px;padding:10px;font-size:11px;color:#64748b;background:#f8fafc;">
          No weekly Safety Compliance rows recorded for Job ${this.escapeHtml(job.jobNumber)} in ${this.escapeHtml(period.shortLabel)} yet.
        </div>
      ` : `
        <table style="width:100%;border-collapse:collapse;font-size:10.5px;color:#0f172a;">
          <thead>
            <tr style="background:#f1f5f9;">
              <th style="border:1px solid #0f172a;padding:4px 7px;text-align:left;font-weight:800;">Week Of</th>
              ${DAYS.map(d => `<th style="border:1px solid #0f172a;padding:4px 4px;text-align:center;font-weight:800;width:8%;">${d}</th>`).join('')}
              <th style="border:1px solid #0f172a;padding:4px 6px;text-align:center;font-weight:800;">Weekly Mtg</th>
              <th style="border:1px solid #0f172a;padding:4px 7px;text-align:right;font-weight:800;">JHA Score</th>
            </tr>
          </thead>
          <tbody>
            ${job.weeks.map(w => {
              const hasMiss = DAYS.some(d => w.days[d] === 'missing') || w.weekly === 'missing';
              const hasLate = DAYS.some(d => w.days[d] === 'late') || w.weekly === 'late';
              const wkFail = job.jhaFailByWeekStr ? job.jhaFailByWeekStr.get(w.weekStartStr) : null;
              const missDayCount = DAYS.filter(d => w.days[d] === 'missing').length;
              const subDayCount = DAYS.filter(d => w.days[d] === 'onTime' || w.days[d] === 'late').length;
              const isAllMissingWeek = missDayCount >= 2 && subDayCount === 0 && w.weekly !== 'onTime' && w.weekly !== 'late';
              const rowBg = hasMiss ? '#fef2f2' : ((hasLate || wkFail) ? '#fffbeb' : '#ffffff');
              return `
                <tr style="background:${rowBg};">
                  <td style="border:1px solid #cbd5e1;padding:4px 7px;font-weight:700;white-space:nowrap;">
                    ${this.escapeHtml(w.weekStartStr)}
                    ${w.reattributedFrom ? `<span title="Foreman verified via JHA Log (Safety Compliance listed ${this.escapeHtml(w.reattributedFrom)})" style="margin-left:4px;font-size:9px;font-weight:700;background:#e0e7ff;color:#3730a3;border:1px solid #c7d2fe;border-radius:4px;padding:0 4px;">JHA Log</span>` : ''}
                    ${wkFail ? `<span title="JHA Quality Fail: ${this.escapeHtml(wkFail.qualityComments)}" style="margin-left:4px;font-size:9px;font-weight:800;background:#fef3c7;color:#92400e;border:1px solid #f59e0b;border-radius:4px;padding:0 4px;">🚩 Fail</span>` : ''}
                    ${isAllMissingWeek ? (canEdit
                      ? `<button type="button" class="frc-verify-sched-btn frc-no-print" onclick="window.foremanReportCardEngine.markWeekDidNotWork('${this.escapeJs(job.jobNumber)}', '${this.escapeJs(w.weekStartStr)}')" title="Every scheduled day this week is ❌ Missing with 0 submissions — crew may not have worked. Click to mark the whole week DNW (Did Not Work).">⚠️ Verify? Mark DNW</button>`
                      : `<span title="Every scheduled day this week is ❌ Missing with 0 submissions — verify whether crew worked" style="margin-left:4px;font-size:9px;font-weight:800;background:#fef3c7;color:#92400e;border:1px solid #f59e0b;border-radius:4px;padding:0 4px;">⚠️ Verify schedule</span>`
                    ) : ''}
                  </td>
                  ${DAYS.map(d => `<td style="border:1px solid #cbd5e1;padding:4px 4px;text-align:center;">${renderDayIconCell(w.days[d], w.weekStartStr, d)}</td>`).join('')}
                  <td style="border:1px solid #cbd5e1;padding:4px 6px;text-align:center;">${renderDayIconCell(w.weekly, w.weekStartStr, 'Weekly Meeting')}</td>
                  <td style="border:1px solid #cbd5e1;padding:4px 7px;text-align:right;font-weight:700;color:#334155;">${this.escapeHtml(w.jhaSummary)}</td>
                </tr>
                ${wkFail ? `
                  <tr style="background:#fffbeb;">
                    <td colspan="10" style="border:1px solid #fcd34d;border-top:none;padding:3px 9px;font-size:9.5px;color:#92400e;font-weight:600;">
                      ↳ <strong>JHA Quality Fail</strong> (${this.escapeHtml((wkFail.categories || []).join(', '))}): ${this.escapeHtml(wkFail.qualityComments)}
                    </td>
                  </tr>
                ` : ''}
              `;
            }).join('')}
          </tbody>
        </table>
      `}

      <div style="margin-top:14px;padding-top:8px;border-top:1px solid #cbd5e1;font-size:9.5px;color:#64748b;display:flex;justify-content:space-between;">
        <span>Mountain Power Safety &amp; Compliance · Job ${this.escapeHtml(job.jobNumber)} Report Card</span>
        <span>${this.escapeHtml(foreman.name)} · ${this.escapeHtml(period.shortLabel)}</span>
      </div>
    `;
  }

  // =========================================================================
  // Incident Reports & Site Audits Drill-Down Modal
  // =========================================================================

  buildRecordsModalHtml(recordType, foreman, period, jobNumber = '') {
    const isEqAudits = recordType === 'equipment_audits';
    const isJhaFails = recordType === 'jha_failures';
    const isIncidents = !isEqAudits && !isJhaFails && recordType !== 'audits';
    const targetJob = jobNumber ? foreman.jobs.find(j => j.jobNumber === jobNumber) : null;
    const records = isEqAudits
      ? (targetJob ? (targetJob.equipmentAudits || []) : (foreman.equipmentAudits || []))
      : (isJhaFails
          ? (targetJob ? (targetJob.jhaFailures || []) : (foreman.jhaFailures || []))
          : (isIncidents
              ? (targetJob ? targetJob.incidents : (foreman.incidents || []))
              : (targetJob ? targetJob.siteAudits : (foreman.siteAudits || []))));
    const foremanJobSet = new Set(foreman.jobs.map(j => j.jobNumber));

    const accentColor = isEqAudits ? '#c4b5fd' : (isJhaFails ? '#fbbf24' : (isIncidents ? '#f87171' : '#38bdf8'));
    const titleIcon = isEqAudits ? '🧰' : (isJhaFails ? '🚩' : (isIncidents ? '⚠️' : '📋'));
    const titleNoun = isEqAudits ? 'Equipment Audits' : (isJhaFails ? 'JHA Quality Fails' : (isIncidents ? 'Incident Reports' : 'Site Audits'));
    const scopeLabel = targetJob
      ? `Job ${targetJob.jobNumber}${targetJob.jobName ? ` (${targetJob.jobName})` : ''} · ${foreman.name}`
      : `${foreman.name} · All Crew / Attributed ${period.shortLabel}`;

    const bodyHtml = records.length === 0
      ? `
        <div style="text-align:center;padding:38px 20px;color:#94a3b8;">
          <div style="font-size:34px;margin-bottom:8px;">${isEqAudits ? '🧰' : (isJhaFails ? '✅' : (isIncidents ? '✅' : '📋'))}</div>
          <div style="font-size:14px;font-weight:800;color:#e2e8f0;margin-bottom:4px;">
            ${isEqAudits ? 'No Equipment Audits Logged' : (isJhaFails ? 'Zero JHA Quality Fails Logged' : (isIncidents ? 'Zero Incident Reports Logged' : 'No Site Audits Logged'))}
          </div>
          <div style="font-size:12px;">
            No ${isEqAudits ? 'crew equipment audits' : (isJhaFails ? 'JHA Quality Fails' : (isIncidents ? 'incidents' : 'site audits'))} were recorded for <strong>${this.escapeHtml(scopeLabel)}</strong> during ${this.escapeHtml(period.displayRangeStr)}.
          </div>
        </div>
      `
      : records.map((rec, idx) => {
          if (isEqAudits) {
            const stMeta = rec.isArchived
              ? { label: '🗄️ Archived', color: '#e9d5ff', bg: 'rgba(168,85,247,0.2)', bd: 'rgba(192,132,252,0.5)', borderLeft: '#8b5cf6' }
              : (rec.isSubmitted
                  ? { label: '📥 Submitted', color: '#a7f3d0', bg: 'rgba(16,185,129,0.2)', bd: 'rgba(52,211,153,0.45)', borderLeft: '#10b981' }
                  : { label: '📝 Draft — In Progress', color: '#fde68a', bg: 'rgba(245,158,11,0.2)', bd: 'rgba(251,191,36,0.5)', borderLeft: '#f59e0b' });
            const c = rec.counts || null;
            const escAuditId = this.escapeJs(rec.id || '');
            return `
              <div style="border:1px solid ${stMeta.bd};border-left:4px solid ${stMeta.borderLeft};border-radius:8px;background:rgba(15,23,42,0.72);padding:13px 15px;display:flex;flex-direction:column;gap:8px;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <span style="font-size:12px;font-weight:900;color:#f8fafc;">#${idx + 1} · ${this.escapeHtml(rec.dateStr)}</span>
                    ${rec.jobNumber ? `<span style="font-family:monospace;font-size:11.5px;font-weight:800;color:#93c5fd;background:rgba(37,99,235,0.2);border:1px solid rgba(96,165,250,0.4);border-radius:4px;padding:1px 6px;">Job ${this.escapeHtml(rec.jobNumber)}${rec.jobName ? ` · ${this.escapeHtml(rec.jobName)}` : ''}</span>` : ''}
                    <span style="font-size:11px;font-weight:800;color:${stMeta.color};background:${stMeta.bg};border:1px solid ${stMeta.bd};border-radius:12px;padding:1px 8px;">${stMeta.label}</span>
                  </div>
                  ${rec.id ? `
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <button type="button" class="btn btn-primary"
                              style="font-size:11px;font-weight:700;padding:4px 10px;background:linear-gradient(135deg,#7c3aed 0%,#6d28d9 100%);border:none;border-radius:5px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;"
                              onclick="if(window.equipmentAuditsEngine && typeof window.equipmentAuditsEngine.openAuditReportModal === 'function'){ window.equipmentAuditsEngine.openAuditReportModal({ requestId: '${escAuditId}' }); }">
                        <span>📋</span> View Report
                      </button>
                      <button type="button" class="btn btn-secondary"
                              style="font-size:11px;font-weight:700;padding:4px 10px;border-color:rgba(96,165,250,0.45);color:#93c5fd;background:rgba(37,99,235,0.16);border-radius:5px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;"
                              onclick="if(window.equipmentAuditsEngine && typeof window.equipmentAuditsEngine.printAuditReport === 'function'){ window.equipmentAuditsEngine.printAuditReport('${escAuditId}'); }">
                        <span>🖨️</span> Print / PDF
                      </button>
                    </div>
                  ` : ''}
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:10px 16px;font-size:11.5px;color:#cbd5e1;">
                  <span><strong style="color:#94a3b8;">📋 Campaign:</strong> ${this.escapeHtml(rec.campaignName || 'Crew Equipment Audit')}</span>
                  ${rec.location ? `<span><strong style="color:#94a3b8;">📍 Location:</strong> ${this.escapeHtml(rec.location)}</span>` : ''}
                  <span><strong style="color:#94a3b8;">🧰 Items Logged:</strong> ${rec.itemCount}</span>
                  ${rec.submittedBy ? `<span><strong style="color:#94a3b8;">👷 Submitted By:</strong> ${this.escapeHtml(rec.submittedBy)}</span>` : ''}
                </div>
                ${c ? `
                  <div style="display:flex;flex-wrap:wrap;gap:6px;font-size:10.5px;font-weight:700;">
                    <span style="padding:2px 8px;border-radius:999px;background:rgba(16,185,129,0.14);color:#6ee7b7;">Matched: ${c.matched || 0}</span>
                    <span style="padding:2px 8px;border-radius:999px;background:rgba(234,179,8,0.14);color:#fde047;">Updates/Needs: ${c.discrepancy || 0}</span>
                    <span style="padding:2px 8px;border-radius:999px;background:rgba(239,68,68,0.14);color:#fca5a5;">Missing: ${c.missing || 0}</span>
                    <span style="padding:2px 8px;border-radius:999px;background:rgba(59,130,246,0.14);color:#93c5fd;">New: ${c.new_item || 0}</span>
                  </div>
                ` : ''}
                ${rec.auditorNotes ? `
                  <div style="font-size:11.5px;line-height:1.45;color:#e2e8f0;background:rgba(30,41,59,0.75);border:1px solid rgba(148,163,184,0.18);border-radius:6px;padding:7px 10px;">
                    <div style="font-size:10px;font-weight:800;text-transform:uppercase;color:#94a3b8;margin-bottom:2px;">Auditor Notes</div>
                    ${this.escapeHtml(rec.auditorNotes)}
                  </div>
                ` : ''}
              </div>
            `;
          }
          if (isJhaFails) {
            return `
              <div style="border:1px solid rgba(251,191,36,0.38);border-left:4px solid #f59e0b;border-radius:8px;background:rgba(15,23,42,0.72);padding:13px 15px;display:flex;flex-direction:column;gap:8px;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <span style="font-size:12px;font-weight:900;color:#f8fafc;">#${idx + 1} · Week of ${this.escapeHtml(rec.weekStartStr)}</span>
                    ${rec.jobNumber ? `<span style="font-family:monospace;font-size:11.5px;font-weight:800;color:#93c5fd;background:rgba(37,99,235,0.2);border:1px solid rgba(96,165,250,0.4);border-radius:4px;padding:1px 6px;">Job ${this.escapeHtml(rec.jobNumber)}${rec.jobName ? ` · ${this.escapeHtml(rec.jobName)}` : ''}</span>` : ''}
                    ${(rec.categories || []).map(cat => `<span style="font-size:10.5px;font-weight:800;color:#fde68a;background:rgba(245,158,11,0.18);border:1px solid rgba(251,191,36,0.45);border-radius:12px;padding:1px 8px;">${this.escapeHtml(cat)}</span>`).join('')}
                  </div>
                  ${rec.ecoLink ? `
                    <a href="${this.escapeHtml(rec.ecoLink)}" target="_blank" rel="noopener noreferrer"
                       class="btn btn-secondary"
                       style="font-size:11px;font-weight:700;padding:4px 10px;border-color:rgba(245,158,11,0.45);color:#fde68a;background:rgba(245,158,11,0.14);border-radius:5px;text-decoration:none;display:inline-flex;align-items:center;gap:4px;">
                      <span>🔗</span> View Link ↗
                    </a>
                  ` : ''}
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:10px 16px;font-size:11.5px;color:#cbd5e1;">
                  ${rec.foreman ? `<span><strong style="color:#94a3b8;">👑 Crew Foreman:</strong> ${this.escapeHtml(rec.foreman)}</span>` : ''}
                  ${rec.location ? `<span><strong style="color:#94a3b8;">📍 Location:</strong> ${this.escapeHtml(rec.location)}</span>` : ''}
                  ${rec.affectedDates && rec.affectedDates.length > 0 ? `<span><strong style="color:#94a3b8;">📅 Affected Dates:</strong> ${this.escapeHtml(rec.affectedDates.join(', '))}</span>` : ''}
                  ${rec.emailDate ? `<span><strong style="color:#94a3b8;">📬 Email Date:</strong> ${this.escapeHtml(rec.emailDate)}</span>` : ''}
                </div>
                <div style="font-size:12px;line-height:1.48;color:#fef3c7;background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.28);border-radius:6px;padding:8px 10px;">
                  <div style="font-size:10px;font-weight:800;text-transform:uppercase;color:#fbbf24;margin-bottom:3px;">JHA Quality Failure Reason</div>
                  ${this.escapeHtml(rec.qualityComments)}
                </div>
                ${rec.hadNoJhaStripped ? `
                  <div style="font-size:10.5px;color:#94a3b8;font-style:italic;">
                    ℹ️ The raw quality report also mentioned a missing JHA, which is excluded here — Safety Assistant's compliance records remain the sole source of truth for submitted vs. missing JHAs.
                  </div>
                ` : ''}
              </div>
            `;
          }
          if (isIncidents) {
            const isOtherCrewJob = Boolean(!targetJob && rec.jobNumber && !foremanJobSet.has(rec.jobNumber));
            const statusColor = /closed|resolved|complete/i.test(rec.status || '')
              ? { bg: 'rgba(16,185,129,0.16)', fg: '#6ee7b7', bd: 'rgba(52,211,153,0.4)' }
              : { bg: 'rgba(245,158,11,0.16)', fg: '#fde68a', bd: 'rgba(251,191,36,0.4)' };

            return `
              <div style="border:1px solid rgba(248,113,113,0.32);border-left:4px solid #ef4444;border-radius:8px;background:rgba(15,23,42,0.72);padding:13px 15px;display:flex;flex-direction:column;gap:8px;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <span style="font-size:12px;font-weight:900;color:#f8fafc;">#${idx + 1} · ${this.escapeHtml(rec.dateStr)}${rec.time ? ` (${this.escapeHtml(rec.time)})` : ''}</span>
                    ${rec.jobNumber ? `<span style="font-family:monospace;font-size:11.5px;font-weight:800;color:#93c5fd;background:rgba(37,99,235,0.2);border:1px solid rgba(96,165,250,0.4);border-radius:4px;padding:1px 6px;">Job ${this.escapeHtml(rec.jobNumber)}${rec.jobName ? ` · ${this.escapeHtml(rec.jobName)}` : ''}</span>` : ''}
                    <span style="font-size:11px;font-weight:800;color:#fca5a5;background:rgba(239,68,68,0.18);border:1px solid rgba(248,113,113,0.45);border-radius:12px;padding:1px 8px;">${this.escapeHtml(rec.type || 'Incident')}</span>
                    ${rec.status ? `<span style="font-size:10.5px;font-weight:700;color:${statusColor.fg};background:${statusColor.bg};border:1px solid ${statusColor.bd};border-radius:12px;padding:1px 7px;">${this.escapeHtml(rec.status)}</span>` : ''}
                  </div>
                  ${rec.emailId ? `
                    <button type="button" class="btn btn-primary"
                            style="font-size:11px;font-weight:700;padding:4px 10px;background:linear-gradient(135deg,#2563eb 0%,#1d4ed8 100%);border:none;border-radius:5px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;"
                            onclick="if(window.incidentReportsEngine && typeof window.incidentReportsEngine.openPdfViewer === 'function'){ window.incidentReportsEngine.openPdfViewer('${this.escapeJs(rec.emailId)}', '${this.escapeJs(rec.pdfFilename || 'Incident_Report.pdf')}', '${this.escapeJs(rec.id || '')}'); }">
                      <span>📄</span> View PDF
                    </button>
                  ` : ''}
                </div>

                ${isOtherCrewJob ? `
                  <div style="font-size:11px;color:#bfdbfe;background:rgba(59,130,246,0.14);border:1px solid rgba(96,165,250,0.35);border-radius:5px;padding:5px 9px;font-weight:600;">
                    ℹ️ Logged on <strong>Job ${this.escapeHtml(rec.jobNumber)}</strong> with <strong>${this.escapeHtml(foreman.name)}</strong> listed in the report's Foreman / Supervisor field.
                  </div>
                ` : ''}

                <div style="display:flex;flex-wrap:wrap;gap:10px 16px;font-size:11.5px;color:#cbd5e1;">
                  ${rec.involvedEmployees ? `<span><strong style="color:#94a3b8;">👷 Involved:</strong> ${this.escapeHtml(rec.involvedEmployees)}</span>` : ''}
                  ${rec.foreman ? `<span><strong style="color:#94a3b8;">👑 Crew Foreman:</strong> ${this.escapeHtml(rec.foreman)}</span>` : ''}
                  ${rec.reportedSupervisor && rec.reportedSupervisor.toLowerCase() !== (rec.foreman || '').toLowerCase() ? `<span><strong style="color:#94a3b8;">📝 Supervisor on Form:</strong> ${this.escapeHtml(rec.reportedSupervisor)}</span>` : ''}
                  ${rec.location ? `<span><strong style="color:#94a3b8;">📍 Location:</strong> ${this.escapeHtml(rec.location)}</span>` : ''}
                  ${rec.unitNumber ? `<span><strong style="color:#94a3b8;">🚛 Unit #:</strong> ${this.escapeHtml(rec.unitNumber)}</span>` : ''}
                  ${rec.ticketNumber ? `<span><strong style="color:#94a3b8;">🎫 Ticket #:</strong> ${this.escapeHtml(rec.ticketNumber)}</span>` : ''}
                  ${rec.photoCount > 0 ? `<span><strong style="color:#94a3b8;">📷 Photos:</strong> ${rec.photoCount}</span>` : ''}
                </div>

                ${rec.description ? `
                  <div style="font-size:12px;line-height:1.48;color:#e2e8f0;background:rgba(30,41,59,0.75);border:1px solid rgba(148,163,184,0.18);border-radius:6px;padding:8px 10px;">
                    <div style="font-size:10px;font-weight:800;text-transform:uppercase;color:#94a3b8;margin-bottom:3px;">Brief Explanation</div>
                    ${this.escapeHtml(rec.description)}
                  </div>
                ` : ''}

                ${rec.prevention ? `
                  <div style="font-size:11.5px;line-height:1.45;color:#fde68a;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.25);border-radius:6px;padding:7px 10px;">
                    <div style="font-size:10px;font-weight:800;text-transform:uppercase;color:#fbbf24;margin-bottom:2px;">Avoidable / Prevention</div>
                    ${this.escapeHtml(rec.prevention)}
                  </div>
                ` : ''}
              </div>
            `;
          }

          // Site Audit Card
          const isOtherAuditJob = Boolean(!targetJob && rec.jobNumber && !foremanJobSet.has(rec.jobNumber));
          return `
            <div style="border:1px solid ${rec.hasCorrections ? 'rgba(251,191,36,0.4)' : 'rgba(56,189,248,0.32)'};border-left:4px solid ${rec.hasCorrections ? '#f59e0b' : '#0ea5e9'};border-radius:8px;background:rgba(15,23,42,0.72);padding:13px 15px;display:flex;flex-direction:column;gap:8px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                  <span style="font-size:12px;font-weight:900;color:#f8fafc;">#${idx + 1} · ${this.escapeHtml(rec.dateStr)}</span>
                  ${rec.jobNumber ? `<span style="font-family:monospace;font-size:11.5px;font-weight:800;color:#93c5fd;background:rgba(37,99,235,0.2);border:1px solid rgba(96,165,250,0.4);border-radius:4px;padding:1px 6px;">Job ${this.escapeHtml(rec.jobNumber)}${rec.jobName ? ` · ${this.escapeHtml(rec.jobName)}` : ''}</span>` : ''}
                  <span style="font-size:11px;font-weight:800;color:${rec.hasCorrections ? '#fde68a' : '#6ee7b7'};background:${rec.hasCorrections ? 'rgba(245,158,11,0.18)' : 'rgba(16,185,129,0.16)'};border:1px solid ${rec.hasCorrections ? 'rgba(251,191,36,0.45)' : 'rgba(52,211,153,0.45)'};border-radius:12px;padding:1px 8px;">${rec.hasCorrections ? '⚠️ Corrections Needed' : '✓ Clean Audit'}</span>
                </div>
                ${rec.emailId ? `
                  <button type="button" class="btn btn-primary"
                          style="font-size:11px;font-weight:700;padding:4px 10px;background:linear-gradient(135deg,#0284c7 0%,#0369a1 100%);border:none;border-radius:5px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;"
                          onclick="if(window.siteAuditsEngine && typeof window.siteAuditsEngine.openPdfViewer === 'function'){ window.siteAuditsEngine.openPdfViewer('${this.escapeJs(rec.emailId)}', '${this.escapeJs(rec.pdfFilename || 'Site_Audit.pdf')}', '${this.escapeJs(rec.id || '')}'); }">
                    <span>📄</span> View Audit PDF
                  </button>
                ` : ''}
              </div>
              ${isOtherAuditJob ? `
                <div style="font-size:11px;color:#bfdbfe;background:rgba(59,130,246,0.14);border:1px solid rgba(96,165,250,0.35);border-radius:5px;padding:5px 9px;font-weight:600;">
                  ℹ️ Logged on <strong>Job ${this.escapeHtml(rec.jobNumber)}</strong> with <strong>${this.escapeHtml(foreman.name)}</strong> listed as Foreman.
                </div>
              ` : ''}
              <div style="display:flex;flex-wrap:wrap;gap:10px 16px;font-size:11.5px;color:#cbd5e1;">
                ${rec.inspector ? `<span><strong style="color:#94a3b8;">🔍 Inspector:</strong> ${this.escapeHtml(rec.inspector)}</span>` : ''}
                ${rec.location ? `<span><strong style="color:#94a3b8;">📍 Location:</strong> ${this.escapeHtml(rec.location)}</span>` : ''}
              </div>
              ${rec.summary ? `
                <div style="font-size:12px;line-height:1.45;color:#e2e8f0;background:rgba(30,41,59,0.75);border:1px solid rgba(148,163,184,0.18);border-radius:6px;padding:8px 10px;">
                  ${this.escapeHtml(rec.summary)}
                </div>
              ` : ''}
              ${rec.hasCorrections && rec.correctionsNeeded && !/^yes$/i.test(rec.correctionsNeeded) ? `
                <div style="font-size:11.5px;line-height:1.45;color:#fde68a;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.25);border-radius:6px;padding:7px 10px;">
                  <div style="font-size:10px;font-weight:800;text-transform:uppercase;color:#fbbf24;margin-bottom:2px;">Corrections Needed</div>
                  ${this.escapeHtml(rec.correctionsNeeded)}
                </div>
              ` : ''}
            </div>
          `;
        }).join('');

    const navTargetView = isEqAudits ? 'equipment-audits-view' : (isJhaFails ? 'safety-compliance-view' : (isIncidents ? 'incident-reports-view' : 'site-audits-view'));
    const navTargetLabel = isEqAudits ? 'Open Equipment Audits Tab →' : (isJhaFails ? 'Open Safety Compliance Tab →' : (isIncidents ? 'Open Incident Reports Tab →' : 'Open Site Audits Tab →'));

    return `
      <div style="background:var(--bg-secondary,#1e293b);border:1px solid var(--border-color,#334155);border-radius:10px;width:100%;max-width:780px;max-height:86vh;display:flex;flex-direction:column;color:var(--text-primary,#f8fafc);box-shadow:0 22px 55px rgba(0,0,0,0.65);overflow:hidden;">
        <div style="padding:14px 18px;background:rgba(15,23,42,0.85);border-bottom:1px solid var(--border-color,#334155);display:flex;justify-content:space-between;align-items:center;gap:12px;">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 style="margin:0;font-size:15.5px;font-weight:800;color:${accentColor};">${titleIcon} ${titleNoun} (${records.length})</h3>
              <span style="font-size:11px;font-weight:700;color:#cbd5e1;background:rgba(148,163,184,0.16);border:1px solid rgba(148,163,184,0.3);border-radius:12px;padding:1px 8px;">${this.escapeHtml(period.shortLabel)}</span>
            </div>
            <div style="font-size:12px;color:#94a3b8;margin-top:3px;font-weight:600;">${this.escapeHtml(scopeLabel)} · ${this.escapeHtml(period.displayRangeStr)}</div>
          </div>
          <button type="button" onclick="document.getElementById('frc-records-modal').remove()" style="background:none;border:none;color:#94a3b8;font-size:20px;cursor:pointer;line-height:1;padding:2px 6px;" title="Close (Esc)">✕</button>
        </div>

        <div style="padding:16px 18px;overflow-y:auto;display:flex;flex-direction:column;gap:12px;flex:1;">
          ${bodyHtml}
        </div>

        <div style="padding:12px 18px;background:rgba(15,23,42,0.7);border-top:1px solid var(--border-color,#334155);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary" style="font-size:11.5px;font-weight:700;" onclick="document.getElementById('frc-records-modal').remove(); if(typeof window.navigateToView === 'function'){ window.navigateToView('${navTargetView}'); }">
            ${navTargetLabel}
          </button>
          <button type="button" class="btn btn-primary" style="font-size:12px;font-weight:700;padding:6px 16px;" onclick="document.getElementById('frc-records-modal').remove()">Close</button>
        </div>
      </div>
    `;
  }

  openRecordsModal(recordType, foremanName, jobNumber = '') {
    if (typeof document === 'undefined') return;
    const existing = document.getElementById('frc-records-modal');
    if (existing) existing.remove();

    const model = this.cachedModel || this.buildDataModel();
    const foreman = model.foremenMap.get(foremanName || this.selectedForeman);
    if (!foreman) return;

    const modal = document.createElement('div');
    modal.id = 'frc-records-modal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(2,6,23,0.75);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:18px;';
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
    modal.innerHTML = this.buildRecordsModalHtml(recordType, foreman, model.period, jobNumber);

    document.body.appendChild(modal);
  }

  // =========================================================================
  // Inline Job Status Editor Modal (Active / On Hold / Completed)
  // =========================================================================

  openJobStatusModal(jobNumber) {
    if (!this.canEditJobStatus()) {
      alert('🔒 You have view-only access to Job Tracking statuses.');
      return;
    }

    const existing = document.getElementById('frc-job-status-modal');
    if (existing) existing.remove();

    const jtTable = this.db ? this.db.getTable('job_tracking') : null;
    const baseJob = this.getBaseJobNumber(jobNumber);
    const jtRow = jtTable && Array.isArray(jtTable.rows)
      ? jtTable.rows.find(r => this.getBaseJobNumber(r['Job Number'] || r['Job #'] || '') === baseJob)
      : null;

    const currentStatus = jtRow ? this.normalizeJobStatus(jtRow['Status']) : 'Completed';
    const jobName = jtRow ? String(jtRow['Job Name'] || '').trim() : '';
    const todayIso = this.formatIsoDate(new Date());
    const holdIso = this.formatIsoDate(this.parseDate(jtRow?.['Put On Hold Date'])) || todayIso;
    const returnIso = this.formatIsoDate(this.parseDate(jtRow?.['Estimated Return'])) || '';
    const endIso = this.formatIsoDate(this.parseDate(jtRow?.['Actual End Date'])) || todayIso;

    const curModel = this.cachedModel;
    const curFm = curModel && this.selectedForeman ? curModel.foremenMap.get(this.selectedForeman) : null;
    const curPages = curFm ? this.buildPagesForForeman(curFm) : [];
    const openedPageId = (this.viewMode === 'book' && curPages[this.currentPageIndex])
      ? curPages[this.currentPageIndex].id
      : '';

    const modal = document.createElement('div');
    modal.id = 'frc-job-status-modal';
    modal.className = 'modal-overlay active';
    modal.dataset.openedPageId = openedPageId;
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);backdrop-filter:blur(4px);z-index:10050;display:flex;align-items:center;justify-content:center;padding:20px;';
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.remove();
    });

    modal.innerHTML = `
      <div style="background:var(--bg-card,#1e293b);border:1px solid var(--border-color,#334155);border-radius:10px;width:100%;max-width:480px;box-shadow:0 16px 40px rgba(0,0,0,0.6);overflow:hidden;color:#f8fafc;">
        <div style="padding:14px 18px;background:rgba(15,23,42,0.9);border-bottom:1px solid var(--border-color,#334155);display:flex;justify-content:space-between;align-items:center;">
          <div>
            <h3 style="margin:0;font-size:15px;font-weight:800;">⚙️ Manage Job Status — ${this.escapeHtml(baseJob)}</h3>
            ${jobName ? `<div style="font-size:11.5px;color:#94a3b8;margin-top:2px;">${this.escapeHtml(jobName)}</div>` : ''}
          </div>
          <button type="button" onclick="document.getElementById('frc-job-status-modal').remove()" style="background:none;border:none;color:#94a3b8;font-size:18px;cursor:pointer;">✕</button>
        </div>

        <div style="padding:18px;display:flex;flex-direction:column;gap:14px;">
          ${!jtRow ? `
            <div style="background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.4);color:#fde68a;border-radius:6px;padding:10px 12px;font-size:12px;">
              ⚠️ Job <strong>${this.escapeHtml(baseJob)}</strong> exists in historical compliance logs but does not have a row in <strong>Job Tracking</strong>. Saving will create a Job Tracking row for this job.
            </div>
          ` : ''}

          <div>
            <label style="display:block;font-size:11px;font-weight:800;color:#94a3b8;text-transform:uppercase;margin-bottom:8px;">Job Status</label>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
              ${['Active', 'On Hold', 'Completed'].map(st => `
                <label style="display:flex;align-items:center;justify-content:center;gap:6px;padding:10px 8px;border-radius:6px;border:1.5px solid ${currentStatus === st ? '#3b82f6' : '#334155'};background:${currentStatus === st ? 'rgba(59,130,246,0.18)' : 'rgba(15,23,42,0.5)'};cursor:pointer;font-size:12.5px;font-weight:700;">
                  <input type="radio" name="frc-job-status-radio" value="${st}" ${currentStatus === st ? 'checked' : ''} onchange="window.foremanReportCardEngine.onStatusRadioChange(this.value)">
                  <span>${st === 'Active' ? '🟢' : (st === 'On Hold' ? '⏸️' : '✅')} ${st}</span>
                </label>
              `).join('')}
            </div>
          </div>

          <div id="frc-status-fields-hold" style="display:${currentStatus === 'On Hold' ? 'grid' : 'none'};grid-template-columns:1fr 1fr;gap:10px;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.3);border-radius:6px;padding:12px;">
            <div>
              <label style="display:block;font-size:11px;font-weight:700;color:#fcd34d;margin-bottom:4px;">Put On Hold Date</label>
              <input type="date" id="frc-hold-date" value="${this.escapeHtml(holdIso)}" style="width:100%;padding:6px 8px;border-radius:5px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:12px;">
            </div>
            <div>
              <label style="display:block;font-size:11px;font-weight:700;color:#cbd5e1;margin-bottom:4px;">Estimated Return (Optional)</label>
              <input type="date" id="frc-return-date" value="${this.escapeHtml(returnIso)}" style="width:100%;padding:6px 8px;border-radius:5px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:12px;">
            </div>
          </div>

          <div id="frc-status-fields-completed" style="display:${currentStatus === 'Completed' ? 'block' : 'none'};background:rgba(148,163,184,0.1);border:1px solid rgba(148,163,184,0.3);border-radius:6px;padding:12px;">
            <label style="display:block;font-size:11px;font-weight:700;color:#cbd5e1;margin-bottom:4px;">Actual End Date (Completion Date)</label>
            <input type="date" id="frc-end-date" value="${this.escapeHtml(endIso)}" style="width:100%;padding:6px 8px;border-radius:5px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:12px;">
            <div style="font-size:10.5px;color:#94a3b8;margin-top:6px;">
              Post-completion empty compliance rows after this date will automatically be pruned.
            </div>
          </div>

          <div id="frc-status-fields-active" style="display:${currentStatus === 'Active' ? 'block' : 'none'};background:rgba(34,197,94,0.08);border:1px solid rgba(34,197,94,0.3);border-radius:6px;padding:10px 12px;font-size:11.5px;color:#86efac;">
            Marking as <strong>Active</strong> includes this job in the Foreman's <strong>Current State</strong> page and clears any hold/completion dates.
          </div>

          ${jtRow && typeof window.sheetNavigator?.openJobLifecycleModal === 'function' ? `
            <div style="text-align:left;">
              <button type="button" class="btn btn-secondary" style="font-size:11px;padding:5px 10px;" onclick="document.getElementById('frc-job-status-modal').remove(); window.sheetNavigator.openJobLifecycleModal('${this.escapeJs(baseJob)}');">
                🔧 Full Job Schedule &amp; Skip-Day Settings…
              </button>
            </div>
          ` : ''}
        </div>

        <div style="padding:12px 18px;background:rgba(15,23,42,0.6);border-top:1px solid var(--border-color,#334155);display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn btn-secondary" onclick="document.getElementById('frc-job-status-modal').remove()">Cancel</button>
          <button type="button" class="btn btn-primary" style="font-weight:700;" onclick="window.foremanReportCardEngine.saveJobStatusModal('${this.escapeJs(baseJob)}')">💾 Save Status</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
  }

  onStatusRadioChange(status) {
    const holdEl = document.getElementById('frc-status-fields-hold');
    const compEl = document.getElementById('frc-status-fields-completed');
    const actEl = document.getElementById('frc-status-fields-active');
    if (holdEl) holdEl.style.display = status === 'On Hold' ? 'grid' : 'none';
    if (compEl) compEl.style.display = status === 'Completed' ? 'block' : 'none';
    if (actEl) actEl.style.display = status === 'Active' ? 'block' : 'none';
  }

  async saveJobStatusModal(jobNumber) {
    if (!this.canEditJobStatus()) return;
    const baseJob = this.getBaseJobNumber(jobNumber);
    const selectedRadio = document.querySelector('input[name="frc-job-status-radio"]:checked');
    const targetStatus = selectedRadio ? selectedRadio.value : 'Active';

    const jtTable = this.db ? this.db.getTable('job_tracking') : null;
    if (!jtTable || !Array.isArray(jtTable.rows)) {
      alert('⚠️ Job Tracking table is not loaded.');
      return;
    }

    const todayUs = this.formatDateUs(new Date());
    const toUs = (isoVal) => {
      const dt = this.parseDate(isoVal);
      return dt ? this.formatDateUs(dt) : '';
    };

    const holdUs = targetStatus === 'On Hold' ? (toUs(document.getElementById('frc-hold-date')?.value) || todayUs) : '';
    const returnUs = targetStatus === 'On Hold' ? toUs(document.getElementById('frc-return-date')?.value) : '';
    const endUs = targetStatus === 'Completed' ? (toUs(document.getElementById('frc-end-date')?.value) || todayUs) : '';

    let row = jtTable.rows.find(r => this.getBaseJobNumber(r['Job Number'] || r['Job #'] || '') === baseJob);

    if (row) {
      const updatedFields = {
        'Status': targetStatus,
        'Put On Hold Date': holdUs,
        'Estimated Return': returnUs,
        'Actual End Date': endUs,
        'Last Updated': todayUs
      };
      if (targetStatus === 'Active' && !row['Start Date']) {
        updatedFields['Start Date'] = todayUs;
      }

      Object.assign(row, updatedFields);

      // Sync rawGrid using dynamic Job Number header index
      if (Array.isArray(jtTable.rawGrid) && Array.isArray(jtTable.headers)) {
        const jobColIdx = jtTable.headers.findIndex(h => /^job\s*(number|#)$/i.test(String(h || '').trim()));
        const jIdx = jobColIdx >= 0 ? jobColIdx : 0;
        const gIdx = jtTable.rawGrid.findIndex((gr, idx) => idx > 0 && this.getBaseJobNumber(gr[jIdx] || '') === baseJob);
        if (gIdx > 0) {
          jtTable.rawGrid[gIdx] = jtTable.headers.map(h => (row[h] !== undefined ? row[h] : ''));
        }
      }

      if (typeof this.db.addMutation === 'function') {
        await this.db.addMutation({
          action: 'UPDATE_ROW',
          sheetName: jtTable.name || 'Job Tracking',
          tableKey: 'job_tracking',
          itemIdentifier: baseJob,
          row: row._rowIdx || (jtTable.rows.indexOf(row) + 2),
          updatedFields
        });
      }
    } else {
      // Create a new Job Tracking row for historical job (clean payload without internal _rowIdx)
      const knownFm = this.cachedModel && this.selectedForeman ? this.cachedModel.foremenMap.get(this.selectedForeman) : null;
      const knownJob = knownFm ? knownFm.jobs.find(j => j.jobNumber === baseJob) : null;
      const inferredStartUs = (knownJob && knownJob.firstWorkDate)
        ? this.formatDateUs(knownJob.firstWorkDate)
        : (targetStatus === 'Completed' && endUs ? endUs : todayUs);

      const rowPayload = {
        'Job Number': baseJob,
        'Location': (knownJob && knownJob.location) || (knownFm && knownFm.location !== '—' ? knownFm.location : '') || '',
        'Foreman': this.selectedForeman || '',
        'Start Date': inferredStartUs,
        'Put On Hold Date': holdUs,
        'Estimated Return': returnUs,
        'Actual End Date': endUs,
        'Status': targetStatus,
        'Last Updated': todayUs
      };
      const rowIdx = (Array.isArray(jtTable.rawGrid) && jtTable.rawGrid.length > 0)
        ? jtTable.rawGrid.length + 1
        : jtTable.rows.length + 2;
      jtTable.rows.push({ ...rowPayload, _rowIdx: rowIdx });
      if (Array.isArray(jtTable.rawGrid) && Array.isArray(jtTable.headers)) {
        jtTable.rawGrid.push(jtTable.headers.map(h => (rowPayload[h] !== undefined ? rowPayload[h] : '')));
      }
      if (typeof this.db.addMutation === 'function') {
        await this.db.addMutation({
          action: 'ADD_ROW',
          sheetName: jtTable.name || 'Job Tracking',
          tableKey: 'job_tracking',
          itemIdentifier: baseJob,
          rowData: rowPayload
        });
      }
    }

    if (targetStatus === 'Completed' && endUs && typeof window !== 'undefined' && window.sheetNavigator && typeof window.sheetNavigator.prunePostCompletionComplianceRows === 'function') {
      try {
        await window.sheetNavigator.prunePostCompletionComplianceRows(baseJob, endUs);
      } catch (e) {
        console.warn('prunePostCompletionComplianceRows warning:', e);
      }
    }

    if (typeof this.db.setSnapshot === 'function') {
      await this.db.setSnapshot(this.db.snapshot);
    }

    const modal = document.getElementById('frc-job-status-modal');
    const openedPageId = modal ? (modal.dataset.openedPageId || '') : '';
    if (modal) modal.remove();

    this.cachedModel = null;
    if (openedPageId === 'cover') {
      this.renderWorkspace({ preservePage: true, targetPageId: 'cover' });
    } else {
      this.ensureJobStatusVisible(targetStatus);
      this.renderWorkspace({ preservePage: true, targetPageId: `job:${baseJob}` });
    }
    this.showPageToast(`✅ Job ${baseJob} marked ${targetStatus}`);
  }

  // =========================================================================
  // Print & Electron PDF Archival (Current Page | Selected Foreman | All Foremen)
  // =========================================================================

  resolveEffectivePrintScope(scope = null, model = null) {
    const m = model || this.cachedModel || this.buildDataModel();
    const rawScope = scope || (typeof document !== 'undefined' ? document.getElementById('frc-print-scope-select')?.value : null) || 'foreman';
    if (rawScope === 'all') return 'all';
    if (this.viewMode === 'cards' && !scope) return 'all';
    if (!this.selectedForeman || !m.foremenMap.has(this.selectedForeman)) return 'all';
    return rawScope;
  }

  buildPrintHtml(scope = null, isPrintAutoTrigger = false) {
    const model = this.cachedModel || this.buildDataModel();
    const pagesHtml = [];

    const appendForemanPages = (fm, onlyPageIndex = null, includeAllStatuses = false) => {
      const pages = this.buildPagesForForeman(fm, { includeAllStatuses });
      const subset = (onlyPageIndex !== null && pages[onlyPageIndex]) ? [pages[onlyPageIndex]] : pages;
      subset.forEach(p => {
        let body = '';
        if (p.type === 'cover') {
          body = this.renderCoverPageHtml(fm, model.period, pages, { isPrint: true, companyAverages: model.companyAverages });
        } else if (p.type === 'current_state') {
          body = this.renderCurrentStatePageHtml(fm, model.period, { isPrint: true });
        } else {
          body = this.renderJobReportCardHtml(fm, p.job, model.period, { isPrint: true, companyAverages: model.companyAverages });
        }
        pagesHtml.push(`<div class="frc-print-page">${body}</div>`);
      });
    };

    const effectiveScope = this.resolveEffectivePrintScope(scope, model);

    if (effectiveScope === 'all') {
      model.foremen.forEach(fm => appendForemanPages(fm, null, true));
    } else if (effectiveScope === 'current') {
      const fm = model.foremenMap.get(this.selectedForeman);
      if (fm) appendForemanPages(fm, this.currentPageIndex, false);
    } else {
      const fm = model.foremenMap.get(this.selectedForeman);
      if (fm) appendForemanPages(fm, null, false);
    }

    const docTitle = effectiveScope === 'all'
      ? `Mountain Power — All Foreman Report Cards (${model.period.shortLabel})`
      : `Mountain Power — Foreman Report Card: ${this.selectedForeman} (${model.period.shortLabel})`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${this.escapeHtml(docTitle)}</title>
  <style>
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    @page { size: letter; margin: 0.4in; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 16px;
      color: #0f172a;
      background: #ffffff;
    }
    .frc-print-page {
      page-break-after: always;
      break-after: page;
      padding: 4px 0;
    }
    .frc-print-page:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .frc-member-block, tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .frc-no-print { display: none !important; }
    @media print {
      body { padding: 0 !important; }
      .frc-print-page { page-break-after: always !important; break-after: page !important; }
      .frc-print-page:last-child { page-break-after: auto !important; break-after: auto !important; }
    }
  </style>
</head>
<body>
  ${pagesHtml.join('\n')}
  ${isPrintAutoTrigger ? '<script>window.onload = function() { window.print(); };</script>' : ''}
</body>
</html>`;
  }

  printPackets(scope = null) {
    const model = this.cachedModel || this.buildDataModel();
    const effectiveScope = this.resolveEffectivePrintScope(scope, model);
    const html = this.buildPrintHtml(effectiveScope, true);
    if (!html.includes('frc-print-page')) {
      alert('⚠️ No pages available to print.');
      return;
    }
    const printWin = window.open('', '_blank', 'width=960,height=840');
    if (!printWin) {
      alert('⚠️ Popup blocked. Please allow popups to print report cards.');
      return;
    }
    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
  }

  async savePdfPackets(scope = null) {
    const model = this.cachedModel || this.buildDataModel();
    const effectiveScope = this.resolveEffectivePrintScope(scope, model);
    const html = this.buildPrintHtml(effectiveScope, false);
    if (!html.includes('frc-print-page')) {
      alert('⚠️ No pages available to archive.');
      return;
    }

    const dateStr = this.formatIsoDate(model.period.today);
    const periodSlug = model.period.shortLabel.replace(/\s+/g, '');
    const fmSlug = (this.selectedForeman || 'Foreman').replace(/[^a-zA-Z0-9_-]+/g, '_');

    let defaultFilename = `Foreman_Report_Card_${fmSlug}_${periodSlug}_${dateStr}.pdf`;
    if (effectiveScope === 'all') {
      defaultFilename = `Foreman_Report_Cards_All_${periodSlug}_${dateStr}.pdf`;
    } else if (effectiveScope === 'current') {
      const fm = model.foremenMap.get(this.selectedForeman);
      const pages = fm ? this.buildPagesForForeman(fm) : [];
      const curPage = pages[this.currentPageIndex];
      const pSlug = (curPage ? curPage.shortLabel : 'Page').replace(/[^a-zA-Z0-9_-]+/g, '_');
      defaultFilename = `Foreman_Report_Card_${fmSlug}_${pSlug}_${periodSlug}_${dateStr}.pdf`;
    }

    if (typeof window !== 'undefined' && window.desktopAPI && typeof window.desktopAPI.saveHtmlToPdf === 'function') {
      try {
        const res = await window.desktopAPI.saveHtmlToPdf(html, defaultFilename);
        if (res.canceled) return;
        if (res.success) {
          alert(`✅ Foreman Report Card PDF saved successfully!\n\nSaved to: ${res.filePath}`);
        } else {
          alert(`⚠️ PDF Save failed: ${res.error || 'Unknown error'}`);
        }
      } catch (err) {
        alert('⚠️ PDF Save error: ' + err.message);
      }
    } else {
      this.printPackets(effectiveScope);
    }
  }

  // =========================================================================
  // Did-Not-Work (DNW) Override & Grading Weights Settings Modal
  // =========================================================================

  _recomputeSafetyComplianceRowStatus(row) {
    if (!row) return 'Complete';
    const dayCols = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const missing = [];
    let hasPending = false;
    dayCols.forEach(d => {
      const st = this.classifyDayCell(row[d]);
      if (st === 'missing') missing.push(d);
      else if (st === 'pending') hasPending = true;
    });
    const wkSt = this.classifyWeeklyCell(row['Weekly Meeting']);
    if (wkSt === 'missing') missing.push('Weekly');
    else if (wkSt === 'pending') hasPending = true;

    const moSt = this.classifyWeeklyCell(row['Monthly Checklist']);
    if (moSt === 'missing') missing.push('Monthly');
    else if (moSt === 'pending') hasPending = true;

    if (missing.length > 0) return 'Missing Reports';
    if (hasPending) return 'Pending';
    return 'Complete';
  }

  async _applySafetyComplianceDnwEdits(jobNumber, weekStartStr, colUpdatesMap) {
    if (!this.canEditJobStatus()) return { updatedRows: 0 };
    const baseJob = this.getBaseJobNumber(jobNumber);
    const targetWeekDt = this.parseDate(weekStartStr);
    if (!baseJob || !targetWeekDt) return { updatedRows: 0 };
    const targetSun = new Date(targetWeekDt.getFullYear(), targetWeekDt.getMonth(), targetWeekDt.getDate() - targetWeekDt.getDay(), 12, 0, 0);
    const targetWsKey = this.dateKey(targetSun);

    const scTable = this.db ? this.db.getTable('safety_compliance') : null;
    if (!scTable || !Array.isArray(scTable.rows)) return { updatedRows: 0 };

    const matchingRows = scTable.rows.filter(r => {
      const bj = this.getBaseJobNumber(r['Job Number'] || r['Crew'] || r['Job #'] || '');
      if (bj !== baseJob) return false;
      const ws = this.parseDate(r['Week Start'] || r['Week']);
      if (!ws) return false;
      const sun = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() - ws.getDay(), 12, 0, 0);
      return this.dateKey(sun) === targetWsKey;
    });

    if (matchingRows.length === 0) return { updatedRows: 0 };

    const now = new Date();
    const updatedStamp = `${this.formatDateUs(now)} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    let updatedCount = 0;

    for (const row of matchingRows) {
      const updatedFields = {};
      Object.entries(colUpdatesMap).forEach(([colKey, nextVal]) => {
        const curSt = colKey === 'Weekly Meeting' ? this.classifyWeeklyCell(row[colKey]) : this.classifyDayCell(row[colKey]);
        if (nextVal === 'DNW' && curSt === 'missing') {
          updatedFields[colKey] = 'DNW';
        } else if (nextVal === '❌' && curSt === 'dnw') {
          updatedFields[colKey] = '❌';
        }
      });
      if (Object.keys(updatedFields).length === 0) continue;

      Object.assign(row, updatedFields);
      const nextStatus = this._recomputeSafetyComplianceRowStatus(row);
      updatedFields['Status'] = nextStatus;
      updatedFields['Updated'] = updatedStamp;
      row['Status'] = nextStatus;
      row['Updated'] = updatedStamp;

      if (Array.isArray(scTable.rawGrid) && Array.isArray(scTable.headers)) {
        const gIdx = (row._rowIdx && row._rowIdx > 1) ? (row._rowIdx - 1) : -1;
        if (gIdx > 0 && scTable.rawGrid[gIdx]) {
          scTable.rawGrid[gIdx] = scTable.headers.map(h => (row[h] !== undefined ? row[h] : ''));
        }
      }

      if (typeof this.db.addMutation === 'function') {
        const rowNum = row._rowIdx || (scTable.rows.indexOf(row) + 2);
        await this.db.addMutation({
          action: 'UPDATE_ROW',
          sheetName: scTable.name || 'Safety Compliance',
          tableKey: 'safety_compliance',
          itemIdentifier: `${row['Job Number'] || baseJob}|${row['Week Start'] || weekStartStr}`,
          row: rowNum,
          updatedFields
        });
      }
      updatedCount++;
    }

    if (updatedCount > 0) {
      if (typeof this.db.markTableDirty === 'function') {
        this.db.markTableDirty('safety_compliance');
      }
      if (typeof this.db.persistSnapshot === 'function') {
        await this.db.persistSnapshot(this.db.snapshot);
      }
      if (typeof window !== 'undefined' && window.sheetNavigator && typeof window.sheetNavigator.renderSafetyCompliance === 'function') {
        const scView = document.getElementById('safety-compliance-view');
        if (scView && scView.classList.contains('active')) {
          window.sheetNavigator.renderSafetyCompliance();
        }
      }
    }

    return { updatedRows: updatedCount };
  }

  /**
   * 1-click toggle on a Weekly Compliance cell: ❌ Missing <-> DNW (Did Not Work).
   * Immediately recalculates compliance percentages and A–F Foreman Grade.
   */
  async toggleComplianceCellDnw(jobNumber, weekStartStr, colKey) {
    if (!this.canEditJobStatus()) return;
    const baseJob = this.getBaseJobNumber(jobNumber);
    const model = this.cachedModel || this.buildDataModel();
    const fm = this.selectedForeman ? model.foremenMap.get(this.selectedForeman) : null;
    const job = fm ? fm.jobs.find(j => j.jobNumber === baseJob) : null;
    const wk = job ? job.weeks.find(w => w.weekStartStr === weekStartStr) : null;
    if (!wk) return;

    const curState = colKey === 'Weekly Meeting' ? wk.weekly : wk.days[colKey];
    if (curState !== 'missing' && curState !== 'dnw') return;

    const nextVal = curState === 'missing' ? 'DNW' : '❌';
    const res = await this._applySafetyComplianceDnwEdits(baseJob, weekStartStr, { [colKey]: nextVal });
    if (res.updatedRows > 0) {
      this.cachedModel = null;
      this.renderWorkspace({ preservePage: true, targetPageId: `job:${baseJob}` });
      const freshFm = this.cachedModel && this.selectedForeman ? this.cachedModel.foremenMap.get(this.selectedForeman) : null;
      const gradeBit = freshFm && freshFm.grade && freshFm.grade.score !== null
        ? ` · Grade: ${freshFm.grade.letter} (${freshFm.grade.score})`
        : '';
      this.showPageToast(
        nextVal === 'DNW'
          ? `✅ Marked ${baseJob} (${weekStartStr} ${colKey}) as Did Not Work${gradeBit}`
          : `↩ Restored ${baseJob} (${weekStartStr} ${colKey}) to ❌ Missing${gradeBit}`
      );
    }
  }

  /**
   * 1-click excuse for a suspicious all-missing week where the crew did not work
   * and the schedule wasn't adjusted ahead of time.
   */
  async markWeekDidNotWork(jobNumber, weekStartStr) {
    if (!this.canEditJobStatus()) return;
    const baseJob = this.getBaseJobNumber(jobNumber);
    if (typeof confirm === 'function') {
      const ok = confirm(
        `Mark Job ${baseJob} — Week of ${weekStartStr} as Did Not Work (DNW)?\n\n` +
        `This converts all ❌ Missing days (and Missing Weekly Meeting) in this week to DNW so they no longer count against the foreman's compliance or grade.\n\n` +
        `You can click any DNW cell afterward to undo individual days.`
      );
      if (!ok) return;
    }

    const colUpdates = {
      Sun: 'DNW', Mon: 'DNW', Tue: 'DNW', Wed: 'DNW', Thu: 'DNW', Fri: 'DNW', Sat: 'DNW',
      'Weekly Meeting': 'DNW'
    };
    const res = await this._applySafetyComplianceDnwEdits(baseJob, weekStartStr, colUpdates);
    if (res.updatedRows > 0) {
      this.cachedModel = null;
      this.renderWorkspace({ preservePage: true, targetPageId: `job:${baseJob}` });
      const freshFm = this.cachedModel && this.selectedForeman ? this.cachedModel.foremenMap.get(this.selectedForeman) : null;
      const gradeBit = freshFm && freshFm.grade && freshFm.grade.score !== null
        ? ` · Updated Grade: ${freshFm.grade.letter} (${freshFm.grade.score})`
        : '';
      this.showPageToast(`✅ Marked Week of ${weekStartStr} (${baseJob}) as Did Not Work${gradeBit}`);
    }
  }

  openGradingWeightsModal() {
    if (typeof document === 'undefined') return;
    const existing = document.getElementById('frc-grading-weights-modal');
    if (existing) existing.remove();

    const w = this.getGradingWeights();
    const modal = document.createElement('div');
    modal.id = 'frc-grading-weights-modal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(2,6,23,0.78);z-index:10060;display:flex;align-items:center;justify-content:center;padding:16px;';

    const closeModal = () => {
      document.removeEventListener('keydown', onEsc);
      modal.remove();
    };
    const onEsc = (e) => { if (e.key === 'Escape') closeModal(); };
    document.addEventListener('keydown', onEsc);
    modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

    const totalWt = w.jhaWeight + w.qualityWeight + w.weeklyWeight + w.monthlyWeight;

    modal.innerHTML = `
      <div style="background:var(--bg-card,#1e293b);border:1px solid var(--border-color,#334155);border-radius:10px;width:100%;max-width:490px;box-shadow:0 18px 46px rgba(0,0,0,0.65);overflow:hidden;color:#f8fafc;">
        <div style="padding:14px 18px;background:rgba(15,23,42,0.92);border-bottom:1px solid var(--border-color,#334155);display:flex;justify-content:space-between;align-items:center;">
          <div>
            <h3 style="margin:0;font-size:15px;font-weight:800;">⚖️ Foreman Grading Weights (A–F)</h3>
            <div style="font-size:11px;color:#94a3b8;margin-top:2px;">Customize category weights &amp; Late submission credit (auto-normalizes if Monthly is exempt)</div>
          </div>
          <button type="button" onclick="document.getElementById('frc-grading-weights-modal').remove()" style="background:none;border:none;color:#94a3b8;font-size:18px;cursor:pointer;">✕</button>
        </div>

        <div style="padding:16px 18px;display:flex;flex-direction:column;gap:12px;">
          <div style="display:grid;grid-template-columns:1fr 90px;gap:10px;align-items:center;">
            <label style="font-size:12.5px;font-weight:700;color:#e2e8f0;">📋 Daily JHA Submission &amp; Timeliness (%)</label>
            <input type="number" id="frc-wt-jha" min="0" max="100" value="${w.jhaWeight}" oninput="window.foremanReportCardEngine.updateGradingWeightsTotalPreview()" style="padding:6px 8px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:13px;font-weight:700;text-align:right;">

            <label style="font-size:12.5px;font-weight:700;color:#fde68a;">🚩 JHA Quality (%)</label>
            <input type="number" id="frc-wt-quality" min="0" max="100" value="${w.qualityWeight}" oninput="window.foremanReportCardEngine.updateGradingWeightsTotalPreview()" style="padding:6px 8px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#fde68a;font-size:13px;font-weight:700;text-align:right;">

            <label style="font-size:12.5px;font-weight:700;color:#e2e8f0;">🗣️ Weekly Safety Meeting (%)</label>
            <input type="number" id="frc-wt-weekly" min="0" max="100" value="${w.weeklyWeight}" oninput="window.foremanReportCardEngine.updateGradingWeightsTotalPreview()" style="padding:6px 8px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:13px;font-weight:700;text-align:right;">

            <label style="font-size:12.5px;font-weight:700;color:#e2e8f0;">🚛 Monthly Equipment Checklist (%)</label>
            <input type="number" id="frc-wt-monthly" min="0" max="100" value="${w.monthlyWeight}" oninput="window.foremanReportCardEngine.updateGradingWeightsTotalPreview()" style="padding:6px 8px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:13px;font-weight:700;text-align:right;">
          </div>

          <div id="frc-wt-total-banner" style="padding:7px 10px;border-radius:6px;font-size:11.5px;font-weight:700;display:flex;justify-content:space-between;align-items:center;background:${totalWt === 100 ? 'rgba(16,185,129,0.14)' : 'rgba(245,158,11,0.16)'};border:1px solid ${totalWt === 100 ? 'rgba(52,211,153,0.4)' : 'rgba(251,191,36,0.45)'};color:${totalWt === 100 ? '#6ee7b7' : '#fde68a'};">
            <span>Category Weight Total</span>
            <span id="frc-wt-total-val">${totalWt}% ${totalWt === 100 ? '✓' : '(auto-scales proportionally)'}</span>
          </div>

          <div style="border-top:1px solid rgba(148,163,184,0.18);padding-top:12px;display:grid;grid-template-columns:1fr 90px;gap:10px;align-items:center;">
            <div>
              <label style="font-size:12.5px;font-weight:700;color:#93c5fd;display:block;">⏱️ Late Submission Credit (%)</label>
              <div style="font-size:10.5px;color:#94a3b8;">On-Time = 100% · Late = this % · Missing = 0%</div>
            </div>
            <input type="number" id="frc-wt-late" min="0" max="100" value="${w.lateCreditPct}" style="padding:6px 8px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#93c5fd;font-size:13px;font-weight:700;text-align:right;">

            <div>
              <label style="font-size:12.5px;font-weight:700;color:#cbd5e1;display:block;">📊 Low-Sample Flag Threshold (Days)</label>
              <div style="font-size:10.5px;color:#94a3b8;">Marks foremen below this count with a Low* sample note</div>
            </div>
            <input type="number" id="frc-wt-mindays" min="1" max="30" value="${w.minDaysForFullConfidence}" style="padding:6px 8px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#cbd5e1;font-size:13px;font-weight:700;text-align:right;">
          </div>

          <div style="background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.2);border-radius:6px;padding:8px 10px;font-size:10.5px;color:#94a3b8;line-height:1.45;">
            <strong style="color:#e2e8f0;">Scale:</strong> A (93–100) · A- (90–92) · B+ (87–89) · B (83–86) · B- (80–82) · C+ (77–79) · C (73–76) · C- (70–72) · D+ (67–69) · D (60–66) · F (&lt;60).<br>
            Site Audits and Incident Reports remain separate highlight badges and do not alter the letter grade.
          </div>
        </div>

        <div style="padding:12px 18px;background:rgba(15,23,42,0.6);border-top:1px solid var(--border-color,#334155);display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <button type="button" class="btn btn-secondary" style="font-size:11.5px;" onclick="window.foremanReportCardEngine.resetGradingWeights()">↩ Reset Defaults</button>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-secondary" onclick="document.getElementById('frc-grading-weights-modal').remove()">Cancel</button>
            <button type="button" class="btn btn-primary" style="font-weight:700;" onclick="window.foremanReportCardEngine.saveGradingWeightsModal()">💾 Apply Weights</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
  }

  updateGradingWeightsTotalPreview() {
    const g = (id) => Math.max(0, parseInt(document.getElementById(id)?.value || '0', 10) || 0);
    const total = g('frc-wt-jha') + g('frc-wt-quality') + g('frc-wt-weekly') + g('frc-wt-monthly');
    const valEl = document.getElementById('frc-wt-total-val');
    const barEl = document.getElementById('frc-wt-total-banner');
    if (valEl) valEl.textContent = `${total}% ${total === 100 ? '✓' : '(auto-scales proportionally)'}`;
    if (barEl) {
      barEl.style.background = total === 100 ? 'rgba(16,185,129,0.14)' : 'rgba(245,158,11,0.16)';
      barEl.style.borderColor = total === 100 ? 'rgba(52,211,153,0.4)' : 'rgba(251,191,36,0.45)';
      barEl.style.color = total === 100 ? '#6ee7b7' : '#fde68a';
    }
  }

  saveGradingWeightsModal() {
    const clamp = (id, min, max, fb) => {
      const n = parseInt(document.getElementById(id)?.value, 10);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
    };
    const d = this.getDefaultGradingWeights();
    const next = {
      jhaWeight: clamp('frc-wt-jha', 0, 100, d.jhaWeight),
      qualityWeight: clamp('frc-wt-quality', 0, 100, d.qualityWeight),
      weeklyWeight: clamp('frc-wt-weekly', 0, 100, d.weeklyWeight),
      monthlyWeight: clamp('frc-wt-monthly', 0, 100, d.monthlyWeight),
      lateCreditPct: clamp('frc-wt-late', 0, 100, d.lateCreditPct),
      minDaysForFullConfidence: clamp('frc-wt-mindays', 1, 30, d.minDaysForFullConfidence)
    };
    if (next.jhaWeight + next.qualityWeight + next.weeklyWeight + next.monthlyWeight <= 0) {
      alert('⚠️ At least one category weight must be greater than 0%.');
      return;
    }
    this.saveGradingWeights(next);
    const modal = document.getElementById('frc-grading-weights-modal');
    if (modal) modal.remove();
    this.cachedModel = null;
    this.renderWorkspace({ preservePage: true });
    this.showPageToast(`⚖️ Grading weights updated (${next.jhaWeight}/${next.qualityWeight}/${next.weeklyWeight}/${next.monthlyWeight} · Late ${next.lateCreditPct}%)`);
  }

  resetGradingWeights() {
    const d = this.getDefaultGradingWeights();
    this.saveGradingWeights(d);
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setVal('frc-wt-jha', d.jhaWeight);
    setVal('frc-wt-quality', d.qualityWeight);
    setVal('frc-wt-weekly', d.weeklyWeight);
    setVal('frc-wt-monthly', d.monthlyWeight);
    setVal('frc-wt-late', d.lateCreditPct);
    setVal('frc-wt-mindays', d.minDaysForFullConfidence);
    this.updateGradingWeightsTotalPreview();
  }

  // =========================================================================
  // Email & SMS Delivery of Full Multi-Page Individual Foreman Report Card
  // =========================================================================

  _getReportSentMap() {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('sa_frc_sent_log');
        return raw ? JSON.parse(raw) : {};
      }
    } catch (e) {}
    return {};
  }

  _getReportSentKey(foremanName, period) {
    const p = period || (this.cachedModel ? this.cachedModel.period : null);
    const pKey = p ? `${p.mode}_${p.year}` : `${this.periodMode}_${this.selectedYear || ''}`;
    return `${String(foremanName || '').trim().toLowerCase()}|${pKey}`;
  }

  getReportSentInfo(foremanName, period = null) {
    const map = this._getReportSentMap();
    return map[this._getReportSentKey(foremanName, period)] || null;
  }

  recordReportSent(foremanName, period, channel, extra = {}) {
    try {
      const map = this._getReportSentMap();
      const key = this._getReportSentKey(foremanName, period);
      const prev = map[key] || {};
      const now = new Date();
      const shortDate = `${now.getMonth() + 1}/${now.getDate()}`;
      if (channel === 'email') {
        prev.emailDate = shortDate;
        prev.emailAt = Date.now();
        if (extra.to) prev.lastEmailTo = extra.to;
      } else if (channel === 'sms') {
        prev.smsDate = shortDate;
        prev.smsAt = Date.now();
        if (extra.driveUrl) prev.lastDriveUrl = extra.driveUrl;
      }
      map[key] = prev;
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('sa_frc_sent_log', JSON.stringify(map));
      }
    } catch (e) {}
  }

  /**
   * Looks up all available contact channels (phone, MP Email, personal Email, Notification Emails)
   * for a foreman across Employees and Previous Employees tables.
   */
  getForemanContactInfo(foremanName) {
    const targetName = String(foremanName || '').trim();
    const aliasMap = this.buildEmployeeAliasLookup();
    const canonicalTarget = this.resolveCanonicalName(targetName, aliasMap) || targetName;
    const normLow = canonicalTarget.toLowerCase();

    const findRowIn = (tblKey) => {
      const tbl = this.db ? this.db.getTable(tblKey) : null;
      if (!tbl || !Array.isArray(tbl.rows)) return null;
      return tbl.rows.find(r => {
        const raw = String(r['Employee Name'] || r['Name'] || '').trim();
        if (!raw) return false;
        const can = this.resolveCanonicalName(raw, aliasMap) || raw;
        return can.toLowerCase() === normLow || raw.toLowerCase() === targetName.toLowerCase();
      }) || null;
    };

    const row = findRowIn('employees') || findRowIn('previous_employees') || null;
    if (!row) {
      return { phone: '', primaryEmail: '', mpEmail: '', personalEmail: '', notificationEmails: '', allEmails: [] };
    }

    const phone = String(row['Phone Number'] || row['Phone'] || '').trim();
    const mpEmail = String(row['MP Email'] || '').trim();
    const personalEmail = String(row['Email Address'] || row['Email'] || '').trim();
    const notificationEmails = String(row['Notification Emails'] || '').trim();

    const seen = new Set();
    const allEmails = [];
    const pushEmails = (raw, label) => {
      String(raw || '').split(/[;,]+/).map(s => s.trim()).filter(s => s && s.includes('@')).forEach(em => {
        const low = em.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          allEmails.push({ label, email: em });
        }
      });
    };

    pushEmails(notificationEmails, 'Notification');
    pushEmails(mpEmail, 'MP Email');
    pushEmails(personalEmail, 'Personal');

    const primaryEmail = allEmails.length > 0 ? allEmails[0].email : '';
    return { phone, primaryEmail, mpEmail, personalEmail, notificationEmails, allEmails };
  }

  /**
   * Builds the complete print-ready HTML packet containing ALL pages for a single foreman
   * (Page 1 Cover, Page 2 Current State if applicable, and Pages 3..N for ALL jobs in period).
   */
  buildForemanPacketHtml(foremanName, { includeAllStatuses = true } = {}) {
    const model = this.cachedModel || this.buildDataModel();
    const fm = model.foremenMap.get(foremanName);
    if (!fm) return null;

    const pages = this.buildPagesForForeman(fm, { includeAllStatuses });
    const pagesHtml = [];
    const pageLabels = [];

    pages.forEach((p, idx) => {
      let body = '';
      if (p.type === 'cover') {
        body = this.renderCoverPageHtml(fm, model.period, pages, { isPrint: true, companyAverages: model.companyAverages });
      } else if (p.type === 'current_state') {
        body = this.renderCurrentStatePageHtml(fm, model.period, { isPrint: true });
      } else {
        body = this.renderJobReportCardHtml(fm, p.job, model.period, { isPrint: true, companyAverages: model.companyAverages });
      }
      pagesHtml.push(`<div class="frc-print-page">${body}</div>`);
      pageLabels.push(`P${idx + 1}: ${p.shortLabel}`);
    });

    const docTitle = `Mountain Power — Foreman Report Card: ${fm.name} (${model.period.shortLabel})`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${this.escapeHtml(docTitle)}</title>
  <style>
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    @page { size: letter; margin: 0.4in; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 16px;
      color: #0f172a;
      background: #ffffff;
    }
    .frc-print-page {
      page-break-after: always;
      break-after: page;
      padding: 4px 0;
    }
    .frc-print-page:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .frc-member-block, tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .frc-no-print { display: none !important; }
    @media print {
      body { padding: 0 !important; }
      .frc-print-page { page-break-after: always !important; break-after: page !important; }
      .frc-print-page:last-child { page-break-after: auto !important; break-after: auto !important; }
    }
  </style>
</head>
<body>
  ${pagesHtml.join('\n')}
</body>
</html>`;

    const dateStr = this.formatIsoDate(model.period.today);
    const periodSlug = model.period.shortLabel.replace(/\s+/g, '');
    const fmSlug = fm.name.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const filename = `Foreman_Report_Card_${fmSlug}_${periodSlug}_${dateStr}.pdf`;

    return {
      html,
      foreman: fm,
      model,
      pages,
      pageCount: pages.length,
      pageLabels,
      filename
    };
  }

  /**
   * Renders ALL pages for the specified foreman into a base64 multi-page PDF via Electron printToPDF
   * (with clean HTML fallback when running in a standard browser without desktopAPI).
   */
  async generateForemanPdfBase64(foremanName) {
    const packet = this.buildForemanPacketHtml(foremanName, { includeAllStatuses: true });
    if (!packet) return null;

    let pdfBase64 = '';
    let byteLength = 0;
    if (typeof window !== 'undefined' && window.desktopAPI && typeof window.desktopAPI.renderHtmlToPdfBase64 === 'function') {
      try {
        const res = await window.desktopAPI.renderHtmlToPdfBase64(packet.html);
        if (res && res.success && res.base64Data) {
          pdfBase64 = res.base64Data;
          byteLength = res.byteLength || 0;
        }
      } catch (err) {
        console.warn('[ForemanReportCard] Electron PDF render fallback to HTML:', err);
      }
    }

    return {
      ...packet,
      pdfBase64,
      byteLength
    };
  }

  _formatMetricSummaryForMessage(stats, unitShort) {
    if (!stats || !stats.expected) return '';
    return `${stats.submittedPct}% submitted (${stats.onTimePct}% on-time · ${stats.latePct}% late · ${stats.missingPct}% missing · ${stats.submitted}/${stats.expected} ${unitShort})`;
  }

  /**
   * Generates a complete multi-page PDF for the foreman, publishes a view-only Google Drive link,
   * and opens the SMS modal pre-filled with their phone number, summary, and clickable PDF link.
   */
  async openSmsReportModal(foremanName) {
    const targetName = String(foremanName || this.selectedForeman || '').trim();
    if (!targetName) return;
    if (this._isPublishingReportPdf) {
      if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
        window.showToast('⏳ Already generating report card PDF…', 'info');
      }
      return;
    }

    const smsBtn = typeof document !== 'undefined' ? document.getElementById('frc-book-sms-btn') : null;
    const origSmsBtnHtml = smsBtn ? smsBtn.innerHTML : '';
    this._isPublishingReportPdf = true;
    if (smsBtn) {
      smsBtn.disabled = true;
      smsBtn.innerHTML = '<span>⏳</span> Building PDF Link…';
    }

    try {
      const rendered = await this.generateForemanPdfBase64(targetName);
      if (!rendered) {
        alert(`⚠️ Could not find report card data for ${targetName}.`);
        return;
      }

      const { foreman, model, pageCount, pageLabels, filename, pdfBase64, html } = rendered;
      if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
        window.showToast(`⏳ Preparing all ${pageCount} pages (PDF link) for ${foreman.name}…`, 'info');
      }

      let driveUrl = '';
      let sharingWarning = '';
      const syncUrl = (typeof window !== 'undefined' && window.syncEngine && typeof window.syncEngine.getSyncUrl === 'function')
        ? window.syncEngine.getSyncUrl()
        : '';

      if (syncUrl && typeof window !== 'undefined' && window.syncEngine && typeof window.syncEngine.executeNetworkRequest === 'function') {
        try {
          const pubRes = await window.syncEngine.executeNetworkRequest(syncUrl, 'POST', {
            action: 'publishForemanReportPdf',
            foremanName: foreman.name,
            periodLabel: model.period.shortLabel,
            filename,
            pdfBase64,
            htmlContent: pdfBase64 ? '' : html
          }, 60000);

          if (pubRes && pubRes.success && pubRes.driveUrl) {
            driveUrl = pubRes.driveUrl;
            sharingWarning = pubRes.sharingWarning || '';
          } else {
            console.warn('[ForemanReportCard] publishForemanReportPdf failed:', pubRes);
          }
        } catch (err) {
          console.warn('[ForemanReportCard] publishForemanReportPdf error:', err);
        }
      }

      const contact = this.getForemanContactInfo(foreman.name);
      const pageSummary = pageLabels.slice(0, 4).join(' · ') + (pageLabels.length > 4 ? ` +${pageLabels.length - 4} more` : '');

      if (typeof window !== 'undefined' && window.smsDialogEngine && typeof window.smsDialogEngine.openForemanReportCardSms === 'function') {
        window.smsDialogEngine.openForemanReportCardSms({
          foremanName: foreman.name,
          periodLabel: model.period.shortLabel,
          pageCount,
          pageSummary,
          gradeLetter: foreman.grade ? foreman.grade.letter : '',
          gradeScore: foreman.grade ? foreman.grade.score : null,
          jhaPct: foreman.ytdJha && foreman.ytdJha.expected > 0 ? foreman.ytdJha.submittedPct : null,
          qualityPct: foreman.jhaQuality && foreman.jhaQuality.evaluatedWeeks > 0 ? foreman.jhaQuality.passRatePct : null,
          weeklyPct: foreman.ytdWeekly && foreman.ytdWeekly.expected > 0 ? foreman.ytdWeekly.submittedPct : null,
          driveUrl,
          sharingWarning,
          phone: contact.phone,
          onSentCallback: () => {
            this.recordReportSent(foreman.name, model.period, 'sms', { driveUrl });
            this.renderWorkspace({ preservePage: true, reuseCache: true });
          }
        });
      } else {
        alert('⚠️ SMS dialog is not available in this window.');
      }
    } finally {
      this._isPublishingReportPdf = false;
      if (smsBtn) {
        smsBtn.disabled = false;
        smsBtn.innerHTML = origSmsBtnHtml;
      }
    }
  }

  /**
   * Opens the Email Report Card modal allowing Cody to verify/edit recipient emails, CC,
   * subject, and optional note, then emails the complete multi-page PDF via GmailApp.
   */
  openEmailReportModal(foremanName) {
    if (typeof document === 'undefined') return;
    const targetName = String(foremanName || this.selectedForeman || '').trim();
    if (!targetName) return;

    const model = this.cachedModel || this.buildDataModel();
    const fm = model.foremenMap.get(targetName);
    if (!fm) return;

    const existing = document.getElementById('frc-email-report-modal');
    if (existing) existing.remove();

    const pages = this.buildPagesForForeman(fm, { includeAllStatuses: true });
    const pageLabels = pages.map((p, idx) => `P${idx + 1}: ${p.shortLabel}`);
    const contact = this.getForemanContactInfo(fm.name);
    const defaultSubject = `Mountain Power — ${model.period.shortLabel} Safety Report Card (${fm.name})`;
    const sentInfo = this.getReportSentInfo(fm.name, model.period);

    const modal = document.createElement('div');
    modal.id = 'frc-email-report-modal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(2,6,23,0.78);z-index:10065;display:flex;align-items:center;justify-content:center;padding:16px;';

    const closeModal = () => {
      document.removeEventListener('keydown', onEsc);
      modal.remove();
    };
    const onEsc = (e) => { if (e.key === 'Escape') closeModal(); };
    document.addEventListener('keydown', onEsc);
    modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

    const g = fm.grade;
    const emailPillsHtml = contact.allEmails.length > 0 ? `
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px;">
        <span style="font-size:10.5px;color:#94a3b8;font-weight:600;">On file:</span>
        ${contact.allEmails.map(item => `
          <button type="button" class="btn btn-secondary" style="padding:1px 7px;font-size:10.5px;color:#93c5fd;border-color:rgba(96,165,250,0.4);" onclick="document.getElementById('frc-email-to').value='${this.escapeJs(item.email)}'">
            ${this.escapeHtml(item.label)}: ${this.escapeHtml(item.email)}
          </button>
        `).join('')}
        ${contact.allEmails.length > 1 ? `
          <button type="button" class="btn btn-secondary" style="padding:1px 7px;font-size:10.5px;color:#6ee7b7;border-color:rgba(52,211,153,0.4);" onclick="document.getElementById('frc-email-to').value='${this.escapeJs(contact.allEmails.map(e => e.email).join(', '))}'">
            + All (${contact.allEmails.length})
          </button>
        ` : ''}
      </div>
    ` : `
      <div style="font-size:11px;color:#fbbf24;margin-top:5px;">
        ⚠️ No email address on file for ${this.escapeHtml(fm.name)} — enter an email address above to send.
      </div>
    `;

    modal.innerHTML = `
      <div style="background:var(--bg-card,#1e293b);border:1px solid var(--border-color,#334155);border-radius:10px;width:100%;max-width:560px;box-shadow:0 18px 46px rgba(0,0,0,0.68);overflow:hidden;color:#f8fafc;">
        <div style="padding:14px 18px;background:linear-gradient(135deg, #1e3a8a 0%, #312e81 100%);border-bottom:1px solid rgba(255,255,255,0.12);display:flex;justify-content:space-between;align-items:center;">
          <div>
            <h3 style="margin:0;font-size:15.5px;font-weight:800;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span>📧</span>
              <span>Email Report Card — ${this.escapeHtml(fm.name)}</span>
              ${g && g.score !== null ? `<span style="font-size:11.5px;padding:1px 7px;border-radius:5px;background:${g.darkBg};color:${g.darkText};border:1px solid ${g.darkBorder};">Grade ${this.escapeHtml(g.letter)} (${g.score})</span>` : ''}
            </h3>
            <div style="font-size:11.5px;color:#c7d2fe;margin-top:3px;">
              ${this.escapeHtml(model.period.shortLabel)} (${this.escapeHtml(model.period.displayRangeStr)}) · Attaches complete <strong>${pages.length}-page PDF</strong>${sentInfo && sentInfo.emailDate ? ` · Last emailed ${this.escapeHtml(sentInfo.emailDate)}` : ''}
            </div>
          </div>
          <button type="button" onclick="document.getElementById('frc-email-report-modal').remove()" style="background:none;border:none;color:#cbd5e1;font-size:18px;cursor:pointer;">✕</button>
        </div>

        <div style="padding:16px 18px;display:flex;flex-direction:column;gap:12px;">
          <!-- Included Pages Manifest -->
          <div style="background:rgba(15,23,42,0.6);border:1px solid rgba(148,163,184,0.25);border-radius:7px;padding:9px 12px;">
            <div style="font-size:11px;font-weight:800;color:#93c5fd;text-transform:uppercase;letter-spacing:0.4px;margin-bottom:4px;">
              📎 Full PDF Attachment — All ${pages.length} Page${pages.length === 1 ? '' : 's'} Included
            </div>
            <div style="font-size:11.5px;color:#cbd5e1;line-height:1.45;">
              ${pageLabels.map(lbl => `<span style="display:inline-block;background:rgba(30,41,59,0.9);border:1px solid rgba(148,163,184,0.22);border-radius:4px;padding:1px 6px;margin:2px 4px 2px 0;font-size:10.5px;font-weight:600;">${this.escapeHtml(lbl)}</span>`).join('')}
            </div>
          </div>

          <div>
            <label style="display:block;font-size:11.5px;font-weight:700;color:#cbd5e1;margin-bottom:4px;">To (Recipient Email — separate multiple with commas)</label>
            <input type="text" id="frc-email-to" value="${this.escapeHtml(contact.primaryEmail)}" placeholder="foreman@mountainpower.com" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:13px;">
            ${emailPillsHtml}
          </div>

          <div>
            <label style="display:block;font-size:11.5px;font-weight:700;color:#cbd5e1;margin-bottom:4px;">CC (Optional — e.g., Area Superintendent)</label>
            <input type="text" id="frc-email-cc" value="" placeholder="optional@mountainpower.com" style="width:100%;padding:7px 10px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:12.5px;">
          </div>

          <div>
            <label style="display:block;font-size:11.5px;font-weight:700;color:#cbd5e1;margin-bottom:4px;">Subject</label>
            <input type="text" id="frc-email-subject" value="${this.escapeHtml(defaultSubject)}" style="width:100%;padding:7px 10px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:12.5px;">
          </div>

          <div>
            <label style="display:block;font-size:11.5px;font-weight:700;color:#cbd5e1;margin-bottom:4px;">Personal Note (Optional — highlighted at top of email)</label>
            <textarea id="frc-email-note" rows="3" placeholder="e.g., Great job keeping JHAs on time this quarter — please make sure we include job site photos every day going forward." style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:12.5px;line-height:1.4;resize:vertical;"></textarea>
          </div>
        </div>

        <div style="padding:12px 18px;background:rgba(15,23,42,0.65);border-top:1px solid var(--border-color,#334155);display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span id="frc-email-status-text" style="font-size:11.5px;color:#94a3b8;">Sends via Gmail with full PDF attached</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-secondary" onclick="document.getElementById('frc-email-report-modal').remove()">Cancel</button>
            <button type="button" id="frc-email-send-btn" class="btn btn-primary" style="font-weight:700;background:linear-gradient(135deg, #2563eb 0%, #4f46e5 100%);border:none;" onclick="window.foremanReportCardEngine.sendEmailReportModal('${this.escapeJs(fm.name)}')">
              📧 Send Email (${pages.length}p PDF)
            </button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    const toInput = document.getElementById('frc-email-to');
    if (toInput && !toInput.value) toInput.focus();
  }

  async sendEmailReportModal(foremanName) {
    const toVal = String(document.getElementById('frc-email-to')?.value || '').trim();
    const ccVal = String(document.getElementById('frc-email-cc')?.value || '').trim();
    const subjectVal = String(document.getElementById('frc-email-subject')?.value || '').trim();
    const noteVal = String(document.getElementById('frc-email-note')?.value || '').trim();

    if (!toVal || !toVal.includes('@')) {
      alert('⚠️ Please enter a valid recipient email address.');
      return;
    }

    const syncUrl = (typeof window !== 'undefined' && window.syncEngine && typeof window.syncEngine.getSyncUrl === 'function')
      ? window.syncEngine.getSyncUrl()
      : '';
    if (!syncUrl) {
      alert('⚠️ Sync URL is not configured in Settings. Configure it to send emails via Gmail.');
      return;
    }

    const sendBtn = document.getElementById('frc-email-send-btn');
    const statusEl = document.getElementById('frc-email-status-text');
    const origBtnHtml = sendBtn ? sendBtn.innerHTML : '';
    if (sendBtn) {
      sendBtn.disabled = true;
      sendBtn.innerHTML = '⏳ Rendering PDF…';
    }
    if (statusEl) statusEl.textContent = 'Generating multi-page PDF…';

    try {
      const rendered = await this.generateForemanPdfBase64(foremanName);
      if (!rendered) throw new Error('Report card data could not be built.');

      const { foreman, model, pageCount, pageLabels, filename, pdfBase64, html } = rendered;
      if (sendBtn) sendBtn.innerHTML = '📧 Sending via Gmail…';
      if (statusEl) statusEl.textContent = `Sending ${pageCount}-page PDF to ${toVal}…`;

      const qualitySummary = (foreman.jhaQuality && foreman.jhaQuality.evaluatedWeeks > 0)
        ? `${foreman.jhaQuality.passRatePct}% clean (${foreman.jhaQuality.passedWeeks}/${foreman.jhaQuality.evaluatedWeeks} weeks · ${foreman.jhaQuality.failedWeeks} fail${foreman.jhaQuality.failedWeeks === 1 ? '' : 's'})`
        : '';

      const res = await window.syncEngine.executeNetworkRequest(syncUrl, 'POST', {
        action: 'sendForemanReportCardEmail',
        to: toVal,
        cc: ccVal,
        subject: subjectVal || `Mountain Power — ${model.period.shortLabel} Safety Report Card (${foreman.name})`,
        foremanName: foreman.name,
        firstName: foreman.name.split(' ')[0] || foreman.name,
        periodLabel: model.period.shortLabel,
        periodRange: model.period.displayRangeStr,
        filename,
        pageCount,
        pageLabels,
        gradeLetter: foreman.grade ? foreman.grade.letter : '',
        gradeScore: foreman.grade ? foreman.grade.score : null,
        gradeColor: foreman.grade ? foreman.grade.color : '#1d4ed8',
        jhaSummary: this._formatMetricSummaryForMessage(foreman.ytdJha, 'days'),
        qualitySummary,
        weeklySummary: this._formatMetricSummaryForMessage(foreman.ytdWeekly, 'weeks'),
        monthlySummary: this._formatMetricSummaryForMessage(foreman.ytdMonthly, 'months'),
        customNote: noteVal,
        pdfBase64,
        htmlContent: pdfBase64 ? '' : html
      }, 60000);

      if (res && (res.success || res.status === 'ok')) {
        this.recordReportSent(foreman.name, model.period, 'email', { to: toVal });
        const modal = document.getElementById('frc-email-report-modal');
        if (modal) modal.remove();
        this.renderWorkspace({ preservePage: true, reuseCache: true });
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast(`📧 Emailed ${pageCount}-page ${model.period.shortLabel} Report Card PDF to ${foreman.name} (${toVal})`, 'success');
        }
      } else {
        throw new Error((res && res.error) || 'Failed to send email via Apps Script.');
      }
    } catch (err) {
      console.error('[ForemanReportCard] sendEmailReportModal error:', err);
      if (statusEl) {
        statusEl.style.color = '#fca5a5';
        statusEl.textContent = `Error: ${err.message}`;
      }
      alert(`❌ Failed to email report card:\n\n${err.message}`);
    } finally {
      if (sendBtn && sendBtn.isConnected) {
        sendBtn.disabled = false;
        sendBtn.innerHTML = origBtnHtml;
      }
    }
  }
}

if (typeof window !== 'undefined') {
  window.ForemanReportCardEngine = ForemanReportCardEngine;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ForemanReportCardEngine };
}
