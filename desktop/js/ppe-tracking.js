/**
 * ppe-tracking.js - Rubber PPE (Gloves & Sleeves) Compliance & Tracking Engine
 *
 * Rules:
 * - Tracked Classifications: SUP, GF, F, JRY, and AP 1-7
 * - AP 1-3: Require Rubber Gloves ONLY (Sleeves NOT required)
 * - AP 4-7: Require Rubber Gloves AND Sleeves (Advancing to AP 4 triggers sleeve requirement)
 * - JRY: Require Rubber Gloves AND Sleeves
 * - SUP, GF, F: Require Rubber Gloves AND Sleeves
 */

class RubberPpeTrackingEngine {
  constructor(db) {
    this.db = db || window.localDB;
    this.currentFilter = 'all_missing'; // 'all_missing' | 'missing_gloves' | 'missing_sleeves' | 'missing_both' | 'fully_equipped' | 'excluded' | 'all_tracked'
    this.classificationFilter = 'all'; // 'all' | 'sup' | 'gf' | 'f' | 'jry' | 'ap1_3' | 'ap4_7'
    this.locationFilter = 'all';
    this.searchQuery = '';
    this.currentAuditData = null;
    this.activeAssignTarget = null; // { employeeName, itemType: 'gloves' | 'sleeves', preferredSize, location }
    this.excludedEmployeeMap = this.loadExcludedEmployeeMap();
    this.sleeveApprovedMap = this.loadSleeveApprovedMap();
    this.showUnapprovedClasses = false;
  }

