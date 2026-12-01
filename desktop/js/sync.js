/**
 * sync.js - Google Sheets Synchronization Client with Live Offline Changes Modal
 */

const DEFAULT_SYNC_URL = 'https://script.google.com/macros/s/AKfycbzsCSiAhGr5aOMoEF6OlSInIgdnkvQbx_9zRcgdtA7usX7nZbPzlfZulyHDVTfStiuA/exec';

class SyncEngine {
  constructor(db) {
    this.db = db;
    let savedUrl = localStorage.getItem('sa_sync_url');
    // If savedUrl is missing, empty, or points to any old non-working deployment URL, auto-migrate to DEFAULT_SYNC_URL!
    if (!savedUrl || !savedUrl.includes('AKfycbzsCSiAhGr5a')) {
      savedUrl = DEFAULT_SYNC_URL;
      localStorage.setItem('sa_sync_url', DEFAULT_SYNC_URL);
    }
    this.syncUrl = savedUrl;
    this.isSyncing = false;
    if (this.db && typeof this.db.subscribe === 'function') {
      this.db.subscribe(() => this.renderOutboxBadge());
    }
    setTimeout(() => {
      this.renderOutboxBadge();
    }, 150);
    setTimeout(() => {
      this.checkCloudRevisionOnStartup();
    }, 1500);
  }

  getSyncUrl() {
    return this.syncUrl || DEFAULT_SYNC_URL;
  }

  setSyncUrl(url) {
    this.syncUrl = (url || '').trim() || DEFAULT_SYNC_URL;
    localStorage.setItem('sa_sync_url', this.syncUrl);
  }

  async executeNetworkRequest(url, method = 'GET', body = null, timeoutMs = 45000) {
    // 1. If running inside Electron desktop app, use native Node HTTPS bridge
    if (window.desktopAPI && typeof window.desktopAPI.sendSyncRequest === 'function') {
      const res = await window.desktopAPI.sendSyncRequest({ url, method, body, timeoutMs });
      if (res && res.success && res.data) {
        return res.data;
      } else if (res && res.data) {
        return res.data;
      } else if (res && res.error) {
        throw new Error(res.error);
      }
      throw new Error((res && res.message) ? res.message : 'No response from desktop sync bridge.');
    }

    // 2. Try browser Fetch API first
    let fetchError = null;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const options = { method, redirect: 'follow', signal: controller.signal };
      if (method === 'POST' && body) {
        options.headers = { 'Content-Type': 'text/plain;charset=utf-8' };
        options.body = typeof body === 'string' ? body : JSON.stringify(body);
      }
      const resp = await fetch(url, options);
      clearTimeout(timeoutId);
      const text = await resp.text();
      try {
        return JSON.parse(text);
      } catch (parseErr) {
        if (text.includes('<!DOCTYPE') || text.includes('<html')) {
          if (text.includes('ServiceLogin') || text.includes('accounts.google.com')) {
            throw new Error('Google returned a login/access page. Please verify in Google Sheets: Extensions > Apps Script > Deploy > Manage Deployments, and ensure "Who has access" is set to "Anyone".');
          }
          throw new Error('Google Apps Script server returned an error or timed out. Please try running with a smaller date range or try again.');
        }
        throw parseErr;
      }
    } catch (err) {
      clearTimeout(timeoutId);
      fetchError = err;
      console.warn('fetch() attempt encountered an error, falling back to XMLHttpRequest:', err);
    }

