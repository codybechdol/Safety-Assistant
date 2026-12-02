/**
 * db.js - Local Database & Offline Mutation Outbox Manager
 */

/**
 * SnapshotStorage - Lightweight IndexedDB wrapper for large database snapshots.
 * Replaces localStorage (5MB limit) with IndexedDB (gigabytes quota) to prevent QuotaExceededError on tablets/mobile.
 */
class SnapshotStorage {
  static get DB_NAME() { return 'SafetyAssistantDB'; }
  static get STORE_NAME() { return 'snapshots'; }
  static get DB_VERSION() { return 1; }

  static async open() {
    if (typeof window === 'undefined' || !window.indexedDB) return null;
    return new Promise((resolve) => {
      let isDone = false;
      const timeoutId = setTimeout(() => {
        if (!isDone) {
          isDone = true;
          console.warn('SnapshotStorage.open timed out after 1500ms');
          resolve(null);
        }
      }, 1500);

      try {
        const req = window.indexedDB.open(SnapshotStorage.DB_NAME, SnapshotStorage.DB_VERSION);
        req.onblocked = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            console.warn('SnapshotStorage.open blocked by other tab or connection');
            resolve(null);
          }
        };
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(SnapshotStorage.STORE_NAME)) {
            db.createObjectStore(SnapshotStorage.STORE_NAME);
          }
        };
        req.onsuccess = (e) => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(e.target.result);
          }
        };
        req.onerror = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(null);
          }
        };
      } catch {
        if (!isDone) {
          isDone = true;
          clearTimeout(timeoutId);
          resolve(null);
        }
      }
    });
  }

  static async get(key) {
    const db = await SnapshotStorage.open();
    if (!db) return null;
    return new Promise((resolve) => {
      let isDone = false;
      const timeoutId = setTimeout(() => {
        if (!isDone) {
          isDone = true;
          console.warn(`SnapshotStorage.get('${key}') timed out after 1500ms`);
          resolve(null);
        }
      }, 1500);

      try {
        const tx = db.transaction(SnapshotStorage.STORE_NAME, 'readonly');
        const store = tx.objectStore(SnapshotStorage.STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(req.result);
          }
        };
        req.onerror = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(null);
          }
        };
        tx.onerror = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(null);
          }
        };
        tx.onabort = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(null);
          }
        };
      } catch {
        if (!isDone) {
          isDone = true;
          clearTimeout(timeoutId);
          resolve(null);
        }
      }
    });
  }

  static async set(key, value) {
    const db = await SnapshotStorage.open();
    if (!db) return false;
    return new Promise((resolve) => {
      let isDone = false;
      const timeoutId = setTimeout(() => {
        if (!isDone) {
          isDone = true;
          console.warn(`SnapshotStorage.set('${key}') timed out after 2500ms`);
          resolve(false);
        }
      }, 2500);

      try {
        const tx = db.transaction(SnapshotStorage.STORE_NAME, 'readwrite');
        const store = tx.objectStore(SnapshotStorage.STORE_NAME);
        const req = store.put(value, key);
        req.onsuccess = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(true);
          }
        };
        req.onerror = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(false);
          }
        };
        tx.onerror = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(false);
          }
        };
        tx.onabort = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(false);
          }
        };
      } catch {
        if (!isDone) {
          isDone = true;
          clearTimeout(timeoutId);
          resolve(false);
        }
      }
    });
  }

  static async delete(key) {
    const db = await SnapshotStorage.open();
    if (!db) return false;
    return new Promise((resolve) => {
      let isDone = false;
      const timeoutId = setTimeout(() => {
        if (!isDone) {
          isDone = true;
          resolve(false);
        }
      }, 1500);

      try {
        const tx = db.transaction(SnapshotStorage.STORE_NAME, 'readwrite');
        const store = tx.objectStore(SnapshotStorage.STORE_NAME);
        const req = store.delete(key);
        req.onsuccess = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(true);
          }
        };
        req.onerror = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(false);
          }
        };
        tx.onerror = () => {
          if (!isDone) {
            isDone = true;
            clearTimeout(timeoutId);
            resolve(false);
          }
        };
      } catch {
        if (!isDone) {
          isDone = true;
          clearTimeout(timeoutId);
          resolve(false);
        }
      }
    });
  }
}

class LocalDatabase {
  /**
   * Strips the "New" note marker from a notes string while preserving all other notes
   * (e.g. "New, Visual" -> "Visual", "New" -> "")
   */
  static stripNewNote(notes) {
    if (!notes) return '';
    let cleaned = String(notes)
      .replace(/(^|\s*[,;]\s*)\bnew\b(\s*[,;]\s*|$)/gi, (match, p1, p2) => {
        if (p1 && p2 && p1.includes(',') && p2.includes(',')) return ', ';
        if (p1 && p2 && p1.includes(';') && p2.includes(';')) return '; ';
        return '';
      })
      .trim();
    cleaned = cleaned.replace(/^[,;]\s*/, '').replace(/\s*[,;]$/, '').trim();
    return cleaned;
  }

  constructor() {
    this.snapshot = null;
    this.outbox = [];
    this.listeners = [];
    this._rowIndices = new Map();
    this._empAliasMap = null;
    this._lastSyncedStateSignature = '';
    this._dirtyTablesForSync = new Set();
  }

  _computeSyncedStateSignature(snapshot = this.snapshot) {
    if (!snapshot) return '';
    try {
      return JSON.stringify({
        configs: snapshot.configs || {},
        manualPicks: snapshot.manualPicks || {}
      });
    } catch {
      return '';
    }
  }

  markTableDirty(tableKeys) {
    if (!tableKeys) return;
    const list = Array.isArray(tableKeys) ? tableKeys : [tableKeys];
    for (const k of list) {
      if (k && typeof k === 'string') {
        this._dirtyTablesForSync.add(k);
      }
    }
  }

  _invalidateHistoryEngines(tableKey = null) {
    if (typeof window !== 'undefined') {
      if (window.itemStatsEngine && typeof window.itemStatsEngine.invalidateCache === 'function') {
        window.itemStatsEngine.invalidateCache();
      }
      if (window.historyIssuesEngine && typeof window.historyIssuesEngine.invalidateCache === 'function') {
        window.historyIssuesEngine.invalidateCache(tableKey);
        if (typeof window.historyIssuesEngine.updateTabBadges === 'function') {
          window.historyIssuesEngine.updateTabBadges();
        }
      }
      if (window.historyNavigator && typeof window.historyNavigator.renderCurrentHistory === 'function') {
        const activeHistKey = window.historyNavigator.currentSheetKey;
        if (!tableKey || !activeHistKey || tableKey === activeHistKey || tableKey.replace('_history', '') === activeHistKey.replace('_history', '')) {
          const historyView = document.getElementById('history-view');
          if (historyView && historyView.classList.contains('active')) {
            window.historyNavigator.renderCurrentHistory();
          }
        }
      }
    }
  }

  async init() {
    // Load snapshot from desktop API or IndexedDB / localStorage
    if (window.desktopAPI) {
      this.snapshot = await window.desktopAPI.getLocalSnapshot();
      this.outbox = await window.desktopAPI.getLocalOutbox() || [];
    } else {
      // 1. Try IndexedDB first (virtually unlimited quota)
      let loadedSnapshot = null;
      try {
        loadedSnapshot = await SnapshotStorage.get('sa_snapshot');
      } catch (e) {
        console.warn('Could not read from IndexedDB:', e);
      }

      // 2. Fallback to localStorage and auto-migrate to IndexedDB
      if (!loadedSnapshot) {
        try {
          const stored = localStorage.getItem('sa_snapshot');
          if (stored) {
            loadedSnapshot = JSON.parse(stored);
            // Migrate to IndexedDB and free localStorage
            await SnapshotStorage.set('sa_snapshot', loadedSnapshot);
            try { localStorage.removeItem('sa_snapshot'); } catch { /* ignore */ }
          }
        } catch (e) {
          console.warn('Could not read/migrate from localStorage:', e);
        }
      }

      this.snapshot = loadedSnapshot;

      try {
        const storedOutbox = localStorage.getItem('sa_outbox');
        if (storedOutbox) this.outbox = JSON.parse(storedOutbox);
      } catch {
        this.outbox = [];
      }
    }

    if (this.snapshot) {
      if (this.snapshot.tables) {
        const tt = this.snapshot.tables.training_tracking;
        if (!tt || !Array.isArray(tt.rows) || tt.rows.length === 0) {
          try {
            const resp = await fetch('./js/training-recovery.json');
            if (resp && resp.ok) {
              const recoveredTT = await resp.json();
              if (recoveredTT && Array.isArray(recoveredTT.rows) && recoveredTT.rows.length > 0) {
                this.snapshot.tables.training_tracking = recoveredTT;
                console.log(`✅ [LocalDB] Auto-restored ${recoveredTT.rows.length} Training Tracking rows from backup recovery.`);
                setTimeout(() => {
                  this.persistSnapshot(this.snapshot).catch(() => {});
                }, 200);
              }
            }
          } catch (recErr) {
            console.warn('Could not load training-recovery.json:', recErr);
          }
        }
      }
      this._lastHealDirtyTables = [];
      this.normalizeSnapshot(this.snapshot);
      this._lastSyncedStateSignature = this._computeSyncedStateSignature(this.snapshot);
      if (Array.isArray(this._lastHealDirtyTables) && this._lastHealDirtyTables.length > 0) {
        this.markTableDirty(this._lastHealDirtyTables);
        this._lastHealDirtyTables = [];
        setTimeout(() => {
          this.persistSnapshot(this.snapshot).catch(() => {});
        }, 300);
      }
    }

    this._invalidateIndices();
    this.notify();
    return this.snapshot;
  }

  getSnapshot() {
    return this.snapshot;
  }

  async setSnapshot(snapshot) {
    if (snapshot) {
      if (snapshot.isPartial && this.snapshot && this.snapshot.tables) {
        for (const [k, v] of Object.entries(snapshot.tables || {})) {
          this.snapshot.tables[k] = v;
        }
        if (snapshot.configs && this.snapshot.configs) {
          Object.assign(this.snapshot.configs, snapshot.configs);
        }
        snapshot = this.snapshot;
      } else if (this.snapshot && this.snapshot.tables && snapshot.tables) {
        // Protect local history & scanned Gmail tables from being wiped out if incoming snapshot is missing them
        const historyTableKeys = [
          'gloves_history', 'sleeves_history', 'blankets_history', 'macks_history',
          'hv_testers_history', 'phasing_sets_history', 'aed_history', 'grounds_history',
          'hot_sticks_history', 'employee_history',
          'jha_failures', 'site_audits', 'incident_reports'
        ];

        historyTableKeys.forEach(histKey => {
          const oldTable = this.snapshot.tables[histKey];
          const newTable = snapshot.tables[histKey];
          if (oldTable && oldTable.rows && oldTable.rows.length > 0) {
            // ONLY fallback to oldTable if incoming server table has no data at all
            if (!newTable || !newTable.rows || newTable.rows.length === 0) {
              snapshot.tables[histKey] = oldTable;
            }
          }
        });
      }
      this.snapshot = snapshot;
      this._invalidateIndices();
      this.unpackSnapshotToLocalState(snapshot);
      this.normalizeSnapshot(snapshot);
    }
    this.snapshot = snapshot;
    this.unpackSnapshotToLocalState(snapshot);
    this._dirtyTablesForSync.clear();
    this._lastSyncedStateSignature = this._computeSyncedStateSignature(snapshot);

    await this.persistSnapshot(snapshot);
    this._invalidateIndices();
    this.notify();
  }

  /**
   * Bundles all local app state (Trip Planner state, manual picks, dismissed tasks,
   * resolved equipment needs, aging rules, cert configs, crew import prefs, etc.)
   * into `snapshot.configs` and `snapshot.manualPicks` so Sync & Save and local persistence
   * capture 100% of the laptop's state.
   */
  bundleLocalStateIntoSnapshot(snapshot = this.snapshot) {
    if (!snapshot) return snapshot;
    if (!snapshot.configs) snapshot.configs = {};

    const readJsonKey = (lsKey) => {
      try {
        const raw = localStorage.getItem(lsKey);
        if (raw !== null && raw !== undefined && raw !== '') {
          return JSON.parse(raw);
        }
      } catch { /* ignore */ }
      return undefined;
    };

    try {
      const manualPicks = readJsonKey('sa_manual_picks');
      if (manualPicks && typeof manualPicks === 'object') {
        snapshot.manualPicks = Object.assign({}, snapshot.manualPicks || {}, manualPicks);
      } else if (!snapshot.manualPicks) {
        snapshot.manualPicks = {};
      }
    } catch { /* ignore */ }

    const configMappings = [
      { cfgKey: 'plannedTrips', lsKeys: ['sa_planned_trips'] },
      { cfgKey: 'manual_tasks', lsKeys: ['sa_trip_manual_tasks'] },
      { cfgKey: 'scheduled_swaps', lsKeys: ['sa_trip_scheduled_swaps', 'TRIP_PLANNER_SCHEDULED_SWAPS'] },
      { cfgKey: 'scheduled_equipment', lsKeys: ['sa_trip_scheduled_equipment', 'TRIP_PLANNER_SCHEDULED_EQUIPMENT'] },
      { cfgKey: 'scheduled_training', lsKeys: ['sa_trip_scheduled_training', 'TRIP_PLANNER_SCHEDULED_TRAINING'] },
      { cfgKey: 'swap_office_tasks', lsKeys: ['TRIP_PLANNER_SWAP_OFFICE_TASKS'] },
      { cfgKey: 'dismissed_swaps', lsKeys: ['TRIP_PLANNER_DISMISSED_SWAPS'] },
      { cfgKey: 'dismissed_trainings', lsKeys: ['TRIP_PLANNER_DISMISSED_TRAININGS'] },
      { cfgKey: 'day_order_config', lsKeys: ['TRIP_PLANNER_DAY_ORDER'] },
      { cfgKey: 'holidays', lsKeys: ['sa_holidays'] },
      { cfgKey: 'resolved_equip_needs', lsKeys: ['sa_resolved_equip_needs'] },
      { cfgKey: 'dismissed_tasks', lsKeys: ['sa_dismissed_tasks'] },
      { cfgKey: 'emp_preferred_classes', lsKeys: ['sa_emp_preferred_classes'] },
      { cfgKey: 'ppe_excluded_employees', lsKeys: ['sa_ppe_excluded_employees'] },
      { cfgKey: 'ppe_sleeve_approved_employees', lsKeys: ['sa_ppe_sleeve_approved_employees'] },
      { cfgKey: 'aging_rules_config', lsKeys: ['sa_aging_rules_config'] },
      { cfgKey: 'EXPIRING_CERTS_CONFIG', lsKeys: ['EXPIRING_CERTS_CONFIG'] },
      { cfgKey: 'EXPIRING_CERTS_DELETED_KEYS', lsKeys: ['EXPIRING_CERTS_DELETED_KEYS'] },
      { cfgKey: 'CREW_IMPORT_ORDER', lsKeys: ['CREW_IMPORT_ORDER'] },
      { cfgKey: 'CREW_IMPORT_LEAD_SELECTIONS', lsKeys: ['CREW_IMPORT_LEAD_SELECTIONS'] },
      { cfgKey: 'CREW_IMPORT_MISSING_ROSTER_ACTIONS', lsKeys: ['CREW_IMPORT_MISSING_ROSTER_ACTIONS'] },
      { cfgKey: 'CREW_IMPORT_PRIMARY_JOB_SELECTIONS', lsKeys: ['CREW_IMPORT_PRIMARY_JOB_SELECTIONS'] },
      { cfgKey: 'FY_TRANSITION_ALIAS_MAP', lsKeys: ['FY_TRANSITION_ALIAS_MAP'] },
      { cfgKey: 'floating_holiday_assignments', lsKeys: ['sa_floating_holiday_assignments', 'FLOATING_HOLIDAY_ASSIGNMENTS'] }
    ];

    configMappings.forEach(({ cfgKey, lsKeys }) => {
      for (const lsKey of lsKeys) {
        const val = readJsonKey(lsKey);
        if (val !== undefined) {
          snapshot.configs[cfgKey] = val;
          break;
        }
      }
    });

    try {
      const ws = localStorage.getItem('sa_work_schedule');
      if (ws) snapshot.configs.workSchedule = ws;
      const auditFormUrl = localStorage.getItem('sa_audit_form_base_url');
      if (auditFormUrl) snapshot.configs.audit_form_base_url = auditFormUrl;
      const webAppUrl = localStorage.getItem('sa_web_app_url');
      if (webAppUrl) snapshot.configs.web_app_url = webAppUrl;
    } catch { /* ignore */ }

    // Also pull live in-memory TripPlanner state if initialized
    if (typeof window !== 'undefined' && window.tripPlanner) {
      const tp = window.tripPlanner;
      if (tp.savedTrips && typeof tp.savedTrips === 'object') snapshot.configs.plannedTrips = tp.savedTrips;
      if (Array.isArray(tp.manualTasks)) snapshot.configs.manual_tasks = tp.manualTasks;
      if (tp.scheduledSwaps && typeof tp.scheduledSwaps === 'object') snapshot.configs.scheduled_swaps = tp.scheduledSwaps;
      if (tp.scheduledEquipmentNeeds && typeof tp.scheduledEquipmentNeeds === 'object') snapshot.configs.scheduled_equipment = tp.scheduledEquipmentNeeds;
      if (tp.scheduledTrainingNeeds && typeof tp.scheduledTrainingNeeds === 'object') snapshot.configs.scheduled_training = tp.scheduledTrainingNeeds;
      if (tp.swapOfficeTasks && typeof tp.swapOfficeTasks === 'object') snapshot.configs.swap_office_tasks = tp.swapOfficeTasks;
      if (tp.dismissedSwaps && typeof tp.dismissedSwaps === 'object') snapshot.configs.dismissed_swaps = tp.dismissedSwaps;
      if (tp.dismissedMonthlyTrainings && typeof tp.dismissedMonthlyTrainings === 'object') snapshot.configs.dismissed_trainings = tp.dismissedMonthlyTrainings;
      if (tp.dayOrderConfig && typeof tp.dayOrderConfig === 'object') snapshot.configs.day_order_config = tp.dayOrderConfig;
      if (Array.isArray(tp.holidays)) snapshot.configs.holidays = tp.holidays;
      if (tp.workSchedule) snapshot.configs.workSchedule = tp.workSchedule;
    }

    return snapshot;
  }

  /**
   * Unpacks `snapshot.configs` and `snapshot.manualPicks` into `localStorage` and
   * in-memory `LocalDatabase` fields so a downloaded snapshot hydrates 100% of local state.
   */
  unpackSnapshotToLocalState(snapshot) {
    if (!snapshot) return;

    if (snapshot.manualPicks && typeof snapshot.manualPicks === 'object') {
      try {
        localStorage.setItem('sa_manual_picks', JSON.stringify(snapshot.manualPicks));
      } catch { /* ignore */ }
    }

    if (!snapshot.configs) return;
    const cfg = snapshot.configs;

    const writeJsonKeys = (val, lsKeys) => {
      if (val === undefined) return;
      const serialized = JSON.stringify(val);
      lsKeys.forEach(k => {
        try { localStorage.setItem(k, serialized); } catch { /* ignore */ }
      });
    };

    writeJsonKeys(cfg.plannedTrips, ['sa_planned_trips']);
    writeJsonKeys(cfg.manual_tasks, ['sa_trip_manual_tasks']);
    writeJsonKeys(cfg.scheduled_swaps, ['sa_trip_scheduled_swaps', 'TRIP_PLANNER_SCHEDULED_SWAPS']);
    writeJsonKeys(cfg.scheduled_equipment, ['sa_trip_scheduled_equipment', 'TRIP_PLANNER_SCHEDULED_EQUIPMENT']);
    writeJsonKeys(cfg.scheduled_training, ['sa_trip_scheduled_training', 'TRIP_PLANNER_SCHEDULED_TRAINING']);
    writeJsonKeys(cfg.swap_office_tasks, ['TRIP_PLANNER_SWAP_OFFICE_TASKS']);
    writeJsonKeys(cfg.dismissed_swaps, ['TRIP_PLANNER_DISMISSED_SWAPS']);
    writeJsonKeys(cfg.dismissed_trainings, ['TRIP_PLANNER_DISMISSED_TRAININGS']);
    writeJsonKeys(cfg.day_order_config, ['TRIP_PLANNER_DAY_ORDER']);
    writeJsonKeys(cfg.holidays, ['sa_holidays']);
    writeJsonKeys(cfg.resolved_equip_needs, ['sa_resolved_equip_needs']);
    writeJsonKeys(cfg.dismissed_tasks, ['sa_dismissed_tasks']);
    writeJsonKeys(cfg.emp_preferred_classes, ['sa_emp_preferred_classes']);
    writeJsonKeys(cfg.ppe_excluded_employees, ['sa_ppe_excluded_employees']);
    writeJsonKeys(cfg.ppe_sleeve_approved_employees, ['sa_ppe_sleeve_approved_employees']);
    writeJsonKeys(cfg.aging_rules_config, ['sa_aging_rules_config']);
    writeJsonKeys(cfg.EXPIRING_CERTS_CONFIG, ['EXPIRING_CERTS_CONFIG']);
    writeJsonKeys(cfg.EXPIRING_CERTS_DELETED_KEYS, ['EXPIRING_CERTS_DELETED_KEYS']);
    writeJsonKeys(cfg.CREW_IMPORT_ORDER, ['CREW_IMPORT_ORDER']);
    writeJsonKeys(cfg.CREW_IMPORT_LEAD_SELECTIONS, ['CREW_IMPORT_LEAD_SELECTIONS']);
    writeJsonKeys(cfg.CREW_IMPORT_MISSING_ROSTER_ACTIONS, ['CREW_IMPORT_MISSING_ROSTER_ACTIONS']);
    writeJsonKeys(cfg.CREW_IMPORT_PRIMARY_JOB_SELECTIONS, ['CREW_IMPORT_PRIMARY_JOB_SELECTIONS']);
    writeJsonKeys(cfg.FY_TRANSITION_ALIAS_MAP, ['FY_TRANSITION_ALIAS_MAP']);
    writeJsonKeys(cfg.floating_holiday_assignments, ['sa_floating_holiday_assignments', 'FLOATING_HOLIDAY_ASSIGNMENTS']);

    if (cfg.workSchedule) {
      try {
        localStorage.setItem('sa_work_schedule', cfg.workSchedule);
      } catch { /* ignore */ }
    }
    if (cfg.audit_form_base_url) {
      try {
        localStorage.setItem('sa_audit_form_base_url', cfg.audit_form_base_url);
      } catch { /* ignore */ }
    }
    if (cfg.web_app_url) {
      try {
        localStorage.setItem('sa_web_app_url', cfg.web_app_url);
      } catch { /* ignore */ }
    }
    if (Array.isArray(cfg.CREW_IMPORT_ORDER)) {
      window._crewImportOrder = cfg.CREW_IMPORT_ORDER;
    }
    if (Array.isArray(cfg.dismissed_tasks)) {
      this.dismissedTaskIds = new Set(cfg.dismissed_tasks);
    }
  }

  async persistSnapshot(snapshot = this.snapshot) {
    if (!snapshot) return;
    if (snapshot === this.snapshot) {
      this.bundleLocalStateIntoSnapshot(snapshot);
    }
    if (this._persistTimer) {
      clearTimeout(this._persistTimer);
      this._persistTimer = null;
    }

    const syncLocalChangesIfNeeded = () => {
      if (snapshot !== this.snapshot || typeof window === 'undefined') return;
      const sbSync = window.supabaseSync;
      const isRemoteOrViewOnly = (sbSync && sbSync.isApplyingRemote) || window.currentRoleMode === 'view_only';
      const nextSig = this._computeSyncedStateSignature(snapshot);

      if (isRemoteOrViewOnly) {
        this._lastSyncedStateSignature = nextSig;
        this._dirtyTablesForSync.clear();
        return;
      }

      if (nextSig && nextSig !== this._lastSyncedStateSignature) {
        this._lastSyncedStateSignature = nextSig;
        this._dirtyTablesForSync.add('__configs__');
      }

      if (this._dirtyTablesForSync.size > 0 && sbSync && typeof sbSync.isActive === 'function' && sbSync.isActive()) {
        const keysToSync = Array.from(this._dirtyTablesForSync);
        this._dirtyTablesForSync.clear();
        if (typeof sbSync.scheduleDirectTablesSync === 'function') {
          sbSync.scheduleDirectTablesSync(keysToSync);
        }
      }
    };

    if (window.desktopAPI) {
      await window.desktopAPI.saveLocalSnapshot(snapshot);
      syncLocalChangesIfNeeded();
      return;
    }

    // Web & Tablet / Mobile: Save to IndexedDB (virtually unlimited quota)
    let savedToIdb = false;
    try {
      savedToIdb = await SnapshotStorage.set('sa_snapshot', snapshot);
      if (savedToIdb) {
        // Free up localStorage by removing the massive snapshot string
        try { localStorage.removeItem('sa_snapshot'); } catch { /* ignore */ }
      }
    } catch (idbErr) {
      console.warn('IndexedDB persist failed:', idbErr);
    }

    // Fallback to localStorage only if IndexedDB was unavailable
    if (!savedToIdb) {
      try {
        localStorage.setItem('sa_snapshot', JSON.stringify(snapshot));
      } catch (lsErr) {
        console.warn('localStorage persist failed (quota exceeded):', lsErr);
      }
    }

    syncLocalChangesIfNeeded();
  }

  schedulePersistSnapshot(snapshot = this.snapshot, delayMs = 600) {
    if (this._persistTimer) {
      clearTimeout(this._persistTimer);
    }
    return new Promise((resolve) => {
      this._persistTimer = setTimeout(async () => {
        this._persistTimer = null;
        await this.persistSnapshot(snapshot);
        resolve();
      }, delayMs);
    });
  }

  async flushPersist() {
    if (this._persistTimer) {
      clearTimeout(this._persistTimer);
      this._persistTimer = null;
      await this.persistSnapshot(this.snapshot);
    }
  }

