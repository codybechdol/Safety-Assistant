/**
 * swaps.js - Complete Client-Side Swap Generation & Stage Lifecycle Engine
 * 100% Fidelity to Google Sheets business logic and 23-column stage tracking.
 */

class SwapGenerationEngine {
  constructor(db) {
    this._db = db;
    this.lookaheadDays = 32; // Standard 32-day lookahead window matching Code.gs
  }

  get db() {
    return this._db || window.localDB;
  }

  set db(val) {
    this._db = val;
  }

  isMissingDateValue(val) {
    const s = String(val || '').trim().toLowerCase();
    return s === 'none' || s === 'no sticker' || s === 'no date' || s === 'missing' || s === 'unknown';
  }

  isNoDateOverdueRow(r) {
    if (!r) return false;
    const status = String(r['Status'] || '').trim().toLowerCase();
    const assigned = String(r['Assigned To'] || '').trim().toLowerCase();
    if (['lost', 'destroyed', 'failed rubber', 'not repairable', 'retired'].includes(status) ||
        ['lost', 'destroyed', 'failed rubber', 'not repairable'].includes(assigned)) {
      return false;
    }
    const chgStr = String(r['Change Out Date'] || '').trim().toUpperCase();
    if (chgStr.includes('OVERDUE')) return true;
    return this.isMissingDateValue(r['Test Date']) || this.isMissingDateValue(r['Calibration Date']);
  }

  parseDate(val) {
    if (!val || val === 'N/A' || val === '—' || val === '-' || this.isMissingDateValue(val)) return null;
    if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
    const s = String(val).trim();
    if (s.toUpperCase().includes('OVERDUE')) return null;
    if (s.includes('/')) {
      const parts = s.split('/');
      if (parts.length === 3) {
        const m = parseInt(parts[0], 10) - 1;
        const d = parseInt(parts[1], 10);
        const y = parseInt(parts[2], 10);
        const dt = new Date(y, m, d, 12, 0, 0);
        return isNaN(dt.getTime()) ? null : dt;
      }
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const parts = s.split('-');
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const d = parseInt(parts[2], 10);
      const dt = new Date(y, m, d, 12, 0, 0);
      return isNaN(dt.getTime()) ? null : dt;
    }
    const dt = new Date(s);
    return isNaN(dt.getTime()) ? null : dt;
  }

  formatDate(d) {
    if (!d) return '';
    if (!(d instanceof Date)) d = this.parseDate(d);
    if (!d || isNaN(d.getTime())) return '';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${mm}/${dd}/${yyyy}`;
  }

  formatDateIso(d) {
    if (!d) return '';
    if (!(d instanceof Date)) d = this.parseDate(d);
    if (!d || isNaN(d.getTime())) return '';
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  getDaysDifference(targetDate, baseDate = new Date()) {
    if (!targetDate) return null;
    const t = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
    const b = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
    return Math.round((t - b) / (1000 * 60 * 60 * 24));
  }

  extractCrewNum(jobNum) {
    if (!jobNum) return '';
    const jobStr = String(jobNum).trim();
    const lastDotIndex = jobStr.lastIndexOf('.');
    if (lastDotIndex !== -1) {
      return jobStr.substring(0, lastDotIndex);
    }
    return jobStr;
  }

  /**
   * Builds a map of crew/job number (lowercase) -> authoritative Foreman name from Job Tracking,
   * preferring Active jobs and applying FY_TRANSITION_ALIAS_MAP when available.
   */
  buildJobTrackingForemanMap() {
    const map = {};
    const activeFlags = {};
    const invalidLeadVals = new Set(['', 'yes', 'no', 'true', 'false', 'tbd', 'unassigned', 'none', 'unknown', 'n/a', '—', '-']);
    const jobTable = this.db ? (this.db.getTable('job_tracking') || this.db.getTable('Job Tracking')) : null;
    const jobRows = (jobTable && Array.isArray(jobTable.rows)) ? jobTable.rows : [];

    const register = (key, foreman, isActive) => {
      const k = String(key || '').trim().toLowerCase();
      if (!k) return;
      if (!map[k] || (isActive && !activeFlags[k])) {
        map[k] = foreman;
        activeFlags[k] = isActive;
      }
    };

    jobRows.forEach(j => {
      const rawJob = String(j['Job Number'] || j['Job #'] || j['Crew'] || '').trim();
      if (!rawJob) return;
      const crew = this.extractCrewNum(rawJob);
      const foreman = String(j['Foreman'] || j['Crew Lead'] || j['Lead'] || '').trim();
      if (!foreman || invalidLeadVals.has(foreman.toLowerCase())) return;
      const stL = String(j['Status'] || j['Job Status'] || '').trim().toLowerCase();
      const isActive = stL === 'active';
      register(crew, foreman, isActive);
      register(rawJob, foreman, isActive);
    });

    const aliasMap = (this.db && this.db.snapshot && this.db.snapshot.configs && this.db.snapshot.configs['FY_TRANSITION_ALIAS_MAP']) || {};
    Object.entries(aliasMap).forEach(([oldJ, newJ]) => {
      const target = map[this.extractCrewNum(newJ).toLowerCase()] || map[String(newJ || '').trim().toLowerCase()];
      if (target) {
        const oldCrew = this.extractCrewNum(oldJ).toLowerCase();
        const oldRaw = String(oldJ || '').trim().toLowerCase();
        if (oldCrew && !map[oldCrew]) map[oldCrew] = target;
        if (oldRaw && !map[oldRaw]) map[oldRaw] = target;
      }
    });

    return map;
  }

  /**
   * Resolves the authoritative Foreman name for a crew/job number:
   * 1. Job Tracking Foreman (source of truth)
   * 2. Explicit Crew Lead = Yes flag on Employees (checking both Job Number & Secondary Job Number)
   * 3. Canonical classification hierarchy: SUP > GF > F > GTO F > JRY > JRY OP > WT > GTO > EO 1 > EO 2 > AP 7..1
   * 4. Fallback to crewId or 'Unknown'
   */
  resolveCrewForeman(crewId, jtForemanMap = null, empRows = null) {
    const crewClean = this.extractCrewNum(crewId);
    if (!crewClean) return 'Unknown';
    const crewLower = crewClean.toLowerCase();

    const jtMap = jtForemanMap || this.buildJobTrackingForemanMap();
    if (jtMap[crewLower]) return jtMap[crewLower];

    const rows = Array.isArray(empRows)
      ? empRows
      : ((this.db && this.db.getTable('employees') && this.db.getTable('employees').rows) || []);

    const getRank = (clsRaw) => {
      const c = String(clsRaw || '').trim().toUpperCase();
      const exact = {
        SUP: 1, GF: 2, F: 3, 'GTO F': 4, JRY: 5, 'JRY OP': 6,
        WT: 7, GTO: 8, 'EO 1': 9, 'EO 2': 10
      };
      if (exact[c] !== undefined) return exact[c];
      const apMatch = c.match(/^AP\s*(\d+)$/);
      if (apMatch) {
        const lvl = parseInt(apMatch[1], 10);
        if (!isNaN(lvl)) return 18 - Math.min(7, Math.max(1, lvl)); // AP 7 = 11 .. AP 1 = 17
      }
      return 99;
    };

    let explicitLeadName = null;
    let bestRankedName = null;
    let bestRank = 999;

    rows.forEach(r => {
      const name = String(r['Employee Name'] || r['Name'] || Object.values(r)[0] || '').trim();
      if (!name) return;
      const locL = String(r['Location'] || '').trim().toLowerCase();
      const stL = String(r['Status'] || '').trim().toLowerCase();
      if (locL.includes('previous') || stL.includes('previous') || stL.includes('terminated') || stL.includes('inactive')) {
        return;
      }
      const pCrew = this.extractCrewNum(r['Job Number'] || r['Job #'] || '').toLowerCase();
      const sCrew = this.extractCrewNum(r['Secondary Job Number'] || r['Secondary Job #'] || '').toLowerCase();
      if (pCrew !== crewLower && sCrew !== crewLower) return;

      const crewLeadVal = String(r['Crew Lead'] || '').trim().toLowerCase();
      if (!explicitLeadName && (crewLeadVal === 'yes' || crewLeadVal === 'true' || crewLeadVal === 'x' || crewLeadVal === '1')) {
        explicitLeadName = name;
      }

      const rank = getRank(r['Job Classification'] || r['Classification'] || '');
      if (rank < bestRank) {
        bestRank = rank;
        bestRankedName = name;
      }
    });

    return explicitLeadName || bestRankedName || crewClean;
  }

  /**
   * Preserves manual pick list edits from an existing swap table before regenerating
   */
  preserveManualPickLists(swapTableKey) {
    const manualPicks = {};

    // 1. Load from persistent DB and localStorage registry (highest authority)
    const persistentPicks = {};
    const ambiguousSimpleKeys = new Set();
    if (this.db && typeof this.db.getManualPicks === 'function') {
      const storedPicks = this.db.getManualPicks(swapTableKey);
      if (storedPicks) {
        const isRubberSwap = swapTableKey === 'glove_swaps' || swapTableKey === 'sleeve_swaps';
        const invLookup = {};
        if (isRubberSwap) {
          const invTbl = this.db.getTable(swapTableKey.replace('_swaps', 's'));
          if (invTbl && Array.isArray(invTbl.rows)) {
            invTbl.rows.forEach(it => {
              const n = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim().toLowerCase();
              if (n) invLookup[n] = it;
            });
          }
        }

        Object.entries(storedPicks).forEach(([k, val]) => {
          if (!val) return;
          const entry = { ...val };
          const stL = String(entry.status || '').toLowerCase();
          const claimsStaged = Boolean(!stL.includes('delivered') && (entry.isPicked || stL.includes('ready for delivery')));
          const pClean = String(entry.pickListNum || '').trim().toLowerCase();
          if (isRubberSwap && claimsStaged && pClean && pClean !== '—' && pClean !== '-') {
            const invItem = invLookup[pClean];
            if (invItem) {
              const invSt = String(invItem['Status'] || '').trim().toLowerCase();
              const invAsg = String(invItem['Assigned To'] || '').trim().toLowerCase();
              const invPf = String(invItem['Picked For'] || '').trim();
              const isUnstagedOnShelf = ['on shelf', 'in stock', 'available'].includes(invSt) &&
                !invPf && !invAsg.includes('packed for delivery');
              if (isUnstagedOnShelf) {
                const curClean = String(entry.currentItemNum || '').trim();
                if (!curClean) {
                  // Phantom New Assignment claiming Ready For Delivery while item is unstaged On Shelf -> purge
                  if (typeof this.db.clearManualPick === 'function') {
                    this.db.clearManualPick(swapTableKey, entry.empName || k.split('|')[0], '');
                  }
                  return;
                }
                // Replacement swap whose item was returned to shelf -> downgrade staged flag
                entry.isPicked = false;
                entry.status = 'In Stock ✅';
              }
            }
          }
          persistentPicks[k] = entry;
          manualPicks[k] = entry;
        });

        const curItemsByEmp = {};
        Object.entries(persistentPicks).forEach(([k, val]) => {
          if (!val || !k.includes('|')) return;
          const empPart = k.split('|')[0];
          const curNorm = String(val.currentItemNum || '').trim().toLowerCase();
          if (!curItemsByEmp[empPart]) curItemsByEmp[empPart] = new Set();
          curItemsByEmp[empPart].add(curNorm);
        });
        Object.entries(curItemsByEmp).forEach(([empPart, set]) => {
          if (set.size > 1) {
            ambiguousSimpleKeys.add(empPart);
            delete manualPicks[empPart];
          }
        });
      }
    }

    const recordManualEntry = (emp, curItem, entry) => {
      const sKey = emp.toLowerCase();
      const cKey = `${sKey}|${String(curItem || '').trim().toLowerCase()}`;
      manualPicks[cKey] = entry;
      if (ambiguousSimpleKeys.has(sKey)) return;
      const curNorm = String(curItem || '').trim().toLowerCase();
      if (!manualPicks[sKey]) {
        manualPicks[sKey] = entry;
      } else if (String(manualPicks[sKey].currentItemNum || '').trim().toLowerCase() !== curNorm) {
        delete manualPicks[sKey];
        ambiguousSimpleKeys.add(sKey);
      } else {
        manualPicks[sKey] = entry;
      }
    };

    const table = this.db.getTable(swapTableKey);
    if (!table) return manualPicks;

    const isMack = swapTableKey.includes('mack');
    const skipNames = [
      'lost', 'unknown', 'n/a', 'on shelf', 'in testing', 'packed for delivery',
      'packed for testing', 'failed rubber', 'not repairable', 'ready for test',
      'ready for delivery', 'assigned', 'destroyed'
    ];

    // 2. Scan table.rows if present
    if (table.rows && table.rows.length > 0) {
      table.rows.forEach(row => {
        const empName = String(row['Employee'] || row['Crew Lead / Employee'] || Object.entries(row).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
        const currentItemNum = String(row['Current Glove #'] || row['Current Sleeve #'] || row['Current Blanket #'] || row['Current MACK #'] || row['Current HV Tester #'] || row['Current Phasing Set #'] || row['Current AED #'] || row['Current Item #'] || row['Serial #'] || '').trim();
        const pickListNum = String(row['Pick List Item #'] || row['Pick List Glove #'] || row['Pick List Sleeve #'] || row['Pick List Blanket #'] || row['Pick List MACK #'] || row['Pick List HV Tester #'] || row['Pick List Phasing Set #'] || row['Pick List AED #'] || row['Pick List Serial #'] || row['Pick List'] || '').trim();
        const status = String(row['Status'] || '').trim();
        const daysLeft = String(row['Days Left'] || '').trim().toUpperCase();

        if (!empName || empName.includes('Class') || empName.includes('STAGE') || empName.includes('🔍') || empName.includes('👷')) return;
        if (skipNames.includes(empName.toLowerCase()) || daysLeft === 'LOST-LOCATE' || daysLeft === 'PREV EMP') return;

        const isPicked = Boolean(
          row['Picked'] === true ||
          String(row['Picked'] || '').trim().toUpperCase() === 'TRUE' ||
          status.toLowerCase().includes('ready for delivery') ||
          row['_isPicked']
        );
        const isManual = Boolean(row['_manualPick'] || row['isManualPick']);

        const compositeKey = `${empName.toLowerCase()}|${currentItemNum.toLowerCase()}`;
        const simpleKey = empName.toLowerCase();

        // If existing persistent pick is already explicitly picked and current is not, keep persistent
        const existingPersist = persistentPicks[compositeKey] || (persistentPicks[simpleKey] && String(persistentPicks[simpleKey].currentItemNum || '').trim().toLowerCase() === currentItemNum.toLowerCase() ? persistentPicks[simpleKey] : null);
        if (existingPersist && existingPersist.isPicked && !isPicked) return;

        if ((isManual || isPicked) && pickListNum && pickListNum !== '—' && pickListNum !== '-') {
          // Class verification for rubber equipment (gloves/sleeves)
          if ((swapTableKey === 'glove_swaps' || swapTableKey === 'sleeve_swaps') && this.db) {
            const invKey = swapTableKey.replace('_swaps', 's');
            const invTable = this.db.getTable(invKey);
            if (invTable && invTable.rows) {
              const parseClass = (c) => {
                if (c === undefined || c === null) return 0;
                const m = String(c).match(/\d+/);
                return m ? parseInt(m[0], 10) : 0;
              };
              const curItObj = invTable.rows.find(it => String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim().toLowerCase() === currentItemNum.toLowerCase());
              const pickItObj = invTable.rows.find(it => String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim().toLowerCase() === pickListNum.toLowerCase());
              if (curItObj && pickItObj && parseClass(curItObj['Class']) !== parseClass(pickItObj['Class'])) {
                // Cross-class mismatch! Refuse to preserve and purge
                if (typeof this.db.clearManualPick === 'function') {
                  this.db.clearManualPick(swapTableKey, empName, currentItemNum);
                }
                return;
              }
            }
          }

          const entry = {
            pickListNum: pickListNum,
            status: status || (isPicked ? 'Ready For Delivery 🚚' : 'In Stock ✅'),
            currentItemNum: currentItemNum,
            empName: empName,
            isPicked: isPicked,
            isManualPick: isManual
          };
          recordManualEntry(empName, currentItemNum, entry);

          if (isPicked && this.db && typeof this.db.saveManualPick === 'function') {
            this.db.saveManualPick(swapTableKey, empName, currentItemNum, pickListNum, entry.status, true);
          }
        }
      });
    }

    // 3. Scan rawGrid for any cells marked or edited
    if (table.rawGrid && table.rawGrid.length > 1) {
      let headers = table.headers || [];
      if ((!headers || headers.length === 0) && Array.isArray(table.rawGrid[1])) {
        headers = table.rawGrid[1];
      }

      let pickIdx = headers.findIndex(h => /pick\s*list/i.test(h));
      let statIdx = headers.findIndex(h => /^status$/i.test(h));
      let pickedCheckIdx = headers.findIndex(h => /^picked$/i.test(h));
      let curItIdx = headers.findIndex(h => /current|^serial\s*#/i.test(h));

      if (pickIdx === -1) pickIdx = isMack ? 8 : 6;
      if (statIdx === -1) statIdx = isMack ? 9 : 7;
      if (pickedCheckIdx === -1) pickedCheckIdx = isMack ? 10 : 8;
      if (curItIdx === -1) curItIdx = 1;

      table.rawGrid.forEach((gr, idx) => {
        if (idx === 0 || !Array.isArray(gr)) return;
        const emp = String(gr[0] || '').trim();
        const curIt = String(gr[curItIdx] || gr[1] || '').trim();
        const pNum = String(gr[pickIdx] || '').trim();
        const stat = String(gr[statIdx] || '').trim();
        const pCheck = String(gr[pickedCheckIdx] !== undefined ? gr[pickedCheckIdx] : '').trim().toUpperCase();
        const isPicked = (pCheck === 'TRUE' || gr[pickedCheckIdx] === true || stat.toLowerCase().includes('ready for delivery'));
        const isManual = Boolean(gr._manualPick);

        if (!emp || skipNames.includes(emp.toLowerCase()) || emp.includes('Class') || emp.includes('STAGE') || emp.includes('👷') || emp.includes('🔍')) return;

        const compositeKey = `${emp.toLowerCase()}|${curIt.toLowerCase()}`;
        const simpleKey = emp.toLowerCase();

        const existing = manualPicks[compositeKey] || (manualPicks[simpleKey] && String(manualPicks[simpleKey].currentItemNum || '').trim().toLowerCase() === curIt.toLowerCase() ? manualPicks[simpleKey] : null);
        if (existing && existing.isPicked && !isPicked) return;

        if (pNum && pNum !== '—' && pNum !== '-') {
          if (isManual || isPicked) {
            // Class verification for rubber equipment (gloves/sleeves)
            if ((swapTableKey === 'glove_swaps' || swapTableKey === 'sleeve_swaps') && this.db) {
              const invKey = swapTableKey.replace('_swaps', 's');
              const invTable = this.db.getTable(invKey);
              if (invTable && invTable.rows) {
                const parseClass = (c) => {
                  if (c === undefined || c === null) return 0;
                  const m = String(c).match(/\d+/);
                  return m ? parseInt(m[0], 10) : 0;
                };
                const curItObj = invTable.rows.find(it => String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim().toLowerCase() === curIt.toLowerCase());
                const pickItObj = invTable.rows.find(it => String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim().toLowerCase() === pNum.toLowerCase());
                if (curItObj && pickItObj && parseClass(curItObj['Class']) !== parseClass(pickItObj['Class'])) {
                  // Cross-class mismatch! Refuse to preserve and purge
                  if (typeof this.db.clearManualPick === 'function') {
                    this.db.clearManualPick(swapTableKey, emp, curIt);
                  }
                  return;
                }
              }
            }

            const entry = {
              pickListNum: pNum,
              status: stat || (isPicked ? 'Ready For Delivery 🚚' : 'In Stock ✅'),
              currentItemNum: curIt,
              empName: emp,
              isPicked: isPicked,
              isManualPick: isManual
            };
            recordManualEntry(emp, curIt, entry);

            if (isPicked && this.db && typeof this.db.saveManualPick === 'function') {
              this.db.saveManualPick(swapTableKey, emp, curIt, pNum, entry.status, true);
            }
          }
        }
      });
    }

    return manualPicks;
  }

  /**
   * Helper function to check if a location is approved for a given rubber class
   */
  isLocationApprovedForClass(location, itemClassNum, locationApprovals = {}) {
    if (itemClassNum === 0 || itemClassNum === '0') return true;
    const locClean = String(location || '').replace(/\s*\([^)]*\)/g, '').trim();
    let approval = locationApprovals[locClean];
    if (approval === undefined || approval === null) {
      const lower = locClean.toLowerCase();
      for (const [k, v] of Object.entries(locationApprovals)) {
        if (k.toLowerCase() === lower) {
          approval = v;
          break;
        }
      }
    }
    if (approval === undefined || approval === null) {
      // Default location approvals fallback matching 00-Constants.gs
      const defaults = {
        'Big Sky': 'CL3',
        'Belgrade': 'CL2 & CL3',
        'Belgrade Dock': 'CL2 & CL3',
        'Dillon': 'CL2 & CL3',
        'Great Falls': 'CL2 & CL3',
        'Hamilton': 'CL2 & CL3',
        'Livingston': 'CL2 & CL3',
        'Melville': 'CL2 & CL3',
        'Billings': 'CL2',
        'Bozeman': 'CL2',
        'Butte': 'CL2',
        'Elliston': 'CL2',
        'Ennis': 'CL2',
        'Helena': 'CL2',
        'Kalispell': 'CL2',
        'Missoula': 'CL2',
        'Three Forks': 'CL2',
        'Office/Management': 'None'
      };
      approval = defaults[locClean];
      if (approval === undefined || approval === null) {
        const lower = locClean.toLowerCase();
        for (const [k, v] of Object.entries(defaults)) {
          if (k.toLowerCase() === lower) {
            approval = v;
            break;
          }
        }
      }
    }
    if (approval === undefined || approval === null) return true;
    if (!approval || approval === 'None') return false;
    if (String(itemClassNum) === '2') return approval === 'CL2' || approval === 'CL2 & CL3';
    if (String(itemClassNum) === '3') return approval === 'CL3' || approval === 'CL2 & CL3';
    return true;
  }

  /**
   * Main entry point to generate all equipment swaps
   */
  async generateAllSwaps() {
    const startTime = performance.now();

    // 0. Auto-reconcile active inventory with latest history records first (avoids phantom swaps for returned/reassigned gear)
    if (window.inventoryManager && typeof window.inventoryManager.reconcileInventoryWithHistory === 'function') {
      try {
        await window.inventoryManager.reconcileInventoryWithHistory(null, true);
      } catch (err) {
        console.warn('Auto-reconciliation before swap generation warning:', err);
      }
    }

    const stats = {
      gloves: 0,
      sleeves: 0,
      blankets: 0,
      macks: 0,
      hv_testers: 0,
      phasing_sets: 0,
      aed: 0,
      grounds: 0,
      hot_sticks: 0,
      totalPicked: 0,
      needToOrder: 0
    };

    // 1. Generate Gloves & Sleeves Swaps
    const gloveRes = await this.generateSwaps('Gloves');
    stats.gloves = gloveRes.swapCount;
    stats.totalPicked += gloveRes.pickedCount;
    stats.needToOrder += gloveRes.needToOrderCount;

    const sleeveRes = await this.generateSwaps('Sleeves');
    stats.sleeves = sleeveRes.swapCount;
    stats.totalPicked += sleeveRes.pickedCount;
    stats.needToOrder += sleeveRes.needToOrderCount;

    // 2. Generate Blanket Swaps
    const blanketRes = await this.generateBlanketSwaps();
    stats.blankets = blanketRes.swapCount;
    stats.totalPicked += blanketRes.pickedCount;

    // 3. Generate MACK Swaps
    const mackRes = await this.generateMackSwaps();
    stats.macks = mackRes.swapCount;
    stats.totalPicked += mackRes.pickedCount;

    // 4. Generate HV Testers & Phasing Sets
    const hvRes = await this.generateCalibrationSwaps('hv_testers', 'hv_tester_swaps', 'HV Tester');
    stats.hv_testers = hvRes.swapCount;
    stats.totalPicked += hvRes.pickedCount;

    const phasingRes = await this.generateCalibrationSwaps('phasing_sets', 'phasing_set_swaps', 'Phasing Set');
    stats.phasing_sets = phasingRes.swapCount;
    stats.totalPicked += phasingRes.pickedCount;

    // 5. Generate AED Swaps
    const aedRes = await this.generateAEDSwaps();
    stats.aed = aedRes.swapCount;
    stats.totalPicked += aedRes.pickedCount;

    // 6. Generate Grounds Swaps
    const groundRes = await this.generateGroundSwaps();
    stats.grounds = groundRes.swapCount;
    stats.totalPicked += groundRes.pickedCount;

    // 7. Generate Hot Sticks Swaps
    const hotStickRes = await this.generateHotStickSwaps();
    stats.hot_sticks = hotStickRes.swapCount;
    stats.totalPicked += hotStickRes.pickedCount;

    // 7b. Generate Fire Extinguisher Swaps (annual test cycle & Needs Replacement / Missing)
    const fireExtRes = await this.generateFireExtinguisherSwaps();
    stats.fire_extinguishers = fireExtRes.swapCount;

    // 8. Run Upgrade Pick List pass
    await this.upgradePickListItems();

    const elapsed = Math.round(performance.now() - startTime);

    // Refresh UI
    if (window.sheetNavigator) {
      window.sheetNavigator.renderActiveView();
    }
    if (window.tripPlanner && typeof window.tripPlanner.renderPickedSwapsList === 'function') {
      window.tripPlanner.renderPickedSwapsList();
    }

    this.showSwapSummaryModal(stats, elapsed);
    return stats;
  }

  /**
   * Generates Glove or Sleeve Swaps matching Code.gs line-for-line
   */
  async generateSwaps(itemType) {
    const isGloves = (itemType === 'Gloves' || itemType === 'gloves');
    const swapKey = isGloves ? 'glove_swaps' : 'sleeve_swaps';
    const invKey = isGloves ? 'gloves' : 'sleeves';
    const itemLabel = isGloves ? 'Glove' : 'Sleeve';

    const invTable = this.db.getTable(invKey);
    const empTable = this.db.getTable('employees');
    const locTable = this.db.getTable('locations');

    if (!invTable || !invTable.rows || !empTable || !empTable.rows) {
      return { swapCount: 0, pickedCount: 0, needToOrderCount: 0 };
    }

    // Preserve manual pick edits
    const manualPicks = this.preserveManualPickLists(swapKey);
    const today = new Date();

    const ignoreNames = [
      'on shelf', 'in testing', 'packed for delivery', 'packed for testing',
      'failed rubber', 'lost', 'not repairable', '', 'n/a', 'ready for test', 'ready for delivery', 'assigned', 'destroyed'
    ];

    // Read location approvals
    const locationApprovals = {};
    if (locTable && locTable.rows) {
      locTable.rows.forEach(r => {
        const loc = String(r['Location'] || Object.values(r)[0] || '').trim();
        const app = String(r['Approval'] || r['Rubber Class Approval'] || Object.values(r)[6] || '').trim();
        if (loc && app) locationApprovals[loc] = app;
      });
    }

    // Build employee maps (Skip pending new hires)
    // 0. Build list of previous employees from employee table, employee history, and previous employees tables
    const previousEmployeeNames = new Set();
    const isValName = (n) => {
      if (!n || typeof n !== 'string') return false;
      const s = n.trim();
      if (s.length < 2 || s.length > 60) return false;
      if (/^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(s) || /^\d{1,2}-[A-Za-z]{3,9}-\d{2,4}$/.test(s)) return false;
      return (s.match(/[a-zA-Z]/g) || []).length >= 2;
    };

    const employeeHistoryTable = this.db.getTable('employee_history') || this.db.getTable('Employee History');
    if (employeeHistoryTable && employeeHistoryTable.rows) {
      employeeHistoryTable.rows.forEach(hr => {
        let hName = String(hr['Employee Name'] || hr['Name'] || hr['Worker'] || hr['Employee'] || '').trim();
        if (!hName || !isValName(hName)) return;
        const hEvent = String(hr['Event Type'] || hr['Event'] || hr['Action'] || '').trim().toLowerCase();
        const hLoc = String(hr['Location'] || '').trim().toLowerCase();
        if (hEvent === 'terminated' || hLoc === 'previous employee' || hEvent.includes('inactive') || hEvent.includes('quit') || hEvent.includes('departure')) {
          previousEmployeeNames.add(hName.toLowerCase());
        }
      });
    }

    const prevSheetTable = this.db.getTable('previous_employees') || this.db.getTable('previous_employee') || this.db.getTable('Previous Employees');
    if (prevSheetTable && prevSheetTable.rows) {
      prevSheetTable.rows.forEach(pr => {
        let pName = String(pr['Employee Name'] || pr['Name'] || pr['Worker'] || pr['Employee'] || '').trim();
        if (pName && isValName(pName)) {
          previousEmployeeNames.add(pName.toLowerCase());
        }
      });
    }

    // Build employee maps (Skip pending new hires and previous employees)
    const empMap = {};
    const allDirectoryEmployees = new Set();
    const empLocationMap = {};
    const empJobNumMap = {};
    const empClassificationMap = {};
    const empSizeMap = {};

    // Initialize employee resolver if not already available
    if (typeof window !== 'undefined' && !window.employeeResolver && typeof EmployeeNameResolver !== 'undefined') {
      window.employeeResolver = new EmployeeNameResolver(this.db);
    }

    empTable.rows.forEach(row => {
      const name = String(row['Name'] || row['Employee Name'] || Object.values(row)[0] || '').trim();
      const nameLower = name.toLowerCase();
      if (!name || ignoreNames.includes(nameLower)) return;

      // Extract all Alternate Names / Aliases from row
      let altNamesRaw = '';
      for (const [k, v] of Object.entries(row)) {
        if (/^(alt(ernat(e|ive))?(\s*names?)?|also\s*known\s*as|aka|aliases?)$/i.test(k.trim())) {
          altNamesRaw = String(v || '').trim();
          if (altNamesRaw) break;
        }
      }
      if (!altNamesRaw) {
        altNamesRaw = String(row['Alternate Names'] || row['Alternative names'] || row['Alternative Names'] || row['Alt Names'] || row['Aliases'] || row['Also Known As'] || '').trim();
      }
      const altList = altNamesRaw ? altNamesRaw.split(/[;,/|]+/).map(s => s.trim().toLowerCase()).filter(Boolean) : [];

      const locLower = String(row['Location'] || '').trim().toLowerCase();
      const statusLower = String(row['Status'] || '').trim().toLowerCase();
      if (locLower === 'previous employee' || locLower.includes('previous') ||
          statusLower === 'previous employee' || statusLower.includes('inactive') || statusLower.includes('terminated')) {
        previousEmployeeNames.add(nameLower);
        altList.forEach(alt => previousEmployeeNames.add(alt));
        return; // Skip from active empMap
      }

      // This employee is in the company directory (Active or Pending New Hire)
      // They must NEVER be in previousEmployeeNames or treated as a former employee reclaim
      allDirectoryEmployees.add(nameLower);
      altList.forEach(alt => allDirectoryEmployees.add(alt));
      previousEmployeeNames.delete(nameLower);
      altList.forEach(alt => previousEmployeeNames.delete(alt));

      const hireDateStr = row['Hire Date'];
      const hireDate = this.parseDate(hireDateStr);
      if (hireDate && hireDate > today) return; // Skip pending new hire from active swap needs (they haven't started yet)

      empMap[nameLower] = row;
      empLocationMap[nameLower] = String(row['Location'] || 'Helena').trim();
      empJobNumMap[nameLower] = String(row['Job Number'] || row['Job #'] || '').trim();
      empClassificationMap[nameLower] = String(row['Job Classification'] || row['Classification'] || '').trim();
      empSizeMap[nameLower] = String(isGloves ? (row['Glove Size'] || row['Size'] || '10') : (row['Sleeve Size'] || row['Size'] || '20')).trim();

      // Register all alternate names / aliases pointing to this employee
      altList.forEach(alt => {
        if (!ignoreNames.includes(alt)) {
          empMap[alt] = row;
          empLocationMap[alt] = empLocationMap[nameLower];
          empJobNumMap[alt] = empJobNumMap[nameLower];
          empClassificationMap[alt] = empClassificationMap[nameLower];
          empSizeMap[alt] = empSizeMap[nameLower];
        }
      });
    });

    // Explicitly purge all directory employees (active and pending) from previousEmployeeNames
    allDirectoryEmployees.forEach(activeName => {
      previousEmployeeNames.delete(activeName);
    });

    const jtForemanMap = this.buildJobTrackingForemanMap();
    const allEmpJobNumMap = {};
    empTable.rows.forEach(row => {
      const n = String(row['Name'] || row['Employee Name'] || Object.values(row)[0] || '').trim().toLowerCase();
      const jn = String(row['Job Number'] || row['Job #'] || '').trim();
      if (n && jn) allEmpJobNumMap[n] = jn;
    });

    const getForemanForEmployee = (employeeName) => {
      const empNameLower = employeeName.toString().trim().toLowerCase();
      const empJobNum = empJobNumMap[empNameLower] || allEmpJobNumMap[empNameLower] || '';
      const empCrew = this.extractCrewNum(empJobNum);
      if (!empCrew) return 'Unknown';
      return this.resolveCrewForeman(empCrew, jtForemanMap, empTable.rows);
    };

    // Location fallback crew lead map
    const classHierarchyRank = { SUP: 1, GF: 2, F: 3, 'GTO F': 4, JRY: 5, 'JRY OP': 6, WT: 7, GTO: 8, 'EO 1': 9, 'EO 2': 10 };
    const locationToLeadMap = {};
    Object.keys(empMap).forEach(empName => {
      const loc = (empLocationMap[empName] || '').trim().toLowerCase();
      if (!loc) return;
      const canonicalLead = String(empMap[empName]['Name'] || empMap[empName]['Employee Name'] || Object.values(empMap[empName])[0] || empName).trim().toLowerCase();
      const existingLead = locationToLeadMap[loc];
      if (!existingLead) {
        locationToLeadMap[loc] = canonicalLead;
      } else {
        const newRank = classHierarchyRank[empClassificationMap[empName]] || 99;
        const existingRank = classHierarchyRank[empClassificationMap[existingLead]] || 99;
        if (newRank < existingRank) {
          locationToLeadMap[loc] = canonicalLead;
        }
      }
    });

    const classes = isGloves ? [0, 2, 3] : [2, 3];
    const classNames = { 0: 'Class 0', 2: 'Class 2', 3: 'Class 3' };
    const assignedItemNums = new Set();
    const emittedItemNums = new Set();

    const allHeaders = [
      'Employee', `Current ${itemLabel} #`, 'Size', 'Date Assigned', 'Change Out Date', 'Days Left', 'Pick List Item #', 'Status', 'Picked', 'Date Changed',
      'Stage 1 Pick Status', 'Stage 1 Pick Assigned', 'Stage 1 Pick Date',
      'Stage 1 Old Status', 'Stage 1 Old Assigned', 'Stage 1 Old Date',
      'Stage 2 Status', 'Stage 2 Assigned', 'Stage 2 Date', 'Stage 2 Picked For',
      'Stage 3 Assigned', 'Stage 3 Date', 'Stage 3 Change Out Date'
    ];

