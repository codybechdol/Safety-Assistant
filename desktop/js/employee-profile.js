/**
 * employee-profile.js - Comprehensive Employee Profile, Assignments & Certifications Dossier Engine
 */

class EmployeeProfileEngine {
  constructor(db) {
    this.db = db;
    this.currentActiveTab = 'equipment'; // 'equipment' | 'certs' | 'history'
    this.currentEquipmentFilter = 'all'; // 'all' | 'gloves_sleeves' | 'blankets' | 'macks' | 'grounds' | 'hot_sticks' | 'hv_testers' | 'aed'
    this.currentEmployeeData = null;
    this.activeEditCert = null;
  }

  init() {
    // Escape key closes modals
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const editModal = document.getElementById('edit-cert-dates-modal');
        if (editModal && editModal.classList.contains('active')) {
          this.closeEditCertModal();
          return;
        }
        this.closeProfileModal();
      }
    });
  }

  /**
   * Flexible name normalization
   */
  normalizeName(name) {
    if (!name) return '';
    return String(name).toLowerCase()
      .replace(/\(.*?\)/g, '')
      .replace(/[^a-z0-9]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  normalizeNameCompact(name) {
    if (!name) return '';
    return String(name).toLowerCase()
      .replace(/\(.*?\)/g, '')
      .replace(/[^a-z0-9]/g, '')
      .trim();
  }

  static get FIRST_NAME_ALIAS_MAP() {
    if (this._aliasMap) return this._aliasMap;
    const groups = [
      ['zakary', 'zachary', 'zackary', 'zack', 'zach', 'zac'],
      ['michael', 'mike', 'mikey'],
      ['william', 'bill', 'billy', 'will', 'willy', 'liam'],
      ['robert', 'rob', 'robby', 'bobby', 'bob'],
      ['richard', 'rick', 'ricky', 'dick', 'rich'],
      ['james', 'jim', 'jimmy'],
      ['john', 'jon', 'johnny', 'jonny', 'jonathan'],
      ['joseph', 'joe', 'joey'],
      ['thomas', 'tom', 'tommy'],
      ['charles', 'charlie', 'chuck'],
      ['christopher', 'chris'],
      ['daniel', 'dan', 'danny'],
      ['matthew', 'matt'],
      ['anthony', 'tony'],
      ['donald', 'don', 'donny'],
      ['steven', 'stephen', 'steve'],
      ['andrew', 'andy', 'drew'],
      ['joshua', 'josh'],
      ['kenneth', 'ken', 'kenny'],
      ['brian', 'bryan'],
      ['edward', 'ed', 'eddie', 'ted', 'teddy'],
      ['ronald', 'ron', 'ronny'],
      ['timothy', 'tim', 'timmy'],
      ['jeffrey', 'jeff', 'geoffrey', 'geoff'],
      ['jacob', 'jake'],
      ['nicholas', 'nick', 'nicolas'],
      ['eric', 'erik'],
      ['larry', 'lawrence'],
      ['benjamin', 'ben', 'benny'],
      ['samuel', 'sam', 'sammy'],
      ['gregory', 'greg'],
      ['alexander', 'alex', 'alec'],
      ['patrick', 'pat'],
      ['frank', 'frankie', 'francis'],
      ['raymond', 'ray'],
      ['jack', 'jackson'],
      ['dennis', 'denny'],
      ['jerry', 'gerald'],
      ['tyler', 'ty'],
      ['aaron', 'aron'],
      ['nathan', 'nate', 'nathaniel'],
      ['douglas', 'doug'],
      ['peter', 'pete'],
      ['cody', 'kody', 'codie'],
      ['cory', 'kory', 'corey'],
      ['dustin', 'dusty'],
      ['mitchell', 'mitch'],
      ['cameron', 'cam'],
      ['bradley', 'brad'],
      ['clifford', 'clifton', 'cliff', 'clif'],
      ['phillip', 'philip', 'phil'],
      ['terry', 'terrence']
    ];
    const map = new Map();
    groups.forEach(g => {
      const canon = g[0];
      g.forEach(name => map.set(name, canon));
    });
    this._aliasMap = map;
    return this._aliasMap;
  }

  /**
   * Checks whether two first names are equivalent (aliases, nicknames, prefix stems, or small typo/edit distance)
   */
  areFirstNamesEquivalent(f1, f2) {
    if (!f1 || !f2) return false;
    if (f1 === f2) return true;
    const map = EmployeeProfileEngine.FIRST_NAME_ALIAS_MAP;
    const c1 = map.get(f1) || f1;
    const c2 = map.get(f2) || f2;
    if (c1 === c2) return true;
    if (f1.length >= 3 && f2.length >= 4 && (f2.startsWith(f1) || f1.startsWith(f2))) return true;
    if (f1.length >= 4 && f2.length >= 4) {
      const m = f1.length, n = f2.length;
      const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
      for (let i = 0; i <= m; i++) dp[i][0] = i;
      for (let j = 0; j <= n; j++) dp[0][j] = j;
      for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
          dp[i][j] = f1[i - 1] === f2[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
        }
      }
      if (dp[m][n] <= 2) return true;
    }
    return false;
  }

  /**
   * Matches employee name across different formats (e.g. "Darrell Swann" vs "Swann, Darrell" vs "Keenan O'Keefe" vs "O'Keefe, Keenan")
   * Also supports first-name aliases and spelling variations (e.g. "Zakary Farmer" vs "Zachary Farmer" vs "Zack Farmer")
   */
  isNameMatch(nameA, nameB) {
    if (!nameA || !nameB) return false;
    const normA = this.normalizeName(nameA);
    const normB = this.normalizeName(nameB);
    if (!normA || !normB) return false;

    if (normA === normB) return true;

    // Compact comparison (strips whitespace and punctuation, e.g. "keenanokeefe" === "keenanokeefe")
    const compA = this.normalizeNameCompact(nameA);
    const compB = this.normalizeNameCompact(nameB);
    if (compA && compB && compA === compB) return true;

    const wordsA = normA.split(' ').filter(w => w.length > 0);
    const wordsB = normB.split(' ').filter(w => w.length > 0);

    const cleanWordsA = wordsA.filter(w => !['jr', 'sr', 'ii', 'iii', 'iv'].includes(w));
    const cleanWordsB = wordsB.filter(w => !['jr', 'sr', 'ii', 'iii', 'iv'].includes(w));

    if (cleanWordsA.length > 0 && cleanWordsB.length > 0) {
      const setA = new Set(cleanWordsA);
      const setB = new Set(cleanWordsB);
      if (cleanWordsA.every(w => setB.has(w)) && cleanWordsB.every(w => setA.has(w))) {
        return true;
      }

      const [shorter, longer] = cleanWordsA.length <= cleanWordsB.length ? [cleanWordsA, cleanWordsB] : [cleanWordsB, cleanWordsA];
      const longerSet = new Set(longer);
      const majorWords = shorter.filter(w => w.length > 1);
      if (majorWords.length >= 2 && majorWords.every(w => longerSet.has(w))) {
        return true;
      }

      // First-name alias and spelling variation equivalence check when last names match
      const lastA = cleanWordsA[cleanWordsA.length - 1];
      const lastB = cleanWordsB[cleanWordsB.length - 1];
      if (lastA === lastB && lastA.length > 2) {
        const firstA = cleanWordsA[0];
        const firstB = cleanWordsB[0];
        if (this.areFirstNamesEquivalent(firstA, firstB)) {
          return true;
        }
      }

      // Check attendee list or multi-person string where shorter is [First, Last]
      if (shorter.length === 2 && longer.length > 2) {
        const sFirst = shorter[0];
        const sLast = shorter[1];
        if (longerSet.has(sLast) && sLast.length > 2) {
          if (longer.some(w => this.areFirstNamesEquivalent(sFirst, w))) {
            return true;
          }
        }
      }
    }

    if (cleanWordsA.length >= 2 && cleanWordsB.length >= 2) {
      const firstLastA = cleanWordsA[0] + cleanWordsA.slice(1).join('');
      const lastFirstA = cleanWordsA.slice(1).join('') + cleanWordsA[0];
      const lastFirstFullA = cleanWordsA[cleanWordsA.length - 1] + cleanWordsA.slice(0, -1).join('');
      const firstLastFullA = cleanWordsA.slice(0, -1).join('') + cleanWordsA[cleanWordsA.length - 1];

      const firstLastB = cleanWordsB[0] + cleanWordsB.slice(1).join('');
      const lastFirstB = cleanWordsB.slice(1).join('') + cleanWordsB[0];
      const lastFirstFullB = cleanWordsB[cleanWordsB.length - 1] + cleanWordsB.slice(0, -1).join('');
      const firstLastFullB = cleanWordsB.slice(0, -1).join('') + cleanWordsB[cleanWordsB.length - 1];

      const variantsA = [compA, firstLastA, lastFirstA, lastFirstFullA, firstLastFullA];
      const variantsB = [compB, firstLastB, lastFirstB, lastFirstFullB, firstLastFullB];

      for (const vA of variantsA) {
        if (variantsB.includes(vA)) return true;
      }
    }

    return false;
  }

  parseDate(val) {
    if (!val || val === 'N/A') return null;
    if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
    const s = String(val).trim();
    if (s.includes('/')) {
      const parts = s.split('/');
      if (parts.length === 3) {
        const m = parseInt(parts[0], 10) - 1;
        const d = parseInt(parts[1], 10);
        let y = parseInt(parts[2], 10);
        if (y < 100) y += 2000;
        const dt = new Date(y, m, d, 12, 0, 0);
        return isNaN(dt.getTime()) ? null : dt;
      }
    }
    if (s.includes('-')) {
      const parts = s.split('-');
      if (parts.length === 3) {
        const y = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10) - 1;
        const d = parseInt(parts[2], 10);
        const dt = new Date(y, m, d, 12, 0, 0);
        return isNaN(dt.getTime()) ? null : dt;
      }
    }
    const dt = new Date(s);
    return isNaN(dt.getTime()) ? null : dt;
  }

  getSignificantJobNumber(jobNum) {
    if (!jobNum) return '';
    const match = String(jobNum).trim().match(/^(\d{3}-\d{2})/);
    return match ? match[1] : String(jobNum).trim();
  }

  formatDateDisplay(d) {
    if (!d || !(d instanceof Date) || isNaN(d.getTime())) return '';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${mm}/${dd}/${yyyy}`;
  }

  formatDuration(days) {
    days = Math.max(0, Math.round(days || 0));
    if (days === 0) return '< 1 day';
    if (days === 1) return '1 day';
    if (days < 30) return `${days} days`;
    if (days < 365) {
      const mos = (days / 30.4375).toFixed(1);
      return `${days} days (~${mos} mos)`;
    }
    const yrs = (days / 365.25).toFixed(1);
    return `${days} days (~${yrs} yrs)`;
  }

  /**
   * Scans history tables to extract full assignment lifecycle for this employee with issue and return dates
   */
  extractEquipmentHistory(snap, displayName, assignedEquipment) {
    const historyDefs = [
      { key: 'gloves', title: 'Rubber Gloves', icon: '🧤', histKey: 'gloves_history' },
      { key: 'sleeves', title: 'Rubber Sleeves', icon: '🦾', histKey: 'sleeves_history' },
      { key: 'blankets', title: 'Rubber Blankets', icon: '🔲', histKey: 'blankets_history' },
      { key: 'macks', title: 'MACKs', icon: '🧱', histKey: 'macks_history' },
      { key: 'hv_testers', title: 'HV Testers', icon: '⚡', histKey: 'hv_testers_history' },
      { key: 'phasing_sets', title: 'Phasing Sets', icon: '⚡', histKey: 'phasing_sets_history' },
      { key: 'aed', title: 'AED Units', icon: '🏥', histKey: 'aed_history' },
      { key: 'grounds', title: 'Grounds', icon: '⚡', histKey: 'grounds_history' },
      { key: 'hot_sticks', title: 'Hot Sticks', icon: '🔴', histKey: 'hot_sticks_history' }
    ];

    const results = [];

    historyDefs.forEach(def => {
      const histTable = snap.tables[def.histKey];
      if (!histTable || !histTable.rows || histTable.rows.length === 0) return;

      const headers = histTable.headers || [];

      // Group rows by item number
      const itemMap = new Map(); // itemKey -> [row1, row2, ...]

      histTable.rows.forEach(r => {
        const itemNum = this.getItemNum(r, headers);
        if (!itemNum || itemNum === 'N/A') return;
        const normKey = String(itemNum).toLowerCase().trim();
        if (!itemMap.has(normKey)) {
          itemMap.set(normKey, []);
        }
        itemMap.get(normKey).push(r);
      });

      // Process each item chronologically
      itemMap.forEach((rows) => {
        // Sort oldest to newest
        const sorted = [...rows].sort((a, b) => {
          const dateA = this.parseDate(a['Date Assigned'] || a['Date'] || Object.values(a)[0]);
          const dateB = this.parseDate(b['Date Assigned'] || b['Date'] || Object.values(b)[0]);
          const tA = dateA ? dateA.getTime() : 0;
          const tB = dateB ? dateB.getTime() : 0;
          return tA - tB;
        });

        for (let i = 0; i < sorted.length; i++) {
          const row = sorted[i];
          const assignedTo = String(row['Assigned To'] || row['Employee Name'] || row['Employee'] || '').trim();

          if (this.isNameMatch(assignedTo, displayName)) {
            const itemNum = this.getItemNum(row, headers);
            const rawIssueDate = row['Date Assigned'] || row['Date'] || Object.values(row)[0] || '';
            const issueDateObj = this.parseDate(rawIssueDate);
            const issueDateStr = issueDateObj ? this.formatDateDisplay(issueDateObj) : String(rawIssueDate || 'N/A').trim();

            const size = String(row['Size'] || '').trim();
            const classVal = String(row['Class'] || '').trim();
            const kv = String(row['KV'] || '').trim();
            const model = String(row['Model'] || '').trim();
            const type = String(row['Type'] || '').trim();
            const length = String(row['Length'] || '').trim();
            const location = String(row['Location'] || '').trim();
            const notes = String(row['Notes'] || row['Note'] || '').trim();

            let specs = [];
            if (model) specs.push(`Model: ${model}`);
            if (type && type !== model) specs.push(`Type: ${type}`);
            if (size) specs.push(`Size: ${size}`);
            if (classVal) specs.push(`Class: ${classVal}`);
            if (kv) specs.push(`KV: ${kv}`);
            if (length) specs.push(`Len: ${length}`);

            let returnDateStr = '';
            let returnStatus = '';
            let isCurrent = false;
            let durationStr = '';

            const next = i < sorted.length - 1 ? sorted[i + 1] : null;

            if (next) {
              const rawReturnDate = next['Date Assigned'] || next['Date'] || Object.values(next)[0] || '';
              const returnDateObj = this.parseDate(rawReturnDate);
              returnDateStr = returnDateObj ? this.formatDateDisplay(returnDateObj) : String(rawReturnDate).trim();

              const nextAssigned = String(next['Assigned To'] || next['Employee Name'] || '').trim();
              const nextLoc = String(next['Location'] || '').trim();
              const nextNotes = String(next['Notes'] || '').trim();

              const nextAssignedLower = nextAssigned.toLowerCase();
              const nextLocLower = nextLoc.toLowerCase();

              if (nextAssignedLower.includes('shelf') || nextLocLower.includes('shelf')) {
                returnStatus = 'Returned to Shelf';
              } else if (nextAssignedLower.includes('test') || nextLocLower.includes('test')) {
                returnStatus = 'Sent to Testing';
              } else if (nextAssignedLower.includes('retir') || nextNotes.toLowerCase().includes('retir')) {
                returnStatus = 'Retired / Condemned';
              } else if (nextAssignedLower.includes('lost') || nextNotes.toLowerCase().includes('lost')) {
                returnStatus = 'Lost / Destroyed';
              } else if (nextAssigned) {
                returnStatus = `Reassigned to ${nextAssigned}`;
              } else {
                returnStatus = 'Returned';
              }

              if (issueDateObj && returnDateObj) {
                const days = Math.max(0, Math.round((returnDateObj.getTime() - issueDateObj.getTime()) / (1000 * 60 * 60 * 24)));
                durationStr = this.formatDuration(days);
              }
            } else {
              // This is the latest historical event for this item
              const rowAssignedLower = assignedTo.toLowerCase();
              const rowNotesLower = (notes || '').toLowerCase();
              const rowLocLower = (location || '').toLowerCase();
              const isTerminatedState = rowAssignedLower.includes('shelf') || rowLocLower.includes('shelf') ||
                                        rowAssignedLower.includes('test') || rowLocLower.includes('test') ||
                                        rowAssignedLower.includes('retir') || rowNotesLower.includes('retir') ||
                                        rowAssignedLower.includes('lost') || rowNotesLower.includes('lost');

              if (!isTerminatedState) {
                returnDateStr = 'Present';
                returnStatus = 'Currently Active';
                isCurrent = true;

                if (issueDateObj) {
                  const now = new Date();
                  const days = Math.max(0, Math.round((now.getTime() - issueDateObj.getTime()) / (1000 * 60 * 60 * 24)));
                  durationStr = this.formatDuration(days);
                }

                // Ensure item is present in assignedEquipment list so it appears in active section
                const alreadyInAssigned = assignedEquipment.some(ae => ae.histKey === def.histKey && ae.itemNum === itemNum);
                if (!alreadyInAssigned) {
                  const eslId = String(row['ESL ID'] || row['ESLID'] || '').trim();
                  let changeOutDate = String(row['Change Out Date'] || row['Changeout Date'] || row['Pad Expiration'] || '').trim();
                  const testDate = String(row['Test Date'] || row['Calibration Date'] || 'N/A').trim();
                  const itemStatus = String(row['Status'] || 'Assigned').trim();
                  const itemLoc = String(row['Location'] || location || '').trim();

                  if ((!changeOutDate || changeOutDate === 'N/A') && issueDateStr && issueDateStr !== 'N/A') {
                    if (window.inventoryManager && typeof window.inventoryManager.calculateChangeOutDate === 'function') {
                      const calc = window.inventoryManager.calculateChangeOutDate(
                        issueDateStr, itemLoc, displayName, def.key, { testDate: testDate !== 'N/A' ? testDate : '' }
                      );
                      if (calc && calc !== 'N/A') {
                        changeOutDate = calc;
                      }
                    }
                  }
                  if (!changeOutDate) changeOutDate = 'N/A';

                  assignedEquipment.push({
                    eqType: def.title,
                    eqIcon: def.icon,
                    eqKey: def.key,
                    histKey: def.histKey,
                    itemNum: itemNum,
                    eslId: eslId,
                    specs: specs.join(' · ') || 'Standard',
                    dateAssigned: issueDateStr,
                    changeOutDate: changeOutDate,
                    testDate: testDate,
                    status: itemStatus,
                    location: itemLoc
                  });
                }
              } else {
                returnDateStr = '—';
                returnStatus = 'Past Assignment';
                durationStr = '—';
              }
            }

            results.push({
              eqType: def.title,
              eqIcon: def.icon,
              eqKey: def.key,
              histKey: def.histKey,
              itemNum: itemNum,
              specs: specs.join(' · ') || 'Standard',
              issueDate: issueDateStr,
              issueTimestamp: issueDateObj ? issueDateObj.getTime() : 0,
              returnDate: returnDateStr,
              returnStatus: returnStatus,
              isCurrent: isCurrent,
              duration: durationStr || '—',
              location: location,
              notes: notes
            });
          }
        }
      });
    });

    // Sort all historical assignments newest issue date first
    results.sort((a, b) => b.issueTimestamp - a.issueTimestamp);

    // Prune any items from assignedEquipment that history confirms were returned / sent to testing / reassigned
    for (let j = assignedEquipment.length - 1; j >= 0; j--) {
      const ae = assignedEquipment[j];
      const matchingHist = results.find(h => h.histKey === ae.histKey && String(h.itemNum).toLowerCase().trim() === String(ae.itemNum).toLowerCase().trim());
      if (matchingHist && !matchingHist.isCurrent) {
        assignedEquipment.splice(j, 1);
      }
    }

    return results;
  }

  /**
   * Extracts the full, accurate item number / serial number from an inventory or history row
   */
  getItemNum(item, tableHeaders) {
    if (!item) return 'N/A';

    // 1. Try specific known column headers for item / serial identifier
    const knownKeys = [
      'HVT #', 'HVT#', 'HVT', 'HV Tester #', 'HV Tester',
      'PS #', 'PS#', 'Phasing Set #', 'Phasing Set',
      'Item #', 'Item#', 'Item', 'Items',
      'Glove #', 'Glove#', 'Glove', 'Gloves #', 'Gloves',
      'Sleeve #', 'Sleeve#', 'Sleeve', 'Sleeves #', 'Sleeves',
      'Blanket #', 'Blanket#', 'Blanket', 'Blankets #', 'Blankets',
      'MACK #', 'MACK#', 'MACK', 'MACKs #', 'MACKs',
      'Serial #', 'Serial#', 'Serial', 'Serial Number',
      'ESL ID', 'ESLID', 'ESL_ID', 'Tag #', 'Tag',
      'Ground #', 'Grounds #', 'Grounds', 'Ground',
      'Hot Stick #', 'Hot Stick', 'Hot Sticks'
    ];

    for (let k of knownKeys) {
      if (item[k] !== undefined && item[k] !== null && String(item[k]).trim() !== '') {
        const val = String(item[k]).trim();
        if (!this.isDateString(val)) {
          return val;
        }
      }
    }

    // 2. Check tableHeaders for column containing 'item' or '#' or 'serial' or 'hvt' or 'ps' (excluding dates/status/location/size/class)
    if (tableHeaders && tableHeaders.length > 0) {
      for (let h of tableHeaders) {
        const hl = String(h).toLowerCase();
        if (hl.includes('date') || hl.includes('status') || hl.includes('location') || hl.includes('assign') || hl.includes('note') || hl.includes('size') || hl.includes('class') || hl.includes('kv') || hl.includes('model') || hl.includes('length')) {
          continue;
        }
        if (hl.includes('item') || hl.includes('#') || hl.includes('serial') || hl.includes('hvt') || hl.includes('ps') || hl.includes('tag')) {
          if (item[h] !== undefined && item[h] !== null && String(item[h]).trim() !== '') {
            const val = String(item[h]).trim();
            if (!this.isDateString(val)) {
              return val;
            }
          }
        }
      }
    }

    // 3. Fallback: check other non-metadata keys
    for (let k of Object.keys(item)) {
      if (k.startsWith('_')) continue;
      const kl = k.toLowerCase();
      if (kl.includes('date') || kl.includes('assign') || kl.includes('time') || kl.includes('status') || kl.includes('location') || kl.includes('note') || kl.includes('spec') || kl.includes('name') || kl.includes('emp')) continue;
      const val = String(item[k]).trim();
      if (val && !this.isDateString(val)) {
        return val;
      }
    }

    return 'N/A';
  }

  /**
   * Extracts the certification / license name from an expiring certs row
   */
  getCertType(c, tableHeaders) {
    if (!c) return 'Certification';

    const knownKeys = [
      'Item Type', 'ItemType', 'Item_Type', 'Cert Type', 'CertType', 'Cert_Type',
      'Certification', 'Cert', 'License', 'Course', 'Qualification', 'Type'
    ];

    for (let k of knownKeys) {
      if (c[k] !== undefined && c[k] !== '') {
        const val = String(c[k]).trim();
        if (val) return val;
      }
    }

    // Check case-insensitively across non-metadata keys
    for (let k of Object.keys(c)) {
      if (k.startsWith('_')) continue;
      const kl = k.toLowerCase();
      if ((kl.includes('item') && kl.includes('type')) || kl.includes('cert') || kl.includes('license') || kl.includes('course') || kl === 'type') {
        const val = String(c[k]).trim();
        if (val) return val;
      }
    }

    // Try second column from table headers if available (Col B is usually Item Type in Expiring Certs)
    if (tableHeaders && tableHeaders.length > 1) {
      const secondCol = tableHeaders[1];
      if (secondCol && c[secondCol] !== undefined && c[secondCol] !== '') {
        const val = String(c[secondCol]).trim();
        if (val) return val;
      }
    }

    return 'General Cert';
  }

  /**
   * Returns a recognizable icon for a certification / license
   */
  getCertIcon(certType) {
    const ct = String(certType || '').toLowerCase();
    if (ct.includes('dl') || ct.includes('driver')) return '🪪';
    if (ct.includes('mec') || ct.includes('med') || ct.includes('physical')) return '🩺';
    if (ct.includes('cpr') || ct.includes('aed')) return '🫀';
    if (ct.includes('1st aid') || ct.includes('first aid')) return '🩹';
    if (ct.includes('crane')) return '🏗️';
    if (ct.includes('digger') || ct.includes('derrick')) return '🚜';
    if (ct.includes('bucket')) return '🚚';
    if (ct.includes('pole') || ct.includes('rescue')) return '🪜';
    if (ct.includes('osha')) return '🦺';
    if (ct.includes('harass') || ct.includes('hr')) return '🛡️';
    if (ct.includes('bnsf') || ct.includes('rail')) return '🚆';
    if (ct.includes('msha') || ct.includes('mine') || ct.includes('mining')) return '⛏️';
    if (ct.includes('heli') || ct.includes('eica')) return '🚁';
    if (ct.includes('flag') || ct.includes('traffic')) return '🚩';
    if (ct.includes('climb')) return '🧗';
    return '📜';
  }

  /**
   * Opens the Employee Profile & Certifications Modal
   */
  openProfileModal(employeeName, initialTab = 'equipment') {
    const modal = document.getElementById('employee-profile-modal');
    const body = document.getElementById('employee-profile-modal-body');
    const titleEl = document.getElementById('employee-profile-modal-title');
    if (!modal || !body) return;

    const snap = this.db.getSnapshot();
    if (!snap || !snap.tables) return;

    const profileData = this.compileProfileData(snap, employeeName);
    let targetTab = initialTab || 'equipment';
    if (targetTab === 'drug_tests') targetTab = 'history';
    this.currentActiveTab = targetTab;
    this.currentEquipmentFilter = 'all';
    this.currentEmployeeData = profileData;

    if (titleEl) {
      titleEl.innerHTML = `<span style="font-size: 18px;">👤</span> Employee Profile: <strong>${this.escapeHtml(profileData.displayName)}</strong>`;
    }

    this.renderModalContent(body);
    modal.classList.add('active');
  }

  compileProfileData(snap, employeeName) {
    if (!snap || !snap.tables) return null;
    const rawEmpName = String(employeeName || '').trim();
    if (!rawEmpName) return null;

    // 1. Locate Employee Record in Employees table, Previous Employees table, or Employee History table
    const empTable = snap.tables['employees'];
    let empRow = null;
    if (empTable && empTable.rows) {
      empRow = empTable.rows.find(r => {
        const rName = r['Name'] || r['Employee Name'] || r['Employee'] || r['Worker'] || '';
        return this.isNameMatch(rName, rawEmpName);
      });
    }

    const prevTable = snap.tables['previous_employees'] || snap.tables['previous_employee'] || snap.tables['past_employees'];
    let prevRow = null;
    if (!empRow && prevTable && prevTable.rows) {
      prevRow = prevTable.rows.find(r => {
        const rName = r['Name'] || r['Employee Name'] || r['Employee'] || r['Worker'] || Object.values(r)[0] || '';
        return this.isNameMatch(rName, rawEmpName);
      });
    }

    const histTable = snap.tables['employee_history'];
    let histRow = null;
    if (!empRow && !prevRow && histTable && histTable.rows) {
      histRow = histTable.rows.slice().reverse().find(r => {
        const rName = r['Employee Name'] || r['Name'] || r['Employee'] || r['Worker'] || Object.values(r)[1] || '';
        return this.isNameMatch(rName, rawEmpName);
      });
    }

    const primaryRow = empRow || prevRow || histRow;
    const displayName = primaryRow ? (primaryRow['Name'] || primaryRow['Employee Name'] || primaryRow['Worker'] || rawEmpName) : rawEmpName;
    const location = primaryRow ? (primaryRow['Location'] || (prevRow ? 'Previous Employee' : (histRow ? 'Previous Employee' : 'Unknown'))) : 'Unknown';
    const jobNumber = primaryRow ? (primaryRow['Job Number'] || primaryRow['Job #'] || 'N/A') : 'N/A';
    const secondaryJob = primaryRow ? (primaryRow['Secondary Job Number'] || '') : '';
    const role = primaryRow ? (primaryRow['Job Classification'] || primaryRow['Classification'] || primaryRow['Role'] || (prevRow ? 'Previous Employee' : (histRow ? 'Previous Employee' : 'Lineman'))) : 'Previous Employee';
    const phone = primaryRow ? (primaryRow['Phone Number'] || primaryRow['Phone'] || 'N/A') : 'N/A';
    const email = primaryRow ? (primaryRow['Email Address'] || primaryRow['Email'] || '') : '';
    const mpEmail = primaryRow ? (primaryRow['MP Email'] || '') : '';
    const notifEmail = primaryRow ? (primaryRow['Notification Emails'] || '') : '';
    const hireDate = primaryRow ? (primaryRow['Hire Date'] || primaryRow['Hire'] || '') : '';
    let status = primaryRow ? String(primaryRow['Status'] || '').trim() : '';
    if (!status || status.toLowerCase() === 'active') {
      const locLower = String(location || '').toLowerCase().trim();
      const jobLower = String(jobNumber || '').toLowerCase().trim();
      if (locLower.includes('(vacation)') || locLower === 'vacation') status = 'Vacation';
      else if (locLower.includes('(weeds)') || locLower === 'weeds' || jobLower === 'weeds') status = 'Weeds';
      else if (locLower.includes('(light duty)') || locLower === 'light duty') status = 'Light Duty';
      else if (locLower.includes('(leave)') || locLower === 'leave' || locLower.includes('fmla') || locLower.includes('military')) status = 'Leave';
      else if (locLower.includes('(medical)') || locLower === 'medical' || locLower.includes("worker's comp") || locLower.includes('(injury)')) status = 'Medical';
    }
    const parsedHire = this.parseDate(hireDate);
    const now = new Date();
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const isPending = parsedHire ? (parsedHire > todayEnd) : status.toLowerCase().includes('pending');
    if (!isPending && status.toLowerCase() === 'pending') {
      status = 'Active';
    }

    // 2. Scan ALL equipment sheets for items currently assigned to this employee
    const equipmentSheets = [
      { key: 'gloves', title: 'Rubber Gloves', icon: '🧤', histKey: 'gloves_history' },
      { key: 'sleeves', title: 'Rubber Sleeves', icon: '🦾', histKey: 'sleeves_history' },
      { key: 'blankets', title: 'Rubber Blankets', icon: '🔲', histKey: 'blankets_history' },
      { key: 'macks', title: 'MACKs (Equipotential)', icon: '🧱', histKey: 'macks_history' },
      { key: 'hv_testers', title: 'HV Testers', icon: '⚡', histKey: 'hv_testers_history' },
      { key: 'phasing_sets', title: 'Phasing Sets', icon: '⚡', histKey: 'phasing_sets_history' },
      { key: 'aed', title: 'AED Units', icon: '🏥', histKey: 'aed_history' },
      { key: 'grounds', title: 'Grounds', icon: '⚡', histKey: 'grounds_history' },
      { key: 'hot_sticks', title: 'Hot Sticks', icon: '🔴', histKey: 'hot_sticks_history' }
    ];

    const assignedEquipment = [];

    equipmentSheets.forEach(eq => {
      const t = snap.tables[eq.key];
      if (t && t.rows) {
        t.rows.forEach(item => {
          const assignedTo = String(item['Assigned To'] || item['Assigned'] || item['Holder'] || '').trim();
          if (this.isNameMatch(assignedTo, displayName) || this.isNameMatch(assignedTo, rawEmpName)) {
            const itemNum = this.getItemNum(item, t.headers);
            const eslId = String(item['ESL ID'] || '').trim();
            const size = String(item['Size'] || '').trim();
            const classVal = String(item['Class'] || '').trim();
            const kv = String(item['KV'] || '').trim();
            const model = String(item['Model'] || '').trim();
            const type = String(item['Type'] || '').trim();
            const length = String(item['Length'] || '').trim();
            const serial = String(item['Serial #'] || item['Serial'] || '').trim();
            let changeOutDate = String(item['Change Out Date'] || item['Changeout Date'] || item['Pad Expiration'] || '').trim();
            const dateAssigned = String(item['Date Assigned'] || item['Date'] || 'N/A').trim();
            const testDate = String(item['Test Date'] || item['Calibration Date'] || 'N/A').trim();
            const status = String(item['Status'] || 'Assigned').trim();
            const itemLoc = String(item['Location'] || location).trim();

            // Calculate Change Out Date if N/A or empty but Date Assigned / Test Date is present
            if ((!changeOutDate || changeOutDate === 'N/A') && (dateAssigned !== 'N/A' || testDate !== 'N/A')) {
              if (window.inventoryManager && typeof window.inventoryManager.calculateChangeOutDate === 'function') {
                const calc = window.inventoryManager.calculateChangeOutDate(
                  dateAssigned !== 'N/A' ? dateAssigned : testDate,
                  itemLoc,
                  assignedTo,
                  eq.key,
                  { testDate: testDate !== 'N/A' ? testDate : '' }
                );
                if (calc && calc !== 'N/A') {
                  changeOutDate = calc;
                }
              }
            }
            if (!changeOutDate) changeOutDate = 'N/A';

            let specs = [];
            if (model) specs.push(`Model: ${model}`);
            if (type && type !== model) specs.push(`Type: ${type}`);
            if (size) specs.push(`Size: ${size}`);
            if (classVal) specs.push(`Class: ${classVal}`);
            if (kv) specs.push(`KV: ${kv}`);
            if (length) specs.push(`Len: ${length}`);
            if (serial && serial !== itemNum) specs.push(`SN: ${serial}`);

            assignedEquipment.push({
              eqType: eq.title,
              eqIcon: eq.icon,
              eqKey: eq.key,
              histKey: eq.histKey,
              itemNum: itemNum,
              eslId: eslId,
              specs: specs.join(' · ') || 'Standard',
              dateAssigned: dateAssigned,
              changeOutDate: changeOutDate,
              testDate: testDate,
              status: status,
              location: itemLoc
            });
          }
        });
      }
    });

    // 3. Scan Expiring Certs table for this employee
    const certsTable = snap.tables['expiring_certs'] || snap.tables['certs'] || snap.tables['certifications'];
    const certifications = [];
    const matchedCerts = new Set();

    if (certsTable && certsTable.rows) {
      certsTable.rows.forEach(c => {
        const cEmp = String(c['Employee Name'] || c['Employee'] || c['Name'] || c['Worker'] || Object.values(c)[0] || '').trim();
        if (this.isNameMatch(cEmp, displayName) || this.isNameMatch(cEmp, rawEmpName)) {
          const certType = this.getCertType(c, certsTable.headers);
          const expDate = String(c['Expiration Date'] || c['Expiration'] || c['Change Out Date'] || 'N/A').trim();
          const testDate = String(c['Date Acquired'] || c['Acquired Date'] || c['Test Date'] || c['Issue Date'] || c['Issued Date'] || c['Date'] || 'N/A').trim();
          
          let daysLeft = null;
          const rawDays = String(c['Days Until Expiration'] || c['Days Left'] || c['Days'] || c['Days Remaining'] || '').trim();
          if (rawDays && rawDays !== 'N/A' && rawDays !== '—') {
            const parsed = parseFloat(rawDays);
            if (!isNaN(parsed)) daysLeft = parsed;
          }
          if (daysLeft === null && expDate && expDate !== 'N/A') {
            const d = this.parseDate(expDate);
            if (d && !isNaN(d.getTime())) {
              const diffMs = d.getTime() - new Date().setHours(0, 0, 0, 0);
              daysLeft = Math.round(diffMs / (1000 * 60 * 60 * 24));
            }
          }

          let status = String(c['Status'] || '').trim();
          if (!status || status === 'N/A') {
            if (daysLeft !== null) {
              if (daysLeft <= 0) status = 'Expired';
              else if (daysLeft <= 30) status = 'Critical';
              else if (daysLeft <= 60) status = 'Warning';
              else if (daysLeft <= 90) status = 'Upcoming';
              else status = 'OK';
            } else {
              status = 'No Date Set';
            }
          }

          const smsStatus = String(c['SMS'] || c['SMS Sent'] || c['SMS Status'] || '').trim();
          const notes = String(c['Notes'] || '').trim();

          matchedCerts.add(this.normalizeName(certType));

          certifications.push({
            rowIdx: c._rowIdx || null,
            rawRow: c,
            certType: certType,
            expDate: expDate,
            testDate: testDate,
            daysLeft: daysLeft,
            status: status,
            smsStatus: smsStatus,
            notes: notes
          });
        }
      });
    }

    // 3b. Align with Certification Requirements & Job Role Matrix (certs-config.js)
    const configuredCerts = (window.certsConfigEngine && Array.isArray(window.certsConfigEngine.certs))
      ? window.certsConfigEngine.certs
      : (window.certsConfigEngine && typeof window.certsConfigEngine.loadConfig === 'function' ? window.certsConfigEngine.loadConfig() : []);

    if (configuredCerts.length > 0) {
      // Enrich existing matched cert rows with their official label & configuration
      certifications.forEach(certObj => {
        const cNorm = this.normalizeName(certObj.certType);
        const cKey = String(certObj.certType).toLowerCase().trim();
        const conf = configuredCerts.find(cf => {
          const cfKey = String(cf.key || cf.name || '').toLowerCase().trim();
          const cfLabel = String(cf.label || '').toLowerCase().trim();
          return cfKey === cKey || cfLabel === cKey || this.normalizeName(cfKey) === cNorm || this.normalizeName(cfLabel) === cNorm;
        });
        if (conf) {
          certObj.label = conf.label || conf.name || conf.key;
          certObj.termMonths = conf.termMonths;
          certObj.isIssuedDate = !!conf.isIssuedDate;
          certObj.config = conf;
        } else {
          certObj.label = certObj.certType;
        }
      });

      // Ensure every cert defined in Requirements & Roles is represented for this employee
      configuredCerts.forEach(conf => {
        const cfKey = String(conf.key || conf.name || '').trim();
        const cfKeyLower = cfKey.toLowerCase();
        const cfNorm = this.normalizeName(cfKey);
        const cfLabelNorm = this.normalizeName(conf.label || '');

        const alreadyPresent = certifications.some(c => {
          const cTypeLower = String(c.certType || '').toLowerCase().trim();
          const cNorm = this.normalizeName(c.certType);
          return cTypeLower === cfKeyLower || cNorm === cfNorm || cNorm === cfLabelNorm;
        });

        if (!alreadyPresent) {
          const isRequired = (window.certsConfigEngine && typeof window.certsConfigEngine.isCertRequiredForEmployee === 'function')
            ? window.certsConfigEngine.isCertRequiredForEmployee(cfKey, role)
            : (conf.requirementScope === 'all');
          const isNonExp = conf.isIssuedDate || conf.termMonths === 0;

          certifications.push({
            rowIdx: null,
            rawRow: null,
            certType: cfKey,
            label: conf.label || cfKey,
            expDate: isNonExp ? 'N/A' : 'N/A',
            testDate: 'N/A',
            daysLeft: null,
            status: isRequired ? (isNonExp ? 'No Date Set' : 'Missing') : 'No Date Set',
            smsStatus: '',
            notes: '',
            isRequired: isRequired,
            termMonths: conf.termMonths,
            isIssuedDate: isNonExp,
            config: conf
          });
        }
      });

      // Sort certifications to follow the exact order in Requirements & Roles Matrix
      const orderMap = new Map();
      configuredCerts.forEach((cfg, idx) => {
        const k = String(cfg.key || cfg.name || '').toLowerCase().trim();
        const l = String(cfg.label || '').toLowerCase().trim();
        orderMap.set(k, idx);
        orderMap.set(l, idx);
      });

      certifications.sort((a, b) => {
        const aKey = String(a.certType || '').toLowerCase().trim();
        const bKey = String(b.certType || '').toLowerCase().trim();
        const aOrder = orderMap.has(aKey) ? orderMap.get(aKey) : 999;
        const bOrder = orderMap.has(bKey) ? orderMap.get(bKey) : 999;
        if (aOrder !== bOrder) return aOrder - bOrder;
        return (a.label || a.certType).localeCompare(b.label || b.certType);
      });
    }

    // 4. Scan Training Tracking for this employee / crew
    const trainingTable = snap.tables['training_tracking'];
    const rawTrainingList = [];
    if (trainingTable && trainingTable.rows) {
      trainingTable.rows.forEach(tr => {
        const lead = String(tr['Lead'] || tr['Crew Lead'] || tr['Foreman'] || '').trim();
        const crew = String(tr['Crew #'] || tr['Crew'] || tr['Job #'] || tr['Job Number'] || '').trim();
        const attendees = String(tr['Attendees'] || tr['Crew Members'] || '').trim();
        const month = String(tr['Month'] || tr['Scheduled Month'] || 'N/A').trim();
        const topic = String(tr['Topic'] || tr['Training Topic'] || tr['Training'] || 'Safety Training').trim();
        const status = String(tr['Status'] || tr['Training Status'] || 'Scheduled').trim();
        const hours = String(tr['Hours'] || '1.0').trim();
        const completionDate = String(tr['Completion Date'] || tr['Date Completed'] || tr['Date'] || '').trim();
        const trainer = String(tr['Trainer'] || tr['Instructor'] || '').trim();
        const notes = String(tr['Notes'] || tr['Comments'] || '').trim();

        const isLeadMatch = this.isNameMatch(lead, displayName) || this.isNameMatch(lead, rawEmpName);
        const isAttendeeMatch = attendees && (this.isNameMatch(attendees, displayName) || this.isNameMatch(attendees, rawEmpName));
        const isCrewMatch = jobNumber && jobNumber !== 'N/A' && (crew === jobNumber || this.getSignificantJobNumber(crew) === this.getSignificantJobNumber(jobNumber));

        if (isLeadMatch || isAttendeeMatch || isCrewMatch) {
          const hasAttendeeList = attendees && attendees.length > 3 && attendees.toLowerCase() !== 'n/a' && attendees.toLowerCase() !== 'all';
          const attended = isAttendeeMatch || isLeadMatch || (!hasAttendeeList && isCrewMatch);

          rawTrainingList.push({
            month,
            topic,
            crew,
            lead,
            status,
            hours,
            completionDate,
            trainer,
            notes,
            attended,
            isAttendeeMatch: Boolean(isAttendeeMatch),
            isLeadMatch: Boolean(isLeadMatch)
          });
        }
      });
    }

    // Deduplicate and resolve true completion dates across crew transfers
    // For each training topic:
    // 1. If completed with an attendee match, that original completion is preserved.
    // 2. If completed on multiple crews, the EARLIEST completion date is preserved.
    // 3. If a topic was already completed, omit pending/makeup records for that topic.
    const trainingList = [];
    const coreTopicKey = (t) => {
      return String(t || '')
        .replace(/^(?:january|february|march|april|may|june|july|august|september|october|november|december)\s*:\s*/i, '')
        .replace(/^(?:q[1-4]|1st|2nd|3rd|4th)\s*quarter\s*:\s*/i, '')
        .trim().toLowerCase();
    };

    const completedByTopic = new Map();
    rawTrainingList.forEach(tr => {
      const isComp = tr.status.toLowerCase().includes('comp') || Boolean(tr.completionDate);
      if (isComp && tr.attended !== false) {
        const k = coreTopicKey(tr.topic);
        const existing = completedByTopic.get(k);
        if (!existing) {
          completedByTopic.set(k, tr);
        } else {
          // Compare dates: keep the earliest completion date (the employee's original training completion)
          const d1 = this.parseDate(existing.completionDate);
          const d2 = this.parseDate(tr.completionDate);
          if (d2 && d1 && d2.getTime() < d1.getTime()) {
            completedByTopic.set(k, tr);
          } else if (tr.isAttendeeMatch && !existing.isAttendeeMatch) {
            completedByTopic.set(k, tr);
          }
        }
      }
    });

    // Add completed records first
    const addedCompletedTopics = new Set();
    for (const [k, tr] of completedByTopic.entries()) {
      trainingList.push(tr);
      addedCompletedTopics.add(k);
    }

    // Add pending records only if the employee has NOT already completed that core topic
    rawTrainingList.forEach(tr => {
      const isComp = tr.status.toLowerCase().includes('comp') || Boolean(tr.completionDate);
      if (!isComp) {
        const k = coreTopicKey(tr.topic);
        if (!addedCompletedTopics.has(k)) {
          const alreadyPending = trainingList.some(item => coreTopicKey(item.topic) === k && !item.status.toLowerCase().includes('comp'));
          if (!alreadyPending) {
            trainingList.push(tr);
          }
        }
      }
    });

    // 5. Scan Employee History & Certifications for Career Milestones
    const historyTable = snap.tables['employee_history'];
    const employeeHistory = [];

    // A. Lifecycle events from Employee History
    if (historyTable && historyTable.rows) {
      historyTable.rows.forEach(h => {
        const hName = String(h['Employee Name'] || h['Name'] || h['Employee'] || h['Worker'] || Object.values(h)[1] || '').trim();
        if (this.isNameMatch(hName, displayName) || this.isNameMatch(hName, rawEmpName)) {
          const rawEvent = String(h['Event'] || h['Event Type'] || h['Action'] || '').trim();
          const rawDetails = String(h['Details'] || h['Notes'] || h['Description'] || h['Last Day Reason'] || '').trim();
          const rawLoc = String(h['Location'] || '').trim();
          const rawJob = String(h['Job Number'] || h['Job #'] || '').trim();
          const dateStr = String(h['Date'] || h['Date Changed'] || 'N/A').trim();

          const eventLower = rawEvent.toLowerCase();
          const detailsLower = rawDetails.toLowerCase();

          // 1. Exclude future cert expirations from timeline (visible in Certifications tab)
          if (eventLower.includes('cert expiration tracked') || detailsLower.includes('cert expiration tracked')) {
            return;
          }

          // 2. Exclude intra-crew position changes (e.g. 021-27.2 -> 021-27.3)
          // Users do not want intra-crew suffix changes tracked, only base job changes (###-##)
          const jobChangeMatch = (rawEvent + ' ' + rawDetails).match(/Job\s*#?:\s*([0-9]{3}-[0-9]{2}(?:\.[0-9]+)?)\s*[→\->]+\s*([0-9]{3}-[0-9]{2}(?:\.[0-9]+)?)/i);
          if (jobChangeMatch) {
            const sigOld = this.getSignificantJobNumber(jobChangeMatch[1]);
            const sigNew = this.getSignificantJobNumber(jobChangeMatch[2]);
            if (sigOld && sigNew && sigOld.toLowerCase() === sigNew.toLowerCase()) {
              return;
            }
          }

          const isHire = eventLower.includes('new hire') || (eventLower.includes('hire') && !eventLower.includes('rehire')) || eventLower.includes('new employee');
          const isRehire = eventLower.includes('rehire');
          const isTerm = eventLower.includes('term') || eventLower.includes('quit') || eventLower.includes('departure') || eventLower.includes('layoff') || eventLower.includes('archive') || eventLower.includes('previous');
          const isRole = eventLower.includes('role') || eventLower.includes('promotion') || eventLower.includes('class');
          const isLocEvent = eventLower.includes('location') || eventLower.includes('rezone') || eventLower.includes('transfer');
          const detailsHasLoc = detailsLower.includes('location') || detailsLower.includes('rezone') || detailsLower.includes('moved to') || detailsLower.includes('transfer') || detailsLower.includes('changed from');
          const isCertEvent = eventLower.includes('cert') || eventLower.includes('cpr') || eventLower.includes('first aid') || eventLower.includes('osha') || eventLower.includes('crane') || eventLower.includes('license') || eventLower.includes('medical');
          const detailsHasCert = detailsLower.includes('cert') || detailsLower.includes('cpr') || detailsLower.includes('first aid') || detailsLower.includes('osha') || detailsLower.includes('crane') || detailsLower.includes('license') || detailsLower.includes('medical');
          const isDrugTestEvent = eventLower.includes('drug') || eventLower.includes('alcohol') || eventLower.includes('dot test');

          if (isHire) {
            employeeHistory.push({
              type: 'hire',
              date: dateStr,
              event: '🎉 New Hire',
              details: rawDetails || `Hired at ${rawLoc || location || 'Helena'}${rawJob || jobNumber ? ` (Job ${rawJob || jobNumber})` : ''}`,
              location: rawLoc,
              job: rawJob
            });
          } else if (isRehire) {
            employeeHistory.push({
              type: 'rehire',
              date: dateStr,
              event: '🔄 Rehired',
              details: rawDetails || `Rehired at ${rawLoc || location || 'Helena'}${rawJob || jobNumber ? ` (Job ${rawJob || jobNumber})` : ''}`,
              location: rawLoc,
              job: rawJob
            });
          } else if (isTerm) {
            const isSchedDep = eventLower.includes('scheduled');
            employeeHistory.push({
              type: 'term',
              date: dateStr,
              event: isSchedDep ? '📅 Scheduled Departure' : '🚪 Departure / Termination',
              details: rawDetails || (isSchedDep ? `Scheduled departure recorded` : `Separated from employment`),
              location: rawLoc,
              job: rawJob
            });
          } else if (isRole) {
            employeeHistory.push({
              type: 'role',
              date: dateStr,
              event: '⭐ Role & Classification Change',
              details: rawDetails || `Role updated`,
              location: rawLoc,
              job: rawJob
            });
          } else if (isLocEvent || (eventLower.includes('change') && detailsHasLoc)) {
            let locDetails = rawDetails;
            if (rawDetails.includes('Location:')) {
              const match = rawDetails.match(/Location:\s*([^;,\n]+)/i);
              if (match) locDetails = `Location: ${match[1].trim()}`;
            } else if (rawDetails.includes('Changed from')) {
              locDetails = rawDetails;
            } else if (rawLoc) {
              locDetails = `Location: ${rawLoc}${rawJob ? ` (Job ${rawJob})` : ''}`;
            }

            employeeHistory.push({
              type: 'location',
              date: dateStr,
              event: '📍 Location Change',
              details: locDetails || `Location: ${rawLoc || 'Updated'}`,
              location: rawLoc,
              job: rawJob
            });
          } else if (isDrugTestEvent) {
            employeeHistory.push({
              type: 'drug_test',
              date: dateStr,
              event: '🧪 DOT Drug Test Completed',
              details: rawDetails || 'DOT Testing record logged',
              location: rawLoc || location || 'Helena',
              job: rawJob || jobNumber || 'N/A'
            });
          } else if (isCertEvent || detailsHasCert) {
            employeeHistory.push({
              type: 'cert',
              date: dateStr,
              event: rawEvent.startsWith('📜') ? rawEvent : `📜 ${rawEvent}`,
              details: rawDetails || 'Certification updated',
              location: rawLoc,
              job: rawJob
            });
          } else {
            employeeHistory.push({
              type: 'general',
              date: dateStr,
              event: rawEvent ? (rawEvent.startsWith('📋') ? rawEvent : `📋 ${rawEvent}`) : '📋 Career Milestone',
              details: rawDetails || (rawLoc ? `Recorded for ${rawLoc}` : 'Career event logged'),
              location: rawLoc,
              job: rawJob
            });
          }
        }
      });
    }

    // A2. Lifecycle events from Previous Employees table
    const prevSheetTable = snap.tables['previous_employees'] || snap.tables['previous_employee'] || snap.tables['past_employees'];
    if (prevSheetTable && prevSheetTable.rows) {
      prevSheetTable.rows.forEach(p => {
        const pName = String(p['Employee Name'] || p['Name'] || p['Employee'] || p['Worker'] || Object.values(p)[0] || '').trim();
        if (this.isNameMatch(pName, displayName) || this.isNameMatch(pName, rawEmpName)) {
          const lastDay = String(p['Last Day'] || p['Term Date'] || p['Date'] || '').trim();
          const reason = String(p['Last Day Reason'] || p['Reason'] || p['Notes'] || 'Departed').trim();
          const loc = String(p['Location'] || '').trim();
          const job = String(p['Job Number'] || p['Job #'] || '').trim();
          const roleVal = String(p['Job Classification'] || p['Classification'] || p['Role'] || '').trim();
          const hireVal = String(p['Hire Date'] || p['Hire'] || '').trim();

          if (lastDay && lastDay !== 'N/A') {
            const hasTerm = employeeHistory.some(e => e.type === 'term');
            if (!hasTerm) {
              employeeHistory.push({
                type: 'term',
                date: lastDay,
                event: '🚪 Departure / Termination',
                details: reason || 'Previous Employee',
                location: loc || location,
                job: job || jobNumber
              });
            }
          }

          if (hireVal && hireVal !== 'N/A') {
            const hasHire = employeeHistory.some(e => e.type === 'hire');
            if (!hasHire) {
              employeeHistory.push({
                type: 'hire',
                date: hireVal,
                event: '🎉 New Hire / Start Date',
                details: `Hired as ${roleVal || 'Lineworker'}${loc ? ` at ${loc}` : ''}${job ? ` (Job ${job})` : ''}`,
                location: loc || location,
                job: job || jobNumber
              });
            }
          }
        }
      });
    }

    // Synthesize Hire Milestone from Employees table Hire Date if not already logged in history
    if (hireDate && hireDate !== 'N/A') {
      const hasHireInHistory = employeeHistory.some(e => e.type === 'hire' || e.type === 'rehire');
      if (!hasHireInHistory) {
        employeeHistory.push({
          type: 'hire',
          date: hireDate,
          event: '🎉 New Hire / Start Date',
          details: `Hired as ${role || 'Lineworker'} at ${location || 'Helena'}${jobNumber ? ` (Job ${jobNumber})` : ''}`,
          location: location,
          job: jobNumber
        });
      }
    }

    // B. Cert Updates from Certifications List:
    // Future expiring certs are excluded from the timeline per user preference (visible in Certifications & Matrix tab).
    // Only historical certifications with an explicit past test/acquired date are included.
    if (certifications && certifications.length > 0) {
      certifications.forEach(c => {
        const certName = c.certType || 'Certification';
        const dateUpdated = (c.testDate && c.testDate !== 'N/A' && c.testDate !== 'No Date Set') ? c.testDate : null;
        if (dateUpdated) {
          const testDateObj = this.parseDate(dateUpdated);
          const now = new Date();
          if (testDateObj && testDateObj.getTime() <= now.getTime()) {
            const isDup = employeeHistory.some(e => e.type === 'cert' && e.date === dateUpdated && e.details.toLowerCase().includes(certName.toLowerCase()));
            if (!isDup) {
              employeeHistory.push({
                type: 'cert',
                date: dateUpdated,
                event: `📜 Cert Acquired / Renewed: ${certName}`,
                details: `Acquired / Renewed: ${dateUpdated}${c.expDate && c.expDate !== 'N/A' && c.expDate !== 'No Date Set' ? ' · Expires: ' + c.expDate : ''}`,
                location: location,
                job: jobNumber
              });
            }
          }
        }
      });
    }

    // C. Baseline Career Milestone Fallback for Former / Departing Employees if no departure milestone was logged
    if (primaryRow) {
      const hasTermInHistory = employeeHistory.some(e => e.type === 'term');
      const primaryLastDay = String(primaryRow['Last Day'] || primaryRow['Term Date'] || '').trim();
      const primaryLastReason = String(primaryRow['Last Day Reason'] || primaryRow['Reason'] || '').trim();
      const isPrimaryPrev = Boolean(
        prevRow ||
        String(location || '').toLowerCase().includes('previous') ||
        String(primaryRow['Status'] || '').toLowerCase().includes('prev')
      );

      if (!hasTermInHistory && (isPrimaryPrev || primaryLastDay)) {
        const lastReason = primaryLastReason || (prevRow ? (prevRow['Last Day Reason'] || prevRow['Reason'] || prevRow['Notes'] || 'Separated') : 'Previous Employee Archive');
        const lastDate = primaryLastDay || (prevRow ? (prevRow['Last Day'] || prevRow['Date'] || '') : '');
        const parsedLast = lastDate ? this.parseDate(lastDate) : null;
        const isFutureScheduled = Boolean(!isPrimaryPrev && parsedLast && parsedLast.getTime() > todayEnd.getTime());
        employeeHistory.push({
          type: 'term',
          date: lastDate || 'Archive Record',
          event: isFutureScheduled ? '📅 Scheduled Departure' : '🚪 Departure / Termination',
          details: isFutureScheduled
            ? `Scheduled Last Day: ${lastDate} (${lastReason || 'Quit'})`
            : `Status: Previous Employee · ${lastReason}`,
          location: location || 'Helena',
          job: jobNumber || 'N/A'
        });
      }

      if (employeeHistory.length === 0 && hireDate) {
        employeeHistory.push({
          type: 'hire',
          date: hireDate,
          event: '🎉 Employment Record',
          details: `Role: ${role || 'Lineman'} · Location: ${location || 'Helena'}`,
          location: location || 'Helena',
          job: jobNumber || 'N/A'
        });
      }
    }

    // 5b. Scan DOT Drug Tests for Completed and Scheduled tests
    const drugTestsTable = snap.tables['dot_drug_tests'];
    const completedDrugTests = [];
    const scheduledDrugTests = [];
    const allDrugTests = [];

    if (drugTestsTable && drugTestsTable.rows) {
      drugTestsTable.rows.forEach((r, idx) => {
        const empName = String(r['Employee Name'] || r['Name'] || r[1] || '').trim();
        if (!empName) return;
        if (this.isNameMatch(empName, displayName) || this.isNameMatch(empName, rawEmpName)) {
          const quarter = String(r['Quarter'] || r[0] || '').trim();
          const testType = String(r['Test Type'] || r[5] || 'Drug Only').trim();
          const classification = String(r['Classification'] || r[6] || 'FMCSA').trim();
          const collectionType = String(r['Collection Type'] || r[7] || 'Clinic Visit').trim();
          const clinicName = String(r['Clinic Name'] || r[8] || '').trim();
          const clinicCity = String(r['Clinic City / State'] || r[9] || '').trim();
          const schedDate = String(r['Scheduled Date'] || r[11] || '').trim();
          const schedTime = String(r['Scheduled Time'] || r[12] || '').trim();
          const meetingAddr = String(r['Meeting / Collection Address'] || r[13] || '').trim();
          const status = String(r['Status'] || r['Test Status'] || r[14] || '').trim();
          const dateCompleted = String(r['Date Completed'] || r['Date Done'] || r['Done'] || r['Completed Date'] || r[15] || '').trim();
          const paperworkNotes = String(r['Paperwork / Kit Notes'] || r[16] || '').trim();
          const notes = String(r['Notes'] || r[17] || '').trim();

          const isCompleted = status.toLowerCase() === 'completed' || status.toLowerCase() === 'done' || (dateCompleted && dateCompleted !== 'N/A' && dateCompleted !== '');

          const testObj = {
            id: `dt_${idx + 1}`,
            quarter,
            empName,
            testType,
            classification,
            collectionType,
            clinicName,
            clinicCity,
            schedDate,
            schedTime,
            meetingAddr,
            status,
            dateCompleted,
            paperworkNotes,
            notes,
            isCompleted
          };

          allDrugTests.push(testObj);

          if (testObj.isCompleted) {
            completedDrugTests.push(testObj);

            // Add or enrich Milestone in Career History
            const effectiveDate = dateCompleted || schedDate || 'Completed';
            const clinicDesc = collectionType === 'Mobile Collector' 
              ? (clinicName ? `Mobile (${clinicName})` : 'Mobile Collector') 
              : (clinicName || 'Clinic Visit');
            const locDesc = clinicCity || location || 'Helena';
            const richDetails = [quarter, `${testType} (${classification})`, clinicDesc, meetingAddr ? `@ ${meetingAddr}` : '', notes].filter(Boolean).join(' · ');

            const drugMilestone = {
              type: 'drug_test',
              date: effectiveDate,
              event: '🧪 DOT Drug Test Completed',
              details: richDetails,
              location: locDesc,
              job: jobNumber || 'N/A'
            };

            const dupIdx = employeeHistory.findIndex(e => e.type === 'drug_test' && (
              (e.date && effectiveDate && e.date === effectiveDate) ||
              (quarter && e.details && e.details.includes(quarter))
            ));

            if (dupIdx !== -1) {
              employeeHistory[dupIdx] = drugMilestone;
            } else {
              employeeHistory.push(drugMilestone);
            }
          } else if (status.toLowerCase() === 'scheduled' || schedDate) {
            scheduledDrugTests.push(testObj);

            // Add Scheduled appointment into Career History
            const clinicDesc = collectionType === 'Mobile Collector' 
              ? (clinicName ? `Mobile (${clinicName})` : 'Mobile Collector') 
              : (clinicName || 'Clinic Visit');
            const locDesc = clinicCity || location || 'Helena';
            const richDetails = [quarter, `${testType} (${classification})`, clinicDesc, meetingAddr ? `@ ${meetingAddr}` : '', notes].filter(Boolean).join(' · ');

            const scheduledMilestone = {
              type: 'drug_test',
              date: schedDate || 'Scheduled',
              event: '🗓️ DOT Drug Test Scheduled',
              details: richDetails,
              location: locDesc,
              job: jobNumber || 'N/A'
            };

            const dupIdx = employeeHistory.findIndex(e => e.type === 'drug_test' && (
              (e.date && schedDate && e.date === schedDate) ||
              (quarter && e.details && e.details.includes(quarter))
            ));

            if (dupIdx !== -1) {
              employeeHistory[dupIdx] = scheduledMilestone;
            } else {
              employeeHistory.push(scheduledMilestone);
            }
          }
        }
      });
    }

    // 5c. Add Completed Training Modules into Career Milestones timeline
    if (trainingList && trainingList.length > 0) {
      trainingList.forEach(trObj => {
        const isComplete = trObj.status.toLowerCase().includes('comp') || (trObj.completionDate && trObj.completionDate !== 'N/A' && trObj.completionDate !== '');
        if (isComplete && trObj.attended !== false) {
          const trainDate = trObj.completionDate || trObj.month || 'Completed';
          const coreTopic = String(trObj.topic || '')
            .replace(/^(?:january|february|march|april|may|june|july|august|september|october|november|december)\s*:\s*/i, '')
            .trim().toLowerCase();

          const isDup = employeeHistory.some(e => e.type === 'training' && (
            e.event.toLowerCase().includes(coreTopic) ||
            coreTopic.includes(e.event.toLowerCase().replace('🎓 training completed: ', ''))
          ));

          if (!isDup) {
            const trainDetails = [
              trObj.month && trObj.month !== 'N/A' ? `Month: ${trObj.month}` : '',
              trObj.crew ? `Crew: ${trObj.crew}` : '',
              trObj.lead ? `Foreman: ${trObj.lead}` : '',
              trObj.hours ? `${trObj.hours} hrs` : '',
              trObj.trainer ? `Trainer: ${trObj.trainer}` : '',
              trObj.completionDate ? `Date: ${trObj.completionDate}` : '',
              trObj.notes || ''
            ].filter(Boolean).join(' · ');

            employeeHistory.push({
              type: 'training',
              date: trainDate,
              event: `🎓 Training Completed: ${trObj.topic}`,
              details: trainDetails || 'Completed safety training module',
              location: location || 'Helena',
              job: trObj.crew || jobNumber || 'N/A'
            });
          }
        }
      });
    }

    // Sort Milestones chronologically (most recent first)
    employeeHistory.sort((a, b) => {
      const dA = this.parseDate(a.date);
      const dB = this.parseDate(b.date);
      if (dA && dB && !isNaN(dA.getTime()) && !isNaN(dB.getTime())) {
        return dB.getTime() - dA.getTime();
      }
      if (dA && !isNaN(dA.getTime())) return -1;
      if (dB && !isNaN(dB.getTime())) return 1;
      return 0;
    });

    // 6. Scan Equipment History for complete assignment and return lifecycle
    const equipmentHistory = this.extractEquipmentHistory(snap, displayName, assignedEquipment);

    // Store state for tab switching
    return {
      displayName,
      location,
      jobNumber,
      secondaryJob,
      role,
      phone,
      email,
      mpEmail,
      notifEmail,
      hireDate,
      status,
      isPending,
      gloveSize: primaryRow ? (primaryRow['Glove Size'] || primaryRow['Glove'] || '') : '',
      sleeveSize: primaryRow ? (primaryRow['Sleeve Size'] || primaryRow['Sleeve'] || '') : '',
      alternateNames: primaryRow ? (primaryRow['Alternate Names'] || primaryRow['Aliases'] || '') : '',
      assignedEquipment,
      equipmentHistory,
      certifications,
      trainingList,
      employeeHistory,
      completedDrugTests,
      scheduledDrugTests,
      allDrugTests
    };
  }

  closeProfileModal() {
    const modal = document.getElementById('employee-profile-modal');
    if (modal) modal.classList.remove('active');
  }

  setTab(tabKey) {
    this.currentActiveTab = tabKey;
    const body = document.getElementById('employee-profile-modal-body');
    if (body && this.currentEmployeeData) {
      this.renderModalContent(body);
    }
  }

  /**
   * Renders the complete profile modal UI
   */
  renderModalContent(container) {
    const data = this.currentEmployeeData;
    if (!data) return;

    // Calculate quick stats
    const totalEquipment = data.assignedEquipment.length;
    const okCerts = data.certifications.filter(c => c.status.toLowerCase() === 'ok').length;
    const warnCerts = data.certifications.filter(c => ['warning', 'upcoming', 'critical'].includes(c.status.toLowerCase())).length;
    const expCerts = data.certifications.filter(c => ['expired', 'missing'].includes(c.status.toLowerCase())).length;
    const totalCerts = data.certifications.length;

    // Find earliest upcoming due date
    let earliestDueDate = 'None pending';
    let earliestTime = Infinity;

    data.assignedEquipment.forEach(eq => {
      const parsed = this.parseDate(eq.changeOutDate);
      if (parsed && parsed.getTime() < earliestTime) {
        earliestTime = parsed.getTime();
        earliestDueDate = `${eq.eqIcon} ${eq.eqType}: ${eq.changeOutDate}`;
      }
    });

    data.certifications.forEach(c => {
      const parsed = this.parseDate(c.expDate);
      if (parsed && parsed.getTime() < earliestTime) {
        earliestTime = parsed.getTime();
        earliestDueDate = `${this.getCertIcon(c.certType)} ${c.certType}: ${c.expDate}`;
      }
    });

    let html = `
      <!-- Employee Profile Header Card -->
      <div style="background-color: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 10px; padding: 18px; margin-bottom: 20px;">
        <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 14px; margin-bottom: 14px;">
          
          <div style="display: flex; align-items: center; gap: 14px;">
            <div style="width: 52px; height: 52px; border-radius: 50%; background: linear-gradient(135deg, #3b82f6 0%, #1e40af 100%); display: flex; align-items: center; justify-content: center; font-size: 26px; box-shadow: 0 4px 10px rgba(59, 130, 246, 0.3);">
              👤
            </div>
            <div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <h2 style="font-size: 20px; font-weight: 800; color: var(--text-primary); margin: 0;">${this.escapeHtml(data.displayName)}</h2>
                <span class="brand-badge" style="background: rgba(99, 102, 241, 0.2); color: #a5b4fc; border: 1px solid rgba(99, 102, 241, 0.4); font-size: 11px; font-weight: 700;">
                  ⚡ ${this.escapeHtml(data.role)}
                </span>
                <span class="brand-badge" style="background: rgba(139, 92, 246, 0.2); color: #c4b5fd; border: 1px solid rgba(139, 92, 246, 0.4); font-size: 11px; font-weight: 700;">
                  📍 ${this.escapeHtml(data.location)}
                </span>
                ${data.status ? (() => {
                  const sLower = data.status.toLowerCase();
                  let bg = 'rgba(16, 185, 129, 0.2)';
                  let color = '#6ee7b7';
                  let icon = '🟢';
                  if (sLower.includes('vacat')) {
                    bg = 'rgba(245, 158, 11, 0.2)';
                    color = '#fcd34d';
                    icon = '🏖️';
                  } else if (sLower.includes('weeds')) {
                    bg = 'rgba(132, 204, 22, 0.2)';
                    color = '#a3e635';
                    icon = '🌾';
                  } else if (sLower.includes('light')) {
                    bg = 'rgba(168, 85, 247, 0.2)';
                    color = '#d8b4fe';
                    icon = '🩺';
                  } else if (sLower.includes('leave') || sLower.includes('fmla')) {
                    bg = 'rgba(59, 130, 246, 0.2)';
                    color = '#93c5fd';
                    icon = '🌴';
                  } else if (sLower.includes('medical') || sLower.includes('injury')) {
                    bg = 'rgba(244, 114, 182, 0.2)';
                    color = '#fbcfe8';
                    icon = '🏥';
                  } else if (sLower.includes('prev') || sLower.includes('term') || sLower.includes('quit')) {
                    bg = 'rgba(107, 114, 128, 0.2)';
                    color = '#9ca3af';
                    icon = '🚪';
                  } else if (sLower.includes('pend')) {
                    bg = 'rgba(245, 158, 11, 0.2)';
                    color = '#fde68a';
                    icon = '⏳';
                  }
                  return `
                    <span class="brand-badge" style="background: ${bg}; color: ${color}; border: 1px solid currentColor; font-size: 11px; font-weight: 700;">
                      ${icon} ${this.escapeHtml(data.status)}
                    </span>
                  `;
                })() : ''}
                <span class="brand-badge" style="background: rgba(59, 130, 246, 0.2); color: #93c5fd; border: 1px solid rgba(59, 130, 246, 0.4); font-size: 11px; font-weight: 700; font-family: monospace;">
                  🔢 Crew ${this.escapeHtml(data.jobNumber)}
                </span>
                ${data.secondaryJob ? `
                  <span class="brand-badge" style="background: rgba(100, 116, 139, 0.2); color: #cbd5e1; border: 1px solid rgba(100, 116, 139, 0.4); font-size: 11px;">
                    Secondary: ${this.escapeHtml(data.secondaryJob)}
                  </span>
                ` : ''}
              </div>

              <!-- Contact Bar -->
              <div style="display: flex; align-items: center; gap: 14px; margin-top: 8px; font-size: 12px; color: var(--text-secondary); flex-wrap: wrap;">
                ${data.phone && data.phone !== 'N/A' ? `
                  <span style="display: inline-flex; align-items: center; gap: 4px; color: #60a5fa; font-weight: 600;">
                    <span>📞</span> ${this.escapeHtml(data.phone)}
                  </span>
                ` : '<span style="color: var(--text-muted);">📞 No phone</span>'}

                ${data.email ? `
                  <span style="display: inline-flex; align-items: center; gap: 4px;">
                    <span>✉️</span> ${this.escapeHtml(data.email)}
                  </span>
                ` : ''}

                ${data.mpEmail && data.mpEmail !== data.email ? `
                  <span style="display: inline-flex; align-items: center; gap: 4px; color: #93c5fd;">
                    <span>🏢</span> ${this.escapeHtml(data.mpEmail)}
                  </span>
                ` : ''}
              </div>
            </div>
          </div>

          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            ${this.currentActiveTab !== 'details' ? `
              <button class="btn btn-secondary" style="font-size: 11.5px; padding: 6px 12px; border-color: #60a5fa; color: #93c5fd; display: inline-flex; align-items: center; gap: 5px;" onclick="window.employeeProfileEngine.setTab('details')" title="Edit employee classification, contact info, glove/sleeve size, and status">
                <span>✏️</span> Edit Profile Details
              </button>
            ` : ''}
            ${totalEquipment > 0 ? `
              <button class="btn btn-secondary" style="font-size: 11.5px; padding: 6px 12px; border-color: #0284c7; color: #38bdf8; display: inline-flex; align-items: center; gap: 5px;" onclick="if(window.inventoryManager){window.inventoryManager.openTransferEquipmentModal('${this.escapeHtml(data.displayName)}');}">
                <span>⚡</span> Transfer Equipment
              </button>
            ` : ''}
            ${(!data.location || !data.location.toLowerCase().includes('previous')) ? `
              <button class="btn btn-secondary" style="font-size: 11.5px; padding: 6px 12px; border-color: #ef4444; color: #f87171; display: inline-flex; align-items: center; gap: 5px;" onclick="if(window.sheetNavigator){window.sheetNavigator.openEmployeeDepartureModal('${this.escapeJs(data.displayName)}');}" title="Mark employee as departed / previous employee">
                <span>🚪</span> Mark as Departed
              </button>
            ` : ''}
          </div>

        </div>

        <!-- 4-Card Quick KPI Grid -->
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; margin-top: 14px;">
          
          <div style="background-color: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 14px;">
            <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 2px;">Assigned Equipment</div>
            <div style="font-size: 17px; font-weight: 800; color: ${totalEquipment > 0 ? '#38bdf8' : '#94a3b8'};">
              📦 ${totalEquipment} Item${totalEquipment === 1 ? '' : 's'}
            </div>
            <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">Active PPE & Safety gear</div>
          </div>

          <div style="background-color: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 14px;">
            <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 2px;">Certifications Status</div>
            <div style="font-size: 17px; font-weight: 800; color: ${expCerts > 0 ? '#ef4444' : (warnCerts > 0 ? '#f59e0b' : (okCerts > 0 ? '#10b981' : '#94a3b8'))};">
              ${expCerts > 0 ? `🔴 ${expCerts} Expired` : (warnCerts > 0 ? `🟡 ${warnCerts} Expiring` : (okCerts > 0 ? `🟢 ${okCerts} Valid` : `⚪ ${totalCerts} Tracked`))}
            </div>
            <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">${okCerts > 0 ? `${totalCerts} Total Certs Tracked` : 'Company Qualification Matrix'}</div>
          </div>

          <div style="background-color: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 14px;">
            <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 2px;">Training History</div>
            <div style="font-size: 17px; font-weight: 800; color: #a78bfa;">
              🎓 ${data.trainingList.length} Module${data.trainingList.length === 1 ? '' : 's'}
            </div>
            <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">Scheduled & Completed</div>
          </div>

          <div style="background-color: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 14px;">
            <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 2px;">Earliest Due Date</div>
            <div style="font-size: 13px; font-weight: 700; color: #fbbf24; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${this.escapeHtml(earliestDueDate)}">
              ⏳ ${this.escapeHtml(earliestDueDate)}
            </div>
            <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">Next changeout or expiry</div>
          </div>

        </div>
      </div>

      <!-- Navigation Tabs inside Profile -->
      <div style="display: flex; gap: 8px; border-bottom: 2px solid var(--border-color); margin-bottom: 16px; padding-bottom: 2px;">
        <button class="btn ${this.currentActiveTab === 'equipment' ? 'btn-primary' : 'btn-secondary'}" 
                style="padding: 7px 14px; font-size: 12px; font-weight: 700;" 
                onclick="window.employeeProfileEngine.setTab('equipment')">
          📦 Assigned Equipment (${data.assignedEquipment.length})
        </button>
        <button class="btn ${this.currentActiveTab === 'certs' ? 'btn-primary' : 'btn-secondary'}" 
                style="padding: 7px 14px; font-size: 12px; font-weight: 700;" 
                onclick="window.employeeProfileEngine.setTab('certs')">
          📜 Certifications & Matrix (${data.certifications.length})
        </button>
        <button class="btn ${this.currentActiveTab === 'history' ? 'btn-primary' : 'btn-secondary'}" 
                style="padding: 7px 14px; font-size: 12px; font-weight: 700;" 
                onclick="window.employeeProfileEngine.setTab('history')">
          🎓 Training & Lifecycle (${data.trainingList.length + data.employeeHistory.length})
        </button>
        <button class="btn ${this.currentActiveTab === 'details' ? 'btn-primary' : 'btn-secondary'}" 
                style="padding: 7px 14px; font-size: 12px; font-weight: 700;" 
                onclick="window.employeeProfileEngine.setTab('details')">
          👤 Contact & Details
        </button>
      </div>

      <!-- Tab Content Area -->
      <div style="min-height: 260px;">
        ${this.renderActiveTabContent()}
      </div>
    `;

    container.innerHTML = html;
  }

  /**
   * Switches equipment sub-category filter tab
   */
  setEquipmentFilter(filterKey) {
    this.currentEquipmentFilter = filterKey;
    const body = document.getElementById('employee-profile-modal-body');
    if (body && this.currentEmployeeData) {
      this.renderModalContent(body);
    }
  }

  isDateString(val) {
    if (!val || val === 'N/A') return false;
    if (val instanceof Date) return true;
    const s = String(val).trim();
    if (/^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}/.test(s)) return true;
    return false;
  }

  /**
   * Helper to render compact 4-column history tables (Item#, Specifications, Issue Date, Return Date)
   */
  renderCompactHistoryTable(historyList, emptyMessage, showEquipmentCol = false) {
    if (!historyList || historyList.length === 0) {
      return `
        <div style="padding: 24px; text-align: center; color: var(--text-muted); font-size: 12px; background: rgba(0,0,0,0.15); border-radius: 6px; border: 1px dashed var(--border-color);">
          ${this.escapeHtml(emptyMessage)}
        </div>
      `;
    }

    return `
      <div style="overflow-x: auto;">
        <table class="data-table" style="width: 100%; font-size: 12px;">
          <thead>
            <tr>
              ${showEquipmentCol ? `<th style="text-align: left; width: 140px;">Equipment</th>` : ''}
              <th style="text-align: center; width: 85px;">Item #</th>
              <th style="text-align: left;">Specifications</th>
              <th style="text-align: center; width: 105px;">Issue Date</th>
              <th style="text-align: center; width: 115px;">Return Date</th>
            </tr>
          </thead>
          <tbody>
            ${historyList.map(h => `
              <tr>
                ${showEquipmentCol ? `
                  <td style="font-weight: 700; text-align: left;">
                    <span style="margin-right: 4px;">${h.eqIcon}</span> ${this.escapeHtml(h.eqType)}
                  </td>
                ` : ''}
                <td style="text-align: center; font-family: monospace; font-weight: 800; color: #60a5fa;">
                  <button class="btn-link" style="background: none; border: none; font-family: inherit; font-size: inherit; font-weight: inherit; color: #60a5fa; cursor: pointer; text-decoration: underline; padding: 0;" title="Click to view lifecycle dossier" onclick="if(window.itemStatsEngine){window.itemStatsEngine.openDossierModal('${this.escapeHtml(h.itemNum)}', '${this.escapeHtml(h.histKey)}');}">
                    ${this.escapeHtml(h.itemNum)}
                  </button>
                </td>
                <td style="text-align: left; color: var(--text-secondary); font-size: 11px;">
                  ${this.escapeHtml(h.specs)}
                </td>
                <td style="text-align: center; font-weight: 600; color: #94a3b8;">
                  ${this.escapeHtml(h.issueDate)}
                </td>
                <td style="text-align: center; font-weight: 700;">
                  ${h.isCurrent ? `
                    <span class="badge" style="background: rgba(34, 197, 94, 0.2); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.4); padding: 1px 6px; border-radius: 4px; font-size: 10.5px;">
                      🟢 Present
                    </span>
                  ` : (h.returnDate && h.returnDate !== '—' ? `
                    <span style="color: #f87171; font-size: 11px;">↩️ ${this.escapeHtml(h.returnDate)}</span>
                  ` : `<span style="color: var(--text-muted);">—</span>`)}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  renderDetailsTabContent(data) {
    if (!data) return '';

    const gloveSizes = ['N/A', '8', '8.5', '9', '9.5', '10', '10.5', '11', '11.5', '12'];
    const sleeveSizes = ['N/A', 'Regular', 'Large', 'X-Large'];
    const classifications = [
      'SUP', 'GF', 'F', 'GTO F', 'JRY', 'JRY OP', 'WT', 'GTO',
      'EO 1', 'EO 2', 'AP 7', 'AP 6', 'AP 5', 'AP 4', 'AP 3', 'AP 2', 'AP 1',
      'UG TECH 1', 'Other'
    ];

    const curGlove = String(data.gloveSize || '').trim();
    const curSleeve = String(data.sleeveSize || '').trim();
    const curRole = String(data.role || '').trim();

    let isoHireDate = '';
    const parsedHire = this.parseDate(data.hireDate);
    if (parsedHire) {
      const yyyy = parsedHire.getFullYear();
      const mm = String(parsedHire.getMonth() + 1).padStart(2, '0');
      const dd = String(parsedHire.getDate()).padStart(2, '0');
      isoHireDate = `${yyyy}-${mm}-${dd}`;
    }

    const curStatus = String(data.status || (data.isPending ? 'Pending' : 'Active')).trim();
    const statusOptions = ['Active', 'Weeds', 'Light Duty', 'Vacation', 'Leave', 'Medical', 'Pending'];
    const isMasterAdmin = Boolean(window.supabaseSync && window.supabaseSync.isMasterAdmin());

    const roleMeta = (window.ppeTrackingEngine && typeof window.ppeTrackingEngine.parseTrackedClassification === 'function')
      ? window.ppeTrackingEngine.parseTrackedClassification(curRole)
      : null;
    const autoRequiresSleeves = Boolean(roleMeta && roleMeta.needsSleeves);
    const isSleeveApproved = Boolean(
      window.ppeTrackingEngine && typeof window.ppeTrackingEngine.isEmployeeApprovedForSleeves === 'function'
        ? window.ppeTrackingEngine.isEmployeeApprovedForSleeves(data.displayName, data.alternateNames || '')
        : false
    );

    return `
      <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.2);">
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border-color); padding-bottom: 12px; margin-bottom: 18px; flex-wrap: wrap; gap: 10px;">
          <div>
            <h4 style="font-size: 15px; font-weight: 800; color: #f8fafc; margin: 0; display: flex; align-items: center; gap: 8px;">
              <span>👤</span> Edit Employee Information: <span style="color: #60a5fa;">${this.escapeHtml(data.displayName)}</span>
            </h4>
            <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 3px;">
              All updates are saved directly to the Employees table and synchronized to Google Sheets & Supabase.
            </div>
          </div>
          <button type="button" class="btn btn-primary" style="padding: 7px 18px; font-size: 12.5px; font-weight: 700; display: flex; align-items: center; gap: 6px;" onclick="window.employeeProfileEngine.saveEmployeeDetails('${this.escapeJs(data.displayName)}')">
            <span>💾</span> Save Changes
          </button>
        </div>

        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px;">
          <!-- Section 1: Contact Details -->
          <div style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; padding: 14px;">
            <div style="font-size: 12.5px; font-weight: 800; color: #93c5fd; margin-bottom: 12px; display: flex; align-items: center; gap: 6px;">
              <span>📞</span> Contact Information
            </div>
            
            <div style="margin-bottom: 10px;">
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Phone Number</label>
              <input type="text" id="edit-emp-phone" class="form-control" style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);" value="${this.escapeHtml(data.phone !== 'N/A' ? data.phone : '')}" placeholder="(406) 555-1234">
            </div>

            <div style="margin-bottom: 10px;">
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Primary Email Address</label>
              <input type="email" id="edit-emp-email" class="form-control" style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);" value="${this.escapeHtml(data.email)}" placeholder="employee@example.com">
            </div>

            <div style="margin-bottom: 10px;">
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">MP Company Email</label>
              <input type="email" id="edit-emp-mp-email" class="form-control" style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);" value="${this.escapeHtml(data.mpEmail)}" placeholder="username@mountainpower.com">
            </div>

            <div>
              <label style="display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 700; color: ${isMasterAdmin ? '#fbbf24' : 'var(--text-muted)'}; margin-bottom: 4px;">
                <span>Notification Email (App Invite)</span>
                <span style="font-size: 10px; background: rgba(245, 158, 11, 0.15); color: #fbbf24; padding: 1px 6px; border-radius: 4px; border: 1px solid rgba(245, 158, 11, 0.35);">
                  ${isMasterAdmin ? '👑 Master Admin Editable' : '🔒 Master Admin Only'}
                </span>
              </label>
              <input type="text" id="edit-emp-notif-email" class="form-control"
                ${isMasterAdmin ? `oninput="window.employeeProfileEngine.onNotifEmailInput(this.value)"` : 'disabled'}
                style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid ${isMasterAdmin ? 'rgba(245, 158, 11, 0.5)' : 'var(--border-color)'}; border-radius: 4px; color: var(--text-primary); ${isMasterAdmin ? '' : 'opacity: 0.6; cursor: not-allowed;'}"
                value="${this.escapeHtml(data.notifEmail)}"
                placeholder="${isMasterAdmin ? 'Enter email to invite to Safety Assistant app...' : 'Locked (Master Admin only)'}"
                title="${isMasterAdmin ? 'Enter Notification Email to invite this employee to the app and assign Page & Tab permissions below' : 'Only the Master Admin (Cody Bechdol) can edit Notification Emails'}">
              ${isMasterAdmin ? `
                <div style="font-size: 10.5px; color: #94a3b8; margin-top: 4px;">
                  💡 Entering an email here invites this employee to use the app and enables their Page & Tab permissions below.
                </div>
              ` : ''}
            </div>
          </div>

          <!-- Section 2: PPE Sizing -->
          <div style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; padding: 14px;">
            <div style="font-size: 12.5px; font-weight: 800; color: #a78bfa; margin-bottom: 12px; display: flex; align-items: center; gap: 6px;">
              <span>🧤</span> PPE Sizing Specifications
            </div>

            <div style="margin-bottom: 12px;">
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Rubber Glove Size</label>
              <select id="edit-emp-glove-size" class="form-control" style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);">
                ${gloveSizes.map(s => `<option value="${s}" ${s === curGlove ? 'selected' : ''}>${s}</option>`).join('')}
                ${curGlove && !gloveSizes.includes(curGlove) ? `<option value="${this.escapeHtml(curGlove)}" selected>${this.escapeHtml(curGlove)}</option>` : ''}
              </select>
            </div>

            <div style="margin-bottom: 12px;">
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Rubber Sleeve Size</label>
              <select id="edit-emp-sleeve-size" class="form-control" style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);">
                ${sleeveSizes.map(s => `<option value="${s}" ${s.toLowerCase() === curSleeve.toLowerCase() ? 'selected' : ''}>${s}</option>`).join('')}
                ${curSleeve && !sleeveSizes.some(s => s.toLowerCase() === curSleeve.toLowerCase()) ? `<option value="${this.escapeHtml(curSleeve)}" selected>${this.escapeHtml(curSleeve)}</option>` : ''}
              </select>
            </div>

            <div style="background: rgba(168, 85, 247, 0.08); border: 1px solid rgba(168, 85, 247, 0.3); border-radius: 6px; padding: 10px 12px;">
              <label style="display: flex; align-items: center; gap: 8px; cursor: ${autoRequiresSleeves ? 'default' : 'pointer'}; font-size: 12px; font-weight: 700; color: #e9d5ff; user-select: none;">
                <input type="checkbox"
                       id="edit-emp-approved-sleeves"
                       ${(autoRequiresSleeves || isSleeveApproved) ? 'checked' : ''}
                       ${autoRequiresSleeves ? 'disabled' : ''}
                       style="width: 15px; height: 15px; accent-color: #a855f7; cursor: ${autoRequiresSleeves ? 'not-allowed' : 'pointer'};" />
                <span>⚡ Approved for Sleeves</span>
                ${autoRequiresSleeves ? `
                  <span class="badge" style="background: rgba(16, 185, 129, 0.18); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.35); font-size: 9.5px; padding: 1px 6px; border-radius: 4px;">
                    Auto (${this.escapeHtml(roleMeta.code)})
                  </span>
                ` : ''}
              </label>
              <div style="font-size: 10.5px; color: #94a3b8; margin-top: 5px; line-height: 1.4;">
                ${autoRequiresSleeves
                  ? `Classification <strong>${this.escapeHtml(roleMeta.code)}</strong> automatically requires Rubber Gloves &amp; Sleeves.`
                  : `Check when an AP 1–3 apprentice (or other role) is approved for work requiring rubber sleeves. Adds them to the Rubber PPE Tracker, Sleeve Swaps &amp; Purchase Needs.`}
              </div>
            </div>
          </div>

          <!-- Section 3: Classification & Roles -->
          <div style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; padding: 14px;">
            <div style="font-size: 12.5px; font-weight: 800; color: #4ade80; margin-bottom: 12px; display: flex; align-items: center; gap: 6px;">
              <span>⚡</span> Classification & Roles
            </div>

            <div style="margin-bottom: 12px;">
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Employee Status</label>
              <select id="edit-emp-status" class="form-control" style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);">
                ${statusOptions.map(st => `<option value="${st}" ${st.toLowerCase() === curStatus.toLowerCase() ? 'selected' : ''}>${st}</option>`).join('')}
                ${curStatus && !statusOptions.some(st => st.toLowerCase() === curStatus.toLowerCase()) ? `<option value="${this.escapeHtml(curStatus)}" selected>${this.escapeHtml(curStatus)}</option>` : ''}
              </select>
            </div>

            <div style="margin-bottom: 12px;">
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Job Classification</label>
              <select id="edit-emp-classification" class="form-control" style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);">
                ${classifications.map(c => `<option value="${c}" ${c === curRole ? 'selected' : ''}>${c}</option>`).join('')}
                ${curRole && !classifications.includes(curRole) ? `<option value="${this.escapeHtml(curRole)}" selected>${this.escapeHtml(curRole)}</option>` : ''}
              </select>
            </div>

            <div style="margin-bottom: 12px;">
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Secondary Job Number(s)</label>
              <input type="text" id="edit-emp-sec-job" class="form-control" style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);" value="${this.escapeHtml(data.secondaryJob)}" placeholder="e.g. 040-26.1">
            </div>

            <div style="margin-bottom: 12px;">
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Hire Date / Start Date</label>
              <div style="display: flex; gap: 8px; align-items: center;">
                <input type="date" id="edit-emp-hire-date" class="form-control" style="flex: 1; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);" value="${this.escapeHtml(isoHireDate)}">
                ${data.isPending ? `
                  <button type="button" class="btn btn-xs" style="background: rgba(16, 185, 129, 0.2); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.4); font-weight: 700; padding: 6px 10px; border-radius: 4px; cursor: pointer; white-space: nowrap;" title="Activate employee today" onclick="const inp=document.getElementById('edit-emp-hire-date'); if(inp){const today=new Date(); const yyyy=today.getFullYear(); const mm=String(today.getMonth()+1).padStart(2,'0'); const dd=String(today.getDate()).padStart(2,'0'); inp.value=\`\${yyyy}-\${mm}-\${dd}\`; window.employeeProfileEngine.saveEmployeeDetails('${this.escapeJs(data.displayName)}');}">
                    🚀 Activate Today
                  </button>
                ` : ''}
              </div>
            </div>

            <div>
              <label style="display: block; font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Alternate Names / Aliases</label>
              <input type="text" id="edit-emp-alt-names" class="form-control" style="width: 100%; font-size: 12px; padding: 6px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary);" value="${this.escapeHtml(data.alternateNames || '')}" placeholder="e.g. Mike Smith, Johnny Smith">
            </div>
          </div>
        </div>

        ${isMasterAdmin ? this.renderMasterAdminPermissionsSection(data) : ''}

        <div style="margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border-color); display: flex; justify-content: flex-end;">
          <button type="button" class="btn btn-primary" style="padding: 7px 20px; font-size: 13px; font-weight: 700; display: flex; align-items: center; gap: 6px;" onclick="window.employeeProfileEngine.saveEmployeeDetails('${this.escapeJs(data.displayName)}')">
            <span>💾</span> Save Changes
          </button>
        </div>
      </div>
    `;
  }

  renderMasterAdminPermissionsSection(data) {
    if (!window.supabaseSync) return '';
    const isTargetMaster = data.displayName.trim().toLowerCase() === 'cody bechdol';
    const existingAcc = window.supabaseSync.getAccountForUser(data.displayName);
    const hasNotifEmail = Boolean(data.notifEmail && data.notifEmail.trim());
    const isEnabled = Boolean(existingAcc || hasNotifEmail);

    // Default PIN: existing PIN, or last 4 digits of phone number, or '2468'
    const phoneDigits = String(data.phone || '').replace(/\D/g, '');
    const defaultPin = (existingAcc && existingAcc.pin) || (phoneDigits.length >= 4 ? phoneDigits.slice(-4) : '2468');
    const perms = (existingAcc && existingAcc.permissions) || window.supabaseSync.buildPresetPermissions('view_all');
    const schema = window.supabaseSync.constructor.APP_PERMISSION_PAGES || [];

    return `
      <div id="emp-app-permissions-card" style="margin-top: 18px; background: rgba(15, 23, 42, 0.75); border: 1px solid rgba(245, 158, 11, 0.45); border-radius: 8px; padding: 16px;">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; border-bottom: 1px solid rgba(148, 163, 184, 0.2); padding-bottom: 12px; margin-bottom: 14px;">
          <div>
            <div style="font-size: 14px; font-weight: 800; color: #fbbf24; display: flex; align-items: center; gap: 8px;">
              <span>👑</span> App Invitation & User Permissions (Master Admin Only)
            </div>
            <div style="font-size: 11.5px; color: #94a3b8; margin-top: 2px;">
              1. Check which <strong>Pages</strong> and <strong>Tabs</strong> ${this.escapeHtml(data.displayName)} can <strong>👁️ See</strong> &nbsp;→&nbsp; 2. Of those they can see, check which ones they can <strong>✏️ Edit</strong>.
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 700; color: #34d399; cursor: pointer; background: rgba(16, 185, 129, 0.12); padding: 5px 10px; border-radius: 6px; border: 1px solid rgba(16, 185, 129, 0.35);">
              <input type="checkbox" id="emp-perm-account-enabled" ${isEnabled ? 'checked' : ''} ${isTargetMaster ? 'disabled' : ''} onchange="window.employeeProfileEngine.togglePermissionsMatrixVisibility(this.checked)">
              <span>✅ Enable App Login Account</span>
            </label>
            <div style="display: inline-flex; align-items: center; gap: 6px; background: rgba(30, 41, 59, 0.9); padding: 4px 10px; border-radius: 6px; border: 1px solid var(--border-color);">
              <span style="font-size: 11px; font-weight: 700; color: #cbd5e1;">🔒 4-Digit PIN:</span>
              <input type="text" id="emp-perm-pin-input" maxlength="8" value="${this.escapeHtml(defaultPin)}" style="width: 64px; font-size: 12.5px; font-weight: 800; font-family: monospace; text-align: center; background: var(--bg-primary); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.4); border-radius: 4px; padding: 2px 6px;">
            </div>
            <button type="button" class="btn btn-secondary" style="font-size: 11.5px; padding: 5px 12px; color: #fbbf24; border-color: rgba(245, 158, 11, 0.5); font-weight: 700; background: rgba(245, 158, 11, 0.1); display: inline-flex; align-items: center; gap: 5px;" onclick="window.employeeProfileEngine.openWelcomeLetterModal('${this.escapeJs(data.displayName)}')">
              <span>📧</span> Welcome Letter & Guide
            </button>
          </div>
        </div>

        <div id="emp-perm-matrix-wrapper" style="display: ${isEnabled ? 'block' : 'none'};">
          ${isTargetMaster ? `
            <div style="padding: 10px 12px; background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 6px; font-size: 12px; color: #fde68a;">
              👑 <strong>Cody Bechdol</strong> is the Master Admin and automatically has full <strong>See & Edit</strong> access to all pages, tabs, and accounts.
            </div>
          ` : `
            <!-- Quick Preset Bar -->
            <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; background: rgba(30, 41, 59, 0.6); padding: 8px 12px; border-radius: 6px; border: 1px solid rgba(148, 163, 184, 0.15);">
              <span style="font-size: 11.5px; font-weight: 700; color: #cbd5e1;">⚡ Quick Permission Presets:</span>
              <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                <button type="button" class="btn btn-secondary" style="font-size: 11px; padding: 3px 9px; color: #60a5fa;" onclick="window.employeeProfileEngine.applyPermissionPresetUI('view_all')">👁️ See All (View Only)</button>
                <button type="button" class="btn btn-secondary" style="font-size: 11px; padding: 3px 9px; color: #34d399;" onclick="window.employeeProfileEngine.applyPermissionPresetUI('full_edit')">✏️ See & Edit All</button>
                <button type="button" class="btn btn-secondary" style="font-size: 11px; padding: 3px 9px; color: #fbbf24;" onclick="window.employeeProfileEngine.applyPermissionPresetUI('foreman')">👷 Foreman Preset</button>
                <button type="button" class="btn btn-secondary" style="font-size: 11px; padding: 3px 9px; color: #c084fc;" onclick="window.employeeProfileEngine.applyPermissionPresetUI('ppe_tech')">🧤 PPE & Swaps Preset</button>
                <button type="button" class="btn btn-secondary" style="font-size: 11px; padding: 3px 9px; color: #f87171;" onclick="window.employeeProfileEngine.applyPermissionPresetUI('none')">🚫 Uncheck All</button>
              </div>
            </div>

            <!-- Pages & Nested Tabs Checkbox List -->
            <div style="display: flex; flex-direction: column; gap: 8px; max-height: 440px; overflow-y: auto; padding-right: 4px;">
              ${schema.map(page => {
                const pState = (perms.pages && perms.pages[page.key]) || { view: true, edit: false };
                const canSeePage = Boolean(pState.view);
                const canEditPage = canSeePage && Boolean(pState.edit);
                const hasTabs = Array.isArray(page.tabs) && page.tabs.length > 0;

                return `
                  <div class="perm-page-block" style="background: rgba(30, 41, 59, 0.75); border: 1px solid ${canSeePage ? 'rgba(59, 130, 246, 0.35)' : 'rgba(148, 163, 184, 0.15)'}; border-radius: 6px; padding: 10px 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                      <div style="display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 13px; font-weight: 700; color: #f8fafc;">${page.label}</span>
                        ${hasTabs ? `<span style="font-size: 10.5px; background: rgba(59, 130, 246, 0.15); color: #93c5fd; padding: 1px 7px; border-radius: 10px;">${page.tabs.length} Tabs</span>` : ''}
                      </div>
                      <div style="display: flex; align-items: center; gap: 16px;">
                        <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 700; color: #93c5fd; cursor: pointer;">
                          <input type="checkbox" class="perm-page-view-cb" data-page-key="${page.key}" ${canSeePage ? 'checked' : ''} onchange="window.employeeProfileEngine.onPermPageViewToggle('${page.key}', this.checked)">
                          <span>👁️ Can See Page</span>
                        </label>
                        <label id="perm-page-edit-label-${page.key}" style="display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 700; color: #34d399; cursor: ${canSeePage ? 'pointer' : 'not-allowed'}; opacity: ${canSeePage ? '1' : '0.35'};">
                          <input type="checkbox" class="perm-page-edit-cb" id="perm-page-edit-cb-${page.key}" data-page-key="${page.key}" ${canEditPage ? 'checked' : ''} ${canSeePage ? '' : 'disabled'} onchange="window.employeeProfileEngine.onPermPageEditToggle('${page.key}', this.checked)">
                          <span>✏️ Can Edit Page</span>
                        </label>
                      </div>
                    </div>

                    ${hasTabs ? `
                      <div id="perm-tabs-container-${page.key}" style="margin-top: 10px; padding-top: 10px; border-top: 1px dashed rgba(148, 163, 184, 0.25); display: ${canSeePage ? 'block' : 'none'};">
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; flex-wrap: wrap; gap: 6px;">
                          <span style="font-size: 11px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">↳ Tabs inside ${page.label} (Select which tabs they can See, then which of those they can Edit):</span>
                          <div style="display: flex; gap: 6px;">
                            <button type="button" class="btn btn-secondary" style="font-size: 10.5px; padding: 2px 7px; color: #93c5fd;" onclick="window.employeeProfileEngine.setAllTabsForPage('${page.key}', true, false)">👁️ See All Tabs</button>
                            <button type="button" class="btn btn-secondary" style="font-size: 10.5px; padding: 2px 7px; color: #34d399;" onclick="window.employeeProfileEngine.setAllTabsForPage('${page.key}', true, true)">✏️ See & Edit All Tabs</button>
                            <button type="button" class="btn btn-secondary" style="font-size: 10.5px; padding: 2px 7px; color: #f87171;" onclick="window.employeeProfileEngine.setAllTabsForPage('${page.key}', false, false)">🚫 Clear Tabs</button>
                          </div>
                        </div>
                        <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(235px, 1fr)); gap: 6px;">
                          ${page.tabs.map(tab => {
                            const tState = (perms.tabs && perms.tabs[tab.key]) || { view: canSeePage, edit: canEditPage };
                            const canSeeTab = canSeePage && Boolean(tState.view);
                            const canEditTab = canSeeTab && Boolean(tState.edit);
                            return `
                              <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(15, 23, 42, 0.7); border: 1px solid rgba(148, 163, 184, 0.18); border-radius: 5px; padding: 5px 8px;">
                                <span style="font-size: 11.5px; font-weight: 600; color: #e2e8f0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 6px;" title="${tab.label}">${tab.label}</span>
                                <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
                                  <label style="display: inline-flex; align-items: center; gap: 3px; font-size: 11px; color: #93c5fd; cursor: pointer;" title="Can See ${tab.label}">
                                    <input type="checkbox" class="perm-tab-view-cb" data-parent-page="${page.key}" data-tab-key="${tab.key}" ${canSeeTab ? 'checked' : ''} onchange="window.employeeProfileEngine.onPermTabViewToggle('${page.key}', '${tab.key}', this.checked)">
                                    <span>👁️</span>
                                  </label>
                                  <label id="perm-tab-edit-label-${tab.key}" style="display: inline-flex; align-items: center; gap: 3px; font-size: 11px; color: #34d399; cursor: ${canSeeTab ? 'pointer' : 'not-allowed'}; opacity: ${canSeeTab ? '1' : '0.35'};" title="Can Edit ${tab.label} (Requires See)">
                                    <input type="checkbox" class="perm-tab-edit-cb" id="perm-tab-edit-cb-${tab.key}" data-parent-page="${page.key}" data-tab-key="${tab.key}" ${canEditTab ? 'checked' : ''} ${canSeeTab ? '' : 'disabled'} onchange="window.employeeProfileEngine.onPermTabEditToggle('${page.key}', '${tab.key}', this.checked)">
                                    <span>✏️</span>
                                  </label>
                                </div>
                              </div>
                            `;
                          }).join('')}
                        </div>
                      </div>
                    ` : ''}
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      </div>
    `;
  }

  onNotifEmailInput(val) {
    const hasEmail = Boolean(val && val.trim());
    const enableCb = document.getElementById('emp-perm-account-enabled');
    if (enableCb && hasEmail && !enableCb.checked) {
      enableCb.checked = true;
      this.togglePermissionsMatrixVisibility(true);
    }
  }

  togglePermissionsMatrixVisibility(isVisible) {
    const wrapper = document.getElementById('emp-perm-matrix-wrapper');
    if (wrapper) {
      wrapper.style.display = isVisible ? 'block' : 'none';
    }
  }

  onPermPageViewToggle(pageKey, canSee) {
    const editCb = document.getElementById(`perm-page-edit-cb-${pageKey}`);
    const editLabel = document.getElementById(`perm-page-edit-label-${pageKey}`);
    if (editCb) {
      if (!canSee) editCb.checked = false;
      editCb.disabled = !canSee;
    }
    if (editLabel) {
      editLabel.style.opacity = canSee ? '1' : '0.35';
      editLabel.style.cursor = canSee ? 'pointer' : 'not-allowed';
    }
    const tabsContainer = document.getElementById(`perm-tabs-container-${pageKey}`);
    if (tabsContainer) {
      tabsContainer.style.display = canSee ? 'block' : 'none';
      if (!canSee) {
        this.setAllTabsForPage(pageKey, false, false);
      }
    }
  }

  onPermPageEditToggle(pageKey, canEdit) {
    if (canEdit) {
      const viewCb = document.querySelector(`.perm-page-view-cb[data-page-key="${pageKey}"]`);
      if (viewCb && !viewCb.checked) {
        viewCb.checked = true;
        this.onPermPageViewToggle(pageKey, true);
      }
    } else {
      // Unchecking page edit also unchecks tab edits under that page
      document.querySelectorAll(`.perm-tab-edit-cb[data-parent-page="${pageKey}"]`).forEach(cb => {
        cb.checked = false;
      });
    }
  }

  onPermTabViewToggle(pageKey, tabKey, canSeeTab) {
    const editCb = document.getElementById(`perm-tab-edit-cb-${tabKey}`);
    const editLabel = document.getElementById(`perm-tab-edit-label-${tabKey}`);
    if (editCb) {
      if (!canSeeTab) editCb.checked = false;
      editCb.disabled = !canSeeTab;
    }
    if (editLabel) {
      editLabel.style.opacity = canSeeTab ? '1' : '0.35';
      editLabel.style.cursor = canSeeTab ? 'pointer' : 'not-allowed';
    }
  }

  onPermTabEditToggle(pageKey, tabKey, canEditTab) {
    if (canEditTab) {
      // Ensure tab view and parent page view+edit are enabled
      const tabViewCb = document.querySelector(`.perm-tab-view-cb[data-tab-key="${tabKey}"]`);
      if (tabViewCb && !tabViewCb.checked) {
        tabViewCb.checked = true;
        this.onPermTabViewToggle(pageKey, tabKey, true);
      }
      const pageEditCb = document.getElementById(`perm-page-edit-cb-${pageKey}`);
      if (pageEditCb && !pageEditCb.checked) {
        pageEditCb.checked = true;
      }
    }
  }

  setAllTabsForPage(pageKey, canSee, canEdit) {
    document.querySelectorAll(`.perm-tab-view-cb[data-parent-page="${pageKey}"]`).forEach(cb => {
      cb.checked = canSee;
      const tabKey = cb.dataset.tabKey;
      this.onPermTabViewToggle(pageKey, tabKey, canSee);
    });
    document.querySelectorAll(`.perm-tab-edit-cb[data-parent-page="${pageKey}"]`).forEach(cb => {
      cb.checked = Boolean(canSee && canEdit);
    });
    if (canEdit) {
      const pageEditCb = document.getElementById(`perm-page-edit-cb-${pageKey}`);
      if (pageEditCb) pageEditCb.checked = true;
    }
  }

  applyPermissionPresetUI(preset) {
    if (!window.supabaseSync) return;
    const perms = window.supabaseSync.buildPresetPermissions(preset);
    document.querySelectorAll('.perm-page-view-cb').forEach(cb => {
      const pk = cb.dataset.pageKey;
      const st = (perms.pages && perms.pages[pk]) || { view: false, edit: false };
      cb.checked = Boolean(st.view);
      this.onPermPageViewToggle(pk, Boolean(st.view));
      const editCb = document.getElementById(`perm-page-edit-cb-${pk}`);
      if (editCb) editCb.checked = Boolean(st.view && st.edit);
    });
    document.querySelectorAll('.perm-tab-view-cb').forEach(cb => {
      const tk = cb.dataset.tabKey;
      const pk = cb.dataset.parentPage;
      const st = (perms.tabs && perms.tabs[tk]) || { view: false, edit: false };
      cb.checked = Boolean(st.view);
      this.onPermTabViewToggle(pk, tk, Boolean(st.view));
      const editCb = document.getElementById(`perm-tab-edit-cb-${tk}`);
      if (editCb) editCb.checked = Boolean(st.view && st.edit);
    });
  }

  collectPermissionsFromDOM() {
    const pages = {};
    const tabs = {};
    document.querySelectorAll('.perm-page-view-cb').forEach(cb => {
      const pk = cb.dataset.pageKey;
      const view = Boolean(cb.checked);
      const editCb = document.getElementById(`perm-page-edit-cb-${pk}`);
      const edit = view && Boolean(editCb && editCb.checked);
      pages[pk] = { view, edit };
    });
    document.querySelectorAll('.perm-tab-view-cb').forEach(cb => {
      const tk = cb.dataset.tabKey;
      const view = Boolean(cb.checked);
      const editCb = document.getElementById(`perm-tab-edit-cb-${tk}`);
      const edit = view && Boolean(editCb && editCb.checked);
      tabs[tk] = { view, edit };
    });
    return { pages, tabs };
  }

  buildWelcomeLetterData(displayName) {
    const activeModalName = document.getElementById('edit-emp-name')?.value || '';
    const isSameProfileOpen = Boolean(activeModalName && this.isNameMatch(activeModalName, displayName));

    const emailEl = isSameProfileOpen ? document.getElementById('edit-emp-notif-email') : null;
    const pinEl = isSameProfileOpen ? document.getElementById('emp-perm-pin-input') : null;

    const empTable = this.db?.getTable('employees');
    const row = empTable?.rows?.find(r => this.isNameMatch(r['Employee Name'] || r['Name'] || '', displayName));

    const accounts = window.supabaseSync ? window.supabaseSync.getUserAccounts() : [];
    const acc = accounts.find(a => String(a.name || '').trim().toLowerCase() === String(displayName || '').trim().toLowerCase());

    const email = (emailEl && emailEl.value.trim()) ? emailEl.value.trim() : ((acc && acc.email) || row?.['Notification Emails'] || row?.['Email Address'] || '').trim();
    const phone = (row?.['Phone Number'] || '').trim();
    const role = (row?.['Job Classification'] || row?.['Role'] || 'Team Member').trim();
    const location = (row?.['Location'] || 'Helena').trim();

    const phoneDigits = phone.replace(/\D/g, '');
    const pin = (pinEl?.value || acc?.pin || (phoneDigits.length >= 4 ? phoneDigits.slice(-4) : '2468')).trim();

    const perms = (isSameProfileOpen && document.getElementById('emp-perm-matrix-wrapper') && typeof this.collectPermissionsFromDOM === 'function')
      ? this.collectPermissionsFromDOM()
      : (acc?.permissions || (window.supabaseSync ? window.supabaseSync.buildPresetPermissions(acc?.role === 'admin' ? 'admin' : (acc?.role === 'master_admin' ? 'master_admin' : 'view_all')) : { pages: {}, tabs: {} }));

    const isMaster = displayName.trim().toLowerCase() === 'cody bechdol';
    const pPages = perms.pages || {};
    const pTabs = perms.tabs || {};

    const canSee = (k) => isMaster || Boolean(pPages[k]?.view);
    const canEdit = (k) => isMaster || Boolean(pPages[k]?.view && pPages[k]?.edit);
    const canSeeTab = (tk) => isMaster || Boolean(pTabs[tk]?.view);
    const canEditTab = (tk) => isMaster || Boolean(pTabs[tk]?.view && pTabs[tk]?.edit);

    const functions = [];

    // 1. Foreman Report Cards
    if (canSee('tailgate-generator-view')) {
      functions.push({
        icon: '👷',
        title: 'Foreman Report Cards',
        mode: canEdit('tailgate-generator-view') ? 'Full Access & Export' : 'View Only',
        desc: 'View and print Foreman Safety Report Card books across Fiscal or Calendar Year. Includes weighted JHA, Weekly Safety, and Monthly Inspection percentages, deduplicated Current State crew equipment & 60-day expiring certifications, and per-job report cards.'
      });
    }

    // 2. Safety Compliance Tracker
    if (canSee('safety-compliance-view')) {
      functions.push({
        icon: '🛡️',
        title: 'Safety Compliance Tracker',
        mode: canEdit('safety-compliance-view') ? 'Can Recalculate & Edit' : 'View Only',
        desc: 'Check live compliance tracking across all crews for daily JHA submissions, weekly safety meeting attendance, and monthly truck inspection checklists.'
      });
    }

    // 3. Active Inventory & Equipment Swaps
    if (canSee('sheets-view')) {
      const allowedTabs = [];
      if (canSeeTab('gloves') || canSeeTab('glove_swaps') || canSeeTab('sleeves') || canSeeTab('sleeve_swaps')) {
        const canEditGloves = canEditTab('gloves') || canEditTab('glove_swaps') || canEditTab('sleeves') || canEditTab('sleeve_swaps');
        allowedTabs.push({
          name: '🧤 Rubber Gloves & Sleeves',
          mode: canEditGloves ? 'Can Log Field Swaps' : 'View Only',
          detail: 'Check active assignments, dielectric test dates, and 90-day/6-month swap deadlines.'
        });
      }
      if (canSeeTab('blankets') || canSeeTab('blanket_swaps') || canSeeTab('macks') || canSeeTab('mack_swaps')) {
        const canEditBlankets = canEditTab('blankets') || canEditTab('blanket_swaps') || canEditTab('macks') || canEditTab('mack_swaps');
        allowedTabs.push({
          name: '🧱 Blankets & MACKs',
          mode: canEditBlankets ? 'Can Log Field Swaps' : 'View Only',
          detail: 'Track truck cover-up blankets and MACK grounding jumpers with annual testing cycles.'
        });
      }
      if (canSeeTab('grounds') || canSeeTab('ground_swaps') || canSeeTab('hot_sticks') || canSeeTab('hot_stick_swaps')) {
        const canEditTools = canEditTab('grounds') || canEditTab('ground_swaps') || canEditTab('hot_sticks') || canEditTab('hot_stick_swaps');
        allowedTabs.push({
          name: '⚡ Grounds & Hot Sticks',
          mode: canEditTools ? 'Can Log Field Swaps' : 'View Only',
          detail: 'Monitor OSHA grounding cable sets (12-mo) and fiberglass hot sticks (24-mo).'
        });
      }
      if (canSeeTab('hv_testers') || canSeeTab('hv_tester_swaps') || canSeeTab('phasing_sets') || canSeeTab('phasing_set_swaps') || canSeeTab('aed') || canSeeTab('aed_swaps')) {
        const canEditTesters = canEditTab('hv_testers') || canEditTab('hv_tester_swaps') || canEditTab('phasing_sets') || canEditTab('phasing_set_swaps') || canEditTab('aed') || canEditTab('aed_swaps');
        allowedTabs.push({
          name: '⚡ HV Testers, Phasing Sets & AEDs',
          mode: canEditTesters ? 'Can Log Field Swaps' : 'View Only',
          detail: 'Track calibration cycles for proximity testers, phasing sets, and AED battery/pad dates.'
        });
      }
      if (canSeeTab('employees') || canSeeTab('job_tracking') || canSeeTab('locations')) {
        const canEditCrew = canEditTab('employees') || canEditTab('job_tracking') || canEditTab('locations');
        allowedTabs.push({
          name: '👥 Crew & Job Tracking',
          mode: canEditCrew ? 'Can Update Records' : 'View Only',
          detail: 'View crew assignments, foreman hierarchies, site locations, and approved rubber classes.'
        });
      }
      if (allowedTabs.length > 0) {
        functions.push({
          icon: '📦',
          title: 'Active Inventory & Equipment Swaps',
          mode: allowedTabs.some(t => t.mode.includes('Can Log')) ? 'Equipped with Field Edit Rights' : 'View Only',
          desc: 'Monitor equipment inventories and swap schedules:',
          subItems: allowedTabs
        });
      }
    }

    // 4. Expiring Certs
    if (canSee('expiring-certs-view')) {
      functions.push({
        icon: '📜',
        title: 'Expiring Certifications Forecast',
        mode: canEdit('expiring-certs-view') ? 'Can Log Renewals' : 'View Only',
        desc: 'Forecast certification renewals (First Aid/CPR, OSHA 10/30, Crane, Digging, Medical Cards) 30, 60, and 90 days out to prevent lapsed qualifications.'
      });
    }

    // 5. Training Tracker
    if (canSee('training-view')) {
      functions.push({
        icon: '🎓',
        title: 'Safety Training Tracker',
        mode: canEdit('training-view') ? 'Can Log Attendance' : 'View Only',
        desc: 'View scheduled monthly safety training modules, class agendas, attendee rosters, and completion records.'
      });
    }

    // 6. DOT Drug Testing
    if (canSee('drug-testing-view')) {
      functions.push({
        icon: '🧪',
        title: 'DOT Drug Testing & Clinic Directory',
        mode: canEdit('drug-testing-view') ? 'Can Manage Appointments' : 'View Only',
        desc: 'Access the directory of 36 regional collection clinics across Montana, mobile collector site addresses, and testing rosters.'
      });
    }

    // 7. Trip Planner
    if (canSee('trip-planner-view')) {
      functions.push({
        icon: '🗺️',
        title: 'Trip Planner & Field Itinerary',
        mode: canEdit('trip-planner-view') ? 'Can Plan Trips' : 'View Only',
        desc: 'View scheduled safety coordinator visits, swap delivery itineraries, and driving route optimization.'
      });
    }

    // 8. Tasks & Calendar
    if (canSee('tasks-view')) {
      functions.push({
        icon: '📋',
        title: 'Tasks & Field Calendar',
        mode: canEdit('tasks-view') ? 'Can Complete Tasks' : 'View Only',
        desc: 'Review scheduled equipment swap tasks, visit milestones, and action item reminders.'
      });
    }

    // 9. Lookup & Search
    if (canSee('lookup-view')) {
      functions.push({
        icon: '🔍',
        title: 'Equipment & Employee Lookup',
        mode: 'Search Tool',
        desc: 'Instantly lookup any piece of gear by serial number, ESL barcode, or inspect an employee assignment history.'
      });
    }

    // 10. Incident Reports
    if (canSee('incident-reports-view')) {
      functions.push({
        icon: '⚠️',
        title: 'Incident & Observation Reports',
        mode: canEdit('incident-reports-view') ? 'Can File Reports' : 'View Only',
        desc: 'Review safety incident reports, near-miss observations, root cause analyses, and action plans.'
      });
    }

    // 10b. Site Audits
    if (canSee('site-audits-view')) {
      functions.push({
        icon: '📋',
        title: 'Project Site Audits',
        mode: canEdit('site-audits-view') ? 'Can Log & Review Audits' : 'View Only',
        desc: 'Inspect field site audit reports, job coverage, foreman notes, corrective actions, and attached site photos.'
      });
    }

    // 11. Procurement & POs
    if (canSee('procurement-view')) {
      functions.push({
        icon: '🛒',
        title: 'Purchase Needs & Orders',
        mode: canEdit('procurement-view') ? 'Can Manage Orders' : 'View Only',
        desc: 'Review equipment replenishment needs, vendor catalog orders, and glove/sleeve requisitions.'
      });
    }

    // 12. Weekly Summary Briefing
    if (canSee('weekly-summary-view')) {
      functions.push({
        icon: '📊',
        title: 'Weekly Executive Briefing Workspace',
        mode: 'View Briefing',
        desc: 'Access executive safety compliance summaries, compliance charts, and Monday morning company briefings.'
      });
    }

    // 13. Camera Scanner (Universal Helper)
    functions.push({
      icon: '📷',
      title: 'ESL Barcode & QR Camera Scanner',
      mode: 'Field Camera Tool',
      desc: 'Use your phone or tablet camera directly in the app to scan rubber glove tags or equipment barcodes to instantly pull up records.'
    });

    const appUrl = (localStorage.getItem('sa_web_app_url') || 'https://codybechdol.github.io/safety-assistant/desktop/').trim();
    const subject = `🛡️ Safety Assistant Access & Welcome Guide — ${displayName}`;

    // Generate Plain Text
    let plainText = `SAFETY ASSISTANT — WELCOME & FIELD ACCESS GUIDE\n`;
    plainText += `Mountain Power Safety Department\n`;
    plainText += `======================================================\n\n`;
    plainText += `Hi ${displayName},\n\n`;
    plainText += `You have been granted access to the Mountain Power Safety Assistant App. This application provides real-time access to our safety compliance system, rubber PPE & equipment tracking, certifications, and scheduling.\n\n`;
    plainText += `------------------------------------------------------\n`;
    plainText += `1. YOUR APP ACCESS & LOGIN CREDENTIALS\n`;
    plainText += `------------------------------------------------------\n`;
    plainText += `• Web / App Link: ${appUrl}\n`;
    plainText += `• Your Account Name: ${displayName}\n`;
    plainText += `• Your 4-Digit Security PIN: ${pin}\n`;
    if (email) plainText += `• Registered Notification Email: ${email}\n`;
    plainText += `\nHOW TO LOG IN (3 EASY STEPS):\n`;
    plainText += `1. Open the app link in Chrome, Safari, or Edge on your phone, tablet, or laptop.\n`;
    plainText += `2. In the top navigation bar, click on the User Account button (showing 👤 or 👑).\n`;
    plainText += `3. Select your name "${displayName}" from the dropdown and enter your 4-digit PIN: ${pin}.\n\n`;
    plainText += `------------------------------------------------------\n`;
    plainText += `2. 100% OFFLINE CAPABLE (WORKS IN THE FIELD)\n`;
    plainText += `------------------------------------------------------\n`;
    plainText += `The Safety Assistant is an offline-first app. Once loaded, you can bookmark the page or add it to your home screen. When working in remote Montana locations without cellular service, all permitted data and tools remain fully functional on your device. Any changes you make offline automatically synchronize the moment your device reconnects to Wi-Fi or cellular service.\n\n`;
    plainText += `------------------------------------------------------\n`;
    plainText += `3. YOUR PERMITTED FUNCTIONS & QUICK-START GUIDE\n`;
    plainText += `------------------------------------------------------\n`;
    plainText += `Based on your role (${role}) and account configuration, you have access to the following tools:\n\n`;

    functions.forEach(f => {
      plainText += `• ${f.title} [${f.mode}]\n`;
      plainText += `  ${f.desc}\n`;
      if (Array.isArray(f.subItems) && f.subItems.length > 0) {
        f.subItems.forEach(s => {
          plainText += `    - ${s.name} [${s.mode}]: ${s.detail}\n`;
        });
      }
      plainText += `\n`;
    });

    plainText += `------------------------------------------------------\n`;
    plainText += `4. AUTOMATIC WEEKLY SAFETY REPORT INCLUSION\n`;
    plainText += `------------------------------------------------------\n`;
    plainText += `Because your notification email (${email || 'your email'}) is registered, you are automatically included in the Safety Assistant Monday Morning Briefing distribution list. Every Monday morning, you will receive our company safety compliance summary, upcoming equipment change-outs, and important field updates directly in your inbox.\n\n`;
    plainText += `------------------------------------------------------\n`;
    plainText += `QUESTIONS OR NEED ASSISTANCE?\n`;
    plainText += `------------------------------------------------------\n`;
    plainText += `If you have any questions, need to adjust your permissions, or need help setting up your phone or tablet, please contact me directly.\n\n`;
    plainText += `Stay safe,\n`;
    plainText += `Cody Bechdol\n`;
    plainText += `Master Admin / Safety Coordinator\n`;
    plainText += `Mountain Power\n`;

    return {
      displayName,
      email,
      pin,
      role,
      location,
      appUrl,
      subject,
      functions,
      plainText
    };
  }

  openWelcomeLetterModal(displayName) {
    let modal = document.getElementById('welcome-letter-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'welcome-letter-modal';
      modal.className = 'modal-overlay';
      document.body.appendChild(modal);
    }

    modal.style.zIndex = '13000';
    modal.style.background = 'rgba(0, 0, 0, 0.75)';
    modal.style.pointerEvents = 'auto';

    const data = this.buildWelcomeLetterData(displayName);

    modal.innerHTML = `
      <div class="modal-box" style="max-width: 780px; width: 95%; max-height: 92vh; display: flex; flex-direction: column; overflow: hidden; background: #0f172a; border: 1px solid rgba(245, 158, 11, 0.4); border-radius: 12px; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.75);">
        
        <!-- Modal Header -->
        <div class="modal-header" style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); border-bottom: 1px solid rgba(245, 158, 11, 0.35); padding: 14px 20px; display: flex; justify-content: space-between; align-items: center;">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 20px;">✉️</span>
            <div>
              <div style="font-weight: 800; font-size: 16px; color: #f8fafc;">
                Welcome Letter & Field Access Guide
              </div>
              <div style="font-size: 11.5px; color: #94a3b8;">
                Personalized for <strong style="color: #60a5fa;">${this.escapeHtml(data.displayName)}</strong> (${this.escapeHtml(data.role)})
              </div>
            </div>
          </div>
          <button class="btn btn-secondary" style="padding: 2px 8px; font-size: 13px;" onclick="const m=document.getElementById('welcome-letter-modal'); if(m){m.style.display='none'; m.classList.remove('active');}">✕</button>
        </div>

        <!-- Recipient & Credentials Summary Bar -->
        <div style="background: rgba(30, 41, 59, 0.75); border-bottom: 1px solid rgba(148, 163, 184, 0.2); padding: 12px 20px; display: grid; grid-template-columns: 1.5fr 1fr 100px; gap: 12px; align-items: center;">
          <div>
            <label style="display: block; font-size: 10.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">TO (NOTIFICATION EMAIL)</label>
            <input type="email" id="wl-recipient-email-input" class="sheet-search" style="width: 100%; font-size: 12.5px; padding: 4px 8px; color: #93c5fd;" value="${this.escapeHtml(data.email)}" placeholder="Enter employee email...">
          </div>
          <div>
            <label style="display: block; font-size: 10.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">SUBJECT</label>
            <input type="text" id="wl-subject-input" class="sheet-search" style="width: 100%; font-size: 12px; padding: 4px 8px; color: #f8fafc;" value="${this.escapeHtml(data.subject)}">
          </div>
          <div>
            <label style="display: block; font-size: 10.5px; font-weight: 700; color: #fbbf24; text-transform: uppercase; text-align: center;">ACCESS PIN</label>
            <input type="text" id="wl-pin-input" class="sheet-search" maxlength="8" style="width: 100%; font-size: 14px; font-weight: 800; font-family: monospace; text-align: center; color: #fbbf24; padding: 4px 6px;" value="${this.escapeHtml(data.pin)}">
          </div>
        </div>

        <!-- Scrollable Letter Preview Area -->
        <div class="modal-body" style="padding: 20px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 16px;">
          
          <div id="wl-letter-container" style="background: var(--bg-card, #1e293b); border: 1px solid var(--border-color, #334155); border-radius: 10px; padding: 22px; font-family: system-ui, -apple-system, sans-serif; line-height: 1.6; color: #f8fafc;">
            
            <!-- Letter Branded Header -->
            <div style="display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid rgba(59, 130, 246, 0.35); padding-bottom: 14px; margin-bottom: 18px; flex-wrap: wrap; gap: 12px;">
              <div>
                <div style="font-size: 18px; font-weight: 800; color: #60a5fa; display: flex; align-items: center; gap: 8px;">
                  <span>🛡️</span> MOUNTAIN POWER SAFETY ASSISTANT
                </div>
                <div style="font-size: 12px; color: #94a3b8; margin-top: 2px;">
                  Field & Office Safety Management System · Montana
                </div>
              </div>
              <div style="text-align: right; font-size: 11px; color: #94a3b8;">
                <div><strong>Issued By:</strong> Cody Bechdol (Master Admin)</div>
                <div><strong>Date:</strong> ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}</div>
              </div>
            </div>

            <div style="font-size: 14px; color: #e2e8f0; margin-bottom: 14px;">
              Hi <strong>${this.escapeHtml(data.displayName)}</strong>,
            </div>

            <p style="font-size: 13px; color: #cbd5e1; margin: 0 0 16px 0;">
              You have been granted access to the <strong>Mountain Power Safety Assistant</strong>. This application provides real-time access to our safety compliance tracking, rubber PPE & line tool testing schedules, certifications, and crew planning.
            </p>

            <!-- Credentials Box -->
            <div style="background: rgba(15, 23, 42, 0.7); border: 1px solid rgba(59, 130, 246, 0.4); border-radius: 8px; padding: 14px 16px; margin-bottom: 18px; display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px;">
              <div>
                <div style="font-size: 11px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">APP WEB LINK</div>
                <div style="font-size: 13px; font-weight: 700; color: #38bdf8; margin-top: 2px; word-break: break-all;">
                  <a href="${data.appUrl}" target="_blank" style="color: #38bdf8; text-decoration: underline;">Open Safety Assistant</a>
                </div>
              </div>
              <div>
                <div style="font-size: 11px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">YOUR USER ACCOUNT</div>
                <div style="font-size: 14px; font-weight: 800; color: #f8fafc; margin-top: 2px;">
                  👤 ${this.escapeHtml(data.displayName)}
                </div>
              </div>
              <div>
                <div style="font-size: 11px; font-weight: 700; color: #fbbf24; text-transform: uppercase;">YOUR 4-DIGIT PIN</div>
                <div style="font-size: 16px; font-weight: 900; font-family: monospace; color: #fbbf24; margin-top: 2px; letter-spacing: 2px;">
                  🔒 ${this.escapeHtml(data.pin)}
                </div>
              </div>
            </div>

            <!-- Login Instructions -->
            <div style="background: rgba(30, 41, 59, 0.5); border-left: 3px solid #3b82f6; border-radius: 4px; padding: 10px 14px; margin-bottom: 20px;">
              <div style="font-size: 12px; font-weight: 800; color: #93c5fd; margin-bottom: 4px;">
                📲 HOW TO LOG IN (3 EASY STEPS):
              </div>
              <ol style="margin: 0; padding-left: 18px; font-size: 12.5px; color: #cbd5e1; line-height: 1.6;">
                <li>Open the web link in Chrome, Safari, or Edge on your phone, tablet, or laptop.</li>
                <li>In the top bar, click the User Account button (showing 👤 or 👑).</li>
                <li>Select your name <strong>"${this.escapeHtml(data.displayName)}"</strong> and enter your 4-digit PIN: <strong>${this.escapeHtml(data.pin)}</strong>.</li>
              </ol>
            </div>

            <!-- 100% Offline Support Box -->
            <div style="background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 8px; padding: 12px 14px; margin-bottom: 20px;">
              <div style="font-size: 12.5px; font-weight: 800; color: #34d399; display: flex; align-items: center; gap: 6px; margin-bottom: 4px;">
                <span>📶</span> 100% OFFLINE CAPABLE (WORKS IN THE FIELD)
              </div>
              <div style="font-size: 12px; color: #a7f3d0; line-height: 1.5;">
                The Safety Assistant is an offline-first app. Bookmark the page on your phone or tablet. When you are out in remote areas without cellular service, you can still open the app, inspect your permitted tools, and enter records. All changes will automatically synchronize the moment your device reconnects to Wi-Fi or cell service.
              </div>
            </div>

            <!-- Permitted Functions Header -->
            <div style="font-size: 13.5px; font-weight: 800; color: #f8fafc; border-bottom: 1px solid rgba(148, 163, 184, 0.25); padding-bottom: 6px; margin-bottom: 12px; display: flex; align-items: center; justify-content: space-between;">
              <span>🛠️ YOUR PERMITTED TOOLS & QUICK-START GUIDE</span>
              <span style="font-size: 11px; color: #94a3b8;">${data.functions.length} Workspaces Activated</span>
            </div>

            <!-- Functions Grid / Cards -->
            <div style="display: flex; flex-direction: column; gap: 10px; margin-bottom: 20px;">
              ${data.functions.map(f => `
                <div style="background: rgba(15, 23, 42, 0.6); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 6px; padding: 10px 14px;">
                  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; flex-wrap: wrap; gap: 6px;">
                    <div style="font-size: 13px; font-weight: 700; color: #f8fafc; display: flex; align-items: center; gap: 6px;">
                      <span>${f.icon}</span> <span>${this.escapeHtml(f.title)}</span>
                    </div>
                    <span class="badge" style="background: ${f.mode.toLowerCase().includes('edit') || f.mode.toLowerCase().includes('generation') ? 'rgba(16, 185, 129, 0.2)' : 'rgba(59, 130, 246, 0.2)'}; color: ${f.mode.toLowerCase().includes('edit') || f.mode.toLowerCase().includes('generation') ? '#6ee7b7' : '#93c5fd'}; border: 1px solid currentColor; font-size: 10.5px; font-weight: 700; padding: 1px 7px; border-radius: 4px;">
                      ${this.escapeHtml(f.mode)}
                    </span>
                  </div>
                  <div style="font-size: 12px; color: #cbd5e1; line-height: 1.45;">
                    ${this.escapeHtml(f.desc)}
                  </div>
                  ${Array.isArray(f.subItems) && f.subItems.length > 0 ? `
                    <div style="margin-top: 8px; display: flex; flex-direction: column; gap: 4px; padding-left: 10px; border-left: 2px solid rgba(59, 130, 246, 0.3);">
                      ${f.subItems.map(s => `
                        <div style="font-size: 11.5px; color: #94a3b8;">
                          <strong style="color: #cbd5e1;">${this.escapeHtml(s.name)}</strong> (${this.escapeHtml(s.mode)}): ${this.escapeHtml(s.detail)}
                        </div>
                      `).join('')}
                    </div>
                  ` : ''}
                </div>
              `).join('')}
            </div>

            <!-- Weekly Safety Report Inclusion Banner -->
            <div style="background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 8px; padding: 12px 14px; margin-bottom: 20px;">
              <div style="font-size: 12.5px; font-weight: 800; color: #fbbf24; display: flex; align-items: center; gap: 6px; margin-bottom: 4px;">
                <span>📬</span> AUTOMATIC WEEKLY SAFETY REPORT INCLUSION
              </div>
              <div style="font-size: 12px; color: #fde68a; line-height: 1.5;">
                Because your notification email (${this.escapeHtml(data.email || 'your email')}) is registered, you are automatically enrolled in the <strong>Safety Assistant Monday Morning Briefing</strong> distribution list. Every Monday, you will receive our company safety compliance summary, upcoming equipment change-out notices, and important field updates directly in your inbox.
              </div>
            </div>

            <!-- Sign-off -->
            <div style="margin-top: 18px; border-top: 1px solid rgba(148, 163, 184, 0.2); padding-top: 14px; font-size: 12.5px; color: #cbd5e1;">
              <div>If you have any questions, need to adjust your permissions, or need help setting up your device, please reach out directly.</div>
              <div style="margin-top: 10px; font-weight: 700; color: #f8fafc;">
                Stay safe,<br>
                <span style="color: #60a5fa;">Cody Bechdol</span><br>
                <span style="font-size: 11px; font-weight: 500; color: #94a3b8;">Master Admin / Safety Coordinator · Mountain Power</span>
              </div>
            </div>

          </div>

        </div>

        <!-- Modal Footer Actions -->
        <div class="modal-footer" style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); border-top: 1px solid rgba(148, 163, 184, 0.2); padding: 12px 20px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
          <div style="display: flex; gap: 8px;">
            <button class="btn btn-secondary" style="font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px;" onclick="window.employeeProfileEngine.copyWelcomeLetterText('${this.escapeJs(data.displayName)}')">
              <span>📋</span> Copy Plain Text
            </button>
            <button class="btn btn-secondary" style="font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px;" onclick="window.employeeProfileEngine.printWelcomeLetter('${this.escapeJs(data.displayName)}')">
              <span>🖨️</span> Print / Save PDF
            </button>
          </div>
          <div style="display: flex; gap: 8px;">
            <button class="btn btn-secondary" style="font-size: 12px; font-weight: 700; color: #60a5fa; border-color: rgba(59, 130, 246, 0.4); display: inline-flex; align-items: center; gap: 6px;" onclick="window.employeeProfileEngine.openWelcomeLetterInEmail('gmail', '${this.escapeJs(data.displayName)}')">
              <span>🌐</span> Open in Gmail
            </button>
            <button class="btn btn-primary" style="font-size: 12px; font-weight: 700; background: linear-gradient(135deg, #10b981 0%, #059669 100%); border: none; display: inline-flex; align-items: center; gap: 6px;" onclick="window.employeeProfileEngine.openWelcomeLetterInEmail('mailto', '${this.escapeJs(data.displayName)}')">
              <span>📧</span> Open in Email Client
            </button>
            <button class="btn btn-secondary" style="font-size: 12px;" onclick="const m=document.getElementById('welcome-letter-modal'); if(m){m.style.display='none'; m.classList.remove('active');}">
              Close
            </button>
          </div>
        </div>

      </div>
    `;

    modal.style.display = 'flex';
    modal.classList.add('active');
  }

  sendOrCopyAppInvite(displayName) {
    this.openWelcomeLetterModal(displayName);
  }

  copyWelcomeLetterText(displayName) {
    const data = this.buildWelcomeLetterData(displayName);
    const plainText = data.plainText;
    try {
      navigator.clipboard.writeText(plainText);
      if (typeof window.showToast === 'function') {
        window.showToast(`📋 Welcome letter & guide copied to clipboard!`);
      } else {
        alert('📋 Welcome letter copied to clipboard!');
      }
    } catch {
      alert('Could not copy to clipboard automatically.');
    }
  }

  openWelcomeLetterInEmail(client = 'mailto', displayName) {
    const data = this.buildWelcomeLetterData(displayName);
    const emailInput = document.getElementById('wl-recipient-email-input');
    const subjectInput = document.getElementById('wl-subject-input');

    const email = (emailInput ? emailInput.value : data.email).trim();
    const subject = (subjectInput ? subjectInput.value : data.subject).trim();
    const body = data.plainText;

    if (!email) {
      if (typeof window.showToast === 'function') {
        window.showToast('⚠️ Please enter a recipient email address.', true);
      }
      emailInput?.focus();
      return;
    }

    try {
      navigator.clipboard.writeText(body);
      if (typeof window.showToast === 'function') {
        window.showToast(`📋 Letter copied & opening email client for ${email}...`);
      }
    } catch { /* ignore */ }

    if (client === 'gmail') {
      const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      window.open(gmailUrl, '_blank');
    } else {
      const mailtoUrl = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      window.open(mailtoUrl, '_blank');
    }
  }

  printWelcomeLetter(displayName) {
    const container = document.getElementById('wl-letter-container');
    if (!container) return;

    const printWin = window.open('', '_blank', 'width=900,height=800');
    if (!printWin) {
      alert('⚠️ Popup blocked. Please allow popups to print the welcome letter.');
      return;
    }

    printWin.document.open();
    printWin.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Safety Assistant Welcome & Field Access Guide — ${this.escapeHtml(displayName)}</title>
        <style>
          body {
            font-family: system-ui, -apple-system, sans-serif;
            background: #ffffff;
            color: #0f172a;
            padding: 24px;
            margin: 0;
            line-height: 1.5;
          }
          div, p, span, strong {
            color: #0f172a !important;
          }
          div[style*="background: rgba"] {
            background: #f8fafc !important;
            border: 1px solid #cbd5e1 !important;
          }
          a {
            color: #0284c7 !important;
          }
          @media print {
            body { padding: 0; }
          }
        </style>
      </head>
      <body>
        ${container.innerHTML}
        <script>
          window.onload = function() {
            window.print();
          };
        </script>
      </body>
      </html>
    `);
    printWin.document.close();
  }

  async saveEmployeeDetails(displayName) {
    if (!displayName) return;
    const empTable = this.db.getTable('employees');
    if (!empTable || !empTable.rows) {
      alert('Employees table not available.');
      return;
    }

    const row = empTable.rows.find(r => this.isNameMatch(r['Employee Name'] || r['Name'] || '', displayName));
    if (!row) {
      alert(`Could not find record for "${displayName}" in active Employees sheet.`);
      return;
    }

    const getVal = (id) => {
      const el = document.getElementById(id);
      return el ? el.value.trim() : '';
    };

    const newPhone = getVal('edit-emp-phone');
    const newEmail = getVal('edit-emp-email');
    const newMpEmail = getVal('edit-emp-mp-email');
    const newNotifEmail = getVal('edit-emp-notif-email');
    const newGlove = getVal('edit-emp-glove-size');
    const newSleeve = getVal('edit-emp-sleeve-size');
    const newClass = getVal('edit-emp-classification');
    const newSecJob = getVal('edit-emp-sec-job');
    const newAltNames = getVal('edit-emp-alt-names');
    const newHireRaw = getVal('edit-emp-hire-date');
    const newStatusChoice = getVal('edit-emp-status');
    const approvedSleevesEl = document.getElementById('edit-emp-approved-sleeves');
    if (approvedSleevesEl && !approvedSleevesEl.disabled && window.ppeTrackingEngine && typeof window.ppeTrackingEngine.setEmployeeApprovedForSleeves === 'function') {
      window.ppeTrackingEngine.setEmployeeApprovedForSleeves(displayName, Boolean(approvedSleevesEl.checked), { silent: true });
    }

    let formattedHireDate = '';
    let newStatus = newStatusChoice || '';
    if (newHireRaw) {
      const parsed = this.parseDate(newHireRaw);
      if (parsed) {
        formattedHireDate = this.formatDateDisplay(parsed);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const checkDate = new Date(parsed.getTime());
        checkDate.setHours(0, 0, 0, 0);
        if (checkDate > today) {
          newStatus = 'Pending';
        } else if (newStatusChoice === 'Pending') {
          newStatus = 'Active';
        }
      }
    }

    const headers = empTable.headers || [];
    const getFieldKey = (target) => headers.find(h => h.toLowerCase().trim() === target.toLowerCase().trim()) || target;

    const phoneKey = getFieldKey('Phone Number');
    const emailKey = getFieldKey('Email Address');
    const mpEmailKey = getFieldKey('MP Email');
    const notifEmailKey = getFieldKey('Notification Emails');
    const gloveKey = getFieldKey('Glove Size');
    const sleeveKey = getFieldKey('Sleeve Size');
    const classKey = getFieldKey('Job Classification');
    const secJobKey = getFieldKey('Secondary Job Number');
    const altKey = getFieldKey('Alternate Names');
    const hireKey = getFieldKey('Hire Date');
    const statusKey = getFieldKey('Status');
    const locKey = getFieldKey('Location');

    const prevNotifEmail = String(row[notifEmailKey] || row['Notification Emails'] || '').trim();
    const isMasterAdmin = Boolean(window.supabaseSync && window.supabaseSync.isMasterAdmin());

    const updatedFields = {
      [phoneKey]: newPhone,
      [emailKey]: newEmail,
      [mpEmailKey]: newMpEmail,
      [gloveKey]: newGlove,
      [sleeveKey]: newSleeve,
      [classKey]: newClass,
      [secJobKey]: newSecJob,
      [altKey]: newAltNames
    };

    // Only Master Admin (Cody Bechdol) can edit Notification Emails and configure App Invite & Permissions
    if (isMasterAdmin) {
      updatedFields[notifEmailKey] = newNotifEmail;
      if (window.supabaseSync && typeof window.supabaseSync.upsertAccountFromEmployeeProfile === 'function') {
        const enabledEl = document.getElementById('emp-perm-account-enabled');
        const pinEl = document.getElementById('emp-perm-pin-input');
        const accEnabled = enabledEl ? Boolean(enabledEl.checked) : Boolean(newNotifEmail);
        const accPin = pinEl ? pinEl.value.trim() : '2468';
        const perms = this.collectPermissionsFromDOM();
        window.supabaseSync.upsertAccountFromEmployeeProfile({
          name: displayName,
          email: newNotifEmail,
          phone: newPhone,
          pin: accPin,
          enabled: accEnabled,
          permissions: perms
        });
      }
    }

    if (newStatus) {
      if (statusKey) {
        updatedFields[statusKey] = newStatus;
      }
      const curLocRaw = String(row[locKey] || row['Location'] || 'Helena').trim();
      let cleanCity = curLocRaw.replace(/\s*\([^)]*\)/g, '').trim();
      if (!cleanCity || ['vacation', 'light duty', 'leave', 'medical', 'weeds', "worker's comp", 'unassigned', 'previous employee'].includes(cleanCity.toLowerCase())) {
        cleanCity = 'Helena';
      }
      const nonFieldStatuses = ['vacation', 'light duty', 'weeds', 'leave', 'medical'];
      if (nonFieldStatuses.includes(newStatus.toLowerCase())) {
        updatedFields[locKey] = `${cleanCity} (${newStatus})`;
        if (newStatus.toLowerCase() === 'weeds') {
          const jobKey = headers.find(h => /^(job\s*#|job\s*number)$/i.test(h)) || 'Job Number';
          updatedFields[jobKey] = 'Weeds';
        }
      } else if (newStatus === 'Active' || newStatus === 'Pending') {
        updatedFields[locKey] = cleanCity;
      }
    }

    if (formattedHireDate) {
      updatedFields[hireKey] = formattedHireDate;
    }

    Object.assign(row, updatedFields);
    const empRowIdx = row._rowIdx || (empTable.rows.indexOf(row) + 2);

    if (window.sheetNavigator && typeof window.sheetNavigator.syncRowToRawGrid === 'function') {
      window.sheetNavigator.syncRowToRawGrid(empTable, row);
    } else if (empTable.rawGrid && empTable.rawGrid[empRowIdx - 1]) {
      headers.forEach((h, hIdx) => {
        if (updatedFields[h] !== undefined) {
          empTable.rawGrid[empRowIdx - 1][hIdx] = updatedFields[h];
        }
      });
    }

    await this.db.addMutation({
      action: 'UPDATE_ROW',
      sheetName: empTable.name,
      tableKey: 'employees',
      employeeName: displayName,
      row: empRowIdx,
      itemIdentifier: displayName,
      updatedFields: updatedFields
    });

    // If activated, remove any rogue PREV EMP reclaim row for this employee from glove_swaps
    if (newStatus === 'Active') {
      const gSwaps = this.db.getTable('glove_swaps');
      if (gSwaps && Array.isArray(gSwaps.rows)) {
        const rogueIdx = gSwaps.rows.findIndex(r => {
          const empField = String(r['Employee'] || r['Assigned To'] || '').trim().toLowerCase();
          const daysLeft = String(r['Days Left'] || '').trim().toUpperCase();
          return empField === displayName.toLowerCase() && daysLeft.includes('PREV EMP');
        });
        if (rogueIdx !== -1) {
          const removedRow = gSwaps.rows.splice(rogueIdx, 1)[0];
          if (gSwaps.rawGrid && removedRow && removedRow._rowIdx) {
            const gridIdx = gSwaps.rawGrid.findIndex((r, idx) => idx + 1 === removedRow._rowIdx);
            if (gridIdx !== -1) {
              gSwaps.rawGrid.splice(gridIdx, 1);
            }
          }
        }
      }
    }

    // Sync updated classification into any active Crew Structure Plans so Crew Planning cards reflect it immediately
    if (newClass && this.db.snapshot?.configs?.crew_structure_plans) {
      const plans = this.db.snapshot.configs.crew_structure_plans;
      Object.values(plans).forEach(plan => {
        if (!plan) return;
        (plan.crews || []).forEach(c => {
          (c.members || []).forEach(m => {
            if (m && this.isNameMatch(m.name || '', displayName)) {
              m.classification = newClass;
            }
          });
        });
        if (plan.sidePane) {
          Object.values(plan.sidePane).forEach(list => {
            if (Array.isArray(list)) {
              list.forEach(item => {
                if (item && this.isNameMatch(item.name || '', displayName)) {
                  item.classification = newClass;
                }
              });
            }
          });
        }
      });
    }

    // Auto-sync updated glove & sleeve sizes directly to any pending swap rows ("Needs Equipment")
    if (newGlove) {
      await this.syncEmployeeSizeToSwaps(displayName, 'gloves', newGlove);
    }
    if (newSleeve) {
      await this.syncEmployeeSizeToSwaps(displayName, 'sleeves', newSleeve);
    }

    await this.db.persistSnapshot(this.db.snapshot);

    // Refresh profile modal
    this.openProfileModal(displayName, 'details');

    if (window.sheetNavigator) {
      window.sheetNavigator.renderCurrentSheet();
    }

    if (isMasterAdmin && newNotifEmail && newNotifEmail !== prevNotifEmail) {
      setTimeout(() => {
        if (confirm(`✉️ Notification Email saved for ${displayName} (${newNotifEmail}).\n\nWould you like to preview and send their Welcome Letter & Field Access Guide now?`)) {
          this.openWelcomeLetterModal(displayName);
        }
      }, 350);
    }
  }

  /**
   * Automatically updates swap sheets when employee size is saved/changed,
   * matching an available on-shelf inventory item without having to re-generate swaps.
   */
  async syncEmployeeSizeToSwaps(displayName, itemType, newSize) {
    if (!displayName || !newSize) return;
    const cleanSize = String(newSize).replace(/^(none|n\/a|tbd|—|-)$/i, '').trim();
    if (!cleanSize) return;

    const isGlove = (itemType === 'glove' || itemType === 'gloves');
    const swapKey = isGlove ? 'glove_swaps' : 'sleeve_swaps';
    const invKey = isGlove ? 'gloves' : 'sleeves';

    const swapTable = this.db.getTable(swapKey);
    const invTable = this.db.getTable(invKey);
    if (!swapTable) return;

    const rows = swapTable.rows || [];
    const grid = swapTable.rawGrid || [];

    // Find any row for this employee where size was missing or Needs Size
    let matchedRow = rows.find(r => {
      const emp = String(r['Employee'] || r['Assigned To'] || '').trim();
      return this.isNameMatch(emp, displayName);
    });

    let gridIdx = -1;
    let gridRow = null;
    for (let i = 0; i < grid.length; i++) {
      const gEmp = String(grid[i]?.[0] || '').trim();
      if (this.isNameMatch(gEmp, displayName)) {
        gridIdx = i;
        gridRow = grid[i];
        break;
      }
    }

    if (!matchedRow && !gridRow) return;

    // Check if the row currently needs size or is a Needs Equipment row
    const curSize = String((matchedRow && matchedRow['Size']) || (gridRow && gridRow[2]) || '').trim();
    const curPick = String((matchedRow && (matchedRow['Pick List Item #'] || matchedRow['Pick List Glove #'] || matchedRow['Pick List Sleeve #'])) || (gridRow && gridRow[6]) || '').trim();
    const curStat = String((matchedRow && matchedRow['Status']) || (gridRow && gridRow[7]) || '').trim().toLowerCase();

    const isNeedsSizeState = curSize.includes('Needs Size') || curPick.includes('Needs Size') || curStat.includes('needs size') || !curSize || curSize === '—';
    if (!isNeedsSizeState && curSize === cleanSize) return; // Size unchanged

    // Determine target class
    let targetClass = 2;
    if (matchedRow && (matchedRow['Class'] || matchedRow['KV'])) {
      const m = String(matchedRow['Class'] || matchedRow['KV']).match(/\d+/);
      if (m) targetClass = parseInt(m[0], 10);
    } else {
      const pref = this.getPreferredPpeClass(displayName, isGlove ? 'gloves' : 'sleeves');
      const m = String(pref || '').match(/\d+/);
      if (m) targetClass = parseInt(m[0], 10);
    }

    // Try to find available on-shelf inventory item of the new size
    let pickedItemNum = '—';
    let pickStatus = 'Need to Purchase ❌';
    let pickListItemData = null;
    let isSizeUp = false;

    if (invTable && Array.isArray(invTable.rows)) {
      const useSize = isGlove ? parseFloat(cleanSize) : cleanSize;

      // Exact match
      const exactMatch = invTable.rows.find(it => {
        const stat = String(it['Status'] || '').trim().toLowerCase();
        const isOnShelf = stat === 'on shelf' || stat === 'in stock';
        const iClass = parseInt(String(it['Class'] || '').replace(/\D/g, '') || '0', 10);
        const iSize = isGlove ? parseFloat(it['Size']) : String(it['Size'] || '').trim();
        const sizeMatch = isGlove ? (iSize === useSize) : (iSize.toLowerCase() === useSize.toLowerCase());
        const pf = String(it['Picked For'] || '').trim().toLowerCase();
        const notReservedOther = !pf || pf.includes(displayName.toLowerCase());
        return isOnShelf && iClass === targetClass && sizeMatch && notReservedOther;
      });

      if (exactMatch) {
        pickedItemNum = String(exactMatch['Item #'] || exactMatch['Glove'] || exactMatch['Sleeve'] || exactMatch['ESL ID'] || '').trim();
        pickStatus = 'Needs Equipment';
        pickListItemData = exactMatch;
      } else if (isGlove && !isNaN(useSize)) {
        // Size up match (+0.5)
        const sizeUpMatch = invTable.rows.find(it => {
          const stat = String(it['Status'] || '').trim().toLowerCase();
          const isOnShelf = stat === 'on shelf' || stat === 'in stock';
          const iClass = parseInt(String(it['Class'] || '').replace(/\D/g, '') || '0', 10);
          const iSize = parseFloat(it['Size']);
          const pf = String(it['Picked For'] || '').trim().toLowerCase();
          const notReservedOther = !pf || pf.includes(displayName.toLowerCase());
          return isOnShelf && iClass === targetClass && iSize === useSize + 0.5 && notReservedOther;
        });

        if (sizeUpMatch) {
          pickedItemNum = String(sizeUpMatch['Item #'] || sizeUpMatch['Glove'] || sizeUpMatch['Sleeve'] || sizeUpMatch['ESL ID'] || '').trim();
          pickStatus = 'Needs Equipment (Size Up) ⚠️';
          pickListItemData = sizeUpMatch;
          isSizeUp = true;
        }
      }
    }

    // Update row object
    if (matchedRow) {
      matchedRow['Size'] = cleanSize;
      matchedRow['Pick List Item #'] = pickedItemNum;
      ['Pick List Glove #', 'Pick List Sleeve #', 'Pick List Blanket #', 'Pick List MACK #'].forEach(k => {
        if (k in matchedRow) matchedRow[k] = pickedItemNum;
      });
      matchedRow['Status'] = pickStatus;
      if (pickListItemData) {
        matchedRow['Stage 1 Pick Status'] = pickListItemData['Status'] || 'On Shelf';
        matchedRow['Stage 1 Pick Assigned'] = pickListItemData['Assigned To'] || 'On Shelf';
        const rawDate = pickListItemData['Test Date'] || pickListItemData['Date Assigned'];
        const parsedD = rawDate ? this.parseDate(rawDate) : null;
        matchedRow['Stage 1 Pick Date'] = parsedD ? this.formatDateDisplay(parsedD) : (rawDate || '');
      }
    }

    // Update raw grid row
    if (gridRow) {
      gridRow[2] = cleanSize;       // Col C: Size
      gridRow[6] = pickedItemNum;   // Col G: Pick List Item #
      gridRow[7] = pickStatus;      // Col H: Status
      if (pickListItemData) {
        gridRow[10] = pickListItemData['Status'] || 'On Shelf';
        gridRow[11] = pickListItemData['Assigned To'] || 'On Shelf';
        const rawDate = pickListItemData['Test Date'] || pickListItemData['Date Assigned'];
        const parsedD = rawDate ? this.parseDate(rawDate) : null;
        gridRow[12] = parsedD ? this.formatDateDisplay(parsedD) : (rawDate || '');
      }
    }

    if (this.db && typeof this.db.saveManualPick === 'function' && pickedItemNum !== '—') {
      const oldItem = (matchedRow && matchedRow['Current Glove #']) || (gridRow && gridRow[1]) || '';
      this.db.saveManualPick(swapKey, displayName, oldItem, pickedItemNum, pickStatus, false);
    }

    if (typeof this.db.markTableDirty === 'function') {
      this.db.markTableDirty(swapKey);
    }
    await this.db.persistSnapshot(this.db.snapshot);

    if (window.sheetNavigator && window.sheetNavigator.currentSheetKey === swapKey) {
      window.sheetNavigator.renderCurrentSheet();
    }
  }

  /**
   * Helper to retrieve consistent item identifier
   */
  getItemIdentifier(item) {
    if (!item) return '—';
    return String(item['Glove'] || item['Sleeve'] || item['Item #'] || item['Item'] || item['ESL ID'] || Object.values(item)[0] || '—').trim();
  }

  /**
   * Resolves rubber class approval for a given location (e.g. 'CL2', 'CL3', 'CL2 & CL3', 'None')
   */
  getLocationRubberClassApproval(location) {
    if (window.ppeTrackingEngine && typeof window.ppeTrackingEngine.getLocationRubberClassApproval === 'function') {
      return window.ppeTrackingEngine.getLocationRubberClassApproval(location);
    }
    if (!location) return 'CL2';
    const locClean = String(location).replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();

    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (window.localDB ? window.localDB.getSnapshot() : null);
    const locTable = snap?.tables?.['locations'];
    if (locTable && locTable.rows) {
      const matches = locTable.rows.filter(r => {
        const lName = String(r['Location'] || Object.values(r)[0] || '').replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
        return lName === locClean;
      });
      if (matches.length > 0) {
        let match = matches[0];
        if (matches.length > 1) {
          const canonical = matches.find(m => {
            const dt = Number(m['Drive Time (min)'] !== undefined ? m['Drive Time (min)'] : m['Drive Time']);
            const dir = String(m['Direction'] || '').toLowerCase();
            return dt === 0 || dir === 'home';
          });
          if (canonical) {
            match = canonical;
          } else {
            const nonDefault = matches.find(m => {
              const a = String(m['Rubber Class Approval'] || m['Approval'] || Object.values(m)[6] || '').trim().toUpperCase();
              return a && a !== 'CL2';
            });
            match = nonDefault || matches[matches.length - 1];
          }
        }
        const app = String(match['Rubber Class Approval'] || match['Approval'] || Object.values(match)[6] || '').trim().toUpperCase();
        if (app) return app;
      }
    }

    const defaults = {
      'big sky': 'CL3',
      'belgrade': 'CL2 & CL3',
      'belgrade dock': 'CL2 & CL3',
      'dillon': 'CL2 & CL3',
      'great falls': 'CL2 & CL3',
      'hamilton': 'CL2 & CL3',
      'livingston': 'CL2 & CL3',
      'melville': 'CL2 & CL3',
      'billings': 'CL2',
      'bozeman': 'CL2',
      'butte': 'CL2',
      'elliston': 'CL2',
      'ennis': 'CL2',
      'helena': 'CL2 & CL3',
      'kalispell': 'CL2',
      'missoula': 'CL2',
      'three forks': 'CL2',
      'office/management': 'None'
    };
    return defaults[locClean] || 'CL2';
  }

  /**
   * Checks if an item class (e.g. 0, 2, 3) is approved for a given location approval
   */
  isItemClassApprovedForLocation(itemClass, locationApproval) {
    if (window.ppeTrackingEngine && typeof window.ppeTrackingEngine.isItemClassApprovedForLocation === 'function') {
      return window.ppeTrackingEngine.isItemClassApprovedForLocation(itemClass, locationApproval);
    }
    const app = String(locationApproval || 'CL2').trim().toUpperCase();
    if (app === 'NONE') return false;

    let c = null;
    if (itemClass !== null && itemClass !== undefined && itemClass !== '' && itemClass !== '—' && itemClass !== '-') {
      const m = String(itemClass).match(/\b([0-4])\b/);
      if (m) c = parseInt(m[1], 10);
    }

    if (c === 0) return true;
    if (c === 2) return app === 'CL2' || app === 'CL2 & CL3' || app === 'BOTH';
    if (c === 3) return app === 'CL3' || app === 'CL2 & CL3' || app === 'BOTH';
    return true;
  }

  /**
   * Renders the progressive Rubber PPE Compliance & Quick Assign section for tracked classifications
   * Rules:
   * - SUP, GF, F, JRY: Require Gloves & Sleeves
   * - AP 1-3: Require Gloves ONLY (Sleeves NOT required)
   * - AP 4-7: Require Gloves & Sleeves
   * Workflow Layers:
   * - Layer 1: Missing Size -> Prompt for size inline, save to Contact & Details
   * - Layer 2: Size on record -> Scan on-shelf inventory; show 1-click Quick Assign
   * - Layer 3: Out of stock -> Prompt to add to Purchase Needs workspace & POs
   */
  renderRubberPpeComplianceSection(data) {
    if (!data) return '';
    const empName = data.displayName || data.name || '';
    const classMeta = (window.ppeTrackingEngine && typeof window.ppeTrackingEngine.parseTrackedClassification === 'function')
      ? window.ppeTrackingEngine.parseTrackedClassification(data.role)
      : null;

    const isExcluded = !!(window.ppeTrackingEngine && typeof window.ppeTrackingEngine.isEmployeeExcluded === 'function' && window.ppeTrackingEngine.isEmployeeExcluded(empName, data.jobNumber));
    const isSwapsExcluded = !!(window.ppeTrackingEngine && typeof window.ppeTrackingEngine.isEmployeeSwapsExcluded === 'function' && window.ppeTrackingEngine.isEmployeeSwapsExcluded(empName));
    const baseCrew = (data.jobNumber ? String(data.jobNumber).replace(/\.\d+.*$/, '').trim() : '') ||
      (window.ppeTrackingEngine && typeof window.ppeTrackingEngine.getEmployeeBaseCrew === 'function' ? window.ppeTrackingEngine.getEmployeeBaseCrew(empName) : '');

    // If explicitly excluded from Rubber PPE tracking due to non-electric crew discipline (Gas, Substation, Mechanic)
    if (isExcluded) {
      const codeLabel = classMeta ? classMeta.code : (data.role || 'Exempt');
      return `
        <div class="ppe-profile-compliance-card" style="background: rgba(148, 163, 184, 0.08); border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 8px; padding: 12px 16px; margin-bottom: 18px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 20px;">🚫</span>
            <div>
              <div style="font-size: 13px; font-weight: 700; color: #cbd5e1; display: flex; align-items: center; gap: 6px;">
                <span>Exempt from Rubber PPE Compliance Tracker</span>
                <span class="badge" style="background: rgba(148, 163, 184, 0.2); color: #94a3b8; font-size: 10px; padding: 1px 6px; border-radius: 4px;">
                  ${this.escapeHtml(codeLabel)} (Exempt)
                </span>
              </div>
              <div style="font-size: 11.5px; color: #94a3b8; margin-top: 2px;">
                This crew discipline (${this.escapeHtml(baseCrew || 'Specialized')}) does not require rubber PPE.
              </div>
            </div>
          </div>
        </div>
      `;
    }

    let prefixBanner = '';
    if (isSwapsExcluded) {
      prefixBanner = `
        <div class="ppe-profile-swaps-excluded-card" style="background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 8px; padding: 10px 14px; margin-bottom: 14px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 18px;">🚫</span>
            <div>
              <div style="font-size: 12.5px; font-weight: 700; color: #fbbf24; display: flex; align-items: center; gap: 6px;">
                <span>Excluded from Rubber PPE Tracking, Swaps & Purchase Needs</span>
                <span class="badge" style="background: rgba(245, 158, 11, 0.2); color: #fde68a; font-size: 10px; padding: 1px 6px; border-radius: 4px;">
                  Crew ${this.escapeHtml(baseCrew || 'Current')}
                </span>
              </div>
              <div style="font-size: 11px; color: #fcd34d; margin-top: 2px;">
                This employee is excluded from Rubber PPE alerts, Glove/Sleeve Swaps, and Purchase Needs while on Crew ${this.escapeHtml(baseCrew || 'current')}. Automatically re-included if moved to another crew.
              </div>
            </div>
          </div>
          <button type="button" class="btn btn-sm" onclick="if(window.ppeTrackingEngine){ window.ppeTrackingEngine.setEmployeeExcluded('${this.escapeJs(empName)}', false); if(window.employeeProfileEngine){ window.employeeProfileEngine.openProfileModal('${this.escapeJs(empName)}', 'equipment'); } }" style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; font-size: 11px; padding: 3px 8px; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;">
            <span>↩</span> Re-Include in PPE Tracking
          </button>
        </div>
      `;
    }

    const excludeBtnHtml = isSwapsExcluded
      ? `<button type="button" class="btn btn-xs btn-secondary" onclick="if(window.ppeTrackingEngine){ window.ppeTrackingEngine.setEmployeeExcluded('${this.escapeJs(empName)}', false); if(window.employeeProfileEngine){ window.employeeProfileEngine.openProfileModal('${this.escapeJs(empName)}', 'equipment'); } }" style="font-size: 10px; padding: 2px 6px; color: #34d399; border-color: rgba(16, 185, 129, 0.3);" title="Re-include this employee in Swaps & Purchase Needs">
          ↩ Include in Swaps
        </button>`
      : `<button type="button" class="btn btn-xs btn-secondary" onclick="if(window.ppeTrackingEngine){ window.ppeTrackingEngine.promptExcludeEmployee('${this.escapeJs(empName)}'); if(window.employeeProfileEngine){ window.employeeProfileEngine.openProfileModal('${this.escapeJs(empName)}', 'equipment'); } }" style="font-size: 10px; padding: 2px 6px; color: #94a3b8; border-color: rgba(148, 163, 184, 0.3);" title="Exclude this employee from Swaps & Purchase Needs while on Crew ${this.escapeHtml(baseCrew || 'current')}">
          🚫 Exclude from Swaps
        </button>`;

    const allEq = data.assignedEquipment || [];
    const hasGloves = allEq.some(e => e.eqKey === 'gloves');
    const hasSleeves = allEq.some(e => e.eqKey === 'sleeves');

    // Also check staged Packed For Delivery items & Approved for Sleeves override via ppeTrackingEngine
    const isSleeveApproved = !!(window.ppeTrackingEngine && typeof window.ppeTrackingEngine.isEmployeeApprovedForSleeves === 'function' && window.ppeTrackingEngine.isEmployeeApprovedForSleeves(empName, data.alternateNames || ''));
    let pickedGloves = [];
    let pickedSleeves = [];
    if (window.ppeTrackingEngine && typeof window.ppeTrackingEngine.compileAuditData === 'function') {
      const ppeAudit = window.ppeTrackingEngine.compileAuditData();
      const ppeRec = (ppeAudit?.records || []).find(r => window.ppeTrackingEngine.isNameMatch(r.name, empName));
      if (ppeRec) {
        pickedGloves = ppeRec.pickedGloves || [];
        pickedSleeves = ppeRec.pickedSleeves || [];
      }
    }
    const hasOrPickedGloves = hasGloves || pickedGloves.length > 0;
    const hasOrPickedSleeves = hasSleeves || pickedSleeves.length > 0;
    const effectiveNeedsSleeves = Boolean((classMeta && classMeta.needsSleeves) || isSleeveApproved);

    // 1. Fully equipped / staged with both Gloves & Sleeves
    if (hasOrPickedGloves && hasOrPickedSleeves) {
      const codeLabel = classMeta ? classMeta.code : (data.role || 'Equipped');
      const ruleText = classMeta
        ? (isSleeveApproved && !classMeta.needsSleeves ? `${classMeta.code}: Gloves AND Sleeves (⚡ Approved for Sleeves)` : classMeta.ruleSummary)
        : 'Rubber Gloves and Sleeves are both assigned or staged for delivery.';
      const glovePill = hasGloves
        ? `<span style="background: rgba(16, 185, 129, 0.15); color: #6ee7b7; padding: 2px 8px; border-radius: 4px; border: 1px solid rgba(16, 185, 129, 0.25);">🧤 Gloves Assigned (Size ${this.escapeHtml(data.gloveSize || 'Std')})</span>`
        : `<span style="background: rgba(14, 165, 233, 0.2); color: #7dd3fc; padding: 2px 8px; border-radius: 4px; border: 1px solid rgba(56, 189, 248, 0.4);">🚚 Gloves Picked For Delivery (#${this.escapeHtml(pickedGloves[0].itemNum)})</span>`;
      const sleevePill = hasSleeves
        ? `<span style="background: rgba(16, 185, 129, 0.15); color: #6ee7b7; padding: 2px 8px; border-radius: 4px; border: 1px solid rgba(16, 185, 129, 0.25);">🦾 Sleeves Assigned (Size ${this.escapeHtml(data.sleeveSize || 'Std')})</span>`
        : `<span style="background: rgba(14, 165, 233, 0.2); color: #7dd3fc; padding: 2px 8px; border-radius: 4px; border: 1px solid rgba(56, 189, 248, 0.4);">🚚 Sleeves Picked For Delivery (#${this.escapeHtml(pickedSleeves[0].itemNum)})</span>`;
      return prefixBanner + `
        <div class="ppe-profile-compliance-card" style="background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 8px; padding: 12px 16px; margin-bottom: 18px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 20px;">🛡️</span>
            <div>
              <div style="font-size: 13px; font-weight: 700; color: #6ee7b7; display: flex; align-items: center; gap: 6px;">
                <span>✓ Rubber PPE Compliant</span>
                <span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #34d399; font-size: 10px; padding: 1px 6px; border-radius: 4px;">
                  ${this.escapeHtml(codeLabel)}
                </span>
              </div>
              <div style="font-size: 11.5px; color: #a7f3d0; margin-top: 2px;">
                ${this.escapeHtml(ruleText)}
              </div>
            </div>
          </div>
          <div style="display: flex; gap: 6px; font-size: 11px; flex-wrap: wrap; align-items: center;">
            ${glovePill}
            ${sleevePill}
            ${classMeta ? excludeBtnHtml : ''}
          </div>
        </div>
      `;
    }

    // 2. Tracked AP 1-3 (NOT sleeve-approved): Gloves only required and assigned/staged
    if (classMeta && !effectiveNeedsSleeves && hasOrPickedGloves) {
      const glovePill = hasGloves
        ? `<span style="background: rgba(16, 185, 129, 0.15); color: #6ee7b7; padding: 2px 8px; border-radius: 4px; border: 1px solid rgba(16, 185, 129, 0.25);">🧤 Gloves Assigned (Size ${this.escapeHtml(data.gloveSize || 'Std')})</span>`
        : `<span style="background: rgba(14, 165, 233, 0.2); color: #7dd3fc; padding: 2px 8px; border-radius: 4px; border: 1px solid rgba(56, 189, 248, 0.4);">🚚 Gloves Picked For Delivery (#${this.escapeHtml(pickedGloves[0].itemNum)})</span>`;
      return prefixBanner + `
        <div class="ppe-profile-compliance-card" style="background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 8px; padding: 12px 16px; margin-bottom: 18px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 20px;">🛡️</span>
            <div>
              <div style="font-size: 13px; font-weight: 700; color: #6ee7b7; display: flex; align-items: center; gap: 6px;">
                <span>✓ Rubber PPE Compliant</span>
                <span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #34d399; font-size: 10px; padding: 1px 6px; border-radius: 4px;">
                  ${this.escapeHtml(classMeta.code)}
                </span>
              </div>
              <div style="font-size: 11.5px; color: #a7f3d0; margin-top: 2px;">
                ${this.escapeHtml(classMeta.ruleSummary)} · Required equipment active.
              </div>
            </div>
          </div>
          <div style="display: flex; gap: 6px; font-size: 11px; flex-wrap: wrap; align-items: center;">
            ${glovePill}
            ${excludeBtnHtml}
          </div>
        </div>
      `;
    }

    // If classification is not tracked for mandatory PPE and not sleeve-approved, or employee is on the exclusion list, do not show missing warnings
    if ((!classMeta && !isSleeveApproved) || isSwapsExcluded) return prefixBanner;

    const effectiveMeta = classMeta
      ? { ...classMeta, needsSleeves: effectiveNeedsSleeves }
      : { code: data.role || 'Approved', needsGloves: false, needsSleeves: true, ruleSummary: 'Approved for Rubber Sleeves' };

    const needsGloves = !!effectiveMeta.needsGloves;
    const needsSleeves = !!effectiveMeta.needsSleeves;

    const missingGloves = needsGloves && !hasOrPickedGloves;
    const missingSleeves = needsSleeves && !hasOrPickedSleeves;

    if (!missingGloves && !missingSleeves) {
      return prefixBanner;
    }

    const bottomExcludeBtn = isSwapsExcluded
      ? `<button type="button" class="btn btn-sm" onclick="if(window.ppeTrackingEngine){ window.ppeTrackingEngine.setEmployeeExcluded('${this.escapeJs(empName)}', false); if(window.employeeProfileEngine){ window.employeeProfileEngine.openProfileModal('${this.escapeJs(empName)}', 'equipment'); } }" style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; font-size: 11px; padding: 3px 10px; border-radius: 4px; display: inline-flex; align-items: center; gap: 5px; cursor: pointer;" title="Re-include this employee in Swaps & Purchase Needs">
          <span>↩</span> Re-Include in Swaps & Purchase Needs
        </button>`
      : `<button type="button" class="btn btn-sm" onclick="if(window.ppeTrackingEngine){ window.ppeTrackingEngine.promptExcludeEmployee('${this.escapeJs(empName)}'); if(window.employeeProfileEngine){ window.employeeProfileEngine.openProfileModal('${this.escapeJs(empName)}', 'equipment'); } }" style="background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.3); color: #fca5a5; font-size: 11px; padding: 3px 10px; border-radius: 4px; display: inline-flex; align-items: center; gap: 5px; cursor: pointer;" title="Exclude this employee from Swaps pages and Purchase Needs while on Crew ${this.escapeHtml(baseCrew || 'current')}">
          🚫 Exclude from Swaps & Needs (Crew ${this.escapeHtml(baseCrew || 'Current')})
        </button>`;

    let html = prefixBanner + `<div class="ppe-compliance-action-section" style="margin-bottom: 20px; display: flex; flex-direction: column; gap: 14px;">`;
    if (missingGloves) {
      html += this.renderPpeItemProgressiveWorkflow(data, effectiveMeta, 'gloves');
    }
    if (missingSleeves) {
      html += this.renderPpeItemProgressiveWorkflow(data, effectiveMeta, 'sleeves');
    }
    html += `
      <div style="display: flex; justify-content: flex-end; align-items: center; padding-top: 4px;">
        ${bottomExcludeBtn}
      </div>
    `;
    html += `</div>`;
    return html;
  }

  /**
   * Retrieves the employee's preferred voltage class for gloves or sleeves (defaults to Class 2)
   */
  getPreferredPpeClass(displayName, itemType) {
    const isGlove = itemType === 'gloves';
    const snap = this.db?.getSnapshot?.();

    // 1. Check existing swap row for an explicitly recorded Class
    const swapKey = isGlove ? 'glove_swaps' : 'sleeve_swaps';
    const swapTable = snap?.tables?.[swapKey];
    if (swapTable && swapTable.rows) {
      const row = swapTable.rows.find(r => this.isNameMatch(r['Employee'] || r['Employee Name'] || '', displayName));
      if (row && (row['Class'] || row['KV'])) {
        const cStr = String(row['Class'] || row['KV']).trim();
        if (cStr) {
          return cStr.toLowerCase().startsWith('class') ? cStr : `Class ${cStr}`;
        }
      }
    }

    // 2. Check localStorage saved preferences
    try {
      const stored = localStorage.getItem('sa_emp_preferred_classes');
      if (stored) {
        const prefMap = JSON.parse(stored);
        const key = `${displayName.trim().toLowerCase()}_${itemType}`;
        if (prefMap[key]) return prefMap[key];
      }
    } catch (e) {
      // ignore
    }

    // 3. Check any active or history inventory item for this employee
    const invKey = isGlove ? 'gloves' : 'sleeves';
    const invTable = snap?.tables?.[invKey];
    if (invTable && invTable.rows) {
      const held = invTable.rows.find(r => this.isNameMatch(r['Assigned To'] || r['Holder'] || '', displayName));
      if (held && held['Class']) {
        const cStr = String(held['Class']).trim();
        if (cStr) return cStr.toLowerCase().startsWith('class') ? cStr : `Class ${cStr}`;
      }
    }

    // 4. Default: Class 2 is standard lineworker safety class for both gloves and sleeves
    return 'Class 2';
  }

  /**
   * Saves employee preferred voltage class
   */
  setPreferredPpeClass(displayName, itemType, classVal) {
    if (!displayName || !classVal) return;
    const norm = classVal.toLowerCase().startsWith('class') ? classVal : `Class ${classVal}`;
    try {
      const stored = localStorage.getItem('sa_emp_preferred_classes');
      const prefMap = stored ? JSON.parse(stored) : {};
      const key = `${displayName.trim().toLowerCase()}_${itemType}`;
      prefMap[key] = norm;
      localStorage.setItem('sa_emp_preferred_classes', JSON.stringify(prefMap));
    } catch (e) {
      console.warn('Could not save PPE class preference:', e);
    }
  }

  /**
   * Updates voltage class on the fly from the profile card (persisting to swap queue & snapshot)
   */
  async setPurchaseNeedClass(displayName, itemType, newClass) {
    if (!displayName || !newClass) return;
    const isGlove = itemType === 'gloves';
    const normClass = newClass.toLowerCase().startsWith('class') ? newClass : `Class ${newClass}`;
    this.setPreferredPpeClass(displayName, itemType, normClass);

    const swapKey = isGlove ? 'glove_swaps' : 'sleeve_swaps';
    const snap = this.db.getSnapshot();
    if (snap && snap.tables) {
      const swapTable = snap.tables[swapKey];
      if (swapTable && swapTable.rows) {
        const row = swapTable.rows.find(r => this.isNameMatch(r['Employee'] || r['Employee Name'] || '', displayName));
        if (row) {
          row['Class'] = normClass;
          row['Urgency'] = 'Immediate';
          row['Days Left'] = 0;
        }
      }
      const needsTable = snap.tables['safety_equipment_needs'];
      if (needsTable && needsTable.rows) {
        const nRow = needsTable.rows.find(r => this.isNameMatch(r['Employee'] || '', displayName) && (isGlove ? (r['Item Type'] || '').includes('Glove') : (r['Item Type'] || '').includes('Sleeve')));
        if (nRow) {
          nRow['Class'] = normClass;
          nRow['Urgency'] = 'Immediate';
        }
      }
      if (typeof this.db.markTableDirty === 'function') {
        this.db.markTableDirty([swapKey, 'safety_equipment_needs']);
      }
      if (typeof this.db.persistSnapshot === 'function') {
        await this.db.persistSnapshot(snap);
      }
    }

    if (window.procurementEngine && typeof window.procurementEngine.loadData === 'function') {
      window.procurementEngine.loadData();
    }

    if (typeof window.showToast === 'function') {
      window.showToast(`Updated ${isGlove ? 'Glove' : 'Sleeve'} preference to ${normClass} (Urgency: Immediate)`, 'info');
    }

    const modalBody = document.getElementById('employee-profile-modal-body');
    if (modalBody) {
      this.renderModalContent(modalBody);
    }
  }

  /**
   * Renders the 3-layer progressive workflow card for gloves or sleeves
   */
  renderPpeItemProgressiveWorkflow(data, classMeta, itemType) {
    const isGlove = itemType === 'gloves';
    const label = isGlove ? 'Rubber Gloves' : 'Rubber Sleeves';
    const icon = isGlove ? '🧤' : '🦾';
    const curSize = String(isGlove ? (data.gloveSize || '') : (data.sleeveSize || '')).trim();
    let curClass = this.getPreferredPpeClass(data.displayName, itemType);
    const empLoc = data.location || 'Helena';
    const locApproval = this.getLocationRubberClassApproval(empLoc);

    // If current class preference is not approved for employee's location, default to Class 2
    if (!this.isItemClassApprovedForLocation(curClass, locApproval)) {
      curClass = 'Class 2';
    }

    const invKey = isGlove ? 'gloves' : 'sleeves';
    const swapKey = isGlove ? 'glove_swaps' : 'sleeve_swaps';
    const themeColor = isGlove ? '#38bdf8' : '#c084fc';
    const themeBg = isGlove ? 'rgba(14, 165, 233, 0.08)' : 'rgba(168, 85, 247, 0.08)';
    const themeBorder = isGlove ? 'rgba(56, 189, 248, 0.35)' : 'rgba(168, 85, 247, 0.35)';
    const themePillBg = isGlove ? 'rgba(14, 165, 233, 0.18)' : 'rgba(168, 85, 247, 0.18)';
    const themeBadgeColor = isGlove ? '#38bdf8' : '#d8b4fe';
    const sizes = isGlove
      ? ['8', '8.5', '9', '9.5', '10', '10.5', '11', '11.5', '12']
      : ['Regular', 'Large', 'X-Large'];
    const classOptions = isGlove ? ['Class 0', 'Class 2', 'Class 3'] : ['Class 2', 'Class 3'];

    const hasSize = curSize && curSize !== 'N/A' && curSize !== '—' && curSize !== '-' && curSize.toLowerCase() !== 'null' && curSize.toLowerCase() !== 'undefined';

    // LAYER 1: If no size assigned, prompt for size inline and save to Contact & Details
    if (!hasSize) {
      return `
        <div style="background: ${themeBg}; border: 1px solid ${themeBorder}; border-radius: 8px; padding: 16px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
            <div style="font-size: 14px; font-weight: 800; color: #f8fafc; display: flex; align-items: center; gap: 8px;">
              <span>${icon}</span>
              <span>${label} Required for <span style="color: ${themeColor};">${this.escapeHtml(classMeta.code)}</span></span>
            </div>
            <span class="badge" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4); font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 4px;">
              ⚠️ Step 1: Assign Size & Class
            </span>
          </div>

          <div style="font-size: 12.5px; color: #cbd5e1; margin-bottom: 12px; line-height: 1.5;">
            Classification <strong>${this.escapeHtml(classMeta.code)}</strong> requires ${label.toLowerCase()}, but no size is currently recorded for <strong>${this.escapeHtml(data.displayName)}</strong>. Select their size and voltage class below to log to their <strong>Contact & Details</strong> section and check on-shelf inventory:
          </div>

          <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap;">
            <div style="display: flex; align-items: center; gap: 6px;">
              <label for="profile-assign-${itemType}-size-select" style="font-size: 12px; font-weight: 700; color: #94a3b8;">Size:</label>
              <select id="profile-assign-${itemType}-size-select" class="form-control" style="font-size: 13px; font-weight: 700; padding: 6px 12px; background: var(--bg-primary); border: 1px solid ${themeBorder}; border-radius: 6px; color: #fff; min-width: 120px;">
                <option value="" disabled selected>-- Size --</option>
                ${sizes.map(s => `<option value="${s}">Size ${s}</option>`).join('')}
              </select>
            </div>
            <div style="display: flex; align-items: center; gap: 6px;">
              <label for="profile-assign-${itemType}-class-select" style="font-size: 12px; font-weight: 700; color: #94a3b8;">Class:</label>
              <select id="profile-assign-${itemType}-class-select" class="form-control" style="font-size: 13px; font-weight: 700; padding: 6px 12px; background: var(--bg-primary); border: 1px solid ${themeBorder}; border-radius: 6px; color: #fff; min-width: 150px;">
                ${classOptions.map(c => {
                  const isApproved = this.isItemClassApprovedForLocation(c, locApproval);
                  const disNote = !isApproved ? ` (Disallowed for ${this.escapeHtml(empLoc)})` : '';
                  return `<option value="${c}" ${c === curClass ? 'selected' : ''}>${c}${c === 'Class 2' ? ' (17kV Standard)' : c === 'Class 0' ? ' (1kV)' : ' (26.5kV)'}${disNote}</option>`;
                }).join('')}
              </select>
            </div>
            <button type="button" class="btn btn-primary" style="padding: 7px 18px; font-size: 12.5px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px; background: #2563eb; border: none; box-shadow: 0 2px 6px rgba(37, 99, 235, 0.3);"
                    onclick="window.employeeProfileEngine.savePpeSizeAndContinue('${this.escapeJs(data.displayName)}', '${itemType}')">
              <span>💾</span> Save & Check Inventory
            </button>
          </div>
        </div>
      `;
    }

    // LAYER 2 & 3: Size is assigned! Query on-shelf inventory for matching size
    const snap = this.db.getSnapshot();
    const invTable = snap?.tables?.[invKey];
    const allRows = invTable?.rows || [];

    const NON_ASSIGNED_STATUSES = new Set(['on shelf', 'shelf', 'unassigned', '']);
    const onShelfItems = allRows.filter(r => {
      const status = String(r['Status'] || '').trim().toLowerCase();
      const assignedTo = String(r['Assigned To'] || r['Holder'] || '').trim().toLowerCase();
      return NON_ASSIGNED_STATUSES.has(status) || NON_ASSIGNED_STATUSES.has(assignedTo);
    });

    // Separate matching size items into approved vs disallowed for employee's location
    const matchingShelfItems = [];
    const disallowedShelfItems = [];
    for (const r of onShelfItems) {
      const s = String(r['Size'] || '').trim().toLowerCase();
      if (s === curSize.toLowerCase()) {
        const itemClass = r['Class'];
        if (this.isItemClassApprovedForLocation(itemClass, locApproval)) {
          matchingShelfItems.push(r);
        } else {
          disallowedShelfItems.push(r);
        }
      }
    }

    // LAYER 2: Matching approved item(s) found on shelf -> Display Quick Assign
    if (matchingShelfItems.length > 0) {
      return `
        <div style="background: ${themeBg}; border: 1px solid ${themeBorder}; border-radius: 8px; padding: 16px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
            <div style="font-size: 14px; font-weight: 800; color: #f8fafc; display: flex; align-items: center; gap: 8px;">
              <span>${icon}</span>
              <span>${label} Ready for Assignment</span>
              <span class="badge" style="background: ${themePillBg}; color: ${themeBadgeColor}; border: 1px solid ${themeBorder}; font-size: 11px; padding: 2px 8px; border-radius: 4px;">
                Size ${this.escapeHtml(curSize)} · ${this.escapeHtml(curClass)} · ${this.escapeHtml(locApproval)}
              </span>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.4); font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 4px;">
                ✅ ${matchingShelfItems.length} On Shelf
              </span>
              <button class="btn btn-secondary" style="padding: 2px 8px; font-size: 11px;" onclick="window.employeeProfileEngine.promptChangePpeSize('${this.escapeJs(data.displayName)}', '${itemType}', '${this.escapeJs(curSize)}')">
                ✏️ Change Size
              </button>
            </div>
          </div>

          <div style="font-size: 12.5px; color: #cbd5e1; margin-bottom: 12px;">
            Size <strong>${this.escapeHtml(curSize)}</strong> is logged in <strong>Contact & Details</strong>. Found <strong>${matchingShelfItems.length}</strong> matching item(s) currently <strong>On Shelf</strong> approved for <strong>${this.escapeHtml(empLoc)}</strong> (${this.escapeHtml(locApproval)}):
          </div>

          ${disallowedShelfItems.length > 0 ? `
            <div style="font-size: 11.5px; color: #fbbf24; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 6px; padding: 6px 10px; margin-bottom: 10px;">
              ⚠️ Note: <strong>${disallowedShelfItems.length}</strong> additional size ${this.escapeHtml(curSize)} item(s) on shelf are excluded because their class is not approved for ${this.escapeHtml(empLoc)} (${this.escapeHtml(locApproval)} approval).
            </div>
          ` : ''}

          <div style="overflow-x: auto; max-height: 240px; overflow-y: auto; border: 1px solid var(--border-color); border-radius: 6px;">
            <table class="data-table" style="width: 100%; font-size: 12px; border-collapse: collapse;">
              <thead>
                <tr style="background: var(--bg-tertiary); position: sticky; top: 0; z-index: 2;">
                  <th style="padding: 6px 10px; text-align: left;">Item #</th>
                  <th style="padding: 6px 10px; text-align: center;">ESL ID</th>
                  <th style="padding: 6px 10px; text-align: center;">Class</th>
                  <th style="padding: 6px 10px; text-align: center;">Test Date</th>
                  <th style="padding: 6px 10px; text-align: center;">Location</th>
                  <th style="padding: 6px 10px; text-align: right;">Action</th>
                </tr>
              </thead>
              <tbody>
                ${matchingShelfItems.map(item => {
                  const itNum = this.getItemIdentifier(item);
                  const eslId = String(item['ESL ID'] || '—').trim();
                  const itemClass = String(item['Class'] || (isGlove ? '2' : '2')).trim();
                  const testDate = String(item['Test Date'] || '—').trim();
                  const loc = String(item['Location'] || data.location || 'Helena').trim();
                  return `
                    <tr style="border-bottom: 1px solid rgba(255,255,255,0.05); background: rgba(255,255,255,0.01);">
                      <td style="padding: 6px 10px; font-weight: 700; color: #60a5fa;">#${this.escapeHtml(itNum)}</td>
                      <td style="padding: 6px 10px; text-align: center; color: #94a3b8; font-family: monospace;">${this.escapeHtml(eslId)}</td>
                      <td style="padding: 6px 10px; text-align: center; color: #cbd5e1;">Cl ${this.escapeHtml(itemClass)}</td>
                      <td style="padding: 6px 10px; text-align: center; color: #cbd5e1;">${this.escapeHtml(testDate)}</td>
                      <td style="padding: 6px 10px; text-align: center; color: #94a3b8;">${this.escapeHtml(loc)}</td>
                      <td style="padding: 6px 10px; text-align: right;">
                        <button type="button" class="btn btn-primary" style="padding: 3px 12px; font-size: 11.5px; font-weight: 700; display: inline-flex; align-items: center; gap: 4px;"
                                onclick="window.employeeProfileEngine.assignPpeItemFromProfile('${this.escapeJs(itNum)}', '${invKey}', '${this.escapeJs(data.displayName)}', '${this.escapeJs(data.location || 'Helena')}')">
                          <span>➕ Quick Assign</span>
                        </button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }

    // LAYER 3: Out of Stock on shelf -> Ask to add to Purchase Needs section
    const swapTable = snap?.tables?.[swapKey];
    const swapRows = swapTable?.rows || [];
    const swapRow = swapRows.find(r => {
      const rEmp = String(r['Employee'] || r['Employee Name'] || '').trim();
      const rStatus = String(r['Status'] || '').trim().toLowerCase();
      return this.isNameMatch(rEmp, data.displayName) && (rStatus.includes('need to purchase') || rStatus.includes('purchase'));
    });
    const alreadyInNeeds = !!swapRow;
    if (swapRow && (swapRow['Class'] || swapRow['KV'])) {
      const cStr = String(swapRow['Class'] || swapRow['KV']).trim();
      if (cStr) curClass = cStr.toLowerCase().startsWith('class') ? cStr : `Class ${cStr}`;
    }

    return `
      <div style="background: ${themeBg}; border: 1px solid ${themeBorder}; border-radius: 8px; padding: 16px;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
          <div style="font-size: 14px; font-weight: 800; color: #f8fafc; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <span>${icon}</span>
            <span>${label} Out of Stock</span>
            <span class="badge" style="background: ${themePillBg}; color: ${themeBadgeColor}; border: 1px solid ${themeBorder}; font-size: 11px; padding: 2px 8px; border-radius: 4px;">
              Size ${this.escapeHtml(curSize)}
            </span>
            <span class="badge" style="background: rgba(14, 165, 233, 0.18); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.35); font-size: 11px; padding: 2px 8px; border-radius: 4px;">
              ${this.escapeHtml(curClass)}
            </span>
            <span class="badge" style="background: rgba(239, 68, 68, 0.25); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.5); font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 4px; display: inline-flex; align-items: center; gap: 4px;">
              🚨 Urgency: Immediate
            </span>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <span class="badge" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4); font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 4px;">
              ⚠️ 0 Available On Shelf
            </span>
            <button class="btn btn-secondary" style="padding: 2px 8px; font-size: 11px;" onclick="window.employeeProfileEngine.promptChangePpeSize('${this.escapeJs(data.displayName)}', '${itemType}', '${this.escapeJs(curSize)}')">
              ✏️ Change Size
            </button>
          </div>
        </div>

        ${disallowedShelfItems.length > 0 ? `
          <div style="font-size: 12px; color: #fbbf24; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.3); border-radius: 6px; padding: 8px 12px; margin-bottom: 12px; line-height: 1.4;">
            ℹ️ Note: <strong>${disallowedShelfItems.length}</strong> on-shelf item(s) exist in size <strong>${this.escapeHtml(curSize)}</strong>, but all are a voltage class disallowed for <strong>${this.escapeHtml(empLoc)}</strong> (${this.escapeHtml(locApproval)} approval only).
          </div>
        ` : ''}

        <!-- Class Selector & Urgency Banner -->
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; padding: 8px 12px; background: rgba(0,0,0,0.22); border-radius: 6px; border: 1px solid rgba(255,255,255,0.06); flex-wrap: wrap;">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <span style="font-size: 12px; font-weight: 700; color: #94a3b8;">Voltage Class:</span>
            <div style="display: inline-flex; gap: 5px;">
              ${classOptions.map(cOpt => {
                const isSel = (cOpt.toLowerCase() === curClass.toLowerCase());
                const isApproved = this.isItemClassApprovedForLocation(cOpt, locApproval);
                return `
                  <button type="button" class="btn" style="padding: 3px 10px; font-size: 11.5px; font-weight: 700; border-radius: 4px; cursor: pointer; transition: all 0.15s ease; ${isSel ? 'background: #0284c7; color: #fff; border: 1px solid #38bdf8; box-shadow: 0 0 6px rgba(56, 189, 248, 0.4);' : 'background: rgba(255,255,255,0.05); color: #94a3b8; border: 1px solid rgba(255,255,255,0.1);'}"
                          title="${!isApproved ? `Warning: ${cOpt} is not approved for ${empLoc} (${locApproval})` : ''}"
                          onclick="window.employeeProfileEngine.setPurchaseNeedClass('${this.escapeJs(data.displayName)}', '${itemType}', '${cOpt}')">
                    ${cOpt === 'Class 2' ? '⭐ Class 2 (17kV Standard)' : cOpt === 'Class 0' ? 'Class 0 (1kV)' : 'Class 3 (26.5kV)'}${!isApproved ? ' ⚠️' : ''}
                  </button>
                `;
              }).join('')}
            </div>
          </div>
          <div style="font-size: 11px; color: #fca5a5; font-weight: 700; display: flex; align-items: center; gap: 4px;">
            <span>🚨 Urgency: Immediate</span>
            <span style="color: #64748b; font-weight: 400;">(Active worker missing PPE)</span>
          </div>
        </div>

        <div style="font-size: 12.5px; color: #cbd5e1; margin-bottom: 12px; line-height: 1.5;">
          Size <strong>${this.escapeHtml(curSize)}</strong> (<strong>${this.escapeHtml(curClass)}</strong>) is logged in <strong>Contact & Details</strong>, but <strong>no Size ${this.escapeHtml(curSize)} ${this.escapeHtml(curClass)} ${label.toLowerCase()} are currently On Shelf</strong> in inventory.
        </div>

        ${alreadyInNeeds ? `
          <div style="background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 6px; padding: 12px 14px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
            <div style="display: flex; align-items: center; gap: 10px;">
              <span style="font-size: 20px;">🛒</span>
              <div>
                <div style="font-size: 13px; font-weight: 800; color: #6ee7b7; display: flex; align-items: center; gap: 8px;">
                  <span>Queued in Purchase Needs: Size ${this.escapeHtml(curSize)} · ${this.escapeHtml(curClass)} ${label}</span>
                  <span class="badge" style="background: rgba(239, 68, 68, 0.25); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4); font-size: 10.5px; font-weight: 800; padding: 1px 6px; border-radius: 3px;">
                    🔴 Urgency: Immediate
                  </span>
                </div>
                <div style="font-size: 11.5px; color: #94a3b8; margin-top: 2px;">
                  Listed on Purchase Orders with 0 days remaining (Urgency: Immediate) for ${this.escapeHtml(data.displayName)}.
                </div>
              </div>
            </div>
            <button class="btn btn-secondary" style="font-size: 11.5px; padding: 5px 12px; border-color: #10b981; color: #6ee7b7; display: inline-flex; align-items: center; gap: 4px;"
                    onclick="if(window.sheetNavigator){window.sheetNavigator.switchView('procurement-view');} window.employeeProfileEngine.closeProfileModal();">
              <span>📋</span> Open Purchase Orders
            </button>
          </div>
        ` : `
          <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap;">
            <button type="button" class="btn btn-warning" style="background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); color: #fff; border: none; padding: 8px 20px; font-size: 13px; font-weight: 800; display: inline-flex; align-items: center; gap: 7px; box-shadow: 0 2px 8px rgba(245, 158, 11, 0.35); cursor: pointer;"
                    onclick="window.employeeProfileEngine.addToPurchaseNeedsFromProfile('${this.escapeJs(data.displayName)}', '${itemType}', '${this.escapeJs(curSize)}', '${this.escapeJs(curClass)}')">
              <span>🛒</span> Add to Purchase Needs (Size ${this.escapeHtml(curSize)} · ${this.escapeHtml(curClass)})
            </button>
            <div style="display: flex; flex-direction: column;">
              <span style="font-size: 12px; font-weight: 700; color: #fca5a5; display: flex; align-items: center; gap: 4px;">
                <span>🚨</span> Urgency: Immediate
              </span>
              <span style="font-size: 11px; color: var(--text-muted);">
                Queues in Purchase Needs with 0 days remaining for urgent vendor PO.
              </span>
            </div>
          </div>
        `}
      </div>
    `;
  }

  /**
   * Layer 1 Action: Saves PPE size & voltage class to Employees table (Contact & Details), updates memory, and refreshes
   */
  async savePpeSizeAndContinue(displayName, itemType, selectedSize = null, selectedClass = null) {
    if (!displayName) return;
    const isGlove = itemType === 'gloves';
    let size = selectedSize;
    if (!size) {
      const selectEl = document.getElementById(`profile-assign-${itemType}-size-select`);
      size = selectEl ? selectEl.value.trim() : '';
    }
    if (!size) {
      alert(`Please select a ${isGlove ? 'glove' : 'sleeve'} size from the dropdown.`);
      return;
    }

    let classVal = selectedClass;
    if (!classVal) {
      const classSelectEl = document.getElementById(`profile-assign-${itemType}-class-select`);
      if (classSelectEl && classSelectEl.value) {
        classVal = classSelectEl.value.trim();
      }
    }
    if (classVal) {
      this.setPreferredPpeClass(displayName, itemType, classVal);
    }

    const empTable = this.db.getTable('employees');
    if (!empTable || !empTable.rows) {
      alert('Employees sheet not available.');
      return;
    }

    const row = empTable.rows.find(r => this.isNameMatch(r['Employee Name'] || r['Name'] || '', displayName));
    if (!row) {
      alert(`Could not find record for "${displayName}" in Employees sheet.`);
      return;
    }

    const headers = empTable.headers || [];
    const getFieldKey = (target) => headers.find(h => h.toLowerCase().trim() === target.toLowerCase().trim()) || target;
    const targetKey = getFieldKey(isGlove ? 'Glove Size' : 'Sleeve Size');

    row[targetKey] = size;

    if (window.sheetNavigator && typeof window.sheetNavigator.syncRowToRawGrid === 'function') {
      window.sheetNavigator.syncRowToRawGrid(empTable, row);
    }

    const empRowIdx = row._rowIdx || (empTable.rows.indexOf(row) + 2);
    await this.db.addMutation({
      action: 'UPDATE_ROW',
      sheetName: empTable.name,
      tableKey: 'employees',
      employeeName: displayName,
      row: empRowIdx,
      itemIdentifier: displayName,
      updatedFields: { [targetKey]: size }
    });

    const snap = this.db.getSnapshot();
    if (snap && typeof this.db.persistSnapshot === 'function') {
      await this.db.persistSnapshot(snap);
    }

    // Update in-memory profile data
    if (this.currentEmployeeData && this.isNameMatch(this.currentEmployeeData.displayName, displayName)) {
      if (isGlove) {
        this.currentEmployeeData.gloveSize = size;
      } else {
        this.currentEmployeeData.sleeveSize = size;
      }
    }

    // Auto-sync updated size directly to any pending swap rows ("Needs Equipment")
    await this.syncEmployeeSizeToSwaps(displayName, isGlove ? 'gloves' : 'sleeves', size);

    if (typeof window.showToast === 'function') {
      window.showToast(`Saved ${isGlove ? 'Glove' : 'Sleeve'} Size ${size} to Contact & Details for ${displayName}`, 'success');
    }

    // Refresh profile modal
    const modalBody = document.getElementById('employee-profile-modal-body');
    if (modalBody) {
      this.renderModalContent(modalBody);
    }

    // Update PPE audit data and crew card
    if (window.ppeTrackingEngine) {
      window.ppeTrackingEngine.compileAuditData();
      window.ppeTrackingEngine.updateToolbarBadge();
    }
    if (window.sheetNavigator && typeof window.sheetNavigator.renderCurrentSheet === 'function') {
      window.sheetNavigator.renderCurrentSheet();
    }
  }

  /**
   * Prompts user to change their recorded PPE size
   */
  promptChangePpeSize(displayName, itemType, currentSize, currentClass = null) {
    const isGlove = itemType === 'gloves';
    const sizes = isGlove
      ? ['8', '8.5', '9', '9.5', '10', '10.5', '11', '11.5', '12']
      : ['Regular', 'Large', 'X-Large'];
    const curClass = currentClass || this.getPreferredPpeClass(displayName, itemType);

    const newSize = prompt(`Change ${isGlove ? 'Rubber Glove' : 'Rubber Sleeve'} Size for ${displayName}:\nOptions: ${sizes.join(', ')}\n(Current: Size ${currentSize || 'None'})`, currentSize || '');
    if (newSize === null) return;
    const trimmed = newSize.trim();
    if (!trimmed) return;
    this.savePpeSizeAndContinue(displayName, itemType, trimmed, curClass);
  }

  /**
   * Layer 2 Action: 1-click assigns on-shelf PPE gear to employee with date, location, and Change Out Date calculation
   */
  async assignPpeItemFromProfile(itemIdentifier, invKey, displayName, defaultLocation) {
    if (!itemIdentifier || !displayName) return;

    let assignDetails = null;
    if (window.sheetNavigator && typeof window.sheetNavigator.promptAssignItemDetails === 'function') {
      assignDetails = await window.sheetNavigator.promptAssignItemDetails(itemIdentifier, displayName, defaultLocation);
    } else {
      const today = new Date();
      const todayFormatted = `${String(today.getMonth() + 1).padStart(2, '0')}/${String(today.getDate()).padStart(2, '0')}/${today.getFullYear()}`;
      assignDetails = { dateAssigned: todayFormatted, location: defaultLocation || 'Helena' };
    }

    if (!assignDetails) return; // User cancelled prompt

    const chosenDate = assignDetails.dateAssigned;
    const chosenLoc = assignDetails.location || defaultLocation || 'Helena';

    const snap = this.db.getSnapshot();
    const table = snap?.tables?.[invKey];
    if (!table || !table.rows) return;

    const targetRow = table.rows.find(r => this.getItemIdentifier(r) === itemIdentifier);
    if (!targetRow) {
      alert(`⚠️ Item #${itemIdentifier} could not be located in ${invKey} table.`);
      return;
    }

    // Safety check against location rubber class approval
    const locApproval = this.getLocationRubberClassApproval(chosenLoc);
    const itemClass = targetRow['Class'];
    if (!this.isItemClassApprovedForLocation(itemClass, locApproval)) {
      const confirmMsg = `⚠️ LOCATION COMPLIANCE WARNING:\n\n` +
        `Location "${chosenLoc}" is approved for ${locApproval} rubber PPE.\n` +
        `Item #${itemIdentifier} is Class ${itemClass}.\n\n` +
        `Assigning this item violates location rubber PPE approval standards.\n\n` +
        `Do you want to override and assign anyway?`;
      if (!confirm(confirmMsg)) {
        return;
      }
    }

    const headers = table.headers || Object.keys(targetRow);
    const assignedCol = headers.find(h => /^(assigned\s*to|holder|assigned)$/i.test(h)) || 'Assigned To';
    const statusCol = headers.find(h => /^status$/i.test(h)) || 'Status';
    const locCol = headers.find(h => /^location$/i.test(h)) || 'Location';
    const dateAssignedCol = headers.find(h => /^(date\s*assigned|date)$/i.test(h)) || 'Date Assigned';
    const chgOutCol = headers.find(h => /^(change\s*out\s*date|changeout\s*date)$/i.test(h)) || 'Change Out Date';
    const pickedCol = headers.find(h => /^picked\s*for$/i.test(h)) || 'Picked For';
    const testDateCol = headers.find(h => /^test\s*date$/i.test(h)) || 'Test Date';

    targetRow[assignedCol] = displayName;
    targetRow[statusCol] = 'Assigned';
    targetRow[locCol] = chosenLoc;
    targetRow[dateAssignedCol] = chosenDate;
    if (pickedCol) targetRow[pickedCol] = '';

    // Calculate Change Out Date
    const testDateVal = testDateCol ? (targetRow[testDateCol] || '') : '';
    if (window.inventoryManager && typeof window.inventoryManager.calculateChangeOutDate === 'function') {
      const calc = window.inventoryManager.calculateChangeOutDate(
        chosenDate || testDateVal,
        chosenLoc,
        displayName,
        invKey,
        { testDate: testDateVal }
      );
      if (calc && calc !== 'N/A' && chgOutCol) {
        targetRow[chgOutCol] = calc;
      }
    }

    // Queue mutations
    const fn = (typeof this.db.addMutation === 'function') ? this.db.addMutation.bind(this.db) : (typeof this.db.queueMutation === 'function' ? this.db.queueMutation.bind(this.db) : null);
    if (fn) {
      const actualRowIdx = targetRow._rowIdx || 2;
      const getColNum = (hName) => (headers.indexOf(hName) + 1);
      const sName = table.name || (invKey === 'gloves' ? 'Gloves' : 'Sleeves');

      await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: invKey, row: actualRowIdx, col: getColNum(assignedCol), header: assignedCol, value: displayName });
      await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: invKey, row: actualRowIdx, col: getColNum(statusCol), header: statusCol, value: 'Assigned' });
      await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: invKey, row: actualRowIdx, col: getColNum(locCol), header: locCol, value: chosenLoc });
      await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: invKey, row: actualRowIdx, col: getColNum(dateAssignedCol), header: dateAssignedCol, value: chosenDate });
      if (pickedCol) await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: invKey, row: actualRowIdx, col: getColNum(pickedCol), header: pickedCol, value: '' });
      if (chgOutCol && targetRow[chgOutCol]) {
        await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: invKey, row: actualRowIdx, col: getColNum(chgOutCol), header: chgOutCol, value: targetRow[chgOutCol] });
      }
    }

    // Record history event
    if (typeof this.db.recordItemHistoryEvent === 'function') {
      try {
        await this.db.recordItemHistoryEvent(table.name || invKey, targetRow, `Assigned to ${displayName}`);
      } catch (e) {
        console.warn('History recording note:', e);
      }
    }

    // Persist snapshot
    if (typeof this.db.persistSnapshot === 'function') {
      await this.db.persistSnapshot(snap);
    }

    // Sync to Trip Planner as a completed task & notify Daily Accomplishments
    if (window.ppeTrackingEngine && typeof window.ppeTrackingEngine.recordAssignmentToTripPlanner === 'function') {
      try {
        await window.ppeTrackingEngine.recordAssignmentToTripPlanner({
          empName: displayName,
          sheetKey: invKey,
          itemIdentifier: itemIdentifier,
          chosenDate: chosenDate,
          chosenLoc: chosenLoc,
          targetRow: targetRow
        });
      } catch (err) {
        console.warn('Trip planner recording note from profile:', err);
      }
    }

    if (typeof window.showToast === 'function') {
      window.showToast(`Assigned ${invKey === 'gloves' ? 'Glove' : 'Sleeve'} #${itemIdentifier} to ${displayName}`, 'success');
    }

    // Refresh profile modal
    this.openProfileModal(displayName, 'equipment');

    // Update PPE audit data & toolbar badge
    if (window.ppeTrackingEngine) {
      window.ppeTrackingEngine.compileAuditData();
      window.ppeTrackingEngine.updateToolbarBadge();
    }

    // Update current sheet view
    if (window.sheetNavigator && typeof window.sheetNavigator.renderCurrentSheet === 'function') {
      window.sheetNavigator.renderCurrentSheet();
    }
  }

  /**
   * Layer 3 Action: Adds item to Purchase Needs in swap sheet & procurement engine with Voltage Class and Immediate Urgency
   */
  async addToPurchaseNeedsFromProfile(displayName, itemType, size, selectedClass = null) {
    if (!displayName || !size) return;
    const isGlove = itemType === 'gloves';
    const swapKey = isGlove ? 'glove_swaps' : 'sleeve_swaps';
    const swapSheetName = isGlove ? 'Glove Swaps' : 'Sleeve Swaps';
    const chosenClass = selectedClass || this.getPreferredPpeClass(displayName, itemType);
    this.setPreferredPpeClass(displayName, itemType, chosenClass);

    const snap = this.db.getSnapshot();
    if (!snap || !snap.tables) return;

    const swapTable = snap.tables[swapKey];
    if (swapTable && swapTable.rows) {
      const headers = swapTable.headers || [
        'Employee', 'Current Item', 'Size', 'Date Assigned', 'Change Out Date',
        'Days Left', 'Pick List Item #', 'Status', 'Picked', 'Date Changed'
      ];

      if (!headers.includes('Class')) headers.push('Class');
      if (!headers.includes('Urgency')) headers.push('Urgency');

      // Check if employee already has a row in this swap table
      let existingRow = swapTable.rows.find(r => this.isNameMatch(r['Employee'] || r['Employee Name'] || '', displayName));

      const fn = (typeof this.db.addMutation === 'function') ? this.db.addMutation.bind(this.db) : (typeof this.db.queueMutation === 'function' ? this.db.queueMutation.bind(this.db) : null);

      if (existingRow) {
        existingRow['Size'] = size;
        existingRow['Class'] = chosenClass;
        existingRow['Status'] = 'Need to Purchase ❌';
        existingRow['Pick List Item #'] = '—';
        existingRow['Urgency'] = 'Immediate';
        existingRow['Days Left'] = 0;

        if (fn) {
          const actualRowIdx = existingRow._rowIdx || (swapTable.rows.indexOf(existingRow) + 2);
          const getColNum = (hName) => {
            const idx = headers.findIndex(h => h.toLowerCase() === hName.toLowerCase());
            return idx !== -1 ? idx + 1 : headers.length;
          };
          const sName = swapTable.name || swapSheetName;
          await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: swapKey, row: actualRowIdx, col: getColNum('Status'), header: 'Status', value: 'Need to Purchase ❌' });
          await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: swapKey, row: actualRowIdx, col: getColNum('Pick List Item #'), header: 'Pick List Item #', value: '—' });
          await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: swapKey, row: actualRowIdx, col: getColNum('Size'), header: 'Size', value: size });
          await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: swapKey, row: actualRowIdx, col: getColNum('Days Left'), header: 'Days Left', value: 0 });
        }
      } else {
        const newRow = {};
        headers.forEach((h, idx) => {
          if (idx === 0) newRow[h] = displayName;
          else if (idx === 1) newRow[h] = '—';
          else if (idx === 2) newRow[h] = size;
          else if (idx === 3) newRow[h] = 'N/A';
          else if (idx === 4) newRow[h] = 'N/A';
          else if (idx === 5) newRow[h] = 0;
          else if (idx === 6) newRow[h] = '—';
          else if (idx === 7) newRow[h] = 'Need to Purchase ❌';
          else if (idx === 8) newRow[h] = 'FALSE';
          else if (idx === 9) newRow[h] = '—';
          else newRow[h] = '';
        });
        newRow['Class'] = chosenClass;
        newRow['Urgency'] = 'Immediate';
        newRow['Days Left'] = 0;

        swapTable.rows.push(newRow);
        if (Array.isArray(swapTable.rawGrid)) {
          swapTable.rawGrid.push(Object.values(newRow));
        }

        if (fn) {
          await fn({
            action: 'ADD_ROW',
            sheetName: swapTable.name || swapSheetName,
            tableKey: swapKey,
            row: swapTable.rows.length + 1,
            rowData: newRow,
            data: newRow
          });
        }
      }
    }

    // Also record in safety_equipment_needs if table exists
    const needsTable = snap.tables['safety_equipment_needs'];
    if (needsTable && needsTable.rows) {
      const today = new Date();
      const todayFormatted = `${String(today.getMonth() + 1).padStart(2, '0')}/${String(today.getDate()).padStart(2, '0')}/${today.getFullYear()}`;
      let existingNeed = needsTable.rows.find(r => this.isNameMatch(r['Employee'] || '', displayName) && (isGlove ? (r['Item Type'] || '').includes('Glove') : (r['Item Type'] || '').includes('Sleeve')));
      if (existingNeed) {
        existingNeed['Size'] = size;
        existingNeed['Class'] = chosenClass;
        existingNeed['Urgency'] = 'Immediate';
        existingNeed['Status'] = 'Pending Purchase';
      } else {
        const needsRow = {
          'Employee': displayName,
          'Item Type': isGlove ? 'Rubber Gloves' : 'Rubber Sleeves',
          'Size': size,
          'Class': chosenClass,
          'Urgency': 'Immediate',
          'Status': 'Pending Purchase',
          'Date Requested': todayFormatted,
          'Notes': `Added from Employee Profile for ${displayName} (Urgency: Immediate)`
        };
        needsTable.rows.push(needsRow);
      }
    }

    // Persist snapshot
    if (typeof this.db.markTableDirty === 'function') {
      this.db.markTableDirty('safety_equipment_needs');
    }
    if (typeof this.db.persistSnapshot === 'function') {
      await this.db.persistSnapshot(snap);
    }

    // Reload procurement engine
    if (window.procurementEngine && typeof window.procurementEngine.loadData === 'function') {
      window.procurementEngine.loadData();
    }

    if (typeof window.showToast === 'function') {
      window.showToast(`Added Size ${size} (${chosenClass}) ${isGlove ? 'Gloves' : 'Sleeves'} for ${displayName} to Purchase Needs (Urgency: Immediate)`, 'success');
    }

    // Re-render profile modal body to update card state
    const modalBody = document.getElementById('employee-profile-modal-body');
    if (modalBody) {
      this.renderModalContent(modalBody);
    }
  }

  /**
   * Renders the current selected tab body
   */
  renderActiveTabContent() {
    const data = this.currentEmployeeData;
    if (!data) return '';

    if (this.currentActiveTab === 'details') {
      return this.renderDetailsTabContent(data);
    }

    if (this.currentActiveTab === 'equipment') {
      const allEq = data.assignedEquipment || [];
      const allHist = data.equipmentHistory || [];
      const ppeSectionHtml = this.renderRubberPpeComplianceSection(data);

      if (allEq.length === 0 && allHist.length === 0) {
        if (ppeSectionHtml) {
          return `
            ${ppeSectionHtml}
            <div style="padding: 30px; text-align: center; color: var(--text-muted); background: var(--bg-primary); border-radius: 8px; border: 1px dashed var(--border-color); margin-top: 16px;">
              <div style="font-size: 28px; margin-bottom: 8px;">📦</div>
              <h4 style="color: var(--text-primary); font-size: 14px; margin-bottom: 4px;">No Other Equipment Records Found</h4>
              <p style="font-size: 12.5px; margin: 0;">This employee does not currently have blankets, MACKs, grounds, hot sticks, testers, or AEDs checked out.</p>
            </div>
          `;
        }

        return `
          <div style="padding: 40px; text-align: center; color: var(--text-muted); background: var(--bg-primary); border-radius: 8px; border: 1px dashed var(--border-color);">
            <div style="font-size: 32px; margin-bottom: 10px;">📦</div>
            <h4 style="color: var(--text-primary); font-size: 15px; margin-bottom: 6px;">No Equipment Records Found</h4>
            <p style="font-size: 13px;">This employee does not have any active equipment checked out or recorded in equipment history.</p>
          </div>
        `;
      }

      // Calculate counts for each equipment category (Active)
      const countAll = allEq.length;
      const countGlovesSleeves = allEq.filter(e => e.eqKey === 'gloves' || e.eqKey === 'sleeves').length;
      const countBlankets = allEq.filter(e => e.eqKey === 'blankets').length;
      const countMacks = allEq.filter(e => e.eqKey === 'macks').length;
      const countGrounds = allEq.filter(e => e.eqKey === 'grounds').length;
      const countSticks = allEq.filter(e => e.eqKey === 'hot_sticks').length;
      const countHvTesters = allEq.filter(e => e.eqKey === 'hv_testers' || e.eqKey === 'phasing_sets').length;
      const countAed = allEq.filter(e => e.eqKey === 'aed').length;

      const categories = [
        { key: 'all', title: 'All Equipment', icon: '📦', count: countAll },
        { key: 'gloves_sleeves', title: 'Gloves & Sleeves', icon: '🧤', count: countGlovesSleeves },
        { key: 'blankets', title: 'Blankets', icon: '🔲', count: countBlankets },
        { key: 'macks', title: 'MACKs', icon: '🧱', count: countMacks },
        { key: 'grounds', title: 'Grounds', icon: '⚡', count: countGrounds },
        { key: 'hot_sticks', title: 'Sticks', icon: '🔴', count: countSticks },
        { key: 'hv_testers', title: 'HV Tester', icon: '⚡', count: countHvTesters },
        { key: 'aed', title: 'AED', icon: '🏥', count: countAed }
      ];

      // Filter active items and history items according to active category
      let filteredEquipment = allEq;
      let filteredHistory = allHist;

      if (this.currentEquipmentFilter === 'gloves_sleeves') {
        filteredEquipment = allEq.filter(e => e.eqKey === 'gloves' || e.eqKey === 'sleeves');
        filteredHistory = allHist.filter(h => h.eqKey === 'gloves' || h.eqKey === 'sleeves');
      } else if (this.currentEquipmentFilter === 'blankets') {
        filteredEquipment = allEq.filter(e => e.eqKey === 'blankets');
        filteredHistory = allHist.filter(h => h.eqKey === 'blankets');
      } else if (this.currentEquipmentFilter === 'macks') {
        filteredEquipment = allEq.filter(e => e.eqKey === 'macks');
        filteredHistory = allHist.filter(h => h.eqKey === 'macks');
      } else if (this.currentEquipmentFilter === 'grounds') {
        filteredEquipment = allEq.filter(e => e.eqKey === 'grounds');
        filteredHistory = allHist.filter(h => h.eqKey === 'grounds');
      } else if (this.currentEquipmentFilter === 'hot_sticks') {
        filteredEquipment = allEq.filter(e => e.eqKey === 'hot_sticks');
        filteredHistory = allHist.filter(h => h.eqKey === 'hot_sticks');
      } else if (this.currentEquipmentFilter === 'hv_testers') {
        filteredEquipment = allEq.filter(e => e.eqKey === 'hv_testers' || e.eqKey === 'phasing_sets');
        filteredHistory = allHist.filter(h => h.eqKey === 'hv_testers' || h.eqKey === 'phasing_sets');
      } else if (this.currentEquipmentFilter === 'aed') {
        filteredEquipment = allEq.filter(e => e.eqKey === 'aed');
        filteredHistory = allHist.filter(h => h.eqKey === 'aed');
      }

      const activeCat = categories.find(c => c.key === this.currentEquipmentFilter) || categories[0];
      const showActiveEqCol = this.currentEquipmentFilter === 'all';

      let html = `
        ${ppeSectionHtml}
        <!-- Equipment Category Sub-Tabs -->
        <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 16px; padding: 6px; background: var(--bg-primary); border-radius: 8px; border: 1px solid var(--border-color);">
          ${categories.map(cat => {
            const isActive = this.currentEquipmentFilter === cat.key;
            const hasItems = cat.count > 0;
            return `
              <button class="btn" 
                      style="padding: 6px 12px; font-size: 12px; font-weight: ${isActive ? '800' : '600'}; border-radius: 6px; display: inline-flex; align-items: center; gap: 6px; transition: all 0.15s ease; cursor: pointer; ${isActive ? 'background: var(--accent); color: #fff; border: 1px solid var(--accent); box-shadow: 0 2px 6px rgba(59, 130, 246, 0.4);' : (hasItems ? 'background: var(--bg-secondary); color: var(--text-primary); border: 1px solid var(--border-color);' : 'background: transparent; color: var(--text-muted); border: 1px dashed rgba(255,255,255,0.1); opacity: 0.6;')}" 
                      onclick="window.employeeProfileEngine.setEquipmentFilter('${cat.key}')">
                <span>${cat.icon}</span>
                <span>${this.escapeHtml(cat.title)}</span>
                <span class="badge" style="background: ${isActive ? 'rgba(255,255,255,0.25)' : (hasItems ? 'rgba(59, 130, 246, 0.2)' : 'rgba(255,255,255,0.05)')}; color: ${isActive ? '#fff' : (hasItems ? '#93c5fd' : 'inherit')}; padding: 1px 6px; border-radius: 10px; font-size: 11px; font-weight: 700;">
                  ${cat.count}
                </span>
              </button>
            `;
          }).join('')}
        </div>
      `;

      // 1. Currently Active Equipment Section
      if (filteredEquipment.length > 0) {
        html += `
          <div style="margin-bottom: 24px;">
            <div style="font-size: 13px; font-weight: 800; color: #4ade80; margin-bottom: 8px; display: flex; align-items: center; gap: 6px;">
              <span>🟢</span> Currently Active ${this.escapeHtml(activeCat.title)} (${filteredEquipment.length})
            </div>
            <div style="overflow-x: auto;">
              <table class="data-table" style="width: 100%; font-size: 12.5px;">
                <thead>
                  <tr>
                    ${showActiveEqCol ? `<th style="text-align: left;">Equipment Type</th>` : ''}
                    <th style="text-align: center;">Item # / Tag</th>
                    <th style="text-align: left;">Specifications</th>
                    <th style="text-align: center;">Test / Cal Date</th>
                    <th style="text-align: center;">Date Assigned</th>
                    <th style="text-align: center;">Change Out Date</th>
                    <th style="text-align: center;">Location</th>
                    <th style="text-align: center;">Status</th>
                    <th style="text-align: center;">Action</th>
                  </tr>
                </thead>
                <tbody>
        `;

        filteredEquipment.forEach(item => {
          html += `
            <tr>
              ${showActiveEqCol ? `
                <td style="font-weight: 700; text-align: left;">
                  <span style="margin-right: 6px;">${item.eqIcon}</span> ${this.escapeHtml(item.eqType)}
                </td>
              ` : ''}
              <td style="text-align: center; font-family: monospace; font-weight: 800; color: #60a5fa;">
                ${this.escapeHtml(item.itemNum)}
                ${item.eslId ? `<div style="font-size: 10px; color: #94a3b8; font-weight: normal;">ESL: ${this.escapeHtml(item.eslId)}</div>` : ''}
              </td>
              <td style="text-align: left; color: var(--text-secondary); font-size: 11.5px;">
                ${this.escapeHtml(item.specs)}
              </td>
              <td style="text-align: center; color: var(--text-secondary);">
                ${this.escapeHtml(item.testDate)}
              </td>
              <td style="text-align: center; color: var(--text-secondary);">
                ${this.escapeHtml(item.dateAssigned)}
              </td>
              <td style="text-align: center; font-weight: 700; color: #facc15;">
                ${this.escapeHtml(item.changeOutDate)}
              </td>
              <td style="text-align: center;">
                <span class="badge" style="background: rgba(139, 92, 246, 0.2); color: #c4b5fd; padding: 2px 6px; border-radius: 4px; font-size: 11px;">
                  📍 ${this.escapeHtml(item.location)}
                </span>
              </td>
              <td style="text-align: center;">
                <span class="badge" style="background: #16a34a; color: #fff; padding: 2px 8px; border-radius: 4px; font-weight: 700; font-size: 11px;">
                  ✅ ${this.escapeHtml(item.status)}
                </span>
              </td>
              <td style="text-align: center;">
                <button class="btn btn-secondary" style="padding: 2px 8px; font-size: 11px;" title="Inspect item lifecycle dossier" onclick="if(window.itemStatsEngine){window.itemStatsEngine.openDossierModal('${this.escapeHtml(item.itemNum)}', '${this.escapeHtml(item.histKey)}');}">
                  📊 Dossier
                </button>
              </td>
            </tr>
          `;
        });

        html += `</tbody></table></div></div>`;
      } else {
        html += `
          <div style="padding: 16px 20px; text-align: center; color: var(--text-muted); background: var(--bg-primary); border-radius: 8px; border: 1px dashed var(--border-color); margin-bottom: 24px;">
            <div style="font-size: 13px; color: var(--text-secondary);">No active <strong>${this.escapeHtml(activeCat.title)}</strong> currently checked out to this employee.</div>
          </div>
        `;
      }

      // 2. Assignment History & Return Log Section
      html += `
        <div style="margin-top: 14px;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; border-bottom: 1px solid var(--border-color); padding-bottom: 6px; flex-wrap: wrap; gap: 6px;">
            <div style="font-size: 13px; font-weight: 800; color: #93c5fd; display: flex; align-items: center; gap: 6px;">
              <span>📜</span> ${this.escapeHtml(activeCat.title)} Assignment & Return History (${filteredHistory.length} Total)
            </div>
            <div style="font-size: 11px; color: var(--text-muted);">
              Chronological assignment records (Item #, Specifications, Issue Date, and Return Date)
            </div>
          </div>

          ${this.currentEquipmentFilter === 'gloves_sleeves' ? `
            <!-- Side-by-Side Layout: Gloves Left, Sleeves Right -->
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px;">
              
              <!-- Left Side: Rubber Gloves -->
              <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px; display: flex; flex-direction: column;">
                <div style="font-size: 13px; font-weight: 800; color: #c084fc; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border-color); padding-bottom: 6px;">
                  <span style="display: flex; align-items: center; gap: 6px;">
                    <span>🧤</span> Gloves Assignment History
                  </span>
                  <span class="badge" style="background: rgba(192, 132, 252, 0.2); color: #d8b4fe; font-size: 11px; padding: 2px 8px; border-radius: 10px; font-weight: 700;">
                    ${filteredHistory.filter(h => h.eqKey === 'gloves').length} Records
                  </span>
                </div>
                ${this.renderCompactHistoryTable(filteredHistory.filter(h => h.eqKey === 'gloves'), 'No glove assignment records logged for this employee.', false)}
              </div>

              <!-- Right Side: Rubber Sleeves -->
              <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px; display: flex; flex-direction: column;">
                <div style="font-size: 13px; font-weight: 800; color: #60a5fa; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border-color); padding-bottom: 6px;">
                  <span style="display: flex; align-items: center; gap: 6px;">
                    <span>🦾</span> Sleeves Assignment History
                  </span>
                  <span class="badge" style="background: rgba(96, 165, 250, 0.2); color: #93c5fd; font-size: 11px; padding: 2px 8px; border-radius: 10px; font-weight: 700;">
                    ${filteredHistory.filter(h => h.eqKey === 'sleeves').length} Records
                  </span>
                </div>
                ${this.renderCompactHistoryTable(filteredHistory.filter(h => h.eqKey === 'sleeves'), 'No sleeve assignment records logged for this employee.', false)}
              </div>

            </div>
          ` : `
            <!-- Single Table for specific categories -->
            <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px;">
              ${this.renderCompactHistoryTable(filteredHistory, `No ${activeCat.title} assignment records logged for this employee.`, showActiveEqCol)}
            </div>
          `}
        </div>
      `;

      return html;
    }

    if (this.currentActiveTab === 'certs') {
      if (data.certifications.length === 0) {
        return `
          <div style="padding: 40px; text-align: center; color: var(--text-muted); background: var(--bg-primary); border-radius: 8px; border: 1px dashed var(--border-color);">
            <div style="font-size: 32px; margin-bottom: 10px;">📜</div>
            <h4 style="color: var(--text-primary); font-size: 15px; margin-bottom: 6px;">No Certification Records Found</h4>
            <p style="font-size: 13px;">No expiring certs or qualification entries are currently mapped for this employee name.</p>
          </div>
        `;
      }

      let html = `
        <div style="overflow-x: auto;">
          <table class="data-table" style="width: 100%; font-size: 12.5px;">
            <thead>
              <tr>
                <th style="text-align: left;">Certification / License</th>
                <th style="text-align: center;">Expiration Date</th>
                <th style="text-align: center;">Days Remaining</th>
                <th style="text-align: center;">Status</th>
                <th style="text-align: center;">Date Acquired</th>
                <th style="text-align: center;">SMS Notification</th>
                <th style="text-align: left;">Notes</th>
              </tr>
            </thead>
            <tbody>
      `;

      data.certifications.forEach(c => {
        let statusBadge = `<span class="badge" style="background-color: #15803d; color: #fff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">🟢 OK</span>`;
        const sLower = c.status.toLowerCase();

        if (sLower === 'upcoming') {
          statusBadge = `<span class="badge" style="background-color: #0284c7; color: #fff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">🔵 Upcoming</span>`;
        } else if (sLower === 'warning') {
          statusBadge = `<span class="badge" style="background-color: #d97706; color: #fff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">🟡 Warning</span>`;
        } else if (sLower === 'critical') {
          statusBadge = `<span class="badge" style="background-color: #ea580c; color: #fff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">🟠 Critical</span>`;
        } else if (sLower === 'expired') {
          statusBadge = `<span class="badge" style="background-color: #dc2626; color: #fff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">🔴 Expired</span>`;
        } else if (sLower === 'missing') {
          statusBadge = `<span class="badge" style="background-color: #991b1b; color: #fff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">❌ Missing</span>`;
        } else if (sLower === 'declined') {
          statusBadge = `<span class="badge" style="background-color: #475569; color: #fff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">🚫 Declined</span>`;
        } else if (sLower === 'no date set' || sLower.includes('no date')) {
          statusBadge = `<span class="badge" style="background-color: #334155; color: #94a3b8; padding: 2px 8px; border-radius: 4px; font-weight: 600;">⚪ No Date Set</span>`;
        } else if (sLower.includes('not req')) {
          statusBadge = `<span class="badge" style="background-color: #334155; color: #94a3b8; padding: 2px 8px; border-radius: 4px; font-weight: 600;">⚪ Not Required</span>`;
        }

        let daysHtml = '—';
        if (c.daysLeft !== null) {
          if (c.daysLeft <= 0) {
            daysHtml = `<span style="color: #ef4444; font-weight: 800;">${c.daysLeft}d (Expired)</span>`;
          } else if (c.daysLeft <= 30) {
            daysHtml = `<span style="color: #f97316; font-weight: 700;">${c.daysLeft}d</span>`;
          } else if (c.daysLeft <= 60) {
            daysHtml = `<span style="color: #eab308; font-weight: 600;">${c.daysLeft}d</span>`;
          } else {
            daysHtml = `<span style="color: #4ade80;">${c.daysLeft}d</span>`;
          }
        }

        html += `
            <td style="font-weight: 700; text-align: left; color: #f8fafc;">
              <div style="display: flex; align-items: center; gap: 8px;">
                <span style="font-size: 16px;">${this.getCertIcon(c.certType)}</span>
                <div>
                  <div style="font-size: 12.5px; font-weight: 700; color: #f8fafc;">${this.escapeHtml(c.label || c.certType)}</div>
                  ${(c.label && c.label !== c.certType) ? `<div style="font-size: 9.5px; color: var(--text-muted); font-weight: 500;">Sheet Key: "${this.escapeHtml(c.certType)}"</div>` : ''}
                </div>
              </div>
            </td>
            <td style="text-align: center; font-weight: 700;">
              <button class="btn-cell-edit" title="Click to edit Expiration Date" onclick="window.employeeProfileEngine.openEditCertModal('${this.escapeHtml(data.displayName)}', '${this.escapeHtml(c.certType)}')">
                <span style="font-weight: 700; color: ${c.expDate && c.expDate !== 'N/A' ? '#facc15' : 'inherit'};">${this.escapeHtml(c.expDate)}</span>
                <span class="edit-icon">✏️</span>
              </button>
            </td>
            <td style="text-align: center;">
              ${daysHtml}
            </td>
            <td style="text-align: center;">
              ${statusBadge}
            </td>
            <td style="text-align: center;">
              <button class="btn-cell-edit" title="Click to edit Date Acquired" onclick="window.employeeProfileEngine.openEditCertModal('${this.escapeHtml(data.displayName)}', '${this.escapeHtml(c.certType)}')">
                <span style="color: var(--text-secondary);">${this.escapeHtml(c.testDate)}</span>
                <span class="edit-icon">✏️</span>
              </button>
            </td>
            <td style="text-align: center;">
              <div style="display: flex; align-items: center; justify-content: center; gap: 6px; flex-wrap: wrap;">
                ${(() => {
                  const isReadOnly = window.currentRoleMode === 'view_only';
                  const ctLower = String(c.certType || '').toLowerCase().trim();
                  const isClassCert = ctLower.includes('cpr') || ctLower.includes('1st aid') || ctLower.includes('first aid');
                  const isCraneCert = (window.smsDialogEngine && typeof window.smsDialogEngine.isCraneCertType === 'function')
                    ? window.smsDialogEngine.isCraneCertType(c.certType)
                    : (ctLower.includes('crane') && !ctLower.includes('eval'));
                  const smsInfo = (window.smsDialogEngine && typeof window.smsDialogEngine.parseCertSmsStatus === 'function')
                    ? window.smsDialogEngine.parseCertSmsStatus(c.smsStatus)
                    : { hasSmsNotif: Boolean(c.smsStatus && (c.smsStatus.includes('Sent') || c.smsStatus.includes('Notified') || c.smsStatus.includes('Instruction') || c.smsStatus.includes('Registered'))), smsKind: c.smsStatus && c.smsStatus.toLowerCase().includes('instruction') ? 'instructions' : 'notified', smsDate: '', smsSegment: c.smsStatus || '', isEnrolled: Boolean(c.smsStatus && c.smsStatus.toLowerCase().includes('enrolled')), enrolledDate: '' };
                  const isCraneEnrolled = isCraneCert && smsInfo.isEnrolled;

                  let out = '';
                  if (!isReadOnly) {
                    out += `
                      <button class="btn btn-secondary" style="font-size: 11px; padding: 2px 7px; display: inline-flex; align-items: center; gap: 4px; border-color: rgba(59, 130, 246, 0.4); color: #93c5fd;" title="Edit Date Acquired and Expiration Date for ${this.escapeHtml(c.certType)}" onclick="window.employeeProfileEngine.openEditCertModal('${this.escapeJs(data.displayName)}', '${this.escapeJs(c.certType)}')">
                        <span>✏️</span> Edit
                      </button>
                    `;
                  }

                  if (smsInfo.hasSmsNotif) {
                    const isInst = smsInfo.smsKind === 'instructions';
                    const isNotif = smsInfo.smsKind === 'notified';
                    const badgeLabel = isInst ? '📋 Instructions' : (isNotif ? '✅ Notified' : '📱 SMS Sent');
                    out += `
                      <span class="badge" style="background: ${isInst ? 'rgba(5, 150, 105, 0.2)' : 'rgba(16, 185, 129, 0.2)'}; color: ${isInst ? '#34d399' : '#4ade80'}; border: 1px solid ${isInst ? 'rgba(5, 150, 105, 0.4)' : 'rgba(16, 185, 129, 0.4)'}; font-size: 11px; padding: 2px 7px; border-radius: 4px; font-weight: 700; display: inline-flex; align-items: center; gap: 4px;" title="Notification logged (${this.escapeHtml(smsInfo.smsSegment || c.smsStatus)})">
                        ${badgeLabel}${smsInfo.smsDate ? `: ${this.escapeHtml(smsInfo.smsDate)}` : ''}
                      </span>
                      ${!isReadOnly ? `
                        <button class="btn btn-secondary" style="font-size: 11px; padding: 2px 7px; display: inline-flex; align-items: center; gap: 4px; color: #93c5fd; border-color: rgba(59, 130, 246, 0.4); background: rgba(59, 130, 246, 0.15); cursor: pointer; border-radius: 4px;" title="Send another SMS reminder to ${this.escapeHtml(data.displayName)}" onclick="if(window.smsDialogEngine){window.smsDialogEngine.openCertSms('${this.escapeJs(data.displayName)}', '${this.escapeJs(c.certType)}', '${this.escapeJs(c.expDate)}', ${c.rowIdx !== null && c.rowIdx !== undefined ? c.rowIdx : 'null'});}">
                          💬 Resend
                        </button>
                      ` : ''}
                      ${isClassCert && !isReadOnly ? `
                        <button class="btn btn-primary" style="font-size: 11px; padding: 2px 7px; background: linear-gradient(135deg, #059669 0%, #047857 100%); border: 1px solid #059669; color: #fff; font-weight: 700; cursor: pointer; border-radius: 4px; display: inline-flex; align-items: center; gap: 4px;" title="Send class instructions to ${this.escapeHtml(data.displayName)}" onclick="if(window.smsDialogEngine){window.smsDialogEngine.openClassInstructionsSms('${this.escapeJs(data.displayName)}', '${this.escapeJs(c.certType)}', '${this.escapeJs(c.expDate)}', ${c.rowIdx !== null && c.rowIdx !== undefined ? c.rowIdx : 'null'});}">
                          📅 Class Instructions
                        </button>
                      ` : ''}
                    `;
                  } else {
                    out += `
                      ${!isReadOnly ? `
                        <button class="btn btn-primary" style="font-size: 11px; padding: 2px 8px; background-color: #f59e0b; border: 1px solid #d97706; color: #fff; font-weight: 700; cursor: pointer; border-radius: 4px; display: inline-flex; align-items: center; gap: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.2);" title="Send SMS reminder to ${this.escapeHtml(data.displayName)}" onclick="if(window.smsDialogEngine){window.smsDialogEngine.openCertSms('${this.escapeJs(data.displayName)}', '${this.escapeJs(c.certType)}', '${this.escapeJs(c.expDate)}', ${c.rowIdx !== null && c.rowIdx !== undefined ? c.rowIdx : 'null'});}">
                          💬 Send SMS
                        </button>
                      ` : ''}
                      ${isClassCert && !isReadOnly ? `
                        <button class="btn btn-secondary" style="font-size: 11px; padding: 2px 7px; display: inline-flex; align-items: center; gap: 4px; color: #34d399; border-color: rgba(16, 185, 129, 0.4); background: rgba(16, 185, 129, 0.15); cursor: pointer; border-radius: 4px;" title="Send class instructions directly to ${this.escapeHtml(data.displayName)}" onclick="if(window.smsDialogEngine){window.smsDialogEngine.openClassInstructionsSms('${this.escapeJs(data.displayName)}', '${this.escapeJs(c.certType)}', '${this.escapeJs(c.expDate)}', ${c.rowIdx !== null && c.rowIdx !== undefined ? c.rowIdx : 'null'});}">
                          📅 Class Instructions
                        </button>
                      ` : ''}
                    `;
                  }

                  if (isCraneCert) {
                    if (isReadOnly) {
                      if (isCraneEnrolled) {
                        out += `
                          <span class="badge" style="background: rgba(14, 165, 233, 0.2); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.5); font-size: 11px; padding: 2px 7px; border-radius: 4px; font-weight: 700; display: inline-flex; align-items: center; gap: 4px;">
                            🏗️ Class Enrolled${smsInfo.enrolledDate ? `: ${this.escapeHtml(smsInfo.enrolledDate)}` : ''}
                          </span>
                        `;
                      }
                    } else if (isCraneEnrolled) {
                      out += `
                        <button class="btn btn-secondary" style="font-size: 11px; padding: 2px 8px; display: inline-flex; align-items: center; gap: 4px; color: #38bdf8; border-color: rgba(56, 189, 248, 0.55); background: rgba(14, 165, 233, 0.2); cursor: pointer; border-radius: 4px; font-weight: 800;" title="Confirmed enrolled in Crane Class${smsInfo.enrolledDate ? ` on ${this.escapeHtml(smsInfo.enrolledDate)}` : ''} — click to unmark" onclick="if(window.smsDialogEngine){window.smsDialogEngine.toggleCraneClassEnrolled('${this.escapeJs(data.displayName)}', '${this.escapeJs(c.certType)}', ${c.rowIdx !== null && c.rowIdx !== undefined ? c.rowIdx : 'null'});}">
                          ☑️ Class Enrolled${smsInfo.enrolledDate ? `: ${this.escapeHtml(smsInfo.enrolledDate)}` : ''}
                        </button>
                      `;
                    } else {
                      out += `
                        <button class="btn btn-secondary" style="font-size: 11px; padding: 2px 8px; display: inline-flex; align-items: center; gap: 4px; color: ${smsInfo.hasSmsNotif ? '#7dd3fc' : '#94a3b8'}; border-color: ${smsInfo.hasSmsNotif ? 'rgba(56, 189, 248, 0.45)' : 'rgba(148, 163, 184, 0.35)'}; background: ${smsInfo.hasSmsNotif ? 'rgba(14, 165, 233, 0.12)' : 'rgba(148, 163, 184, 0.08)'}; cursor: pointer; border-radius: 4px; font-weight: ${smsInfo.hasSmsNotif ? '700' : '600'};" title="Mark ${this.escapeHtml(data.displayName)} as enrolled in Crane Class" onclick="if(window.smsDialogEngine){window.smsDialogEngine.toggleCraneClassEnrolled('${this.escapeJs(data.displayName)}', '${this.escapeJs(c.certType)}', ${c.rowIdx !== null && c.rowIdx !== undefined ? c.rowIdx : 'null'});}">
                          ☐ Class Enrolled
                        </button>
                      `;
                    }
                  }

                  return out;
                })()}
              </div>
            </td>
            <td style="text-align: left; font-size: 11px; color: var(--text-muted);">
              ${this.escapeHtml(c.notes || '')}
            </td>
          </tr>
        `;
      });

      html += `</tbody></table></div>`;
      return html;
    }

    if (this.currentActiveTab === 'history') {
      return `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px;">
          
          <!-- Column 1: Scheduled Training Modules -->
          <div>
            <h4 style="font-size: 13px; font-weight: 700; margin-bottom: 10px; color: #a78bfa; display: flex; align-items: center; gap: 6px;">
              <span>🎓</span> Scheduled & Completed Training (${data.trainingList.length})
            </h4>
            ${data.trainingList.length === 0 ? `
              <div style="padding: 20px; text-align: center; color: var(--text-muted); background: var(--bg-primary); border-radius: 6px; border: 1px dashed var(--border-color); font-size: 12px;">
                No training modules found for this crew.
              </div>
            ` : `
              <div style="display: flex; flex-direction: column; gap: 8px;">
                ${data.trainingList.map(tr => `
                  <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px; padding: 10px 12px; font-size: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                      <span style="font-weight: 700; color: #f8fafc;">${this.escapeHtml(tr.topic)}</span>
                      <span class="badge" style="background: ${tr.status.toLowerCase().includes('comp') ? '#15803d' : '#d97706'}; color: #fff; padding: 1px 6px; border-radius: 3px; font-size: 10px;">
                        ${this.escapeHtml(tr.status)}
                      </span>
                    </div>
                    <div style="color: var(--text-secondary); font-size: 11px;">
                      📅 Month: <strong>${this.escapeHtml(tr.month)}</strong> &nbsp;|&nbsp; Crew: <strong>${this.escapeHtml(tr.crew)}</strong> (${this.escapeHtml(tr.lead || 'Lead')})
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>

          <!-- Column 2: Employee Lifecycle Milestones -->
          <div>
            <h4 style="font-size: 13px; font-weight: 700; margin-bottom: 10px; color: #60a5fa; display: flex; align-items: center; gap: 6px;">
              <span>📋</span> Career Milestones & History (${data.employeeHistory.length})
            </h4>
            ${data.employeeHistory.length === 0 ? `
              <div style="padding: 20px; text-align: center; color: var(--text-muted); background: var(--bg-primary); border-radius: 6px; border: 1px dashed var(--border-color); font-size: 12px;">
                No career milestones, location changes, or cert updates logged.
              </div>
            ` : `
              <div style="display: flex; flex-direction: column; gap: 8px;">
                ${data.employeeHistory.map(h => {
                  const styleMap = {
                    hire: { titleColor: '#10b981', borderColor: 'rgba(16, 185, 129, 0.35)', bg: 'rgba(16, 185, 129, 0.05)' },
                    rehire: { titleColor: '#f97316', borderColor: 'rgba(249, 115, 22, 0.35)', bg: 'rgba(249, 115, 22, 0.05)' },
                    location: { titleColor: '#60a5fa', borderColor: 'rgba(59, 130, 246, 0.35)', bg: 'rgba(59, 130, 246, 0.05)' },
                    role: { titleColor: '#a855f7', borderColor: 'rgba(168, 85, 247, 0.35)', bg: 'rgba(168, 85, 247, 0.05)' },
                    term: { titleColor: '#ef4444', borderColor: 'rgba(239, 68, 68, 0.35)', bg: 'rgba(239, 68, 68, 0.05)' },
                    cert: { titleColor: '#f59e0b', borderColor: 'rgba(245, 158, 11, 0.35)', bg: 'rgba(245, 158, 11, 0.05)' },
                    drug_test: { titleColor: '#c084fc', borderColor: 'rgba(192, 132, 252, 0.35)', bg: 'rgba(192, 132, 252, 0.08)' },
                    training: { titleColor: '#34d399', borderColor: 'rgba(52, 211, 153, 0.35)', bg: 'rgba(52, 211, 153, 0.06)' },
                    general: { titleColor: '#94a3b8', borderColor: 'rgba(148, 163, 184, 0.35)', bg: 'var(--bg-primary)' }
                  };
                  const s = styleMap[h.type] || styleMap.general;

                  return `
                    <div style="background: ${s.bg}; border: 1px solid ${s.borderColor}; border-radius: 6px; padding: 10px 12px; font-size: 12px;">
                      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                        <span style="font-weight: 700; color: ${s.titleColor}; display: flex; align-items: center; gap: 4px;">
                          ${this.escapeHtml(h.event)}
                        </span>
                        <span style="color: #94a3b8; font-size: 11px; font-weight: 600;">📅 ${this.escapeHtml(h.date)}</span>
                      </div>
                      <div style="color: var(--text-secondary); font-size: 11.5px; line-height: 1.4;">
                        ${this.escapeHtml(h.details || '')}
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            `}
          </div>

        </div>
      `;
    }

    if (this.currentActiveTab === 'drug_tests') {
      return this.renderDrugTestsTab(data);
    }

    return '';
  }

  /**
   * Renders the complete DOT Drug & Alcohol Testing tab
   */
  renderDrugTestsTab(data) {
    const completed = data.completedDrugTests || [];
    const scheduled = data.scheduledDrugTests || [];
    const latestTest = completed.length > 0 ? completed[0] : null;

    let html = `
      <!-- Drug Test Summary KPI Cards -->
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-bottom: 20px;">
        <div style="background-color: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 14px;">
          <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 3px;">Completed Tests</div>
          <div style="font-size: 20px; font-weight: 800; color: #4ade80;">${completed.length}</div>
          <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">Official Random / DOT</div>
        </div>

        <div style="background-color: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 14px;">
          <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 3px;">Latest Test Date</div>
          <div style="font-size: 16px; font-weight: 800; color: #93c5fd;">
            ${latestTest ? this.escapeHtml(latestTest.dateCompleted || latestTest.schedDate || 'Recorded') : 'None on file'}
          </div>
          <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">${latestTest ? this.escapeHtml(latestTest.quarter) : 'No tests recorded'}</div>
        </div>

        <div style="background-color: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 14px;">
          <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 3px;">Agency Classification</div>
          <div style="font-size: 16px; font-weight: 800; color: #c084fc;">
            ${latestTest ? this.escapeHtml(latestTest.classification) : 'FMCSA / DOT'}
          </div>
          <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">${latestTest ? this.escapeHtml(latestTest.testType) : 'Testing Pool'}</div>
        </div>

        <div style="background-color: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 14px;">
          <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 3px;">Active Scheduled</div>
          <div style="font-size: 20px; font-weight: 800; color: ${scheduled.length > 0 ? '#facc15' : '#94a3b8'};">${scheduled.length}</div>
          <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">Upcoming appointments</div>
        </div>
      </div>
    `;

    // Show Scheduled Test Banner if pending
    if (scheduled.length > 0) {
      html += `
        <div style="background: rgba(234, 179, 8, 0.1); border: 1px solid rgba(234, 179, 8, 0.35); border-left: 4px solid #facc15; border-radius: 8px; padding: 12px 16px; margin-bottom: 20px;">
          <div style="font-size: 13px; font-weight: 800; color: #facc15; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
            <span>🗓️</span> Active Scheduled DOT Drug Test (${scheduled.length})
          </div>
          ${scheduled.map(st => `
            <div style="font-size: 12px; color: #f8fafc; margin-top: 4px;">
              <strong>${this.escapeHtml(st.quarter)}</strong>: ${this.escapeHtml(st.testType)} (${this.escapeHtml(st.classification)}) &nbsp;•&nbsp; 
              Scheduled: <strong>${this.escapeHtml(st.schedDate || 'Pending Date')}${st.schedTime ? ' @ ' + this.escapeHtml(st.schedTime) : ''}</strong> &nbsp;•&nbsp; 
              Method: <strong>${this.escapeHtml(st.collectionType)}</strong> &nbsp;•&nbsp; 
              ${st.clinicName ? `Clinic: <strong>${this.escapeHtml(st.clinicName)}</strong>` : ''}
              ${st.meetingAddr ? ` &nbsp;•&nbsp; 📍 Meeting at: <strong style="color: #93c5fd;">${this.escapeHtml(st.meetingAddr)}</strong>` : ''}
            </div>
          `).join('')}
        </div>
      `;
    }

    // Historical Completed Tests Table
    html += `
      <div style="margin-bottom: 16px;">
        <div style="font-size: 13px; font-weight: 800; color: #f8fafc; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between;">
          <span style="display: flex; align-items: center; gap: 6px;">
            <span>📋</span> Completed Drug & Alcohol Testing Records (${completed.length})
          </span>
          <button class="btn btn-secondary" style="font-size: 11px; padding: 3px 9px;" onclick="if(window.drugTestingEngine){window.showView('drug-testing-view');window.employeeProfileEngine.closeProfileModal();}">
            🧪 Open DOT Drug Testing Console →
          </button>
        </div>
    `;

    if (completed.length === 0) {
      html += `
        <div style="padding: 36px 20px; text-align: center; color: var(--text-muted); background: var(--bg-primary); border-radius: 8px; border: 1px dashed var(--border-color);">
          <div style="font-size: 28px; margin-bottom: 6px;">🧪</div>
          <h4 style="font-size: 14px; font-weight: 700; color: #f8fafc; margin-bottom: 4px;">No Completed Drug Tests On File</h4>
          <p style="font-size: 12px; color: var(--text-secondary); max-width: 460px; margin: 0 auto;">
            When this employee completes an official random or pre-employment DOT drug/alcohol test, complete test records, paperwork notes, and clinic details will appear here automatically.
          </p>
        </div>
      </div>
      `;
    } else {
      html += `
        <div style="overflow-x: auto; background: var(--bg-primary); border-radius: 8px; border: 1px solid var(--border-color);">
          <table class="data-table" style="width: 100%; font-size: 12px;">
            <thead>
              <tr>
                <th style="text-align: center;">Quarter</th>
                <th style="text-align: center;">Date Completed</th>
                <th style="text-align: center;">Test Option</th>
                <th style="text-align: center;">Agency</th>
                <th style="text-align: center;">Collection Method</th>
                <th style="text-align: left;">Clinic / Provider</th>
                <th style="text-align: left;">Meeting / Location Address</th>
                <th style="text-align: left;">Paperwork / Kit Notes</th>
                <th style="text-align: center;">Status</th>
              </tr>
            </thead>
            <tbody>
              ${completed.map(ct => `
                <tr>
                  <td style="text-align: center; font-weight: 700; color: #93c5fd;">
                    ${this.escapeHtml(ct.quarter)}
                  </td>
                  <td style="text-align: center; font-weight: 700; color: #4ade80;">
                    ${this.escapeHtml(ct.dateCompleted || ct.schedDate || 'Completed')}
                  </td>
                  <td style="text-align: center;">
                    <span class="badge" style="background: rgba(139, 92, 246, 0.15); color: #c084fc; border: 1px solid rgba(139, 92, 246, 0.3); font-size: 10.5px; padding: 2px 7px;">
                      🧪 ${this.escapeHtml(ct.testType)}
                    </span>
                  </td>
                  <td style="text-align: center;">
                    <span class="badge" style="background: rgba(59, 130, 246, 0.15); color: #93c5fd; border: 1px solid rgba(59, 130, 246, 0.3); font-size: 10.5px; padding: 2px 7px;">
                      🏛️ ${this.escapeHtml(ct.classification)}
                    </span>
                  </td>
                  <td style="text-align: center; color: var(--text-secondary);">
                    ${ct.collectionType === 'Mobile Collector' ? '🚐 Mobile Collector' : '🏥 Clinic Visit'}
                  </td>
                  <td style="text-align: left; font-weight: 600; color: #f8fafc;">
                    ${this.escapeHtml(ct.clinicName || (ct.collectionType === 'Mobile Collector' ? 'Mobile Collector' : '—'))}
                    ${ct.clinicCity ? `<div style="font-size: 10.5px; color: #94a3b8; font-weight: normal;">${this.escapeHtml(ct.clinicCity)}</div>` : ''}
                  </td>
                  <td style="text-align: left; color: var(--text-secondary); font-size: 11.5px;">
                    ${this.escapeHtml(ct.meetingAddr || '—')}
                  </td>
                  <td style="text-align: left; color: var(--text-muted); font-size: 11px;">
                    ${this.escapeHtml(ct.paperworkNotes || ct.notes || '—')}
                  </td>
                  <td style="text-align: center;">
                    <span class="badge" style="background: rgba(34, 197, 94, 0.2); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.4); font-size: 11px; padding: 2px 8px; font-weight: 700;">
                      ✅ Completed
                    </span>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
      `;
    }

    return html;
  }

  /**
   * Identifies non-expiring certifications and qualifications
   */
  isNonExpiringCert(certType) {
    const ct = String(certType || '').trim().toLowerCase();
    const ctNorm = this.normalizeName(certType);

    // DL, Driver's License, MEC, CPR, 1st Aid ALWAYS expire
    if (ct === 'dl' || ct.includes('driver') || ct.includes('mec') || ct.includes('cpr') || ct.includes('1st aid') || ct.includes('first aid')) {
      return false;
    }

    if (window.certsConfigEngine && Array.isArray(window.certsConfigEngine.certs)) {
      const conf = window.certsConfigEngine.certs.find(c => {
        const k = String(c.key || c.name || '').toLowerCase().trim();
        const l = String(c.label || '').toLowerCase().trim();
        return k === ct || l === ct || this.normalizeName(k) === ctNorm || this.normalizeName(l) === ctNorm;
      });
      if (conf) {
        return !!conf.isIssuedDate || conf.termMonths === 0;
      }
    }

    return ct.includes('osha 1910') || 
           ct.includes('crane eval') || 
           ct.includes('bnsf') || 
           ct.includes('msha') || 
           ct.includes('eica') || 
           ct.includes('helicopter');
  }

  /**
   * Returns validity cycle length and descriptive label for a certification
   */
  getCertCycleInfo(certType) {
    const ct = String(certType || '').trim().toLowerCase();
    const ctNorm = this.normalizeName(certType);
    const isDl = ct === 'dl' || ct.includes('driver');

    if (window.certsConfigEngine && Array.isArray(window.certsConfigEngine.certs)) {
      const conf = window.certsConfigEngine.certs.find(c => {
        const k = String(c.key || c.name || '').toLowerCase().trim();
        const l = String(c.label || '').toLowerCase().trim();
        return k === ct || l === ct || this.normalizeName(k) === ctNorm || this.normalizeName(l) === ctNorm;
      });

      if (conf) {
        if (!isDl && (conf.isIssuedDate || conf.termMonths === 0)) {
          return { isExpiring: false, years: null, months: 0, label: 'Non-Expiring (Completion Date)' };
        }
        const months = isDl ? (conf.termMonths || 96) : (conf.termMonths || 12);
        const years = months / 12;
        const yearLabel = isDl
          ? `Driver's License (${Number.isInteger(years) ? `${years}-Year Cycle` : `${months} Mos`})`
          : ((years === 1) ? '1-Year Cycle (Annual)' : (Number.isInteger(years) ? `${years}-Year Cycle` : `${months} Months`));
        return { isExpiring: true, years: years, months: months, label: yearLabel };
      }
    }

    if (!isDl && this.isNonExpiringCert(certType)) {
      return { isExpiring: false, years: null, months: 0, label: 'Non-Expiring Qualification' };
    }
    if (isDl) {
      return { isExpiring: true, years: 8, months: 96, label: "Driver's License (8-Year Cycle)" };
    }
    if (ct.includes('pole top') || ct.includes('harass') || ct.includes('annual')) {
      return { isExpiring: true, years: 1, months: 12, label: '1-Year Cycle (Annual)' };
    }
    if (ct.includes('cpr') || ct.includes('1st aid') || ct.includes('first aid')) {
      return { isExpiring: true, years: 2, months: 24, label: '2-Year Cycle' };
    }
    if (ct.includes('forklift') || ct.includes('trench') || ct.includes('rigging')) {
      return { isExpiring: true, years: 3, months: 36, label: '3-Year Cycle' };
    }
    if (ct.includes('crane')) {
      return { isExpiring: true, years: 5, months: 60, label: '5-Year Cycle' };
    }
    if (ct.includes('mec') || ct.includes('dot') || ct.includes('medical') || ct.includes('physical')) {
      return { isExpiring: true, years: 2, months: 24, label: '2-Year Cycle (DOT)' };
    }
    return { isExpiring: true, years: 1, months: 12, label: 'Standard Cycle (1-Year)' };
  }

  /**
   * Auto-calculates expiration date from acquired date
   */
  calculateCertExpDate(certType, acqDate) {
    if (!acqDate || this.isNonExpiringCert(certType)) return null;
    const parsed = (acqDate instanceof Date) ? acqDate : this.parseDate(acqDate);
    if (!parsed) return null;
    const cycle = this.getCertCycleInfo(certType);
    if (!cycle.isExpiring) return null;
    const exp = new Date(parsed.getTime());
    if (cycle.months) {
      exp.setMonth(exp.getMonth() + cycle.months);
    } else if (cycle.years) {
      exp.setFullYear(exp.getFullYear() + cycle.years);
    }
    return exp;
  }

  /**
   * Auto-calculates acquired date from expiration date
   */
  calculateCertAcqDate(certType, expDate) {
    if (!expDate || this.isNonExpiringCert(certType)) return null;
    const parsed = (expDate instanceof Date) ? expDate : this.parseDate(expDate);
    if (!parsed) return null;
    const cycle = this.getCertCycleInfo(certType);
    if (!cycle.isExpiring) return null;
    const acq = new Date(parsed.getTime());
    if (cycle.months) {
      acq.setMonth(acq.getMonth() - cycle.months);
    } else if (cycle.years) {
      acq.setFullYear(acq.getFullYear() - cycle.years);
    }
    return acq;
  }

  /**
   * Calculates days remaining and standardized status string for a certification
   */
  calculateCertDaysAndStatus(certType, expDateStr, acqDateStr) {
    const isNonExp = this.isNonExpiringCert(certType);

    // If an expiration date is provided, calculate status based on expiration date
    if (expDateStr && expDateStr !== 'N/A' && String(expDateStr).trim() !== '') {
      const expDt = this.parseDate(expDateStr);
      if (expDt) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const diffMs = expDt.getTime() - today.getTime();
        const daysLeft = Math.round(diffMs / (1000 * 60 * 60 * 24));
        let status = 'OK';
        if (daysLeft < 0) status = 'Expired';
        else if (daysLeft <= 7) status = 'Critical';
        else if (daysLeft <= 30) status = 'Warning';
        else if (daysLeft <= 60) status = 'Upcoming';
        else status = 'OK';
        return { daysLeft, status };
      }
    }

    if (isNonExp) {
      const hasAcq = acqDateStr && acqDateStr !== 'N/A' && String(acqDateStr).trim() !== '';
      return {
        daysLeft: null,
        status: hasAcq ? 'OK' : 'No Date Set'
      };
    }

    return {
      daysLeft: null,
      status: 'No Date Set'
    };
  }

  /**
   * Formats a date into YYYY-MM-DD format for HTML <input type="date">
   */
  formatDateInput(val) {
    if (!val || val === 'N/A') return '';
    if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim())) return val.trim();
    const d = (val instanceof Date) ? val : this.parseDate(val);
    if (!d || !(d instanceof Date) || isNaN(d.getTime())) return '';
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  /**
   * Opens the Edit Certification Dates Modal
   * Supports both profile view and direct invocation from the Expiring Certs table
   */
  openEditCertModal(employeeName, certType, initialAcqDate = null, initialExpDate = null) {
    const modal = document.getElementById('edit-cert-dates-modal');
    const body = document.getElementById('edit-cert-dates-modal-body');
    const titleEl = document.getElementById('edit-cert-dates-modal-title');
    if (!modal || !body) return;

    const data = this.currentEmployeeData;
    const empName = employeeName || (data ? data.displayName : '');
    if (!empName || !certType) return;

    let certObj = null;
    if (data && data.certifications) {
      certObj = data.certifications.find(c => c.certType === certType || this.normalizeName(c.certType) === this.normalizeName(certType));
    }

    // Direct lookup in expiring_certs table if not in profile view or for fallback data
    let certRow = null;
    const snap = this.db.getSnapshot();
    const certsTable = snap && snap.tables ? snap.tables['expiring_certs'] : null;
    if (certsTable && certsTable.rows) {
      certRow = certsTable.rows.find(r => {
        const emp = r['Employee Name'] || r['Employee'] || r['Name'] || '';
        const cType = this.getCertType(r, certsTable.headers);
        return this.isNameMatch(emp, empName) && (cType === certType || this.normalizeName(cType) === this.normalizeName(certType));
      });
    }

    let currentAcq = initialAcqDate || (certObj ? certObj.testDate : (certRow ? (certRow['Date Acquired'] || certRow['Acquired Date'] || '') : ''));
    let currentExp = initialExpDate || (certObj ? certObj.expDate : (certRow ? (certRow['Expiration Date'] || certRow['Expiration'] || '') : ''));
    let currentNotes = certObj ? certObj.notes : (certRow ? (certRow['Notes'] || '') : '');

    const cycle = this.getCertCycleInfo(certType);
    const ctLower = String(certType || '').toLowerCase().trim();
    const isCprFirstAid = ctLower.includes('cpr') || ctLower.includes('1st aid') || ctLower.includes('first aid');
    const companionCertType = (ctLower.includes('1st') || ctLower.includes('first')) ? 'CPR' : '1st Aid';

    // If initialAcqDate was provided and currentExp is either blank or was previously earlier than the new acquired date, auto-calc new expiration
    if (initialAcqDate && cycle.isExpiring) {
      const parsedAcq = this.parseDate(initialAcqDate);
      const parsedExp = currentExp ? this.parseDate(currentExp) : null;
      if (!parsedExp || (parsedAcq && parsedExp <= parsedAcq)) {
        const autoExp = this.calculateCertExpDate(certType, parsedAcq);
        if (autoExp) currentExp = this.formatDateDisplay(autoExp);
      }
    }

    const acqIso = this.formatDateInput(currentAcq);
    const expIso = this.formatDateInput(currentExp);

    this.activeEditCert = {
      employeeName: empName,
      certType: certType,
      certObj: certObj,
      isCprFirstAid: isCprFirstAid,
      companionCertType: companionCertType,
      selectedProvider: 'redcross'
    };

    const displayTitle = (certObj && certObj.label) ? certObj.label : certType;
    if (titleEl) {
      titleEl.innerHTML = `Edit Certification Dates: <strong>${this.escapeHtml(displayTitle)}</strong>`;
    }

    body.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 14px;">
        <!-- Cert Info Header Card -->
        <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 16px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
          <div style="display: flex; align-items: center; gap: 10px;">
            <div style="font-size: 26px;">${this.getCertIcon(certType)}</div>
            <div>
              <div style="font-size: 15px; font-weight: 800; color: #f8fafc;">${this.escapeHtml(displayTitle)}</div>
              <div style="font-size: 11.5px; color: #94a3b8; margin-top: 2px;">
                <span style="color: #60a5fa; font-weight: 600;">👤 ${this.escapeHtml(empName)}</span>
                ${(displayTitle !== certType) ? ` · <span style="color: var(--text-muted);">Sheet Key: "${this.escapeHtml(certType)}"</span>` : ''}
              </div>
            </div>
          </div>
          <div>
            <span class="badge" style="background: ${cycle.isExpiring ? 'rgba(59, 130, 246, 0.2)' : 'rgba(16, 185, 129, 0.2)'}; color: ${cycle.isExpiring ? '#93c5fd' : '#4ade80'}; border: 1px solid ${cycle.isExpiring ? 'rgba(59, 130, 246, 0.4)' : 'rgba(16, 185, 129, 0.4)'}; padding: 4px 10px; border-radius: 20px; font-size: 11.5px; font-weight: 700;">
              ${cycle.label}
            </span>
          </div>
        </div>

        ${isCprFirstAid ? `
        <!-- Training Provider Selection for 1st Aid / CPR -->
        <div style="background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.25); border-radius: 8px; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px;">
          <div style="display: flex; align-items: center; justify-content: space-between;">
            <span style="font-size: 12px; font-weight: 700; color: #f87171;">🚑 Select Training Provider:</span>
            <span style="font-size: 11px; color: var(--text-muted);">Expiration term depends on training agency</span>
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
            <button type="button" id="provider-btn-redcross" onclick="window.employeeProfileEngine.selectTrainingProvider('redcross')" style="padding: 9px 12px; text-align: left; background: rgba(239, 68, 68, 0.22); border: 1.5px solid #ef4444; border-radius: 6px; color: #fca5a5; cursor: pointer; transition: all 0.2s ease;">
              <span style="font-size: 12.5px; display: block; font-weight: 800;">🔴 Red Cross CPR / 1st Aid</span>
              <span style="display: block; font-size: 11px; color: #cbd5e1; margin-top: 2px;">Sets Expiration to <strong>+2 Years</strong></span>
            </button>
            <button type="button" id="provider-btn-coin" onclick="window.employeeProfileEngine.selectTrainingProvider('coin')" style="padding: 9px 12px; text-align: left; background: rgba(234, 179, 8, 0.08); border: 1px solid rgba(234, 179, 8, 0.35); border-radius: 6px; color: #fde047; cursor: pointer; transition: all 0.2s ease;">
              <span style="font-size: 12.5px; display: block; font-weight: 800;">🪙 Coin CPR / 1st Aid</span>
              <span style="display: block; font-size: 11px; color: #cbd5e1; margin-top: 2px;">Sets Expiration to <strong>+1 Year</strong></span>
            </button>
          </div>
        </div>

        <!-- Optional Companion Sync Checkbox for 1st Aid & CPR (unchecked by default so certs stay independent) -->
        <label style="display: flex; align-items: center; gap: 10px; cursor: pointer; font-size: 12px; font-weight: 600; color: #93c5fd; background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.22); border-radius: 6px; padding: 10px 12px; margin: 0;">
          <input type="checkbox" id="cert-edit-sync-companion" style="width: 16px; height: 16px; cursor: pointer; flex-shrink: 0;">
          <div>
            <div>Also update companion <strong>${this.escapeHtml(companionCertType)}</strong> record with this same date &amp; provider</div>
            <div style="font-size: 11px; color: var(--text-muted); font-weight: 400; margin-top: 2px;">Leave unchecked if 1st Aid and CPR have different expiration dates</div>
          </div>
        </label>
        ` : ''}

        <!-- Date Inputs Grid -->
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px;">
          <!-- Date Acquired -->
          <div class="form-group" style="display: flex; flex-direction: column; gap: 6px;">
            <label style="font-size: 12px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; justify-content: space-between;">
              <span>📅 Date Acquired / Class Date</span>
            </label>
            <input type="date" id="cert-edit-acq-date" value="${acqIso}" style="width: 100%; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 8px 10px; font-size: 13px; outline: none;">
            <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-top: 2px;">
              <button type="button" class="btn-preset" onclick="window.employeeProfileEngine.quickSetAcqDate('today')">📅 Today</button>
              <button type="button" class="btn-preset" onclick="window.employeeProfileEngine.quickSetAcqDate('clear')">✕ Clear</button>
            </div>
            <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
              ${cycle.isExpiring ? `Setting Acquired date auto-calculates Expiration (${cycle.years} yrs).` : 'Evaluations & one-time certs record completion date.'}
            </div>
          </div>

          <!-- Expiration Date -->
          <div class="form-group" style="display: flex; flex-direction: column; gap: 6px;">
            <label style="font-size: 12px; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; justify-content: space-between;">
              <span>⏳ Expiration Date</span>
            </label>
            <input type="date" id="cert-edit-exp-date" value="${expIso}" style="width: 100%; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 8px 10px; font-size: 13px; outline: none;">
            <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-top: 2px;">
              <button type="button" class="btn-preset" onclick="window.employeeProfileEngine.quickSetExpDate('auto')">🔄 Auto-Calc</button>
              <button type="button" class="btn-preset" onclick="window.employeeProfileEngine.quickSetExpDate('+1yr')">+1 Yr</button>
              <button type="button" class="btn-preset" onclick="window.employeeProfileEngine.quickSetExpDate('+2yr')">+2 Yrs</button>
              <button type="button" class="btn-preset" onclick="window.employeeProfileEngine.quickSetExpDate('+4yr')">+4 Yrs</button>
              <button type="button" class="btn-preset" onclick="window.employeeProfileEngine.quickSetExpDate('+8yr')">+8 Yrs</button>
              <button type="button" class="btn-preset" onclick="window.employeeProfileEngine.quickSetExpDate('clear')">✕ Clear</button>
            </div>
            <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
              ${cycle.isExpiring ? 'Enter custom expiration date or choose a quick preset.' : 'Typically non-expiring qualification (can be cleared/blank, or set custom expiration).'}
            </div>
          </div>
        </div>

        <!-- Real-Time Dynamic Status & Days Preview Card -->
        <div class="cert-live-preview" id="cert-edit-live-preview">
          <!-- Updated dynamically -->
        </div>

        <!-- Notes Field -->
        <div class="form-group" style="display: flex; flex-direction: column; gap: 6px;">
          <label style="font-size: 12px; font-weight: 700; color: var(--text-primary);">
            📝 Notes / Reference # (Optional)
          </label>
          <input type="text" id="cert-edit-notes" value="${this.escapeHtml(currentNotes || '')}" placeholder="e.g. Card #, Evaluation notes, Instructor..." style="width: 100%; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 8px 10px; font-size: 12.5px; outline: none;">
        </div>

        <!-- Proof Photo Section -->
        <div style="background: rgba(14, 165, 233, 0.05); border: 1px dashed rgba(14, 165, 233, 0.35); border-radius: 8px; padding: 12px 14px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 20px;">📷</span>
            <div>
              <div style="font-size: 12px; font-weight: 700; color: #f8fafc;">Renewal Proof Photo</div>
              <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">
                ${(() => {
                  const pRec = this.db && typeof this.db.getCertPhotoRecord === 'function' ? this.db.getCertPhotoRecord(empName, certType) : null;
                  return (pRec && pRec.fileName) ? `<span style="color: #34d399; font-weight: 700;">✅ Proof on file (${this.escapeHtml(pRec.fileName)})</span>` : 'Attach physical picture texted by employee';
                })()}
              </div>
            </div>
          </div>
          <button type="button" class="btn btn-secondary" style="font-size: 11.5px; padding: 4px 12px; color: #38bdf8; border-color: rgba(56, 189, 248, 0.4); display: inline-flex; align-items: center; gap: 5px; cursor: pointer;" onclick="window.sheetNavigator && window.sheetNavigator.openCertPhotoModal('${this.escapeJs(empName)}', '${this.escapeJs(certType)}')">
            <span>${(() => {
              const pRec = this.db && typeof this.db.getCertPhotoRecord === 'function' ? this.db.getCertPhotoRecord(empName, certType) : null;
              return (pRec && pRec.fileName) ? '🖼️ View / Email to HR' : '📷 Attach Photo';
            })()}</span>
          </button>
        </div>
      </div>
    `;

    // Attach real-time calculation listeners
    const acqInput = document.getElementById('cert-edit-acq-date');
    const expInput = document.getElementById('cert-edit-exp-date');

    if (acqInput) {
      acqInput.addEventListener('change', () => {
        const acqVal = acqInput.value;
        if (acqVal && cycle.isExpiring && expInput) {
          const provider = (this.activeEditCert && this.activeEditCert.selectedProvider) ? this.activeEditCert.selectedProvider : 'redcross';
          const months = (isCprFirstAid && provider === 'coin') ? 12 : (cycle.months || 24);
          const baseDate = this.parseDate(acqVal);
          if (baseDate) {
            const expDate = new Date(baseDate.getTime());
            expDate.setMonth(expDate.getMonth() + months);
            expInput.value = this.formatDateInput(expDate);
          }
        }
        this.updateLiveCertPreview();
      });
      acqInput.addEventListener('input', () => this.updateLiveCertPreview());
    }

    if (expInput) {
      expInput.addEventListener('change', () => this.updateLiveCertPreview());
      expInput.addEventListener('input', () => this.updateLiveCertPreview());
    }

    this.updateLiveCertPreview();
    modal.style.display = 'flex';
    modal.classList.add('active');
  }

  /**
   * Selects training provider (Red Cross 24 mos vs Coin CPR 12 mos)
   */
  selectTrainingProvider(provider) {
    if (!this.activeEditCert) return;
    this.activeEditCert.selectedProvider = provider;

    const acqInput = document.getElementById('cert-edit-acq-date');
    const expInput = document.getElementById('cert-edit-exp-date');
    const btnRedCross = document.getElementById('provider-btn-redcross');
    const btnCoin = document.getElementById('provider-btn-coin');

    const acqVal = acqInput ? acqInput.value : '';
    let baseDate = acqVal ? this.parseDate(acqVal) : new Date();
    if (!baseDate) baseDate = new Date();

    const months = (provider === 'coin') ? 12 : 24;
    const exp = new Date(baseDate.getTime());
    exp.setMonth(exp.getMonth() + months);

    if (expInput) {
      expInput.value = this.formatDateInput(exp);
    }

    if (btnRedCross && btnCoin) {
      if (provider === 'coin') {
        btnCoin.style.background = 'rgba(234, 179, 8, 0.25)';
        btnCoin.style.border = '1.5px solid #eab308';
        btnRedCross.style.background = 'rgba(239, 68, 68, 0.08)';
        btnRedCross.style.border = '1px solid rgba(239, 68, 68, 0.35)';
      } else {
        btnRedCross.style.background = 'rgba(239, 68, 68, 0.25)';
        btnRedCross.style.border = '1.5px solid #ef4444';
        btnCoin.style.background = 'rgba(234, 179, 8, 0.08)';
        btnCoin.style.border = '1px solid rgba(234, 179, 8, 0.35)';
      }
    }

    this.updateLiveCertPreview();
  }

  /**
   * Closes the Edit Certification Dates Modal
   */
  closeEditCertModal() {
    const modal = document.getElementById('edit-cert-dates-modal');
    if (modal) {
      modal.classList.remove('active');
      modal.style.display = 'none';
    }
    this.activeEditCert = null;
  }

  /**
   * Quick preset button handler for Date Acquired
   */
  quickSetAcqDate(preset) {
    const acqInput = document.getElementById('cert-edit-acq-date');
    const expInput = document.getElementById('cert-edit-exp-date');
    if (!acqInput || !this.activeEditCert) return;

    const certType = this.activeEditCert.certType;
    const cycle = this.getCertCycleInfo(certType);

    if (preset === 'today') {
      const today = new Date();
      const todayIso = this.formatDateInput(today);
      acqInput.value = todayIso;
      if (cycle.isExpiring && expInput) {
        const provider = this.activeEditCert.selectedProvider || 'redcross';
        const months = (this.activeEditCert.isCprFirstAid && provider === 'coin') ? 12 : (cycle.months || 24);
        const expDate = new Date(today.getTime());
        expDate.setMonth(expDate.getMonth() + months);
        expInput.value = this.formatDateInput(expDate);
      }
    } else if (preset === 'clear') {
      acqInput.value = '';
    }
    this.updateLiveCertPreview();
  }

  /**
   * Quick preset button handler for Expiration Date
   */
  quickSetExpDate(preset) {
    const acqInput = document.getElementById('cert-edit-acq-date');
    const expInput = document.getElementById('cert-edit-exp-date');
    if (!expInput || !this.activeEditCert) return;

    const certType = this.activeEditCert.certType;

    if (preset === 'auto') {
      const acqVal = acqInput ? acqInput.value : '';
      const cycle = this.getCertCycleInfo(certType);
      if (acqVal) {
        const expDate = this.calculateCertExpDate(certType, acqVal);
        if (expDate) {
          expInput.value = this.formatDateInput(expDate);
        } else {
          const baseDate = this.parseDate(acqVal) || new Date();
          const target = new Date(baseDate.getTime());
          const months = (cycle && cycle.months) ? cycle.months : 12;
          target.setMonth(target.getMonth() + months);
          expInput.value = this.formatDateInput(target);
        }
      } else {
        const today = new Date();
        const target = new Date(today.getTime());
        const months = (cycle && cycle.months) ? cycle.months : 12;
        target.setMonth(target.getMonth() + months);
        expInput.value = this.formatDateInput(target);
      }
    } else if (preset.startsWith('+')) {
      const years = parseInt(preset.replace('+', '').replace('yr', '').replace('yrs', ''), 10) || 1;
      const baseDate = (acqInput && acqInput.value) ? this.parseDate(acqInput.value) : new Date();
      if (baseDate) {
        const target = new Date(baseDate.getTime());
        target.setFullYear(target.getFullYear() + years);
        expInput.value = this.formatDateInput(target);
      }
    } else if (preset === 'clear') {
      expInput.value = '';
    }
    this.updateLiveCertPreview();
  }

  /**
   * Updates the dynamic live preview card inside the Edit Certification Dates Modal
   */
  updateLiveCertPreview() {
    const container = document.getElementById('cert-edit-live-preview');
    if (!container || !this.activeEditCert) return;

    const certType = this.activeEditCert.certType;
    const acqInput = document.getElementById('cert-edit-acq-date');
    const expInput = document.getElementById('cert-edit-exp-date');

    const acqVal = acqInput ? acqInput.value : '';
    const expVal = expInput ? expInput.value : '';

    const isNonExp = this.isNonExpiringCert(certType);

    const expDisplay = expVal ? this.formatDateDisplay(this.parseDate(expVal)) : 'N/A';
    const acqDisplay = acqVal ? this.formatDateDisplay(this.parseDate(acqVal)) : 'N/A';

    const { daysLeft, status } = this.calculateCertDaysAndStatus(certType, expDisplay, acqDisplay);

    let statusBadge = `<span class="badge" style="background-color: #15803d; color: #fff; padding: 3px 10px; border-radius: 4px; font-weight: 700; font-size: 12px;">🟢 OK</span>`;
    const sLower = status.toLowerCase();

    if (sLower === 'upcoming') {
      statusBadge = `<span class="badge" style="background-color: #0284c7; color: #fff; padding: 3px 10px; border-radius: 4px; font-weight: 700; font-size: 12px;">🔵 Upcoming</span>`;
    } else if (sLower === 'warning') {
      statusBadge = `<span class="badge" style="background-color: #d97706; color: #fff; padding: 3px 10px; border-radius: 4px; font-weight: 700; font-size: 12px;">🟡 Warning</span>`;
    } else if (sLower === 'critical') {
      statusBadge = `<span class="badge" style="background-color: #ea580c; color: #fff; padding: 3px 10px; border-radius: 4px; font-weight: 700; font-size: 12px;">🟠 Critical</span>`;
    } else if (sLower === 'expired') {
      statusBadge = `<span class="badge" style="background-color: #dc2626; color: #fff; padding: 3px 10px; border-radius: 4px; font-weight: 700; font-size: 12px;">🔴 Expired</span>`;
    } else if (sLower === 'no date set' || sLower.includes('no date')) {
      statusBadge = `<span class="badge" style="background-color: #334155; color: #94a3b8; padding: 3px 10px; border-radius: 4px; font-weight: 600; font-size: 12px;">⚪ No Date Set</span>`;
    }

    let daysText = '—';
    if (daysLeft !== null) {
      if (daysLeft < 0) {
        daysText = `<span style="color: #ef4444; font-weight: 800;">${Math.abs(daysLeft)} days overdue (${daysLeft}d)</span>`;
      } else {
        daysText = `<span style="color: ${daysLeft <= 30 ? '#f97316' : (daysLeft <= 60 ? '#eab308' : '#4ade80')}; font-weight: 700;">${daysLeft} days remaining</span>`;
      }
    } else if (isNonExp) {
      daysText = `<span style="color: var(--text-secondary);">${acqVal ? 'Permanent / Valid' : 'No Date Set'}</span>`;
    }

    container.innerHTML = `
      <div>
        <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 3px;">Calculated Status</div>
        <div>${statusBadge}</div>
      </div>
      <div style="text-align: right;">
        <div style="font-size: 11px; color: var(--text-muted); text-transform: uppercase; font-weight: 700; margin-bottom: 3px;">Time Remaining</div>
        <div style="font-size: 13px;">${daysText}</div>
      </div>
    `;
  }

  /**
   * Saves updated certification dates to local database and triggers background sync mutations
   */
  async saveCertDates() {
    if (!this.activeEditCert) return;

    const { employeeName, certType, companionCertType } = this.activeEditCert;
    const acqInput = document.getElementById('cert-edit-acq-date');
    const expInput = document.getElementById('cert-edit-exp-date');
    const notesInput = document.getElementById('cert-edit-notes');
    const syncCompanionEl = document.getElementById('cert-edit-sync-companion');
    const shouldSyncCompanion = !!(syncCompanionEl && syncCompanionEl.checked);

    const rawAcqVal = acqInput ? acqInput.value : '';
    const rawExpVal = expInput ? expInput.value : '';
    const newNotes = notesInput ? notesInput.value.trim() : '';

    const isNonExp = this.isNonExpiringCert(certType);

    let formattedAcq = 'N/A';
    if (rawAcqVal) {
      const d = this.parseDate(rawAcqVal);
      formattedAcq = d ? this.formatDateDisplay(d) : rawAcqVal;
    }

    let formattedExp = '';
    if (rawExpVal) {
      const d = this.parseDate(rawExpVal);
      formattedExp = d ? this.formatDateDisplay(d) : rawExpVal;
    } else if (isNonExp) {
      formattedExp = 'N/A';
    }

    const { daysLeft, status } = this.calculateCertDaysAndStatus(certType, formattedExp, formattedAcq);

    const acqValueToSave = formattedAcq !== 'N/A' ? formattedAcq : '';
    const expValueToSave = formattedExp !== 'N/A' ? formattedExp : (isNonExp ? 'N/A' : '');

    try {
      let didClearPrimarySms = false;
      const snap = this.db.getSnapshot();
      const certsTable = snap && snap.tables ? snap.tables['expiring_certs'] : null;

      if (certsTable) {
        const headers = certsTable.headers || [];
        let colAcq = -1;
        let colExp = -1;
        let colDays = -1;
        let colStat = -1;
        let colSms = -1;
        let colNotes = -1;

        headers.forEach((h, idx) => {
          const hl = String(h || '').toLowerCase().trim();
          if (/date.*acq|acq.*date|test.*date|issue.*date|class.*date/.test(hl) && colAcq === -1) colAcq = idx + 1;
          else if (/expir.*date|expir/.test(hl) && colExp === -1) colExp = idx + 1;
          else if (/days/.test(hl) && colDays === -1) colDays = idx + 1;
          else if (/^status$/.test(hl) && colStat === -1) colStat = idx + 1;
          else if (/sms/.test(hl) && colSms === -1) colSms = idx + 1;
          else if (/note/.test(hl) && colNotes === -1) colNotes = idx + 1;
        });

        if (colAcq === -1) colAcq = 3;
        if (colExp === -1) colExp = 4;
        if (colDays === -1) colDays = 7;
        if (colStat === -1) colStat = 8;
        if (colSms === -1) colSms = 9;

        // 1. Update primary cert row
        let matchedRow = null;
        if (certsTable.rows) {
          matchedRow = certsTable.rows.find(r => {
            const emp = r['Employee Name'] || r['Employee'] || r['Name'] || '';
            const cType = this.getCertType(r, headers);
            return this.isNameMatch(emp, employeeName) && (cType === certType || this.normalizeName(cType) === this.normalizeName(certType));
          });
        }

        if (matchedRow) {
          const rowIdx = matchedRow._rowIdx;
          const oldAcq = matchedRow['Date Acquired'] || matchedRow['Acquired Date'] || '';
          const oldExp = matchedRow['Expiration Date'] || matchedRow['Expiration'] || '';
          const oldStat = matchedRow['Status'] || '';
          const oldNotes = matchedRow['Notes'] || '';
          const oldSms = String(matchedRow['SMS'] || '').trim();
          const didRenewDate = isNonExp
            ? (acqValueToSave !== oldAcq && Boolean(acqValueToSave))
            : (expValueToSave !== oldExp && Boolean(expValueToSave));
          didClearPrimarySms = didRenewDate;

          // Mutations for offline outbox & sync back to Google Sheets
          if (rowIdx) {
            if (acqValueToSave !== oldAcq) {
              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: 'Expiring Certs',
                tableKey: 'expiring_certs',
                row: rowIdx,
                col: colAcq,
                header: headers[colAcq - 1] || 'Date Acquired',
                itemIdentifier: `${employeeName} | ${certType}`,
                employeeName: employeeName,
                certName: certType,
                itemType: certType,
                oldValue: oldAcq,
                value: acqValueToSave
              });
            }
            if (expValueToSave !== oldExp) {
              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: 'Expiring Certs',
                tableKey: 'expiring_certs',
                row: rowIdx,
                col: colExp,
                header: headers[colExp - 1] || 'Expiration Date',
                itemIdentifier: `${employeeName} | ${certType}`,
                employeeName: employeeName,
                certName: certType,
                itemType: certType,
                oldValue: oldExp,
                value: expValueToSave
              });
            }
            if (status !== oldStat) {
              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: 'Expiring Certs',
                tableKey: 'expiring_certs',
                row: rowIdx,
                col: colStat,
                header: headers[colStat - 1] || 'Status',
                itemIdentifier: `${employeeName} | ${certType}`,
                employeeName: employeeName,
                certName: certType,
                itemType: certType,
                oldValue: oldStat,
                value: status
              });
            }
            if (colNotes !== -1 && newNotes && newNotes !== oldNotes) {
              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: 'Expiring Certs',
                tableKey: 'expiring_certs',
                row: rowIdx,
                col: colNotes,
                header: headers[colNotes - 1] || 'Notes',
                itemIdentifier: `${employeeName} | ${certType}`,
                employeeName: employeeName,
                certName: certType,
                itemType: certType,
                oldValue: oldNotes,
                value: newNotes
              });
            }
            if (didRenewDate && oldSms) {
              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: 'Expiring Certs',
                tableKey: 'expiring_certs',
                row: rowIdx,
                col: colSms,
                header: headers[colSms - 1] || 'SMS',
                itemIdentifier: `${employeeName} | ${certType}`,
                employeeName: employeeName,
                certName: certType,
                itemType: certType,
                oldValue: oldSms,
                value: ''
              });
            }
          }

          // Optimistically update in-memory row
          matchedRow['Date Acquired'] = acqValueToSave;
          matchedRow['Expiration Date'] = expValueToSave;
          matchedRow['Days Until Expiration'] = daysLeft !== null ? String(daysLeft) : (isNonExp ? 'N/A' : '');
          matchedRow['Status'] = status;
          if (colNotes !== -1 && newNotes) matchedRow['Notes'] = newNotes;
          if (didRenewDate) matchedRow['SMS'] = '';

          // Also update rawGrid if present
          if (certsTable.rawGrid && rowIdx && certsTable.rawGrid[rowIdx - 1]) {
            certsTable.rawGrid[rowIdx - 1][colAcq - 1] = acqValueToSave;
            certsTable.rawGrid[rowIdx - 1][colExp - 1] = expValueToSave;
            if (colDays !== -1) certsTable.rawGrid[rowIdx - 1][colDays - 1] = daysLeft !== null ? String(daysLeft) : (isNonExp ? 'N/A' : '');
            certsTable.rawGrid[rowIdx - 1][colStat - 1] = status;
            if (colNotes !== -1 && newNotes) certsTable.rawGrid[rowIdx - 1][colNotes - 1] = newNotes;
            if (didRenewDate && colSms !== -1) certsTable.rawGrid[rowIdx - 1][colSms - 1] = '';
          }
        } else {
          const newCertRow = {
            'Employee Name': employeeName,
            'Name': employeeName,
            'Item Type': certType,
            'Cert Type': certType,
            'Date Acquired': acqValueToSave,
            'Expiration Date': expValueToSave,
            'Days Until Expiration': daysLeft !== null ? String(daysLeft) : (isNonExp ? 'N/A' : ''),
            'Status': status,
            'SMS': '',
            'Notes': newNotes
          };
          if (!certsTable.rows) certsTable.rows = [];
          certsTable.rows.push(newCertRow);
          certsTable.rowCount = certsTable.rows.length;
          newCertRow._rowIdx = certsTable.rowCount + 1;

          if (certsTable.rawGrid) {
            const rowArr = headers.map(h => newCertRow[h] !== undefined ? newCertRow[h] : '');
            certsTable.rawGrid.push(rowArr);
            certsTable.maxRows = certsTable.rawGrid.length;
          }

          await this.db.addMutation({
            action: 'ADD_ROW',
            sheetName: 'Expiring Certs',
            tableKey: 'expiring_certs',
            rowData: newCertRow
          });
        }

        // 2. Check if companion cert sync was requested for 1st Aid / CPR
        if (shouldSyncCompanion && companionCertType && certsTable.rows) {
          const compType = companionCertType;
          const compRow = certsTable.rows.find(r => {
            const emp = r['Employee Name'] || r['Employee'] || r['Name'] || '';
            const cType = this.getCertType(r, headers);
            return this.isNameMatch(emp, employeeName) && (cType === compType || this.normalizeName(cType) === this.normalizeName(compType));
          });

          if (compRow) {
            const compRowIdx = compRow._rowIdx;
            const oldCompAcq = compRow['Date Acquired'] || compRow['Acquired Date'] || '';
            const oldCompExp = compRow['Expiration Date'] || compRow['Expiration'] || '';
            const oldCompStat = compRow['Status'] || '';
            const oldCompNotes = compRow['Notes'] || '';

            // Compute companion cert's specific status & days remaining
            const compStatusInfo = this.calculateCertDaysAndStatus(compType, formattedExp, formattedAcq);
            const compDays = compStatusInfo.daysLeft;
            const compStat = compStatusInfo.status;

            // Mutations for offline outbox & sync back to Google Sheets
            if (compRowIdx) {
              if (acqValueToSave !== oldCompAcq) {
                await this.db.addMutation({
                  action: 'UPDATE_CELL',
                  sheetName: 'Expiring Certs',
                  row: compRowIdx,
                  col: colAcq,
                  header: headers[colAcq - 1] || 'Date Acquired',
                  oldValue: oldCompAcq,
                  value: acqValueToSave
                });
              }
              if (expValueToSave !== oldCompExp) {
                await this.db.addMutation({
                  action: 'UPDATE_CELL',
                  sheetName: 'Expiring Certs',
                  row: compRowIdx,
                  col: colExp,
                  header: headers[colExp - 1] || 'Expiration Date',
                  oldValue: oldCompExp,
                  value: expValueToSave
                });
              }
              if (compStat !== oldCompStat) {
                await this.db.addMutation({
                  action: 'UPDATE_CELL',
                  sheetName: 'Expiring Certs',
                  row: compRowIdx,
                  col: colStat,
                  header: headers[colStat - 1] || 'Status',
                  oldValue: oldCompStat,
                  value: compStat
                });
              }
              if (colNotes !== -1 && newNotes && newNotes !== oldCompNotes) {
                await this.db.addMutation({
                  action: 'UPDATE_CELL',
                  sheetName: 'Expiring Certs',
                  row: compRowIdx,
                  col: colNotes,
                  header: headers[colNotes - 1] || 'Notes',
                  oldValue: oldCompNotes,
                  value: newNotes
                });
              }
            }

            // Optimistically update companion row in memory
            compRow['Date Acquired'] = acqValueToSave;
            compRow['Expiration Date'] = expValueToSave;
            compRow['Days Until Expiration'] = compDays !== null ? String(compDays) : (isNonExp ? 'N/A' : '');
            compRow['Status'] = compStat;
            if (colNotes !== -1 && newNotes) compRow['Notes'] = newNotes;
            compRow['SMS'] = '';

            if (certsTable.rawGrid && compRowIdx && certsTable.rawGrid[compRowIdx - 1]) {
              certsTable.rawGrid[compRowIdx - 1][colAcq - 1] = acqValueToSave;
              certsTable.rawGrid[compRowIdx - 1][colExp - 1] = expValueToSave;
              if (colDays !== -1) certsTable.rawGrid[compRowIdx - 1][colDays - 1] = compDays !== null ? String(compDays) : (isNonExp ? 'N/A' : '');
              certsTable.rawGrid[compRowIdx - 1][colStat - 1] = compStat;
              if (colNotes !== -1 && newNotes) certsTable.rawGrid[compRowIdx - 1][colNotes - 1] = newNotes;
              if (colSms !== -1) certsTable.rawGrid[compRowIdx - 1][colSms - 1] = '';
            }

            // Update in currentEmployeeData if present
            if (this.currentEmployeeData && this.currentEmployeeData.certifications) {
              const compItem = this.currentEmployeeData.certifications.find(c => c.certType === compType || this.normalizeName(c.certType) === this.normalizeName(compType));
              if (compItem) {
                compItem.testDate = formattedAcq;
                compItem.expDate = formattedExp;
                compItem.daysLeft = compDays;
                compItem.status = compStat;
                if (newNotes) compItem.notes = newNotes;
                compItem.smsStatus = '';
              }
            }
          }
        }
      }

      if (typeof this.db.saveLocalSnapshot === 'function') {
        await this.db.saveLocalSnapshot();
      } else if (window.desktopAPI && typeof window.desktopAPI.saveLocalSnapshot === 'function' && this.db.snapshot) {
        await window.desktopAPI.saveLocalSnapshot(this.db.snapshot);
      }

      // Update in-memory state in currentEmployeeData
      if (this.currentEmployeeData && this.currentEmployeeData.certifications) {
        const certItem = this.currentEmployeeData.certifications.find(c => c.certType === certType || this.normalizeName(c.certType) === this.normalizeName(certType));
        if (certItem) {
          certItem.testDate = formattedAcq;
          certItem.expDate = formattedExp;
          certItem.daysLeft = daysLeft;
          certItem.status = status;
          certItem.notes = newNotes;
          if (didClearPrimarySms) certItem.smsStatus = '';
        }

        // Update career milestones in currentEmployeeData.employeeHistory
        const milestoneDate = formattedAcq !== 'N/A' ? formattedAcq : (formattedExp !== 'N/A' ? formattedExp : null);
        if (milestoneDate && this.currentEmployeeData.employeeHistory) {
          const existingHist = this.currentEmployeeData.employeeHistory.find(h => h.type === 'cert' && h.event.includes(certType));
          let milestoneDetail = `Valid · ${certType}`;
          if (formattedAcq !== 'N/A' && formattedExp !== 'N/A') {
            milestoneDetail = `Updated / Acquired: ${formattedAcq} · Expires: ${formattedExp}`;
          } else if (formattedExp !== 'N/A') {
            milestoneDetail = `Expires: ${formattedExp}`;
          } else if (formattedAcq !== 'N/A') {
            milestoneDetail = `Date Acquired: ${formattedAcq}`;
          }

          if (existingHist) {
            existingHist.date = milestoneDate;
            existingHist.details = milestoneDetail;
          } else {
            this.currentEmployeeData.employeeHistory.unshift({
              type: 'cert',
              date: milestoneDate,
              event: `📜 Cert Updated: ${certType}`,
              details: milestoneDetail,
              location: this.currentEmployeeData.location,
              job: this.currentEmployeeData.jobNumber
            });
          }
        }
      }
    } catch (err) {
      console.error('Error saving certification dates:', err);
      if (typeof window.showToast === 'function') {
        window.showToast(`Error saving cert dates: ${err.message || err}`, 'error');
      }
    } finally {
      // Modal ALWAYS closes cleanly
      this.closeEditCertModal();
    }

    // Re-render the profile modal body immediately if open
    const profileModal = document.getElementById('employee-profile-modal');
    const modalBody = document.getElementById('employee-profile-modal-body');
    if (profileModal && profileModal.style.display !== 'none' && modalBody) {
      this.renderModalContent(modalBody);
    }

    // Refresh sheetNavigator view immediately so table & cards update live on screen
    if (window.sheetNavigator) {
      const isExpiringCertsActive = (window.sheetNavigator.currentSheetKey === 'expiring_certs') ||
        Boolean(document.getElementById('expiring-certs-view')?.classList.contains('active'));

      if (isExpiringCertsActive && typeof window.sheetNavigator.renderExpiringCerts === 'function') {
        await window.sheetNavigator.renderExpiringCerts();
      } else if (typeof window.sheetNavigator.renderActiveView === 'function') {
        window.sheetNavigator.renderActiveView();
      } else if (typeof window.sheetNavigator.renderCurrentSheet === 'function') {
        window.sheetNavigator.renderCurrentSheet();
      }
    }

    // Also refresh lookup view if active
    if (document.getElementById('lookup-view')?.classList.contains('active') && window.lookupApp && typeof window.lookupApp.init === 'function') {
      try { window.lookupApp.init(); } catch (e) { console.warn('Lookup refresh warning:', e); }
    }

    // Also refresh weekly summary if active
    if (document.getElementById('weekly-summary-view')?.classList.contains('active') && window.weeklySummaryEngine && typeof window.weeklySummaryEngine.render === 'function') {
      try { window.weeklySummaryEngine.render(); } catch (e) { console.warn('Weekly summary refresh warning:', e); }
    }

    if (typeof window.showToast === 'function') {
      const companionNote = shouldSyncCompanion ? ` & ${companionCertType}` : '';
      window.showToast(`Saved ${certType}${companionNote} dates for ${employeeName}`, 'success');
    }
  }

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
      .replace(/"/g, '\\"');
  }
}

if (typeof window !== 'undefined') {
  window.EmployeeProfileEngine = EmployeeProfileEngine;
  window.employeeProfileEngine = new EmployeeProfileEngine(window.localDB);
}