  getPlannedTrips() {
    if (this.snapshot && this.snapshot.configs && this.snapshot.configs.plannedTrips && typeof this.snapshot.configs.plannedTrips === 'object') {
      return this.snapshot.configs.plannedTrips;
    }
    const stored = localStorage.getItem('sa_planned_trips');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      } catch { /* ignore */ }
    }
    return {};
  }

  async savePlannedTrips(trips) {
    const isViewOnly = (typeof window !== 'undefined' && window.currentRoleMode === 'view_only') ||
                       (typeof document !== 'undefined' && document.body && (document.body.classList.contains('view-only-mode') || document.body.classList.contains('inspector-mode')));
    if (isViewOnly) {
      console.warn('⚠️ Trip planning edit blocked: Safety Assistant is currently in View Only mode.');
      return;
    }

    if (!this.snapshot) this.snapshot = { configs: {}, tables: {} };
    if (!this.snapshot.configs) this.snapshot.configs = {};
    this.snapshot.configs.plannedTrips = trips;
    try {
      localStorage.setItem('sa_planned_trips', JSON.stringify(trips));
    } catch { /* ignore */ }
    await this.persistSnapshot(this.snapshot);
    await this.addMutation({
      action: 'SAVE_PLANNED_TRIPS',
      trips: trips
    });
    this.syncTripScheduleTable();
  }

  getManualTasks() {
    if (this.snapshot && this.snapshot.configs && Array.isArray(this.snapshot.configs.manual_tasks)) {
      return this.snapshot.configs.manual_tasks;
    }
    const stored = localStorage.getItem('sa_trip_manual_tasks');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) return parsed;
      } catch { /* ignore */ }
    }
    return [];
  }

  async saveManualTasks(tasks) {
    if (!this.snapshot) this.snapshot = { configs: {}, tables: {} };
    if (!this.snapshot.configs) this.snapshot.configs = {};
    this.snapshot.configs.manual_tasks = tasks;
    try {
      localStorage.setItem('sa_trip_manual_tasks', JSON.stringify(tasks));
    } catch { /* ignore */ }
    await this.persistSnapshot(this.snapshot);
    await this.addMutation({
      action: 'SAVE_MANUAL_TASKS',
      manual_tasks: tasks
    });
    this.syncTripScheduleTable();
  }

  getScheduledSwaps() {
    if (this.snapshot && this.snapshot.configs && this.snapshot.configs.scheduled_swaps && typeof this.snapshot.configs.scheduled_swaps === 'object') {
      return this.snapshot.configs.scheduled_swaps;
    }
    const stored = localStorage.getItem('sa_trip_scheduled_swaps') || localStorage.getItem('TRIP_PLANNER_SCHEDULED_SWAPS');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch { /* ignore */ }
    }
    return {};
  }

  async saveScheduledSwaps(swaps) {
    const isViewOnly = (typeof window !== 'undefined' && window.currentRoleMode === 'view_only') ||
                       (typeof document !== 'undefined' && document.body && (document.body.classList.contains('view-only-mode') || document.body.classList.contains('inspector-mode')));
    if (isViewOnly) {
      console.warn('⚠️ Scheduled swaps edit blocked: Safety Assistant is currently in View Only mode.');
      return;
    }

    if (!this.snapshot) this.snapshot = { configs: {}, tables: {} };
    if (!this.snapshot.configs) this.snapshot.configs = {};
    this.snapshot.configs.scheduled_swaps = swaps;
    try {
      localStorage.setItem('sa_trip_scheduled_swaps', JSON.stringify(swaps));
      localStorage.setItem('TRIP_PLANNER_SCHEDULED_SWAPS', JSON.stringify(swaps));
    } catch { /* ignore */ }
    await this.persistSnapshot(this.snapshot);
    await this.addMutation({
      action: 'SAVE_SCHEDULED_SWAPS',
      scheduled_swaps: swaps
    });
    this.syncTripScheduleTable();
  }

  /**
   * Helper to get a normalized key for an employee and certification type.
   */
  getCertPhotoKey(employeeName, certType) {
    const cleanEmp = String(employeeName || '').toLowerCase().trim().replace(/\s+/g, ' ');
    const cleanCert = String(certType || '').toLowerCase().trim().replace(/\s+/g, ' ');
    return `${cleanEmp}|${cleanCert}`;
  }

  /**
   * Returns the sub-photo slots for a given certification type.
   * e.g. DL -> [Front, Back], 1st Aid & CPR -> [1st Aid, CPR], others -> single slot.
   */
  getCertPhotoSlots(certType) {
    const norm = String(certType || '').toLowerCase().trim();
    if (norm === 'dl' || norm === "driver's license" || norm === 'drivers license' || norm.startsWith('dl ') || norm.includes('driver')) {
      return [
        { id: 'front', label: 'Front of License', icon: '🪪', certKey: 'DL (Front)', fallbackKeys: ['DL'] },
        { id: 'back', label: 'Back of License', icon: '🔄', certKey: 'DL (Back)', fallbackKeys: [] }
      ];
    }
    if (norm === '1st aid & cpr' || norm === 'first aid & cpr' || norm === '1st aid/cpr' || norm === '1st aid' || norm === 'cpr') {
      return [
        { id: '1st_aid', label: '1st Aid Cert', icon: '🩹', certKey: '1st Aid', fallbackKeys: ['1st Aid & CPR'] },
        { id: 'cpr', label: 'CPR Cert', icon: '❤️', certKey: 'CPR', fallbackKeys: ['1st Aid & CPR'] }
      ];
    }
    return [
      { id: 'card', label: certType || 'Cert Card', icon: '📄', certKey: certType, fallbackKeys: [] }
    ];
  }

  /**
   * Returns the photo records mapped to each slot for an employee and cert type.
   */
  getCertPhotoRecordsForSlots(employeeName, certType) {
    const slots = this.getCertPhotoSlots(certType);
    if (!this.snapshot || !this.snapshot.configs || !this.snapshot.configs.cert_photos) {
      return slots.map(s => ({ ...s, record: null }));
    }

    return slots.map(slot => {
      let record = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, slot.certKey)];
      if (!record && slot.fallbackKeys) {
        for (const fb of slot.fallbackKeys) {
          const fbRec = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, fb)];
          if (fbRec) {
            record = fbRec;
            break;
          }
        }
      }
      return {
        ...slot,
        record: record || null
      };
    });
  }

  /**
   * Returns a status summary for the cert photos of an employee (total slots, attached count, attached slots).
   */
  getCertPhotoStatusSummary(employeeName, certType) {
    const slots = this.getCertPhotoRecordsForSlots(employeeName, certType);
    const total = slots.length;
    const attachedSlots = slots.filter(s => s.record && s.record.fileName);
    const count = attachedSlots.length;
    return {
      total,
      count,
      hasAll: count === total && total > 0,
      hasAny: count > 0,
      isMultiSlot: total > 1,
      slots,
      attachedSlots,
      fileNames: attachedSlots.map(s => s.record.fileName)
    };
  }

  /**
   * Retrieves cert photo metadata for an employee and cert type.
   * Supports companion aliases (e.g. DL matches DL (Front) / DL (Back); 1st Aid & CPR matches 1st Aid / CPR).
   */
  getCertPhotoRecord(employeeName, certType) {
    if (!this.snapshot || !this.snapshot.configs || !this.snapshot.configs.cert_photos) {
      return null;
    }
    const key = this.getCertPhotoKey(employeeName, certType);
    if (this.snapshot.configs.cert_photos[key]) {
      return this.snapshot.configs.cert_photos[key];
    }

    const norm = String(certType || '').toLowerCase().trim();
    if (norm === 'dl' || norm === "driver's license" || norm === 'drivers license') {
      const front = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'DL (Front)')];
      if (front) return front;
      const back = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'DL (Back)')];
      if (back) return back;
    } else if (norm === 'dl (front)' || norm === 'dl (back)') {
      const dl = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'DL')];
      if (dl) return dl;
      if (norm === 'dl (front)') {
        const back = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'DL (Back)')];
        if (back) return back;
      } else {
        const front = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'DL (Front)')];
        if (front) return front;
      }
    } else if (norm === '1st aid & cpr' || norm === 'first aid & cpr' || norm === '1st aid/cpr') {
      const fa = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, '1st Aid')];
      if (fa) return fa;
      const cpr = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'CPR')];
      if (cpr) return cpr;
    } else if (norm === '1st aid' || norm === 'first aid') {
      const combo = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, '1st Aid & CPR')];
      if (combo) return combo;
    } else if (norm === 'cpr') {
      const combo = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, '1st Aid & CPR')];
      if (combo) return combo;
    } else if (norm === 'mec' || norm === 'mec expiration' || norm === 'medical card' || norm === 'med card') {
      const mecExp = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'MEC Expiration')];
      if (mecExp) return mecExp;
      const mec = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'MEC')];
      if (mec) return mec;
      const medCard = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'Medical Card')];
      if (medCard) return medCard;
    } else if (norm === 'crane cert' || norm === 'crane evaluation' || norm === 'crane') {
      const cc = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'Crane Cert')];
      if (cc) return cc;
      const ce = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'Crane Evaluation')];
      if (ce) return ce;
      const c = this.snapshot.configs.cert_photos[this.getCertPhotoKey(employeeName, 'Crane')];
      if (c) return c;
    }

    return null;
  }

  /**
   * Returns all cert photos stored for a specific employee.
   */
  getAllCertPhotoRecords(employeeName) {
    if (!this.snapshot || !this.snapshot.configs || !this.snapshot.configs.cert_photos) {
      return [];
    }
    const safeEmp = String(employeeName || '').toLowerCase().trim();
    const photos = [];
    Object.values(this.snapshot.configs.cert_photos).forEach(rec => {
      if (rec && String(rec.employeeName || '').toLowerCase().trim() === safeEmp) {
        photos.push(rec);
      }
    });
    return photos;
  }

  /**
   * Saves cert photo metadata for an employee and cert type.
   */
  async saveCertPhotoRecord(employeeName, certType, record) {
    if (!this.snapshot) this.snapshot = { configs: {}, tables: {} };
    if (!this.snapshot.configs) this.snapshot.configs = {};
    if (!this.snapshot.configs.cert_photos) this.snapshot.configs.cert_photos = {};

    const key = this.getCertPhotoKey(employeeName, certType);
    this.snapshot.configs.cert_photos[key] = {
      ...record,
      employeeName,
      certType,
      updatedAt: new Date().toISOString()
    };

    if (typeof this.saveLocalSnapshot === 'function') {
      await this.saveLocalSnapshot();
    } else if (window.desktopAPI && typeof window.desktopAPI.saveLocalSnapshot === 'function') {
      await window.desktopAPI.saveLocalSnapshot(this.snapshot);
    }

    if (typeof this.addMutation === 'function') {
      await this.addMutation({
        action: 'SAVE_CERT_PHOTOS',
        cert_photos: this.snapshot.configs.cert_photos
      });
    }

    return this.snapshot.configs.cert_photos[key];
  }

  /**
   * Deletes cert photo metadata for an employee and cert type.
   */
  async deleteCertPhotoRecord(employeeName, certType) {
    if (!this.snapshot || !this.snapshot.configs || !this.snapshot.configs.cert_photos) {
      return false;
    }
    const key = this.getCertPhotoKey(employeeName, certType);
    const existing = this.snapshot.configs.cert_photos[key];
    if (existing) {
      delete this.snapshot.configs.cert_photos[key];
      if (typeof this.saveLocalSnapshot === 'function') {
        await this.saveLocalSnapshot();
      } else if (window.desktopAPI && typeof window.desktopAPI.saveLocalSnapshot === 'function') {
        await window.desktopAPI.saveLocalSnapshot(this.snapshot);
      }
      if (typeof this.addMutation === 'function') {
        await this.addMutation({
          action: 'SAVE_CERT_PHOTOS',
          cert_photos: this.snapshot.configs.cert_photos
        });
      }
      return true;
    }
    return false;
  }

  /**
   * Synchronizes trip schedule and manual task calendar into the 'Trip Schedule' table.
   */
  syncTripScheduleTable() {
    if (!this.snapshot || !this.snapshot.tables) return;
    const trips = (this.snapshot.configs && this.snapshot.configs.plannedTrips) || {};
    const swaps = (this.snapshot.configs && this.snapshot.configs.scheduled_swaps) || {};
    const manualTasks = (this.snapshot.configs && this.snapshot.configs.manual_tasks) || [];

    const headers = ['Trip ID', 'Date', 'Week Monday', 'Destination', 'Job Number', 'Crew / Lead', 'Task Type', 'Swaps Count', 'Status', 'Completed Date', 'Notes'];
    const rows = [];

    const getMonday = (dateStr) => {
      const parts = String(dateStr).split('-');
      if (parts.length < 3) return dateStr;
      const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
      const day = d.getDay();
      const diff = (day === 0 ? -6 : 1) - day;
      d.setDate(d.getDate() + diff);
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${d.getFullYear()}-${mm}-${dd}`;
    };

    // 1. Process planned trips
    Object.keys(trips).forEach(dateKey => {
      const entries = Array.isArray(trips[dateKey]) ? trips[dateKey] : [trips[dateKey]];
      entries.forEach((t, idx) => {
        if (!t || !t.location) return;
        const tripId = `TRIP-${dateKey}-${idx + 1}`;
        const weekMon = getMonday(dateKey);

        let swapsCount = 0;
        Object.keys(swaps).forEach(sKey => {
          const s = swaps[sKey];
          if (s && (s.dateKey === dateKey || s.date === dateKey)) swapsCount++;
        });

        rows.push({
          'Trip ID': tripId,
          'Date': dateKey,
          'Week Monday': weekMon,
          'Destination': t.location || '',
          'Job Number': t.crew || '',
          'Crew / Lead': t.lead || t.foreman || '',
          'Task Type': 'Field Crew Visit',
          'Swaps Count': swapsCount,
          'Status': t.completed ? 'Completed' : 'Scheduled',
          'Completed Date': t.completedDate || '',
          'Notes': t.notes || ''
        });
      });
    });

    // 2. Process manual tasks
    manualTasks.forEach((m, idx) => {
      const dateKey = m.date || m.dateKey;
      if (!dateKey) return;
      rows.push({
        'Trip ID': m.id || `TASK-${dateKey}-${idx + 1}`,
        'Date': dateKey,
        'Week Monday': getMonday(dateKey),
        'Destination': m.location || 'Helena Base',
        'Job Number': m.crew || '',
        'Crew / Lead': m.lead || '',
        'Task Type': m.category || (m.certType ? 'Training Class' : 'Office Task'),
        'Swaps Count': 0,
        'Status': m.completed ? 'Completed' : 'Scheduled',
        'Completed Date': m.completedDate || '',
        'Notes': m.title || m.notes || ''
      });
    });

    this.snapshot.tables.trip_schedule = {
      name: 'Trip Schedule',
      headers: headers,
      rows: rows,
      rowCount: rows.length,
      maxRows: rows.length + 1,
      maxCols: headers.length
    };
  }

  /**
   * Retires an inventory item from an active category and archives it to 'Retired Equipment'.
   */
  async retireEquipmentItem(categoryKey, itemIdentifier, reason = 'Retired', details = {}) {
    if (!this.snapshot || !this.snapshot.tables) return false;
    const catTable = this.snapshot.tables[categoryKey];
    if (!catTable || !catTable.rows) return false;

    const idClean = String(itemIdentifier || '').trim().toLowerCase();
    const itemIndex = catTable.rows.findIndex(r => {
      const num = String(r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['MACK'] || r['Serial #'] || r['ESL ID'] || '').trim().toLowerCase();
      return num === idClean;
    });

    if (itemIndex === -1) {
      console.warn(`Item ${itemIdentifier} not found in ${categoryKey}`);
      return false;
    }

    const itemRow = catTable.rows[itemIndex];
    catTable.rows.splice(itemIndex, 1);
    catTable.rowCount = catTable.rows.length;

    if (!this.snapshot.tables.retired_equipment) {
      this.snapshot.tables.retired_equipment = {
        name: 'Retired Equipment',
        headers: ['Item #', 'ESL ID / Serial #', 'Category', 'Class / KV', 'Size / Length', 'Date Retired', 'Reason', 'Last Assigned To', 'Last Location', 'Lab Ticket #', 'Notes'],
        rows: []
      };
    }

    const retTable = this.snapshot.tables.retired_equipment;
    const retRow = {
      'Item #': itemRow['Item #'] || itemRow['Glove'] || itemRow['Sleeve'] || itemRow['Blanket'] || itemRow['MACK'] || itemRow['Serial #'] || itemIdentifier,
      'ESL ID / Serial #': itemRow['ESL ID'] || itemRow['Serial #'] || '',
      'Category': categoryKey.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
      'Class / KV': itemRow['Class'] || itemRow['KV'] || '',
      'Size / Length': itemRow['Size'] || itemRow['Length'] || '',
      'Date Retired': details.dateRetired || new Date().toLocaleDateString('en-US'),
      'Reason': reason || details.reason || 'Retired',
      'Last Assigned To': itemRow['Assigned To'] || details.lastAssignedTo || '',
      'Last Location': itemRow['Location'] || details.lastLocation || '',
      'Lab Ticket #': details.labTicket || '',
      'Notes': itemRow['Notes'] || details.notes || ''
    };
    retTable.rows.unshift(retRow);
    retTable.rowCount = retTable.rows.length;

    await this.persistSnapshot(this.snapshot);
    await this.addMutation({
      action: 'RETIRE_ITEM',
      sheetName: 'Retired Equipment',
      tableKey: 'retired_equipment',
      itemNum: itemIdentifier,
      eslId: retRow['ESL ID / Serial #'],
      category: categoryKey,
      reason: reason,
      sourceSheet: catTable.name,
      lastAssignedTo: retRow['Last Assigned To'],
      lastLocation: retRow['Last Location'],
      notes: retRow['Notes'],
      rowData: retRow
    });

    this.notify();
    return true;
  }

  /**
   * Scans active inventory tables for dead/lost items and archives them to 'Retired Equipment'.
   */
  async archiveLostAndFailedItemsLocal() {
    if (!this.snapshot || !this.snapshot.tables) return 0;
    const deadKeywords = ['lost', 'destroyed', 'failed rubber', 'scrapped', 'reclaimed', 'not repairable'];
    const invCategories = ['gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks'];

    if (!this.snapshot.tables.retired_equipment) {
      this.snapshot.tables.retired_equipment = {
        name: 'Retired Equipment',
        headers: ['Item #', 'ESL ID / Serial #', 'Category', 'Class / KV', 'Size / Length', 'Date Retired', 'Reason', 'Last Assigned To', 'Last Location', 'Lab Ticket #', 'Notes'],
        rows: []
      };
    }
    const retTable = this.snapshot.tables.retired_equipment;
    let archivedCount = 0;

    for (const catKey of invCategories) {
      const tbl = this.snapshot.tables[catKey];
      if (!tbl || !tbl.rows || tbl.rows.length === 0) continue;

      const remainingRows = [];
      for (const row of tbl.rows) {
        const loc = String(row['Location'] || '').trim().toLowerCase();
        const stat = String(row['Status'] || '').trim().toLowerCase();
        const asgn = String(row['Assigned To'] || '').trim().toLowerCase();

        const isDead = deadKeywords.includes(loc) || deadKeywords.includes(stat) || asgn === 'lost' || asgn === 'destroyed' || asgn === 'failed rubber';
        if (isDead) {
          const itemNum = row['Item #'] || row['Glove'] || row['Sleeve'] || row['Blanket'] || row['MACK'] || row['Serial #'] || '';
          const esl = row['ESL ID'] || row['Serial #'] || '';
          const sz = row['Size'] || row['Length'] || '';
          const cl = row['Class'] || row['KV'] || '';
          const reason = stat || loc || asgn || 'Retired';
          const lastAsgn = asgn !== 'lost' && asgn !== 'destroyed' ? row['Assigned To'] : '';
          const lastLoc = loc !== 'lost' && loc !== 'destroyed' ? row['Location'] : '';
          const notes = row['Notes'] || '';

          retTable.rows.unshift({
            'Item #': itemNum,
            'ESL ID / Serial #': esl,
            'Category': catKey.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
            'Class / KV': cl,
            'Size / Length': sz,
            'Date Retired': new Date().toLocaleDateString('en-US'),
            'Reason': reason,
            'Last Assigned To': lastAsgn,
            'Last Location': lastLoc,
            'Lab Ticket #': '',
            'Notes': notes
          });

          await this.addMutation({
            action: 'RETIRE_ITEM',
            sheetName: 'Retired Equipment',
            tableKey: 'retired_equipment',
            itemNum: itemNum,
            eslId: esl,
            category: catKey,
            reason: reason,
            sourceSheet: tbl.name || catKey,
            lastAssignedTo: lastAsgn,
            lastLocation: lastLoc,
            notes: notes
          });

          archivedCount++;
        } else {
          remainingRows.push(row);
        }
      }

      tbl.rows = remainingRows;
      tbl.rowCount = remainingRows.length;
    }

    if (archivedCount > 0) {
      retTable.rowCount = retTable.rows.length;
      await this.persistSnapshot(this.snapshot);
      this.notify();
    }

    return archivedCount;
  }

  /**
   * Appends a daily accomplishment summary into 'Daily Accomplishments'.
   */
  async saveDailyAccomplishment(record) {
    if (!this.snapshot) this.snapshot = { configs: {}, tables: {} };
    if (!this.snapshot.tables) this.snapshot.tables = {};

    if (!this.snapshot.tables.daily_accomplishments) {
      this.snapshot.tables.daily_accomplishments = {
        name: 'Daily Accomplishments',
        headers: ['Date', 'User / Coordinator', 'Crews Visited', 'Route / Cities', 'Drive Time', 'Swaps Completed', 'Trainings Conducted', 'Summary Text', 'Logged At'],
        rows: []
      };
    }

    const daTable = this.snapshot.tables.daily_accomplishments;
    const row = {
      'Date': record.date || new Date().toISOString().slice(0, 10),
      'User / Coordinator': record.user || 'Safety Coordinator',
      'Crews Visited': record.crews || '',
      'Route / Cities': record.route || '',
      'Drive Time': record.driveTime || '',
      'Swaps Completed': record.swapsCount !== undefined ? record.swapsCount : '',
      'Trainings Conducted': record.trainingsCount !== undefined ? record.trainingsCount : '',
      'Summary Text': record.summary || '',
      'Logged At': record.loggedAt || new Date().toLocaleString('en-US', { timeZone: 'America/Denver' })
    };

    daTable.rows.unshift(row);
    daTable.rowCount = daTable.rows.length;

    await this.persistSnapshot(this.snapshot);
    await this.addMutation({
      action: 'LOG_DAILY_ACCOMPLISHMENT',
      sheetName: 'Daily Accomplishments',
      tableKey: 'daily_accomplishments',
      data: row
    });

    this.notify();
    return true;
  }

  /**
   * Creates a new dielectric lab test batch in 'Testing Lab Batches'.
   */
  async createTestBatch(batchData) {
    if (!this.snapshot) this.snapshot = { configs: {}, tables: {} };
    if (!this.snapshot.tables) this.snapshot.tables = {};

    if (!this.snapshot.tables.test_batches) {
      this.snapshot.tables.test_batches = {
        name: 'Testing Lab Batches',
        headers: ['Batch ID', 'Testing Lab', 'Category', 'Date Shipped', 'Tracking Number', 'Expected Return Date', 'Date Received', 'Total Items Sent', 'Passed Count', 'Failed Count', 'Status', 'Cert Link / Notes'],
        rows: []
      };
    }

    const tbTable = this.snapshot.tables.test_batches;
    const row = {
      'Batch ID': batchData.batchId || ('LAB-' + new Date().toISOString().slice(0, 10) + '-' + Math.floor(100 + Math.random() * 900)),
      'Testing Lab': batchData.labVendor || 'JM Test Systems',
      'Category': batchData.category || 'Gloves',
      'Date Shipped': batchData.dateShipped || new Date().toLocaleDateString('en-US'),
      'Tracking Number': batchData.trackingNum || '',
      'Expected Return Date': batchData.expectedReturn || '',
      'Date Received': batchData.dateReceived || '',
      'Total Items Sent': batchData.totalSent || 0,
      'Passed Count': batchData.passedCount || 0,
      'Failed Count': batchData.failedCount || 0,
      'Status': batchData.status || 'Shipped',
      'Cert Link / Notes': batchData.notes || ''
    };

    tbTable.rows.unshift(row);
    tbTable.rowCount = tbTable.rows.length;

    await this.persistSnapshot(this.snapshot);
    await this.addMutation({
      action: 'CREATE_TEST_BATCH',
      sheetName: 'Testing Lab Batches',
      tableKey: 'test_batches',
      data: row
    });

    this.notify();
    return row;
  }

  /**
   * Appends an immutable GPS check-in entry to 'Field GPS Log'.
   */
  async logFieldCheckIn(checkInRecord) {
    if (!this.snapshot) this.snapshot = { configs: {}, tables: {} };
    if (!this.snapshot.tables) this.snapshot.tables = {};

    if (!this.snapshot.tables.field_gps_log) {
      this.snapshot.tables.field_gps_log = {
        name: 'Field GPS Log',
        headers: ['Check-In ID', 'Timestamp', 'Job Number', 'Job / Crew Name', 'Nearest Montana Base', 'Distance (mi)', 'GPS Coordinates', 'Accuracy (m)', 'User / Inspector', 'Activity', 'Notes'],
        rows: []
      };
    }

    const gpsTable = this.snapshot.tables.field_gps_log;
    const row = {
      'Check-In ID': checkInRecord.checkInId || ('GPS-' + new Date().toISOString().slice(0, 10) + '-' + Math.floor(1000 + Math.random() * 9000)),
      'Timestamp': checkInRecord.timestamp || new Date().toLocaleString('en-US', { timeZone: 'America/Denver' }),
      'Job Number': checkInRecord.jobId || checkInRecord.jobNumber || '',
      'Job / Crew Name': checkInRecord.jobName || '',
      'Nearest Montana Base': checkInRecord.locationLabel || checkInRecord.nearestBase || 'Helena Base',
      'Distance (mi)': checkInRecord.distanceMiles !== undefined ? checkInRecord.distanceMiles : '',
      'GPS Coordinates': checkInRecord.gpsCoordinates || '',
      'Accuracy (m)': checkInRecord.accuracyMeters !== undefined ? checkInRecord.accuracyMeters : '',
      'User / Inspector': checkInRecord.user || checkInRecord.inspector || 'Safety Coordinator',
      'Activity': checkInRecord.activity || 'Field Check-In',
      'Notes': checkInRecord.notes || ''
    };

    gpsTable.rows.unshift(row);
    gpsTable.rowCount = gpsTable.rows.length;

    await this.persistSnapshot(this.snapshot);
    await this.addMutation({
      action: 'FIELD_GPS_CHECK_IN',
      sheetName: 'Field GPS Log',
      tableKey: 'field_gps_log',
      data: row,
      rawRecord: checkInRecord
    });

    this.notify();
    return row;
  }

  getSystemConfig(key) {
    if (!this.snapshot || !this.snapshot.tables || !this.snapshot.tables.system_config) {
      return null;
    }
    const cfgTable = this.snapshot.tables.system_config;
    const keyTarget = String(key || '').trim().toUpperCase();
    const row = (cfgTable.rows || []).find(r => String(r['Config Key'] || '').trim().toUpperCase() === keyTarget);
    return row ? row['Config Value'] : null;
  }

  async setSystemConfig(key, value, description = '') {
    if (!this.snapshot) this.snapshot = { configs: {}, tables: {} };
    if (!this.snapshot.tables) this.snapshot.tables = {};

    if (!this.snapshot.tables.system_config) {
      this.snapshot.tables.system_config = {
        name: 'System Config',
        headers: ['Config Key', 'Config Value', 'Description', 'Last Updated'],
        rows: []
      };
    }

    const cfgTable = this.snapshot.tables.system_config;
    const keyTarget = String(key || '').trim().toUpperCase();
    const valStr = typeof value === 'string' ? value : JSON.stringify(value);
    const nowStr = new Date().toLocaleString('en-US', { timeZone: 'America/Denver' });

    let existing = (cfgTable.rows || []).find(r => String(r['Config Key'] || '').trim().toUpperCase() === keyTarget);
    if (existing) {
      existing['Config Value'] = valStr;
      if (description) existing['Description'] = description;
      existing['Last Updated'] = nowStr;
    } else {
      cfgTable.rows.push({
        'Config Key': keyTarget,
        'Config Value': valStr,
        'Description': description,
        'Last Updated': nowStr
      });
    }

    cfgTable.rowCount = cfgTable.rows.length;
    await this.persistSnapshot(this.snapshot);
    await this.addMutation({
      action: 'UPDATE_SYSTEM_CONFIG',
      sheetName: 'System Config',
      tableKey: 'system_config',
      key: keyTarget,
      value: valStr,
      description: description
    });

    this.notify();
    return true;
  }

  getTable(tableKey) {
    if (!this.snapshot || !this.snapshot.tables) return { headers: [], rows: [] };
    let table = this.snapshot.tables[tableKey];
    if (!table) {
      const mappedKey = this.getTableKeyForSheet ? this.getTableKeyForSheet(tableKey) : null;
      if (mappedKey && this.snapshot.tables[mappedKey]) {
        table = this.snapshot.tables[mappedKey];
      } else {
        const sheetName = this.getSheetNameForTableKey ? this.getSheetNameForTableKey(tableKey) : null;
        if (sheetName && this.snapshot.tables[sheetName]) {
          table = this.snapshot.tables[sheetName];
        } else {
          const clean = String(tableKey || '').toLowerCase().replace(/[\s_]+/g, '');
          for (const k of Object.keys(this.snapshot.tables)) {
            if (k.toLowerCase().replace(/[\s_]+/g, '') === clean) {
              table = this.snapshot.tables[k];
              break;
            }
          }
        }
      }
    }
    if (!table) {
      const defaultSchemas = {
        fire_extinguishers: {
          name: 'Fire Extinguishers',
          headers: ['Vehicle / Equipment #', 'Size', 'Test Date', 'Date Verified', 'Location', 'Status', 'Assigned To', 'Job #', 'Change Out Date', 'Notes']
        },
        fire_extinguisher_swaps: {
          name: 'Fire Extinguisher Swaps',
          headers: ['Crew Lead / Foreman', 'Vehicle / Equipment #', 'Size', 'Location', 'Test Date', 'Change Out Date', 'Days Left', 'Status', 'Notes']
        },
        first_aid_kits: {
          name: 'First Aid Kits',
          headers: ['Vehicle / Equipment #', 'Status', 'Date Verified', 'Location', 'Assigned To', 'Job #', 'Notes']
        }
      };
      if (defaultSchemas[tableKey]) {
        const def = defaultSchemas[tableKey];
        table = { name: def.name, headers: [...def.headers], rows: [], rawGrid: [[...def.headers]], rowCount: 0, _normalized: true };
        this.snapshot.tables[tableKey] = table;
      }
    }
    table = table || { headers: [], rows: [] };
    return this.normalizeTableData(table, tableKey);
  }

  /**
   * Invalidates cached in-memory indices for a specific table or across all tables.
   */
  _invalidateIndices(tableKey = null) {
    if (!tableKey) {
      this._rowIndices.clear();
      this._empAliasMap = null;
    } else {
      const cleanKey = String(tableKey).toLowerCase();
      for (const k of this._rowIndices.keys()) {
        if (k.startsWith(`${cleanKey}:`)) {
          this._rowIndices.delete(k);
        }
      }
      if (cleanKey === 'employees') {
        this._empAliasMap = null;
      }
    }
  }

  /**
   * Retrieves or builds an in-memory Map index for O(1) row lookups by a given field.
   * Key comparisons are case-insensitive and whitespace-trimmed.
   */
  getIndex(tableKey, keyField) {
    if (!tableKey || !keyField) return new Map();
    const cleanTable = String(tableKey).toLowerCase();
    const cleanField = String(keyField).trim().toLowerCase();
    const indexKey = `${cleanTable}:${cleanField}`;

    if (this._rowIndices.has(indexKey)) {
      return this._rowIndices.get(indexKey);
    }

    const table = this.getTable(cleanTable);
    const index = new Map();
    if (table && Array.isArray(table.rows)) {
      for (let i = 0; i < table.rows.length; i++) {
        const row = table.rows[i];
        if (!row) continue;
        let rawVal = row[keyField];
        if (rawVal === undefined || rawVal === null) {
          for (const k of Object.keys(row)) {
            if (k.trim().toLowerCase() === cleanField) {
              rawVal = row[k];
              break;
            }
          }
        }
        if (rawVal !== undefined && rawVal !== null) {
          const normVal = String(rawVal).trim().toLowerCase();
          if (normVal && !index.has(normVal)) {
            index.set(normVal, row);
          }
        }
      }
    }

    this._rowIndices.set(indexKey, index);
    return index;
  }

  /**
   * Performs an O(1) in-memory indexed lookup for a single row in a table.
   */
  findRow(tableKey, keyField, value) {
    if (value === undefined || value === null) return null;
    const normVal = String(value).trim().toLowerCase();
    if (!normVal) return null;
    const index = this.getIndex(tableKey, keyField);
    return index.get(normVal) || null;
  }

  /**
   * Retrieves all rows matching a specific field value using an in-memory multi-index.
   */
  findRows(tableKey, keyField, value) {
    if (value === undefined || value === null) return [];
    const normVal = String(value).trim().toLowerCase();
    if (!normVal) return [];

    const cleanTable = String(tableKey).toLowerCase();
    const cleanField = String(keyField).trim().toLowerCase();
    const multiIndexKey = `${cleanTable}:${cleanField}:multi`;

    let multiIndex = this._rowIndices.get(multiIndexKey);
    if (!multiIndex) {
      multiIndex = new Map();
      const table = this.getTable(cleanTable);
      if (table && Array.isArray(table.rows)) {
        for (let i = 0; i < table.rows.length; i++) {
          const row = table.rows[i];
          if (!row) continue;
          let rawVal = row[keyField];
          if (rawVal === undefined || rawVal === null) {
            for (const k of Object.keys(row)) {
              if (k.trim().toLowerCase() === cleanField) {
                rawVal = row[k];
                break;
              }
            }
          }
          if (rawVal !== undefined && rawVal !== null) {
            const v = String(rawVal).trim().toLowerCase();
            if (v) {
              let list = multiIndex.get(v);
              if (!list) {
                list = [];
                multiIndex.set(v, list);
              }
              list.push(row);
            }
          }
        }
      }
      this._rowIndices.set(multiIndexKey, multiIndex);
    }

    return multiIndex.get(normVal) || [];
  }

  /**
   * O(1) indexed lookup for an employee by canonical name or alias.
   */
  getEmployee(name) {
    if (!name) return null;
    const canonical = this.getCanonicalEmployeeName(name);
    const table = this.getTable('employees');
    if (!table || !Array.isArray(table.rows)) return null;

    const nameKey = (table.headers || []).find(h => /^(employee\s*name|name)$/i.test(h.trim())) || 'Name';
    let emp = this.findRow('employees', nameKey, canonical);
    if (!emp && canonical !== name) {
      emp = this.findRow('employees', nameKey, name);
    }
    return emp;
  }

  /**
   * O(1) indexed lookup for an inventory item by item number, serial number, or ESL ID.
   */
  getInventoryItem(categoryKey, itemIdentifier) {
    if (!categoryKey || !itemIdentifier) return null;
    const table = this.getTable(categoryKey);
    if (!table || !Array.isArray(table.rows)) return null;

    const cleanId = String(itemIdentifier).trim().toLowerCase();
    const candidateFields = ['Item #', 'Serial #', 'ESL ID', 'Glove', 'Sleeve', 'Blanket', 'MACK'];
    for (const field of candidateFields) {
      if ((table.headers || []).includes(field)) {
        const item = this.findRow(categoryKey, field, cleanId);
        if (item) return item;
      }
    }
    return null;
  }

  /**
   * O(1) indexed lookup for a job by job number.
   */
  getJob(jobNumber) {
    if (!jobNumber) return null;
    const cleanJob = String(jobNumber).trim().toLowerCase();
    return this.findRow('job_tracking', 'Job Number', cleanJob) ||
           this.findRow('job_tracking', 'Job #', cleanJob);
  }

  normalizeSnapshot(snapshot) {
    if (!snapshot || !snapshot.tables) return snapshot;
    this.snapshot = snapshot;
    this._invalidateIndices();
    // Normalize employees and job_tracking first so swap/inventory healing has clean references
    if (snapshot.tables.employees) this.normalizeTableData(snapshot.tables.employees, 'employees');
    if (snapshot.tables.job_tracking) this.normalizeTableData(snapshot.tables.job_tracking, 'job_tracking');
    Object.keys(snapshot.tables).forEach(key => {
      if (key !== 'employees' && key !== 'job_tracking') {
        this.normalizeTableData(snapshot.tables[key], key);
      }
    });
    this.healCrossClassSwaps(snapshot);
    this.healStaleSwapStates(snapshot);
    return snapshot;
  }

  healCrossClassSwaps(snapshot) {
    if (!snapshot || !snapshot.tables) return;

    const parseClass = (c) => {
      if (c === undefined || c === null) return 0;
      const m = String(c).match(/\d+/);
      return m ? parseInt(m[0], 10) : 0;
    };

    const targetPairs = [
      { swapKey: 'glove_swaps', invKey: 'gloves', label: 'Glove' },
      { swapKey: 'sleeve_swaps', invKey: 'sleeves', label: 'Sleeve' }
    ];

    targetPairs.forEach(({ swapKey, invKey }) => {
      const invTable = snapshot.tables[invKey];
      const swapTable = snapshot.tables[swapKey];
      if (!invTable || !invTable.rows) return;

      // Index inventory by item number
      const invMap = {};
      invTable.rows.forEach(it => {
        const num = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim().toLowerCase();
        if (num) invMap[num] = it;
      });

      // 1. Clean manualPicks in snapshot & local storage
      let localRegistry = {};
      try {
        const stored = localStorage.getItem('sa_manual_picks');
        if (stored) localRegistry = JSON.parse(stored);
      } catch { /* ignore */ }

      if (snapshot.manualPicks && snapshot.manualPicks[swapKey]) {
        for (const [k, v] of Object.entries(snapshot.manualPicks[swapKey])) {
          if (!v || !v.pickListNum || v.pickListNum === '—' || v.pickListNum === '-') continue;
          const curItem = invMap[String(v.currentItemNum || '').trim().toLowerCase()];
          const pickItem = invMap[String(v.pickListNum || '').trim().toLowerCase()];
          if (curItem && pickItem) {
            const curClass = parseClass(curItem['Class']);
            const pickClass = parseClass(pickItem['Class']);
            if (curClass !== pickClass) {
              console.warn(`[healCrossClassSwaps] Purging cross-class manual pick in ${swapKey}: ${k} (Current Class ${curClass} vs Picked Class ${pickClass})`);
              delete snapshot.manualPicks[swapKey][k];
              if (localRegistry[swapKey]) delete localRegistry[swapKey][k];
            }
          }
        }
      }
      try {
        localStorage.setItem('sa_manual_picks', JSON.stringify(localRegistry));
      } catch { /* ignore */ }

      // 2. Clean swapTable rawGrid
      if (swapTable && swapTable.rawGrid && Array.isArray(swapTable.rawGrid)) {
        let headers = swapTable.headers || [];
        if ((!headers || headers.length === 0) && Array.isArray(swapTable.rawGrid[1])) {
          headers = swapTable.rawGrid[1];
        }
        let curCol = headers.findIndex(h => /current|^serial\s*#/i.test(h));
        let pickCol = headers.findIndex(h => /pick\s*list/i.test(h));
        let statCol = headers.findIndex(h => /^status$/i.test(h));
        let pickedCol = headers.findIndex(h => /^picked$/i.test(h));

        if (curCol === -1) curCol = 1;
        if (pickCol === -1) pickCol = 6;
        if (statCol === -1) statCol = 7;
        if (pickedCol === -1) pickedCol = 8;

        swapTable.rawGrid.forEach((row, idx) => {
          if (idx === 0 || !Array.isArray(row)) return;
          const curNum = String(row[curCol] || '').trim().toLowerCase();
          const pickNum = String(row[pickCol] || '').trim().toLowerCase();
          if (!curNum || !pickNum || pickNum === '—' || pickNum === '-') return;

          const curItem = invMap[curNum];
          const pickItem = invMap[pickNum];
          if (curItem && pickItem) {
            const curClass = parseClass(curItem['Class']);
            const pickClass = parseClass(pickItem['Class']);
            if (curClass !== pickClass) {
              console.warn(`[healCrossClassSwaps] Purging cross-class rawGrid assignment in ${swapKey} row ${idx}: ${row[0]} Current ${row[curCol]} (Class ${curClass}) vs Pick ${row[pickCol]} (Class ${pickClass})`);
              row[pickCol] = '—';
              row[statCol] = 'Need to Purchase ❌';
              row[pickedCol] = false;
            }
          }
        });
      }

      // 3. Clean swapTable rows
      if (swapTable && swapTable.rows && Array.isArray(swapTable.rows)) {
        swapTable.rows.forEach(r => {
          const curNum = String(r['Current Glove #'] || r['Current Sleeve #'] || r['Current Item #'] || '').trim().toLowerCase();
          const pickNum = String(r['Pick List Item #'] || '').trim().toLowerCase();
          if (!curNum || !pickNum || pickNum === '—' || pickNum === '-') return;

          const curItem = invMap[curNum];
          const pickItem = invMap[pickNum];
          if (curItem && pickItem) {
            const curClass = parseClass(curItem['Class']);
            const pickClass = parseClass(pickItem['Class']);
            if (curClass !== pickClass) {
              console.warn(`[healCrossClassSwaps] Purging cross-class row assignment in ${swapKey}: ${r['Employee']} Current ${curNum} (Class ${curClass}) vs Pick ${pickNum} (Class ${pickClass})`);
              r['Pick List Item #'] = '—';
              if ('Pick List Glove #' in r) r['Pick List Glove #'] = '—';
              if ('Pick List Sleeve #' in r) r['Pick List Sleeve #'] = '—';
              r['Status'] = 'Need to Purchase ❌';
              r['Picked'] = false;
              r._manualPick = false;
              r.isManualPick = false;
            }
          }
        });
      }
    });
  }

  /**
   * Self-heals swap tables, manualPicks, scheduled_swaps, and dismissed_swaps on snapshot load:
   * 1. Syncs drifted Pick List column aliases (e.g., Pick List Sleeve # vs Pick List Item #).
   * 2. Purges phantom New Assignment rows/manualPicks claiming Ready For Delivery while the item is unstaged On Shelf.
   * 3. Synchronizes cached Trip Planner scheduled_swaps with live swap rows and prunes unstaged ghost cards.
   * 4. Clears stale dismissed_swaps flags on active, uncompleted scheduled swaps.
   */
  healStaleSwapStates(snapshot) {
    if (!snapshot || !snapshot.tables) return;

    const dirtyTables = new Set();
    const parseClass = (c) => {
      if (c === undefined || c === null || c === '') return null;
      const m = String(c).match(/\d+/);
      return m ? parseInt(m[0], 10) : null;
    };
    const normalizeEmp = (name) => String(name || '')
      .replace(/\s*\((?:prev\s*emp|previous\s*employee|former\s*worker|former\s*employee|vacation|light\s*duty|leave|medical|worker'?s\s*comp)\)/gi, '')
      .trim()
      .toLowerCase();
    const isUnstagedOnShelf = (invItem) => {
      if (!invItem) return false;
      const st = String(invItem['Status'] || '').trim().toLowerCase();
      const asg = String(invItem['Assigned To'] || '').trim().toLowerCase();
      const pf = String(invItem['Picked For'] || '').trim();
      return ['on shelf', 'in stock', 'available'].includes(st) && !pf && !asg.includes('packed for delivery');
    };
    const pickAliasKeys = [
      'Pick List Glove #', 'Pick List Sleeve #', 'Pick List Blanket #',
      'Pick List MACK #', 'Pick List HV Tester #', 'Pick List Phasing Set #',
      'Pick List AED #', 'Pick List Serial #'
    ];

    // 1. Sync drifted Pick List aliases across all swap tables (only when an alias diverges from Pick List Item #)
    Object.keys(snapshot.tables).forEach(tKey => {
      if (!tKey.endsWith('_swaps')) return;
      const tbl = snapshot.tables[tKey];
      if (!tbl || !Array.isArray(tbl.rows)) return;
      const isStandardGrid = tKey === 'glove_swaps' || tKey === 'sleeve_swaps' || tKey === 'blanket_swaps' || tKey === 'mack_swaps';
      const pickCol = tKey.includes('mack') ? 8 : 6;
      tbl.rows.forEach(r => {
        if (!r) return;
        const gRow = (isStandardGrid && r._rowIdx && Array.isArray(tbl.rawGrid) && tbl.rawGrid[r._rowIdx - 1]) ? tbl.rawGrid[r._rowIdx - 1] : null;
        const gridPick = (gRow && gRow.length > pickCol) ? String(gRow[pickCol] || '').trim() : '';
        const authPick = String(r['Pick List Item #'] || gridPick || '').trim();
        if (!authPick) return;
        if (String(r['Pick List Item #'] || '').trim() !== authPick) {
          r['Pick List Item #'] = authPick;
          dirtyTables.add(tKey);
        }
        pickAliasKeys.forEach(ak => {
          if (ak in r && String(r[ak] || '').trim() !== authPick) {
            r[ak] = authPick;
            dirtyTables.add(tKey);
          }
        });
      });
    });

    // 2. Build inventory indices & active (employee, class) sets for Gloves & Sleeves
    const rubberPairs = [
      { swapKey: 'glove_swaps', invKey: 'gloves' },
      { swapKey: 'sleeve_swaps', invKey: 'sleeves' }
    ];
    const invMaps = {};
    const activeEmpClassesBySwap = {};

    let localManualPicks = null;
    if (typeof localStorage !== 'undefined') {
      try {
        const stored = localStorage.getItem('sa_manual_picks');
        if (stored) localManualPicks = JSON.parse(stored);
      } catch { /* ignore */ }
    }
    let manualPicksChanged = false;

    rubberPairs.forEach(({ swapKey, invKey }) => {
      const invTable = snapshot.tables[invKey];
      const swapTable = snapshot.tables[swapKey];
      const invMap = {};
      const activeEmpClasses = new Set();

      if (invTable && Array.isArray(invTable.rows)) {
        invTable.rows.forEach(it => {
          const num = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['ESL ID'] || '').trim().toLowerCase();
          if (num) invMap[num] = it;

          const stL = String(it['Status'] || '').trim().toLowerCase();
          if (['on shelf', 'available', 'in stock', 'in testing', 'packed for testing', 'ready for test', 'packed for delivery', 'ready for delivery', 'lost', 'destroyed', 'failed rubber', 'not repairable', 'retired', 'out of service'].includes(stL)) {
            return;
          }
          const asgL = normalizeEmp(it['Assigned To']);
          const cls = parseClass(it['Class'] ?? it['Rubber Class']);
          if (asgL && cls !== null) {
            activeEmpClasses.add(`${asgL}|${cls}`);
          }
        });
      }
      invMaps[swapKey] = invMap;
      activeEmpClassesBySwap[swapKey] = activeEmpClasses;

      // 2a. Clean phantom staged New Assignment entries in manualPicks (snapshot + localStorage)
      const purgePhantomManualPicks = (mpObj) => {
        if (!mpObj || typeof mpObj !== 'object') return false;
        let changed = false;
        for (const [k, v] of Object.entries(mpObj)) {
          if (!v || !v.pickListNum || v.pickListNum === '—' || v.pickListNum === '-') continue;
          const stL = String(v.status || '').toLowerCase();
          if (stL.includes('delivered')) continue;
          const curClean = String(v.currentItemNum || '').trim();
          if (curClean) continue;
          const invItem = invMap[String(v.pickListNum).trim().toLowerCase()];
          if (!invItem || !isUnstagedOnShelf(invItem)) continue;

          const claimsStaged = Boolean(v.isPicked || stL.includes('ready for delivery'));
          if (claimsStaged) {
            console.warn(`[healStaleSwapStates] Purging phantom unstaged New Assignment manualPick in ${swapKey}: ${k} (#${v.pickListNum} is On Shelf)`);
            delete mpObj[k];
            changed = true;
          }
        }
        return changed;
      };

      if (snapshot.manualPicks && snapshot.manualPicks[swapKey]) {
        if (purgePhantomManualPicks(snapshot.manualPicks[swapKey])) {
          manualPicksChanged = true;
        }
      }
      if (localManualPicks && localManualPicks[swapKey]) {
        if (purgePhantomManualPicks(localManualPicks[swapKey])) {
          manualPicksChanged = true;
        }
      }

      // 2b. Clean phantom staged New Assignment rows in swapTable (rows + rawGrid)
      if (swapTable && Array.isArray(swapTable.rows)) {
        const gridIndicesToRemove = [];
        let modifiedTableInPlace = false;

        swapTable.rows.forEach(r => {
          if (!r) return;
          const dateChanged = String(r['Date Changed'] || r['Delivered Date'] || '').trim();
          const stL = String(r['Status'] || '').toLowerCase();
          const dlU = String(r['Days Left'] || '').toUpperCase();
          if (dateChanged || stL.includes('delivered') || stL.includes('return to shelf') || dlU.includes('PREV')) return;

          const curClean = String(r['Current Glove #'] || r['Current Sleeve #'] || r['Current Item #'] || '').trim();
          if (curClean && curClean !== '—' && curClean !== '-') return;

          const pickClean = String(r['Pick List Item #'] || '').trim();
          const claimsStaged = Boolean(r['Picked'] === true || String(r['Picked'] || '').trim().toUpperCase() === 'TRUE' || stL.includes('ready for delivery'));
          if (!claimsStaged || !pickClean || pickClean === '—' || pickClean === '-') return;

          const invItem = invMap[pickClean.toLowerCase()];
          if (!invItem || !isUnstagedOnShelf(invItem)) return;

          const empL = normalizeEmp(r['Employee']);
          const cls = parseClass(invItem['Class'] ?? invItem['Rubber Class']);

          if (empL && cls !== null && activeEmpClasses.has(`${empL}|${cls}`)) {
            // Employee already has an active item in this class AND this pick item is unstaged On Shelf -> ghost row
            const gIdx = (typeof r._rowIdx === 'number') ? (r._rowIdx - 1) : -1;
            if (gIdx > 0 && Array.isArray(swapTable.rawGrid) && swapTable.rawGrid[gIdx]) {
              const gEmp = normalizeEmp(swapTable.rawGrid[gIdx][0]);
              const gPick = String(swapTable.rawGrid[gIdx][6] || '').trim();
              if (gEmp === empL && gPick === pickClean) {
                console.warn(`[healStaleSwapStates] Removing phantom New Assignment row from ${swapKey}: ${r['Employee']} Class ${cls} #${pickClean} (On Shelf)`);
                gridIndicesToRemove.push(gIdx);
              }
            }
          } else {
            // Employee genuinely has no item in this class; simply un-stage the false Ready For Delivery flag
            r['Picked'] = false;
            r['Status'] = 'Needs Equipment';
            const gIdx = (typeof r._rowIdx === 'number') ? (r._rowIdx - 1) : -1;
            if (gIdx > 0 && Array.isArray(swapTable.rawGrid) && swapTable.rawGrid[gIdx]) {
              swapTable.rawGrid[gIdx][7] = 'Needs Equipment';
              swapTable.rawGrid[gIdx][8] = false;
            }
            modifiedTableInPlace = true;
          }
        });

        if (gridIndicesToRemove.length > 0) {
          const uniqueSortedDesc = [...new Set(gridIndicesToRemove)].sort((a, b) => b - a);
          uniqueSortedDesc.forEach(idx => swapTable.rawGrid.splice(idx, 1));
          this.reconstructSwapRowsFromRawGrid(swapTable, swapKey);
          dirtyTables.add(swapKey);
        } else if (modifiedTableInPlace) {
          dirtyTables.add(swapKey);
        }
      }
    });

    if (manualPicksChanged) {
      dirtyTables.add('__configs__');
      if (typeof localStorage !== 'undefined') {
        try {
          const merged = Object.assign({}, localManualPicks || {}, snapshot.manualPicks || {});
          localStorage.setItem('sa_manual_picks', JSON.stringify(merged));
        } catch { /* ignore */ }
      }
    }

    // 3. Heal configs.scheduled_swaps & configs.dismissed_swaps
    if (snapshot.configs && typeof snapshot.configs === 'object') {
      const sched = snapshot.configs.scheduled_swaps;
      const dismissed = snapshot.configs.dismissed_swaps;
      let schedChanged = false;
      let dismissedChanged = false;

      if (sched && typeof sched === 'object') {
        for (const sKey of Object.keys(sched)) {
          const entry = sched[sKey];
          if (!entry || typeof entry !== 'object' || entry.completed) continue;
          const sw = entry.swap;
          if (!sw || sw.isReclaim) continue;

          const tKey = String(sw.tableKey || sKey.split('|')[0] || '').trim().toLowerCase();
          if (tKey !== 'glove_swaps' && tKey !== 'sleeve_swaps') continue;

          const swapTable = snapshot.tables[tKey];
          const invMap = invMaps[tKey] || {};
          const empL = normalizeEmp(entry.employeeName || sw.employeeName);
          const curClean = String(sw.currentItem || '').trim().toLowerCase();
          const pickClean = String(sw.pickItem || '').trim().toLowerCase();

          let matchedLivePickedRow = null;
          if (swapTable && Array.isArray(swapTable.rows)) {
            matchedLivePickedRow = swapTable.rows.find(r => {
              if (!r) return false;
              const dc = String(r['Date Changed'] || r['Delivered Date'] || '').trim();
              const stL = String(r['Status'] || '').toLowerCase();
              if (dc || stL.includes('delivered')) return false;
              const isPicked = Boolean(r['Picked'] === true || String(r['Picked'] || '').trim().toUpperCase() === 'TRUE' || stL.includes('ready for delivery'));
              if (!isPicked) return false;

              if (normalizeEmp(r['Employee']) !== empL) return false;
              const rCur = String(r['Current Glove #'] || r['Current Sleeve #'] || r['Current Item #'] || '').trim().toLowerCase();
              const rPick = String(r['Pick List Item #'] || '').trim().toLowerCase();
              if (curClean) return rCur === curClean;
              return (!rCur || rCur === '—' || rCur === '-') && (!pickClean || rPick === pickClean);
            }) || null;
          }

          if (matchedLivePickedRow) {
            const livePick = String(matchedLivePickedRow['Pick List Item #'] || '').trim();
            if (livePick && livePick !== '—' && livePick !== '-' && livePick !== String(sw.pickItem || '').trim()) {
              console.warn(`[healStaleSwapStates] Updating stale scheduled_swaps pickItem for ${sKey}: ${sw.pickItem} -> ${livePick}`);
              sw.pickItem = livePick;
              schedChanged = true;
            }
          } else if (pickClean && pickClean !== '—' && pickClean !== '-') {
            const invItem = invMap[pickClean];
            const isAssignedToEmp = invItem &&
              String(invItem['Status'] || '').toLowerCase().includes('assigned') &&
              normalizeEmp(invItem['Assigned To']) === empL;
            if (invItem && !isAssignedToEmp && isUnstagedOnShelf(invItem)) {
              console.warn(`[healStaleSwapStates] Removing phantom unstaged scheduled_swap ${sKey} (#${sw.pickItem} is On Shelf)`);
              delete sched[sKey];
              schedChanged = true;
            }
          }
        }
      }

      if (dismissed && typeof dismissed === 'object' && sched && typeof sched === 'object') {
        for (const sKey of Object.keys(dismissed)) {
          if (!dismissed[sKey]) continue;
          const entry = sched[sKey];
          if (!entry || typeof entry !== 'object' || entry.completed) continue;
          const sw = entry.swap || {};
          const tKey = String(sw.tableKey || sKey.split('|')[0] || '').trim().toLowerCase();
          const invMap = invMaps[tKey] || {};
          const empL = normalizeEmp(entry.employeeName || sw.employeeName);
          const curClean = String(sw.currentItem || '').trim().toLowerCase();
          const pickClean = String(sw.pickItem || '').trim().toLowerCase();

          // Check whether this scheduled swap is actually completed in inventory
          let isCompletedInInv = false;
          if (curClean && invMap[curClean]) {
            const oldInv = invMap[curClean];
            const oLoc = String(oldInv['Location'] || '').toLowerCase();
            const oSt = String(oldInv['Status'] || '').toLowerCase();
            const oAsg = String(oldInv['Assigned To'] || '').toLowerCase();
            if (oLoc.includes('truck') && (oSt.includes('ready for test') || oAsg.includes('packed for test') || oSt.includes('in testing'))) {
              isCompletedInInv = true;
            }
          }
          if (!isCompletedInInv && pickClean && invMap[pickClean]) {
            const newInv = invMap[pickClean];
            if (String(newInv['Status'] || '').toLowerCase().includes('assigned') && normalizeEmp(newInv['Assigned To']) === empL) {
              isCompletedInInv = true;
            }
          }
          if (!isCompletedInInv) {
            console.warn(`[healStaleSwapStates] Clearing stale dismissed_swaps flag for active uncompleted scheduled swap: ${sKey}`);
            delete dismissed[sKey];
            dismissedChanged = true;
          }
        }
      }

      if (schedChanged) {
        dirtyTables.add('__configs__');
        if (typeof localStorage !== 'undefined') {
          try {
            const serialized = JSON.stringify(sched);
            localStorage.setItem('sa_trip_scheduled_swaps', serialized);
            localStorage.setItem('TRIP_PLANNER_SCHEDULED_SWAPS', serialized);
          } catch { /* ignore */ }
        }
        if (typeof window !== 'undefined' && window.tripPlanner) {
          window.tripPlanner.scheduledSwaps = sched;
        }
      }
      if (dismissedChanged) {
        dirtyTables.add('__configs__');
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem('TRIP_PLANNER_DISMISSED_SWAPS', JSON.stringify(dismissed));
          } catch { /* ignore */ }
        }
        if (typeof window !== 'undefined' && window.tripPlanner) {
          window.tripPlanner.dismissedSwaps = dismissed;
        }
      }
    }

    // 4. Heal job-number Foreman headers (e.g. "👷 021-27" -> "👷 JT Kale") across all swap tables
    const extractBaseCrew = (val) => {
      const s = String(val || '').trim();
      const dot = s.lastIndexOf('.');
      return dot !== -1 ? s.substring(0, dot) : s;
    };
    const invalidLeadVals = new Set(['', 'yes', 'no', 'true', 'false', 'tbd', 'unassigned', 'none', 'unknown', 'n/a', '—', '-']);
    const crewForemanMap = {};
    const crewForemanActive = {};
    const jtTable = snapshot.tables.job_tracking || snapshot.tables['Job Tracking'];
    if (jtTable && Array.isArray(jtTable.rows)) {
      jtTable.rows.forEach(j => {
        const rawJob = String(j['Job Number'] || j['Job #'] || j['Crew'] || '').trim();
        if (!rawJob) return;
        const crew = extractBaseCrew(rawJob);
        const fm = String(j['Foreman'] || j['Crew Lead'] || j['Lead'] || '').trim();
        if (!fm || invalidLeadVals.has(fm.toLowerCase())) return;
        const isActive = String(j['Status'] || j['Job Status'] || '').trim().toLowerCase() === 'active';
        [crew.toLowerCase(), rawJob.toLowerCase()].forEach(k => {
          if (k && (!crewForemanMap[k] || (isActive && !crewForemanActive[k]))) {
            crewForemanMap[k] = fm;
            crewForemanActive[k] = isActive;
          }
        });
      });
      const aliasMap = (snapshot.configs && snapshot.configs['FY_TRANSITION_ALIAS_MAP']) || {};
      Object.entries(aliasMap).forEach(([oldJ, newJ]) => {
        const target = crewForemanMap[extractBaseCrew(newJ).toLowerCase()] || crewForemanMap[String(newJ || '').trim().toLowerCase()];
        if (target) {
          const oldC = extractBaseCrew(oldJ).toLowerCase();
          const oldR = String(oldJ || '').trim().toLowerCase();
          if (oldC && !crewForemanMap[oldC]) crewForemanMap[oldC] = target;
          if (oldR && !crewForemanMap[oldR]) crewForemanMap[oldR] = target;
        }
      });
    }

    // Supplement crewForemanMap from Employees (Crew Lead = Yes, then Classification Hierarchy) for any crew missing in Job Tracking
    const empTableForFm = snapshot.tables.employees || snapshot.tables['Employees'];
    if (empTableForFm && Array.isArray(empTableForFm.rows)) {
      const getClsRank = (clsRaw) => {
        const c = String(clsRaw || '').trim().toUpperCase();
        const exact = { SUP: 1, GF: 2, F: 3, 'GTO F': 4, JRY: 5, 'JRY OP': 6, WT: 7, GTO: 8, 'EO 1': 9, 'EO 2': 10 };
        if (exact[c] !== undefined) return exact[c];
        const m = c.match(/^AP\s*(\d+)$/);
        if (m) return 18 - Math.min(7, Math.max(1, parseInt(m[1], 10)));
        return 99;
      };
      const empLeadByCrew = {};
      const empRankByCrew = {};
      empTableForFm.rows.forEach(r => {
        const name = String(r['Employee Name'] || r['Name'] || Object.values(r)[0] || '').trim();
        if (!name) return;
        const locL = String(r['Location'] || '').trim().toLowerCase();
        const stL = String(r['Status'] || '').trim().toLowerCase();
        if (locL.includes('previous') || stL.includes('previous') || stL.includes('terminated') || stL.includes('inactive')) return;
        const crews = [
          extractBaseCrew(r['Job Number'] || r['Job #'] || '').toLowerCase(),
          extractBaseCrew(r['Secondary Job Number'] || r['Secondary Job #'] || '').toLowerCase()
        ].filter(Boolean);
        const isExplicitLead = ['yes', 'true', 'x', '1'].includes(String(r['Crew Lead'] || '').trim().toLowerCase());
        const rank = getClsRank(r['Job Classification'] || r['Classification'] || '');
        crews.forEach(cKey => {
          if (crewForemanMap[cKey]) return;
          if (isExplicitLead && !empLeadByCrew[cKey]) {
            empLeadByCrew[cKey] = name;
          }
          if (!empRankByCrew[cKey] || rank < empRankByCrew[cKey].rank) {
            empRankByCrew[cKey] = { name, rank };
          }
        });
      });
      Object.keys(empRankByCrew).forEach(cKey => {
        if (!crewForemanMap[cKey]) {
          crewForemanMap[cKey] = empLeadByCrew[cKey] || empRankByCrew[cKey].name;
        }
      });
    }

    const resolveJobNumLabel = (val) => {
      const clean = String(val || '').trim();
      if (!clean || !/^\d{2,4}[-.\s]/.test(clean)) return null;
      const base = extractBaseCrew(clean).toLowerCase();
      return crewForemanMap[base] || crewForemanMap[clean.toLowerCase()] || null;
    };

    Object.keys(snapshot.tables).forEach(tKey => {
      if (!tKey.endsWith('_swaps')) return;
      const tbl = snapshot.tables[tKey];
      if (!tbl) return;
      let tableFmHealed = false;

      if (Array.isArray(tbl.rawGrid)) {
        tbl.rawGrid.forEach(gr => {
          if (!Array.isArray(gr) || gr.length === 0) return;
          const rawCell = String(gr[0] || '');
          const trimmed = rawCell.trim();
          if (!trimmed) return;
          if (trimmed.includes('👷') || trimmed.includes('👤') || trimmed.toLowerCase().startsWith('foreman:')) {
            const label = trimmed.replace(/^[👷👤\s]+/u, '').replace(/^foreman:\s*/i, '').trim();
            const resolvedFm = resolveJobNumLabel(label);
            if (resolvedFm && resolvedFm !== label) {
              const icon = trimmed.includes('👤') ? '👤' : '👷';
              const indent = rawCell.match(/^(\s*)/)?.[1] || '';
              gr[0] = `${indent}${icon} ${resolvedFm}`;
              tableFmHealed = true;
            }
          }
        });
      }

      if (Array.isArray(tbl.rows)) {
        tbl.rows.forEach(r => {
          if (!r) return;
          const curFm = String(r._foreman || r['Foreman'] || '').trim();
          const resolvedFm = resolveJobNumLabel(curFm);
          if (resolvedFm && resolvedFm !== curFm) {
            r._foreman = resolvedFm;
            if ('Foreman' in r) r['Foreman'] = resolvedFm;
            tableFmHealed = true;
          }
        });
      }

      if (tableFmHealed) {
        dirtyTables.add(tKey);
      }
    });

    if (dirtyTables.size > 0) {
      if (!Array.isArray(this._lastHealDirtyTables)) this._lastHealDirtyTables = [];
      dirtyTables.forEach(t => {
        if (!this._lastHealDirtyTables.includes(t)) this._lastHealDirtyTables.push(t);
      });
    }
  }

  normalizeTableData(table, tableKey) {
    if (!table) return { headers: [], rows: [] };

    if (!table.name && tableKey) {
      table.name = this.getSheetNameForTableKey(tableKey) || tableKey;
    }

    // 1. Employee healing & cleaning (ALWAYS RUNS on every call)
    if (table.rows && tableKey === 'employees') {
      const nameKey = (table.headers || []).find(h => /^(employee\s*name|name)$/i.test(h.trim())) || (table.headers ? table.headers[0] : null);
      if (nameKey) {
        // Remove ghost duplicate 'Active' rows created by prior bug runs
        table.rows = table.rows.filter(r => {
          const name = String(r[nameKey] || '').trim();
          if (name.toLowerCase() === 'active' && !r['Phone Number'] && !r['Email Address'] && !r['MP Email']) {
            return false;
          }
          return true;
        });
        table.rowCount = table.rows.length;

        // Heal and restore real employee names
        table.rows.forEach(r => {
          let val = String(r[nameKey] || '').trim();
          if (val && (/^active\s*\|\s*/i.test(val) || /\blast\s*day\b/i.test(val) || /\bquitting\b/i.test(val))) {
            let cleaned = val.replace(/^active\s*\|\s*/i, '').trim();
            const nameMatch = cleaned.match(/^([A-Za-z]+(?:\s+[A-Za-z]+)+?)(?:\s+(?:JL|JRY|F|SUP|GF|AP|\d+\s*ap|EO|WT|GTO|Last\s*day|Quit|off\b))/i);
            if (nameMatch && nameMatch[1]) {
              val = nameMatch[1].trim();
            }
          }
          if (!val || val.toLowerCase() === 'active') {
            const jNum = String(r['Job Number'] || '').trim();
            const loc = String(r['Location'] || '').trim().toLowerCase();
            if (jNum === '029-26.04' || (loc === 'belgrade' && (jNum === '029-26.4' || jNum === '029-26.04'))) {
              val = 'Owen Hunter';
            } else if (jNum === '049-26.04' || (loc === 'butte' && (jNum === '049-26.4' || jNum === '049-26.04'))) {
              val = 'Lucas Kovalsky';
            } else if (jNum === '052-26.03' || (loc === 'melville' && (jNum === '052-26.3' || jNum === '052-26.03'))) {
              val = 'Caleb Cook';
            } else if (table.rawGrid && r._rowIdx && table.rawGrid[r._rowIdx - 1]) {
              const rawVal = String(table.rawGrid[r._rowIdx - 1][0] || '').trim();
              if (rawVal && rawVal.toLowerCase() !== 'active') {
                val = rawVal;
              }
            }
          }
          if (val) {
            r[nameKey] = val;
            if (val === 'Owen Hunter' && r['Hire Date'] === '08/22/2026') {
              r['Hire Date'] = '08/24/2026';
            }
            if (table.rawGrid && r._rowIdx && table.rawGrid[r._rowIdx - 1]) {
              table.rawGrid[r._rowIdx - 1][0] = val;
              if (val === 'Owen Hunter' && r['Hire Date'] === '08/24/2026') {
                const hireIdx = (table.headers || []).findIndex(h => /hire\s*date/i.test(h));
                if (hireIdx !== -1) {
                  table.rawGrid[r._rowIdx - 1][hireIdx] = '08/24/2026';
                }
              }
            }
          }
        });

        // Deduplicate employee rows (e.g. If an employee was added multiple times during test runs)
        const seenEmployees = new Map();
        const rowsToRemove = new Set();
        table.rows.forEach(r => {
          const empName = String(r[nameKey] || '').trim();
          if (empName && empName.toLowerCase() !== 'active') {
            const key = empName.toLowerCase();
            if (seenEmployees.has(key)) {
              const existing = seenEmployees.get(key);
              // If current row has hire date 08/24/2026 and existing has 08/22/2026, keep current and remove existing
              if (r['Hire Date'] === '08/24/2026' && existing['Hire Date'] !== '08/24/2026') {
                rowsToRemove.add(existing);
                seenEmployees.set(key, r);
              } else {
                rowsToRemove.add(r);
              }
            } else {
              seenEmployees.set(key, r);
            }
          }
        });

        if (rowsToRemove.size > 0) {
          table.rows = table.rows.filter(r => !rowsToRemove.has(r));
          table.rowCount = table.rows.length;
          if (table.rawGrid) {
            const rowIndicesToRemove = new Set([...rowsToRemove].map(r => r._rowIdx).filter(Boolean));
            table.rawGrid = table.rawGrid.filter((gridRow, idx) => !rowIndicesToRemove.has(idx + 1));
          }
        }

        // Sanitize Last Day Reason to match Google Sheets dropdown validation (Quit, Fired, Layoff, Resigned)
        const now = new Date();
        const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
        const statusIdx = (table.headers || []).findIndex(h => /^status$/i.test(String(h || '').trim()));
        table.rows.forEach(r => {
          const ldr = String(r['Last Day Reason'] || '').trim().toLowerCase();
          if (ldr) {
            if (ldr.includes('quit')) r['Last Day Reason'] = 'Quit';
            else if (ldr.includes('fire')) r['Last Day Reason'] = 'Fired';
            else if (ldr.includes('layoff') || ldr.includes('laid')) r['Last Day Reason'] = 'Layoff';
            else if (ldr.includes('resign')) r['Last Day Reason'] = 'Resigned';
            else r['Last Day Reason'] = 'Quit';
          }

          // Auto-graduate Pending new hires once their Hire Date has arrived or passed
          const statStr = String(r['Status'] || '').trim().toLowerCase();
          const hdStr = String(r['Hire Date'] || r['HireDate'] || '').trim();
          if (statStr === 'pending' && hdStr) {
            const parts = hdStr.split(/[-/]/);
            if (parts.length === 3) {
              const y = parts[0].length === 4 ? parseInt(parts[0], 10) : parseInt(parts[2], 10);
              const m = parts[0].length === 4 ? parseInt(parts[1], 10) - 1 : parseInt(parts[0], 10) - 1;
              const d = parts[0].length === 4 ? parseInt(parts[2], 10) : parseInt(parts[1], 10);
              const hDate = new Date(y, m, d, 12, 0, 0);
              if (!isNaN(hDate.getTime()) && hDate <= todayEnd) {
                r['Status'] = 'Active';
                if (table.rawGrid && r._rowIdx && table.rawGrid[r._rowIdx - 1] && statusIdx !== -1) {
                  table.rawGrid[r._rowIdx - 1][statusIdx] = 'Active';
                }
                if (typeof this.schedulePersistSnapshot === 'function' && this.snapshot) {
                  this.schedulePersistSnapshot(this.snapshot, 800);
                }
              }
            }
          }
        });
      }
    }

    // 1b. Employee History healing & cleaning: remove ghost 'Active' rows and non-employee artifacts
    if (table.rows && tableKey === 'employee_history') {
      const nameKey = (table.headers || []).find(h => /^(employee\s*name|name)$/i.test(h.trim())) || (table.headers ? table.headers[1] : 'Employee Name');
      const badStatusNames = ['active', 'packed for delivery', 'packed for testing'];
      table.rows = table.rows.filter(r => {
        const name = String(r[nameKey] || '').trim().toLowerCase();
        if (badStatusNames.includes(name) || name.startsWith('active |')) {
          return false;
        }
        return true;
      });
      table.rowCount = table.rows.length;
    }

    // 2. Normalize equipment status, location, notes, and auto-heal missing fields
    if (table.rows) {
      const locKey = (table.headers || []).find(h => /^location$/i.test(String(h || '').trim())) || 'Location';
      const locIdx = (table.headers || []).findIndex(h => /^location$/i.test(String(h || '').trim()));
      const isInv = ['gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks'].includes(tableKey);
      const empTable = (isInv && this.snapshot && this.snapshot.tables) ? this.snapshot.tables['employees'] : null;

      // Pre-index history table for O(1) item lookups instead of scanning thousands of rows per item
      let histByItem = null;
      if (isInv && this.snapshot && this.snapshot.tables) {
        const histKey = tableKey + '_history';
        const histTable = this.snapshot.tables[histKey];
        if (histTable && histTable.rows && histTable.rows.length > 0) {
          histByItem = new Map();
          for (let i = 0; i < histTable.rows.length; i++) {
            const hr = histTable.rows[i];
            const hn = String(hr['Item #'] || hr['HVT #'] || hr['Phasing Set'] || hr['PS #'] || hr['Glove'] || hr['Sleeve'] || hr['Blanket'] || hr['MACK'] || (tableKey === 'grounds' ? hr['Serial #'] : '') || Object.values(hr)[1] || Object.values(hr)[0] || '').trim().toLowerCase();
            if (!hn) continue;
            let list = histByItem.get(hn);
            if (!list) {
              list = [];
              histByItem.set(hn, list);
            }
            list.push(hr);
          }
        }
      }

      // Pre-index employees by lowercase name for O(1) location auto-healing
      let empByName = null;
      if (empTable && empTable.rows && empTable.rows.length > 0) {
        empByName = new Map();
        for (let i = 0; i < empTable.rows.length; i++) {
          const er = empTable.rows[i];
          const en = String(er['Name'] || er['Employee'] || er['Employee Name'] || Object.values(er)[0] || '').trim().toLowerCase();
          if (en && !empByName.has(en)) empByName.set(en, er);
        }
      }

      table.rows.forEach(r => {
        if (isInv) {
          if (r['Status'] === 'In Stock') {
            r['Status'] = 'On Shelf';
          }
          // Clean 'Not New' or 'New Purchase' if written directly to active notes column
          if (r['Notes'] === 'Not New' || r['Notes'] === 'New Purchase') {
            r['Notes'] = '';
          }

          // Annual rollover & active 'New' note preservation for inventory items:
          // 1. Items purchased in the current year must display 'New' in their active Notes column.
          // 2. Once the purchase year has completed (itemYear < currentYear), 'New' falls off so each year starts fresh.
          const currentYear = new Date().getFullYear();
          let itemYear = null;
          let isNewPurchaseThisYear = false;
          const itemNum = String((tableKey === 'grounds' ? r['Serial #'] : '') || r['HVT #'] || r['HV Tester'] || r['Phasing Set'] || r['PS #'] || r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['MACK'] || r['AED #'] || r['Hot Stick'] || Object.values(r)[0] || '').trim();

          const hRows = (histByItem && itemNum) ? (histByItem.get(itemNum.toLowerCase()) || []) : [];
          if (hRows.length > 0) {
            let earliestTime = Infinity;
            for (let i = 0; i < hRows.length; i++) {
              const hr = hRows[i];
              const dStr = String(hr['Date Assigned'] || hr['Date'] || Object.values(hr)[0] || '').trim();
              const pd = new Date(dStr);
              const assignedLower = String(hr['Assigned To'] || '').trim().toLowerCase();
              const notesLower = String(hr['Notes'] || '').trim().toLowerCase();
              const isPurchaseEntry = assignedLower === 'on shelf (new purchase)' ||
                                      assignedLower === 'new' ||
                                      assignedLower === 'new purchase' ||
                                      assignedLower === 'brand new' ||
                                      notesLower === 'new' ||
                                      notesLower.startsWith('new,') ||
                                      notesLower.startsWith('new -') ||
                                      notesLower.includes('new purchase') ||
                                      notesLower.includes('initial purchase');

              if (!isNaN(pd.getTime())) {
                if (pd.getTime() < earliestTime) {
                  earliestTime = pd.getTime();
                  itemYear = pd.getFullYear();
                }
                if (isPurchaseEntry && pd.getFullYear() === currentYear) {
                  isNewPurchaseThisYear = true;
                }
              }
            }
          }

          if (!itemYear) {
            const dateStr = String(r['Date Assigned'] || r['Test Date'] || r['Calibration Date'] || '').trim();
            const pd = new Date(dateStr);
            if (!isNaN(pd.getTime())) itemYear = pd.getFullYear();
          }

          if (isNewPurchaseThisYear) {
            const curNotes = String(r['Notes'] || '').trim();
            if (!curNotes) {
              r['Notes'] = 'New';
              this.syncRowToRawGrid(table, r);
            } else if (!/\bnew\b/i.test(curNotes)) {
              r['Notes'] = `New, ${curNotes}`;
              this.syncRowToRawGrid(table, r);
            }
          } else if (itemYear && itemYear < currentYear && r['Notes'] && /\bnew\b/i.test(r['Notes'])) {
            r['Notes'] = LocalDatabase.stripNewNote(r['Notes']);
            this.syncRowToRawGrid(table, r);
          }

          // Specific healing for OH-105
          if (itemNum === 'OH-105') {
            if (!r['Location'] || r['Location'] === 'Helena') r['Location'] = 'Hamilton';
            if (!r['Status'] || r['Status'] === 'On Shelf') r['Status'] = 'Assigned';
            if (r['Notes'] === 'Not New') r['Notes'] = '';
          }

          // Auto-heal missing Location/Status for assigned employees
          const assignedTo = String(r['Assigned To'] || '').trim();
          const isSpecial = ['on shelf', 'in stock', 'in testing', 'packed for delivery', 'ready for delivery', ''].includes(assignedTo.toLowerCase());
          if (assignedTo && !isSpecial) {
            if (!r['Status'] || r['Status'] === 'On Shelf') {
              r['Status'] = 'Assigned';
            }
            if (!r['Location'] || r['Location'] === 'Helena') {
              if (empByName) {
                const match = empByName.get(assignedTo.toLowerCase());
                if (match) {
                  const rawLoc = String(match['Location'] || '').trim();
                  const cleanLoc = rawLoc.replace(/\s*\([^)]*\)/g, '').trim();
                  if (cleanLoc) {
                    r['Location'] = cleanLoc;
                    if (r[locKey] !== undefined) r[locKey] = cleanLoc;
                  }
                }
              }
            }
          }
        }

        const locVal = String(r[locKey] || r['Location'] || '').trim();
        if (/^bozeman/i.test(locVal)) {
          const newLoc = locVal.replace(/^bozeman/i, 'Belgrade');
          if (r[locKey] !== undefined) r[locKey] = newLoc;
          r['Location'] = newLoc;
          if (table.rawGrid && r._rowIdx && table.rawGrid[r._rowIdx - 1] && locIdx !== -1) {
            table.rawGrid[r._rowIdx - 1][locIdx] = newLoc;
          }
        }
      });

      // Deduplicate equipment inventory items (strictly enforce unique item numbers)
      if (isInv && table.rows.length > 0) {
        const seenItems = new Map();
        const dupRowsToRemove = new Set();
        table.rows.forEach(r => {
          const itemNum = String(r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['MACK'] || r['HVT #'] || r['Phasing Set #'] || r['AED #'] || r['Ground #'] || r['Hot Stick #'] || r['Serial #'] || (table.headers && r[table.headers[0]]) || Object.values(r)[0] || '').trim();
          if (itemNum) {
            const key = itemNum.toLowerCase();
            if (seenItems.has(key)) {
              console.warn(`[normalizeTableData] Deduplicating inventory row for ${tableKey}: Item #${itemNum}`);
              dupRowsToRemove.add(r);
            } else {
              seenItems.set(key, r);
            }
          }
        });

        if (dupRowsToRemove.size > 0) {
          table.rows = table.rows.filter(r => !dupRowsToRemove.has(r));
          table.rowCount = table.rows.length;
          table.rows.forEach((r, idx) => {
            r._rowIdx = idx + 2;
          });
          if (table.rawGrid && table.rawGrid.length > 1) {
            const seenGridItems = new Set();
            const newRawGrid = [table.rawGrid[0]];
            for (let i = 1; i < table.rawGrid.length; i++) {
              const gridRow = table.rawGrid[i];
              if (!Array.isArray(gridRow)) continue;
              const gItem = String(gridRow[0] || '').trim().toLowerCase();
              if (gItem && seenGridItems.has(gItem)) {
                continue; // Skip duplicate item row from rawGrid
              }
              if (gItem) seenGridItems.add(gItem);
              newRawGrid.push(gridRow);
            }
            table.rawGrid = newRawGrid;
            table.maxRows = table.rawGrid.length;
          }
        }
      }

      // Deduplicate Job Tracking rows (strictly enforce unique base job numbers)
      const isJobTracking = tableKey === 'job_tracking' || (table.name && table.name.toLowerCase() === 'job tracking');
      if (isJobTracking && table.rows && table.rows.length > 0) {
        const seenJobs = new Map();
        const dupJtRowsToRemove = new Set();
        table.rows.forEach(r => {
          const rawJob = String(r['Job Number'] || r['Job #'] || '').trim();
          if (!rawJob || rawJob.toLowerCase() === 'unassigned') return;
          const baseKey = rawJob.replace(/\.\d+.*$/, '').toLowerCase();
          if (seenJobs.has(baseKey)) {
            const master = seenJobs.get(baseKey);
            // Merge fields: prefer non-dock descriptive job name, later start date, or non-empty fields
            const masterName = String(master['Job Name'] || '').trim();
            const curName = String(r['Job Name'] || '').trim();
            const masterIsDock = masterName.toLowerCase().includes('dock');
            const curIsDock = curName.toLowerCase().includes('dock');
            if (curName && (!masterName || (masterIsDock && !curIsDock))) {
              master['Job Name'] = curName;
            }
            if (!master['Start Date'] && r['Start Date']) master['Start Date'] = r['Start Date'];
            if (!master['Foreman'] && r['Foreman']) master['Foreman'] = r['Foreman'];
            if ((!master['Crew Type'] || master['Crew Type'] === 'Electric') && r['Crew Type']) master['Crew Type'] = r['Crew Type'];
            if (r['Crew Size'] && (!master['Crew Size'] || Number(r['Crew Size']) > Number(master['Crew Size']))) {
              master['Crew Size'] = r['Crew Size'];
            }
            console.warn(`[normalizeTableData] Deduplicating Job Tracking row for ${baseKey}: merged into row ${master._rowIdx}`);
            dupJtRowsToRemove.add(r);
          } else {
            seenJobs.set(baseKey, r);
          }
        });

        if (dupJtRowsToRemove.size > 0) {
          table.rows = table.rows.filter(r => !dupJtRowsToRemove.has(r));
          table.rowCount = table.rows.length;
          table.rows.forEach((r, idx) => {
            r._rowIdx = idx + 2;
          });
          if (table.rawGrid && table.rawGrid.length > 1) {
            const seenGridJobs = new Set();
            const newRawGrid = [table.rawGrid[0]];
            for (let i = 1; i < table.rawGrid.length; i++) {
              const gridRow = table.rawGrid[i];
              if (!Array.isArray(gridRow)) continue;
              const gJob = String(gridRow[0] || '').trim().replace(/\.\d+.*$/, '').toLowerCase();
              if (gJob && seenGridJobs.has(gJob)) continue;
              if (gJob) seenGridJobs.add(gJob);
              newRawGrid.push(gridRow);
            }
            table.rawGrid = newRawGrid;
            table.maxRows = table.rawGrid.length;
          }
        }
      }
    }

    // 3. Header finding logic & Swap Table Row Reconstruction
    const isSwapTable = tableKey && (tableKey.endsWith('_swaps') || tableKey.includes('swap'));
    if (isSwapTable) {
      const needsSwapReconstruct = !table.rows || table.rows.length === 0 || table.rows.some(r => r && r._location === undefined);
      if (needsSwapReconstruct && table.rawGrid && table.rawGrid.length > 1) {
        this.reconstructSwapRowsFromRawGrid(table, tableKey);
      }
      if (table.rows && table.rows.length > 0) {
        const empRows = (this.snapshot && this.snapshot.tables && this.snapshot.tables['employees'] && this.snapshot.tables['employees'].rows) || [];
        const jtRows = (this.snapshot && this.snapshot.tables && this.snapshot.tables['job_tracking'] && this.snapshot.tables['job_tracking'].rows) || [];
        table.rows.forEach(r => {
          const dl = String(r['Days Left'] || '').toUpperCase();
          const st = String(r['Status'] || '').toLowerCase();
          if (dl.includes('PREV') || st.includes('return to shelf')) {
            const empName = String(r['Employee'] || '').trim().toLowerCase();
            const empMatch = empName ? empRows.find(er => String(er['Name'] || er['Employee Name'] || er['Employee'] || Object.values(er)[0] || '').trim().toLowerCase() === empName) : null;
            const jobNum = empMatch ? String(empMatch['Job Number'] || empMatch['Job #'] || '').trim() : '';
            const baseJob = jobNum ? jobNum.replace(/\.\d+.*$/, '').trim() : '';
            const jtMatch = baseJob ? jtRows.find(jr => String(jr['Job Number'] || jr['Job #'] || '').replace(/\.\d+.*$/, '').trim() === baseJob) : null;
            const resolvedLoc = (jtMatch && String(jtMatch['Location'] || '').trim()) || 'Previous Employee';
            const resolvedForeman = (jtMatch && String(jtMatch['Foreman'] || '').trim()) || '';
            r._location = resolvedLoc;
            r['Location'] = resolvedLoc;
            r._foreman = resolvedForeman;
            r['Foreman'] = resolvedForeman;
          }
        });
      }
      table._headersNormalized = true;
    }
    if (!table._headersNormalized && !isSwapTable) {
      const validHeaders = (table.headers || []).filter(h => String(h || '').trim() !== '');
      const isTraining = tableKey === 'training_tracking';

      if ((validHeaders.length <= 2 || isTraining) && table.rawGrid && table.rawGrid.length > 1) {
        let headerIdx = -1;

        // Check for known header keywords
        for (let i = 0; i < Math.min(table.rawGrid.length, 10); i++) {
          const row = table.rawGrid[i];
          let matches = 0;
          for (let c = 0; c < row.length; c++) {
            const val = String(row[c] || '').toLowerCase().trim();
            if ([
              'month', 'scheduled month',
              'crew #', 'crew', 'job number', 'job #', 'crew number',
              'training topic', 'topic', 'training',
              'lead', 'crew lead', 'foreman',
              'status', 'training status',
              'attendees', 'crew members',
              'completion date', 'date completed', 'hours'
            ].includes(val)) {
              matches++;
            }
          }
          if (matches >= 2) {
            headerIdx = i;
            break;
          }
        }

        // If not found by keyword, look for row with highest non-empty cells
        if (headerIdx === -1 && validHeaders.length <= 1) {
          let maxCount = 0;
          let bestIdx = -1;
          for (let i = 0; i < Math.min(table.rawGrid.length, 6); i++) {
            const count = table.rawGrid[i].filter(v => String(v || '').trim() !== '').length;
            if (count > maxCount && count >= 3) {
              maxCount = count;
              bestIdx = i;
            }
          }
          if (bestIdx !== -1 && bestIdx !== 0) {
            headerIdx = bestIdx;
          }
        }

        if (headerIdx !== -1 && headerIdx !== 0) {
          const rawHeaderRow = table.rawGrid[headerIdx];
          let lastHeaderCol = rawHeaderRow.length - 1;
          while (lastHeaderCol >= 0 && String(rawHeaderRow[lastHeaderCol] || '').trim() === '') {
            lastHeaderCol--;
          }

          const newHeaders = [];
          for (let c = 0; c <= lastHeaderCol; c++) {
            const hName = String(rawHeaderRow[c] || '').trim();
            newHeaders.push(hName || `Column ${c + 1}`);
          }

          const newRows = [];
          for (let r = headerIdx + 1; r < table.rawGrid.length; r++) {
            const gridRow = table.rawGrid[r];
            if (!gridRow || !gridRow.some(v => String(v || '').trim() !== '')) continue;

            const rowObj = { _rowIdx: r + 1 };
            for (let c = 0; c < newHeaders.length; c++) {
              const h = newHeaders[c];
              if (h) {
                rowObj[h] = gridRow[c] !== undefined ? gridRow[c] : '';
              }
            }
            newRows.push(rowObj);
          }

          table.headers = newHeaders;
          table.rows = newRows;
          table.rowCount = newRows.length;
        }
      }
      table._headersNormalized = true;
    }

    if (table.rows && table.headers) {
      table.rows.forEach((r, i) => {
        if (!r._rowIdx) r._rowIdx = i + 2;
      });

      // Self-heal: ensure equipment items have table.headers[0] populated from aliases or specific item mapping
      const isEquipmentTable = ['gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks'].includes(tableKey) ||
                                (table.name && ['Gloves', 'Sleeves', 'Blankets', 'MACKs', 'HV Testers', 'Phasing Sets', 'AED', 'Grounds', 'Hot Sticks'].includes(table.name));
      if (isEquipmentTable && table.headers.length > 0) {
        const firstH = table.headers[0];
        let repaired = false;
        table.rows.forEach(r => {
          const curVal = r[firstH];
          if (curVal === undefined || curVal === null || String(curVal).trim() === '') {
            let aliasVal = r['Item #'] || r['HV Tester'] || r['HVT #'] || r['HVT'] || r['Phasing Set'] || r['PS #'] || r['AED'] || r['AED #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['MACK'] || (tableKey === 'grounds' ? r['Serial #'] : '') || '';
            // Specifically restore 2038-D&T for the user's High Voltage tester (Serial # C403-1140)
            if ((!aliasVal || aliasVal === 'C403-1140') && (tableKey === 'hv_testers' || table.name === 'HV Testers') && String(r['Serial #'] || '').trim() === 'C403-1140') {
              aliasVal = '2038-D&T';
            }
            if (aliasVal && String(aliasVal).trim() !== '') {
              r[firstH] = aliasVal;
              r['Item #'] = aliasVal;
              if (tableKey === 'hv_testers' || table.name === 'HV Testers') {
                r['HV Tester'] = aliasVal;
                r['HVT #'] = aliasVal;
                r['HVT'] = aliasVal;
              }
              if (table.rawGrid && table.rawGrid[r._rowIdx - 1]) {
                table.rawGrid[r._rowIdx - 1][0] = aliasVal;
              }
              repaired = true;
              // Check if UPDATE_CELL mutation is needed in outbox
              const hasMut = (this.outbox || []).some(m => 
                (m.sheetName === table.name || m.tableKey === tableKey) && 
                (m.value === aliasVal || (m.rowData && (m.rowData[firstH] === aliasVal || m.rowData['Item #'] === aliasVal)))
              );
              if (!hasMut && typeof this.addMutation === 'function') {
                this.addMutation({
                  action: 'UPDATE_CELL',
                  sheetName: table.name || 'HV Testers',
                  tableKey: tableKey,
                  row: r._rowIdx,
                  col: 1,
                  header: firstH,
                  itemIdentifier: r['Serial #'] || aliasVal,
                  oldValue: '',
                  value: aliasVal
                }).catch(e => console.warn('[AutoHeal item # mutation error]:', e));
              }
            }
          }
        });
        if (repaired && typeof this.schedulePersistSnapshot === 'function') {
          this.schedulePersistSnapshot(this.snapshot, 800);
        }
      }

      if (!table.rawGrid || table.rawGrid.length <= 1) {
        table.rawGrid = [
          table.headers,
          ...table.rows.map((r, i) => {
            r._rowIdx = i + 2;
            return table.headers.map(h => r[h] !== undefined ? r[h] : '');
          })
        ];
      }
      table.rowCount = table.rows.length;
      table.maxRows = table.rawGrid ? table.rawGrid.length : table.rows.length + 1;
    }

    return table;
  }

  /**
   * Reconstructs swap report rows from rawGrid when table.rows is missing or empty.
   * Extracts location, foreman, and class from headers/banners and parses employee data rows.
   * Authoritatively syncs with snapshot.manualPicks / sa_manual_picks for picked states.
   */
  reconstructSwapRowsFromRawGrid(table, tableKey) {
    if (!table || !table.rawGrid || !Array.isArray(table.rawGrid) || table.rawGrid.length <= 1) {
      if (!table.rows) table.rows = [];
      table.rowCount = table.rows.length;
      return table.rows;
    }

    const grid = table.rawGrid;
    const isGloves = tableKey.includes('glove');
    const isSleeves = tableKey.includes('sleeve');
    const isMack = tableKey.includes('mack');
    const isBlanket = tableKey.includes('blanket');
    const itemLabel = isGloves ? 'Glove' : isSleeves ? 'Sleeve' : isBlanket ? 'Blanket' : isMack ? 'MACK' : 'Item';

    // Standard column detection
    let curCol = 1;
    let sizeCol = 2;
    let dateAssignedCol = isMack ? 5 : 3;
    let changeOutCol = isMack ? 6 : 4;
    let daysLeftCol = isMack ? 7 : 5;
    let pickCol = isMack ? 8 : 6;
    let statCol = isMack ? 9 : 7;
    let pickedCol = isMack ? 10 : 8;
    let dateChangedCol = isMack ? 11 : 9;

    // Detect if grid has a subheader row defining exact column layout
    for (let r = 0; r < Math.min(grid.length, 12); r++) {
      const row = grid[r];
      if (!Array.isArray(row)) continue;
      const r0 = String(row[0] || '').trim().toLowerCase();
      const r1 = String(row[1] || '').trim().toLowerCase();
      if (r0 === 'employee' || r1.includes('current') || r1.includes('serial')) {
        const pIdx = row.findIndex(h => /pick\s*list/i.test(String(h || '')));
        const sIdx = row.findIndex(h => /^status$/i.test(String(h || '').trim()));
        const pcIdx = row.findIndex(h => /^picked$/i.test(String(h || '').trim()));
        const dcIdx = row.findIndex(h => /date\s*changed/i.test(String(h || '')));
        const cIdx = row.findIndex(h => /current|^serial\s*#/i.test(String(h || '')));
        const zIdx = row.findIndex(h => /^size$/i.test(String(h || '').trim()));
        const daIdx = row.findIndex(h => /date\s*assigned/i.test(String(h || '')));
        const coIdx = row.findIndex(h => /change\s*out/i.test(String(h || '')));
        const dlIdx = row.findIndex(h => /days\s*left/i.test(String(h || '')));

        if (pIdx !== -1) pickCol = pIdx;
        if (sIdx !== -1) statCol = sIdx;
        if (pcIdx !== -1) pickedCol = pcIdx;
        if (dcIdx !== -1) dateChangedCol = dcIdx;
        if (cIdx !== -1) curCol = cIdx;
        if (zIdx !== -1) sizeCol = zIdx;
        if (daIdx !== -1) dateAssignedCol = daIdx;
        if (coIdx !== -1) changeOutCol = coIdx;
        if (dlIdx !== -1) daysLeftCol = dlIdx;
        break;
      }
    }

    const defaultHeaders = [
      'Employee', `Current ${itemLabel} #`, 'Size', 'Date Assigned', 'Change Out Date', 'Days Left', 'Pick List Item #', 'Status', 'Picked', 'Date Changed'
    ];

    let curLoc = 'Helena';
    let curForeman = '';
    let curClass = isGloves ? '2' : '2';
    let inPrevEmpSection = false;
    const invKey = isGloves ? 'gloves' : isSleeves ? 'sleeves' : isBlanket ? 'blankets' : isMack ? 'macks' : null;
    const invTable = invKey ? this.getTable(invKey) : null;

    // Read manual picks from snapshot or local storage for authoritative pick states
    let manualPicks = {};
    if (this.snapshot && this.snapshot.manualPicks && this.snapshot.manualPicks[tableKey]) {
      manualPicks = this.snapshot.manualPicks[tableKey];
    } else {
      try {
        const stored = localStorage.getItem('sa_manual_picks');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed && parsed[tableKey]) manualPicks = parsed[tableKey];
        }
      } catch { /* ignore */ }
    }

    const rows = [];
    grid.forEach((gr, idx) => {
      if (!Array.isArray(gr)) return;
      const c0 = String(gr[0] || '').trim();
      if (!c0) return;
      if (idx === 0 && (c0.toLowerCase() === 'employee' || String(gr[1] || '').toLowerCase().includes('current'))) return;

      // Location banners
      if (c0.startsWith('🔍') || c0.startsWith('📍')) {
        curLoc = c0.replace(/^[🔍📍\s]+/u, '').trim();
        return;
      }
      // Foreman headers
      if (c0.includes('👷') || c0.includes('👤') || c0.toLowerCase().startsWith('foreman:')) {
        curForeman = c0.replace(/^[👷👤\s]+/u, '').replace(/^foreman:\s*/i, '').trim();
        return;
      }
      // Class banners
      if (/class\s*\d/i.test(c0)) {
        const m = c0.match(/class\s*(\d)/i);
        if (m) curClass = m[1];
        inPrevEmpSection = false;
        return;
      }
      // Previous employee section banner
      if (/previous\s*employee/i.test(c0)) {
        inPrevEmpSection = true;
        curLoc = 'Previous Employee';
        curForeman = '';
        return;
      }
      // Other non-employee rows
      if (
        /needs\s*retest/i.test(c0) ||
        /stage\s*\d/i.test(c0) ||
        /no\s*swaps\s*due/i.test(c0) ||
        c0.toLowerCase() === 'employee' ||
        c0.toLowerCase().includes('status check')
      ) {
        return;
      }

      const curItem = String(gr[curCol] || '').trim();
      let pickItem = String(gr[pickCol] || '').trim();
      let stat = String(gr[statCol] || '').trim();
      const pVal = String(gr[pickedCol] !== undefined ? gr[pickedCol] : '').trim().toUpperCase();
      let isPicked = (pVal === 'TRUE' || pVal === '1' || gr[pickedCol] === true || stat.toLowerCase().includes('ready for delivery'));
      const dateChanged = String(gr[dateChangedCol] || '').trim();

      // Check manual picks overlay (prevent cross-class / empty-currentItem bleed across rows)
      const compKey = `${c0.toLowerCase()}|${curItem.toLowerCase()}`;
      const simpKey = c0.toLowerCase();
      const rawFallback = manualPicks[simpKey];
      const fallbackMatch = rawFallback && String(rawFallback.currentItemNum || '').trim().toLowerCase() === curItem.toLowerCase() ? rawFallback : null;
      let mpEntry = manualPicks[compKey] || fallbackMatch;
      if (mpEntry && invTable && invTable.rows && mpEntry.pickListNum && pickItem && pickItem !== '—' && pickItem !== '-') {
        const findClass = (num) => {
          const it = invTable.rows.find(x => String(x['Item #'] || x['Glove'] || x['Sleeve'] || x['Blanket'] || x['MACK'] || x['Serial #'] || x['ESL ID'] || '').trim() === String(num).trim());
          const m = it ? String(it['Class'] || it['Rubber Class'] || '').match(/\d+/) : null;
          return m ? m[0] : '';
        };
        const rowPickClass = findClass(pickItem);
        const mpPickClass = findClass(mpEntry.pickListNum);
        if (rowPickClass && mpPickClass && rowPickClass !== mpPickClass) {
          mpEntry = null;
        }
      }
      if (mpEntry) {
        if (mpEntry.pickListNum && mpEntry.pickListNum !== '—' && mpEntry.pickListNum !== '-') {
          pickItem = mpEntry.pickListNum;
        }
        if (mpEntry.status) {
          stat = mpEntry.status;
        }
        if (mpEntry.isPicked || String(mpEntry.status || '').toLowerCase().includes('ready for delivery')) {
          isPicked = true;
        }
      }

      let rowClass = curClass;
      if (invTable && invTable.rows) {
        const lookupNum = curItem || (pickItem && pickItem !== '—' && pickItem !== '-' ? pickItem : '');
        const invMatch = lookupNum ? invTable.rows.find(it => {
          const num = String(it['Item #'] || it['Glove'] || it['Sleeve'] || it['Blanket'] || it['MACK'] || it['Serial #'] || it['ESL ID'] || Object.values(it)[0] || '').trim();
          return num === lookupNum;
        }) : null;
        if (invMatch) {
          const realClass = String(invMatch['Class'] || invMatch['Rubber Class'] || invMatch['KV'] || '').trim();
          if (realClass) {
            rowClass = realClass;
          }
        }
      }
      if (inPrevEmpSection && (!invTable || !curItem)) {
        rowClass = '';
      }

      const daysLeftVal = gr[daysLeftCol] !== undefined ? gr[daysLeftCol] : '';
      const isPrevRow = inPrevEmpSection || String(daysLeftVal).toUpperCase().includes('PREV') || stat.toLowerCase().includes('return to shelf');
      const rowLocVal = isPrevRow ? 'Previous Employee' : curLoc;
      const rowForemanVal = isPrevRow ? '' : curForeman;

      const rowObj = {
        _rowIdx: idx + 1,
        'Employee': c0,
        [`Current ${itemLabel} #`]: curItem,
        'Current Item #': curItem,
        'Size': String(gr[sizeCol] || '').trim(),
        'Class': rowClass,
        'Date Assigned': String(gr[dateAssignedCol] || '').trim(),
        'Change Out Date': String(gr[changeOutCol] || '').trim(),
        'Days Left': daysLeftVal,
        'Pick List Item #': pickItem,
        [`Pick List ${itemLabel} #`]: pickItem,
        'Status': stat || (isPicked ? 'Ready For Delivery 🚚' : 'In Stock ✅'),
        'Picked': isPicked,
        'Date Changed': dateChanged,
        '_location': rowLocVal,
        '_foreman': rowForemanVal,
        'Location': rowLocVal,
        'Foreman': rowForemanVal
      };

      rows.push(rowObj);
    });

    table.rows = rows;
    table.rowCount = rows.length;
    if (!table.headers || table.headers.length <= 1) {
      table.headers = defaultHeaders;
    }
    return rows;
  }

  getOutbox() {
    return this.outbox;
  }

  async saveOutbox(newOutbox) {
    this.outbox = Array.isArray(newOutbox) ? newOutbox : [];
    if (window.desktopAPI) {
      await window.desktopAPI.saveLocalOutbox(this.outbox);
    } else {
      localStorage.setItem('sa_outbox', JSON.stringify(this.outbox));
    }
    this.notify();
  }

  getTableKeyForSheet(sheetName) {
    if (!sheetName) return null;
    const clean = String(sheetName).trim().toLowerCase();
    const map = {
      'gloves': 'gloves',
      'sleeves': 'sleeves',
      'blankets': 'blankets',
      'macks': 'macks',
      'hv testers': 'hv_testers',
      'hv_testers': 'hv_testers',
      'phasing sets': 'phasing_sets',
      'phasing_sets': 'phasing_sets',
      'aed': 'aed',
      'grounds': 'grounds',
      'hot sticks': 'hot_sticks',
      'hot_sticks': 'hot_sticks',
      'fire extinguishers': 'fire_extinguishers',
      'fire_extinguishers': 'fire_extinguishers',
      'fire extinguisher swaps': 'fire_extinguisher_swaps',
      'fire_extinguisher_swaps': 'fire_extinguisher_swaps',
      'first aid kits': 'first_aid_kits',
      'first_aid_kits': 'first_aid_kits',
      'employees': 'employees',
      'job tracking': 'job_tracking',
      'job_tracking': 'job_tracking',
      'locations': 'locations',
      'safety compliance': 'safety_compliance',
      'safety_compliance': 'safety_compliance',
      'jha log': 'jha_log',
      'jha_log': 'jha_log',
      'weekly safety log': 'weekly_safety_log',
      'weekly_safety_log': 'weekly_safety_log',
      'monthly checklist log': 'monthly_checklist_log',
      'monthly_checklist_log': 'monthly_checklist_log',
      'dot drug tests': 'dot_drug_tests',
      'dot_drug_tests': 'dot_drug_tests',
      'drug test clinics': 'drug_test_clinics',
      'drug_test_clinics': 'drug_test_clinics',
      'incident reports': 'incident_reports',
      'incident_reports': 'incident_reports',
      'site audits': 'site_audits',
      'site_audits': 'site_audits',
      'jha failures': 'jha_failures',
      'jha_failures': 'jha_failures',
      'expiring certs': 'expiring_certs',
      'expiring_certs': 'expiring_certs',
      'training tracking': 'training_tracking',
      'training_tracking': 'training_tracking'
    };
    if (map[clean]) return map[clean];

    if (this.snapshot && this.snapshot.tables) {
      for (const key of Object.keys(this.snapshot.tables)) {
        const tbl = this.snapshot.tables[key];
        if (tbl && tbl.name && tbl.name.toLowerCase() === clean) return key;
        if (key.toLowerCase() === clean.replace(/\s+/g, '_')) return key;
      }
    }
    return clean.replace(/\s+/g, '_');
  }

  getSheetNameForTableKey(tableKey) {
    if (!tableKey) return '';
    const clean = String(tableKey).trim().toLowerCase();
    const map = {
      'gloves': 'Gloves',
      'sleeves': 'Sleeves',
      'blankets': 'Blankets',
      'macks': 'MACKs',
      'hv_testers': 'HV Testers',
      'hv testers': 'HV Testers',
      'phasing_sets': 'Phasing Sets',
      'phasing sets': 'Phasing Sets',
      'aed': 'AED',
      'grounds': 'Grounds',
      'hot_sticks': 'Hot Sticks',
      'hot sticks': 'Hot Sticks',
      'fire_extinguishers': 'Fire Extinguishers',
      'fire extinguishers': 'Fire Extinguishers',
      'first_aid_kits': 'First Aid Kits',
      'first aid kits': 'First Aid Kits',
      'glove_swaps': 'Glove Swaps',
      'sleeve_swaps': 'Sleeve Swaps',
      'blanket_swaps': 'Blanket Swaps',
      'mack_swaps': 'MACK Swaps',
      'hv_tester_swaps': 'HV Tester Swaps',
      'phasing_set_swaps': 'Phasing Set Swaps',
      'aed_swaps': 'AED Swaps',
      'ground_swaps': 'Ground Swaps',
      'hot_stick_swaps': 'Hot Stick Swaps',
      'fire_extinguisher_swaps': 'Fire Extinguisher Swaps',
      'employees': 'Employees',
      'job_tracking': 'Job Tracking',
      'safety_compliance': 'Safety Compliance',
      'expiring_certs': 'Expiring Certs',
      'training_tracking': 'Training Tracking',
      'gloves_history': 'Gloves History',
      'sleeves_history': 'Sleeves History',
      'blankets_history': 'Blankets History',
      'macks_history': 'MACKs History',
      'hv_testers_history': 'HV Testers History',
      'phasing_sets_history': 'Phasing Sets History',
      'aed_history': 'AED History',
      'grounds_history': 'Grounds History',
      'hot_sticks_history': 'Hot Sticks History',
      'employee_history': 'Employee History',
      'safety_equipment_needs': 'Safety Equipment Needs',
      'jha_log': 'JHA Log',
      'weekly_safety_log': 'Weekly Safety Log',
      'monthly_checklist_log': 'Monthly Checklist Log',
      'locations': 'Locations',
      'drive_time_routes': 'Drive Time Routes',
      'vendors': 'Vendors',
      'purchase_orders': 'Purchase Orders',
      'dot_drug_tests': 'DOT Drug Tests',
      'dot drug tests': 'DOT Drug Tests',
      'drug_test_clinics': 'Drug Test Clinics',
      'drug test clinics': 'Drug Test Clinics',
      'incident_reports': 'Incident Reports',
      'incident reports': 'Incident Reports',
      'site_audits': 'Site Audits',
      'site audits': 'Site Audits',
      'jha_failures': 'JHA Failures',
      'jha failures': 'JHA Failures'
    };
    if (map[clean]) return map[clean];
    if (this.snapshot && this.snapshot.tables && this.snapshot.tables[clean]) {
      const tbl = this.snapshot.tables[clean];
      if (tbl && tbl.name) return tbl.name;
    }
    return clean.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  }

  getPendingCount() {
    return this.outbox.length;
  }

  async queueMutation(mutation) {
    return await this.addMutation(mutation);
  }

  async addRow(tableKey, rowObj, originReason = '') {
    if (!this.snapshot) this.snapshot = { tables: {}, configs: {} };
    if (!this.snapshot.tables) this.snapshot.tables = {};

    let table = this.snapshot.tables[tableKey];
    if (!table) {
      const name = this.getSheetNameForTableKey(tableKey) || tableKey;
      table = { name: name, headers: Object.keys(rowObj), rows: [], rawGrid: [Object.keys(rowObj)], rowCount: 0, _normalized: true };
      this.snapshot.tables[tableKey] = table;
    }

    if (!table.rows) table.rows = [];
    if (!table.rawGrid) table.rawGrid = [table.headers || Object.keys(rowObj)];

    // Ensure headers exist
    if (!table.headers || table.headers.length === 0) {
      table.headers = Object.keys(rowObj);
      table.rawGrid[0] = table.headers;
    }

    // Uniqueness enforcement for Locations: prevent duplicate location rows
    if (tableKey === 'locations' && table.rows && table.rows.length > 0) {
      const locName = String(rowObj['Location'] || rowObj['City'] || '').trim().toLowerCase();
      if (locName) {
        const existingLoc = table.rows.find(r => String(r['Location'] || r['City'] || '').trim().toLowerCase() === locName);
        if (existingLoc) {
          return existingLoc;
        }
      }
    }

    // Uniqueness enforcement for inventory equipment: prevent inserting duplicate items
    const isInv = ['gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks', 'fire_extinguishers', 'first_aid_kits'].includes(tableKey);
    if (isInv && table.rows && table.rows.length > 0) {
      const itemNum = String(rowObj['Vehicle / Equipment #'] || rowObj['Item #'] || rowObj['Glove'] || rowObj['Sleeve'] || rowObj['Blanket'] || rowObj['MACK'] || rowObj['HVT #'] || rowObj['Phasing Set #'] || rowObj['AED #'] || rowObj['Ground #'] || rowObj['Hot Stick #'] || rowObj['Serial #'] || Object.values(rowObj)[0] || '').trim();
      if (itemNum) {
        const existing = table.rows.find(r => {
          const rNum = String(r['Vehicle / Equipment #'] || r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['MACK'] || r['HVT #'] || r['Phasing Set #'] || r['AED #'] || r['Ground #'] || r['Hot Stick #'] || r['Serial #'] || Object.values(r)[0] || '').trim();
          return rNum.toLowerCase() === itemNum.toLowerCase();
        });
        if (existing) {
          console.warn(`[LocalDatabase.addRow] Duplicate item blocked: Item #${itemNum} already exists in ${table.name || tableKey}`);
          return existing;
        }
      }
    }

    // Ensure column 0 item identifier matches table.headers[0] if defined
    if (table.headers && table.headers.length > 0) {
      const firstH = table.headers[0];
      if (rowObj[firstH] === undefined || rowObj[firstH] === '') {
        const itemVal = rowObj['Location'] || rowObj['Vehicle / Equipment #'] || rowObj['Item #'] || rowObj['Serial #'] || rowObj['HV Tester'] || rowObj['HVT #'] || rowObj['Phasing Set'] || rowObj['PS #'] || rowObj['AED'] || rowObj['AED #'] || rowObj['Glove'] || rowObj['Sleeve'] || rowObj['Blanket'] || rowObj['MACK'] || rowObj['Ground #'] || rowObj['Hot Stick #'] || '';
        if (itemVal && (tableKey === 'locations' || !rowObj['Location'])) {
          rowObj[firstH] = itemVal;
        }
      }
    }

    // Add to rawGrid with alias fallback
    const rowKeysLower = {};
    Object.keys(rowObj).forEach(k => { rowKeysLower[String(k).trim().toLowerCase()] = rowObj[k]; });
    const gridRow = table.headers.map(h => {
      if (rowObj[h] !== undefined) return rowObj[h];
      const hLower = String(h || '').trim().toLowerCase();
      if (rowKeysLower[hLower] !== undefined) return rowKeysLower[hLower];
      if (['vehicle / equipment #', 'vehicle #', 'item #', 'item', 'glove', 'sleeve', 'blanket', 'mack', 'hv tester', 'phasing set', 'aed', 'serial #', 'serial', 'item number', 'hvt #', 'hvt', 'ps #', 'aed #', 'ground', 'ground #', 'hot stick', 'hot stick #'].includes(hLower)) {
        return rowObj['Vehicle / Equipment #'] || rowObj['Item #'] || rowObj['HV Tester'] || rowObj['HVT #'] || rowObj['Phasing Set'] || rowObj['PS #'] || rowObj['AED'] || rowObj['AED #'] || rowObj['Glove'] || rowObj['Sleeve'] || rowObj['Blanket'] || rowObj['MACK'] || rowObj['Ground #'] || rowObj['Hot Stick #'] || rowObj['Serial #'] || '';
      }
      return '';
    });

    const newRowObj = { ...rowObj };
    const appendToBottom = tableKey === 'locations';
    if (appendToBottom) {
      // Match 89-SyncAPI.gs ADD_ROW (appends at lastRow + 1) so existing location _rowIdx values stay aligned with Google Sheets
      table.rawGrid.push(gridRow);
      newRowObj._rowIdx = table.rawGrid.length;
      rowObj._rowIdx = newRowObj._rowIdx;
      table.rows.push(newRowObj);
    } else {
      // Insert at the beginning so newly added items appear at the top
      newRowObj._rowIdx = 2;
      rowObj._rowIdx = 2;
      table.rows.unshift(newRowObj);
      table.rows.forEach((r, idx) => {
        r._rowIdx = idx + 2;
      });
      table.rawGrid.splice(1, 0, gridRow);
    }
    table.rowCount = table.rows.length;
    table.maxRows = table.rawGrid.length;

    // Queue ADD_ROW mutation for Google Sheets sync
    await this.addMutation({
      action: 'ADD_ROW',
      sheetName: table.name,
      tableKey: tableKey,
      rowData: { ...newRowObj }
    });

    // Auto-record initial History entry if this is an inventory sheet
    const histNote = (originReason === 'New Purchase' || (rowObj['Notes'] && String(rowObj['Notes']).trim() === 'New'))
      ? 'New'
      : (originReason || rowObj['Notes'] || 'New Purchase');
    await this.recordItemHistoryEvent(table.name, rowObj, histNote, originReason);

    return newRowObj;
  }

  /**
   * Builds a normalized Locations row with master drive-time/direction defaults and optional field overrides.
   */
  buildLocationDefaults(locationName, overrides = {}, tableHeaders = null) {
    const cleanName = String(locationName || '').trim();
    let dt = 60;
    let dir = 'Montana';
    const master = (typeof window !== 'undefined' && window.tripPlannerEngine && window.tripPlannerEngine.masterLocations)
      ? window.tripPlannerEngine.masterLocations
      : null;
    if (master && cleanName) {
      let mInfo = master[cleanName];
      if (!mInfo) {
        const targetLower = cleanName.toLowerCase();
        const matchedKey = Object.keys(master).find(k => k.toLowerCase() === targetLower);
        if (matchedKey) mInfo = master[matchedKey];
      }
      if (mInfo) {
        if (mInfo.mins !== undefined && mInfo.mins !== null && mInfo.mins !== '') dt = mInfo.mins;
        if (mInfo.dir) dir = mInfo.dir;
      }
    }

    const row = {
      'Location': cleanName,
      'Drive Time (min)': dt,
      'Direction': dir,
      'Overnight City': '',
      'Base Time (min)': 15,
      'Per Task (min)': 10,
      'Rubber Class Approval': 'CL2'
    };

    const applyKeyAndAliases = (k, v) => {
      if (v === undefined) return;
      row[k] = v;
      const kl = String(k).trim().toLowerCase();
      if (kl === 'location' || kl === 'city') {
        row['Location'] = v;
      } else if (kl.includes('rubber class') || kl.includes('approval')) {
        row['Rubber Class Approval'] = v;
      } else if (kl.includes('drive time')) {
        row['Drive Time (min)'] = v;
      }
    };

    if (overrides && typeof overrides === 'object') {
      Object.entries(overrides).forEach(([k, v]) => applyKeyAndAliases(k, v));
    }

    if (Array.isArray(tableHeaders)) {
      tableHeaders.forEach(h => {
        if (!h || row[h] !== undefined) return;
        const hl = String(h).trim().toLowerCase();
        if (hl === 'location' || hl === 'city') row[h] = row['Location'];
        else if (hl.includes('drive time')) row[h] = row['Drive Time (min)'];
        else if (hl === 'direction') row[h] = row['Direction'];
        else if (hl.includes('overnight')) row[h] = row['Overnight City'];
        else if (hl.includes('base time')) row[h] = row['Base Time (min)'];
        else if (hl.includes('per task')) row[h] = row['Per Task (min)'];
        else if (hl.includes('rubber class') || hl.includes('approval')) row[h] = row['Rubber Class Approval'];
        else row[h] = '';
      });
    }

    return row;
  }

  /**
   * Ensures a real Locations row exists in the snapshot and outbox before applying or persisting edits.
   */
  async ensureLocationRow(locationName, overrides = {}) {
    const cleanName = String(locationName || '').trim();
    if (!cleanName) return null;

    if (!this.snapshot) this.snapshot = { tables: {}, configs: {} };
    if (!this.snapshot.tables) this.snapshot.tables = {};

    let locTable = this.getTable('locations') || this.snapshot.tables['locations'];
    const targetLower = cleanName.toLowerCase();
    const locHeader = (locTable && Array.isArray(locTable.headers))
      ? locTable.headers.find(h => {
          const hl = String(h || '').trim().toLowerCase();
          return hl === 'location' || hl === 'city';
        })
      : null;

    const findExisting = (tbl) => {
      if (!tbl || !Array.isArray(tbl.rows)) return null;
      return tbl.rows.find(r => {
        const val = String(r['Location'] || r['City'] || (locHeader ? r[locHeader] : '') || '').trim().toLowerCase();
        return val === targetLower;
      }) || null;
    };

    const existing = findExisting(locTable);
    if (existing) {
      if (overrides && typeof overrides === 'object') {
        Object.entries(overrides).forEach(([k, v]) => {
          if (v !== undefined) existing[k] = v;
        });
      }
      this.syncRowToRawGrid(locTable, existing);
      await this.persistSnapshot(this.snapshot);
      return { row: existing, created: false, table: locTable };
    }

    const rowData = this.buildLocationDefaults(cleanName, overrides, locTable ? locTable.headers : null);
    const added = await this.addRow('locations', rowData, 'Location Configuration');
    locTable = this.getTable('locations') || this.snapshot.tables['locations'];
    const persistedRow = findExisting(locTable) || added;
    await this.persistSnapshot(this.snapshot);
    return { row: persistedRow, created: true, table: locTable };
  }

  /**
   * Synchronizes an in-memory row object's updated values into the table's rawGrid representation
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

    const keyProp = table.headers[0];
    const keyVal = String(rowObj[keyProp] || Object.values(rowObj)[0] || '').trim().toLowerCase();
    if (!keyVal) return;

    for (let i = 1; i < table.rawGrid.length; i++) {
      const gRow = table.rawGrid[i];
      if (String(gRow[0] || '').trim().toLowerCase() === keyVal || String(gRow[1] || '').trim().toLowerCase() === keyVal) {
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
   * Updates an existing history row in a history table and syncs to rawGrid and Google Sheets mutation outbox
   */
  async updateHistoryRow(sheetKey, matchFnOrRowObj, updatedFields = {}) {
    if (!this.snapshot || !this.snapshot.tables || !matchFnOrRowObj || !updatedFields || Object.keys(updatedFields).length === 0) return false;
    const cleanKey = String(sheetKey || '').toLowerCase().trim();
    const histKey = cleanKey.endsWith('_history') ? cleanKey : `${cleanKey}_history`;
    const table = this.snapshot.tables[histKey] || this.getTable(histKey);
    if (!table || !table.rows) return false;

    let targetRow = null;
    let rowIdx = -1;

    if (typeof matchFnOrRowObj === 'function') {
      rowIdx = table.rows.findIndex(matchFnOrRowObj);
      if (rowIdx !== -1) targetRow = table.rows[rowIdx];
    } else if (typeof matchFnOrRowObj === 'object') {
      rowIdx = table.rows.indexOf(matchFnOrRowObj);
      if (rowIdx !== -1) {
        targetRow = table.rows[rowIdx];
      } else if (matchFnOrRowObj._rowIdx) {
        rowIdx = table.rows.findIndex(r => r._rowIdx === matchFnOrRowObj._rowIdx);
        if (rowIdx !== -1) targetRow = table.rows[rowIdx];
      }

      if (!targetRow) {
        const obj = matchFnOrRowObj;
        const oDate = String(obj['Date Assigned'] || obj['Date'] || obj['Action Date'] || '').trim();
        const oItem = String(obj['Item #'] || obj['Item'] || obj['Serial #'] || obj['Glove'] || obj['Sleeve'] || obj['Blanket'] || '').trim();
        const oAssigned = String(obj['Assigned To'] || obj['Employee Name'] || obj['Employee'] || '').trim();
        const oNotes = String(obj['Notes'] || obj['Note'] || '').trim();

        const oNum = parseInt(oItem, 10);
        const isPureONum = !isNaN(oNum) && String(oNum) === oItem;

        rowIdx = table.rows.findIndex(r => {
          const rDate = String(r['Date Assigned'] || r['Date'] || r['Action Date'] || '').trim();
          const rItem = String(r['Item #'] || r['Item'] || r['Serial #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || '').trim();
          const rAssigned = String(r['Assigned To'] || r['Employee Name'] || r['Employee'] || '').trim();
          const rNotes = String(r['Notes'] || r['Note'] || '').trim();

          let itemMatches = rItem.toLowerCase() === oItem.toLowerCase();
          if (!itemMatches && isPureONum) {
            const rNum = parseInt(rItem, 10);
            if (!isNaN(rNum) && String(rNum) === rItem && rNum === oNum) itemMatches = true;
          }
          return rDate === oDate && itemMatches && (oAssigned ? rAssigned.toLowerCase() === oAssigned.toLowerCase() : true) && (oNotes ? rNotes === oNotes : true);
        });

        if (rowIdx === -1) {
          rowIdx = table.rows.findIndex(r => {
            const rDate = String(r['Date Assigned'] || r['Date'] || r['Action Date'] || '').trim();
            const rItem = String(r['Item #'] || r['Item'] || r['Serial #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || '').trim();
            const rAssigned = String(r['Assigned To'] || r['Employee Name'] || r['Employee'] || '').trim();

            let itemMatches = rItem.toLowerCase() === oItem.toLowerCase();
            if (!itemMatches && isPureONum) {
              const rNum = parseInt(rItem, 10);
              if (!isNaN(rNum) && String(rNum) === rItem && rNum === oNum) itemMatches = true;
            }
            return rDate === oDate && itemMatches && (oAssigned ? rAssigned.toLowerCase() === oAssigned.toLowerCase() : true);
          });
        }

        if (rowIdx !== -1) targetRow = table.rows[rowIdx];
      }
    }

    if (!targetRow || rowIdx === -1) return false;

    // Apply updatedFields to row object
    for (const [k, v] of Object.entries(updatedFields)) {
      targetRow[k] = v;
      if (table.headers) {
        const matchingHeader = table.headers.find(h => h.toLowerCase() === k.toLowerCase());
        if (matchingHeader && matchingHeader !== k) {
          targetRow[matchingHeader] = v;
        }
      }
    }

    const itemNum = String(targetRow['Item #'] || targetRow['Item'] || targetRow['Serial #'] || targetRow['Glove'] || targetRow['Sleeve'] || targetRow['Blanket'] || '').trim();

    // Determine grid row index (1-indexed for sheet)
    let gridIdx = -1;
    if (table.rawGrid) {
      let itemColIdx = -1;
      let dateColIdx = -1;
      let assignedColIdx = -1;
      let locationColIdx = -1;

      if (table.headers) {
        itemColIdx = table.headers.findIndex(h => /^(item(\s*#)?|serial(\s*#)?|glove|sleeve|blanket|mack|hv\s*tester|phasing)/i.test(String(h).trim()));
        dateColIdx = table.headers.findIndex(h => /^(date(\s*assigned)?|action\s*date|date)/i.test(String(h).trim()));
        assignedColIdx = table.headers.findIndex(h => /^(assigned\s*to|employee(\s*name)?|employee|holder)/i.test(String(h).trim()));
        locationColIdx = table.headers.findIndex(h => /^location$/i.test(String(h).trim()));
      }
      if (itemColIdx === -1) itemColIdx = 1;
      if (dateColIdx === -1) dateColIdx = 0;

      const oDate = String(targetRow['Date Assigned'] || targetRow['Date'] || targetRow['Action Date'] || '').trim();
      const oAssigned = String(targetRow['Assigned To'] || targetRow['Employee Name'] || targetRow['Employee'] || '').trim();
      const oLocation = String(targetRow['Location'] || '').trim();

      // Only trust targetRow._rowIdx if it exists, is in bounds, AND matches this item in rawGrid
      if (targetRow._rowIdx && targetRow._rowIdx >= 2 && targetRow._rowIdx <= table.rawGrid.length) {
        const candidateIdx = targetRow._rowIdx - 1;
        const candidateRow = table.rawGrid[candidateIdx];
        if (candidateRow) {
          const candidateItem = itemColIdx !== -1 ? String(candidateRow[itemColIdx] || '').trim() : '';
          const candidateDate = dateColIdx !== -1 ? String(candidateRow[dateColIdx] || '').trim() : '';
          const itemMatches = !itemNum || candidateItem.toLowerCase() === itemNum.toLowerCase();
          const dateMatches = !oDate || candidateDate === oDate;
          if (itemMatches && dateMatches) {
            gridIdx = candidateIdx;
          }
        }
      }

      // If targetRow._rowIdx did not match rawGrid, search rawGrid
      if (gridIdx === -1) {
        // 1. Strict match: Item + Date + Assigned + Location
        gridIdx = table.rawGrid.findIndex((gr, idx) => {
          if (idx === 0) return false;
          const grItem = itemColIdx !== -1 ? String(gr[itemColIdx] || '').trim() : String(gr[1] || '').trim();
          const grDate = dateColIdx !== -1 ? String(gr[dateColIdx] || '').trim() : String(gr[0] || '').trim();
          const grAssigned = assignedColIdx !== -1 ? String(gr[assignedColIdx] || '').trim() : '';
          const grLocation = locationColIdx !== -1 ? String(gr[locationColIdx] || '').trim() : '';
          return (!itemNum || grItem.toLowerCase() === itemNum.toLowerCase()) &&
                 (!oDate || grDate === oDate) &&
                 (!oAssigned || grAssigned.toLowerCase() === oAssigned.toLowerCase()) &&
                 (!oLocation || grLocation.toLowerCase() === oLocation.toLowerCase());
        });

        // 2. Match: Item + Date + Assigned
        if (gridIdx === -1) {
          gridIdx = table.rawGrid.findIndex((gr, idx) => {
            if (idx === 0) return false;
            const grItem = itemColIdx !== -1 ? String(gr[itemColIdx] || '').trim() : String(gr[1] || '').trim();
            const grDate = dateColIdx !== -1 ? String(gr[dateColIdx] || '').trim() : String(gr[0] || '').trim();
            const grAssigned = assignedColIdx !== -1 ? String(gr[assignedColIdx] || '').trim() : '';
            return (!itemNum || grItem.toLowerCase() === itemNum.toLowerCase()) &&
                   (!oDate || grDate === oDate) &&
                   (!oAssigned || grAssigned.toLowerCase() === oAssigned.toLowerCase());
          });
        }

        // 3. Match: Item + Date
        if (gridIdx === -1 && oDate) {
          gridIdx = table.rawGrid.findIndex((gr, idx) => {
            if (idx === 0) return false;
            const grItem = itemColIdx !== -1 ? String(gr[itemColIdx] || '').trim() : String(gr[1] || '').trim();
            const grDate = dateColIdx !== -1 ? String(gr[dateColIdx] || '').trim() : String(gr[0] || '').trim();
            return (!itemNum || grItem.toLowerCase() === itemNum.toLowerCase()) && grDate === oDate;
          });
        }

        // 4. Match: Item alone
        if (gridIdx === -1 && itemNum) {
          gridIdx = table.rawGrid.findIndex((gr, idx) => {
            if (idx === 0) return false;
            const grItem = itemColIdx !== -1 ? String(gr[itemColIdx] || '').trim() : String(gr[1] || '').trim();
            return grItem.toLowerCase() === itemNum.toLowerCase();
          });
        }
      }

      if (gridIdx !== -1) {
        targetRow._rowIdx = gridIdx + 1;
      }
    }

    const actualRowIdx = gridIdx !== -1 ? gridIdx + 1 : (rowIdx + 2);

    for (const [key, newVal] of Object.entries(updatedFields)) {
      const oldVal = targetRow[key];

      let colIdx = -1;
      if (table.headers) {
        colIdx = table.headers.indexOf(key);
        if (colIdx === -1) {
          colIdx = table.headers.findIndex(h => h.toLowerCase() === key.toLowerCase());
        }
      }

      if (gridIdx !== -1 && colIdx !== -1 && table.rawGrid && table.rawGrid[gridIdx]) {
        table.rawGrid[gridIdx][colIdx] = newVal;
      }

      if (colIdx !== -1) {
        await this.addMutation({
          action: 'UPDATE_CELL',
          sheetName: table.name,
          row: actualRowIdx,
          col: colIdx + 1,
          header: table.headers[colIdx],
          itemIdentifier: itemNum,
          oldValue: oldVal,
          value: newVal
        });
      }
    }

    this.schedulePersistSnapshot(this.snapshot, 400);
    this.notify();
    this._invalidateHistoryEngines(histKey);
    return true;
  }

  /**
   * Records an item state transition event to the corresponding History table and syncs to Google Sheets
   */
  async recordItemHistoryEvent(sheetName, itemRow, reasonNote = '', originReason = '') {
    if (!itemRow || !this.snapshot || !this.snapshot.tables) return;
    const sNameLower = String(sheetName || '').toLowerCase().trim();
    const invMap = {
      'gloves': 'gloves_history',
      'sleeves': 'sleeves_history',
      'blankets': 'blankets_history',
      'macks': 'macks_history',
      'hv testers': 'hv_testers_history',
      'hv_testers': 'hv_testers_history',
      'phasing sets': 'phasing_sets_history',
      'phasing_sets': 'phasing_sets_history',
      'aed': 'aed_history',
      'grounds': 'grounds_history',
      'hot sticks': 'hot_sticks_history',
      'hot_sticks': 'hot_sticks_history'
    };
    const histTableKey = invMap[sNameLower];
    if (!histTableKey) return;

    const histSheetName = sheetName.includes('History') ? sheetName : `${sheetName} History`;
    let histTable = this.snapshot.tables[histTableKey];
    if (!histTable) {
      histTable = { name: histSheetName, headers: ['Date Assigned', 'Item #', 'Size', 'Class', 'Location', 'Assigned To', 'Notes'], rows: [], rawGrid: [], rowCount: 0, _normalized: true };
      this.snapshot.tables[histTableKey] = histTable;
    }

    const todayStr = new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
    let itemNum = '';
    if (sNameLower.includes('hv') || sNameLower.includes('tester')) {
      itemNum = String(itemRow['HVT #'] || itemRow['HV Tester'] || itemRow['Item #'] || Object.values(itemRow)[0] || '').trim();
    } else if (sNameLower.includes('phasing')) {
      itemNum = String(itemRow['Phasing Set'] || itemRow['PS #'] || itemRow['Phasing Set #'] || itemRow['Item #'] || Object.values(itemRow)[0] || '').trim();
    } else if (sNameLower.includes('ground')) {
      itemNum = String(itemRow['Serial #'] || itemRow['Ground #'] || itemRow['Item #'] || Object.values(itemRow)[0] || '').trim();
    } else {
      itemNum = String(itemRow['Item #'] || itemRow['Glove'] || itemRow['Sleeve'] || itemRow['Blanket'] || itemRow['MACK'] || itemRow['AED #'] || itemRow['Hot Stick'] || Object.values(itemRow)[0] || '').trim();
    }
    if (!itemNum) return;

    let assignedTo = String(itemRow['Assigned To'] || itemRow['Status'] || 'On Shelf').trim();
    const cleanLoc = window.getPhysicalLocation ? window.getPhysicalLocation(itemRow['Location']) : itemRow['Location'];
    let location = String(cleanLoc || itemRow['Location'] || 'Helena').trim();
    let notes = reasonNote || itemRow['Notes'] || '';

    const isNum = /^\d+$/.test(itemNum);
    const parsedNum = isNum ? parseInt(itemNum, 10) : null;
    const itemHistRows = (histTable.rows && histTable.rows.length > 0) ? histTable.rows.filter(r => {
      const rNum = String(r['Item #'] || (r['HVT #'] || r['Phasing Set'] || r['PS #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['MACK'] || (histTableKey.includes('grounds') ? r['Serial #'] : '') || Object.values(r)[1] || Object.values(r)[0]) || '').trim();
      if (rNum.toLowerCase() === itemNum.toLowerCase()) return true;
      if (isNum && /^\d+$/.test(rNum) && parseInt(rNum, 10) === parsedNum) return true;
      return false;
    }) : [];
    const hasPriorHistory = itemHistRows.length > 0;

    // Recognize New Purchase origin for history:
    // ONLY format Assigned To as "On Shelf (New Purchase)" when the item is genuinely on shelf / unassigned.
    // Never overwrite a concrete holder (e.g., an assigned employee, Packed For Delivery, In Testing, etc.).
    const rowNotesLower = String(itemRow['Notes'] || '').trim().toLowerCase();
    const assignedLower = assignedTo.toLowerCase();
    const reasonLower = String(reasonNote || '').trim().toLowerCase();
    const isShelfOrNewHolder = (
      !assignedLower ||
      assignedLower === 'on shelf' ||
      assignedLower === 'shelf' ||
      assignedLower === 'in stock' ||
      assignedLower === 'storage' ||
      assignedLower === 'unassigned' ||
      assignedLower === 'available' ||
      assignedLower === 'new' ||
      assignedLower === 'brand new' ||
      assignedLower === 'new purchase' ||
      assignedLower === 'on shelf (new purchase)' ||
      assignedLower === 'brand new (on shelf)' ||
      assignedLower.includes('brand new') ||
      assignedLower.includes('new purchase')
    );
    const isNewPurchaseSignal = originReason === 'New Purchase' ||
                          reasonNote === 'New Purchase' ||
                          assignedLower === 'on shelf (new purchase)' ||
                          assignedLower === 'brand new (on shelf)' ||
                          assignedLower === 'brand new' ||
                          assignedLower.includes('brand new') ||
                          assignedLower.includes('new purchase') ||
                          ((assignedLower === 'on shelf' || assignedLower === 'shelf' || assignedLower === 'in stock' || assignedLower === 'storage' || !assignedLower) &&
                            (rowNotesLower === 'new' || rowNotesLower.startsWith('new,') || rowNotesLower.startsWith('new -') || reasonLower === 'new' || reasonLower.startsWith('new')));
    const isNewPurchase = !hasPriorHistory && isShelfOrNewHolder && isNewPurchaseSignal;

    if (isNewPurchase) {
      assignedTo = 'On Shelf (New Purchase)';
      if (!notes || notes === 'New Purchase' || notes === 'On Shelf') {
        notes = (itemRow['Notes'] && itemRow['Notes'] !== 'New Purchase') ? itemRow['Notes'] : 'New';
      }
      if (!/\bnew\b/i.test(notes)) {
        notes = 'New';
      }
      // CRITICAL: A new purchase shelf origin is ALWAYS Helena (or non-truck warehouse), NEVER Cody's Truck!
      if (!location || location.toLowerCase().includes('truck')) {
        location = 'Helena';
      }
    }

    let latest = null;
    let lAssigned = '';
    let lLoc = '';

    // Check if the chronologically latest history entry for this item already has the identical assignedTo and location
    if (histTable.rows && histTable.rows.length > 0) {
      if (itemHistRows.length > 0) {
        // Find the chronologically latest record for this item (ignoring anomalous future dates)
        const nowMs = Date.now() + 86400000;
        let latestTime = -Infinity;
        for (const r of itemHistRows) {
          const dStr = String(r['Date Assigned'] || r['Date'] || Object.values(r)[0] || '').trim();
          let t = 0;
          if (window.itemStatsEngine && typeof window.itemStatsEngine.parseDate === 'function') {
            const pd = window.itemStatsEngine.parseDate(dStr);
            t = pd ? pd.getTime() : 0;
          } else {
            const pd = new Date(dStr);
            t = !isNaN(pd.getTime()) ? pd.getTime() : 0;
          }
          if (t <= nowMs && (!latest || t > latestTime)) {
            latestTime = t;
            latest = r;
          }
        }

        if (latest) {
          lAssigned = String(latest['Assigned To'] || latest['Status'] || '').trim().toLowerCase();
          lLoc = String(latest['Location'] || '').trim().toLowerCase();
          const isSameHolder = this.areSameEmployee(lAssigned, assignedTo);
          const shelfSet = new Set(['on shelf', 'storage', 'in stock', 'shelf', 'on shelf (new purchase)', 'brand new (on shelf)']);
          const isBothShelf = shelfSet.has(lAssigned) && shelfSet.has(assignedTo.toLowerCase());
          if (isSameHolder || isBothShelf) {
            const newDate = String(itemRow['Date Assigned'] || itemRow['Date'] || '').trim();
            const curDate = String(latest['Date Assigned'] || latest['Date'] || '').trim();
            const changedFields = [];

            // Preserve 'On Shelf (New Purchase)' origin label when syncing generic 'On Shelf'
            const effectiveAssigned = (lAssigned === 'on shelf (new purchase)' && assignedTo.toLowerCase() === 'on shelf')
              ? latest['Assigned To']
              : assignedTo;
            if (effectiveAssigned && String(latest['Assigned To'] || '').trim() !== effectiveAssigned) {
              latest['Assigned To'] = effectiveAssigned;
              changedFields.push({ colRegex: /^(assigned|employee|holder)/i, fallbackName: 'Assigned To', val: effectiveAssigned });
            }
            if (newDate && newDate !== curDate) {
              latest['Date Assigned'] = newDate;
              changedFields.push({ colRegex: /date\s*assigned|^date$/i, fallbackName: 'Date Assigned', val: newDate });
            }
            if (location && lLoc !== location.toLowerCase()) {
              latest['Location'] = location;
              changedFields.push({ colRegex: /^location$/i, fallbackName: 'Location', val: location });
            }
            if (notes && latest['Notes'] !== notes) {
              latest['Notes'] = notes;
              changedFields.push({ colRegex: /^(notes|note|comment)/i, fallbackName: 'Notes', val: notes });
            }
            if (changedFields.length > 0 && histTable.rawGrid && histTable.headers) {
              const dateColIdx = histTable.headers.findIndex(h => /date\s*assigned|^date$/i.test(h));
              const itemColIdx = histTable.headers.findIndex(h => /^(item(\s*#)?|serial(\s*#)?|glove|sleeve|blanket|mack|hv\s*tester|phasing|model)/i.test(h));
              let rIdx = null;
              if (latest._rowIdx && latest._rowIdx >= 2 && latest._rowIdx <= histTable.rawGrid.length) {
                const checkRow = histTable.rawGrid[latest._rowIdx - 1];
                const checkItem = itemColIdx !== -1 ? String(checkRow[itemColIdx] || '').trim() : '';
                if (!itemNum || checkItem.toLowerCase() === itemNum.toLowerCase()) {
                  rIdx = latest._rowIdx;
                }
              }
              if (!rIdx) {
                const gIdx = histTable.rawGrid.findIndex((gr, idx) => {
                  if (idx === 0) return false;
                  const grItem = itemColIdx !== -1 ? String(gr[itemColIdx] || '').trim() : '';
                  const grDate = dateColIdx !== -1 ? String(gr[dateColIdx] || '').trim() : '';
                  return (!itemNum || grItem.toLowerCase() === itemNum.toLowerCase()) && (!curDate || grDate === curDate);
                });
                if (gIdx !== -1) {
                  rIdx = gIdx + 1;
                  latest._rowIdx = rIdx;
                } else {
                  rIdx = histTable.rows.indexOf(latest) !== -1 ? histTable.rows.indexOf(latest) + 2 : null;
                }
              }
              if (rIdx && histTable.rawGrid[rIdx - 1]) {
                for (const cf of changedFields) {
                  const colIdx = histTable.headers.findIndex(h => cf.colRegex.test(h) || h === cf.fallbackName);
                  if (colIdx !== -1) {
                    const prevVal = String(histTable.rawGrid[rIdx - 1][colIdx] || '');
                    histTable.rawGrid[rIdx - 1][colIdx] = cf.val;
                    await this.addMutation({
                      action: 'UPDATE_CELL',
                      sheetName: histTable.name,
                      row: rIdx,
                      col: colIdx + 1,
                      header: histTable.headers[colIdx],
                      itemIdentifier: itemNum,
                      oldValue: prevVal,
                      value: cf.val
                    });
                  }
                }
              }
            }
            this.schedulePersistSnapshot(this.snapshot, 600);
            this.notify();
            return; // Already recorded & synced
          }
        }
      }
    }

    let eventDate = String(itemRow['Date Assigned'] || itemRow['Date'] || '').trim();
    // Guard: Prevent future assignment dates from being recorded to history
    if (eventDate) {
      const parsedDt = window.itemStatsEngine && typeof window.itemStatsEngine.parseDate === 'function'
        ? window.itemStatsEngine.parseDate(eventDate)
        : new Date(eventDate);
      if (parsedDt && !isNaN(parsedDt.getTime()) && parsedDt.getTime() > (Date.now() + 86400000)) {
        eventDate = todayStr;
        itemRow['Date Assigned'] = todayStr;
      }
    }
    if (!eventDate) {
      eventDate = todayStr;
      itemRow['Date Assigned'] = todayStr;
    }

    const histRow = {
      'Date Assigned': eventDate || todayStr,
      'Item #': itemNum,
      'Location': location,
      'Assigned To': assignedTo,
      'Notes': notes
    };
    if (itemRow['Model']) histRow['Model'] = itemRow['Model'];
    if (itemRow['KV']) histRow['KV'] = itemRow['KV'];
    if (itemRow['Serial #'] && !histRow['Serial #']) histRow['Serial #'] = itemRow['Serial #'];
    if (itemRow['Size']) histRow['Size'] = itemRow['Size'];
    if (itemRow['Class']) histRow['Class'] = itemRow['Class'];
    if (itemRow['Type']) histRow['Type'] = itemRow['Type'];
    if (itemRow['Length']) histRow['Length'] = itemRow['Length'];

    if (!histTable.rows) histTable.rows = [];
    histTable.rows.unshift({ ...histRow });
    histTable.rowCount = histTable.rows.length;

    if (histTable.rawGrid && histTable.headers) {
      const gridRow = histTable.headers.map(h => histRow[h] !== undefined ? histRow[h] : '');
      histTable.rawGrid.splice(1, 0, gridRow);
      histTable.maxRows = histTable.rawGrid.length;
    }

    // Queue mutation for Google Sheets sync
    await this.addMutation({
      action: 'ADD_ROW',
      sheetName: histSheetName,
      tableKey: histTableKey,
      itemNumber: itemNum,
      itemIdentifier: itemNum,
      rowData: histRow
    });

    this.schedulePersistSnapshot(this.snapshot, 600);
    this.notify();
    this._invalidateHistoryEngines(histTableKey);
  }

  /**
   * Deletes an item row from local table and queues DELETE_ROW mutation
   */
  async deleteRow(tableKey, itemIdentifier) {
    const table = this.getTable(tableKey);
    if (!table || !table.rows) return false;

    const cleanId = String(itemIdentifier).trim().toLowerCase();
    const rowIdx = table.rows.findIndex(r => {
      const firstKey = Object.keys(r)[0] || 'Item #';
      const num = String(r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['Serial #'] || r['ESL ID'] || r['Job Number'] || r['Job #'] || r[firstKey] || '').trim().toLowerCase();
      const esl = String(r['ESL ID'] || '').trim().toLowerCase();
      return num === cleanId || esl === cleanId;
    });

    if (rowIdx === -1) return false;

    const removedRow = table.rows.splice(rowIdx, 1)[0];
    table.rowCount = table.rows.length;

    // Remove from rawGrid as well (offset +1 for header)
    if (table.rawGrid) {
      const gridIdx = table.rawGrid.findIndex((gr, idx) => {
        if (idx === 0) return false; // Header
        return gr.some(cell => String(cell).trim().toLowerCase() === cleanId);
      });
      if (gridIdx > 0) {
        table.rawGrid.splice(gridIdx, 1);
        table.maxRows = table.rawGrid.length;
      }
    }

    // Queue DELETE_ROW mutation for active inventory table
    await this.addMutation({
      action: 'DELETE_ROW',
      sheetName: table.name,
      tableKey: tableKey,
      itemIdentifier: itemIdentifier,
      rowData: removedRow
    });

    // Cascade delete all history records for this item from the corresponding history table
    const invMap = {
      'gloves': 'gloves_history',
      'sleeves': 'sleeves_history',
      'blankets': 'blankets_history',
      'macks': 'macks_history',
      'hv_testers': 'hv_testers_history',
      'phasing_sets': 'phasing_sets_history',
      'aed': 'aed_history',
      'grounds': 'grounds_history',
      'hot_sticks': 'hot_sticks_history'
    };
    const histKey = invMap[tableKey] || (tableKey.endsWith('_history') ? null : `${tableKey}_history`);
    if (histKey) {
      const histTable = this.getTable(histKey);
      if (histTable && histTable.rows) {
        const matchingHistRows = histTable.rows.filter(r => {
          const num = String(r['Item #'] || r['Item'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['Serial #'] || r['ESL ID'] || Object.values(r)[1] || Object.values(r)[0] || '').trim().toLowerCase();
          return num === cleanId;
        });

        if (matchingHistRows.length > 0) {
          for (const hRow of matchingHistRows) {
            const hIdx = histTable.rows.indexOf(hRow);
            if (hIdx !== -1) {
              histTable.rows.splice(hIdx, 1);
            }
          }
          histTable.rowCount = histTable.rows.length;

          if (histTable.rawGrid) {
            histTable.rawGrid = histTable.rawGrid.filter((gr, idx) => {
              if (idx === 0) return true; // Keep header
              const cellVal = String(gr[1] || gr[0] || '').trim().toLowerCase();
              return cellVal !== cleanId;
            });
            histTable.maxRows = histTable.rawGrid.length;
          }

          // Queue DELETE_ROW mutation for the history table
          await this.addMutation({
            action: 'DELETE_ROW',
            sheetName: histTable.name,
            tableKey: histKey,
            itemIdentifier: itemIdentifier
          });
        }
      }
    }

    this._invalidateHistoryEngines(tableKey);
    if (typeof this.saveLocalSnapshot === 'function') {
      await this.saveLocalSnapshot();
    } else if (window.desktopAPI && typeof window.desktopAPI.saveLocalSnapshot === 'function' && this.snapshot) {
      await window.desktopAPI.saveLocalSnapshot(this.snapshot);
    }
    return true;
  }

  /**
   * Deletes a single history record from a history table and queues DELETE_ROW mutation
   */
  async deleteHistoryRow(historyTableKey, matchFnOrRowObj) {
    const table = this.getTable(historyTableKey);
    if (!table || !table.rows) return false;

    let rowIdx = -1;
    if (typeof matchFnOrRowObj === 'function') {
      rowIdx = table.rows.findIndex(matchFnOrRowObj);
    } else if (typeof matchFnOrRowObj === 'object') {
      rowIdx = table.rows.indexOf(matchFnOrRowObj);
      if (rowIdx === -1) {
        const obj = matchFnOrRowObj;
        const oDate = String(obj['Date Assigned'] || obj['Date'] || obj['Action Date'] || '').trim();
        const oItem = String(obj['Item #'] || obj['Item'] || obj['Serial #'] || obj['Glove'] || obj['Sleeve'] || obj['Blanket'] || '').replace(/^#/, '').trim();
        const oAssigned = String(obj['Assigned To'] || obj['Employee Name'] || obj['Employee'] || '').trim();
        const oNotes = String(obj['Notes'] || obj['Note'] || '').trim();

        const oLoc = String(obj['Location'] || '').trim();

        rowIdx = table.rows.findIndex(r => {
          const rDate = String(r['Date Assigned'] || r['Date'] || r['Action Date'] || '').trim();
          const rItem = String(r['Item #'] || r['Item'] || r['Serial #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || '').replace(/^#/, '').trim();
          const rAssigned = String(r['Assigned To'] || r['Employee Name'] || r['Employee'] || '').trim();
          const rNotes = String(r['Notes'] || r['Note'] || '').trim();
          const rLoc = String(r['Location'] || '').trim();
          return rDate === oDate &&
                 rItem.toLowerCase() === oItem.toLowerCase() &&
                 (oAssigned ? rAssigned.toLowerCase() === oAssigned.toLowerCase() : true) &&
                 (oNotes ? rNotes === oNotes : true) &&
                 (oLoc ? rLoc.toLowerCase() === oLoc.toLowerCase() : true);
        });
      }
    }

    if (rowIdx === -1) return false;

    const removedRow = table.rows.splice(rowIdx, 1)[0];
    table.rowCount = table.rows.length;

    // Remove from rawGrid as well
    if (table.rawGrid) {
      let itemColIdx = -1;
      let dateColIdx = -1;
      let assignedColIdx = -1;
      let locColIdx = -1;
      if (table.headers) {
        itemColIdx = table.headers.findIndex(h => /^(item(\s*#)?|serial(\s*#)?|glove|sleeve|blanket|mack|hv\s*tester|phasing)/i.test(String(h).trim()));
        dateColIdx = table.headers.findIndex(h => /^(date(\s*assigned)?|action\s*date|date)/i.test(String(h).trim()));
        assignedColIdx = table.headers.findIndex(h => /^(assigned\s*to|employee(\s*name)?|employee|holder)/i.test(String(h).trim()));
        locColIdx = table.headers.findIndex(h => /^location$/i.test(String(h).trim()));
      }
      if (itemColIdx === -1) itemColIdx = 1;
      if (dateColIdx === -1) dateColIdx = 0;

      const oDate = String(removedRow['Date Assigned'] || removedRow['Date'] || '').trim();
      const oItem = String(removedRow['Item #'] || removedRow['Item'] || removedRow['Serial #'] || '').replace(/^#/, '').trim();
      const oAssigned = String(removedRow['Assigned To'] || '').trim();
      const oLoc = String(removedRow['Location'] || '').trim();

      let gridIdx = -1;
      if (removedRow._rowIdx && removedRow._rowIdx >= 2 && removedRow._rowIdx <= table.rawGrid.length) {
        const candidateRow = table.rawGrid[removedRow._rowIdx - 1];
        if (candidateRow) {
          const cItem = String(candidateRow[itemColIdx] || '').replace(/^#/, '').trim();
          const cDate = String(candidateRow[dateColIdx] || '').trim();
          if ((!oItem || cItem.toLowerCase() === oItem.toLowerCase()) && (!oDate || cDate === oDate)) {
            gridIdx = removedRow._rowIdx - 1;
          }
        }
      }

      if (gridIdx === -1) {
        gridIdx = table.rawGrid.findIndex((gr, idx) => {
          if (idx === 0) return false;
          const grDate = String(gr[dateColIdx] || gr[0] || '').trim();
          const grItem = String(gr[itemColIdx] || gr[1] || '').replace(/^#/, '').trim();
          const grAssigned = assignedColIdx !== -1 ? String(gr[assignedColIdx] || '').trim() : String(gr[5] || gr[4] || gr[3] || '').trim();
          const grLoc = locColIdx !== -1 ? String(gr[locColIdx] || '').trim() : '';
          return (oDate ? grDate === oDate : true) &&
                 (oItem ? grItem.toLowerCase() === oItem.toLowerCase() : true) &&
                 (oAssigned ? grAssigned.toLowerCase() === oAssigned.toLowerCase() : true) &&
                 (oLoc && grLoc ? grLoc.toLowerCase() === oLoc.toLowerCase() : true);
        });
      }

      if (gridIdx > 0) {
        table.rawGrid.splice(gridIdx, 1);
        table.maxRows = table.rawGrid.length;
      }
    }

    // Re-index remaining rows' _rowIdx
    table.rows.forEach((r, idx) => {
      r._rowIdx = idx + 2;
    });

    // Queue DELETE_ROW mutation
    await this.addMutation({
      action: 'DELETE_ROW',
      sheetName: table.name,
      tableKey: historyTableKey,
      rowData: removedRow
    });

    await this.saveTable(historyTableKey, table);
    this._invalidateHistoryEngines(historyTableKey);
    return true;
  }

  /**
   * Save a manual pick override for an employee on a swap sheet
   */
  saveManualPick(swapTableKey, empName, currentItemNum, pickListNum, status = 'In Stock ✅', isPicked = false, deliveredDate = '') {
    if (!swapTableKey || !empName) return;
    const cleanSheet = String(swapTableKey).toLowerCase().trim();
    const cleanEmp = String(empName).toLowerCase().trim();
    const cleanItem = String(currentItemNum || '').toLowerCase().trim();
    const cleanPick = String(pickListNum || '').trim();
    const statusLower = String(status || '').toLowerCase();
    const isPickedBool = !statusLower.includes('delivered') && Boolean(isPicked || statusLower.includes('ready for delivery'));

    if (!this.snapshot) this.snapshot = { tables: {}, configs: {} };
    if (!this.snapshot.manualPicks) this.snapshot.manualPicks = {};
    if (!this.snapshot.manualPicks[cleanSheet]) this.snapshot.manualPicks[cleanSheet] = {};

    let localRegistry = {};
    try {
      const stored = localStorage.getItem('sa_manual_picks');
      if (stored) localRegistry = JSON.parse(stored);
    } catch { /* ignore */ }
    if (!localRegistry[cleanSheet]) localRegistry[cleanSheet] = {};

    const compositeKey = `${cleanEmp}|${cleanItem}`;
    if (!cleanPick || cleanPick === '—' || cleanPick === '-') {
      delete this.snapshot.manualPicks[cleanSheet][compositeKey];
      delete localRegistry[cleanSheet][compositeKey];
      const existingSimple = this.snapshot.manualPicks[cleanSheet][cleanEmp];
      if (existingSimple && String(existingSimple.currentItemNum || '').toLowerCase().trim() === cleanItem) {
        delete this.snapshot.manualPicks[cleanSheet][cleanEmp];
        delete localRegistry[cleanSheet][cleanEmp];
      }
    } else {
      const entry = {
        pickListNum: cleanPick,
        status: status,
        currentItemNum: currentItemNum,
        empName: empName,
        isPicked: isPickedBool,
        deliveredDate: deliveredDate || '',
        timestamp: new Date().toISOString()
      };
      this.snapshot.manualPicks[cleanSheet][compositeKey] = entry;
      localRegistry[cleanSheet][compositeKey] = entry;
      const existingSimple = this.snapshot.manualPicks[cleanSheet][cleanEmp];
      if (!existingSimple || String(existingSimple.currentItemNum || '').toLowerCase().trim() === cleanItem) {
        this.snapshot.manualPicks[cleanSheet][cleanEmp] = entry;
        localRegistry[cleanSheet][cleanEmp] = entry;
      } else {
        delete this.snapshot.manualPicks[cleanSheet][cleanEmp];
        delete localRegistry[cleanSheet][cleanEmp];
      }
    }

    try {
      localStorage.setItem('sa_manual_picks', JSON.stringify(localRegistry));
    } catch { /* ignore */ }
    this.schedulePersistSnapshot(this.snapshot, 1000);
  }

  /**
   * Get all manual pick overrides for a given swap sheet
   */
  getManualPicks(swapTableKey) {
    const cleanSheet = String(swapTableKey || '').toLowerCase().trim();
    const res = {};
    
    // Read from localStorage first as primary persistent fallback
    try {
      const stored = localStorage.getItem('sa_manual_picks');
      if (stored) {
        const localRegistry = JSON.parse(stored);
        if (localRegistry && localRegistry[cleanSheet]) {
          Object.assign(res, localRegistry[cleanSheet]);
        }
      }
    } catch { /* ignore */ }

    // Merge in snapshot manualPicks
    if (this.snapshot && this.snapshot.manualPicks && this.snapshot.manualPicks[cleanSheet]) {
      Object.assign(res, this.snapshot.manualPicks[cleanSheet]);
    }
    return res;
  }

  /**
   * Clear a manual pick override
   */
  clearManualPick(swapTableKey, empName, currentItemNum) {
    this.saveManualPick(swapTableKey, empName, currentItemNum, '—');
  }

  async replaceSwapTable(tableKey, rawGrid, headers, rows) {
    if (!this.snapshot) this.snapshot = { tables: {}, configs: {} };
    if (!this.snapshot.tables) this.snapshot.tables = {};

    const sheetNameMap = {
      glove_swaps: 'Glove Swaps',
      sleeve_swaps: 'Sleeve Swaps',
      blanket_swaps: 'Blanket Swaps',
      mack_swaps: 'MACK Swaps',
      hv_tester_swaps: 'HV Tester Swaps',
      phasing_set_swaps: 'Phasing Set Swaps',
      aed_swaps: 'AED Swaps',
      ground_swaps: 'Ground Swaps',
      hot_stick_swaps: 'Hot Stick Swaps'
    };
    const name = sheetNameMap[tableKey] || tableKey;
    const prevTable = this.snapshot.tables[tableKey];
    let isUnchanged = false;
    if (prevTable && prevTable.rawGrid && Array.isArray(prevTable.rawGrid) && prevTable.rawGrid.length === rawGrid.length) {
      // Check if grid content matches
      isUnchanged = JSON.stringify(prevTable.rawGrid) === JSON.stringify(rawGrid);
    }

    this.snapshot.tables[tableKey] = {
      name: name,
      headers: headers,
      rawGrid: rawGrid,
      rows: rows,
      rowCount: rows.length,
      maxRows: rawGrid.length,
      maxCols: headers.length,
      _normalized: true,
      _headersNormalized: true
    };

    // Only queue REPLACE_SWAP_TABLE mutation if table content actually changed
    if (!isUnchanged) {
      await this.addMutation({
        action: 'REPLACE_SWAP_TABLE',
        sheetName: name,
        tableKey: tableKey,
        rawGrid: rawGrid
      });
    }

    await this.persistSnapshot(this.snapshot);
    this.notify();
    return this.snapshot.tables[tableKey];
  }

  async saveTable(tableKey, table) {
    if (!this.snapshot) this.snapshot = { tables: {}, configs: {} };
    if (!this.snapshot.tables) this.snapshot.tables = {};

    if (table) {
      this.normalizeTableData(table, tableKey);
      this.snapshot.tables[tableKey] = table;
    }
    await this.persistSnapshot(this.snapshot);

    const sheetName = (table && table.name) || this.getSheetNameForTableKey(tableKey) || tableKey;
    if (typeof this.addMutation === 'function') {
      await this.addMutation({
        action: 'REPLACE_TABLE_DATA',
        sheetName: sheetName,
        tableKey: tableKey,
        headers: (table && table.headers) || [],
        rows: (table && table.rows) || [],
        rawGrid: (table && table.rawGrid) || []
      });
    }

    if (window.syncEngine && typeof window.syncEngine.renderOutboxBadge === 'function') {
      window.syncEngine.renderOutboxBadge();
    }

    this.notify();
    return this.snapshot.tables[tableKey];
  }

  /**
   * Resolves a holder name to its canonical employee name using employeeResolver or employees table
   */
  getCanonicalEmployeeName(rawName) {
    if (!rawName) return '';
    const clean = String(rawName).trim();
    if (typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.getCanonicalName === 'function') {
      return window.employeeResolver.getCanonicalName(clean);
    }
    if (this._empAliasMap) {
      const lower = clean.toLowerCase();
      if (this._empAliasMap.has(lower)) return this._empAliasMap.get(lower);
    } else {
      this._buildEmpAliasMap();
      if (this._empAliasMap) {
        const lower = clean.toLowerCase();
        if (this._empAliasMap.has(lower)) return this._empAliasMap.get(lower);
      }
    }
    return clean;
  }

  /**
   * Checks if two names refer to the same employee or special status
   */
  areSameEmployee(nameA, nameB) {
    if (!nameA || !nameB) return false;
    const sA = String(nameA).trim().toLowerCase();
    const sB = String(nameB).trim().toLowerCase();
    if (sA === sB) return true;

    if (typeof window !== 'undefined' && window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function') {
      return window.employeeResolver.areSameEmployee(nameA, nameB);
    }

    const canA = this.getCanonicalEmployeeName(nameA).toLowerCase();
    const canB = this.getCanonicalEmployeeName(nameB).toLowerCase();
    if (canA && canB && canA === canB) return true;

    // Special statuses
    const shelfWords = ['on shelf', 'shelf', 'storage', 'in stock', 'unassigned'];
    if (shelfWords.includes(sA) && shelfWords.includes(sB)) return true;
    const testWords = ['in testing', 'testing', 'arnett', 'jm test', 'arnett / jm test', 'lab'];
    if (testWords.includes(sA) && testWords.includes(sB)) return true;
    const packedDeliv = ['packed for delivery', 'ready for delivery'];
    if (packedDeliv.includes(sA) && packedDeliv.includes(sB)) return true;
    const packedTest = ['packed for testing', 'ready for test'];
    if (packedTest.includes(sA) && packedTest.includes(sB)) return true;

    return false;
  }

  _buildEmpAliasMap() {
    this._empAliasMap = new Map();
    const empTable = this.getTable ? this.getTable('employees') : (this.snapshot && this.snapshot.tables ? this.snapshot.tables['employees'] : null);
    if (!empTable || !empTable.rows) return;

    empTable.rows.forEach(r => {
      const canonical = String(r['Employee Name'] || r['Name'] || Object.values(r)[0] || '').trim();
      if (!canonical) return;
      this._empAliasMap.set(canonical.toLowerCase(), canonical);

      let altNamesRaw = '';
      for (const [k, v] of Object.entries(r)) {
        if (/^(alt(ernat(e|ive))?(\s*names?)?|also\s*known\s*as|aka|aliases?)$/i.test(k.trim())) {
          altNamesRaw = String(v || '').trim();
          if (altNamesRaw) break;
        }
      }
      if (!altNamesRaw) {
        altNamesRaw = String(r['Alternate Names'] || r['Alternative names'] || r['Alternative Names'] || r['Aliases'] || r['Alt Names'] || '').trim();
      }
      if (altNamesRaw) {
        altNamesRaw.split(/[;,/]+/).forEach(alt => {
          const cleanAlt = alt.trim();
          if (cleanAlt) {
            this._empAliasMap.set(cleanAlt.toLowerCase(), canonical);
          }
        });
      }
    });
  }

  /**
   * Cleans duplicate history rows from an equipment history table (or for a specific item).
   * Two rows are duplicates if they have the same item identifier, date assigned, and assigned to holder.
   * Merges notes, preserves physical locations, re-indexes _rowIdx, rebuilds rawGrid, and queues REPLACE_TABLE_DATA.
   * @param {string} tableKey - e.g. 'gloves_history', 'sleeves_history', etc.
   * @param {string|number|null} [itemKey] - optional item identifier to limit cleanup to
   * @returns {Promise<{ removedCount: number, totalRemaining: number, tableKey: string }>}
   */
  async cleanDuplicateHistoryRows(tableKey, itemKey = null) {
    const table = this.getTable(tableKey);
    if (!table || !table.rows || table.rows.length === 0) {
      return { removedCount: 0, totalRemaining: 0, tableKey };
    }

    const cleanFilterItem = itemKey !== null && itemKey !== undefined ? String(itemKey).trim() : null;
    const isPureFilterNum = cleanFilterItem && /^\d+$/.test(cleanFilterItem);
    const filterNum = isPureFilterNum ? parseInt(cleanFilterItem, 10) : null;

    let itemColIdx = -1;
    let dateColIdx = -1;
    let assignedColIdx = -1;
    let locationColIdx = -1;
    let notesColIdx = -1;

    if (table.headers) {
      itemColIdx = table.headers.findIndex(h => /^(item(\s*#)?|serial(\s*#)?|glove|sleeve|blanket|mack|hv\s*tester|phasing|model)/i.test(String(h).trim()));
      dateColIdx = table.headers.findIndex(h => /^(date(\s*assigned)?|action\s*date|^date$)/i.test(String(h).trim()));
      assignedColIdx = table.headers.findIndex(h => /^(assigned\s*to|employee(\s*name)?|employee|holder)/i.test(String(h).trim()));
      locationColIdx = table.headers.findIndex(h => /^location$/i.test(String(h).trim()));
      notesColIdx = table.headers.findIndex(h => /^(notes?|comment)/i.test(String(h).trim()));
    }

    const itemColName = itemColIdx !== -1 && table.headers ? table.headers[itemColIdx] : 'Item #';
    const dateColName = dateColIdx !== -1 && table.headers ? table.headers[dateColIdx] : 'Date Assigned';
    const assignedColName = assignedColIdx !== -1 && table.headers ? table.headers[assignedColIdx] : 'Assigned To';
    const locColName = locationColIdx !== -1 && table.headers ? table.headers[locationColIdx] : 'Location';
    const notesColName = notesColIdx !== -1 && table.headers ? table.headers[notesColIdx] : 'Notes';

    const normalizeDateStr = (dStr) => {
      if (!dStr) return '';
      const s = String(dStr).trim();
      if (s.includes('/')) {
        const parts = s.split('/');
        if (parts.length === 3) {
          const m = parts[0].padStart(2, '0');
          const d = parts[1].padStart(2, '0');
          let y = parts[2];
          const yNum = parseInt(y, 10);
          if (yNum > 2100 && yNum >= 20200 && yNum <= 20300) y = String(Math.floor(yNum / 10));
          else if (yNum === 2032) y = '2022';
          else if (y.length === 2) y = '20' + y;
          return `${y}-${m}-${d}`;
        }
      } else if (s.includes('-')) {
        const parts = s.split('-');
        if (parts.length === 3) {
          let y = parts[0];
          const yNum = parseInt(y, 10);
          if (yNum > 2100 && yNum >= 20200 && yNum <= 20300) y = String(Math.floor(yNum / 10));
          else if (yNum === 2032) y = '2022';
          return `${y}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
        }
      }
      return s;
    };

    const normalizeItemStr = (val) => {
      const s = String(val || '').trim();
      if (/^\d+$/.test(s)) return String(parseInt(s, 10));
      return s.toLowerCase();
    };

    const parseRowTimestamp = (dStr) => {
      if (!dStr) return 0;
      const s = String(dStr).trim();
      if (s.includes('/')) {
        const parts = s.split('/');
        if (parts.length === 3) {
          const m = parseInt(parts[0], 10) - 1;
          const d = parseInt(parts[1], 10);
          let y = parseInt(parts[2], 10);
          if (y > 2100 && y >= 20200 && y <= 20300) y = Math.floor(y / 10);
          else if (y === 2032) y = 2022;
          else if (y < 100) y = y < 50 ? 2000 + y : 1900 + y;
          const dt = new Date(y, m, d, 12, 0, 0);
          return isNaN(dt.getTime()) ? 0 : dt.getTime();
        }
      }
      const dt = new Date(s);
      return isNaN(dt.getTime()) ? 0 : dt.getTime();
    };

    const seenGroups = new Map();
    let pass1Rows = [];
    let removedCount = 0;
    const nowBuffer = Date.now() + 86400000; // 1 day buffer for timezone differences

    for (let i = 0; i < table.rows.length; i++) {
      const row = table.rows[i];
      const rowItemRaw = String(row[itemColName] || row['Item #'] || row['Serial #'] || Object.values(row)[1] || Object.values(row)[0] || '').trim();
      const rowItemNorm = normalizeItemStr(rowItemRaw);

      // If filtering by a specific item, bypass other items without modification
      if (cleanFilterItem) {
        let isTarget = rowItemNorm === normalizeItemStr(cleanFilterItem);
        if (!isTarget && isPureFilterNum && /^\d+$/.test(rowItemRaw)) {
          isTarget = parseInt(rowItemRaw, 10) === filterNum;
        }
        if (!isTarget) {
          pass1Rows.push(row);
          continue;
        }
      }

      const dateRaw = String(row[dateColName] || row['Date Assigned'] || row['Date'] || '').trim();
      const rowTime = parseRowTimestamp(dateRaw);

      // 1. Guard: Purge future date anomalies (e.g. 10/29/2026 In Testing, 02/03/2027)
      if (rowTime > nowBuffer) {
        removedCount++;
        continue;
      }

      // Repair year typo in row if detected (e.g. 20026 -> 2026, 2032 -> 2022)
      if (dateRaw.includes('20026') || dateRaw.includes('2032')) {
        const repairedDate = dateRaw.replace('20026', '2026').replace('2032', '2022');
        row[dateColName] = repairedDate;
        if (row['Date Assigned']) row['Date Assigned'] = repairedDate;
      }

      const dateNorm = normalizeDateStr(String(row[dateColName] || row['Date Assigned'] || '').trim());
      const assignedRaw = String(row[assignedColName] || row['Assigned To'] || '').trim();
      const canonicalAssigned = this.getCanonicalEmployeeName(assignedRaw).toLowerCase();

      // Key consists of Item + Normalized Date + Canonical Assigned To holder
      const dedupKey = `${rowItemNorm}::${dateNorm}::${canonicalAssigned}`;

      if (seenGroups.has(dedupKey)) {
        removedCount++;
        const masterRow = seenGroups.get(dedupKey);

        // Prefer active assigned name or canonical name if master currently has alias
        const curAssigned = String(row[assignedColName] || row['Assigned To'] || '').trim();
        const masterAssigned = String(masterRow[assignedColName] || masterRow['Assigned To'] || '').trim();
        if (curAssigned && masterAssigned && curAssigned.toLowerCase() === canonicalAssigned && masterAssigned.toLowerCase() !== canonicalAssigned) {
          masterRow[assignedColName] = curAssigned;
          if (masterRow['Assigned To']) masterRow['Assigned To'] = curAssigned;
        }

        // Merge Notes
        const masterNotes = String(masterRow[notesColName] || masterRow['Notes'] || '').trim();
        const dupNotes = String(row[notesColName] || row['Notes'] || '').trim();
        if (!masterNotes && dupNotes) {
          masterRow[notesColName] = dupNotes;
        } else if (masterNotes && dupNotes && masterNotes.toLowerCase() !== dupNotes.toLowerCase()) {
          if (!masterNotes.toLowerCase().includes(dupNotes.toLowerCase())) {
            masterRow[notesColName] = `${masterNotes} | ${dupNotes}`;
          }
        }

        // Merge Location
        const masterLoc = String(masterRow[locColName] || masterRow['Location'] || '').trim();
        const dupLoc = String(row[locColName] || row['Location'] || '').trim();
        const isShelfOrNew = canonicalAssigned.includes('shelf') || canonicalAssigned.includes('storage') || canonicalAssigned.includes('new purchase');

        if (isShelfOrNew) {
          // For shelf items / new purchases, physical shop/warehouse (Helena) is ALWAYS correct, NEVER truck
          if (masterLoc.toLowerCase().includes('truck') && dupLoc && !dupLoc.toLowerCase().includes('truck')) {
            masterRow[locColName] = dupLoc;
            if (masterRow['Location']) masterRow['Location'] = dupLoc;
          } else if (masterLoc.toLowerCase().includes('truck')) {
            masterRow[locColName] = 'Helena';
            if (masterRow['Location']) masterRow['Location'] = 'Helena';
          }
        } else {
          // For non-shelf, prefer specific physical city over default 'Helena' or empty, but NEVER prefer a truck over a physical city
          const isDupTruck = dupLoc.toLowerCase().includes('truck');
          const isMasterTruck = masterLoc.toLowerCase().includes('truck');
          if (isMasterTruck && dupLoc && !isDupTruck) {
            masterRow[locColName] = dupLoc;
            if (masterRow['Location']) masterRow['Location'] = dupLoc;
          } else if ((!masterLoc || masterLoc.toLowerCase() === 'helena') && dupLoc && dupLoc.toLowerCase() !== 'helena' && !isDupTruck) {
            masterRow[locColName] = dupLoc;
            if (masterRow['Location']) masterRow['Location'] = dupLoc;
          }
        }

        // Merge other attributes if missing in master
        for (const [k, v] of Object.entries(row)) {
          if (v !== undefined && v !== null && String(v).trim() !== '') {
            if (masterRow[k] === undefined || masterRow[k] === null || String(masterRow[k]).trim() === '') {
              masterRow[k] = v;
            }
          }
        }
      } else {
        // Normalize location for shelf / new purchase records so truck is never recorded as a shelf location
        if (canonicalAssigned.includes('shelf') || canonicalAssigned.includes('storage') || canonicalAssigned.includes('new purchase')) {
          const curLoc = String(row[locColName] || row['Location'] || '').trim();
          if (curLoc.toLowerCase().includes('truck')) {
            row[locColName] = 'Helena';
            if (row['Location']) row['Location'] = 'Helena';
          }
        }
        seenGroups.set(dedupKey, row);
        pass1Rows.push(row);
      }
    }

    // 2. Consecutive same-holder collapse
    // Group remaining rows by item, sort chronologically, and merge back-to-back duplicate states
    const itemRowGroups = new Map();
    const otherRows = [];

    pass1Rows.forEach(row => {
      const rowItemRaw = String(row[itemColName] || row['Item #'] || row['Serial #'] || Object.values(row)[1] || Object.values(row)[0] || '').trim();
      const rowItemNorm = normalizeItemStr(rowItemRaw);
      if (cleanFilterItem && rowItemNorm !== normalizeItemStr(cleanFilterItem)) {
        otherRows.push(row);
        return;
      }
      if (!itemRowGroups.has(rowItemNorm)) itemRowGroups.set(rowItemNorm, []);
      itemRowGroups.get(rowItemNorm).push(row);
    });

    const cleanedRows = [...otherRows];

    itemRowGroups.forEach((groupRows) => {
      const statePrecedence = {
        'new_purchase': 1, 'new': 1,
        'on shelf': 2, 'shelf': 2, 'storage': 2, 'in stock': 2,
        'packed for delivery': 3,
        'field': 4,
        'packed for testing': 5,
        'in testing': 6, 'testing': 6,
        'lost': 7,
        'failed rubber': 8, 'destroyed': 8
      };

      const getRank = (assigned) => {
        const a = String(assigned || '').toLowerCase().trim();
        if (statePrecedence[a] !== undefined) return statePrecedence[a];
        if (a.includes('brand new') || a.includes('new purchase') || a === 'brand new (on shelf)' || a === 'on shelf (new purchase)') return 1;
        if (a.includes('fail') || a.includes('destroy')) return 8;
        if (a.includes('lost')) return 7;
        if (a.includes('test')) return 6;
        if (a.includes('packed') && a.includes('test')) return 5;
        if (a.includes('packed') && a.includes('deliv')) return 3;
        if (a.includes('shelf') || a.includes('stock') || a.includes('stor')) return 2;
        return 4; // Field assignment to employee
      };

      // Find active inventory item state if available
      const activeTableKey = tableKey.replace('_history', '');
      const activeTable = this.getTable ? this.getTable(activeTableKey) : null;
      let activeItemRow = null;
      if (activeTable && activeTable.rows) {
        const sampleRow = groupRows[0] || {};
        const itmKey = String(sampleRow[itemColName] || sampleRow['Item #'] || sampleRow['Serial #'] || Object.values(sampleRow)[1] || Object.values(sampleRow)[0] || '').trim();
        const itmNorm = normalizeItemStr(itmKey);
        activeItemRow = activeTable.rows.find(ar => {
          const aNum = String(ar['Item #'] || ar['Model'] || ar['Serial #'] || ar['Glove'] || ar['Sleeve'] || ar['Blanket'] || ar['MACK'] || Object.values(ar)[1] || Object.values(ar)[0] || '').trim();
          return normalizeItemStr(aNum) === itmNorm;
        });
      }
      const isActiveShelf = activeItemRow && (
        String(activeItemRow['Assigned To'] || '').toLowerCase().includes('shelf') ||
        String(activeItemRow['Status'] || '').toLowerCase().includes('shelf')
      );

      if (groupRows.length <= 1) {
        if (groupRows.length === 1) {
          const singleRow = groupRows[0];
          const aVal = String(singleRow[assignedColName] || singleRow['Assigned To'] || '').trim();
          const isShelfOrNew = aVal.toLowerCase().includes('shelf') || aVal.toLowerCase().includes('storage') || aVal.toLowerCase().includes('new purchase');
          if (isShelfOrNew) {
            const loc = String(singleRow[locColName] || singleRow['Location'] || '').trim();
            if (loc.toLowerCase().includes('truck')) {
              singleRow[locColName] = 'Helena';
              if (singleRow['Location']) singleRow['Location'] = 'Helena';
            }
          }
        }
        cleanedRows.push(...groupRows);
        return;
      }

      // 1. Identify dates where active employee field assignments exist
      const empAssignmentDates = new Set();
      groupRows.forEach(r => {
        const aVal = r[assignedColName] || r['Assigned To'] || '';
        if (getRank(aVal) === 4) {
          const dStr = normalizeDateStr(r[dateColName] || r['Date Assigned'] || r['Date'] || Object.values(r)[0]);
          if (dStr) empAssignmentDates.add(dStr);
        }
      });

      // 2. Discard 0-day intermediate shelf records on dates where an employee assignment occurred.
      // Note: On Shelf to Packed For Delivery is an acceptable progression and is NEVER discarded.
      const noIntermediateShelf = groupRows.filter((r, idx) => {
        const aVal = r[assignedColName] || r['Assigned To'] || '';
        const rank = getRank(aVal);
        const dStr = normalizeDateStr(r[dateColName] || r['Date Assigned'] || r['Date'] || Object.values(r)[0]);

        if (idx > 0 && rank === 2 && dStr && empAssignmentDates.has(dStr)) {
          removedCount++;
          return false;
        }

        return true;
      });

      // 3. Sort chronologically ascending, tie-breaking by canonical lifecycle state rank
      noIntermediateShelf.sort((a, b) => {
        const tA = parseRowTimestamp(a[dateColName] || a['Date Assigned'] || a['Date'] || Object.values(a)[0]);
        const tB = parseRowTimestamp(b[dateColName] || b['Date Assigned'] || b['Date'] || Object.values(b)[0]);
        if (tA !== tB) return tA - tB;
        return getRank(a[assignedColName] || a['Assigned To']) - getRank(b[assignedColName] || b['Assigned To']);
      });

      // 4. Consecutive same-holder collapse
      const collapsed = [];
      for (let g = 0; g < noIntermediateShelf.length; g++) {
        const cur = noIntermediateShelf[g];
        const curAssigned = String(cur[assignedColName] || cur['Assigned To'] || '').trim().toLowerCase();
        
        if (collapsed.length > 0) {
          const prev = collapsed[collapsed.length - 1];
          const prevAssigned = String(prev[assignedColName] || prev['Assigned To'] || '').trim().toLowerCase();
          const prevRank = getRank(prevAssigned);
          const curRank = getRank(curAssigned);

          const isSameHolder = this.areSameEmployee(curAssigned, prevAssigned);
          const isBothShelf = (prevRank === 1 || prevRank === 2) && (curRank === 1 || curRank === 2);

          if (isSameHolder || isBothShelf) {
            removedCount++;
            // If both are shelf and prior entry was tagged 'new purchase' but item had earlier milestones (g > 0), correct it to On Shelf
            if (isBothShelf && (prevAssigned.includes('new purchase') || prevAssigned.includes('brand new')) && g > 0) {
              prev[assignedColName] = 'On Shelf';
              if (prev['Assigned To']) prev['Assigned To'] = 'On Shelf';
              const pN = String(prev[notesColName] || prev['Notes'] || '').trim().toLowerCase();
              if (pN === 'new' || pN === 'initial purchase (on shelf)') {
                prev[notesColName] = 'Returned to Shelf';
                if (prev['Notes']) prev['Notes'] = 'Returned to Shelf';
              }
            }

            // Update prev to the later date and merge notes & location
            const curDate = cur[dateColName] || cur['Date Assigned'] || '';
            if (curDate) {
              prev[dateColName] = curDate;
              if (prev['Date Assigned']) prev['Date Assigned'] = curDate;
            }

            // Update assignedTo to the latest assignment spelling if matching
            const origCur = String(cur[assignedColName] || cur['Assigned To'] || '').trim();
            if (origCur && String(prev[assignedColName] || prev['Assigned To'] || '').trim() !== origCur) {
              prev[assignedColName] = origCur;
              if (prev['Assigned To']) prev['Assigned To'] = origCur;
            }

            const pNotes = String(prev[notesColName] || prev['Notes'] || '').trim();
            const cNotes = String(cur[notesColName] || cur['Notes'] || '').trim();
            if (!pNotes && cNotes) {
              prev[notesColName] = cNotes;
              if (prev['Notes']) prev['Notes'] = cNotes;
            } else if (pNotes && cNotes && !pNotes.toLowerCase().includes(cNotes.toLowerCase())) {
              const combined = `${pNotes} | ${cNotes}`;
              prev[notesColName] = combined;
              if (prev['Notes']) prev['Notes'] = combined;
            }

            const pLoc = String(prev[locColName] || prev['Location'] || '').trim();
            const cLoc = String(cur[locColName] || cur['Location'] || '').trim();
            const isPrevShelf = prevAssigned.includes('shelf') || prevAssigned.includes('storage') || prevAssigned.includes('new purchase');

            if (isPrevShelf) {
              if (pLoc.toLowerCase().includes('truck') && cLoc && !cLoc.toLowerCase().includes('truck')) {
                prev[locColName] = cLoc;
                if (prev['Location']) prev['Location'] = cLoc;
              } else if (pLoc.toLowerCase().includes('truck')) {
                prev[locColName] = 'Helena';
                if (prev['Location']) prev['Location'] = 'Helena';
              }
            } else {
              const isCTruck = cLoc.toLowerCase().includes('truck');
              const isPTruck = pLoc.toLowerCase().includes('truck');
              if (isPTruck && cLoc && !isCTruck) {
                prev[locColName] = cLoc;
                if (prev['Location']) prev['Location'] = cLoc;
              } else if ((!pLoc || pLoc.toLowerCase() === 'helena') && cLoc && cLoc.toLowerCase() !== 'helena' && !isCTruck) {
                prev[locColName] = cLoc;
                if (prev['Location']) prev['Location'] = cLoc;
              }
            }
            continue; // Collapsed!
          }
        }
        collapsed.push(cur);
      }
      cleanedRows.push(...collapsed);
    });

    if (removedCount > 0) {
      table.rows = cleanedRows;
      table.rowCount = cleanedRows.length;

      // Re-index _rowIdx for all remaining rows
      table.rows.forEach((r, idx) => {
        r._rowIdx = idx + 2;
      });

      // Rebuild rawGrid to ensure 100% sync
      if (table.headers) {
        table.rawGrid = [
          [...table.headers],
          ...table.rows.map(r => table.headers.map(h => r[h] !== undefined && r[h] !== null ? r[h] : ''))
        ];
        table.maxRows = table.rawGrid.length;
      }

      await this.saveTable(tableKey, table);
      this._invalidateHistoryEngines(tableKey);

      // Queue REPLACE_TABLE_DATA mutation so Google Sheets receives the deduplicated table on Sync & Save
      await this.addMutation({
        action: 'REPLACE_TABLE_DATA',
        sheetName: table.name || this.getSheetNameForTableKey(tableKey) || tableKey,
        tableKey: tableKey,
        headers: [...table.headers],
        rows: table.rows.map(r => ({ ...r })),
        rawGrid: table.rawGrid
      });
    }

    return { removedCount, totalRemaining: table.rows.length, tableKey };
  }

  /**
   * Cleans duplicate history rows across all equipment history tables in a single batch.
   * @returns {Promise<{ totalRemoved: number, tableBreakdown: Record<string, number> }>}
   */
  async cleanAllHistoryDuplicates() {
    const historyTables = [
      'gloves_history',
      'sleeves_history',
      'blankets_history',
      'macks_history',
      'hv_testers_history',
      'phasing_sets_history',
      'aed_history',
      'grounds_history',
      'hot_sticks_history'
    ];

    let totalRemoved = 0;
    const tableBreakdown = {};

    for (const key of historyTables) {
      if (this.getTable(key)) {
        const res = await this.cleanDuplicateHistoryRows(key);
        if (res.removedCount > 0) {
          tableBreakdown[key] = res.removedCount;
          totalRemoved += res.removedCount;
        }
      }
    }

    return { totalRemoved, tableBreakdown };
  }

  async addMutation(mutation) {
    if (!mutation) return null;

    // Normalize property aliases for full cross-system compatibility
    if (!mutation.action && mutation.type) mutation.action = mutation.type;
    if (!mutation.sheetName && mutation.sheet) mutation.sheetName = mutation.sheet;
    if (!mutation.tableKey && mutation.sheetName) mutation.tableKey = this.getTableKeyForSheet(mutation.sheetName);
    if (!mutation.rowData && mutation.data) mutation.rowData = mutation.data;
    if (!mutation.rows && Array.isArray(mutation.data)) mutation.rows = mutation.data;

    // Hard Guard: Disallow adding mutations in View Only mode
    const isViewOnly = (typeof window !== 'undefined' && window.currentRoleMode === 'view_only') ||
                       (typeof document !== 'undefined' && document.body && document.body.classList && typeof document.body.classList.contains === 'function' && (document.body.classList.contains('view-only-mode') || document.body.classList.contains('inspector-mode')));
    if (isViewOnly) {
      console.warn('⚠️ Manual edit blocked: Safety Assistant is currently in View Only mode.', mutation);
      return null;
    }

    // Discard redundant cell edits where oldValue === value
    if (mutation.action === 'UPDATE_CELL') {
      const normOld = (mutation.oldValue === undefined || mutation.oldValue === null) ? '' : String(mutation.oldValue).trim();
      const normNew = (mutation.value === undefined || mutation.value === null) ? '' : String(mutation.value).trim();
      if (normOld === normNew) {
        return null;
      }

      // If oldValue was not specified, verify against current cell value in local snapshot
      if (mutation.oldValue === undefined && mutation.sheetName && mutation.row && mutation.col) {
        const tableKey = this.getTableKeyForSheet(mutation.sheetName);
        const tbl = tableKey ? this.getTable(tableKey) : null;
        if (tbl && tbl.rawGrid && tbl.rawGrid[mutation.row - 1]) {
          const curCellVal = String(tbl.rawGrid[mutation.row - 1][mutation.col - 1] || '').trim();
          if (curCellVal === normNew) {
            return null; // Cell already contains this value
          }
        }
      }
    }

      // Coalesce / update existing pending cell edit in outbox if present
    if (mutation.action === 'UPDATE_CELL') {
      const existingIdx = this.outbox.findIndex(m => 
        m.action === 'UPDATE_CELL' &&
        m.sheetName === mutation.sheetName &&
        m.row === mutation.row &&
        m.col === mutation.col
      );
      if (existingIdx !== -1) {
        this.outbox[existingIdx].value = mutation.value;
        this.outbox[existingIdx].timestamp = new Date().toISOString();
        await this.applyLocalMutation(mutation);
        if (window.desktopAPI) {
          await window.desktopAPI.saveLocalOutbox(this.outbox);
        } else {
          try { localStorage.setItem('sa_outbox', JSON.stringify(this.outbox)); } catch { /* ignore */ }
        }
        this.schedulePersistSnapshot(this.snapshot, 600);
        this.notify();
        return this.outbox[existingIdx];
      }
    }

    // Coalesce full-table replacements for the same sheet/tableKey
    if (mutation.action === 'REPLACE_SWAP_TABLE' || mutation.action === 'REPLACE_TABLE_DATA' || mutation.action === 'SYNC_FULL_TABLE') {
      const existingIdx = this.outbox.findIndex(m => 
        (m.action === 'REPLACE_SWAP_TABLE' || m.action === 'REPLACE_TABLE_DATA' || m.action === 'SYNC_FULL_TABLE') &&
        (m.sheetName === mutation.sheetName || (m.tableKey && mutation.tableKey && m.tableKey === mutation.tableKey))
      );
      if (existingIdx !== -1) {
        this.outbox[existingIdx] = {
          ...this.outbox[existingIdx],
          ...mutation,
          timestamp: new Date().toISOString()
        };
        await this.applyLocalMutation(mutation);
        if (window.desktopAPI) {
          await window.desktopAPI.saveLocalOutbox(this.outbox);
        } else {
          try { localStorage.setItem('sa_outbox', JSON.stringify(this.outbox)); } catch { /* ignore */ }
        }
        this.schedulePersistSnapshot(this.snapshot, 600);
        this.notify();
        return this.outbox[existingIdx];
      }
    }

    // Coalesce config mutations (SAVE_PLANNED_TRIPS, SAVE_MANUAL_TASKS, SET_HOLIDAYS, SET_TRIP_SCHEDULE, SAVE_CERT_PHOTOS, SAVE_FLOATING_HOLIDAY_ASSIGNMENTS)
    if (mutation.action === 'SAVE_PLANNED_TRIPS' || mutation.action === 'SAVE_MANUAL_TASKS' || mutation.action === 'SET_HOLIDAYS' || mutation.action === 'SET_TRIP_SCHEDULE' || mutation.action === 'SAVE_CERT_PHOTOS' || mutation.action === 'SAVE_FLOATING_HOLIDAY_ASSIGNMENTS') {
      const existingIdx = this.outbox.findIndex(m => m.action === mutation.action);
      if (existingIdx !== -1) {
        this.outbox[existingIdx] = {
          ...this.outbox[existingIdx],
          ...mutation,
          timestamp: new Date().toISOString()
        };
        await this.applyLocalMutation(mutation);
        if (window.desktopAPI) {
          await window.desktopAPI.saveLocalOutbox(this.outbox);
        } else {
          try { localStorage.setItem('sa_outbox', JSON.stringify(this.outbox)); } catch { /* ignore */ }
        }
        this.schedulePersistSnapshot(this.snapshot, 600);
        this.notify();
        return this.outbox[existingIdx];
      }
    }

    const mutRecord = {
      id: 'mut_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      timestamp: new Date().toISOString(),
      ...mutation
    };

    this.outbox.push(mutRecord);

    // Apply mutation optimistically to local in-memory snapshot
    await this.applyLocalMutation(mutation);

    if (window.desktopAPI) {
      await window.desktopAPI.saveLocalOutbox(this.outbox);
    } else {
      try { localStorage.setItem('sa_outbox', JSON.stringify(this.outbox)); } catch { /* ignore */ }
    }
    this.schedulePersistSnapshot(this.snapshot, 600);

    this.notify();
    return mutRecord;
  }

  _resolveMutationTable(mut) {
    if (!mut || !this.snapshot || !this.snapshot.tables) return null;
    const sheetLower = String(mut.sheetName || '').trim().toLowerCase();
    if (mut.tableKey && this.snapshot.tables[mut.tableKey]) {
      return this.snapshot.tables[mut.tableKey];
    }
    const mappedKey = mut.sheetName ? this.getTableKeyForSheet(mut.sheetName) : null;
    if (mappedKey && this.snapshot.tables[mappedKey]) {
      return this.snapshot.tables[mappedKey];
    }
    if (mut.sheetName && this.snapshot.tables[mut.sheetName]) {
      return this.snapshot.tables[mut.sheetName];
    }
    if (sheetLower) {
      return Object.values(this.snapshot.tables).find(t => t && t.name && String(t.name).trim().toLowerCase() === sheetLower) || null;
    }
    return null;
  }

  _extractPrimaryKeyFromRow(rowObj, sheetNameLower = '') {
    if (!rowObj || typeof rowObj !== 'object') return '';
    return String(
      rowObj['HVT #'] || rowObj['HV Tester'] || rowObj['Phasing Set'] || rowObj['Phasing Set #'] ||
      rowObj['PS #'] || rowObj['AED #'] || rowObj['Glove'] || rowObj['Sleeve'] || rowObj['Blanket'] ||
      rowObj['MACK'] || rowObj['Item #'] || rowObj['Item'] || (sheetNameLower.includes('ground') ? rowObj['Serial #'] : '') ||
      rowObj['Employee Name'] || rowObj['Name'] || rowObj['Employee'] ||
      rowObj['Job Number'] || rowObj['Job #'] || rowObj['PO Number'] || rowObj['PO #'] ||
      rowObj['Location'] || rowObj['City'] || rowObj['Config Key'] ||
      Object.values(rowObj)[0] || ''
    ).trim();
  }

  _findMutationTargetRow(table, mut, fieldsObj = null) {
    if (!table || !Array.isArray(table.rows)) return null;
    const sheetNameLower = String((mut && mut.sheetName) || table.name || '').toLowerCase();
    const isPrimaryKeyedTracking = sheetNameLower === 'job tracking' || sheetNameLower === 'job_tracking';
    const isMultiItemTable = !isPrimaryKeyedTracking && (
      sheetNameLower.includes('history') || sheetNameLower.includes('log') ||
      sheetNameLower.includes('swaps') || sheetNameLower.includes('tracking') ||
      sheetNameLower.includes('training') || sheetNameLower.includes('compliance') ||
      sheetNameLower.includes('certs')
    );
    const idSource = (mut && (mut.itemIdentifier || mut.employeeName || mut.jobNumber || mut.keyValue)) ||
      (fieldsObj ? this._extractPrimaryKeyFromRow(fieldsObj, sheetNameLower) : '');
    const idClean = String(idSource || '').trim().toLowerCase();
    const numericRow = (mut && typeof mut.row === 'number' && mut.row >= 2) ? mut.row : null;

    if (numericRow) {
      const candidate = table.rows.find(r => r._rowIdx === numericRow) || table.rows[numericRow - 2] || null;
      if (candidate) {
        if (!idClean || isMultiItemTable) return candidate;
        const pk = this._extractPrimaryKeyFromRow(candidate, sheetNameLower).toLowerCase();
        const altName = String(candidate['Employee Name'] || candidate['Name'] || candidate['Job Number'] || candidate['PO Number'] || candidate['Item #'] || candidate['Serial #'] || '').trim().toLowerCase();
        if (pk === idClean || altName === idClean) return candidate;
      }
    }

    if (idClean && (!isMultiItemTable || !numericRow)) {
      let found = table.rows.find(r => this._extractPrimaryKeyFromRow(r, sheetNameLower).toLowerCase() === idClean);
      if (found) return found;
      found = table.rows.find(r => {
        for (const k in r) {
          const kl = k.toLowerCase();
          const isNonGroundsSerial = !sheetNameLower.includes('ground') && kl.includes('serial');
          if (!isNonGroundsSerial && (kl.includes('item') || kl.includes('serial') || kl.includes('glove') || kl.includes('sleeve') || kl.includes('blanket') || kl.includes('mack') || kl.includes('employee') || kl.includes('name') || kl.includes('job') || kl === 'po number' || kl === 'po #' || (sheetNameLower === 'locations' && (kl === 'location' || kl === 'city')))) {
            if (String(r[k] || '').trim().toLowerCase() === idClean) return true;
          }
        }
        return false;
      });
      if (found) return found;
    }

    if (numericRow) {
      return table.rows.find(r => r._rowIdx === numericRow) || table.rows[numericRow - 2] || null;
    }
    return null;
  }

  _syncFlatRowIndices(table) {
    if (!table || !Array.isArray(table.rows) || !Array.isArray(table.rawGrid)) return;
    if (table.rawGrid.length === table.rows.length + 1) {
      table.rows.forEach((r, idx) => {
        if (r && typeof r === 'object') r._rowIdx = idx + 2;
      });
    }
  }

  async applyLocalMutation(mut) {
    if (!this.snapshot) return;

    // Config mutations
    const syncConfigsState = () => {
      this.unpackSnapshotToLocalState(this.snapshot);
      this._lastSyncedStateSignature = this._computeSyncedStateSignature(this.snapshot);
    };
    if (mut.action === 'SAVE_PLANNED_TRIPS') {
      if (!this.snapshot.configs) this.snapshot.configs = {};
      this.snapshot.configs.plannedTrips = mut.trips;
      syncConfigsState();
      return;
    }
    if (mut.action === 'SAVE_MANUAL_TASKS') {
      if (!this.snapshot.configs) this.snapshot.configs = {};
      this.snapshot.configs.manual_tasks = mut.manual_tasks;
      syncConfigsState();
      return;
    }
    if (mut.action === 'SAVE_CERT_PHOTOS') {
      if (!this.snapshot.configs) this.snapshot.configs = {};
      this.snapshot.configs.cert_photos = mut.cert_photos;
      syncConfigsState();
      return;
    }
    if (mut.action === 'SAVE_SCHEDULED_SWAPS') {
      if (!this.snapshot.configs) this.snapshot.configs = {};
      this.snapshot.configs.scheduled_swaps = mut.scheduled_swaps;
      syncConfigsState();
      return;
    }
    if (mut.action === 'SET_HOLIDAYS') {
      if (!this.snapshot.configs) this.snapshot.configs = {};
      this.snapshot.configs.holidays = mut.holidays;
      syncConfigsState();
      return;
    }
    if (mut.action === 'SAVE_FLOATING_HOLIDAY_ASSIGNMENTS') {
      if (!this.snapshot.configs) this.snapshot.configs = {};
      this.snapshot.configs.floating_holiday_assignments = mut.assignments;
      syncConfigsState();
      return;
    }
    if (mut.action === 'SET_TRIP_SCHEDULE') {
      if (!this.snapshot.configs) this.snapshot.configs = {};
      if (mut.schedule !== undefined) {
        this.snapshot.configs.workSchedule = mut.schedule;
      }
      if (mut.trips !== undefined && typeof mut.trips === 'object') {
        this.snapshot.configs.plannedTrips = mut.trips;
      }
      syncConfigsState();
      return;
    }

    if (!this.snapshot.tables) return;

    const addMonths = (dateStr, months) => {
      if (!dateStr) return '';
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return '';
      d.setMonth(d.getMonth() + months);
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const yyyy = d.getFullYear();
      return `${mm}/${dd}/${yyyy}`;
    };

    // Direct cell edit
    if (mut.action === 'UPDATE_CELL') {
      const table = Object.values(this.snapshot.tables).find(t => (t.name && t.name.toLowerCase() === String(mut.sheetName || '').toLowerCase())) || this.snapshot.tables[this.getTableKeyForSheet(mut.sheetName)] || this.snapshot.tables[mut.sheetName];
      const sheetNameLower = (mut.sheetName || '').toLowerCase();

      // 1. If edit is on a Swap Sheet (Glove Swaps, Sleeve Swaps, Blanket Swaps, MACK Swaps)
      if (sheetNameLower.includes('swaps') && table && table.rawGrid) {
        const rowIdx = mut.row - 1;
        const colIdx = mut.col - 1;
        if (table.rawGrid[rowIdx]) {
          table.rawGrid[rowIdx][colIdx] = mut.value;

          // Find the subheader row to get column positions dynamically
          let colPick = -1;
          let colStat = -1;
          let colPickList = -1;

          for (let r = 0; r < Math.min(table.rawGrid.length, 10); r++) {
            const subRow = table.rawGrid[r];
            if (subRow && (subRow[0] === 'Employee' || (subRow[1] && String(subRow[1]).includes('Current')) || (subRow[3] && String(subRow[3]).includes('Current')))) {
              subRow.forEach((cVal, ci) => {
                const s = String(cVal || '').toLowerCase().trim();
                if (s === 'picked' && colPick === -1) colPick = ci;
                else if (s === 'status' && colStat === -1) colStat = ci;
                else if (s.includes('pick list') && colPickList === -1) colPickList = ci;
              });
              break;
            }
          }

          // Fallbacks for standard swap sheets (A=0:Emp, B=1:Current, C=2:Size, D=3:Date, E=4:ChangeOut, F=5:Days, G=6:PickList, H=7:Status, I=8:Picked, J=9:DateChanged)
          if (colPick === -1) colPick = 8;
          if (colStat === -1) colStat = 7;
          if (colPickList === -1) colPickList = 6;

          const headerLower = String(mut.header || '').toLowerCase();
          const isPickedCol = headerLower.includes('picked') || colIdx === colPick;

          const isDateChangedCol = headerLower.includes('changed') || colIdx === 9;

          if (isPickedCol) {
          const empName = String(table.rawGrid[rowIdx][0] || '').trim();
          const oldItemNum = String(table.rawGrid[rowIdx][1] || '').trim();
          const pickItemNum = String(table.rawGrid[rowIdx][colPickList] || '').trim();
          const daysLeft = String(table.rawGrid[rowIdx][5] || '').trim().toUpperCase();

          const isPrevEmpRow = (daysLeft === 'PREV EMP' || daysLeft.includes('PREV'));
          const isLostRow = (daysLeft === 'LOST-LOCATE');

          // Find matching inventory table (gloves, sleeves, blankets, macks)
          let invTableKey = 'gloves';
          if (sheetNameLower.includes('sleeve')) invTableKey = 'sleeves';
          else if (sheetNameLower.includes('blanket')) invTableKey = 'blankets';
          else if (sheetNameLower.includes('mack')) invTableKey = 'macks';
          const invTable = this.snapshot.tables[invTableKey];

          if (isPickedCol) {
            const isChecked = (mut.value === true || mut.value === 'TRUE' || mut.value === 'true');

            if (isPrevEmpRow) {
              // PREVIOUS EMPLOYEE ROW PICKED
              if (colStat !== -1) {
                table.rawGrid[rowIdx][colStat] = isChecked ? 'Ready For Test' : 'Return to Shelf';
              }
              if (invTable && invTable.rows && oldItemNum && oldItemNum !== '—' && oldItemNum !== '-') {
                const oldRow = invTable.rows.find(r => {
                  const itemKeys = Object.keys(r);
                  const firstKey = itemKeys[0] || 'Item #';
                  const iNum = String(r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['ESL ID'] || r['Serial #'] || r[firstKey] || '').trim();
                  const esl = String(r['ESL ID'] || '').trim();
                  return iNum === oldItemNum || esl === oldItemNum;
                });
                if (oldRow) {
                  if (isChecked) {
                    oldRow['Location'] = "Cody's Truck";
                    oldRow['Status'] = 'Ready For Test';
                    oldRow['Assigned To'] = 'Packed For Testing';
                    oldRow['Picked For'] = '';
                  } else {
                    oldRow['Location'] = 'Previous Employee';
                    oldRow['Status'] = 'Assigned';
                    oldRow['Assigned To'] = empName;
                    oldRow['Picked For'] = '';
                  }
                }
              }
            } else if (isLostRow) {
              if (colStat !== -1) {
                table.rawGrid[rowIdx][colStat] = 'Locate Item 🔍';
              }
            } else {
              // STANDARD SWAP OR CLASS RECLAIM
              if (colStat !== -1) {
                table.rawGrid[rowIdx][colStat] = isChecked ? 'Ready For Delivery 🚚' : 'In Stock ✅';
              }

              if (invTable && invTable.rows && pickItemNum && pickItemNum !== '—' && pickItemNum !== '-') {
                const invRow = invTable.rows.find(r => {
                  const itemKeys = Object.keys(r);
                  const firstKey = itemKeys[0] || 'Item #';
                  const iNum = String(r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['ESL ID'] || r['Serial #'] || r[firstKey] || '').trim();
                  const esl = String(r['ESL ID'] || '').trim();
                  return iNum === pickItemNum || esl === pickItemNum;
                });

                if (invRow) {
                  const now = new Date();
                  const mm = String(now.getMonth() + 1).padStart(2, '0');
                  const dd = String(now.getDate()).padStart(2, '0');
                  const yyyy = now.getFullYear();
                  const todayFormatted = `${mm}/${dd}/${yyyy}`;
                  const todayIso = `${yyyy}-${mm}-${dd}`;

                  if (isChecked) {
                    invRow['Location'] = "Cody's Truck";
                    invRow['Status'] = 'Ready For Delivery';
                    invRow['Assigned To'] = 'Packed For Delivery';
                    invRow['Date Assigned'] = todayFormatted;
                    invRow['Picked For'] = `${empName} Picked On ${todayIso}`;

                    let months = 12;
                    if (sheetNameLower.includes('glove')) months = 3;
                    else if (sheetNameLower.includes('hot_stick') || sheetNameLower.includes('hot stick')) months = 24;
                    invRow['Change Out Date'] = addMonths(todayFormatted, months);
                  } else {
                    // Stage 5 Revert
                    invRow['Location'] = 'Helena';
                    invRow['Status'] = 'On Shelf';
                    invRow['Assigned To'] = 'On Shelf';
                    invRow['Picked For'] = '';

                    const origDateAssigned = invRow['Date Assigned'] || invRow['Test Date'] || todayFormatted;
                    invRow['Date Assigned'] = origDateAssigned;

                    let months = 12;
                    if (sheetNameLower.includes('hot_stick') || sheetNameLower.includes('hot stick')) months = 24;
                    invRow['Change Out Date'] = addMonths(invRow['Test Date'] || origDateAssigned, months);
                  }
                }
              }
            }
          } else if (isDateChangedCol) {
            const hasDate = (mut.value !== null && mut.value !== undefined && String(mut.value).trim() !== '');

            if (isPrevEmpRow) {
              // PREVIOUS EMPLOYEE ROW DATE CHANGED
              if (colStat !== -1) {
                table.rawGrid[rowIdx][colStat] = hasDate ? 'Packed For Testing' : 'Return to Shelf';
              }
              if (invTable && invTable.rows && oldItemNum && oldItemNum !== '—' && oldItemNum !== '-') {
                const oldRow = invTable.rows.find(r => {
                  const itemKeys = Object.keys(r);
                  const firstKey = itemKeys[0] || 'Item #';
                  const iNum = String(r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['ESL ID'] || r['Serial #'] || r[firstKey] || '').trim();
                  const esl = String(r['ESL ID'] || '').trim();
                  return iNum === oldItemNum || esl === oldItemNum;
                });
                if (oldRow) {
                  if (hasDate) {
                    oldRow['Location'] = "Cody's Truck";
                    oldRow['Status'] = 'Ready For Test';
                    oldRow['Assigned To'] = 'Packed For Testing';
                    oldRow['Date Assigned'] = String(mut.value);
                    oldRow['Change Out Date'] = addMonths(String(mut.value), 12);
                    oldRow['Picked For'] = '';
                  } else {
                    oldRow['Location'] = "Cody's Truck";
                    oldRow['Status'] = 'Ready For Test';
                    oldRow['Assigned To'] = 'Packed For Testing';
                    oldRow['Date Assigned'] = '';
                    oldRow['Change Out Date'] = '';
                    oldRow['Picked For'] = '';
                  }
                }
              }
            } else {
              // STANDARD SWAP OR CLASS RECLAIM
              if (hasDate) {
                // Update status badge and days left on swap sheet
                if (colStat !== -1) {
                  table.rawGrid[rowIdx][colStat] = 'Assigned';
                }
                if (table.rawGrid[rowIdx][5] !== undefined) {
                  table.rawGrid[rowIdx][5] = 'Assigned';
                }

                // Look up employee location from employees table
                let empLoc = 'Helena';
                const empTable = this.snapshot.tables['employees'];
                if (empTable && empTable.rows) {
                  const emp = empTable.rows.find(e => String(e['Name'] || e['Employee Name'] || '').trim().toLowerCase() === empName.toLowerCase());
                  if (emp && emp['Location']) empLoc = emp['Location'];
                }

                if (invTable && invTable.rows) {
                  const invSheetName = (invTable && invTable.name) ? invTable.name : (this.getSheetNameForTableKey(invTableKey) || invTableKey);

                  // 1. Pick list item -> Assigned
                  if (pickItemNum && pickItemNum !== '—' && pickItemNum !== '-') {
                    const pickRow = invTable.rows.find(r => {
                      const itemKeys = Object.keys(r);
                      const firstKey = itemKeys[0] || 'Item #';
                      const iNum = String(r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['ESL ID'] || r['Serial #'] || r[firstKey] || '').trim();
                      const esl = String(r['ESL ID'] || '').trim();
                      return iNum === pickItemNum || esl === pickItemNum;
                    });
                    if (pickRow) {
                      pickRow['Location'] = empLoc;
                      pickRow['Status'] = 'Assigned';
                      pickRow['Assigned To'] = empName;
                      pickRow['Date Assigned'] = String(mut.value);
                      pickRow['Picked For'] = ''; // Clear Picked For note!

                      let months = 12;
                      if (sheetNameLower.includes('glove')) {
                        months = empLoc.toLowerCase().includes('northern lights') ? 6 : 3;
                      }
                      pickRow['Change Out Date'] = addMonths(String(mut.value), months);
                      this.syncRowToRawGrid(invTable, pickRow);
                      if (!mut.skipHistory) {
                        await this.recordItemHistoryEvent(invSheetName, pickRow, `Assigned to ${empName}`);
                      }
                    }
                  }

                  // 2. Old item -> Ready For Test
                  if (oldItemNum && oldItemNum !== '—' && oldItemNum !== '-') {
                    const oldRow = invTable.rows.find(r => {
                      const itemKeys = Object.keys(r);
                      const firstKey = itemKeys[0] || 'Item #';
                      const iNum = String(r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['ESL ID'] || r['Serial #'] || r[firstKey] || '').trim();
                      const esl = String(r['ESL ID'] || '').trim();
                      return iNum === oldItemNum || esl === oldItemNum;
                    });
                    if (oldRow) {
                      oldRow['Location'] = "Cody's Truck";
                      oldRow['Status'] = 'Ready For Test';
                      oldRow['Assigned To'] = 'Packed For Testing';
                      oldRow['Date Assigned'] = String(mut.value);
                      oldRow['Picked For'] = '';

                      let months = 12;
                      if (sheetNameLower.includes('glove')) months = 3;
                      oldRow['Change Out Date'] = addMonths(String(mut.value), months);
                      this.syncRowToRawGrid(invTable, oldRow);
                      if (!mut.skipHistory) {
                        await this.recordItemHistoryEvent(invSheetName, oldRow, `Returned from ${empName} (Swap Completed)`);
                      }
                    }
                  }
                }
              } else {
                // Date Changed cleared -> Revert to Ready For Delivery
                if (colStat !== -1) {
                  table.rawGrid[rowIdx][colStat] = 'Ready For Delivery 🚚';
                }
              }
            }
          }
          }
        }
      }

      // 2. Direct rawGrid and row update for Inventory or Data Sheets (Gloves, Sleeves, Blankets, MACKs, Grounds, etc.)
      if (table && table.rows && table.headers) {
        let row = null;
        const sheetNameLower = (mut.sheetName || table.name || '').toLowerCase();
        const isMultiItemTable = sheetNameLower.includes('history') || sheetNameLower.includes('log') || sheetNameLower.includes('swaps') || sheetNameLower.includes('tracking') || sheetNameLower.includes('training') || sheetNameLower.includes('compliance') || sheetNameLower.includes('drug') || sheetNameLower.includes('certs');

        // Only use itemIdentifier alone for primary tables where each item appears exactly once
        if (!isMultiItemTable && mut.itemIdentifier && String(mut.itemIdentifier).trim() !== '') {
          const idClean = String(mut.itemIdentifier).trim().toLowerCase();
          // Priority 1: Exact match on primary item identifier keys
          row = table.rows.find(r => {
            const pk = String(r['HVT #'] || r['HV Tester'] || r['Phasing Set'] || r['Phasing Set #'] || r['PS #'] || r['AED #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['MACK'] || r['Item #'] || r['Item'] || (sheetNameLower.includes('ground') ? r['Serial #'] : '') || r['Employee Name'] || r['Name'] || r['Job Number'] || Object.values(r)[0] || '').trim().toLowerCase();
            return pk === idClean;
          });
          // Priority 2: Secondary item/serial fields
          if (!row) {
            row = table.rows.find(r => {
              for (const k in r) {
                const kl = k.toLowerCase();
                const isNonGroundsSerial = !sheetNameLower.includes('ground') && kl.includes('serial');
                if (!isNonGroundsSerial && (kl.includes('item') || kl.includes('serial') || kl.includes('glove') || kl.includes('sleeve') || kl.includes('blanket') || kl.includes('mack') || kl.includes('employee') || kl.includes('name') || (sheetNameLower === 'locations' && (kl === 'location' || kl === 'city')))) {
                  if (String(r[k] || '').trim().toLowerCase() === idClean) return true;
                }
              }
              return false;
            });
          }
        }

        // For Expiring Certs, match by (Employee Name, Cert Type) first so row sorting never shifts a remote edit
        if (!row && sheetNameLower.includes('certs')) {
          let empTarget = String(mut.employeeName || '').trim().toLowerCase();
          let certTarget = String(mut.certName || mut.itemType || '').trim().toLowerCase();
          if ((!empTarget || !certTarget) && mut.itemIdentifier && String(mut.itemIdentifier).includes('|')) {
            const parts = String(mut.itemIdentifier).split('|');
            if (!empTarget) empTarget = String(parts[0] || '').trim().toLowerCase();
            if (!certTarget) certTarget = String(parts[1] || '').trim().toLowerCase();
          }
          if (empTarget && certTarget) {
            const targetIsEval = certTarget.includes('eval');
            row = table.rows.find(r => {
              const rEmp = String(r['Employee Name'] || r['Employee'] || r['Name'] || '').trim().toLowerCase();
              const rType = String(r['Item Type'] || r['Cert Type'] || r['Certification'] || r['Type'] || '').trim().toLowerCase();
              if (rEmp !== empTarget) return false;
              if (certTarget.includes('crane') && rType.includes('crane') && (rType.includes('eval') !== targetIsEval)) return false;
              return rType === certTarget;
            });
          }
        }

        // For history/multi-item tables or if not matched by itemIdentifier, match strictly by row index
        if (!row && mut.row) {
          row = table.rows.find(r => r._rowIdx === mut.row);
        }
        if (!row && typeof mut.row === 'number' && mut.row >= 2 && table.rows[mut.row - 2]) {
          row = table.rows[mut.row - 2];
        }

        const headerTarget = mut.header || table.headers[mut.col - 1];
        const colHeader = (headerTarget && table.headers.find(h => String(h || '').trim().toLowerCase() === String(headerTarget).trim().toLowerCase())) || headerTarget;
        if (row && colHeader) {
          row[colHeader] = mut.value;

          let gridRowIdx = -1;
          if ((!isMultiItemTable || sheetNameLower.includes('certs')) && row._rowIdx && row._rowIdx >= 2) {
            gridRowIdx = row._rowIdx - 1;
          } else if (typeof mut.row === 'number' && mut.row >= 2) {
            gridRowIdx = mut.row - 1;
          } else if (row._rowIdx && row._rowIdx >= 2) {
            gridRowIdx = row._rowIdx - 1;
          }

          if (!isMultiItemTable && gridRowIdx === -1 && mut.itemIdentifier && table.rawGrid) {
            const idClean = String(mut.itemIdentifier).trim().toLowerCase();
            gridRowIdx = table.rawGrid.findIndex((gr, idx) => idx > 0 && String(gr[0] || '').trim().toLowerCase() === idClean);
          }
          if (gridRowIdx !== -1 && table.rawGrid && table.rawGrid[gridRowIdx]) {
            let colIdx = (typeof mut.col === 'number' && mut.col >= 1) ? (mut.col - 1) : table.headers.indexOf(colHeader);
            if (colIdx === -1) colIdx = table.headers.indexOf(colHeader);
            if (colIdx !== -1) {
              table.rawGrid[gridRowIdx][colIdx] = mut.value;
            }
          }

          const hLower = colHeader.toLowerCase();

          // A. If Assigned To was edited
          if (hLower === 'assigned to' || hLower.includes('assigned to')) {
            const assignedName = String(mut.value || '').trim();
            const assignedLower = assignedName.toLowerCase();

            let newStatus = '';
            let newLocation = '';

            if (assignedLower === 'on shelf') {
              newStatus = 'On Shelf';
              newLocation = 'Helena';
              row['Picked For'] = '';
            } else if (assignedLower === 'packed for delivery') {
              newStatus = 'Ready For Delivery';
              newLocation = "Cody's Truck";
            } else if (assignedLower === 'packed for testing') {
              newStatus = 'Ready For Test';
              newLocation = "Cody's Truck";
            } else if (assignedLower === 'in testing') {
              newStatus = 'In Testing';
              newLocation = 'Arnett / JM Test';
            } else if (assignedLower === 'failed rubber' || assignedLower === 'not repairable') {
              newStatus = 'Failed Rubber';
              newLocation = 'Destroyed';
              row['Change Out Date'] = 'N/A';
            } else if (assignedLower === 'lost') {
              newStatus = 'Lost';
              newLocation = 'Lost';
              row['Change Out Date'] = 'N/A';
            } else if (assignedName) {
              newStatus = 'Assigned';
              // Look up employee location from employees table
              const empTable = this.snapshot.tables['employees'];
              if (empTable && empTable.rows) {
                const emp = empTable.rows.find(e => {
                  const nameVal = String(e['Name'] || e['Employee Name'] || e['Employee'] || Object.values(e)[0] || '').trim().toLowerCase();
                  return nameVal === assignedLower;
                });
                if (emp) {
                  for (const k of Object.keys(emp)) {
                    if (k.toLowerCase().includes('location')) {
                      let rawL = String(emp[k] || '').trim();
                      if (rawL.includes('(') && rawL.includes(')')) {
                        rawL = rawL.replace(/\s*\([^)]*\)/, '').trim();
                      }
                      newLocation = rawL;
                      break;
                    }
                  }
                }
              }
              if (!newLocation) newLocation = 'Helena';

              // Calculate Change Out Date if Date Assigned exists
              const dateAssigned = row['Date Assigned'] || row['Calibration Date'] || row['Test Date'];
              if (dateAssigned) {
                let months = 12;
                if (sheetNameLower.includes('glove')) {
                  months = newLocation.toLowerCase().includes('northern lights') ? 6 : 3;
                } else if (sheetNameLower.includes('hot_stick') || sheetNameLower.includes('hot stick')) {
                  months = 24;
                }
                row['Change Out Date'] = addMonths(dateAssigned, months);
              }
            }

            if (newStatus) {
              row['Status'] = newStatus;
              if (table.rawGrid && table.rawGrid[mut.row - 1]) {
                const statColIdx = table.headers.findIndex(h => h.toLowerCase().includes('status'));
                if (statColIdx !== -1) table.rawGrid[mut.row - 1][statColIdx] = newStatus;
              }
            }
            if (newLocation) {
              row['Location'] = newLocation;
              if (table.rawGrid && table.rawGrid[mut.row - 1]) {
                const locColIdx = table.headers.findIndex(h => h.toLowerCase().includes('location'));
                if (locColIdx !== -1) table.rawGrid[mut.row - 1][locColIdx] = newLocation;
              }
            }
            if (row['Change Out Date'] && table.rawGrid && table.rawGrid[mut.row - 1]) {
              const chgColIdx = table.headers.findIndex(h => h.toLowerCase().includes('change out'));
              if (chgColIdx !== -1) table.rawGrid[mut.row - 1][chgColIdx] = row['Change Out Date'];
            }
          }

          // B. If Status was edited directly
          if (hLower === 'status' || hLower === 'item status') {
            const statusVal = String(mut.value || '').trim();
            const statusLower = statusVal.toLowerCase();

            if (statusLower === 'on shelf') {
              row['Assigned To'] = 'On Shelf';
              row['Location'] = 'Helena';
              row['Picked For'] = '';
            } else if (statusLower === 'ready for delivery') {
              row['Assigned To'] = 'Packed For Delivery';
              row['Location'] = "Cody's Truck";
            } else if (statusLower === 'ready for test') {
              row['Assigned To'] = 'Packed For Testing';
              row['Location'] = "Cody's Truck";
            } else if (statusLower === 'in testing') {
              row['Assigned To'] = 'In Testing';
              row['Location'] = 'Arnett / JM Test';
            } else if (statusLower === 'failed rubber' || statusLower === 'not repairable') {
              row['Assigned To'] = 'Failed Rubber';
              row['Location'] = 'Destroyed';
              row['Change Out Date'] = 'N/A';
            } else if (statusLower === 'lost') {
              row['Assigned To'] = 'Lost';
              row['Location'] = 'Lost';
              row['Change Out Date'] = 'N/A';
            }

            // If item is no longer Lost, clear LOST-LOCATE notes and remove from companion swap sheet table
            const statLower = String(row['Status'] || '').toLowerCase();
            const assignedLower = String(row['Assigned To'] || '').toLowerCase();
            if (statLower !== 'lost' && assignedLower !== 'lost') {
              if (row['Notes'] && (row['Notes'].toUpperCase().includes('LOST-LOCATE') || row['Notes'].toUpperCase().includes('LOST LOCATE') || row['Notes'].toUpperCase() === 'LOCATE')) {
                row['Notes'] = '';
              }
              const swapSheetKey = sheetNameLower.includes('glove') ? 'glove_swaps' :
                                  sheetNameLower.includes('sleeve') ? 'sleeve_swaps' :
                                  sheetNameLower.includes('blanket') ? 'blanket_swaps' :
                                  sheetNameLower.includes('mack') ? 'mack_swaps' : null;
              if (swapSheetKey && this.snapshot.tables[swapSheetKey]) {
                const swTable = this.snapshot.tables[swapSheetKey];
                const itemKeys = Object.keys(row);
                const firstKey = itemKeys[0] || 'Item #';
                const iNum = String(row['Item #'] || row['Glove'] || row['Sleeve'] || row['Blanket'] || row['ESL ID'] || row['Serial #'] || row[firstKey] || '').trim();
                if (swTable.rawGrid && iNum) {
                  swTable.rawGrid = swTable.rawGrid.filter(rArr => {
                    const curItem = String(rArr[1] || '').trim();
                    const daysLeft = String(rArr[5] || '').trim().toUpperCase();
                    return !(curItem === iNum && (daysLeft === 'LOST-LOCATE' || daysLeft.includes('LOST')));
                  });
                }
              }
            }
          }

          // C. If Date Assigned / Test Date / Calibration Date / Pad Expiration was edited
          if (hLower.includes('date assigned') || hLower.includes('calibration') || hLower.includes('test date') || hLower.includes('pad expiration') || hLower.includes('battery expiration')) {
            const tableKey = this.getTableKeyForSheet(sheetNameLower);
            const isInv = ['gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks'].includes(tableKey);

            if (isInv) {
              const dAssigned = row['Date Assigned'] || '';
              const tDate = row['Test Date'] || row['Date Tested'] || row['Calibration Date'] || '';
              const padExp = row['Pad Expiration'] || '';
              const batExp = row['Battery Expiration'] || '';
              const loc = row['Location'] || '';
              const assignedTo = row['Assigned To'] || '';

              let newChgOut = '';
              if (window.inventoryManager && typeof window.inventoryManager.calculateChangeOutDate === 'function') {
                newChgOut = window.inventoryManager.calculateChangeOutDate(
                  dAssigned || tDate || padExp, loc, assignedTo, tableKey, {
                    testDate: tDate,
                    calibrationDate: row['Calibration Date'] || tDate,
                    padExpiration: padExp,
                    batteryExpiration: batExp
                  }
                );
              } else {
                const dateAssigned = dAssigned || tDate || mut.value;
                if (dateAssigned) {
                  let months = 12;
                  if (sheetNameLower.includes('glove')) {
                    months = loc.toLowerCase().includes('northern lights') ? 6 : 3;
                  } else if (sheetNameLower.includes('hot_stick') || sheetNameLower.includes('hot stick')) {
                    months = 24;
                  }
                  newChgOut = addMonths(dateAssigned, months);
                }
              }

              if (newChgOut && newChgOut !== 'N/A') {
                row['Change Out Date'] = newChgOut;
                let chgGridIdx = (row._rowIdx && row._rowIdx >= 2) ? (row._rowIdx - 1) : (typeof mut.row === 'number' ? mut.row - 1 : -1);
                if (chgGridIdx !== -1 && table.rawGrid && table.rawGrid[chgGridIdx]) {
                  const chgColIdx = table.headers.findIndex(h => h.toLowerCase().includes('change out'));
                  if (chgColIdx !== -1) table.rawGrid[chgGridIdx][chgColIdx] = newChgOut;
                }
              }
            }
          }

          // D. If status, location, or assigned to changed on an inventory sheet, auto-record history transition
          if (!mut.skipHistory) {
            if (hLower === 'status' || hLower === 'item status' || hLower === 'assigned to' || hLower.includes('assigned to') || hLower === 'location') {
              const sAssigned = String(row['Assigned To'] || '').trim().toLowerCase();
              const sStatus = String(row['Status'] || '').trim().toLowerCase();
              // Guard against intermediate multi-cell states (e.g. status changed to Assigned while holder is still On Shelf)
              const isTransitional = (sStatus === 'assigned' && sAssigned === 'on shelf') ||
                                     (sStatus === 'on shelf' && sAssigned && !['on shelf', '', 'unassigned'].includes(sAssigned));
              if (!isTransitional) {
                const reason = (row['Status'] === 'Failed Rubber' || row['Assigned To'] === 'Failed Rubber') ? 'Failed Rubber' :
                               (row['Status'] === 'Lost' || row['Assigned To'] === 'Lost') ? 'Lost' :
                               (row['Status'] === 'In Testing' || row['Assigned To'] === 'In Testing') ? 'In Testing' :
                               row['Notes'] || '';
                await this.recordItemHistoryEvent(table.name, row, reason);
              }
            }
          }
        }
      }
    }

    // Row update (supports updatedFields, updates, rowData, or object row)
    if (mut.action === 'UPDATE_ROW') {
      const table = this._resolveMutationTable(mut);
      const rawFields = mut.updatedFields || mut.updates ||
        (mut.rowData && typeof mut.rowData === 'object' ? mut.rowData : null) ||
        (mut.row && typeof mut.row === 'object' ? mut.row : null);
      if (table && Array.isArray(table.rows) && rawFields) {
        const targetRow = this._findMutationTargetRow(table, mut, rawFields);
        if (targetRow) {
          const preservedIdx = targetRow._rowIdx;
          for (const [k, v] of Object.entries(rawFields)) {
            if (k !== '_rowIdx') {
              targetRow[k] = v;
            }
          }
          if (preservedIdx !== undefined) targetRow._rowIdx = preservedIdx;
          this.syncRowToRawGrid(table, targetRow);
        }
      }
    }

    // Row update by key
    if (mut.action === 'UPDATE_ROW_BY_KEY') {
      const table = this._resolveMutationTable(mut);
      if (table && table.rows) {
        const row = table.rows.find(r => String(r[mut.keyColName] || '').trim() === String(mut.keyValue || '').trim());
        if (row && mut.updates) {
          Object.assign(row, mut.updates);
          this.syncRowToRawGrid(table, row);
        }
      }
    }

    // System Config table update
    if (mut.action === 'UPDATE_SYSTEM_CONFIG' && mut.key) {
      if (!this.snapshot.tables.system_config) {
        this.snapshot.tables.system_config = {
          name: 'System Config',
          headers: ['Config Key', 'Config Value', 'Description', 'Last Updated'],
          rows: [],
          rawGrid: [['Config Key', 'Config Value', 'Description', 'Last Updated']],
          rowCount: 0,
          maxRows: 1
        };
      }
      const cfgTable = this.snapshot.tables.system_config;
      if (!cfgTable.rows) cfgTable.rows = [];
      const keyTarget = String(mut.key).trim().toUpperCase();
      const valStr = typeof mut.value === 'string' ? mut.value : JSON.stringify(mut.value);
      const nowStr = new Date().toLocaleString('en-US', { timeZone: 'America/Denver' });
      let existing = cfgTable.rows.find(r => String(r['Config Key'] || '').trim().toUpperCase() === keyTarget);
      if (existing) {
        existing['Config Value'] = valStr;
        if (mut.description) existing['Description'] = mut.description;
        existing['Last Updated'] = nowStr;
        this.syncRowToRawGrid(cfgTable, existing);
      } else {
        const newRow = {
          'Config Key': keyTarget,
          'Config Value': valStr,
          'Description': mut.description || '',
          'Last Updated': nowStr,
          _rowIdx: cfgTable.rows.length + 2
        };
        cfgTable.rows.push(newRow);
        cfgTable.rowCount = cfgTable.rows.length;
        if (Array.isArray(cfgTable.rawGrid) && Array.isArray(cfgTable.headers)) {
          cfgTable.rawGrid.push(cfgTable.headers.map(h => newRow[h] !== undefined ? newRow[h] : ''));
          cfgTable.maxRows = cfgTable.rawGrid.length;
        }
      }
      if (keyTarget === 'FY_TRANSITION_ALIAS_MAP') {
        try {
          const parsedAlias = typeof mut.value === 'string' ? JSON.parse(mut.value) : mut.value;
          if (parsedAlias && typeof parsedAlias === 'object') {
            if (!this.snapshot.configs) this.snapshot.configs = {};
            this.snapshot.configs.FY_TRANSITION_ALIAS_MAP = parsedAlias;
            syncConfigsState();
          }
        } catch { /* ignore */ }
      }
    }

    // Retire inventory item replay
    if (mut.action === 'RETIRE_ITEM' && mut.itemNum) {
      const catKey = mut.category || (mut.sourceSheet ? this.getTableKeyForSheet(mut.sourceSheet) : null);
      const catTable = catKey ? this.snapshot.tables[catKey] : null;
      const idClean = String(mut.itemNum || '').trim().toLowerCase();
      let matchedItem = null;
      if (catTable && Array.isArray(catTable.rows)) {
        const idx = catTable.rows.findIndex(r => {
          const num = String(r['Item #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['MACK'] || r['Serial #'] || r['ESL ID'] || '').trim().toLowerCase();
          return num === idClean;
        });
        if (idx !== -1) {
          matchedItem = catTable.rows.splice(idx, 1)[0];
          catTable.rowCount = catTable.rows.length;
          if (Array.isArray(catTable.rawGrid)) {
            catTable.rawGrid = catTable.rawGrid.filter((gr, gi) => gi === 0 || String(gr[0] || '').trim().toLowerCase() !== idClean);
            catTable.maxRows = catTable.rawGrid.length;
          }
          this._syncFlatRowIndices(catTable);
        }
      }
      if (!this.snapshot.tables.retired_equipment) {
        this.snapshot.tables.retired_equipment = {
          name: 'Retired Equipment',
          headers: ['Item #', 'ESL ID / Serial #', 'Category', 'Class / KV', 'Size / Length', 'Date Retired', 'Reason', 'Last Assigned To', 'Last Location', 'Lab Ticket #', 'Notes'],
          rows: []
        };
      }
      const retTable = this.snapshot.tables.retired_equipment;
      if (!retTable.rows) retTable.rows = [];
      const alreadyRetired = retTable.rows.some(r =>
        String(r['Item #'] || '').trim().toLowerCase() === idClean &&
        String(r['Reason'] || '').trim().toLowerCase() === String(mut.reason || 'Retired').trim().toLowerCase()
      );
      if (!alreadyRetired) {
        const srcRow = matchedItem || {};
        const retRow = mut.rowData ? { ...mut.rowData } : {
          'Item #': srcRow['Item #'] || srcRow['Glove'] || srcRow['Sleeve'] || srcRow['Blanket'] || srcRow['MACK'] || srcRow['Serial #'] || mut.itemNum,
          'ESL ID / Serial #': mut.eslId || srcRow['ESL ID'] || srcRow['Serial #'] || '',
          'Category': String(catKey || '').replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
          'Class / KV': srcRow['Class'] || srcRow['KV'] || '',
          'Size / Length': srcRow['Size'] || srcRow['Length'] || '',
          'Date Retired': new Date().toLocaleDateString('en-US'),
          'Reason': mut.reason || 'Retired',
          'Last Assigned To': mut.lastAssignedTo || srcRow['Assigned To'] || '',
          'Last Location': mut.lastLocation || srcRow['Location'] || '',
          'Lab Ticket #': '',
          'Notes': mut.notes || srcRow['Notes'] || ''
        };
        retTable.rows.unshift(retRow);
        retTable.rowCount = retTable.rows.length;
      }
    }

    // Daily accomplishment / Test batch / GPS check-in replay
    if (mut.action === 'LOG_DAILY_ACCOMPLISHMENT' && mut.data) {
      if (!this.snapshot.tables.daily_accomplishments) {
        this.snapshot.tables.daily_accomplishments = {
          name: 'Daily Accomplishments',
          headers: ['Date', 'User / Coordinator', 'Crews Visited', 'Route / Cities', 'Drive Time', 'Swaps Completed', 'Trainings Conducted', 'Summary Text', 'Logged At'],
          rows: []
        };
      }
      const daTable = this.snapshot.tables.daily_accomplishments;
      if (!daTable.rows) daTable.rows = [];
      const exists = daTable.rows.some(r =>
        String(r['Date'] || '') === String(mut.data['Date'] || '') &&
        String(r['Logged At'] || '') === String(mut.data['Logged At'] || '') &&
        String(r['Summary Text'] || '') === String(mut.data['Summary Text'] || '')
      );
      if (!exists) {
        daTable.rows.unshift({ ...mut.data });
        daTable.rowCount = daTable.rows.length;
      }
    }

    if (mut.action === 'CREATE_TEST_BATCH' && mut.data) {
      if (!this.snapshot.tables.test_batches) {
        this.snapshot.tables.test_batches = {
          name: 'Testing Lab Batches',
          headers: ['Batch ID', 'Testing Lab', 'Category', 'Date Shipped', 'Tracking Number', 'Expected Return Date', 'Date Received', 'Total Items Sent', 'Passed Count', 'Failed Count', 'Status', 'Cert Link / Notes'],
          rows: []
        };
      }
      const tbTable = this.snapshot.tables.test_batches;
      if (!tbTable.rows) tbTable.rows = [];
      const bId = String(mut.data['Batch ID'] || '').trim();
      const exists = bId && tbTable.rows.some(r => String(r['Batch ID'] || '').trim() === bId);
      if (!exists) {
        tbTable.rows.unshift({ ...mut.data });
        tbTable.rowCount = tbTable.rows.length;
      }
    }

    if (mut.action === 'FIELD_GPS_CHECK_IN' && mut.data) {
      if (!this.snapshot.tables.field_gps_log) {
        this.snapshot.tables.field_gps_log = {
          name: 'Field GPS Log',
          headers: ['Check-In ID', 'Timestamp', 'Job Number', 'Job / Crew Name', 'Nearest Montana Base', 'Distance (mi)', 'GPS Coordinates', 'Accuracy (m)', 'User / Inspector', 'Activity', 'Notes'],
          rows: []
        };
      }
      const gpsTable = this.snapshot.tables.field_gps_log;
      if (!gpsTable.rows) gpsTable.rows = [];
      const rowData = mut.data['Timestamp'] ? { ...mut.data } : {
        'Check-In ID': mut.data.checkInId || ('GPS-' + new Date().toISOString().slice(0, 10) + '-' + Math.floor(1000 + Math.random() * 9000)),
        'Timestamp': mut.data.timestamp || new Date().toLocaleString('en-US', { timeZone: 'America/Denver' }),
        'Job Number': mut.data.jobId || mut.data.jobNumber || '',
        'Job / Crew Name': mut.data.jobName || '',
        'Nearest Montana Base': mut.data.locationLabel || mut.data.nearestBase || 'Helena Base',
        'Distance (mi)': mut.data.distanceMiles !== undefined ? mut.data.distanceMiles : '',
        'GPS Coordinates': mut.data.gpsCoordinates || '',
        'Accuracy (m)': mut.data.accuracyMeters !== undefined ? mut.data.accuracyMeters : '',
        'User / Inspector': mut.data.user || mut.data.inspector || 'Safety Coordinator',
        'Activity': mut.data.activity || 'Field Check-In',
        'Notes': mut.data.notes || ''
      };
      const exists = gpsTable.rows.some(r =>
        (rowData['Check-In ID'] && r['Check-In ID'] === rowData['Check-In ID']) ||
        (String(r['Timestamp'] || '') === String(rowData['Timestamp'] || '') && String(r['Job Number'] || '') === String(rowData['Job Number'] || ''))
      );
      if (!exists) {
        gpsTable.rows.unshift(rowData);
        gpsTable.rowCount = gpsTable.rows.length;
      }
    }

    // Task deletion / dismissal
    if (mut.action === 'DELETE_TASK') {
      const taskTable = this.snapshot.tables['task_metadata'];
      if (taskTable) {
        if (taskTable.rows) {
          const idx = taskTable.rows.findIndex(t => 
            String(t['TaskID'] || t['Task ID'] || t['id'] || '').trim() === String(mut.taskId || '').trim() ||
            String(t['SourceSheet'] + '_' + t['SourceRow']) === String(mut.taskId || '').trim()
          );
          if (idx !== -1) {
            taskTable.rows.splice(idx, 1);
          }
        }
        if (taskTable.rawGrid && taskTable.headers) {
          const idColIdx = taskTable.headers.findIndex(h => String(h || '').toLowerCase().includes('task'));
          const targetCol = idColIdx !== -1 ? idColIdx : 0;
          for (let r = 1; r < taskTable.rawGrid.length; r++) {
            const rowId = String(taskTable.rawGrid[r][targetCol] || '').trim();
            if (rowId === String(mut.taskId || '').trim()) {
              taskTable.rawGrid.splice(r, 1);
              break;
            }
          }
        }
      }

      this.addDismissedTask(mut.taskId);
    }

    // Task completion
    if (mut.action === 'SET_TASK_STATUS') {
      if (mut.taskId && String(mut.status || '').toLowerCase() === 'complete') {
        this.addDismissedTask(mut.taskId);
      }
      const taskTable = this.snapshot.tables['task_metadata'];
      if (taskTable) {
        if (taskTable.rows) {
          const task = taskTable.rows.find(t => 
            String(t['TaskID'] || t['Task ID'] || t['id'] || '').trim() === String(mut.taskId || '').trim()
          );
          if (task) {
            task['Status'] = mut.status || 'Complete';
            task['CompletedDate'] = mut.completedDate || new Date().toISOString().split('T')[0];
            task['Completed Date'] = mut.completedDate || new Date().toISOString().split('T')[0];
          }
        }
        if (taskTable.rawGrid && taskTable.headers) {
          const statusColIdx = taskTable.headers.findIndex(h => String(h || '').toLowerCase().trim() === 'status');
          const idColIdx = taskTable.headers.findIndex(h => String(h || '').toLowerCase().includes('task'));
          if (statusColIdx !== -1) {
            for (let r = 1; r < taskTable.rawGrid.length; r++) {
              const rowId = String(taskTable.rawGrid[r][idColIdx !== -1 ? idColIdx : 0] || '').trim();
              if (rowId === String(mut.taskId || '').trim()) {
                taskTable.rawGrid[r][statusColIdx] = mut.status || 'Complete';
                break;
              }
            }
          }
        }
      }
    }

    // Add Row mutation replay
    if (mut.action === 'ADD_ROW' && mut.rowData) {
      const table = this._resolveMutationTable(mut);
      if (table) {
        if (!table.rows) table.rows = [];
        if (!table.rawGrid) table.rawGrid = [table.headers || Object.keys(mut.rowData)];
        
        const isEmpHistoryTable = (mut.tableKey === 'employee_history') ||
                                  (String(mut.sheetName || '').trim().toLowerCase() === 'employee history');
        const isHistoryTable = !isEmpHistoryTable && (
          (mut.tableKey && mut.tableKey.endsWith('_history')) ||
          (mut.sheetName && mut.sheetName.toLowerCase().includes('history'))
        );

        const isLocationsTable = (mut.tableKey === 'locations') || (String(mut.sheetName || '').trim().toLowerCase() === 'locations');

        let exists = false;
        if (isEmpHistoryTable) {
          const mDate = String(mut.rowData['Date'] || mut.rowData['Date Changed'] || '').trim();
          const mName = String(mut.rowData['Employee Name'] || mut.rowData['Name'] || '').trim().toLowerCase();
          const mEvent = String(mut.rowData['Event Type'] || mut.rowData['Event'] || mut.rowData['Action'] || '').trim().toLowerCase();
          const mJob = String(mut.rowData['Job Number'] || mut.rowData['Job #'] || '').trim().toLowerCase();
          const mLastDay = String(mut.rowData['Last Day'] || '').trim();
          const mNotes = String(mut.rowData['Notes'] || mut.rowData['Details'] || '').trim().toLowerCase();
          exists = Boolean(mName) && table.rows.some(r => {
            const rDate = String(r['Date'] || r['Date Changed'] || '').trim();
            const rName = String(r['Employee Name'] || r['Name'] || '').trim().toLowerCase();
            const rEvent = String(r['Event Type'] || r['Event'] || r['Action'] || '').trim().toLowerCase();
            const rJob = String(r['Job Number'] || r['Job #'] || '').trim().toLowerCase();
            const rLastDay = String(r['Last Day'] || '').trim();
            const rNotes = String(r['Notes'] || r['Details'] || '').trim().toLowerCase();
            return rName === mName &&
                   rDate === mDate &&
                   rEvent === mEvent &&
                   rJob === mJob &&
                   (!mLastDay || !rLastDay || rLastDay === mLastDay) &&
                   (!mNotes || !rNotes || rNotes === mNotes);
          });
        } else if (isHistoryTable) {
          const mDate = String(mut.rowData['Date Assigned'] || mut.rowData['Date'] || Object.values(mut.rowData)[0] || '').trim();
          const mAssigned = String(mut.rowData['Assigned To'] || mut.rowData['Employee Name'] || mut.rowData['Name'] || '').trim().toLowerCase();
          const mItem = String(mut.rowData['Item #'] || mut.rowData['Serial #'] || mut.rowData['Job Number'] || Object.values(mut.rowData)[1] || '').trim().toLowerCase();
          exists = table.rows.some(r => {
            const rDate = String(r['Date Assigned'] || r['Date'] || Object.values(r)[0] || '').trim();
            const rAssigned = String(r['Assigned To'] || r['Employee Name'] || r['Name'] || '').trim().toLowerCase();
            const rItem = String(r['Item #'] || r['Serial #'] || r['Job Number'] || Object.values(r)[1] || '').trim().toLowerCase();
            return rItem === mItem && rDate === mDate && rAssigned === mAssigned;
          });
        } else if (isLocationsTable) {
          const mLoc = String(mut.rowData['Location'] || mut.rowData['City'] || '').trim().toLowerCase();
          exists = !!mLoc && table.rows.some(r => String(r['Location'] || r['City'] || '').trim().toLowerCase() === mLoc);
        } else {
          const firstKey = Object.keys(mut.rowData)[0] || 'Item #';
          const itemIdentifier = String(
            mut.itemIdentifier ||
            mut.rowData['Employee Name'] || mut.rowData['Name'] ||
            mut.rowData['Job Number'] || mut.rowData['Job #'] ||
            mut.rowData['PO Number'] || mut.rowData['PO #'] ||
            mut.rowData['Email ID'] || mut.rowData['Check-In ID'] || mut.rowData['Batch ID'] ||
            mut.rowData['Item #'] || mut.rowData['Glove'] || mut.rowData['Sleeve'] ||
            mut.rowData['Blanket'] || mut.rowData['Serial #'] || mut.rowData['ESL ID'] ||
            mut.rowData[firstKey] || ''
          ).trim().toLowerCase();

          exists = !!itemIdentifier && table.rows.some(r => {
            const rKey = String(
              r['Employee Name'] || r['Name'] ||
              r['Job Number'] || r['Job #'] ||
              r['PO Number'] || r['PO #'] ||
              r['Email ID'] || r['Check-In ID'] || r['Batch ID'] ||
              r['Item #'] || r['Glove'] || r['Sleeve'] ||
              r['Blanket'] || r['Serial #'] || r['ESL ID'] ||
              Object.values(r)[0] || ''
            ).trim().toLowerCase();
            return rKey === itemIdentifier;
          });
        }

        if (!exists) {
          const newRowObj = { ...mut.rowData };
          if (table.headers && table.headers.length > 0) {
            const firstH = table.headers[0];
            if (newRowObj[firstH] === undefined || newRowObj[firstH] === '') {
              const itemVal = newRowObj['Location'] || newRowObj['Item #'] || newRowObj['Serial #'] || newRowObj['HV Tester'] || newRowObj['HVT #'] || newRowObj['Phasing Set'] || newRowObj['PS #'] || newRowObj['AED'] || newRowObj['AED #'] || newRowObj['Glove'] || newRowObj['Sleeve'] || newRowObj['Blanket'] || newRowObj['MACK'] || newRowObj['Ground #'] || newRowObj['Hot Stick #'] || '';
              if (itemVal && (isLocationsTable || !newRowObj['Location'])) newRowObj[firstH] = itemVal;
            }
          }
          const gridRow = table.headers.map(h => {
            if (newRowObj[h] !== undefined) return newRowObj[h];
            const hLower = String(h || '').trim().toLowerCase();
            for (const k of Object.keys(newRowObj)) {
              if (String(k || '').trim().toLowerCase() === hLower) return newRowObj[k];
            }
            if (['employee name', 'name', 'employee'].includes(hLower)) {
              return newRowObj['Employee Name'] || newRowObj['Name'] || newRowObj['Employee'] || '';
            }
            if (['event type', 'event', 'action'].includes(hLower)) {
              return newRowObj['Event Type'] || newRowObj['Event'] || newRowObj['Action'] || '';
            }
            if (['date', 'date changed'].includes(hLower)) {
              return newRowObj['Date'] || newRowObj['Date Changed'] || '';
            }
            if (['item #', 'item', 'glove', 'sleeve', 'blanket', 'mack', 'hv tester', 'phasing set', 'aed', 'serial #', 'serial', 'item number', 'hvt #', 'hvt', 'ps #', 'aed #', 'ground', 'ground #', 'hot stick', 'hot stick #'].includes(hLower)) {
              return newRowObj['Item #'] || newRowObj['HV Tester'] || newRowObj['HVT #'] || newRowObj['Phasing Set'] || newRowObj['PS #'] || newRowObj['AED'] || newRowObj['AED #'] || newRowObj['Glove'] || newRowObj['Sleeve'] || newRowObj['Blanket'] || newRowObj['MACK'] || newRowObj['Ground #'] || newRowObj['Hot Stick #'] || newRowObj['Serial #'] || '';
            }
            return '';
          });
          if (isLocationsTable) {
            table.rawGrid.push(gridRow);
            newRowObj._rowIdx = table.rawGrid.length;
            table.rows.push(newRowObj);
          } else {
            table.rows.unshift(newRowObj);
            table.rawGrid.splice(1, 0, gridRow);
            this._syncFlatRowIndices(table);
          }
          table.rowCount = table.rows.length;
          table.maxRows = table.rawGrid.length;
        }
      }
    }

    // Delete Row mutation replay
    if (mut.action === 'DELETE_ROW') {
      const table = this._resolveMutationTable(mut);
      if (table) {
        if (mut.rowData) {
          const mDate = String(mut.rowData['Date Assigned'] || mut.rowData['Date'] || Object.values(mut.rowData)[0] || '').trim();
          const mAssigned = String(mut.rowData['Assigned To'] || mut.rowData['Vendor'] || '').trim().toLowerCase();
          const mItem = String(mut.rowData['Item #'] || mut.rowData['Serial #'] || mut.rowData['PO Number'] || mut.rowData['PO #'] || Object.values(mut.rowData)[1] || '').trim().toLowerCase();
          const mNotes = String(mut.rowData['Notes'] || mut.rowData['Note'] || '').trim();

          if (table.rows) {
            let rowIdx = -1;
            if (typeof mut.row === 'number' && mut.row >= 2) {
              rowIdx = table.rows.findIndex((r, i) => (r._rowIdx || (i + 2)) === mut.row);
            }
            if (rowIdx === -1) {
              rowIdx = table.rows.findIndex(r => {
                const rDate = String(r['Date Assigned'] || r['Date'] || Object.values(r)[0] || '').trim();
                const rAssigned = String(r['Assigned To'] || r['Vendor'] || '').trim().toLowerCase();
                const rItem = String(r['Item #'] || r['Serial #'] || r['PO Number'] || r['PO #'] || Object.values(r)[1] || '').trim().toLowerCase();
                const rNotes = String(r['Notes'] || r['Note'] || '').trim();
                return (!mItem || rItem === mItem) && (!mDate || rDate === mDate) && (!mAssigned || rAssigned === mAssigned) && (!mNotes || rNotes === mNotes);
              });
            }
            if (rowIdx !== -1) {
              table.rows.splice(rowIdx, 1);
              table.rowCount = table.rows.length;
            }
          }
          if (table.rawGrid) {
            let gIdx = -1;
            if (typeof mut.row === 'number' && mut.row >= 2 && mut.row <= table.rawGrid.length) {
              gIdx = mut.row - 1;
            } else {
              gIdx = table.rawGrid.findIndex((gr, idx) => {
                if (idx === 0) return false;
                const grStr = gr.map(c => String(c || '').trim().toLowerCase());
                return (!mItem || grStr.includes(mItem)) && (!mDate || grStr.includes(mDate.toLowerCase())) && (!mAssigned || grStr.includes(mAssigned));
              });
            }
            if (gIdx > 0 && gIdx < table.rawGrid.length) {
              table.rawGrid.splice(gIdx, 1);
              table.maxRows = table.rawGrid.length;
            }
          }
          this._syncFlatRowIndices(table);
        } else {
          let removedByRow = false;
          const idLower = mut.itemIdentifier ? String(mut.itemIdentifier).trim().toLowerCase() : '';
          if (typeof mut.row === 'number' && mut.row >= 2 && table.rows) {
            const idx = table.rows.findIndex((r, i) => (r._rowIdx || (i + 2)) === mut.row);
            if (idx !== -1) {
              const cand = table.rows[idx];
              const matchesId = !idLower || Object.values(cand).some(v => String(v || '').trim().toLowerCase() === idLower);
              if (matchesId) {
                table.rows.splice(idx, 1);
                table.rowCount = table.rows.length;
                if (table.rawGrid && mut.row <= table.rawGrid.length) {
                  table.rawGrid.splice(mut.row - 1, 1);
                  table.maxRows = table.rawGrid.length;
                }
                removedByRow = true;
              }
            }
          }
          if (!removedByRow && idLower) {
            if (table.rows) {
              const rowIdx = table.rows.findIndex(r => Object.values(r).some(val => String(val || '').trim().toLowerCase() === idLower));
              if (rowIdx !== -1) {
                table.rows.splice(rowIdx, 1);
                table.rowCount = table.rows.length;
              }
            }
            if (table.rawGrid) {
              const gIdx = table.rawGrid.findIndex((gr, idx) => idx > 0 && gr.some(cell => String(cell || '').trim().toLowerCase() === idLower));
              if (gIdx !== -1) {
                table.rawGrid.splice(gIdx, 1);
                table.maxRows = table.rawGrid.length;
              }
            }
          }
          this._syncFlatRowIndices(table);
        }
      }
    }

    // Replace Table Data / Swap Table mutation replay
    if ((mut.action === 'REPLACE_TABLE_DATA' || mut.action === 'REPLACE_SWAP_TABLE') && this.snapshot && this.snapshot.tables) {
      const tableKey = mut.tableKey || this.getTableKeyForSheet(mut.sheetName);
      if (tableKey) {
        const existingTable = this.snapshot.tables[tableKey];
        const incomingHeaders = (mut.headers && mut.headers.length > 0)
          ? mut.headers
          : (existingTable && existingTable.headers ? existingTable.headers : []);
        const incomingRows = Array.isArray(mut.rows)
          ? mut.rows
          : (Array.isArray(mut.data) ? mut.data : null);
        let incomingRawGrid = Array.isArray(mut.rawGrid) && mut.rawGrid.length > 0
          ? mut.rawGrid
          : null;

        if (!incomingRawGrid && incomingRows && incomingHeaders.length > 0) {
          incomingRawGrid = [
            incomingHeaders,
            ...incomingRows.map(r => incomingHeaders.map(h => (r && r[h] !== undefined && r[h] !== null) ? r[h] : ''))
          ];
        }

        if (!incomingRows && !incomingRawGrid && existingTable && existingTable.rows && existingTable.rows.length > 0) {
          console.warn(`[applyLocalMutation] Blocked empty ${mut.action} for ${tableKey} (missing rows and rawGrid)`);
        } else {
          const finalRows = incomingRows || [];
          const finalRawGrid = incomingRawGrid || (incomingHeaders.length > 0 ? [incomingHeaders] : []);
          this.snapshot.tables[tableKey] = {
            name: mut.sheetName || this.getSheetNameForTableKey(tableKey) || tableKey,
            headers: incomingHeaders,
            rows: finalRows,
            rawGrid: finalRawGrid,
            rowCount: finalRows.length,
            maxRows: finalRawGrid.length,
            maxCols: incomingHeaders.length,
            _normalized: true
          };
        }
      }
    }

    const affectedKey = mut.tableKey || (mut.sheetName ? this.getTableKeyForSheet(mut.sheetName) : null);
    if (affectedKey) {
      this._invalidateIndices(affectedKey);
    } else {
      this._invalidateIndices();
    }
  }

  isTaskDismissed(taskId) {
    if (!taskId) return false;
    if (!this.dismissedTaskIds) {
      this.dismissedTaskIds = new Set();
      const saved = localStorage.getItem('sa_dismissed_tasks');
      if (saved) {
        try {
          JSON.parse(saved).forEach(id => {
            const s = String(id).trim();
            this.dismissedTaskIds.add(s);
            this.dismissedTaskIds.add(s.toLowerCase());
          });
        } catch { /* ignore */ }
      }
    }
    const cleanId = String(taskId).trim();
    return this.dismissedTaskIds.has(cleanId) || this.dismissedTaskIds.has(cleanId.toLowerCase());
  }

  addDismissedTask(taskId) {
    if (!taskId) return;
    if (!this.dismissedTaskIds) {
      this.dismissedTaskIds = new Set();
      const saved = localStorage.getItem('sa_dismissed_tasks');
      if (saved) {
        try {
          JSON.parse(saved).forEach(id => {
            const s = String(id).trim();
            this.dismissedTaskIds.add(s);
            this.dismissedTaskIds.add(s.toLowerCase());
          });
        } catch { /* ignore */ }
      }
    }
    const cleanId = String(taskId).trim();
    this.dismissedTaskIds.add(cleanId);
    this.dismissedTaskIds.add(cleanId.toLowerCase());
    try {
      localStorage.setItem('sa_dismissed_tasks', JSON.stringify(Array.from(this.dismissedTaskIds)));
    } catch { /* ignore */ }
  }

  async clear() {
    this.snapshot = null;
    this.outbox = [];
    this._rowIndices.clear();
    this._empAliasMap = null;
    try {
      await SnapshotStorage.delete('sa_snapshot');
    } catch { /* ignore */ }
    const keysToRemove = [
      'sa_snapshot', 'sa_outbox', 'sa_planned_trips', 'sa_trip_manual_tasks',
      'sa_trip_scheduled_swaps', 'TRIP_PLANNER_SCHEDULED_SWAPS',
      'TRIP_PLANNER_SCHEDULED_EQUIPMENT', 'sa_trip_scheduled_equipment',
      'TRIP_PLANNER_SCHEDULED_TRAINING', 'sa_trip_scheduled_training',
      'TRIP_PLANNER_DISMISSED_SWAPS', 'TRIP_PLANNER_DISMISSED_TRAININGS',
      'sa_manual_picks', 'sa_dismissed_tasks', 'sa_resolved_equip_needs',
      'sa_resolved_equip_2108_aed', 'sa_work_schedule', 'sa_holidays',
      'CREW_IMPORT_ORDER', 'FY_TRANSITION_ALIAS_MAP',
      'CREW_IMPORT_LEAD_SELECTIONS', 'CREW_IMPORT_MISSING_ROSTER_ACTIONS',
      'CREW_IMPORT_PRIMARY_JOB_SELECTIONS', 'sa_certs_config',
      'sa_ppe_excluded_employees', 'sa_ppe_sleeve_approved_employees', 'sa_emp_preferred_classes'
    ];
    keysToRemove.forEach(k => {
      try { localStorage.removeItem(k); } catch { /* ignore */ }
    });
    this.notify();
  }

  async clearOutbox() {
    this.outbox = [];
    if (window.desktopAPI) {
      await window.desktopAPI.saveLocalOutbox([]);
    } else {
      localStorage.removeItem('sa_outbox');
    }
    this.notify();
  }

  subscribe(callback) {
    this.listeners.push(callback);
  }

  notify() {
    this.listeners.forEach(cb => cb(this.snapshot, this.outbox));
  }
}

window.localDB = new LocalDatabase();
window.db = window.localDB;