    const rawGrid = [];
    const swapRows = [];
    let pickedCount = 0;
    let needToOrderCount = 0;

    const inventoryData = invTable.rows;

    // Scan for Previous Employee items to reclaim (no replacement item assigned)
    const prevEmpItems = [];
    inventoryData.forEach(item => {
      const itemNum = String(item['Item #'] || item['Glove'] || item['Sleeve'] || item['ESL ID'] || '').trim();
      if (!itemNum) return;

      const status = String(item['Status'] || '').trim();
      const location = String(item['Location'] || '').trim();
      const assignedTo = String(item['Assigned To'] || '').trim();
      const pickedFor = String(item['Picked For'] || '').trim();
      const locationLower = location.toLowerCase();
      const assignedToLower = assignedTo.toLowerCase();
      const pickedForLower = pickedFor.toLowerCase();

      let isPrevEmpItem = false;
      let isAlreadyPicked = false;
      let employeeName = '';

      const isAssignedActiveEmp = Boolean(empMap[assignedToLower] || allDirectoryEmployees.has(assignedToLower));

      if (!isAssignedActiveEmp && (locationLower === 'previous employee' || previousEmployeeNames.has(assignedToLower))) {
        if (assignedTo && !ignoreNames.includes(assignedToLower)) {
          isPrevEmpItem = true;
          employeeName = assignedTo;
        }
      } else if (status.toLowerCase() === 'ready for test' && pickedForLower.includes('reclaim')) {
        const suffixIdx = pickedForLower.indexOf(' reclaim');
        if (suffixIdx !== -1) {
          const empNameStr = pickedFor.substring(0, suffixIdx).trim();
          const empNameStrLower = empNameStr.toLowerCase();
          if (!empMap[empNameStrLower] && previousEmployeeNames.has(empNameStrLower)) {
            isPrevEmpItem = true;
            isAlreadyPicked = true;
            employeeName = empNameStr;
          }
        }
      }

      if (isPrevEmpItem) {
        const manualKey = `${employeeName.toLowerCase()}|${String(itemNum).toLowerCase()}`;
        const manual = manualPicks[manualKey] || manualPicks[employeeName.toLowerCase()];
        if (manual && manual.isPicked) {
          isAlreadyPicked = true;
        }

        const rowData = [
          employeeName,
          itemNum,
          String(item['Size'] || '').trim(),
          this.formatDate(item['Date Assigned']),
          this.formatDate(item['Change Out Date']),
          'PREV EMP',
          '—', // Pick List Item # is ALWAYS '—' for previous employees!
          isAlreadyPicked ? 'Ready For Delivery 🚚' : 'Return to Shelf',
          isAlreadyPicked,
          '',
          // Stage 1 Pick
          status, assignedTo, this.formatDate(item['Date Assigned']),
          // Stage 1 Old
          status, assignedTo, this.formatDate(item['Date Assigned']),
          // Stage 2
          isAlreadyPicked ? 'Ready For Test' : '',
          isAlreadyPicked ? 'Packed For Testing' : '',
          isAlreadyPicked ? this.formatDate(item['Date Assigned']) : '',
          isAlreadyPicked ? pickedFor : '',
          // Stage 3
          '', '', ''
        ];
        prevEmpItems.push({
          data: rowData,
          employeeName: employeeName,
          foreman: getForemanForEmployee(employeeName),
          itemClass: String(item['Class'] || item['Rubber Class'] || '').trim()
        });
      }
    });