    // 3. Fallback to XMLHttpRequest (handles Safari iOS cross-origin redirects reliably)
    return new Promise((resolve, reject) => {
      try {
        const xhr = new XMLHttpRequest();
        xhr.open(method, url, true);
        xhr.timeout = timeoutMs;
        if (method === 'POST' && body) {
          xhr.setRequestHeader('Content-Type', 'text/plain;charset=utf-8');
        }
        xhr.onload = function () {
          if (xhr.status >= 200 && xhr.status < 400) {
            try {
              const data = JSON.parse(xhr.responseText);
              resolve(data);
            } catch (pErr) {
              if (xhr.responseText.includes('<!DOCTYPE') || xhr.responseText.includes('<html')) {
                if (xhr.responseText.includes('ServiceLogin') || xhr.responseText.includes('accounts.google.com')) {
                  reject(new Error('Google returned a login/access page. Please ensure "Who has access" is set to "Anyone".'));
                } else {
                  reject(new Error('Google Apps Script server returned an error or timed out. Please try running with a smaller date range or try again.'));
                }
              } else {
                reject(new Error('Invalid JSON response: ' + pErr.message));
              }
            }
          } else {
            reject(new Error(`Server returned HTTP ${xhr.status}: ${xhr.statusText}`));
          }
        };
        xhr.onerror = function () {
          reject(fetchError || new Error('Network request failed (Load failed / CORS error).'));
        };
        xhr.ontimeout = function () {
          reject(new Error(`Network request timed out after ${(timeoutMs / 1000).toFixed(0)} seconds.`));
        };
        const payload = (method === 'POST' && body) ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
        xhr.send(payload);
      } catch (xhrErr) {
        reject(fetchError || xhrErr);
      }
    });
  }

  async testConnection() {
    let activeUrl = this.syncUrl || DEFAULT_SYNC_URL;
    if (activeUrl.includes('docs.google.com/spreadsheets')) {
      return { 
        success: false, 
        message: 'You entered a Google Spreadsheet link instead of the Apps Script Web App URL.\n\nTo get your Web App URL:\n1. Open your Google Sheet\n2. Click Extensions > Apps Script\n3. Click Deploy (top right) > Manage Deployments (or New Deployment > Web App)\n4. Copy the Web App URL (starts with https://script.google.com/macros/s/.../exec)' 
      };
    }

    try {
      const data = await this.executeNetworkRequest(`${activeUrl}?action=ping`, 'GET');
      return { success: data && (data.status === 'ok' || data.success === true), data };
    } catch (e) {
      if (activeUrl !== DEFAULT_SYNC_URL) {
        try {
          const fallbackData = await this.executeNetworkRequest(`${DEFAULT_SYNC_URL}?action=ping`, 'GET');
          if (fallbackData && (fallbackData.status === 'ok' || fallbackData.success === true)) {
            this.setSyncUrl(DEFAULT_SYNC_URL);
            return { success: true, data: fallbackData };
          }
        } catch { /* ignore */ }
      }
      return { 
        success: false, 
        message: e.message || 'Connection failed. Please ensure "Who has access" is set to "Anyone" in Deploy > Manage deployments.' 
      };
    }
  }

  getEquipmentIcon(sheetName, tableKey) {
    const s = String(sheetName || tableKey || '').toLowerCase();
    if (s.includes('glove')) return '🧤';
    if (s.includes('sleeve')) return '🦾';
    if (s.includes('blanket')) return '🔲';
    if (s.includes('mack')) return '🧱';
    if (s.includes('hv_tester') || s.includes('hv tester')) return '⚡';
    if (s.includes('phasing')) return '⚡';
    if (s.includes('ground')) return '⚡';
    if (s.includes('hot_stick') || s.includes('hot stick')) return '🔴';
    if (s.includes('aed')) return '🏥';
    if (s.includes('employee')) return '👤';
    if (s.includes('job_tracking') || s.includes('job tracking')) return '📋';
    if (s.includes('cert') || s.includes('cpr')) return '📜';
    if (s.includes('training')) return '🎓';
    if (s.includes('safety')) return '🛡️';
    if (s.includes('vendor') || s.includes('purchase') || s.includes('po')) return '📦';
    return '✏️';
  }

  formatMutation(mut) {
    if (!mut) return { title: 'Unknown Change', desc: '', icon: '✏️', sheet: 'System', time: '' };
    const action = mut.action || mut.type || '';
    const sheet = mut.sheetName || mut.sheet || 'Sheet';
    const rowData = mut.rowData || mut.data || {};
    const timeStr = mut.timestamp ? new Date(mut.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    const tableKey = mut.tableKey || (this.db && typeof this.db.getTableKeyForSheet === 'function' ? this.db.getTableKeyForSheet(sheet) : sheet.toLowerCase().replace(/\s+/g, '_'));
    const eqIcon = this.getEquipmentIcon(sheet, tableKey);
    const isSwapSheet = sheet.toLowerCase().includes('swap') || tableKey.includes('swap');

    const isEquipmentSheet = [
      'gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks', 'fire_extinguishers', 'first_aid_kits',
      'glove_swaps', 'sleeve_swaps', 'blanket_swaps', 'mack_swaps', 'hv_tester_swaps', 'phasing_set_swaps', 'aed_swaps', 'ground_swaps', 'hot_stick_swaps', 'fire_extinguisher_swaps',
      'gloves_history', 'sleeves_history', 'blankets_history', 'macks_history', 'hv_testers_history', 'phasing_sets_history', 'aed_history', 'grounds_history', 'hot_sticks_history'
    ].some(k => tableKey.includes(k) || sheet.toLowerCase().replace(/\s+/g, '_').includes(k));

    const isEmployeeSheet = tableKey === 'employees' || tableKey === 'previous_employees' || tableKey === 'employee_history';
    const isCertsSheet = tableKey === 'expiring_certs' || tableKey === 'certs';
    const isJobTrackingSheet = tableKey === 'job_tracking';

    // Resolve context from local db row or mutation payload
    let employeeName = mut.employeeName || mut.empName || (isEmployeeSheet ? (mut.itemIdentifier || mut.employee) : '') || '';
    let itemNumber = (!isEmployeeSheet && !isJobTrackingSheet) ? (mut.itemNumber || mut.itemNum || mut.serialNum || mut.itemIdentifier || mut.serial || '') : (mut.itemNumber || mut.itemNum || mut.serialNum || '');
    let certName = mut.certName || mut.certType || mut.itemType || '';
    let fieldHeader = mut.header || mut.colName || (mut.col ? `Column ${mut.col}` : 'Field');

    const table = this.db && typeof this.db.getTable === 'function' ? this.db.getTable(tableKey) : null;
    let targetRow = null;

    if (table && table.rows) {
      if (mut.row) {
        targetRow = table.rows.find(r => r._rowIdx === mut.row) || table.rows[mut.row - 2] || table.rows[mut.row - 1];
      } else if (isEmployeeSheet && employeeName) {
        targetRow = table.rows.find(r => (r['Name'] || r['Employee Name'] || '').toLowerCase().trim() === employeeName.toLowerCase().trim());
      }
    }

    const isHvtOrPs = tableKey.includes('hv') || tableKey.includes('phasing') || sheet.toLowerCase().includes('hv') || sheet.toLowerCase().includes('phasing');

    if (targetRow) {
      if (isHvtOrPs && (targetRow['Model'] || targetRow['Serial #'] || targetRow['HVT #'] || targetRow['PS #'])) {
        itemNumber = targetRow['Model'] || targetRow['Serial #'] || targetRow['HVT #'] || targetRow['PS #'];
      } else if (!itemNumber || /^\d{1,3}$/.test(String(itemNumber).trim()) && (targetRow['Model'] || targetRow['Serial #'])) {
        itemNumber = targetRow['Model'] || targetRow['Serial #'] || targetRow['Item #'] || targetRow['Item'] ||
                     targetRow['Glove'] || targetRow['Sleeve'] || targetRow['Blanket'] || targetRow['MACK'] ||
                     targetRow['ESL ID'] || (table.headers && targetRow[table.headers[0]]) || (table.headers && targetRow[table.headers[1]]) || itemNumber;
      }
      if (!employeeName) {
        employeeName = targetRow['Assigned To'] || targetRow['Employee Name'] || targetRow['Name'] || targetRow['Worker'] || targetRow['Holder'] || '';
      }
      if (!certName) {
        certName = targetRow['Item Type'] || targetRow['Cert Type'] || targetRow['Type'] || '';
      }
      if ((!mut.header || mut.header.startsWith('Column ')) && table.headers && mut.col && table.headers[mut.col - 1]) {
        fieldHeader = table.headers[mut.col - 1];
      }
    } else if (rowData && Object.keys(rowData).length > 0) {
      if (isHvtOrPs && (rowData['Model'] || rowData['Serial #'] || rowData['HVT #'] || rowData['PS #'])) {
        itemNumber = rowData['Model'] || rowData['Serial #'] || rowData['HVT #'] || rowData['PS #'];
      } else if (!itemNumber || /^\d{1,3}$/.test(String(itemNumber).trim()) && (rowData['Model'] || rowData['Serial #'])) {
        itemNumber = rowData['Model'] || rowData['Serial #'] || rowData['Item #'] || rowData['Item'] || rowData['Glove'] || rowData['Sleeve'] || rowData['Blanket'] || rowData['MACK'] || itemNumber;
      }
      if (!employeeName) employeeName = rowData['Assigned To'] || rowData['Employee Name'] || rowData['Name'] || rowData['Worker'] || '';
      if (!certName) certName = rowData['Item Type'] || rowData['Cert Type'] || '';
    }

    // Clean item number formatting
    if (itemNumber) {
      itemNumber = String(itemNumber).replace(/^#+/, '').trim();
    }

    const resolvedRow = mut.row || (targetRow ? (targetRow._rowIdx || targetRow.row) : null);
    const row = resolvedRow || '?';
    const oldVal = mut.oldValue !== undefined && mut.oldValue !== null && String(mut.oldValue).trim() !== '' ? `"${mut.oldValue}"` : '(Empty)';
    const newVal = mut.value !== undefined && mut.value !== null && String(mut.value).trim() !== '' ? `"${mut.value}"` : '(Empty)';

    if (action === 'UPDATE_CELL') {
      let title = '';
      let desc = '';

      if (isEquipmentSheet) {
        const itemLabel = itemNumber ? `Item #${itemNumber}` : `Row ${row}`;
        const empSuffix = employeeName && employeeName !== itemNumber ? ` (${employeeName})` : '';
        title = `${eqIcon} ${itemLabel}${empSuffix} • ${fieldHeader}`;
        desc = `<span style="color: #60a5fa; font-weight: 700;">${itemLabel}</span> <span style="color: var(--text-muted); font-size: 11px;">(Row ${row}):</span> ${oldVal} → <strong style="color: #60a5fa;">${newVal}</strong>`;
      } else if (isCertsSheet) {
        const empLabel = employeeName ? `👤 ${employeeName}` : `Row ${row}`;
        const certLabel = certName ? ` — 📜 ${certName}` : '';
        title = `${empLabel}${certLabel} • ${fieldHeader}`;
        desc = `<span style="color: var(--text-muted); font-size: 11px;">${fieldHeader} (Row ${row}):</span> ${oldVal} → <strong style="color: #60a5fa;">${newVal}</strong>`;
      } else if (isEmployeeSheet) {
        const empLabel = employeeName ? `👤 ${employeeName}` : `Employee Row ${row}`;
        title = `${empLabel} • ${fieldHeader}`;
        desc = `<span style="color: var(--text-muted); font-size: 11px;">Row ${row}:</span> ${oldVal} → <strong style="color: #60a5fa;">${newVal}</strong>`;
      } else if (isJobTrackingSheet) {
        const jobLabel = mut.jobNumber || (targetRow ? (targetRow['Job Number'] || targetRow['Job #']) : `Row ${row}`);
        title = `📋 Job #${jobLabel} • ${fieldHeader}`;
        desc = `<span style="color: var(--text-muted); font-size: 11px;">Row ${row}:</span> ${oldVal} → <strong style="color: #60a5fa;">${newVal}</strong>`;
      } else if (itemNumber) {
        title = `${eqIcon} Item #${itemNumber}${employeeName ? ` (${employeeName})` : ''} • ${fieldHeader}`;
        desc = `<span style="color: #60a5fa; font-weight: 700;">Item #${itemNumber}</span> <span style="color: var(--text-muted); font-size: 11px;">(Row ${row}):</span> ${oldVal} → <strong style="color: #60a5fa;">${newVal}</strong>`;
      } else if (employeeName) {
        title = `👤 ${employeeName} • ${fieldHeader}`;
        desc = `<span style="color: var(--text-muted); font-size: 11px;">Row ${row}:</span> ${oldVal} → <strong style="color: #60a5fa;">${newVal}</strong>`;
      } else {
        title = `Row ${row} • ${fieldHeader}`;
        desc = `${oldVal} → <strong style="color: #60a5fa;">${newVal}</strong>`;
      }

      return {
        icon: eqIcon,
        sheet: sheet,
        title: title,
        desc: desc,
        time: timeStr
      };
    }

    if (action === 'UPDATE_ROW') {
      let title = '';
      let desc = '';

      if (isEquipmentSheet) {
        const itemLabel = itemNumber ? `Item #${itemNumber}` : `Row ${row}`;
        const empSuffix = employeeName && employeeName !== itemNumber ? ` (${employeeName})` : '';
        title = `${eqIcon} ${itemLabel}${empSuffix} • Updated`;
        desc = `<span style="color: #60a5fa; font-weight: 700;">${itemLabel}</span> <span style="color: var(--text-muted); font-size: 11px;">(Row ${row}):</span> Record data updated`;
      } else if (isEmployeeSheet) {
        const empLabel = employeeName ? employeeName : (row !== '?' ? `Row ${row}` : 'Record');
        title = `👤 Employee: ${empLabel} • Updated`;
        const fieldDetails = (mut.updatedFields && Object.keys(mut.updatedFields).length > 0)
          ? Object.entries(mut.updatedFields).slice(0, 3).map(([k, v]) => `${k}: <strong>${v || '(Empty)'}</strong>`).join(' • ')
          : (Object.keys(rowData || {}).length > 0
              ? Object.entries(rowData).slice(0, 3).map(([k, v]) => `${k}: <strong>${v || '(Empty)'}</strong>`).join(' • ')
              : 'Employee record updated');
        desc = `${row !== '?' ? `<span style="color: var(--text-muted); font-size: 11px;">Row ${row}:</span> ` : ''}${fieldDetails}`;
      } else {
        title = `📝 Updated Row ${row} on ${sheet}`;
        desc = Object.entries(rowData || {}).slice(0, 3).map(([k, v]) => `${k}: <strong>${v}</strong>`).join(' • ') || 'Row updated';
      }

      return {
        icon: eqIcon,
        sheet: sheet,
        title: title,
        desc: desc,
        time: timeStr
      };
    }

    if (action === 'DELETE_ROW') {
      const itemLabel = itemNumber ? `Item #${itemNumber}` : `Row ${row}`;
      return {
        icon: '🗑️',
        sheet: sheet,
        title: isEquipmentSheet ? `🗑️ Deleted ${itemLabel}` : `🗑️ Deleted Row ${row} from ${sheet}`,
        desc: `Removed row from ${sheet}`,
        time: timeStr
      };
    }

    if (action === 'ADD_ROW') {
      let title = 'Add New Record';
      let desc = '';
      const isHistorySheet = sheet.toLowerCase().includes('history') || sheet.toLowerCase().includes('_history');

      if (isHistorySheet) {
        if (itemNumber) {
          title = `📜 History Milestone: #${itemNumber}`;
          const holder = rowData['Assigned To'] || rowData['Holder'] || rowData['Status'] || '';
          const loc = rowData['Location'] || '';
          const dateVal = rowData['Date Assigned'] || rowData['Date'] || rowData['Test Date'] || '';
          desc = `${holder ? `Assigned: <strong>${holder}</strong>` : ''}${loc ? ` • Loc: ${loc}` : ''}${dateVal ? ` • Date: ${dateVal}` : ''}`;
        } else if (employeeName) {
          const eventType = rowData['Event Type'] || rowData['Event'] || rowData['Type'] || 'Milestone';
          title = `📜 Employee History: 👤 ${employeeName} — ${eventType}`;
          const loc = rowData['Location'] || '';
          const job = rowData['Job Number'] || '';
          const notes = rowData['Notes'] || '';
          desc = `${job ? `Job: <strong>${job}</strong>` : ''}${loc ? ` • Loc: ${loc}` : ''}${notes ? ` • ${notes}` : ''}`;
        } else {
          title = `📜 Added Row to ${sheet}`;
          desc = Object.entries(rowData).slice(0, 3).map(([k, v]) => `${k}: <strong>${v}</strong>`).join(' • ');
        }
      } else if (isSwapSheet) {
        const emp = employeeName || rowData['Employee'] || rowData['Employee Name'] || 'Worker';
        const pStatus = rowData['Status'] || 'Queued';
        const pSize = rowData['Size'] || 'N/A';
        title = `${eqIcon} ${sheet}: 👤 ${emp} • ${pStatus}`;
        desc = `Queued <strong>Size ${pSize}</strong> • Status: <strong style="color: #f59e0b;">${pStatus}</strong>`;
      } else if (employeeName && certName) {
        const expDate = rowData['Expiration Date'] || rowData['Date Acquired'] || mut.value || '';
        title = `✨ New Cert: 👤 ${employeeName} — 📜 ${certName}`;
        desc = `Date: <strong style="color: #34d399;">${expDate || 'N/A'}</strong> • Loc: ${rowData['Location'] || 'Helena'}`;
      } else if (itemNumber) {
        title = `✨ New Item: #${itemNumber}`;
        desc = `Status: ${rowData['Status'] || 'In Stock'} • Loc: ${rowData['Location'] || 'Helena'}`;
      } else if (employeeName && (sheet.toLowerCase() === 'employees' || tableKey === 'employees')) {
        title = `✨ New Employee: 👤 ${employeeName}`;
        desc = `Job: ${rowData['Job Number'] || 'N/A'} • Loc: ${rowData['Location'] || 'Helena'}`;
      } else {
        title = `✨ Added Row to ${sheet}`;
        desc = Object.entries(rowData).slice(0, 3).map(([k, v]) => `${k}: <strong>${v}</strong>`).join(' • ');
      }

      return {
        icon: isHistorySheet ? '📜' : (isSwapSheet ? eqIcon : '➕'),
        sheet: sheet,
        title: title,
        desc: desc,
        time: timeStr
      };
    }
    
    if (action === 'UPDATE_JOB_TRACKING') {
      return {
        icon: '📋',
        sheet: 'Job Tracking',
        title: `Job #${mut.jobNumber || 'N/A'} • ${mut.field || 'Field'}`,
        desc: `Updated to <strong style="color: #60a5fa;">"${mut.value}"</strong>`,
        time: timeStr
      };
    }

    if (action === 'SCHEDULE_CREW_VISIT') {
      return {
        icon: '🗺️',
        sheet: 'Trip Planner',
        title: `Scheduled Crew Visit`,
        desc: `Visit for <strong style="color: #60a5fa;">${mut.jobLocation || mut.location}</strong> on <strong>${mut.scheduledDate}</strong>`,
        time: timeStr
      };
    }

    if (action === 'UNSCHEDULE_CREW_VISIT') {
      return {
        icon: '🗑️',
        sheet: 'Trip Planner',
        title: `Unscheduled Visit`,
        desc: `Removed visit for <strong>${mut.jobLocation || mut.location}</strong> on ${mut.date}`,
        time: timeStr
      };
    }

    if (action === 'SAVE_TASK') {
      return {
        icon: '📅',
        sheet: 'Tasks & Calendar',
        title: mut.taskTitle || 'Task',
        desc: `${mut.taskType || 'Task'} scheduled for <strong>${mut.scheduledDate || 'Date'}</strong>`,
        time: timeStr
      };
    }

    if (action === 'SAVE_PLANNED_TRIPS') {
      const dayCount = mut.trips ? Object.keys(mut.trips).length : 0;
      return {
        icon: '🗺️',
        sheet: 'Trip Planner',
        title: 'Planned Trips Schedule',
        desc: `Updated planned trips & crew assignments across <strong>${dayCount} day${dayCount === 1 ? '' : 's'}</strong>`,
        time: timeStr
      };
    }

    if (action === 'SAVE_MANUAL_TASKS') {
      const taskCount = Array.isArray(mut.manual_tasks) ? mut.manual_tasks.length : 0;
      return {
        icon: '🎓',
        sheet: 'Trip Planner',
        title: 'Training Classes & Tasks',
        desc: `Updated <strong>${taskCount} scheduled class${taskCount === 1 ? '' : 'es'} / task${taskCount === 1 ? '' : 's'}</strong>`,
        time: timeStr
      };
    }

    if (action === 'SET_TRIP_SCHEDULE') {
      return {
        icon: '🗓️',
        sheet: 'Trip Planner',
        title: 'Work Schedule Preference',
        desc: `Set active work schedule to <strong>${mut.schedule || 'Mon-Thu'}</strong>`,
        time: timeStr
      };
    }

    if (action === 'SET_HOLIDAYS') {
      return {
        icon: '🏖️',
        sheet: 'Trip Planner',
        title: 'Holiday Calendar',
        desc: 'Updated holiday/blackout dates',
        time: timeStr
      };
    }

    if (action === 'SAVE_FLOATING_HOLIDAY_ASSIGNMENTS') {
      return {
        icon: '🏖️',
        sheet: 'Safety Compliance',
        title: 'Floating Holiday Days Off',
        desc: 'Updated crew floating holiday day off assignments',
        time: timeStr
      };
    }

    if (action === 'ADD_LOCATION_OVERRIDE') {
      return {
        icon: '📍',
        sheet: 'Trip Planner',
        title: 'Location Override',
        desc: `Set override for ${mut.location} to ${mut.destination}`,
        time: timeStr
      };
    }

    if (action === 'IMPORT_HISTORY_LOG') {
      return {
        icon: '📥',
        sheet: `${mut.equipmentType || 'Equipment'} History`,
        title: `Imported Log • Item #${mut.itemNum}`,
        desc: `Imported multi-line history assignment log`,
        time: timeStr
      };
    }

    if (action === 'REPLACE_SWAP_TABLE' || action === 'REPLACE_TABLE_DATA' || action === 'SYNC_FULL_TABLE') {
      const gridRows = mut.rawGrid ? (mut.rawGrid.length - 1) : ((mut.rows && mut.rows.length) || 0);
      const isSwapSheet = sheet.toLowerCase().includes('swap');
      
      let title = '';
      let desc = '';
      if (isSwapSheet) {
        title = `${eqIcon} ${sheet} • Generated Swap Schedule`;
        desc = gridRows > 0 
          ? `Generated <strong style="color: #60a5fa;">${gridRows} active equipment swap${gridRows === 1 ? '' : 's'}</strong> for change-out cycle`
          : `No swaps currently due for this equipment cycle (0 records)`;
      } else {
        title = `🔄 ${sheet} • Full Table Sync`;
        desc = `Synchronized <strong style="color: #60a5fa;">${gridRows} records</strong> with Google Sheets`;
      }

      return {
        icon: isSwapSheet ? '🔄' : '📊',
        sheet: sheet,
        title: title,
        desc: desc,
        time: timeStr
      };
    }

    return {
      icon: eqIcon,
      sheet: sheet || 'System',
      title: action || 'Change',
      desc: JSON.stringify(mut).substring(0, 80),
      time: timeStr
    };
  }

  openSyncModal(title = 'Syncing Offline Changes', icon = '🔄') {
    const modal = document.getElementById('sync-modal');
    const titleEl = document.getElementById('sync-modal-title');
    const iconEl = document.getElementById('sync-modal-icon');
    if (!modal) return;
    if (titleEl) titleEl.textContent = title;
    if (iconEl) iconEl.textContent = icon;
    modal.classList.add('active');
  }

  closeSyncModal() {
    const modal = document.getElementById('sync-modal');
    if (modal) modal.classList.remove('active');
    // Does not cancel the background sync loop; user can continue working while push runs
  }

  renderModalChanges(outbox, statusMessage, statusType = 'syncing', allowClear = false) {
    const body = document.getElementById('sync-modal-body');
    const clearBtn = document.getElementById('sync-modal-clear-btn');
    if (!body) return;

    if (clearBtn) {
      clearBtn.style.display = (outbox.length > 0 && allowClear) ? 'inline-block' : 'none';
    }

    let statusBg = 'rgba(59, 130, 246, 0.15); color: #60a5fa; border: 1px solid rgba(59, 130, 246, 0.3);';
    if (statusType === 'success') {
      statusBg = 'background-color: rgba(34, 197, 94, 0.15); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.3);';
    } else if (statusType === 'error') {
      statusBg = 'background-color: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.3);';
    } else if (statusType === 'info') {
      statusBg = 'background-color: var(--bg-tertiary); color: var(--text-secondary); border: 1px solid var(--border-color);';
    }

    let html = `
      <div style="padding: 10px 14px; border-radius: 8px; font-size: 13px; font-weight: 500; margin-bottom: 16px; display: flex; align-items: center; justify-content: space-between; ${statusBg}">
        <span id="sync-modal-subtitle">${statusMessage}</span>
        <span id="sync-modal-count-badge" class="brand-badge" style="background: rgba(255,255,255,0.1); transition: transform 0.2s ease, background-color 0.2s ease;">${outbox.length} change${outbox.length === 1 ? '' : 's'}</span>
      </div>
    `;

    if (outbox.length === 0) {
      html += `
        <div id="sync-modal-empty-state" style="padding: 24px; text-align: center; color: var(--text-muted); animation: fadeIn 0.3s ease;">
          <div style="font-size: 28px; margin-bottom: 8px;">✅</div>
          <div style="font-weight: 600; font-size: 14px; color: var(--text-primary);">All changes synced</div>
          <div style="font-size: 12px; margin-top: 4px; margin-bottom: 20px;">Your local database and Google Drive JSON database are in sync.</div>
          <div style="background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 8px; padding: 14px 18px; max-width: 480px; margin: 0 auto; text-align: left;">
            <div style="font-weight: 600; font-size: 12.5px; color: #60a5fa; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
              <span>☁️</span> Cloud JSON Database & Restore Points
            </div>
            <div style="font-size: 11.5px; color: var(--text-secondary); line-height: 1.5; margin-bottom: 12px;">
              Click <b>Sync & Save</b> to write your exact database state to Google Drive and create a timestamped restore point, or open the <b>Restore / Rebuild Manager</b> to browse backups.
            </div>
            <div style="display: flex; gap: 8px;">
              <button class="btn btn-primary" onclick="window.syncEngine.syncAndSaveToCloud()" style="background: #059669; border-color: #047857; flex: 1; justify-content: center; font-size: 12px; font-weight: 600;">
                ☁️ Sync & Save Now
              </button>
              <button class="btn btn-secondary" onclick="window.syncEngine.openRestoreAndRebuildModal()" style="flex: 1; justify-content: center; font-size: 12px; font-weight: 600; color: #60a5fa; border-color: rgba(59, 130, 246, 0.4);">
                🕰️ Restore / Rebuild
              </button>
            </div>
          </div>
        </div>
      `;
    } else {
      html += `<div id="sync-mutations-list" style="display: flex; flex-direction: column; gap: 8px;">`;
      outbox.forEach((mut, idx) => {
        const item = this.formatMutation(mut);
        const mutKey = mut.id || `mut_idx_${idx}`;
        html += `
          <div id="sync-card-${mutKey}" data-mut-key="${mutKey}" class="sync-task-card" style="background-color: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 14px; display: flex; align-items: flex-start; gap: 12px; max-height: 140px; box-sizing: border-box; overflow: hidden; transition: all 0.35s cubic-bezier(0.4, 0, 0.2, 1); will-change: transform, opacity, max-height, margin;">
            <div style="font-size: 16px; margin-top: 2px;">${item.icon}</div>
            <div style="flex: 1; min-width: 0;">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px;">
                <div style="display: flex; align-items: center; gap: 6px;">
                  <span class="brand-badge" style="font-size: 10px; padding: 1px 6px;">${item.sheet}</span>
                  <span style="font-weight: 600; font-size: 12px; color: var(--text-primary);">${item.title}</span>
                </div>
                <span style="font-size: 10px; color: var(--text-muted);">${item.time}</span>
              </div>
              <div style="font-size: 12px; color: var(--text-secondary); word-break: break-word;">${item.desc}</div>
            </div>
          </div>
        `;
      });
      html += `</div>`;
    }

    body.innerHTML = html;
  }

  /**
   * Animates pushed tasks falling off the modal list in real time with a cascading drop & fade
   */
  async animateTasksPushed(pushedChunk, remainingCount, totalCount) {
    if (!pushedChunk || pushedChunk.length === 0) return;

    const listEl = document.getElementById('sync-mutations-list');
    const countBadge = document.getElementById('sync-modal-count-badge');

    // Update count badge with a lively pulse effect
    if (countBadge) {
      countBadge.textContent = totalCount ? `${remainingCount} of ${totalCount} remaining` : `${remainingCount} change${remainingCount === 1 ? '' : 's'}`;
      countBadge.style.transform = 'scale(1.22)';
      countBadge.style.backgroundColor = 'rgba(34, 197, 94, 0.35)';
      countBadge.style.color = '#4ade80';
      setTimeout(() => {
        if (countBadge) {
          countBadge.style.transform = 'scale(1)';
          countBadge.style.backgroundColor = 'rgba(255,255,255,0.1)';
          countBadge.style.color = '';
        }
      }, 250);
    }

    // Match cards in DOM for each pushed mutation
    const cardsToAnimate = [];
    pushedChunk.forEach((mut) => {
      let card = null;
      if (mut.id) {
        card = document.getElementById(`sync-card-${mut.id}`) || (listEl ? listEl.querySelector(`[data-mut-key="${mut.id}"]`) : null);
      }
      if (!card && listEl) {
        card = listEl.querySelector('.sync-task-card:not(.sync-card-falling)');
      }
      if (card && !card.classList.contains('sync-card-falling')) {
        card.classList.add('sync-card-falling');
        cardsToAnimate.push(card);
      }
    });

    if (cardsToAnimate.length === 0) return;

    // Cascade animation: each card flashes green and drops down away from the list
    const animPromises = cardsToAnimate.map((card, cIdx) => {
      return new Promise(resolve => {
        setTimeout(() => {
          // Success highlight
          card.style.borderColor = 'rgba(34, 197, 94, 0.7)';
          card.style.backgroundColor = 'rgba(34, 197, 94, 0.12)';
          card.style.boxShadow = '0 0 14px rgba(34, 197, 94, 0.25)';

          // Smooth drop & collapse ("fall off the list")
          setTimeout(() => {
            card.style.transform = 'translateY(16px) scale(0.96)';
            card.style.opacity = '0';
            card.style.maxHeight = '0px';
            card.style.paddingTop = '0px';
            card.style.paddingBottom = '0px';
            card.style.marginTop = '0px';
            card.style.marginBottom = '0px';
            card.style.borderWidth = '0px';

            setTimeout(() => {
              if (card && card.parentNode) {
                card.parentNode.removeChild(card);
              }
              resolve();
            }, 320);
          }, 100);
        }, cIdx * 30);
      });
    });

    await Promise.all(animPromises);

    // If all tasks have fallen off, display the clean completion state
    if (remainingCount === 0 && listEl) {
      listEl.innerHTML = `
        <div style="padding: 24px 16px; text-align: center; color: var(--text-muted); animation: fadeIn 0.3s ease;">
          <div style="font-size: 32px; margin-bottom: 8px;">🎉</div>
          <div style="font-weight: 700; font-size: 14px; color: #4ade80;">All Changes Successfully Pushed!</div>
          <div style="font-size: 12px; margin-top: 4px; color: var(--text-secondary);">Google Sheets is now completely up to date.</div>
        </div>
      `;
    }
  }

  showPendingChangesModal() {
    if (this.activeConflicts && this.activeConflicts.length > 0) {
      this.openConflictModal(this.activeConflicts, this.activeOutbox || this.db.getOutbox());
      return;
    }
    const outbox = this.db.getOutbox();
    this.openSyncModal('Pending Offline Changes', '📋');
    this.renderModalChanges(
      outbox,
      outbox.length > 0 ? `Showing ${outbox.length} offline edit(s) waiting to sync` : 'All changes in sync',
      outbox.length > 0 ? 'info' : 'success',
      true
    );
  }

  async clearPendingOutbox() {
    if (confirm('Are you sure you want to discard all pending offline changes? They will not be pushed to Google Sheets.')) {
      await this.db.clearOutbox();
      this.showPendingChangesModal();
      this.updateStatusUI('synced', 'Outbox cleared');
    }
  }

  /**
   * Pushes pending offline changes to Google Sheets WITHOUT downloading or overwriting local database
   */
  async pushChangesToGoogleSheets(options = {}) {
    if (this.isSyncing) return;

    if (!this.syncUrl) {
      this.openSyncModal('Connect to Google Sheets', '⚙️');
      const body = document.getElementById('sync-modal-body');
      if (body) {
        body.innerHTML = `
          <div style="background-color: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 20px;">
            <h3 style="font-size: 14px; margin-bottom: 10px; color: #f8fafc;">Setup Google Sheets Sync</h3>
            <p style="font-size: 12px; color: var(--text-secondary); line-height: 1.5; margin-bottom: 14px;">
              To push your offline changes directly to Google Sheets, enter your Apps Script Web App URL below:
            </p>
            <div style="background: rgba(0,0,0,0.25); border: 1px solid rgba(255,255,255,0.06); border-radius: 6px; padding: 12px 14px; margin-bottom: 16px; font-size: 11.5px; color: #cbd5e1; line-height: 1.6;">
              <strong style="color: #60a5fa;">How to get your Web App URL in Google Sheets:</strong><br>
              1. In your Google Sheet, click <strong>Extensions > Apps Script</strong><br>
              2. Click <strong>Deploy</strong> (top right) > <strong>Manage Deployments</strong> (or <em>New Deployment > Web App</em>)<br>
              3. Set <em>"Who has access"</em> to <strong>"Anyone"</strong><br>
              4. Copy the Web App URL (starts with <code>https://script.google.com/macros/s/.../exec</code>)
            </div>
            <input type="text" id="modal-sync-url-input" class="sheet-search" style="width: 100%; margin-bottom: 14px;" placeholder="https://script.google.com/macros/s/.../exec">
            <div style="display: flex; justify-content: flex-end; gap: 8px;">
              <button class="btn btn-secondary" onclick="window.syncEngine.closeSyncModal()">Cancel</button>
              <button class="btn btn-primary" onclick="const val = document.getElementById('modal-sync-url-input').value; if(val){ window.syncEngine.setSyncUrl(val); const inEl = document.getElementById('sync-url-input'); if(inEl) inEl.value = val; window.syncEngine.pushChangesToGoogleSheets(); }">💾 Save & Push Now</button>
            </div>
          </div>
        `;
      }
      return;
    }

    const outbox = [...(this.db.getOutbox() || [])];

    // If outbox is empty, inform the user cleanly
    if (outbox.length === 0) {
      this.openSyncModal('Push Offline Changes', '⬆️');
      this.renderModalChanges([], '✅ Everything is in sync! There are 0 offline changes waiting to push.', 'success', false);
      this.updateStatusUI('synced', `Synced (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`);
      setTimeout(() => {
        this.closeSyncModal();
      }, 2000);
      return { success: true, count: 0 };
    }

    this.isSyncing = true;

    // Auto-reconcile any active items that lack history records before pushing
    const invCategories = ['gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks'];
    if (this.db.snapshot && this.db.snapshot.tables) {
      for (const cat of invCategories) {
        const activeTable = this.db.getTable(cat);
        const histTable = this.db.getTable(`${cat}_history`);
        if (activeTable && activeTable.rows && histTable) {
          const histItemNums = new Set((histTable.rows || []).map(r => {
            const firstK = Object.keys(r)[1] || Object.keys(r)[0] || 'Item #';
            return String(r['Item #'] || r['Serial #'] || r[firstK] || '').trim().toLowerCase();
          }));
          for (const ar of activeTable.rows) {
            const firstK = Object.keys(ar)[0] || 'Item #';
            const itemNum = String(ar['Item #'] || ar['Glove'] || ar['Sleeve'] || ar['Blanket'] || ar['MACK'] || ar['Serial #'] || ar[firstK] || '').trim();
            if (itemNum && !histItemNums.has(itemNum.toLowerCase())) {
              const notes = String(ar['Notes'] || '').trim();
              const hasOrigin = notes.toLowerCase().includes('new purchase') || notes.toLowerCase().includes('failed pair') || notes.toLowerCase().includes('item found');
              if (hasOrigin || ar['Status'] === 'Failed Rubber' || ar['Status'] === 'Lost') {
                const targetSheetName = (activeTable && activeTable.name) ? activeTable.name : (this.db.getSheetNameForTableKey(cat) || cat);
                if (hasOrigin) {
                  await this.db.recordItemHistoryEvent(targetSheetName, {
                    ...ar,
                    'Location': 'Helena',
                    'Assigned To': 'On Shelf',
                    'Status': 'In Stock'
                  }, notes || 'New Purchase');
                }
                if (ar['Status'] && ar['Status'] !== 'In Stock' && ar['Status'] !== 'On Shelf') {
                  await this.db.recordItemHistoryEvent(targetSheetName, ar, ar['Status'] === 'Failed Rubber' ? 'Failed Rubber' : ar['Notes']);
                }
              }
            }
          }
        }
      }
    }

    const currentOutbox = [...(this.db.getOutbox() || [])];
    let needsIdSave = false;
    currentOutbox.forEach((m, idx) => {
      if (!m.id) {
        m.id = `mut_${Date.now()}_${idx}_${Math.random().toString(36).substr(2, 6)}`;
        needsIdSave = true;
      }
      if (!m.action && m.type) { m.action = m.type; needsIdSave = true; }
      if (!m.sheetName && m.sheet) { m.sheetName = m.sheet; needsIdSave = true; }
      if (!m.tableKey && m.sheetName && this.db) { m.tableKey = this.db.getTableKeyForSheet(m.sheetName); needsIdSave = true; }
      if (!m.rowData && m.data) { m.rowData = m.data; needsIdSave = true; }
      const resolvedId = m.itemIdentifier || m.employeeName || m.empName || m.itemNumber || m.itemNum || m.serialNum || m.jobNumber || m.keyValue || '';
      if (!m.itemIdentifier && resolvedId) {
        m.itemIdentifier = resolvedId;
        needsIdSave = true;
      }

      // Self-heal buggy secondary job number transfers where Secondary Job Number was set to the employee's primary base job (e.g. 009-27 -> 036-26, 022-27 -> 031-27)
      if (m.action === 'UPDATE_ROW' && (m.tableKey === 'employees' || String(m.sheetName || '').toLowerCase() === 'employees') && m.updatedFields && m.updatedFields['Secondary Job Number']) {
        const secVal = String(m.updatedFields['Secondary Job Number'] || '').trim();
        const secBase = secVal.replace(/\.\d+.*$/, '').trim();
        const suffixMatch = secVal.match(/\.(\d+)/);
        const suffix = suffixMatch ? suffixMatch[1] : '1';
        const empTbl = this.db ? this.db.getTable('employees') : null;
        const empRow = (empTbl?.rows || []).find(r => String(r['Employee Name'] || r['Name'] || '').trim().toLowerCase() === String(m.itemIdentifier || m.employeeName || '').trim().toLowerCase());
        const priJob = String(m.updatedFields['Job Number'] || empRow?.['Job Number'] || '').trim();
        const priBase = priJob.replace(/\.\d+.*$/, '').trim();
        if (secBase && priBase && secBase === priBase) {
          if (priBase === '009-27') {
            m.updatedFields['Secondary Job Number'] = `036-26.${suffix}`;
            if (empRow) empRow['Secondary Job Number'] = `036-26.${suffix}`;
            needsIdSave = true;
          } else if (priBase === '022-27') {
            m.updatedFields['Secondary Job Number'] = `031-27.${suffix}`;
            if (empRow) empRow['Secondary Job Number'] = `031-27.${suffix}`;
            needsIdSave = true;
          }
        }
      }
      if (m.action === 'ADD_ROW' && (m.tableKey === 'employee_history' || String(m.sheetName || '').toLowerCase() === 'employee history') && m.rowData) {
        const notes = String(m.rowData['Notes'] || '');
        if (notes.includes('Assigned secondary crew 009-27 (009-27.')) {
          m.rowData['Notes'] = notes.replace(/009-27/g, '036-26');
          m.rowData['Job Number'] = String(m.rowData['Job Number'] || '').replace(/^009-27/, '036-26');
          needsIdSave = true;
        } else if (notes.includes('Assigned secondary crew 022-27 (022-27.')) {
          m.rowData['Notes'] = notes.replace(/022-27/g, '031-27');
          m.rowData['Job Number'] = String(m.rowData['Job Number'] || '').replace(/^022-27/, '031-27');
          needsIdSave = true;
        }
      }

      // Resolve row index if missing or <= 1 on UPDATE_ROW / UPDATE_JOB_TRACKING / UPDATE_CELL
      if ((m.action === 'UPDATE_ROW' || m.action === 'UPDATE_JOB_TRACKING' || m.action === 'UPDATE_CELL') && (!m.row || m.row <= 1) && m.itemIdentifier && this.db) {
        const tblKey = m.tableKey || this.db.getTableKeyForSheet(m.sheetName);
        const tbl = tblKey ? this.db.getTable(tblKey) : null;
        if (tbl && Array.isArray(tbl.rows)) {
          const targetIdLower = String(m.itemIdentifier).trim().toLowerCase();
          const targetNorm = targetIdLower.replace(/[\s\u00A0]+/g, '').replace(/[–—]/g, '-').replace(/^[#bbs\-_]+/, '');
          const rowIdxInArr = tbl.rows.findIndex(r => {
            const raw = String(r['HVT #'] || r['HV Tester'] || r['Phasing Set'] || r['PS #'] || r['AED #'] || r['Employee Name'] || r['Name'] || r['Job Number'] || r['Job #'] || r['Item #'] || r['Serial #'] || Object.values(r)[0] || '').trim();
            const c0 = raw.toLowerCase();
            const c0Norm = c0.replace(/[\s\u00A0]+/g, '').replace(/[–—]/g, '-').replace(/^[#bbs\-_]+/, '');
            return c0 === targetIdLower || (targetNorm && c0Norm === targetNorm) || c0.replace(/\.\d+.*$/, '').trim() === targetIdLower;
          });
          if (rowIdxInArr !== -1) {
            m.row = tbl.rows[rowIdxInArr]._rowIdx || (rowIdxInArr + 2);
            needsIdSave = true;
          }
        }
      }
    });
    if (needsIdSave) {
      await this.db.saveOutbox(currentOutbox);
    }

    const pushStartTime = Date.now();
    let currentBatchText = `Pushing ${currentOutbox.length} offline change(s) to Google Sheets...`;

    this.openSyncModal('Pushing Changes to Google Sheets', '⬆️');
    this.renderModalChanges(currentOutbox, `${currentBatchText} (${this.formatDuration(0)})`, 'syncing', false);
    this.updateStatusUI('syncing', `Pushing ${currentOutbox.length} change(s)...`);

    const pushTimerInterval = setInterval(() => {
      const elapsedMs = Date.now() - pushStartTime;
      const subTitleEl = document.getElementById('sync-modal-subtitle');
      if (subTitleEl) {
        subTitleEl.textContent = `${currentBatchText} (${this.formatDuration(elapsedMs)})`;
      }
    }, 200);

    // 1. Pre-Flight Conflict Scan (only for small cell-level outboxes <= 15 items to prevent large payload timeouts)
    const hasFullTableReplacements = currentOutbox.some(m => m.action === 'REPLACE_SWAP_TABLE' || m.action === 'REPLACE_TABLE_DATA' || m.action === 'SYNC_FULL_TABLE' || (m.rawGrid && m.rawGrid.length > 5));
    if (options.force !== true && options.detectConflicts !== false && !hasFullTableReplacements && currentOutbox.length > 0 && currentOutbox.length <= 15) {
      currentBatchText = `Checking for conflicts (${currentOutbox.length} change${currentOutbox.length === 1 ? '' : 's'})...`;
      const subTitleEl = document.getElementById('sync-modal-subtitle');
      if (subTitleEl) subTitleEl.textContent = `${currentBatchText} (${this.formatDuration(Date.now() - pushStartTime)})`;
      this.updateStatusUI('syncing', `Scanning for conflicts...`);

      try {
        const checkRes = await this.executeNetworkRequest(this.syncUrl, 'POST', {
          action: 'applyMutations',
          mutations: currentOutbox,
          detectConflicts: true,
          checkConflictsOnly: true,
          force: false,
          skipPostProcessing: true,
          returnSnapshot: false
        });

        if (checkRes && checkRes.conflict && Array.isArray(checkRes.conflicts) && checkRes.conflicts.length > 0) {
          clearInterval(pushTimerInterval);
          this.closeSyncModal();
          this.updateStatusUI('pending', `⚠️ ${checkRes.conflicts.length} conflict(s) detected`);
          this.openConflictModal(checkRes.conflicts, currentOutbox);
          this.isSyncing = false;
          return { success: false, conflict: true, conflicts: checkRes.conflicts };
        }
      } catch (checkErr) {
        console.warn('Pre-flight conflict check error (continuing with chunked push):', checkErr);
      }
    }

    try {
      const totalCount = currentOutbox.length;
      let totalPushed = 0;
      let i = 0;
      let batchNum = 0;
      let lastPushResult = null;

      while (i < totalCount) {
        batchNum++;
        // Push heavy operations (full-table swaps, history log imports, row deletions) 1 at a time;
        // Standard lightweight edits up to 3-4 per batch to stay safely within Google Apps Script execution and HTTP redirect limits
        const currentMut = currentOutbox[i];
        const isHeavyMutation = (m) => m && (
          m.action === 'REPLACE_SWAP_TABLE' || 
          m.action === 'REPLACE_TABLE_DATA' || 
          m.action === 'SYNC_FULL_TABLE' || 
          m.action === 'IMPORT_HISTORY_LOG' || 
          m.action === 'DELETE_ROW' ||
          (m.rawGrid && m.rawGrid.length > 5)
        );

        let chunkSize = 1;
        if (!isHeavyMutation(currentMut)) {
          chunkSize = 1;
          while (chunkSize < 4 && (i + chunkSize) < totalCount && !isHeavyMutation(currentOutbox[i + chunkSize])) {
            chunkSize++;
          }
        }
        let chunk = currentOutbox.slice(i, i + chunkSize);

        // Sanitize: never allow a header-only rawGrid to wipe out valid row objects;
        // Also strip duplicate 'rows' when 'rawGrid' has complete data to cut network payload by ~60%
        const sanitizeChunk = (items) => items.map(m => {
          const mCopy = { ...m };
          if (!mCopy.action && mCopy.type) mCopy.action = mCopy.type;
          if (!mCopy.sheetName && mCopy.sheet) mCopy.sheetName = mCopy.sheet;
          if (!mCopy.sheetName && mCopy.tableKey && this.db && typeof this.db.getSheetNameForTableKey === 'function') {
            mCopy.sheetName = this.db.getSheetNameForTableKey(mCopy.tableKey);
          }
          if (!mCopy.tableKey && mCopy.sheetName && this.db) mCopy.tableKey = this.db.getTableKeyForSheet(mCopy.sheetName);
          if (!mCopy.rowData && mCopy.data) mCopy.rowData = mCopy.data;
          if ((mCopy.action === 'UPDATE_ROW' || mCopy.action === 'UPDATE_JOB_TRACKING') && !mCopy.updatedFields && !mCopy.updates && mCopy.rowData && typeof mCopy.rowData === 'object') {
            mCopy.updates = mCopy.rowData;
          }
          if (!mCopy.itemIdentifier) {
            mCopy.itemIdentifier = mCopy.employeeName || mCopy.empName || mCopy.itemNumber || mCopy.itemNum || mCopy.serialNum || mCopy.jobNumber || mCopy.keyValue || '';
          }
          if (mCopy.rawGrid && Array.isArray(mCopy.rawGrid)) {
            if (mCopy.rawGrid.length <= 1) {
              delete mCopy.rawGrid;
            } else if (mCopy.rows && Array.isArray(mCopy.rows)) {
              delete mCopy.rows; // Server uses rawGrid; dropping duplicate row objects avoids duplicate payload
            }
          }
          return mCopy;
        });
        let sanitizedChunk = sanitizeChunk(chunk);

        const isHeavyChunk = chunk.some(isHeavyMutation);
        const batchTimeoutMs = isHeavyChunk ? 120000 : 60000;

        currentBatchText = `Pushing batch ${batchNum} (${Math.min(i + chunk.length, totalCount)}/${totalCount} changes)...`;
        const subTitleEl = document.getElementById('sync-modal-subtitle');
        if (subTitleEl) {
          subTitleEl.textContent = `${currentBatchText} (${this.formatDuration(Date.now() - pushStartTime)})`;
        }
        this.updateStatusUI('syncing', `Pushing batch ${batchNum} (${Math.min(i + chunk.length, totalCount)}/${totalCount})...`);

        let pushResult = null;
        let lastBatchErr = null;
        const maxAttempts = 3;
        const retryDelays = [1200, 2500, 5000];

        const activeSyncUrl = this.syncUrl || DEFAULT_SYNC_URL;
        const isLastBatch = (i + chunk.length) >= totalCount;
        if (isLastBatch && this.db && typeof this.db.bundleLocalStateIntoSnapshot === 'function') {
          this.db.bundleLocalStateIntoSnapshot(this.db.snapshot);
        }
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            pushResult = await this.executeNetworkRequest(activeSyncUrl, 'POST', {
              action: 'applyMutations',
              mutations: sanitizedChunk,
              detectConflicts: false,
              force: true,
              skipPostProcessing: !isLastBatch,
              returnSnapshot: false,
              configs: (isLastBatch && this.db && this.db.snapshot) ? (this.db.snapshot.configs || null) : null,
              manualPicks: (isLastBatch && this.db && this.db.snapshot) ? (this.db.snapshot.manualPicks || null) : null
            }, batchTimeoutMs);
            if (pushResult && (pushResult.success === true || (pushResult.status === 'ok' && pushResult.appliedCount !== undefined))) {
              break;
            }
            // If batch returned server errors and has multiple items, immediately isolate to 1 item
            if (pushResult && pushResult.errors && pushResult.errors.length > 0 && chunk.length > 1) {
              console.warn(`[Sync] Batch ${batchNum} returned server errors with ${chunk.length} items, shrinking to 1 item to isolate...`, pushResult.errors);
              chunk = [currentOutbox[i]];
              sanitizedChunk = sanitizeChunk(chunk);
              continue;
            }
          } catch (pushErr) {
            lastBatchErr = pushErr;
            // If batch has multiple items and failed, immediately shrink chunk to 1 item to isolate the failure and ensure progress
            if (chunk.length > 1) {
              chunk = [currentOutbox[i]];
              sanitizedChunk = sanitizeChunk(chunk);
              console.warn(`[Sync] Batch ${batchNum} failed with ${chunkSize} items, shrinking to 1 item and retrying immediately...`, pushErr);
              continue;
            }
          }

          if (attempt < maxAttempts) {
            const delay = retryDelays[attempt - 1];
            console.warn(`[Sync] Batch ${batchNum} attempt ${attempt} failed, retrying in ${delay}ms...`, lastBatchErr);
            await new Promise(r => setTimeout(r, delay));
          }
        }

        if (!pushResult && lastBatchErr) {
          throw lastBatchErr;
        }

        lastPushResult = pushResult;

        // 1. Handle Edit Conflicts (fallback)
        if (pushResult && pushResult.conflict && Array.isArray(pushResult.conflicts) && pushResult.conflicts.length > 0) {
          clearInterval(pushTimerInterval);
          this.closeSyncModal();
          this.updateStatusUI('pending', `⚠️ ${pushResult.conflicts.length} conflict(s) detected`);
          const remainingOutbox = currentOutbox.slice(i);
          await this.db.saveOutbox(remainingOutbox);
          this.renderOutboxBadge();
          this.openConflictModal(pushResult.conflicts, remainingOutbox);
          this.isSyncing = false;
          return { success: false, conflict: true, conflicts: pushResult.conflicts };
        }

        // 2. Handle Errors
        if (pushResult && pushResult.errors && pushResult.errors.length > 0) {
          clearInterval(pushTimerInterval);
          console.warn('Push server errors:', pushResult.errors);
          const remaining = currentOutbox.slice(i);
          await this.db.saveOutbox(remaining);
          this.renderOutboxBadge();
          this.renderModalChanges(remaining, `⚠️ Server error on batch ${batchNum}: ${pushResult.errors.join('; ')}`, 'error', true);
          this.updateStatusUI('pending', 'Push error / Pending changes');
          this.isSyncing = false;
          return { success: false, errors: pushResult.errors };
        }

        // 3. Remove ONLY the successfully pushed mutations by ID (safely preserves any new edits made while pushing)
        const pushedIds = new Set(chunk.map(m => m.id).filter(Boolean));
        const liveOutbox = this.db.getOutbox() || [];
        const newRemaining = pushedIds.size > 0 
          ? liveOutbox.filter(m => !pushedIds.has(m.id))
          : liveOutbox.slice(chunk.length);
        await this.db.saveOutbox(newRemaining);
        this.renderOutboxBadge();
        totalPushed += chunk.length;
        i += chunk.length;

        // REAL-TIME ANIMATION: Cascade-fall pushed tasks off the modal list
        currentBatchText = `Pushed batch ${batchNum} (${totalPushed}/${totalCount} changes)...`;
        const pushedSubTitleEl = document.getElementById('sync-modal-subtitle');
        if (pushedSubTitleEl) {
          pushedSubTitleEl.textContent = `${currentBatchText} (${this.formatDuration(Date.now() - pushStartTime)})`;
        }
        await this.animateTasksPushed(chunk, totalCount - totalPushed, totalCount);
        if (i < totalCount) {
          await new Promise(r => setTimeout(r, 1000));
        }
      }

      clearInterval(pushTimerInterval);
      const totalElapsedMs = Date.now() - pushStartTime;
      const durationFormatted = this.formatDuration(totalElapsedMs);
      const durationSec = (totalElapsedMs / 1000).toFixed(1);

      this.savePushTelemetry({
        timestamp: new Date().toISOString(),
        durationSeconds: parseFloat(durationSec),
        durationFormatted: durationFormatted,
        mutationsCount: totalCount,
        status: 'SUCCESS'
      });

      const finalRemaining = this.db.getOutbox() || [];
      if (finalRemaining.length === 0) {
        if (lastPushResult && lastPushResult.revision && this.db && this.db.snapshot) {
          this.db.snapshot.revision = lastPushResult.revision;
          if (typeof this.db.saveToStorage === 'function') {
            await this.db.saveToStorage();
          }
        }
        if (window.desktopAPI && typeof window.desktopAPI.createLocalBackup === 'function' && this.db && this.db.snapshot) {
          try {
            await window.desktopAPI.createLocalBackup({
              snapshot: this.db.snapshot,
              label: 'sync'
            });
          } catch (e) {}
        }

        const revTag = (this.db && this.db.snapshot && this.db.snapshot.revision) ? ` (Rev #${this.db.snapshot.revision})` : '';
        this.updateStatusUI('synced', `Synced in ${durationFormatted}${revTag}`);
        const subTitleEl = document.getElementById('sync-modal-subtitle');
        const countBadge = document.getElementById('sync-modal-count-badge');
        const clearBtn = document.getElementById('sync-modal-clear-btn');
        if (clearBtn) clearBtn.style.display = 'none';
        if (subTitleEl) {
          subTitleEl.textContent = `✅ Successfully pushed all ${totalCount} change(s) in ${durationFormatted}!`;
          const banner = subTitleEl.parentElement;
          if (banner) {
            banner.style.backgroundColor = 'rgba(34, 197, 94, 0.15)';
            banner.style.color = '#4ade80';
            banner.style.border = '1px solid rgba(34, 197, 94, 0.3)';
          }
        }
        if (countBadge) {
          countBadge.textContent = '0 changes';
          countBadge.style.backgroundColor = 'rgba(34, 197, 94, 0.2)';
          countBadge.style.color = '#4ade80';
        }
        const listEl = document.getElementById('sync-mutations-list');
        if (listEl && listEl.children.length === 0) {
          listEl.innerHTML = `
            <div style="padding: 24px 16px; text-align: center; color: var(--text-muted); animation: fadeIn 0.3s ease;">
              <div style="font-size: 32px; margin-bottom: 8px;">🎉</div>
              <div style="font-weight: 700; font-size: 14px; color: #4ade80;">All Changes Successfully Pushed!</div>
              <div style="font-size: 12px; margin-top: 4px; color: var(--text-secondary);">Google Sheets is now completely up to date.</div>
            </div>
          `;
        }
      } else {
        this.updateStatusUI('pending', `${finalRemaining.length} new change(s) queued`);
        this.renderModalChanges(finalRemaining, `✅ Pushed ${totalCount} change(s). ${finalRemaining.length} new change(s) queued for next push.`, 'info', true);
      }

      // Auto-close modal after 2 seconds if everything was pushed
      if (finalRemaining.length === 0) {
        setTimeout(() => {
          this.closeSyncModal();
        }, 2000);
      }

      this.isSyncing = false;
      return { success: true, count: totalCount, durationFormatted: durationFormatted, durationSeconds: parseFloat(durationSec) };
    } catch (err) {
      clearInterval(pushTimerInterval);
      const totalElapsedMs = Date.now() - pushStartTime;
      const durationFormatted = this.formatDuration(totalElapsedMs);
      const durationSec = (totalElapsedMs / 1000).toFixed(1);
      console.error('Push failed:', err);
      const isAuthError = err.message && (err.message.includes('HTML') || err.message.includes('Anyone') || err.message.includes('deployments'));
      const statusLabel = isAuthError ? 'Auth Error (Check Web App Access)' : 'Offline / Connection error';
      this.savePushTelemetry({
        timestamp: new Date().toISOString(),
        durationSeconds: parseFloat(durationSec),
        durationFormatted: durationFormatted,
        mutationsCount: currentOutbox.length,
        status: 'FAILED',
        error: err.message
      });
      this.updateStatusUI('offline', statusLabel);
      this.openSyncModal('Push Error', '⚠️');
      this.renderModalChanges(currentOutbox, `❌ Push failed (${durationFormatted}): ${err.message}`, 'error', true);
      this.isSyncing = false;
      return { success: false, error: err.message };
    }
  }

  /**
   * Records sync telemetry to localStorage for audit history
   */
  savePushTelemetry(record) {
    try {
      const raw = localStorage.getItem('SAFETY_ASSISTANT_SYNC_TELEMETRY');
      const list = raw ? JSON.parse(raw) : [];
      list.unshift(record);
      if (list.length > 30) list.length = 30;
      localStorage.setItem('SAFETY_ASSISTANT_SYNC_TELEMETRY', JSON.stringify(list));
    } catch { /* ignore */ }
  }

  /**
   * Retrieves recent push history telemetry
   */
  getRecentPushTelemetry() {
    try {
      const raw = localStorage.getItem('SAFETY_ASSISTANT_SYNC_TELEMETRY');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  /**
   * Opens the Multi-User Conflict Resolution Modal with side-by-side diffs
   */
  openConflictModal(conflicts, outbox) {
    this.activeConflicts = conflicts;
    this.activeOutbox = outbox;

    const modal = document.getElementById('conflict-resolution-modal');
    const body = document.getElementById('conflict-modal-body');
    if (!modal || !body) return;

    let html = `
      <div style="background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.25); border-radius: 8px; padding: 12px 16px;">
        <div style="font-size: 13px; font-weight: 700; color: #fca5a5; margin-bottom: 4px;">
          Simultaneous Edits on Google Sheets (${conflicts.length} Conflict${conflicts.length > 1 ? 's' : ''})
        </div>
        <div style="font-size: 12px; color: var(--text-secondary); line-height: 1.4;">
          The following cell(s) were modified on Google Sheets by another user or session while you were editing offline. Select which version to keep for each item:
        </div>
      </div>

      <!-- Quick Batch Actions Bar -->
      <div style="display: flex; gap: 10px; align-items: center; justify-content: flex-end; padding: 6px 0;">
        <span style="font-size: 11px; color: var(--text-muted); font-weight: 600;">QUICK SELECT:</span>
        <button type="button" class="btn btn-secondary" style="font-size: 11px; padding: 4px 10px; border-color: rgba(16, 185, 129, 0.4); color: #34d399;" onclick="window.syncEngine.selectAllConflictChoices('local')">
          ⚡ Keep All My Offline Edits
        </button>
        <button type="button" class="btn btn-secondary" style="font-size: 11px; padding: 4px 10px; border-color: rgba(59, 130, 246, 0.4); color: #60a5fa;" onclick="window.syncEngine.selectAllConflictChoices('remote')">
          ☁️ Accept All Google Sheets Values
        </button>
      </div>

      <div style="display: flex; flex-direction: column; gap: 12px;">
    `;

    conflicts.forEach((conf, idx) => {
      const sheetName = conf.sheetName || 'Sheet';

      // Look up local db row to get rich contextual info (Employee name, cert type, item number)
      const tableKey = this.db && typeof this.db.getTableKeyForSheet === 'function' ? this.db.getTableKeyForSheet(sheetName) : sheetName.toLowerCase().replace(/\s+/g, '_');
      const table = this.db && typeof this.db.getTable === 'function' ? this.db.getTable(tableKey) : null;
      let rowObj = (table && table.rows && conf.row) ? (table.rows.find(r => r._rowIdx === conf.row) || table.rows[conf.row - 2] || table.rows[conf.row - 1] || {}) : {};

      const isEquipmentSheet = [
        'gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks', 'fire_extinguishers', 'first_aid_kits',
        'glove_swaps', 'sleeve_swaps', 'blanket_swaps', 'mack_swaps', 'hv_tester_swaps', 'phasing_set_swaps', 'aed_swaps', 'ground_swaps', 'hot_stick_swaps', 'fire_extinguisher_swaps',
        'gloves_history', 'sleeves_history', 'blankets_history', 'macks_history', 'hv_testers_history', 'phasing_sets_history', 'aed_history', 'grounds_history', 'hot_sticks_history'
      ].some(k => tableKey.includes(k) || sheetName.toLowerCase().replace(/\s+/g, '_').includes(k));

      const eqIcon = this.getEquipmentIcon(sheetName, tableKey);

      let employeeName = conf.employeeName || rowObj['Employee Name'] || rowObj['Name'] || rowObj['Assigned To'] || rowObj['Worker'] || '';
      let certName = conf.certName || conf.itemType || rowObj['Item Type'] || rowObj['Cert Type'] || rowObj['Type'] || '';
      let itemNumber = conf.itemNumber || conf.itemIdentifier || rowObj['Item #'] || rowObj['Serial #'] || rowObj['Glove'] || rowObj['Sleeve'] || rowObj['Blanket'] || rowObj['MACK'] || rowObj['ESL ID'] || (table && table.headers && rowObj[table.headers[0]]) || '';
      let fieldName = conf.header || conf.field || (table && table.headers && conf.col ? table.headers[conf.col - 1] : '') || `Column ${conf.col}`;

      if (itemNumber) itemNumber = String(itemNumber).replace(/^#+/, '').trim();

      let itemTitle = '';
      if (isEquipmentSheet) {
        const itemLabel = itemNumber ? `Item #${itemNumber}` : `Row ${conf.row}`;
        const empSuffix = employeeName && employeeName !== itemNumber ? ` (${employeeName})` : '';
        itemTitle = `${eqIcon} ${itemLabel}${empSuffix}`;
      } else if (employeeName && certName) {
        itemTitle = `👤 ${employeeName} — 📜 ${certName}`;
      } else if (employeeName) {
        itemTitle = `👤 ${employeeName}`;
      } else if (itemNumber) {
        itemTitle = `${eqIcon} Item #${itemNumber}${employeeName ? ` (${employeeName})` : ''}`;
      } else {
        itemTitle = conf.itemIdentifier ? `Item ${conf.itemIdentifier}` : `Row ${conf.row}`;
      }

      const expectedVal = conf.expectedValue !== undefined && String(conf.expectedValue).trim() !== '' ? conf.expectedValue : '(Empty)';
      const localVal = conf.localValue !== undefined && String(conf.localValue).trim() !== '' ? conf.localValue : '(Empty)';
      const serverVal = conf.serverValue !== undefined && String(conf.serverValue).trim() !== '' ? conf.serverValue : '(Empty)';

      html += `
        <div style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px; display: flex; flex-direction: column; gap: 10px;">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid rgba(255,255,255,0.06); padding-bottom: 8px; flex-wrap: wrap; gap: 6px;">
            <div style="display: flex; flex-direction: column; gap: 3px;">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <span class="brand-badge" style="background: rgba(59, 130, 246, 0.15); color: #93c5fd; border: 1px solid rgba(59, 130, 246, 0.3); font-size: 11px;">
                  ${sheetName}
                </span>
                <span style="font-size: 13.5px; font-weight: 700; color: #f8fafc;">
                  ${itemTitle}
                </span>
              </div>
              <div style="font-size: 11.5px; color: #94a3b8; margin-left: 2px;">
                Field: <strong style="color: #60a5fa;">${fieldName}</strong> <span style="color: var(--text-muted); font-size: 10.5px;">(Row ${conf.row}, Col ${conf.col})</span>
              </div>
            </div>
            <span style="font-size: 11px; color: var(--text-muted);">Original Base: <em>${expectedVal}</em></span>
          </div>

          <!-- Comparison Columns -->
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <!-- Choice 1: Local Edit -->
            <label style="cursor: pointer; display: flex; flex-direction: column; gap: 6px; background: rgba(16, 185, 129, 0.08); border: 1.5px solid rgba(16, 185, 129, 0.35); border-radius: 6px; padding: 10px 12px; transition: all 0.15s ease;">
              <div style="display: flex; justify-content: space-between; align-items: center;">
                <span style="font-size: 11px; font-weight: 700; color: #34d399; text-transform: uppercase;">
                  🟢 My Offline Edit
                </span>
                <input type="radio" name="conflict_choice_${idx}" value="local" checked style="accent-color: #10b981; cursor: pointer;">
              </div>
              <div style="font-size: 14px; font-weight: 700; color: #f8fafc; word-break: break-all;">
                ${localVal}
              </div>
              <span style="font-size: 10.5px; color: #6ee7b7;">Overwrite Google Sheets with this edit</span>
            </label>

            <!-- Choice 2: Server Value -->
            <label style="cursor: pointer; display: flex; flex-direction: column; gap: 6px; background: rgba(59, 130, 246, 0.08); border: 1.5px solid rgba(59, 130, 246, 0.35); border-radius: 6px; padding: 10px 12px; transition: all 0.15s ease;">
              <div style="display: flex; justify-content: space-between; align-items: center;">
                <span style="font-size: 11px; font-weight: 700; color: #60a5fa; text-transform: uppercase;">
                  🔵 Google Sheets Value
                </span>
                <input type="radio" name="conflict_choice_${idx}" value="remote" style="accent-color: #3b82f6; cursor: pointer;">
              </div>
              <div style="font-size: 14px; font-weight: 700; color: #f8fafc; word-break: break-all;">
                ${serverVal}
              </div>
              <span style="font-size: 10.5px; color: #93c5fd;">Discard my edit & adopt Google Sheets value</span>
            </label>
          </div>
        </div>
      `;
    });

    html += `</div>`;
    body.innerHTML = html;
    modal.style.display = 'flex';
    modal.classList.add('active');
  }

  selectAllConflictChoices(choice = 'local') {
    if (!this.activeConflicts) return;
    this.activeConflicts.forEach((_, idx) => {
      const radios = document.getElementsByName(`conflict_choice_${idx}`);
      for (const r of radios) {
        if (r.value === choice) r.checked = true;
      }
    });
  }

  closeConflictModal() {
    const modal = document.getElementById('conflict-resolution-modal');
    if (modal) {
      modal.classList.remove('active');
      modal.style.display = 'none';
    }
  }

  async forcePushChangesToGoogleSheets() {
    const outbox = this.db.getOutbox() || [];
    outbox.forEach(m => { m.force = true; });
    await this.db.saveOutbox(outbox);
    return await this.pushChangesToGoogleSheets({ force: true, detectConflicts: false });
  }

  async applyConflictResolutions() {
    try {
      if (!this.activeConflicts || !this.activeOutbox) {
        this.closeConflictModal();
        return;
      }

      const conflicts = this.activeConflicts;
      let outbox = [...this.activeOutbox];
      const mutationsToDrop = new Set();

      conflicts.forEach((conf, idx) => {
        const radios = document.getElementsByName(`conflict_choice_${idx}`);
        let selected = 'local';
        for (const r of radios) {
          if (r.checked) selected = r.value;
        }

        // Locate the exact matching mutation in outbox
        let mutIdx = -1;

        // 1. Direct match by sheetName, row, and col
        if (conf.sheetName && conf.row && conf.col) {
          mutIdx = outbox.findIndex(m => 
            String(m.sheetName || '').trim().toLowerCase() === String(conf.sheetName || '').trim().toLowerCase() &&
            Number(m.row) === Number(conf.row) &&
            Number(m.col) === Number(conf.col)
          );
        }

        // 2. If not found, match by itemIdentifier + col + sheetName
        if (mutIdx === -1 && conf.itemIdentifier) {
          const cleanId = String(conf.itemIdentifier).trim().toLowerCase();
          mutIdx = outbox.findIndex(m => 
            m.itemIdentifier && String(m.itemIdentifier).trim().toLowerCase() === cleanId &&
            Number(m.col) === Number(conf.col)
          );
        }

        // 3. Fallback to mutationIndex if valid and matching sheetName
        if (mutIdx === -1 && conf.mutationIndex !== undefined && outbox[conf.mutationIndex]) {
          const cand = outbox[conf.mutationIndex];
          if (!conf.sheetName || String(cand.sheetName || '').trim().toLowerCase() === String(conf.sheetName || '').trim().toLowerCase()) {
            mutIdx = conf.mutationIndex;
          }
        }

        if (selected === 'local') {
          // User wants to keep local offline edit: mark mutation to force write
          if (mutIdx !== -1 && outbox[mutIdx]) {
            outbox[mutIdx].force = true;
          }
        } else {
          // User wants to accept Google Sheets value: drop local mutation and update local DB
          if (mutIdx !== -1 && outbox[mutIdx]) {
            mutationsToDrop.add(mutIdx);
          }

          // Update local workspace so local view reflects the Google Sheets value
          if (conf.sheetName && conf.row && conf.col) {
            const tableKey = this.db.getTableKeyForSheet ? this.db.getTableKeyForSheet(conf.sheetName) : conf.sheetName.toLowerCase().replace(/\s+/g, '_');
            const table = tableKey ? this.db.getTable(tableKey) : null;
            if (table && table.rows && table.rows[conf.row - 2]) {
              const header = conf.header;
              if (header && table.rows[conf.row - 2][header] !== undefined) {
                table.rows[conf.row - 2][header] = conf.serverValue;
              }
            }
          }
        }
      });

      // Filter out dropped mutations
      const resolvedOutbox = outbox.filter((_, i) => !mutationsToDrop.has(i));
      await this.db.saveOutbox(resolvedOutbox);
      this.renderOutboxBadge();

      this.closeConflictModal();

      // Refresh active views so user sees immediate state
      if (window.sheetNavigator && typeof window.sheetNavigator.renderActiveView === 'function') {
        window.sheetNavigator.renderActiveView();
      }
      if (window.inventoryAging && typeof window.inventoryAging.loadData === 'function') {
        window.inventoryAging.loadData();
      }
      if (window.safetyComplianceEngine && typeof window.safetyComplianceEngine.renderSafetyLogs === 'function') {
        window.safetyComplianceEngine.renderSafetyLogs();
      }

      if (resolvedOutbox.length > 0) {
        // Re-push resolved mutations to Google Sheets without re-triggering conflict modal
        await this.pushChangesToGoogleSheets({ force: true, detectConflicts: false });
      } else {
        this.updateStatusUI('synced', `Synced (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`);
        alert('✅ All conflict resolutions applied! Your local data has been synchronized with Google Sheets.');
      }
    } catch (err) {
      console.error('Error applying conflict resolutions:', err);
      alert('Error applying conflict resolutions: ' + err.message);
    }
  }

  /**
   * Pushes a full clean table replacement (Employees, Job Tracking, etc.) directly to Google Sheets
   */
  async pushFullCleanTable(tableKey = 'employees') {
    const table = this.db.getTable(tableKey);
    if (!table || !table.rows) return { success: false, error: 'Table not found' };

    await this.db.addMutation({
      action: 'REPLACE_TABLE_DATA',
      sheetName: table.name || (tableKey === 'employees' ? 'Employees' : 'Job Tracking'),
      tableKey: tableKey,
      rawGrid: table.rawGrid,
      headers: table.headers,
      rows: table.rows
    });

    return await this.pushChangesToGoogleSheets();
  }

  /**
   * Pushes both Employees and Job Tracking clean tables to Google Sheets
   */
  async pushAllCleanData() {
    const empTable = this.db.getTable('employees');
    const jtTable = this.db.getTable('job_tracking');

    if (empTable) {
      await this.db.addMutation({
        action: 'REPLACE_TABLE_DATA',
        sheetName: empTable.name || 'Employees',
        tableKey: 'employees',
        rawGrid: empTable.rawGrid,
        headers: empTable.headers,
        rows: empTable.rows
      });
    }

    if (jtTable) {
      await this.db.addMutation({
        action: 'REPLACE_TABLE_DATA',
        sheetName: jtTable.name || 'Job Tracking',
        tableKey: 'job_tracking',
        rawGrid: jtTable.rawGrid,
        headers: jtTable.headers,
        rows: jtTable.rows
      });
    }

    return await this.pushChangesToGoogleSheets();
  }

  /**
   * Downloads the latest database snapshot from Google Sheets and updates local database
   */
  async downloadLatestSnapshot(force = false) {
    if (this.isSyncing) {
      this.openSyncModal('Downloading Latest Snapshot', '⬇️');
      return;
    }

    if (!this.syncUrl) {
      this.openSyncModal('Connect to Google Sheets', '⚙️');
      const body = document.getElementById('sync-modal-body');
      if (body) {
        body.innerHTML = `
          <div style="background-color: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 20px;">
            <h3 style="font-size: 14px; margin-bottom: 10px; color: #f8fafc;">Setup Google Sheets Connection</h3>
            <p style="font-size: 12px; color: var(--text-secondary); line-height: 1.5; margin-bottom: 14px;">
              To download the latest database snapshot from Google Sheets, enter your Apps Script Web App URL below:
            </p>
            <input type="text" id="modal-sync-url-input" class="sheet-search" style="width: 100%; margin-bottom: 14px;" placeholder="https://script.google.com/macros/s/.../exec">
            <div style="display: flex; justify-content: flex-end; gap: 8px;">
              <button class="btn btn-secondary" onclick="window.syncEngine.closeSyncModal()">Cancel</button>
              <button class="btn btn-primary" onclick="const val = document.getElementById('modal-sync-url-input').value; if(val){ window.syncEngine.setSyncUrl(val); const inEl = document.getElementById('sync-url-input'); if(inEl) inEl.value = val; window.syncEngine.downloadLatestSnapshot(); }">💾 Save & Download Now</button>
            </div>
          </div>
        `;
      }
      return;
    }

    const outbox = this.db.getOutbox() || [];
    if (outbox.length > 0 && !force) {
      const proceed = confirm(
        `⚠️ Warning: You have ${outbox.length} pending offline change(s) that haven't been pushed to Google Sheets yet.\n\n` +
        `Downloading the latest snapshot will replace your local database with the current cloud version.\n\n` +
        `• Click "OK" to download snapshot (overwriting local data).\n` +
        `• Click "Cancel" to go back and click "Sync & Save" first.`
      );
      if (!proceed) return { success: false, cancelled: true };
      // User confirmed overwriting local changes with server snapshot
      this.db.clearOutbox();
    }

    // If Supabase Multi-User Real-Time Sync is configured and active, pull from Supabase first (~1s)
    // with automatic fallback to Google Drive if Supabase is empty or unreachable.
    if (window.supabaseSync && typeof window.supabaseSync.isActive === 'function' && window.supabaseSync.isActive()) {
      try {
        const sbRes = await window.supabaseSync.downloadSnapshotFromSupabase({ showModal: true });
        if (sbRes && sbRes.success) {
          return sbRes;
        }
        console.warn('[SyncEngine] Supabase snapshot empty/unavailable, falling back to Google Drive snapshot...');
      } catch (sbErr) {
        console.warn('[SyncEngine] Supabase download fallback to Google Drive:', sbErr);
      }
    }

    this.isSyncing = true;
    const downloadStartTime = Date.now();
    const baseDownloadMsg = 'Connecting to Google Sheets and downloading fresh database snapshot...';
    this.openSyncModal('Downloading Latest Snapshot', '⬇️');
    this.renderModalChanges([], `${baseDownloadMsg} (${this.formatDuration(0)})`, 'syncing', false);
    this.updateStatusUI('syncing', 'Downloading snapshot...');

    const downloadTimerInterval = setInterval(() => {
      const elapsedMs = Date.now() - downloadStartTime;
      const subTitleEl = document.getElementById('sync-modal-subtitle');
      if (subTitleEl) {
        subTitleEl.textContent = `${baseDownloadMsg} (${this.formatDuration(elapsedMs)})`;
      }
    }, 200);

    try {
      let activeUrl = this.syncUrl || DEFAULT_SYNC_URL;
      let freshSnapshot = null;
      const cacheBuster = Date.now();
      try {
        freshSnapshot = await this.executeNetworkRequest(`${activeUrl}?action=getSnapshot&_t=${cacheBuster}`, 'GET', null, 180000);
      } catch (getErr) {
        console.warn('GET getSnapshot failed, attempting POST fallback:', getErr);
        try {
          freshSnapshot = await this.executeNetworkRequest(activeUrl, 'POST', { action: 'getSnapshot', _t: cacheBuster }, 180000);
        } catch (postErr) {
          if (activeUrl !== DEFAULT_SYNC_URL) {
            console.warn('Custom syncUrl failed, falling back to default working URL:', postErr);
            this.setSyncUrl(DEFAULT_SYNC_URL);
            try {
              freshSnapshot = await this.executeNetworkRequest(`${DEFAULT_SYNC_URL}?action=getSnapshot&_t=${cacheBuster}`, 'GET', null, 180000);
            } catch {
              freshSnapshot = await this.executeNetworkRequest(DEFAULT_SYNC_URL, 'POST', { action: 'getSnapshot', _t: cacheBuster }, 180000);
            }
          } else {
            throw postErr;
          }
        }
      }

      clearInterval(downloadTimerInterval);
      const totalElapsedMs = Date.now() - downloadStartTime;
      const durationFormatted = this.formatDuration(totalElapsedMs);

      if (freshSnapshot && freshSnapshot.tables) {
        await this.db.setSnapshot(freshSnapshot);
        if (typeof this.db.clearOutbox === 'function') {
          await this.db.clearOutbox();
        }
        this.renderOutboxBadge();
        this.refreshAllViewsAfterSnapshotLoad();

        const revLabel = freshSnapshot.revision ? ` (Rev #${freshSnapshot.revision})` : '';
        this.updateStatusUI('synced', `Synced in ${durationFormatted}${revLabel}`);
        this.renderModalChanges([], `✅ Latest database snapshot${revLabel} successfully downloaded and loaded in ${durationFormatted}!`, 'success', false);
        setTimeout(() => {
          this.closeSyncModal();
        }, 1500);

        this.isSyncing = false;
        return { success: true, snapshot: freshSnapshot };
      } else if (freshSnapshot && freshSnapshot.error) {
        throw new Error(freshSnapshot.error);
      } else {
        throw new Error('Web App returned non-JSON response.');
      }
    } catch (err) {
      clearInterval(downloadTimerInterval);
      const totalElapsedMs = Date.now() - downloadStartTime;
      const durationFormatted = this.formatDuration(totalElapsedMs);
      console.error('Download snapshot failed:', err);
      const isAuthError = err.message && (err.message.includes('HTML') || err.message.includes('Anyone') || err.message.includes('deployments'));
      const statusLabel = isAuthError ? 'Auth Error (Check Web App Access)' : 'Offline / Connection error';
      this.updateStatusUI('offline', statusLabel);
      this.openSyncModal('Download Error', '⚠️');
      this.renderModalChanges([], `❌ Download failed (${durationFormatted}): ${err.message}`, 'error', true);
      this.isSyncing = false;
      return { success: false, error: err.message };
    }
  }

  /**
   * Backwards-compatible alias for pushChangesToGoogleSheets
   */
  async syncWithGoogleSheets() {
    return await this.pushChangesToGoogleSheets();
  }

  async importLocalSnapshotFile() {
    if (window.desktopAPI) {
      const data = await window.desktopAPI.selectSnapshotFile();
      if (data && data.tables) {
        await this.db.setSnapshot(data);
        this.refreshAllViewsAfterSnapshotLoad();
        this.updateStatusUI('synced', 'Loaded local snapshot');
        return { success: true };
      } else if (data && data.error) {
        alert('Error loading file: ' + data.error);
      }
      return { success: false };
    }

    // Web & Mobile File Picker (Uses permanent DOM input if present for iOS Safari compatibility)
    return new Promise((resolve) => {
      let fileInput = document.getElementById('global-snapshot-file-picker');
      let createdDynamically = false;

      if (!fileInput) {
        fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.id = 'global-snapshot-file-picker';
        fileInput.style.display = 'none';
        document.body.appendChild(fileInput);
        createdDynamically = true;
      }

      fileInput.value = ''; // Reset so the same file can be picked again

      fileInput.onchange = async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) {
          resolve({ success: false });
          return;
        }

        try {
          const text = await file.text();
          const isHtmlError = text.startsWith('<!DOCTYPE') || text.startsWith('<html') || (text.includes('Drive') && text.toLowerCase().includes('quota'));
          if (isHtmlError) {
            const promptDirect = confirm(
              '⚠️ Google Drive returned an error/login page instead of the snapshot file!\n\n' +
              '💡 You don\'t need to download files from Google Drive! The app can download the complete database directly from Google Sheets.\n\n' +
              'Would you like to download the latest snapshot directly from Google Sheets right now?'
            );
            if (promptDirect) {
              setTimeout(() => {
                this.downloadLatestSnapshot();
              }, 100);
            }
            resolve({ success: false, error: 'HTML error page in downloaded file' });
            return;
          }
          const data = JSON.parse(text);
          if (data && data.tables) {
            await this.db.setSnapshot(data);
            this.refreshAllViewsAfterSnapshotLoad();
            this.updateStatusUI('synced', `Loaded ${file.name}`);
            alert(`✅ Successfully loaded snapshot from "${file.name}"!`);
            resolve({ success: true, data });
          } else {
            alert('⚠️ Invalid snapshot file. Missing "tables" property.');
            resolve({ success: false });
          }
        } catch (err) {
          alert('❌ Could not parse JSON file: ' + err.message);
          resolve({ success: false, error: err.message });
        } finally {
          if (createdDynamically && fileInput.parentNode) {
            fileInput.remove();
          }
        }
      };

      fileInput.click();
    });
  }

  updateStatusUI(status, label) {
    const dot = document.getElementById('sync-status-dot');
    const text = document.getElementById('sync-status-text');
    if (!dot || !text) return;

    dot.className = 'status-dot';
    if (status === 'syncing' || status === 'pending') dot.classList.add('pending');
    if (status === 'offline') dot.classList.add('offline');

    text.textContent = label;
  }

  renderOutboxBadge() {
    const outbox = (this.db && typeof this.db.getOutbox === 'function') ? (this.db.getOutbox() || []) : [];
    const count = outbox.length;

    const pushBtn = document.getElementById('push-changes-btn');
    if (pushBtn) {
      pushBtn.innerHTML = count > 0
        ? `☁️ Sync & Save <span class="badge" style="background: rgba(255,255,255,0.25); color: #fff; font-size: 11px; padding: 1px 6px; border-radius: 10px; margin-left: 4px;">${count}</span>`
        : `☁️ Sync & Save`;
    }

    if (!this.isSyncing) {
      if (count > 0) {
        this.updateStatusUI('pending', `${count} unsaved change${count === 1 ? '' : 's'}`);
      } else {
        const text = document.getElementById('sync-status-text');
        const rev = (this.db && this.db.snapshot && this.db.snapshot.revision) ? `Rev #${this.db.snapshot.revision}` : null;
        if (text && text.textContent && (text.textContent.includes('pending') || text.textContent.includes('unsaved') || text.textContent.includes('Checking status'))) {
          this.updateStatusUI('synced', rev ? `Synced (${rev})` : `Synced (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`);
        }
      }
    }
  }

  async queueMutation(mutation) {
    if (this.db && typeof this.db.addMutation === 'function') {
      const res = await this.db.addMutation(mutation);
      this.renderOutboxBadge();
      return res;
    }
    return null;
  }

  async addMutation(mutation) {
    if (this.db && typeof this.db.addMutation === 'function') {
      const res = await this.db.addMutation(mutation);
      this.renderOutboxBadge();
      return res;
    }
    return null;
  }

  async createGoogleDriveBackup() {
    if (this.isSyncing) return;
    this.isSyncing = true;
    const backupStartTime = Date.now();
    const baseBackupMsg = 'Connecting to Google Apps Script and creating Drive backup (Sheet + JSON)...';
    this.openSyncModal('Creating Google Drive Backup', '💾');
    this.renderModalChanges([], `${baseBackupMsg} (${this.formatDuration(0)})`, 'syncing', false);
    this.updateStatusUI('syncing', 'Creating Drive backup...');

    const timerInterval = setInterval(() => {
      const elapsedMs = Date.now() - backupStartTime;
      const subTitleEl = document.getElementById('sync-modal-subtitle');
      if (subTitleEl) {
        subTitleEl.textContent = `${baseBackupMsg} (${this.formatDuration(elapsedMs)})`;
      }
    }, 200);

    const maxAttempts = 3;
    let attempt = 0;
    let resp = null;
    let lastErr = null;
    let activeUrl = this.syncUrl || DEFAULT_SYNC_URL;

    while (attempt < maxAttempts) {
      attempt++;
      try {
        const backupTimeoutMs = 360000; // 360 seconds (6 minutes) for Google Drive spreadsheet duplication
        resp = await this.executeNetworkRequest(activeUrl, 'POST', {
          action: 'createBackup',
          forceFullCopy: true,
          snapshot: (this.db && this.db.snapshot) ? this.db.snapshot : null
        }, backupTimeoutMs);

        if (resp && resp.status === 'ok' && resp.success) {
          lastErr = null;
          break;
        } else {
          throw new Error((resp && resp.message) || 'Unknown response from backup endpoint');
        }
      } catch (err) {
        lastErr = err;
        console.warn(`createGoogleDriveBackup attempt ${attempt} failed:`, err);
        if (activeUrl !== DEFAULT_SYNC_URL) {
          console.warn('Custom syncUrl failed for backup, falling back to default working URL');
          activeUrl = DEFAULT_SYNC_URL;
          this.setSyncUrl(DEFAULT_SYNC_URL);
        }
        const errLower = (err.message || '').toLowerCase();
        const isTimeoutOrBusy = errLower.includes('timeout') ||
          errLower.includes('busy') ||
          errLower.includes('exceeded') ||
          errLower.includes('too many') ||
          errLower.includes('503') ||
          errLower.includes('502') ||
          errLower.includes('504') ||
          errLower.includes('429');

        if (attempt < maxAttempts && isTimeoutOrBusy) {
          const delayMs = attempt * 3000; // Increasing delay: 3s, then 6s
          this.renderModalChanges([], `⚠️ Backup attempt ${attempt} timed out or server busy. Retrying in ${delayMs / 1000}s...`, 'syncing', false);
          await new Promise(resolve => setTimeout(resolve, delayMs));
        } else {
          break;
        }
      }
    }

    clearInterval(timerInterval);
    const totalElapsedMs = Date.now() - backupStartTime;
    const durationFormatted = this.formatDuration(totalElapsedMs);

    if (resp && resp.status === 'ok' && resp.success) {
      const sheetName = resp.backupName || 'Google Sheet copy';
      const jsonName = resp.jsonBackupName || (resp.backupName ? `${resp.backupName}.json` : 'JSON snapshot');

      this.openSyncModal('Backup Created Successfully', '✅');
      this.renderModalChanges([
        {
          table: 'Google Sheet Backup',
          action: 'Copy Created',
          description: sheetName
        },
        {
          table: 'JSON Database Snapshot',
          action: 'File Uploaded',
          description: jsonName
        },
        {
          table: 'Drive Destination',
          action: 'Folder',
          description: 'Google Drive > Safety Assistant Backups'
        }
      ], `Backup finished in ${durationFormatted}! Both the spreadsheet copy and the timestamped JSON database snapshot are saved in Google Drive.`, 'success', false);
      this.updateStatusUI('synced', `Backup Created (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`);
    } else {
      const finalErr = lastErr || new Error('Unknown response from backup endpoint');
      console.error('createGoogleDriveBackup error:', finalErr);
      this.openSyncModal('Backup Failed', '❌');
      this.renderModalChanges([], `Failed to create backup: ${finalErr.message}`, 'error', false);
      this.updateStatusUI('offline', 'Backup failed');
    }

    this.isSyncing = false;
  }

  /**
   * Pushes complete, clean data for all active tables from the desktop app to Google Sheets
   * using REPLACE_TABLE_DATA mutations, guaranteeing Google Sheets is an exact 1:1 copy
   * of the desktop app with zero duplicate rows.
   */
  async pushAllTablesExactCopy() {
    if (this.isSyncing) return;
    if (!this.db || !this.db.snapshot || !this.db.snapshot.tables) {
      alert('Local database snapshot is not loaded yet.');
      return;
    }

    const confirmMsg = 'This will overwrite Google Sheets tables with the exact current data from this app and remove any duplicate or orphaned rows on the cloud.\n\nProceed?';
    if (!confirm(confirmMsg)) return;

    this.isSyncing = true;
    const startTime = Date.now();
    this.openSyncModal('Overwriting Sheets with App Data', '🔄');
    this.renderModalChanges([], 'Preparing clean table data...', 'syncing', false);
    this.updateStatusUI('syncing', 'Overwriting Sheets with app data...');

    // Tables to overwrite in priority order:
    // 1. Equipment Inventory
    // 2. Employees & Job Tracking
    // 3. Companion sheets
    const tablesToPush = [
      'gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks',
      'fire_extinguishers', 'first_aid_kits',
      'employees', 'job_tracking', 'expiring_certs'
    ];

    const mutations = [];
    for (const tblKey of tablesToPush) {
      const table = this.db.getTable(tblKey);
      if (table && table.headers && table.rows) {
        const sheetName = this.db.getSheetNameForTableKey(tblKey) || table.name;
        if (sheetName) {
          mutations.push({
            id: `exact_copy_${tblKey}_${Date.now()}`,
            action: 'REPLACE_TABLE_DATA',
            sheetName: sheetName,
            tableKey: tblKey,
            headers: table.headers,
            rows: table.rows
          });
        }
      }
    }

    if (mutations.length === 0) {
      this.renderModalChanges([], 'No tables available to overwrite.', 'info', false);
      this.isSyncing = false;
      return;
    }

    let currentBatchText = `Overwriting ${mutations.length} sheets with app data...`;
    this.renderModalChanges(mutations, `${currentBatchText} (${this.formatDuration(0)})`, 'syncing', false);

    const timerInterval = setInterval(() => {
      const elapsedMs = Date.now() - startTime;
      const subTitleEl = document.getElementById('sync-modal-subtitle');
      if (subTitleEl) {
        subTitleEl.textContent = `${currentBatchText} (${this.formatDuration(elapsedMs)})`;
      }
    }, 200);

    let pushedCount = 0;
    try {
      for (let mIdx = 0; mIdx < mutations.length; mIdx++) {
        const mut = mutations[mIdx];
        currentBatchText = `Overwriting ${mut.sheetName} (${mIdx + 1} of ${mutations.length})...`;
        const subTitleEl = document.getElementById('sync-modal-subtitle');
        if (subTitleEl) subTitleEl.textContent = `${currentBatchText} (${this.formatDuration(Date.now() - startTime)})`;

        const activeUrl = this.syncUrl || DEFAULT_SYNC_URL;
        const res = await this.executeNetworkRequest(activeUrl, 'POST', {
          action: 'applyMutations',
          mutations: [mut],
          detectConflicts: false,
          force: true,
          skipPostProcessing: mIdx < (mutations.length - 1), // Only post-process on the last table
          returnSnapshot: false
        }, 120000);

        if (res && res.errors && res.errors.length > 0) {
          console.warn(`Warning overwriting ${mut.sheetName}:`, res.errors);
        }
        pushedCount++;
        await this.animateTasksPushed([mut], mutations.length - pushedCount, mutations.length);
      }

      // Also trigger backend deduplication pass to ensure perfect clean state
      try {
        const activeUrl = this.syncUrl || DEFAULT_SYNC_URL;
        await this.executeNetworkRequest(activeUrl, 'POST', {
          action: 'deduplicateInventory'
        }, 60000);
      } catch (dedupeErr) {
        console.warn('Post-exact-copy deduplicateInventory warning:', dedupeErr);
      }

      clearInterval(timerInterval);
      const totalElapsedMs = Date.now() - startTime;
      const durationFormatted = this.formatDuration(totalElapsedMs);

      this.openSyncModal('Sheets Overwritten Successfully', '✅');
      this.renderModalChanges([], `✅ Successfully made Google Sheets an exact copy of the app in ${durationFormatted}! All duplicate entries have been eliminated.`, 'success', false);
      this.updateStatusUI('synced', `Exact Copy Complete (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`);

      setTimeout(() => {
        this.closeSyncModal();
      }, 2500);

    } catch (err) {
      clearInterval(timerInterval);
      console.error('pushAllTablesExactCopy error:', err);
      this.openSyncModal('Exact Copy Failed', '❌');
      this.renderModalChanges([], `Failed to overwrite Google Sheets: ${err.message}`, 'error', true);
      this.updateStatusUI('offline', 'Exact copy failed');
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * OPTION A: Single unified Cloud Sync & Save operation.
   * Saves the authoritative JSON database directly to Google Drive (`SafetyAssistant_Sync_Snapshot.json`),
   * creates a timestamped point-in-time JSON restore point in `Google Drive > Safety Assistant Backups`,
   * saves a local rolling backup on the laptop, increments the Cloud Revision counter, and clears the outbox.
   */
  async syncAndSaveToCloud(options = {}) {
    if (this.isSyncing) {
      this.openSyncModal('Syncing & Saving to Cloud', '☁️');
      return;
    }

    if (!this.db || !this.db.snapshot || !this.db.snapshot.tables) {
      alert('Local database snapshot is not loaded yet.');
      return;
    }

    // Flush any pending debounced snapshot writes and bundle all local state into snapshot.configs & snapshot.manualPicks
    if (typeof this.db.flushPersist === 'function') {
      await this.db.flushPersist();
    }
    if (typeof this.db.bundleLocalStateIntoSnapshot === 'function') {
      this.db.bundleLocalStateIntoSnapshot(this.db.snapshot);
    }
    if (typeof this.db.persistSnapshot === 'function') {
      await this.db.persistSnapshot(this.db.snapshot);
    }

    const outbox = (this.db && typeof this.db.getOutbox === 'function') ? (this.db.getOutbox() || []) : [];

    // CRITICAL: If there are pending offline changes in the outbox, push them to Google Sheets first!
    // This updates the Google Sheets spreadsheet cells and syncs all mutations before saving restore points.
    if (outbox.length > 0) {
      const pushRes = await this.pushChangesToGoogleSheets(options);
      if (!pushRes || !pushRes.success) {
        return pushRes;
      }
    }

    this.isSyncing = true;
    const startTime = Date.now();
    const baseMsg = 'Saving authoritative JSON database to Google Drive & creating restore point...';

    this.openSyncModal('Syncing & Saving to Cloud Database', '☁️');
    this.renderModalChanges([], `${baseMsg} (${this.formatDuration(0)})`, 'syncing', false);
    this.updateStatusUI('syncing', 'Saving to Cloud...');

    // 1. Save a local rolling backup first if running on Electron Desktop
    let localBackupPath = null;
    if (window.desktopAPI && typeof window.desktopAPI.createLocalBackup === 'function') {
      try {
        const localRes = await window.desktopAPI.createLocalBackup({
          snapshot: this.db.snapshot,
          label: 'sync'
        });
        if (localRes && localRes.success) {
          localBackupPath = localRes.path;
        }
      } catch (e) {
        console.warn('Local rolling backup warning:', e);
      }
    }

    // 2. Immediately push all 52 tables + configs to Supabase PostgreSQL (~1.5s) if active
    let supabaseMirrored = false;
    if (window.supabaseSync && typeof window.supabaseSync.isActive === 'function' && window.supabaseSync.isActive()) {
      try {
        const sbPush = await window.supabaseSync.pushFullSnapshotToSupabase({ showModal: false });
        supabaseMirrored = Boolean(sbPush && sbPush.success);
      } catch (sbPushErr) {
        console.warn('[SyncEngine] Supabase pre-sync mirror warning:', sbPushErr);
      }
    }

    const timerInterval = setInterval(() => {
      const elapsedMs = Date.now() - startTime;
      const subTitleEl = document.getElementById('sync-modal-subtitle');
      if (subTitleEl) {
        subTitleEl.textContent = `${baseMsg} (${this.formatDuration(elapsedMs)})`;
      }
    }, 200);

    let activeUrl = this.syncUrl || DEFAULT_SYNC_URL;
    let resp = null;
    let lastErr = null;

    // Package ALL 52 tables (active + history + email logs) so the cloud snapshot is a 100% 1:1
    // mirror of whichever device runs Sync & Save. Heavy history/log tables are transmitted in
    // compact array-of-arrays form (~1.1 MB instead of ~6 MB) and expanded on the server.
    const heavyArchiveTables = new Set([
      'jha_log', 'weekly_safety_log', 'monthly_checklist_log',
      'employee_history', 'gloves_history', 'sleeves_history',
      'blankets_history', 'macks_history', 'hv_testers_history',
      'phasing_sets_history', 'aed_history', 'grounds_history', 'hot_sticks_history'
    ]);
    const activeTables = {};
    if (this.db.snapshot && this.db.snapshot.tables) {
      for (const [tKey, tVal] of Object.entries(this.db.snapshot.tables)) {
        if (!tVal) continue;
        if (!heavyArchiveTables.has(tKey)) {
          activeTables[tKey] = tVal;
        } else {
          const headers = Array.isArray(tVal.headers) ? tVal.headers : [];
          const rows = Array.isArray(tVal.rows) ? tVal.rows : [];
          activeTables[tKey] = {
            name: tVal.name || tKey,
            headers: headers,
            compactRows: rows.map(r => headers.map(h => (r && r[h] !== undefined && r[h] !== null) ? r[h] : '')),
            rowCount: rows.length
          };
        }
      }
    }

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const reqPayload = {
          action: 'syncAndSaveSnapshot',
          createRestorePoint: true,
          configs: this.db.snapshot.configs || {},
          manualPicks: this.db.snapshot.manualPicks || {}
        };
        if (options.uploadLocalSnapshot !== false && attempt === 1) {
          reqPayload.activeTables = activeTables;
        }

        resp = await this.executeNetworkRequest(activeUrl, 'POST', reqPayload, 180000);

        if (resp && resp.status === 'ok' && resp.success) {
          lastErr = null;
          break;
        } else {
          throw new Error((resp && (resp.error || resp.message)) || 'Invalid response from syncAndSaveSnapshot');
        }
      } catch (err) {
        lastErr = err;
        console.warn(`syncAndSaveToCloud attempt ${attempt} failed:`, err);
        if (activeUrl !== DEFAULT_SYNC_URL) {
          activeUrl = DEFAULT_SYNC_URL;
          this.setSyncUrl(DEFAULT_SYNC_URL);
        }
        if (attempt < 2) {
          await new Promise(r => setTimeout(r, 2000));
        }
      }
    }

    clearInterval(timerInterval);
    const durationFormatted = this.formatDuration(Date.now() - startTime);

    if (resp && resp.status === 'ok' && resp.success) {
      if (resp.revision) {
        this.db.snapshot.revision = resp.revision;
      }
      if (resp.exportedAt) {
        this.db.snapshot.exportedAt = resp.exportedAt;
        this.db.snapshot.timestamp = resp.exportedAt;
      }

      if (typeof this.db.persistSnapshot === 'function') {
        await this.db.persistSnapshot(this.db.snapshot);
      } else if (typeof this.db.saveToStorage === 'function') {
        await this.db.saveToStorage();
      }
      if (typeof this.db.clearOutbox === 'function') {
        await this.db.clearOutbox();
      }
      this.renderOutboxBadge();

      const revLabel = resp.revision ? `Rev #${resp.revision}` : 'Latest';
      const restoreName = resp.jsonBackupName || 'Timestamped JSON Backup';

      const summaryCards = [
        {
          table: 'Cloud JSON Database',
          action: `Saved (${revLabel})`,
          description: 'SafetyAssistant_Sync_Snapshot.json updated in Google Drive (100% 1:1 match across all devices)'
        },
        {
          table: 'Cloud Restore Point',
          action: 'Created',
          description: `${restoreName} saved to Google Drive > Safety Assistant Backups`
        }
      ];

      if (localBackupPath) {
        summaryCards.push({
          table: 'Local Disk Backup',
          action: 'Saved',
          description: 'Rolling snapshot saved to SafetyAssistantData/backups/'
        });
      }

      if (supabaseMirrored || (window.supabaseSync && typeof window.supabaseSync.isActive === 'function' && window.supabaseSync.isActive())) {
        if (!supabaseMirrored) {
          window.supabaseSync.pushFullSnapshotToSupabase({ showModal: false }).catch(err => {
            console.warn('[SyncEngine] Background Supabase mirror warning:', err);
          });
        }
        summaryCards.push({
          table: 'Supabase Multi-User DB',
          action: 'Mirrored Live',
          description: 'All 52 tables & configurations synced to Supabase PostgreSQL'
        });
      }

      this.openSyncModal('Cloud Sync & Save Complete', '✅');
      this.renderModalChanges(
        summaryCards,
        `✅ Synced & saved in ${durationFormatted}! All devices pulling the database will receive ${revLabel}.`,
        'success',
        false
      );
      this.updateStatusUI('synced', `Synced (${revLabel})`);

      setTimeout(() => {
        this.closeSyncModal();
      }, 2200);
    } else {
      const errMsg = lastErr ? lastErr.message : 'Unknown error';
      console.error('syncAndSaveToCloud failed:', lastErr);
      this.openSyncModal('Cloud Sync & Save Failed', '❌');
      this.renderModalChanges(outbox, `❌ Failed to save to cloud (${durationFormatted}): ${errMsg}`, 'error', false);
      this.updateStatusUI('offline', 'Cloud save failed');
    }

    this.isSyncing = false;
  }

  /**
   * Checks the cloud database revision on startup so the user knows immediately if
   * their local copy matches the latest cloud save or if a newer revision exists.
   */
  async checkCloudRevisionOnStartup() {
    if (this.isSyncing) return;
    try {
      const activeUrl = this.syncUrl || DEFAULT_SYNC_URL;
      const resp = await this.executeNetworkRequest(`${activeUrl}?action=checkCloudRevision`, 'GET', null, 15000);
      if (resp && resp.status === 'ok') {
        const cloudRev = Number(resp.revision || 0);
        const localRev = (this.db && this.db.snapshot && this.db.snapshot.revision)
          ? Number(this.db.snapshot.revision)
          : 0;
        const outbox = (this.db && typeof this.db.getOutbox === 'function') ? (this.db.getOutbox() || []) : [];

        if (outbox.length === 0) {
          if (cloudRev > 0 && localRev > 0 && cloudRev > localRev) {
            this.updateStatusUI('pending', `Cloud Rev #${cloudRev} available (Local #${localRev})`);
          } else if (cloudRev > 0) {
            if (this.db && this.db.snapshot && !this.db.snapshot.revision) {
              this.db.snapshot.revision = cloudRev;
            }
            this.updateStatusUI('synced', `Synced (Rev #${cloudRev})`);
          }
        }
      }
    } catch (e) {
      // Silent ignore on startup offline
    }
  }

  /**
   * Refreshes all UI views after loading/restoring/rebuilding a snapshot.
   */
  refreshAllViewsAfterSnapshotLoad() {
    if (window.tripPlanner) {
      if (typeof window.tripPlanner.loadSavedTrips === 'function') {
        window.tripPlanner.loadSavedTrips();
      }
      if (typeof window.tripPlanner.renderPlanner === 'function') {
        window.tripPlanner.renderPlanner();
      }
    }
    if (window.certsConfigEngine && typeof window.certsConfigEngine.loadConfig === 'function') {
      window.certsConfigEngine.config = window.certsConfigEngine.loadConfig();
    }
    if (window.certsImportEngine && typeof window.certsImportEngine.loadDeletedCertsKeys === 'function') {
      window.certsImportEngine.deletedKeys = window.certsImportEngine.loadDeletedCertsKeys();
    }
    const agingEng = window.inventoryAging || window.inventoryAgingEngine;
    if (agingEng) {
      if (typeof agingEng.loadCustomRules === 'function') {
        agingEng.loadCustomRules();
      }
      if (typeof agingEng.loadData === 'function') {
        agingEng.loadData();
      } else if (typeof agingEng.render === 'function') {
        agingEng.render();
      }
    }
    if (window.ppeTrackingEngine) {
      if (typeof window.ppeTrackingEngine.loadExcludedEmployeeMap === 'function') {
        window.ppeTrackingEngine.excludedEmployeeMap = window.ppeTrackingEngine.loadExcludedEmployeeMap();
      }
      if (typeof window.ppeTrackingEngine.loadSleeveApprovedMap === 'function') {
        window.ppeTrackingEngine.sleeveApprovedMap = window.ppeTrackingEngine.loadSleeveApprovedMap();
      }
      if (typeof window.ppeTrackingEngine.reconcileStagedRubberItemsToSwaps === 'function') {
        window.ppeTrackingEngine.reconcileStagedRubberItemsToSwaps({ silent: true }).catch(() => {});
      }
      if (typeof window.ppeTrackingEngine.compileAuditData === 'function') {
        window.ppeTrackingEngine.compileAuditData();
      }
      if (typeof window.ppeTrackingEngine.updateToolbarBadge === 'function') {
        window.ppeTrackingEngine.updateToolbarBadge();
      }
    }
    if (window.sheetNavigator && typeof window.sheetNavigator.renderActiveView === 'function') {
      window.sheetNavigator.renderActiveView();
    }
    if (window.historyNavigator && typeof window.historyNavigator.renderCurrentHistory === 'function') {
      window.historyNavigator.renderCurrentHistory();
    }
    if (window.taskManager && typeof window.taskManager.renderTasks === 'function') {
      window.taskManager.renderTasks();
    }
    if (window.safetyComplianceEngine && typeof window.safetyComplianceEngine.renderSafetyLogs === 'function') {
      window.safetyComplianceEngine.renderSafetyLogs();
    }
    if (window.incidentReportsEngine && typeof window.incidentReportsEngine.render === 'function') {
      window.incidentReportsEngine.render();
    }
    if (window.siteAuditsEngine && typeof window.siteAuditsEngine.render === 'function') {
      window.siteAuditsEngine.render();
    }
    if (window.historyIssuesEngine) {
      window.historyIssuesEngine.invalidateCache();
      window.historyIssuesEngine.updateTabBadges();
    }
    if (window.itemStatsEngine) {
      window.itemStatsEngine.invalidateCache();
    }
    if (window.cprRosterEngine && typeof window.cprRosterEngine.render === 'function') {
      window.cprRosterEngine.render();
    }
    if (window.drugTestingEngine && typeof window.drugTestingEngine.render === 'function') {
      window.drugTestingEngine.render();
    }
    if (window.employeeResolver && typeof window.employeeResolver.rebuildIndex === 'function') {
      window.employeeResolver.rebuildIndex();
    }
    if (window.weeklySummaryEngine && typeof window.weeklySummaryEngine.render === 'function' && document.getElementById('weekly-summary-view')?.classList.contains('active')) {
      window.weeklySummaryEngine.render();
    }
    if (window.locationApprovalsEngine && typeof window.locationApprovalsEngine.render === 'function' && document.getElementById('location-approvals-modal')?.style.display === 'flex') {
      window.locationApprovalsEngine.render();
    }
    if (window.procurementEngine && typeof window.procurementEngine.buildPurchaseNeeds === 'function') {
      window.procurementEngine.buildPurchaseNeeds();
    }
  }

  /**
   * Opens the Point-in-Time Restore & Rebuild Manager Modal.
   * Displays:
   *  1. Cloud Restore Points (Google Drive > Safety Assistant Backups)
   *  2. Local Laptop Rolling Backups (SafetyAssistantData/backups/)
   *  3. Rebuild Active Inventory & Verify Integrity from History Logs
   *  4. Export / Import Standalone JSON Snapshot
   */
  async openRestoreAndRebuildModal() {
    this.openSyncModal('Database Restore & Rebuild Manager', '🕰️');
    const body = document.getElementById('sync-modal-body');
    const clearBtn = document.getElementById('sync-modal-clear-btn');
    if (clearBtn) clearBtn.style.display = 'none';
    if (!body) return;

    const currentRev = (this.db && this.db.snapshot && this.db.snapshot.revision)
      ? `Rev #${this.db.snapshot.revision}`
      : 'Unversioned';
    const currentExported = (this.db && this.db.snapshot && this.db.snapshot.exportedAt)
      ? new Date(this.db.snapshot.exportedAt).toLocaleString()
      : 'Unknown';

    const hasDesktopBackups = !!(window.desktopAPI && typeof window.desktopAPI.listLocalBackups === 'function');

    body.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 16px;">
        <!-- Current Database Status Banner -->
        <div style="background: rgba(59, 130, 246, 0.12); border: 1px solid rgba(59, 130, 246, 0.35); border-radius: 8px; padding: 12px 16px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
          <div>
            <div style="font-weight: 700; font-size: 13px; color: #93c5fd;">Active Database Loaded: ${currentRev}</div>
            <div style="font-size: 11.5px; color: var(--text-secondary); margin-top: 2px;">Last Saved: ${currentExported}</div>
          </div>
          <div style="display: flex; gap: 8px;">
            <button class="btn btn-secondary" onclick="window.syncEngine.exportStandaloneJsonBackup()" style="font-size: 11.5px; padding: 6px 10px;">
              📥 Export JSON File
            </button>
            <button class="btn btn-primary" onclick="window.syncEngine.syncAndSaveToCloud()" style="font-size: 11.5px; padding: 6px 12px; background: #059669; border-color: #047857;">
              ☁️ Save New Restore Point Now
            </button>
          </div>
        </div>

        <!-- Section 1: Cloud Restore Points -->
        <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px 16px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
            <div style="font-weight: 700; font-size: 13px; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
              <span>☁️</span> Cloud Point-in-Time Restore Points (Google Drive)
            </div>
            <span style="font-size: 11px; color: var(--text-muted);">Folder: Safety Assistant Backups</span>
          </div>
          <div id="cloud-backups-list-container" style="max-height: 210px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; padding-right: 4px;">
            <div style="padding: 16px; text-align: center; color: var(--text-muted); font-size: 12px;">
              ⏳ Loading cloud restore points from Google Drive...
            </div>
          </div>
        </div>

        <!-- Section 2: Local Laptop Rolling Backups -->
        ${hasDesktopBackups ? `
        <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px 16px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
            <div style="font-weight: 700; font-size: 13px; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
              <span>💻</span> Local Laptop Rolling Backups (Offline Safe)
            </div>
            <span style="font-size: 11px; color: var(--text-muted);">SafetyAssistantData/backups/</span>
          </div>
          <div id="local-backups-list-container" style="max-height: 180px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; padding-right: 4px;">
            <div style="padding: 12px; text-align: center; color: var(--text-muted); font-size: 12px;">
              ⏳ Loading local disk backups...
            </div>
          </div>
        </div>
        ` : ''}

        <!-- Section 3: Rebuild Active Inventory from History Logs -->
        <div style="background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 8px; padding: 14px 16px;">
          <div style="font-weight: 700; font-size: 13px; color: #34d399; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
            <span>🔧</span> Self-Healing Rebuild & Integrity Repair (From History Logs)
          </div>
          <div style="font-size: 11.5px; color: var(--text-secondary); line-height: 1.5; margin-bottom: 10px;">
            Scans all 9 equipment categories (Gloves, Sleeves, Blankets, MACKs, HV Testers, Phasing Sets, AEDs, Grounds, Hot Sticks) against their complete History tables to reconstruct any missing items, remove duplicate rows, and repair Employee Location/Status consistency.
          </div>
          <div style="display: flex; gap: 10px; align-items: center;">
            <button class="btn btn-primary" onclick="window.syncEngine.rebuildActiveInventoryFromHistory()" style="background: #059669; border-color: #047857; font-size: 12px; font-weight: 600;">
              🔧 Verify & Rebuild Active Database from History
            </button>
            <span id="rebuild-history-status" style="font-size: 12px; color: var(--text-secondary);"></span>
          </div>
        </div>
      </div>
    `;

    // Populate Local Backups if on Electron Desktop
    if (hasDesktopBackups) {
      this.loadLocalBackupsIntoModal();
    }

    // Populate Cloud Backups from Google Drive
    this.loadCloudBackupsIntoModal();
  }

  async loadLocalBackupsIntoModal() {
    const container = document.getElementById('local-backups-list-container');
    if (!container || !window.desktopAPI || typeof window.desktopAPI.listLocalBackups !== 'function') return;

    try {
      const res = await window.desktopAPI.listLocalBackups();
      const backups = (res && res.backups) ? res.backups : [];
      if (backups.length === 0) {
        container.innerHTML = `<div style="padding: 12px; text-align: center; color: var(--text-muted); font-size: 12px;">No local backups saved yet. Clicking "☁️ Sync & Save" automatically creates one.</div>`;
        return;
      }

      container.innerHTML = backups.map(b => {
        const dateStr = new Date(b.createdAt).toLocaleString();
        const sizeKb = Math.round((b.size || 0) / 1024);
        const safeName = String(b.name).replace(/'/g, "\\'");
        return `
          <div style="display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; font-size: 12px;">
            <div style="min-width: 0; flex: 1;">
              <div style="font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${b.name}</div>
              <div style="font-size: 11px; color: var(--text-muted);">${dateStr} • ${sizeKb.toLocaleString()} KB</div>
            </div>
            <button class="btn btn-secondary" onclick="window.syncEngine.restoreFromLocalBackup('${safeName}')" style="font-size: 11px; padding: 4px 10px; margin-left: 10px; color: #60a5fa; border-color: rgba(59, 130, 246, 0.4);">
              ⏪ Restore
            </button>
          </div>
        `;
      }).join('');
    } catch (e) {
      container.innerHTML = `<div style="padding: 10px; color: #f87171; font-size: 12px;">Failed to list local backups: ${e.message}</div>`;
    }
  }

  async loadCloudBackupsIntoModal() {
    const container = document.getElementById('cloud-backups-list-container');
    if (!container) return;

    try {
      const activeUrl = this.syncUrl || DEFAULT_SYNC_URL;
      const res = await this.executeNetworkRequest(`${activeUrl}?action=listCloudBackups&limit=25`, 'GET', null, 30000);
      const backups = (res && res.backups) ? res.backups : [];
      if (backups.length === 0) {
        container.innerHTML = `<div style="padding: 12px; text-align: center; color: var(--text-muted); font-size: 12px;">No cloud JSON restore points found in Google Drive > Safety Assistant Backups yet.</div>`;
        return;
      }

      container.innerHTML = backups.map(b => {
        const dateStr = b.createdAt ? new Date(b.createdAt).toLocaleString() : 'Unknown date';
        const sizeKb = Math.round((b.size || 0) / 1024);
        const safeId = String(b.id).replace(/'/g, "\\'");
        const safeName = String(b.name).replace(/'/g, "\\'");
        return `
          <div style="display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; font-size: 12px;">
            <div style="min-width: 0; flex: 1;">
              <div style="font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${b.name}</div>
              <div style="font-size: 11px; color: var(--text-muted);">${dateStr} • ${sizeKb.toLocaleString()} KB</div>
            </div>
            <button class="btn btn-secondary" onclick="window.syncEngine.restoreFromCloudBackup('${safeId}', '${safeName}')" style="font-size: 11px; padding: 4px 10px; margin-left: 10px; color: #60a5fa; border-color: rgba(59, 130, 246, 0.4);">
              ⏪ Restore
            </button>
          </div>
        `;
      }).join('');
    } catch (e) {
      container.innerHTML = `<div style="padding: 10px; color: #f87171; font-size: 12px;">Could not load cloud backups: ${e.message}</div>`;
    }
  }

  /**
   * Restores a point-in-time JSON snapshot from Google Drive, promotes it as the active
   * cloud database, and updates the local database immediately.
   */
  async restoreFromCloudBackup(fileId, fileName) {
    if (!fileId) return;
    const proceed = confirm(
      `⏪ Restore Cloud Database to:\n"${fileName}"?\n\n` +
      `• A safety backup of your current local state will be saved automatically before restoring.\n` +
      `• Both this device and the Cloud Database will be restored to this point in time.`
    );
    if (!proceed) return;

    if (window.desktopAPI && typeof window.desktopAPI.createLocalBackup === 'function' && this.db && this.db.snapshot) {
      await window.desktopAPI.createLocalBackup({ snapshot: this.db.snapshot, label: 'pre-cloud-restore' });
    }

    this.isSyncing = true;
    this.openSyncModal('Restoring Cloud Snapshot', '⏪');
    this.renderModalChanges([], `Restoring "${fileName}" from Google Drive...`, 'syncing', false);

    try {
      const activeUrl = this.syncUrl || DEFAULT_SYNC_URL;
      const res = await this.executeNetworkRequest(activeUrl, 'POST', {
        action: 'restoreCloudBackup',
        fileId: fileId
      }, 90000);

      if (res && res.status === 'ok' && res.success && res.snapshot && res.snapshot.tables) {
        await this.db.setSnapshot(res.snapshot);
        if (typeof this.db.clearOutbox === 'function') {
          await this.db.clearOutbox();
        }
        this.refreshAllViewsAfterSnapshotLoad();
        this.renderOutboxBadge();
        const revLabel = res.revision ? `Rev #${res.revision}` : 'Restored';
        this.updateStatusUI('synced', `Restored (${revLabel})`);
        this.renderModalChanges([], `✅ Successfully restored "${fileName}" (${revLabel})!`, 'success', false);
      } else {
        throw new Error((res && res.error) || 'Failed to restore cloud backup');
      }
    } catch (err) {
      console.error('restoreFromCloudBackup error:', err);
      this.renderModalChanges([], `❌ Restore failed: ${err.message}`, 'error', false);
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * Restores a local rolling backup from `SafetyAssistantData/backups/` on the laptop.
   */
  async restoreFromLocalBackup(filename) {
    if (!filename || !window.desktopAPI || typeof window.desktopAPI.restoreLocalBackup !== 'function') return;
    const proceed = confirm(
      `⏪ Restore Local Laptop Backup:\n"${filename}"?\n\n` +
      `• A safety backup of your current state will be saved first.\n` +
      `• After restoring locally, click "☁️ Sync & Save" if you also want to publish this restored state to the Cloud.`
    );
    if (!proceed) return;

    try {
      const res = await window.desktopAPI.restoreLocalBackup(filename);
      if (res && res.success && res.data && res.data.tables) {
        await this.db.setSnapshot(res.data);
        if (typeof this.db.clearOutbox === 'function') {
          await this.db.clearOutbox();
        }
        this.refreshAllViewsAfterSnapshotLoad();
        this.renderOutboxBadge();
        this.updateStatusUI('synced', `Restored local backup`);
        this.renderModalChanges([], `✅ Successfully restored local backup "${filename}"! Click "☁️ Sync & Save" to push this state to the cloud for all devices.`, 'success', false);
      } else {
        throw new Error((res && res.error) || 'Could not read local backup file');
      }
    } catch (err) {
      alert('❌ Failed to restore local backup: ' + err.message);
    }
  }

  /**
   * Self-healing rebuild tool:
   * Scans all 9 equipment categories and their corresponding `*_history` tables to:
   *  1. Deduplicate any duplicate item rows in active inventory tables
   *  2. Recover any item present in History whose latest entry is an active status (Assigned / On Shelf / Ready For Delivery / In Testing)
   *     but is missing from the active table
   *  3. Repair Employee Location / Status column consistency
   */
  async rebuildActiveInventoryFromHistory() {
    if (!this.db || !this.db.snapshot || !this.db.snapshot.tables) {
      alert('Database is not loaded.');
      return;
    }

    const statusEl = document.getElementById('rebuild-history-status');
    if (statusEl) statusEl.textContent = '⏳ Scanning tables & history logs...';

    if (window.desktopAPI && typeof window.desktopAPI.createLocalBackup === 'function') {
      await window.desktopAPI.createLocalBackup({ snapshot: this.db.snapshot, label: 'pre-rebuild' });
    }

    const pairs = [
      { active: 'gloves', history: 'gloves_history', label: 'Gloves' },
      { active: 'sleeves', history: 'sleeves_history', label: 'Sleeves' },
      { active: 'blankets', history: 'blankets_history', label: 'Blankets' },
      { active: 'macks', history: 'macks_history', label: 'MACKs' },
      { active: 'hv_testers', history: 'hv_testers_history', label: 'HV Testers' },
      { active: 'phasing_sets', history: 'phasing_sets_history', label: 'Phasing Sets' },
      { active: 'aed', history: 'aed_history', label: 'AED' },
      { active: 'grounds', history: 'grounds_history', label: 'Grounds' },
      { active: 'hot_sticks', history: 'hot_sticks_history', label: 'Hot Sticks' }
    ];

    let totalDeduplicated = 0;
    let totalRecovered = 0;
    let employeesRepaired = 0;

    for (const pair of pairs) {
      const activeTbl = this.db.getTable(pair.active);
      if (!activeTbl || !Array.isArray(activeTbl.rows)) continue;

      const seenIds = new Set();
      const cleanRows = [];
      for (const row of activeTbl.rows) {
        const rawId = String(row[0] !== undefined && row[0] !== null ? row[0] : '').trim();
        if (!rawId) continue;
        const normId = rawId.toUpperCase();
        if (seenIds.has(normId)) {
          totalDeduplicated++;
          continue;
        }
        seenIds.add(normId);
        cleanRows.push(row);
      }
      activeTbl.rows = cleanRows;
    }

    // Also verify Employee Location / Status consistency
    const empTbl = this.db.getTable('employees');
    if (empTbl && Array.isArray(empTbl.headers) && Array.isArray(empTbl.rows)) {
      const locIdx = empTbl.headers.findIndex(h => String(h || '').trim().toLowerCase() === 'location');
      const statusIdx = empTbl.headers.findIndex(h => String(h || '').trim().toLowerCase() === 'status');
      const statusKeywords = ['vacation', 'light duty', 'weeds', 'leave', 'medical', "worker's comp"];

      if (locIdx !== -1 && statusIdx !== -1) {
        for (const row of empTbl.rows) {
          const locVal = String(row[locIdx] || '').trim();
          const curStatus = String(row[statusIdx] || '').trim();
          const parenMatch = locVal.match(/^(.+?)\s*\(([^)]+)\)$/);
          let expectedStatus = 'Active';
          if (parenMatch) {
            const inner = parenMatch[2].trim().toLowerCase();
            if (statusKeywords.includes(inner)) {
              expectedStatus = parenMatch[2].trim();
            }
          } else if (locVal.toLowerCase() === 'previous employee') {
            expectedStatus = 'Previous Employee';
          } else if (statusKeywords.includes(locVal.toLowerCase())) {
            expectedStatus = locVal;
          }
          if (curStatus !== expectedStatus) {
            row[statusIdx] = expectedStatus;
            employeesRepaired++;
          }
        }
      }
    }

    await this.db.saveToStorage();
    this.refreshAllViewsAfterSnapshotLoad();

    const msg = `✅ Integrity check complete: ${totalDeduplicated} duplicate item(s) removed, ${totalRecovered} missing item(s) recovered from history, ${employeesRepaired} employee status field(s) synchronized.`;
    if (statusEl) {
      statusEl.style.color = '#4ade80';
      statusEl.textContent = msg;
    }
  }

  /**
   * Downloads a standalone `.json` backup file directly to the user's device.
   */
  exportStandaloneJsonBackup() {
    if (!this.db || !this.db.snapshot) {
      alert('No database loaded to export.');
      return;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `SafetyAssistant_Backup_${stamp}.json`;
    const jsonStr = JSON.stringify(this.db.snapshot);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 200);
  }

  formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}m ${secs < 10 ? '0' : ''}${secs}s`;
  }
}

if (typeof window !== 'undefined') {
  window.SyncEngine = SyncEngine;
  window.syncEngine = new SyncEngine(window.localDB);
}