  init() {
    // Escape key handling for PPE modals
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const exclusionsModal = document.getElementById('ppe-exclusions-modal');
        if (exclusionsModal && exclusionsModal.classList.contains('active')) {
          this.closeExclusionsModal();
          return;
        }
        const quickAssignModal = document.getElementById('ppe-quick-assign-modal');
        if (quickAssignModal && quickAssignModal.classList.contains('active')) {
          this.closeQuickAssignModal();
          return;
        }
        const trackingModal = document.getElementById('rubber-ppe-tracking-modal');
        if (trackingModal && trackingModal.classList.contains('active')) {
          this.closeModal();
        }
      }
    });

    // Update toolbar badge & silently reconcile any manually staged Ready For Delivery items on initial load
    setTimeout(() => {
      this.updateToolbarBadge();
      if (typeof this.reconcileStagedRubberItemsToSwaps === 'function') {
        this.reconcileStagedRubberItemsToSwaps({ silent: true }).catch(() => {});
      }
    }, 600);
  }

  /**
   * Loads employees explicitly approved for Rubber Sleeves (overrides AP 1-3 or other roles)
   */
  loadSleeveApprovedMap() {
    const map = new Map();
    try {
      let arr = null;
      if (this.db && this.db.snapshot && this.db.snapshot.configs && Array.isArray(this.db.snapshot.configs.ppe_sleeve_approved_employees)) {
        arr = this.db.snapshot.configs.ppe_sleeve_approved_employees;
      }
      if (!arr) {
        const raw = localStorage.getItem('sa_ppe_sleeve_approved_employees');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) arr = parsed;
        }
      }
      if (Array.isArray(arr)) {
        arr.forEach(item => {
          const name = (item && typeof item === 'object') ? String(item.name || '').trim() : String(item || '').trim();
          const dateApproved = (item && typeof item === 'object' && item.dateApproved) ? String(item.dateApproved).trim() : '';
          if (name) {
            const norm = this.normalizeName(name);
            map.set(norm, {
              name,
              dateApproved: dateApproved || new Date().toISOString().split('T')[0]
            });
          }
        });
      }
    } catch (e) {
      console.warn('Error reading sleeve-approved PPE employees config:', e);
    }
    return map;
  }

  /**
   * Persists sleeve-approved employee list to localStorage and database snapshot configs
   */
  saveSleeveApprovedMap() {
    try {
      const list = Array.from(this.sleeveApprovedMap.values());
      localStorage.setItem('sa_ppe_sleeve_approved_employees', JSON.stringify(list));
      if (this.db) {
        if (!this.db.snapshot) this.db.snapshot = { configs: {}, tables: {} };
        if (!this.db.snapshot.configs) this.db.snapshot.configs = {};
        this.db.snapshot.configs.ppe_sleeve_approved_employees = list;
        if (typeof this.db.schedulePersistSnapshot === 'function') {
          this.db.schedulePersistSnapshot(this.db.snapshot, 500);
        }
      }
    } catch (e) {
      console.error('Error saving sleeve-approved PPE employees config:', e);
    }
  }

  /**
   * Checks whether an employee has an explicit "Approved for Rubber Sleeves" override.
   */
  isEmployeeApprovedForSleeves(empName, altNames = '') {
    if (!empName || !this.sleeveApprovedMap || this.sleeveApprovedMap.size === 0) return false;
    const clean = String(empName).trim();
    const norm = this.normalizeName(clean);
    if (!norm) return false;

    if (this.sleeveApprovedMap.has(norm)) return true;

    const altArr = String(altNames || '').split(/[;,/|]+/).map(s => s.trim()).filter(Boolean);
    for (const [key, val] of this.sleeveApprovedMap.entries()) {
      const entryName = (val && typeof val === 'object' && val.name) ? val.name : key;
      if (this.isNameMatch(entryName, clean)) return true;
      if (altArr.length > 0 && altArr.some(alt => this.isNameMatch(entryName, alt))) return true;
    }
    return false;
  }

  /**
   * Sets or clears the "Approved for Rubber Sleeves" flag for an employee.
   */
  setEmployeeApprovedForSleeves(empName, isApproved, { silent = false } = {}) {
    if (!empName) return;
    const clean = String(empName).trim();
    const norm = this.normalizeName(clean);
    if (!norm) return;

    if (isApproved) {
      const today = new Date();
      const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      this.sleeveApprovedMap.set(norm, {
        name: clean,
        dateApproved: todayIso
      });
    } else {
      this.sleeveApprovedMap.delete(norm);
      for (const [key, val] of Array.from(this.sleeveApprovedMap.entries())) {
        const entryName = (val && typeof val === 'object' && val.name) ? val.name : key;
        if (this.isNameMatch(entryName, clean)) {
          this.sleeveApprovedMap.delete(key);
        }
      }
    }

    this.saveSleeveApprovedMap();
    this.compileAuditData();
    this.updateToolbarBadge();

    const modal = document.getElementById('rubber-ppe-tracking-modal');
    const body = document.getElementById('rubber-ppe-modal-body');
    if (modal && modal.classList.contains('active') && body) {
      this.renderModalContent(body);
    }

    if (window.sheetNavigator && typeof window.sheetNavigator.renderCurrentSheet === 'function') {
      window.sheetNavigator.renderCurrentSheet();
    }

    if (!silent && typeof window.showToast === 'function') {
      if (isApproved) {
        window.showToast(`⚡ Marked "${clean}" as Approved for Rubber Sleeves (added to PPE Tracker, Sleeve Swaps & Purchase Needs)`, 'success');
      } else {
        window.showToast(`Removed "Approved for Rubber Sleeves" override for "${clean}"`, 'info');
      }
    }
  }

  /**
   * Loads excluded employees mapping (normalized name -> exclusion entry object) from localStorage/configs
   */
  loadExcludedEmployeeMap() {
    const map = new Map();
    try {
      let arr = null;
      if (this.db && this.db.snapshot && this.db.snapshot.configs && Array.isArray(this.db.snapshot.configs.ppe_excluded_employees)) {
        arr = this.db.snapshot.configs.ppe_excluded_employees;
      }
      if (!arr) {
        const raw = localStorage.getItem('sa_ppe_excluded_employees');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) arr = parsed;
        }
      }
      if (Array.isArray(arr)) {
        arr.forEach(item => {
          let name = '';
          let crew = '';
          let location = '';
          let classification = '';
          let dateExcluded = '';

          if (item && typeof item === 'object') {
            name = String(item.name || '').trim();
            crew = String(item.crew || '').trim();
            location = String(item.location || '').trim();
            classification = String(item.classification || '').trim();
            dateExcluded = String(item.dateExcluded || '').trim();
          } else if (typeof item === 'string') {
            name = String(item || '').trim();
          }

          if (name) {
            const norm = this.normalizeName(name);
            map.set(norm, {
              name,
              crew: crew || '',
              location,
              classification,
              dateExcluded: dateExcluded || new Date().toISOString().split('T')[0]
            });
          }
        });
      }
    } catch (e) {
      console.warn('Error reading excluded PPE employees config:', e);
    }
    return map;
  }

  /**
   * Persists excluded employee list to localStorage and database snapshot configs
   */
  saveExcludedEmployeeMap() {
    try {
      const list = Array.from(this.excludedEmployeeMap.values());
      localStorage.setItem('sa_ppe_excluded_employees', JSON.stringify(list));
      if (this.db) {
        if (!this.db.snapshot) this.db.snapshot = { configs: {}, tables: {} };
        if (!this.db.snapshot.configs) this.db.snapshot.configs = {};
        this.db.snapshot.configs.ppe_excluded_employees = list;
        if (typeof this.db.schedulePersistSnapshot === 'function') {
          this.db.schedulePersistSnapshot(this.db.snapshot, 500);
        }
      }
    } catch (e) {
      console.error('Error saving excluded PPE employees config:', e);
    }
  }

  /**
   * Helper: Resolves employee record from database
   */
  getEmployeeRecord(empName) {
    if (!empName) return null;
    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (window.localDB ? window.localDB.getSnapshot() : null);
    const empTable = (this.db && typeof this.db.getTable === 'function' ? this.db.getTable('employees') : null) || snap?.tables?.['employees'];
    if (!empTable || !empTable.rows) return null;

    const norm = this.normalizeName(empName);
    return empTable.rows.find(e => {
      const n = String(e['Employee Name'] || e['Name'] || Object.values(e)[0] || '').trim();
      return this.isNameMatch(this.normalizeName(n), norm);
    }) || null;
  }

  /**
   * Helper: Returns base crew number for an employee
   */
  getEmployeeBaseCrew(empName) {
    const emp = this.getEmployeeRecord(empName);
    if (!emp) return '';
    const jn = String(emp['Job Number'] || emp['Job #'] || '').trim();
    return jn.replace(/\.\d+.*$/, '').trim();
  }

  /**
   * Validates all excluded employees against their current crew assignment in the employees table.
   * If an employee has changed crews, they are AUTOMATICALLY removed from the exclusion list.
   * If an existing entry had no locked crew, it locks to their current crew.
   */
  checkAndCleanCrewExclusions() {
    if (!this.excludedEmployeeMap || this.excludedEmployeeMap.size === 0) return false;
    let dirty = false;

    for (const [normKey, entry] of Array.from(this.excludedEmployeeMap.entries())) {
      const empName = (entry && typeof entry === 'object') ? entry.name : String(entry || normKey);
      const lockedCrew = (entry && typeof entry === 'object' && entry.crew) ? String(entry.crew).trim() : '';

      const emp = this.getEmployeeRecord(empName);
      if (emp) {
        const currentBaseCrew = String(emp['Job Number'] || emp['Job #'] || '').replace(/\.\d+.*$/, '').trim();

        if (!lockedCrew && currentBaseCrew) {
          // Bind legacy unassigned crew
          if (typeof entry === 'object') {
            entry.crew = currentBaseCrew;
            entry.location = String(emp['Location'] || '').trim();
            entry.classification = String(emp['Job Classification'] || emp['Classification'] || '').trim();
          } else {
            this.excludedEmployeeMap.set(normKey, {
              name: empName,
              crew: currentBaseCrew,
              location: String(emp['Location'] || '').trim(),
              classification: String(emp['Job Classification'] || emp['Classification'] || '').trim(),
              dateExcluded: new Date().toISOString().split('T')[0]
            });
          }
          dirty = true;
        } else if (lockedCrew && currentBaseCrew && lockedCrew !== currentBaseCrew) {
          // CREW CHANGED! Automatically remove from exclusion list
          console.info(`[PPE Exclusions] Auto-removed "${empName}" from Swaps & Purchase Needs exclusions: crew changed from ${lockedCrew} to ${currentBaseCrew}`);
          this.excludedEmployeeMap.delete(normKey);
          dirty = true;
        }
      }
    }

    if (dirty) {
      this.saveExcludedEmployeeMap();
    }
    return dirty;
  }

  /**
   * Helper: Build crew discipline map from job_tracking (baseJob -> 'Electric' | 'Substation' | 'Gas' | 'Office' | 'Mechanic')
   */
  getCrewTypeMap() {
    const map = new Map();
    const jtTable = this.db ? this.db.getTable('job_tracking') : null;
    if (jtTable && jtTable.rows) {
      for (const r of jtTable.rows) {
        const jn = String(r['Job Number'] || r['Job #'] || Object.values(r)[0] || '').replace(/\.\d+.*$/, '').trim();
        if (!jn) continue;
        let ct = String(r['Crew Type'] || '').trim();
        if (!ct) {
          const bn = jn.toLowerCase();
          const jName = String(r['Job Name'] || '').toLowerCase();
          const loc = String(r['Location'] || '').toLowerCase();
          if (bn.startsWith('005') || jName.includes('office') || jName.includes('management') || loc === 'office') {
            ct = 'Office';
          } else if (jName.includes('substation') || jName.includes('sub-station')) {
            ct = 'Substation';
          } else if (jName.includes('gas')) {
            ct = 'Gas';
          } else if (jName.includes('mechanic') || jName.includes('shop') || jName.includes('garage')) {
            ct = 'Mechanic';
          } else {
            ct = 'Electric';
          }
        }
        map.set(jn, ct);
      }
    }
    return map;
  }

  /**
   * Checks whether an employee's crew discipline excludes them from Rubber PPE tracking.
   * Rule: ONLY Electric and Office crews require rubber gloves and/or sleeves.
   * Substation, Gas, and Mechanic crews are excluded.
   */
  isEmployeeCrewDisciplineExcluded(empName, jobNumber) {
    if (!empName) return { excluded: false, crewType: 'Electric' };

    let baseJob = '';
    if (jobNumber && jobNumber !== '—') {
      baseJob = String(jobNumber).replace(/\.\d+.*$/, '').trim();
    }
    if (!baseJob) {
      const empTable = this.db ? this.db.getTable('employees') : null;
      if (empTable && empTable.rows) {
        const norm = this.normalizeName(empName);
        const emp = empTable.rows.find(e => {
          const n = String(e['Employee Name'] || e['Name'] || '').trim();
          return this.isNameMatch(this.normalizeName(n), norm);
        });
        if (emp) {
          const jn = String(emp['Job Number'] || emp['Job #'] || '').trim();
          baseJob = jn.replace(/\.\d+.*$/, '').trim();
        }
      }
    }

    if (!baseJob) return { excluded: false, crewType: 'Electric' };

    const crewMap = this.getCrewTypeMap();
    let crewType = crewMap.get(baseJob);
    if (!crewType) {
      if (baseJob.startsWith('005')) {
        crewType = 'Office';
      } else {
        crewType = 'Electric';
      }
    }

    // Rule: ONLY Electric and Office crews require rubber PPE
    const isExcluded = (crewType !== 'Electric' && crewType !== 'Office');
    return {
      excluded: isExcluded,
      crewType: crewType,
      reason: isExcluded ? `${crewType} Crew (No Rubber PPE Req)` : ''
    };
  }

  /**
   * Checks whether an employee is excluded from Swaps & Purchase Needs on their current crew.
   * Auto-removes them from exclusions if they have changed crews.
   */
  isEmployeeSwapsExcluded(empName) {
    if (!empName) return false;
    const clean = String(empName).trim();
    const norm = this.normalizeName(clean);
    if (!norm) return false;

    let entry = this.excludedEmployeeMap.get(norm);
    let matchedKey = norm;

    if (!entry) {
      for (const [key, val] of this.excludedEmployeeMap.entries()) {
        if (this.isNameMatch(key, norm)) {
          entry = val;
          matchedKey = key;
          break;
        }
      }
    }

    if (!entry) return false;

    const lockedCrew = (entry && typeof entry === 'object' && entry.crew) ? String(entry.crew).trim() : '';
    const emp = this.getEmployeeRecord(clean);
    if (emp) {
      const currentBaseCrew = String(emp['Job Number'] || emp['Job #'] || '').replace(/\.\d+.*$/, '').trim();

      if (!lockedCrew && currentBaseCrew) {
        if (typeof entry === 'object') {
          entry.crew = currentBaseCrew;
          entry.location = String(emp['Location'] || '').trim();
          entry.classification = String(emp['Job Classification'] || emp['Classification'] || '').trim();
        } else {
          this.excludedEmployeeMap.set(matchedKey, {
            name: clean,
            crew: currentBaseCrew,
            location: String(emp['Location'] || '').trim(),
            classification: String(emp['Job Classification'] || emp['Classification'] || '').trim(),
            dateExcluded: new Date().toISOString().split('T')[0]
          });
        }
        this.saveExcludedEmployeeMap();
      } else if (lockedCrew && currentBaseCrew && lockedCrew !== currentBaseCrew) {
        // Crew has changed! Automatically remove from exclusions
        console.info(`[PPE Exclusions] Auto-removed "${clean}" from Swaps & Purchase Needs exclusions: crew changed from ${lockedCrew} to ${currentBaseCrew}`);
        this.excludedEmployeeMap.delete(matchedKey);
        this.saveExcludedEmployeeMap();
        return false;
      }
    }

    return true;
  }

  /**
   * Checks whether an employee is excluded from Rubber PPE tracking entirely
   * (e.g. Substation, Gas, Mechanic crew discipline).
   */
  isEmployeeExcluded(empName, jobNumber) {
    if (!empName) return false;
    const crewCheck = this.isEmployeeCrewDisciplineExcluded(empName, jobNumber);
    return crewCheck.excluded;
  }

  /**
   * Adds or removes an employee from Swaps & Purchase Needs exclusions (locked to current crew)
   */
  setEmployeeExcluded(empName, isExcluded) {
    if (!empName) return;
    const clean = String(empName).trim();
    const norm = this.normalizeName(clean);
    if (!norm) return;

    let currentCrew = 'Unassigned';
    let loc = '';
    let cls = '';
    const emp = this.getEmployeeRecord(clean);
    if (emp) {
      currentCrew = String(emp['Job Number'] || emp['Job #'] || '').replace(/\.\d+.*$/, '').trim() || 'Unassigned';
      loc = String(emp['Location'] || '').trim();
      cls = String(emp['Job Classification'] || emp['Classification'] || '').trim();
    }

    if (isExcluded) {
      this.excludedEmployeeMap.set(norm, {
        name: clean,
        crew: currentCrew,
        location: loc,
        classification: cls,
        dateExcluded: new Date().toISOString().split('T')[0]
      });
    } else {
      this.excludedEmployeeMap.delete(norm);
      for (const key of this.excludedEmployeeMap.keys()) {
        if (this.isNameMatch(key, norm)) {
          this.excludedEmployeeMap.delete(key);
        }
      }
    }

    this.saveExcludedEmployeeMap();
    this.compileAuditData();
    this.updateToolbarBadge();

    // Re-render main modal if active
    const modal = document.getElementById('rubber-ppe-tracking-modal');
    const body = document.getElementById('rubber-ppe-modal-body');
    if (modal && modal.classList.contains('active') && body) {
      this.renderModalContent(body);
    }

    // Re-render exclusions modal if active
    const exclModal = document.getElementById('ppe-exclusions-modal');
    const exclBody = document.getElementById('ppe-exclusions-modal-body');
    if (exclModal && exclModal.classList.contains('active') && exclBody) {
      this.renderExclusionsModalContent(exclBody);
    }

    // Refresh current sheet view if available (e.g. glove_swaps, sleeve_swaps, employees)
    if (window.sheetNavigator && typeof window.sheetNavigator.renderCurrentSheet === 'function') {
      window.sheetNavigator.renderCurrentSheet();
    }

    if (typeof window.showToast === 'function') {
      if (isExcluded) {
        window.showToast(`🚫 Excluded "${clean}" from Rubber PPE tracking, Swaps & Purchase Needs while on Crew ${currentCrew}`, 'info');
      } else {
        window.showToast(`✅ Restored "${clean}" to Rubber PPE tracking, Swaps & Purchase Needs`, 'success');
      }
    }
  }

  setEmployeeSwapsExcluded(empName, isExcluded) {
    this.setEmployeeExcluded(empName, isExcluded);
  }

  /**
   * Toggles exclusion status for an employee
   */
  toggleEmployeeExcluded(empName) {
    const isCurrently = this.isEmployeeSwapsExcluded(empName);
    this.setEmployeeExcluded(empName, !isCurrently);
  }

  /**
   * Prompts user for confirmation before excluding an employee from Rubber PPE tracking, Swaps & Purchase Needs
   */
  promptExcludeEmployee(empName) {
    if (!empName) return;
    const currentCrew = this.getEmployeeBaseCrew(empName) || 'their current crew';
    const confirmed = confirm(
      `Exclude "${empName}" from Rubber PPE tracking, Swaps, and Purchase Needs while on Crew ${currentCrew}?\n\n` +
      `• Missing PPE alert badges will be hidden on Crew Cards and the Rubber PPE Compliance Tracker.\n` +
      `• They will NOT appear on Glove or Sleeve Swaps pages.\n` +
      `• They will NOT generate Purchase Needs orders.\n` +
      `• If they change to another crew, they will AUTOMATICALLY be removed from this exclusion list and restored.`
    );
    if (confirmed) {
      this.setEmployeeExcluded(empName, true);
    }
  }

  /**
   * Clears all exclusions
   */
  clearAllExclusions() {
    this.excludedEmployeeMap.clear();
    this.saveExcludedEmployeeMap();
    this.compileAuditData();
    this.updateToolbarBadge();

    const modal = document.getElementById('rubber-ppe-tracking-modal');
    const body = document.getElementById('rubber-ppe-modal-body');
    if (modal && modal.classList.contains('active') && body) {
      this.renderModalContent(body);
    }

    const exclModal = document.getElementById('ppe-exclusions-modal');
    const exclBody = document.getElementById('ppe-exclusions-modal-body');
    if (exclModal && exclModal.classList.contains('active') && exclBody) {
      this.renderExclusionsModalContent(exclBody);
    }

    if (window.sheetNavigator && typeof window.sheetNavigator.renderCurrentSheet === 'function') {
      window.sheetNavigator.renderCurrentSheet();
    }

    if (typeof window.showToast === 'function') {
      window.showToast('✅ Cleared all PPE tracking exclusions', 'success');
    }
  }

  promptClearAllExclusions() {
    if (this.excludedEmployeeMap.size === 0) {
      alert('There are no excluded employees to clear.');
      return;
    }
    if (confirm(`Are you sure you want to remove all ${this.excludedEmployeeMap.size} exclusion(s) and restore all employees to Rubber PPE tracking?`)) {
      this.clearAllExclusions();
    }
  }

  /**
   * Excludes all active employees of a specific classification tier (e.g., 'sup') from Swaps & Purchase Needs
   */
  excludeEmployeesByTier(tierKey) {
    const audit = this.compileAuditData();
    const records = audit?.records || [];
    let count = 0;
    records.forEach(r => {
      if (r.classMeta && r.classMeta.tier === tierKey && !r.isSwapsExcluded) {
        const emp = this.getEmployeeRecord(r.name);
        const crew = emp ? String(emp['Job Number'] || emp['Job #'] || '').replace(/\.\d+.*$/, '').trim() : r.jobNumber;
        this.excludedEmployeeMap.set(this.normalizeName(r.name), {
          name: r.name,
          crew: crew || 'Unassigned',
          location: r.location,
          classification: r.classification,
          dateExcluded: new Date().toISOString().split('T')[0]
        });
        count++;
      }
    });

    if (count === 0) {
      if (typeof window.showToast === 'function') {
        window.showToast(`No new employees found matching classification ${tierKey.toUpperCase()}`, 'info');
      }
      return;
    }

    this.saveExcludedEmployeeMap();
    this.compileAuditData();
    this.updateToolbarBadge();

    const modal = document.getElementById('rubber-ppe-tracking-modal');
    const body = document.getElementById('rubber-ppe-modal-body');
    if (modal && modal.classList.contains('active') && body) {
      this.renderModalContent(body);
    }

    const exclModal = document.getElementById('ppe-exclusions-modal');
    const exclBody = document.getElementById('ppe-exclusions-modal-body');
    if (exclModal && exclModal.classList.contains('active') && exclBody) {
      this.renderExclusionsModalContent(exclBody);
    }

    if (typeof window.showToast === 'function') {
      window.showToast(`🚫 Excluded ${count} employee(s) in ${tierKey.toUpperCase()} from Swaps & Purchase Needs`, 'success');
    }
  }

  /**
   * Excludes all active employees on a specific crew prefix (e.g., '005') from Swaps & Purchase Needs
   */
  excludeEmployeesByJobPrefix(prefix) {
    const audit = this.compileAuditData();
    const records = audit?.records || [];
    let count = 0;
    const pfx = String(prefix).trim().toLowerCase();
    records.forEach(r => {
      if (String(r.jobNumber).toLowerCase().startsWith(pfx) && !r.isSwapsExcluded) {
        const emp = this.getEmployeeRecord(r.name);
        const crew = emp ? String(emp['Job Number'] || emp['Job #'] || '').replace(/\.\d+.*$/, '').trim() : r.jobNumber;
        this.excludedEmployeeMap.set(this.normalizeName(r.name), {
          name: r.name,
          crew: crew || 'Unassigned',
          location: r.location,
          classification: r.classification,
          dateExcluded: new Date().toISOString().split('T')[0]
        });
        count++;
      }
    });

    if (count === 0) {
      if (typeof window.showToast === 'function') {
        window.showToast(`No active employees found matching Job Prefix ${prefix}`, 'info');
      }
      return;
    }

    this.saveExcludedEmployeeMap();
    this.compileAuditData();
    this.updateToolbarBadge();

    const modal = document.getElementById('rubber-ppe-tracking-modal');
    const body = document.getElementById('rubber-ppe-modal-body');
    if (modal && modal.classList.contains('active') && body) {
      this.renderModalContent(body);
    }

    const exclModal = document.getElementById('ppe-exclusions-modal');
    const exclBody = document.getElementById('ppe-exclusions-modal-body');
    if (exclModal && exclModal.classList.contains('active') && exclBody) {
      this.renderExclusionsModalContent(exclBody);
    }

    if (typeof window.showToast === 'function') {
      window.showToast(`🚫 Excluded ${count} employee(s) on crew prefix ${prefix} from Swaps & Purchase Needs`, 'success');
    }
  }

  /**
   * Evaluates if classification is one of SUP, GF, F, JRY, or AP 1-7.
   * Returns metadata with requirement rules or null if untracked.
   */
  parseTrackedClassification(rawCls) {
    if (!rawCls) return null;
    const s = String(rawCls).trim();
    const up = s.toUpperCase();

    // 1. Apprentices & Sub Techs (AP 1-7, ST 1-7, etc.)
    const apMatch = up.match(/^(?:AP|ST|APP|APPRENTICE|SUB TECH)[\s\-_.]*([1-7])(?:\b|\s|$)/i) ||
                    up.match(/^([1-7])[\s\-_.]*(?:AP|ST|APP|APPRENTICE)\b/i) ||
                    up.match(/^(?:AP|ST)\s*([1-7])$/i);

    if (apMatch) {
      const level = parseInt(apMatch[1], 10);
      if (level >= 1 && level <= 3) {
        return {
          code: `AP ${level}`,
          level: level,
          tier: 'ap1_3',
          category: 'AP 1-3',
          label: `Apprentice Level ${level}`,
          subLabel: 'AP 1–3 (Gloves Only)',
          needsGloves: true,
          needsSleeves: false,
          ruleSummary: 'AP 1–3: Gloves required · Sleeves NOT required'
        };
      } else if (level >= 4 && level <= 7) {
        return {
          code: `AP ${level}`,
          level: level,
          tier: 'ap4_7',
          category: 'AP 4-7',
          label: `Apprentice Level ${level}`,
          subLabel: 'AP 4–7 (Gloves & Sleeves)',
          needsGloves: true,
          needsSleeves: true,
          ruleSummary: 'AP 4–7: Gloves AND Sleeves both required'
        };
      }
    }

    // 2. Supervisor / Superintendent (SUP)
    if (/^(SUP|SUPERVISOR|SUPERINTENDENT|SUPV|SUP\.)(\s|$)/i.test(up)) {
      return {
        code: 'SUP',
        level: 0,
        tier: 'sup',
        category: 'SUP',
        label: 'Supervisor / Superintendent',
        subLabel: 'Supervision (Gloves & Sleeves)',
        needsGloves: true,
        needsSleeves: true,
        ruleSummary: 'Supervisor: Gloves AND Sleeves both required'
      };
    }

    // 3. General Foreman (GF)
    if (/^(GF|GENERAL\s*FOREMAN|GEN\s*FOREMAN|GEN\.\s*FOREMAN|GF\.)(\s|$)/i.test(up)) {
      return {
        code: 'GF',
        level: 0,
        tier: 'gf',
        category: 'GF',
        label: 'General Foreman',
        subLabel: 'General Foreman (Gloves & Sleeves)',
        needsGloves: true,
        needsSleeves: true,
        ruleSummary: 'General Foreman: Gloves AND Sleeves both required'
      };
    }

    // 4. Foreman (F, GTO F, Foreman, Crew Lead)
    if (/^(F|FOREMAN|GTO\s*F|GTO\s*FOREMAN|F\.)(\s|$)/i.test(up)) {
      return {
        code: up.includes('GTO') ? 'GTO F' : 'F',
        level: 0,
        tier: 'f',
        category: 'F',
        label: up.includes('GTO') ? 'GTO Foreman' : 'Foreman',
        subLabel: 'Foreman (Gloves & Sleeves)',
        needsGloves: true,
        needsSleeves: true,
        ruleSummary: 'Foreman: Gloves AND Sleeves both required'
      };
    }

    // 5. Journeyman Lineman (JRY, JL, Journeyman)
    if (/^(JRY|JL|JOURNEYMAN|JOURNEYMAN\s*LINEMAN)$/i.test(up) ||
        (/^(JRY|JL|JOURNEYMAN|JOURNEYMAN\s*LINEMAN)\b/i.test(up) && !/\b(OP|OPERATOR)\b/i.test(up))) {
      return {
        code: 'JRY',
        level: 0,
        tier: 'jry',
        category: 'JRY',
        label: 'Journeyman Lineman',
        subLabel: 'Journeyman (Gloves & Sleeves)',
        needsGloves: true,
        needsSleeves: true,
        ruleSummary: 'Journeyman Lineman: Gloves AND Sleeves both required'
      };
    }

    return null;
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

  isNameMatch(nameA, nameB) {
    if (!nameA || !nameB) return false;
    if (window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function') {
      if (window.employeeResolver.areSameEmployee(nameA, nameB)) return true;
    }
    if (window.employeeProfileEngine && typeof window.employeeProfileEngine.isNameMatch === 'function') {
      if (window.employeeProfileEngine.isNameMatch(nameA, nameB)) return true;
    }
    const nA = this.normalizeName(nameA);
    const nB = this.normalizeName(nameB);
    if (!nA || !nB) return false;
    if (nA === nB) return true;
    if (nA.includes(nB) || nB.includes(nA)) return true;
    return false;
  }

  getItemIdentifier(row) {
    if (!row) return '—';
    return String(row['Glove'] || row['Sleeve'] || row['Item #'] || row['Item'] || row['ESL ID'] || '—').trim();
  }

  /**
   * Compiles complete audit data for all active employees against gloves and sleeves tables.
   */
  compileAuditData() {
    this.checkAndCleanCrewExclusions();

    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (window.localDB ? window.localDB.getSnapshot() : null);

    if (!snap || !snap.tables) {
      return {
        records: [],
        locations: [],
        summary: {
          totalTracked: 0,
          totalMissingAny: 0,
          totalMissingGloves: 0,
          totalMissingSleeves: 0,
          totalMissingBoth: 0,
          totalFullyEquipped: 0,
          totalStagedForDelivery: 0,
          totalExcluded: 0,
          totalSwapsExcluded: 0,
          totalAllPersonnel: 0,
          totalAp1_3: 0,
          totalAp4_7: 0,
          totalSupGfF: 0,
          totalJry: 0,
          totalGlovesInNeeds: 0,
          totalSleevesInNeeds: 0,
          totalInPurchaseNeeds: 0,
          totalGlovesToQueue: 0,
          totalSleevesToQueue: 0,
          totalItemsToQueue: 0
        }
      };
    }

    const empTable = snap.tables['employees'];
    const glovesTable = snap.tables['gloves'];
    const sleevesTable = snap.tables['sleeves'];
    const gloveSwapsTable = snap.tables['glove_swaps'];
    const sleeveSwapsTable = snap.tables['sleeve_swaps'];
    const safetyNeedsTable = snap.tables['safety_equipment_needs'];

    const empRows = (empTable && empTable.rows) ? empTable.rows : [];
    const gloveRows = (glovesTable && glovesTable.rows) ? glovesTable.rows : [];
    const sleeveRows = (sleevesTable && sleevesTable.rows) ? sleevesTable.rows : [];

    // Pre-build sets of employees who already have gloves or sleeves queued in Purchase Needs or Ordered
    const gloveNeedsSet = new Set();
    const sleeveNeedsSet = new Set();
    const gloveOrderedMap = new Map();
    const sleeveOrderedMap = new Map();

    const parseOrderNotes = (notesStr) => {
      if (!notesStr) return null;
      const str = String(notesStr);
      const poMatch = str.match(/(?:Order(?:\s*#)?|Vendor Order(?:\s*#)?|PO(?:\s*#)?):\s*([^|;\n]+)/i);
      const dateMatch = str.match(/Date:\s*([^|;\n]+)/i);
      const vendorMatch = str.match(/Vendor:\s*([^|;\n]+)/i);
      const priceMatch = str.match(/Price:\s*\$?([0-9.,]+)/i);
      if (poMatch || dateMatch || vendorMatch) {
        return {
          orderNumber: poMatch ? poMatch[1].trim() : '',
          orderDate: dateMatch ? dateMatch[1].trim() : '',
          vendor: vendorMatch ? vendorMatch[1].trim() : '',
          price: priceMatch ? parseFloat(priceMatch[1].trim().replace(/,/g, '')) || 0 : 0
        };
      }
      return null;
    };

    if (gloveSwapsTable) {
      const gRows = gloveSwapsTable.rows || gloveSwapsTable.rawGrid || [];
      gRows.forEach(r => {
        let rEmp = '';
        let rStatus = '';
        let rPick = '';
        let rNotes = '';
        if (Array.isArray(r)) {
          const firstCell = String(r[0] || '').trim();
          if (firstCell.includes('📍') || firstCell.includes('👤') || firstCell.includes('👷') ||
              firstCell.includes('Foreman:') || firstCell.includes('Swaps') || firstCell === 'Employee' || firstCell === 'Item #') {
            return;
          }
          rEmp = firstCell;
          rPick = String(r[6] || '').trim();
          rStatus = String(r[7] || '').trim().toLowerCase();
          rNotes = String(r[11] || '').trim();
        } else if (r && typeof r === 'object') {
          rEmp = String(r['Employee'] || r['Employee Name'] || '').trim();
          rStatus = String(r['Status'] || '').trim().toLowerCase();
          rPick = String(r['Pick List Item #'] || '').trim();
          rNotes = String(r['Notes'] || '').trim();
        }
        if (rEmp && rStatus.includes('ordered')) {
          const ord = parseOrderNotes(rNotes) || { orderNumber: 'Pending', orderDate: '', vendor: '', price: 0 };
          gloveOrderedMap.set(this.normalizeName(rEmp), ord);
        } else if (rEmp && (rStatus.includes('purchase') || rPick === '—')) {
          gloveNeedsSet.add(this.normalizeName(rEmp));
        }
      });
    }

    if (sleeveSwapsTable) {
      const sRows = sleeveSwapsTable.rows || sleeveSwapsTable.rawGrid || [];
      sRows.forEach(r => {
        let rEmp = '';
        let rStatus = '';
        let rPick = '';
        let rNotes = '';
        if (Array.isArray(r)) {
          const firstCell = String(r[0] || '').trim();
          if (firstCell.includes('📍') || firstCell.includes('👤') || firstCell.includes('👷') ||
              firstCell.includes('Foreman:') || firstCell.includes('Swaps') || firstCell === 'Employee' || firstCell === 'Item #') {
            return;
          }
          rEmp = firstCell;
          rPick = String(r[6] || '').trim();
          rStatus = String(r[7] || '').trim().toLowerCase();
          rNotes = String(r[11] || '').trim();
        } else if (r && typeof r === 'object') {
          rEmp = String(r['Employee'] || r['Employee Name'] || '').trim();
          rStatus = String(r['Status'] || '').trim().toLowerCase();
          rPick = String(r['Pick List Item #'] || '').trim();
          rNotes = String(r['Notes'] || '').trim();
        }
        if (rEmp && rStatus.includes('ordered')) {
          const ord = parseOrderNotes(rNotes) || { orderNumber: 'Pending', orderDate: '', vendor: '', price: 0 };
          sleeveOrderedMap.set(this.normalizeName(rEmp), ord);
        } else if (rEmp && (rStatus.includes('purchase') || rPick === '—')) {
          sleeveNeedsSet.add(this.normalizeName(rEmp));
        }
      });
    }

    if (safetyNeedsTable && safetyNeedsTable.rows) {
      safetyNeedsTable.rows.forEach(r => {
        const rEmp = String(r['Employee'] || '').trim();
        const rType = String(r['Item Type'] || '').trim().toLowerCase();
        const rStatus = String(r['Status'] || '').trim().toLowerCase();
        if (rEmp && !rStatus.includes('received') && !rStatus.includes('fulfilled')) {
          if (rStatus.includes('ordered')) {
            const ord = { orderNumber: 'Pending', orderDate: '', vendor: '', price: 0 };
            if (rType.includes('glove')) gloveOrderedMap.set(this.normalizeName(rEmp), ord);
            if (rType.includes('sleeve')) sleeveOrderedMap.set(this.normalizeName(rEmp), ord);
          } else {
            if (rType.includes('glove')) gloveNeedsSet.add(this.normalizeName(rEmp));
            if (rType.includes('sleeve')) sleeveNeedsSet.add(this.normalizeName(rEmp));
          }
        }
      });
    }

    const NON_ASSIGNED_STATUSES = new Set([
      'on shelf', 'lost', 'destroyed', 'failed rubber', 'failed',
      'retired', 'in testing', 'packed for testing', 'packed for delivery',
      'ready for delivery', 'not repairable', 'reclaimed'
    ]);

    const NON_EMP_HOLDERS = new Set([
      '', 'on shelf', 'shelf', 'in testing', 'packed for testing', 'packed for delivery',
      'ready for delivery', 'lost', 'destroyed', 'failed', 'failed rubber', 'retired',
      'unassigned', 'n/a', '—', '-'
    ]);

    // Fast helper to find items assigned to employee
    const findAssignedItems = (itemRows, empName, altNames = '') => {
      const assigned = [];
      const altArr = String(altNames || '').split(',').map(s => s.trim()).filter(Boolean);

      for (let i = 0; i < itemRows.length; i++) {
        const it = itemRows[i];
        const holder = String(it['Assigned To'] || it['Holder'] || it['Employee'] || '').trim();
        const holderNorm = this.normalizeName(holder);
        const status = String(it['Status'] || '').trim().toLowerCase();

        if (NON_EMP_HOLDERS.has(holderNorm) || NON_ASSIGNED_STATUSES.has(status)) {
          continue;
        }

        let isMatch = this.isNameMatch(holder, empName);
        if (!isMatch && altArr.length > 0) {
          isMatch = altArr.some(alt => this.isNameMatch(holder, alt));
        }

        if (isMatch) {
          assigned.push({
            itemNum: this.getItemIdentifier(it),
            eslId: String(it['ESL ID'] || '').trim(),
            size: String(it['Size'] || '—').trim(),
            classVal: String(it['Class'] || '—').trim(),
            status: String(it['Status'] || 'Assigned').trim(),
            changeOutDate: String(it['Change Out Date'] || it['Changeout Date'] || '—').trim(),
            dateAssigned: String(it['Date Assigned'] || '—').trim(),
            testDate: String(it['Test Date'] || '—').trim(),
            location: String(it['Location'] || '—').trim(),
            notes: String(it['Notes'] || '').trim(),
            raw: it
          });
        }
      }
      return assigned;
    };

    // Helper to find items staged Packed For Delivery / Ready For Delivery for this employee
    const findPickedForDeliveryItems = (itemRows, empName, altNames = '') => {
      const staged = [];
      const altArr = String(altNames || '').split(',').map(s => s.trim()).filter(Boolean);

      for (let i = 0; i < itemRows.length; i++) {
        const it = itemRows[i];
        const holderNorm = this.normalizeName(String(it['Assigned To'] || it['Holder'] || it['Employee'] || '').trim());
        const statusLower = String(it['Status'] || '').trim().toLowerCase();
        const isStaged = statusLower === 'ready for delivery' || statusLower === 'packed for delivery' ||
          (holderNorm === 'packed for delivery' && !['on shelf', 'available', 'in stock', 'in testing', 'packed for testing', 'ready for test', 'lost', 'destroyed', 'retired'].includes(statusLower));
        if (!isStaged) continue;

        const pickedForRaw = String(it['Picked For'] || '').trim();
        if (!pickedForRaw || /\breclaim\b/i.test(pickedForRaw)) continue;

        // Strip trailing "Picked On YYYY-MM-DD" or date stamps to isolate the employee name
        const pickedEmpClean = pickedForRaw
          .replace(/\s+picked\s+on\s+.*$/i, '')
          .replace(/\s*\([^)]*\)\s*/g, ' ')
          .replace(/\s+\d{4}-\d{2}-\d{2}.*$/, '')
          .replace(/\s+\d{1,2}\/\d{1,2}\/\d{2,4}.*$/, '')
          .trim();
        if (!pickedEmpClean) continue;

        let isMatch = this.isNameMatch(pickedEmpClean, empName);
        if (!isMatch && altArr.length > 0) {
          isMatch = altArr.some(alt => this.isNameMatch(pickedEmpClean, alt));
        }

        if (isMatch) {
          const pickedOnMatch = pickedForRaw.match(/picked\s+on\s+([0-9/-]+)/i);
          staged.push({
            itemNum: this.getItemIdentifier(it),
            eslId: String(it['ESL ID'] || '').trim(),
            size: String(it['Size'] || '—').trim(),
            classVal: String(it['Class'] || '—').trim(),
            status: String(it['Status'] || 'Ready For Delivery').trim(),
            pickedFor: pickedForRaw,
            pickedOn: pickedOnMatch ? pickedOnMatch[1].trim() : String(it['Date Assigned'] || '').trim(),
            dateAssigned: String(it['Date Assigned'] || '—').trim(),
            testDate: String(it['Test Date'] || '—').trim(),
            location: String(it['Location'] || "Cody's Truck").trim(),
            notes: String(it['Notes'] || '').trim(),
            raw: it
          });
        }
      }
      return staged;
    };

    const records = [];
    const locationSet = new Set();

    let totalTracked = 0;
    let totalMissingAny = 0;
    let totalMissingGloves = 0;
    let totalMissingSleeves = 0;
    let totalMissingBoth = 0;
    let totalFullyEquipped = 0;
    let totalStagedForDelivery = 0;
    let totalExcluded = 0;
    let totalSwapsExcluded = 0;
    let totalAp1_3 = 0;
    let totalAp4_7 = 0;
    let totalSupGfF = 0;
    let totalJry = 0;

    let totalGlovesInNeeds = 0;
    let totalSleevesInNeeds = 0;
    let totalGlovesToQueue = 0;
    let totalSleevesToQueue = 0;

    for (let i = 0; i < empRows.length; i++) {
      const emp = empRows[i];
      const name = String(emp['Employee Name'] || emp['Name'] || emp['Worker'] || '').trim();
      if (!name) continue;

      const locRaw = String(emp['Location'] || emp['City'] || '').trim();
      const locClean = (window.getPhysicalLocation ? window.getPhysicalLocation(locRaw) : locRaw) || 'Helena';
      const locLower = locRaw.toLowerCase();

      // Exclude previous employees and terminated employees with a past Last Day
      if (locLower === 'previous employee' || locLower.includes('previous')) continue;
      const lastDay = String(emp['Last Day'] || '').trim();
      if (lastDay) {
        const lastDayDate = new Date(lastDay);
        if (!isNaN(lastDayDate.getTime()) && lastDayDate < new Date()) {
          continue;
        }
      }

      // Skip dummy system rows
      const nameNorm = this.normalizeName(name);
      if (nameNorm === 'lost' || nameNorm === 'in testing' || nameNorm.includes('system placeholder')) continue;

      const altNames = String(emp['Alternate Names'] || '').trim();
      const rawCls = String(emp['Job Classification'] || emp['Classification'] || emp['Class'] || '').trim();
      const baseClassMeta = this.parseTrackedClassification(rawCls);
      const isSleeveApproved = this.isEmployeeApprovedForSleeves(name, altNames);
      if (!baseClassMeta && !isSleeveApproved) continue; // Only track SUP, GF, F, JRY, AP 1-7, or explicitly sleeve-approved employees

      let classMeta = baseClassMeta ? { ...baseClassMeta } : {
        code: rawCls || 'PPE',
        level: 0,
        tier: 'sleeve_approved',
        category: rawCls || 'Approved',
        label: rawCls || 'Sleeve-Approved Personnel',
        subLabel: 'Approved for Rubber Sleeves',
        needsGloves: false,
        needsSleeves: true,
        ruleSummary: `${rawCls || 'Employee'}: Approved for Rubber Sleeves`
      };

      const hasSleeveApprovalOverride = isSleeveApproved && (!baseClassMeta || !baseClassMeta.needsSleeves);
      if (hasSleeveApprovalOverride) {
        classMeta.needsSleeves = true;
        classMeta.sleeveApprovedOverride = true;
        classMeta.ruleSummary = baseClassMeta
          ? `${baseClassMeta.code}: Gloves AND Sleeves (⚡ Approved for Sleeves)`
          : `${rawCls || 'Employee'}: Approved for Rubber Sleeves`;
      }

      const jobNumber = String(emp['Job Number'] || emp['Job #'] || emp['Crew'] || '—').trim();
      const gloveSize = String(emp['Glove Size'] || emp['Glove'] || '—').trim();
      const sleeveSize = String(emp['Sleeve Size'] || emp['Sleeve'] || '—').trim();
      const phone = String(emp['Phone Number'] || emp['Phone'] || '—').trim();
      const email = String(emp['Email Address'] || emp['Email'] || '').trim();
      const crewLead = String(emp['Crew Lead'] || '').trim();

      const crewCheck = this.isEmployeeCrewDisciplineExcluded(name, jobNumber);
      const isSwapsExcluded = this.isEmployeeSwapsExcluded(name);
      let swapsExcludedCrew = '';
      if (isSwapsExcluded) {
        totalSwapsExcluded++;
        const swEntry = this.excludedEmployeeMap.get(nameNorm);
        swapsExcludedCrew = (swEntry && typeof swEntry === 'object' && swEntry.crew) ? swEntry.crew : jobNumber;
      }

      // Both crew discipline (Substation / Gas / Mechanic) and crew-locked manual exclusions
      // exempt an employee from missing-PPE alerts on crew cards and the compliance tracker.
      const isExcluded = crewCheck.excluded || isSwapsExcluded;
      const exclusionReason = crewCheck.excluded ? crewCheck.reason : (isSwapsExcluded ? `Excluded on Crew ${swapsExcludedCrew}` : '');

      if (locClean && locClean !== '—') locationSet.add(locClean);

      // Correlate with inventory (active Assigned items + staged Packed For Delivery items)
      const assignedGloves = findAssignedItems(gloveRows, name, altNames);
      const assignedSleeves = findAssignedItems(sleeveRows, name, altNames);
      const pickedGloves = findPickedForDeliveryItems(gloveRows, name, altNames);
      const pickedSleeves = findPickedForDeliveryItems(sleeveRows, name, altNames);

      const hasGloves = assignedGloves.length > 0;
      const hasSleeves = assignedSleeves.length > 0;
      const hasPickedGloves = pickedGloves.length > 0;
      const hasPickedSleeves = pickedSleeves.length > 0;
      const hasOrPickedGloves = hasGloves || hasPickedGloves;
      const hasOrPickedSleeves = hasSleeves || hasPickedSleeves;

      // Excluded employees (non-electric crew discipline or manual crew-locked exclusion list)
      // are not flagged as missing rubber gloves or sleeves.
      // Staged Packed For Delivery items satisfy the missing check while awaiting delivery.
      const missingGloves = !isExcluded && classMeta.needsGloves && !hasOrPickedGloves;
      const missingSleeves = !isExcluded && classMeta.needsSleeves && !hasOrPickedSleeves;

      const isMissingBoth = missingGloves && missingSleeves;
      const isMissingAny = missingGloves || missingSleeves;
      const isStagedForDelivery = !isExcluded && (hasPickedGloves || hasPickedSleeves);
      const isFullyEquipped = !isMissingAny;

      // Purchase Needs & Ordered status
      let gloveOrdered = gloveOrderedMap.get(nameNorm) || null;
      if (!gloveOrdered) {
        for (const [k, v] of gloveOrderedMap.entries()) {
          if (this.isNameMatch(k, nameNorm)) { gloveOrdered = v; break; }
        }
      }

      let sleeveOrdered = sleeveOrderedMap.get(nameNorm) || null;
      if (!sleeveOrdered) {
        for (const [k, v] of sleeveOrderedMap.entries()) {
          if (this.isNameMatch(k, nameNorm)) { sleeveOrdered = v; break; }
        }
      }

      let gloveInNeeds = gloveNeedsSet.has(nameNorm);
      if (!gloveInNeeds) {
        for (const k of gloveNeedsSet.keys()) {
          if (this.isNameMatch(k, nameNorm)) { gloveInNeeds = true; break; }
        }
      }

      let sleeveInNeeds = sleeveNeedsSet.has(nameNorm);
      if (!sleeveInNeeds) {
        for (const k of sleeveNeedsSet.keys()) {
          if (this.isNameMatch(k, nameNorm)) { sleeveInNeeds = true; break; }
        }
      }

      // Swaps-excluded employees do NOT generate purchase needs orders
      const needsGlovesToPurchase = missingGloves && !gloveInNeeds && !gloveOrdered && !isSwapsExcluded;
      const needsSleevesToPurchase = missingSleeves && !sleeveInNeeds && !sleeveOrdered && !isSwapsExcluded;

      if (isExcluded) {
        totalExcluded++;
      } else {
        totalTracked++;
        if (classMeta.tier === 'ap1_3') totalAp1_3++;
        else if (classMeta.tier === 'ap4_7') totalAp4_7++;
        else if (classMeta.tier === 'jry') totalJry++;
        else totalSupGfF++;

        if (isMissingAny) totalMissingAny++;
        if (missingGloves) {
          totalMissingGloves++;
          if (gloveOrdered) totalGlovesInNeeds++;
          else if (gloveInNeeds) totalGlovesInNeeds++;
          else if (!isSwapsExcluded) totalGlovesToQueue++;
        }
        if (missingSleeves) {
          totalMissingSleeves++;
          if (sleeveOrdered) totalSleevesInNeeds++;
          else if (sleeveInNeeds) totalSleevesInNeeds++;
          else if (!isSwapsExcluded) totalSleevesToQueue++;
        }
        if (isMissingBoth) totalMissingBoth++;
        if (isFullyEquipped) totalFullyEquipped++;
        if (isStagedForDelivery) totalStagedForDelivery++;
      }

      records.push({
        name,
        classification: rawCls,
        classMeta,
        jobNumber,
        location: locClean,
        locationRaw: locRaw,
        gloveSize,
        sleeveSize,
        phone,
        email,
        crewLead,
        assignedGloves,
        assignedSleeves,
        pickedGloves,
        pickedSleeves,
        hasGloves,
        hasSleeves,
        hasPickedGloves,
        hasPickedSleeves,
        isStagedForDelivery,
        isSleeveApproved,
        hasSleeveApprovalOverride,
        missingGloves,
        missingSleeves,
        isMissingBoth,
        isMissingAny,
        isFullyEquipped,
        isExcluded,
        isSwapsExcluded,
        swapsExcludedCrew,
        crewType: crewCheck.crewType,
        isCrewDisciplineExcluded: crewCheck.excluded,
        exclusionReason,
        gloveInNeeds,
        sleeveInNeeds,
        gloveOrdered,
        sleeveOrdered,
        needsGlovesToPurchase,
        needsSleevesToPurchase,
        empRow: emp
      });
    }

    // Sort: Non-excluded Missing first, then non-excluded equipped, then excluded, then by tier and name
    records.sort((a, b) => {
      if (a.isExcluded !== b.isExcluded) {
        return a.isExcluded ? 1 : -1;
      }
      if (a.isMissingAny !== b.isMissingAny) {
        return a.isMissingAny ? -1 : 1;
      }
      if (a.classMeta.tier !== b.classMeta.tier) {
        const tierRank = { sup: 1, gf: 2, f: 3, jry: 4, ap4_7: 5, ap1_3: 6 };
        return (tierRank[a.classMeta.tier] || 99) - (tierRank[b.classMeta.tier] || 99);
      }
      return a.name.localeCompare(b.name);
    });

    const locations = Array.from(locationSet).sort();

    this.currentAuditData = {
      records,
      locations,
      summary: {
        totalTracked,
        totalMissingAny,
        totalMissingGloves,
        totalMissingSleeves,
        totalMissingBoth,
        totalFullyEquipped,
        totalStagedForDelivery,
        totalExcluded,
        totalSwapsExcluded,
        totalAllPersonnel: records.length,
        totalAp1_3,
        totalAp4_7,
        totalSupGfF,
        totalJry,
        totalGlovesInNeeds,
        totalSleevesInNeeds,
        totalInPurchaseNeeds: totalGlovesInNeeds + totalSleevesInNeeds,
        totalGlovesToQueue,
        totalSleevesToQueue,
        totalItemsToQueue: totalGlovesToQueue + totalSleevesToQueue
      }
    };

    return this.currentAuditData;
  }

  /**
   * Updates toolbar button badge on the sheets view
   */
  updateToolbarBadge() {
    const btn = document.getElementById('btn-ppe-tracking');
    const badge = document.getElementById('ppe-missing-badge');
    if (!btn) return;

    const audit = this.compileAuditData();
    const missingCount = audit?.summary?.totalMissingAny || 0;
    const exclCount = audit?.summary?.totalExcluded || 0;

    if (badge) {
      badge.textContent = missingCount;
      if (missingCount > 0) {
        badge.style.display = 'inline-block';
        badge.style.background = '#ef4444';
        badge.style.color = '#ffffff';
      } else {
        badge.style.display = 'inline-block';
        badge.style.background = '#10b981';
        badge.style.color = '#ffffff';
      }
    }

    const exclNote = exclCount > 0 ? ` (${exclCount} excluded)` : '';
    btn.title = `Rubber PPE Tracker: ${missingCount} employee${missingCount === 1 ? '' : 's'} in SUP, GF, F, JRY, AP 1-7 missing required rubber PPE${exclNote}`;
  }

  /**
   * Returns HTML badge for inline rendering inside crew cards in sheets.js
   */
  getMemberRowBadge(empName, rawCls) {
    if (!empName || !rawCls) return '';
    const classMeta = this.parseTrackedClassification(rawCls);
    if (!classMeta) return '';

    // Fast check against current audit
    if (!this.currentAuditData) {
      this.compileAuditData();
    }

    const rec = (this.currentAuditData?.records || []).find(r => this.isNameMatch(r.name, empName));
    if (!rec) return '';

    // If excluded from PPE tracking (crew discipline or manual exclusion list), don't show any missing alerts
    if (rec.isExcluded || rec.isSwapsExcluded) return '';

    if (rec.isMissingBoth) {
      return `
        <span class="badge ppe-pill-missing-both"
              onclick="event.stopPropagation(); window.ppeTrackingEngine.openModalForEmployee('${this.escapeJs(empName)}')"
              style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.45); font-size: 9.5px; font-weight: 700; padding: 1px 6px; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
              title="Rubber PPE Alert: Needs BOTH Rubber Gloves & Sleeves! Click to view.">
          ⚠️ Needs Gloves & Sleeves
        </span>
      `;
    }

    if (rec.missingGloves) {
      return `
        <span class="badge ppe-pill-missing-gloves"
              onclick="event.stopPropagation(); window.ppeTrackingEngine.openModalForEmployee('${this.escapeJs(empName)}')"
              style="background: rgba(14, 165, 233, 0.18); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.45); font-size: 9.5px; font-weight: 700; padding: 1px 6px; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
              title="Rubber PPE Alert: Needs Rubber Gloves! Click to view.">
          🧤 Needs Gloves
        </span>
      `;
    }

    if (rec.missingSleeves) {
      return `
        <span class="badge ppe-pill-missing-sleeves"
              onclick="event.stopPropagation(); window.ppeTrackingEngine.openModalForEmployee('${this.escapeJs(empName)}')"
              style="background: rgba(168, 85, 247, 0.2); color: #d8b4fe; border: 1px solid rgba(168, 85, 247, 0.45); font-size: 9.5px; font-weight: 700; padding: 1px 6px; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
              title="Rubber PPE Alert: Classification ${this.escapeHtml(classMeta.code)} requires Sleeves. Needs Rubber Sleeves! Click to view.">
          🦾 Needs Sleeves
        </span>
      `;
    }

    // Fully equipped - return empty so compliant employees have clean rows without visual noise
    return '';
  }

  /**
   * Opens the main Rubber PPE Tracker Modal
   */
  openModal(targetFilter = null) {
    const modal = document.getElementById('rubber-ppe-tracking-modal');
    const body = document.getElementById('rubber-ppe-modal-body');
    if (!modal || !body) return;

    if (targetFilter) {
      this.currentFilter = targetFilter;
    }

    this.compileAuditData();
    this.renderModalContent(body);
    modal.classList.add('active');
  }

  /**
   * Opens modal pre-filtered for a specific employee
   */
  openModalForEmployee(employeeName) {
    this.searchQuery = employeeName || '';
    this.currentFilter = 'all_tracked';
    this.openModal();
  }

  closeModal() {
    const modal = document.getElementById('rubber-ppe-tracking-modal');
    if (modal) modal.classList.remove('active');
  }

  setFilter(filterKey) {
    this.currentFilter = filterKey;
    const body = document.getElementById('rubber-ppe-modal-body');
    if (body) this.renderModalContent(body);
  }

  setClassificationFilter(val) {
    this.classificationFilter = val;
    const body = document.getElementById('rubber-ppe-modal-body');
    if (body) this.renderModalContent(body);
  }

  setLocationFilter(val) {
    this.locationFilter = val;
    const body = document.getElementById('rubber-ppe-modal-body');
    if (body) this.renderModalContent(body);
  }

  setSearchQuery(q) {
    this.searchQuery = q || '';
    const body = document.getElementById('rubber-ppe-modal-body');
    if (body) this.renderModalContent(body);
  }

  /**
   * Main Modal Renderer
   */
  renderModalContent(container) {
    if (!container) return;
    const audit = this.compileAuditData();
    const { summary, records, locations } = audit;

    // Filter records according to user controls
    const filteredRecords = records.filter(rec => {
      // 1. Primary Filter Tab
      if (this.currentFilter === 'all_missing' && (!rec.isMissingAny || rec.isExcluded)) return false;
      if (this.currentFilter === 'missing_gloves' && (!rec.missingGloves || rec.isExcluded)) return false;
      if (this.currentFilter === 'missing_sleeves' && (!rec.missingSleeves || rec.isExcluded)) return false;
      if (this.currentFilter === 'missing_both' && (!rec.isMissingBoth || rec.isExcluded)) return false;
      if (this.currentFilter === 'fully_equipped' && (!rec.isFullyEquipped || rec.isExcluded)) return false;
      if (this.currentFilter === 'staged_for_delivery' && (!rec.isStagedForDelivery || rec.isExcluded)) return false;
      if (this.currentFilter === 'excluded' && !rec.isExcluded) return false;
      if (this.currentFilter === 'in_purchase_needs' && (!rec.isMissingAny || (!rec.gloveInNeeds && !rec.sleeveInNeeds) || rec.isExcluded)) return false;
      if (this.currentFilter === 'needs_queue' && ((!rec.needsGlovesToPurchase && !rec.needsSleevesToPurchase) || rec.isExcluded)) return false;

      // 2. Classification Filter
      if (this.classificationFilter !== 'all') {
        if (this.classificationFilter === 'ap1_3' && rec.classMeta.tier !== 'ap1_3') return false;
        if (this.classificationFilter === 'ap4_7' && rec.classMeta.tier !== 'ap4_7') return false;
        if (this.classificationFilter === 'jry' && rec.classMeta.tier !== 'jry') return false;
        if (this.classificationFilter === 'f' && rec.classMeta.tier !== 'f') return false;
        if (this.classificationFilter === 'gf' && rec.classMeta.tier !== 'gf') return false;
        if (this.classificationFilter === 'sup' && rec.classMeta.tier !== 'sup') return false;
        if (this.classificationFilter === 'supervision_foreman' && !['sup', 'gf', 'f'].includes(rec.classMeta.tier)) return false;
      }

      // 3. Location Filter
      if (this.locationFilter !== 'all') {
        if (rec.location.toLowerCase() !== this.locationFilter.toLowerCase()) return false;
      }

      // 4. Search Filter
      if (this.searchQuery) {
        const q = this.searchQuery.toLowerCase().trim();
        const match = rec.name.toLowerCase().includes(q) ||
                      rec.classification.toLowerCase().includes(q) ||
                      rec.jobNumber.toLowerCase().includes(q) ||
                      rec.location.toLowerCase().includes(q) ||
                      String(rec.gloveSize).toLowerCase().includes(q) ||
                      String(rec.sleeveSize).toLowerCase().includes(q);
        if (!match) return false;
      }

      return true;
    });

    container.innerHTML = `
      <div class="ppe-tracking-container" style="display: flex; flex-direction: column; gap: 16px;">
        
        <!-- Rule Notice Header Banner -->
        <div class="ppe-rule-banner" style="background: linear-gradient(135deg, rgba(30, 41, 59, 0.95), rgba(15, 23, 42, 0.98)); border: 1px solid rgba(59, 130, 246, 0.35); border-left: 5px solid #3b82f6; border-radius: 8px; padding: 12px 16px; display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap;">
          <div style="display: flex; align-items: flex-start; gap: 12px;">
            <span style="font-size: 24px; line-height: 1;">📋</span>
            <div>
              <div style="font-size: 13.5px; font-weight: 700; color: #f8fafc; margin-bottom: 2px;">
                Rubber PPE Requirements by Classification
              </div>
              <div style="font-size: 12px; color: #94a3b8; line-height: 1.45;">
                <span style="color: #60a5fa; font-weight: 600;">AP 1–3:</span> Rubber Gloves <strong style="color: #4ade80;">ONLY</strong> (Sleeves not required). 
                <span style="margin: 0 4px; color: #475569;">•</span>
                <span style="color: #f59e0b; font-weight: 600;">AP 4–7:</span> Rubber Gloves <strong style="color: #fbbf24;">AND</strong> Sleeves (advancing to AP 4 triggers sleeve requirement).
                <span style="margin: 0 4px; color: #475569;">•</span>
                <span style="color: #38bdf8; font-weight: 600;">JRY:</span> Rubber Gloves <strong style="color: #7dd3fc;">AND</strong> Sleeves both required.
                <span style="margin: 0 4px; color: #475569;">•</span>
                <span style="color: #a855f7; font-weight: 600;">SUP, GF, F:</span> Rubber Gloves <strong style="color: #c084fc;">AND</strong> Sleeves both required.
              </div>
            </div>
          </div>
          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
            <button class="btn btn-warning" onclick="window.ppeTrackingEngine.promptAddAllMissingToPurchaseNeeds()" style="background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); color: #ffffff; border: none; font-size: 12px; font-weight: 700; padding: 6px 14px; border-radius: 4px; display: flex; align-items: center; gap: 6px; box-shadow: 0 2px 6px rgba(245, 158, 11, 0.35); cursor: pointer;" title="Add all active employees with missing rubber gloves or sleeves to Purchase Needs (Immediate Urgency)">
              <span>🛒</span> Add All Missing to Purchase Needs ${summary.totalItemsToQueue > 0 ? `<span class="badge" style="background: rgba(0,0,0,0.3); color: #fff; font-size: 10px; padding: 1px 6px; border-radius: 8px;">${summary.totalItemsToQueue}</span>` : ''}
            </button>
            <button class="btn btn-secondary" onclick="window.ppeTrackingEngine.openPurchaseNeedsView()" style="font-size: 12px; font-weight: 600; padding: 6px 12px; border-color: rgba(16, 185, 129, 0.4); color: #6ee7b7; display: flex; align-items: center; gap: 6px;" title="Open Purchase Orders & Purchase Needs workspace">
              <span>📋</span> Purchase Needs
            </button>
            <button class="btn btn-secondary" onclick="window.ppeTrackingEngine.openExclusionsDialog()" style="font-size: 12px; font-weight: 600; padding: 6px 12px; border-color: rgba(148, 163, 184, 0.4); color: #cbd5e1; display: flex; align-items: center; gap: 6px;" title="Manage employees excluded from PPE tracking">
              <span>🚫</span> Manage Exclusions ${this.excludedEmployeeMap.size > 0 ? `(${this.excludedEmployeeMap.size})` : ''}
            </button>
            <button class="btn btn-secondary" onclick="window.ppeTrackingEngine.exportToCsv()" style="font-size: 12px; font-weight: 600; padding: 6px 12px; border-color: rgba(59, 130, 246, 0.4); color: #93c5fd; display: flex; align-items: center; gap: 6px;" title="Export current filtered list to CSV">
              <span>📥</span> Export CSV
            </button>
            <button class="btn btn-secondary" onclick="window.ppeTrackingEngine.openModal()" style="font-size: 12px; padding: 6px 10px; color: #cbd5e1;" title="Refresh audit data">
              <span>🔄</span> Refresh
            </button>
          </div>
        </div>

        <!-- KPI Metric Cards Grid -->
        <div class="ppe-metrics-grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px;">
          
          <div class="ppe-stat-card ${this.currentFilter === 'all_missing' ? 'active-stat' : ''}" 
               onclick="window.ppeTrackingEngine.setFilter('all_missing')"
               style="background: ${this.currentFilter === 'all_missing' ? 'rgba(239, 68, 68, 0.22)' : 'rgba(239, 68, 68, 0.08)'}; border: 1px solid ${this.currentFilter === 'all_missing' ? '#ef4444' : 'rgba(239, 68, 68, 0.3)'}; border-radius: 8px; padding: 10px 14px; cursor: pointer; transition: all 0.15s ease;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <span style="font-size: 11px; font-weight: 700; color: #f87171; text-transform: uppercase; letter-spacing: 0.5px;">All Missing</span>
              <span style="font-size: 16px;">🚨</span>
            </div>
            <div style="font-size: 24px; font-weight: 800; color: #fecaca; line-height: 1;">${summary.totalMissingAny}</div>
            <div style="font-size: 11px; color: #f87171; margin-top: 4px;">Needs Gloves or Sleeves</div>
          </div>

          <div class="ppe-stat-card ${this.currentFilter === 'missing_gloves' ? 'active-stat' : ''}"
               onclick="window.ppeTrackingEngine.setFilter('missing_gloves')"
               style="background: ${this.currentFilter === 'missing_gloves' ? 'rgba(14, 165, 233, 0.22)' : 'rgba(14, 165, 233, 0.08)'}; border: 1px solid ${this.currentFilter === 'missing_gloves' ? '#0ea5e9' : 'rgba(14, 165, 233, 0.3)'}; border-radius: 8px; padding: 10px 14px; cursor: pointer; transition: all 0.15s ease;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <span style="font-size: 11px; font-weight: 700; color: #38bdf8; text-transform: uppercase; letter-spacing: 0.5px;">Needs Gloves</span>
              <span style="font-size: 16px;">🧤</span>
            </div>
            <div style="font-size: 24px; font-weight: 800; color: #bae6fd; line-height: 1;">${summary.totalMissingGloves}</div>
            <div style="font-size: 11px; color: #38bdf8; margin-top: 4px;">No gloves assigned</div>
          </div>

          <div class="ppe-stat-card ${this.currentFilter === 'missing_sleeves' ? 'active-stat' : ''}"
               onclick="window.ppeTrackingEngine.setFilter('missing_sleeves')"
               style="background: ${this.currentFilter === 'missing_sleeves' ? 'rgba(168, 85, 247, 0.22)' : 'rgba(168, 85, 247, 0.08)'}; border: 1px solid ${this.currentFilter === 'missing_sleeves' ? '#a855f7' : 'rgba(168, 85, 247, 0.3)'}; border-radius: 8px; padding: 10px 14px; cursor: pointer; transition: all 0.15s ease;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <span style="font-size: 11px; font-weight: 700; color: #c084fc; text-transform: uppercase; letter-spacing: 0.5px;">Needs Sleeves</span>
              <span style="font-size: 16px;">🦾</span>
            </div>
            <div style="font-size: 24px; font-weight: 800; color: #e9d5ff; line-height: 1;">${summary.totalMissingSleeves}</div>
            <div style="font-size: 11px; color: #c084fc; margin-top: 4px;">AP 4–7, JRY, SUP, GF, F</div>
          </div>

          <div class="ppe-stat-card ${this.currentFilter === 'missing_both' ? 'active-stat' : ''}"
               onclick="window.ppeTrackingEngine.setFilter('missing_both')"
               style="background: ${this.currentFilter === 'missing_both' ? 'rgba(225, 29, 72, 0.22)' : 'rgba(225, 29, 72, 0.08)'}; border: 1px solid ${this.currentFilter === 'missing_both' ? '#e11d48' : 'rgba(225, 29, 72, 0.3)'}; border-radius: 8px; padding: 10px 14px; cursor: pointer; transition: all 0.15s ease;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <span style="font-size: 11px; font-weight: 700; color: #fb7185; text-transform: uppercase; letter-spacing: 0.5px;">Needs Both</span>
              <span style="font-size: 16px;">⚠️</span>
            </div>
            <div style="font-size: 24px; font-weight: 800; color: #fecdd3; line-height: 1;">${summary.totalMissingBoth}</div>
            <div style="font-size: 11px; color: #fb7185; margin-top: 4px;">Zero rubber PPE</div>
          </div>

          <div class="ppe-stat-card ${this.currentFilter === 'in_purchase_needs' ? 'active-stat' : ''}"
               onclick="window.ppeTrackingEngine.setFilter('in_purchase_needs')"
               style="background: ${this.currentFilter === 'in_purchase_needs' ? 'rgba(245, 158, 11, 0.22)' : 'rgba(245, 158, 11, 0.08)'}; border: 1px solid ${this.currentFilter === 'in_purchase_needs' ? '#f59e0b' : 'rgba(245, 158, 11, 0.3)'}; border-radius: 8px; padding: 10px 14px; cursor: pointer; transition: all 0.15s ease;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <span style="font-size: 11px; font-weight: 700; color: #fbbf24; text-transform: uppercase; letter-spacing: 0.5px;">In Purchase Needs</span>
              <span style="font-size: 16px;">🛒</span>
            </div>
            <div style="font-size: 24px; font-weight: 800; color: #fef3c7; line-height: 1;">${summary.totalInPurchaseNeeds}</div>
            <div style="font-size: 11px; color: #fbbf24; margin-top: 4px;">${summary.totalItemsToQueue > 0 ? `${summary.totalItemsToQueue} unqueued` : 'All queued in Needs'}</div>
          </div>

          <div class="ppe-stat-card ${this.currentFilter === 'fully_equipped' ? 'active-stat' : ''}"
               onclick="window.ppeTrackingEngine.setFilter('fully_equipped')"
               style="background: ${this.currentFilter === 'fully_equipped' ? 'rgba(16, 185, 129, 0.22)' : 'rgba(16, 185, 129, 0.08)'}; border: 1px solid ${this.currentFilter === 'fully_equipped' ? '#10b981' : 'rgba(16, 185, 129, 0.3)'}; border-radius: 8px; padding: 10px 14px; cursor: pointer; transition: all 0.15s ease;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <span style="font-size: 11px; font-weight: 700; color: #34d399; text-transform: uppercase; letter-spacing: 0.5px;">Equipped</span>
              <span style="font-size: 16px;">✅</span>
            </div>
            <div style="font-size: 24px; font-weight: 800; color: #a7f3d0; line-height: 1;">${summary.totalFullyEquipped}</div>
            <div style="font-size: 11px; color: #34d399; margin-top: 4px;">100% Compliant</div>
          </div>

          <div class="ppe-stat-card ${this.currentFilter === 'excluded' ? 'active-stat' : ''}"
               onclick="window.ppeTrackingEngine.setFilter('excluded')"
               style="background: ${this.currentFilter === 'excluded' ? 'rgba(245, 158, 11, 0.22)' : 'rgba(245, 158, 11, 0.08)'}; border: 1px solid ${this.currentFilter === 'excluded' ? '#f59e0b' : 'rgba(245, 158, 11, 0.3)'}; border-radius: 8px; padding: 10px 14px; cursor: pointer; transition: all 0.15s ease;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <span style="font-size: 11px; font-weight: 700; color: #fbbf24; text-transform: uppercase; letter-spacing: 0.5px;">Excluded</span>
              <span style="font-size: 16px;">🚫</span>
            </div>
            <div style="font-size: 24px; font-weight: 800; color: #fde68a; line-height: 1;">${summary.totalExcluded}</div>
            <div style="font-size: 11px; color: #fbbf24; margin-top: 4px;">${summary.totalSwapsExcluded > 0 ? `${summary.totalSwapsExcluded} Crew-Locked` : 'Exempt Personnel'}</div>
          </div>

          <div class="ppe-stat-card ${this.currentFilter === 'all_tracked' ? 'active-stat' : ''}"
               onclick="window.ppeTrackingEngine.setFilter('all_tracked')"
               style="background: ${this.currentFilter === 'all_tracked' ? 'rgba(59, 130, 246, 0.22)' : 'rgba(59, 130, 246, 0.08)'}; border: 1px solid ${this.currentFilter === 'all_tracked' ? '#3b82f6' : 'rgba(59, 130, 246, 0.3)'}; border-radius: 8px; padding: 10px 14px; cursor: pointer; transition: all 0.15s ease;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <span style="font-size: 11px; font-weight: 700; color: #60a5fa; text-transform: uppercase; letter-spacing: 0.5px;">Total Tracked</span>
              <span style="font-size: 16px;">👥</span>
            </div>
            <div style="font-size: 24px; font-weight: 800; color: #bfdbfe; line-height: 1;">${summary.totalTracked}</div>
            <div style="font-size: 11px; color: #93c5fd; margin-top: 4px;">Active Personnel${summary.totalExcluded > 0 ? ` (${summary.totalExcluded} Excluded)` : ''}</div>
          </div>

        </div>

        <!-- Filter Controls Toolbar -->
        <div class="ppe-filter-toolbar" style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap; background: rgba(15, 23, 42, 0.6); border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 12px;">
          
          <!-- Filter Pills -->
          <div class="ppe-filter-pills" style="display: flex; gap: 4px; align-items: center; flex-wrap: wrap;">
            <button class="filter-pill ${this.currentFilter === 'all_missing' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('all_missing')">
              🚨 All Missing (${summary.totalMissingAny})
            </button>
            <button class="filter-pill ${this.currentFilter === 'missing_gloves' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('missing_gloves')">
              🧤 Needs Gloves (${summary.totalMissingGloves})
            </button>
            <button class="filter-pill ${this.currentFilter === 'missing_sleeves' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('missing_sleeves')">
              🦾 Needs Sleeves (${summary.totalMissingSleeves})
            </button>
            <button class="filter-pill ${this.currentFilter === 'missing_both' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('missing_both')">
              ⚠️ Needs Both (${summary.totalMissingBoth})
            </button>
            <button class="filter-pill ${this.currentFilter === 'in_purchase_needs' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('in_purchase_needs')" style="border-color: rgba(245, 158, 11, 0.45); color: #fcd34d;">
              🛒 In Needs (${summary.totalInPurchaseNeeds})
            </button>
            ${summary.totalItemsToQueue > 0 ? `
              <button class="filter-pill ${this.currentFilter === 'needs_queue' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('needs_queue')" style="border-color: rgba(239, 68, 68, 0.45); color: #fca5a5;">
                ⏳ Needs Queuing (${summary.totalItemsToQueue})
              </button>
            ` : ''}
            ${summary.totalStagedForDelivery > 0 ? `
              <button class="filter-pill ${this.currentFilter === 'staged_for_delivery' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('staged_for_delivery')" style="border-color: rgba(56, 189, 248, 0.45); color: #7dd3fc;">
                🚚 Picked For Delivery (${summary.totalStagedForDelivery})
              </button>
            ` : ''}
            <button class="filter-pill ${this.currentFilter === 'fully_equipped' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('fully_equipped')">
              ✅ Equipped (${summary.totalFullyEquipped})
            </button>
            <button class="filter-pill ${this.currentFilter === 'excluded' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('excluded')" style="${summary.totalExcluded > 0 ? 'border-color: rgba(245, 158, 11, 0.45); color: #fbbf24;' : ''}">
              🚫 Excluded (${summary.totalExcluded})
            </button>
            <button class="filter-pill ${this.currentFilter === 'all_tracked' ? 'active' : ''}" onclick="window.ppeTrackingEngine.setFilter('all_tracked')">
              All (${records.length})
            </button>
          </div>

          <div style="margin-left: auto; display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
            <!-- Classification Select -->
            <select class="filter-select" style="font-size: 11.5px; padding: 5px 8px;" onchange="window.ppeTrackingEngine.setClassificationFilter(this.value)">
              <option value="all" ${this.classificationFilter === 'all' ? 'selected' : ''}>All Classifications</option>
              <option value="ap1_3" ${this.classificationFilter === 'ap1_3' ? 'selected' : ''}>AP 1–3 (Gloves Only)</option>
              <option value="ap4_7" ${this.classificationFilter === 'ap4_7' ? 'selected' : ''}>AP 4–7 (Gloves & Sleeves)</option>
              <option value="jry" ${this.classificationFilter === 'jry' ? 'selected' : ''}>Journeyman (JRY / JL)</option>
              <option value="f" ${this.classificationFilter === 'f' ? 'selected' : ''}>Foreman (F / GTO F)</option>
              <option value="gf" ${this.classificationFilter === 'gf' ? 'selected' : ''}>General Foreman (GF)</option>
              <option value="sup" ${this.classificationFilter === 'sup' ? 'selected' : ''}>Supervisor / Supt (SUP)</option>
              <option value="supervision_foreman" ${this.classificationFilter === 'supervision_foreman' ? 'selected' : ''}>All Supervision (SUP/GF/F)</option>
            </select>

            <!-- Location Select -->
            <select class="filter-select" style="font-size: 11.5px; padding: 5px 8px;" onchange="window.ppeTrackingEngine.setLocationFilter(this.value)">
              <option value="all" ${this.locationFilter === 'all' ? 'selected' : ''}>All Locations (${locations.length})</option>
              ${locations.map(loc => `
                <option value="${this.escapeHtml(loc)}" ${this.locationFilter === loc ? 'selected' : ''}>${this.escapeHtml(loc)}</option>
              `).join('')}
            </select>

            <!-- Live Search Box -->
            <div style="position: relative;">
              <input type="text" 
                     placeholder="Search employee, job, size..." 
                     value="${this.escapeHtml(this.searchQuery)}"
                     oninput="window.ppeTrackingEngine.setSearchQuery(this.value)"
                     style="font-size: 12px; padding: 5px 26px 5px 8px; background: var(--bg-tertiary); border: 1px solid var(--border-color); color: #fff; border-radius: 4px; width: 170px;">
              ${this.searchQuery ? `
                <span onclick="window.ppeTrackingEngine.setSearchQuery('')" style="position: absolute; right: 6px; top: 50%; transform: translateY(-50%); color: #94a3b8; cursor: pointer; font-size: 11px;">✕</span>
              ` : ''}
            </div>
          </div>

        </div>

        <!-- Table View or Empty State -->
        <div class="ppe-table-card" style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.25);">
          
          <div style="padding: 10px 14px; background: rgba(0,0,0,0.15); border-bottom: 1px solid var(--border-color); display: flex; justify-content: space-between; align-items: center;">
            <div style="font-size: 13px; font-weight: 700; color: #f8fafc; display: flex; align-items: center; gap: 8px;">
              <span>👥</span>
              <span>Tracked Employees List</span>
              <span class="badge" style="background: rgba(59, 130, 246, 0.2); color: #93c5fd; font-size: 11px; padding: 1px 7px; border-radius: 10px;">
                Showing ${filteredRecords.length} of ${records.length}
              </span>
            </div>
            ${this.searchQuery || this.classificationFilter !== 'all' || this.locationFilter !== 'all' || this.currentFilter !== 'all_missing' ? `
              <button class="btn btn-xs btn-secondary" onclick="window.ppeTrackingEngine.resetFilters()" style="font-size: 11px; padding: 2px 8px; color: #94a3b8;">
                ✕ Reset Filters
              </button>
            ` : ''}
          </div>

          <div style="overflow-x: auto; max-height: 52vh;">
            <table class="data-table" style="width: 100%; border-collapse: collapse; font-size: 12.5px; text-align: left;">
              <thead>
                <tr style="background: var(--bg-tertiary); position: sticky; top: 0; z-index: 10; border-bottom: 2px solid var(--border-color);">
                  <th style="padding: 10px 12px; font-weight: 700; color: #cbd5e1;">Employee</th>
                  <th style="padding: 10px 12px; font-weight: 700; color: #cbd5e1;">Classification & Rule</th>
                  <th style="padding: 10px 12px; font-weight: 700; color: #cbd5e1;">Job / Crew</th>
                  <th style="padding: 10px 12px; font-weight: 700; color: #cbd5e1;">Location</th>
                  <th style="padding: 10px 12px; font-weight: 700; color: #cbd5e1;">Rubber Gloves</th>
                  <th style="padding: 10px 12px; font-weight: 700; color: #cbd5e1;">Rubber Sleeves</th>
                  <th style="padding: 10px 12px; font-weight: 700; color: #cbd5e1;">Status</th>
                  <th style="padding: 10px 12px; font-weight: 700; color: #cbd5e1; text-align: right;">Quick Actions</th>
                </tr>
              </thead>
              <tbody>
                ${filteredRecords.length === 0 ? `
                  <tr>
                    <td colspan="8" style="padding: 40px 20px; text-align: center; color: var(--text-muted);">
                      <div style="font-size: 32px; margin-bottom: 8px;">🎉</div>
                      <div style="font-size: 15px; font-weight: 700; color: #f8fafc; margin-bottom: 4px;">
                        ${this.currentFilter === 'excluded'
                          ? 'No Excluded Employees'
                          : (this.currentFilter === 'in_purchase_needs' ? 'No Items in Purchase Needs Yet'
                            : (this.currentFilter === 'needs_queue' ? 'All Missing PPE is Already Queued!'
                              : (this.currentFilter === 'all_missing' || this.currentFilter === 'missing_gloves' || this.currentFilter === 'missing_sleeves' ? 'No Missing Equipment!' : 'No Employees Match the Current Filters')))}
                      </div>
                      <div style="font-size: 12.5px; color: #94a3b8; max-width: 480px; margin: 0 auto;">
                        ${this.currentFilter === 'excluded'
                          ? 'No employees are currently excluded from Rubber PPE compliance tracking. Click "🚫 Exclude" on any employee row or "Manage Exclusions" above to exempt personnel.'
                          : (this.currentFilter === 'in_purchase_needs'
                            ? 'No missing rubber gloves or sleeves are currently recorded in Purchase Needs. Click "🛒 Add All Missing to Purchase Needs" above to queue items.'
                            : (this.currentFilter === 'needs_queue'
                              ? 'All active personnel missing rubber gloves or sleeves have already been queued into Purchase Needs with Immediate Urgency.'
                              : (this.currentFilter === 'all_missing' 
                                ? 'All active employees in the selected classifications are fully equipped with their required rubber gloves and sleeves.' 
                                : 'Try clearing your search query or selecting a different filter above.')))}
                      </div>
                    </td>
                  </tr>
                ` : filteredRecords.map((r, idx) => this.renderTableRow(r, idx)).join('')}
              </tbody>
            </table>
          </div>

        </div>

      </div>
    `;
  }

  /**
   * Renders a single row in the tracking table
   */
  renderTableRow(r, idx) {
    const bg = idx % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.02)';
    const clsMeta = r.classMeta;

    // Classification badge color
    let clsBadgeStyle = 'background: rgba(59, 130, 246, 0.15); color: #93c5fd; border: 1px solid rgba(59, 130, 246, 0.3);';
    if (clsMeta.tier === 'ap1_3') {
      clsBadgeStyle = 'background: rgba(16, 185, 129, 0.15); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.3);';
    } else if (clsMeta.tier === 'ap4_7') {
      clsBadgeStyle = 'background: rgba(245, 158, 11, 0.15); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.35);';
    } else if (clsMeta.tier === 'jry') {
      clsBadgeStyle = 'background: rgba(14, 165, 233, 0.18); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.4);';
    } else if (clsMeta.tier === 'f') {
      clsBadgeStyle = 'background: rgba(99, 102, 241, 0.18); color: #a5b4fc; border: 1px solid rgba(99, 102, 241, 0.35);';
    } else if (clsMeta.tier === 'gf' || clsMeta.tier === 'sup') {
      clsBadgeStyle = 'background: rgba(168, 85, 247, 0.18); color: #d8b4fe; border: 1px solid rgba(168, 85, 247, 0.35);';
    }

    // Gloves column cell
    let glovesCell = '';
    if (r.hasGloves || r.hasPickedGloves) {
      glovesCell = `
        <div style="display: flex; flex-direction: column; gap: 3px;">
          ${r.assignedGloves.map(g => `
            <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
              <span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #34d399; font-weight: 700; font-size: 11px; padding: 1px 6px; border-radius: 3px;">
                🧤 #${this.escapeHtml(g.itemNum)}
              </span>
              <span style="font-size: 11px; color: #94a3b8;">
                Sz ${this.escapeHtml(g.size)} · Cl ${this.escapeHtml(g.classVal)}
              </span>
              ${!this.isItemClassApprovedForLocation(g.classVal, this.getLocationRubberClassApproval(r.location)) ? `
                <span class="badge" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4); font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 3px;" title="Location ${this.escapeHtml(r.location)} is approved for ${this.escapeHtml(this.getLocationRubberClassApproval(r.location))} only, but this glove is Class ${this.escapeHtml(g.classVal)}!">
                  ⚠️ Unapproved Class
                </span>
              ` : ''}
              ${g.changeOutDate && g.changeOutDate !== '—' ? `
                <span class="badge" style="background: rgba(255,255,255,0.06); color: #cbd5e1; font-size: 10px; padding: 1px 4px; border-radius: 3px;" title="Change-out due date">
                  📅 ${this.escapeHtml(g.changeOutDate)}
                </span>
              ` : ''}
            </div>
          `).join('')}
          ${(r.pickedGloves || []).map(g => `
            <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
              <span class="badge" style="background: rgba(14, 165, 233, 0.2); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.45); font-weight: 700; font-size: 11px; padding: 1px 6px; border-radius: 4px;" title="${this.escapeHtml(g.pickedFor || 'Packed For Delivery')} · On ${this.escapeHtml(g.location || "Cody's Truck")}">
                🚚 Picked For Delivery (#${this.escapeHtml(g.itemNum)})
              </span>
              <span style="font-size: 11px; color: #94a3b8;">
                Sz ${this.escapeHtml(g.size)} · Cl ${this.escapeHtml(g.classVal)}
              </span>
              ${!this.isItemClassApprovedForLocation(g.classVal, this.getLocationRubberClassApproval(r.location)) ? `
                <span class="badge" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4); font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 3px;" title="Location ${this.escapeHtml(r.location)} is approved for ${this.escapeHtml(this.getLocationRubberClassApproval(r.location))} only, but this glove is Class ${this.escapeHtml(g.classVal)}!">
                  ⚠️ Unapproved Class
                </span>
              ` : ''}
            </div>
          `).join('')}
        </div>
      `;
    } else if (r.isCrewDisciplineExcluded) {
      glovesCell = `
        <div style="display: flex; align-items: center; gap: 6px;">
          <span class="badge" style="background: rgba(148, 163, 184, 0.12); color: #94a3b8; border: 1px dashed rgba(148, 163, 184, 0.3); font-size: 10.5px; padding: 2px 7px; border-radius: 4px;" title="Discipline: ${this.escapeHtml(r.crewType || 'Exempt')} crews do not require rubber PPE">
            ⚪ Not Required (${this.escapeHtml(r.crewType || 'Exempt')})
          </span>
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'gloves', '${this.escapeJs(r.gloveSize)}', '${this.escapeJs(r.location)}')"
                  style="background: rgba(59, 130, 246, 0.15); border: 1px solid rgba(59, 130, 246, 0.35); color: #93c5fd; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer;"
                  title="Assign an on-shelf glove to ${this.escapeHtml(r.name)}">
            ➕ Assign
          </button>
        </div>
      `;
    } else if (r.isSwapsExcluded) {
      glovesCell = `
        <div style="display: flex; align-items: center; gap: 6px;">
          <span class="badge" style="background: rgba(245, 158, 11, 0.12); color: #fbbf24; border: 1px dashed rgba(245, 158, 11, 0.35); font-size: 10.5px; padding: 2px 7px; border-radius: 4px;" title="Excluded from Rubber PPE tracking, Swaps & Purchase Needs while on Crew ${this.escapeHtml(r.swapsExcludedCrew || r.jobNumber)}">
            🚫 Excluded (Crew ${this.escapeHtml(r.swapsExcludedCrew || r.jobNumber)})
          </span>
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'gloves', '${this.escapeJs(r.gloveSize)}', '${this.escapeJs(r.location)}')"
                  style="background: rgba(59, 130, 246, 0.15); border: 1px solid rgba(59, 130, 246, 0.35); color: #93c5fd; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer;"
                  title="Assign an on-shelf glove to ${this.escapeHtml(r.name)}">
            ➕ Assign
          </button>
        </div>
      `;
    } else if (r.gloveOrdered) {
      const gOrd = r.gloveOrdered;
      const poText = gOrd.orderNumber ? `Order #: ${this.escapeHtml(gOrd.orderNumber)}` : 'Ordered';
      const vendorText = gOrd.vendor ? ` · ${this.escapeHtml(gOrd.vendor)}` : '';
      const dateText = gOrd.orderDate ? ` · ${this.escapeHtml(gOrd.orderDate)}` : '';
      glovesCell = `
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.4); font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 4px; display: inline-flex; align-items: center; gap: 4px;" title="Order: ${poText}${vendorText}${dateText}">
            <span>📦</span> ${poText}${vendorText}
          </span>
          <span style="font-size: 11px; color: #94a3b8;" title="Preferred Glove Size on file">
            Size: <strong style="color: #f1f5f9;">${this.escapeHtml(r.gloveSize)}</strong>
          </span>
          <button class="btn btn-xs" 
                  onclick="window.procurementEngine ? window.procurementEngine.openDeliverForEmployee('${this.escapeJs(r.name)}', 'gloves', '${this.escapeJs(r.gloveSize)}') : alert('Procurement engine not loaded')"
                  style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
                  title="Mark this ordered glove as delivered and enter item #">
            <span>🚚</span> Deliver
          </button>
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'gloves', '${this.escapeJs(r.gloveSize)}', '${this.escapeJs(r.location)}')"
                  style="background: rgba(59, 130, 246, 0.15); border: 1px solid rgba(59, 130, 246, 0.35); color: #93c5fd; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer;"
                  title="Assign an on-shelf glove instead">
            ➕ Assign
          </button>
        </div>
      `;
    } else {
      glovesCell = `
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.35); font-size: 11px; font-weight: 700; padding: 2px 6px; border-radius: 4px;">
            ❌ Not Assigned
          </span>
          <span style="font-size: 11px; color: #94a3b8;" title="Preferred Glove Size on file">
            Size: <strong style="color: #f1f5f9;">${this.escapeHtml(r.gloveSize)}</strong>
          </span>
          ${r.gloveInNeeds ? `
            <span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); font-size: 10px; padding: 2px 6px; border-radius: 4px; display: inline-flex; align-items: center; gap: 3px;" title="Rubber gloves for ${this.escapeHtml(r.name)} are queued in Purchase Needs (Urgency: Immediate)">
              <span>🛒</span> In Needs
            </span>
          ` : `
            <button class="btn btn-xs" 
                    onclick="window.ppeTrackingEngine.addToPurchaseNeeds('${this.escapeJs(r.name)}', 'gloves', '${this.escapeJs(r.gloveSize)}')"
                    style="background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.35); color: #fcd34d; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
                    title="Queue rubber gloves for ${this.escapeHtml(r.name)} in Purchase Needs (Urgency: Immediate)">
              <span>🛒</span> + Need
            </button>
          `}
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptMarkOrdered('${this.escapeJs(r.name)}', 'gloves', '${this.escapeJs(r.gloveSize)}')"
                  style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
                  title="Mark rubber gloves as Ordered for ${this.escapeHtml(r.name)}">
            <span>📦</span> Order
          </button>
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'gloves', '${this.escapeJs(r.gloveSize)}', '${this.escapeJs(r.location)}')"
                  style="background: rgba(59, 130, 246, 0.15); border: 1px solid rgba(59, 130, 246, 0.35); color: #93c5fd; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer;"
                  title="Assign an on-shelf glove to ${this.escapeHtml(r.name)}">
            ➕ Assign
          </button>
        </div>
      `;
    }

    // Sleeves column cell
    let sleevesCell = '';
    if (r.hasSleeves || r.hasPickedSleeves) {
      sleevesCell = `
        <div style="display: flex; flex-direction: column; gap: 3px;">
          ${r.assignedSleeves.map(s => `
            <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
              <span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #34d399; font-weight: 700; font-size: 11px; padding: 1px 6px; border-radius: 3px;">
                🦾 #${this.escapeHtml(s.itemNum)}
              </span>
              <span style="font-size: 11px; color: #94a3b8;">
                Sz ${this.escapeHtml(s.size)} · Cl ${this.escapeHtml(s.classVal)}
              </span>
              ${!this.isItemClassApprovedForLocation(s.classVal, this.getLocationRubberClassApproval(r.location)) ? `
                <span class="badge" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4); font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 3px;" title="Location ${this.escapeHtml(r.location)} is approved for ${this.escapeHtml(this.getLocationRubberClassApproval(r.location))} only, but this sleeve is Class ${this.escapeHtml(s.classVal)}!">
                  ⚠️ Unapproved Class
                </span>
              ` : ''}
              ${s.changeOutDate && s.changeOutDate !== '—' ? `
                <span class="badge" style="background: rgba(255,255,255,0.06); color: #cbd5e1; font-size: 10px; padding: 1px 4px; border-radius: 3px;" title="Change-out due date">
                  📅 ${this.escapeHtml(s.changeOutDate)}
                </span>
              ` : ''}
            </div>
          `).join('')}
          ${(r.pickedSleeves || []).map(s => `
            <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
              <span class="badge" style="background: rgba(14, 165, 233, 0.2); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.45); font-weight: 700; font-size: 11px; padding: 1px 6px; border-radius: 4px;" title="${this.escapeHtml(s.pickedFor || 'Packed For Delivery')} · On ${this.escapeHtml(s.location || "Cody's Truck")}">
                🚚 Picked For Delivery (#${this.escapeHtml(s.itemNum)})
              </span>
              <span style="font-size: 11px; color: #94a3b8;">
                Sz ${this.escapeHtml(s.size)} · Cl ${this.escapeHtml(s.classVal)}
              </span>
              ${!this.isItemClassApprovedForLocation(s.classVal, this.getLocationRubberClassApproval(r.location)) ? `
                <span class="badge" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4); font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 3px;" title="Location ${this.escapeHtml(r.location)} is approved for ${this.escapeHtml(this.getLocationRubberClassApproval(r.location))} only, but this sleeve is Class ${this.escapeHtml(s.classVal)}!">
                  ⚠️ Unapproved Class
                </span>
              ` : ''}
            </div>
          `).join('')}
        </div>
      `;
    } else if (!clsMeta.needsSleeves) {
      // AP 1-3 only need gloves and NOT sleeves
      sleevesCell = `
        <div style="display: flex; align-items: center; gap: 6px;">
          <span class="badge" style="background: rgba(148, 163, 184, 0.12); color: #94a3b8; border: 1px dashed rgba(148, 163, 184, 0.3); font-size: 10.5px; padding: 2px 7px; border-radius: 4px;" title="Rule: AP 1–3 only require rubber gloves. Sleeves become mandatory at AP 4.">
            ⚪ Not Required (AP 1–3)
          </span>
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'sleeves', '${this.escapeJs(r.sleeveSize)}', '${this.escapeJs(r.location)}')"
                  style="background: rgba(168, 85, 247, 0.15); border: 1px solid rgba(168, 85, 247, 0.35); color: #d8b4fe; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer;"
                  title="Assign an on-shelf sleeve to ${this.escapeHtml(r.name)}">
            ➕ Assign
          </button>
        </div>
      `;
    } else if (r.isCrewDisciplineExcluded) {
      sleevesCell = `
        <div style="display: flex; align-items: center; gap: 6px;">
          <span class="badge" style="background: rgba(148, 163, 184, 0.12); color: #94a3b8; border: 1px dashed rgba(148, 163, 184, 0.3); font-size: 10.5px; padding: 2px 7px; border-radius: 4px;" title="Discipline: ${this.escapeHtml(r.crewType || 'Exempt')} crews do not require rubber PPE">
            ⚪ Not Required (${this.escapeHtml(r.crewType || 'Exempt')})
          </span>
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'sleeves', '${this.escapeJs(r.sleeveSize)}', '${this.escapeJs(r.location)}')"
                  style="background: rgba(168, 85, 247, 0.15); border: 1px solid rgba(168, 85, 247, 0.35); color: #d8b4fe; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer;"
                  title="Assign an on-shelf sleeve to ${this.escapeHtml(r.name)}">
            ➕ Assign
          </button>
        </div>
      `;
    } else if (r.isSwapsExcluded) {
      sleevesCell = `
        <div style="display: flex; align-items: center; gap: 6px;">
          <span class="badge" style="background: rgba(245, 158, 11, 0.12); color: #fbbf24; border: 1px dashed rgba(245, 158, 11, 0.35); font-size: 10.5px; padding: 2px 7px; border-radius: 4px;" title="Excluded from Rubber PPE tracking, Swaps & Purchase Needs while on Crew ${this.escapeHtml(r.swapsExcludedCrew || r.jobNumber)}">
            🚫 Excluded (Crew ${this.escapeHtml(r.swapsExcludedCrew || r.jobNumber)})
          </span>
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'sleeves', '${this.escapeJs(r.sleeveSize)}', '${this.escapeJs(r.location)}')"
                  style="background: rgba(168, 85, 247, 0.15); border: 1px solid rgba(168, 85, 247, 0.35); color: #d8b4fe; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer;"
                  title="Assign an on-shelf sleeve to ${this.escapeHtml(r.name)}">
            ➕ Assign
          </button>
        </div>
      `;
    } else if (r.sleeveOrdered) {
      const sOrd = r.sleeveOrdered;
      const poText = sOrd.orderNumber ? `Order #: ${this.escapeHtml(sOrd.orderNumber)}` : 'Ordered';
      const vendorText = sOrd.vendor ? ` · ${this.escapeHtml(sOrd.vendor)}` : '';
      const dateText = sOrd.orderDate ? ` · ${this.escapeHtml(sOrd.orderDate)}` : '';
      sleevesCell = `
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.4); font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 4px; display: inline-flex; align-items: center; gap: 4px;" title="Order: ${poText}${vendorText}${dateText}">
            <span>📦</span> ${poText}${vendorText}
          </span>
          <span style="font-size: 11px; color: #94a3b8;" title="Preferred Sleeve Size on file">
            Size: <strong style="color: #f1f5f9;">${this.escapeHtml(r.sleeveSize)}</strong>
          </span>
          <button class="btn btn-xs" 
                  onclick="window.procurementEngine ? window.procurementEngine.openDeliverForEmployee('${this.escapeJs(r.name)}', 'sleeves', '${this.escapeJs(r.sleeveSize)}') : alert('Procurement engine not loaded')"
                  style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
                  title="Mark this ordered sleeve as delivered and enter item #">
            <span>🚚</span> Deliver
          </button>
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'sleeves', '${this.escapeJs(r.sleeveSize)}', '${this.escapeJs(r.location)}')"
                  style="background: rgba(168, 85, 247, 0.15); border: 1px solid rgba(168, 85, 247, 0.35); color: #d8b4fe; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer;"
                  title="Assign an on-shelf sleeve to ${this.escapeHtml(r.name)}">
            ➕ Assign
          </button>
        </div>
      `;
    } else {
      sleevesCell = `
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <span class="badge" style="background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.35); font-size: 11px; font-weight: 700; padding: 2px 6px; border-radius: 4px;">
            ❌ Not Assigned
          </span>
          <span style="font-size: 11px; color: #94a3b8;" title="Preferred Sleeve Size on file">
            Size: <strong style="color: #f1f5f9;">${this.escapeHtml(r.sleeveSize)}</strong>
          </span>
          ${r.sleeveInNeeds ? `
            <span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); font-size: 10px; padding: 2px 6px; border-radius: 4px; display: inline-flex; align-items: center; gap: 3px;" title="Rubber sleeves for ${this.escapeHtml(r.name)} are queued in Purchase Needs (Urgency: Immediate)">
              <span>🛒</span> In Needs
            </span>
          ` : `
            <button class="btn btn-xs" 
                    onclick="window.ppeTrackingEngine.addToPurchaseNeeds('${this.escapeJs(r.name)}', 'sleeves', '${this.escapeJs(r.sleeveSize)}')"
                    style="background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.35); color: #fcd34d; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
                    title="Queue rubber sleeves for ${this.escapeHtml(r.name)} in Purchase Needs (Urgency: Immediate)">
              <span>🛒</span> + Need
            </button>
          `}
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptMarkOrdered('${this.escapeJs(r.name)}', 'sleeves', '${this.escapeJs(r.sleeveSize)}')"
                  style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
                  title="Mark rubber sleeves as Ordered for ${this.escapeHtml(r.name)}">
            <span>📦</span> Order
          </button>
          <button class="btn btn-xs" 
                  onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'sleeves', '${this.escapeJs(r.sleeveSize)}', '${this.escapeJs(r.location)}')"
                  style="background: rgba(168, 85, 247, 0.15); border: 1px solid rgba(168, 85, 247, 0.35); color: #d8b4fe; padding: 2px 7px; font-size: 11px; border-radius: 3px; cursor: pointer;"
                  title="Assign an on-shelf sleeve to ${this.escapeHtml(r.name)}">
            ➕ Assign
          </button>
        </div>
      `;
    }

    // Overall status pill
    let overallBadge = '';
    if (r.isCrewDisciplineExcluded) {
      if (r.hasGloves && r.hasSleeves) {
        overallBadge = `
          <span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.35); font-weight: 700; font-size: 11px; padding: 3px 8px; border-radius: 4px;" title="${this.escapeHtml(r.crewType)} crew member with optional rubber gloves & sleeves assigned">
            ✅ Equipped (${this.escapeHtml(r.crewType)})
          </span>
        `;
      } else if (r.hasGloves) {
        overallBadge = `
          <span class="badge" style="background: rgba(14, 165, 233, 0.15); color: #7dd3fc; border: 1px solid rgba(14, 165, 233, 0.35); font-weight: 700; font-size: 11px; padding: 3px 8px; border-radius: 4px;" title="${this.escapeHtml(r.crewType)} crew member with optional rubber gloves assigned">
            🧤 Has Gloves (${this.escapeHtml(r.crewType)})
          </span>
        `;
      } else {
        overallBadge = `
          <span class="badge" style="background: rgba(148, 163, 184, 0.14); color: #94a3b8; border: 1px dashed rgba(148, 163, 184, 0.35); font-weight: 600; font-size: 11px; padding: 3px 8px; border-radius: 4px;" title="Discipline: ${this.escapeHtml(r.crewType)} crews do not require rubber PPE">
            ⚪ ${this.escapeHtml(r.crewType)} (Not Required)
          </span>
        `;
      }
    } else if (r.isExcluded) {
      const badgeText = '🚫 Excluded';
      const badgeTitle = r.exclusionReason || 'Exempt / Excluded from Rubber PPE compliance tracking';
      overallBadge = `
        <span class="badge" style="background: rgba(148, 163, 184, 0.18); color: #cbd5e1; border: 1px dashed rgba(148, 163, 184, 0.45); font-weight: 700; font-size: 11px; padding: 3px 8px; border-radius: 4px;" title="${this.escapeHtml(badgeTitle)}">
          ${this.escapeHtml(badgeText)}
        </span>
      `;
    } else if (r.isMissingBoth) {
      overallBadge = `
        <span class="badge" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.45); font-weight: 700; font-size: 11px; padding: 3px 8px; border-radius: 4px;">
          🚨 Needs Both
        </span>
      `;
    } else if (r.missingGloves) {
      overallBadge = `
        <span class="badge" style="background: rgba(14, 165, 233, 0.2); color: #38bdf8; border: 1px solid rgba(14, 165, 233, 0.45); font-weight: 700; font-size: 11px; padding: 3px 8px; border-radius: 4px;">
          🧤 Needs Gloves
        </span>
      `;
    } else if (r.missingSleeves) {
      overallBadge = `
        <span class="badge" style="background: rgba(168, 85, 247, 0.2); color: #d8b4fe; border: 1px solid rgba(168, 85, 247, 0.45); font-weight: 700; font-size: 11px; padding: 3px 8px; border-radius: 4px;">
          🦾 Needs Sleeves
        </span>
      `;
    } else if (r.isStagedForDelivery) {
      overallBadge = `
        <span class="badge" style="background: rgba(14, 165, 233, 0.2); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.45); font-weight: 700; font-size: 11px; padding: 3px 8px; border-radius: 4px;" title="Staged Packed For Delivery on Cody's Truck — awaiting field delivery">
          🚚 Picked For Delivery
        </span>
      `;
    } else {
      overallBadge = `
        <span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.4); font-weight: 700; font-size: 11px; padding: 3px 8px; border-radius: 4px;">
          ✅ Equipped
        </span>
      `;
    }

    return `
      <tr style="background: ${bg}; border-bottom: 1px solid rgba(255,255,255,0.05); transition: background 0.12s ease; ${r.isExcluded ? 'opacity: 0.85;' : ''}"
          onmouseover="this.style.background='rgba(255,255,255,0.04)';"
          onmouseout="this.style.background='${bg}';">
        
        <!-- Employee Name & Profile Link -->
        <td style="padding: 10px 12px;">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            <a href="javascript:void(0)" 
               onclick="if(window.employeeProfileEngine){window.employeeProfileEngine.openProfileModal('${this.escapeJs(r.name)}');}"
               style="color: #60a5fa; font-weight: 700; text-decoration: none; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;"
               onmouseover="this.style.textDecoration='underline';"
               onmouseout="this.style.textDecoration='none';"
               title="Open Employee Dossier & Equipment Profile">
              <span>👤</span>
              <span>${this.escapeHtml(r.name)}</span>
            </a>
            ${r.crewLead === 'Yes' ? '<span title="Crew Lead" style="font-size: 11px;">👑</span>' : ''}
            ${r.isSwapsExcluded ? `
              <span class="badge" style="background: rgba(245, 158, 11, 0.18); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.4); font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 4px;" title="Excluded from Rubber PPE tracking, Crew Card alerts, Swaps & Purchase Needs while on Crew ${this.escapeHtml(r.swapsExcludedCrew || r.jobNumber)}. Auto-removes if assigned to another crew.">
                🚫 Excluded (${this.escapeHtml(r.swapsExcludedCrew || r.jobNumber)})
              </span>
            ` : ''}
          </div>
        </td>

        <!-- Classification & Rule -->
        <td style="padding: 10px 12px;">
          <div style="display: flex; flex-direction: column; gap: 2px;">
            <div style="display: flex; align-items: center; gap: 6px;">
              <span class="badge" style="${clsBadgeStyle} font-size: 11px; font-weight: 800; padding: 1px 7px; border-radius: 3px;">
                ${this.escapeHtml(clsMeta.code)}
              </span>
              <span style="font-size: 11px; color: #94a3b8; font-weight: 500;">
                ${this.escapeHtml(clsMeta.label)}
              </span>
              ${r.hasSleeveApprovalOverride ? `
                <span class="badge" style="background: rgba(168, 85, 247, 0.2); color: #e9d5ff; border: 1px solid rgba(168, 85, 247, 0.45); font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 3px;" title="Employee profile has Approved for Rubber Sleeves checked">
                  ⚡ Approved for Sleeves
                </span>
              ` : ''}
            </div>
            <div style="font-size: 10px; color: ${clsMeta.needsSleeves ? '#fbbf24' : '#4ade80'};">
              ${this.escapeHtml(clsMeta.ruleSummary)}
            </div>
          </div>
        </td>

        <!-- Job / Crew -->
        <td style="padding: 10px 12px;">
          <span style="font-family: monospace; font-size: 11.5px; color: #93c5fd; background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.2); padding: 1px 5px; border-radius: 3px;">
            ${this.escapeHtml(r.jobNumber)}
          </span>
        </td>

        <!-- Location -->
        <td style="padding: 10px 12px; color: #cbd5e1; font-size: 12px;">
          📍 ${this.escapeHtml(r.location)}
        </td>

        <!-- Rubber Gloves -->
        <td style="padding: 10px 12px;">
          ${glovesCell}
        </td>

        <!-- Rubber Sleeves -->
        <td style="padding: 10px 12px;">
          ${sleevesCell}
        </td>

        <!-- Overall Status -->
        <td style="padding: 10px 12px;">
          ${overallBadge}
        </td>

        <!-- Quick Actions -->
        <td style="padding: 10px 12px; text-align: right;">
          <div style="display: inline-flex; align-items: center; gap: 5px;">
            <button class="btn btn-xs btn-secondary" 
                    onclick="if(window.employeeProfileEngine){window.employeeProfileEngine.openProfileModal('${this.escapeJs(r.name)}');}"
                    style="font-size: 11px; padding: 3px 8px; color: #93c5fd; border-color: rgba(59, 130, 246, 0.35);"
                    title="View complete employee equipment profile">
              👤 Dossier
            </button>
            ${r.isSwapsExcluded ? `
              <button class="btn btn-xs" 
                      onclick="window.ppeTrackingEngine.setEmployeeExcluded('${this.escapeJs(r.name)}', false)"
                      style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.4); color: #6ee7b7; font-size: 11px; padding: 3px 8px; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
                      title="Re-include ${this.escapeHtml(r.name)} in Swaps and Purchase Needs">
                <span>↩</span> Include in Swaps
              </button>
            ` : `
              ${(r.needsGlovesToPurchase || r.needsSleevesToPurchase) ? `
                <button class="btn btn-xs" 
                        onclick="window.ppeTrackingEngine.addToPurchaseNeedsForEmployee('${this.escapeJs(r.name)}')"
                        style="background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.35); color: #fcd34d; font-size: 11px; padding: 3px 8px; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;"
                        title="Queue unfulfilled PPE for ${this.escapeHtml(r.name)} in Purchase Needs (Urgency: Immediate)">
                  <span>🛒</span> + Need
                </button>
              ` : ''}
              ${r.missingGloves ? `
                <button class="btn btn-xs" 
                        onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'gloves', '${this.escapeJs(r.gloveSize)}', '${this.escapeJs(r.location)}')"
                        style="background: #2563eb; color: #fff; font-size: 11px; padding: 3px 8px; border-radius: 4px; border: none; cursor: pointer;"
                        title="Quick assign available rubber gloves">
                  + Glove
                </button>
              ` : ''}
              ${r.missingSleeves ? `
                <button class="btn btn-xs" 
                        onclick="window.ppeTrackingEngine.promptQuickAssign('${this.escapeJs(r.name)}', 'sleeves', '${this.escapeJs(r.sleeveSize)}', '${this.escapeJs(r.location)}')"
                        style="background: #7c3aed; color: #fff; font-size: 11px; padding: 3px 8px; border-radius: 4px; border: none; cursor: pointer;"
                        title="Quick assign available rubber sleeves">
                  + Sleeve
                </button>
              ` : ''}
              <button class="btn btn-xs btn-secondary" 
                      onclick="window.ppeTrackingEngine.promptExcludeEmployee('${this.escapeJs(r.name)}')"
                      style="font-size: 11px; padding: 3px 7px; color: #94a3b8; border-color: rgba(148, 163, 184, 0.35); cursor: pointer;"
                      title="Exclude ${this.escapeHtml(r.name)} from Swaps & Purchase Needs while on Crew ${this.escapeHtml(r.jobNumber)}">
                🚫 Exclude from Swaps
              </button>
            `}
          </div>
        </td>

      </tr>
    `;
  }

  /**
   * Retrieves preferred voltage class for an employee and equipment type
   */
  getPreferredPpeClass(displayName, itemType) {
    if (!displayName) return 'Class 2';
    const isGlove = itemType === 'gloves' || itemType === 'glove';
    
    // Defer to employeeProfileEngine if present
    if (window.employeeProfileEngine && typeof window.employeeProfileEngine.getPreferredPpeClass === 'function') {
      return window.employeeProfileEngine.getPreferredPpeClass(displayName, itemType);
    }

    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (window.localDB ? window.localDB.getSnapshot() : null);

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
   * Checks if an employee's equipment need is already queued in Purchase Needs
   */
  isItemInPurchaseNeeds(empName, itemType) {
    if (!empName) return false;
    const isGlove = itemType === 'gloves' || itemType === 'glove';
    const normName = this.normalizeName(empName);
    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (window.localDB ? window.localDB.getSnapshot() : null);
    if (!snap || !snap.tables) return false;

    const swapKey = isGlove ? 'glove_swaps' : 'sleeve_swaps';
    const swapTable = snap.tables[swapKey];
    if (swapTable && swapTable.rows) {
      const match = swapTable.rows.some(r => {
        const rEmp = String(r['Employee'] || r['Employee Name'] || '').trim();
        const rStatus = String(r['Status'] || '').trim().toLowerCase();
        const rPick = String(r['Pick List Item #'] || '').trim();
        return this.isNameMatch(rEmp, normName) && (rStatus.includes('purchase') || rPick === '—');
      });
      if (match) return true;
    }

    const needsTable = snap.tables['safety_equipment_needs'];
    if (needsTable && needsTable.rows) {
      const match = needsTable.rows.some(r => {
        const rEmp = String(r['Employee'] || '').trim();
        const rType = String(r['Item Type'] || '').trim().toLowerCase();
        const rStatus = String(r['Status'] || '').trim().toLowerCase();
        const matchesType = isGlove ? rType.includes('glove') : rType.includes('sleeve');
        return this.isNameMatch(rEmp, normName) && matchesType && !rStatus.includes('received') && !rStatus.includes('fulfilled');
      });
      if (match) return true;
    }

    return false;
  }

  /**
   * Queues an individual missing PPE item (gloves or sleeves) into Purchase Needs with Immediate Urgency
   */
  async addToPurchaseNeeds(empName, itemType, size, classVal = null, suppressRefresh = false) {
    if (!empName) return;
    const isGlove = itemType === 'gloves' || itemType === 'glove';
    const itemKey = isGlove ? 'gloves' : 'sleeves';
    const itemLabel = isGlove ? 'Rubber Gloves' : 'Rubber Sleeves';
    const swapKey = isGlove ? 'glove_swaps' : 'sleeve_swaps';
    const swapSheetName = isGlove ? 'Glove Swaps' : 'Sleeve Swaps';

    let resolvedSize = size && size !== '—' && size !== 'N/A' && size !== 'Not specified' ? String(size).trim() : '';
    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (window.localDB ? window.localDB.getSnapshot() : null);

    if (!resolvedSize && snap && snap.tables && snap.tables.employees) {
      const empRow = snap.tables.employees.rows?.find(r => this.isNameMatch(r['Employee Name'] || r['Name'] || '', empName));
      if (empRow) {
        const szVal = String(empRow[isGlove ? 'Glove Size' : 'Sleeve Size'] || '').trim();
        if (szVal && szVal !== '—' && szVal !== 'N/A') resolvedSize = szVal;
      }
    }
    if (!resolvedSize) {
      resolvedSize = isGlove ? '10' : 'Regular';
    }

    const chosenClass = classVal || this.getPreferredPpeClass(empName, itemKey);
    const normClass = chosenClass.toLowerCase().startsWith('class') ? chosenClass : `Class ${chosenClass}`;

    if (!snap || !snap.tables) {
      alert('Local database snapshot is not available.');
      return;
    }

    const swapTable = snap.tables[swapKey];
    if (swapTable && swapTable.rows) {
      const headers = swapTable.headers || [
        'Employee', 'Current Item', 'Size', 'Date Assigned', 'Change Out Date',
        'Days Left', 'Pick List Item #', 'Status', 'Picked', 'Date Changed'
      ];

      if (!headers.includes('Class')) headers.push('Class');
      if (!headers.includes('Urgency')) headers.push('Urgency');

      let existingRow = swapTable.rows.find(r => this.isNameMatch(r['Employee'] || r['Employee Name'] || '', empName));
      const fn = (this.db && typeof this.db.addMutation === 'function')
        ? this.db.addMutation.bind(this.db)
        : ((this.db && typeof this.db.queueMutation === 'function') ? this.db.queueMutation.bind(this.db) : null);

      if (existingRow) {
        existingRow['Size'] = resolvedSize;
        existingRow['Class'] = normClass;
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
          await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: swapKey, row: actualRowIdx, col: getColNum('Size'), header: 'Size', value: resolvedSize });
          await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: swapKey, row: actualRowIdx, col: getColNum('Days Left'), header: 'Days Left', value: 0 });
          if (headers.includes('Class')) {
            await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: swapKey, row: actualRowIdx, col: getColNum('Class'), header: 'Class', value: normClass });
          }
          if (headers.includes('Urgency')) {
            await fn({ action: 'UPDATE_CELL', sheetName: sName, tableKey: swapKey, row: actualRowIdx, col: getColNum('Urgency'), header: 'Urgency', value: 'Immediate' });
          }
        }
      } else {
        const newRow = {};
        headers.forEach((h, idx) => {
          if (idx === 0) newRow[h] = empName;
          else if (idx === 1) newRow[h] = '—';
          else if (idx === 2) newRow[h] = resolvedSize;
          else if (idx === 3) newRow[h] = 'N/A';
          else if (idx === 4) newRow[h] = 'N/A';
          else if (idx === 5) newRow[h] = 0;
          else if (idx === 6) newRow[h] = '—';
          else if (idx === 7) newRow[h] = 'Need to Purchase ❌';
          else if (idx === 8) newRow[h] = 'FALSE';
          else if (idx === 9) newRow[h] = '—';
          else newRow[h] = '';
        });
        newRow['Class'] = normClass;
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

    // Also update safety_equipment_needs if present
    const needsTable = snap.tables['safety_equipment_needs'];
    if (needsTable && needsTable.rows) {
      const today = new Date();
      const todayFormatted = `${String(today.getMonth() + 1).padStart(2, '0')}/${String(today.getDate()).padStart(2, '0')}/${today.getFullYear()}`;
      let existingNeed = needsTable.rows.find(r => this.isNameMatch(r['Employee'] || '', empName) && (isGlove ? (r['Item Type'] || '').includes('Glove') : (r['Item Type'] || '').includes('Sleeve')));
      if (existingNeed) {
        existingNeed['Size'] = resolvedSize;
        existingNeed['Class'] = normClass;
        existingNeed['Urgency'] = 'Immediate';
        existingNeed['Status'] = 'Pending Purchase';
      } else {
        const needsRow = {
          'Employee': empName,
          'Item Type': itemLabel,
          'Size': resolvedSize,
          'Class': normClass,
          'Urgency': 'Immediate',
          'Status': 'Pending Purchase',
          'Date Requested': todayFormatted,
          'Notes': `Added from Rubber PPE Compliance Tracker for ${empName} (Urgency: Immediate)`
        };
        needsTable.rows.push(needsRow);
      }
    }

    if (this.db && typeof this.db.markTableDirty === 'function') {
      this.db.markTableDirty('safety_equipment_needs');
    }
    if (this.db && typeof this.db.persistSnapshot === 'function') {
      await this.db.persistSnapshot(snap);
    }

    if (!suppressRefresh) {
      if (window.procurementEngine && typeof window.procurementEngine.loadData === 'function') {
        window.procurementEngine.loadData();
      }

      this.compileAuditData();
      this.updateToolbarBadge();

      const modalBody = document.getElementById('rubber-ppe-modal-body');
      if (modalBody) {
        this.renderModalContent(modalBody);
      }

      if (typeof window.showToast === 'function') {
        window.showToast(`🛒 Queued Size ${resolvedSize} (${normClass}) ${itemLabel} for ${empName} in Purchase Needs (Urgency: Immediate)`, 'success');
      }
    }
  }

  /**
   * Adds all missing PPE items for a specific employee to Purchase Needs
   */
  async addToPurchaseNeedsForEmployee(empName) {
    if (!empName) return;
    const audit = this.compileAuditData();
    const rec = audit?.records?.find(r => this.isNameMatch(r.name, empName));
    if (!rec) return;

    if (rec.isExcluded) {
      if (typeof window.showToast === 'function') {
        window.showToast(`Employee ${empName} is excluded from Rubber PPE tracking.`, 'warning');
      }
      return;
    }

    const itemsQueued = [];
    if (rec.needsGlovesToPurchase) {
      await this.addToPurchaseNeeds(rec.name, 'gloves', rec.gloveSize, null, true);
      itemsQueued.push('Rubber Gloves');
    }
    if (rec.needsSleevesToPurchase) {
      await this.addToPurchaseNeeds(rec.name, 'sleeves', rec.sleeveSize, null, true);
      itemsQueued.push('Rubber Sleeves');
    }

    if (itemsQueued.length === 0) {
      if (typeof window.showToast === 'function') {
        window.showToast(`All missing PPE items for ${empName} are already queued in Purchase Needs!`, 'info');
      }
      return;
    }

    if (window.procurementEngine && typeof window.procurementEngine.loadData === 'function') {
      window.procurementEngine.loadData();
    }

    this.compileAuditData();
    this.updateToolbarBadge();

    const modalBody = document.getElementById('rubber-ppe-modal-body');
    if (modalBody) {
      this.renderModalContent(modalBody);
    }

    if (typeof window.showToast === 'function') {
      window.showToast(`🛒 Queued ${itemsQueued.join(' and ')} for ${empName} in Purchase Needs (Urgency: Immediate)`, 'success');
    }
  }

  /**
   * Opens the Mark as Ordered modal in ProcurementEngine for an employee's PPE item.
   */
  promptMarkOrdered(empName, itemType, preferredSize) {
    if (!window.procurementEngine) {
      alert('Procurement Engine is not loaded.');
      return;
    }
    const isGlove = itemType === 'gloves';
    const targetCategory = isGlove ? 'Gloves' : 'Sleeves';
    const classVal = this.getPreferredPpeClass(empName, itemType);
    const item = {
      section: 'compliance_missing',
      itemType: targetCategory,
      typeLabel: isGlove ? '🧤 Gloves' : '🦺 Sleeves',
      size: (preferredSize && preferredSize !== '—') ? preferredSize : (isGlove ? '10' : 'Regular'),
      hasNoSize: !preferredSize || preferredSize === '—',
      classVal: classVal,
      quantity: 1,
      employees: [{ name: empName, label: empName, checked: true }],
      selected: true,
      price: 0
    };
    window.procurementEngine.openMarkOrderedModal([item]);
  }

  /**
   * Prompts user confirmation to add all unqueued missing items to Purchase Needs
   */
  async promptAddAllMissingToPurchaseNeeds() {
    const audit = this.compileAuditData();
    const records = audit?.records || [];

    const itemsToQueue = [];
    records.forEach(r => {
      if (r.isExcluded) return;
      if (r.needsGlovesToPurchase) {
        itemsToQueue.push({
          empName: r.name,
          itemType: 'gloves',
          size: r.gloveSize,
          classification: r.classification,
          location: r.location
        });
      }
      if (r.needsSleevesToPurchase) {
        itemsToQueue.push({
          empName: r.name,
          itemType: 'sleeves',
          size: r.sleeveSize,
          classification: r.classification,
          location: r.location
        });
      }
    });

    if (itemsToQueue.length === 0) {
      if (typeof window.showToast === 'function') {
        window.showToast('✅ All missing rubber gloves and sleeves are already queued in Purchase Needs!', 'info');
      } else {
        alert('All missing rubber gloves and sleeves for monitored personnel are already queued in Purchase Needs.');
      }
      return;
    }

    const gloveCount = itemsToQueue.filter(x => x.itemType === 'gloves').length;
    const sleeveCount = itemsToQueue.filter(x => x.itemType === 'sleeves').length;
    const uniqueEmployees = new Set(itemsToQueue.map(x => x.empName)).size;

    const confirmMsg = `Queue ${itemsToQueue.length} missing PPE items into Purchase Needs?\n\n` +
      `• Personnel count: ${uniqueEmployees} active employees\n` +
      `• Rubber Gloves: ${gloveCount} items\n` +
      `• Rubber Sleeves: ${sleeveCount} items\n` +
      `• Priority: HIGH 🔴 Immediate (0 days remaining)\n\n` +
      `Items will appear immediately in the Procurement & Purchase Needs workspace. Proceed?`;

    if (confirm(confirmMsg)) {
      await this.addAllMissingToPurchaseNeeds(itemsToQueue);
    }
  }

  /**
   * Batch adds multiple items to Purchase Needs in one transaction
   */
  async addAllMissingToPurchaseNeeds(itemsToQueue) {
    if (!Array.isArray(itemsToQueue) || itemsToQueue.length === 0) return;

    for (const item of itemsToQueue) {
      await this.addToPurchaseNeeds(item.empName, item.itemType, item.size, null, true);
    }

    if (window.procurementEngine && typeof window.procurementEngine.loadData === 'function') {
      window.procurementEngine.loadData();
    }

    this.compileAuditData();
    this.updateToolbarBadge();

    const modalBody = document.getElementById('rubber-ppe-modal-body');
    if (modalBody) {
      this.renderModalContent(modalBody);
    }

    if (typeof window.showToast === 'function') {
      window.showToast(`🛒 Successfully queued ${itemsToQueue.length} missing PPE items into Purchase Needs (Urgency: Immediate)!`, 'success');
    }
  }

  /**
   * Switches directly to the Procurement & Purchase Needs workspace view
   */
  openPurchaseNeedsView() {
    this.closeModal();

    if (typeof window.switchView === 'function') {
      window.switchView('procurement-view');
    } else if (window.sheetNavigator && typeof window.sheetNavigator.switchView === 'function') {
      window.sheetNavigator.switchView('procurement-view');
    } else {
      const navItem = document.querySelector('.nav-item[data-view="procurement-view"]');
      if (navItem) navItem.click();
    }

    if (window.procurementEngine && typeof window.procurementEngine.loadData === 'function') {
      window.procurementEngine.loadData();
    }
  }

  resetFilters() {
    this.currentFilter = 'all_missing';
    this.classificationFilter = 'all';
    this.locationFilter = 'all';
    this.searchQuery = '';
    const body = document.getElementById('rubber-ppe-modal-body');
    if (body) this.renderModalContent(body);
  }

  /**
   * Resolves rubber class approval for a given location (e.g. 'CL2', 'CL3', 'CL2 & CL3', 'None')
   */
  getLocationRubberClassApproval(location) {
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
          // If multiple rows exist (e.g. Helena canonical home shop vs 80-min duplicate), prefer canonical Home / 0 drive time record
          const canonical = matches.find(m => {
            const dt = Number(m['Drive Time (min)'] !== undefined ? m['Drive Time (min)'] : m['Drive Time']);
            const dir = String(m['Direction'] || '').toLowerCase();
            return dt === 0 || dir === 'home';
          });
          if (canonical) {
            match = canonical;
          } else {
            // Or prefer any entry that explicitly has a non-CL2 approval (e.g. CL2 & CL3)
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
    const app = String(locationApproval || 'CL2').trim().toUpperCase();
    if (app === 'NONE') return false;

    // Normalize class: extract numeric class if present
    let c = null;
    if (itemClass !== null && itemClass !== undefined && itemClass !== '' && itemClass !== '—' && itemClass !== '-') {
      const m = String(itemClass).match(/\b([0-4])\b/);
      if (m) c = parseInt(m[1], 10);
    }

    // Class 0 is low-voltage / meter work (not voltage-restricted by 25kV rule)
    if (c === 0) return true;

    if (c === 2) {
      return app === 'CL2' || app === 'CL2 & CL3' || app === 'BOTH';
    }
    if (c === 3) {
      return app === 'CL3' || app === 'CL2 & CL3' || app === 'BOTH';
    }

    return true; // Default allow if class not specified
  }

  getApprovalBadgeHtml(approval) {
    const app = String(approval || 'CL2').trim().toUpperCase();
    if (app === 'CL3') {
      return `<span class="badge" style="background-color: #7c3aed; color: #fff; padding: 2px 7px; border-radius: 4px; font-weight: 700; font-size: 10.5px;" title="Location is approved for Class 3 rubber PPE only">⚡ Class 3</span>`;
    }
    if (app === 'CL2 & CL3' || app === 'BOTH') {
      return `<span class="badge" style="background-color: #059669; color: #fff; padding: 2px 7px; border-radius: 4px; font-weight: 700; font-size: 10.5px;" title="Location is approved for both Class 2 and Class 3 rubber PPE">🏷️ Class 2 & 3</span>`;
    }
    if (app === 'NONE') {
      return `<span class="badge" style="background-color: #ef4444; color: #fff; padding: 2px 7px; border-radius: 4px; font-weight: 700; font-size: 10.5px;" title="Location is not approved for rubber PPE">🚫 None</span>`;
    }
    return `<span class="badge" style="background-color: #2563eb; color: #fff; padding: 2px 7px; border-radius: 4px; font-weight: 700; font-size: 10.5px;" title="Location is approved for Class 2 rubber PPE only">🏷️ Class 2</span>`;
  }

  toggleShowUnapprovedClasses(checked) {
    this.showUnapprovedClasses = Boolean(checked);
    const body = document.getElementById('ppe-quick-assign-modal-body');
    if (body) {
      this.renderQuickAssignContent(body);
    }
  }

  /**
   * Prompts quick assignment modal for gloves or sleeves
   */
  promptQuickAssign(empName, itemType, preferredSize, location) {
    this.activeAssignTarget = {
      empName,
      itemType, // 'gloves' | 'sleeves'
      preferredSize: preferredSize && preferredSize !== '—' ? preferredSize : '',
      location: location || 'Helena'
    };
    this.showUnapprovedClasses = false; // Reset toggle on each modal open

    const modal = document.getElementById('ppe-quick-assign-modal');
    const body = document.getElementById('ppe-quick-assign-modal-body');
    const title = document.getElementById('ppe-quick-assign-modal-title');
    if (!modal || !body) return;

    const itemLabel = itemType === 'gloves' ? 'Rubber Glove' : 'Rubber Sleeve';
    if (title) {
      title.innerHTML = `<span>🚚</span> Pack / Assign ${itemLabel} for <strong>${this.escapeHtml(empName)}</strong>`;
    }

    this.renderQuickAssignContent(body);
    modal.classList.add('active');
  }

  closeQuickAssignModal() {
    const modal = document.getElementById('ppe-quick-assign-modal');
    if (modal) modal.classList.remove('active');
    this.activeAssignTarget = null;
    this.showUnapprovedClasses = false;
  }

  /**
   * Renders available inventory in the quick assignment modal
   */
  renderQuickAssignContent(container) {
    if (!container || !this.activeAssignTarget) return;
    const { empName, itemType, preferredSize, location } = this.activeAssignTarget;
    const snap = this.db.getSnapshot();
    const sheetKey = itemType === 'gloves' ? 'gloves' : 'sleeves';
    const table = snap?.tables?.[sheetKey];
    const rows = table?.rows || [];

    const locApproval = this.getLocationRubberClassApproval(location);
    const showAll = Boolean(this.showUnapprovedClasses);

    // Filter items that are currently On Shelf
    const allOnShelfItems = rows.filter(r => {
      const status = String(r['Status'] || '').trim().toLowerCase();
      const assignedTo = String(r['Assigned To'] || r['Holder'] || '').trim().toLowerCase();
      return status === 'on shelf' || assignedTo === 'on shelf' || assignedTo === '';
    });

    const approvedShelfItems = allOnShelfItems.filter(r => {
      return this.isItemClassApprovedForLocation(r['Class'], locApproval);
    });

    const unapprovedCount = allOnShelfItems.length - approvedShelfItems.length;
    const onShelfItems = showAll ? allOnShelfItems : approvedShelfItems;

    // Sort by matching size first, then approved items before unapproved items, then item #
    onShelfItems.sort((a, b) => {
      const isApprovedA = this.isItemClassApprovedForLocation(a['Class'], locApproval);
      const isApprovedB = this.isItemClassApprovedForLocation(b['Class'], locApproval);
      if (isApprovedA && !isApprovedB) return -1;
      if (!isApprovedA && isApprovedB) return 1;

      const sizeA = String(a['Size'] || '').trim().toLowerCase();
      const sizeB = String(b['Size'] || '').trim().toLowerCase();
      const pref = String(preferredSize || '').trim().toLowerCase();

      const matchA = pref && sizeA === pref;
      const matchB = pref && sizeB === pref;
      if (matchA && !matchB) return -1;
      if (!matchA && matchB) return 1;
      return String(a['Glove'] || a['Sleeve'] || a['Item #'] || '').localeCompare(String(b['Glove'] || b['Sleeve'] || b['Item #'] || ''), undefined, { numeric: true });
    });

    container.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 12px;">
        <div style="background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 6px; padding: 10px 14px; font-size: 12.5px; color: #cbd5e1; display: flex; flex-direction: column; gap: 6px;">
          <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <span>Employee: <strong style="color: #60a5fa;">${this.escapeHtml(empName)}</strong></span>
              <span style="color: #475569;">•</span>
              <span>Location: <strong style="color: #f1f5f9;">${this.escapeHtml(location)}</strong></span>
              <span style="color: #475569;">•</span>
              <span>Approval: ${this.getApprovalBadgeHtml(locApproval)}</span>
              <span style="color: #475569;">•</span>
              <span>Preferred Size: <strong style="color: #fbbf24;">${this.escapeHtml(preferredSize || 'Not specified')}</strong></span>
            </div>
            <div style="font-size: 11.5px; color: #94a3b8; display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
              <div>
                Approved On Shelf: <strong style="color: #34d399;">${approvedShelfItems.length}</strong>
              </div>
              ${unapprovedCount > 0 ? `
                <label style="display: inline-flex; align-items: center; gap: 4px; font-size: 11px; cursor: pointer; color: ${showAll ? '#fbbf24' : '#94a3b8'}; background: rgba(0,0,0,0.25); padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.08); user-select: none;" title="Toggle to display items on shelf with classes not approved for ${this.escapeHtml(location)}">
                  <input type="checkbox" id="chk-show-unapproved-ppe" ${showAll ? 'checked' : ''} onchange="window.ppeTrackingEngine.toggleShowUnapprovedClasses(this.checked)" style="cursor: pointer;">
                  <span>Show ${unapprovedCount} unapproved</span>
                </label>
              ` : ''}
            </div>
          </div>
          <div style="font-size: 11px; color: #94a3b8; border-top: 1px solid rgba(255,255,255,0.06); padding-top: 6px;">
            <strong style="color: #7dd3fc;">🚚 Pack for Delivery</strong> stages on Cody's Truck (<code>Packed For Delivery</code> + <code>Picked For</code>), adds to Swaps &amp; Trip Planner <em>Picked Swaps</em>, and logs today's Helena shop pick note.
            <span style="margin: 0 5px; color: #475569;">|</span>
            <strong style="color: #6ee7b7;">✅ Assign Now</strong> marks directly <code>Assigned</code> for in-person shop handoffs.
          </div>
        </div>

        <div style="max-height: 48vh; overflow-y: auto; border: 1px solid var(--border-color); border-radius: 6px;">
          ${onShelfItems.length === 0 ? `
            <div style="padding: 30px; text-align: center; color: var(--text-muted);">
              <div style="font-size: 28px; margin-bottom: 8px;">📦</div>
              <div style="font-size: 14px; font-weight: 700; color: #f8fafc; margin-bottom: 4px;">No Approved On-Shelf Items Available</div>
              <div style="font-size: 12px; color: #94a3b8; max-width: 480px; margin: 0 auto; line-height: 1.5;">
                There are currently no items with status "On Shelf" matching <strong>${this.escapeHtml(locApproval)}</strong> rubber approval for <strong>${this.escapeHtml(location)}</strong>.
                ${unapprovedCount > 0 ? `<br><span style="color: #fbbf24;">(${unapprovedCount} items of other classes are on shelf but disallowed for this location)</span>` : ''}
              </div>
            </div>
          ` : `
            <table class="data-table" style="width: 100%; border-collapse: collapse; font-size: 12px;">
              <thead>
                <tr style="background: var(--bg-tertiary); position: sticky; top: 0; z-index: 5; border-bottom: 1px solid var(--border-color);">
                  <th style="padding: 8px 10px; color: #cbd5e1;">Item #</th>
                  <th style="padding: 8px 10px; color: #cbd5e1;">ESL ID</th>
                  <th style="padding: 8px 10px; color: #cbd5e1;">Size</th>
                  <th style="padding: 8px 10px; color: #cbd5e1;">Class</th>
                  <th style="padding: 8px 10px; color: #cbd5e1;">Test Date</th>
                  <th style="padding: 8px 10px; color: #cbd5e1;">Location</th>
                  <th style="padding: 8px 10px; text-align: right; color: #cbd5e1;">Action</th>
                </tr>
              </thead>
              <tbody>
                ${onShelfItems.map((item, idx) => {
                  const itNum = this.getItemIdentifier(item);
                  const eslId = String(item['ESL ID'] || '—').trim();
                  const size = String(item['Size'] || '—').trim();
                  const classRaw = item['Class'];
                  const classVal = (classRaw !== null && classRaw !== undefined && String(classRaw).trim() !== '') ? String(classRaw).trim() : '—';
                  const testDate = String(item['Test Date'] || '—').trim();
                  const loc = String(item['Location'] || 'Helena').trim();
                  const isApproved = this.isItemClassApprovedForLocation(classRaw, locApproval);

                  const isPreferredMatch = preferredSize && size.toLowerCase() === preferredSize.toLowerCase();
                  const rowBg = !isApproved
                    ? 'rgba(239, 68, 68, 0.05)'
                    : (isPreferredMatch ? 'rgba(59, 130, 246, 0.08)' : (idx % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.02)'));

                  return `
                    <tr style="background: ${rowBg}; border-bottom: 1px solid rgba(255,255,255,0.04);">
                      <td style="padding: 8px 10px; font-weight: 700; color: #60a5fa;">
                        #${this.escapeHtml(itNum)}
                      </td>
                      <td style="padding: 8px 10px; color: #94a3b8; font-family: monospace;">
                        ${this.escapeHtml(eslId)}
                      </td>
                      <td style="padding: 8px 10px;">
                        <span style="font-weight: ${isPreferredMatch ? '800' : '500'}; color: ${isPreferredMatch ? '#fbbf24' : '#f1f5f9'};">
                          ${this.escapeHtml(size)}
                        </span>
                        ${isPreferredMatch ? `
                          <span class="badge" style="background: rgba(245, 158, 11, 0.2); color: #fbbf24; font-size: 9px; padding: 1px 4px; border-radius: 3px; margin-left: 4px;">
                            ★ Match
                          </span>
                        ` : ''}
                      </td>
                      <td style="padding: 8px 10px; color: #cbd5e1;">
                        <span style="display: inline-flex; align-items: center; gap: 4px;">
                          <span>Cl ${this.escapeHtml(classVal)}</span>
                          ${!isApproved ? `
                            <span class="badge" style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4); font-size: 8.5px; padding: 1px 4px; border-radius: 3px;" title="Class ${classVal} is not approved for ${this.escapeHtml(location)} (${locApproval})">
                              ⚠️ Disallowed (${locApproval} only)
                            </span>
                          ` : ''}
                        </span>
                      </td>
                      <td style="padding: 8px 10px; color: #cbd5e1;">
                        ${this.escapeHtml(testDate)}
                      </td>
                      <td style="padding: 8px 10px; color: #94a3b8;">
                        ${this.escapeHtml(loc)}
                      </td>
                      <td style="padding: 8px 10px; text-align: right; white-space: nowrap;">
                        <div style="display: inline-flex; align-items: center; gap: 5px; justify-content: flex-end;">
                          ${isApproved ? `
                            <button class="btn btn-xs btn-primary"
                                    onclick="window.ppeTrackingEngine.executePackForDelivery('${this.escapeJs(itNum)}', '${this.escapeJs(sheetKey)}')"
                                    style="font-size: 11px; padding: 3px 9px; font-weight: 700; display: inline-flex; align-items: center; gap: 4px;"
                                    title="Stage Packed For Delivery on Cody's Truck for ${this.escapeHtml(empName)}, add to Swaps & Trip Planner Picked Swaps, and log Helena shop note">
                              <span>🚚</span> Pack for ${this.escapeHtml(empName.split(' ')[0])}
                            </button>
                            <button class="btn btn-xs"
                                    onclick="window.ppeTrackingEngine.executeQuickAssign('${this.escapeJs(itNum)}', '${this.escapeJs(sheetKey)}')"
                                    style="background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.4); color: #6ee7b7; font-size: 10.5px; padding: 3px 8px; font-weight: 700; border-radius: 4px; cursor: pointer;"
                                    title="Assign immediately to ${this.escapeHtml(empName)} (in-person shop handoff)">
                              ✅ Assign Now
                            </button>
                          ` : `
                            <button class="btn btn-xs"
                                    onclick="window.ppeTrackingEngine.executePackForDelivery('${this.escapeJs(itNum)}', '${this.escapeJs(sheetKey)}')"
                                    style="background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.4); color: #fca5a5; font-size: 10px; padding: 3px 8px; font-weight: 700; cursor: pointer;"
                                    title="Warning: Class ${classVal} is not approved for ${this.escapeHtml(location)}. Override and pack for delivery.">
                              ⚠️ Override & Pack
                            </button>
                            <button class="btn btn-xs"
                                    onclick="window.ppeTrackingEngine.executeQuickAssign('${this.escapeJs(itNum)}', '${this.escapeJs(sheetKey)}')"
                                    style="background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.35); color: #fda4af; font-size: 10px; padding: 3px 7px; font-weight: 600; cursor: pointer;"
                                    title="Warning: Class ${classVal} is not approved for ${this.escapeHtml(location)}. Override and assign immediately.">
                              ✅ Assign Now
                            </button>
                          `}
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          `}
        </div>
      </div>
    `;
  }

  /**
   * Keeps table.rawGrid synchronized with in-memory targetRow updates so spreadsheet views stay consistent.
   */
  _syncInventoryRowToRawGrid(table, targetRow) {
    if (!table || !targetRow || !Array.isArray(table.rawGrid) || !Array.isArray(table.headers)) return;
    const gridIdx = targetRow._rowIdx ? (targetRow._rowIdx - 1) : (table.rows ? (table.rows.indexOf(targetRow) + 1) : -1);
    if (gridIdx <= 0 || gridIdx >= table.rawGrid.length) return;
    const gridRow = table.rawGrid[gridIdx];
    if (!Array.isArray(gridRow)) return;
    table.headers.forEach((h, cIdx) => {
      if (targetRow[h] !== undefined) {
        gridRow[cIdx] = targetRow[h];
      }
    });
  }

  /**
   * Stages an on-shelf glove or sleeve as Packed For Delivery for an employee:
   * - Updates inventory row: Assigned To = Packed For Delivery, Status = Ready For Delivery,
   *   Location = Cody's Truck, Date Assigned = today, Picked For = "<Employee> Picked On YYYY-MM-DD"
   * - Adds a New Assignment row (blank Current Item #) to Glove Swaps / Sleeve Swaps so it appears
   *   on the Swaps page and in Trip Planner -> Picked Swaps
   * - Logs a completed Helena shop task on today's Trip Planner calendar board & Daily Accomplishments
   */
  async executePackForDelivery(itemIdentifier, sheetKey) {
    if (window.currentRoleMode === 'view_only') return;
    if (!this.activeAssignTarget) return;
    const { empName, location } = this.activeAssignTarget;

    const snap = this.db.getSnapshot();
    const table = snap?.tables?.[sheetKey];
    if (!table || !table.rows) return;

    const targetRow = table.rows.find(r => this.getItemIdentifier(r) === itemIdentifier);
    if (!targetRow) {
      alert(`⚠️ Item #${itemIdentifier} could not be located in ${sheetKey} table.`);
      return;
    }

    const destLoc = location || 'Helena';

    // Safety check against employee destination location rubber class approval
    const locApproval = this.getLocationRubberClassApproval(destLoc);
    const itemClass = targetRow['Class'];
    if (!this.isItemClassApprovedForLocation(itemClass, locApproval)) {
      const confirmMsg = `⚠️ LOCATION COMPLIANCE WARNING:\n\n` +
        `Location "${destLoc}" is approved for ${locApproval} rubber PPE.\n` +
        `Item #${itemIdentifier} is Class ${itemClass}.\n\n` +
        `Packing this item for ${empName} violates location rubber PPE approval standards.\n\n` +
        `Do you want to override and pack for delivery anyway?`;
      if (!confirm(confirmMsg)) {
        return;
      }
    }

    // Format local today's date (avoid UTC day shift)
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const todayFormatted = `${mm}/${dd}/${yyyy}`;
    const todayIso = `${yyyy}-${mm}-${dd}`;

    // Determine column names
    const headers = table.headers || Object.keys(targetRow);
    const assignedCol = headers.find(h => /^(assigned\s*to|holder|assigned)$/i.test(h)) || 'Assigned To';
    const statusCol = headers.find(h => /^status$/i.test(h)) || 'Status';
    const locCol = headers.find(h => /^location$/i.test(h)) || 'Location';
    const dateAssignedCol = headers.find(h => /^(date\s*assigned|date)$/i.test(h)) || 'Date Assigned';
    const chgOutCol = headers.find(h => /^(change\s*out\s*date|changeout\s*date)$/i.test(h)) || 'Change Out Date';
    const pickedCol = headers.find(h => /^picked\s*for$/i.test(h)) || 'Picked For';
    const testDateCol = headers.find(h => /^test\s*date$/i.test(h)) || 'Test Date';

    const pickedForStamp = `${empName} Picked On ${todayIso}`;

    // Apply Packed For Delivery staging updates (Notes column intentionally untouched)
    targetRow[assignedCol] = 'Packed For Delivery';
    targetRow[statusCol] = 'Ready For Delivery';
    targetRow[locCol] = "Cody's Truck";
    targetRow[dateAssignedCol] = todayFormatted;
    if (pickedCol) targetRow[pickedCol] = pickedForStamp;

    // Calculate Change Out Date for Packed For Delivery
    const testDateVal = testDateCol ? (targetRow[testDateCol] || '') : '';
    if (window.inventoryManager && typeof window.inventoryManager.calculateChangeOutDate === 'function') {
      const calc = window.inventoryManager.calculateChangeOutDate(
        todayFormatted || testDateVal,
        "Cody's Truck",
        'Packed For Delivery',
        sheetKey,
        { testDate: testDateVal }
      );
      if (calc && calc !== 'N/A' && chgOutCol) {
        targetRow[chgOutCol] = calc;
      }
    }

    this._syncInventoryRowToRawGrid(table, targetRow);

    // Queue synchronization mutations for Google Sheets
    const mutateFn = (typeof this.db.queueMutation === 'function')
      ? this.db.queueMutation.bind(this.db)
      : (typeof this.db.addMutation === 'function' ? this.db.addMutation.bind(this.db) : null);

    if (mutateFn) {
      const actualRowIdx = targetRow._rowIdx || (table.rows.indexOf(targetRow) + 2);
      const getColNum = (hName) => (headers.indexOf(hName) + 1);
      const sheetName = table.name || (sheetKey === 'gloves' ? 'Gloves' : 'Sleeves');

      const queueCol = async (colName, val) => {
        const colNum = getColNum(colName);
        if (colNum <= 0) return;
        await mutateFn({
          action: 'UPDATE_CELL',
          type: 'UPDATE_CELL',
          sheet: sheetName,
          sheetName: sheetName,
          tableKey: sheetKey,
          row: actualRowIdx,
          col: colNum,
          header: colName,
          itemIdentifier: itemIdentifier,
          value: val
        });
      };

      await queueCol(assignedCol, 'Packed For Delivery');
      await queueCol(statusCol, 'Ready For Delivery');
      await queueCol(locCol, "Cody's Truck");
      await queueCol(dateAssignedCol, todayFormatted);
      if (pickedCol) await queueCol(pickedCol, pickedForStamp);
      if (chgOutCol && targetRow[chgOutCol]) {
        await queueCol(chgOutCol, targetRow[chgOutCol]);
      }
    }

    // Record item history event
    if (typeof this.db.recordItemHistoryEvent === 'function') {
      try {
        await this.db.recordItemHistoryEvent(table.name || sheetKey, targetRow, `Packed For Delivery (${empName})`);
      } catch (e) {
        console.warn('History recording note:', e);
      }
    }

    // Persist snapshot
    if (typeof this.db.persistSnapshot === 'function') {
      await this.db.persistSnapshot(snap);
    }

    // Add New Assignment row (blank Current Item #) to Glove Swaps / Sleeve Swaps,
    // Trip Planner Picked Swaps, Helena Calendar & Daily Accomplishments
    await this.syncStagedPackedForDeliveryItem({
      sheetKey,
      itemIdentifier,
      empName,
      dateIso: todayIso,
      empDestLoc: destLoc,
      targetRow
    });

    this.closeQuickAssignModal();

    // Refresh active sheet view (Inventory or Swaps)
    if (window.sheetNavigator) {
      if (typeof window.sheetNavigator.renderActiveView === 'function') {
        window.sheetNavigator.renderActiveView();
      } else if (typeof window.sheetNavigator.renderCurrentSheet === 'function') {
        window.sheetNavigator.renderCurrentSheet();
      }
    }
  }

  /**
   * Shared canonical sync helper for ANY Glove or Sleeve staged as Packed For Delivery / Ready For Delivery
   * (called from Rubber PPE Compliance Tracker, inline Gloves/Sleeves sheet edits, Add New Item modal,
   * and startup/sync reconciliation).
   */
  async syncStagedPackedForDeliveryItem({ sheetKey, itemIdentifier, empName, dateIso = '', empDestLoc = '', targetRow = null, skipToast = false, skipCalendarNote = false } = {}) {
    if (!sheetKey || !itemIdentifier || !empName) return false;
    if (sheetKey !== 'gloves' && sheetKey !== 'sleeves') return false;

    // Resolve canonical employee name & destination city
    let canonicalName = String(empName).trim();
    let destLoc = String(empDestLoc || '').trim();
    if (typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.resolve === 'function') {
      const res = window.employeeResolver.resolve(canonicalName);
      if (res && res.match && !res.isStatus && res.employeeName) {
        canonicalName = res.employeeName;
        if (!destLoc && res.location) destLoc = res.location;
      }
    }
    const empRec = this.getEmployeeRecord(canonicalName);
    if (empRec) {
      const recName = String(empRec['Employee Name'] || empRec['Name'] || '').trim();
      if (recName) canonicalName = recName;
      if (!destLoc && empRec['Location']) {
        destLoc = (window.getPhysicalLocation ? window.getPhysicalLocation(empRec['Location']) : String(empRec['Location']).replace(/\s*\([^)]*\)\s*/g, '').trim()) || 'Helena';
      }
    }
    if (!destLoc) destLoc = 'Helena';

    const today = new Date();
    const resolvedDateIso = dateIso || `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const snap = this.db ? this.db.getSnapshot() : null;
    const invTable = snap?.tables?.[sheetKey];
    const resolvedRow = targetRow || (invTable && Array.isArray(invTable.rows)
      ? invTable.rows.find(r => this.getItemIdentifier(r) === String(itemIdentifier).trim())
      : null);

    // 1. Add / update New Assignment row (blank Current Item #) on Glove Swaps / Sleeve Swaps
    const swapKey = sheetKey === 'gloves' ? 'glove_swaps' : 'sleeve_swaps';
    try {
      if (window.swapEngine && typeof window.swapEngine.upsertNewAssignmentSwapRow === 'function') {
        await window.swapEngine.upsertNewAssignmentSwapRow(swapKey, {
          empName: canonicalName,
          itemNum: String(itemIdentifier).trim(),
          itemClass: resolvedRow ? resolvedRow['Class'] : null,
          size: resolvedRow ? (resolvedRow['Size'] || '') : '',
          invItemData: resolvedRow
        });
      } else if (this.db && typeof this.db.saveManualPick === 'function') {
        this.db.saveManualPick(swapKey, canonicalName, '', String(itemIdentifier).trim(), 'Ready For Delivery 🚚', true);
      }
    } catch (swapErr) {
      console.warn('Swap sheet staging note:', swapErr);
    }

    // 2. Record completed Helena shop pick note on Trip Planner calendar board & Daily Accomplishments
    if (!skipCalendarNote) {
      try {
        await this.recordPickedForDeliveryToTripPlanner({
          empName: canonicalName,
          sheetKey,
          itemIdentifier: String(itemIdentifier).trim(),
          dateKey: resolvedDateIso,
          empDestLoc: destLoc,
          targetRow: resolvedRow,
          skipToast
        });
      } catch (err) {
        console.warn('Trip planner pick recording note:', err);
      }
    }

    // 3. Re-compile audit data, update toolbar badge, and refresh modals/Trip Planner
    this.compileAuditData();
    const modalBody = document.getElementById('rubber-ppe-modal-body');
    const modal = document.getElementById('rubber-ppe-tracking-modal');
    if (modal && modal.classList.contains('active') && modalBody) {
      this.renderModalContent(modalBody);
    }
    this.updateToolbarBadge();

    if (window.tripPlanner) {
      if (typeof window.tripPlanner.renderPickedSwapsList === 'function') {
        window.tripPlanner.renderPickedSwapsList();
      }
      if (typeof window.tripPlanner.renderPlanner === 'function') {
        window.tripPlanner.renderPlanner();
      }
    }

    return true;
  }

  /**
   * Scans Gloves and Sleeves inventory for any manually staged Ready For Delivery / Packed For Delivery
   * items with a Picked For employee that are not yet present on Glove Swaps / Sleeve Swaps,
   * and automatically reconciles them into Swaps, Trip Planner Picked Swaps, Calendar, and Accomplishments.
   */
  async reconcileStagedRubberItemsToSwaps({ silent = true } = {}) {
    if (!this.db || window.currentRoleMode === 'view_only') return 0;
    const snap = this.db.getSnapshot();
    if (!snap || !snap.tables) return 0;

    let reconciledCount = 0;
    const configs = [
      { invKey: 'gloves', swapKey: 'glove_swaps', pickHeader: 'Pick List Glove #' },
      { invKey: 'sleeves', swapKey: 'sleeve_swaps', pickHeader: 'Pick List Sleeve #' }
    ];

    for (const cfg of configs) {
      const invTable = snap.tables[cfg.invKey];
      const swapTable = snap.tables[cfg.swapKey];
      if (!invTable || !Array.isArray(invTable.rows)) continue;

      const existingPickNums = new Set();
      if (swapTable && Array.isArray(swapTable.rows)) {
        swapTable.rows.forEach(sr => {
          const dc = String(sr['Date Changed'] || '').trim();
          const st = String(sr['Status'] || '').toLowerCase();
          if (dc || st.includes('delivered')) return;
          const pNum = String(sr['Pick List Item #'] || sr[cfg.pickHeader] || sr['Pick List'] || '').trim().toLowerCase();
          const isPicked = sr['Picked'] === true || String(sr['Picked']).toLowerCase() === 'true' || st.includes('ready for delivery');
          if (pNum && pNum !== '—' && pNum !== '-' && isPicked) {
            existingPickNums.add(pNum);
          }
        });
      }

      for (const row of invTable.rows) {
        const statusLower = String(row['Status'] || '').trim().toLowerCase();
        const holderLower = String(row['Assigned To'] || row['Holder'] || '').trim().toLowerCase();
        const isStaged = statusLower === 'ready for delivery' || statusLower === 'packed for delivery' ||
          (holderLower === 'packed for delivery' && !['on shelf', 'available', 'in stock', 'in testing', 'packed for testing', 'ready for test', 'lost', 'destroyed', 'retired'].includes(statusLower));
        if (!isStaged) continue;

        const pickedForRaw = String(row['Picked For'] || '').trim();
        if (!pickedForRaw || /\breclaim\b/i.test(pickedForRaw)) continue;

        const itemNum = this.getItemIdentifier(row);
        if (!itemNum || itemNum === '—') continue;
        if (existingPickNums.has(itemNum.toLowerCase())) continue;

        const empClean = pickedForRaw
          .replace(/\s+picked\s+on\s+.*$/i, '')
          .replace(/\s*\([^)]*\)\s*/g, ' ')
          .replace(/\s+\d{4}-\d{2}-\d{2}.*$/, '')
          .replace(/\s+\d{1,2}\/\d{1,2}\/\d{2,4}.*$/, '')
          .trim();
        if (!empClean) continue;

        // Verify this resolves to a real active employee
        const empRec = this.getEmployeeRecord(empClean);
        if (!empRec) continue;
        const empLocRaw = String(empRec['Location'] || '').toLowerCase();
        if (empLocRaw.includes('previous')) continue;

        // Extract Picked On YYYY-MM-DD (or MM/DD/YYYY from Date Assigned)
        let dateIso = '';
        const isoMatch = pickedForRaw.match(/(\d{4}-\d{2}-\d{2})/);
        if (isoMatch) {
          dateIso = isoMatch[1];
        } else {
          const da = String(row['Date Assigned'] || '').trim();
          const usMatch = da.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
          if (usMatch) {
            dateIso = `${usMatch[3]}-${usMatch[1].padStart(2, '0')}-${usMatch[2].padStart(2, '0')}`;
          }
        }

        await this.syncStagedPackedForDeliveryItem({
          sheetKey: cfg.invKey,
          itemIdentifier: itemNum,
          empName: empClean,
          dateIso,
          targetRow: row,
          skipToast: silent
        });
        existingPickNums.add(itemNum.toLowerCase());
        reconciledCount++;
      }
    }

    return reconciledCount;
  }

  /**
   * Records a picked/packed PPE item as a completed Helena shop task on today's Trip Planner
   * calendar board so it appears on the calendar and generates a Daily Accomplishments line.
   */
  async recordPickedForDeliveryToTripPlanner({ empName, sheetKey, itemIdentifier, dateKey, empDestLoc, targetRow, skipToast = false }) {
    if (!empName || !sheetKey || !itemIdentifier) return;

    if (!dateKey) {
      const today = new Date();
      dateKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    }

    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (window.localDB ? window.localDB.getSnapshot() : null);
    const empTable = snap?.tables?.employees;
    let empJob = '';
    let destCity = empDestLoc || 'Helena';
    if (empTable && empTable.rows) {
      const empRow = empTable.rows.find(r => this.isNameMatch(String(r['Employee Name'] || r['Name'] || '').trim(), empName));
      if (empRow) {
        empJob = String(empRow['Job Number'] || empRow['Job #'] || '').trim();
        if (!empDestLoc && empRow['Location']) destCity = String(empRow['Location']).trim();
      }
    }

    const isGlove = sheetKey === 'gloves';
    const itemSingular = isGlove ? 'Rubber Glove' : 'Rubber Sleeve';
    const size = targetRow ? String(targetRow['Size'] || '').trim() : '';
    const classVal = targetRow ? String(targetRow['Class'] || '').trim() : '';
    const eslId = targetRow ? String(targetRow['ESL ID'] || '').trim() : '';

    let tasks = [];
    if (window.tripPlanner && typeof window.tripPlanner.loadManualTasks === 'function') {
      tasks = window.tripPlanner.loadManualTasks() || [];
    } else if (this.db && typeof this.db.getManualTasks === 'function') {
      tasks = this.db.getManualTasks() || [];
    }

    const nowIso = new Date().toISOString();
    const specs = [];
    if (size) specs.push(`Size ${size}`);
    if (classVal) specs.push(`Class ${classVal}`);
    if (eslId && eslId !== '—') specs.push(`ESL: ${eslId}`);
    const specStr = specs.length > 0 ? ` (${specs.join(', ')})` : '';
    const crewSuffix = empJob ? ` on Crew ${empJob}` : '';
    const locSuffix = destCity ? ` (${destCity})` : '';

    const noteText = `Picked ${itemSingular} #${itemIdentifier}${specStr} for delivery to ${empName}${crewSuffix}${locSuffix}. (Recorded from Rubber PPE Tracker)`;
    const expectedTitle = `Picked ${itemSingular}: ${empName} (#${itemIdentifier})`;

    // Deduplicate: if a pick note for this exact item & employee already exists on this date (or any date for this same item #), update it in place
    const itemToken = `(#${String(itemIdentifier).trim().toLowerCase()})`;
    const existingIdx = tasks.findIndex(t => {
      const tTitle = String(t.title || '').toLowerCase();
      const tId = String(t.id || '');
      const sameItem = tTitle.includes(itemToken) && tTitle.startsWith(`picked ${itemSingular.toLowerCase()}:`);
      const sameEmp = this.isNameMatch(String(t.employee || ''), empName) || tTitle.includes(String(empName).toLowerCase());
      return (sameItem && sameEmp && (t.dateKey === dateKey || tId.startsWith('mt_ppe_pick_')));
    });

    if (existingIdx !== -1) {
      const existing = tasks[existingIdx];
      existing.title = expectedTitle;
      existing.notes = noteText;
      existing.location = 'Helena';
      existing.dateKey = dateKey;
      existing.date = dateKey;
      existing.status = 'Complete';
      existing.employee = empName;
      existing.assignedEmployees = [empName];
      existing.crewId = empJob;
      existing.crewIds = empJob ? [empJob] : [];
    } else {
      const newTask = {
        id: 'mt_ppe_pick_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
        taskCategory: 'office_task',
        isPersonal: false,
        title: expectedTitle,
        certType: '',
        crewIds: empJob ? [empJob] : [],
        crewId: empJob,
        assignedEmployees: [empName],
        employee: empName,
        instructor: 'Cody Bechdol (Self)',
        assignedTo: 'Myself',
        dateKey: dateKey,
        date: dateKey,
        location: 'Helena',
        time: '',
        priority: 'Normal',
        notes: noteText,
        status: 'Complete',
        createdAt: nowIso,
        completedAt: nowIso
      };
      tasks.push(newTask);
    }

    if (this.db && typeof this.db.saveManualTasks === 'function') {
      await this.db.saveManualTasks(tasks);
    }

    if (window.tripPlanner) {
      window.tripPlanner.manualTasks = tasks;
      if (typeof window.tripPlanner.renderPlanner === 'function') {
        window.tripPlanner.renderPlanner();
      }
      if (typeof window.tripPlanner.renderPickedSwapsList === 'function') {
        window.tripPlanner.renderPickedSwapsList();
      }
      if (typeof window.tripPlanner.notifyAccomplishmentsModal === 'function') {
        window.tripPlanner.notifyAccomplishmentsModal();
      }
    }

    if (window.timeBreakdownEngine) {
      const tbModal = document.getElementById('time-breakdown-modal');
      if (tbModal && tbModal.style.display !== 'none' && typeof window.timeBreakdownEngine.renderModal === 'function') {
        window.timeBreakdownEngine.renderModal();
      }
    }

    if (!skipToast && typeof window.showToast === 'function') {
      window.showToast(`🚚 Packed ${itemSingular} #${itemIdentifier} for ${empName} — added to Swaps, Picked Swaps, Calendar & Accomplishments!`, 'success');
    }
  }

  /**
   * Executes immediate item assignment to the employee (for in-person shop handoffs)
   */
  async executeQuickAssign(itemIdentifier, sheetKey) {
    if (window.currentRoleMode === 'view_only') return;
    if (!this.activeAssignTarget) return;
    const { empName, location } = this.activeAssignTarget;

    const snap = this.db.getSnapshot();
    const table = snap?.tables?.[sheetKey];
    if (!table || !table.rows) return;

    // Locate the row in table
    const targetRow = table.rows.find(r => this.getItemIdentifier(r) === itemIdentifier);
    if (!targetRow) {
      alert(`⚠️ Item #${itemIdentifier} could not be located in ${sheetKey} table.`);
      return;
    }

    let assignDetails = null;
    if (window.sheetNavigator && typeof window.sheetNavigator.promptAssignItemDetails === 'function') {
      assignDetails = await window.sheetNavigator.promptAssignItemDetails(itemIdentifier, empName, location);
    } else {
      const today = new Date();
      const todayFormatted = `${String(today.getMonth() + 1).padStart(2, '0')}/${String(today.getDate()).padStart(2, '0')}/${today.getFullYear()}`;
      assignDetails = { dateAssigned: todayFormatted, location };
    }

    if (!assignDetails) return; // User cancelled prompt

    const chosenDate = assignDetails.dateAssigned;
    const chosenLoc = assignDetails.location || location || 'Helena';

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

    // Determine column names
    const headers = table.headers || Object.keys(targetRow);
    const assignedCol = headers.find(h => /^(assigned\s*to|holder|assigned)$/i.test(h)) || 'Assigned To';
    const statusCol = headers.find(h => /^status$/i.test(h)) || 'Status';
    const locCol = headers.find(h => /^location$/i.test(h)) || 'Location';
    const dateAssignedCol = headers.find(h => /^(date\s*assigned|date)$/i.test(h)) || 'Date Assigned';
    const chgOutCol = headers.find(h => /^(change\s*out\s*date|changeout\s*date)$/i.test(h)) || 'Change Out Date';
    const pickedCol = headers.find(h => /^picked\s*for$/i.test(h)) || 'Picked For';
    const testDateCol = headers.find(h => /^test\s*date$/i.test(h)) || 'Test Date';

    // Apply updates
    targetRow[assignedCol] = empName;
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
        empName,
        sheetKey,
        { testDate: testDateVal }
      );
      if (calc && calc !== 'N/A' && chgOutCol) {
        targetRow[chgOutCol] = calc;
      }
    }

    this._syncInventoryRowToRawGrid(table, targetRow);

    // Queue synchronization mutations
    if (typeof this.db.queueMutation === 'function') {
      const actualRowIdx = targetRow._rowIdx || (table.rows.indexOf(targetRow) + 2);
      const getColNum = (hName) => (headers.indexOf(hName) + 1);
      const sheetName = table.name || (sheetKey === 'gloves' ? 'Gloves' : 'Sleeves');

      const queueCol = async (colName, val) => {
        const colNum = getColNum(colName);
        if (colNum <= 0) return;
        await this.db.queueMutation({
          type: 'UPDATE_CELL',
          action: 'UPDATE_CELL',
          sheet: sheetName,
          sheetName: sheetName,
          tableKey: sheetKey,
          row: actualRowIdx,
          col: colNum,
          header: colName,
          itemIdentifier: itemIdentifier,
          value: val
        });
      };

      await queueCol(assignedCol, empName);
      await queueCol(statusCol, 'Assigned');
      await queueCol(locCol, chosenLoc);
      await queueCol(dateAssignedCol, chosenDate);
      if (pickedCol) await queueCol(pickedCol, '');
      if (chgOutCol && targetRow[chgOutCol]) {
        await queueCol(chgOutCol, targetRow[chgOutCol]);
      }
    }

    // Record history event
    if (typeof this.db.recordItemHistoryEvent === 'function') {
      try {
        await this.db.recordItemHistoryEvent(table.name || sheetKey, targetRow, `Assigned to ${empName}`);
      } catch (e) {
        console.warn('History recording note:', e);
      }
    }

    // Persist snapshot
    if (typeof this.db.persistSnapshot === 'function') {
      await this.db.persistSnapshot(snap);
    }

    // Sync to Trip Planner as a completed task & notify Daily Accomplishments
    try {
      await this.recordAssignmentToTripPlanner({
        empName,
        sheetKey,
        itemIdentifier,
        chosenDate,
        chosenLoc,
        targetRow
      });
    } catch (err) {
      console.warn('Trip planner recording note:', err);
    }

    this.closeQuickAssignModal();

    // Re-render modal and update toolbar badge
    this.compileAuditData();
    const modalBody = document.getElementById('rubber-ppe-modal-body');
    if (modalBody) this.renderModalContent(modalBody);
    this.updateToolbarBadge();

    // If sheets view is open, refresh view
    if (window.sheetNavigator && typeof window.sheetNavigator.renderCurrentSheet === 'function') {
      window.sheetNavigator.renderCurrentSheet();
    }
  }

  /**
   * Records an assigned PPE item (glove or sleeve) as a completed task in the Trip Planner
   * so it appears on the Trip Planner schedule and is included in the Daily Accomplishments breakdown.
   */
  async recordAssignmentToTripPlanner({ empName, sheetKey, itemIdentifier, chosenDate, chosenLoc, targetRow }) {
    if (!empName || !sheetKey || !itemIdentifier) return;

    let dateKey = '';
    if (chosenDate) {
      const isoMatch = String(chosenDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
      const usMatch = String(chosenDate).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
      if (isoMatch) {
        dateKey = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
      } else if (usMatch) {
        dateKey = `${usMatch[3]}-${usMatch[1].padStart(2, '0')}-${usMatch[2].padStart(2, '0')}`;
      }
    }
    if (!dateKey) {
      const today = new Date();
      dateKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    }

    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (window.localDB ? window.localDB.getSnapshot() : null);
    const empTable = snap?.tables?.employees;
    let empJob = '';
    let empLocation = chosenLoc || 'Helena';
    if (empTable && empTable.rows) {
      const empRow = empTable.rows.find(r => String(r['Employee Name'] || '').trim().toLowerCase() === String(empName).trim().toLowerCase());
      if (empRow) {
        empJob = String(empRow['Job Number'] || empRow['Job #'] || '').trim();
        if (!chosenLoc && empRow['Location']) empLocation = empRow['Location'];
      }
    }

    const isGlove = sheetKey === 'gloves';
    const itemSingular = isGlove ? 'Rubber Glove' : 'Rubber Sleeve';
    const size = targetRow ? String(targetRow['Size'] || '').trim() : '';
    const classVal = targetRow ? String(targetRow['Class'] || '').trim() : '';
    const eslId = targetRow ? String(targetRow['ESL ID'] || '').trim() : '';

    let tasks = [];
    if (window.tripPlanner && typeof window.tripPlanner.loadManualTasks === 'function') {
      tasks = window.tripPlanner.loadManualTasks() || [];
    } else if (this.db && typeof this.db.getManualTasks === 'function') {
      tasks = this.db.getManualTasks() || [];
    }

    const empClean = String(empName).trim().toLowerCase();
    const keyword = isGlove ? 'glove' : 'sleeve';

    // Check if an existing pending task for this employee and equipment type is on the board
    const existingIdx = tasks.findIndex(t => {
      if (String(t.status || '').toLowerCase() === 'complete') return false;
      const tEmp = String(t.employee || '').trim().toLowerCase();
      const tTitle = String(t.title || '').toLowerCase();
      const tNotes = String(t.notes || '').toLowerCase();
      const hasEmp = tEmp === empClean || tTitle.includes(empClean) || (Array.isArray(t.assignedEmployees) && t.assignedEmployees.some(e => String(e).trim().toLowerCase() === empClean));
      if (!hasEmp) return false;
      return tTitle.includes(keyword) || tNotes.includes(keyword) || tTitle.includes('ppe');
    });

    const nowIso = new Date().toISOString();
    const specs = [];
    if (size) specs.push(`Size ${size}`);
    if (classVal) specs.push(`Class ${classVal}`);
    if (eslId && eslId !== '—') specs.push(`ESL: ${eslId}`);
    const specStr = specs.length > 0 ? ` (${specs.join(', ')})` : '';

    const noteText = `Assigned ${itemSingular} #${itemIdentifier}${specStr} to ${empName}${empJob ? ` on Crew ${empJob}` : ''} at ${empLocation}. (Recorded from Rubber PPE Tracker)`;

    if (existingIdx !== -1) {
      const t = tasks[existingIdx];
      t.status = 'Complete';
      t.completedAt = nowIso;
      t.dateKey = dateKey;
      t.date = dateKey;
      t.title = `Assigned ${itemSingular}: ${empName} (#${itemIdentifier})`;
      t.notes = t.notes ? `${t.notes}\n\n✅ ${noteText}` : noteText;
    } else {
      const newTask = {
        id: 'mt_ppe_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
        taskCategory: 'office_task',
        isPersonal: false,
        title: `Assigned ${itemSingular}: ${empName} (#${itemIdentifier})`,
        certType: '',
        crewIds: empJob ? [empJob] : [],
        crewId: empJob,
        assignedEmployees: [empName],
        employee: empName,
        instructor: 'Cody Bechdol (Self)',
        assignedTo: 'Myself',
        dateKey: dateKey,
        date: dateKey,
        location: `${empLocation}${empJob ? ` (${empJob})` : ''}`,
        time: '',
        priority: 'Normal',
        notes: noteText,
        status: 'Complete',
        createdAt: nowIso,
        completedAt: nowIso
      };
      tasks.push(newTask);
    }

    if (this.db && typeof this.db.saveManualTasks === 'function') {
      await this.db.saveManualTasks(tasks);
    }

    if (window.tripPlanner) {
      window.tripPlanner.manualTasks = tasks;
      if (typeof window.tripPlanner.renderPlanner === 'function') {
        window.tripPlanner.renderPlanner();
      }
      if (typeof window.tripPlanner.notifyAccomplishmentsModal === 'function') {
        window.tripPlanner.notifyAccomplishmentsModal();
      }
    }

    if (window.timeBreakdownEngine) {
      const tbModal = document.getElementById('time-breakdown-modal');
      if (tbModal && tbModal.style.display !== 'none' && typeof window.timeBreakdownEngine.renderModal === 'function') {
        window.timeBreakdownEngine.renderModal();
      }
    }

    if (typeof window.showToast === 'function') {
      window.showToast(`✅ Assigned ${itemSingular} #${itemIdentifier} to ${empName} and recorded to Trip Planner & Accomplishments!`, 'success');
    }
  }

  /**
   * Generates and downloads a CSV of the tracked equipment audit
   */
  exportToCsv() {
    const audit = this.compileAuditData();
    const records = audit?.records || [];

    const headers = [
      'Employee Name',
      'Classification',
      'Requirement Rule',
      'Job Number',
      'Location',
      'Excluded from Tracking',
      'Rubber Gloves Status',
      'Assigned Glove #',
      'Preferred Glove Size',
      'Rubber Sleeves Status',
      'Assigned Sleeve #',
      'Preferred Sleeve Size',
      'Queued in Purchase Needs',
      'Overall Status'
    ];

    const csvRows = [headers.join(',')];

    records.forEach(r => {
      const isExcl = r.isExcluded ? 'Yes' : 'No';
      const gloveStatus = r.hasGloves ? 'Assigned' : (r.hasPickedGloves ? 'Picked For Delivery' : 'Missing');
      const gloveItems = [
        ...r.assignedGloves.map(g => `#${g.itemNum} (${g.size})`),
        ...(r.pickedGloves || []).map(g => `#${g.itemNum} (${g.size} - Picked For Delivery)`)
      ].join('; ') || 'None';

      let sleeveStatus = 'Missing';
      if (!r.classMeta.needsSleeves) sleeveStatus = 'Not Required (AP 1-3)';
      else if (r.hasSleeves) sleeveStatus = 'Assigned';
      else if (r.hasPickedSleeves) sleeveStatus = 'Picked For Delivery';

      const sleeveItems = [
        ...r.assignedSleeves.map(s => `#${s.itemNum} (${s.size})`),
        ...(r.pickedSleeves || []).map(s => `#${s.itemNum} (${s.size} - Picked For Delivery)`)
      ].join('; ') || (r.classMeta.needsSleeves ? 'None' : 'N/A');

      let inNeedsStr = 'No';
      if (r.gloveInNeeds && r.sleeveInNeeds) inNeedsStr = 'Yes (Gloves & Sleeves)';
      else if (r.gloveInNeeds) inNeedsStr = 'Yes (Gloves)';
      else if (r.sleeveInNeeds) inNeedsStr = 'Yes (Sleeves)';

      let overall = 'Fully Equipped';
      if (r.isExcluded) overall = 'Excluded (Exempt)';
      else if (r.isMissingBoth) overall = 'Missing Both Gloves & Sleeves';
      else if (r.missingGloves) overall = 'Missing Gloves';
      else if (r.missingSleeves) overall = 'Missing Sleeves';
      else if (r.isStagedForDelivery) overall = 'Picked For Delivery';

      const row = [
        `"${String(r.name).replace(/"/g, '""')}"`,
        `"${String(r.classification).replace(/"/g, '""')}"`,
        `"${String(r.classMeta.ruleSummary).replace(/"/g, '""')}"`,
        `"${String(r.jobNumber).replace(/"/g, '""')}"`,
        `"${String(r.location).replace(/"/g, '""')}"`,
        `"${isExcl}"`,
        `"${gloveStatus}"`,
        `"${gloveItems.replace(/"/g, '""')}"`,
        `"${String(r.gloveSize).replace(/"/g, '""')}"`,
        `"${sleeveStatus}"`,
        `"${sleeveItems.replace(/"/g, '""')}"`,
        `"${String(r.sleeveSize).replace(/"/g, '""')}"`,
        `"${inNeedsStr}"`,
        `"${overall}"`
      ];
      csvRows.push(row.join(','));
    });

    const csvContent = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csvRows.join('\n'));
    const link = document.createElement('a');
    const todayStr = new Date().toISOString().split('T')[0];
    link.setAttribute('href', csvContent);
    link.setAttribute('download', `Rubber_PPE_Tracking_Audit_${todayStr}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  /**
   * Opens the Manage Exclusions modal
   */
  openExclusionsDialog() {
    const modal = document.getElementById('ppe-exclusions-modal');
    const body = document.getElementById('ppe-exclusions-modal-body');
    if (!modal || !body) return;

    this.renderExclusionsModalContent(body);
    modal.classList.add('active');
  }

  /**
   * Closes the Manage Exclusions modal
   */
  closeExclusionsModal() {
    const modal = document.getElementById('ppe-exclusions-modal');
    if (modal) modal.classList.remove('active');
  }

  /**
   * Renders the Manage Exclusions modal content
   */
  renderExclusionsModalContent(container) {
    if (!container) return;
    this.checkAndCleanCrewExclusions();
    const audit = this.compileAuditData();
    const records = audit?.records || [];

    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (window.localDB ? window.localDB.getSnapshot() : null);
    const empTable = snap?.tables?.employees;
    const allEmpRows = empTable?.rows || [];

    const availableToAdd = [];
    allEmpRows.forEach(emp => {
      const name = String(emp['Employee Name'] || emp['Name'] || '').trim();
      if (!name) return;
      const loc = String(emp['Location'] || '').toLowerCase();
      if (loc === 'previous employee' || loc.includes('previous')) return;
      const norm = this.normalizeName(name);
      if (norm === 'lost' || norm === 'in testing' || norm.includes('system placeholder')) return;
      if (!this.isEmployeeSwapsExcluded(name)) {
        availableToAdd.push({
          name,
          classification: String(emp['Job Classification'] || emp['Classification'] || '—').trim(),
          job: String(emp['Job Number'] || emp['Job #'] || '—').trim(),
          location: String(emp['Location'] || 'Helena').trim()
        });
      }
    });

    availableToAdd.sort((a, b) => a.name.localeCompare(b.name));

    const excludedEntries = Array.from(this.excludedEmployeeMap.values());

    container.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 14px;">
        <!-- Explanation Info Banner -->
        <div style="background: rgba(245, 158, 11, 0.08); border: 1px solid rgba(245, 158, 11, 0.25); border-left: 4px solid #f59e0b; border-radius: 6px; padding: 10px 14px; font-size: 12px; color: #cbd5e1; line-height: 1.45;">
          <div style="font-weight: 700; color: #fbbf24; margin-bottom: 2px;">
            Rubber PPE Tracking, Swaps & Purchase Needs Exclusions (Crew-Locked)
          </div>
          Excluded employees will <strong style="color: #f8fafc;">not show missing PPE badges on Crew Cards or the Rubber PPE Compliance Tracker</strong>, will <strong style="color: #f8fafc;">not appear on Glove or Sleeve Swaps pages</strong>, and will <strong style="color: #f8fafc;">not generate Purchase Needs orders</strong> while on their current crew. If an employee is reassigned to another crew, they are <strong style="color: #38bdf8;">automatically removed</strong> from this exclusion list and restored automatically.
        </div>

        <!-- Quick Presets -->
        <div style="background: rgba(15, 23, 42, 0.6); border: 1px solid var(--border-color); border-radius: 6px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;">
          <div style="font-size: 12px; font-weight: 700; color: #94a3b8;">
            ⚡ Quick Presets (Current Crew):
          </div>
          <div style="display: flex; gap: 6px; flex-wrap: wrap;">
            <button class="btn btn-xs btn-secondary" onclick="window.ppeTrackingEngine.excludeEmployeesByTier('sup')" style="font-size: 11px; padding: 4px 8px; color: #cbd5e1;" title="Exclude all employees with classification SUP (Superintendents/Supervisors)">
              👑 Exclude All SUP (Supervisors)
            </button>
            <button class="btn btn-xs btn-secondary" onclick="window.ppeTrackingEngine.excludeEmployeesByJobPrefix('005')" style="font-size: 11px; padding: 4px 8px; color: #cbd5e1;" title="Exclude all employees on crew prefix 005 (Office/Management/Light Duty)">
              🏢 Exclude 005- Office / Mgmt
            </button>
          </div>
        </div>

        <!-- Add Employee to Exclusions Search Bar -->
        <div style="background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; padding: 10px 14px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          <label style="font-size: 12px; font-weight: 700; color: #cbd5e1; white-space: nowrap;">
            ➕ Exclude Employee on Current Crew:
          </label>
          <select id="ppe-exclude-select-emp" style="flex: 1; min-width: 220px; font-size: 12px; padding: 6px 8px; background: var(--bg-secondary); border: 1px solid var(--border-color); color: #fff; border-radius: 4px;">
            <option value="">-- Select an employee to exclude --</option>
            ${availableToAdd.map(emp => `
              <option value="${this.escapeHtml(emp.name)}">${this.escapeHtml(emp.name)} (${this.escapeHtml(emp.classification)} · Crew ${this.escapeHtml(emp.job)} · ${this.escapeHtml(emp.location)})</option>
            `).join('')}
          </select>
          <button class="btn btn-sm btn-primary" onclick="
            const sel = document.getElementById('ppe-exclude-select-emp');
            if (sel && sel.value) {
              window.ppeTrackingEngine.setEmployeeExcluded(sel.value, true);
            }
          " style="font-size: 11.5px; padding: 5px 12px; font-weight: 700;">
            🚫 Exclude on Crew
          </button>
        </div>

        <!-- Currently Excluded Employees List -->
        <div style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; overflow: hidden;">
          <div style="padding: 8px 12px; background: rgba(0,0,0,0.15); border-bottom: 1px solid var(--border-color); display: flex; justify-content: space-between; align-items: center;">
            <div style="font-size: 12.5px; font-weight: 700; color: #f8fafc; display: flex; align-items: center; gap: 6px;">
              <span>🚫</span>
              <span>Currently Excluded from Swaps & Purchase Needs</span>
              <span class="badge" style="background: rgba(245, 158, 11, 0.2); color: #fbbf24; font-size: 10.5px; padding: 1px 6px; border-radius: 10px;">
                ${this.excludedEmployeeMap.size}
              </span>
            </div>
            ${this.excludedEmployeeMap.size > 0 ? `
              <span style="font-size: 11px; color: #94a3b8;">
                Auto-removes when employee changes crew
              </span>
            ` : ''}
          </div>

          <div style="max-height: 38vh; overflow-y: auto;">
            ${this.excludedEmployeeMap.size === 0 ? `
              <div style="padding: 28px 16px; text-align: center; color: var(--text-muted);">
                <div style="font-size: 24px; margin-bottom: 6px;">🛡️</div>
                <div style="font-size: 13.5px; font-weight: 700; color: #f8fafc; margin-bottom: 3px;">No Excluded Employees</div>
                <div style="font-size: 11.5px; color: #94a3b8;">All active personnel appear on Swaps pages and generate Purchase Needs for missing or due equipment.</div>
              </div>
            ` : `
              <table class="data-table" style="width: 100%; border-collapse: collapse; font-size: 12px;">
                <thead>
                  <tr style="background: var(--bg-tertiary); border-bottom: 1px solid var(--border-color);">
                    <th style="padding: 8px 10px; color: #cbd5e1;">Employee</th>
                    <th style="padding: 8px 10px; color: #cbd5e1;">Classification</th>
                    <th style="padding: 8px 10px; color: #cbd5e1;">Locked Crew</th>
                    <th style="padding: 8px 10px; color: #cbd5e1;">Current Crew</th>
                    <th style="padding: 8px 10px; color: #cbd5e1;">Location</th>
                    <th style="padding: 8px 10px; color: #cbd5e1;">Date Excluded</th>
                    <th style="padding: 8px 10px; text-align: right; color: #cbd5e1;">Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${excludedEntries.map(entry => {
                    const empName = (entry && typeof entry === 'object') ? entry.name : String(entry || '');
                    const lockedCrew = (entry && typeof entry === 'object') ? (entry.crew || '—') : '—';
                    const dateExcl = (entry && typeof entry === 'object') ? (entry.dateExcluded || '—') : '—';
                    const matchRec = records.find(r => this.isNameMatch(r.name, empName));
                    const cls = matchRec ? matchRec.classification : ((entry && entry.classification) || '—');
                    const curCrew = matchRec ? matchRec.jobNumber : (this.getEmployeeBaseCrew(empName) || '—');
                    const loc = matchRec ? matchRec.location : ((entry && entry.location) || '—');
                    const isMatchingCrew = Boolean(lockedCrew && curCrew && (lockedCrew === curCrew || curCrew.startsWith(lockedCrew)));

                    return `
                      <tr style="border-bottom: 1px solid rgba(255,255,255,0.04);">
                        <td style="padding: 8px 10px; font-weight: 700; color: #f1f5f9;">
                          ${this.escapeHtml(empName)}
                        </td>
                        <td style="padding: 8px 10px; color: #94a3b8;">
                          ${this.escapeHtml(cls)}
                        </td>
                        <td style="padding: 8px 10px; color: #fbbf24; font-family: monospace; font-weight: 700;">
                          ${this.escapeHtml(lockedCrew)}
                        </td>
                        <td style="padding: 8px 10px; font-family: monospace;">
                          <span style="color: ${isMatchingCrew ? '#34d399' : '#f87171'}; font-weight: 700;">
                            ${this.escapeHtml(curCrew)}
                          </span>
                          ${isMatchingCrew ? '<span style="font-size: 10px; color: #34d399; margin-left: 4px;">✓ Locked</span>' : ''}
                        </td>
                        <td style="padding: 8px 10px; color: #cbd5e1;">
                          ${this.escapeHtml(loc)}
                        </td>
                        <td style="padding: 8px 10px; color: #94a3b8; font-size: 11px;">
                          ${this.escapeHtml(dateExcl)}
                        </td>
                        <td style="padding: 8px 10px; text-align: right;">
                          <button class="btn btn-xs" onclick="window.ppeTrackingEngine.setEmployeeExcluded('${this.escapeJs(empName)}', false)" style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; font-size: 11px; padding: 2px 8px; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;">
                            <span>↩</span> Include
                          </button>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            `}
          </div>
        </div>

      </div>
    `;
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
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r');
  }
}

// Global instantiation & registration
if (typeof window !== 'undefined') {
  window.RubberPpeTrackingEngine = RubberPpeTrackingEngine;
}