    const shelfRetestItems = [];
    const now = new Date();
    const oneYearAgo = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());

    inventoryData.forEach(item => {
      const assignedToRaw = String(item['Assigned To'] || '').trim();
      const assignedToLower = assignedToRaw.toLowerCase();
      const statusRaw = String(item['Status'] || '').trim();
      const statusLower = statusRaw.toLowerCase();
      const locationRaw = String(item['Location'] || '').trim();
      const locationLower = locationRaw.toLowerCase();

      const isOnShelfOrNew = (assignedToLower === 'on shelf' || assignedToLower === 'new' || assignedToLower === 'new purchase' ||
                              statusLower === 'on shelf' || statusLower === 'new');
      const notOtherLifecycleState = statusLower !== 'in testing' &&
                                     statusLower !== 'packed for testing' &&
                                     statusLower !== 'ready for test' &&
                                     statusLower !== 'ready for delivery' &&
                                     statusLower !== 'packed for delivery' &&
                                     statusLower !== 'lost' &&
                                     statusLower !== 'destroyed' &&
                                     statusLower !== 'failed rubber' &&
                                     statusLower !== 'not repairable' &&
                                     statusLower !== 'retired' &&
                                     locationLower !== 'previous employee' &&
                                     !previousEmployeeNames.has(assignedToLower);

      if (isOnShelfOrNew && notOtherLifecycleState) {
        const testDateRaw = item['Test Date'] || item['Calibration Date'] || item['Date Tested'];
        const isMissingSticker = this.isMissingDateValue(testDateRaw) || String(item['Change Out Date'] || '').trim().toUpperCase().includes('OVERDUE');
        if (testDateRaw || isMissingSticker) {
          const testDate = this.parseDate(testDateRaw);
          if (isMissingSticker || (testDate && !isNaN(testDate.getTime()) && testDate <= oneYearAgo)) {
            const itemNum = String(item['Item #'] || item['Glove'] || item['Sleeve'] || item['ESL ID'] || '').trim();
            const rawClass = item['Class'];
            const itemClass = (rawClass !== '' && rawClass !== null && rawClass !== undefined && !isNaN(parseInt(rawClass, 10)))
              ? parseInt(rawClass, 10)
              : null;
            const sizeRaw = String(item['Size'] || '').trim();
            const sizeWithClass = sizeRaw + (itemClass !== null ? ` (Class ${itemClass})` : '');
            const dateAssigned = this.formatDate(item['Date Assigned']) || '';
            const expDateFormatted = (testDate && !isNaN(testDate.getTime()))
              ? this.formatDate(new Date(testDate.getFullYear() + 1, testDate.getMonth(), testDate.getDate()))
              : 'OVERDUE (No Test Date)';
            const changeOutVal = isMissingSticker ? 'OVERDUE (No Test Date)' : (this.formatDate(item['Change Out Date']) || expDateFormatted);

            const rowData = [
              assignedToRaw || 'On Shelf',
              itemNum,
              sizeWithClass,
              dateAssigned,
              changeOutVal,
              'OVERDUE',
              '—',
              'Needs Retest',
              '', // No checkbox
              '',
              '', '', '',
              statusRaw || 'On Shelf', assignedToRaw || 'On Shelf', dateAssigned || '',
              '', '', '', '',
              '', '', ''
            ];

            shelfRetestItems.push({
              data: rowData,
              itemNum: itemNum,
              itemClass: itemClass !== null ? itemClass : 'Unassigned'
            });
          }
        }
      }
    });

    shelfRetestItems.sort((a, b) => a.itemNum.localeCompare(b.itemNum, undefined, { numeric: true }));

    // Helper to evaluate if employee qualifies for mandatory gloves or sleeves
    const isQualifyingEmployee = (classification, empName = '', altNames = '') => {
      const c = String(classification || '').trim().toUpperCase();
      if (isGloves) {
        // Gloves: Mandated for lineworkers, electrical apprentices, substation, and ops leaders
        if (['SUP', 'GF', 'F', 'GTO F', 'JRY', 'JRY OP', 'WT', 'GTO', 'EO 1', 'EO 2'].includes(c)) return true;
        if (/^AP\s*[1-7]$/i.test(c)) return true;
        if (/apprentice|journeyman|foreman|lineman|line\s*worker/i.test(c)) return true;
        return false;
      } else {
        // Sleeves: Mandated for AP 4-7, JRY, JRY OP, WT, SUP, GF, F, GTO F, OR employees explicitly Approved for Sleeves
        if (empName && typeof window !== 'undefined' && window.ppeTrackingEngine && typeof window.ppeTrackingEngine.isEmployeeApprovedForSleeves === 'function') {
          if (window.ppeTrackingEngine.isEmployeeApprovedForSleeves(empName, altNames)) return true;
        }
        if (['SUP', 'GF', 'F', 'GTO F', 'JRY', 'JRY OP', 'WT'].includes(c)) return true;
        if (/^AP\s*[4-7]$/i.test(c)) return true;
        if (/journeyman|foreman|lineman/i.test(c) && !/ap\s*[1-3]/i.test(c)) return true;
        return false;
      }
    };

    const isExcludedEmployee = (nameLower) => {
      const loc = (empLocationMap[nameLower] || '').toLowerCase();
      if (loc.includes('vacation') || loc.includes('light duty') || loc.includes('weeds') || loc.includes('leave') || loc.includes('medical') || loc.includes('previous')) {
        return true;
      }
      const jobNum = empJobNumMap[nameLower] || '';
      if (jobNum.startsWith('002-') || jobNum.startsWith('005-')) {
        return true;
      }
      // Check Rubber PPE Swaps Exclusions (crew-locked, auto-removes on crew change)
      if (typeof window !== 'undefined' && window.ppeTrackingEngine && typeof window.ppeTrackingEngine.isEmployeeSwapsExcluded === 'function') {
        if (window.ppeTrackingEngine.isEmployeeSwapsExcluded(nameLower)) return true;
      }
      // Check Crew Discipline Exclusions (Substation, Gas, Mechanic, etc.)
      if (typeof window !== 'undefined' && window.ppeTrackingEngine) {
        if (typeof window.ppeTrackingEngine.isEmployeeCrewDisciplineExcluded === 'function') {
          const disc = window.ppeTrackingEngine.isEmployeeCrewDisciplineExcluded(nameLower, jobNum);
          if (disc && disc.excluded) return true;
        }
        if (typeof window.ppeTrackingEngine.isEmployeeExcluded === 'function') {
          if (window.ppeTrackingEngine.isEmployeeExcluded(nameLower, jobNum)) return true;
        }
      }
      if (typeof window !== 'undefined' && window.procurementEngine) {
        if (typeof window.procurementEngine.isManualPpeExcluded === 'function' && window.procurementEngine.isManualPpeExcluded(nameLower)) return true;
        if (typeof window.procurementEngine.getEmployeeCrewType === 'function') {
          const ct = window.procurementEngine.getEmployeeCrewType(nameLower);
          if (ct === 'Gas' || ct === 'Mechanic' || ct === 'Substation') return true;
        }
      }
      return false;
    };

    const getTargetClassForEmployee = (empNameLower, empLoc) => {
      if (typeof window !== 'undefined' && window.employeeProfileEngine && typeof window.employeeProfileEngine.getPreferredPpeClass === 'function') {
        const pref = window.employeeProfileEngine.getPreferredPpeClass(empNameLower, isGloves ? 'gloves' : 'sleeves');
        if (pref) {
          const m = String(pref).match(/\d+/);
          if (m) {
            const prefNum = parseInt(m[0], 10);
            if (this.isLocationApprovedForClass(empLoc, prefNum, locationApprovals)) {
              return prefNum;
            }
          }
        }
      }
      const locClean = String(empLoc || '').replace(/\s*\([^)]*\)/g, '').trim();
      let approval = locationApprovals[locClean];
      if (!approval) {
        const lower = locClean.toLowerCase();
        for (const [k, v] of Object.entries(locationApprovals)) {
          if (k.toLowerCase() === lower) {
            approval = v;
            break;
          }
        }
      }
      const appUpper = String(approval || '').toUpperCase();
      if (appUpper === 'CL3' || appUpper.includes('CLASS 3 ONLY')) {
        return 3;
      }
      return 2;
    };

    // Collect all employees who currently hold an active assigned glove or sleeve
    const currentlyAssignedEmployees = new Set();
    inventoryData.forEach(item => {
      const status = String(item['Status'] || '').trim().toLowerCase();
      const inactiveStatuses = [
        'on shelf', 'available', 'in stock',
        'in testing', 'packed for testing', 'ready for test',
        'packed for delivery', 'ready for delivery',
        'lost', 'destroyed', 'failed rubber', 'not repairable',
        'retired', 'out of service'
      ];
      if (inactiveStatuses.includes(status)) return;

      const assignedToRaw = String(item['Assigned To'] || '').trim().toLowerCase();
      if (!assignedToRaw || ignoreNames.includes(assignedToRaw)) return;
      currentlyAssignedEmployees.add(assignedToRaw);

      if (typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.resolve === 'function') {
        const res = window.employeeResolver.resolve(assignedToRaw);
        if (res && res.employeeName) currentlyAssignedEmployees.add(res.employeeName.toLowerCase());
      }
    });

    // Find active directory employees who qualify but have no active assigned item ("Needs Equipment")
    const unassignedNeedsEquipment = [];
    const processedUnassigned = new Set();

    Object.keys(empMap).forEach(nameLower => {
      const empRow = empMap[nameLower];
      const canonicalName = String(empRow['Name'] || empRow['Employee Name'] || Object.values(empRow)[0] || nameLower).trim();
      const canonicalLower = canonicalName.toLowerCase();
      if (processedUnassigned.has(canonicalLower)) return;
      processedUnassigned.add(canonicalLower);

      if (previousEmployeeNames.has(canonicalLower) || isExcludedEmployee(canonicalLower)) {
        return;
      }

      let hasAssignment = currentlyAssignedEmployees.has(canonicalLower) || currentlyAssignedEmployees.has(nameLower);
      if (!hasAssignment && typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function') {
        for (const assigned of currentlyAssignedEmployees) {
          if (window.employeeResolver.areSameEmployee(assigned, canonicalName)) {
            hasAssignment = true;
            break;
          }
        }
      }
      if (hasAssignment) return;

      const classification = empClassificationMap[nameLower] || '';
      const altNames = String(empRow['Alternate Names'] || '').trim();
      if (!isQualifyingEmployee(classification, canonicalName, altNames)) {
        return;
      }

      const empLoc = empLocationMap[nameLower] || 'Helena';
      const targetClass = getTargetClassForEmployee(canonicalLower, empLoc);
      const rawSize = String(isGloves ? (empRow['Glove Size'] || empRow['Size'] || '') : (empRow['Sleeve Size'] || empRow['Size'] || '')).trim();

      unassignedNeedsEquipment.push({
        empName: canonicalName,
        nameLower: canonicalLower,
        location: empLoc,
        foreman: getForemanForEmployee(nameLower),
        targetClass: targetClass,
        rawSize: rawSize,
        classification: classification
      });
    });

    classes.forEach(itemClass => {
      // Collect qualifying swap candidates for this class
      const swapMeta = [];

      inventoryData.forEach(item => {
        const iClass = parseInt(item['Class'] || '0', 10);
        if (iClass !== itemClass) return;

        const status = String(item['Status'] || '').trim();
        const statusLower = status.toLowerCase();
        const location = String(item['Location'] || '').trim();
        const locationLower = location.toLowerCase();

        // ONLY active in-service/assigned items can generate a swap!
        const inactiveStatuses = [
          'on shelf', 'available', 'in stock',
          'in testing', 'packed for testing', 'ready for test',
          'packed for delivery', 'ready for delivery',
          'lost', 'destroyed', 'failed rubber', 'not repairable',
          'retired', 'out of service'
        ];
        if (inactiveStatuses.includes(statusLower)) {
          return; // Skip inactive inventory items
        }

        let assignedToRaw = item['Assigned To'];
        if (!assignedToRaw) return;
        let assignedTo = String(assignedToRaw).trim().toLowerCase();
        if (!assignedTo || ignoreNames.includes(assignedTo)) return;

        // Try employee resolver or name part matching if not directly found in empMap
        if (!empMap[assignedTo]) {
          let resolvedKey = null;
          if (typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.resolve === 'function') {
            const res = window.employeeResolver.resolve(assignedToRaw);
            if (res && res.match && !res.isStatus && res.employeeName) {
              const resLower = res.employeeName.trim().toLowerCase();
              if (empMap[resLower]) {
                resolvedKey = resLower;
              }
            }
          }
          if (!resolvedKey) {
            // First + last fallback (e.g. "John-Michael Baker" -> "John Baker")
            const parts = assignedTo.replace(/[-_]+/g, ' ').split(/\s+/).filter(Boolean);
            if (parts.length >= 2) {
              const fl = `${parts[0]} ${parts[parts.length - 1]}`.toLowerCase();
              if (empMap[fl]) resolvedKey = fl;
            }
          }
          if (resolvedKey) {
            assignedTo = resolvedKey;
          }
        }

        // Skip Previous Employee items from active swap generation (handled in prevEmpItems)
        const isAssignedActiveEmp = Boolean(empMap[assignedTo]);
        if (!isAssignedActiveEmp && (assignedTo === 'previous employee' || previousEmployeeNames.has(assignedTo) || locationLower === 'previous employee')) {
          return;
        }

        // Fallback for location-based AssignedTo
        if (!empMap[assignedTo]) {
          const fallbackLead = locationToLeadMap[assignedTo];
          if (!fallbackLead) return;
          assignedTo = fallbackLead;
        }

        const emp = empMap[assignedTo];
        const employeeLocation = empLocationMap[assignedTo] || 'Unknown';

        // Check location rubber approval
        if (!this.isLocationApprovedForClass(employeeLocation, itemClass, locationApprovals)) {
          return; // Skipped -> goes to Reclaims
        }

        const itemNum = String(item['Item #'] || item['Glove'] || item['Sleeve'] || item['ESL ID'] || '').trim();
        const size = String(item['Size'] || '').trim();
        const dateAssigned = item['Date Assigned'];
        const changeOutDate = item['Change Out Date'];
        const isNoDateOverdue = this.isNoDateOverdueRow(item);

        let daysLeft = '';
        let daysLeftColor = '#388e3c';
        let daysDiff = 9999;

        if (isNoDateOverdue) {
          daysLeft = 'OVERDUE';
          daysDiff = -9999;
          daysLeftColor = '#ff5252';
        } else if (changeOutDate) {
          const chgDt = this.parseDate(changeOutDate);
          if (chgDt) {
            const days = this.getDaysDifference(chgDt, today);
            daysDiff = days;
            if (days < 0) {
              daysLeft = 'OVERDUE';
              daysLeftColor = '#ff5252';
            } else if (days <= 14) {
              daysLeft = days;
              daysLeftColor = '#ff9800';
            } else {
              daysLeft = days;
              daysLeftColor = '#388e3c';
            }
          }
        }

        const isDue = (daysLeft === 'OVERDUE' || (typeof daysLeft === 'number' && daysLeft < 32));
        if ((isNoDateOverdue || (dateAssigned && changeOutDate)) && isDue) {
          swapMeta.push({
            empName: String(emp['Name'] || emp['Employee Name'] || Object.values(emp)[0] || '').trim(),
            employeeLocation: employeeLocation,
            foreman: getForemanForEmployee(assignedTo),
            itemNum: itemNum,
            size: size,
            dateAssigned: this.formatDate(dateAssigned),
            changeOutDate: isNoDateOverdue ? (this.formatDate(changeOutDate) || 'OVERDUE (No Test Date)') : this.formatDate(changeOutDate),
            daysLeft: daysLeft,
            daysDiff: daysDiff,
            daysLeftColor: daysLeftColor,
            status: status,
            itemClass: itemClass,
            empPreferredSize: empSizeMap[assignedTo] || size,
            itemSize: isGloves ? parseFloat(size) : size,
            oldStatus: status,
            oldAssignedTo: String(item['Assigned To']).trim(),
            oldDateAssigned: this.formatDate(dateAssigned),
            originalRow: item
          });
        }
      });

      // Prioritize candidates for Pick List allocation: smallest number in Days Left gets highest priority!
      // (OVERDUE is negative daysDiff, so it naturally comes first; then 0, 1, 2, ... up to 31)
      swapMeta.sort((a, b) => {
        if (a.daysDiff !== b.daysDiff) return a.daysDiff - b.daysDiff;
        const dtA = new Date(a.changeOutDate).getTime() || 0;
        const dtB = new Date(b.changeOutDate).getTime() || 0;
        if (dtA !== dtB) return dtA - dtB;
        const locComp = (a.employeeLocation || 'ZZZ').localeCompare(b.employeeLocation || 'ZZZ');
        if (locComp !== 0) return locComp;
        const formComp = (a.foreman || 'ZZZ').localeCompare(b.foreman || 'ZZZ');
        if (formComp !== 0) return formComp;
        return (a.empName || '').localeCompare(b.empName || '');
      });

      const isLostLocate = (it) => String(it['Notes'] || '').toUpperCase().includes('LOST-LOCATE');

      // Clean up any stale Picked For on items that are On Shelf before matching
      inventoryData.forEach(it => {
        const stat = String(it['Status'] || '').trim().toLowerCase();
        if (stat === 'on shelf' || stat === 'in stock') {
          it['Picked For'] = '';
        }
      });

      // Helper function to robustly parse class number (e.g. 2, "2", "Class 2", "CL 2")
      const parseClassNum = (c) => {
        if (c === undefined || c === null) return 0;
        const m = String(c).match(/\d+/);
        return m ? parseInt(m[0], 10) : 0;
      };

      // Pre-reserve all picked or manual items in assignedItemNums so auto-matching never steals them
      Object.values(manualPicks).forEach(entry => {
        if (entry && entry.pickListNum && entry.pickListNum !== '—' && entry.pickListNum !== '-') {
          assignedItemNums.add(entry.pickListNum);
        }
      });

      // Process Pick List matching for each candidate
      const classRows = [];

      swapMeta.forEach(meta => {
        const employeeName = meta.empName;
        const useSize = isGloves ?
          (!isNaN(parseFloat(meta.empPreferredSize)) ? parseFloat(meta.empPreferredSize) : meta.itemSize) :
          (meta.empPreferredSize || meta.itemSize);

        let pickListValue = '—';
        let pickListStatus = '';
        let pickListSizeUp = false;
        let pickListStatusRaw = '';
        let pickListItemData = null;
        let isAlreadyPicked = false;

        // Check if there is a manual pick override preserved
        const oldAssignedLower = (meta.oldAssignedTo || '').toLowerCase();
        const manualKey = `${employeeName.toLowerCase()}|${String(meta.itemNum).toLowerCase()}`;
        const manualKeyOld = oldAssignedLower ? `${oldAssignedLower}|${String(meta.itemNum).toLowerCase()}` : '';
        const fallback = manualPicks[employeeName.toLowerCase()];
        const fallbackOld = oldAssignedLower ? manualPicks[oldAssignedLower] : null;
        const manual = manualPicks[manualKey] ||
                       (manualKeyOld ? manualPicks[manualKeyOld] : null) ||
                       (this._isManualPickCompatible(fallback, meta.itemNum, itemClass, inventoryData) ? fallback : null) ||
                       (this._isManualPickCompatible(fallbackOld, meta.itemNum, itemClass, inventoryData) ? fallbackOld : null);
        let isManualSelected = false;

        if (manual && manual.pickListNum && manual.pickListNum !== '—' && manual.pickListNum !== '-') {
          const matchManual = inventoryData.find(it => {
            const itm = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
            const classMatch = parseClassNum(it['Class']) === meta.itemClass;
            return itm.toLowerCase() === manual.pickListNum.toLowerCase() && classMatch && !emittedItemNums.has(itm);
          });
          if (matchManual) {
            pickListValue = manual.pickListNum;
            pickListItemData = matchManual;
            pickListStatusRaw = String(matchManual['Status'] || '').trim().toLowerCase();
            isManualSelected = true;

            const pickedSize = isGloves ? parseFloat(matchManual['Size']) : matchManual['Size'];
            if (isGloves && !isNaN(pickedSize) && !isNaN(useSize) && pickedSize > useSize) {
              pickListSizeUp = true;
            }

            const manualStat = String(manual.status || '').toLowerCase();
            const itPickedFor = String(matchManual['Picked For'] || '').toLowerCase();
            const itAssignedTo = String(matchManual['Assigned To'] || '').toLowerCase();
            const invIsOnShelfUnstaged = ['on shelf', 'in stock', 'available'].includes(pickListStatusRaw) &&
              !itPickedFor.trim() && !itAssignedTo.includes('packed for delivery');
            const isPickedState = !invIsOnShelfUnstaged && Boolean(
              manual.isPicked ||
              manualStat.includes('ready for delivery') ||
              pickListStatusRaw === 'ready for delivery' ||
              itAssignedTo.includes('packed for delivery') ||
              (itPickedFor && (itPickedFor.includes(employeeName.toLowerCase()) || (oldAssignedLower && itPickedFor.includes(oldAssignedLower))))
            );

            if (isPickedState) {
              isAlreadyPicked = true;
              pickListStatus = pickListSizeUp ? 'Ready For Delivery (Size Up) ⚠️' : 'Ready For Delivery 🚚';
            } else if (pickListStatusRaw === 'in testing') {
              pickListStatus = pickListSizeUp ? 'In Testing (Size Up) ⚠️' : 'In Testing 🔬';
            } else {
              pickListStatus = pickListSizeUp ? 'In Stock (Size Up) ⚠️' : (manual.status || 'In Stock ✅');
            }
            assignedItemNums.add(pickListValue);
            emittedItemNums.add(pickListValue);
          } else {
            // Invalid manual pick or Rubber Class mismatch!
            // Reject and purge to protect life-safety
            if (this.db && typeof this.db.clearManualPick === 'function') {
              this.db.clearManualPick(swapKey, employeeName, meta.itemNum);
            }
            delete manualPicks[manualKey];
            if (manualKeyOld) delete manualPicks[manualKeyOld];
            if (manualPicks[employeeName.toLowerCase()] && manualPicks[employeeName.toLowerCase()].currentItemNum === meta.itemNum) {
              delete manualPicks[employeeName.toLowerCase()];
            }
            if (oldAssignedLower && manualPicks[oldAssignedLower] && manualPicks[oldAssignedLower].currentItemNum === meta.itemNum) {
              delete manualPicks[oldAssignedLower];
            }
          }
        }

        // Tier 1: Existing Picked For match (for items already packed/ready for delivery)
        if (!pickListItemData) {
          const pickedForMatch = inventoryData.find(it => {
            const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
            if (!itNum || emittedItemNums.has(itNum)) return false;
            const pickedFor = String(it['Picked For'] || '').trim().toLowerCase();
            const classMatch = parseClassNum(it['Class']) === meta.itemClass;
            const forEmp = pickedFor.includes(employeeName.toLowerCase()) || (oldAssignedLower && pickedFor.includes(oldAssignedLower));
            const notLost = !isLostLocate(it);
            return classMatch && forEmp && notLost;
          });

          if (pickedForMatch) {
            pickListValue = String(pickedForMatch['Item #'] || pickedForMatch['Glove'] || pickedForMatch['Sleeve'] || pickedForMatch['ESL ID'] || '').trim();
            pickListStatusRaw = String(pickedForMatch['Status'] || '').trim().toLowerCase();
            pickListItemData = pickedForMatch;
            isAlreadyPicked = true;
            assignedItemNums.add(pickListValue);
            emittedItemNums.add(pickListValue);

            const pickedSize = isGloves ? parseFloat(pickedForMatch['Size']) : pickedForMatch['Size'];
            if (isGloves && !isNaN(pickedSize) && !isNaN(useSize) && pickedSize > useSize) {
              pickListSizeUp = true;
            }
          }
        }

        // Tier 2: Exact Size On Shelf
        if (!pickListItemData) {
          const match = inventoryData.find(it => {
            const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
            const stat = String(it['Status'] || '').trim().toLowerCase();
            const classMatch = parseClassNum(it['Class']) === meta.itemClass;
            const sizeMatch = isGloves ?
              parseFloat(it['Size']) === useSize :
              (String(it['Size'] || '').trim().toLowerCase() === String(useSize).trim().toLowerCase());
            const notAssigned = !assignedItemNums.has(itNum);
            const pickedFor = String(it['Picked For'] || '').trim();
            const isReservedForOther = (stat === 'ready for delivery') && pickedFor !== '' && !pickedFor.toLowerCase().includes(employeeName.toLowerCase());
            const notLost = !isLostLocate(it);
            const hasValidTestDate = !this.isNoDateOverdueRow(it);
            return stat === 'on shelf' && classMatch && sizeMatch && notAssigned && !isReservedForOther && notLost && hasValidTestDate;
          });

          if (match) {
            pickListValue = String(match['Item #'] || match['Glove'] || match['Sleeve'] || match['ESL ID'] || '').trim();
            pickListStatusRaw = 'on shelf';
            pickListItemData = match;
            assignedItemNums.add(pickListValue);
            emittedItemNums.add(pickListValue);
          }
        }

        // Tier 3: Size Up On Shelf (+0.5 for Gloves)
        if (!pickListItemData && isGloves && !isNaN(useSize)) {
          const match = inventoryData.find(it => {
            const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
            const stat = String(it['Status'] || '').trim().toLowerCase();
            const pickedFor = String(it['Picked For'] || '').trim();
            const isReservedForOther = (stat === 'ready for delivery') && pickedFor !== '' && !pickedFor.toLowerCase().includes(employeeName.toLowerCase());
            const notLost = !isLostLocate(it);
            const hasValidTestDate = !this.isNoDateOverdueRow(it);
            return stat === 'on shelf' &&
                   parseClassNum(it['Class']) === meta.itemClass &&
                   parseFloat(it['Size']) === useSize + 0.5 &&
                   !assignedItemNums.has(itNum) &&
                   !isReservedForOther &&
                   notLost &&
                   hasValidTestDate;
          });

          if (match) {
            pickListValue = String(match['Item #'] || match['Glove'] || match['Sleeve'] || match['ESL ID'] || '').trim();
            pickListStatusRaw = 'on shelf';
            pickListSizeUp = true;
            pickListItemData = match;
            assignedItemNums.add(pickListValue);
            emittedItemNums.add(pickListValue);
          }
        }

        // Tier 4: Ready For Delivery or In Testing
        if (!pickListItemData) {
          const match = inventoryData.find(it => {
            const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
            const stat = String(it['Status'] || '').trim().toLowerCase();
            const statusMatch = (stat === 'ready for delivery' || stat === 'in testing');
            const classMatch = parseClassNum(it['Class']) === meta.itemClass;
            const sizeMatch = isGloves ?
              parseFloat(it['Size']) === useSize :
              (String(it['Size'] || '').trim().toLowerCase() === String(useSize).trim().toLowerCase());
            const notAssigned = !assignedItemNums.has(itNum);
            const pickedFor = String(it['Picked For'] || '').trim();
            const isReservedForOther = (stat === 'ready for delivery') && pickedFor !== '' && !pickedFor.toLowerCase().includes(employeeName.toLowerCase());
            const notLost = !isLostLocate(it);
            return statusMatch && classMatch && sizeMatch && notAssigned && !isReservedForOther && notLost;
          });

          if (match) {
            pickListValue = String(match['Item #'] || match['Glove'] || match['Sleeve'] || match['ESL ID'] || '').trim();
            pickListStatusRaw = String(match['Status'] || '').trim().toLowerCase();
            pickListItemData = match;
            assignedItemNums.add(pickListValue);
            emittedItemNums.add(pickListValue);
          }
        }

        // Tier 5: Size Up Ready For Delivery or In Testing (+0.5 for Gloves)
        if (!pickListItemData && isGloves && !isNaN(useSize)) {
          const match = inventoryData.find(it => {
            const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
            const stat = String(it['Status'] || '').trim().toLowerCase();
            const pickedFor = String(it['Picked For'] || '').trim();
            const isReservedForOther = (stat === 'ready for delivery') && pickedFor !== '' && !pickedFor.toLowerCase().includes(employeeName.toLowerCase());
            const notLost = !isLostLocate(it);
            return (stat === 'ready for delivery' || stat === 'in testing') &&
                   parseClassNum(it['Class']) === meta.itemClass &&
                   parseFloat(it['Size']) === useSize + 0.5 &&
                   !assignedItemNums.has(itNum) &&
                   !isReservedForOther &&
                   notLost;
          });

          if (match) {
            pickListValue = String(match['Item #'] || match['Glove'] || match['Sleeve'] || match['ESL ID'] || '').trim();
            pickListStatusRaw = String(match['Status'] || '').trim().toLowerCase();
            pickListSizeUp = true;
            pickListItemData = match;
            assignedItemNums.add(pickListValue);
            emittedItemNums.add(pickListValue);
          }
        }

        // Determine display status string
        if (isManualSelected) {
          pickedCount++;
        } else if (pickListValue === '—') {
          pickListStatus = 'Need to Purchase ❌';
          needToOrderCount++;
        } else if (pickListStatusRaw === 'on shelf') {
          pickListStatus = pickListSizeUp ? 'In Stock (Size Up) ⚠️' : 'In Stock ✅';
          pickedCount++;
        } else if (pickListStatusRaw === 'ready for delivery') {
          pickListStatus = isAlreadyPicked
            ? (pickListSizeUp ? 'Ready For Delivery (Size Up) ⚠️' : 'Ready For Delivery 🚚')
            : (pickListSizeUp ? 'In Stock (Size Up) ⚠️' : 'In Stock ✅');
          pickedCount++;
        } else if (pickListStatusRaw === 'in testing') {
          pickListStatus = pickListSizeUp ? 'In Testing (Size Up) ⚠️' : 'In Testing 🔬';
          pickedCount++;
        } else {
          pickListStatus = meta.status;
        }

        if (isAlreadyPicked && pickListStatusRaw !== 'in testing') {
          pickListStatus = pickListSizeUp ? 'Ready For Delivery (Size Up) ⚠️' : 'Ready For Delivery 🚚';
        }

        let stage2Status = '';
        let stage2AssignedTo = '';
        let stage2DateAssigned = '';
        let stage2PickedFor = '';

        if (isAlreadyPicked && pickListItemData) {
          stage2Status = pickListItemData['Status'] || 'Ready For Delivery';
          stage2AssignedTo = pickListItemData['Assigned To'] || 'Packed For Delivery';
          stage2DateAssigned = this.formatDate(pickListItemData['Date Assigned']) || '';
          stage2PickedFor = pickListItemData['Picked For'] || '';
        }

        // 23 columns (A-W) matching Google Sheets schema
        const rowData = [
          meta.empName, meta.itemNum, meta.size, meta.dateAssigned, meta.changeOutDate, meta.daysLeft,
          pickListValue,
          pickListStatus,
          isAlreadyPicked,
          '',
          // K-M: Stage 1 Pick List before check
          pickListItemData ? (isAlreadyPicked ? 'On Shelf' : (pickListItemData['Status'] || '')) : '',
          pickListItemData ? (isAlreadyPicked ? 'On Shelf' : (pickListItemData['Assigned To'] || '')) : '',
          pickListItemData ? (isAlreadyPicked ? '' : (this.formatDate(pickListItemData['Test Date'] || pickListItemData['Date Assigned']) || '')) : '',
          // N-P: Stage 1 Old Item
          meta.oldStatus || '', meta.oldAssignedTo || '', meta.oldDateAssigned || '',
          // Q-T: Stage 2
          stage2Status, stage2AssignedTo, stage2DateAssigned, stage2PickedFor,
          // U-W: Stage 3
          '', '', ''
        ];

        classRows.push({
          data: rowData,
          location: meta.employeeLocation,
          foreman: meta.foreman,
          daysLeftColor: meta.daysLeftColor,
          daysDiff: meta.daysDiff,
          itemClass: itemClass,
          isManualPick: isManualSelected || isAlreadyPicked
        });
      });

      // Process "Needs Equipment" and new staged "Ready For Delivery" assignments for this class
      if (itemClass === classes[0]) {
        // Realign unassignedNeedsEquipment targetClass when an unassigned employee already has
        // staged Ready For Delivery item(s) in a different approved class (e.g., Class 3 or Class 0)
        unassignedNeedsEquipment.forEach(u => {
          const packedClasses = new Set();
          inventoryData.forEach(it => {
            if (isLostLocate(it)) return;
            const stLower = String(it['Status'] || '').trim().toLowerCase();
            const asgLower = String(it['Assigned To'] || '').trim().toLowerCase();
            const isStaged = stLower === 'ready for delivery' || stLower === 'packed for delivery' ||
              (asgLower === 'packed for delivery' && !['on shelf', 'available', 'in stock', 'in testing', 'packed for testing', 'ready for test'].includes(stLower));
            if (!isStaged) return;
            const res = this._resolveEmployeeFromPickedFor(it['Picked For'], empMap, previousEmployeeNames);
            if (!res || res.canonicalLower !== u.nameLower) return;
            const itCls = parseClassNum(it['Class']);
            if (classes.includes(itCls)) packedClasses.add(itCls);
          });
          if (packedClasses.size > 0 && !packedClasses.has(u.targetClass)) {
            u.targetClass = Array.from(packedClasses)[0];
          }
        });
      }

      const classUnassigned = unassignedNeedsEquipment.filter(u => u.targetClass === itemClass);

      // Include any unclaimed Ready For Delivery / Packed For Delivery items for active employees
      // (including employees who already keep active Class 2 rubber at CL2 & CL3 locations,
      // or additional New Assignment items across approved classes).
      inventoryData.forEach(it => {
        if (parseClassNum(it['Class']) !== itemClass || isLostLocate(it)) return;
        const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
        if (!itNum || emittedItemNums.has(itNum)) return;

        const stLower = String(it['Status'] || '').trim().toLowerCase();
        const asgLower = String(it['Assigned To'] || '').trim().toLowerCase();
        const isStaged = stLower === 'ready for delivery' || stLower === 'packed for delivery' ||
          (asgLower === 'packed for delivery' && !['on shelf', 'available', 'in stock', 'in testing', 'packed for testing', 'ready for test'].includes(stLower));
        if (!isStaged) return;

        const res = this._resolveEmployeeFromPickedFor(it['Picked For'], empMap, previousEmployeeNames);
        if (!res) return;

        const existingWithoutForced = classUnassigned.find(cu => cu.nameLower === res.canonicalLower && !cu._forcedPickItemNum);
        if (existingWithoutForced) {
          existingWithoutForced._forcedPickItemNum = itNum;
          return;
        }
        const alreadyListedForItem = classUnassigned.some(cu => cu.nameLower === res.canonicalLower && cu._forcedPickItemNum === itNum);
        if (alreadyListedForItem) return;

        const meta = this._getEmployeeSwapMetadata(res.empRow, isGloves, it['Size'] || '');
        classUnassigned.push({
          empName: res.canonicalName,
          nameLower: res.canonicalLower,
          targetClass: itemClass,
          rawSize: meta.rawSize,
          location: meta.location,
          foreman: meta.foreman,
          _forcedPickItemNum: itNum
        });
      });

      // Also honor any preserved empty-Current-Item manual/unpicked New Assignment overrides for this class
      Object.values(manualPicks || {}).forEach(mp => {
        if (!mp || String(mp.currentItemNum || '').trim() !== '') return;
        const pNum = String(mp.pickListNum || '').trim();
        if (!pNum || pNum === '—' || pNum === '-' || emittedItemNums.has(pNum)) return;

        const invMatch = inventoryData.find(it => {
          const n = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
          return n === pNum;
        });
        if (!invMatch || parseClassNum(invMatch['Class']) !== itemClass || isLostLocate(invMatch)) return;

        const invSt = String(invMatch['Status'] || '').trim().toLowerCase();
        if (['assigned', 'in service', 'lost', 'destroyed', 'failed rubber', 'not repairable', 'retired', 'out of service'].includes(invSt)) {
          return;
        }

        const res = this._resolveEmployeeFromPickedFor(mp.empName, empMap, previousEmployeeNames);
        if (!res) return;

        const invAsgL = String(invMatch['Assigned To'] || '').trim().toLowerCase();
        const invPf = String(invMatch['Picked For'] || '').trim();
        const invIsOnShelfUnstaged = ['on shelf', 'in stock', 'available'].includes(invSt) &&
          !invPf && !invAsgL.includes('packed for delivery');
        const mpClaimsStaged = Boolean(mp.isPicked || String(mp.status || '').toLowerCase().includes('ready for delivery'));

        // Never resurrect a phantom New Assignment if the item is unstaged On Shelf while
        // manualPick falsely claims Ready For Delivery / Picked.
        if (invIsOnShelfUnstaged && mpClaimsStaged) {
          if (this.db && typeof this.db.clearManualPick === 'function') {
            this.db.clearManualPick(swapKey, res.canonicalName, '');
          }
          return;
        }

        const alreadyListed = classUnassigned.some(cu => cu.nameLower === res.canonicalLower && (!cu._forcedPickItemNum || cu._forcedPickItemNum === pNum));
        if (alreadyListed) return;

        const meta = this._getEmployeeSwapMetadata(res.empRow, isGloves, invMatch['Size'] || '');
        classUnassigned.push({
          empName: res.canonicalName,
          nameLower: res.canonicalLower,
          targetClass: itemClass,
          rawSize: meta.rawSize,
          location: meta.location,
          foreman: meta.foreman,
          _forcedPickItemNum: pNum
        });
      });

      classUnassigned.forEach(u => {
        const employeeName = u.empName;
        const empLower = u.nameLower;
        const rawSizeClean = (u.rawSize || '').replace(/^(none|n\/a|tbd|—|-)$/i, '').trim();
        const hasNoSize = !rawSizeClean;

        let pickListValue = '—';
        let pickListStatus = '';
        let pickListSizeUp = false;
        let pickListStatusRaw = '';
        let pickListItemData = null;
        let isAlreadyPicked = false;
        let isManualSelected = false;

        // Check if manual pick override exists for New Assignment (empty Current Item)
        const manualComposite = manualPicks[`${empLower}|`];
        const manualSimple = manualPicks[empLower];
        const isAllowedManual = (cand) => {
          if (!this._isManualPickCompatible(cand, '', itemClass, inventoryData)) return false;
          if (u._forcedPickItemNum && String(cand.pickListNum || '').trim() !== u._forcedPickItemNum) return false;
          return true;
        };
        const manual = isAllowedManual(manualComposite) ? manualComposite : (isAllowedManual(manualSimple) ? manualSimple : null);
        if (manual && manual.pickListNum && manual.pickListNum !== '—' && manual.pickListNum !== '-') {
          const matchManual = inventoryData.find(it => {
            const itm = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
            const classMatch = parseClassNum(it['Class']) === itemClass;
            return itm.toLowerCase() === manual.pickListNum.toLowerCase() && classMatch && !emittedItemNums.has(itm);
          });
          if (matchManual) {
            pickListValue = manual.pickListNum;
            pickListItemData = matchManual;
            pickListStatusRaw = String(matchManual['Status'] || '').trim().toLowerCase();
            isManualSelected = true;

            const matchAsgL = String(matchManual['Assigned To'] || '').trim().toLowerCase();
            const matchPf = String(matchManual['Picked For'] || '').trim();
            const invIsOnShelfUnstaged = ['on shelf', 'in stock', 'available'].includes(pickListStatusRaw) &&
              !matchPf && !matchAsgL.includes('packed for delivery');

            const isPickedState = !invIsOnShelfUnstaged && Boolean(
              manual.isPicked ||
              String(manual.status || '').toLowerCase().includes('ready for delivery') ||
              pickListStatusRaw === 'ready for delivery' ||
              matchPf.toLowerCase().includes(empLower)
            );

            if (isPickedState) {
              isAlreadyPicked = true;
              pickListStatus = 'Ready For Delivery 🚚';
            } else {
              pickListStatus = (manual.status && !String(manual.status).toLowerCase().includes('ready for delivery'))
                ? manual.status
                : 'Needs Equipment';
            }
            assignedItemNums.add(pickListValue);
            emittedItemNums.add(pickListValue);
          }
        }

        if (hasNoSize) {
          // Missing size on profile -> flag with ⚠️ Needs Size
          pickListValue = '⚠️ Needs Size';
          pickListStatus = 'Needs Size';
        } else if (!pickListItemData) {
          const useSize = isGloves ? parseFloat(rawSizeClean) : rawSizeClean;

          // Tier 1: Forced item match (multi-item / staged delivery) or Existing Picked For match
          let pickedForMatch = null;
          if (u._forcedPickItemNum) {
            pickedForMatch = inventoryData.find(it => {
              const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
              return itNum === u._forcedPickItemNum && parseClassNum(it['Class']) === itemClass && !emittedItemNums.has(itNum) && !isLostLocate(it);
            });
          }
          if (!pickedForMatch) {
            pickedForMatch = inventoryData.find(it => {
              const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
              if (!itNum || emittedItemNums.has(itNum) || isLostLocate(it)) return false;
              const pf = String(it['Picked For'] || '').trim().toLowerCase();
              const classMatch = parseClassNum(it['Class']) === itemClass;
              return classMatch && pf.includes(empLower);
            });
          }

          if (pickedForMatch) {
            pickListValue = String(pickedForMatch['Item #'] || pickedForMatch['Glove'] || pickedForMatch['Sleeve'] || pickedForMatch['ESL ID'] || '').trim();
            pickListStatusRaw = String(pickedForMatch['Status'] || '').trim().toLowerCase();
            pickListItemData = pickedForMatch;
            isAlreadyPicked = true;
            assignedItemNums.add(pickListValue);
            emittedItemNums.add(pickListValue);
          }

          // Tier 2: Exact Size On Shelf
          if (!pickListItemData) {
            const match = inventoryData.find(it => {
              const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
              const stat = String(it['Status'] || '').trim().toLowerCase();
              const classMatch = parseClassNum(it['Class']) === itemClass;
              const sizeMatch = isGloves ?
                parseFloat(it['Size']) === useSize :
                (String(it['Size'] || '').trim().toLowerCase() === String(useSize).trim().toLowerCase());
              const notAssigned = !assignedItemNums.has(itNum);
              const pf = String(it['Picked For'] || '').trim();
              const isReservedForOther = (stat === 'ready for delivery') && pf !== '' && !pf.toLowerCase().includes(empLower);
              return stat === 'on shelf' && classMatch && sizeMatch && notAssigned && !isReservedForOther && !isLostLocate(it);
            });

            if (match) {
              pickListValue = String(match['Item #'] || match['Glove'] || match['Sleeve'] || match['ESL ID'] || '').trim();
              pickListStatusRaw = 'on shelf';
              pickListItemData = match;
              assignedItemNums.add(pickListValue);
              emittedItemNums.add(pickListValue);
            }
          }

          // Tier 3: Size Up On Shelf (+0.5 for Gloves)
          if (!pickListItemData && isGloves && !isNaN(useSize)) {
            const match = inventoryData.find(it => {
              const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
              const stat = String(it['Status'] || '').trim().toLowerCase();
              const pf = String(it['Picked For'] || '').trim();
              const isReservedForOther = (stat === 'ready for delivery') && pf !== '' && !pf.toLowerCase().includes(empLower);
              return stat === 'on shelf' &&
                     parseClassNum(it['Class']) === itemClass &&
                     parseFloat(it['Size']) === useSize + 0.5 &&
                     !assignedItemNums.has(itNum) &&
                     !isReservedForOther &&
                     !isLostLocate(it);
            });

            if (match) {
              pickListValue = String(match['Item #'] || match['Glove'] || match['Sleeve'] || match['ESL ID'] || '').trim();
              pickListStatusRaw = 'on shelf';
              pickListSizeUp = true;
              pickListItemData = match;
              assignedItemNums.add(pickListValue);
              emittedItemNums.add(pickListValue);
            }
          }

          // Determine display status
          if (pickListValue === '—') {
            pickListStatus = 'Need to Purchase ❌';
            needToOrderCount++;
          } else {
            pickedCount++;
            if (isAlreadyPicked) {
              pickListStatus = pickListSizeUp ? 'Ready For Delivery (Size Up) ⚠️' : 'Ready For Delivery 🚚';
            } else {
              pickListStatus = pickListSizeUp ? 'Needs Equipment (Size Up) ⚠️' : 'Needs Equipment';
            }
          }
        }

        let stage2Status = '';
        let stage2AssignedTo = '';
        let stage2DateAssigned = '';
        let stage2PickedFor = '';

        if (isAlreadyPicked && pickListItemData) {
          stage2Status = pickListItemData['Status'] || 'Ready For Delivery';
          stage2AssignedTo = pickListItemData['Assigned To'] || 'Packed For Delivery';
          stage2DateAssigned = this.formatDate(pickListItemData['Date Assigned']) || '';
          stage2PickedFor = pickListItemData['Picked For'] || '';
        }

        const rowData = [
          employeeName,
          '', // Current Item # is blank
          hasNoSize ? '⚠️ Needs Size' : rawSizeClean,
          '', // Date Assigned is blank
          '', // Change Out Date is blank
          '', // Days Left is blank
          pickListValue,
          pickListStatus,
          isAlreadyPicked,
          '',
          // K-M: Stage 1 Pick List
          pickListItemData ? (isAlreadyPicked ? 'On Shelf' : (pickListItemData['Status'] || '')) : '',
          pickListItemData ? (isAlreadyPicked ? 'On Shelf' : (pickListItemData['Assigned To'] || '')) : '',
          pickListItemData ? (isAlreadyPicked ? '' : (this.formatDate(pickListItemData['Test Date'] || pickListItemData['Date Assigned']) || '')) : '',
          // N-P: Stage 1 Old Item (blank)
          '', '', '',
          // Q-T: Stage 2
          stage2Status, stage2AssignedTo, stage2DateAssigned, stage2PickedFor,
          // U-W: Stage 3
          '', '', ''
        ];

        classRows.push({
          data: rowData,
          location: u.location,
          foreman: u.foreman,
          daysLeftColor: '#60a5fa',
          daysDiff: 9998, // Placed cleanly at bottom of foreman group
          itemClass: itemClass,
          isManualPick: isManualSelected || isAlreadyPicked,
          isNeedsEquipment: true
        });
      });

      // Group rows by Location -> Foreman
      const locationGroups = {};
      classRows.forEach(r => {
        const loc = r.location || 'Unknown';
        const form = r.foreman || 'Unknown';
        if (!locationGroups[loc]) locationGroups[loc] = {};
        if (!locationGroups[loc][form]) locationGroups[loc][form] = [];
        locationGroups[loc][form].push(r);
      });

      const sortedLocations = Object.keys(locationGroups).sort();

      // Write class header
      rawGrid.push([`${classNames[itemClass]} ${itemLabel} Swaps`, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);

      if (sortedLocations.length > 0) {
        sortedLocations.forEach(location => {
          const foremanGroups = locationGroups[location];
          const sortedForemen = Object.keys(foremanGroups).sort();

          // Location header
          rawGrid.push([`🔍 ${location}`, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);

          sortedForemen.forEach(foreman => {
            if (sortedForemen.length > 1 || foreman !== 'Unknown') {
              rawGrid.push([`    👷 ${foreman}`, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);
            }

            // Within each foreman, sort employees by Days Left (smallest / most urgent first)
            foremanGroups[foreman].sort((a, b) => a.daysDiff - b.daysDiff);

            foremanGroups[foreman].forEach(r => {
              r.data._manualPick = r.isManualPick;
              rawGrid.push(r.data);
              const obj = this.gridRowToObj(allHeaders, r.data);
              obj._location = location;
              obj._foreman = foreman;
              obj._daysLeftColor = r.daysLeftColor;
              obj._manualPick = r.isManualPick;
              obj.isManualPick = r.isManualPick;
              swapRows.push(obj);
            });
          });
        });
      } else {
        rawGrid.push(['No swaps due for this class', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);
      }
    });

    // Write PREVIOUS EMPLOYEE section if items found to reclaim
    if (prevEmpItems.length > 0) {
      rawGrid.push(['PREVIOUS EMPLOYEE', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);

      const prevForemanGroups = {};
      prevEmpItems.forEach(r => {
        const form = r.foreman || 'Unknown';
        if (!prevForemanGroups[form]) prevForemanGroups[form] = [];
        prevForemanGroups[form].push(r);
      });

      const sortedPrevForemen = Object.keys(prevForemanGroups).sort();
      sortedPrevForemen.forEach(foreman => {
        if (sortedPrevForemen.length > 1 || foreman !== 'Unknown') {
          rawGrid.push([`    👷 ${foreman}`, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);
        }

        prevForemanGroups[foreman].forEach(r => {
          if (r.data[8] === true || r.data[8] === 'TRUE') {
            r.data._manualPick = true;
          }
          rawGrid.push(r.data);
          const obj = this.gridRowToObj(allHeaders, r.data);
          obj['Class'] = String(r.itemClass || '').trim();
          obj._location = 'PREVIOUS EMPLOYEE';
          obj._foreman = foreman;
          obj._daysLeftColor = '#ef4444';
          if (r.data[8] === true || r.data[8] === 'TRUE') {
            obj._manualPick = true;
            obj.isManualPick = true;
          }
          swapRows.push(obj);
        });
      });
    }

    // Write ON SHELF ITEMS NEEDING RETEST section - Grouped by Class
    if (shelfRetestItems.length > 0) {
      const shelfByClass = {};
      shelfRetestItems.forEach(r => {
        const clsKey = r.itemClass !== undefined && r.itemClass !== null ? r.itemClass : 'Unassigned';
        if (!shelfByClass[clsKey]) shelfByClass[clsKey] = [];
        shelfByClass[clsKey].push(r);
      });

      const sortedClasses = Object.keys(shelfByClass).sort((a, b) => {
        if (a === 'Unassigned') return 1;
        if (b === 'Unassigned') return -1;
        return Number(a) - Number(b);
      });

      sortedClasses.forEach(clsKey => {
        const classItems = shelfByClass[clsKey];
        classItems.sort((a, b) => a.itemNum.localeCompare(b.itemNum, undefined, { numeric: true }));

        const classTitle = clsKey !== 'Unassigned' ? `Class ${clsKey} ` : '';
        const sectionTitle = `${classTitle}On Shelf ${itemLabel} Swaps - Needs Retest`;

        rawGrid.push([sectionTitle, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);

        classItems.forEach(r => {
          rawGrid.push(r.data);
          const obj = this.gridRowToObj(allHeaders, r.data);
          obj._location = 'On Shelf';
          obj._foreman = 'On Shelf';
          obj._daysLeftColor = '#ef4444';
          obj._statusBg = '#fff9c4';
          swapRows.push(obj);
        });
      });
    }

    // Save to local database
    await this.db.replaceSwapTable(swapKey, rawGrid, allHeaders, swapRows);

    return {
      swapCount: swapRows.length,
      pickedCount: pickedCount,
      needToOrderCount: needToOrderCount
    };
  }

  /**
   * Resolves canonical employee size, physical location, and foreman using Job Tracking.
   */
  _getEmployeeSwapMetadata(empRow, isGloves, fallbackSize = '') {
    const rawSize = empRow
      ? String(empRow[isGloves ? 'Glove Size' : 'Sleeve Size'] || fallbackSize || '').trim()
      : String(fallbackSize || '').trim();

    let location = empRow ? String(empRow['Location'] || 'Helena').trim() : 'Helena';
    if (!location || location.toLowerCase() === 'light duty') location = 'Helena';
    location = location.replace(/\s*\([^)]*\)\s*/g, '').trim() || 'Helena';

    let foreman = 'General Crew';
    if (empRow) {
      const empJob = String(empRow['Job Number'] || empRow['Job #'] || '').trim();
      const crewId = this.extractCrewNum(empJob);
      if (crewId) {
        const resolved = this.resolveCrewForeman(crewId);
        if (resolved && resolved !== 'Unknown') {
          foreman = resolved;
        }
      }
      if (foreman === 'General Crew') {
        const explicitForeman = String(empRow['Foreman'] || '').trim();
        if (explicitForeman && !['yes', 'no', 'true', 'false'].includes(explicitForeman.toLowerCase())) {
          foreman = explicitForeman;
        }
      }
    }

    return { rawSize, location, foreman };
  }

  /**
   * Resolves an active employee record from an inventory item's "Picked For" field
   * (e.g. "Dillion Hofmann Picked On 2026-11-13").
   */
  _resolveEmployeeFromPickedFor(pickedForRaw, empMap, previousEmployeeNames = null) {
    const raw = String(pickedForRaw || '').trim();
    if (!raw) return null;
    const rawLower = raw.toLowerCase();
    if (rawLower.includes('reclaim') || rawLower === 'packed for testing' || rawLower === 'ready for test') {
      return null;
    }

    const stripped = raw
      .replace(/\s+picked\s+on\s+.*$/i, '')
      .replace(/\s*\([^)]*\)\s*$/, '')
      .trim();
    if (!stripped) return null;

    const ignoreList = [
      'on shelf', 'available', 'in stock', 'in testing', 'packed for testing',
      'ready for test', 'packed for delivery', 'ready for delivery',
      'previous employee', 'lost', 'destroyed', 'failed rubber', 'not repairable',
      'retired', 'out of service', 'unassigned', 'n/a', '—', '-'
    ];
    const cleanLower = stripped.toLowerCase();
    if (ignoreList.includes(cleanLower)) return null;

    let empKey = null;
    let empRow = empMap[cleanLower] || null;

    if (!empRow && typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.resolve === 'function') {
      const res = window.employeeResolver.resolve(stripped);
      if (res && res.employeeName && empMap[res.employeeName.toLowerCase()]) {
        empKey = res.employeeName.toLowerCase();
        empRow = empMap[empKey];
      }
    }

    if (!empRow) {
      for (const k of Object.keys(empMap)) {
        if (cleanLower === k || rawLower.startsWith(k + ' ')) {
          empKey = k;
          empRow = empMap[k];
          break;
        }
      }
    }

    if (!empRow) return null;

    const canonicalName = String(empRow['Name'] || empRow['Employee Name'] || Object.values(empRow)[0] || stripped).trim();
    const canonicalLower = canonicalName.toLowerCase();
    if (previousEmployeeNames && previousEmployeeNames.has(canonicalLower)) {
      return null;
    }

    return {
      empKey: empKey || canonicalLower,
      canonicalName,
      canonicalLower,
      empRow
    };
  }

  /**
   * Checks whether a manual/preserved pick override applies cleanly to a specific item class
   * and current-item state (preventing Class 2 vs Class 3 cross-contamination).
   */
  _isManualPickCompatible(manualEntry, targetCurrentItemNum, targetItemClass, inventoryData) {
    if (!manualEntry) return false;
    const entryCur = String(manualEntry.currentItemNum || '').trim().toLowerCase();
    const targetCur = String(targetCurrentItemNum || '').trim().toLowerCase();
    if (entryCur !== targetCur) return false;

    const pickNum = String(manualEntry.pickListNum || '').trim().toLowerCase();
    if (!pickNum || pickNum === '—' || pickNum === '-') return true;

    if (Array.isArray(inventoryData) && targetItemClass !== undefined && targetItemClass !== null) {
      const invItem = inventoryData.find(it => {
        const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim().toLowerCase();
        return itNum === pickNum;
      });
      if (invItem) {
        const invClassStr = String(invItem['Class'] || invItem['Rubber Class'] || '').trim();
        if (invClassStr) {
          const m = invClassStr.match(/\d+/);
          const invClass = m ? parseInt(m[0], 10) : 0;
          if (invClass !== parseInt(targetItemClass, 10)) return false;
        }
      }
    }
    return true;
  }

  /**
   * Inserts or updates a New Assignment swap row (blank Current Item #) in glove_swaps or sleeve_swaps
   * when an item is staged Ready For Delivery (e.g. from Receive Order) for an active employee
   * who keeps their existing rubber in another approved class or is receiving a first assignment.
   */
  async upsertNewAssignmentSwapRow(swapKey, { empName, itemNum, itemClass = null, size = '', invItemData = null } = {}) {
    if (!this.db || !empName || !itemNum) return false;
    if (swapKey !== 'glove_swaps' && swapKey !== 'sleeve_swaps') return false;

    const isGloves = swapKey === 'glove_swaps';
    const invKey = isGloves ? 'gloves' : 'sleeves';
    const itemLabel = isGloves ? 'Glove' : 'Sleeve';

    let swapTable = this.db.getTable(swapKey);
    if (!swapTable || !Array.isArray(swapTable.rawGrid) || swapTable.rawGrid.length === 0) {
      await this.generateSwaps(isGloves ? 'Gloves' : 'Sleeves');
      return true;
    }

    const invTable = this.db.getTable(invKey);
    const invRows = (invTable && Array.isArray(invTable.rows)) ? invTable.rows : [];
    const empTable = this.db.getTable('employees');
    const empRows = (empTable && Array.isArray(empTable.rows)) ? empTable.rows : [];
    const jobTable = this.db.getTable('job_tracking');
    const jobRows = (jobTable && Array.isArray(jobTable.rows)) ? jobTable.rows : [];

    const resolveInvItem = (num) => {
      const clean = String(num || '').trim().toLowerCase();
      if (!clean) return null;
      return invRows.find(it => {
        const n = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim().toLowerCase();
        return n === clean;
      }) || null;
    };

    const parseCls = (c) => {
      if (c === undefined || c === null || c === '') return null;
      const m = String(c).match(/\d+/);
      return m ? parseInt(m[0], 10) : null;
    };

    const matchedInv = invItemData || resolveInvItem(itemNum);
    const parsedTargetClass = parseCls(itemClass !== null && itemClass !== undefined && itemClass !== '' ? itemClass : (matchedInv ? (matchedInv['Class'] || matchedInv['Rubber Class']) : ''));

    // Find canonical employee info for size, location, foreman grouping
    const empTargetLower = String(empName).trim().toLowerCase();
    const empRow = empRows.find(e => {
      const n = String(e['Name'] || e['Employee Name'] || Object.values(e)[0] || '').trim().toLowerCase();
      if (n === empTargetLower) return true;
      return (typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function' && window.employeeResolver.areSameEmployee(n, empTargetLower));
    }) || null;

    const canonicalName = empRow
      ? String(empRow['Name'] || empRow['Employee Name'] || Object.values(empRow)[0] || empName).trim()
      : String(empName).trim();

    let empLocation = empRow ? String(empRow['Location'] || 'Helena').trim() : 'Helena';
    if (!empLocation || empLocation.toLowerCase() === 'light duty') empLocation = 'Helena';
    empLocation = empLocation.replace(/\s*\([^)]*\)\s*/g, '').trim() || 'Helena';

    // Determine foreman using Job Tracking or Crew Lead Hierarchy
    let foreman = 'General Crew';
    if (empRow) {
      const empJob = String(empRow['Job Number'] || empRow['Job #'] || '').trim();
      const crewId = this.extractCrewNum(empJob);
      if (crewId) {
        const resolved = this.resolveCrewForeman(crewId, null, empRows);
        if (resolved && resolved !== 'Unknown') {
          foreman = resolved;
        }
      }
      if (foreman === 'General Crew') {
        const explicitForeman = String(empRow['Foreman'] || '').trim();
        if (explicitForeman && !['yes', 'no', 'true', 'false'].includes(explicitForeman.toLowerCase())) {
          foreman = explicitForeman;
        }
      }
    }

    // Check preferred size and Size-Up flag
    const prefSizeRaw = empRow ? String(empRow[isGloves ? 'Glove Size' : 'Sleeve Size'] || '').trim() : '';
    const displaySize = (prefSizeRaw && prefSizeRaw !== '—' && prefSizeRaw !== '-') ? prefSizeRaw : (size || (matchedInv && matchedInv['Size']) || '');
    let isSizeUp = false;
    if (isGloves && prefSizeRaw && matchedInv && matchedInv['Size']) {
      const pNum = parseFloat(prefSizeRaw);
      const iNum = parseFloat(matchedInv['Size']);
      if (!isNaN(pNum) && !isNaN(iNum) && iNum > pNum) {
        isSizeUp = true;
      }
    }
    const pickStatus = isSizeUp ? 'Ready For Delivery (Size Up) ⚠️' : 'Ready For Delivery 🚚';

    if (typeof this.db.saveManualPick === 'function') {
      this.db.saveManualPick(swapKey, canonicalName, '', itemNum, pickStatus, true);
    }

    // Check if swapTable already contains a matching-class or exact Pick List Item row for this employee
    const grid = swapTable.rawGrid;
    const rows = swapTable.rows || [];
    const targetItemClean = String(itemNum).trim().toLowerCase();

    let targetRow = rows.find(r => {
      const rPick = String(r['Pick List Item #'] || r[`Pick List ${itemLabel} #`] || '').trim().toLowerCase();
      return rPick && rPick === targetItemClean;
    });

    if (!targetRow) {
      targetRow = rows.find(r => {
        const rEmp = String(r['Employee'] || r['Crew Lead / Employee'] || '').trim().toLowerCase();
        const empMatch = rEmp === canonicalName.toLowerCase() || rEmp === empTargetLower ||
          (typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function' && window.employeeResolver.areSameEmployee(rEmp, canonicalName));
        if (!empMatch) return false;
        const rChanged = String(r['Date Changed'] || '').trim();
        if (rChanged) return false;
        const rStatLower = String(r['Status'] || '').toLowerCase();
        if (rStatLower.includes('return') || rStatLower.includes('reclaim') || rStatLower.includes('locate')) return false;

        // Verify class compatibility so we NEVER overwrite a Class 2 swap row with a Class 3 order item!
        const rCur = String(r[`Current ${itemLabel} #`] || r['Current Item #'] || '').trim();
        const rCurInv = rCur ? resolveInvItem(rCur) : null;
        const rClass = rCurInv ? parseCls(rCurInv['Class']) : parseCls(r['Class']);
        if (parsedTargetClass !== null && rClass !== null && rClass !== parsedTargetClass) {
          return false;
        }
        return !rCur || rCur === '—' || rCur === '-' || rStatLower.includes('ordered') || rStatLower.includes('purchase');
      });
    }

    const stage2PickedFor = (matchedInv && matchedInv['Picked For']) ? String(matchedInv['Picked For']) : `${canonicalName} Picked On ${new Date().toISOString().split('T')[0]}`;
    const stage2DateAssigned = matchedInv ? this.formatDate(matchedInv['Date Assigned']) : '';

    if (targetRow && targetRow._rowIdx && grid[targetRow._rowIdx - 1]) {
      const gr = grid[targetRow._rowIdx - 1];
      while (gr.length < 23) gr.push('');
      gr[6] = itemNum;
      gr[7] = pickStatus;
      gr[8] = true;
      gr[10] = 'On Shelf';
      gr[11] = 'On Shelf';
      gr[16] = (matchedInv && matchedInv['Status']) || 'Ready For Delivery';
      gr[17] = (matchedInv && matchedInv['Assigned To']) || 'Packed For Delivery';
      gr[18] = stage2DateAssigned;
      gr[19] = stage2PickedFor;
      targetRow['Pick List Item #'] = itemNum;
      targetRow[`Pick List ${itemLabel} #`] = itemNum;
      targetRow['Status'] = pickStatus;
      targetRow['Picked'] = true;
    } else {
      const newGridRow = [
        canonicalName,
        '',
        displaySize,
        '',
        '',
        '',
        itemNum,
        pickStatus,
        true,
        '',
        'On Shelf', 'On Shelf', '',
        '', '', '',
        (matchedInv && matchedInv['Status']) || 'Ready For Delivery',
        (matchedInv && matchedInv['Assigned To']) || 'Packed For Delivery',
        stage2DateAssigned,
        stage2PickedFor,
        '', '', ''
      ];

      // Locate appropriate Class -> Location -> Foreman section inside rawGrid to insert cleanly
      const classLabel = parsedTargetClass !== null ? `CLASS ${parsedTargetClass} ${isGloves ? 'GLOVE' : 'SLEEVE'} SWAPS` : null;
      let insertIdx = grid.length;
      const empLocLower = empLocation.toLowerCase();
      const foremanLower = foreman.toLowerCase();

      if (classLabel) {
        let classStart = -1;
        let classEnd = grid.length;
        for (let i = 0; i < grid.length; i++) {
          const c0 = String(grid[i]?.[0] || '').trim();
          const c0Upper = c0.toUpperCase();
          if (classStart === -1) {
            if (c0Upper.startsWith(`CLASS ${parsedTargetClass} `)) {
              classStart = i;
            }
          } else if (/^CLASS \d+ /i.test(c0) || c0Upper.includes('PREVIOUS EMPLOYEE') || c0Upper.includes('RETEST') || c0Upper.includes('RECLAIM')) {
            classEnd = i;
            break;
          }
        }

        if (classStart !== -1) {
          // Search within classStart..classEnd for matching Location and Foreman
          let locStart = -1;
          let locEnd = classEnd;
          let foremanInsert = -1;
          for (let i = classStart + 1; i < classEnd; i++) {
            const c0 = String(grid[i]?.[0] || '').trim();
            const c0Clean = c0.replace(/^[📍🔍👷👤\s]+/u, '').replace(/^foreman:\s*/i, '').trim().toLowerCase();
            if (c0.startsWith('📍') || c0.startsWith('🔍')) {
              if (locStart !== -1) {
                locEnd = i;
                break;
              }
              if (c0Clean === empLocLower) {
                locStart = i;
              }
            } else if (locStart !== -1 && (c0.includes('👤') || c0.includes('👷') || c0.toLowerCase().startsWith('foreman:'))) {
              if (foremanInsert !== -1) {
                break; // end of matched foreman block
              }
              if (c0Clean === foremanLower) {
                foremanInsert = i + 1;
              }
            } else if (foremanInsert !== -1 && c0) {
              foremanInsert = i + 1;
            }
          }

          const emptyFiller = new Array(23).fill('');
          if (foremanInsert !== -1) {
            insertIdx = foremanInsert;
            grid.splice(insertIdx, 0, newGridRow);
          } else if (locStart !== -1) {
            insertIdx = locEnd;
            grid.splice(insertIdx, 0,
              [ `👤 ${foreman}`, ...emptyFiller.slice(1) ],
              newGridRow
            );
          } else {
            insertIdx = classEnd;
            grid.splice(insertIdx, 0,
              [ `📍 ${empLocation}`, ...emptyFiller.slice(1) ],
              [ `👤 ${foreman}`, ...emptyFiller.slice(1) ],
              newGridRow
            );
          }
        } else {
          // Class banner doesn't exist yet in rawGrid — insert before Previous Employee / Retest / end
          let beforeBannerIdx = grid.length;
          for (let i = 0; i < grid.length; i++) {
            const c0Upper = String(grid[i]?.[0] || '').trim().toUpperCase();
            if (c0Upper.includes('PREVIOUS EMPLOYEE') || c0Upper.includes('ON SHELF') || c0Upper.includes('RETEST') || c0Upper.includes('RECLAIM')) {
              beforeBannerIdx = i;
              break;
            }
          }
          const emptyFiller = new Array(23).fill('');
          const allHeaders = swapTable.headers && swapTable.headers.length >= 10
            ? swapTable.headers
            : [
                'Employee', `Current ${itemLabel} #`, 'Size', 'Date Assigned', 'Change Out Date',
                'Days Left', 'Pick List Item #', 'Status', 'Picked', 'Date Changed',
                'Stage 1 Pick Status', 'Stage 1 Pick Assigned', 'Stage 1 Pick Date',
                'Stage 1 Old Status', 'Stage 1 Old Assigned', 'Stage 1 Old Date',
                'Stage 2 Status', 'Stage 2 Assigned', 'Stage 2 Date', 'Stage 2 Picked For',
                'Stage 3 Assigned', 'Stage 3 Date', 'Stage 3 Change Out Date'
              ];
          grid.splice(beforeBannerIdx, 0,
            [ classLabel, ...emptyFiller.slice(1) ],
            [ 'STAGE 1', '', '', '', '', '', '', '', '', '', 'Pick List Before', '', '', 'Old Assignment', '', '', 'STAGE 2', '', '', '', 'STAGE 3', '', '' ],
            allHeaders,
            [ `📍 ${empLocation}`, ...emptyFiller.slice(1) ],
            [ `👤 ${foreman}`, ...emptyFiller.slice(1) ],
            newGridRow
          );
        }
      } else {
        grid.push(newGridRow);
      }
    }

    if (typeof this.db.reconstructSwapRowsFromRawGrid === 'function') {
      this.db.reconstructSwapRowsFromRawGrid(swapTable, swapKey);
    }
    const headers = swapTable.headers && swapTable.headers.length > 0 ? swapTable.headers : [];
    await this.db.replaceSwapTable(swapKey, grid, headers, swapTable.rows || []);
    return true;
  }

  /**
   * Generates Blanket Swaps (Class 2 & Class 4, 1-year test interval)
   */
  async generateBlanketSwaps() {
    const swapKey = 'blanket_swaps';
    const invTable = this.db.getTable('blankets');
    if (!invTable || !invTable.rows) return { swapCount: 0, pickedCount: 0 };

    const today = new Date();
    const headers = [
      'Employee', 'Current Blanket #', 'Type', 'Date Assigned', 'Change Out Date', 'Days Left', 'Pick List Item #', 'Status', 'Picked', 'Date Changed',
      'Stage 1 Pick Status', 'Stage 1 Pick Assigned', 'Stage 1 Pick Date',
      'Stage 1 Old Status', 'Stage 1 Old Assigned', 'Stage 1 Old Date',
      'Stage 2 Status', 'Stage 2 Assigned', 'Stage 2 Date', 'Stage 2 Picked For',
      'Stage 3 Assigned', 'Stage 3 Date', 'Stage 3 Change Out Date'
    ];

    const rawGrid = [];
    const swapRows = [];
    let pickedCount = 0;

    const blanketsNeedingSwap = [];
    const shelfBlankets = [];

    invTable.rows.forEach(r => {
      const itemNum = String(r['Item #'] || r['Blanket'] || r['Blanket #'] || Object.entries(r).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
      const status = String(r['Status'] || '').trim().toLowerCase();
      const chgOut = this.parseDate(r['Change Out Date']);
      const isNoDateOverdue = this.isNoDateOverdueRow(r);
      const assignedTo = String(r['Assigned To'] || '').trim();

      if (status === 'on shelf' || status === 'in stock' || status === 'available') {
        if (!isNoDateOverdue) shelfBlankets.push(r);
      } else if ((status === 'in service' || status === 'assigned') && assignedTo && (chgOut || isNoDateOverdue)) {
        const daysLeft = isNoDateOverdue ? -9999 : this.getDaysDifference(chgOut, today);
        if (daysLeft < 32) {
          blanketsNeedingSwap.push({
            itemNum: itemNum,
            type: r['Type'] || 'Regular',
            itemClass: r['Class'] || '2',
            dateAssigned: this.formatDate(r['Date Assigned']),
            changeOutDate: isNoDateOverdue ? 'OVERDUE (No Test Date)' : this.formatDate(chgOut),
            daysLeft: daysLeft < 0 ? 'OVERDUE' : daysLeft,
            daysDiff: daysLeft,
            assignedTo: assignedTo,
            location: r['Location'] || 'Helena',
            status: r['Status'] || 'In Service'
          });
        }
      }
    });

    // Prioritize blankets with smallest Days Left first
    blanketsNeedingSwap.sort((a, b) => a.daysDiff - b.daysDiff);

    const manualPicks = this.preserveManualPickLists(swapKey);

    rawGrid.push(['Blanket Swaps', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);
    rawGrid.push(headers);

    const assignedBlanketNums = new Set();
    Object.values(manualPicks).forEach(mp => {
      if (mp && mp.pickListNum && mp.pickListNum !== '—' && mp.pickListNum !== '-') {
        assignedBlanketNums.add(String(mp.pickListNum).trim());
      }
    });

    blanketsNeedingSwap.forEach(b => {
      const manualPickKey = `${b.assignedTo.toLowerCase()}|${b.itemNum.toLowerCase()}`;
      const fallbackEntry = manualPicks[b.assignedTo.toLowerCase()];
      const manualEntry = manualPicks[manualPickKey] || (fallbackEntry && String(fallbackEntry.currentItemNum || '').trim().toLowerCase() === b.itemNum.toLowerCase() ? fallbackEntry : null);
      let pickNum = '—';
      let pickStatus = 'Need to Purchase ❌';
      let isManualSelected = false;
      let isAlreadyPicked = false;

      if (manualEntry && manualEntry.pickListNum && manualEntry.pickListNum !== '—' && manualEntry.pickListNum !== '-') {
        pickNum = manualEntry.pickListNum;
        isManualSelected = true;
        isAlreadyPicked = Boolean(manualEntry.isPicked || String(manualEntry.status || '').toLowerCase().includes('ready for delivery'));
        pickStatus = isAlreadyPicked ? 'Ready For Delivery 🚚' : (manualEntry.status || 'In Stock ✅');
        pickedCount++;
        assignedBlanketNums.add(pickNum);
      } else {
        // Tier 1: check if an item on shelf is already marked "Picked For" this employee
        const pickedForMatch = shelfBlankets.find(sb => {
          const bNum = String(sb['Item #'] || sb['Blanket'] || sb['Blanket #'] || '').trim();
          const pf = String(sb['Picked For'] || '').trim().toLowerCase();
          return !assignedBlanketNums.has(bNum) && pf && pf.includes(b.assignedTo.toLowerCase());
        });
        if (pickedForMatch) {
          pickNum = String(pickedForMatch['Item #'] || pickedForMatch['Blanket'] || pickedForMatch['Blanket #'] || '').trim();
          pickStatus = 'Ready For Delivery 🚚';
          isAlreadyPicked = true;
          isManualSelected = true;
          pickedCount++;
          assignedBlanketNums.add(pickNum);
        } else {
          // Find matching shelf blanket not already picked
          const match = shelfBlankets.find(sb => {
            const bNum = String(sb['Item #'] || sb['Blanket'] || sb['Blanket #'] || '').trim();
            return !assignedBlanketNums.has(bNum) &&
                   String(sb['Class']) === String(b.itemClass) &&
                   String(sb['Type']) === String(b.type);
          });
          if (match) {
            pickNum = String(match['Item #'] || match['Blanket'] || match['Blanket #'] || '').trim();
            pickStatus = 'In Stock ✅';
            pickedCount++;
            assignedBlanketNums.add(pickNum);
          }
        }
      }

      const rowData = [
        b.assignedTo, b.itemNum, b.type, b.dateAssigned, b.changeOutDate, b.daysLeft,
        pickNum, pickStatus, isAlreadyPicked, '',
        '', '', '', '', '', '', '', '', '', '', '', '', ''
      ];
      rawGrid.push(rowData);
      const rowObj = this.gridRowToObj(headers, rowData);
      if (isManualSelected || isAlreadyPicked) {
        rowObj._manualPick = true;
        rowObj.isManualPick = true;
      }
      swapRows.push(rowObj);
    });

    await this.db.replaceSwapTable(swapKey, rawGrid, headers, swapRows);
    return { swapCount: swapRows.length, pickedCount: pickedCount };
  }

  /**
   * Generates MACK Swaps (1-year interval, grouped by Crew Lead)
   */
  async generateMackSwaps() {
    const swapKey = 'mack_swaps';
    const invTable = this.db.getTable('macks');
    if (!invTable || !invTable.rows) return { swapCount: 0, pickedCount: 0 };

    const today = new Date();
    const headers = [
      'Employee', 'Current MACK #', 'KV', 'Size', 'Length', 'Date Assigned', 'Change Out Date', 'Days Left', 'Pick List Item #', 'Status', 'Picked', 'Date Changed',
      'Stage 1 Pick Status', 'Stage 1 Pick Assigned', 'Stage 1 Pick Date',
      'Stage 1 Old Status', 'Stage 1 Old Assigned', 'Stage 1 Old Date',
      'Stage 2 Status', 'Stage 2 Assigned', 'Stage 2 Date', 'Stage 2 Picked For',
      'Stage 3 Assigned', 'Stage 3 Date', 'Stage 3 Change Out Date'
    ];

    const rawGrid = [];
    const swapRows = [];
    let pickedCount = 0;

    const macksNeedingSwap = [];
    const shelfMacks = [];

    invTable.rows.forEach(r => {
      const itemNum = String(r['Item #'] || r['ESL ID'] || r['MACK'] || r['MACK #'] || Object.entries(r).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
      const status = String(r['Status'] || '').trim().toLowerCase();
      const chgOut = this.parseDate(r['Change Out Date']);
      const isNoDateOverdue = this.isNoDateOverdueRow(r);
      const assignedTo = String(r['Assigned To'] || '').trim();

      if (status === 'on shelf' || status === 'in stock' || status === 'available') {
        if (!isNoDateOverdue) shelfMacks.push(r);
      } else if ((status === 'in service' || status === 'assigned') && assignedTo && (chgOut || isNoDateOverdue)) {
        const daysLeft = isNoDateOverdue ? -9999 : this.getDaysDifference(chgOut, today);
        if (daysLeft < 32) {
          macksNeedingSwap.push({
            itemNum: itemNum,
            kv: r['KV'] || '',
            size: r['Size'] || '',
            length: r['Length'] || '',
            dateAssigned: this.formatDate(r['Date Assigned']),
            changeOutDate: isNoDateOverdue ? 'OVERDUE (No Test Date)' : this.formatDate(chgOut),
            daysLeft: daysLeft < 0 ? 'OVERDUE' : daysLeft,
            daysDiff: daysLeft,
            assignedTo: assignedTo,
            location: r['Location'] || 'Helena',
            status: r['Status'] || 'In Service'
          });
        }
      }
    });

    // Prioritize MACKs with smallest Days Left first
    macksNeedingSwap.sort((a, b) => a.daysDiff - b.daysDiff);

    const manualPicks = this.preserveManualPickLists(swapKey);

    rawGrid.push(['MACK Swaps', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);
    rawGrid.push(headers);

    const assignedMackNums = new Set();
    Object.values(manualPicks).forEach(mp => {
      if (mp && mp.pickListNum && mp.pickListNum !== '—' && mp.pickListNum !== '-') {
        assignedMackNums.add(String(mp.pickListNum).trim());
      }
    });

    macksNeedingSwap.forEach(m => {
      const manualPickKey = `${m.assignedTo.toLowerCase()}|${m.itemNum.toLowerCase()}`;
      const fallbackEntry = manualPicks[m.assignedTo.toLowerCase()];
      const manualEntry = manualPicks[manualPickKey] || (fallbackEntry && (!fallbackEntry.currentItemNum || String(fallbackEntry.currentItemNum).toLowerCase() === m.itemNum.toLowerCase()) ? fallbackEntry : null);
      let pickNum = '—';
      let pickStatus = 'Need to Purchase ❌';
      let isManualSelected = false;
      let isAlreadyPicked = false;

      if (manualEntry && manualEntry.pickListNum && manualEntry.pickListNum !== '—' && manualEntry.pickListNum !== '-') {
        pickNum = manualEntry.pickListNum;
        isManualSelected = true;
        isAlreadyPicked = Boolean(manualEntry.isPicked || String(manualEntry.status || '').toLowerCase().includes('ready for delivery'));
        pickStatus = isAlreadyPicked ? 'Ready For Delivery 🚚' : (manualEntry.status || 'In Stock ✅');
        pickedCount++;
        assignedMackNums.add(pickNum);
      } else {
        // Tier 1: check if an item on shelf is already marked "Picked For" this employee
        const pickedForMatch = shelfMacks.find(sm => {
          const mNum = String(sm['Item #'] || sm['ESL ID'] || sm['MACK'] || sm['MACK #'] || '').trim();
          const pf = String(sm['Picked For'] || '').trim().toLowerCase();
          return !assignedMackNums.has(mNum) && pf && pf.includes(m.assignedTo.toLowerCase());
        });
        if (pickedForMatch) {
          pickNum = String(pickedForMatch['Item #'] || pickedForMatch['ESL ID'] || pickedForMatch['MACK'] || pickedForMatch['MACK #'] || '').trim();
          pickStatus = 'Ready For Delivery 🚚';
          isAlreadyPicked = true;
          isManualSelected = true;
          pickedCount++;
          assignedMackNums.add(pickNum);
        } else {
          const match = shelfMacks.find(sm => {
            const mNum = String(sm['Item #'] || sm['ESL ID'] || sm['MACK'] || sm['MACK #'] || '').trim();
            return !assignedMackNums.has(mNum) &&
                   String(sm['KV']) === String(m.kv) &&
                   String(sm['Size']) === String(m.size);
          });
          if (match) {
            pickNum = String(match['Item #'] || match['ESL ID'] || match['MACK'] || match['MACK #'] || '').trim();
            pickStatus = 'In Stock ✅';
            pickedCount++;
            assignedMackNums.add(pickNum);
          }
        }
      }

      const rowData = [
        m.assignedTo, m.itemNum, m.kv, m.size, m.length, m.dateAssigned, m.changeOutDate, m.daysLeft,
        pickNum, pickStatus, isAlreadyPicked, '',
        '', '', '', '', '', '', '', '', '', '', '', '', ''
      ];
      rawGrid.push(rowData);
      const rowObj = this.gridRowToObj(headers, rowData);
      if (isManualSelected || isAlreadyPicked) {
        rowObj._manualPick = true;
        rowObj.isManualPick = true;
      }
      swapRows.push(rowObj);
    });

    await this.db.replaceSwapTable(swapKey, rawGrid, headers, swapRows);
    return { swapCount: swapRows.length, pickedCount: pickedCount };
  }

  /**
   * Generates Calibration Swaps (HV Testers & Phasing Sets - 10-year calibration cycle)
   */
  async generateCalibrationSwaps(invKey, swapKey, equipmentLabel) {
    const invTable = this.db.getTable(invKey);
    if (!invTable || !invTable.rows) return { swapCount: 0, pickedCount: 0 };

    const today = new Date();
    const headers = [
      'Crew Lead / Employee', `Current ${equipmentLabel} #`, 'Model', 'KV', 'Serial #', 'Date Assigned', 'Change Out Date', 'Days Left', `Pick List ${equipmentLabel} #`, 'Status', 'Picked', 'Date Changed'
    ];

    const rawGrid = [];
    const swapRows = [];
    let pickedCount = 0;

    const needingSwap = [];
    const shelfItems = [];

    invTable.rows.forEach(r => {
      const itemNum = String(r['HVT #'] || r['Phasing Set #'] || r['Item #'] || r['Item'] || r['Serial #'] || Object.entries(r).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
      const status = String(r['Status'] || '').trim().toLowerCase();
      const chgOut = this.parseDate(r['Change Out Date'] || r['Calibration Date']);
      const isNoDateOverdue = this.isNoDateOverdueRow(r);
      const assignedTo = String(r['Assigned To'] || '').trim();

      if (status === 'on shelf' || status === 'in stock' || status === 'available') {
        if (!isNoDateOverdue) shelfItems.push(r);
      } else if ((status === 'in service' || status === 'assigned') && assignedTo && (chgOut || isNoDateOverdue)) {
        const daysLeft = isNoDateOverdue ? -9999 : this.getDaysDifference(chgOut, today);
        if (daysLeft < 32) {
          needingSwap.push({
            itemNum: itemNum,
            model: r['Model'] || '',
            kv: r['KV'] || '',
            serialNum: r['Serial #'] || '',
            dateAssigned: this.formatDate(r['Date Assigned']),
            changeOutDate: isNoDateOverdue ? 'OVERDUE (No Cal Date)' : this.formatDate(chgOut),
            daysLeft: daysLeft < 0 ? 'OVERDUE' : daysLeft,
            daysDiff: daysLeft,
            assignedTo: assignedTo,
            status: r['Status'] || 'In Service'
          });
        }
      }
    });

    // Prioritize items with smallest Days Left first
    needingSwap.sort((a, b) => a.daysDiff - b.daysDiff);

    const manualPicks = this.preserveManualPickLists(swapKey);

    rawGrid.push([`${equipmentLabel} Swaps`, '', '', '', '', '', '', '', '', '', '', '']);
    rawGrid.push(headers);

    const assignedCalibrationNums = new Set();
    Object.values(manualPicks).forEach(mp => {
      if (mp && mp.pickListNum && mp.pickListNum !== '—' && mp.pickListNum !== '-') {
        assignedCalibrationNums.add(String(mp.pickListNum).trim());
      }
    });

    needingSwap.forEach(it => {
      const manualPickKey = `${it.assignedTo.toLowerCase()}|${it.itemNum.toLowerCase()}`;
      const fallbackEntry = manualPicks[it.assignedTo.toLowerCase()];
      const manualEntry = manualPicks[manualPickKey] || (fallbackEntry && (!fallbackEntry.currentItemNum || String(fallbackEntry.currentItemNum).toLowerCase() === it.itemNum.toLowerCase()) ? fallbackEntry : null);
      let pickNum = '—';
      let pickStatus = 'Need to Purchase ❌';
      let isManualSelected = false;
      let isAlreadyPicked = false;

      if (manualEntry && manualEntry.pickListNum && manualEntry.pickListNum !== '—' && manualEntry.pickListNum !== '-') {
        pickNum = manualEntry.pickListNum;
        isManualSelected = true;
        isAlreadyPicked = Boolean(manualEntry.isPicked || String(manualEntry.status || '').toLowerCase().includes('ready for delivery'));
        pickStatus = isAlreadyPicked ? 'Ready For Delivery 🚚' : (manualEntry.status || 'In Stock ✅');
        pickedCount++;
        assignedCalibrationNums.add(pickNum);
      } else {
        // Tier 1: check if an item on shelf is already marked "Picked For" this employee
        const pickedForMatch = shelfItems.find(si => {
          const num = String(si['HVT #'] || si['Phasing Set #'] || si['Item #'] || si['Item'] || si['Serial #'] || Object.entries(si).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
          const pf = String(si['Picked For'] || '').trim().toLowerCase();
          return !assignedCalibrationNums.has(num) && pf && pf.includes(it.assignedTo.toLowerCase());
        });
        if (pickedForMatch) {
          pickNum = String(pickedForMatch['HVT #'] || pickedForMatch['Phasing Set #'] || pickedForMatch['Item #'] || pickedForMatch['Item'] || pickedForMatch['Serial #'] || Object.entries(pickedForMatch).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
          pickStatus = 'Ready For Delivery 🚚';
          isAlreadyPicked = true;
          isManualSelected = true;
          pickedCount++;
          assignedCalibrationNums.add(pickNum);
        } else {
          const match = shelfItems.find(si => {
            const num = String(si['HVT #'] || si['Phasing Set #'] || si['Item #'] || si['Item'] || si['Serial #'] || Object.entries(si).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
            return !assignedCalibrationNums.has(num) && String(si['Model']) === String(it.model);
          });
          if (match) {
            pickNum = String(match['HVT #'] || match['Phasing Set #'] || match['Item #'] || match['Item'] || match['Serial #'] || Object.entries(match).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
            pickStatus = 'In Stock ✅';
            pickedCount++;
            assignedCalibrationNums.add(pickNum);
          }
        }
      }

      const rowData = [
        it.assignedTo, it.itemNum, it.model, it.kv, it.serialNum, it.dateAssigned, it.changeOutDate, it.daysLeft,
        pickNum, pickStatus, isAlreadyPicked, ''
      ];
      rawGrid.push(rowData);
      const rowObj = this.gridRowToObj(headers, rowData);
      if (isManualSelected || isAlreadyPicked) {
        rowObj._manualPick = true;
        rowObj.isManualPick = true;
      }
      swapRows.push(rowObj);
    });

    await this.db.replaceSwapTable(swapKey, rawGrid, headers, swapRows);
    return { swapCount: swapRows.length, pickedCount: pickedCount };
  }

  /**
   * Generates AED Swaps (Pad Expiration tracking)
   */
  async generateAEDSwaps() {
    const swapKey = 'aed_swaps';
    const invTable = this.db.getTable('aed');
    if (!invTable || !invTable.rows) return { swapCount: 0, pickedCount: 0 };

    const today = new Date();
    const headers = [
      'Crew Lead / Employee', 'Current AED #', 'Model', 'Pad Expiration', 'Days Left', 'Pick List AED #', 'Status', 'Picked', 'Date Changed'
    ];

    const rawGrid = [];
    const swapRows = [];
    let pickedCount = 0;

    const needingSwap = [];
    const shelfItems = [];

    invTable.rows.forEach(r => {
      const itemNum = String(r['AED #'] || r['AED'] || r['Item #'] || r['Item'] || Object.entries(r).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
      const status = String(r['Status'] || '').trim().toLowerCase();
      const padExp = this.parseDate(r['Pad Expiration'] || r['Change Out Date']);
      const assignedTo = String(r['Assigned To'] || '').trim();

      if (status === 'on shelf' || status === 'in stock' || status === 'available') {
        shelfItems.push(r);
      } else if ((status === 'in service' || status === 'assigned') && assignedTo && padExp) {
        const daysLeft = this.getDaysDifference(padExp, today);
        if (daysLeft < 32) {
          needingSwap.push({
            itemNum: itemNum,
            model: r['Model'] || '',
            padExp: this.formatDate(padExp),
            daysLeft: daysLeft < 0 ? 'OVERDUE' : daysLeft,
            assignedTo: assignedTo,
            status: r['Status'] || 'In Service'
          });
        }
      }
    });

    const manualPicks = this.preserveManualPickLists(swapKey);
    const assignedAedNums = new Set();
    Object.values(manualPicks).forEach(mp => {
      if (mp && mp.pickListNum && mp.pickListNum !== '—' && mp.pickListNum !== '-') {
        assignedAedNums.add(String(mp.pickListNum).trim());
      }
    });

    rawGrid.push(['AED Swaps', '', '', '', '', '', '', '', '']);
    rawGrid.push(headers);

    needingSwap.forEach(it => {
      const manualPickKey = `${it.assignedTo.toLowerCase()}|${it.itemNum.toLowerCase()}`;
      const fallbackEntry = manualPicks[it.assignedTo.toLowerCase()];
      const manualEntry = manualPicks[manualPickKey] || (fallbackEntry && (!fallbackEntry.currentItemNum || String(fallbackEntry.currentItemNum).toLowerCase() === it.itemNum.toLowerCase()) ? fallbackEntry : null);
      let pickNum = '—';
      let pickStatus = 'Need to Purchase ❌';
      let isManualSelected = false;
      let isAlreadyPicked = false;

      if (manualEntry && manualEntry.pickListNum && manualEntry.pickListNum !== '—' && manualEntry.pickListNum !== '-') {
        pickNum = manualEntry.pickListNum;
        isManualSelected = true;
        isAlreadyPicked = Boolean(manualEntry.isPicked || String(manualEntry.status || '').toLowerCase().includes('ready for delivery'));
        pickStatus = isAlreadyPicked ? 'Ready For Delivery 🚚' : (manualEntry.status || 'In Stock ✅');
        pickedCount++;
        assignedAedNums.add(pickNum);
      } else {
        // Tier 1: check if an item on shelf is already marked "Picked For" this employee
        const pickedForMatch = shelfItems.find(si => {
          const num = String(si['AED #'] || si['AED'] || si['Item #'] || si['Item'] || Object.entries(si).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
          const pf = String(si['Picked For'] || '').trim().toLowerCase();
          return !assignedAedNums.has(num) && pf && pf.includes(it.assignedTo.toLowerCase());
        });
        if (pickedForMatch) {
          pickNum = String(pickedForMatch['AED #'] || pickedForMatch['AED'] || pickedForMatch['Item #'] || pickedForMatch['Item'] || Object.entries(pickedForMatch).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
          pickStatus = 'Ready For Delivery 🚚';
          isAlreadyPicked = true;
          isManualSelected = true;
          pickedCount++;
          assignedAedNums.add(pickNum);
        } else {
          const match = shelfItems.find(si => {
            const num = String(si['AED #'] || si['AED'] || si['Item #'] || si['Item'] || Object.entries(si).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
            return !assignedAedNums.has(num) && String(si['Model']) === String(it.model);
          });
          if (match) {
            pickNum = String(match['AED #'] || match['AED'] || match['Item #'] || match['Item'] || Object.entries(match).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
            pickStatus = 'In Stock ✅';
            pickedCount++;
            assignedAedNums.add(pickNum);
          }
        }
      }

      const rowData = [
        it.assignedTo, it.itemNum, it.model, it.padExp, it.daysLeft,
        pickNum, pickStatus, isAlreadyPicked, ''
      ];
      rawGrid.push(rowData);
      const rowObj = this.gridRowToObj(headers, rowData);
      if (isManualSelected || isAlreadyPicked) {
        rowObj._manualPick = true;
        rowObj.isManualPick = true;
      }
      swapRows.push(rowObj);
    });

    await this.db.replaceSwapTable(swapKey, rawGrid, headers, swapRows);
    return { swapCount: swapRows.length, pickedCount: pickedCount };
  }

  /**
   * Generates Ground Swaps (1-year test cycle)
   */
  async generateGroundSwaps() {
    const swapKey = 'ground_swaps';
    const invTable = this.db.getTable('grounds');
    if (!invTable || !invTable.rows) return { swapCount: 0, pickedCount: 0 };

    const today = new Date();
    const headers = [
      'Crew Lead / Employee', 'Serial #', 'Type', 'Size', 'KV', 'Length', 'Date Assigned', 'Change Out Date', 'Days Left', 'Pick List Serial #', 'Status', 'Picked', 'Date Changed'
    ];

    const rawGrid = [];
    const swapRows = [];
    let pickedCount = 0;

    const needingSwap = [];
    const shelfItems = [];

    invTable.rows.forEach(r => {
      const itemNum = String(r['Serial #'] || r['Ground #'] || r['Item #'] || Object.entries(r).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
      const status = String(r['Status'] || '').trim().toLowerCase();
      const chgOut = this.parseDate(r['Change Out Date']);
      const isNoDateOverdue = this.isNoDateOverdueRow(r);
      const assignedTo = String(r['Assigned To'] || '').trim();

      if (status === 'on shelf' || status === 'in stock' || status === 'available') {
        if (!isNoDateOverdue) shelfItems.push(r);
      } else if ((status === 'in service' || status === 'assigned') && assignedTo && (chgOut || isNoDateOverdue)) {
        const daysLeft = isNoDateOverdue ? -9999 : this.getDaysDifference(chgOut, today);
        if (daysLeft < 32) {
          needingSwap.push({
            itemNum: itemNum,
            type: r['Type'] || 'OH',
            size: r['Size'] || '',
            kv: r['KV'] || '',
            length: r['Length'] || '',
            dateAssigned: this.formatDate(r['Date Assigned']),
            changeOutDate: isNoDateOverdue ? 'OVERDUE (No Test Date)' : this.formatDate(chgOut),
            daysLeft: daysLeft < 0 ? 'OVERDUE' : daysLeft,
            daysDiff: daysLeft,
            assignedTo: assignedTo,
            status: r['Status'] || 'In Service'
          });
        }
      }
    });

    const manualPicks = this.preserveManualPickLists(swapKey);
    const assignedGroundNums = new Set();
    Object.values(manualPicks).forEach(mp => {
      if (mp && mp.pickListNum && mp.pickListNum !== '—' && mp.pickListNum !== '-') {
        assignedGroundNums.add(String(mp.pickListNum).trim());
      }
    });

    rawGrid.push(['Ground Swaps', '', '', '', '', '', '', '', '', '', '', '', '']);
    rawGrid.push(headers);

    needingSwap.forEach(it => {
      const manualPickKey = `${it.assignedTo.toLowerCase()}|${it.itemNum.toLowerCase()}`;
      const fallbackEntry = manualPicks[it.assignedTo.toLowerCase()];
      const manualEntry = manualPicks[manualPickKey] || (fallbackEntry && (!fallbackEntry.currentItemNum || String(fallbackEntry.currentItemNum).toLowerCase() === it.itemNum.toLowerCase()) ? fallbackEntry : null);
      let pickNum = '—';
      let pickStatus = 'Need to Purchase ❌';
      let isManualSelected = false;
      let isAlreadyPicked = false;

      if (manualEntry && manualEntry.pickListNum && manualEntry.pickListNum !== '—' && manualEntry.pickListNum !== '-') {
        pickNum = manualEntry.pickListNum;
        isManualSelected = true;
        isAlreadyPicked = Boolean(manualEntry.isPicked || String(manualEntry.status || '').toLowerCase().includes('ready for delivery'));
        pickStatus = isAlreadyPicked ? 'Ready For Delivery 🚚' : (manualEntry.status || 'In Stock ✅');
        pickedCount++;
        assignedGroundNums.add(pickNum);
      } else {
        // Tier 1: check if an item on shelf is already marked "Picked For" this employee
        const pickedForMatch = shelfItems.find(si => {
          const num = String(si['Serial #'] || si['Ground #'] || si['Item #'] || Object.entries(si).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
          const pf = String(si['Picked For'] || '').trim().toLowerCase();
          return !assignedGroundNums.has(num) && pf && pf.includes(it.assignedTo.toLowerCase());
        });
        if (pickedForMatch) {
          pickNum = String(pickedForMatch['Serial #'] || pickedForMatch['Ground #'] || pickedForMatch['Item #'] || Object.entries(pickedForMatch).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
          pickStatus = 'Ready For Delivery 🚚';
          isAlreadyPicked = true;
          isManualSelected = true;
          pickedCount++;
          assignedGroundNums.add(pickNum);
        } else {
          const match = shelfItems.find(si => {
            const num = String(si['Serial #'] || si['Ground #'] || si['Item #'] || Object.entries(si).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
            return !assignedGroundNums.has(num) && String(si['Type']) === String(it.type) && String(si['Size']) === String(it.size);
          });
          if (match) {
            pickNum = String(match['Serial #'] || match['Ground #'] || match['Item #'] || Object.entries(match).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
            pickStatus = 'In Stock ✅';
            pickedCount++;
            assignedGroundNums.add(pickNum);
          }
        }
      }

      const rowData = [
        it.assignedTo, it.itemNum, it.type, it.size, it.kv, it.length, it.dateAssigned, it.changeOutDate, it.daysLeft,
        pickNum, pickStatus, isAlreadyPicked, ''
      ];
      rawGrid.push(rowData);
      const rowObj = this.gridRowToObj(headers, rowData);
      if (isManualSelected || isAlreadyPicked) {
        rowObj._manualPick = true;
        rowObj.isManualPick = true;
      }
      swapRows.push(rowObj);
    });

    await this.db.replaceSwapTable(swapKey, rawGrid, headers, swapRows);
    return { swapCount: swapRows.length, pickedCount: pickedCount };
  }

  /**
   * Generates Hot Stick Swaps (2-year test cycle)
   */
  async generateHotStickSwaps() {
    const swapKey = 'hot_stick_swaps';
    const invTable = this.db.getTable('hot_sticks');
    if (!invTable || !invTable.rows) return { swapCount: 0, pickedCount: 0 };

    const today = new Date();
    const headers = [
      'Crew Lead / Employee', 'Current Item #', 'Type', 'Length', 'Date Assigned', 'Change Out Date', 'Days Left', 'Pick List Item #', 'Status', 'Picked', 'Date Changed'
    ];

    const rawGrid = [];
    const swapRows = [];
    let pickedCount = 0;

    const needingSwap = [];
    const shelfItems = [];

    invTable.rows.forEach(r => {
      const itemNum = String(r['Item #'] || r['Hot Stick #'] || r['Item'] || Object.entries(r).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
      const status = String(r['Status'] || '').trim().toLowerCase();
      const chgOut = this.parseDate(r['Change Out Date']);
      const isNoDateOverdue = this.isNoDateOverdueRow(r);
      const assignedTo = String(r['Assigned To'] || '').trim();

      if (status === 'on shelf' || status === 'in stock' || status === 'available') {
        if (!isNoDateOverdue) shelfItems.push(r);
      } else if ((status === 'in service' || status === 'assigned') && assignedTo && (chgOut || isNoDateOverdue)) {
        const daysLeft = isNoDateOverdue ? -9999 : this.getDaysDifference(chgOut, today);
        if (daysLeft < 32) {
          needingSwap.push({
            itemNum: itemNum,
            type: r['Type'] || '',
            length: r['Length'] || '',
            dateAssigned: this.formatDate(r['Date Assigned']),
            changeOutDate: isNoDateOverdue ? 'OVERDUE (No Test Date)' : this.formatDate(chgOut),
            daysLeft: daysLeft < 0 ? 'OVERDUE' : daysLeft,
            daysDiff: daysLeft,
            assignedTo: assignedTo,
            status: r['Status'] || 'In Service'
          });
        }
      }
    });

    const manualPicks = this.preserveManualPickLists(swapKey);
    const assignedHotStickNums = new Set();
    Object.values(manualPicks).forEach(mp => {
      if (mp && mp.pickListNum && mp.pickListNum !== '—' && mp.pickListNum !== '-') {
        assignedHotStickNums.add(String(mp.pickListNum).trim());
      }
    });

    rawGrid.push(['Hot Stick Swaps', '', '', '', '', '', '', '', '', '', '']);
    rawGrid.push(headers);

    needingSwap.forEach(it => {
      const manualPickKey = `${it.assignedTo.toLowerCase()}|${it.itemNum.toLowerCase()}`;
      const fallbackEntry = manualPicks[it.assignedTo.toLowerCase()];
      const manualEntry = manualPicks[manualPickKey] || (fallbackEntry && (!fallbackEntry.currentItemNum || String(fallbackEntry.currentItemNum).toLowerCase() === it.itemNum.toLowerCase()) ? fallbackEntry : null);
      let pickNum = '—';
      let pickStatus = 'Need to Purchase ❌';
      let isManualSelected = false;
      let isAlreadyPicked = false;

      if (manualEntry && manualEntry.pickListNum && manualEntry.pickListNum !== '—' && manualEntry.pickListNum !== '-') {
        pickNum = manualEntry.pickListNum;
        isManualSelected = true;
        isAlreadyPicked = Boolean(manualEntry.isPicked || String(manualEntry.status || '').toLowerCase().includes('ready for delivery'));
        pickStatus = isAlreadyPicked ? 'Ready For Delivery 🚚' : (manualEntry.status || 'In Stock ✅');
        pickedCount++;
        assignedHotStickNums.add(pickNum);
      } else {
        // Tier 1: check if an item on shelf is already marked "Picked For" this employee
        const pickedForMatch = shelfItems.find(si => {
          const num = String(si['Item #'] || si['Hot Stick #'] || si['Item'] || Object.entries(si).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
          const pf = String(si['Picked For'] || '').trim().toLowerCase();
          return !assignedHotStickNums.has(num) && pf && pf.includes(it.assignedTo.toLowerCase());
        });
        if (pickedForMatch) {
          pickNum = String(pickedForMatch['Item #'] || pickedForMatch['Hot Stick #'] || pickedForMatch['Item'] || Object.entries(pickedForMatch).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
          pickStatus = 'Ready For Delivery 🚚';
          isAlreadyPicked = true;
          isManualSelected = true;
          pickedCount++;
          assignedHotStickNums.add(pickNum);
        } else {
          const match = shelfItems.find(si => {
            const num = String(si['Item #'] || si['Hot Stick #'] || si['Item'] || Object.entries(si).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
            return !assignedHotStickNums.has(num) && String(si['Type']) === String(it.type) && String(si['Length']) === String(it.length);
          });
          if (match) {
            pickNum = String(match['Item #'] || match['Hot Stick #'] || match['Item'] || Object.entries(match).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
            pickStatus = 'In Stock ✅';
            pickedCount++;
            assignedHotStickNums.add(pickNum);
          }
        }
      }

      const rowData = [
        it.assignedTo, it.itemNum, it.type, it.length, it.dateAssigned, it.changeOutDate, it.daysLeft,
        pickNum, pickStatus, isAlreadyPicked, ''
      ];
      rawGrid.push(rowData);
      const rowObj = this.gridRowToObj(headers, rowData);
      if (isManualSelected || isAlreadyPicked) {
        rowObj._manualPick = true;
        rowObj.isManualPick = true;
      }
      swapRows.push(rowObj);
    });

    await this.db.replaceSwapTable(swapKey, rawGrid, headers, swapRows);
    return { swapCount: swapRows.length, pickedCount: pickedCount };
  }

  /**
   * Generates Fire Extinguisher Swaps (1-year annual test cycle + Needs Replacement / Missing)
   */
  async generateFireExtinguisherSwaps() {
    const swapKey = 'fire_extinguisher_swaps';
    const invTable = this.db.getTable('fire_extinguishers');
    if (!invTable || !invTable.rows) return { swapCount: 0, pickedCount: 0 };

    const today = new Date();
    const headers = [
      'Crew Lead / Foreman', 'Vehicle / Equipment #', 'Size', 'Location', 'Test Date', 'Change Out Date', 'Days Left', 'Status', 'Notes'
    ];

    const rawGrid = [];
    const swapRows = [];
    const needingSwap = [];

    invTable.rows.forEach(r => {
      const vehNum = String(r['Vehicle / Equipment #'] || r['Item #'] || Object.entries(r).find(([k]) => k !== '_rowIdx')?.[1] || '').trim();
      if (!vehNum) return;
      const status = String(r['Status'] || '').trim();
      const statusLower = status.toLowerCase();
      if (['on shelf', 'in stock', 'available', 'destroyed', 'retired', 'not repairable'].includes(statusLower)) return;

      const chgOut = this.parseDate(r['Change Out Date']);
      const isNoDateOverdue = this.isNoDateOverdueRow(r);
      const isFlaggedReplace = statusLower.includes('needs replacement') || statusLower === 'missing';
      const assignedTo = String(r['Assigned To'] || 'Unassigned Crew').trim();

      if (chgOut || isNoDateOverdue || isFlaggedReplace) {
        const daysLeft = (isNoDateOverdue || isFlaggedReplace) ? -9999 : this.getDaysDifference(chgOut, today);
        if (daysLeft < 32) {
          needingSwap.push({
            vehNum,
            size: r['Size'] || '10 lb ABC',
            location: r['Location'] || 'Helena',
            testDate: this.isMissingDateValue(r['Test Date']) ? 'None' : (this.formatDate(r['Test Date']) || String(r['Test Date'] || '')),
            changeOutDate: isNoDateOverdue ? 'OVERDUE (No Test Date)' : (chgOut ? this.formatDate(chgOut) : (isFlaggedReplace ? 'OVERDUE' : '')),
            daysLeft: daysLeft < 0 ? 'OVERDUE' : daysLeft,
            daysDiff: daysLeft,
            assignedTo,
            status: isFlaggedReplace ? status : (daysLeft < 0 ? 'OVERDUE — Annual Retest' : 'Due for Annual Retest'),
            notes: String(r['Notes'] || '').trim()
          });
        }
      }
    });

    needingSwap.sort((a, b) => a.daysDiff - b.daysDiff);

    rawGrid.push(['Fire Extinguisher Swaps', '', '', '', '', '', '', '', '']);
    rawGrid.push(headers);

    needingSwap.forEach(it => {
      const rowData = [
        it.assignedTo, it.vehNum, it.size, it.location, it.testDate, it.changeOutDate, it.daysLeft, it.status, it.notes
      ];
      rawGrid.push(rowData);
      swapRows.push(this.gridRowToObj(headers, rowData));
    });

    await this.db.replaceSwapTable(swapKey, rawGrid, headers, swapRows);
    return { swapCount: swapRows.length, pickedCount: 0 };
  }

  /**
   * Upgrades pick list items from "In Testing" / "Need to Purchase" to "On Shelf"
   */
  async upgradePickListItems() {
    let upgradesCount = 0;
    const swapConfigs = [
      { swapKey: 'glove_swaps', invKey: 'gloves', isGloves: true },
      { swapKey: 'sleeve_swaps', invKey: 'sleeves', isGloves: false }
    ];

    const parseClassNum = (c) => {
      if (c === undefined || c === null) return 0;
      const m = String(c).match(/\d+/);
      return m ? parseInt(m[0], 10) : 0;
    };

    for (const cfg of swapConfigs) {
      const swapTable = this.db.getTable(cfg.swapKey);
      const invTable = this.db.getTable(cfg.invKey);
      if (!swapTable || !invTable || !swapTable.rows || !invTable.rows) continue;

      let tableModified = false;
      const assignedPicks = new Set(swapTable.rows.map(r => String(r['Pick List Item #'] || '').trim()).filter(p => p && p !== '—'));

      swapTable.rows.forEach(r => {
        const status = String(r['Status'] || '').toLowerCase();
        const pickNum = String(r['Pick List Item #'] || '').trim();
        const isPicked = r['Picked'] === true || r['Picked'] === 'TRUE';
        if (isPicked || r['_manualPick']) return;

        // Skip previous employees, return to shelf items, lost items, and class reclaims
        const daysLeftVal = String(r['Days Left'] || '').toUpperCase();
        const isPrevEmp = status.includes('return to shelf') || status.includes('packed for testing') || status.includes('ready for test') || daysLeftVal.includes('PREV EMP') || r._location === 'PREVIOUS EMPLOYEE';
        if (isPrevEmp || status.includes('locate') || daysLeftVal.includes('LOST')) {
          if (r['Pick List Item #'] !== '—') {
            r['Pick List Item #'] = '—';
            if ('Pick List Glove #' in r) r['Pick List Glove #'] = '—';
            if ('Pick List Sleeve #' in r) r['Pick List Sleeve #'] = '—';
            this.syncRowToRawGrid(swapTable, r);
            tableModified = true;
          }
          return;
        }

        if (status.includes('in testing') || status.includes('need to purchase') || status.includes('ordered') || pickNum === '—') {
          const empSize = r['Size'];
          const currentItemNum = String(r[cfg.isGloves ? 'Current Glove #' : 'Current Sleeve #'] || r['Current Item #'] || '').trim();
          const currentInvItem = invTable.rows.find(it => {
            const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
            return itNum && itNum === currentItemNum;
          });
          const targetClassNum = currentInvItem ? parseClassNum(currentInvItem['Class'] || currentInvItem['Rubber Class']) : 0;

          // Find unused On Shelf item matching size and class
          const match = invTable.rows.find(it => {
            const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim();
            const itStat = String(it['Status'] || '').trim().toLowerCase();
            const itSize = String(it['Size'] || '').trim();
            const itClassNum = parseClassNum(it['Class'] || it['Rubber Class']);
            const pickedFor = String(it['Picked For'] || '').trim();

            const classMatch = targetClassNum === itClassNum;
            return itStat === 'on shelf' && itSize === String(empSize) && classMatch && !assignedPicks.has(itNum) && !pickedFor;
          });

          if (match) {
            const newPickNum = String(match['Item #'] || match['Glove'] || match['Sleeve'] || match['ESL ID'] || '').trim();
            r['Pick List Item #'] = newPickNum;
            if ('Pick List Glove #' in r) r['Pick List Glove #'] = newPickNum;
            if ('Pick List Sleeve #' in r) r['Pick List Sleeve #'] = newPickNum;
            r['Status'] = 'In Stock ✅';
            assignedPicks.add(newPickNum);
            this.syncRowToRawGrid(swapTable, r);
            tableModified = true;
            upgradesCount++;
          }
        }
      });

      if (tableModified) {
        await this.db.replaceSwapTable(cfg.swapKey, swapTable.rawGrid, swapTable.headers, swapTable.rows);
      }
    }

    return upgradesCount;
  }

  /**
   * Helper to sync in-memory row object changes back to rawGrid
   */
  syncRowToRawGrid(table, rowObj) {
    if (!table || !table.rawGrid || !table.headers || !rowObj) return;
    const rowIdx = rowObj._rowIdx || (table.rows ? table.rows.indexOf(rowObj) + 2 : null);
    if (rowIdx && table.rawGrid[rowIdx - 1]) {
      const gRow = table.rawGrid[rowIdx - 1];
      table.headers.forEach((h, cIdx) => {
        if (rowObj[h] !== undefined) gRow[cIdx] = rowObj[h];
      });
      return;
    }

    const targetEmp = String(rowObj['Employee'] || rowObj['Crew Lead / Employee'] || Object.values(rowObj)[0] || '').trim();
    const targetCur = String(rowObj['Current Glove #'] || rowObj['Current Sleeve #'] || rowObj['Current Blanket #'] || rowObj['Current MACK #'] || rowObj['Current Item #'] || rowObj['Serial #'] || '').trim();
    const targetPick = String(rowObj['Pick List Item #'] || rowObj['Pick List Glove #'] || rowObj['Pick List Sleeve #'] || rowObj['Pick List Blanket #'] || rowObj['Pick List MACK #'] || '').trim();
    if (!targetEmp && !targetCur) return;

    for (let i = 1; i < table.rawGrid.length; i++) {
      const gRow = table.rawGrid[i];
      const gEmp = String(gRow[0] || '').trim();
      const gCur = String(gRow[1] || '').trim();
      const gPick = String(gRow[6] || gRow[8] || '').trim();
      const matchesEmpAndItem = targetEmp && gEmp === targetEmp && (
        (targetCur && gCur === targetCur) ||
        (!targetCur && !gCur && (!targetPick || gPick === targetPick))
      );
      if (matchesEmpAndItem || (targetCur && gCur === targetCur && !targetEmp)) {
        table.headers.forEach((h, colIdx) => {
          if (rowObj[h] !== undefined) {
            gRow[colIdx] = rowObj[h];
          }
        });
        break;
      }
    }
  }

  /**
   * Resolves both table.rows object and table.rawGrid array by 0-based grid index without cross-row collisions.
   */
  _resolveSwapRowByGridIndex(swapTable, idx) {
    let gridRow = null;
    let row = null;
    if (swapTable && swapTable.rawGrid && swapTable.rawGrid[idx]) {
      gridRow = swapTable.rawGrid[idx];
      const empNameInGrid = String(gridRow[0] || '').trim().toLowerCase();
      const curItemInGrid = String(gridRow[1] || '').trim().toLowerCase();
      const pickInGrid = String(gridRow[6] || gridRow[8] || '').trim().toLowerCase();
      if (swapTable.rows) {
        row = swapTable.rows.find(r => r._rowIdx === idx + 1) ||
          swapTable.rows.find(r => {
            const rEmp = String(r['Employee'] || r['Crew Lead / Employee'] || '').trim().toLowerCase();
            if (rEmp !== empNameInGrid) return false;
            const rCur = String(r['Current Glove #'] || r['Current Sleeve #'] || r['Current Blanket #'] || r['Current MACK #'] || r['Current Item #'] || r['Serial #'] || '').trim().toLowerCase();
            const rPick = String(r['Pick List Item #'] || r['Pick List Glove #'] || r['Pick List Sleeve #'] || r['Pick List Blanket #'] || r['Pick List MACK #'] || r['Pick List'] || '').trim().toLowerCase();
            if (curItemInGrid) return rCur === curItemInGrid;
            return (!rCur || rCur === '—' || rCur === '-') && (!pickInGrid || rPick === pickInGrid);
          }) ||
          swapTable.rows.find(r =>
            String(r['Employee'] || r['Crew Lead / Employee'] || '').trim().toLowerCase() === empNameInGrid
          );
      }
    }
    if (!row && swapTable && swapTable.rows && swapTable.rows[idx]) {
      row = swapTable.rows[idx];
    }
    return { row, gridRow };
  }

  /**
   * Handles Stage 1 / Stage 2 / Stage 5 Picked Checkbox Toggles
   */
  async handlePickCheckboxToggle(swapSheetKey, rowIdxOrObj, isChecked) {
    const swapTable = this.db.getTable(swapSheetKey);
    if (!swapTable) return;

    let row = null;
    let gridRow = null;

    if (typeof rowIdxOrObj === 'number') {
      ({ row, gridRow } = this._resolveSwapRowByGridIndex(swapTable, rowIdxOrObj));
    } else if (typeof rowIdxOrObj === 'object') {
      row = rowIdxOrObj;
    }

    if (!row && !gridRow) return;

    const pickNum = String(
      (row && (row['Pick List Item #'] || row['Pick List Glove #'] || row['Pick List Sleeve #'] || row['Pick List Blanket #'] || row['Pick List MACK #'] || row['Pick List'])) ||
      (gridRow && gridRow[6]) || ''
    ).trim();

    const empName = String(
      (row && (row['Employee'] || row['Crew Lead / Employee'])) ||
      (gridRow && gridRow[0]) || ''
    ).trim();

    const oldItemNum = String(
      (row && (row['Current Glove #'] || row['Current Sleeve #'] || row['Current Blanket #'] || row['Current MACK #'] || row['Current HV Tester #'] || row['Current Phasing Set #'] || row['Current AED #'] || row['Current Item #'] || row['Serial #'])) ||
      (gridRow && gridRow[1]) || ''
    ).trim();

    const isReclaimOnly = !pickNum || pickNum === '—' || pickNum === '-';

    const invMap = {
      'glove_swaps': 'gloves',
      'sleeve_swaps': 'sleeves',
      'blanket_swaps': 'blankets',
      'mack_swaps': 'macks',
      'hv_tester_swaps': 'hv_testers',
      'phasing_set_swaps': 'phasing_sets',
      'aed_swaps': 'aed',
      'ground_swaps': 'grounds',
      'hot_stick_swaps': 'hot_sticks'
    };
    const invKey = invMap[swapSheetKey];
    const invTable = this.db.getTable(invKey);
    if (!invTable || !invTable.rows) return;

    if (isReclaimOnly) {
      // Previous Employee / Reclaim-only row (no pick replacement item)
      const oldRow = oldItemNum && oldItemNum !== '—' ? invTable.rows.find(it => {
        const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['Blanket'] || it['MACK'] || it['Serial #'] || it['ESL ID'] || Object.values(it)[0] || '').trim();
        return itNum === oldItemNum;
      }) : null;

      if (!oldRow) return;
      const todayFormatted = this.formatDate(new Date());

      if (isChecked) {
        if (row) {
          row['Picked'] = true;
          row['Status'] = 'Ready For Delivery 🚚';
        }
        if (gridRow) {
          gridRow[7] = 'Ready For Delivery 🚚';
          gridRow[8] = 'TRUE';
        }
        this.db.saveManualPick(swapSheetKey, empName, oldItemNum, '—', 'Ready For Delivery 🚚', true);
        oldRow['Location'] = "Cody's Truck";
        oldRow['Status'] = 'Ready For Test';
        oldRow['Assigned To'] = 'Packed For Testing';
        oldRow['Date Assigned'] = todayFormatted;
        oldRow['Picked For'] = `${empName} reclaim`;
        this.syncRowToRawGrid(invTable, oldRow);
        const invSheetName = (invTable && invTable.name) ? invTable.name : (this.db.getSheetNameForTableKey(invKey) || invKey);
        await this.db.recordItemHistoryEvent(invSheetName, oldRow, `Packed For Testing (Reclaim from ${empName})`);
        await this.queueRowMutations(invKey, oldRow, ['Location', 'Status', 'Assigned To', 'Date Assigned', 'Picked For', 'Change Out Date']);
      } else {
        if (row) {
          row['Picked'] = false;
          row['Status'] = 'Return to Shelf';
        }
        if (gridRow) {
          gridRow[7] = 'Return to Shelf';
          gridRow[8] = 'FALSE';
        }
        this.db.saveManualPick(swapSheetKey, empName, oldItemNum, '—', 'Return to Shelf', false);
        oldRow['Location'] = 'Previous Employee';
        oldRow['Status'] = 'Assigned';
        oldRow['Assigned To'] = empName;
        oldRow['Picked For'] = '';
        this.syncRowToRawGrid(invTable, oldRow);
        await this.queueRowMutations(invKey, oldRow, ['Location', 'Status', 'Assigned To', 'Picked For']);
      }

      if (window.sheetNavigator) window.sheetNavigator.renderActiveView();
      return;
    }

    const invRow = invTable.rows.find(it => {
      const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['Blanket'] || it['MACK'] || it['Serial #'] || it['ESL ID'] || Object.values(it)[0] || '').trim();
      return itNum === pickNum;
    });

    const todayFormatted = this.formatDate(new Date());
    const todayIso = this.formatDateIso(new Date());

    if (isChecked) {
      // Stage 2: Check Picked -> Move to Cody's Truck / Ready For Delivery
      if (row) {
        row['Picked'] = true;
        row['Status'] = 'Ready For Delivery 🚚';
        row['Pick List Item #'] = pickNum;
        ['Pick List Glove #', 'Pick List Sleeve #', 'Pick List Blanket #', 'Pick List MACK #', 'Pick List HV Tester #', 'Pick List Phasing Set #', 'Pick List AED #', 'Pick List Serial #'].forEach(k => {
          if (k in row) row[k] = pickNum;
        });
      }
      if (gridRow) {
        gridRow[7] = 'Ready For Delivery 🚚';
        gridRow[8] = 'TRUE';
      }
      this.db.saveManualPick(swapSheetKey, empName, oldItemNum, pickNum, 'Ready For Delivery 🚚', true);

      if (invRow) {
        invRow['Location'] = "Cody's Truck";
        invRow['Status'] = 'Ready For Delivery';
        invRow['Assigned To'] = 'Packed For Delivery';
        invRow['Date Assigned'] = todayFormatted;
        invRow['Picked For'] = `${empName} Picked On ${todayIso}`;

        this.syncRowToRawGrid(invTable, invRow);
        const invSheetName = (invTable && invTable.name) ? invTable.name : (this.db.getSheetNameForTableKey(invKey) || invKey);
        await this.db.recordItemHistoryEvent(invSheetName, invRow, `Packed For Delivery (${empName})`);
        await this.queueRowMutations(invKey, invRow, ['Location', 'Status', 'Assigned To', 'Date Assigned', 'Picked For']);
      }

      if (window.tripPlanner && typeof window.tripPlanner.syncScheduledSwapPickItem === 'function') {
        window.tripPlanner.syncScheduledSwapPickItem(swapSheetKey, empName, oldItemNum, '', pickNum, 'Ready For Delivery 🚚');
      }
    } else {
      // Uncheck Picked -> Revert to On Shelf
      const isNeedsEquipRow = !oldItemNum || oldItemNum === '—' || oldItemNum === '-';
      const uncheckStatus = isNeedsEquipRow ? 'Needs Equipment' : 'In Stock ✅';
      if (row) {
        row['Picked'] = false;
        row['Status'] = uncheckStatus;
      }
      if (gridRow) {
        gridRow[7] = uncheckStatus;
        gridRow[8] = 'FALSE';
      }

      // If unchecking a New Assignment row for an employee who already holds an active item in the same rubber class,
      // clear manualPicks instead of preserving a stale New Assignment override.
      let empAlreadyHasSameClass = false;
      if (isNeedsEquipRow && invRow && (invKey === 'gloves' || invKey === 'sleeves') && invTable && Array.isArray(invTable.rows)) {
        const parseCls = (c) => {
          const m = String(c ?? '').match(/\d+/);
          return m ? parseInt(m[0], 10) : null;
        };
        const targetCls = parseCls(invRow['Class'] || invRow['Rubber Class']);
        const empL = empName.toLowerCase();
        if (targetCls !== null && empL) {
          empAlreadyHasSameClass = invTable.rows.some(it => {
            if (parseCls(it['Class'] || it['Rubber Class']) !== targetCls) return false;
            const stL = String(it['Status'] || '').trim().toLowerCase();
            if (['on shelf', 'available', 'in stock', 'in testing', 'packed for testing', 'ready for test', 'packed for delivery', 'ready for delivery', 'lost', 'destroyed', 'failed rubber', 'not repairable', 'retired', 'out of service'].includes(stL)) {
              return false;
            }
            const asgL = String(it['Assigned To'] || '').trim().toLowerCase();
            return asgL === empL || (typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function' && window.employeeResolver.areSameEmployee(asgL, empName));
          });
        }
      }
      if (empAlreadyHasSameClass && typeof this.db.clearManualPick === 'function') {
        this.db.clearManualPick(swapSheetKey, empName, '');
      } else {
        this.db.saveManualPick(swapSheetKey, empName, oldItemNum, pickNum, uncheckStatus, false);
      }

      if (window.tripPlanner && typeof window.tripPlanner.removeUnpickedScheduledSwap === 'function') {
        window.tripPlanner.removeUnpickedScheduledSwap(swapSheetKey, empName, oldItemNum, pickNum);
      }

      if (invRow) {
        invRow['Location'] = 'Helena';
        invRow['Status'] = 'On Shelf';
        invRow['Assigned To'] = 'On Shelf';
        invRow['Picked For'] = '';

        // Check history table first for the exact date this item was placed on shelf / tested
        const histKey = `${invKey}_history`;
        const histTable = this.db.getTable(histKey);
        let shelfDateFromHistory = null;

        if (histTable && histTable.rows) {
          const itemHistRows = histTable.rows.filter(r => {
            const itNum = String(r['Item #'] || r['Item'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['Serial #'] || '').trim();
            return itNum === pickNum;
          });

          if (itemHistRows.length > 0) {
            const sortedHist = [...itemHistRows].sort((a, b) => {
              const dA = this.parseDate(a['Date Assigned'] || a['Date'] || Object.values(a)[0]);
              const dB = this.parseDate(b['Date Assigned'] || b['Date'] || Object.values(b)[0]);
              return (dA ? dA.getTime() : 0) - (dB ? dB.getTime() : 0);
            });

            // Find the most recent shelf / purchase / testing return history entry
            for (let i = sortedHist.length - 1; i >= 0; i--) {
              const hRow = sortedHist[i];
              const hAssigned = String(hRow['Assigned To'] || '').trim().toLowerCase();
              const hNotes = String(hRow['Notes'] || '').trim().toLowerCase();
              if (!hAssigned.includes('packed for delivery') && !hNotes.includes('packed for delivery')) {
                shelfDateFromHistory = hRow['Date Assigned'] || hRow['Date'] || Object.values(hRow)[0];
                break;
              }
            }
          }
        }

        // Priority order for Date Assigned when returning to shelf:
        // 1. History sheet recorded shelf / test date
        // 2. Item Test Date (e.g. 04/30/2026 for Glove 221)
        // 3. Saved Stage 1 Pick Date
        // 4. Existing Date Assigned
        const rawOrigDate = shelfDateFromHistory || invRow['Test Date'] || (row && row['Stage 1 Pick Date']) || invRow['Date Assigned'] || todayFormatted;
        const origDateAssigned = this.formatDate(rawOrigDate);
        invRow['Date Assigned'] = origDateAssigned;

        // Recalculate shelf change out date (1-year interval from test date or date assigned)
        const tDateObj = this.parseDate(invRow['Test Date']) || this.parseDate(origDateAssigned);
        if (tDateObj) {
          const chgOut = new Date(tDateObj);
          chgOut.setFullYear(chgOut.getFullYear() + 1);
          invRow['Change Out Date'] = this.formatDate(chgOut);
        }

        this.syncRowToRawGrid(invTable, invRow);

        // Remove the temporary "Packed For Delivery" history record to keep history clean on uncheck
        await this.db.deleteHistoryRow(histKey, r => {
          const itNum = String(r['Item #'] || r['Item'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['Serial #'] || '').trim();
          const assignedTo = String(r['Assigned To'] || '').trim();
          const notes = String(r['Notes'] || '').trim();
          return itNum === pickNum && (assignedTo.includes('Packed For Delivery') || notes.includes('Packed For Delivery'));
        });

        await this.queueRowMutations(invKey, invRow, ['Location', 'Status', 'Assigned To', 'Date Assigned', 'Picked For', 'Change Out Date']);
      }
    }

    if (window.sheetNavigator) window.sheetNavigator.renderActiveView();
    if (window.tripPlanner && typeof window.tripPlanner.renderPickedSwapsList === 'function') {
      window.tripPlanner.renderPickedSwapsList();
    }
    if (window.ppeTrackingEngine) {
      window.ppeTrackingEngine.compileAuditData();
      window.ppeTrackingEngine.updateToolbarBadge();
      const ppeModal = document.getElementById('rubber-ppe-tracking-modal');
      const ppeBody = document.getElementById('rubber-ppe-modal-body');
      if (ppeModal && ppeModal.classList.contains('active') && ppeBody) {
        window.ppeTrackingEngine.renderModalContent(ppeBody);
      }
    }
  }

  /**
   * Stage 3 & Stage 4: Handles Date Changed entry (Stage 3) and Date Changed removal (Stage 4)
   */
  async handleDateChangedEdit(swapSheetKey, rowIdxOrObj, dateVal, fallbackEmpName = null, fallbackCurrentItem = null) {
    const swapTable = this.db.getTable(swapSheetKey);
    if (!swapTable) return;

    let row = null;
    let gridRow = null;

    if (typeof rowIdxOrObj === 'number') {
      ({ row, gridRow } = this._resolveSwapRowByGridIndex(swapTable, rowIdxOrObj));
    } else if (typeof rowIdxOrObj === 'object') {
      row = rowIdxOrObj;
    }

    // Fallback: If row/gridRow was not found by index, look up by employee name & item number
    const targetEmpClean = String(fallbackEmpName || (typeof rowIdxOrObj === 'string' ? rowIdxOrObj : '')).trim().toLowerCase();
    const targetItmClean = String(fallbackCurrentItem || '').trim().toLowerCase();
    if (!row && !gridRow && targetEmpClean) {
      if (swapTable.rows) {
        row = swapTable.rows.find(r => {
          const emp = String(r['Employee'] || r['Crew Lead / Employee'] || '').trim().toLowerCase();
          const matchEmp = emp === targetEmpClean || (window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function' && window.employeeResolver.areSameEmployee(emp, targetEmpClean));
          if (!matchEmp) return false;
          const itm = String(r['Current Glove #'] || r['Current Sleeve #'] || r['Current Blanket #'] || r['Current Item #'] || r['Serial #'] || '').trim().toLowerCase();
          if (!targetItmClean) return !itm || itm === '—' || itm === '-';
          return itm === targetItmClean;
        }) || swapTable.rows.find(r => {
          const emp = String(r['Employee'] || r['Crew Lead / Employee'] || '').trim().toLowerCase();
          return emp === targetEmpClean || (window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function' && window.employeeResolver.areSameEmployee(emp, targetEmpClean));
        });
      }
      if (!gridRow && swapTable.rawGrid) {
        gridRow = swapTable.rawGrid.find((gr, gIdx) => {
          if (gIdx === 0 || !Array.isArray(gr)) return false;
          const emp = String(gr[0] || '').trim().toLowerCase();
          const matchEmp = emp === targetEmpClean || (window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function' && window.employeeResolver.areSameEmployee(emp, targetEmpClean));
          if (!matchEmp) return false;
          const itm = String(gr[1] || '').trim().toLowerCase();
          if (!targetItmClean) return !itm || itm === '—' || itm === '-';
          return itm === targetItmClean;
        }) || swapTable.rawGrid.find((gr, gIdx) => {
          if (gIdx === 0 || !Array.isArray(gr)) return false;
          const emp = String(gr[0] || '').trim().toLowerCase();
          return emp === targetEmpClean || (window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function' && window.employeeResolver.areSameEmployee(emp, targetEmpClean));
        });
      }
    }

    // Extract item and employee identifiers
    const pickNum = String(
      (row && (row['Pick List Item #'] || row['Pick List Glove #'] || row['Pick List Sleeve #'] || row['Pick List Blanket #'] || row['Pick List MACK #'] || row['Pick List HV Tester #'] || row['Pick List Phasing Set #'] || row['Pick List AED #'] || row['Pick List Serial #'] || row['Pick List'])) ||
      (gridRow && gridRow[6]) || ''
    ).trim();

    const oldItemNum = String(
      (row && (row['Current Glove #'] || row['Current Sleeve #'] || row['Current Blanket #'] || row['Current MACK #'] || row['Current HV Tester #'] || row['Current Phasing Set #'] || row['Current AED #'] || row['Current Item #'] || row['Serial #'])) ||
      (gridRow && gridRow[1]) || fallbackCurrentItem || ''
    ).trim();

    const empName = String(
      (row && (row['Employee'] || row['Crew Lead / Employee'])) ||
      (gridRow && gridRow[0]) || fallbackEmpName || (typeof rowIdxOrObj === 'string' ? rowIdxOrObj : '') || ''
    ).trim();

    const invMap = {
      'glove_swaps': 'gloves',
      'sleeve_swaps': 'sleeves',
      'blanket_swaps': 'blankets',
      'mack_swaps': 'macks',
      'hv_tester_swaps': 'hv_testers',
      'phasing_set_swaps': 'phasing_sets',
      'aed_swaps': 'aed',
      'ground_swaps': 'grounds',
      'hot_stick_swaps': 'hot_sticks'
    };
    const invKey = invMap[swapSheetKey];
    const invTable = this.db.getTable(invKey);
    if (!invTable || !invTable.rows) return;

    const isReclaimOnly = !pickNum || pickNum === '—' || pickNum === '-';

    // If neither swap sheet row nor gridRow exists and this is NOT a reclaim with a known old item, abort
    if (!row && !gridRow && (!isReclaimOnly || !oldItemNum)) return;

    const oldRow = oldItemNum && oldItemNum !== '—' ? invTable.rows.find(it => {
      const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['Blanket'] || it['MACK'] || it['Serial #'] || it['ESL ID'] || Object.values(it)[0] || '').trim();
      return itNum === oldItemNum;
    }) : null;

    if (isReclaimOnly) {
      if (!oldRow) return;
      if (dateVal) {
        const dateFormatted = this.formatDate(dateVal);
        if (row) {
          row['Date Changed'] = dateFormatted;
          row['Status'] = 'Delivered ✅';
          this.syncRowToRawGrid(swapTable, row);
          await this.queueRowMutations(swapSheetKey, row, ['Date Changed', 'Status', 'Days Left']);
        }
        if (gridRow) {
          gridRow[7] = 'Delivered ✅';
          gridRow[9] = dateFormatted;
          if (!row && swapTable) {
            const gridIdx = swapTable.rawGrid ? swapTable.rawGrid.indexOf(gridRow) : -1;
            if (gridIdx > 0 && typeof this.db.addMutation === 'function') {
              const sheetName = swapTable.name || this.db.getSheetNameForTableKey(swapSheetKey) || swapSheetKey;
              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: sheetName,
                row: gridIdx + 1,
                col: 8,
                header: 'Status',
                itemIdentifier: oldItemNum,
                value: 'Delivered ✅'
              });
              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: sheetName,
                row: gridIdx + 1,
                col: 10,
                header: 'Date Changed',
                itemIdentifier: oldItemNum,
                value: dateFormatted
              });
            }
          }
        }
        oldRow['Location'] = "Cody's Truck";
        oldRow['Status'] = 'Ready For Test';
        oldRow['Assigned To'] = 'Packed For Testing';
        oldRow['Date Assigned'] = dateFormatted;
        oldRow['Change Out Date'] = 'N/A';
        oldRow['Picked For'] = '';
        this.syncRowToRawGrid(invTable, oldRow);
        const invSheetName = (invTable && invTable.name) ? invTable.name : (this.db.getSheetNameForTableKey(invKey) || invKey);
        await this.db.recordItemHistoryEvent(invSheetName, oldRow, `Reclaimed from ${empName} (Packed For Testing)`);
        await this.queueRowMutations(invKey, oldRow, ['Location', 'Status', 'Assigned To', 'Date Assigned', 'Picked For', 'Change Out Date']);
      } else {
        if (row) {
          row['Date Changed'] = '';
          row['Status'] = 'Ready For Delivery 🚚';
          this.syncRowToRawGrid(swapTable, row);
          await this.queueRowMutations(swapSheetKey, row, ['Date Changed', 'Status', 'Days Left']);
        }
        if (gridRow) {
          gridRow[7] = 'Ready For Delivery 🚚';
          gridRow[9] = '';
          if (!row && swapTable) {
            const gridIdx = swapTable.rawGrid ? swapTable.rawGrid.indexOf(gridRow) : -1;
            if (gridIdx > 0 && typeof this.db.addMutation === 'function') {
              const sheetName = swapTable.name || this.db.getSheetNameForTableKey(swapSheetKey) || swapSheetKey;
              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: sheetName,
                row: gridIdx + 1,
                col: 8,
                header: 'Status',
                itemIdentifier: oldItemNum,
                value: 'Ready For Delivery 🚚'
              });
              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: sheetName,
                row: gridIdx + 1,
                col: 10,
                header: 'Date Changed',
                itemIdentifier: oldItemNum,
                value: ''
              });
            }
          }
        }
      }
      if (this.db && typeof this.db.persistSnapshot === 'function' && this.db.snapshot) {
        await this.db.persistSnapshot(this.db.snapshot);
      }
      if (this.db && typeof this.db.notify === 'function') {
        this.db.notify();
      }
      if (window.sheetNavigator) window.sheetNavigator.renderActiveView();
      return;
    }

    const empTable = this.db.getTable('employees');
    let empLoc = 'Helena';
    if (empTable && empTable.rows) {
      const empLower = empName.toLowerCase();
      const empMatch = empTable.rows.find(e => {
        const cName = String(e['Name'] || e['Employee Name'] || Object.values(e)[0] || '').trim().toLowerCase();
        if (cName === empLower) return true;
        let altRaw = '';
        for (const [k, v] of Object.entries(e)) {
          if (/^(alt(ernat(e|ive))?(\s*names?)?|also\s*known\s*as|aka|aliases?)$/i.test(k.trim())) {
            altRaw = String(v || '').trim();
            if (altRaw) break;
          }
        }
        if (!altRaw) altRaw = String(e['Alternate Names'] || e['Alternative names'] || e['Alt Names'] || '').trim();
        if (altRaw) {
          const alts = altRaw.split(/[;,/|]+/).map(s => s.trim().toLowerCase());
          if (alts.includes(empLower)) return true;
        }
        return false;
      });
      if (empMatch) empLoc = String(empMatch['Location'] || 'Helena').trim();
    }

    const newRow = invTable.rows.find(it => {
      const itNum = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['Blanket'] || it['MACK'] || it['Serial #'] || it['ESL ID'] || Object.values(it)[0] || '').trim();
      return itNum === pickNum;
    });

    const histKey = `${invKey}_history`;

    if (dateVal) {
      // STAGE 3: Date Changed entered -> Complete the swap
      const dateFormatted = this.formatDate(dateVal);
      if (row) {
        row['Date Changed'] = dateFormatted;
        row['Status'] = 'Delivered ✅';
      }
      if (gridRow) {
        gridRow[7] = 'Delivered ✅';
        gridRow[9] = dateFormatted;
      }

      // 1. Reassign Old Item -> Cody's Truck / Ready For Test / Packed For Testing
      if (oldRow) {
        oldRow['Location'] = "Cody's Truck";
        oldRow['Status'] = 'Ready For Test';
        oldRow['Assigned To'] = 'Packed For Testing';
        oldRow['Date Assigned'] = dateFormatted;
        oldRow['Picked For'] = '';
        this.syncRowToRawGrid(invTable, oldRow);
        const invSheetName = (invTable && invTable.name) ? invTable.name : (this.db.getSheetNameForTableKey(invKey) || invKey);
        await this.db.recordItemHistoryEvent(invSheetName, oldRow, `Returned from ${empName} (Swap Completed)`);
        await this.queueRowMutations(invKey, oldRow, ['Location', 'Status', 'Assigned To', 'Date Assigned', 'Picked For', 'Change Out Date']);
      }

      // 2. Assign New Replacement Item -> Employee / Assigned / Active Location
      if (newRow) {
        newRow['Location'] = empLoc;
        newRow['Status'] = 'Assigned';
        newRow['Assigned To'] = empName;
        newRow['Date Assigned'] = dateFormatted;
        newRow['Picked For'] = ''; // Clear Picked For completely!

        // Recalculate Change Out Date (+3 months for gloves, +12 months for sleeves)
        const dObj = this.parseDate(dateFormatted);
        if (dObj) {
          const nextDate = new Date(dObj);
          const intervalMonths = invKey.includes('sleeve') || invKey.includes('blanket') || invKey.includes('mack') ? 12 : 3;
          nextDate.setMonth(nextDate.getMonth() + intervalMonths);
          newRow['Change Out Date'] = this.formatDate(nextDate);
        }

        this.syncRowToRawGrid(invTable, newRow);

        // Remove the temporary Stage 2 "Packed For Delivery" history record for this replacement item
        await this.db.deleteHistoryRow(histKey, r => {
          const itNum = String(r['Item #'] || r['Item'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['Serial #'] || '').trim();
          const assignedTo = String(r['Assigned To'] || '').trim();
          const notes = String(r['Notes'] || '').trim();
          return itNum === pickNum && (assignedTo.includes('Packed For Delivery') || notes.includes('Packed For Delivery'));
        });

        const invSheetName = (invTable && invTable.name) ? invTable.name : (this.db.getSheetNameForTableKey(invKey) || invKey);
        await this.db.recordItemHistoryEvent(invSheetName, newRow, `Assigned to ${empName}`);
        await this.queueRowMutations(invKey, newRow, ['Location', 'Status', 'Assigned To', 'Date Assigned', 'Picked For', 'Change Out Date']);
      }

      if (row) {
        this.syncRowToRawGrid(swapTable, row);
        await this.queueRowMutations(swapSheetKey, row, ['Date Changed', 'Status', 'Days Left']);
      }
      if (typeof this.db.saveManualPick === 'function' && pickNum) {
        this.db.saveManualPick(swapSheetKey, empName, oldItemNum, pickNum, 'Delivered ✅', false, dateFormatted);
      }

      // Auto-update Trip Planner scheduledSwaps if present (mark as completed instead of deleting)
      if (typeof window !== 'undefined' && window.tripPlanner && window.tripPlanner.scheduledSwaps) {
        const targetEmp = (empName || '').trim().toLowerCase();
        const targetOld = (oldItemNum || '').trim().toLowerCase();
        const targetPick = (pickNum || '').trim().toLowerCase();
        const sheetPrefix = `${String(swapSheetKey || '').toLowerCase()}|`;
        let changed = false;
        Object.keys(window.tripPlanner.scheduledSwaps).forEach(k => {
          const kLower = k.toLowerCase();
          const sheetMatches = !sheetPrefix || kLower.startsWith(sheetPrefix) || !kLower.includes('_swaps|');
          const itemMatches = targetOld ? kLower.includes(targetOld) : (targetPick ? kLower.includes(targetPick) : true);
          if (sheetMatches && kLower.includes(targetEmp) && itemMatches) {
            if (typeof window.tripPlanner.scheduledSwaps[k] === 'object') {
              window.tripPlanner.scheduledSwaps[k].completed = true;
              window.tripPlanner.scheduledSwaps[k].completedDate = dateFormatted;
              changed = true;
            }
          }
        });
        if (changed) {
          window.tripPlanner.saveScheduledSwaps();
          if (typeof window.tripPlanner.renderPlanner === 'function') {
            window.tripPlanner.renderPlanner();
          }
        }
      }
    } else {
      // STAGE 4: Date Changed removed -> Revert to Stage 2 (Ready For Delivery)
      if (row) {
        row['Date Changed'] = '';
        row['Status'] = 'Ready For Delivery 🚚';
      }
      if (gridRow) {
        gridRow[7] = 'Ready For Delivery 🚚';
        gridRow[9] = '';
      }

      // 1. Revert Replacement Item -> Cody's Truck / Ready For Delivery
      if (newRow) {
        const revertIso = this.formatDateIso(new Date());
        newRow['Location'] = "Cody's Truck";
        newRow['Status'] = 'Ready For Delivery';
        newRow['Assigned To'] = 'Packed For Delivery';
        newRow['Date Assigned'] = this.formatDate(new Date());
        newRow['Picked For'] = `${empName} Picked On ${revertIso}`; // Restore Picked For!
        newRow['Change Out Date'] = 'N/A';

        this.syncRowToRawGrid(invTable, newRow);

        // Remove the "Assigned to [Emp]" history record created during Stage 3
        await this.db.deleteHistoryRow(histKey, r => {
          const itNum = String(r['Item #'] || r['Item'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['Serial #'] || '').trim();
          const assignedTo = String(r['Assigned To'] || '').trim();
          const notes = String(r['Notes'] || '').trim();
          return itNum === pickNum && (assignedTo === empName || notes.includes(`Assigned to ${empName}`));
        });

        // Re-record Stage 2 "Packed For Delivery" history entry
        const invSheetName = (invTable && invTable.name) ? invTable.name : (this.db.getSheetNameForTableKey(invKey) || invKey);
        await this.db.recordItemHistoryEvent(invSheetName, newRow, `Packed For Delivery (${empName})`);
        await this.queueRowMutations(invKey, newRow, ['Location', 'Status', 'Assigned To', 'Date Assigned', 'Picked For', 'Change Out Date']);
      }

      // 2. Revert Old Item -> Employee / Assigned
      if (oldRow) {
        oldRow['Location'] = empLoc;
        oldRow['Status'] = 'Assigned';
        oldRow['Assigned To'] = empName;
        oldRow['Picked For'] = '';

        this.syncRowToRawGrid(invTable, oldRow);

        // Remove the "Returned from [Emp]" history record created during Stage 3
        await this.db.deleteHistoryRow(histKey, r => {
          const itNum = String(r['Item #'] || r['Item'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['Serial #'] || '').trim();
          const assignedTo = String(r['Assigned To'] || '').trim();
          const notes = String(r['Notes'] || '').trim();
          return itNum === oldItemNum && (assignedTo.includes('Packed For Testing') || notes.includes(`Returned from ${empName}`));
        });

        await this.queueRowMutations(invKey, oldRow, ['Location', 'Status', 'Assigned To', 'Picked For']);
      }

      if (row) {
        this.syncRowToRawGrid(swapTable, row);
        await this.queueRowMutations(swapSheetKey, row, ['Date Changed', 'Status', 'Days Left']);
      }
      if (typeof this.db.saveManualPick === 'function' && pickNum) {
        this.db.saveManualPick(swapSheetKey, empName, oldItemNum, pickNum, 'Ready For Delivery 🚚', true, '');
      }

      // Revert Trip Planner scheduledSwaps if present back to pending
      if (typeof window !== 'undefined' && window.tripPlanner && window.tripPlanner.scheduledSwaps) {
        const targetEmp = (empName || '').trim().toLowerCase();
        const targetOld = (oldItemNum || '').trim().toLowerCase();
        const targetPick = (pickNum || '').trim().toLowerCase();
        const sheetPrefix = `${String(swapSheetKey || '').toLowerCase()}|`;
        let changed = false;
        Object.keys(window.tripPlanner.scheduledSwaps).forEach(k => {
          const kLower = k.toLowerCase();
          const sheetMatches = !sheetPrefix || kLower.startsWith(sheetPrefix) || !kLower.includes('_swaps|');
          const itemMatches = targetOld ? kLower.includes(targetOld) : (targetPick ? kLower.includes(targetPick) : true);
          if (sheetMatches && kLower.includes(targetEmp) && itemMatches) {
            if (typeof window.tripPlanner.scheduledSwaps[k] === 'object') {
              window.tripPlanner.scheduledSwaps[k].completed = false;
              window.tripPlanner.scheduledSwaps[k].completedDate = '';
              changed = true;
            }
          }
        });
        if (changed) {
          window.tripPlanner.saveScheduledSwaps();
          if (typeof window.tripPlanner.renderPlanner === 'function') {
            window.tripPlanner.renderPlanner();
          }
        }
      }
    }

    if (window.sheetNavigator) window.sheetNavigator.renderActiveView();
    if (window.tripPlanner && typeof window.tripPlanner.renderPickedSwapsList === 'function') {
      window.tripPlanner.renderPickedSwapsList();
    }
    if (window.ppeTrackingEngine) {
      window.ppeTrackingEngine.compileAuditData();
      window.ppeTrackingEngine.updateToolbarBadge();
      const ppeModal = document.getElementById('rubber-ppe-tracking-modal');
      const ppeBody = document.getElementById('rubber-ppe-modal-body');
      if (ppeModal && ppeModal.classList.contains('active') && ppeBody) {
        window.ppeTrackingEngine.renderModalContent(ppeBody);
      }
    }
    if (window.timeBreakdownEngine) {
      const tbModal = document.getElementById('time-breakdown-modal');
      if (tbModal && tbModal.style.display !== 'none') {
        window.timeBreakdownEngine.renderModal();
      }
    }
  }

  async queueRowMutations(tableKey, rowObj, allowedKeys = null) {
    if (!this.db || !rowObj) return;
    const table = this.db.getTable(tableKey);
    if (!table || !table.headers) return;
    const sheetName = table.name || this.db.getSheetNameForTableKey(tableKey) || tableKey;
    const rowIdx = rowObj._rowIdx || (table.rows ? table.rows.indexOf(rowObj) + 2 : null);
    if (!rowIdx) return;

    const itemIdentifier = String(rowObj['Item #'] || rowObj['Glove'] || rowObj['Sleeve'] || rowObj['Blanket'] || rowObj['MACK'] || rowObj['Serial #'] || rowObj['ESL ID'] || Object.values(rowObj)[0] || '').trim();

    const allowedSet = (allowedKeys && Array.isArray(allowedKeys))
      ? new Set(allowedKeys.map(k => String(k).trim().toLowerCase()))
      : null;

    for (let cIdx = 0; cIdx < table.headers.length; cIdx++) {
      const header = table.headers[cIdx];
      if (allowedSet && !allowedSet.has(String(header).trim().toLowerCase())) {
        continue;
      }
      const val = rowObj[header];
      if (val !== undefined && typeof this.db.addMutation === 'function') {
        await this.db.addMutation({
          action: 'UPDATE_CELL',
          sheetName: sheetName,
          row: rowIdx,
          col: cIdx + 1,
          header: header,
          itemIdentifier: itemIdentifier,
          value: val
        });
      }
    }
    if (typeof this.db.setSnapshot === 'function' && this.db.snapshot) {
      await this.db.setSnapshot(this.db.snapshot);
    }
  }

  gridRowToObj(headers, rowArray) {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = rowArray[idx] !== undefined ? rowArray[idx] : '';
    });
    return obj;
  }

  closeSwapSummaryModal() {
    const modal = document.getElementById('swap-summary-modal');
    if (modal) {
      modal.classList.remove('active');
      modal.style.display = 'none';
    }
  }

  viewSwaps() {
    this.closeSwapSummaryModal();
    if (typeof window !== 'undefined' && window.sheetNavigator) {
      if (typeof window.navigateToView === 'function') {
        window.navigateToView('sheets-view');
      } else {
        document.querySelectorAll('.view-container').forEach(v => v.classList.remove('active'));
        document.getElementById('sheets-view')?.classList.add('active');
        document.querySelectorAll('.nav-item').forEach(n => {
          n.classList.toggle('active', n.dataset.view === 'sheets-view');
        });
      }
      window.sheetNavigator.currentSheetKey = 'glove_swaps';
      window.sheetNavigator.filterSize = 'all';
      window.sheetNavigator.filterClass = 'all';
      window.sheetNavigator.filterLocation = 'all';
      window.sheetNavigator.filterStatus = 'all';
      window.sheetNavigator.searchTerm = '';
      window.sheetNavigator.sortCol = null;
      window.sheetNavigator.renderTabsBar();
      window.sheetNavigator.renderCurrentSheet();
    }
  }

  showSwapSummaryModal(stats, elapsed) {
    if (typeof document === 'undefined') return;
    let modal = document.getElementById('swap-summary-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'swap-summary-modal';
      modal.className = 'modal-overlay';
      modal.style.display = 'none';
      document.body.appendChild(modal);
    }

    const elapsedEl = document.getElementById('swap-summary-elapsed');
    if (elapsedEl) {
      elapsedEl.innerHTML = `Completed in <strong style="color: #60a5fa;">${elapsed}ms</strong>`;
    }

    const bodyContent = `
      <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px; margin-bottom: 16px;">
        <div style="background: rgba(0,0,0,0.25); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; text-align: center;">
          <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 2px;">🧤 Gloves</div>
          <div style="font-size: 16px; font-weight: 700; color: #60a5fa;">${stats.gloves || 0} due</div>
        </div>
        <div style="background: rgba(0,0,0,0.25); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; text-align: center;">
          <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 2px;">💪 Sleeves</div>
          <div style="font-size: 16px; font-weight: 700; color: #34d399;">${stats.sleeves || 0} due</div>
        </div>
        <div style="background: rgba(0,0,0,0.25); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; text-align: center;">
          <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 2px;">🧱 Blankets</div>
          <div style="font-size: 16px; font-weight: 700; color: #fbbf24;">${stats.blankets || 0} due</div>
        </div>
        <div style="background: rgba(0,0,0,0.25); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; text-align: center;">
          <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 2px;">🧱 MACKs</div>
          <div style="font-size: 16px; font-weight: 700; color: #38bdf8;">${stats.macks || 0} due</div>
        </div>
        <div style="background: rgba(0,0,0,0.25); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; text-align: center;">
          <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 2px;">⚡ HV / Phasing</div>
          <div style="font-size: 16px; font-weight: 700; color: #c084fc;">${(stats.hv_testers || 0) + (stats.phasing_sets || 0)} due</div>
        </div>
        <div style="background: rgba(0,0,0,0.25); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 12px; text-align: center;">
          <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 2px;">🏥 AED / Grounds / Sticks</div>
          <div style="font-size: 16px; font-weight: 700; color: #f87171;">${(stats.aed || 0) + (stats.grounds || 0) + (stats.hot_sticks || 0)} due</div>
        </div>
      </div>
      <div style="background: rgba(96, 165, 250, 0.08); border: 1px solid rgba(96, 165, 250, 0.2); border-radius: 8px; padding: 12px 14px; font-size: 12px; color: #cbd5e1; line-height: 1.5;">
        ✅ All swap reports are fully generated with 23-column hidden stage tracking and location/foreman groupings.
      </div>
    `;

    const bodyEl = document.getElementById('swap-summary-modal-body');
    if (bodyEl) {
      bodyEl.innerHTML = bodyContent;
    } else {
      modal.innerHTML = `
        <div class="modal-box modal-card" style="max-width: 560px; width: 95%; border-radius: 12px; overflow: hidden; box-shadow: 0 20px 40px rgba(0,0,0,0.5); pointer-events: auto;">
          <div class="modal-header" style="background: linear-gradient(135deg, #1e293b, #0f172a); border-bottom: 1px solid var(--border-color); padding: 16px 20px; display: flex; justify-content: space-between; align-items: center; cursor: move;">
            <div style="display: flex; align-items: center; gap: 10px;">
              <div style="font-size: 20px;">⚡</div>
              <div>
                <h3 style="margin: 0; font-size: 15px; font-weight: 700; color: #f8fafc;">Swap Reports Generated</h3>
                <div style="font-size: 11px; color: #94a3b8;">Completed in <strong style="color: #60a5fa;">${elapsed}ms</strong></div>
              </div>
            </div>
            <button type="button" class="btn btn-secondary" style="padding: 2px 8px; font-size: 12px; background: rgba(0,0,0,0.25); border: none; color: white; cursor: pointer;" onclick="window.swapEngine.closeSwapSummaryModal()">✕</button>
          </div>
          <div class="modal-body" style="padding: 20px; background-color: var(--bg-secondary);">
            ${bodyContent}
          </div>
          <div class="modal-footer" style="padding: 12px 20px; background: var(--bg-primary); border-top: 1px solid var(--border-color); display: flex; justify-content: flex-end; gap: 10px;">
            <button type="button" class="btn btn-secondary" onclick="window.swapEngine.closeSwapSummaryModal()">Close</button>
            <button type="button" class="btn btn-primary" onclick="window.swapEngine.viewSwaps()">View Swaps</button>
          </div>
        </div>
      `;
    }

    modal.style.display = 'flex';
    modal.classList.add('active');
  }
}

window.swapEngine = window.swapsManager = new SwapGenerationEngine(window.localDB);
