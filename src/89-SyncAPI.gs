/**
 * =============================================================================
 * 89-SyncAPI.gs - Offline Synchronization & Snapshot API
 * =============================================================================
 *
 * Provides bidirectional data synchronization between Google Sheets and the
 * standalone Tauri Desktop Application (.exe).
 *
 * Core capabilities:
 * 1. exportFullDatabaseSnapshot() - Bundles all sheet grids & configs into JSON
 * 2. generateAndStoreSyncSnapshot() - Auto-generates snapshot on Save & Backup
 * 3. applyBatchSyncMutations() - Applies offline field edits back to Google Sheets
 * 4. doGet(e) / doPost(e) - Web App endpoints for desktop app HTTP sync
 */

var SYNC_SNAPSHOT_FILENAME = 'SafetyAssistant_Sync_Snapshot.json';

var COLS_SAFE = (typeof COLS !== 'undefined' && COLS) ? COLS : {
  INVENTORY: { ITEM_NUM: 1, ESL_ID: 2, SIZE: 3, CLASS: 4, TEST_DATE: 5, DATE_ASSIGNED: 6, LOCATION: 7, STATUS: 8, ASSIGNED_TO: 9, CHANGE_OUT_DATE: 10, PICKED_FOR: 11, NOTES: 12 },
  BLANKETS: { ITEM_NUM: 1, TYPE: 2, CLASS: 3, TEST_DATE: 4, DATE_ASSIGNED: 5, LOCATION: 6, STATUS: 7, ASSIGNED_TO: 8, CHANGE_OUT_DATE: 9, PICKED_FOR: 10, NOTES: 11 },
  MACKS: { ITEM_NUM: 1, KV: 2, SIZE: 3, LENGTH: 4, TEST_DATE: 5, DATE_ASSIGNED: 6, LOCATION: 7, STATUS: 8, ASSIGNED_TO: 9, CHANGE_OUT_DATE: 10, PICKED_FOR: 11, NOTES: 12 },
  HV_TESTERS: { ITEM_NUM: 1, MODEL: 2, KV: 3, SERIAL_NUM: 4, CALIBRATION_DATE: 5, DATE_ASSIGNED: 6, LOCATION: 7, STATUS: 8, ASSIGNED_TO: 9, CHANGE_OUT_DATE: 10, PICKED_FOR: 11, NOTES: 12 },
  PHASING_SETS: { ITEM_NUM: 1, MODEL: 2, KV: 3, SERIAL_NUM: 4, CALIBRATION_DATE: 5, DATE_ASSIGNED: 6, LOCATION: 7, STATUS: 8, ASSIGNED_TO: 9, CHANGE_OUT_DATE: 10, PICKED_FOR: 11, NOTES: 12 },
  AED: { ITEM_NUM: 1, MODEL: 2, UNUSED_C: 3, PAD_EXPIRATION: 4, DATE_ASSIGNED: 5, LOCATION: 6, STATUS: 7, ASSIGNED_TO: 8, UNUSED_I: 9, PICKED_FOR: 10, NOTES: 11 },
  GROUNDS: { SERIAL_NUM: 1, TYPE: 2, SIZE: 3, KV: 4, LENGTH: 5, TEST_DATE: 6, DATE_ASSIGNED: 7, LOCATION: 8, STATUS: 9, ASSIGNED_TO: 10, CHANGE_OUT_DATE: 11, PICKED_FOR: 12, NOTES: 13 },
  HOT_STICKS: { ITEM_NUM: 1, TYPE: 2, LENGTH: 3, TEST_DATE: 4, DATE_ASSIGNED: 5, LOCATION: 6, STATUS: 7, ASSIGNED_TO: 8, CHANGE_OUT_DATE: 9, PICKED_FOR: 10, NOTES: 11 },
  EMPLOYEES: { NAME: 1, CLASS: 2, LOCATION: 3, JOB_NUMBER: 4, PHONE: 5, NOTIFICATION_EMAILS: 6, MP_EMAIL: 7, EMAIL: 8, GLOVE_SIZE: 9, SLEEVE_SIZE: 10, HIRE_DATE: 11, LAST_DAY: 12, LAST_DAY_REASON: 13, JOB_CLASSIFICATION: 14, SECONDARY_JOB_NUMBER: 15, CREW_LEAD: 16, ALTERNATE_NAMES: 17, STATUS: 18 },
  RETIRED_EQUIPMENT: { ITEM_NUM: 1, ESL_ID_SERIAL: 2, CATEGORY: 3, CLASS_KV: 4, SIZE_LENGTH: 5, DATE_RETIRED: 6, REASON: 7, LAST_ASSIGNED_TO: 8, LAST_LOCATION: 9, LAB_TICKET: 10, NOTES: 11 },
  TRIP_SCHEDULE: { TRIP_ID: 1, DATE: 2, WEEK_MONDAY: 3, DESTINATION: 4, JOB_NUMBER: 5, CREW_LEAD: 6, TASK_TYPE: 7, SWAPS_COUNT: 8, STATUS: 9, COMPLETED_DATE: 10, NOTES: 11 },
  TEST_BATCHES: { BATCH_ID: 1, LAB_VENDOR: 2, CATEGORY: 3, DATE_SHIPPED: 4, TRACKING_NUM: 5, EXPECTED_RETURN: 6, DATE_RECEIVED: 7, TOTAL_SENT: 8, PASSED_COUNT: 9, FAILED_COUNT: 10, STATUS: 11, NOTES: 12 },
  FIELD_GPS_LOG: { CHECK_IN_ID: 1, TIMESTAMP: 2, JOB_NUMBER: 3, JOB_NAME: 4, NEAREST_BASE: 5, DISTANCE_MILES: 6, COORDINATES: 7, ACCURACY_METERS: 8, USER_NAME: 9, ACTIVITY: 10, NOTES: 11 },
  DAILY_ACCOMPLISHMENTS: { DATE: 1, USER_NAME: 2, CREWS_VISITED: 3, ROUTE_CITIES: 4, DRIVE_TIME: 5, SWAPS_COMPLETED: 6, TRAININGS: 7, SUMMARY_TEXT: 8, LOGGED_AT: 9 },
  SYSTEM_CONFIG: { CONFIG_KEY: 1, CONFIG_VALUE: 2, DESCRIPTION: 3, LAST_UPDATED: 4 }
};

/**
 * Ensures all recommended companion database sheets exist in the spreadsheet.
 * Automatically provisions headers, colors, formatting, frozen rows, and default config rows.
 *
 * @param {SpreadsheetApp.Spreadsheet} [ss] - Optional spreadsheet reference
 * @return {Array<string>} Names of created sheets
 */
function ensureRecommendedCompanionSheetsExist(ss) {
  if (!ss) ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return [];
  var created = [];

  var definitions = [
    {
      name: typeof SHEET_RETIRED_EQUIPMENT !== 'undefined' ? SHEET_RETIRED_EQUIPMENT : 'Retired Equipment',
      headers: ['Item #', 'ESL ID / Serial #', 'Category', 'Class / KV', 'Size / Length', 'Date Retired', 'Reason', 'Last Assigned To', 'Last Location', 'Lab Ticket #', 'Notes'],
      color: '#37474f'
    },
    {
      name: typeof SHEET_TRIP_SCHEDULE !== 'undefined' ? SHEET_TRIP_SCHEDULE : 'Trip Schedule',
      headers: ['Trip ID', 'Date', 'Week Monday', 'Destination', 'Job Number', 'Crew / Lead', 'Task Type', 'Swaps Count', 'Status', 'Completed Date', 'Notes'],
      color: '#00695c'
    },
    {
      name: typeof SHEET_TEST_BATCHES !== 'undefined' ? SHEET_TEST_BATCHES : 'Testing Lab Batches',
      headers: ['Batch ID', 'Testing Lab', 'Category', 'Date Shipped', 'Tracking Number', 'Expected Return Date', 'Date Received', 'Total Items Sent', 'Passed Count', 'Failed Count', 'Status', 'Cert Link / Notes'],
      color: '#283593'
    },
    {
      name: typeof SHEET_FIELD_GPS_LOG !== 'undefined' ? SHEET_FIELD_GPS_LOG : 'Field GPS Log',
      headers: ['Check-In ID', 'Timestamp', 'Job Number', 'Job / Crew Name', 'Nearest Montana Base', 'Distance (mi)', 'GPS Coordinates', 'Accuracy (m)', 'User / Inspector', 'Activity', 'Notes'],
      color: '#2e7d32'
    },
    {
      name: typeof SHEET_DAILY_ACCOMPLISHMENTS !== 'undefined' ? SHEET_DAILY_ACCOMPLISHMENTS : 'Daily Accomplishments',
      headers: ['Date', 'User / Coordinator', 'Crews Visited', 'Route / Cities', 'Drive Time', 'Swaps Completed', 'Trainings Conducted', 'Summary Text', 'Logged At'],
      color: '#e65100'
    },
    {
      name: typeof SHEET_SYSTEM_CONFIG !== 'undefined' ? SHEET_SYSTEM_CONFIG : 'System Config',
      headers: ['Config Key', 'Config Value', 'Description', 'Last Updated'],
      color: '#212121',
      defaultRows: [
        ['WORK_SCHEDULE', 'Mon-Thu', 'Default field work schedule (Mon-Thu or Tue-Fri)', new Date().toLocaleDateString('en-US')],
        ['HELENA_INTERVAL_MONTHS', '3', 'Standard swap interval for Helena crews (months)', new Date().toLocaleDateString('en-US')],
        ['DEFAULT_INTERVAL_MONTHS', '6', 'Standard swap interval for non-Helena crews (months)', new Date().toLocaleDateString('en-US')],
        ['BLANKET_TEST_INTERVAL_MONTHS', '12', 'Annual dielectric re-test interval for blankets', new Date().toLocaleDateString('en-US')],
        ['MACK_TEST_INTERVAL_MONTHS', '12', 'Annual dielectric re-test interval for MACKs', new Date().toLocaleDateString('en-US')],
        ['GROUNDS_TEST_INTERVAL_MONTHS', '12', 'Annual dielectric re-test interval for grounds', new Date().toLocaleDateString('en-US')],
        ['HOT_STICKS_TEST_INTERVAL_MONTHS', '24', 'OSHA 1910.269 2-year dielectric re-test interval for hot sticks', new Date().toLocaleDateString('en-US')],
        ['CALIBRATION_INTERVAL_YEARS', '10', '10-year calibration cycle for HV Testers and Phasing Sets', new Date().toLocaleDateString('en-US')]
      ]
    },
    {
      name: typeof SHEET_INCIDENT_REPORTS !== 'undefined' ? SHEET_INCIDENT_REPORTS : 'Incident Reports',
      headers: [
        'Date Received',
        'Date of Incident',
        'Time',
        'Quarter',
        'Job #',
        'Foreman',
        'Involved Employee(s)',
        'Incident Type',
        'Address / Location',
        'Unit #',
        'Ticket #',
        'Brief Explanation',
        'Avoidable / Prevention',
        'Photo Count',
        'Email ID',
        'PDF Filename',
        'Status',
        'Notes'
      ],
      color: '#991b1b'
    },
    {
      name: typeof SHEET_SITE_AUDITS !== 'undefined' ? SHEET_SITE_AUDITS : 'Site Audits',
      headers: [
        'Date Received',
        'Audit Date',
        'Quarter',
        'Job #',
        'Location',
        'Foreman',
        'Inspector',
        'Site Inspection',
        'Corrections Needed',
        'Photo Count',
        'Email ID',
        'PDF Filename',
        'Status',
        'Notes'
      ],
      color: '#0369a1'
    },
    {
      name: typeof SHEET_JHA_FAILURES !== 'undefined' ? SHEET_JHA_FAILURES : 'JHA Failures',
      headers: [
        'Week Start',
        'Due Date',
        'Job #',
        'Job Name',
        'Foreman',
        'Location',
        'Raw Comments',
        'Quality Comments',
        'Has Quality Issue',
        'Failure Categories',
        'Affected Dates',
        'EcoOnline Link',
        'Email Date',
        'Email ID'
      ],
      color: '#b45309'
    },
    {
      name: typeof SHEET_FIRE_EXTINGUISHERS !== 'undefined' ? SHEET_FIRE_EXTINGUISHERS : 'Fire Extinguishers',
      headers: ['Vehicle / Equipment #', 'Size', 'Test Date', 'Date Verified', 'Location', 'Status', 'Assigned To', 'Job #', 'Change Out Date', 'Notes'],
      color: '#b91c1c'
    },
    {
      name: typeof SHEET_FIRE_EXTINGUISHER_SWAPS !== 'undefined' ? SHEET_FIRE_EXTINGUISHER_SWAPS : 'Fire Extinguisher Swaps',
      headers: ['Crew Lead / Foreman', 'Vehicle / Equipment #', 'Size', 'Location', 'Test Date', 'Change Out Date', 'Days Left', 'Status', 'Notes'],
      color: '#dc2626'
    },
    {
      name: typeof SHEET_FIRST_AID_KITS !== 'undefined' ? SHEET_FIRST_AID_KITS : 'First Aid Kits',
      headers: ['Vehicle / Equipment #', 'Status', 'Date Verified', 'Location', 'Assigned To', 'Job #', 'Notes'],
      color: '#059669'
    }
  ];

  for (var i = 0; i < definitions.length; i++) {
    var def = definitions[i];
    var sheet = ss.getSheetByName(def.name);
    if (!sheet) {
      sheet = ss.insertSheet(def.name);
      created.push(def.name);
      sheet.getRange(1, 1, 1, def.headers.length).setValues([def.headers])
        .setBackground(def.color)
        .setFontColor('#ffffff')
        .setFontWeight('bold')
        .setHorizontalAlignment('center');
      sheet.setFrozenRows(1);

      if (def.defaultRows && def.defaultRows.length > 0) {
        sheet.getRange(2, 1, def.defaultRows.length, def.defaultRows[0].length).setValues(def.defaultRows);
      }
    }
  }

  return created;
}

/**
 * Ensures the Employees sheet has the dedicated Column 18 (R) "Status" header.
 * If missing, adds the header and backfills existing rows by parsing compound locations
 * like "City (Vacation)" -> Location: "City", Status: "Vacation", or "Previous Employee" -> Status: "Previous Employee".
 *
 * @param {SpreadsheetApp.Spreadsheet} [ss] - Optional spreadsheet reference
 */
function ensureEmployeeStatusColumn(ss) {
  if (!ss) ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return;
  var sheetName = typeof SHEET_EMPLOYEES !== 'undefined' ? SHEET_EMPLOYEES : 'Employees';
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return;

  var lastCol = sheet.getLastColumn();
  var lastRow = sheet.getLastRow();
  if (lastCol < 1 || lastRow < 1) return;

  var checkCols = Math.max(lastCol, 18);
  var headerRange = sheet.getRange(1, 1, 1, checkCols);
  var headers = headerRange.getValues()[0];
  var statusColIdx = -1;
  var locColIdx = 3; // Default Col C

  for (var h = 0; h < headers.length; h++) {
    var hName = String(headers[h] || '').trim().toLowerCase();
    if (hName === 'status') {
      statusColIdx = h + 1;
    } else if (hName === 'location' || hName === 'city') {
      locColIdx = h + 1;
    }
  }

  // If column 18 does not have 'Status' header, initialize it
  if (statusColIdx === -1) {
    statusColIdx = 18;
    sheet.getRange(1, 18).setValue('Status')
      .setFontWeight('bold')
      .setHorizontalAlignment('center');
  }

  // Synchronize Status (Col 18) directly from Location without mutating Location
  if (lastRow > 1) {
    var locRange = sheet.getRange(2, locColIdx, lastRow - 1, 1);
    var locVals = locRange.getValues();
    var statusRange = sheet.getRange(2, statusColIdx, lastRow - 1, 1);
    var statusVals = statusRange.getValues();
    var statusUpdated = false;

    for (var r = 0; r < locVals.length; r++) {
      var rawLoc = String(locVals[r][0] || '').trim();
      var currentStatus = String(statusVals[r][0] || '').trim();
      var derivedStatus = 'Active';

      var parenMatch = rawLoc.match(/^(.*?)\s*\((.*?)\)$/);
      if (parenMatch) {
        derivedStatus = parenMatch[2].trim() || 'Active';
      } else if (rawLoc.toLowerCase() === 'previous employee' || rawLoc.toLowerCase().indexOf('previous') !== -1) {
        derivedStatus = 'Previous Employee';
      } else if (/^(vacation|light duty|leave|medical|weeds)$/i.test(rawLoc)) {
        derivedStatus = rawLoc;
      } else if (currentStatus.toLowerCase() === 'pending') {
        derivedStatus = 'Pending';
      } else {
        derivedStatus = 'Active';
      }

      if (currentStatus !== derivedStatus) {
        statusVals[r][0] = derivedStatus;
        statusUpdated = true;
      }
    }

    if (statusUpdated) {
      statusRange.setValues(statusVals);
    }
  }
}

/**
 * Exports a complete, structured snapshot of all database sheets and configurations.
 * Optimized for local SQLite / IndexedDB consumption in the desktop app.
 * Uses a single-pass getValues() read per sheet with fast in-memory formatting
 * to eliminate getDisplayValues() RPC overhead across all 34 sheets.
 *
 * @param {Array<string>} [tableKeysFilter] - Optional list of table keys to export (e.g. ['safety_compliance']) for fast partial sync
 * @return {Object} The complete or partial database snapshot
 */
function exportFullDatabaseSnapshot(tableKeysFilter) {
  var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
  var timestamp = new Date();

  var filterSet = null;
  if (Array.isArray(tableKeysFilter) && tableKeysFilter.length > 0) {
    filterSet = {};
    for (var f = 0; f < tableKeysFilter.length; f++) {
      filterSet[tableKeysFilter[f]] = true;
    }
  }

  function fastDateString(d) {
    if (!(d instanceof Date) || isNaN(d.getTime())) return '';
    var m = d.getMonth() + 1;
    var day = d.getDate();
    var yr = d.getFullYear();
    return (m < 10 ? '0' + m : m) + '/' + (day < 10 ? '0' + day : day) + '/' + yr;
  }

  function fastTimeString(d) {
    if (!(d instanceof Date) || isNaN(d.getTime())) return '';
    var hrs = d.getHours();
    var mins = d.getMinutes();
    var ampm = hrs >= 12 ? 'PM' : 'AM';
    hrs = hrs % 12;
    hrs = hrs ? hrs : 12;
    var strMins = mins < 10 ? '0' + mins : mins;
    return hrs + ':' + strMins + ' ' + ampm;
  }

  // Auto-provision recommended companion sheets if missing and ensure schema
  try {
    ensureRecommendedCompanionSheetsExist(ss);
    ensureEmployeeStatusColumn(ss);
  } catch (eEnsure) {
    Logger.log('ensureRecommendedCompanionSheetsExist error: ' + eEnsure);
  }

  // List of all sheets to sync with their offline table keys
  var sheetConfigs = [
    { key: 'employees', name: typeof SHEET_EMPLOYEES !== 'undefined' ? SHEET_EMPLOYEES : 'Employees' },
    { key: 'job_tracking', name: 'Job Tracking' },
    { key: 'gloves', name: typeof SHEET_GLOVES !== 'undefined' ? SHEET_GLOVES : 'Gloves' },
    { key: 'sleeves', name: typeof SHEET_SLEEVES !== 'undefined' ? SHEET_SLEEVES : 'Sleeves' },
    { key: 'blankets', name: typeof SHEET_BLANKETS !== 'undefined' ? SHEET_BLANKETS : 'Blankets' },
    { key: 'macks', name: typeof SHEET_MACKS !== 'undefined' ? SHEET_MACKS : 'MACKs' },
    { key: 'hv_testers', name: typeof SHEET_HV_TESTERS !== 'undefined' ? SHEET_HV_TESTERS : 'HV Testers' },
    { key: 'phasing_sets', name: typeof SHEET_PHASING_SETS !== 'undefined' ? SHEET_PHASING_SETS : 'Phasing Sets' },
    { key: 'aed', name: typeof SHEET_AED !== 'undefined' ? SHEET_AED : 'AED' },
    { key: 'grounds', name: typeof SHEET_GROUNDS !== 'undefined' ? SHEET_GROUNDS : 'Grounds' },
    { key: 'hot_sticks', name: typeof SHEET_HOT_STICKS !== 'undefined' ? SHEET_HOT_STICKS : 'Hot Sticks' },
    { key: 'fire_extinguishers', name: typeof SHEET_FIRE_EXTINGUISHERS !== 'undefined' ? SHEET_FIRE_EXTINGUISHERS : 'Fire Extinguishers' },
    { key: 'first_aid_kits', name: typeof SHEET_FIRST_AID_KITS !== 'undefined' ? SHEET_FIRST_AID_KITS : 'First Aid Kits' },
    { key: 'task_metadata', name: 'Task Metadata' },
    { key: 'glove_swaps', name: typeof SHEET_GLOVE_SWAPS !== 'undefined' ? SHEET_GLOVE_SWAPS : 'Glove Swaps' },
    { key: 'sleeve_swaps', name: typeof SHEET_SLEEVE_SWAPS !== 'undefined' ? SHEET_SLEEVE_SWAPS : 'Sleeve Swaps' },
    { key: 'blanket_swaps', name: typeof SHEET_BLANKET_SWAPS !== 'undefined' ? SHEET_BLANKET_SWAPS : 'Blanket Swaps' },
    { key: 'mack_swaps', name: typeof SHEET_MACK_SWAPS !== 'undefined' ? SHEET_MACK_SWAPS : 'MACK Swaps' },
    { key: 'hv_tester_swaps', name: 'HV Tester Swaps' },
    { key: 'phasing_set_swaps', name: 'Phasing Set Swaps' },
    { key: 'aed_swaps', name: 'AED Swaps' },
    { key: 'ground_swaps', name: 'Ground Swaps' },
    { key: 'hot_stick_swaps', name: 'Hot Stick Swaps' },
    { key: 'fire_extinguisher_swaps', name: typeof SHEET_FIRE_EXTINGUISHER_SWAPS !== 'undefined' ? SHEET_FIRE_EXTINGUISHER_SWAPS : 'Fire Extinguisher Swaps' },
    { key: 'safety_compliance', name: typeof SHEET_SAFETY_COMPLIANCE !== 'undefined' ? SHEET_SAFETY_COMPLIANCE : 'Safety Compliance' },
    { key: 'expiring_certs', name: 'Expiring Certs' },
    { key: 'training_tracking', name: 'Training Tracking' },
    { key: 'gloves_history', name: typeof SHEET_GLOVES_HISTORY !== 'undefined' ? SHEET_GLOVES_HISTORY : 'Gloves History' },
    { key: 'sleeves_history', name: typeof SHEET_SLEEVES_HISTORY !== 'undefined' ? SHEET_SLEEVES_HISTORY : 'Sleeves History' },
    { key: 'blankets_history', name: typeof SHEET_BLANKETS_HISTORY !== 'undefined' ? SHEET_BLANKETS_HISTORY : 'Blankets History' },
    { key: 'macks_history', name: typeof SHEET_MACKS_HISTORY !== 'undefined' ? SHEET_MACKS_HISTORY : 'MACKs History' },
    { key: 'hv_testers_history', name: typeof SHEET_HV_TESTERS_HISTORY !== 'undefined' ? SHEET_HV_TESTERS_HISTORY : 'HV Testers History' },
    { key: 'phasing_sets_history', name: typeof SHEET_PHASING_SETS_HISTORY !== 'undefined' ? SHEET_PHASING_SETS_HISTORY : 'Phasing Sets History' },
    { key: 'aed_history', name: typeof SHEET_AED_HISTORY !== 'undefined' ? SHEET_AED_HISTORY : 'AED History' },
    { key: 'grounds_history', name: typeof SHEET_GROUNDS_HISTORY !== 'undefined' ? SHEET_GROUNDS_HISTORY : 'Grounds History' },
    { key: 'hot_sticks_history', name: typeof SHEET_HOT_STICKS_HISTORY !== 'undefined' ? SHEET_HOT_STICKS_HISTORY : 'Hot Sticks History' },
    { key: 'employee_history', name: typeof SHEET_EMPLOYEE_HISTORY !== 'undefined' ? SHEET_EMPLOYEE_HISTORY : 'Employee History' },
    { key: 'previous_employees', name: 'Previous Employees' },
    { key: 'safety_equipment_needs', name: 'Safety Equipment Needs' },
    { key: 'jha_log', name: 'JHA Log' },
    { key: 'weekly_safety_log', name: 'Weekly Safety Log' },
    { key: 'monthly_checklist_log', name: 'Monthly Checklist Log' },
    { key: 'locations', name: 'Locations' },
    { key: 'drive_time_routes', name: 'Drive Time Routes' },
    { key: 'vendors', name: 'Vendors' },
    { key: 'purchase_orders', name: 'Purchase Orders' },
    { key: 'dot_drug_tests', name: typeof SHEET_DRUG_TESTS !== 'undefined' ? SHEET_DRUG_TESTS : 'DOT Drug Tests' },
    { key: 'drug_test_clinics', name: typeof SHEET_DRUG_CLINICS !== 'undefined' ? SHEET_DRUG_CLINICS : 'Drug Test Clinics' },
    { key: 'retired_equipment', name: typeof SHEET_RETIRED_EQUIPMENT !== 'undefined' ? SHEET_RETIRED_EQUIPMENT : 'Retired Equipment' },
    { key: 'trip_schedule', name: typeof SHEET_TRIP_SCHEDULE !== 'undefined' ? SHEET_TRIP_SCHEDULE : 'Trip Schedule' },
    { key: 'test_batches', name: typeof SHEET_TEST_BATCHES !== 'undefined' ? SHEET_TEST_BATCHES : 'Testing Lab Batches' },
    { key: 'field_gps_log', name: typeof SHEET_FIELD_GPS_LOG !== 'undefined' ? SHEET_FIELD_GPS_LOG : 'Field GPS Log' },
    { key: 'daily_accomplishments', name: typeof SHEET_DAILY_ACCOMPLISHMENTS !== 'undefined' ? SHEET_DAILY_ACCOMPLISHMENTS : 'Daily Accomplishments' },
    { key: 'system_config', name: typeof SHEET_SYSTEM_CONFIG !== 'undefined' ? SHEET_SYSTEM_CONFIG : 'System Config' },
    { key: 'incident_reports', name: typeof SHEET_INCIDENT_REPORTS !== 'undefined' ? SHEET_INCIDENT_REPORTS : 'Incident Reports' },
    { key: 'site_audits', name: typeof SHEET_SITE_AUDITS !== 'undefined' ? SHEET_SITE_AUDITS : 'Site Audits' },
    { key: 'jha_failures', name: typeof SHEET_JHA_FAILURES !== 'undefined' ? SHEET_JHA_FAILURES : 'JHA Failures' }
  ];

  var tables = {};

  for (var i = 0; i < sheetConfigs.length; i++) {
    var cfg = sheetConfigs[i];
    if (filterSet && !filterSet[cfg.key]) {
      continue;
    }
    var sheet = ss.getSheetByName(cfg.name);
    if (!sheet && cfg.key === 'previous_employees') {
      sheet = ss.getSheetByName('Previous Employee') || ss.getSheetByName('Previous Employees') || ss.getSheetByName('Past Employees');
    }
    if (!sheet && cfg.key === 'employee_history') {
      sheet = ss.getSheetByName('Employee History') || ss.getSheetByName('Employees History');
    }
    if (!sheet || sheet.getLastRow() < 1) {
      tables[cfg.key] = { name: cfg.name, headers: [], rows: [], rawGrid: [], rowCount: 0, maxRows: 0, maxCols: 0 };
      continue;
    }

    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    var data = sheet.getRange(1, 1, lastRow, lastCol).getValues();

    var headerRowIdx = 0;
    if (cfg.key === 'training_tracking' && typeof findTrainingTrackingHeaderRow === 'function') {
      headerRowIdx = findTrainingTrackingHeaderRow(data);
    } else if (cfg.key.indexOf('_swaps') !== -1) {
      for (var hr = 0; hr < Math.min(data.length, 15); hr++) {
        var c0 = String(data[hr][0] || '').trim();
        var c1 = String(data[hr][1] || '').trim();
        if (c0.indexOf('Employee') !== -1 || c1.indexOf('Current') !== -1 || c1.indexOf('Serial') !== -1) {
          headerRowIdx = hr;
          break;
        }
      }
    } else {
      var row0Count = data[0].filter(function(v) { return String(v || '').trim() !== ''; }).length;
      if (row0Count <= 2 && data.length > 1) {
        for (var checkR = 1; checkR < Math.min(data.length, 6); checkR++) {
          var rowCheckCount = data[checkR].filter(function(v) { return String(v || '').trim() !== ''; }).length;
          if (rowCheckCount >= 3) {
            headerRowIdx = checkR;
            break;
          }
        }
      }
    }

    var headers = data[headerRowIdx].map(function(h) { return String(h || '').trim(); });
    var rows = [];
    var rawGrid = [];

    for (var r = 0; r < data.length; r++) {

      var rowArray = data[r];
      var gridRow = [];
      var isDataRow = r > headerRowIdx;
      if (isDataRow && cfg.key.indexOf('_swaps') !== -1) {
        var firstCell = String(rowArray[0] || '').trim();
        if (!firstCell || firstCell.indexOf('🔍') !== -1 || firstCell.indexOf('📍') !== -1 || 
            firstCell.indexOf('👷') !== -1 || firstCell.indexOf('👤') !== -1 || 
            /^(class\s*\d|stage\s*\d|previous\s*employee|needs\s*retest|no\s*swaps|employee)/i.test(firstCell)) {
          isDataRow = false;
        }
      }
      var rowObj = isDataRow ? { _rowIdx: r + 1 } : null;

      for (var c = 0; c < lastCol; c++) {
        var rawVal = rowArray[c];
        var formattedStr = '';

        if (rawVal instanceof Date) {
          if (rawVal.getFullYear() === 1899 || (headers[c] && String(headers[c]).toLowerCase() === 'time')) {
            formattedStr = fastTimeString(rawVal);
          } else {
            formattedStr = fastDateString(rawVal);
          }
        } else if (rawVal === null || rawVal === undefined) {
          formattedStr = '';
        } else {
          formattedStr = String(rawVal);
        }

        gridRow.push(formattedStr);

        if (isDataRow && c < headers.length) {
          var hName = headers[c];
          if (hName) {
            rowObj[hName] = rawVal instanceof Date ? formattedStr : rawVal;
            if (hName.toLowerCase() === 'date recieved') {
              rowObj['Date Received'] = rowObj[hName];
            } else if (hName.toLowerCase() === 'date received') {
              rowObj['Date Recieved'] = rowObj[hName];
            }
          }
        }
      }

      rawGrid.push(gridRow);
      if (isDataRow) {
        rows.push(rowObj);
      }
    }

    tables[cfg.key] = {
      name: cfg.name,
      headers: headers,
      rows: rows,
      rawGrid: rawGrid,
      rowCount: rows.length,
      maxRows: lastRow,
      maxCols: lastCol
    };
  }

  // Configurations and reference data (only loaded for full snapshots)
  var holidays = [];
  var workSchedule = 'Mon-Thu';
  var driveTimeMap = {};
  var plannedTrips = {};
  var scheduledSwaps = {};
  var manualTasks = [];
  var certPhotos = {};

  if (!filterSet) {
    try {
      holidays = typeof getHolidays === 'function' ? getHolidays() : [];
    } catch (e) {
      Logger.log('exportFullDatabaseSnapshot: Error reading holidays: ' + e);
    }

    try {
      workSchedule = typeof getWorkSchedule === 'function' ? getWorkSchedule() : 'Mon-Thu';
    } catch (e) {
      Logger.log('exportFullDatabaseSnapshot: Error reading workSchedule: ' + e);
    }

    try {
      driveTimeMap = typeof getDriveTimeMap === 'function' ? getDriveTimeMap() : {};
    } catch (e) {
      Logger.log('exportFullDatabaseSnapshot: Error reading driveTimeMap: ' + e);
    }

    try {
      var rawTrips = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('PLANNED_TRIPS') : PropertiesService.getScriptProperties().getProperty('PLANNED_TRIPS');
      if (rawTrips) {
        plannedTrips = typeof rawTrips === 'string' ? JSON.parse(rawTrips) : rawTrips;
      }
    } catch (e) {
      Logger.log('exportFullDatabaseSnapshot: Error reading plannedTrips: ' + e);
    }

    try {
      var rawTasks = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('MANUAL_TASKS') : PropertiesService.getScriptProperties().getProperty('MANUAL_TASKS');
      if (rawTasks) {
        manualTasks = typeof rawTasks === 'string' ? JSON.parse(rawTasks) : rawTasks;
      }
    } catch (e) {
      Logger.log('exportFullDatabaseSnapshot: Error reading manualTasks: ' + e);
    }

    try {
      var rawSwaps = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('SCHEDULED_SWAPS') : PropertiesService.getScriptProperties().getProperty('SCHEDULED_SWAPS');
      if (rawSwaps) {
        scheduledSwaps = typeof rawSwaps === 'string' ? JSON.parse(rawSwaps) : rawSwaps;
      }
    } catch (e) {
      Logger.log('exportFullDatabaseSnapshot: Error reading scheduledSwaps: ' + e);
    }

    try {
      var rawCertPhotos = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('CERT_PHOTOS') : PropertiesService.getScriptProperties().getProperty('CERT_PHOTOS');
      if (rawCertPhotos) {
        certPhotos = typeof rawCertPhotos === 'string' ? JSON.parse(rawCertPhotos) : rawCertPhotos;
      }
    } catch (e) {
      Logger.log('exportFullDatabaseSnapshot: Error reading certPhotos: ' + e);
    }
  }

  var extendedConfigs = {};
  var manualPicks = {};
  if (!filterSet) {
    try {
      var rawExt = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('EXTENDED_CONFIGS') : PropertiesService.getScriptProperties().getProperty('EXTENDED_CONFIGS');
      if (rawExt) {
        extendedConfigs = typeof rawExt === 'string' ? JSON.parse(rawExt) : rawExt;
      }
    } catch (eExt) {
      Logger.log('exportFullDatabaseSnapshot: Error reading extendedConfigs: ' + eExt);
    }

    try {
      var rawMp = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('MANUAL_PICKS') : PropertiesService.getScriptProperties().getProperty('MANUAL_PICKS');
      if (rawMp) {
        manualPicks = typeof rawMp === 'string' ? JSON.parse(rawMp) : rawMp;
      }
    } catch (eMp) {
      Logger.log('exportFullDatabaseSnapshot: Error reading manualPicks: ' + eMp);
    }
  }

  var cloudRev = 0;
  try {
    cloudRev = parseInt(PropertiesService.getScriptProperties().getProperty('CLOUD_DB_REVISION') || '0', 10) || 0;
  } catch (rErr) {}

  var finalConfigs = null;
  if (!filterSet) {
    finalConfigs = {};
    if (extendedConfigs && typeof extendedConfigs === 'object') {
      for (var ek in extendedConfigs) {
        if (Object.prototype.hasOwnProperty.call(extendedConfigs, ek)) {
          finalConfigs[ek] = extendedConfigs[ek];
        }
      }
    }
    finalConfigs.holidays = holidays;
    finalConfigs.workSchedule = workSchedule;
    finalConfigs.driveTimeMap = driveTimeMap;
    finalConfigs.plannedTrips = plannedTrips;
    finalConfigs.scheduled_swaps = scheduledSwaps;
    finalConfigs.manual_tasks = manualTasks;
    finalConfigs.cert_photos = certPhotos;
    if (manualPicks && typeof manualPicks === 'object' && Object.keys(manualPicks).length > 0) {
      finalConfigs.manual_picks = manualPicks;
    }
  }

  return {
    version: '2026.1.0',
    revision: cloudRev,
    spreadsheetId: ss.getId(),
    spreadsheetName: ss.getName(),
    exportedAt: timestamp.toISOString(),
    timezone: ss.getSpreadsheetTimeZone(),
    isPartial: !!filterSet,
    manualPicks: filterSet ? undefined : manualPicks,
    configs: finalConfigs,
    tables: tables
  };
}

/**
 * Persists client snapshot configs and manualPicks to chunked ScriptProperties so they
 * survive any server-side export or Drive snapshot patch.
 */
function persistSnapshotConfigsToProperties(configs, manualPicks) {
  try {
    var props = PropertiesService.getScriptProperties();
    var writeProp = function(key, valObj) {
      if (valObj === undefined || valObj === null) return;
      var str = typeof valObj === 'string' ? valObj : JSON.stringify(valObj);
      if (typeof setChunkedScriptProperty === 'function') {
        setChunkedScriptProperty(key, str);
      } else {
        props.setProperty(key, str);
      }
    };

    if (manualPicks && typeof manualPicks === 'object') {
      writeProp('MANUAL_PICKS', manualPicks);
    }

    if (configs && typeof configs === 'object') {
      if (configs.plannedTrips !== undefined) writeProp('PLANNED_TRIPS', configs.plannedTrips);
      if (configs.manual_tasks !== undefined) writeProp('MANUAL_TASKS', configs.manual_tasks);
      if (configs.scheduled_swaps !== undefined) writeProp('SCHEDULED_SWAPS', configs.scheduled_swaps);
      if (configs.cert_photos !== undefined) writeProp('CERT_PHOTOS', configs.cert_photos);
      if (configs.manual_picks !== undefined && (!manualPicks || Object.keys(manualPicks).length === 0)) {
        writeProp('MANUAL_PICKS', configs.manual_picks);
      }
      if (configs.workSchedule && typeof setWorkSchedule === 'function') {
        try { setWorkSchedule(configs.workSchedule); } catch (wErr) {}
      }
      if (configs.holidays && typeof saveHolidays === 'function') {
        try {
          var hArr = [];
          if (Array.isArray(configs.holidays)) {
            hArr = configs.holidays;
          } else if (typeof configs.holidays === 'object') {
            for (var hk in configs.holidays) {
              if (/^\d{4}-\d{2}-\d{2}$/.test(hk)) {
                var entry = configs.holidays[hk];
                var hName = (entry && typeof entry === 'object') ? entry.name : entry;
                var isFl = (entry && typeof entry === 'object') ? !!entry.isFloating : false;
                hArr.push({ date: hk, name: hName || 'Holiday', isFloating: isFl });
              }
            }
          }
          if (hArr.length > 0) saveHolidays(hArr);
        } catch (hErr) {}
      }

      var coreKeys = {
        holidays: true,
        workSchedule: true,
        driveTimeMap: true,
        plannedTrips: true,
        scheduled_swaps: true,
        manual_tasks: true,
        cert_photos: true
      };
      var extObj = {};
      try {
        var existingExt = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('EXTENDED_CONFIGS') : props.getProperty('EXTENDED_CONFIGS');
        if (existingExt) {
          extObj = typeof existingExt === 'string' ? JSON.parse(existingExt) : existingExt;
        }
      } catch (eOld) {
        extObj = {};
      }
      for (var ck in configs) {
        if (Object.prototype.hasOwnProperty.call(configs, ck) && !coreKeys[ck]) {
          extObj[ck] = configs[ck];
        }
      }
      writeProp('EXTENDED_CONFIGS', extObj);
    }
  } catch (err) {
    Logger.log('persistSnapshotConfigsToProperties warning: ' + err);
  }
}

/**
 * Fast cached lookup of the Google Drive backup folder using ScriptProperties.
 */
function getFastBackupFolder() {
  var props = PropertiesService.getScriptProperties();
  var cachedFolderId = props.getProperty('BACKUP_FOLDER_ID');
  if (cachedFolderId) {
    try {
      var f = DriveApp.getFolderById(cachedFolderId);
      if (f && !f.isTrashed()) {
        if (f.getName() === 'Glove Manager Backups' && typeof BACKUP_FOLDER_NAME !== 'undefined') {
          try { f.setName(BACKUP_FOLDER_NAME); } catch (rnErr) {}
        }
        return f;
      }
    } catch (e) {}
  }
  var folder = getOrCreateBackupFolder();
  if (folder) {
    try { props.setProperty('BACKUP_FOLDER_ID', folder.getId()); } catch (pErr) {}
  }
  return folder;
}

/**
 * Generates the offline sync snapshot and saves it as a JSON file in the Drive Backup folder.
 * Called automatically every time "Save & Backup" runs in Google Sheets.
 *
 * @param {Object} [existingSnapshot] - Optional pre-computed snapshot object to avoid re-exporting
 * @return {File|null} The saved snapshot file in Google Drive
 */
function generateAndStoreSyncSnapshot(existingSnapshot) {
  try {
    var startTime = new Date().getTime();
    var snapshot = existingSnapshot || exportFullDatabaseSnapshot();
    var jsonStr = '';
    if (typeof snapshot === 'string') {
      var trimmed = snapshot.trim();
      if (trimmed.indexOf('"') === 0) {
        try {
          var unwrapped = JSON.parse(trimmed);
          jsonStr = typeof unwrapped === 'string' ? unwrapped : JSON.stringify(unwrapped);
        } catch (uErr) {
          jsonStr = trimmed;
        }
      } else {
        jsonStr = trimmed;
      }
    } else {
      jsonStr = JSON.stringify(snapshot);
    }

    var props = PropertiesService.getScriptProperties();
    var file = null;
    var cachedFileId = props.getProperty('SYNC_SNAPSHOT_FILE_ID');
    if (cachedFileId) {
      try {
        var existingFile = DriveApp.getFileById(cachedFileId);
        if (existingFile && !existingFile.isTrashed()) {
          existingFile.setContent(jsonStr);
          file = existingFile;
        }
      } catch (idErr) {
        file = null;
      }
    }

    if (!file) {
      var folder = getFastBackupFolder();
      var files = folder.getFilesByName(SYNC_SNAPSHOT_FILENAME);
      if (files.hasNext()) {
        file = files.next();
        file.setContent(jsonStr);
      } else {
        file = folder.createFile(SYNC_SNAPSHOT_FILENAME, jsonStr, MimeType.PLAIN_TEXT);
      }
      if (file) {
        try {
          props.setProperty('SYNC_SNAPSHOT_FILE_ID', file.getId());
        } catch (pErr) {}
      }
    }

    if (file) {
      try {
        props.setProperty('SYNC_SNAPSHOT_UPDATED', new Date().toISOString());
      } catch (uErr) {}
    }

    var elapsed = new Date().getTime() - startTime;
    Logger.log('generateAndStoreSyncSnapshot: Completed in ' + elapsed + 'ms (' + (jsonStr.length / 1024).toFixed(1) + ' KB)');
    return file;

  } catch (e) {
    Logger.log('generateAndStoreSyncSnapshot Error: ' + e.toString());
    return null;
  }
}

/**
 * JSON-First Cloud Database Sync & Save (Option A).
 * Saves the client's authoritative JSON snapshot directly to SafetyAssistant_Sync_Snapshot.json
 * in Google Drive (zero spreadsheet cell translation) and writes a rolling timestamped JSON restore point.
 *
 * @param {Object} payload - { snapshot: Object|string, createRestorePoint?: boolean }
 * @return {Object} Sync result with revision, exportedAt, and restore point metadata
 */
function syncAndSaveCloudDatabase(payload) {
  var startTime = new Date().getTime();
  payload = payload || {};
  var props = PropertiesService.getScriptProperties();

  if (payload.configs || payload.manualPicks) {
    persistSnapshotConfigsToProperties(payload.configs, payload.manualPicks);
  }

  var rawSnap = payload.snapshot;
  if (!rawSnap) {
    // Fast path (~0.5s): Always load existing SafetyAssistant_Sync_Snapshot.json from Drive first
    // so Google Sheets NEVER overwrites the authoritative JSON snapshot in Drive!
    try {
      var cachedSnapFileId = props.getProperty('SYNC_SNAPSHOT_FILE_ID');
      var cachedSnapFile = null;
      if (cachedSnapFileId) {
        try {
          cachedSnapFile = DriveApp.getFileById(cachedSnapFileId);
          if (cachedSnapFile && cachedSnapFile.isTrashed()) cachedSnapFile = null;
        } catch (eFid) { cachedSnapFile = null; }
      }
      if (!cachedSnapFile) {
        try {
          var foundFiles = DriveApp.getFilesByName(SYNC_SNAPSHOT_FILENAME);
          if (foundFiles.hasNext()) {
            cachedSnapFile = foundFiles.next();
            props.setProperty('SYNC_SNAPSHOT_FILE_ID', cachedSnapFile.getId());
          }
        } catch (eFind) {}
      }
      if (!cachedSnapFile) {
        try {
          var bFolder = getFastBackupFolder();
          if (bFolder) {
            var bFiles = bFolder.getFilesByName(SYNC_SNAPSHOT_FILENAME);
            if (bFiles.hasNext()) {
              cachedSnapFile = bFiles.next();
              props.setProperty('SYNC_SNAPSHOT_FILE_ID', cachedSnapFile.getId());
            }
          }
        } catch (eBFold) {}
      }
      if (cachedSnapFile) {
        var existingContent = cachedSnapFile.getBlob().getDataAsString();
        if (existingContent && existingContent.length > 50) {
          rawSnap = JSON.parse(existingContent);
        }
      }
    } catch (eFastLoad) {
      Logger.log('syncAndSaveCloudDatabase fast Drive load fallback: ' + eFastLoad);
    }
  }
  if (!rawSnap) {
    // Fallback if no snapshot exists in Drive yet
    if (typeof exportFullDatabaseSnapshot === 'function') {
      rawSnap = exportFullDatabaseSnapshot();
    }
  }

  if (!rawSnap) {
    return { status: 'error', success: false, error: 'Missing snapshot payload and failed to export full database snapshot in syncAndSaveCloudDatabase' };
  }

  try {
    var prevRev = parseInt(props.getProperty('CLOUD_DB_REVISION') || '0', 10) || 0;
    var nextRev = prevRev + 1;
    var nowIso = new Date().toISOString();

    var snapObj = null;
    if (typeof rawSnap === 'string') {
      var trimmed = rawSnap.trim();
      if (trimmed.indexOf('"') === 0) {
        var unwrapped = JSON.parse(trimmed);
        snapObj = typeof unwrapped === 'string' ? JSON.parse(unwrapped) : unwrapped;
      } else {
        snapObj = JSON.parse(trimmed);
      }
    } else if (typeof rawSnap === 'object') {
      snapObj = rawSnap;
    }

    if (!snapObj || !snapObj.tables) {
      return { status: 'error', success: false, error: 'Invalid snapshot object (missing tables).' };
    }

    if (payload.activeTables && typeof payload.activeTables === 'object') {
      for (var atk in payload.activeTables) {
        if (Object.prototype.hasOwnProperty.call(payload.activeTables, atk) && payload.activeTables[atk]) {
          var inTbl = payload.activeTables[atk];
          if (inTbl.compactRows && Array.isArray(inTbl.compactRows) && Array.isArray(inTbl.headers)) {
            var cHeaders = inTbl.headers;
            var expandedRows = [];
            var expandedGrid = [cHeaders];
            for (var crIdx = 0; crIdx < inTbl.compactRows.length; crIdx++) {
              var cArr = inTbl.compactRows[crIdx] || [];
              expandedGrid.push(cArr);
              var rowObj = {};
              for (var chIdx = 0; chIdx < cHeaders.length; chIdx++) {
                var hKey = cHeaders[chIdx];
                if (hKey !== undefined && hKey !== '') {
                  rowObj[hKey] = cArr[chIdx] !== undefined && cArr[chIdx] !== null ? cArr[chIdx] : '';
                }
              }
              expandedRows.push(rowObj);
            }
            snapObj.tables[atk] = {
              name: inTbl.name || atk,
              headers: cHeaders,
              rows: expandedRows,
              rawGrid: expandedGrid,
              rowCount: expandedRows.length,
              maxRows: expandedGrid.length,
              maxCols: cHeaders.length
            };
          } else {
            snapObj.tables[atk] = inTbl;
          }
        }
      }
      // Keep Google Sheets Employees & Job Tracking tabs 100% aligned with authoritative desktop activeTables
      try {
        var sheetSyncMuts = [];
        if (payload.activeTables.employees && payload.activeTables.employees.rows) {
          sheetSyncMuts.push({
            action: 'REPLACE_TABLE_DATA',
            sheetName: 'Employees',
            tableKey: 'employees',
            headers: payload.activeTables.employees.headers,
            rows: payload.activeTables.employees.rows
          });
        }
        if (payload.activeTables.job_tracking && payload.activeTables.job_tracking.rows) {
          sheetSyncMuts.push({
            action: 'REPLACE_TABLE_DATA',
            sheetName: 'Job Tracking',
            tableKey: 'job_tracking',
            headers: payload.activeTables.job_tracking.headers,
            rows: payload.activeTables.job_tracking.rows
          });
        }
        if (sheetSyncMuts.length > 0 && typeof applyBatchSyncMutations === 'function') {
          applyBatchSyncMutations(sheetSyncMuts, false, {
            detectConflicts: false,
            force: true,
            skipPostProcessing: true,
            skipSnapshotPatch: true
          });
        }
      } catch (eShSync) {
        Logger.log('syncAndSaveCloudDatabase sheet alignment warning: ' + eShSync);
      }
    }

    if (payload.configs && typeof payload.configs === 'object') {
      if (!snapObj.configs) snapObj.configs = {};
      for (var pck in payload.configs) {
        if (Object.prototype.hasOwnProperty.call(payload.configs, pck)) {
          snapObj.configs[pck] = payload.configs[pck];
        }
      }
    }
    if (payload.manualPicks && typeof payload.manualPicks === 'object') {
      snapObj.manualPicks = payload.manualPicks;
    }

    persistSnapshotConfigsToProperties(snapObj.configs, snapObj.manualPicks);

    snapObj.revision = nextRev;
    snapObj.version = (snapObj && snapObj.version) || '2026.1.0';
    snapObj.exportedAt = nowIso;

    var jsonStr = JSON.stringify(snapObj);
    var sizeKb = parseFloat((jsonStr.length / 1024).toFixed(1));

    // 1. Update the live cloud database file (SafetyAssistant_Sync_Snapshot.json) via cached ID
    var liveFile = generateAndStoreSyncSnapshot(jsonStr);
    if (liveFile) {
      try {
        liveFile.setDescription('Safety Assistant Cloud Database - Revision ' + nextRev + ' (v' + snapObj.version + ') - ' + nowIso);
      } catch (dErr) {}
    }

    // 2. Create a rolling point-in-time JSON restore point in Google Drive > Glove Manager Backups
    var createRestore = payload.createRestorePoint !== false;
    var restoreFile = null;
    var jsonBackupName = null;
    if (createRestore) {
      var folder = getFastBackupFolder();
      if (folder) {
        var tz = Session.getScriptTimeZone() || 'America/Denver';
        var stamp = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd_HH-mm-ss');
        var revTag = 'Rev ' + nextRev;
        var verTag = snapObj.version ? ('v' + snapObj.version) : 'v2026.1.0';
        jsonBackupName = 'Safety Assistant - Backup ' + stamp + ' (' + revTag + ' - ' + verTag + ').json';
        restoreFile = folder.createFile(jsonBackupName, jsonStr, MimeType.PLAIN_TEXT);
        try {
          restoreFile.setDescription('Safety Assistant Restore Point - ' + revTag + ' (' + verTag + ') - ' + nowIso);
        } catch (rdErr) {}

        // Update fast CLOUD_BACKUP_INDEX in ScriptProperties and prune > 35 without enumerating Drive folder
        try {
          var rawIdx = props.getProperty('CLOUD_BACKUP_INDEX');
          var backupIndex = rawIdx ? JSON.parse(rawIdx) : [];
          if (!Array.isArray(backupIndex)) backupIndex = [];
          backupIndex.unshift({
            id: restoreFile.getId(),
            name: jsonBackupName,
            createdAt: nowIso,
            timestampMs: startTime,
            sizeKb: sizeKb,
            revision: nextRev,
            isLiveCache: false
          });
          while (backupIndex.length > 35) {
            var oldest = backupIndex.pop();
            if (oldest && oldest.id) {
              try { DriveApp.getFileById(oldest.id).setTrashed(true); } catch (trErr) {}
            }
          }
          props.setProperty('CLOUD_BACKUP_INDEX', JSON.stringify(backupIndex));
        } catch (idxErr) {
          Logger.log('syncAndSaveCloudDatabase index warning: ' + idxErr);
        }
      }
    }

    try {
      props.setProperty('CLOUD_DB_REVISION', String(nextRev));
      props.setProperty('SYNC_SNAPSHOT_UPDATED', nowIso);
      props.setProperty('SYNC_SPREADSHEET_MODIFIED', nowIso);
      if (jsonBackupName) {
        props.setProperty('LAST_CLOUD_BACKUP_NAME', jsonBackupName);
      }
    } catch (pErr) {}

    var elapsedMs = new Date().getTime() - startTime;
    return {
      status: 'ok',
      success: !!liveFile,
      revision: nextRev,
      exportedAt: nowIso,
      fileId: liveFile ? liveFile.getId() : null,
      jsonBackupCreated: !!restoreFile,
      jsonBackupName: jsonBackupName,
      backupFileId: restoreFile ? restoreFile.getId() : null,
      sizeKb: sizeKb,
      elapsedMs: elapsedMs
    };
  } catch (err) {
    Logger.log('syncAndSaveCloudDatabase Error: ' + err.toString());
    return { status: 'error', success: false, error: err.toString() };
  }
}

/**
 * Lightweight sub-second check of the current Cloud JSON Database revision and timestamp.
 */
function getCloudDatabaseRevisionInfo() {
  try {
    var props = PropertiesService.getScriptProperties();
    var rev = parseInt(props.getProperty('CLOUD_DB_REVISION') || '0', 10) || 0;
    var updatedAt = props.getProperty('SYNC_SNAPSHOT_UPDATED') || '';
    var lastBackup = props.getProperty('LAST_CLOUD_BACKUP_NAME') || '';
    var fileId = props.getProperty('SYNC_SNAPSHOT_FILE_ID') || '';
    return {
      status: 'ok',
      success: true,
      revision: rev,
      updatedAt: updatedAt,
      lastBackupName: lastBackup,
      fileId: fileId
    };
  } catch (err) {
    return { status: 'error', success: false, error: err.toString() };
  }
}

/**
 * Lists recent point-in-time JSON database backups in Google Drive > Glove Manager Backups.
 * Uses the fast CLOUD_BACKUP_INDEX in ScriptProperties (< 50ms) and falls back to Drive search only once.
 *
 * @param {number} [limit=25] - Maximum number of restore points to return
 * @return {Object} { status: 'ok', success: true, backups: Array }
 */
function listCloudSnapshotBackups(limit) {
  limit = limit || 25;
  try {
    var props = PropertiesService.getScriptProperties();
    var rawIdx = props.getProperty('CLOUD_BACKUP_INDEX');
    var list = [];
    if (rawIdx) {
      try {
        list = JSON.parse(rawIdx) || [];
      } catch (e) {
        list = [];
      }
    }

    // If index is empty on first run, seed it using Drive searchFiles (filters .json server-side)
    if (list.length === 0) {
      var folder = getFastBackupFolder();
      if (folder) {
        var files = folder.searchFiles("title contains '.json' and trashed = false");
        while (files.hasNext() && list.length < 35) {
          var f = files.next();
          var name = f.getName();
          if (name === SYNC_SNAPSHOT_FILENAME) continue;
          var created = f.getDateCreated();
          list.push({
            id: f.getId(),
            name: name,
            createdAt: created ? created.toISOString() : '',
            timestampMs: created ? created.getTime() : 0,
            sizeKb: parseFloat((f.getSize() / 1024).toFixed(1)),
            isLiveCache: false
          });
        }
        list.sort(function(a, b) { return b.timestampMs - a.timestampMs; });
        try { props.setProperty('CLOUD_BACKUP_INDEX', JSON.stringify(list.slice(0, 35))); } catch (pErr) {}
      }
    }

    var resultList = list.slice(0, limit);
    var liveId = props.getProperty('SYNC_SNAPSHOT_FILE_ID');
    var liveUpdated = props.getProperty('SYNC_SNAPSHOT_UPDATED');
    if (liveId) {
      resultList.unshift({
        id: liveId,
        name: SYNC_SNAPSHOT_FILENAME + ' (Live Cloud Database)',
        createdAt: liveUpdated || new Date().toISOString(),
        timestampMs: liveUpdated ? new Date(liveUpdated).getTime() : new Date().getTime(),
        sizeKb: resultList.length > 0 ? resultList[0].sizeKb : 6232.9,
        isLiveCache: true
      });
    }

    return {
      status: 'ok',
      success: true,
      revision: parseInt(props.getProperty('CLOUD_DB_REVISION') || '0', 10) || 0,
      updatedAt: liveUpdated || '',
      backups: resultList
    };
  } catch (err) {
    Logger.log('listCloudSnapshotBackups error: ' + err);
    return { status: 'error', success: false, error: err.toString(), backups: [] };
  }
}

/**
 * Restores a specific point-in-time JSON backup from Google Drive > Glove Manager Backups,
 * promotes it to the live SafetyAssistant_Sync_Snapshot.json, and returns the full snapshot.
 *
 * @param {string} fileId - Google Drive file ID of the backup JSON to restore
 * @return {Object} { status: 'ok', success: true, revision, restoredFrom, snapshot }
 */
function restoreCloudSnapshotBackup(fileId) {
  if (!fileId) {
    return { status: 'error', success: false, error: 'Missing fileId to restore.' };
  }
  try {
    var file = DriveApp.getFileById(fileId);
    if (!file || file.isTrashed()) {
      return { status: 'error', success: false, error: 'Backup file not found or was deleted in Google Drive.' };
    }
    var content = file.getBlob().getDataAsString();
    var snapObj = JSON.parse(content);
    if (!snapObj || !snapObj.tables) {
      return { status: 'error', success: false, error: 'Selected file is not a valid Safety Assistant JSON snapshot.' };
    }

    var props = PropertiesService.getScriptProperties();
    var nextRev = (parseInt(props.getProperty('CLOUD_DB_REVISION') || '0', 10) || 0) + 1;
    var nowIso = new Date().toISOString();
    snapObj.revision = nextRev;
    snapObj.exportedAt = nowIso;
    snapObj.restoredFrom = file.getName();

    var jsonStr = JSON.stringify(snapObj);
    generateAndStoreSyncSnapshot(jsonStr);
    props.setProperty('CLOUD_DB_REVISION', String(nextRev));
    props.setProperty('SYNC_SNAPSHOT_UPDATED', nowIso);

    return {
      status: 'ok',
      success: true,
      revision: nextRev,
      exportedAt: nowIso,
      restoredFrom: file.getName(),
      snapshot: snapObj
    };
  } catch (err) {
    Logger.log('restoreCloudSnapshotBackup error: ' + err);
    return { status: 'error', success: false, error: err.toString() };
  }
}

/**
 * One-time cleanup utility:
 * 1. Renames the Google Drive backup folder from "Glove Manager Backups" to "Safety Assistant Backups"
 * 2. Moves redundant Google Sheet backup copies inside the backup folder into the "Old" subfolder
 * 3. Deletes unused / temporary tabs from the Google Sheet workbook
 */
function cleanupSheetsAndRenameBackupFolder() {
  try {
    var folder = getFastBackupFolder();
    var folderName = '';
    var movedSheetBackupsCount = 0;

    if (folder) {
      if (folder.getName() !== BACKUP_FOLDER_NAME) {
        try { folder.setName(BACKUP_FOLDER_NAME); } catch (rnErr) {}
      }
      folderName = folder.getName();

      // Find or create "Old" subfolder inside the backup folder
      var oldSubfolder = null;
      var subFolders = folder.getFoldersByName('Old');
      if (subFolders.hasNext()) {
        oldSubfolder = subFolders.next();
      } else {
        oldSubfolder = folder.createFolder('Old');
      }

      // Move Google Sheet backup copies into "Old" subfolder using server-side filtered search
      if (oldSubfolder) {
        var sheetFiles = folder.searchFiles("mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false");
        while (sheetFiles.hasNext() && movedSheetBackupsCount < 80) {
          var sf = sheetFiles.next();
          try {
            sf.moveTo(oldSubfolder);
            movedSheetBackupsCount++;
          } catch (mvErr) {}
        }
      }
    }

    // Delete unused / temporary tabs from the Google Sheet
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tabsToDelete = [
      '_Test_Sync_Temp',
      'Retired Equipment',
      'Testing Lab Batches',
      'Field GPS Log',
      'System Config',
      'Previous Employees',
      'Manual Tasks',
      'Task Metadata',
      'Daily Accomplishments',
      'Dashboard',
      'Item History Lookup',
      'Reclaims',
      'Purchase Needs',
      'To Do',
      'Inventory Reports'
    ];

    var deletedTabs = [];
    for (var i = 0; i < tabsToDelete.length; i++) {
      var tabName = tabsToDelete[i];
      var sheet = ss.getSheetByName(tabName);
      if (sheet && ss.getSheets().length > 1) {
        try {
          ss.deleteSheet(sheet);
          deletedTabs.push(tabName);
        } catch (delErr) {
          Logger.log('Could not delete tab ' + tabName + ': ' + delErr);
        }
      }
    }

    var remainingTabs = ss.getSheets().map(function(s) { return s.getName(); });

    return {
      status: 'ok',
      success: true,
      folderName: folderName,
      movedSheetBackupsCount: movedSheetBackupsCount,
      deletedTabs: deletedTabs,
      remainingTabs: remainingTabs
    };
  } catch (err) {
    return { status: 'error', success: false, error: err.toString() };
  }
}

/**
 * Fast sub-second patch of the pre-cached Google Drive snapshot file for modified sheets only.
 * Avoids expensive 45-sheet rescanning during batch mutation pushes.
 *
 * @param {Object} sheetsModified - Map of sheet names that were modified during the push
 * @param {boolean} [configsModified] - True if planned trips, manual tasks, or schedules changed
 * @param {Object} [extraConfigs] - Optional configs object from desktop client to merge
 * @param {Object} [extraManualPicks] - Optional manualPicks map from desktop client to merge
 * @return {boolean} True if patched successfully
 */
function patchSyncSnapshotInDrive(sheetsModified, configsModified, extraConfigs, extraManualPicks) {
  try {
    var hasSheets = sheetsModified && Object.keys(sheetsModified).length > 0;
    var hasExtra = (extraConfigs && typeof extraConfigs === 'object') || (extraManualPicks && typeof extraManualPicks === 'object');
    if (!hasSheets && !configsModified && !hasExtra) return false;
    var fileId = PropertiesService.getScriptProperties().getProperty('SYNC_SNAPSHOT_FILE_ID');
    var file = null;
    if (fileId) {
      try {
        file = DriveApp.getFileById(fileId);
        if (file && file.isTrashed()) file = null;
      } catch (fErr) { file = null; }
    }
    if (!file) {
      try {
        var files = DriveApp.getFilesByName(SYNC_SNAPSHOT_FILENAME);
        if (files.hasNext()) {
          file = files.next();
          PropertiesService.getScriptProperties().setProperty('SYNC_SNAPSHOT_FILE_ID', file.getId());
        }
      } catch (fFind) {}
    }
    if (!file) return false;

    var content = file.getBlob().getDataAsString();
    if (!content || content.length < 50) return false;
    var snap = JSON.parse(content);
    if (!snap || !snap.tables) return false;

    var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return false;

    var sheetToTableKey = {
      'employees': 'employees',
      'job tracking': 'job_tracking',
      'gloves': 'gloves',
      'sleeves': 'sleeves',
      'blankets': 'blankets',
      'macks': 'macks',
      'hv testers': 'hv_testers',
      'phasing sets': 'phasing_sets',
      'aed': 'aed',
      'grounds': 'grounds',
      'hot sticks': 'hot_sticks',
      'fire extinguishers': 'fire_extinguishers',
      'first aid kits': 'first_aid_kits',
      'task metadata': 'task_metadata',
      'glove swaps': 'glove_swaps',
      'sleeve swaps': 'sleeve_swaps',
      'blanket swaps': 'blanket_swaps',
      'mack swaps': 'mack_swaps',
      'hv tester swaps': 'hv_tester_swaps',
      'phasing set swaps': 'phasing_set_swaps',
      'aed swaps': 'aed_swaps',
      'ground swaps': 'ground_swaps',
      'hot stick swaps': 'hot_stick_swaps',
      'fire extinguisher swaps': 'fire_extinguisher_swaps',
      'safety compliance': 'safety_compliance',
      'expiring certs': 'expiring_certs',
      'training tracking': 'training_tracking',
      'gloves history': 'gloves_history',
      'sleeves history': 'sleeves_history',
      'blankets history': 'blankets_history',
      'macks history': 'macks_history',
      'hv testers history': 'hv_testers_history',
      'phasing sets history': 'phasing_sets_history',
      'aed history': 'aed_history',
      'grounds history': 'grounds_history',
      'hot sticks history': 'hot_sticks_history',
      'employee history': 'employee_history',
      'previous employees': 'previous_employees',
      'safety equipment needs': 'safety_equipment_needs',
      'jha log': 'jha_log',
      'weekly safety log': 'weekly_safety_log',
      'monthly checklist log': 'monthly_checklist_log',
      'locations': 'locations',
      'drive time routes': 'drive_time_routes',
      'vendors': 'vendors',
      'purchase orders': 'purchase_orders',
      'dot drug tests': 'dot_drug_tests',
      'drug test clinics': 'drug_test_clinics',
      'retired equipment': 'retired_equipment',
      'trip schedule': 'trip_schedule',
      'testing lab batches': 'test_batches',
      'field gps log': 'field_gps_log',
      'daily accomplishments': 'daily_accomplishments',
      'system config': 'system_config',
      'incident reports': 'incident_reports',
      'site audits': 'site_audits',
      'jha failures': 'jha_failures'
    };

    function fastDateStr(d) {
      if (!(d instanceof Date) || isNaN(d.getTime())) return '';
      var m = d.getMonth() + 1;
      var day = d.getDate();
      var yr = d.getFullYear();
      return (m < 10 ? '0' + m : m) + '/' + (day < 10 ? '0' + day : day) + '/' + yr;
    }

    var patchedAny = false;
    var modifiedNames = sheetsModified ? Object.keys(sheetsModified) : [];

    for (var i = 0; i < modifiedNames.length; i++) {
      var sheetName = modifiedNames[i];
      var cleanLower = sheetName.toLowerCase().trim().replace(/_/g, ' ');
      var tableKey = sheetToTableKey[cleanLower];
      if (!tableKey) continue;

      var sheet = ss.getSheetByName(sheetName);
      if (!sheet && typeof getSheetCaseInsensitive === 'function') {
        sheet = getSheetCaseInsensitive(sheetName);
      }
      if (!sheet || sheet.getLastRow() < 1) {
        snap.tables[tableKey] = { name: sheetName, headers: [], rows: [], rawGrid: [], rowCount: 0, maxRows: 0, maxCols: 0 };
        patchedAny = true;
        continue;
      }

      var lastRow = sheet.getLastRow();
      var lastCol = sheet.getLastColumn();
      var data = sheet.getRange(1, 1, lastRow, lastCol).getValues();
      var headerRowIdx = 0;
      if (tableKey === 'training_tracking' && typeof findTrainingTrackingHeaderRow === 'function') {
        headerRowIdx = findTrainingTrackingHeaderRow(data);
      } else if (tableKey.indexOf('_swaps') !== -1) {
        for (var hr = 0; hr < Math.min(data.length, 15); hr++) {
          var c0 = String(data[hr][0] || '').trim();
          var c1 = String(data[hr][1] || '').trim();
          if (c0.indexOf('Employee') !== -1 || c1.indexOf('Current') !== -1 || c1.indexOf('Serial') !== -1) {
            headerRowIdx = hr;
            break;
          }
        }
      } else {
        var row0Cnt = data[0].filter(function(v) { return String(v || '').trim() !== ''; }).length;
        if (row0Cnt <= 2 && data.length > 1) {
          for (var chkR = 1; chkR < Math.min(data.length, 6); chkR++) {
            var rCnt = data[chkR].filter(function(v) { return String(v || '').trim() !== ''; }).length;
            if (rCnt >= 3) {
              headerRowIdx = chkR;
              break;
            }
          }
        }
      }
      var headers = data[headerRowIdx].map(function(h) { return String(h || '').trim(); });
      var rows = [];
      var rawGrid = [];

      for (var r = 0; r < data.length; r++) {
        var gridRow = [];
        var isDataRow = r > headerRowIdx;
        if (isDataRow && tableKey.indexOf('_swaps') !== -1) {
          var firstCell = String(data[r][0] || '').trim();
          if (!firstCell || firstCell.indexOf('🔍') !== -1 || firstCell.indexOf('📍') !== -1 ||
              firstCell.indexOf('👷') !== -1 || firstCell.indexOf('👤') !== -1 ||
              /^(class\s*\d|stage\s*\d|previous\s*employee|needs\s*retest|no\s*swaps|employee)/i.test(firstCell)) {
            isDataRow = false;
          }
        }
        var rowObj = isDataRow ? { _rowIdx: r + 1 } : null;
        var hasData = false;
        for (var c = 0; c < lastCol; c++) {
          var val = data[r][c];
          var fmtStr = '';
          if (val instanceof Date) {
            fmtStr = fastDateStr(val);
            val = fmtStr;
          } else if (val === null || val === undefined) {
            fmtStr = '';
          } else {
            fmtStr = String(val);
          }
          gridRow.push(fmtStr);
          if (isDataRow && c < headers.length) {
            if (val !== '' && val !== null && val !== undefined) hasData = true;
            if (headers[c]) rowObj[headers[c]] = val;
          }
        }
        rawGrid.push(gridRow);
        if (isDataRow && hasData) rows.push(rowObj);
      }

      snap.tables[tableKey] = {
        name: sheetName,
        headers: headers,
        rows: rows,
        rawGrid: rawGrid,
        rowCount: rows.length,
        maxRows: sheet.getMaxRows(),
        maxCols: sheet.getMaxColumns()
      };
      patchedAny = true;
      Logger.log('patchSyncSnapshotInDrive: Patched ' + sheetName + ' (' + rows.length + ' rows) in Drive snapshot cache');
    }

    // If configs modified (planned trips, manual tasks, holidays, schedule, extended configs), refresh configs in snapshot
    if (configsModified || hasExtra) {
      if (!snap.configs) snap.configs = {};
      try {
        var rawTrips = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('PLANNED_TRIPS') : PropertiesService.getScriptProperties().getProperty('PLANNED_TRIPS');
        if (rawTrips) snap.configs.plannedTrips = typeof rawTrips === 'string' ? JSON.parse(rawTrips) : rawTrips;
      } catch (eTr) {}
      try {
        var rawTasks = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('MANUAL_TASKS') : PropertiesService.getScriptProperties().getProperty('MANUAL_TASKS');
        if (rawTasks) snap.configs.manual_tasks = typeof rawTasks === 'string' ? JSON.parse(rawTasks) : rawTasks;
      } catch (eTk) {}
      try {
        var rawSwaps = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('SCHEDULED_SWAPS') : PropertiesService.getScriptProperties().getProperty('SCHEDULED_SWAPS');
        if (rawSwaps) snap.configs.scheduled_swaps = typeof rawSwaps === 'string' ? JSON.parse(rawSwaps) : rawSwaps;
      } catch (eSw) {}
      try {
        if (typeof getHolidays === 'function') snap.configs.holidays = getHolidays();
      } catch (eH) {}
      try {
        if (typeof getWorkSchedule === 'function') snap.configs.workSchedule = getWorkSchedule();
      } catch (eW) {}
      try {
        var rawCertPhotosPatch = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('CERT_PHOTOS') : PropertiesService.getScriptProperties().getProperty('CERT_PHOTOS');
        if (rawCertPhotosPatch) snap.configs.cert_photos = typeof rawCertPhotosPatch === 'string' ? JSON.parse(rawCertPhotosPatch) : rawCertPhotosPatch;
      } catch (eW) {}
      try {
        var rawExtCfgPatch = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('EXTENDED_CONFIGS') : PropertiesService.getScriptProperties().getProperty('EXTENDED_CONFIGS');
        if (rawExtCfgPatch) {
          var extCfgObjPatch = typeof rawExtCfgPatch === 'string' ? JSON.parse(rawExtCfgPatch) : rawExtCfgPatch;
          if (extCfgObjPatch && typeof extCfgObjPatch === 'object') {
            var extKeysPatch = Object.keys(extCfgObjPatch);
            for (var ekp = 0; ekp < extKeysPatch.length; ekp++) {
              var kp = extKeysPatch[ekp];
              if (extCfgObjPatch[kp] !== undefined && extCfgObjPatch[kp] !== null) {
                snap.configs[kp] = extCfgObjPatch[kp];
              }
            }
          }
        }
      } catch (eExtP) {}
      try {
        var rawPicksPatch = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('MANUAL_PICKS') : PropertiesService.getScriptProperties().getProperty('MANUAL_PICKS');
        if (rawPicksPatch) {
          var picksObjPatch = typeof rawPicksPatch === 'string' ? JSON.parse(rawPicksPatch) : rawPicksPatch;
          if (picksObjPatch && typeof picksObjPatch === 'object') {
            snap.manualPicks = Object.assign({}, snap.manualPicks || {}, picksObjPatch);
          }
        }
      } catch (eMpP) {}
      if (extraConfigs && typeof extraConfigs === 'object') {
        snap.configs = Object.assign({}, snap.configs, extraConfigs);
      }
      if (extraManualPicks && typeof extraManualPicks === 'object') {
        snap.manualPicks = Object.assign({}, snap.manualPicks || {}, extraManualPicks);
      }
      patchedAny = true;
      Logger.log('patchSyncSnapshotInDrive: Patched configs & manualPicks in Drive snapshot cache');
    }

    if (patchedAny) {
      var nextRev = (parseInt(PropertiesService.getScriptProperties().getProperty('CLOUD_DB_REVISION') || '0', 10) || 0) + 1;
      snap.revision = nextRev;
      snap.timestamp = new Date().toISOString();
      snap.exportedAt = snap.timestamp;
      file.setContent(JSON.stringify(snap));
      PropertiesService.getScriptProperties().setProperty('CLOUD_DB_REVISION', String(nextRev));
      PropertiesService.getScriptProperties().setProperty('SYNC_SNAPSHOT_UPDATED', snap.timestamp);
      PropertiesService.getScriptProperties().setProperty('SYNC_SPREADSHEET_MODIFIED', snap.timestamp);
    }
    return true;
  } catch (patchErr) {
    Logger.log('patchSyncSnapshotInDrive error: ' + patchErr);
    return false;
  }
}

/**
 * Fast snapshot retrieval from pre-generated Google Drive JSON snapshot file in Glove Manager Backups folder,
 * avoiding expensive sheet scans during web/mobile download calls.
 * Automatically checks whether the cached file in Drive is stale compared to recent spreadsheet modifications.
 *
 * @param {boolean} [forceFresh] - When true, forces a full live export from Sheets and updates the Drive file
 * @return {string} JSON string of snapshot
 */
function getFastSnapshotFromDriveOrExport(forceFresh) {
  try {
    var props = PropertiesService.getScriptProperties();

    // Always serve SafetyAssistant_Sync_Snapshot.json directly from Google Drive unless forceFresh === true.
    // Google Sheets is a secondary mirror and must NEVER overwrite the authoritative JSON snapshot in Drive!
    if (!forceFresh) {
      var fileId = props.getProperty('SYNC_SNAPSHOT_FILE_ID');
      var file = null;
      if (fileId) {
        try {
          file = DriveApp.getFileById(fileId);
          if (file && file.isTrashed()) file = null;
        } catch (fErr) { file = null; }
      }

      // 1. Fast direct indexed lookup by exact filename across Drive (no slow folder scans)
      if (!file) {
        try {
          var files = DriveApp.getFilesByName(SYNC_SNAPSHOT_FILENAME);
          if (files.hasNext()) {
            file = files.next();
            props.setProperty('SYNC_SNAPSHOT_FILE_ID', file.getId());
            Logger.log('getFastSnapshotFromDriveOrExport: Found snapshot by filename in Drive: ' + file.getId());
          }
        } catch (findErr) {
          Logger.log('getFastSnapshotFromDriveOrExport: Drive search error: ' + findErr);
        }
      }

      // 2. Fast direct lookup in backup folder
      if (!file) {
        try {
          var folder = getOrCreateBackupFolder();
          if (folder) {
            var folderFiles = folder.getFilesByName(SYNC_SNAPSHOT_FILENAME);
            if (folderFiles.hasNext()) {
              file = folderFiles.next();
              props.setProperty('SYNC_SNAPSHOT_FILE_ID', file.getId());
            }
          }
        } catch (foldErr) {
          Logger.log('getFastSnapshotFromDriveOrExport: Backup folder error: ' + foldErr);
        }
      }

      if (file && !file.isTrashed()) {
        var content = file.getBlob().getDataAsString();
        if (content && content.length > 50 && (content.indexOf('{') === 0 || content.indexOf('[') === 0)) {
          Logger.log('getFastSnapshotFromDriveOrExport: Served from Drive cache ' + file.getName() + ' (' + (content.length / 1024).toFixed(1) + ' KB)');
          return content;
        }
      }
    }
  } catch (driveErr) {
    Logger.log('getFastSnapshotFromDriveOrExport: Drive read error: ' + driveErr);
  }

  // Fallback to live export and auto-save to Drive cache
  var snapshot = exportFullDatabaseSnapshot();
  var jsonStr = JSON.stringify(snapshot);
  try {
    var savedFile = generateAndStoreSyncSnapshot(snapshot);
    if (savedFile) {
      PropertiesService.getScriptProperties().setProperty('SYNC_SNAPSHOT_FILE_ID', savedFile.getId());
    }
  } catch (saveErr) {
    Logger.log('getFastSnapshotFromDriveOrExport: Auto-store snapshot error: ' + saveErr);
  }
  return jsonStr;
}

/**
 * Safely sets a cell value, automatically handling and relaxing restrictive Google Sheets
 * Data Validation rules (e.g. "reject input" dropdowns that reject newly introduced locations or job titles).
 */
function safeSetCellWithValidationFallback(range, value) {
  try {
    range.setValue(value);
  } catch (err) {
    try {
      range.clearDataValidations();
      range.setValue(value);
      Logger.log('safeSetCellWithValidationFallback: Cleared validation rule on ' + range.getA1Notation() + ' and wrote "' + value + '"');
      return;
    } catch (clearErr) {
      try {
        var rule = range.getDataValidation();
        if (rule) {
          range.setDataValidation(rule.copy().setAllowInvalid(true).build());
          range.setValue(value);
          Logger.log('safeSetCellWithValidationFallback: Relaxed validation rule on ' + range.getA1Notation() + ' to allow "' + value + '"');
          return;
        }
      } catch (rErr) {}
    }
    throw err;
  }
}

/**
 * Applies a batch of mutations (edits, creations, updates) from the offline desktop app back into Google Sheets.
 *
 * @param {Array<Object>} mutations - Array of mutation objects from the offline outbox
 * @return {Object} Result summary with success count and errors
 */
function applyBatchSyncMutations(mutations, returnSnapshot, options) {
  var pushStartTime = new Date().getTime();
  var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
  if (typeof returnSnapshot === 'object' && returnSnapshot !== null && options === undefined) {
    options = returnSnapshot;
    returnSnapshot = options.returnSnapshot !== false;
  }
  if (returnSnapshot === undefined) returnSnapshot = true;
  options = options || {};

  var detectConflicts = options.detectConflicts === true;
  var force = options.force === true;

  if (!mutations || !Array.isArray(mutations) || mutations.length === 0) {
    var emptySnap = returnSnapshot ? exportFullDatabaseSnapshot() : null;
    return { success: true, appliedCount: 0, errors: [], snapshot: emptySnap };
  }

  // Google Sheets acts as a passive cloud data store. Individual cells are written directly
  // with safeSetCellWithValidationFallback handling any legacy validation rule overrides.
  try {
    ensureEmployeeStatusColumn(ss);
  } catch (eStat) {
    Logger.log('ensureEmployeeStatusColumn error: ' + eStat);
  }

  // 1. Conflict Detection Pre-Pass
  var tz = ss ? (ss.getSpreadsheetTimeZone() || 'America/Denver') : 'America/Denver';
  function normalizeValForComparison(v) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) {
      if (isNaN(v.getTime())) return '';
      return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
    }
    var s = String(v).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s) || s.includes('/')) {
      var dObj = typeof parseDateNoon === 'function' ? parseDateNoon(s) : new Date(s);
      if (dObj && !isNaN(dObj.getTime())) return Utilities.formatDate(dObj, tz, 'yyyy-MM-dd');
    }
    return s.toLowerCase();
  }

  var sheetObjectMap = null;
  function getSheetCaseInsensitive(name) {
    if (!name || !ss) return null;
    if (!sheetObjectMap) {
      sheetObjectMap = {};
      var all = ss.getSheets();
      for (var s = 0; s < all.length; s++) {
        var sh = all[s];
        var sName = sh.getName();
        sheetObjectMap[sName] = sh;
        sheetObjectMap[sName.toLowerCase().trim()] = sh;
        sheetObjectMap[sName.toLowerCase().trim().replace(/_/g, ' ')] = sh;
      }
    }
    var clean = String(name).trim();
    if (sheetObjectMap[clean]) return sheetObjectMap[clean];
    var cleanLower = clean.toLowerCase();
    if (sheetObjectMap[cleanLower]) return sheetObjectMap[cleanLower];
    return sheetObjectMap[cleanLower.replace(/_/g, ' ')] || null;
  }

  // In-memory lookup caches declared AT TOP of applyBatchSyncMutations
  var empLocationCache = {};
  function getEmpLocationFast(empName) {
    if (!empName) return 'Helena';
    if (!empLocationCache || Object.keys(empLocationCache).length === 0) {
      empLocationCache = {};
      var empSheet = getSheetCaseInsensitive(typeof SHEET_EMPLOYEES !== 'undefined' ? SHEET_EMPLOYEES : 'Employees');
      if (empSheet && empSheet.getLastRow() > 1) {
        var empData = empSheet.getDataRange().getValues();
        var empLocIdx = 2; // Default C
        for (var eh = 0; eh < empData[0].length; eh++) {
          if (String(empData[0][eh]).toLowerCase().includes('location')) {
            empLocIdx = eh;
            break;
          }
        }
        for (var er = 1; er < empData.length; er++) {
          var eName = String(empData[er][0] || '').trim().toLowerCase();
          var eLoc = String(empData[er][empLocIdx] || '').trim();
          if (eName && eLoc) {
            if (typeof getPhysicalLocation === 'function') eLoc = getPhysicalLocation(eLoc);
            empLocationCache[eName] = eLoc;
          }
        }
      }
    }
    var cleanEmp = String(empName).trim().toLowerCase();
    return empLocationCache[cleanEmp] || 'Helena';
  }

  function normalizeEquipmentKey(k) {
    if (k === null || k === undefined) return '';
    return String(k)
      .trim()
      .toLowerCase()
      .replace(/[\s\u00A0]+/g, '')
      .replace(/[–—]/g, '-')
      .replace(/^[#bbs\-_]+/, '');
  }

  var invItemIndexCache = {};
  function getInvItemRowIndexFast(targetSheet, targetSheetName, itemNum) {
    if (!itemNum || itemNum === '—' || itemNum === '-') return -1;
    if (!invItemIndexCache) invItemIndexCache = {};
    var sName = targetSheetName || (targetSheet ? targetSheet.getName() : '');
    if (!sName) return -1;
    var sLower = sName.toLowerCase();
    // Only primary inventory and employee sheets have unique single-row item identifiers.
    // History, Log, Swaps, and Tracking sheets have repeated items and must NOT use getInvItemRowIndexFast.
    if (sLower.indexOf('history') !== -1 || sLower.indexOf('log') !== -1 || sLower.indexOf('swaps') !== -1 || sLower.indexOf('tracking') !== -1) {
      return -1;
    }
    if (!invItemIndexCache[sName]) {
      invItemIndexCache[sName] = {};
      if (targetSheet && targetSheet.getLastRow() > 1) {
        var d = targetSheet.getDataRange().getValues();
        for (var r = 1; r < d.length; r++) {
          var itm = String(d[r][0] || '').trim().toLowerCase();
          var esl = (d[r].length > 1) ? String(d[r][1] || '').trim().toLowerCase() : '';
          var ser = (d[r].length > 3) ? String(d[r][3] || '').trim().toLowerCase() : '';
          if (itm) {
            invItemIndexCache[sName][itm] = r + 1;
            var itmClean = itm.replace(/^[#bBsS\-_]+/, '').trim();
            if (itmClean && !invItemIndexCache[sName][itmClean]) invItemIndexCache[sName][itmClean] = r + 1;
            var itmNorm = normalizeEquipmentKey(itm);
            if (itmNorm && !invItemIndexCache[sName][itmNorm]) invItemIndexCache[sName][itmNorm] = r + 1;
          }
          if (esl) {
            invItemIndexCache[sName][esl] = r + 1;
            var eslNorm = normalizeEquipmentKey(esl);
            if (eslNorm && !invItemIndexCache[sName][eslNorm]) invItemIndexCache[sName][eslNorm] = r + 1;
          }
          // Index serial number as unique row identifier for Grounds (where Col 0 is serial)
          // or secondary fallback for other equipment items
          if (ser) {
            if (sLower.indexOf('ground') !== -1 || !invItemIndexCache[sName][ser]) {
              invItemIndexCache[sName][ser] = r + 1;
            }
            var serClean = ser.replace(/^[#\-_]+/, '').trim();
            if (serClean && !invItemIndexCache[sName][serClean]) invItemIndexCache[sName][serClean] = r + 1;
            var serNorm = normalizeEquipmentKey(ser);
            if (serNorm && !invItemIndexCache[sName][serNorm]) invItemIndexCache[sName][serNorm] = r + 1;
          }
        }
      }
    }
    var cleanKey = String(itemNum).trim().toLowerCase();
    var directMatch = invItemIndexCache[sName] ? invItemIndexCache[sName][cleanKey] : undefined;
    if (directMatch !== undefined) return directMatch;

    var strippedKey = cleanKey.replace(/^[#bBsS\-_]+/, '').trim();
    if (strippedKey && invItemIndexCache[sName] && invItemIndexCache[sName][strippedKey] !== undefined) {
      return invItemIndexCache[sName][strippedKey];
    }

    var normKey = normalizeEquipmentKey(itemNum);
    if (normKey && invItemIndexCache[sName] && invItemIndexCache[sName][normKey] !== undefined) {
      return invItemIndexCache[sName][normKey];
    }
    return -1;
  }

  // 1. Conflict Detection Pre-Pass
  var conflicts = [];
  var sheetDataCache = {};

  function getCachedSheetData(sName, sheetObj) {
    if (!sName || !sheetObj) return null;
    var k = String(sName).toLowerCase().trim();
    if (!sheetDataCache[k]) {
      try {
        sheetDataCache[k] = sheetObj.getDataRange().getValues();
      } catch (cacheErr) {
        sheetDataCache[k] = null;
      }
    }
    return sheetDataCache[k];
  }

  function findExpiringCertRowInData(sData, mutObj) {
    if (!sData || sData.length < 2 || !mutObj) return -1;
    var emp = String(mutObj.employeeName || '').trim().toLowerCase();
    var cert = String(mutObj.certName || mutObj.itemType || '').trim().toLowerCase();
    if ((!emp || !cert) && mutObj.itemIdentifier && String(mutObj.itemIdentifier).indexOf('|') !== -1) {
      var parts = String(mutObj.itemIdentifier).split('|');
      if (!emp) emp = String(parts[0] || '').trim().toLowerCase();
      if (!cert) cert = String(parts[1] || '').trim().toLowerCase();
    }
    if (!emp || !cert) return -1;
    var targetIsEval = cert.indexOf('eval') !== -1;
    for (var r = 1; r < sData.length; r++) {
      var rEmp = String(sData[r][0] || '').trim().toLowerCase();
      var rCert = String(sData[r][1] || '').trim().toLowerCase();
      if (rEmp !== emp) continue;
      if (cert.indexOf('crane') !== -1 && rCert.indexOf('crane') !== -1 && ((rCert.indexOf('eval') !== -1) !== targetIsEval)) continue;
      if (rCert === cert) return r + 1;
    }
    return -1;
  }

  if (detectConflicts && !force) {
    for (var cm = 0; cm < mutations.length; cm++) {
      var cMut = mutations[cm];
      if (cMut.force) continue;
      var cSheetName = cMut.sheetName || '';
      var cSheet = cSheetName && ss ? getSheetCaseInsensitive(cSheetName) : null;
      if (!cSheet) continue;

      var cSheetLower = String(cSheetName || '').toLowerCase();
      var targetRow = cMut.row;
      if (cSheetLower.indexOf('expiring cert') !== -1) {
        var certSData = getCachedSheetData(cSheetName, cSheet);
        var certRow = findExpiringCertRowInData(certSData, cMut);
        if (certRow !== -1) targetRow = certRow;
      } else if (cMut.itemIdentifier) {
        var idRow = getInvItemRowIndexFast(cSheet, cSheetName, cMut.itemIdentifier);
        if (idRow !== -1) targetRow = idRow;
      }

      if (cMut.action === 'UPDATE_CELL' && targetRow && cMut.col && cMut.oldValue !== undefined && cMut.oldValue !== null) {
        var sData = getCachedSheetData(cSheetName, cSheet);
        var curVal = (sData && targetRow <= sData.length && cMut.col <= sData[0].length) 
          ? sData[targetRow - 1][cMut.col - 1] 
          : cSheet.getRange(targetRow, cMut.col).getValue();
        var curNorm = normalizeValForComparison(curVal);
        var oldNorm = normalizeValForComparison(cMut.oldValue);
        var newNorm = normalizeValForComparison(cMut.value);

        // Treat Google Sheets SMS placeholders ("💬 Send SMS", "No Phone") as equivalent to empty for Expiring Certs SMS column
        if (cSheetLower.indexOf('expiring cert') !== -1 && (cMut.col === 9 || String(cMut.header || '').toLowerCase().indexOf('sms') !== -1)) {
          var isPlaceholder = function(v) {
            return v === '' || v.indexOf('send sms') !== -1 || v === 'no phone';
          };
          if (isPlaceholder(curNorm) && isPlaceholder(oldNorm)) {
            curNorm = oldNorm;
          }
        }

        if (curNorm !== oldNorm && curNorm !== newNorm) {
          conflicts.push({
            mutationIndex: cm,
            action: cMut.action,
            sheetName: cSheetName,
            row: targetRow,
            col: cMut.col,
            header: cMut.header || cMut.colName || ('Col ' + cMut.col),
            itemIdentifier: cMut.itemIdentifier || '',
            employeeName: cMut.employeeName || '',
            certName: cMut.certName || cMut.itemType || '',
            itemNumber: cMut.itemNumber || cMut.itemNum || '',
            serverValue: (curVal instanceof Date && !isNaN(curVal.getTime())) ? Utilities.formatDate(curVal, tz, 'MM/dd/yyyy') : String(curVal || ''),
            localValue: (cMut.value instanceof Date && !isNaN(cMut.value.getTime())) ? Utilities.formatDate(cMut.value, tz, 'MM/dd/yyyy') : String(cMut.value || ''),
            expectedValue: (cMut.oldValue instanceof Date && !isNaN(cMut.oldValue.getTime())) ? Utilities.formatDate(cMut.oldValue, tz, 'MM/dd/yyyy') : String(cMut.oldValue || '')
          });
        }
      }
    }

    if (conflicts.length > 0) {
      return {
        status: 'conflict',
        success: false,
        conflict: true,
        conflicts: conflicts,
        appliedCount: 0,
        message: 'Detected ' + conflicts.length + ' simultaneous edit conflict(s) with Google Sheets.'
      };
    }

    if (options && options.checkConflictsOnly === true) {
      return {
        status: 'ok',
        success: true,
        conflict: false,
        conflicts: [],
        appliedCount: 0,
        message: 'No conflicts detected across ' + mutations.length + ' offline mutations.'
      };
    }
  }

  try {
    PropertiesService.getScriptProperties().setProperty('SYNC_SPREADSHEET_MODIFIED', new Date().toISOString());
  } catch (eMod) {}

  var appliedCount = 0;
  var errors = [];
  var sheetsModified = {};
  var configsModified = false;
  var activeSheetData = {};

  if ((options && options.configs && typeof options.configs === 'object') || (options && options.manualPicks && typeof options.manualPicks === 'object')) {
    try {
      if (typeof persistSnapshotConfigsToProperties === 'function') {
        persistSnapshotConfigsToProperties(options.configs || null, options.manualPicks || null);
        configsModified = true;
      }
    } catch (eCfgOpt) {
      Logger.log('applyBatchSyncMutations persistSnapshotConfigsToProperties error: ' + eCfgOpt);
    }
  }

  // Proactively clear data validations on every sheet touched by this mutation batch.
  // Google Sheets is a passive cloud repository — no validation rules should block writes.
  var _sheetsCleaned = {};
  for (var _mc = 0; _mc < mutations.length; _mc++) {
    var _smName = mutations[_mc].sheetName;
    if (_smName && !_sheetsCleaned[_smName]) {
      _sheetsCleaned[_smName] = true;
      try {
        var _shToClean = getSheetCaseInsensitive(_smName);
        if (_shToClean && _shToClean.getLastRow() > 1 && _shToClean.getLastColumn() > 0) {
          _shToClean.getRange(2, 1, _shToClean.getLastRow() - 1, _shToClean.getLastColumn()).clearDataValidations();
        }
      } catch (_cvErr) {}
    }
  }

  for (var m = 0; m < mutations.length; m++) {
    var mut = mutations[m];
    try {
      mut.action = mut.action || mut.type || '';
      mut.sheetName = mut.sheetName || mut.sheet || '';
      mut.rowData = mut.rowData || mut.data || null;
      var sheetName = mut.sheetName;
      var sheet = sheetName ? getSheetCaseInsensitive(sheetName) : null;
      if (!sheet && sheetName && typeof ensureRecommendedCompanionSheetsExist === 'function') {
        try {
          ensureRecommendedCompanionSheetsExist(ss);
          sheet = getSheetCaseInsensitive(sheetName);
        } catch (_ensErr) {}
      }
      var actionsWithoutSheet = [
        'DELETE_TASK',
        'SET_TASK_STATUS',
        'TRIGGER_SYNC_CREWS',
        'SET_HOLIDAYS',
        'SAVE_FLOATING_HOLIDAY_ASSIGNMENTS',
        'SET_TRIP_SCHEDULE',
        'SCHEDULE_CREW_VISIT',
        'UNSCHEDULE_CREW_VISIT',
        'SAVE_PLANNED_TRIPS',
        'SAVE_SCHEDULED_SWAPS',
        'SAVE_MANUAL_TASKS',
        'SAVE_CERT_PHOTOS',
        'SAVE_TASK',
        'ADD_LOCATION_OVERRIDE',
        'IMPORT_HISTORY_LOG',
        'RECALCULATE_CHANGE_OUT_DATES',
        'FIELD_GPS_CHECK_IN',
        'FIELD_EQUIPMENT_SWAP',
        'RECLAIM_ITEM',
        'RETIRE_ITEM',
        'LOG_DAILY_ACCOMPLISHMENT',
        'UPDATE_SYSTEM_CONFIG',
        'CREATE_TEST_BATCH',
        'SYNC_TRIP_SCHEDULE',
        'CLEAN_HISTORY_DUPLICATES'
      ];

      // If this is a table replacement mutation and the sheet doesn't exist yet, automatically create it
      if (!sheet && (mut.action === 'REPLACE_SWAP_TABLE' || mut.action === 'REPLACE_TABLE_DATA' || mut.action === 'SYNC_FULL_TABLE') && sheetName) {
        try {
          sheet = ss.insertSheet(sheetName);
          Logger.log('Auto-created missing sheet for sync: ' + sheetName);
        } catch (insErr) {
          Logger.log('Could not insert sheet ' + sheetName + ': ' + insErr);
        }
      }

      if (!sheet && actionsWithoutSheet.indexOf(mut.action) === -1) {
        errors.push('Sheet not found: ' + sheetName);
        continue;
      }

      switch (mut.action) {
        case 'UPDATE_CELL':
          var targetRow = mut.row;
          var sNameLower = String(sheetName || '').toLowerCase();
          var isHistorySheet = sNameLower.indexOf('history') !== -1;

          if (sNameLower.indexOf('expiring cert') !== -1) {
            var certData = activeSheetData[sheetName];
            if (!certData) {
              certData = sheet.getDataRange().getValues();
              activeSheetData[sheetName] = certData;
            }
            var resolvedCertRow = findExpiringCertRowInData(certData, mut);
            if (resolvedCertRow !== -1) targetRow = resolvedCertRow;
          } else if (!isHistorySheet && mut.itemIdentifier) {
            var foundRow = getInvItemRowIndexFast(sheet, sheetName, mut.itemIdentifier);
            if (foundRow !== -1) targetRow = foundRow;
          } else if (isHistorySheet && mut.itemIdentifier && mut.oldValue !== undefined && mut.oldValue !== null && mut.col) {
            // For history sheets, verify if targetRow still holds oldValue or if rows shifted from prior deletions
            var data = activeSheetData[sheetName];
            if (!data) {
              data = sheet.getDataRange().getValues();
              activeSheetData[sheetName] = data;
            }
            var formatCell = function(c) {
              if (c instanceof Date && !isNaN(c.getTime())) {
                var m = c.getMonth() + 1;
                var d = c.getDate();
                var yr = c.getFullYear();
                return (m < 10 ? '0' + m : m) + '/' + (d < 10 ? '0' + d : d) + '/' + yr;
              }
              return String(c || '').trim();
            };
            var targetMatch = false;
            if (targetRow && targetRow <= data.length) {
              var cellVal = formatCell(data[targetRow - 1][mut.col - 1]);
              var oldNorm = formatCell(mut.oldValue);
              if (cellVal === oldNorm) {
                targetMatch = true;
              }
            }
            if (!targetMatch && data.length > 1) {
              var idClean = String(mut.itemIdentifier).trim().toLowerCase();
              var oldNorm = formatCell(mut.oldValue);
              for (var delta = 0; delta < data.length; delta++) {
                var candidates = delta === 0 ? [targetRow] : [targetRow - delta, targetRow + delta];
                for (var ci = 0; ci < candidates.length; ci++) {
                  var cr = candidates[ci];
                  if (cr >= 2 && cr <= data.length) {
                    var rItem = String(data[cr - 1][1] || '').trim().toLowerCase();
                    var rCell = formatCell(data[cr - 1][mut.col - 1]);
                    if (rItem === idClean && rCell === oldNorm) {
                      targetRow = cr;
                      targetMatch = true;
                      break;
                    }
                  }
                }
                if (targetMatch) break;
              }
            }
          }
          if (targetRow && mut.col) {
            var valToWrite = mut.value;
            if (valToWrite === 'True' || valToWrite === 'true') {
              valToWrite = true;
            } else if (valToWrite === 'False' || valToWrite === 'false') {
              valToWrite = false;
            }

            var colToWrite = mut.col;
            if (mut.header && sheet.getLastColumn() > 0) {
              var sData = activeSheetData[sheetName];
              if (!sData) {
                try {
                  sData = sheet.getDataRange().getValues();
                  activeSheetData[sheetName] = sData;
                } catch (eHdr) {}
              }
              if (sData && sData.length > 0) {
                var hRow = sData[0];
                var hSearch = String(mut.header).trim().toLowerCase();
                for (var hi = 0; hi < hRow.length; hi++) {
                  if (String(hRow[hi] || '').trim().toLowerCase() === hSearch) {
                    colToWrite = hi + 1;
                    break;
                  }
                }
              }
            }

            safeSetCellWithValidationFallback(sheet.getRange(targetRow, colToWrite), valToWrite);
            sheetsModified[sheetName] = true;
            appliedCount++;

            // Trigger Swap Stages when Picked checkbox or Date Changed is synced
            try {
              var hLower = String(mut.header || '').toLowerCase();
              var isEquipmentSheet = [
                typeof SHEET_GLOVES !== 'undefined' ? SHEET_GLOVES : 'Gloves',
                typeof SHEET_SLEEVES !== 'undefined' ? SHEET_SLEEVES : 'Sleeves',
                typeof SHEET_BLANKETS !== 'undefined' ? SHEET_BLANKETS : 'Blankets',
                typeof SHEET_MACKS !== 'undefined' ? SHEET_MACKS : 'MACKs',
                typeof SHEET_HV_TESTERS !== 'undefined' ? SHEET_HV_TESTERS : 'HV Testers',
                typeof SHEET_PHASING_SETS !== 'undefined' ? SHEET_PHASING_SETS : 'Phasing Sets',
                typeof SHEET_AED !== 'undefined' ? SHEET_AED : 'AED',
                typeof SHEET_GROUNDS !== 'undefined' ? SHEET_GROUNDS : 'Grounds',
                typeof SHEET_HOT_STICKS !== 'undefined' ? SHEET_HOT_STICKS : 'Hot Sticks'
              ].indexOf(sheetName) !== -1;

              if (isEquipmentSheet) {
                var isGlove = (sheetName === (typeof SHEET_GLOVES !== 'undefined' ? SHEET_GLOVES : 'Gloves'));
                var isSleeve = (sheetName === (typeof SHEET_SLEEVES !== 'undefined' ? SHEET_SLEEVES : 'Sleeves'));
                var isBlanket = (sheetName === (typeof SHEET_BLANKETS !== 'undefined' ? SHEET_BLANKETS : 'Blankets'));
                var isMack = (sheetName === (typeof SHEET_MACKS !== 'undefined' ? SHEET_MACKS : 'MACKs'));
                var isHVTester = (sheetName === (typeof SHEET_HV_TESTERS !== 'undefined' ? SHEET_HV_TESTERS : 'HV Testers'));
                var isPhasingSet = (sheetName === (typeof SHEET_PHASING_SETS !== 'undefined' ? SHEET_PHASING_SETS : 'Phasing Sets'));
                var isAED = (sheetName === (typeof SHEET_AED !== 'undefined' ? SHEET_AED : 'AED'));
                var isGrounds = (sheetName === (typeof SHEET_GROUNDS !== 'undefined' ? SHEET_GROUNDS : 'Grounds'));
                var isHotSticks = (sheetName === (typeof SHEET_HOT_STICKS !== 'undefined' ? SHEET_HOT_STICKS : 'Hot Sticks'));

                // Identify column indices for this equipment sheet
                var eqColAssignedTo, eqColStatus, eqColLocation, eqColDateAssigned, eqColChangeOutDate, eqColTestDate, eqColPicked;
                var colsRef = (typeof COLS !== 'undefined' && COLS) ? COLS : COLS_SAFE;
                if (isGlove || isSleeve) {
                  eqColAssignedTo = colsRef.INVENTORY ? colsRef.INVENTORY.ASSIGNED_TO : 9;     // 9
                  eqColStatus = colsRef.INVENTORY ? colsRef.INVENTORY.STATUS : 8;              // 8
                  eqColLocation = colsRef.INVENTORY ? colsRef.INVENTORY.LOCATION : 7;          // 7
                  eqColDateAssigned = colsRef.INVENTORY ? colsRef.INVENTORY.DATE_ASSIGNED : 6; // 6
                  eqColChangeOutDate = colsRef.INVENTORY ? colsRef.INVENTORY.CHANGE_OUT_DATE : 10; // 10
                  eqColTestDate = colsRef.INVENTORY ? colsRef.INVENTORY.TEST_DATE : 5;         // 5
                  eqColPicked = colsRef.INVENTORY ? colsRef.INVENTORY.PICKED_FOR : 11;          // 11
                } else if (isBlanket) {
                  eqColAssignedTo = colsRef.BLANKETS ? colsRef.BLANKETS.ASSIGNED_TO : 8;      // 8
                  eqColStatus = colsRef.BLANKETS ? colsRef.BLANKETS.STATUS : 7;               // 7
                  eqColLocation = colsRef.BLANKETS ? colsRef.BLANKETS.LOCATION : 6;           // 6
                  eqColDateAssigned = colsRef.BLANKETS ? colsRef.BLANKETS.DATE_ASSIGNED : 5;  // 5
                  eqColChangeOutDate = colsRef.BLANKETS ? colsRef.BLANKETS.CHANGE_OUT_DATE : 9; // 9
                  eqColTestDate = colsRef.BLANKETS ? colsRef.BLANKETS.TEST_DATE : 4;          // 4
                  eqColPicked = colsRef.BLANKETS ? colsRef.BLANKETS.PICKED_FOR : 10;           // 10
                } else if (isMack) {
                  eqColAssignedTo = colsRef.MACKS ? colsRef.MACKS.ASSIGNED_TO : 9;         // 9
                  eqColStatus = colsRef.MACKS ? colsRef.MACKS.STATUS : 8;                  // 8
                  eqColLocation = colsRef.MACKS ? colsRef.MACKS.LOCATION : 7;              // 7
                  eqColDateAssigned = colsRef.MACKS ? colsRef.MACKS.DATE_ASSIGNED : 6;     // 6
                  eqColChangeOutDate = colsRef.MACKS ? colsRef.MACKS.CHANGE_OUT_DATE : 10;  // 10
                  eqColTestDate = colsRef.MACKS ? colsRef.MACKS.TEST_DATE : 5;             // 5
                  eqColPicked = colsRef.MACKS ? colsRef.MACKS.PICKED_FOR : 11;              // 11
                } else if (isHVTester || isPhasingSet) {
                  eqColAssignedTo = colsRef.HV_TESTERS ? colsRef.HV_TESTERS.ASSIGNED_TO : 9;    // 9
                  eqColStatus = colsRef.HV_TESTERS ? colsRef.HV_TESTERS.STATUS : 8;             // 8
                  eqColLocation = colsRef.HV_TESTERS ? colsRef.HV_TESTERS.LOCATION : 7;         // 7
                  eqColDateAssigned = colsRef.HV_TESTERS ? colsRef.HV_TESTERS.DATE_ASSIGNED : 6;// 6
                  eqColChangeOutDate = colsRef.HV_TESTERS ? colsRef.HV_TESTERS.CHANGE_OUT_DATE : 10; // 10
                  eqColTestDate = colsRef.HV_TESTERS ? colsRef.HV_TESTERS.CALIBRATION_DATE : 5; // 5
                  eqColPicked = colsRef.HV_TESTERS ? colsRef.HV_TESTERS.PICKED_FOR : 11;         // 11
                } else if (isAED) {
                  eqColAssignedTo = colsRef.AED ? colsRef.AED.ASSIGNED_TO : 8;           // 8
                  eqColStatus = colsRef.AED ? colsRef.AED.STATUS : 7;                    // 7
                  eqColLocation = colsRef.AED ? colsRef.AED.LOCATION : 6;                // 6
                  eqColDateAssigned = colsRef.AED ? colsRef.AED.DATE_ASSIGNED : 5;       // 5
                  eqColChangeOutDate = colsRef.AED ? colsRef.AED.PAD_EXPIRATION : 4;     // 4
                  eqColTestDate = colsRef.AED ? colsRef.AED.PAD_EXPIRATION : 4;          // 4
                  eqColPicked = colsRef.AED ? colsRef.AED.PICKED_FOR : 10;                // 10
                } else if (isGrounds) {
                  eqColAssignedTo = colsRef.GROUNDS ? colsRef.GROUNDS.ASSIGNED_TO : 10;       // 10
                  eqColStatus = colsRef.GROUNDS ? colsRef.GROUNDS.STATUS : 9;                // 9
                  eqColLocation = colsRef.GROUNDS ? colsRef.GROUNDS.LOCATION : 8;            // 8
                  eqColDateAssigned = colsRef.GROUNDS ? colsRef.GROUNDS.DATE_ASSIGNED : 7;   // 7
                  eqColChangeOutDate = colsRef.GROUNDS ? colsRef.GROUNDS.CHANGE_OUT_DATE : 11;// 11
                  eqColTestDate = colsRef.GROUNDS ? colsRef.GROUNDS.TEST_DATE : 6;           // 6
                  eqColPicked = colsRef.GROUNDS ? colsRef.GROUNDS.PICKED_FOR : 12;            // 12
                } else if (isHotSticks) {
                  eqColAssignedTo = colsRef.HOT_STICKS ? colsRef.HOT_STICKS.ASSIGNED_TO : 8;    // 8
                  eqColStatus = colsRef.HOT_STICKS ? colsRef.HOT_STICKS.STATUS : 7;             // 7
                  eqColLocation = colsRef.HOT_STICKS ? colsRef.HOT_STICKS.LOCATION : 6;         // 6
                  eqColDateAssigned = colsRef.HOT_STICKS ? colsRef.HOT_STICKS.DATE_ASSIGNED : 5;// 5
                  eqColChangeOutDate = colsRef.HOT_STICKS ? colsRef.HOT_STICKS.CHANGE_OUT_DATE : 9; // 9
                  eqColTestDate = colsRef.HOT_STICKS ? colsRef.HOT_STICKS.TEST_DATE : 4;        // 4
                  eqColPicked = colsRef.HOT_STICKS ? colsRef.HOT_STICKS.PICKED_FOR : 10;         // 10
                }

                var isAssignedToEdit = (colToWrite === eqColAssignedTo || hLower === 'assigned to' || hLower === 'assigned_to');

                if (isAssignedToEdit) {
                  var assignedVal = String(mut.value || '').trim();
                  var assignedValLower = assignedVal.toLowerCase();

                  // 1. Direct fast update for Status, Location, and Change Out Date (bypasses 30s ScriptLock from onEdit triggers)

                  // 2. Direct guarantee update for Status and Location
                  var newStatus = '';
                  var newLocation = '';

                  if (assignedValLower === 'on shelf') {
                    newStatus = 'On Shelf';
                    newLocation = 'Helena';
                    if (eqColPicked) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColPicked), '');
                    if (eqColDateAssigned) {
                      var todayFormatted = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'MM/dd/yyyy');
                      safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColDateAssigned), todayFormatted);
                    }
                  } else if (assignedValLower === 'packed for delivery') {
                    newStatus = 'Ready For Delivery';
                    newLocation = "Cody's Truck";
                  } else if (assignedValLower === 'packed for testing') {
                    newStatus = 'Ready For Test';
                    newLocation = "Cody's Truck";
                  } else if (assignedValLower === 'in testing') {
                    newStatus = 'In Testing';
                    newLocation = 'Arnett / JM Test';
                  } else if (assignedValLower === 'failed rubber' || assignedValLower === 'not repairable') {
                    newStatus = 'Failed Rubber';
                    newLocation = 'Destroyed';
                    if (eqColChangeOutDate) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColChangeOutDate), 'N/A');
                    if (eqColPicked) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColPicked), '');
                  } else if (assignedValLower === 'lost') {
                    newStatus = 'Lost';
                    newLocation = 'Lost';
                    if (eqColChangeOutDate) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColChangeOutDate), 'N/A');
                    if (eqColPicked) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColPicked), '');
                  } else if (assignedVal !== '') {
                    // Regular employee assignment: look up in fast in-memory Employees cache
                    newStatus = 'Assigned';
                    newLocation = getEmpLocationFast(assignedVal);
                    if (eqColPicked) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColPicked), '');
                  }

                  if (newStatus && eqColStatus) {
                    safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColStatus), newStatus);
                  }
                  if (newLocation && eqColLocation) {
                    safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColLocation), newLocation);
                  }

                  // Recalculate Change Out Date if Date Assigned exists (or if Test/Calibration Date is None -> OVERDUE)
                  if (eqColChangeOutDate && assignedValLower !== 'failed rubber' && assignedValLower !== 'lost') {
                    var rawTestForAssigned = eqColTestDate ? String(sheet.getRange(targetRow, eqColTestDate).getValue() || '').trim().toLowerCase() : '';
                    var isMissingStickerAssigned = (rawTestForAssigned === 'none' || rawTestForAssigned === 'no sticker' || rawTestForAssigned === 'no date');
                    if (isMissingStickerAssigned && !isAED) {
                      safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColChangeOutDate), 'OVERDUE');
                    } else if (eqColDateAssigned) {
                      var dateAssignedVal = sheet.getRange(targetRow, eqColDateAssigned).getValue();
                      if (dateAssignedVal) {
                        var chgOut = null;
                        if (isBlanket && typeof calculateBlanketChangeOutDate === 'function') {
                          var bTest = sheet.getRange(targetRow, eqColTestDate).getValue();
                          chgOut = calculateBlanketChangeOutDate(bTest);
                        } else if (isMack && typeof calculateMackChangeOutDate === 'function') {
                          var mTest = sheet.getRange(targetRow, eqColTestDate).getValue();
                          chgOut = calculateMackChangeOutDate(mTest);
                        } else if (typeof calculateChangeOutDate === 'function') {
                          chgOut = calculateChangeOutDate(dateAssignedVal, newLocation, assignedVal, isSleeve);
                        }
                        if (chgOut && chgOut !== 'N/A') {
                          safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColChangeOutDate), chgOut);
                        }
                      }
                    }
                    if (eqColPicked && assignedValLower !== 'on shelf' && assignedValLower !== 'in testing' && assignedValLower !== 'packed for delivery') {
                      safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColPicked), '');
                    }
                  }
                }

                // If Status was edited directly
                var isStatusEdit = (colToWrite === eqColStatus || hLower === 'status' || hLower === 'item status');
                if (isStatusEdit) {
                  var statVal = String(mut.value || '').trim().toLowerCase();
                  if (statVal === 'on shelf') {
                    if (eqColAssignedTo) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColAssignedTo), 'On Shelf');
                    if (eqColLocation) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColLocation), 'Helena');
                    if (eqColPicked) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColPicked), '');
                  } else if (statVal === 'ready for delivery') {
                    if (eqColAssignedTo) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColAssignedTo), 'Packed For Delivery');
                    if (eqColLocation) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColLocation), "Cody's Truck");
                  } else if (statVal === 'ready for test') {
                    if (eqColAssignedTo) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColAssignedTo), 'Packed For Testing');
                    if (eqColLocation) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColLocation), "Cody's Truck");
                  } else if (statVal === 'in testing') {
                    if (eqColAssignedTo) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColAssignedTo), 'In Testing');
                    if (eqColLocation) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColLocation), 'Arnett / JM Test');
                  } else if (statVal === 'failed rubber' || statVal === 'not repairable') {
                    if (eqColAssignedTo) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColAssignedTo), 'Failed Rubber');
                    if (eqColLocation) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColLocation), 'Destroyed');
                    if (eqColChangeOutDate) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColChangeOutDate), 'N/A');
                    if (eqColPicked) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColPicked), '');
                  } else if (statVal === 'lost') {
                    if (eqColAssignedTo) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColAssignedTo), 'Lost');
                    if (eqColLocation) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColLocation), 'Lost');
                    if (eqColChangeOutDate) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColChangeOutDate), 'N/A');
                    if (eqColPicked) safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColPicked), '');
                  }
                }

                // If Status or Assigned To was edited: if item is not Lost, clear highlighting and remove from Swaps sheet
                if (isStatusEdit || isAssignedToEdit) {
                  var curStat = String(sheet.getRange(targetRow, eqColStatus).getValue() || '').trim().toLowerCase();
                  var curAssigned = String(sheet.getRange(targetRow, eqColAssignedTo).getValue() || '').trim().toLowerCase();
                  if (curStat !== 'lost' && curAssigned !== 'lost') {
                    try {
                      sheet.getRange(targetRow, 1, 1, sheet.getLastColumn()).setBackground(null);
                      if (eqColNotes) {
                        sheet.getRange(targetRow, eqColNotes).setFontWeight('normal').setFontColor(null);
                        var curNotes = String(sheet.getRange(targetRow, eqColNotes).getValue() || '').trim().toUpperCase();
                        if (curNotes.indexOf('LOST-LOCATE') !== -1 || curNotes.indexOf('LOST LOCATE') !== -1 || curNotes === 'LOCATE') {
                          safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColNotes), '');
                        }
                      }
                    } catch (clrErr) { /* ignore */ }

                    // Remove from companion swap sheet's Lost section
                    var itemNum = String(sheet.getRange(targetRow, 1).getValue() || '').trim();
                    var swapSheetName = '';
                    if (sheetName.toLowerCase().includes('glove')) swapSheetName = typeof SHEET_GLOVE_SWAPS !== 'undefined' ? SHEET_GLOVE_SWAPS : 'Glove Swaps';
                    else if (sheetName.toLowerCase().includes('sleeve')) swapSheetName = typeof SHEET_SLEEVE_SWAPS !== 'undefined' ? SHEET_SLEEVE_SWAPS : 'Sleeve Swaps';
                    else if (sheetName.toLowerCase().includes('blanket')) swapSheetName = typeof SHEET_BLANKET_SWAPS !== 'undefined' ? SHEET_BLANKET_SWAPS : 'Blanket Swaps';
                    else if (sheetName.toLowerCase().includes('mack')) swapSheetName = typeof SHEET_MACK_SWAPS !== 'undefined' ? SHEET_MACK_SWAPS : 'MACK Swaps';

                    if (swapSheetName && itemNum) {
                      var swSheet = ss.getSheetByName(swapSheetName);
                      if (swSheet) {
                        var swData = swSheet.getDataRange().getValues();
                        for (var sr = swData.length - 1; sr >= 1; sr--) {
                          var swItem = String(swData[sr][1] || '').trim();
                          var swDays = String(swData[sr][5] || '').trim().toUpperCase();
                          if (swItem === itemNum && (swDays === 'LOST-LOCATE' || swDays.includes('LOST'))) {
                            swSheet.deleteRow(sr + 1);
                          }
                        }
                      }
                    }
                  }
                }

                // If Date Assigned or Test Date or Calibration Date was edited directly
                var isDateAssignedEdit = (colToWrite === eqColDateAssigned || hLower.includes('date assigned') || hLower === 'date assigned');
                var isTestDateEdit = (colToWrite === eqColTestDate || hLower.includes('test date') || hLower.includes('calibration') || hLower.includes('pad expiration'));

                if ((isDateAssignedEdit || isTestDateEdit) && eqColChangeOutDate) {
                  var curLoc = eqColLocation ? sheet.getRange(targetRow, eqColLocation).getValue() : 'Helena';
                  var curAssigned = eqColAssignedTo ? sheet.getRange(targetRow, eqColAssignedTo).getValue() : 'On Shelf';
                  var curDateAssigned = eqColDateAssigned ? sheet.getRange(targetRow, eqColDateAssigned).getValue() : '';
                  var curTestDate = eqColTestDate ? sheet.getRange(targetRow, eqColTestDate).getValue() : '';
                  var curAssignedLower = String(curAssigned || '').trim().toLowerCase();
                  var curTestLower = String(curTestDate || (isTestDateEdit ? mut.value : '') || '').trim().toLowerCase();
                  var isMissingStickerDate = (curTestLower === 'none' || curTestLower === 'no sticker' || curTestLower === 'no date');
                  
                  var chgOut = null;
                  if (isMissingStickerDate && !isAED && curAssignedLower !== 'failed rubber' && curAssignedLower !== 'lost' && curAssignedLower !== 'destroyed') {
                    chgOut = 'OVERDUE';
                  } else if (isBlanket && typeof calculateBlanketChangeOutDate === 'function') {
                    chgOut = calculateBlanketChangeOutDate(curTestDate || mut.value);
                  } else if (isMack && typeof calculateMackChangeOutDate === 'function') {
                    chgOut = calculateMackChangeOutDate(curTestDate || mut.value);
                  } else if (isGrounds) {
                    var gDate = curTestDate || curDateAssigned || mut.value;
                    if (gDate) {
                      var gd = typeof parseDateNoon === 'function' ? parseDateNoon(gDate) : new Date(gDate);
                      if (gd && !isNaN(gd.getTime())) {
                        gd.setFullYear(gd.getFullYear() + 1);
                        chgOut = Utilities.formatDate(gd, tz, 'MM/dd/yyyy');
                      }
                    }
                  } else if (isHotSticks) {
                    var hdDate = curTestDate || curDateAssigned || mut.value;
                    if (hdDate) {
                      var hd = typeof parseDateNoon === 'function' ? parseDateNoon(hdDate) : new Date(hdDate);
                      if (hd && !isNaN(hd.getTime())) {
                        hd.setFullYear(hd.getFullYear() + 2);
                        chgOut = Utilities.formatDate(hd, tz, 'MM/dd/yyyy');
                      }
                    }
                  } else if (isHVTester || isPhasingSet) {
                    var calD = curTestDate || curDateAssigned || mut.value;
                    if (calD) {
                      var cd = typeof parseDateNoon === 'function' ? parseDateNoon(calD) : new Date(calD);
                      if (cd && !isNaN(cd.getTime())) {
                        cd.setFullYear(cd.getFullYear() + 10);
                        chgOut = Utilities.formatDate(cd, tz, 'MM/dd/yyyy');
                      }
                    }
                  } else if (isAED) {
                    var padD = curTestDate || curDateAssigned || mut.value;
                    if (padD) {
                      var pd = typeof parseDateNoon === 'function' ? parseDateNoon(padD) : new Date(padD);
                      if (pd && !isNaN(pd.getTime())) {
                        chgOut = Utilities.formatDate(pd, tz, 'MM/dd/yyyy');
                      }
                    }
                  } else if (typeof calculateChangeOutDate === 'function') {
                    var baseDate = curDateAssigned || curTestDate || mut.value;
                    if (baseDate) {
                      chgOut = calculateChangeOutDate(baseDate, curLoc, curAssigned, isSleeve);
                    }
                  }
                  if (chgOut && chgOut !== 'N/A') {
                    safeSetCellWithValidationFallback(sheet.getRange(targetRow, eqColChangeOutDate), chgOut);
                  }
                }
              }

              var sheetLower = sheetName.toLowerCase();
              var isSwapSheet = sheetLower.includes('swap');

              if (isSwapSheet) {
                var isGlove = sheetLower.includes('glove');
                var isSleeve = sheetLower.includes('sleeve');
                var isBlanket = sheetLower.includes('blanket');
                var isMack = sheetLower.includes('mack');

                var invSheet = null;
                var invSheetName = '';
                if (isGlove) { invSheetName = typeof SHEET_GLOVES !== 'undefined' ? SHEET_GLOVES : 'Gloves'; invSheet = ss.getSheetByName(invSheetName); }
                else if (isSleeve) { invSheetName = typeof SHEET_SLEEVES !== 'undefined' ? SHEET_SLEEVES : 'Sleeves'; invSheet = ss.getSheetByName(invSheetName); }
                else if (isBlanket) { invSheetName = typeof SHEET_BLANKETS !== 'undefined' ? SHEET_BLANKETS : 'Blankets'; invSheet = ss.getSheetByName(invSheetName); }
                else if (isMack) { invSheetName = typeof SHEET_MACKS !== 'undefined' ? SHEET_MACKS : 'MACKs'; invSheet = ss.getSheetByName(invSheetName); }

                // Picked checkbox (Col 9 / Picked header)
                if (mut.col === 9 || hLower === 'picked' || hLower.includes('picked')) {
                  var isChecked = (mut.value === true || mut.value === 'TRUE' || mut.value === 'true');

                  // 1. Run standard Apps Script trigger handler
                  if (invSheet) {
                    try {
                      if ((isGlove || isSleeve) && typeof handlePickedCheckboxChange === 'function') {
                        handlePickedCheckboxChange(ss, sheet, invSheet, mut.row, mut.value, isGlove);
                      } else if (isBlanket && typeof handleBlanketPickedCheckboxChange === 'function') {
                        handleBlanketPickedCheckboxChange(ss, sheet, invSheet, mut.row, mut.value);
                      } else if (isMack && typeof handleMackPickedCheckboxChange === 'function') {
                        handleMackPickedCheckboxChange(ss, sheet, invSheet, mut.row, mut.value);
                      }
                    } catch (hErr) {
                      Logger.log('handlePickedCheckboxChange error: ' + hErr);
                    }
                  }

                  // 2. Direct guarantee update on swap sheet and inventory sheet
                  var empName = String(sheet.getRange(mut.row, 1).getValue() || '').trim();
                  var oldItemNum = String(sheet.getRange(mut.row, 2).getValue() || '').trim();
                  var daysLeftVal = String(sheet.getRange(mut.row, 6).getValue() || '').trim().toUpperCase();
                  var pickListNum = String(sheet.getRange(mut.row, 7).getValue() || '').trim();
                  var isPrevEmp = (daysLeftVal === 'PREV EMP' || (!pickListNum || pickListNum === '—' || pickListNum === '-'));
                  var today = new Date();
                  var todayStr = Utilities.formatDate(today, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
                  var todayFormatted = Utilities.formatDate(today, ss.getSpreadsheetTimeZone(), 'MM/dd/yyyy');

                  if (isPrevEmp) {
                    sheet.getRange(mut.row, 8).setValue(isChecked ? 'Ready For Test' : 'Return to Shelf');
                    if (invSheet && oldItemNum && oldItemNum !== '—' && oldItemNum !== '-') {
                      var oldRowIdx = getInvItemRowIndexFast(invSheet, invSheetName, oldItemNum);
                      if (oldRowIdx !== -1) {
                        if (isChecked) {
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.STATUS).setValue('Ready For Test');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.ASSIGNED_TO).setValue('Packed For Testing');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.LOCATION).setValue("Cody's Truck");
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.PICKED_FOR).setValue('');
                        } else {
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.STATUS).setValue('Assigned');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.ASSIGNED_TO).setValue(empName);
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.LOCATION).setValue('Previous Employee');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.PICKED_FOR).setValue('');
                        }
                      }
                    }
                  } else {
                    sheet.getRange(mut.row, 8).setValue(isChecked ? 'Ready For Delivery 🚚' : 'In Stock ✅');

                    if (invSheet && pickListNum && pickListNum !== '—' && pickListNum !== '-') {
                      var invRowIdx = getInvItemRowIndexFast(invSheet, invSheetName, pickListNum);

                      if (invRowIdx !== -1) {
                        var colLoc, colStat, colAssigned, colDate, colChangeOut, colPicked;
                        if (isBlanket) {
                          colLoc = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.LOCATION : 6;
                          colStat = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.STATUS : 7;
                          colAssigned = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.ASSIGNED_TO : 8;
                          colDate = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.DATE_ASSIGNED : 5;
                          colChangeOut = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.CHANGE_OUT_DATE : 9;
                          colPicked = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.PICKED_FOR : 10;
                        } else if (isMack) {
                          colLoc = typeof COLS !== 'undefined' && COLS.MACKS ? COLS.MACKS.LOCATION : 7;
                          colStat = typeof COLS !== 'undefined' && COLS.MACKS ? COLS.MACKS.STATUS : 8;
                          colAssigned = typeof COLS !== 'undefined' && COLS.MACKS ? COLS.MACKS.ASSIGNED_TO : 9;
                          colDate = typeof COLS !== 'undefined' && COLS.MACKS ? COLS.MACKS.DATE_ASSIGNED : 6;
                          colChangeOut = typeof COLS !== 'undefined' && COLS.MACKS ? COLS.MACKS.CHANGE_OUT_DATE : 10;
                          colPicked = typeof COLS !== 'undefined' && COLS.MACKS ? COLS.MACKS.PICKED_FOR : 11;
                        } else {
                          colLoc = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.LOCATION : 7;
                          colStat = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.STATUS : 8;
                          colAssigned = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.ASSIGNED_TO : 9;
                          colDate = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.DATE_ASSIGNED : 6;
                          colChangeOut = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.CHANGE_OUT_DATE : 10;
                          colPicked = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.PICKED_FOR : 11;
                        }

                        if (isChecked) {
                          invSheet.getRange(invRowIdx, colLoc).setValue("Cody's Truck");
                          invSheet.getRange(invRowIdx, colStat).setValue('Ready For Delivery');
                          invSheet.getRange(invRowIdx, colAssigned).setValue('Packed For Delivery');
                          invSheet.getRange(invRowIdx, colDate).setValue(todayFormatted);
                          invSheet.getRange(invRowIdx, colPicked).setValue(empName + ' Picked On ' + todayStr);

                          var chgDate = null;
                          if (isBlanket && typeof calculateBlanketChangeOutDate === 'function') {
                            var bTest = invSheet.getRange(invRowIdx, COLS.BLANKETS.TEST_DATE).getValue();
                            chgDate = calculateBlanketChangeOutDate(bTest);
                          } else if (isMack && typeof calculateMackChangeOutDate === 'function') {
                            var mTest = invSheet.getRange(invRowIdx, COLS.MACKS.TEST_DATE).getValue();
                            chgDate = calculateMackChangeOutDate(mTest);
                          } else if (typeof calculateChangeOutDate === 'function') {
                            chgDate = calculateChangeOutDate(today, "Cody's Truck", 'Packed For Delivery', isSleeve);
                          }
                          if (chgDate && chgDate !== 'N/A') {
                            invSheet.getRange(invRowIdx, colChangeOut).setValue(chgDate);
                          }
                        } else {
                          invSheet.getRange(invRowIdx, colLoc).setValue('Helena');
                          invSheet.getRange(invRowIdx, colStat).setValue('In Stock');
                          invSheet.getRange(invRowIdx, colAssigned).setValue('On Shelf');
                          invSheet.getRange(invRowIdx, colDate).setValue('');
                          invSheet.getRange(invRowIdx, colPicked).setValue('');
                          invSheet.getRange(invRowIdx, colChangeOut).setValue('');
                        }
                      }
                    }
                  }

                } else if (mut.col === 10 || hLower === 'date changed' || hLower.includes('changed')) {
                  var dVal = sheet.getRange(mut.row, mut.col).getValue();
                  var hasDate = (dVal !== null && dVal !== undefined && String(dVal).trim() !== '');

                  // 1. Run standard Apps Script trigger handler
                  if (invSheet) {
                    try {
                      if ((isGlove || isSleeve) && typeof handleDateChangedEdit === 'function') {
                        handleDateChangedEdit(ss, sheet, invSheet, mut.row, dVal, isGlove);
                      } else if (isBlanket && typeof handleBlanketDateChangedEdit === 'function') {
                        handleBlanketDateChangedEdit(ss, sheet, invSheet, mut.row, dVal);
                      } else if (isMack && typeof handleMackDateChangedEdit === 'function') {
                        handleMackDateChangedEdit(ss, sheet, invSheet, mut.row, dVal);
                      }
                    } catch (dErr) {
                      Logger.log('handleDateChangedEdit error: ' + dErr);
                    }
                  }

                  // 2. Direct guarantee fallback update
                  var empName = String(sheet.getRange(mut.row, 1).getValue() || '').trim();
                  var oldItemNum = String(sheet.getRange(mut.row, 2).getValue() || '').trim();
                  var daysLeftVal = String(sheet.getRange(mut.row, 6).getValue() || '').trim().toUpperCase();
                  var pickListNum = String(sheet.getRange(mut.row, 7).getValue() || '').trim();
                  var isPrevEmp = (daysLeftVal === 'PREV EMP' || (!pickListNum || pickListNum === '—' || pickListNum === '-'));

                  if (isPrevEmp) {
                    sheet.getRange(mut.row, 8).setValue(hasDate ? 'Packed For Testing' : 'Return to Shelf');
                    if (invSheet && oldItemNum && oldItemNum !== '—' && oldItemNum !== '-') {
                      var oldRowIdx = getInvItemRowIndexFast(invSheet, invSheetName, oldItemNum);
                      if (oldRowIdx !== -1) {
                        if (hasDate) {
                          var dObj = (dVal instanceof Date) ? dVal : new Date(dVal);
                          var dFormatted = Utilities.formatDate(dObj, ss.getSpreadsheetTimeZone(), 'MM/dd/yyyy');
                          var chgOutDate = new Date(dObj.getTime());
                          chgOutDate.setFullYear(chgOutDate.getFullYear() + 1);
                          var chgOutFormatted = Utilities.formatDate(chgOutDate, ss.getSpreadsheetTimeZone(), 'MM/dd/yyyy');

                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.STATUS).setValue('Ready For Test');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.ASSIGNED_TO).setValue('Packed For Testing');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.LOCATION).setValue("Cody's Truck");
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.DATE_ASSIGNED).setValue(dFormatted);
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.CHANGE_OUT_DATE).setValue(chgOutFormatted);
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.PICKED_FOR).setValue('');
                        } else {
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.STATUS).setValue('Ready For Test');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.ASSIGNED_TO).setValue('Packed For Testing');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.LOCATION).setValue("Cody's Truck");
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.DATE_ASSIGNED).setValue('');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.CHANGE_OUT_DATE).setValue('');
                          invSheet.getRange(oldRowIdx, COLS.INVENTORY.PICKED_FOR).setValue('');
                        }
                      }
                    }
                  } else if (hasDate) {
                    // Update Swap Sheet Status and Days Left
                    sheet.getRange(mut.row, 8).setValue('Assigned');
                    sheet.getRange(mut.row, 6).setValue('Assigned');

                    // Look up employee location fast from in-memory cache
                    var empLocation = getEmpLocationFast(empName);

                    // Format dates
                    var dObj = (dVal instanceof Date) ? dVal : new Date(dVal);
                    if (isNaN(dObj.getTime())) dObj = new Date();
                    var dFormatted = Utilities.formatDate(dObj, ss.getSpreadsheetTimeZone(), 'MM/dd/yyyy');
                    var dIso = Utilities.formatDate(dObj, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');

                    // Store Stage 3 values in columns U-W (indices 21-23)
                    var chgOutFormatted = '';
                    if (typeof calculateChangeOutDate === 'function') {
                      var calcDate = calculateChangeOutDate(dObj, empLocation, empName, isSleeve);
                      if (calcDate && calcDate !== 'N/A') {
                        chgOutFormatted = (calcDate instanceof Date) ? Utilities.formatDate(calcDate, ss.getSpreadsheetTimeZone(), 'MM/dd/yyyy') : String(calcDate);
                      } else if (calcDate === 'N/A') {
                        chgOutFormatted = 'N/A';
                      }
                    }
                    try {
                      sheet.getRange(mut.row, 21, 1, 3).setValues([[empName, dIso, chgOutFormatted]]);
                    } catch (stg3Err) { /* ignore */ }

                    if (invSheet) {
                      var pickRowIdx = pickListNum ? getInvItemRowIndexFast(invSheet, invSheetName, pickListNum) : -1;
                      var oldRowIdx = (oldItemNum && oldItemNum !== '—' && oldItemNum !== '-') ? getInvItemRowIndexFast(invSheet, invSheetName, oldItemNum) : -1;

                      var colLoc, colStat, colAssigned, colDate, colChangeOut, colPicked;
                      if (isBlanket) {
                        colLoc = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.LOCATION : 6;
                        colStat = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.STATUS : 7;
                        colAssigned = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.ASSIGNED_TO : 8;
                        colDate = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.DATE_ASSIGNED : 5;
                        colChangeOut = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.CHANGE_OUT_DATE : 9;
                        colPicked = typeof COLS !== 'undefined' && COLS.BLANKETS ? COLS.BLANKETS.PICKED_FOR : 10;
                      } else {
                        // Gloves, Sleeves, MACKs
                        colLoc = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.LOCATION : 7;
                        colStat = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.STATUS : 8;
                        colAssigned = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.ASSIGNED_TO : 9;
                        colDate = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.DATE_ASSIGNED : 6;
                        colChangeOut = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.CHANGE_OUT_DATE : 10;
                        colPicked = typeof COLS !== 'undefined' && COLS.INVENTORY ? COLS.INVENTORY.PICKED_FOR : 11;
                      }

                      // Update Pick List item (New item -> Assigned)
                      if (pickRowIdx !== -1) {
                        invSheet.getRange(pickRowIdx, colLoc).setValue(empLocation);
                        invSheet.getRange(pickRowIdx, colStat).setValue('Assigned');
                        invSheet.getRange(pickRowIdx, colAssigned).setValue(empName);
                        invSheet.getRange(pickRowIdx, colDate).setValue(dFormatted);
                        invSheet.getRange(pickRowIdx, colPicked).setValue(''); // Clear Picked For note!
                        if (chgOutFormatted) {
                          invSheet.getRange(pickRowIdx, colChangeOut).setValue(chgOutFormatted);
                        }
                      }

                      // Update Old item (Old item -> Ready For Test)
                      if (oldRowIdx !== -1) {
                        invSheet.getRange(oldRowIdx, colLoc).setValue("Cody's Truck");
                        invSheet.getRange(oldRowIdx, colStat).setValue('Ready For Test');
                        invSheet.getRange(oldRowIdx, colAssigned).setValue('Packed For Testing');
                        invSheet.getRange(oldRowIdx, colDate).setValue(dFormatted);
                        invSheet.getRange(oldRowIdx, colPicked).setValue('');

                        var oldChgOut = null;
                        if (typeof calculateChangeOutDate === 'function') {
                          oldChgOut = calculateChangeOutDate(dObj, "Cody's Truck", 'Packed For Testing', isSleeve);
                        }
                        if (oldChgOut && oldChgOut !== 'N/A') {
                          invSheet.getRange(oldRowIdx, colChangeOut).setValue(oldChgOut);
                        }
                      }
                    }
                  }
                } else if (hLower.includes('pick list') || mut.isManualPick || (mut.col === 7 && !isMack && !sheetLower.includes('ground') && !sheetLower.includes('aed')) || (mut.col === 9 && isMack) || (mut.col === 10 && sheetLower.includes('ground')) || (mut.col === 6 && sheetLower.includes('aed')) || (mut.col === 8 && sheetLower.includes('hot stick'))) {
                  var pVal = String(mut.value || '').trim();
                  var isManual = (pVal !== '' && pVal !== '—' && pVal !== '-');
                  try {
                    sheet.getRange(targetRow, colToWrite).setBackground(isManual ? '#e3f2fd' : null);
                    var statCol = (isMack || sheetLower.includes('hv') || sheetLower.includes('phasing')) ? 10 : (sheetLower.includes('ground') ? 11 : (sheetLower.includes('hot stick') ? 9 : (sheetLower.includes('aed') ? 7 : 8)));
                    if (isManual) {
                      var curStatCell = sheet.getRange(targetRow, statCol).getValue();
                      if (String(curStatCell).includes('Need to Purchase') || String(curStatCell).includes('Ordered')) {
                        sheet.getRange(targetRow, statCol).setValue('In Stock ✅');
                      }
                    }
                  } catch (bgErr) {
                    Logger.log('Error updating manual pick styling in Google Sheets: ' + bgErr);
                  }
                }
              }
              
              if (sheetLower === 'expiring certs' || sheetLower.indexOf('expiring cert') !== -1) {
                var isCertDateColEdit = (colToWrite === 3 || colToWrite === 4 || hLower.indexOf('acquired') !== -1 || hLower.indexOf('expiration') !== -1);
                if (isCertDateColEdit) {
                  try {
                    if (typeof handleExpiringCertDateChange === 'function') {
                      handleExpiringCertDateChange(ss, sheet, targetRow, colToWrite);
                    }
                  } catch (certErr) {
                    Logger.log('applyBatchSyncMutations Expiring Certs handler error: ' + certErr);
                  }
                }
              }
            } catch (swapErr) {
              Logger.log('applyBatchSyncMutations handler error: ' + swapErr);
            }
          }
          break;

        case 'UPDATE_ROW':
        case 'UPDATE_JOB_TRACKING':
          // mut: { sheetName, itemIdentifier, updatedFields, tableKey }
          if (sheet && (mut.updatedFields || mut.updates || mut.rowData)) {
            var data = activeSheetData[sheetName];
            if (!data) {
              data = sheet.getDataRange().getValues();
              activeSheetData[sheetName] = data;
            }
            if (data && data.length > 0) {
              var headers = data[0].map(function(h) { return String(h || '').trim(); });
              var fields = mut.updatedFields || mut.updates || mut.rowData;
              var idStr = String(mut.itemIdentifier || mut.employeeName || mut.empName || mut.jobNumber || mut.keyValue || '').trim().toLowerCase();
              var sheetLower = sheetName.toLowerCase().trim();
              var isInvSheet = ['gloves', 'sleeves', 'blankets', 'macks', 'hv testers', 'phasing sets', 'aed', 'grounds', 'hot sticks', 'hv_testers', 'phasing_sets', 'hot_sticks'].indexOf(sheetLower) !== -1;
              var isEmpSheet = (sheetLower === 'employees' || sheetLower === 'previous employees' || sheetLower === 'previous_employees' || (typeof SHEET_EMPLOYEES !== 'undefined' && sheetName === SHEET_EMPLOYEES));
              var isJtSheet = (sheetLower === 'job tracking' || sheetLower === 'job_tracking' || (typeof SHEET_JOB_TRACKING !== 'undefined' && sheetName === SHEET_JOB_TRACKING));
              
              var targetRowIdx = -1;
              if (idStr) {
                var fastIdx = getInvItemRowIndexFast(sheet, sheetName, idStr);
                if (fastIdx > 1 && fastIdx <= data.length) {
                  targetRowIdx = fastIdx;
                }
              }

              var updateDupRowsToDelete = [];
              if (targetRowIdx === -1 && idStr) {
                var emailIdColIdx = -1;
                for (var eh = 0; eh < headers.length; eh++) {
                  if (headers[eh].toLowerCase().trim() === 'email id') {
                    emailIdColIdx = eh;
                    break;
                  }
                }
                var isSafetyLogSheet = ['site audits', 'site_audits', 'incident reports', 'incident_reports', 'jha log', 'jha_log', 'weekly safety log', 'weekly_safety_log', 'monthly checklist log', 'monthly_checklist_log'].indexOf(sheetLower) !== -1;
                if (isSafetyLogSheet && emailIdColIdx !== -1) {
                  for (var er = 1; er < data.length; er++) {
                    var eVal = String(data[er][emailIdColIdx] || '').trim().toLowerCase();
                    if (eVal && eVal === idStr) {
                      targetRowIdx = er + 1;
                      break;
                    }
                  }
                }
                // Match Safety Compliance rows authoritatively by "Job Number|Week Start"
                if (targetRowIdx === -1 && (sheetLower === 'safety compliance' || sheetLower === 'safety_compliance') && idStr.indexOf('|') !== -1) {
                  var scParts = idStr.split('|');
                  var targetScJob = String(scParts[0] || '').trim().toLowerCase();
                  var targetScWeekStr = String(scParts[1] || '').trim();
                  var targetScDate = targetScWeekStr ? new Date(targetScWeekStr) : null;
                  var scWeekCol = -1, scJobCol = -1;
                  for (var sch = 0; sch < headers.length; sch++) {
                    var shNorm = headers[sch].toLowerCase().trim().replace(/\s+/g, '');
                    if (shNorm === 'weekstart' || shNorm === 'week') scWeekCol = sch;
                    if (shNorm === 'jobnumber' || shNorm === 'job#' || shNorm === 'crew') scJobCol = sch;
                  }
                  if (scWeekCol === -1) scWeekCol = 0;
                  if (scJobCol === -1) scJobCol = 1;
                  if (targetScJob) {
                    for (var scr = 1; scr < data.length; scr++) {
                      var rScJob = String(data[scr][scJobCol] || '').trim().toLowerCase();
                      if (rScJob !== targetScJob) continue;
                      var rScWeek = data[scr][scWeekCol];
                      var rScDate = (rScWeek instanceof Date) ? rScWeek : (rScWeek ? new Date(rScWeek) : null);
                      var weekMatches = false;
                      if (targetScDate && !isNaN(targetScDate.getTime()) && rScDate && !isNaN(rScDate.getTime())) {
                        weekMatches = Math.abs(targetScDate.getTime() - rScDate.getTime()) <= 86400000 * 2.5;
                      } else if (targetScWeekStr && String(rScWeek || '').trim().toLowerCase() === targetScWeekStr.toLowerCase()) {
                        weekMatches = true;
                      }
                      if (weekMatches) {
                        targetRowIdx = scr + 1;
                        break;
                      }
                    }
                  }
                }
              }
              if (targetRowIdx === -1 && idStr) {
                var cleanId = idStr.replace(/^[#bBsS\-_]+/, '').trim();
                var normId = normalizeEquipmentKey(idStr);
                for (var r = 1; r < data.length; r++) {
                  var c0 = String(data[r][0] || '').trim().toLowerCase();
                  var c0Clean = c0.replace(/^[#bBsS\-_]+/, '').trim();
                  var c0Norm = normalizeEquipmentKey(c0);
                  var isMatch = (c0 === idStr || (cleanId && c0Clean === cleanId) || (normId && c0Norm === normId));
                  // For non-employees sheets (like Job Tracking or inventory), check secondary identifiers
                  if (!isMatch && !isEmpSheet) {
                    var c1 = String(data[r][1] || '').trim().toLowerCase();
                    var c3 = (data[r].length > 3) ? String(data[r][3] || '').trim().toLowerCase() : '';
                    var c3Clean = c3.replace(/^[#\-_]+/, '').trim();
                    var c3Norm = normalizeEquipmentKey(c3);
                    if (c1 === idStr || c3 === idStr || (cleanId && c3Clean === cleanId) || (normId && c3Norm === normId)) {
                      isMatch = true;
                    }
                  }
                  if (isMatch) {
                    if (targetRowIdx === -1) {
                      targetRowIdx = r + 1; // 1-based sheet row
                      if (!isInvSheet && !isEmpSheet && !isJtSheet) break;
                    } else {
                      updateDupRowsToDelete.push(r + 1);
                    }
                  }
                }
              }

              // For Job Tracking: if itemIdentifier is a sub-crew (e.g. "040-26 (Fri-Sat)") but sheet only has "040-26"
              if (targetRowIdx === -1 && idStr && (sheetName.toLowerCase().indexOf('job tracking') !== -1 || (typeof SHEET_JOB_TRACKING !== 'undefined' && sheetName === SHEET_JOB_TRACKING))) {
                var baseJob = idStr.replace(/\s*\([^)]*\)/g, '').trim();
                var subSuffixMatch = idStr.match(/\(([^)]+)\)/);
                var subSuffix = subSuffixMatch ? subSuffixMatch[1].trim().toLowerCase() : '';
                var foremanColIdx = headers.indexOf('Foreman');
                if (foremanColIdx === -1) foremanColIdx = 2;
                var jobNameColIdx = headers.indexOf('Job Name');
                var schedColIdx = headers.indexOf('Work Schedule');
                var targetForeman = fields && fields['Foreman'] ? String(fields['Foreman']).trim().toLowerCase() : '';

                if (baseJob) {
                  // Strategy 1: Match base job + foreman
                  if (targetForeman) {
                    for (var r = 1; r < data.length; r++) {
                      var c0 = String(data[r][0] || '').trim().toLowerCase();
                      var cForeman = String(data[r][foremanColIdx] || '').trim().toLowerCase();
                      if (c0 === baseJob && (cForeman === targetForeman || cForeman.indexOf(targetForeman) !== -1 || targetForeman.indexOf(cForeman) !== -1)) {
                        targetRowIdx = r + 1;
                        break;
                      }
                    }
                  }

                  // Strategy 2: Match base job + sub-crew schedule tokens in Job Name or Work Schedule (e.g. "Fri & Sat" or "Fri-Sat")
                  if (targetRowIdx === -1 && subSuffix) {
                    var suffixTokens = subSuffix.replace(/[^a-z0-9]/g, ' ').split(/\s+/).filter(Boolean);
                    for (var r = 1; r < data.length; r++) {
                      var c0 = String(data[r][0] || '').trim().toLowerCase();
                      if (c0 === baseJob) {
                        var cJobName = (jobNameColIdx !== -1 && data[r][jobNameColIdx]) ? String(data[r][jobNameColIdx]).toLowerCase() : '';
                        var cSched = (schedColIdx !== -1 && data[r][schedColIdx]) ? String(data[r][schedColIdx]).toLowerCase() : '';
                        var rowText = cJobName + ' ' + cSched;
                        var matchesAllTokens = suffixTokens.length > 0 && suffixTokens.every(function(t) { return rowText.indexOf(t) !== -1; });
                        if (matchesAllTokens) {
                          targetRowIdx = r + 1;
                          break;
                        }
                      }
                    }
                  }

                  // Strategy 3: If only one other row exists for baseJob besides a primary Mon-Thu crew
                  if (targetRowIdx === -1) {
                    var baseRows = [];
                    for (var r = 1; r < data.length; r++) {
                      var c0 = String(data[r][0] || '').trim().toLowerCase();
                      if (c0 === baseJob) {
                        baseRows.push(r + 1);
                      }
                    }
                    if (baseRows.length === 1) {
                      targetRowIdx = baseRows[0];
                    } else if (baseRows.length > 1) {
                      targetRowIdx = baseRows[baseRows.length - 1];
                    }
                  }
                }
              }

              // Fallback to mut.row if provided
              if (targetRowIdx === -1 && mut.row && !isNaN(parseInt(mut.row, 10))) {
                var rNum = parseInt(mut.row, 10);
                if (rNum >= 2 && rNum <= data.length) {
                  targetRowIdx = rNum;
                }
              }

              if (targetRowIdx !== -1) {
                var rowVals = (data[targetRowIdx - 1] || []).slice();
                var dirtyCells = [];

                // Option A: If this is a sub-crew in Job Tracking, ensure Col 0 has the sub-crew Job Number
                if (sheetName.toLowerCase().indexOf('job tracking') !== -1 || (typeof SHEET_JOB_TRACKING !== 'undefined' && sheetName === SHEET_JOB_TRACKING)) {
                  var curCol0 = String(rowVals[0] || '').trim();
                  var desiredJobNum = String((fields && fields['Job Number']) || mut.itemIdentifier || '').trim();
                  if (desiredJobNum && curCol0 !== desiredJobNum && desiredJobNum.indexOf('(') !== -1) {
                    rowVals[0] = desiredJobNum;
                    if (data[targetRowIdx - 1]) data[targetRowIdx - 1][0] = desiredJobNum;
                    dirtyCells.push({ col: 1, val: desiredJobNum });
                  }
                }
                for (var colName in fields) {
                  var fldVal = fields[colName];
                  var fldLower = colName.toLowerCase().trim();
                  var cIdx = -1;
                  for (var h = 0; h < headers.length; h++) {
                    if (headers[h].toLowerCase().trim() === fldLower) {
                      cIdx = h;
                      break;
                    }
                  }
                  if (cIdx !== -1) {
                    if (fldLower === 'last day reason' && typeof fldVal === 'string' && fldVal.trim() !== '') {
                      var ldrLower = fldVal.toLowerCase().trim();
                      if (ldrLower.indexOf('quit') !== -1) fldVal = 'Quit';
                      else if (ldrLower.indexOf('fire') !== -1) fldVal = 'Fired';
                      else if (ldrLower.indexOf('layoff') !== -1 || ldrLower.indexOf('laid') !== -1) fldVal = 'Layoff';
                      else if (ldrLower.indexOf('resign') !== -1) fldVal = 'Resigned';
                      else fldVal = 'Quit';
                    }
                    if (typeof fldVal === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fldVal)) {
                      fldVal = typeof parseDateNoon === 'function' ? parseDateNoon(fldVal) : new Date(fldVal);
                    }
                    rowVals[cIdx] = fldVal;
                    if (data[targetRowIdx - 1]) data[targetRowIdx - 1][cIdx] = fldVal;
                    dirtyCells.push({ col: cIdx + 1, val: fldVal });
                  }
                }
                if (rowVals.length > 0) {
                  try {
                    sheet.getRange(targetRowIdx, 1, 1, rowVals.length).setValues([rowVals]);
                  } catch (setErr) {
                    for (var dc = 0; dc < dirtyCells.length; dc++) {
                      safeSetCellWithValidationFallback(sheet.getRange(targetRowIdx, dirtyCells[dc].col), dirtyCells[dc].val);
                    }
                  }
                }
                if (updateDupRowsToDelete.length > 0) {
                  updateDupRowsToDelete.sort(function(a, b) { return b - a; });
                  for (var uDel = 0; uDel < updateDupRowsToDelete.length; uDel++) {
                    try {
                      sheet.deleteRow(updateDupRowsToDelete[uDel]);
                      Logger.log('UPDATE_ROW deduplication: Deleted duplicate row ' + updateDupRowsToDelete[uDel] + ' in ' + sheetName);
                    } catch (uDelErr) {
                      Logger.log('UPDATE_ROW deduplication error: ' + uDelErr);
                    }
                  }
                  delete activeSheetData[sheetName];
                }
                sheetsModified[sheetName] = true;
                appliedCount++;
              } else {
                errors.push('Could not find row for ' + (mut.itemIdentifier || mut.employeeName || mut.empName || mut.jobNumber || 'item') + ' in ' + sheetName);
              }
            }
          }
          break;

        case 'UPDATE_ROW_BY_KEY':
          // mut: { sheetName, keyColName, keyValue, updates: { ColName: NewVal } }
          var data = sheet.getDataRange().getValues();
          var headers = data[0].map(function(h) { return String(h || '').trim(); });
          var keyColIdx = headers.indexOf(mut.keyColName);
          if (keyColIdx === -1) {
            errors.push('Key column ' + mut.keyColName + ' not found in ' + sheetName);
            break;
          }

          var targetRowIdx = -1;
          for (var r = 1; r < data.length; r++) {
            if (String(data[r][keyColIdx] || '').trim() === String(mut.keyValue || '').trim()) {
              targetRowIdx = r + 1; // 1-based sheet row
              break;
            }
          }

          if (targetRowIdx !== -1 && mut.updates) {
            for (var colName in mut.updates) {
              var cIdx = headers.indexOf(colName);
              if (cIdx !== -1) {
                var val = mut.updates[colName];
                if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                  val = parseDateNoon(val);
                }
                safeSetCellWithValidationFallback(sheet.getRange(targetRowIdx, cIdx + 1), val);
              }
            }
            sheetsModified[sheetName] = true;
            appliedCount++;
          } else {
            errors.push('Key value ' + mut.keyValue + ' not found in ' + sheetName);
          }
          break;

        case 'SET_TASK_STATUS':
          // mut: { taskId, status, completedDate }
          var taskMetaSheet = ss.getSheetByName('Task Metadata');
          if (taskMetaSheet) {
            var metaData = taskMetaSheet.getDataRange().getValues();
            for (var tm = 1; tm < metaData.length; tm++) {
              var tId = String(metaData[tm][0] || '').trim();
              if (tId === mut.taskId || (mut.taskId && (tId.indexOf(mut.taskId) === 0 || mut.taskId.indexOf(tId) === 0))) {
                taskMetaSheet.getRange(tm + 1, 15).setValue(mut.status || 'Complete'); // Status (O)
                if (mut.completedDate) {
                  taskMetaSheet.getRange(tm + 1, 22).setValue(parseDateNoon(mut.completedDate) || new Date()); // CompletedDate (V)
                }
                sheetsModified['Task Metadata'] = true;
                appliedCount++;

                // If source sheet is Safety Equipment Needs, also mark Resolved in source
                var srcSheetName = String(metaData[tm][1] || '').trim();
                var srcRowIdx = parseInt(metaData[tm][2], 10);
                if (srcSheetName === 'Safety Equipment Needs' && srcRowIdx > 1) {
                  var eqSheet = ss.getSheetByName('Safety Equipment Needs');
                  if (eqSheet && srcRowIdx <= eqSheet.getLastRow()) {
                    var eqHeaders = eqSheet.getRange(1, 1, 1, eqSheet.getLastColumn()).getValues()[0];
                    var eqStatusCol = -1;
                    var eqResolvedCol = -1;
                    for (var eh = 0; eh < eqHeaders.length; eh++) {
                      var ehName = String(eqHeaders[eh] || '').toLowerCase().trim();
                      if (ehName === 'status') eqStatusCol = eh + 1;
                      if (ehName === 'resolved on') eqResolvedCol = eh + 1;
                    }
                    if (eqStatusCol !== -1) eqSheet.getRange(srcRowIdx, eqStatusCol).setValue('Resolved');
                    if (eqResolvedCol !== -1) eqSheet.getRange(srcRowIdx, eqResolvedCol).setValue(new Date());
                    sheetsModified['Safety Equipment Needs'] = true;
                  }
                }
                break;
              }
            }
          }
          break;

        case 'SAVE_FLOATING_HOLIDAY_ASSIGNMENTS':
          if (mut.assignments && typeof saveFloatingHolidayAssignments === 'function') {
            saveFloatingHolidayAssignments(mut.assignments);
            appliedCount++;
            configsModified = true;
          }
          break;

        case 'SET_HOLIDAYS':
          if (mut.holidays && typeof saveHolidays === 'function') {
            saveHolidays(mut.holidays);
            appliedCount++;
            configsModified = true;
          }
          break;

        case 'SAVE_PLANNED_TRIPS':
        case 'SCHEDULE_CREW_VISIT':
        case 'UNSCHEDULE_CREW_VISIT':
        case 'SET_TRIP_SCHEDULE':
          if (mut.schedule && typeof setWorkSchedule === 'function') {
            setWorkSchedule(mut.schedule);
            appliedCount++;
            configsModified = true;
          }
          if (mut.trips) {
            var tripsStr = typeof mut.trips === 'string' ? mut.trips : JSON.stringify(mut.trips);
            if (typeof setChunkedScriptProperty === 'function') {
              setChunkedScriptProperty('PLANNED_TRIPS', tripsStr);
            } else {
              PropertiesService.getScriptProperties().setProperty('PLANNED_TRIPS', tripsStr);
            }
            appliedCount++;
            configsModified = true;
          } else if (mut.date) {
            var rawTrips = (typeof getChunkedScriptProperty === 'function') ? getChunkedScriptProperty('PLANNED_TRIPS') : PropertiesService.getScriptProperties().getProperty('PLANNED_TRIPS');
            var tripsObj = {};
            if (rawTrips) {
              try { tripsObj = JSON.parse(rawTrips); } catch (e) {}
            }
            if (mut.action === 'UNSCHEDULE_CREW_VISIT' && !mut.location) {
              delete tripsObj[mut.date];
            } else if (mut.action === 'UNSCHEDULE_CREW_VISIT' && mut.location && Array.isArray(tripsObj[mut.date])) {
              tripsObj[mut.date] = tripsObj[mut.date].filter(function(t) { return String(t.location || '').toLowerCase() !== String(mut.location).toLowerCase(); });
              if (tripsObj[mut.date].length === 0) delete tripsObj[mut.date];
            } else if (mut.location) {
              tripsObj[mut.date] = { location: mut.location, crew: mut.crew || '' };
            }
            var updatedStr = JSON.stringify(tripsObj);
            if (typeof setChunkedScriptProperty === 'function') {
              setChunkedScriptProperty('PLANNED_TRIPS', updatedStr);
            } else {
              PropertiesService.getScriptProperties().setProperty('PLANNED_TRIPS', updatedStr);
            }
            appliedCount++;
            configsModified = true;
          }
          break;

        case 'SAVE_MANUAL_TASKS':
          if (mut.manual_tasks) {
            var tasksStr = typeof mut.manual_tasks === 'string' ? mut.manual_tasks : JSON.stringify(mut.manual_tasks);
            if (typeof setChunkedScriptProperty === 'function') {
              setChunkedScriptProperty('MANUAL_TASKS', tasksStr);
            } else {
              PropertiesService.getScriptProperties().setProperty('MANUAL_TASKS', tasksStr);
            }
            appliedCount++;
            configsModified = true;
          }
          break;

        case 'SAVE_CERT_PHOTOS':
          if (mut.cert_photos) {
            var certPhotosStr = typeof mut.cert_photos === 'string' ? mut.cert_photos : JSON.stringify(mut.cert_photos);
            if (typeof setChunkedScriptProperty === 'function') {
              setChunkedScriptProperty('CERT_PHOTOS', certPhotosStr);
            } else {
              PropertiesService.getScriptProperties().setProperty('CERT_PHOTOS', certPhotosStr);
            }
            appliedCount++;
            configsModified = true;
          }
          break;

        case 'SAVE_SCHEDULED_SWAPS':
          if (mut.scheduled_swaps) {
            var swapsStr = typeof mut.scheduled_swaps === 'string' ? mut.scheduled_swaps : JSON.stringify(mut.scheduled_swaps);
            if (typeof setChunkedScriptProperty === 'function') {
              setChunkedScriptProperty('SCHEDULED_SWAPS', swapsStr);
            } else {
              PropertiesService.getScriptProperties().setProperty('SCHEDULED_SWAPS', swapsStr);
            }
            appliedCount++;
            configsModified = true;
          }
          break;

        case 'SAVE_TASK':
          var taskMetaSheetSave = ss.getSheetByName('Task Metadata');
          if (taskMetaSheetSave && mut.taskId) {
            var metaDataSave = taskMetaSheetSave.getDataRange().getValues();
            var foundRowSave = -1;
            for (var tmS = 1; tmS < metaDataSave.length; tmS++) {
              var tIdS = String(metaDataSave[tmS][0] || '').trim();
              if (tIdS === String(mut.taskId).trim()) {
                foundRowSave = tmS + 1;
                break;
              }
            }
            if (foundRowSave !== -1) {
              if (mut.scheduledDate) taskMetaSheetSave.getRange(foundRowSave, 16).setValue(mut.scheduledDate); // ScheduledDate (P)
              if (mut.startTime) taskMetaSheetSave.getRange(foundRowSave, 17).setValue(mut.startTime); // StartTime (Q)
              if (mut.endTime) taskMetaSheetSave.getRange(foundRowSave, 18).setValue(mut.endTime); // EndTime (R)
              if (mut.status) taskMetaSheetSave.getRange(foundRowSave, 15).setValue(mut.status); // Status (O)
              sheetsModified['Task Metadata'] = true;
              appliedCount++;
            }
          }
          break;

        case 'IMPORT_HISTORY_LOG':
          if (mut.equipmentType && mut.itemNum && mut.logText && typeof parseAndImportItemHistoryLog === 'function') {
            var importRes = parseAndImportItemHistoryLog(mut.equipmentType, mut.itemNum, mut.logText, { skipSort: skipPostProcessing });
            if (importRes && importRes.success) {
              appliedCount++;
              if (mut.sheetName) {
                sheetsModified[mut.sheetName] = true;
                if (activeSheetData[mut.sheetName]) delete activeSheetData[mut.sheetName];
              }
            } else if (importRes && importRes.error) {
              errors.push('History import error: ' + importRes.error);
            }
          }
          break;

        case 'DELETE_TASK':
          if (mut.taskId) {
            var metaSheetDel = ss.getSheetByName('Task Metadata');
            if (metaSheetDel) {
              var mDataDel = metaSheetDel.getDataRange().getValues();
              var mHeadersDel = mDataDel[0];
              var idColDel = -1;
              var srcSheetColDel = -1;
              var srcRowColDel = -1;
              for (var hDel = 0; hDel < mHeadersDel.length; hDel++) {
                var hNameDel = String(mHeadersDel[hDel] || '').trim();
                if (hNameDel === 'TaskID' || hNameDel === 'Task ID') idColDel = hDel;
                else if (hNameDel === 'SourceSheet' || hNameDel === 'Source Sheet') srcSheetColDel = hDel;
                else if (hNameDel === 'SourceRow' || hNameDel === 'Source Row') srcRowColDel = hDel;
              }
              if (idColDel !== -1) {
                for (var rDel = mDataDel.length - 1; rDel >= 1; rDel--) {
                  var rowTaskIdDel = String(mDataDel[rDel][idColDel] || '').trim();
                  var rowKeyDel = (srcSheetColDel !== -1 && srcRowColDel !== -1) ? (mDataDel[rDel][srcSheetColDel] + '_' + mDataDel[rDel][srcRowColDel]) : '';
                  if (rowTaskIdDel === String(mut.taskId).trim() || rowKeyDel === String(mut.taskId).trim()) {
                    var srcSheetNameDel = srcSheetColDel !== -1 ? String(mDataDel[rDel][srcSheetColDel] || '').trim() : '';
                    var srcRowNumDel = srcRowColDel !== -1 ? parseInt(mDataDel[rDel][srcRowColDel], 10) : -1;
                    
                    // If source sheet is Safety Equipment Needs, delete the source row too
                    if (srcSheetNameDel && srcRowNumDel > 1) {
                      var srcSheetDel = ss.getSheetByName(srcSheetNameDel);
                      if (srcSheetDel && srcRowNumDel <= srcSheetDel.getLastRow()) {
                        try {
                          srcSheetDel.deleteRow(srcRowNumDel);
                          sheetsModified[srcSheetNameDel] = true;
                        } catch (eSrc) {
                          Logger.log('Could not delete from source sheet ' + srcSheetNameDel + ': ' + eSrc);
                        }
                      }
                    }

                    metaSheetDel.deleteRow(rDel + 1);
                    sheetsModified['Task Metadata'] = true;
                    appliedCount++;
                    break;
                  }
                }
              }
            }
          }
          break;

        case 'SET_TASK_STATUS':
          if (mut.taskId) {
            var metaSheetStatus = ss.getSheetByName('Task Metadata');
            if (metaSheetStatus) {
              var mDataSt = metaSheetStatus.getDataRange().getValues();
              var mHeadersSt = mDataSt[0];
              var idColSt = -1;
              var statColSt = -1;
              var compColSt = -1;
              var srcSheetColSt = -1;
              var srcRowColSt = -1;
              for (var hSt = 0; hSt < mHeadersSt.length; hSt++) {
                var hNameSt = String(mHeadersSt[hSt] || '').trim();
                if (hNameSt === 'TaskID' || hNameSt === 'Task ID') idColSt = hSt;
                else if (hNameSt === 'Status') statColSt = hSt;
                else if (hNameSt === 'CompletedDate' || hNameSt === 'Completed Date') compColSt = hSt;
                else if (hNameSt === 'SourceSheet' || hNameSt === 'Source Sheet') srcSheetColSt = hSt;
                else if (hNameSt === 'SourceRow' || hNameSt === 'Source Row') srcRowColSt = hSt;
              }
              if (idColSt !== -1 && statColSt !== -1) {
                for (var rSt = 1; rSt < mDataSt.length; rSt++) {
                  var rowTaskIdSt = String(mDataSt[rSt][idColSt] || '').trim();
                  var rowKeySt = (srcSheetColSt !== -1 && srcRowColSt !== -1) ? (mDataSt[rSt][srcSheetColSt] + '_' + mDataSt[rSt][srcRowColSt]) : '';
                  if (rowTaskIdSt === String(mut.taskId).trim() || rowKeySt === String(mut.taskId).trim()) {
                    metaSheetStatus.getRange(rSt + 1, statColSt + 1).setValue(mut.status || 'Complete');
                    if (compColSt !== -1) {
                      metaSheetStatus.getRange(rSt + 1, compColSt + 1).setValue(mut.completedDate || new Date());
                    }
                    sheetsModified['Task Metadata'] = true;
                    appliedCount++;
                    break;
                  }
                }
              }
            }
          }
          break;

        case 'SAVE_PLANNED_TRIPS':
        case 'SET_TRIP_SCHEDULE':
          if (mut.trips) {
            try {
              PropertiesService.getScriptProperties().setProperty('PLANNED_TRIPS', JSON.stringify(mut.trips));
              appliedCount++;
            } catch (eTr) {
              errors.push('Error saving planned trips: ' + eTr);
            }
          }
          break;

        case 'TRIGGER_SYNC_CREWS':
          if (typeof syncCrews === 'function') {
            syncCrews(true);
            appliedCount++;
          }
          break;

        case 'ADD_ROW':
          if (sheet && mut.rowData) {
            var lastRow = sheet.getLastRow();
            var lastCol = sheet.getLastColumn();
            var headers = [];
            if (lastRow >= 1 && lastCol >= 1) {
              headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function(h) { return String(h || '').trim(); });
            }
            if (headers.length === 0) {
              headers = Object.keys(mut.rowData);
              sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
              lastRow = 1;
            }

            // Reconcile and clean inventory fields
            var assignedVal = String(mut.rowData['Assigned To'] || '').trim();
            var assignedValLower = assignedVal.toLowerCase();
            var isSpecial = ['on shelf', 'in stock', 'in testing', 'packed for delivery', 'packed for testing', 'ready for delivery', 'ready for test', 'lost', 'failed rubber', 'not repairable', ''].indexOf(assignedValLower) !== -1;

            if (assignedVal && !isSpecial) {
              if (!mut.rowData['Status'] || mut.rowData['Status'] === 'On Shelf' || mut.rowData['Status'] === 'In Stock') {
                mut.rowData['Status'] = 'Assigned';
              }
              var empLoc = getEmpLocationFast(assignedVal);
              if (empLoc && (!mut.rowData['Location'] || mut.rowData['Location'] === 'Helena' || mut.rowData['Location'] === 'Unknown')) {
                mut.rowData['Location'] = empLoc;
              }
            }

            if (mut.rowData['Notes'] === 'Not New' || mut.rowData['Notes'] === 'New Purchase') {
              mut.rowData['Notes'] = '';
            }

            var rowArray = headers.map(function(h) {
              var cleanH = String(h || '').trim();
              var hLower = cleanH.toLowerCase();
              
              // 1. Direct match
              if (mut.rowData[cleanH] !== undefined) return mut.rowData[cleanH];
              
              // 2. Case-insensitive match in rowData
              for (var k in mut.rowData) {
                if (k.trim().toLowerCase() === hLower) return mut.rowData[k];
              }
              
              // 3. Known alias matches
              if (['item #', 'item', 'glove', 'sleeve', 'blanket', 'mack', 'hv tester', 'phasing set', 'aed', 'serial #', 'serial', 'item number', 'hvt #', 'hvt', 'ps #', 'aed #', 'ground', 'ground #', 'hot stick', 'hot stick #'].indexOf(hLower) !== -1) {
                return mut.rowData['HV Tester'] || mut.rowData['HVT #'] || mut.rowData['HVT'] || mut.rowData['Phasing Set'] || mut.rowData['PS #'] || mut.rowData['AED'] || mut.rowData['AED #'] || mut.rowData['Item #'] || mut.rowData['Glove'] || mut.rowData['Sleeve'] || mut.rowData['Blanket'] || mut.rowData['MACK'] || mut.rowData['Ground #'] || mut.rowData['Hot Stick #'] || mut.rowData['Serial #'] || mut.rowData['ESL ID'] || '';
              }
              if (['esl id', 'esl', 'barcode'].indexOf(hLower) !== -1) {
                return mut.rowData['ESL ID'] || mut.rowData['ESL'] || mut.rowData['Barcode'] || '';
              }
              if (['size', 'type', 'model'].indexOf(hLower) !== -1) {
                return mut.rowData['Size'] || mut.rowData['Type'] || mut.rowData['Model'] || '';
              }
              if (['class', 'kv'].indexOf(hLower) !== -1) {
                return mut.rowData['Class'] || mut.rowData['KV'] || '';
              }
              if (['test date', 'cal date', 'calibration date', 'pad expiration'].indexOf(hLower) !== -1) {
                return mut.rowData['Test Date'] || mut.rowData['Calibration Date'] || mut.rowData['Pad Expiration'] || '';
              }
              if (['change out date', 'changeout date', 'due date'].indexOf(hLower) !== -1) {
                return mut.rowData['Change Out Date'] || mut.rowData['Pad Expiration'] || '';
              }
              if (hLower === 'report date') {
                return mut.rowData['Report Date'] || mut.rowData['Date Requested'] || mut.rowData['Date'] || '';
              }
              if (hLower === 'report type') {
                return mut.rowData['Report Type'] || ((mut.rowData['Employee'] || mut.rowData['Item Type']) ? 'PPE Purchase Order' : '');
              }
              if (hLower === 'foreman') {
                return mut.rowData['Foreman'] || mut.rowData['Employee'] || '';
              }
              if (hLower === 'equipment type') {
                return mut.rowData['Equipment Type'] || mut.rowData['Item Type'] || '';
              }
              if (hLower === 'issue description') {
                if (mut.rowData['Issue Description']) return mut.rowData['Issue Description'];
                var descParts = [];
                if (mut.rowData['Size']) descParts.push('Size: ' + mut.rowData['Size']);
                if (mut.rowData['Class']) descParts.push('Class: ' + mut.rowData['Class']);
                if (mut.rowData['Urgency']) descParts.push('Urgency: ' + mut.rowData['Urgency']);
                return descParts.join(' | ');
              }
              
              return '';
            }).map(function(val) {
              if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                return typeof parseDateNoon === 'function' ? parseDateNoon(val) : new Date(val);
              }
              return val;
            });

            var sheetLower = String(sheetName || '').toLowerCase().trim();
            var isInvSheet = ['gloves', 'sleeves', 'blankets', 'macks', 'hv testers', 'phasing sets', 'aed', 'grounds', 'hot sticks', 'fire extinguishers', 'first aid kits', 'hv_testers', 'phasing_sets', 'hot_sticks', 'fire_extinguishers', 'first_aid_kits'].indexOf(sheetLower) !== -1;
            var isEmpSheet = (sheetLower === 'employees' || sheetLower === 'previous employees' || sheetLower === 'previous_employees');
            var isJtSheet = (sheetLower === 'job tracking' || sheetLower === 'job_tracking');
            var isLogEmailSheet = ['site audits', 'site_audits', 'incident reports', 'incident_reports', 'jha log', 'jha_log', 'weekly safety log', 'weekly_safety_log', 'monthly checklist log', 'monthly_checklist_log'].indexOf(sheetLower) !== -1;

            var itemKey = '';
            if (isInvSheet) {
              itemKey = String(mut.rowData['Vehicle / Equipment #'] || mut.rowData['Item #'] || mut.rowData['Glove'] || mut.rowData['Sleeve'] || mut.rowData['Blanket'] || mut.rowData['MACK'] || mut.rowData['Serial #'] || mut.rowData['HVT #'] || mut.rowData['Phasing Set #'] || mut.rowData['AED #'] || mut.rowData['Ground #'] || mut.rowData['Hot Stick #'] || mut.itemIdentifier || '').trim();
            } else if (isEmpSheet) {
              itemKey = String(mut.rowData['Name'] || mut.rowData['Employee Name'] || mut.rowData['Employee'] || mut.itemIdentifier || '').trim();
            } else if (isJtSheet) {
              itemKey = String(mut.rowData['Job Number'] || mut.rowData['Job #'] || mut.itemIdentifier || '').trim();
            } else if (isLogEmailSheet) {
              itemKey = String(mut.rowData['Email ID'] || mut.itemIdentifier || '').trim();
            }

            var existingTargetRow = -1;
            var duplicateRowsToDelete = [];

            if (itemKey && lastRow > 1) {
              var sData = activeSheetData[sheetName];
              if (!sData) {
                sData = sheet.getDataRange().getValues();
                activeSheetData[sheetName] = sData;
              }
              var cleanKey = itemKey.replace(/^[#\-_]+/, '').trim().toLowerCase();
              var emailColScanIdx = -1;
              if (isLogEmailSheet) {
                for (var ehScan = 0; ehScan < headers.length; ehScan++) {
                  if (headers[ehScan].toLowerCase().trim() === 'email id') {
                    emailColScanIdx = ehScan;
                    break;
                  }
                }
              }
              for (var rScan = 1; rScan < sData.length; rScan++) {
                if (isLogEmailSheet) {
                  var eScanVal = (emailColScanIdx !== -1 && sData[rScan].length > emailColScanIdx) ? String(sData[rScan][emailColScanIdx] || '').trim().toLowerCase() : '';
                  if (eScanVal && eScanVal === itemKey.toLowerCase()) {
                    if (existingTargetRow === -1) existingTargetRow = rScan + 1;
                    else duplicateRowsToDelete.push(rScan + 1);
                  }
                  continue;
                }
                var c0 = String(sData[rScan][0] || '').trim().toLowerCase();
                var c0Clean = c0.replace(/^[#\-_]+/, '').trim();
                var isMatch = (c0 === cleanKey || c0Clean === cleanKey);
                if (!isMatch && isInvSheet && (sheetLower.indexOf('hv') !== -1 || sheetLower.indexOf('phasing') !== -1)) {
                  var c1 = (sData[rScan].length > 1) ? String(sData[rScan][1] || '').trim().toLowerCase() : '';
                  var c3 = (sData[rScan].length > 3) ? String(sData[rScan][3] || '').trim().toLowerCase() : '';
                  isMatch = (c1 === cleanKey || c3 === cleanKey);
                }
                if (isMatch) {
                  if (existingTargetRow === -1) {
                    existingTargetRow = rScan + 1; // 1-based sheet row of first occurrence
                  } else {
                    duplicateRowsToDelete.push(rScan + 1); // Extra duplicate row
                  }
                }
              }
            }

            var targetWriteRow = (existingTargetRow !== -1) ? existingTargetRow : (lastRow + 1);
            if (sheet.getMaxRows() < targetWriteRow) {
              sheet.insertRowsAfter(sheet.getMaxRows(), Math.max(targetWriteRow - sheet.getMaxRows(), 50));
            }

            var targetRowRange = sheet.getRange(targetWriteRow, 1, 1, rowArray.length);
            try { targetRowRange.clearDataValidations(); } catch (cdv) {}

            try {
              targetRowRange.setValues([rowArray]);
            } catch (wErr) {
              try {
                targetRowRange.clearDataValidations();
                targetRowRange.setValues([rowArray]);
              } catch (retryErr) {
                if (typeof safeWriteRowToTable === 'function') {
                  safeWriteRowToTable(sheet, targetWriteRow, rowArray, headers);
                } else {
                  if (existingTargetRow !== -1) {
                    sheet.getRange(targetWriteRow, 1, 1, rowArray.length).setValues([rowArray]);
                  } else {
                    sheet.appendRow(rowArray);
                  }
                }
              }
            }

            // If duplicate rows existed, delete them from bottom to top
            if (duplicateRowsToDelete.length > 0) {
              duplicateRowsToDelete.sort(function(a, b) { return b - a; });
              for (var dIdx = 0; dIdx < duplicateRowsToDelete.length; dIdx++) {
                try {
                  sheet.deleteRow(duplicateRowsToDelete[dIdx]);
                  Logger.log('ADD_ROW deduplication: Deleted duplicate row ' + duplicateRowsToDelete[dIdx] + ' in ' + sheetName);
                } catch (delErr) {
                  Logger.log('ADD_ROW deduplication error: ' + delErr);
                }
              }
              delete activeSheetData[sheetName];
            } else if (existingTargetRow !== -1 && activeSheetData[sheetName] && activeSheetData[sheetName][existingTargetRow - 1]) {
              activeSheetData[sheetName][existingTargetRow - 1] = rowArray;
            } else if (existingTargetRow === -1 && activeSheetData[sheetName]) {
              activeSheetData[sheetName].push(rowArray);
            }

            sheetsModified[sheetName] = true;
            appliedCount++;
          }
          break;

        case 'DELETE_ROW':
          if (sheet && sheet.getLastRow() >= 1) {
            var data = activeSheetData[sheetName];
            if (!data) {
              data = sheet.getDataRange().getValues();
              activeSheetData[sheetName] = data;
            }
            if (data.length > 1) {
              var idStr = String(mut.itemIdentifier || '').trim().toLowerCase();
              var rDate = mut.rowData ? String(mut.rowData['Date Assigned'] || mut.rowData['Date'] || '').trim().toLowerCase() : '';
              var rItem = mut.rowData ? String(mut.rowData['Item #'] || mut.rowData['Item'] || mut.rowData['Serial #'] || mut.rowData['PO Number'] || mut.rowData['PO #'] || '').trim().toLowerCase() : '';
              var rAssigned = mut.rowData ? String(mut.rowData['Assigned To'] || mut.rowData['Vendor'] || '').trim().toLowerCase() : '';
              var rNotes = mut.rowData ? String(mut.rowData['Notes'] || mut.rowData['Note'] || '').trim().toLowerCase() : '';

              var formatCellVal = function(c) {
                if (c instanceof Date && !isNaN(c.getTime())) {
                  var m = c.getMonth() + 1;
                  var day = c.getDate();
                  var yr = c.getFullYear();
                  return (m < 10 ? '0' + m : m) + '/' + (day < 10 ? '0' + day : day) + '/' + yr;
                }
                return String(c || '').trim().toLowerCase();
              };

              var matchRowIdx = -1;
              if (mut.row && mut.row >= 2 && mut.row <= data.length) {
                var candVals = data[mut.row - 1].map(formatCellVal);
                var candMatch = true;
                if (idStr && candVals.indexOf(idStr) === -1) candMatch = false;
                if (rDate && candVals[0] !== rDate && candVals.indexOf(rDate) === -1) candMatch = false;
                if (rItem && candVals.indexOf(rItem) === -1) candMatch = false;
                if (candMatch) {
                  matchRowIdx = mut.row;
                }
              }

              if (matchRowIdx === -1) {
                for (var r = 1; r < data.length; r++) {
                  var rowVals = data[r].map(formatCellVal);
                  var isMatch = false;
                  if (idStr) {
                    isMatch = (rowVals.indexOf(idStr) !== -1);
                  } else if (mut.rowData) {
                    var matchDate = rDate ? (rowVals[0] === rDate || rowVals.indexOf(rDate) !== -1) : true;
                    var matchItem = rItem ? (rowVals[1] === rItem || rowVals.indexOf(rItem) !== -1) : true;
                    var matchAssigned = rAssigned ? (rowVals.indexOf(rAssigned) !== -1) : true;
                    var matchNotes = rNotes ? (rowVals.indexOf(rNotes) !== -1) : true;
                    isMatch = (matchDate && matchItem && matchAssigned && matchNotes);
                  }

                  if (isMatch) {
                    matchRowIdx = r + 1;
                    break;
                  }
                }
              }

              // Fallback match without notes constraint if notes had slightly different punctuation
              if (matchRowIdx === -1 && rNotes && mut.rowData) {
                for (var r = 1; r < data.length; r++) {
                  var rowVals = data[r].map(formatCellVal);
                  var matchDate = rDate ? (rowVals[0] === rDate || rowVals.indexOf(rDate) !== -1) : true;
                  var matchItem = rItem ? (rowVals[1] === rItem || rowVals.indexOf(rItem) !== -1) : true;
                  var matchAssigned = rAssigned ? (rowVals.indexOf(rAssigned) !== -1) : true;
                  if (matchDate && matchItem && matchAssigned) {
                    matchRowIdx = r + 1;
                    break;
                  }
                }
              }

              if (matchRowIdx !== -1) {
                try {
                  sheet.deleteRow(matchRowIdx);
                  data.splice(matchRowIdx - 1, 1);
                  sheetsModified[sheetName] = true;
                  appliedCount++;
                } catch (delErr) {
                  Logger.log('DELETE_ROW error deleting row ' + matchRowIdx + ': ' + delErr);
                  errors.push('DELETE_ROW error on row ' + matchRowIdx + ': ' + delErr);
                }
              } else {
                Logger.log('DELETE_ROW: Row already deleted or not found in ' + sheetName + ' (' + (idStr || rItem) + ')');
                appliedCount++;
              }
            } else {
              appliedCount++;
            }
          }
          break;

        case 'REPLACE_SWAP_TABLE':
        case 'REPLACE_TABLE_DATA':
        case 'SYNC_FULL_TABLE':
          if (sheet && (mut.rawGrid || mut.rows)) {
            var gridToWrite = [];
            var sheetHeaders = [];

            var rawGridHasData = mut.rawGrid && Array.isArray(mut.rawGrid) && mut.rawGrid.length > 1;
            var rowsHaveData = mut.rows && Array.isArray(mut.rows) && mut.rows.length > 0;

            if (rowsHaveData && (!rawGridHasData || mut.rows.length >= mut.rawGrid.length)) {
              sheetHeaders = mut.headers || (mut.rawGrid && mut.rawGrid[0]) || [];
              if (sheetHeaders.length === 0 && sheet.getLastRow() >= 1) {
                sheetHeaders = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
              }
              gridToWrite = [sheetHeaders];
              for (var rIdx = 0; rIdx < mut.rows.length; rIdx++) {
                var rowObj = mut.rows[rIdx];
                var rowArr = sheetHeaders.map(function(h, colIdx) {
                  var v = undefined;
                  if (Array.isArray(rowObj)) {
                    v = rowObj[colIdx];
                  } else if (typeof rowObj === 'object' && rowObj !== null) {
                    if (rowObj[h] !== undefined && rowObj[h] !== null) {
                      v = rowObj[h];
                    } else if (rowObj[colIdx] !== undefined && rowObj[colIdx] !== null) {
                      v = rowObj[colIdx];
                    } else {
                      var hLower = String(h || '').trim().toLowerCase();
                      for (var k in rowObj) {
                        if (String(k || '').trim().toLowerCase() === hLower) {
                          v = rowObj[k];
                          break;
                        }
                      }
                    }
                  }
                  if (v === undefined || v === null) v = '';
                  return v;
                });
                gridToWrite.push(rowArr);
              }
            } else if (rawGridHasData) {
              gridToWrite = mut.rawGrid;
              sheetHeaders = mut.rawGrid[0];
            } else if (mut.rawGrid && Array.isArray(mut.rawGrid) && mut.rawGrid.length > 0) {
              gridToWrite = mut.rawGrid;
              sheetHeaders = mut.rawGrid[0];
            } else if (mut.headers && Array.isArray(mut.headers)) {
              sheetHeaders = mut.headers;
              gridToWrite = [sheetHeaders];
            }

            if (gridToWrite.length > 0) {
              var targetRows = gridToWrite.length;
              var targetCols = gridToWrite[0].length;

              // Ensure sheet has enough columns and rows
              if (sheet.getMaxColumns() < targetCols) {
                sheet.insertColumnsAfter(sheet.getMaxColumns(), targetCols - sheet.getMaxColumns());
              }
              if (sheet.getMaxRows() < targetRows) {
                sheet.insertRowsAfter(sheet.getMaxRows(), targetRows - sheet.getMaxRows());
              }

              // Format date strings to Date objects if needed
              var lastDayReasonColIdx = -1;
              if (sheetName.toLowerCase() === 'employees' || sheetName === (typeof SHEET_EMPLOYEES !== 'undefined' ? SHEET_EMPLOYEES : 'Employees')) {
                for (var sh = 0; sh < sheetHeaders.length; sh++) {
                  if (String(sheetHeaders[sh] || '').toLowerCase().trim() === 'last day reason') {
                    lastDayReasonColIdx = sh;
                    break;
                  }
                }
              }

              var formattedGrid = gridToWrite.map(function(rowArr, rowNum) {
                if (rowNum === 0) return rowArr; // headers
                return rowArr.map(function(cellVal, cIdx) {
                  if (cIdx === lastDayReasonColIdx && typeof cellVal === 'string' && cellVal.trim() !== '') {
                    var ldrLower = cellVal.toLowerCase().trim();
                    if (ldrLower.indexOf('quit') !== -1) return 'Quit';
                    if (ldrLower.indexOf('fire') !== -1) return 'Fired';
                    if (ldrLower.indexOf('layoff') !== -1 || ldrLower.indexOf('laid') !== -1) return 'Layoff';
                    if (ldrLower.indexOf('resign') !== -1) return 'Resigned';
                    return 'Quit';
                  }
                  if (typeof cellVal === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cellVal)) {
                    return typeof parseDateNoon === 'function' ? parseDateNoon(cellVal) : new Date(cellVal);
                  }
                  return cellVal;
                });
              });

              // Ensure rectangular grid with exact targetCols
              for (var r = 0; r < formattedGrid.length; r++) {
                if (!Array.isArray(formattedGrid[r])) {
                  formattedGrid[r] = [];
                }
                while (formattedGrid[r].length < targetCols) {
                  formattedGrid[r].push('');
                }
                if (formattedGrid[r].length > targetCols) {
                  formattedGrid[r] = formattedGrid[r].slice(0, targetCols);
                }
              }

              var currentLastRow = sheet.getLastRow();
              var currentLastCol = sheet.getLastColumn();
              try {
                sheet.getRange(1, 1, Math.min(targetRows, sheet.getMaxRows()), targetCols).clearDataValidations();
              } catch (cdvErr) {}
              try {
                sheet.getRange(1, 1, targetRows, targetCols).setValues(formattedGrid);
              } catch (setValErr) {
                Logger.log('REPLACE_TABLE_DATA setValues error, attempting chunked fallback: ' + setValErr);
                var batchSize = 250;
                var batchFailed = false;
                for (var bStart = 0; bStart < targetRows; bStart += batchSize) {
                  var bCount = Math.min(batchSize, targetRows - bStart);
                  var chunk = formattedGrid.slice(bStart, bStart + bCount);
                  try {
                    sheet.getRange(bStart + 1, 1, bCount, targetCols).setValues(chunk);
                  } catch (chkErr) {
                    Logger.log('Chunk ' + (bStart + 1) + '-' + (bStart + bCount) + ' failed: ' + chkErr);
                    batchFailed = true;
                    if (targetRows <= 100 && typeof safeWriteRowToTable === 'function') {
                      for (var fRow = bStart; fRow < bStart + bCount; fRow++) {
                        if (fRow > 0) safeWriteRowToTable(sheet, fRow + 1, formattedGrid[fRow], sheetHeaders);
                      }
                    }
                  }
                }
                if (batchFailed && targetRows > 100) {
                  throw new Error('REPLACE_TABLE_DATA failed to write large table (' + targetRows + ' rows): ' + setValErr.toString());
                }
              }
              if (currentLastRow > targetRows) {
                try {
                  sheet.getRange(targetRows + 1, 1, currentLastRow - targetRows, Math.max(targetCols, currentLastCol)).clearContent();
                } catch (clearErr) {
                  Logger.log('REPLACE_TABLE_DATA clearContent warning: ' + clearErr);
                }
              }
              if (currentLastCol > targetCols) {
                try {
                  sheet.getRange(1, targetCols + 1, Math.max(targetRows, currentLastRow), currentLastCol - targetCols).clearContent();
                } catch (clearColErr) {
                  Logger.log('REPLACE_TABLE_DATA clear extra cols warning: ' + clearColErr);
                }
              }
              if (sheetName.toLowerCase() === 'employees' && typeof ensureEmployeeStatusColumn === 'function') {
                try {
                  ensureEmployeeStatusColumn(ss);
                } catch (empStErr) {
                  Logger.log('REPLACE_TABLE_DATA ensureEmployeeStatusColumn warning: ' + empStErr);
                }
              }

              // If replacing a swap sheet, apply manual pick styling to pick list cells
              var isSwapSh = sheetName.toLowerCase().includes('swap');
              if (isSwapSh && mut.rows && Array.isArray(mut.rows)) {
                try {
                  var pColIdx = -1;
                  for (var sc = 0; sc < sheetHeaders.length; sc++) {
                    if (String(sheetHeaders[sc] || '').toLowerCase().includes('pick list')) {
                      pColIdx = sc + 1;
                      break;
                    }
                  }
                  if (pColIdx !== -1) {
                    for (var pr = 0; pr < mut.rows.length; pr++) {
                      var rObj = mut.rows[pr];
                      if (rObj && (rObj._manualPick || rObj.isManualPick)) {
                        sheet.getRange(pr + 2, pColIdx).setBackground('#e3f2fd');
                      }
                    }
                  }
                } catch (styleErr) {
                  Logger.log('Error applying manual pick background in REPLACE_SWAP_TABLE: ' + styleErr);
                }
              }

              sheetsModified[sheetName] = true;
              if (activeSheetData[sheetName]) delete activeSheetData[sheetName];
              appliedCount++;
            }
          }
          break;

        case 'RECALCULATE_CHANGE_OUT_DATES':
          try {
            if (typeof fixChangeOutDatesSilent === 'function') fixChangeOutDatesSilent();
            if (typeof fixBlanketChangeOutDatesSilent === 'function') fixBlanketChangeOutDatesSilent();
            if (typeof fixMackChangeOutDates === 'function') fixMackChangeOutDates();
            appliedCount++;
          } catch (eChg) {
            Logger.log('RECALCULATE_CHANGE_OUT_DATES error: ' + eChg);
          }
          break;

        case 'FIELD_GPS_CHECK_IN':
          try {
            var checkIn = mut.data || {};
            var gpsSheet = ss.getSheetByName(typeof SHEET_FIELD_GPS_LOG !== 'undefined' ? SHEET_FIELD_GPS_LOG : 'Field GPS Log');
            if (gpsSheet) {
              var cId = checkIn.checkInId || ('GPS-' + new Date().toISOString().slice(0, 10) + '-' + Math.floor(1000 + Math.random() * 9000));
              var tStamp = checkIn.timestamp || new Date().toLocaleString('en-US', { timeZone: 'America/Denver' });
              var jNum = checkIn.jobId || checkIn.jobNumber || '';
              var jName = checkIn.jobName || '';
              var nBase = checkIn.locationLabel || checkIn.nearestBase || 'Helena Base';
              var dMiles = checkIn.distanceMiles !== undefined ? checkIn.distanceMiles : '';
              var coords = checkIn.gpsCoordinates || (checkIn.lat && checkIn.lng ? (checkIn.lat + ', ' + checkIn.lng) : '');
              var accM = checkIn.accuracyMeters !== undefined ? checkIn.accuracyMeters : '';
              var uName = checkIn.user || checkIn.inspector || 'Safety Coordinator';
              var act = checkIn.activity || 'Field Check-In';
              var notes = checkIn.notes || '';
              gpsSheet.appendRow([cId, tStamp, jNum, jName, nBase, dMiles, coords, accM, uName, act, notes]);
            }
            logEvent('Field GPS Check-In: ' + (checkIn.locationLabel || '') + ' (' + (checkIn.gpsCoordinates || '') + ') for job ' + (checkIn.jobName || ''), 'INFO');
            appliedCount++;
          } catch (gpsErr) {
            Logger.log('FIELD_GPS_CHECK_IN error: ' + gpsErr);
          }
          break;

        case 'RETIRE_ITEM':
        case 'RECLAIM_ITEM':
          try {
            var retSheet = ss.getSheetByName(typeof SHEET_RETIRED_EQUIPMENT !== 'undefined' ? SHEET_RETIRED_EQUIPMENT : 'Retired Equipment');
            if (retSheet) {
              var itemNum = mut.itemNum || mut.item || '';
              var eslOrSerial = mut.eslId || mut.serialNum || '';
              var cat = mut.category || 'Gloves';
              var clKv = mut.classVal || mut.kv || '';
              var szLen = mut.size || mut.length || '';
              var dRetired = mut.dateRetired || new Date().toLocaleDateString('en-US');
              var reason = mut.reason || (mut.action === 'RECLAIM_ITEM' ? 'Reclaimed from Field' : 'Retired');
              var lastAssigned = mut.lastAssignedTo || mut.assignedTo || '';
              var lastLoc = mut.lastLocation || mut.location || '';
              var labTkt = mut.labTicket || '';
              var retNotes = mut.notes || '';
              retSheet.appendRow([itemNum, eslOrSerial, cat, clKv, szLen, dRetired, reason, lastAssigned, lastLoc, labTkt, retNotes]);
            }
            // If sourceSheet and sourceItem or sourceRow provided, delete/clear that item from active inventory
            if (mut.sourceSheet && (mut.sourceRow || mut.itemNum)) {
              var srcSheet = ss.getSheetByName(mut.sourceSheet);
              if (srcSheet) {
                var sRow = mut.sourceRow;
                if (!sRow && mut.itemNum) {
                  sRow = getInvItemRowIndexFast(srcSheet, mut.sourceSheet, mut.itemNum);
                }
                if (sRow >= 2 && sRow <= srcSheet.getLastRow()) {
                  srcSheet.deleteRow(sRow);
                }
              }
            }
            logEvent(mut.action + ': Item ' + (mut.itemNum || '') + ' Reason: ' + (mut.reason || ''), 'INFO');
            appliedCount++;
          } catch (eRet) {
            Logger.log(mut.action + ' error: ' + eRet);
          }
          break;

        case 'LOG_DAILY_ACCOMPLISHMENT':
          try {
            var daSheet = ss.getSheetByName(typeof SHEET_DAILY_ACCOMPLISHMENTS !== 'undefined' ? SHEET_DAILY_ACCOMPLISHMENTS : 'Daily Accomplishments');
            if (daSheet) {
              var daData = mut.data || {};
              var dDate = daData.date || new Date().toISOString().slice(0, 10);
              var dUser = daData.user || 'Safety Coordinator';
              var dCrews = daData.crews || '';
              var dRoute = daData.route || '';
              var dDrive = daData.driveTime || '';
              var dSwaps = daData.swapsCount !== undefined ? daData.swapsCount : '';
              var dTrain = daData.trainingsCount !== undefined ? daData.trainingsCount : '';
              var dSummary = daData.summary || '';
              var dLogged = daData.loggedAt || new Date().toLocaleString('en-US', { timeZone: 'America/Denver' });
              daSheet.appendRow([dDate, dUser, dCrews, dRoute, dDrive, dSwaps, dTrain, dSummary, dLogged]);
            }
            appliedCount++;
          } catch (eDa) {
            Logger.log('LOG_DAILY_ACCOMPLISHMENT error: ' + eDa);
          }
          break;

        case 'UPDATE_SYSTEM_CONFIG':
          try {
            var cfgSheet = ss.getSheetByName(typeof SHEET_SYSTEM_CONFIG !== 'undefined' ? SHEET_SYSTEM_CONFIG : 'System Config');
            if (cfgSheet && mut.key) {
              var cfgData = cfgSheet.getDataRange().getValues();
              var keyTarget = String(mut.key).trim().toUpperCase();
              var valStr = typeof mut.value === 'string' ? mut.value : JSON.stringify(mut.value);
              var desc = mut.description || '';
              var nowStr = new Date().toLocaleString('en-US', { timeZone: 'America/Denver' });
              var foundIdx = -1;
              for (var ci = 1; ci < cfgData.length; ci++) {
                if (String(cfgData[ci][0] || '').trim().toUpperCase() === keyTarget) {
                  foundIdx = ci + 1;
                  break;
                }
              }
              if (foundIdx !== -1) {
                cfgSheet.getRange(foundIdx, 2, 1, 3).setValues([[valStr, desc || cfgData[foundIdx - 1][2], nowStr]]);
              } else {
                cfgSheet.appendRow([keyTarget, valStr, desc, nowStr]);
              }
            }
            if (keyTarget === 'FY_TRANSITION_ALIAS_MAP') {
              try {
                PropertiesService.getScriptProperties().setProperty('FY_TRANSITION_ALIAS_MAP', valStr);
              } catch (eProp) {
                Logger.log('Error setting FY_TRANSITION_ALIAS_MAP property: ' + eProp);
              }
            } else if (keyTarget === 'CURRENT_FISCAL_YEAR') {
              try {
                PropertiesService.getScriptProperties().setProperty('CURRENT_FISCAL_YEAR', valStr);
              } catch (eProp) {
                Logger.log('Error setting CURRENT_FISCAL_YEAR property: ' + eProp);
              }
            }
            appliedCount++;
          } catch (eCfg) {
            Logger.log('UPDATE_SYSTEM_CONFIG error: ' + eCfg);
          }
          break;

        case 'CREATE_TEST_BATCH':
          try {
            var tbSheet = ss.getSheetByName(typeof SHEET_TEST_BATCHES !== 'undefined' ? SHEET_TEST_BATCHES : 'Testing Lab Batches');
            if (tbSheet) {
              var b = mut.data || {};
              var bId = b.batchId || ('LAB-' + new Date().toISOString().slice(0, 10) + '-' + Math.floor(100 + Math.random() * 900));
              var bLab = b.labVendor || 'JM Test Systems';
              var bCat = b.category || 'Gloves';
              var bShipped = b.dateShipped || new Date().toLocaleDateString('en-US');
              var bTrack = b.trackingNum || '';
              var bExp = b.expectedReturn || '';
              var bRec = b.dateReceived || '';
              var bTotal = b.totalSent || 0;
              var bPass = b.passedCount || 0;
              var bFail = b.failedCount || 0;
              var bStat = b.status || 'Shipped';
              var bNotes = b.notes || '';
              tbSheet.appendRow([bId, bLab, bCat, bShipped, bTrack, bExp, bRec, bTotal, bPass, bFail, bStat, bNotes]);
            }
            appliedCount++;
          } catch (eTb) {
            Logger.log('CREATE_TEST_BATCH error: ' + eTb);
          }
          break;

        case 'FIELD_EQUIPMENT_SWAP':
          try {
            logEvent(mut.action + ': Item ' + (mut.itemNum || '') + ' (' + (mut.gpsStamp || '') + ')', 'INFO');
            appliedCount++;
          } catch (eFld) {
            Logger.log(mut.action + ' error: ' + eFld);
          }
          break;

        case 'CLEAN_HISTORY_DUPLICATES':
          try {
            var targetSheetName = mut.sheetName || 'Gloves History';
            var sheetsToClean = [];
            if (targetSheetName.toUpperCase() === 'ALL') {
              sheetsToClean = [
                'Gloves History', 'Sleeves History', 'Blankets History', 'MACKs History',
                'HV Testers History', 'Phasing Sets History', 'AED History', 'Grounds History', 'Hot Sticks History'
              ];
            } else {
              sheetsToClean = [targetSheetName];
            }

            for (var scIdx = 0; scIdx < sheetsToClean.length; scIdx++) {
              var sName = sheetsToClean[scIdx];
              var targetSh = ss.getSheetByName(sName);
              if (!targetSh && typeof getSheetCaseInsensitive === 'function') targetSh = getSheetCaseInsensitive(sName);
              if (targetSh) {
                var cleanRes = cleanHistoryDuplicatesInSheet(targetSh, sName);
                if (cleanRes && cleanRes.removedCount > 0) {
                  sheetsModified[sName] = true;
                  Logger.log('CLEAN_HISTORY_DUPLICATES: Cleaned ' + cleanRes.removedCount + ' duplicate/future rows from ' + sName);
                }
              }
            }
            appliedCount++;
          } catch (eCln) {
            Logger.log('CLEAN_HISTORY_DUPLICATES error: ' + eCln);
            errors.push('CLEAN_HISTORY_DUPLICATES error: ' + eCln.toString());
          }
          break;

        default:
          Logger.log('applyBatchSyncMutations: Unknown mutation action ' + mut.action);
          break;
      }

    } catch (mutErr) {
      Logger.log('applyBatchSyncMutations error on mutation ' + m + ': ' + mutErr);
      errors.push('Error on mutation ' + m + ': ' + mutErr.toString());
    }
  }

  // Force spreadsheet to commit all pending writes
  try {
    SpreadsheetApp.flush();
  } catch (flushErr) {
    Logger.log('applyBatchSyncMutations SpreadsheetApp.flush error: ' + flushErr);
    var fErrStr = String(flushErr || '');
    if (fErrStr.indexOf('violates the data validation rules') !== -1) {
      try {
        var matchCell = fErrStr.match(/cell\s+([A-Z]+)(\d+)/i);
        if (matchCell) {
          var colLetter = matchCell[1];
          for (var sName in sheetsModified) {
            var sh = ss.getSheetByName(sName);
            if (sh && sh.getLastRow() > 1) {
              sh.getRange(colLetter + '2:' + colLetter + sh.getLastRow()).clearDataValidations();
            }
          }
          SpreadsheetApp.flush();
          Logger.log('Recovered from data validation error by clearing validations on column ' + colLetter);
        } else {
          errors.push('Spreadsheet flush validation error: ' + flushErr.toString());
        }
      } catch (retryFlushErr) {
        errors.push('Spreadsheet flush validation error: ' + retryFlushErr.toString());
      }
    } else {
      errors.push('Spreadsheet flush error: ' + flushErr.toString());
    }
  }

  var skipPostProcessing = options && options.skipPostProcessing === true;

  // Run crew synchronization & formatting if employee/job sheets were touched
  if (!skipPostProcessing && (sheetsModified['Employees'] || sheetsModified['Job Tracking'])) {
    try {
      if (typeof organizeAndFormatEmployeesSheet === 'function') organizeAndFormatEmployeesSheet(true);
      if (typeof syncCrews === 'function') syncCrews(true);
      if (typeof cleanupCompletedSecondaryJobNumbers === 'function') cleanupCompletedSecondaryJobNumbers(ss);
    } catch (syncErr) {
      Logger.log('applyBatchSyncMutations post-sync error: ' + syncErr);
    }
  }

  // Auto deduplicate equipment inventory sheets if modified
  if (!skipPostProcessing) {
    var invSheetNames = ['Gloves', 'Sleeves', 'Blankets', 'MACKs', 'HV Testers', 'Phasing Sets', 'AED', 'Grounds', 'Hot Sticks'];
    for (var invI = 0; invI < invSheetNames.length; invI++) {
      var invSName = invSheetNames[invI];
      if (sheetsModified[invSName]) {
        try {
          if (typeof deduplicateInventorySheet === 'function') {
            deduplicateInventorySheet(invSName);
          }
        } catch (dedupeErr) {
          Logger.log('applyBatchSyncMutations deduplicateInventorySheet error for ' + invSName + ': ' + dedupeErr);
        }
      }
    }
  }

  // Auto deduplicate and refresh formulas if Expiring Certs was modified
  if (!skipPostProcessing && (sheetsModified['Expiring Certs'] || sheetsModified['expiring_certs'])) {
    try {
      var expSheet = ss.getSheetByName('Expiring Certs');
      if (expSheet && typeof sortExpiringCertsSheet === 'function') {
        sortExpiringCertsSheet(expSheet);
      }
    } catch (expErr) {
      Logger.log('applyBatchSyncMutations auto sortExpiringCertsSheet error: ' + expErr);
    }
  }

  // Always keep Employees Status column synchronized with Location after any Employees mutation
  if (sheetsModified['Employees'] || sheetsModified['employees']) {
    try {
      if (typeof ensureEmployeeStatusColumn === 'function') {
        ensureEmployeeStatusColumn(ss);
      }
    } catch (eStatPost) {
      Logger.log('applyBatchSyncMutations post ensureEmployeeStatusColumn error: ' + eStatPost);
    }
  }

  // Auto Save & Backup on Push:
  // 1. Run targeted fast history save and location sync on modified equipment sheets
  if (!skipPostProcessing && (appliedCount > 0 || configsModified)) {
    if (sheetsModified['Employees']) {
      try {
        if (typeof syncInventoryLocations === 'function') {
          syncInventoryLocations();
        }
      } catch (locErr) {
        Logger.log('applyBatchSyncMutations auto syncInventoryLocations error: ' + locErr);
      }
    }

    if (options && options.saveHistory === true) {
      try {
        if (typeof saveHistoryFast === 'function') {
          saveHistoryFast(true, sheetsModified);
        }
      } catch (histErr) {
        Logger.log('applyBatchSyncMutations auto saveHistoryFast error: ' + histErr);
      }
    }

    // 3. Refresh backup (only if explicitly requested to prevent HTTP timeout on Google Apps Script)
    if (options && options.forceBackup === true) {
      try {
        if (typeof createBackupSnapshotFast === 'function') {
          createBackupSnapshotFast(true);
        }
      } catch (bkErr) {
        Logger.log('applyBatchSyncMutations auto createBackupSnapshotFast error: ' + bkErr);
      }
    }
  }

  // Always patch the .JSON snapshot in Google Drive whenever mutations or configs were applied
  if ((appliedCount > 0 || configsModified) && !(options && options.skipSnapshotPatch === true)) {
    try {
      if (typeof patchSyncSnapshotInDrive === 'function') {
        patchSyncSnapshotInDrive(sheetsModified, configsModified, options ? options.configs : null, options ? options.manualPicks : null);
      }
    } catch (bkErr) {
      Logger.log('applyBatchSyncMutations auto patchSyncSnapshotInDrive error: ' + bkErr);
    }
  }

  // Generate fresh snapshot ONCE (if requested for single-round-trip push)
  var snapshot = null;
  if (returnSnapshot) {
    try {
      snapshot = exportFullDatabaseSnapshot();
      if (snapshot && typeof generateAndStoreSyncSnapshot === 'function') {
        generateAndStoreSyncSnapshot(snapshot);
      }
    } catch (expErr) {
      Logger.log('applyBatchSyncMutations snapshot export error: ' + expErr);
    }
  }

  var pushEndTime = new Date().getTime();
  var durationSec = ((pushEndTime - pushStartTime) / 1000).toFixed(2);
  var telemetryData = {
    status: errors.length > 0 ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED_SUCCESSFULLY',
    startTime: new Date(pushStartTime).toISOString(),
    endTime: new Date(pushEndTime).toISOString(),
    durationSeconds: parseFloat(durationSec),
    durationText: durationSec + 's',
    mutationsCount: mutations.length,
    appliedCount: appliedCount,
    errorCount: errors.length,
    errors: errors.slice(0, 10),
    sheetsModified: Object.keys(sheetsModified)
  };

  try {
    PropertiesService.getScriptProperties().setProperty('LAST_SYNC_PUSH', JSON.stringify(telemetryData));
    if (typeof logEvent === 'function') {
      logEvent('Sync Push: ' + appliedCount + '/' + mutations.length + ' mutations applied in ' + durationSec + 's' + (errors.length > 0 ? ' (' + errors.length + ' errors)' : ''), errors.length > 0 ? 'WARNING' : 'INFO');
    }
  } catch (propErr) {
    Logger.log('Error saving push telemetry: ' + propErr);
  }

  var currentRev = parseInt(PropertiesService.getScriptProperties().getProperty('CLOUD_DB_REVISION') || '0', 10) || 0;
  return {
    status: errors.length === 0 ? 'ok' : 'error',
    success: errors.length === 0,
    appliedCount: appliedCount,
    errors: errors,
    telemetry: telemetryData,
    snapshot: snapshot,
    revision: currentRev
  };
}

// Note: Canonical Web App doGet and doPost handlers are located in Code.gs

/**
 * Executes safety email processing and returns structured results with refreshed snapshot.
 */
function executeSyncApiProcessSafetyEmails(options) {
  options = options || {};
  var daysBack = (options.daysBack !== undefined && options.daysBack !== null && !isNaN(parseInt(options.daysBack, 10)))
    ? parseInt(options.daysBack, 10)
    : 7;
  var skipPdfExtraction = options.skipPdfExtraction !== false;
  var batchSize = options.batchSize ? parseInt(options.batchSize, 10) : (skipPdfExtraction ? 20 : 1);
  if (skipPdfExtraction) {
    batchSize = Math.min(Math.max(1, batchSize), 25);
  } else {
    batchSize = 1;
  }
  var newOnlyMode = options.newOnlyMode !== false;
  var endDate = options.endDate || null;
  var reportTypeFilter = options.reportTypeFilter || 'ALL';
  var isPostProcessingStep = options.isPostProcessing === true;

  if (typeof processSafetyEmails !== 'function') {
    return { success: false, error: 'processSafetyEmails function not found in backend' };
  }

  // Clear batch state if starting fresh from UI
  if (options.resetBatch === true) {
    try {
      if (typeof clearSafetyBatchProperties === 'function') {
        clearSafetyBatchProperties();
      }
    } catch (eReset) {
      Logger.log('executeSyncApiProcessSafetyEmails reset error: ' + eReset);
    }
  }

  // If client explicitly requests the final post-processing step
  if (isPostProcessingStep) {
    var cleanupProps = PropertiesService.getScriptProperties();
    try {
      if (typeof clearSafetyBatchProperties === 'function') {
        clearSafetyBatchProperties();
      } else {
        var cKeys = cleanupProps.getKeys();
        for (var cki = 0; cki < cKeys.length; cki++) {
          if (cKeys[cki].indexOf('SAFETY_BATCH_') === 0) {
            cleanupProps.deleteProperty(cKeys[cki]);
          }
        }
      }
    } catch (eClean) {}

    // In Web API mode, dispatch full compliance recalculation and formatting to background trigger
    // with a 6-minute quota, while returning immediately to the client in < 0.5s to completely eliminate 404 proxy timeouts!
    try {
      cleanupProps.setProperty('BG_POST_PROCESS_FILTER', reportTypeFilter || 'ALL');
      ScriptApp.newTrigger('executeAsyncSafetyCompliancePostProcessing')
        .timeBased()
        .after(100)
        .create();
      Logger.log("executeSyncApiProcessSafetyEmails: Dispatched background compliance post-processing trigger");
    } catch (eTrig) {
      Logger.log("executeSyncApiProcessSafetyEmails: Background trigger dispatch error: " + eTrig);
    }

    var prev = options.prevResult || {};
    var postResult = {
      complete: true,
      earlyExit: false,
      batchNumber: prev.batchNumber || 1,
      totalBatches: prev.totalBatches || 1,
      processedThisBatch: prev.processedThisBatch || 0,
      skippedThisBatch: prev.skippedThisBatch || 0,
      uncreditedThisBatch: prev.uncreditedThisBatch || 0,
      skipReasons: prev.skipReasons || {},
      issuesThisBatch: prev.issuesThisBatch || 0,
      complianceRecordsAdded: prev.complianceRecordsAdded || 0,
      logsCreated: prev.logsCreated || { jha: 0, weekly: 0, monthly: 0 },
      totalThreads: prev.totalThreads || 0,
      threadsProcessed: prev.totalThreads || prev.threadsProcessed || 0,
      threadsRemaining: 0,
      newOnlyMode: prev.newOnlyMode !== undefined ? prev.newOnlyMode : true,
      lastProcessedDate: (typeof getLastSafetyEmailProcessedTime === 'function') ? getLastSafetyEmailProcessedTime(reportTypeFilter) : ''
    };

    // Attach recent log entries for interactive viewer & editing
    try {
      postResult.recentLogs = getRecentSafetyLogs(50);
    } catch (eLogs) {
      Logger.log('getRecentSafetyLogs error: ' + eLogs);
      postResult.recentLogs = [];
    }

    // Fast synchronous compliance recalculation for previous and current week
    // so desktop app immediately renders updated matrix with newly logged reports
    var updatedRows = [];
    try {
      if (typeof executeSyncApiRecalculateCompliance === 'function') {
        var recResult = executeSyncApiRecalculateCompliance({ targetWeek: 'both' });
        if (recResult && recResult.updatedRows && recResult.updatedRows.length > 0) {
          updatedRows = recResult.updatedRows;
        }
        if (recResult && recResult.recentLogs && recResult.recentLogs.length > 0) {
          postResult.recentLogs = recResult.recentLogs;
        }
      }
    } catch (eComp) {
      Logger.log('executeSyncApiProcessSafetyEmails fast compliance calculation error: ' + eComp);
    }

    return {
      status: 'ok',
      success: true,
      complete: true,
      result: postResult,
      updatedRows: updatedRows,
      recentLogs: postResult.recentLogs || [],
      snapshot: null
    };
  }

  var result = null;
  try {
    result = processSafetyEmails(daysBack, batchSize, newOnlyMode, skipPdfExtraction, endDate, reportTypeFilter, 15000);
  } catch (err) {
    Logger.log('executeSyncApiProcessSafetyEmails batch error: ' + err.toString());
    return {
      status: 'error',
      success: false,
      error: 'Gmail processing error: ' + err.toString() + (err.stack ? ' STACK: ' + err.stack : '')
    };
  }

  // If there are more email batches remaining, return batch status immediately so client can show progress
  if (!result.complete && !result.isPostProcessing) {
    return {
      status: 'ok',
      success: true,
      complete: false,
      isPostProcessing: false,
      result: result
    };
  }

  // If all email threads scanned and ready for post-processing:
  if (result.isPostProcessing) {
    return {
      status: 'ok',
      success: true,
      complete: false,
      isPostProcessing: true,
      result: result
    };
  }

  // If completed with no threads to process (e.g. no new emails found):
  // Return immediately without running heavy compliance recalculations or snapshots
  if (!result.totalThreads || result.totalThreads === 0) {
    Logger.log('executeSyncApiProcessSafetyEmails: No new threads to process, returning completion immediately');
    return {
      status: 'ok',
      success: true,
      complete: true,
      result: result,
      updatedRows: [],
      recentLogs: [],
      snapshot: null
    };
  }

  // If completed directly in single step with threads processed:
  // Route through isPostProcessing so compliance recalculation runs cleanly in its own HTTP request
  return {
    status: 'ok',
    success: true,
    complete: false,
    isPostProcessing: true,
    result: result
  };
}

/**
 * Extracts recent log rows from JHA Log, Weekly Safety Log, and Monthly Checklist Log
 * for interactive viewing, editing, and direct PDF viewing in the Desktop App.
 *
 * @param {number} limit - Maximum entries to fetch per sheet
 * @return {Array<Object>} List of recent log objects
 */
function getRecentSafetyLogs(limit) {
  limit = limit || 10000;
  var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return [];
  var tz = ss.getSpreadsheetTimeZone() || 'America/Denver';
  var allLogs = [];

  function fmtDate(d, withTime) {
    if (!d) return '';
    if (d instanceof Date) {
      return Utilities.formatDate(d, tz, withTime ? 'MM/dd/yyyy HH:mm' : 'MM/dd/yyyy');
    }
    return String(d);
  }

  function buildLogUrl(subject, emailId) {
    if (subject && String(subject).trim()) {
      return 'https://mail.google.com/mail/#search/' + encodeURIComponent('subject:"' + String(subject).trim() + '"');
    }
    if (emailId) {
      var baseId = String(emailId).trim().split('_')[0];
      if (baseId) return 'https://mail.google.com/mail/#all/' + baseId;
    }
    return '';
  }

  function parseLogTimestamp(d1, d2) {
    if (d1 instanceof Date && !isNaN(d1.getTime())) return d1.getTime();
    if (d2 instanceof Date && !isNaN(d2.getTime())) return d2.getTime();
    var s1 = String(d1 || '').trim();
    var s2 = String(d2 || '').trim();
    var d = typeof parseDateNoon === 'function' ? (parseDateNoon(s1) || parseDateNoon(s2)) : null;
    if (d && !isNaN(d.getTime())) return d.getTime();
    var dObj = new Date(s1 || s2);
    return isNaN(dObj.getTime()) ? 0 : dObj.getTime();
  }

  // 1. JHA Log (sorted newest-first by timestamp)
  var jhaSheet = ss.getSheetByName('JHA Log');
  if (jhaSheet && jhaSheet.getLastRow() > 1) {
    var jData = jhaSheet.getDataRange().getValues();
    var jLogs = [];
    for (var r = 1; r < jData.length; r++) {
      var row = jData[r];
      var emailId = String(row[5] || '').trim();
      var subject = String(row[4] || '').trim();
      var jobNum = String(row[2] || '').trim();
      if (!emailId && !subject && !jobNum) continue; // Skip month separator rows
      jLogs.push({
        _ts: parseLogTimestamp(row[0], row[1]),
        id: 'jha_' + (r + 1),
        sheetName: 'JHA Log',
        type: 'JHA',
        rowIndex: r + 1,
        dateReceived: fmtDate(row[0], true),
        date: fmtDate(row[1], false),
        jobNumber: jobNum,
        foreman: String(row[3] || '').trim(),
        subject: subject,
        emailId: emailId,
        gmailUrl: buildLogUrl(subject, emailId),
        source: String(row[6] || '').trim(),
        status: String(row[7] || '').trim(),
        creditedTo: String(row[8] || '').trim(),
        notes: String(row[9] || '').trim()
      });
    }
    jLogs.sort(function(a, b) { return b._ts - a._ts; });
    allLogs = allLogs.concat(jLogs.slice(0, limit));
  }

  // 2. Weekly Safety Log (sorted newest-first by timestamp)
  var weeklySheet = ss.getSheetByName('Weekly Safety Log');
  if (weeklySheet && weeklySheet.getLastRow() > 1) {
    var wData = weeklySheet.getDataRange().getValues();
    var wLogs = [];
    for (var rw = 1; rw < wData.length; rw++) {
      var wRow = wData[rw];
      var wEmailId = String(wRow[5] || '').trim();
      var wSubject = String(wRow[4] || '').trim();
      var wJob = String(wRow[2] || '').trim();
      if (!wEmailId && !wSubject && !wJob) continue; // Skip month separator rows
      wLogs.push({
        _ts: parseLogTimestamp(wRow[0], wRow[1]),
        id: 'weekly_' + (rw + 1),
        sheetName: 'Weekly Safety Log',
        type: 'Weekly Safety Meeting',
        rowIndex: rw + 1,
        dateReceived: fmtDate(wRow[0], true),
        date: fmtDate(wRow[1], false),
        jobNumber: wJob,
        foreman: String(wRow[3] || '').trim(),
        subject: wSubject,
        emailId: wEmailId,
        gmailUrl: buildLogUrl(wSubject, wEmailId),
        status: String(wRow[6] || '').trim(),
        creditedTo: String(wRow[7] || '').trim(),
        notes: String(wRow[8] || '').trim()
      });
    }
    wLogs.sort(function(a, b) { return b._ts - a._ts; });
    allLogs = allLogs.concat(wLogs.slice(0, limit));
  }

  // 3. Monthly Checklist Log (sorted newest-first by timestamp)
  var monthlySheet = ss.getSheetByName('Monthly Checklist Log');
  if (monthlySheet && monthlySheet.getLastRow() > 1) {
    var mData = monthlySheet.getDataRange().getValues();
    var mLogs = [];
    for (var rm = 1; rm < mData.length; rm++) {
      var mRow = mData[rm];
      var mEmailId = String(mRow[6] || '').trim();
      var mSubject = String(mRow[5] || '').trim();
      var mJob = String(mRow[2] || '').trim();
      if (!mEmailId && !mSubject && !mJob) continue; // Skip month separator rows
      mLogs.push({
        _ts: parseLogTimestamp(mRow[0], mRow[1]),
        id: 'monthly_' + (rm + 1),
        sheetName: 'Monthly Checklist Log',
        type: 'Monthly Checklist',
        rowIndex: rm + 1,
        dateReceived: fmtDate(mRow[0], true),
        date: fmtDate(mRow[1], false),
        jobNumber: mJob,
        foreman: String(mRow[3] || '').trim(),
        vehicleNumber: String(mRow[4] || '').trim(),
        subject: mSubject,
        emailId: mEmailId,
        gmailUrl: buildLogUrl(mSubject, mEmailId),
        status: String(mRow[7] || '').trim(),
        creditedTo: String(mRow[8] || '').trim(),
        hasEquipmentIssues: String(mRow[9] || '').trim(),
        notes: String(mRow[10] || '').trim()
      });
    }
    mLogs.sort(function(a, b) { return b._ts - a._ts; });
    allLogs = allLogs.concat(mLogs.slice(0, limit));
  }

  return allLogs;
}

/**
 * Executes a full compliance matrix recalculation and returns fresh snapshot.
 * Optimized for Web API execution to finish in ~5-8s and avoid Google edge proxy 404 timeouts.
 */
function executeSyncApiRecalculateCompliance(options) {
  options = options || {};
  var floatingAssignOpt = options.floatingAssignments;
  if (typeof floatingAssignOpt === 'string') {
    try {
      floatingAssignOpt = JSON.parse(floatingAssignOpt);
    } catch (parseErr) {
      floatingAssignOpt = null;
    }
  }
  if (floatingAssignOpt && typeof floatingAssignOpt === 'object' && typeof saveFloatingHolidayAssignments === 'function') {
    saveFloatingHolidayAssignments(floatingAssignOpt);
  }
  var targetWeek = options.targetWeek || 'both';
  var mode = String(options.mode || '').trim();
  var weekBatch = options.weekBatch || null;
  if (typeof weekBatch === 'string') {
    try {
      weekBatch = JSON.parse(weekBatch);
    } catch (eBatchParse) {
      weekBatch = null;
    }
  }
  var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
  var tz = (ss && ss.getSpreadsheetTimeZone()) || Session.getScriptTimeZone() || 'America/Denver';

  // MODE 1: Return all unique logged compliance weeks (sorted newest-first) for batched full-history recalculation
  if (mode === 'listWeeks') {
    try {
      if (typeof clearComplianceConfigCache === 'function') clearComplianceConfigCache();
      if (typeof cleanUpHeaderRowsInSafetyCompliance === 'function') cleanUpHeaderRowsInSafetyCompliance();
      var uniqueWeeksMap = (typeof getUniqueWeeksToProcess === 'function') ? getUniqueWeeksToProcess(ss, tz) : {};
      var allWeekKeys = Object.keys(uniqueWeeksMap).sort().reverse();
      return {
        status: 'ok',
        success: true,
        weeks: allWeekKeys,
        totalWeeks: allWeekKeys.length
      };
    } catch (listErr) {
      Logger.log('executeSyncApiRecalculateCompliance listWeeks error: ' + listErr);
      return {
        status: 'error',
        success: false,
        error: listErr.toString(),
        weeks: []
      };
    }
  }

  var today = new Date();
  var currentWeek = getWeekBoundaries(today);
  var previousWeek = getWeekBoundaries(new Date(currentWeek.weekStart.getTime() - 7 * 24 * 60 * 60 * 1000));
  var results = { success: true, weeksProcessed: 0, compliant: 0, missing: 0, targetWeek: targetWeek };

  var calculatedWeeks = [];

  try {
    if (typeof clearComplianceConfigCache === 'function') clearComplianceConfigCache();

    // Pre-fetch log sheets ONCE to share across calculations
    var jhaSheet = typeof getJHALogSheet === 'function' ? getJHALogSheet() : ss.getSheetByName('JHA Log');
    var cachedJhaData = (jhaSheet && jhaSheet.getLastRow() > 1) ? jhaSheet.getDataRange().getValues() : null;

    var weeklySheet = typeof getWeeklySafetyLogSheet === 'function' ? getWeeklySafetyLogSheet() : ss.getSheetByName('Weekly Safety Log');
    var cachedWeeklyData = (weeklySheet && weeklySheet.getLastRow() > 1) ? weeklySheet.getDataRange().getValues() : null;

    var monthlySheet = typeof getMonthlyChecklistLogSheet === 'function' ? getMonthlyChecklistLogSheet() : ss.getSheetByName('Monthly Checklist Log');
    var cachedMonthlyData = (monthlySheet && monthlySheet.getLastRow() > 1) ? monthlySheet.getDataRange().getValues() : null;

    var scSheet = ss.getSheetByName(typeof SAFETY_COMPLIANCE_SHEET_NAME !== 'undefined' ? SAFETY_COMPLIANCE_SHEET_NAME : 'Safety Compliance');
    if (!scSheet && typeof setupSafetyComplianceSheet === 'function') {
      scSheet = setupSafetyComplianceSheet();
    }
    var inMemorySheetData = (scSheet && scSheet.getLastRow() >= 1) ? scSheet.getDataRange().getValues() : [[
      "Week Start", "Job Number", "Foreman",
      "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat",
      "Weekly Meeting", "Monthly Checklist", "Status", "Updated"
    ]];

    var commonOptions = {
      ignoreResolved: true,
      isWebApi: true,
      cachedJhaData: cachedJhaData,
      cachedWeeklyData: cachedWeeklyData,
      cachedMonthlyData: cachedMonthlyData,
      cachedComplianceData: inMemorySheetData,
      inMemorySheetData: inMemorySheetData,
      deferWrite: true
    };

    if (typeof calculateComplianceFromLogs === 'function' && typeof updateComplianceSheetFromLogs === 'function') {
      // MODE 2: Batched full-history recalculation for an explicit array of yyyy-MM-dd week keys
      if (Array.isArray(weekBatch) && weekBatch.length > 0) {
        results.targetWeek = 'batch';
        for (var bi = 0; bi < weekBatch.length; bi++) {
          var wkKey = String(weekBatch[bi] || '').trim();
          if (!wkKey) continue;
          var wkStartDate = (typeof parseDateNoon === 'function') ? parseDateNoon(wkKey) : new Date(wkKey + 'T12:00:00');
          if (!wkStartDate || isNaN(wkStartDate.getTime())) continue;

          var wkData = calculateComplianceFromLogs(wkStartDate, commonOptions);
          if (wkData) {
            updateComplianceSheetFromLogs(wkData, commonOptions);
            calculatedWeeks.push(wkData);
            results.weeksProcessed++;
            results.compliant += wkData.compliantCount || 0;
            results.missing += wkData.missingCount || 0;
          }
        }
      } else {
        // MODE 3: Standard recalculation (previous, current, both, or custom date)
        if (targetWeek === 'previous' || targetWeek === 'both' || targetWeek === 'all') {
          var prevData = calculateComplianceFromLogs(previousWeek.weekStart, commonOptions);
          if (prevData) {
            updateComplianceSheetFromLogs(prevData, commonOptions);
            calculatedWeeks.push(prevData);
            results.weeksProcessed++;
            results.compliant += prevData.compliantCount || 0;
            results.missing += prevData.missingCount || 0;
          }
        }

        if (targetWeek === 'current' || targetWeek === 'both' || targetWeek === 'all') {
          var currData = calculateComplianceFromLogs(currentWeek.weekStart, commonOptions);
          if (currData) {
            updateComplianceSheetFromLogs(currData, commonOptions);
            calculatedWeeks.push(currData);
            results.weeksProcessed++;
            results.compliant += currData.compliantCount || 0;
            results.missing += currData.missingCount || 0;
          }
        }

        if (targetWeek !== 'current' && targetWeek !== 'previous' && targetWeek !== 'both' && targetWeek !== 'all') {
          var parsedCustom = new Date(targetWeek);
          if (!isNaN(parsedCustom.getTime())) {
            var customWeek = getWeekBoundaries(parsedCustom);
            var customData = calculateComplianceFromLogs(customWeek.weekStart, commonOptions);
            if (customData) {
              updateComplianceSheetFromLogs(customData, commonOptions);
              calculatedWeeks.push(customData);
              results.weeksProcessed++;
              results.compliant += customData.compliantCount || 0;
              results.missing += customData.missingCount || 0;
            }
          }
        }
      }

      // Write all modified rows back to Safety Compliance sheet in ONE single batch RPC
      if (calculatedWeeks.length > 0 && scSheet && inMemorySheetData.length > 0) {
        var oldRowCount = scSheet.getLastRow();
        scSheet.getRange(1, 1, inMemorySheetData.length, 14).setValues(inMemorySheetData);
        if (oldRowCount > inMemorySheetData.length) {
          scSheet.getRange(inMemorySheetData.length + 1, 1, oldRowCount - inMemorySheetData.length, 14).clearContent();
        }
        SpreadsheetApp.flush();
      }
    }
  } catch (err) {
    Logger.log('executeSyncApiRecalculateCompliance error: ' + err);
    results.success = false;
    results.error = err.toString();
  }

  // Collect lean updatedRows to return immediately to the desktop app.
  var updatedRows = [];
  function addComplianceWeekToUpdatedRows(complianceData) {
    if (!complianceData || !complianceData.crews) return;
    try {
      var wStart = complianceData.weekStart;
      var wStartSafe = new Date(wStart);
      wStartSafe.setHours(12, 0, 0, 0);
      var wStartStr = Utilities.formatDate(wStartSafe, tz, 'MM/dd/yyyy');
      var nowStr = Utilities.formatDate(new Date(), tz, 'MM/dd/yyyy HH:mm');

      for (var crewJob in complianceData.crews) {
        var crew = complianceData.crews[crewJob];
        var days = crew.days || {};
        updatedRows.push({
          'Week Start': wStartStr,
          'Job Number': crewJob,
          'Foreman': crew.foreman || '',
          'Sun': days['Sun'] || 'N/A',
          'Mon': days['Mon'] || '\u23F3',
          'Tue': days['Tue'] || '\u23F3',
          'Wed': days['Wed'] || '\u23F3',
          'Thu': days['Thu'] || '\u23F3',
          'Fri': days['Fri'] || '\u23F3',
          'Sat': days['Sat'] || 'N/A',
          'Weekly Meeting': crew.weeklyMeetingStatus || '\u23F3',
          'Monthly Checklist': crew.monthlyChecklistStatus || '\u23F3',
          'Status': crew.status || 'Pending',
          'Updated': nowStr
        });
      }
    } catch (eRows) {
      Logger.log('addComplianceWeekToUpdatedRows error: ' + eRows);
    }
  }

  for (var cwIdx = 0; cwIdx < calculatedWeeks.length; cwIdx++) {
    addComplianceWeekToUpdatedRows(calculatedWeeks[cwIdx]);
  }

  // Only patch the Drive snapshot and schedule async post-processing on single calls or final batch
  var isIntermediateBatch = Array.isArray(weekBatch) && options.isFinalBatch === false;
  if (!isIntermediateBatch) {
    try {
      if (typeof patchSyncSnapshotInDrive === 'function') {
        patchSyncSnapshotInDrive({
          'JHA Log': true,
          'Weekly Safety Log': true,
          'Monthly Checklist Log': true,
          'Incident Reports': true,
          'Safety Compliance': true
        }, false);
      }
    } catch (ePatchLogs) {
      Logger.log('executeSyncApiRecalculateCompliance patchSyncSnapshotInDrive warning: ' + ePatchLogs);
    }

    // For final batch of all-weeks recalc, also trigger background formatting + tooltip refresh
    if (Array.isArray(weekBatch) && options.isFinalBatch === true) {
      try {
        ScriptApp.newTrigger('executeAsyncRecalculateCompliancePostProcessing')
          .timeBased()
          .after(1500)
          .create();
      } catch (ePostTrig) {
        Logger.log('executeSyncApiRecalculateCompliance post-processing trigger warning: ' + ePostTrig);
      }
    }
  }

  return {
    status: results.success ? 'ok' : 'error',
    success: results.success,
    error: results.error || null,
    result: results,
    updatedRows: updatedRows,
    recentLogs: (!isIntermediateBatch && typeof getRecentSafetyLogs === 'function') ? getRecentSafetyLogs(100) : [],
    snapshot: null
  };
}

/**
 * Background worker to run formatting and auto-cleanup after recalculation.
 */
function executeAsyncRecalculateCompliancePostProcessing() {
  try {
    var triggers = ScriptApp.getProjectTriggers();
    for (var i = 0; i < triggers.length; i++) {
      if (triggers[i].getHandlerFunction() === 'executeAsyncRecalculateCompliancePostProcessing') {
        ScriptApp.deleteTrigger(triggers[i]);
      }
    }
  } catch (eTrig) {}

  var lock = LockService.getDocumentLock();
  try {
    lock.waitLock(10000);
    if (typeof formatComplianceSheetByWeek === 'function') {
      formatComplianceSheetByWeek();
    }
    if (typeof autoComplianceCleanup === 'function') {
      autoComplianceCleanup(true);
    }
    if (typeof refreshSafetyComplianceTooltips === 'function') {
      refreshSafetyComplianceTooltips();
    }
  } catch (e) {
    Logger.log('executeAsyncRecalculateCompliancePostProcessing error: ' + e);
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/**
 * Retrieves the base64-encoded PDF binary of a safety email attachment directly by email ID or subject.
 * Enables the Tauri Desktop App to display the attached PDF document directly in an embedded viewer.
 *
 * @param {string} emailId - Gmail message ID (supports composite IDs like "19cb..._0")
 * @param {string} subject - Email subject for fallback lookup
 * @return {Object} { success: boolean, filename: string, base64: string, sizeBytes: number, contentType: string }
 */
function getSafetyEmailPdf(emailId, subject) {
  try {
    var message = null;
    if (emailId) {
      var baseId = String(emailId).trim().split('_')[0];
      try {
        message = GmailApp.getMessageById(baseId);
      } catch (e) {
        Logger.log('getSafetyEmailPdf: Could not find message by ID ' + baseId + ': ' + e);
      }

      // If message ID failed, check if baseId was a thread ID
      if (!message) {
        try {
          var thread = GmailApp.getThreadById(baseId);
          if (thread) {
            var tmsgs = thread.getMessages();
            if (tmsgs && tmsgs.length > 0) {
              message = tmsgs[tmsgs.length - 1];
            }
          }
        } catch (tErr) {
          Logger.log('getSafetyEmailPdf: Could not find thread by ID ' + baseId + ': ' + tErr);
        }
      }
    }

    if (!message && subject && String(subject).trim()) {
      try {
        var cleanSubj = String(subject).trim().replace(/["']/g, ' ').replace(/\s+/g, ' ');
        var threads = GmailApp.search('subject:"' + cleanSubj + '"', 0, 1);
        if (!threads || threads.length === 0) {
          threads = GmailApp.search('subject:' + cleanSubj, 0, 1);
        }
        if (threads && threads.length > 0) {
          var msgs = threads[0].getMessages();
          message = msgs[msgs.length - 1];
        }
      } catch (searchErr) {
        Logger.log('getSafetyEmailPdf search error: ' + searchErr);
      }
    }

    if (!message) {
      return { success: false, error: 'Email message not found in Gmail' };
    }

    var attachments = message.getAttachments();
    var pdfAttachment = null;

    for (var i = 0; i < attachments.length; i++) {
      var att = attachments[i];
      var name = att.getName().toLowerCase();
      var cType = att.getContentType();
      if (cType === 'application/pdf' || name.endsWith('.pdf')) {
        pdfAttachment = att;
        break;
      }
    }

    if (!pdfAttachment && attachments.length > 0) {
      pdfAttachment = attachments[0];
    }

    if (!pdfAttachment) {
      return { success: false, error: 'No PDF attachment found in this email' };
    }

    var bytes = pdfAttachment.getBytes();
    var base64 = Utilities.base64Encode(bytes);
    var filename = pdfAttachment.getName();
    var contentType = pdfAttachment.getContentType() || 'application/pdf';
    if (filename && filename.toLowerCase().endsWith('.pdf')) {
      contentType = 'application/pdf';
    }

    return {
      success: true,
      filename: filename,
      sizeBytes: bytes.length,
      contentType: contentType,
      base64: base64
    };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

/**
 * Menu item to manually export/update the offline sync snapshot.
 * Displays a direct 1-click download button and updates Google Drive.
 */
function menuExportSyncSnapshot() {
  var ui = SpreadsheetApp.getUi();
  try {
    var snapshot = exportFullDatabaseSnapshot();
    var jsonStr = JSON.stringify(snapshot);

    // Save to Google Drive in the background (wrapped so quota errors don't block the direct download)
    try {
      if (typeof generateAndStoreSyncSnapshot === 'function') {
        generateAndStoreSyncSnapshot(snapshot);
      }
    } catch (dErr) {
      Logger.log('menuExportSyncSnapshot: Drive save warning: ' + dErr);
    }

    var base64Json = Utilities.base64Encode(Utilities.newBlob(jsonStr).getBytes());
    var htmlContent = [
      '<!DOCTYPE html>',
      '<html>',
      '<head>',
      '  <style>',
      '    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 20px; background: #0f172a; color: #f8fafc; text-align: center; margin: 0; }',
      '    .btn { background: linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%); color: white; border: none; padding: 12px 24px; border-radius: 8px; font-weight: 700; font-size: 14px; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; gap: 8px; box-shadow: 0 4px 12px rgba(59,130,246,0.3); margin: 16px 0; width: 85%; }',
      '    .btn:hover { background: #2563eb; }',
      '    .info-box { background: rgba(59,130,246,0.1); border: 1px solid rgba(59,130,246,0.3); border-radius: 8px; padding: 12px 14px; font-size: 12px; color: #94a3b8; text-align: left; line-height: 1.5; margin-top: 10px; }',
      '  </style>',
      '</head>',
      '<body>',
      '  <div style="font-size: 32px; margin-bottom: 6px;">💾</div>',
      '  <h3 style="margin: 0 0 6px 0; font-size: 17px; color: #34d399;">Snapshot Generated Successfully!</h3>',
      '  <p style="font-size: 12px; color: #94a3b8; margin: 0;">Size: ' + (jsonStr.length / 1024).toFixed(1) + ' KB | ' + (snapshot.tables ? Object.keys(snapshot.tables).length : 0) + ' Tables</p>',
      '  <a id="dl-link" class="btn" href="data:application/json;base64,' + base64Json + '" download="SafetyAssistant_Sync_Snapshot.json">📥 Download Snapshot File</a>',
      '  <div class="info-box">',
      '    <strong>📱 How to load onto your iPad / Phone:</strong><br>',
      '    1. Click <strong>Download Snapshot File</strong> above to save it to your computer.<br>',
      '    2. AirDrop, email, or save the downloaded file to your iPad/iPhone.<br>',
      '    3. Open the Safety Assistant app on your tablet, tap <strong>📁 Import Snapshot</strong>, and pick the file.',
      '  </div>',
      '  <div style="margin-top: 14px;">',
      '    <button style="background: transparent; border: 1px solid #475569; color: #94a3b8; padding: 6px 16px; border-radius: 6px; cursor: pointer; font-size: 12px;" onclick="google.script.host.close()">Close</button>',
      '  </div>',
      '</body>',
      '</html>'
    ].join('\n');

    var htmlOutput = HtmlService.createHtmlOutput(htmlContent)
      .setWidth(450)
      .setHeight(340);
    ui.showModalDialog(htmlOutput, 'Offline Snapshot Ready');

  } catch (e) {
    ui.alert('❌ Error', 'Error creating sync snapshot: ' + e.toString(), ui.ButtonSet.OK);
  }
}

/**
 * Automatically cleans duplicate, redundant, and future-dated history rows
 * in an equipment history sheet (e.g. 'Gloves History', 'HV Testers History', etc.).
 *
 * @param {Sheet} sheet - Google Spreadsheet sheet object
 * @param {string} [sheetName] - Name of sheet
 * @return {{ removedCount: number, originalCount: number, cleanCount: number }}
 */
function cleanHistoryDuplicatesInSheet(sheet, sheetName) {
  if (!sheet) return { removedCount: 0, originalCount: 0, cleanCount: 0 };
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 1) return { removedCount: 0, originalCount: 0, cleanCount: 0 };

  var data = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = data[0];

  var itemColIdx = -1;
  var dateColIdx = -1;
  var assignedColIdx = -1;
  var locColIdx = -1;
  var notesColIdx = -1;

  for (var c = 0; c < headers.length; c++) {
    var h = String(headers[c] || '').toLowerCase().trim();
    if (/^(item(\s*#)?|serial(\s*#)?|glove|sleeve|blanket|mack|hv\s*tester|phasing|model)/i.test(h) && itemColIdx === -1) itemColIdx = c;
    if (/^(date(\s*assigned)?|action\s*date|^date$)/i.test(h) && dateColIdx === -1) dateColIdx = c;
    if (/^(assigned\s*to|employee(\s*name)?|employee|holder)/i.test(h) && assignedColIdx === -1) assignedColIdx = c;
    if (/^location$/i.test(h) && locColIdx === -1) locColIdx = c;
    if (/^(notes?|comment)/i.test(h) && notesColIdx === -1) notesColIdx = c;
  }

  if (itemColIdx === -1 || dateColIdx === -1) {
    Logger.log('cleanHistoryDuplicatesInSheet: Missing itemColIdx or dateColIdx in ' + sheet.getName());
    return { removedCount: 0, originalCount: lastRow - 1, cleanCount: lastRow - 1 };
  }

  function normDateStr(val) {
    if (!val) return '';
    if (val instanceof Date) {
      var m = val.getMonth() + 1;
      var d = val.getDate();
      var y = val.getFullYear();
      return y + '-' + (m < 10 ? '0' + m : m) + '-' + (d < 10 ? '0' + d : d);
    }
    var s = String(val).trim();
    if (s.indexOf('/') !== -1) {
      var parts = s.split('/');
      if (parts.length === 3) {
        var pm = parts[0].length === 1 ? '0' + parts[0] : parts[0];
        var pd = parts[1].length === 1 ? '0' + parts[1] : parts[1];
        var py = parts[2];
        var pyNum = parseInt(py, 10);
        if (pyNum > 2100 && pyNum >= 20200 && pyNum <= 20300) py = String(Math.floor(pyNum / 10));
        else if (pyNum === 2032) py = '2022';
        else if (py.length === 2) py = '20' + py;
        return py + '-' + pm + '-' + pd;
      }
    } else if (s.indexOf('-') !== -1) {
      var parts2 = s.split('-');
      if (parts2.length === 3) {
        var py2 = parts2[0];
        var py2Num = parseInt(py2, 10);
        if (py2Num > 2100 && py2Num >= 20200 && py2Num <= 20300) py2 = String(Math.floor(py2Num / 10));
        else if (py2Num === 2032) py2 = '2022';
        return py2 + '-' + (parts2[1].length === 1 ? '0' + parts2[1] : parts2[1]) + '-' + (parts2[2].length === 1 ? '0' + parts2[2] : parts2[2]);
      }
    }
    return s;
  }

  function normItem(val) {
    var s = String(val === undefined || val === null ? '' : val).trim();
    if (/^\d+$/.test(s)) return String(parseInt(s, 10));
    return s.toLowerCase();
  }

  function parseRowTime(val) {
    if (!val) return 0;
    if (val instanceof Date) return val.getTime();
    var s = String(val).trim();
    if (s.indexOf('/') !== -1) {
      var parts = s.split('/');
      if (parts.length === 3) {
        var m = parseInt(parts[0], 10) - 1;
        var d = parseInt(parts[1], 10);
        var y = parseInt(parts[2], 10);
        if (y > 2100 && y >= 20200 && y <= 20300) y = Math.floor(y / 10);
        else if (y === 2032) y = 2022;
        else if (y < 100) y = y < 50 ? 2000 + y : 1900 + y;
        var dt = new Date(y, m, d, 12, 0, 0);
        return isNaN(dt.getTime()) ? 0 : dt.getTime();
      }
    }
    var dt2 = new Date(s);
    return isNaN(dt2.getTime()) ? 0 : dt2.getTime();
  }

  var nowBuffer = new Date().getTime() + 86400000; // 1 day buffer for timezones
  var seenGroups = {};
  var pass1Rows = [];
  var removedCount = 0;

  for (var r = 1; r < data.length; r++) {
    var row = data[r];
    var itemRaw = row[itemColIdx];
    var itemNorm = normItem(itemRaw);
    if (!itemNorm) continue; // skip completely empty rows

    var dateVal = row[dateColIdx];
    var rowTime = parseRowTime(dateVal);

    // 1. Purge future dates (e.g. 10/29/2026 In Testing)
    if (rowTime > nowBuffer) {
      removedCount++;
      continue;
    }

    // Repair year typo in cell if detected
    var dateStr = String(dateVal || '');
    if (dateStr.indexOf('20026') !== -1 || dateStr.indexOf('2032') !== -1) {
      row[dateColIdx] = dateStr.replace('20026', '2026').replace('2032', '2022');
    }

    var dateNorm = normDateStr(row[dateColIdx]);
    var assignedRaw = assignedColIdx !== -1 ? String(row[assignedColIdx] || '').trim().toLowerCase() : '';
    var dedupKey = itemNorm + '::' + dateNorm + '::' + assignedRaw;

    if (seenGroups[dedupKey]) {
      removedCount++;
      var master = seenGroups[dedupKey];

      // Merge Notes
      if (notesColIdx !== -1) {
        var mNotes = String(master[notesColIdx] || '').trim();
        var dNotes = String(row[notesColIdx] || '').trim();
        if (!mNotes && dNotes) {
          master[notesColIdx] = dNotes;
        } else if (mNotes && dNotes && mNotes.toLowerCase() !== dNotes.toLowerCase()) {
          if (mNotes.toLowerCase().indexOf(dNotes.toLowerCase()) === -1) {
            master[notesColIdx] = mNotes + ' | ' + dNotes;
          }
        }
      }

      // Merge Location
      if (locColIdx !== -1) {
        var mLoc = String(master[locColIdx] || '').trim();
        var dLoc = String(row[locColIdx] || '').trim();
        if ((!mLoc || mLoc.toLowerCase() === 'helena') && dLoc && dLoc.toLowerCase() !== 'helena') {
          master[locColIdx] = dLoc;
        }
      }
    } else {
      seenGroups[dedupKey] = row;
      pass1Rows.push(row);
    }
  }

  // 2. Consecutive same-holder collapse
  var statePrecedence = {
    'new_purchase': 1, 'new': 1,
    'on shelf': 2, 'shelf': 2, 'storage': 2, 'in stock': 2,
    'packed for delivery': 3,
    'field': 4,
    'packed for testing': 5,
    'in testing': 6, 'testing': 6,
    'lost': 7,
    'failed rubber': 8, 'destroyed': 8
  };

  function getRank(assigned) {
    var a = String(assigned || '').toLowerCase().trim();
    if (statePrecedence[a] !== undefined) return statePrecedence[a];
    if (a.indexOf('fail') !== -1 || a.indexOf('destroy') !== -1) return 8;
    if (a.indexOf('lost') !== -1) return 7;
    if (a.indexOf('test') !== -1) return 6;
    if (a.indexOf('packed') !== -1 && a.indexOf('test') !== -1) return 5;
    if (a.indexOf('packed') !== -1 && a.indexOf('deliv') !== -1) return 3;
    if (a.indexOf('shelf') !== -1 || a.indexOf('stock') !== -1 || a.indexOf('stor') !== -1) return 2;
    return 4; // Field assignment
  }

  var itemGroups = {};
  for (var i = 0; i < pass1Rows.length; i++) {
    var pRow = pass1Rows[i];
    var itNorm = normItem(pRow[itemColIdx]);
    if (!itemGroups[itNorm]) itemGroups[itNorm] = [];
    itemGroups[itNorm].push(pRow);
  }

  var finalCleanRows = [];
  var itemKeys = Object.keys(itemGroups);
  for (var k = 0; k < itemKeys.length; k++) {
    var gRows = itemGroups[itemKeys[k]];
    if (gRows.length <= 1) {
      for (var gr = 0; gr < gRows.length; gr++) finalCleanRows.push(gRows[gr]);
      continue;
    }

    // 1. Identify dates where active employee field assignments exist
    var empAssignmentDates = {};
    for (var er = 0; er < gRows.length; er++) {
      var aVal = assignedColIdx !== -1 ? gRows[er][assignedColIdx] : '';
      if (getRank(aVal) === 4) {
        var dStr = normDateStr(gRows[er][dateColIdx]);
        if (dStr) empAssignmentDates[dStr] = true;
      }
    }

    // 2. Discard 0-day intermediate shelf records on dates where employee assignment occurred
    var noInter = [];
    for (var nr = 0; nr < gRows.length; nr++) {
      if (nr === 0) {
        noInter.push(gRows[nr]);
        continue;
      }
      var aVal2 = assignedColIdx !== -1 ? gRows[nr][assignedColIdx] : '';
      if (getRank(aVal2) === 2) {
        var dStr2 = normDateStr(gRows[nr][dateColIdx]);
        if (dStr2 && empAssignmentDates[dStr2]) {
          removedCount++;
          continue;
        }
      }
      noInter.push(gRows[nr]);
    }

    // 3. Sort chronologically
    noInter.sort(function(a, b) {
      var tA = parseRowTime(a[dateColIdx]);
      var tB = parseRowTime(b[dateColIdx]);
      if (tA !== tB) return tA - tB;
      var aValA = assignedColIdx !== -1 ? a[assignedColIdx] : '';
      var aValB = assignedColIdx !== -1 ? b[assignedColIdx] : '';
      return getRank(aValA) - getRank(aValB);
    });

    // 4. Consecutive same-holder collapse
    var collapsed = [];
    for (var g = 0; g < noInter.length; g++) {
      var cur = noInter[g];
      var curAssigned = assignedColIdx !== -1 ? String(cur[assignedColIdx] || '').trim().toLowerCase() : '';

      if (collapsed.length > 0) {
        var prev = collapsed[collapsed.length - 1];
        var prevAssigned = assignedColIdx !== -1 ? String(prev[assignedColIdx] || '').trim().toLowerCase() : '';
        var prevRank = getRank(prevAssigned);
        var curRank = getRank(curAssigned);

        var isSameHolder = curAssigned && prevAssigned && curAssigned === prevAssigned;
        var isBothShelf = prevRank === 2 && curRank === 2;

        if (isSameHolder || isBothShelf) {
          removedCount++;
          // Update prev to the later date
          var curDate = cur[dateColIdx];
          if (curDate) prev[dateColIdx] = curDate;

          // Merge notes
          if (notesColIdx !== -1) {
            var pNotes = String(prev[notesColIdx] || '').trim();
            var cNotes = String(cur[notesColIdx] || '').trim();
            if (!pNotes && cNotes) {
              prev[notesColIdx] = cNotes;
            } else if (pNotes && cNotes && pNotes.toLowerCase().indexOf(cNotes.toLowerCase()) === -1) {
              prev[notesColIdx] = pNotes + ' | ' + cNotes;
            }
          }

          // Merge location
          if (locColIdx !== -1) {
            var pLoc = String(prev[locColIdx] || '').trim();
            var cLoc = String(cur[locColIdx] || '').trim();
            if ((!pLoc || pLoc.toLowerCase() === 'helena') && cLoc && cLoc.toLowerCase() !== 'helena') {
              prev[locColIdx] = cLoc;
            }
          }
          continue; // Collapsed!
        }
      }
      collapsed.push(cur);
    }

    for (var cIdx = 0; cIdx < collapsed.length; cIdx++) {
      finalCleanRows.push(collapsed[cIdx]);
    }
  }

  // If duplicate/future rows were removed, write back to Google Sheets!
  if (removedCount > 0) {
    var outGrid = [headers];
    for (var f = 0; f < finalCleanRows.length; f++) {
      outGrid.push(finalCleanRows[f]);
    }

    // Clear old data and write clean grid
    sheet.clearContents();
    sheet.getRange(1, 1, outGrid.length, outGrid[0].length).setValues(outGrid);
    Logger.log('cleanHistoryDuplicatesInSheet: Cleaned ' + removedCount + ' rows from ' + sheet.getName() + '. Final row count: ' + outGrid.length);
  }

  return {
    removedCount: removedCount,
    originalCount: data.length - 1,
    cleanCount: finalCleanRows.length
  };
}

/**
 * Server-side function to clean all equipment history sheets in Google Sheets,
 * and update the Google Drive offline sync snapshot.
 */
function cleanAllEquipmentHistoryDuplicatesServer() {
  var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
  var sheets = [
    'Gloves History', 'Sleeves History', 'Blankets History', 'MACKs History',
    'HV Testers History', 'Phasing Sets History', 'AED History', 'Grounds History', 'Hot Sticks History'
  ];
  var totalCleaned = 0;
  var sheetsMod = {};
  var breakdown = {};

  for (var i = 0; i < sheets.length; i++) {
    var sName = sheets[i];
    var sh = ss.getSheetByName(sName);
    if (!sh && typeof getSheetCaseInsensitive === 'function') sh = getSheetCaseInsensitive(sName);
    if (sh) {
      var res = cleanHistoryDuplicatesInSheet(sh, sName);
      if (res && res.removedCount > 0) {
        totalCleaned += res.removedCount;
        sheetsMod[sName] = true;
        breakdown[sName] = res.removedCount;
      }
    }
  }

  if (totalCleaned > 0) {
    try {
      if (typeof patchSyncSnapshotInDrive === 'function') {
        patchSyncSnapshotInDrive(sheetsMod);
      }
    } catch (pErr) {
      Logger.log('cleanAllEquipmentHistoryDuplicatesServer patch error: ' + pErr);
    }
  }

  return {
    success: true,
    totalCleaned: totalCleaned,
    breakdown: breakdown,
    sheetsModified: Object.keys(sheetsMod)
  };
}

/**
 * Retrieves PDF and/or image attachments for a safety Incident Report email.
 * Supports on-demand extraction so clients can request just the PDF, a list of photo metadata,
 * or an individual photo by index.
 *
 * @param {string} emailId - Gmail Message ID or Thread ID
 * @param {string} [subject] - Email Subject fallback
 * @param {Object} [options] - { photoIndex: number, includePhotos: boolean }
 * @return {Object} Attachment payload
 */
function getIncidentEmailAttachments(emailId, subject, options) {
  try {
    options = options || {};
    var message = null;
    if (emailId) {
      var baseId = String(emailId).trim().split('_')[0];
      try {
        message = GmailApp.getMessageById(baseId);
      } catch (e) {
        Logger.log('getIncidentEmailAttachments: Could not find message by ID ' + baseId + ': ' + e);
      }

      if (!message) {
        try {
          var thread = GmailApp.getThreadById(baseId);
          if (thread) {
            var tmsgs = thread.getMessages();
            if (tmsgs && tmsgs.length > 0) {
              message = tmsgs[tmsgs.length - 1];
            }
          }
        } catch (tErr) {
          Logger.log('getIncidentEmailAttachments: Could not find thread by ID ' + baseId + ': ' + tErr);
        }
      }
    }

    if (!message && subject && String(subject).trim()) {
      try {
        var cleanSubj = String(subject).trim().replace(/["']/g, ' ').replace(/\s+/g, ' ');
        var threads = GmailApp.search('subject:"' + cleanSubj + '"', 0, 1);
        if (!threads || threads.length === 0) {
          threads = GmailApp.search('subject:' + cleanSubj, 0, 1);
        }
        if (threads && threads.length > 0) {
          var msgs = threads[0].getMessages();
          message = msgs[msgs.length - 1];
        }
      } catch (searchErr) {
        Logger.log('getIncidentEmailAttachments search error: ' + searchErr);
      }
    }

    if (!message) {
      return { success: false, error: 'Email message not found in Gmail' };
    }

    // Collect all related messages/revisions across the thread and matching subjects
    var allCandidateMsgs = [];
    var seenMsgIds = {};

    function addCandidateMsg(m) {
      if (!m) return;
      var mid = m.getId();
      if (!seenMsgIds[mid]) {
        seenMsgIds[mid] = true;
        allCandidateMsgs.push(m);
      }
    }

    addCandidateMsg(message);

    // 1. Check thread messages
    try {
      var th = message.getThread();
      if (th) {
        var tmsgs = th.getMessages();
        for (var tm = 0; tm < tmsgs.length; tm++) {
          addCandidateMsg(tmsgs[tm]);
        }
      }
    } catch (eThread) {}

    // 2. Search Gmail for related messages if subject has base employee or if thread only had 1 message
    var currentSubj = message.getSubject() || subject || '';
    var baseSubj = currentSubj.replace(/\s*\((?:Modified|Rev|Revision)[^)]*\)/gi, '').trim();
    var empSubjectMatch = baseSubj.match(/Incident Report\s+([^(\-]+?)(?:\s*\(|\s*-|$)/i);
    var empToken = empSubjectMatch ? empSubjectMatch[1].trim() : '';

    if (baseSubj && baseSubj.length > 5) {
      try {
        var relatedQueries = [
          'from:mptablets@mountainpower.com subject:"' + baseSubj + '"',
          'from:mptablets@mountainpower.com subject:"' + baseSubj.replace(/"/g, '') + '"'
        ];
        if (empToken && empToken.length > 3) {
          var primaryEmp = empToken.split(/[.,&/]/)[0].trim();
          if (primaryEmp.length > 3) {
            relatedQueries.push('from:mptablets@mountainpower.com subject:"Incident Report" "' + primaryEmp + '"');
          }
        }

        for (var rq = 0; rq < relatedQueries.length; rq++) {
          var relThreads = GmailApp.search(relatedQueries[rq], 0, 8);
          if (relThreads && relThreads.length > 0) {
            for (var rt = 0; rt < relThreads.length; rt++) {
              var rtMsgs = relThreads[rt].getMessages();
              for (var rm = 0; rm < rtMsgs.length; rm++) {
                var rMsg = rtMsgs[rm];
                var rSubj = rMsg.getSubject() || '';
                if (rSubj.toLowerCase().indexOf('incident report') !== -1 || rSubj.toLowerCase().indexOf('incident') !== -1) {
                  var rBase = rSubj.replace(/\s*\((?:Modified|Rev|Revision)[^)]*\)/gi, '').trim().toLowerCase();
                  if (rBase === baseSubj.toLowerCase() || (primaryEmp && rSubj.toLowerCase().indexOf(primaryEmp.toLowerCase()) !== -1)) {
                    addCandidateMsg(rMsg);
                  }
                }
              }
            }
          }
          if (allCandidateMsgs.length > 1) break;
        }
      } catch (eSearch) {
        Logger.log('getIncidentEmailAttachments search related error: ' + eSearch);
      }
    }

    // Inspect each candidate for PDF and photo attachments
    var revisionEntries = [];
    for (var mi = 0; mi < allCandidateMsgs.length; mi++) {
      var candidate = allCandidateMsgs[mi];
      var cAtts = candidate.getAttachments();
      var cPdf = null;
      var cPhotos = [];
      for (var ca = 0; ca < cAtts.length; ca++) {
        var attItem = cAtts[ca];
        var attName = attItem.getName().toLowerCase();
        var attType = (attItem.getContentType() || '').toLowerCase();
        if (attType === 'application/pdf' || attName.endsWith('.pdf')) {
          if (!cPdf) cPdf = attItem;
        } else if (attType.indexOf('image/') !== -1 || attName.endsWith('.jpg') || attName.endsWith('.jpeg') || attName.endsWith('.png')) {
          cPhotos.push(attItem);
        }
      }
      if (cPdf) {
        revisionEntries.push({
          msg: candidate,
          pdf: cPdf,
          photoAttachments: cPhotos,
          photoCount: cPhotos.length,
          dateReceived: candidate.getDate()
        });
      }
    }

    // Sort chronologically (oldest = Original, latest = Modified-N)
    revisionEntries.sort(function(a, b) {
      return a.dateReceived.getTime() - b.dateReceived.getTime();
    });

    var revisions = [];
    for (var rIdx = 0; rIdx < revisionEntries.length; rIdx++) {
      var entry = revisionEntries[rIdx];
      var eSubj = entry.msg.getSubject() || '';
      var modTagMatch = eSubj.match(/\((Modified(?:-\d+)?)\)/i);
      var rLabel = modTagMatch ? modTagMatch[1] : (eSubj.toLowerCase().indexOf('modified') !== -1 ? 'Modified' : '');
      if (!rLabel) {
        rLabel = (rIdx === 0 && revisionEntries.length > 1) ? 'Original' : ((rIdx === 0) ? 'Original' : ('Modified-' + rIdx));
      }

      revisions.push({
        revision: rIdx,
        label: rLabel,
        emailId: entry.msg.getId(),
        subject: eSubj,
        dateReceived: entry.dateReceived.toISOString(),
        pdfFilename: entry.pdf.getName(),
        sizeBytes: entry.pdf.getSize(),
        photoCount: entry.photoCount,
        isLatest: (rIdx === revisionEntries.length - 1)
      });
    }

    // Select the active revision:
    // 1. By options.revisionEmailId
    // 2. By options.revision index
    // 3. By matching message.getId()
    // 4. Fallback to latest revision
    var activeEntry = null;
    if (options.revisionEmailId) {
      for (var revI = 0; revI < revisionEntries.length; revI++) {
        if (revisionEntries[revI].msg.getId() === options.revisionEmailId) {
          activeEntry = revisionEntries[revI];
          break;
        }
      }
    } else if (options.revision !== undefined && options.revision !== null) {
      var revIdxNum = parseInt(options.revision, 10);
      if (revIdxNum >= 0 && revIdxNum < revisionEntries.length) {
        activeEntry = revisionEntries[revIdxNum];
      }
    }

    if (!activeEntry) {
      for (var defI = 0; defI < revisionEntries.length; defI++) {
        if (revisionEntries[defI].msg.getId() === message.getId()) {
          activeEntry = revisionEntries[defI];
          break;
        }
      }
      if (!activeEntry && revisionEntries.length > 0) {
        activeEntry = revisionEntries[revisionEntries.length - 1];
      }
    }

    var targetMsg = activeEntry ? activeEntry.msg : message;
    var targetPdf = activeEntry ? activeEntry.pdf : null;
    var targetPhotos = activeEntry ? activeEntry.photoAttachments : [];

    // Specific photo requested by index
    if (options.photoIndex !== undefined && options.photoIndex !== null) {
      var pIdx = parseInt(options.photoIndex, 10);
      if (pIdx >= 0 && pIdx < targetPhotos.length) {
        var targetPhoto = targetPhotos[pIdx];
        var photoBytes = targetPhoto.getBytes();
        return {
          success: true,
          photo: {
            index: pIdx,
            filename: targetPhoto.getName(),
            contentType: targetPhoto.getContentType() || 'image/jpeg',
            sizeBytes: photoBytes.length,
            base64: Utilities.base64Encode(photoBytes)
          }
        };
      } else {
        return { success: false, error: 'Photo index ' + pIdx + ' not found' };
      }
    }

    var result = {
      success: true,
      emailId: targetMsg.getId(),
      subject: targetMsg.getSubject(),
      dateReceived: targetMsg.getDate().toISOString(),
      photoCount: targetPhotos.length,
      photos: [],
      revisions: revisions,
      hasModifications: revisions.length > 1,
      activeRevisionEmailId: targetMsg.getId()
    };

    if (targetPdf && options.includePdf !== false) {
      var pdfBytes = targetPdf.getBytes();
      result.pdf = {
        filename: targetPdf.getName(),
        sizeBytes: pdfBytes.length,
        contentType: 'application/pdf',
        base64: Utilities.base64Encode(pdfBytes)
      };
    } else if (targetPdf) {
      result.pdf = {
        filename: targetPdf.getName(),
        sizeBytes: targetPdf.getSize(),
        contentType: 'application/pdf'
      };
    }

    for (var p = 0; p < targetPhotos.length; p++) {
      var ph = targetPhotos[p];
      var phInfo = {
        index: p,
        filename: ph.getName(),
        contentType: ph.getContentType() || 'image/jpeg',
        sizeBytes: ph.getSize()
      };
      if (options.includePhotos) {
        phInfo.base64 = Utilities.base64Encode(ph.getBytes());
      }
      result.photos.push(phInfo);
    }

    return result;
  } catch (err) {
    Logger.log('getIncidentEmailAttachments error: ' + err);
    return { success: false, error: err.toString() };
  }
}

/**
 * Scans Gmail for Incident Report emails from mptablets@mountainpower.com,
 * parses PDF form contents using Drive OCR / text extraction, cross-references
 * Job # with Job Tracking to identify Foreman, and appends new rows to 'Incident Reports' sheet.
 *
 * @param {Object} [options] - { daysBack: number, maxThreads: number }
 * @return {Object} Scanning statistics
 */
function scanIncidentReportEmails(options) {
  try {
    options = options || {};
    var startTime = Date.now();
    var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return { success: false, error: 'Active spreadsheet not accessible' };

    var sheetName = typeof SHEET_INCIDENT_REPORTS !== 'undefined' ? SHEET_INCIDENT_REPORTS : 'Incident Reports';
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      ensureRecommendedCompanionSheetsExist(ss);
      sheet = ss.getSheetByName(sheetName);
    }
    if (!sheet) return { success: false, error: 'Incident Reports sheet could not be created' };

    // Build set of existing Email IDs (including Modified revision IDs stored in Notes) and matching map
    var existingIds = {};
    var existingReportsByMatch = {};
    var lastRow = sheet.getLastRow();
    if (options.rescan === true && lastRow > 1) {
      sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).clearContent();
      lastRow = 1;
    }

    if (lastRow > 1) {
      var allExistingVals = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();
      for (var e = 0; e < allExistingVals.length; e++) {
        var erRow = allExistingVals[e];
        var eid = String(erRow[14] || '').trim(); // col 15 (0-indexed 14)
        if (eid) existingIds[eid] = true;

        var erNotesStr = String(erRow[17] || '').trim();
        if (erNotesStr && erNotesStr.indexOf('REVISIONS:') !== -1) {
          var exRevMatch = erNotesStr.match(/REVISIONS:(\[.*?\])/);
          if (exRevMatch) {
            try {
              var exRevs = JSON.parse(exRevMatch[1]);
              for (var xr = 0; xr < exRevs.length; xr++) {
                if (exRevs[xr] && exRevs[xr].emailId) {
                  existingIds[String(exRevs[xr].emailId).trim()] = true;
                }
              }
            } catch (exRevErr) {}
          }
        }

        var erJob = String(erRow[4] || '').trim().replace(/^job\s*#?\s*/i, '').replace(/^0+/, '');
        var erEmp = String(erRow[6] || '')
          .toLowerCase()
          .replace(/incident type\s*:.*$/i, '')
          .replace(/[^a-z0-9]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        var erRowIdx = e + 2;

        if (erJob && erEmp) {
          var empToks = erEmp.split(' ').filter(function(t) { return t.length > 2; }).slice(0, 3).sort().join('_');
          var mKey = erJob + '__' + empToks;
          existingReportsByMatch[mKey] = {
            rowIndex: erRowIdx,
            emailId: eid,
            pdfFilename: String(erRow[15] || '').trim(),
            dateReceived: String(erRow[0] || '').trim(),
            explanation: String(erRow[11] || '').trim(),
            avoidable: String(erRow[12] || '').trim(),
            unit: String(erRow[9] || '').trim(),
            ticket: String(erRow[10] || '').trim(),
            addressLocation: String(erRow[8] || '').trim(),
            notes: erNotesStr
          };
        }
      }
    }

    // Build Crew Foreman cache from Job Tracking for cross-referencing
    var foremanByJob = {};
    var jtSheet = ss.getSheetByName(typeof SHEET_JOB_TRACKING !== 'undefined' ? SHEET_JOB_TRACKING : 'Job Tracking');
    if (jtSheet && jtSheet.getLastRow() > 1) {
      var jtData = jtSheet.getDataRange().getValues();
      var jtHeaders = jtData[0].map(function(h) { return String(h || '').trim().toLowerCase(); });
      var colJob = jtHeaders.indexOf('job number') !== -1 ? jtHeaders.indexOf('job number') : (jtHeaders.indexOf('job #') !== -1 ? jtHeaders.indexOf('job #') : 0);
      var colLead = jtHeaders.indexOf('foreman') !== -1 ? jtHeaders.indexOf('foreman') : (jtHeaders.indexOf('crew lead') !== -1 ? jtHeaders.indexOf('crew lead') : (jtHeaders.indexOf('lead') !== -1 ? jtHeaders.indexOf('lead') : 1));
      for (var j = 1; j < jtData.length; j++) {
        var jNum = String(jtData[j][colJob] || '').trim().replace(/^job\s*#?\s*/i, '');
        var fMan = String(jtData[j][colLead] || '').trim();
        if (jNum && fMan) {
          foremanByJob[jNum] = fMan;
          var noZero = jNum.replace(/^0+/, '');
          if (noZero) foremanByJob[noZero] = fMan;
        }
      }
    }

    // Build Employee -> Job Number map from Employees sheet
    var empJobMap = {};
    var empSheet = ss.getSheetByName(typeof SHEET_EMPLOYEES !== 'undefined' ? SHEET_EMPLOYEES : 'Employees');
    if (empSheet && empSheet.getLastRow() > 1) {
      var empData = empSheet.getDataRange().getValues();
      var empHeaders = empData[0].map(function(h) { return String(h || '').trim().toLowerCase(); });
      var colEmpName = empHeaders.indexOf('name');
      var colEmpJob = empHeaders.indexOf('job number');
      if (colEmpJob === -1) colEmpJob = empHeaders.indexOf('job #');
      for (var ep = 1; ep < empData.length; ep++) {
        var eName = String(empData[ep][colEmpName] || '').trim().toLowerCase();
        var eJob = String(empData[ep][colEmpJob] || '').trim().replace(/^job\s*#?\s*/i, '');
        if (eName && eJob) {
          empJobMap[eName] = eJob;
          var noZ = eJob.replace(/^0+/, '');
          if (noZ) empJobMap[eName] = noZ;
        }
      }
    }

    // Single targeted Gmail query (already deduplicated & sorted newest-to-oldest by Gmail).
    // Avoids fetching unrelated JHA/Site Audit tablet emails and avoids O(N log N) getLastMessageDate() RPC storms.
    var maxThreads = parseInt(options.maxThreads, 10) || 100;
    var daysBack = parseInt(options.daysBack, 10) || 0;
    var dateFilter = (daysBack > 0 && options.allHistory !== true)
      ? (' newer_than:' + daysBack + 'd')
      : '';
    var searchQuery = '(subject:"Incident Report" OR (from:mptablets@mountainpower.com subject:incident) OR (from:mptablets@mountainpower.com "Incident Report") OR label:incident-reports)' + dateFilter;

    var threads = [];
    try {
      threads = GmailApp.search(searchQuery, 0, maxThreads) || [];
    } catch (qErr) {
      Logger.log('scanIncidentReportEmails search error for "' + searchQuery + '": ' + qErr);
    }

    var newCount = 0;
    var updatedCount = 0;
    var skippedCount = 0;
    var hasMore = false;
    var newRows = [];
    var crewLeadCache = {};
    var batchSize = 25;
    var hitTimeout = false;

    for (var chunkStart = 0; chunkStart < threads.length; chunkStart += batchSize) {
      // 20-second circuit breaker to stay well inside Google Web App HTTP gateway limits
      if (Date.now() - startTime > 20000) {
        hasMore = true;
        Logger.log('scanIncidentReportEmails: Approaching Web App timeout limit (20s) before thread chunk ' + chunkStart + '. Halting loop and saving ' + newRows.length + ' new reports.');
        break;
      }

      var threadChunk = threads.slice(chunkStart, Math.min(chunkStart + batchSize, threads.length));
      var chunkMessagesList = GmailApp.getMessagesForThreads(threadChunk);

      for (var t = 0; t < chunkMessagesList.length; t++) {
        if (Date.now() - startTime > 20000) {
          hasMore = true;
          hitTimeout = true;
          Logger.log('scanIncidentReportEmails: Approaching Web App timeout limit (20s). Halting loop and saving ' + newRows.length + ' new reports.');
          break;
        }

        var msgs = chunkMessagesList[t] || [];
        // Reverse messages so newest in thread is processed first
        msgs.reverse();

        for (var m = 0; m < msgs.length; m++) {
          if (Date.now() - startTime > 20000) {
            hasMore = true;
            hitTimeout = true;
            break;
          }

          var msg = msgs[m];
          var msgId = msg.getId();
          if (existingIds[msgId]) {
            skippedCount++;
            continue;
          }

          var subject = msg.getSubject() || '';
          // Skip messages that do not contain Incident Report in subject or thread
          if (subject.toLowerCase().indexOf('incident report') === -1 && subject.toLowerCase().indexOf('incident') === -1) {
            continue;
          }

          var receivedDate = msg.getDate();
          var attachments = msg.getAttachments();

          var pdfAtt = null;
          var photoCount = 0;

          for (var a = 0; a < attachments.length; a++) {
            var att = attachments[a];
            var aName = att.getName().toLowerCase();
            var aType = (att.getContentType() || '').toLowerCase();
            if (aType === 'application/pdf' || aName.endsWith('.pdf')) {
              if (!pdfAtt) pdfAtt = att;
            } else if (aType.indexOf('image/') !== -1 || aName.endsWith('.jpg') || aName.endsWith('.jpeg') || aName.endsWith('.png')) {
              photoCount++;
            }
          }

          var parsed = {
            dateOfIncident: '',
            timeOfIncident: '',
            jobNumber: '',
            foreman: '',
            involvedEmployees: '',
            incidentType: 'General Incident',
            addressLocation: '',
            unitNumber: '',
            ticketNumber: '',
            explanation: '',
            avoidableActions: '',
            pdfFilename: pdfAtt ? pdfAtt.getName() : ''
          };

          // Extract employee from subject if possible
          var sEmpMatch = subject.match(/Incident Report\s+([^(\-]+?)(?:\s*\(|\s*-|$)/i);
          if (sEmpMatch && sEmpMatch[1].trim()) {
            parsed.involvedEmployees = sEmpMatch[1].trim();
          }

          // Attempt text extraction from PDF (budgeted to avoid timeout; defer remaining PDFs to follow-up pass)
          var pdfText = '';
          if (pdfAtt && typeof extractTextFromPDF === 'function') {
            var pdfSize = pdfAtt.getSize();
            if (pdfSize <= 2.5 * 1024 * 1024) {
              var elapsedMs = Date.now() - startTime;
              if (elapsedMs >= 15000 && (newRows.length > 0 || updatedCount > 0)) {
                hasMore = true;
                hitTimeout = true;
                Logger.log('scanIncidentReportEmails: OCR budget reached (15s) with ' + newRows.length + ' new / ' + updatedCount + ' updated; deferring remaining PDFs to next pass.');
                break;
              }
              if (elapsedMs < 21000) {
                try {
                  pdfText = extractTextFromPDF(pdfAtt, 2.5 * 1024 * 1024) || '';
                } catch (ocrErr) {
                  Logger.log('OCR error for ' + subject + ': ' + ocrErr);
                }
              }
            }
          }

        var fullContent = (pdfText || '') + '\n' + (msg.getPlainBody() || '');

        if (fullContent && fullContent.trim().length > 10) {
          // Date of Incident
          var dMatch = fullContent.match(/Date of Incident\s*:\s*([A-Za-z0-9,\/\-\s]+?)(?=\s*(?:Time|Date of Evaluation|Job\s*#|$))/i);
          if (dMatch) parsed.dateOfIncident = dMatch[1].trim();

          // Time
          var tMatch = fullContent.match(/Time\s*:\s*([0-9:apmAPM\?\s]+?)(?=\s*(?:Job\s*#|Date|$))/i);
          if (tMatch) {
            parsed.timeOfIncident = tMatch[1].replace(/\?/g, ' ').replace(/\s+/g, ' ').trim();
          }

          // Job Number
          var jMatch = fullContent.match(/Job\s*#\s*:\s*(?:Job\s*#?)?([0-9]{2,3}-[0-9]{2}(?:\.[0-9]+)?)/i);
          if (jMatch) {
            parsed.jobNumber = jMatch[1].trim();
          } else {
            var jSubjMatch = subject.match(/(?:Job\s*#?)?([0-9]{2,3}-[0-9]{2})/i);
            if (jSubjMatch) parsed.jobNumber = jSubjMatch[1].trim();
          }

          // Incident Type
          var itMatch = fullContent.match(/Incident Type\s*:\s*([^\n\r]+?)(?=\s*(?:Explain Incident|Address|Unit|Ticket|$))/i);
          if (itMatch) parsed.incidentType = itMatch[1].trim();

          // Explain Incident
          var expMatch = fullContent.match(/Explain Incident\s*:\s*([\s\S]+?)(?=\s*(?:Description for other|Were there any defective|Was the incident caused|Could this incident|Were witnesses|List any unsafe|Unit\s*#|$))/i);
          if (expMatch) {
            parsed.explanation = expMatch[1]
              .replace(/Address of Incident\s*:\s*[^\n\r]+/gi, '')
              .replace(/Incident Type\s*:\s*[^\n\r]+/gi, '')
              .replace(/Date of Incident\s*:\s*[^\n\r]+/gi, '')
              .replace(/Involved Employee\(s\)\s*Name\s*:\s*[^\n\r]+/gi, '')
              .replace(/\s+/g, ' ')
              .trim();
          }

          // Avoidable
          var avoidMatch = fullContent.match(/Could this incident have been avoided\?\s*([\s\S]+?)(?=\s*(?:Were witnesses|List any unsafe|Unit\s*#|Ticket\s*#|$))/i);
          if (avoidMatch) parsed.avoidableActions = avoidMatch[1].replace(/\s+/g, ' ').trim();

          // Involved Employees from PDF
          var empMatch = fullContent.match(/Involved Employee\(s\)\s*Name\s*:\s*([^\n\r]+?)(?=\s*(?:Address|Time|Date|$))/i);
          if (empMatch && empMatch[1].trim()) {
            parsed.involvedEmployees = empMatch[1].trim();
          }

          // Address
          var addrMatch = fullContent.match(/Address of Incident\s*:\s*([^\n\r]+?)(?=\s*(?:Description|Were|Was|Unit|$))/i);
          if (addrMatch) parsed.addressLocation = addrMatch[1].trim();

          // Unit # and Ticket # grid parsing (2-column table on form)
          var gridTabMatch = fullContent.match(/Unit\s*#\s*[\t ]+Ticket\s*#\s*[\r\n]+([^\t\r\n]+)[\t ]+([^\r\n]+)/i);
          if (gridTabMatch) {
            parsed.unitNumber = (gridTabMatch[1] || '').trim();
            parsed.ticketNumber = (gridTabMatch[2] || '').trim();
          } else {
            var gridLineMatch = fullContent.match(/Unit\s*#\s*[\r\n]+\s*Ticket\s*#\s*[\r\n]+\s*([^\r\n]+)(?:[\r\n]+\s*([^\r\n]+))?/i);
            if (gridLineMatch) {
              var v1 = (gridLineMatch[1] || '').trim();
              var v2 = (gridLineMatch[2] || '').trim();
              if (!/^(employee|witness|supervisor|date)/i.test(v1)) parsed.unitNumber = v1;
              if (!/^(employee|witness|supervisor|date)/i.test(v2)) parsed.ticketNumber = v2;
            }
          }

          // Fallbacks if grid wasn't matched
          if (!parsed.unitNumber) {
            var uMatch = fullContent.match(/Unit\s*#\s*[:\t ]*([A-Za-z0-9\-_]+(?:\s+[A-Za-z0-9\-_]+)*)(?=\s*(?:Ticket|Address|Employee|$))/i);
            if (uMatch && uMatch[1].trim().toLowerCase() !== 'ticket') {
              parsed.unitNumber = uMatch[1].trim();
            }
          }
          if (!parsed.ticketNumber) {
            var tMatch = fullContent.match(/Ticket\s*#\s*[:\t ]*([A-Za-z0-9\-_]+(?:\s+[A-Za-z0-9\-_]+)*)(?=\s*(?:Employee Name|Witness Name|Supervisor Name|$))/i);
            if (tMatch && tMatch[1].trim().toLowerCase() !== 'unit') {
              parsed.ticketNumber = tMatch[1].trim();
            }
          }

          // Discard "Ticket" if unitNumber is accidentally "Ticket"
          if (parsed.unitNumber && parsed.unitNumber.toLowerCase() === 'ticket') {
            parsed.unitNumber = '';
          }

          // If unitNumber is empty and ticketNumber was matched
          if (!parsed.unitNumber && parsed.ticketNumber) {
            var twoParts = parsed.ticketNumber.match(/^([A-Za-z0-9\-_]+(?:\s+[A-Za-z]+)?)\s+([A-Za-z0-9\-_]+(?:\s+[A-Za-z0-9\-_]+)*)$/);
            if (twoParts && !parsed.ticketNumber.startsWith('547 LT')) {
              parsed.unitNumber = twoParts[1].trim();
              parsed.ticketNumber = twoParts[2].trim();
            } else if (!/^26\d{6,7}$/.test(parsed.ticketNumber)) {
              // If not a Montana 811 Dig Ticket (26XXXXXX), it was written in the Unit # column (e.g. R237174, 550, 547 LT, 676, 2087)
              parsed.unitNumber = parsed.ticketNumber;
              parsed.ticketNumber = '';
            }
          }

          // If unitNumber and ticketNumber are identical, ticket is empty
          if (parsed.unitNumber && parsed.ticketNumber && parsed.unitNumber === parsed.ticketNumber) {
            parsed.ticketNumber = '';
          }

          // If ticketNumber starts with unitNumber, strip unitNumber
          if (parsed.unitNumber && parsed.ticketNumber && parsed.ticketNumber.startsWith(parsed.unitNumber)) {
            parsed.ticketNumber = parsed.ticketNumber.replace(parsed.unitNumber, '').trim();
          }

          // Supervisor Name from PDF (kept as fallback only — Job # crew foreman takes priority below)
          var supMatch = fullContent.match(/Supervisor Name\s*:\s*([A-Za-z\s]+?)(?=\s*(?:Date|$))/i);
          if (supMatch && supMatch[1].trim()) parsed.pdfSupervisor = supMatch[1].trim();
        }

        // Cross-reference Job Number from Employee name if job # missing
        if (!parsed.jobNumber && parsed.involvedEmployees) {
          var cleanEmp = parsed.involvedEmployees.toLowerCase().trim();
          if (empJobMap[cleanEmp]) {
            parsed.jobNumber = empJobMap[cleanEmp];
          } else {
            // Check first name match in employee list
            var fName = cleanEmp.split(/[\s,]+/)[0];
            for (var ek in empJobMap) {
              if (ek.indexOf(fName) !== -1) {
                parsed.jobNumber = empJobMap[ek];
                break;
              }
            }
          }
        }

        // Job-Number-First Foreman Attribution:
        // Crews routinely enter their Area Superintendent (e.g. Sydney Wade, Cory Mahana) or Safety Director
        // in the PDF "Supervisor Name" field. Assign to the Job #'s crew foreman first; only fall back to
        // PDF Supervisor Name when no crew foreman can be resolved from Job Tracking / Crew Lead.
        if (parsed.jobNumber) {
          var cleanJob = parsed.jobNumber.replace(/^0+/, '');
          if (foremanByJob[parsed.jobNumber]) {
            parsed.foreman = foremanByJob[parsed.jobNumber];
          } else if (foremanByJob[cleanJob]) {
            parsed.foreman = foremanByJob[cleanJob];
          } else if (typeof getCrewLead === 'function') {
            if (!(parsed.jobNumber in crewLeadCache)) {
              var cl = getCrewLead(parsed.jobNumber);
              crewLeadCache[parsed.jobNumber] = (cl && cl.name) ? cl.name : '';
            }
            if (crewLeadCache[parsed.jobNumber]) parsed.foreman = crewLeadCache[parsed.jobNumber];
          }
        }
        if (!parsed.foreman && parsed.pdfSupervisor) {
          parsed.foreman = parsed.pdfSupervisor;
        }

        // Fallback Date of Incident to email date if parsing failed
        if (!parsed.dateOfIncident) {
          parsed.dateOfIncident = Utilities.formatDate(receivedDate, 'GMT-0600', 'yyyy-MM-dd');
        }

        // Calculate Quarter: Q1 (Jan-Mar), Q2 (Apr-Jun), Q3 (Jul-Sep), Q4 (Oct-Dec)
        // Clean involvedEmployees if leaked
        if (parsed.involvedEmployees) {
          parsed.involvedEmployees = parsed.involvedEmployees.replace(/Incident Type\s*:\s*[^\n\r]+/gi, '').trim();
        }

        // Check if message is a revision / modification
        var modTagMatch = subject.match(/\((Modified(?:-\d+)?)\)/i) || subject.match(/(Modified-\d+|Modified)/i);
        var modTag = modTagMatch ? modTagMatch[1] : '';

        // Build match key for incoming report
        var cleanJobKey = String(parsed.jobNumber || '').trim().replace(/^job\s*#?\s*/i, '').replace(/^0+/, '');
        var cleanEmpKey = String(parsed.involvedEmployees || '')
          .toLowerCase()
          .replace(/[^a-z0-9]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        var empToksIn = cleanEmpKey.split(' ').filter(function(t) { return t.length > 2; }).slice(0, 3).sort().join('_');
        var incomingMatchKey = cleanJobKey && empToksIn ? (cleanJobKey + '__' + empToksIn) : '';

        var matchedExisting = incomingMatchKey ? existingReportsByMatch[incomingMatchKey] : null;

        if (matchedExisting && (modTag || (new Date(receivedDate).getTime() > new Date(matchedExisting.dateReceived).getTime()))) {
          // UPDATE existing row with the richer/modified data from the modified PDF
          var updateRowIdx = matchedExisting.rowIndex;

          if (parsed.unitNumber && (!matchedExisting.unit || matchedExisting.unit.toLowerCase().indexOf('employee') !== -1)) {
            sheet.getRange(updateRowIdx, 10).setValue(parsed.unitNumber);
            matchedExisting.unit = parsed.unitNumber;
          }
          if (parsed.ticketNumber && !matchedExisting.ticket) {
            sheet.getRange(updateRowIdx, 11).setValue(parsed.ticketNumber);
            matchedExisting.ticket = parsed.ticketNumber;
          }
          if (parsed.explanation && (parsed.explanation.length > (matchedExisting.explanation || '').length || !matchedExisting.explanation)) {
            sheet.getRange(updateRowIdx, 12).setValue(parsed.explanation);
            matchedExisting.explanation = parsed.explanation;
          }
          if (parsed.avoidableActions && (parsed.avoidableActions.length > (matchedExisting.avoidable || '').length || !matchedExisting.avoidable)) {
            sheet.getRange(updateRowIdx, 13).setValue(parsed.avoidableActions);
            matchedExisting.avoidable = parsed.avoidableActions;
          }
          if (parsed.addressLocation && (parsed.addressLocation.length > (matchedExisting.addressLocation || '').length || !matchedExisting.addressLocation)) {
            sheet.getRange(updateRowIdx, 9).setValue(parsed.addressLocation);
            matchedExisting.addressLocation = parsed.addressLocation;
          }

          // Build or update REVISIONS metadata in Notes (column 18)
          var currentNotes = String(matchedExisting.notes || '');
          var revList = [];
          var revMatch = currentNotes.match(/REVISIONS:(\[.*?\])/);
          if (revMatch) {
            try { revList = JSON.parse(revMatch[1]); } catch (eRev) {}
          }
          if (revList.length === 0) {
            revList.push({
              label: 'Original',
              revision: 0,
              emailId: matchedExisting.emailId,
              pdfFilename: matchedExisting.pdfFilename,
              dateReceived: matchedExisting.dateReceived
            });
          }
          var alreadyInRevList = false;
          for (var rl = 0; rl < revList.length; rl++) {
            if (revList[rl].emailId === msgId) {
              alreadyInRevList = true;
              break;
            }
          }
          if (!alreadyInRevList) {
            revList.push({
              label: modTag || ('Modified-' + revList.length),
              revision: revList.length,
              emailId: msgId,
              pdfFilename: parsed.pdfFilename || '',
              dateReceived: Utilities.formatDate(receivedDate, 'GMT-0600', 'yyyy-MM-dd HH:mm:ss'),
              isLatest: true
            });
          }

          var cleanedNotes = currentNotes.replace(/REVISIONS:\[.*?\]/g, '').trim();
          var updatedNotes = (cleanedNotes ? (cleanedNotes + ' ') : '') + 'REVISIONS:' + JSON.stringify(revList);
          sheet.getRange(updateRowIdx, 18).setValue(updatedNotes);
          matchedExisting.notes = updatedNotes;

          existingIds[msgId] = true;
          updatedCount++;
          Logger.log('scanIncidentReportEmails: Linked modification ' + (modTag || 'Modified') + ' (msgId: ' + msgId + ') to existing row ' + updateRowIdx);
          continue;
        }

        var incDate = new Date(parsed.dateOfIncident);
        if (isNaN(incDate.getTime())) incDate = receivedDate;
        var yyyy = incDate.getFullYear();
        var qNum = Math.floor(incDate.getMonth() / 3) + 1;
        var quarterKey = yyyy + '-Q' + qNum;

        var initialNotes = '';
        if (modTag) {
          initialNotes = 'REVISIONS:' + JSON.stringify([{
            label: modTag,
            revision: 0,
            emailId: msgId,
            pdfFilename: parsed.pdfFilename || '',
            dateReceived: Utilities.formatDate(receivedDate, 'GMT-0600', 'yyyy-MM-dd HH:mm:ss'),
            isLatest: true
          }]);
        }

        var rowVals = [
          Utilities.formatDate(receivedDate, 'GMT-0600', 'yyyy-MM-dd HH:mm:ss'),
          parsed.dateOfIncident,
          parsed.timeOfIncident ? ("'" + parsed.timeOfIncident) : '',
          quarterKey,
          parsed.jobNumber,
          parsed.foreman,
          parsed.involvedEmployees,
          parsed.incidentType,
          parsed.addressLocation,
          parsed.unitNumber,
          parsed.ticketNumber,
          parsed.explanation,
          parsed.avoidableActions,
          photoCount,
          msgId,
          parsed.pdfFilename,
          'Under Review',
          initialNotes
        ];

        newRows.push(rowVals);
        existingIds[msgId] = true;
        newCount++;
        }
        if (hitTimeout) break;
      }
      if (hitTimeout) break;
    }

    if (newRows.length > 0) {
      sheet.getRange(sheet.getLastRow() + 1, 1, newRows.length, newRows[0].length).setValues(newRows);
      Logger.log('scanIncidentReportEmails: Added ' + newRows.length + ' incident reports to ' + sheetName);
    }

    if ((newRows.length > 0 || updatedCount > 0 || options.rescan === true) && typeof patchSyncSnapshotInDrive === 'function' && (Date.now() - startTime < 22000)) {
      try {
        var incModMap = {};
        incModMap[sheetName] = true;
        patchSyncSnapshotInDrive(incModMap, false);
      } catch (snapErr) {
        Logger.log('scanIncidentReportEmails Drive snapshot patch warning: ' + snapErr);
      }
    }

    // Build complete table object to return to caller for instant local DB update
    var fullData = sheet.getDataRange().getValues();
    var tableHeaders = fullData.length > 0 ? fullData[0] : [];
    var tableRows = [];
    for (var r = 1; r < fullData.length; r++) {
      var rObj = { _rowIdx: r + 1 };
      for (var c = 0; c < tableHeaders.length; c++) {
        rObj[tableHeaders[c]] = fullData[r][c];
      }
      tableRows.push(rObj);
    }

    return {
      success: true,
      newCount: newCount,
      updatedCount: updatedCount,
      skippedCount: skippedCount,
      hasMore: hasMore,
      totalInSheet: Math.max(0, fullData.length - 1),
      table: {
        name: sheetName,
        headers: tableHeaders,
        rows: tableRows,
        rowCount: tableRows.length
      }
    };
  } catch (err) {
    Logger.log('scanIncidentReportEmails error: ' + err);
    return { success: false, error: err.toString() };
  }
}

/**
 * Helper to normalize a Site Audit date string (e.g. "Nov 04, 2026", "11-04-2026", "11/04/2026", "2026-11-04")
 * into canonical YYYY-MM-DD without timezone drift.
 */
function _normalizeSiteAuditDateYmd(rawStr) {
  if (!rawStr) return '';
  var s = String(rawStr).trim();
  if (!s) return '';

  // YYYY-MM-DD
  var isoMatch = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (isoMatch) {
    var iy = parseInt(isoMatch[1], 10);
    var im = parseInt(isoMatch[2], 10);
    var id = parseInt(isoMatch[3], 10);
    if (im >= 1 && im <= 12 && id >= 1 && id <= 31) {
      return iy + '-' + (im < 10 ? '0' + im : im) + '-' + (id < 10 ? '0' + id : id);
    }
  }

  // MM-DD-YYYY or MM/DD/YYYY
  var usMatch = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})/);
  if (usMatch) {
    var um = parseInt(usMatch[1], 10);
    var ud = parseInt(usMatch[2], 10);
    var uy = parseInt(usMatch[3], 10);
    if (uy < 100) uy += 2000;
    if (um >= 1 && um <= 12 && ud >= 1 && ud <= 31) {
      return uy + '-' + (um < 10 ? '0' + um : um) + '-' + (ud < 10 ? '0' + ud : ud);
    }
  }

  // Month DD, YYYY (e.g. "Nov 04, 2026" or "November 4, 2026")
  var months = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
    apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
    aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
    nov: 11, november: 11, dec: 12, december: 12
  };
  var txtMatch = s.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
  if (txtMatch) {
    var mNum = months[txtMatch[1].toLowerCase()];
    var dNum = parseInt(txtMatch[2], 10);
    var yNum = parseInt(txtMatch[3], 10);
    if (mNum && dNum >= 1 && dNum <= 31) {
      return yNum + '-' + (mNum < 10 ? '0' + mNum : mNum) + '-' + (dNum < 10 ? '0' + dNum : dNum);
    }
  }

  return '';
}

/**
 * Helper to merge Job Tracking value (winner) with PDF value (variation in parens).
 */
function _mergeSiteAuditFieldWithJT(jtVal, pdfVal) {
  var jt = String(jtVal || '').trim();
  var pdf = String(pdfVal || '').trim();
  if (jt && pdf) {
    var jtNorm = jt.toLowerCase().replace(/\s+/g, ' ');
    var pdfNorm = pdf.toLowerCase().replace(/\s+/g, ' ');
    if (jtNorm === pdfNorm) return jt;
    return jt + ' (' + pdf + ')';
  }
  return jt || pdf || '';
}

/**
 * Parses extracted PDF/body text from a Project Site Audit Report.
 */
function _parseSiteAuditPdfText(fullContent) {
  var res = {
    auditDate: '',
    jobNumber: '',
    foreman: '',
    location: '',
    inspector: '',
    siteInspection: '',
    correctionsNeeded: ''
  };
  if (!fullContent || !String(fullContent).trim()) return res;

  var text = String(fullContent).replace(/\r\n/g, '\n');

  function cleanCaptured(val) {
    if (!val) return '';
    var s = String(val).replace(/\s+/g, ' ').trim();
    if (/^(?:Audit\s*Date|Foreman|Job\s*Number|Job\s*#|Crew\s*Location|Site\s*Inspection|Correction\(s\)|Work\s*Practices|Were\s*there|Were\s*tools|Were\s*all|Inspection\s*completed)\b/i.test(s)) {
      return '';
    }
    return s;
  }

  var dMatch = text.match(/Audit\s*Date\s*:\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4})/i);
  if (dMatch) {
    res.auditDate = _normalizeSiteAuditDateYmd(dMatch[1]);
  }

  var jMatch = text.match(/Job\s*(?:Number|#)\s*:\s*(?:Job\s*#?)?\s*([0-9]{2,3}-[0-9]{2}(?:\.[0-9]+)?)/i);
  if (jMatch) {
    res.jobNumber = jMatch[1].trim();
  }

  var fMatch = text.match(/Foreman\s*:\s*([^\n]+?)(?=\s+(?:Audit\s*Date|Job\s*Number|Job\s*#|Crew\s*Location|Site\s*Inspection)\b|\n|$)/i);
  if (fMatch) {
    res.foreman = cleanCaptured(fMatch[1]);
  }

  var lMatch = text.match(/Crew\s*Location\s*:\s*([^\n]+?)(?=\s+(?:Audit\s*Date|Foreman|Job\s*Number|Job\s*#|Site\s*Inspection)\b|\n|$)/i);
  if (lMatch) {
    res.location = cleanCaptured(lMatch[1]);
  }

  var inspMatch = text.match(/Inspection\s*completed\s*by\s*:\s*([^\n]+?)(?=\s+(?:Signature|Date|$)|\n|$)/i);
  if (inspMatch) {
    res.inspector = cleanCaptured(inspMatch[1]);
  }

  var siteInspText = '';
  var siMatch = text.match(/Site\s*Inspection\s*:\s*([\s\S]*?)(?=\s*(?:Correction\(s\)\s*Needed|Work\s*Practices\s*Observed|Were\s*there\s*any|Were\s*tools|Were\s*all\s*crew|Inspection\s*completed|$))/i);
  if (siMatch) {
    siteInspText = cleanCaptured(siMatch[1]);
  }

  var workPracText = '';
  var wpMatch = text.match(/Work\s*Practices\s*Observed\s*:\s*([\s\S]*?)(?=\s*(?:Were\s*there\s*any|Correction\(s\)\s*Needed|Were\s*tools|Were\s*all\s*crew|Inspection\s*completed|$))/i);
  if (wpMatch) {
    workPracText = cleanCaptured(wpMatch[1]);
  }

  if (siteInspText && workPracText) {
    res.siteInspection = 'Site Inspection: ' + siteInspText + ' | Work Practices: ' + workPracText;
  } else if (siteInspText) {
    res.siteInspection = siteInspText;
  } else if (workPracText) {
    res.siteInspection = 'Work Practices: ' + workPracText;
  }

  // Check all Correction(s) Needed blocks and Yes/No safety flags
  var corrItems = [];
  var corrRegex = /Correction\(s\)\s*Needed\s*:\s*([\s\S]*?)(?=\s*(?:Work\s*Practices\s*Observed|Were\s*there\s*any|Were\s*tools|Were\s*all\s*crew|Inspection\s*completed|$))/gi;
  var cm;
  while ((cm = corrRegex.exec(text)) !== null) {
    var rawC = String(cm[1] || '').replace(/\s+/g, ' ').replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '').trim();
    if (rawC && !/^(?:no|none|n\/?a|na)$/i.test(rawC) && !/^(?:Work\s*Practices|Were\s*there|Were\s*tools|Were\s*all|Inspection\s*completed)/i.test(rawC)) {
      corrItems.push(rawC);
    }
  }

  var unsafeMatch = text.match(/Were\s*there\s*any\s*unsafe\s*work\s*practices\s*observed\??\s*:?\s*([^\n]*?)(?=\s*(?:Correction\(s\)|Were\s*tools|$))/i);
  if (unsafeMatch) {
    var uAns = String(unsafeMatch[1] || '').replace(/[\s,.;]+$/g, '').trim();
    if (/^yes\b/i.test(uAns)) {
      corrItems.unshift('Unsafe work practices: ' + uAns);
    }
  }

  var toolsMatch = text.match(/Were\s*tools\s*being\s*used\s*properly\??\s*:?\s*([^\n]*?)(?=\s*(?:Correction\(s\)|Were\s*all|$))/i);
  if (toolsMatch) {
    var tAns = String(toolsMatch[1] || '').replace(/[\s,.;]+$/g, '').trim();
    if (/^no\b/i.test(tAns)) {
      corrItems.push('Tools issue: ' + tAns);
    }
  }

  var ppeMatch = text.match(/Were\s*all\s*crew\s*members\s*wearing\s*required\s*PPE\??\s*:?\s*([^\n]*?)(?=\s*(?:Correction\(s\)|Inspection\s*completed|$))/i);
  if (ppeMatch) {
    var pAns = String(ppeMatch[1] || '').replace(/[\s,.;]+$/g, '').trim();
    if (/^no\b/i.test(pAns)) {
      corrItems.push('PPE issue: ' + pAns);
    }
  }

  if (corrItems.length > 0) {
    res.correctionsNeeded = 'Yes — ' + corrItems.join(' | ');
  } else {
    res.correctionsNeeded = 'No';
  }

  return res;
}

/**
 * Fetches PDF and photo attachments for a specific Site Audit email on demand.
 *
 * @param {string} emailId - Gmail message ID
 * @param {string} [subject] - Fallback email subject
 * @param {Object} [options] - { photoIndex, includePhotos, includePdf }
 * @return {Object} Attachment payload
 */
function getSiteAuditEmailAttachments(emailId, subject, options) {
  try {
    options = options || {};
    var message = null;
    if (emailId) {
      var baseId = String(emailId).trim().split('_')[0];
      try {
        message = GmailApp.getMessageById(baseId);
      } catch (e) {
        Logger.log('getSiteAuditEmailAttachments: Could not find message by ID ' + baseId + ': ' + e);
      }

      if (!message) {
        try {
          var thread = GmailApp.getThreadById(baseId);
          if (thread) {
            var tmsgs = thread.getMessages();
            if (tmsgs && tmsgs.length > 0) {
              message = tmsgs[0];
            }
          }
        } catch (tErr) {
          Logger.log('getSiteAuditEmailAttachments: Could not find thread by ID ' + baseId + ': ' + tErr);
        }
      }
    }

    if (!message && subject && String(subject).trim()) {
      try {
        var cleanSubj = String(subject).trim().replace(/["']/g, ' ').replace(/\s+/g, ' ');
        var threads = GmailApp.search('subject:"' + cleanSubj + '"', 0, 1);
        if (threads && threads.length > 0) {
          var msgs = threads[0].getMessages();
          if (msgs && msgs.length > 0) message = msgs[0];
        }
      } catch (searchErr) {
        Logger.log('getSiteAuditEmailAttachments search error: ' + searchErr);
      }
    }

    if (!message) {
      return { success: false, error: 'Email message not found in Gmail' };
    }

    // Inspect target message; if a reply message ID was stored and lacks PDF/photos, check thread messages
    function splitAttachments(msgObj) {
      var atts = msgObj ? msgObj.getAttachments() : [];
      var pdf = null;
      var photos = [];
      for (var i = 0; i < atts.length; i++) {
        var att = atts[i];
        var aName = (att.getName() || '').toLowerCase();
        var aType = (att.getContentType() || '').toLowerCase();
        if (aType === 'application/pdf' || aName.endsWith('.pdf')) {
          if (!pdf) pdf = att;
        } else if (aType.indexOf('image/') !== -1 || aName.endsWith('.jpg') || aName.endsWith('.jpeg') || aName.endsWith('.png') || aName.endsWith('.heic') || aName.endsWith('.heif')) {
          photos.push(att);
        }
      }
      return { pdf: pdf, photos: photos };
    }

    var targetMsg = message;
    var split = splitAttachments(targetMsg);
    if (!split.pdf) {
      try {
        var th = targetMsg.getThread();
        if (th) {
          var thMsgs = th.getMessages();
          for (var tm = 0; tm < thMsgs.length; tm++) {
            var candidateSplit = splitAttachments(thMsgs[tm]);
            if (candidateSplit.pdf || (split.photos.length === 0 && candidateSplit.photos.length > 0)) {
              targetMsg = thMsgs[tm];
              split = candidateSplit;
              if (candidateSplit.pdf) break;
            }
          }
        }
      } catch (eTh) {}
    }

    var targetPdf = split.pdf;
    var targetPhotos = split.photos;

    // Specific photo requested by index
    if (options.photoIndex !== undefined && options.photoIndex !== null) {
      var pIdx = parseInt(options.photoIndex, 10);
      if (pIdx >= 0 && pIdx < targetPhotos.length) {
        var targetPhoto = targetPhotos[pIdx];
        var photoBytes = targetPhoto.getBytes();
        return {
          success: true,
          photo: {
            index: pIdx,
            filename: targetPhoto.getName(),
            contentType: targetPhoto.getContentType() || 'image/jpeg',
            sizeBytes: photoBytes.length,
            base64: Utilities.base64Encode(photoBytes)
          }
        };
      }
      return { success: false, error: 'Photo index ' + pIdx + ' not found' };
    }

    var result = {
      success: true,
      emailId: targetMsg.getId(),
      subject: targetMsg.getSubject(),
      dateReceived: targetMsg.getDate().toISOString(),
      photoCount: targetPhotos.length,
      photos: []
    };

    if (targetPdf && options.includePdf !== false) {
      var pdfBytes = targetPdf.getBytes();
      result.pdf = {
        filename: targetPdf.getName(),
        sizeBytes: pdfBytes.length,
        contentType: 'application/pdf',
        base64: Utilities.base64Encode(pdfBytes)
      };
    } else if (targetPdf) {
      result.pdf = {
        filename: targetPdf.getName(),
        sizeBytes: targetPdf.getSize(),
        contentType: 'application/pdf'
      };
    }

    for (var p = 0; p < targetPhotos.length; p++) {
      var ph = targetPhotos[p];
      var phInfo = {
        index: p,
        filename: ph.getName(),
        contentType: ph.getContentType() || 'image/jpeg',
        sizeBytes: ph.getSize()
      };
      if (options.includePhotos) {
        phInfo.base64 = Utilities.base64Encode(ph.getBytes());
      }
      result.photos.push(phInfo);
    }

    return result;
  } catch (err) {
    Logger.log('getSiteAuditEmailAttachments error: ' + err);
    return { success: false, error: err.toString() };
  }
}

/**
 * Scans Gmail for Project Site Audit Report emails (current year by default),
 * extracts Date, Job Number, Location, Foreman, Inspector, Site Inspection & Corrections Needed
 * (using Job Tracking as the primary source for Location/Foreman with PDF variations in parentheses),
 * and logs them to the 'Site Audits' sheet.
 *
 * @param {Object} [options] - { year: number, allYears: boolean, maxThreads: number, rescan: boolean }
 * @return {Object} Scanning statistics and refreshed table payload
 */
function scanSiteAuditEmails(options) {
  try {
    options = options || {};
    var startTime = Date.now();
    var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return { success: false, error: 'Active spreadsheet not accessible' };

    var sheetName = typeof SHEET_SITE_AUDITS !== 'undefined' ? SHEET_SITE_AUDITS : 'Site Audits';
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      ensureRecommendedCompanionSheetsExist(ss);
      sheet = ss.getSheetByName(sheetName);
    }
    if (!sheet) return { success: false, error: 'Site Audits sheet could not be created' };

    var targetYear = parseInt(options.year, 10) || new Date().getFullYear();
    var allYears = options.allYears === true;

    var lastRow = sheet.getLastRow();
    if (options.rescan === true && lastRow > 1) {
      sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).clearContent();
      lastRow = 1;
    }

    // Index existing logged rows by Email ID and track OCR_PENDING rows for automatic backfill
    var existingIds = {};
    var existingJobDateById = {};
    var ocrPendingById = {};
    if (lastRow > 1) {
      var allExisting = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();
      for (var e = 0; e < allExisting.length; e++) {
        var erRow = allExisting[e];
        var eid = String(erRow[10] || '').trim(); // col 11 = Email ID (0-indexed 10)
        if (eid) {
          existingIds[eid] = true;
          var eJob = String(erRow[3] || '').trim().replace(/^job\s*#?\s*/i, '');
          var eDateYmd = _normalizeSiteAuditDateYmd(erRow[1]);
          if (eJob && eDateYmd) {
            existingJobDateById[eid] = eJob + '__' + eDateYmd;
          }
          var eNotes = String(erRow[13] || '').trim();
          if (eNotes.indexOf('OCR_PENDING') !== -1) {
            ocrPendingById[eid] = {
              rowIndex: e + 2,
              notes: eNotes,
              jobNumber: eJob,
              auditDate: String(erRow[1] || '').trim(),
              status: String(erRow[12] || 'Logged').trim()
            };
          }
        }
      }
    }

    // Build Job Tracking lookup (Location & Foreman) — Job Tracking wins over PDF
    var jtByJob = {};
    var jtSheet = ss.getSheetByName(typeof SHEET_JOB_TRACKING !== 'undefined' ? SHEET_JOB_TRACKING : 'Job Tracking');
    if (jtSheet && jtSheet.getLastRow() > 1) {
      var jtData = jtSheet.getDataRange().getValues();
      var jtHeaders = jtData[0].map(function(h) { return String(h || '').trim().toLowerCase(); });
      var colJob = jtHeaders.indexOf('job number') !== -1 ? jtHeaders.indexOf('job number') : (jtHeaders.indexOf('job #') !== -1 ? jtHeaders.indexOf('job #') : 0);
      var colLead = jtHeaders.indexOf('foreman') !== -1 ? jtHeaders.indexOf('foreman') : (jtHeaders.indexOf('crew lead') !== -1 ? jtHeaders.indexOf('crew lead') : (jtHeaders.indexOf('lead') !== -1 ? jtHeaders.indexOf('lead') : 1));
      var colLoc = jtHeaders.indexOf('location') !== -1 ? jtHeaders.indexOf('location') : (jtHeaders.indexOf('job location') !== -1 ? jtHeaders.indexOf('job location') : -1);

      for (var j = 1; j < jtData.length; j++) {
        var jNum = String(jtData[j][colJob] || '').trim().replace(/^job\s*#?\s*/i, '');
        if (!jNum) continue;
        var fMan = String(jtData[j][colLead] || '').trim();
        var rawLoc = colLoc !== -1 ? String(jtData[j][colLoc] || '').trim() : '';
        if (rawLoc && typeof getPhysicalLocation === 'function') {
          var phys = getPhysicalLocation(rawLoc);
          if (typeof isStatusLocation === 'function' && isStatusLocation(rawLoc) && !phys) {
            rawLoc = '';
          } else if (phys) {
            rawLoc = phys;
          }
        }
        var entryObj = { foreman: fMan, location: rawLoc };
        jtByJob[jNum] = entryObj;
        var noZero = jNum.replace(/^0+/, '');
        if (noZero && !jtByJob[noZero]) jtByJob[noZero] = entryObj;
        var baseJob = jNum.replace(/\s*\([^)]*\)/g, '').trim();
        if (baseJob && !jtByJob[baseJob]) jtByJob[baseJob] = entryObj;
      }
    }

    // Single targeted Gmail query for Project Site Audit Report emails (already deduplicated & sorted newest-first by Gmail)
    var maxThreads = options.maxThreads || 250;
    var dateFilter = allYears ? '' : (' after:' + (targetYear - 1) + '/12/31');
    var searchQuery = '(subject:"Project Site Audit Report" OR (from:mptablets@mountainpower.com "Project Site Audit"))' + dateFilter;

    var threads = [];
    try {
      threads = GmailApp.search(searchQuery, 0, maxThreads) || [];
    } catch (qErr) {
      Logger.log('scanSiteAuditEmails search error for "' + searchQuery + '": ' + qErr);
    }

    var tz = Session.getScriptTimeZone() || 'America/Denver';
    var newCount = 0;
    var updatedOcrCount = 0;
    var skippedCount = 0;
    var pendingOcrCount = 0;
    var newRows = [];
    var saBatchSize = 25;
    var saHitTimeout = false;

    for (var chunkStart = 0; chunkStart < threads.length; chunkStart += saBatchSize) {
      if (Date.now() - startTime > 20000) {
        Logger.log('scanSiteAuditEmails: Approaching 20s Web App limit; saving ' + newRows.length + ' new audits.');
        break;
      }

      var saThreadChunk = threads.slice(chunkStart, Math.min(chunkStart + saBatchSize, threads.length));
      var saChunkMessages = GmailApp.getMessagesForThreads(saThreadChunk);

      for (var t = 0; t < saChunkMessages.length; t++) {
        // 20-second circuit breaker to avoid Web App HTTP gateway timeout
        if (Date.now() - startTime > 20000) {
          saHitTimeout = true;
          Logger.log('scanSiteAuditEmails: Approaching 20s Web App limit; saving ' + newRows.length + ' new audits.');
          break;
        }

        var msgs = saChunkMessages[t] || [];

      // Collect matching messages in chronological order so thread replies don't create duplicates
      var matchingMsgs = [];
      for (var mIdx = 0; mIdx < msgs.length; mIdx++) {
        var cand = msgs[mIdx];
        var candSubj = cand.getSubject() || '';
        var subjLower = candSubj.toLowerCase();
        if (subjLower.indexOf('project site audit') === -1 && subjLower.indexOf('site audit report') === -1) {
          continue;
        }
        matchingMsgs.push(cand);
      }
      if (matchingMsgs.length === 0) continue;

      // Inspect attachments across thread candidates to prefer PDF-bearing message(s)
      var candidatesWithAtts = [];
      var threadHasPdf = false;
      var threadHasExisting = false;
      for (var cm = 0; cm < matchingMsgs.length; cm++) {
        var cMsg = matchingMsgs[cm];
        var cId = cMsg.getId();

        // Fast skip if already logged and NOT pending OCR (or if OCR budget is already spent)
        if (existingIds[cId]) {
          threadHasExisting = true;
          if (!ocrPendingById[cId] || (new Date().getTime() - startTime >= 16000)) {
            if (ocrPendingById[cId]) pendingOcrCount++;
            candidatesWithAtts.push({ msg: cMsg, alreadyDone: true, pdfAtt: null, photoCount: 0 });
            continue;
          }
        }

        var cAtts = cMsg.getAttachments();
        var cPdf = null;
        var cPhotos = 0;
        for (var a = 0; a < cAtts.length; a++) {
          var att = cAtts[a];
          var aName = (att.getName() || '').toLowerCase();
          var aType = (att.getContentType() || '').toLowerCase();
          if (aType === 'application/pdf' || aName.endsWith('.pdf')) {
            if (!cPdf) cPdf = att;
          } else if (aType.indexOf('image/') !== -1 || aName.endsWith('.jpg') || aName.endsWith('.jpeg') || aName.endsWith('.png') || aName.endsWith('.heic') || aName.endsWith('.heif')) {
            cPhotos++;
          }
        }
        if (cPdf) threadHasPdf = true;
        candidatesWithAtts.push({ msg: cMsg, alreadyDone: false, pdfAtt: cPdf, photoCount: cPhotos });
      }

      var seenThreadAuditKeys = {};
      for (var pIdx = 0; pIdx < candidatesWithAtts.length; pIdx++) {
        var item = candidatesWithAtts[pIdx];
        if (item.alreadyDone) {
          var exKey = existingJobDateById[item.msg.getId()];
          if (exKey) seenThreadAuditKeys[exKey] = true;
          skippedCount++;
          continue;
        }
        // Ignore reply messages in a thread if another message in the thread has the PDF or is already logged
        if ((threadHasPdf || threadHasExisting) && !item.pdfAtt) {
          continue;
        }
        // If no message in thread had a PDF, keep only the first message
        if (!threadHasPdf && pIdx > 0) {
          continue;
        }

        var msg = item.msg;
        var msgId = msg.getId();
        var subject = msg.getSubject() || '';
        var receivedDate = msg.getDate();
        var pdfAtt = item.pdfAtt;
        var photoCount = item.photoCount;

        // Parse baseline Job # and Date from Subject (e.g. "Project Site Audit Report 034-27 11-04-2026")
        var subjJob = '';
        var subjDateYmd = '';
        var sjMatch = subject.match(/Project\s+Site\s+Audit(?:\s+Report)?\s+(?:Job\s*#?\s*)?([0-9]{2,3}-[0-9]{2}(?:\.[0-9]+)?)/i) ||
                      subject.match(/\b([0-9]{2,3}-[0-9]{2}(?:\.[0-9]+)?)\b/);
        if (sjMatch) subjJob = sjMatch[1].trim();

        var sdMatch = subject.match(/\b(\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4})\b/);
        if (sdMatch) subjDateYmd = _normalizeSiteAuditDateYmd(sdMatch[1]);

        var threadAuditKey = (subjJob || '') + '__' + (subjDateYmd || '');
        if (threadAuditKey !== '__' && seenThreadAuditKeys[threadAuditKey]) {
          continue;
        }
        seenThreadAuditKeys[threadAuditKey] = true;

        // Attempt PDF OCR within 16s budget
        var pdfParsed = {
          auditDate: '',
          jobNumber: '',
          foreman: '',
          location: '',
          inspector: '',
          siteInspection: '',
          correctionsNeeded: ''
        };
        var ocrDone = false;
        var rowNotes = '';

        if (pdfAtt && typeof extractTextFromPDF === 'function') {
          var pdfSize = pdfAtt.getSize();
          if (pdfSize > 2.5 * 1024 * 1024) {
            rowNotes = 'PDF_OVER_OCR_LIMIT';
          } else if (new Date().getTime() - startTime < 16000) {
            try {
              var pdfText = extractTextFromPDF(pdfAtt, 2.5 * 1024 * 1024) || '';
              if (pdfText && pdfText.trim().length > 10) {
                pdfParsed = _parseSiteAuditPdfText(pdfText + '\n' + (msg.getPlainBody() || ''));
                ocrDone = true;
              } else {
                rowNotes = 'OCR_PENDING';
                pendingOcrCount++;
              }
            } catch (ocrErr) {
              Logger.log('scanSiteAuditEmails OCR error for ' + subject + ': ' + ocrErr);
              rowNotes = 'OCR_PENDING';
              pendingOcrCount++;
            }
          } else {
            rowNotes = 'OCR_PENDING';
            pendingOcrCount++;
          }
        } else {
          // Parse email plain body even if no PDF attached
          var bodyText = msg.getPlainBody() || '';
          if (bodyText.trim().length > 10) {
            pdfParsed = _parseSiteAuditPdfText(bodyText);
          }
          ocrDone = true;
        }

        var finalJob = pdfParsed.jobNumber || subjJob || '';
        var finalAuditDate = pdfParsed.auditDate || subjDateYmd || Utilities.formatDate(receivedDate, tz, 'yyyy-MM-dd');

        // Enforce targetYear filter when not scanning allYears
        var auditYr = parseInt(String(finalAuditDate).substring(0, 4), 10) || receivedDate.getFullYear();
        if (!allYears && auditYr !== targetYear && receivedDate.getFullYear() !== targetYear) {
          continue;
        }

        // Cross-reference Job Tracking (Job Tracking wins, PDF variation in parentheses)
        var jtLookup = finalJob
          ? (jtByJob[finalJob] || jtByJob[finalJob.replace(/^0+/, '')] || jtByJob[finalJob.replace(/\s*\([^)]*\)/g, '').trim()] || {})
          : {};
        var finalLocation = _mergeSiteAuditFieldWithJT(jtLookup.location, pdfParsed.location);
        var finalForeman = _mergeSiteAuditFieldWithJT(jtLookup.foreman, pdfParsed.foreman);

        // Compute Quarter from finalAuditDate (YYYY-MM-DD)
        var dParts = String(finalAuditDate).split('-');
        var qYear = dParts.length === 3 ? parseInt(dParts[0], 10) : receivedDate.getFullYear();
        var qMonth = dParts.length === 3 ? parseInt(dParts[1], 10) : (receivedDate.getMonth() + 1);
        var qNum = Math.floor((Math.max(1, qMonth) - 1) / 3) + 1;
        var quarterKey = qYear + '-Q' + qNum;

        var corrStr = pdfParsed.correctionsNeeded || (ocrDone ? 'No' : '');
        var statusStr = (corrStr.indexOf('Yes') === 0) ? 'Corrections Needed' : 'Logged';

        // Handle OCR_PENDING backfill update for an already-logged row
        if (ocrPendingById[msgId]) {
          if (ocrDone) {
            var pendingInfo = ocrPendingById[msgId];
            var updRow = pendingInfo.rowIndex;
            var cleanedNotes = pendingInfo.notes.replace(/\bOCR_PENDING\b/g, '').trim();
            var keepStatus = (pendingInfo.status === 'Reviewed') ? 'Reviewed' : statusStr;
            sheet.getRange(updRow, 2, 1, 8).setValues([[
              finalAuditDate,
              quarterKey,
              finalJob,
              finalLocation,
              finalForeman,
              pdfParsed.inspector || '',
              pdfParsed.siteInspection || '',
              corrStr
            ]]);
            sheet.getRange(updRow, 13, 1, 2).setValues([[keepStatus, cleanedNotes]]);
            delete ocrPendingById[msgId];
            updatedOcrCount++;
          }
          continue;
        }

        var rowVals = [
          Utilities.formatDate(receivedDate, tz, 'yyyy-MM-dd HH:mm:ss'),
          finalAuditDate,
          quarterKey,
          finalJob,
          finalLocation,
          finalForeman,
          pdfParsed.inspector || '',
          pdfParsed.siteInspection || '',
          corrStr,
          photoCount,
          msgId,
          pdfAtt ? pdfAtt.getName() : '',
          statusStr,
          rowNotes
        ];

        newRows.push(rowVals);
        existingIds[msgId] = true;
        newCount++;
      }
      }
      if (saHitTimeout) break;
    }

    if (newRows.length > 0) {
      sheet.getRange(sheet.getLastRow() + 1, 1, newRows.length, newRows[0].length).setValues(newRows);
      Logger.log('scanSiteAuditEmails: Added ' + newRows.length + ' site audits to ' + sheetName);
    }

    if ((newRows.length > 0 || updatedOcrCount > 0) && typeof patchSyncSnapshotInDrive === 'function') {
      try {
        var modMap = {};
        modMap[sheetName] = true;
        patchSyncSnapshotInDrive(modMap, false);
      } catch (snapErr) {
        Logger.log('scanSiteAuditEmails Drive snapshot patch warning: ' + snapErr);
      }
    }

    // Return complete updated table object for instant desktop DB update
    var fullData = sheet.getDataRange().getValues();
    var tableHeaders = fullData.length > 0 ? fullData[0] : [];
    var tableRows = [];
    for (var r = 1; r < fullData.length; r++) {
      var rObj = { _rowIdx: r + 1 };
      for (var c = 0; c < tableHeaders.length; c++) {
        rObj[tableHeaders[c]] = fullData[r][c];
      }
      tableRows.push(rObj);
    }

    return {
      success: true,
      newCount: newCount,
      updatedOcrCount: updatedOcrCount,
      skippedCount: skippedCount,
      pendingOcrCount: pendingOcrCount,
      totalInSheet: Math.max(0, fullData.length - 1),
      table: {
        name: sheetName,
        headers: tableHeaders,
        rows: tableRows,
        rowCount: tableRows.length
      }
    };
  } catch (err) {
    Logger.log('scanSiteAuditEmails error: ' + err);
    return { success: false, error: err.toString() };
  }
}

/**
 * Decodes common HTML entities and strips tags from an EcoOnline HTML cell.
 */
function _cleanEcoHtmlCell(cellHtml) {
  var s = String(cellHtml || '');
  s = s.replace(/<br\s*\/?>/gi, ' ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, function(_, num) {
      var code = parseInt(num, 10);
      return isNaN(code) ? '' : String.fromCharCode(code);
    });
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Strips "No JHA <date(s)>" submission-absence clauses so EcoOnline is used strictly
 * for JHA quality tracking (App Safety Compliance always wins on missing vs. submitted JHAs).
 * Categorizes remaining quality reasons and extracts affected quality dates.
 */
function _parseJhaFailureComments(rawComments, refDate) {
  var raw = String(rawComments || '').replace(/\s+/g, ' ').trim();
  if (!raw) {
    return {
      rawComments: '',
      qualityComments: '',
      hasQualityIssue: false,
      categories: [],
      affectedDates: []
    };
  }

  // Remove "No JHA <date(s)>" / "Missing JHA <date(s)>" clauses (including optional parenthesized notes) without eating subsequent quality notes
  var stripped = raw.replace(
    /(?:^|[\s,;.-]+)(?:no|missing)\s+jha'?s?(?:\s+(?:submitted|received|turned\s+in|on|for))?(?:\s*(?:[:\-]\s*)?(?:(?:and|&)\s+)?\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?(?:\s*(?:,|&|and|\-|to)\s*\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)*)?(?:\s*\([^)]*\))?(?=\s*(?:$|[,;.]|\b(?:no\s+(?:job|site|photo|pic|paperwork|sign|tailgate|ems)|crew|missing|incomplete|hazard|ppe|signature|sign|blank|wrong|did|not|only|need|please|identify|photo|paperwork)\b|[A-Z]))/gi,
    ' '
  );
  stripped = stripped
    .replace(/^[,;:\-\s]+/, '')
    .replace(/[,;:\-\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  var hasQualityIssue = stripped.length > 0;
  var categories = [];
  var catSeen = {};
  var addCat = function(lbl) {
    if (!catSeen[lbl]) {
      catSeen[lbl] = true;
      categories.push(lbl);
    }
  };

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

  // Extract affected dates ONLY from the quality portion (never from stripped "No JHA" clauses)
  var affectedDates = [];
  var dateSeen = {};
  if (hasQualityIssue) {
    var baseYear = (refDate instanceof Date && !isNaN(refDate.getTime())) ? refDate.getFullYear() : new Date().getFullYear();
    var refMonth = (refDate instanceof Date && !isNaN(refDate.getTime())) ? (refDate.getMonth() + 1) : (new Date().getMonth() + 1);
    var dateRe = /\b(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?\b/g;
    var dm;
    while ((dm = dateRe.exec(stripped)) !== null) {
      var mm = parseInt(dm[1], 10);
      var dd = parseInt(dm[2], 10);
      if (mm < 1 || mm > 12 || dd < 1 || dd > 31) continue;
      var yy = baseYear;
      if (dm[3]) {
        yy = parseInt(dm[3], 10);
        if (yy < 100) yy += 2000;
      } else {
        // Handle Dec/Jan year rollover cleanly
        if (refMonth === 1 && mm === 12) yy = baseYear - 1;
        else if (refMonth === 12 && mm === 1) yy = baseYear + 1;
      }
      var formatted = (mm < 10 ? '0' + mm : String(mm)) + '/' + (dd < 10 ? '0' + dd : String(dd)) + '/' + yy;
      if (!dateSeen[formatted]) {
        dateSeen[formatted] = true;
        affectedDates.push(formatted);
      }
    }
  }

  return {
    rawComments: raw,
    qualityComments: stripped,
    hasQualityIssue: hasQualityIssue,
    categories: categories,
    affectedDates: affectedDates
  };
}

/**
 * Parses an EcoOnline "JHA Completed w Failure Last Week" HTML email body into structured row objects.
 */
function _parseJhaFailureEmailHtml(htmlBody) {
  var results = [];
  var html = String(htmlBody || '');
  if (!html) return results;

  var trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  var tdRe = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
  var colDue = -1, colId = -1, colComments = -1, colResult = -1;
  var trMatch;

  while ((trMatch = trRe.exec(html)) !== null) {
    var rowHtml = trMatch[1];
    var rawCells = [];
    var cleanCells = [];
    var tdMatch;
    tdRe.lastIndex = 0;
    while ((tdMatch = tdRe.exec(rowHtml)) !== null) {
      rawCells.push(tdMatch[1]);
      cleanCells.push(_cleanEcoHtmlCell(tdMatch[1]));
    }
    if (cleanCells.length < 3) continue;

    // Detect table header row dynamically
    var lowCells = cleanCells.map(function(c) { return c.toLowerCase(); });
    if (colDue === -1) {
      var dIdx = -1, iIdx = -1, cIdx = -1, rIdx = -1;
      for (var h = 0; h < lowCells.length; h++) {
        if (lowCells[h].indexOf('due date') !== -1) dIdx = h;
        else if (lowCells[h].indexOf('id number') !== -1) iIdx = h;
        else if (lowCells[h].indexOf('comment') !== -1) cIdx = h;
        else if (lowCells[h].indexOf('result') !== -1) rIdx = h;
      }
      if (dIdx !== -1 && iIdx !== -1 && cIdx !== -1) {
        colDue = dIdx;
        colId = iIdx;
        colComments = cIdx;
        colResult = rIdx;
      }
      continue;
    }

    var dueRaw = cleanCells[colDue] || '';
    var idText = cleanCells[colId] || '';
    var idRawHtml = rawCells[colId] || '';
    var commentsRaw = cleanCells[colComments] || '';
    var resultText = colResult !== -1 ? (cleanCells[colResult] || '') : 'Fail';

    if (!dueRaw || !idText) continue;
    if (resultText && resultText.toLowerCase().indexOf('pass') !== -1) continue;

    // Extract base Job # (e.g. "011-27" from "011-27 Hamilton Transmission Dock")
    var jobMatch = idText.match(/^(?:job\s*#?\s*)?(\d{2,4}-\d{2})(?:\.\d+)?\b(.*)$/i);
    if (!jobMatch) continue;
    var baseJob = jobMatch[1].trim();
    var emailJobName = String(jobMatch[2] || '').replace(/^[\s\-:]+/, '').trim();

    // Extract clickable EcoOnline URL if present
    var hrefMatch = idRawHtml.match(/href\s*=\s*["']([^"']+)["']/i);
    var ecoLink = hrefMatch ? hrefMatch[1].replace(/&amp;/gi, '&').trim() : '';

    // Parse Due Date (e.g. "11/16/26 9:00 AM" or "11/16/2026")
    var dm = dueRaw.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (!dm) continue;
    var mm = parseInt(dm[1], 10);
    var dd = parseInt(dm[2], 10);
    var yy = parseInt(dm[3], 10);
    if (yy < 100) yy += 2000;
    var dueDateObj = new Date(yy, mm - 1, dd, 12, 0, 0);
    if (isNaN(dueDateObj.getTime())) continue;

    // Week Start = Sunday of the Due Date's week (matches Safety Compliance Week Start)
    var weekStartObj = new Date(dueDateObj.getFullYear(), dueDateObj.getMonth(), dueDateObj.getDate() - dueDateObj.getDay(), 12, 0, 0);

    var fmtUs = function(d) {
      var mStr = (d.getMonth() + 1) < 10 ? '0' + (d.getMonth() + 1) : String(d.getMonth() + 1);
      var dStr = d.getDate() < 10 ? '0' + d.getDate() : String(d.getDate());
      return mStr + '/' + dStr + '/' + d.getFullYear();
    };

    var parsedComment = _parseJhaFailureComments(commentsRaw, dueDateObj);

    results.push({
      weekStartStr: fmtUs(weekStartObj),
      weekStartMs: weekStartObj.getTime(),
      dueDateStr: fmtUs(dueDateObj),
      jobNumber: baseJob,
      emailJobName: emailJobName,
      ecoLink: ecoLink,
      rawComments: parsedComment.rawComments,
      qualityComments: parsedComment.qualityComments,
      hasQualityIssue: parsedComment.hasQualityIssue,
      categoriesStr: parsedComment.categories.join(', '),
      affectedDatesStr: parsedComment.affectedDates.join(', ')
    });
  }

  return results;
}

/**
 * Scans Gmail for EcoOnline Field iD weekly "JHA Completed w Failure Last Week" emails,
 * parses the HTML table, strips "No JHA <date>" submission-only clauses (Quality Only),
 * attributes each row by Job # + Week Start to the crew foreman, and logs to "JHA Failures".
 *
 * @param {Object} [options] - { daysBack: number, allHistory: boolean, rescan: boolean, maxThreads: number }
 * @return {Object} Scanning statistics and refreshed jha_failures table payload
 */
function scanJhaFailureEmails(options) {
  try {
    options = options || {};
    var startTime = Date.now();
    var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return { success: false, error: 'Active spreadsheet not accessible' };

    var sheetName = typeof SHEET_JHA_FAILURES !== 'undefined' ? SHEET_JHA_FAILURES : 'JHA Failures';
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      ensureRecommendedCompanionSheetsExist(ss);
      sheet = ss.getSheetByName(sheetName);
    }
    if (!sheet) return { success: false, error: 'JHA Failures sheet could not be created' };

    var lastRow = sheet.getLastRow();
    if (options.rescan === true && lastRow > 1) {
      sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).clearContent();
      lastRow = 1;
    }

    // Index existing rows for idempotent deduplication (by Week Start + Job # AND Email ID + Job #)
    var existingJobWeek = {};
    var existingEmailJob = {};
    var normalizeWeekKey = function(val) {
      if (val instanceof Date && !isNaN(val.getTime())) {
        var m = val.getMonth() + 1;
        var d = val.getDate();
        return (m < 10 ? '0' + m : String(m)) + '/' + (d < 10 ? '0' + d : String(d)) + '/' + val.getFullYear();
      }
      var s = String(val || '').trim();
      var mt = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
      if (!mt) return s;
      var mm = parseInt(mt[1], 10);
      var dd = parseInt(mt[2], 10);
      var yy = parseInt(mt[3], 10);
      if (yy < 100) yy += 2000;
      return (mm < 10 ? '0' + mm : String(mm)) + '/' + (dd < 10 ? '0' + dd : String(dd)) + '/' + yy;
    };

    if (lastRow > 1) {
      var existingVals = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();
      for (var e = 0; e < existingVals.length; e++) {
        var exW = normalizeWeekKey(existingVals[e][0]);
        var exJ = String(existingVals[e][2] || '').trim();
        var exEid = String(existingVals[e][13] || '').trim();
        if (exW && exJ) existingJobWeek[exJ + '|' + exW] = true;
        if (exEid && exJ) existingEmailJob[exEid + '|' + exJ] = true;
      }
    }

    // Build Safety Compliance (Job # + Week -> Foreman) and Job Tracking lookups for Job-#-first attribution
    var scByJobWeek = {};
    var scWeeksByJob = {};
    var scSheet = ss.getSheetByName(typeof SHEET_SAFETY_COMPLIANCE !== 'undefined' ? SHEET_SAFETY_COMPLIANCE : 'Safety Compliance');
    if (scSheet && scSheet.getLastRow() > 1) {
      var scData = scSheet.getDataRange().getValues();
      var scHdrs = scData[0].map(function(h) { return String(h || '').trim().toLowerCase(); });
      var cWeek = scHdrs.indexOf('week start') !== -1 ? scHdrs.indexOf('week start') : scHdrs.indexOf('week');
      var cJob = scHdrs.indexOf('job number') !== -1 ? scHdrs.indexOf('job number') : (scHdrs.indexOf('job #') !== -1 ? scHdrs.indexOf('job #') : scHdrs.indexOf('crew'));
      var cFm = scHdrs.indexOf('foreman');
      if (cWeek !== -1 && cJob !== -1 && cFm !== -1) {
        for (var sr = 1; sr < scData.length; sr++) {
          var sJobRaw = String(scData[sr][cJob] || '').trim();
          var sJobMatch = sJobRaw.match(/^(\d{2,4}-\d{2})/);
          if (!sJobMatch) continue;
          var sJob = sJobMatch[1];
          var sWeek = normalizeWeekKey(scData[sr][cWeek]);
          var sFm = String(scData[sr][cFm] || '').trim();
          if (!sWeek || !sFm) continue;
          scByJobWeek[sJob + '|' + sWeek] = sFm;
          if (!scWeeksByJob[sJob]) scWeeksByJob[sJob] = [];
          var wp = sWeek.split('/');
          var wMs = wp.length === 3 ? new Date(parseInt(wp[2], 10), parseInt(wp[0], 10) - 1, parseInt(wp[1], 10), 12, 0, 0).getTime() : 0;
          scWeeksByJob[sJob].push({ weekMs: wMs, foreman: sFm });
        }
      }
    }

    var jtByJob = {};
    var jtSheet = ss.getSheetByName(typeof SHEET_JOB_TRACKING !== 'undefined' ? SHEET_JOB_TRACKING : 'Job Tracking');
    if (jtSheet && jtSheet.getLastRow() > 1) {
      var jtData = jtSheet.getDataRange().getValues();
      var jtHdrs = jtData[0].map(function(h) { return String(h || '').trim().toLowerCase(); });
      var jColJob = jtHdrs.indexOf('job number') !== -1 ? jtHdrs.indexOf('job number') : (jtHdrs.indexOf('job #') !== -1 ? jtHdrs.indexOf('job #') : 0);
      var jColFm = jtHdrs.indexOf('foreman') !== -1 ? jtHdrs.indexOf('foreman') : (jtHdrs.indexOf('crew lead') !== -1 ? jtHdrs.indexOf('crew lead') : 1);
      var jColLoc = jtHdrs.indexOf('location') !== -1 ? jtHdrs.indexOf('location') : jtHdrs.indexOf('job location');
      var jColName = jtHdrs.indexOf('job name');
      for (var jr = 1; jr < jtData.length; jr++) {
        var jRaw = String(jtData[jr][jColJob] || '').trim();
        var jMatch = jRaw.match(/^(\d{2,4}-\d{2})/);
        if (!jMatch) continue;
        var jBase = jMatch[1];
        var jFm = String(jtData[jr][jColFm] || '').trim();
        var jLoc = jColLoc !== -1 ? String(jtData[jr][jColLoc] || '').trim() : '';
        if (jLoc && typeof getPhysicalLocation === 'function') {
          var phys = getPhysicalLocation(jLoc);
          if (typeof isStatusLocation === 'function' && isStatusLocation(jLoc) && !phys) jLoc = '';
          else if (phys) jLoc = phys;
        }
        var jName = jColName !== -1 ? String(jtData[jr][jColName] || '').trim() : '';
        jtByJob[jBase] = { foreman: jFm, location: jLoc, jobName: jName };
      }
    }

    var getFySiblings = function(jobNum) {
      var m = String(jobNum || '').match(/^(\d{2,4})-(\d{2})$/);
      if (!m) return [];
      var yy = parseInt(m[2], 10);
      var plus = m[1] + '-' + (yy + 1 < 10 ? '0' + (yy + 1) : String(yy + 1));
      var minus = yy > 0 ? (m[1] + '-' + (yy - 1 < 10 ? '0' + (yy - 1) : String(yy - 1))) : '';
      return minus ? [plus, minus] : [plus];
    };

    var resolveForemanForJobWeek = function(jobNum, weekStr, weekMs) {
      var lookupOne = function(jn) {
        if (scByJobWeek[jn + '|' + weekStr]) return scByJobWeek[jn + '|' + weekStr];
        var list = scWeeksByJob[jn];
        if (list && list.length > 0 && weekMs) {
          var bestFm = '';
          var bestDiff = Number.MAX_SAFE_INTEGER;
          for (var i = 0; i < list.length; i++) {
            var diff = Math.abs(list[i].weekMs - weekMs);
            if (diff < bestDiff) {
              bestDiff = diff;
              bestFm = list[i].foreman;
            }
          }
          if (bestFm) return bestFm;
        }
        if (jtByJob[jn] && jtByJob[jn].foreman) return jtByJob[jn].foreman;
        return '';
      };

      var direct = lookupOne(jobNum);
      if (direct) return direct;
      var sibs = getFySiblings(jobNum);
      for (var s = 0; s < sibs.length; s++) {
        var sibFm = lookupOne(sibs[s]);
        if (sibFm) return sibFm;
      }
      return '';
    };

    var resolveJtInfoForJob = function(jobNum) {
      if (jtByJob[jobNum]) return jtByJob[jobNum];
      var sibs = getFySiblings(jobNum);
      for (var s = 0; s < sibs.length; s++) {
        if (jtByJob[sibs[s]]) return jtByJob[sibs[s]];
      }
      return {};
    };

    var allHistory = options.allHistory === true || options.rescan === true;
    var daysBack = parseInt(options.daysBack, 10) || 30;
    var maxThreads = parseInt(options.maxThreads, 10) || 150;
    var dateFilter = allHistory ? '' : (' newer_than:' + daysBack + 'd');
    var query = 'from:noreply@ecompliance.com ("JHA Completed w Failure" OR "JHA received but Failure")' + dateFilter;

    var threads = GmailApp.search(query, 0, maxThreads) || [];

    var tz = Session.getScriptTimeZone() || 'America/Denver';
    var newRows = [];
    var newCount = 0;
    var qualityCount = 0;
    var skippedCount = 0;
    var hasMore = false;
    var jfBatchSize = 25;
    var jfHitTimeout = false;

    for (var jfChunkStart = 0; jfChunkStart < threads.length; jfChunkStart += jfBatchSize) {
      if (Date.now() - startTime > 20000) {
        hasMore = true;
        Logger.log('scanJhaFailureEmails: Approaching 20s Web App limit; saving ' + newRows.length + ' new rows.');
        break;
      }
      var jfChunk = threads.slice(jfChunkStart, Math.min(jfChunkStart + jfBatchSize, threads.length));
      var jfChunkMessages = GmailApp.getMessagesForThreads(jfChunk);

      for (var t = 0; t < jfChunkMessages.length; t++) {
        if (Date.now() - startTime > 20000) {
          hasMore = true;
          jfHitTimeout = true;
          Logger.log('scanJhaFailureEmails: Approaching 20s Web App limit; saving ' + newRows.length + ' new rows.');
          break;
        }
        var msgs = jfChunkMessages[t] || [];
        for (var m = 0; m < msgs.length; m++) {
          if (Date.now() - startTime > 20000) {
            hasMore = true;
            jfHitTimeout = true;
            break;
          }
          var msg = msgs[m];
          var msgId = msg.getId();
          var emailDt = msg.getDate();
          var emailDateStr = emailDt ? Utilities.formatDate(emailDt, tz, 'MM/dd/yyyy') : '';
          var parsedRows = _parseJhaFailureEmailHtml(msg.getBody());

          for (var p = 0; p < parsedRows.length; p++) {
            var item = parsedRows[p];
            var jwKey = item.jobNumber + '|' + item.weekStartStr;
            var ejKey = msgId + '|' + item.jobNumber;
            if (existingJobWeek[jwKey] || existingEmailJob[ejKey]) {
              skippedCount++;
              continue;
            }

            var jtInfo = resolveJtInfoForJob(item.jobNumber);
            var foreman = resolveForemanForJobWeek(item.jobNumber, item.weekStartStr, item.weekStartMs);
            var location = jtInfo.location || '';
            var jobName = jtInfo.jobName || item.emailJobName || '';

            newRows.push([
              item.weekStartStr,
              item.dueDateStr,
              item.jobNumber,
              jobName,
              foreman,
              location,
              item.rawComments,
              item.qualityComments,
              item.hasQualityIssue ? 'Yes' : 'No',
              item.categoriesStr,
              item.affectedDatesStr,
              item.ecoLink,
              emailDateStr,
              msgId
            ]);

            existingJobWeek[jwKey] = true;
            existingEmailJob[ejKey] = true;
            newCount++;
            if (item.hasQualityIssue) qualityCount++;
          }
        }
        if (jfHitTimeout) break;
      }
      if (jfHitTimeout) break;
    }

    if (newRows.length > 0) {
      sheet.getRange(sheet.getLastRow() + 1, 1, newRows.length, newRows[0].length).setValues(newRows);
      Logger.log('scanJhaFailureEmails: Added ' + newRows.length + ' rows (' + qualityCount + ' quality fails) to ' + sheetName);
    }

    if ((newRows.length > 0 || options.rescan === true) && typeof patchSyncSnapshotInDrive === 'function') {
      try {
        var modMap = {};
        modMap[sheetName] = true;
        patchSyncSnapshotInDrive(modMap, false);
      } catch (snapErr) {
        Logger.log('scanJhaFailureEmails Drive snapshot patch warning: ' + snapErr);
      }
    }

    // Return refreshed table payload for instant desktop localDB update
    var fullData = sheet.getDataRange().getValues();
    var tableHeaders = fullData.length > 0 ? fullData[0] : [];
    var tableRows = [];
    for (var r = 1; r < fullData.length; r++) {
      var rObj = { _rowIdx: r + 1 };
      for (var c = 0; c < tableHeaders.length; c++) {
        var cellVal = fullData[r][c];
        if (cellVal instanceof Date && !isNaN(cellVal.getTime())) {
          cellVal = Utilities.formatDate(cellVal, tz, 'MM/dd/yyyy');
        }
        rObj[tableHeaders[c]] = cellVal;
      }
      tableRows.push(rObj);
    }

    return {
      success: true,
      newCount: newCount,
      qualityCount: qualityCount,
      skippedCount: skippedCount,
      hasMore: hasMore,
      threadsScanned: threads.length,
      totalInSheet: Math.max(0, fullData.length - 1),
      table: {
        name: sheetName,
        headers: tableHeaders,
        rows: tableRows,
        rowCount: tableRows.length
      }
    };
  } catch (err) {
    Logger.log('scanJhaFailureEmails error: ' + err);
    return { success: false, error: err.toString() };
  }
}

/**
 * Deduplicates an equipment inventory sheet (Gloves, Sleeves, Blankets, MACKs, etc.)
 * Finds rows with identical Item # or Serial #, picks the most canonical row,
 * rewrites the sheet in a single batch, and clears any trailing rows.
 *
 * @param {string} sheetName - Name of the inventory sheet
 * @return {Object} Result summary { success, sheet, duplicatesRemoved, totalRows }
 */
function deduplicateInventorySheet(sheetName) {
  var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return { success: false, error: 'No active spreadsheet' };

  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return { success: false, error: 'Sheet not found: ' + sheetName };

  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 2 || lastCol < 1) {
    return { success: true, sheet: sheetName, duplicatesRemoved: 0, totalRows: lastRow };
  }

  var data = sheet.getRange(1, 1, lastRow, lastCol).getValues();

  // Detect header row index (0 or 1 if title row exists)
  var headerRowIdx = 0;
  var row0Count = data[0].filter(function(v) { return String(v || '').trim() !== ''; }).length;
  if (row0Count <= 2 && data.length > 1) {
    var row1Count = data[1].filter(function(v) { return String(v || '').trim() !== ''; }).length;
    if (row1Count >= 3) {
      headerRowIdx = 1;
    }
  }

  var headers = data[headerRowIdx];
  var rows = data.slice(headerRowIdx + 1);

  // Dynamically find item identifier column index from headers
  var idColIdx = 0;
  for (var c = 0; c < headers.length; c++) {
    var hName = String(headers[c] || '').toLowerCase().trim();
    if (hName === 'item #' || hName === 'item' || hName === 'glove' || hName === 'sleeve' || hName === 'blanket' || hName === 'mack' || hName === 'serial #' || hName === 'serial') {
      idColIdx = c;
      break;
    }
  }

  // Find columns for status, assigned to, and dates to score canonical row
  var statColIdx = -1;
  var assignedColIdx = -1;
  var testDateColIdx = -1;
  var dateAssignedColIdx = -1;
  for (var c = 0; c < headers.length; c++) {
    var h = String(headers[c] || '').toLowerCase().trim();
    if (h === 'status') statColIdx = c;
    else if (h === 'assigned to' || h === 'assigned') assignedColIdx = c;
    else if (h === 'test date' || h === 'cal date' || h === 'calibration date') testDateColIdx = c;
    else if (h === 'date assigned' || h === 'date') dateAssignedColIdx = c;
  }

  // Helper to score how "canonical" / up-to-date a row is
  function scoreRow(row, origIdx) {
    var score = 0;
    var stat = statColIdx !== -1 ? String(row[statColIdx] || '').trim().toLowerCase() : '';
    var assigned = assignedColIdx !== -1 ? String(row[assignedColIdx] || '').trim().toLowerCase() : '';

    // Active assignment is preferred over lost/failed/empty
    if (assigned && assigned !== 'on shelf' && assigned !== 'in stock' && assigned !== 'packed for testing' && assigned !== 'ready for test' && assigned !== 'packed for delivery' && assigned !== 'ready for delivery') {
      score += 100;
    } else if (assigned === 'on shelf' || assigned === 'in stock') {
      score += 50;
    }

    if (stat === 'assigned') score += 50;
    else if (stat === 'in stock' || stat === 'on shelf') score += 40;
    else if (stat === 'ready for test' || stat === 'in testing') score += 30;
    else if (stat === 'lost' || stat === 'failed rubber' || stat === 'retired') score += 10;

    // Prefer rows with valid dates
    if (dateAssignedColIdx !== -1 && row[dateAssignedColIdx]) {
      var dAssigned = row[dateAssignedColIdx];
      if (typeof dAssigned === 'string') dAssigned = new Date(dAssigned);
      if (dAssigned instanceof Date && !isNaN(dAssigned.getTime())) {
        score += Math.min(20, Math.floor(dAssigned.getTime() / (1000 * 60 * 60 * 24 * 365)));
      }
    }
    if (testDateColIdx !== -1 && row[testDateColIdx]) {
      var dTest = row[testDateColIdx];
      if (typeof dTest === 'string') dTest = new Date(dTest);
      if (dTest instanceof Date && !isNaN(dTest.getTime())) {
        score += Math.min(10, Math.floor(dTest.getTime() / (1000 * 60 * 60 * 24 * 365 * 2)));
      }
    }

    // Tie-breaker: prefer later rows in the sheet (more recently added)
    score += (origIdx / 10000);
    return score;
  }

  // Group rows by cleaned item identifier
  var groupMap = {};
  var duplicateCount = 0;

  for (var r = 0; r < rows.length; r++) {
    var row = rows[r];
    var rawId = String(row[idColIdx] || '').trim();
    if (!rawId) {
      // Keep rows without an ID (e.g. blank spacer or notes)
      var emptyKey = '__blank_' + r;
      groupMap[emptyKey] = [ { row: row, origIdx: r, score: 0 } ];
      continue;
    }
    var cleanId = rawId.replace(/^[#bBsS\-_]+/, '').trim().toLowerCase();
    if (!groupMap[cleanId]) {
      groupMap[cleanId] = [];
    } else {
      duplicateCount++;
    }
    groupMap[cleanId].push({
      row: row,
      origIdx: r,
      score: scoreRow(row, r)
    });
  }

  var matches155 = [];
  for (var mR = 0; mR < rows.length; mR++) {
    var checkId = String(rows[mR][idColIdx] || '').trim();
    if (checkId.indexOf('155') !== -1) {
      matches155.push({ r: mR + 2, raw: checkId, clean: checkId.replace(/^[#bBsS\-_]+/, '').trim().toLowerCase(), assigned: rows[mR][assignedColIdx] });
    }
  }

  // If no duplicates found, return early
  if (duplicateCount === 0) {
    return {
      success: true,
      sheet: sheetName,
      duplicatesRemoved: 0,
      totalRows: lastRow,
      idColHeader: headers[idColIdx],
      headerRowIdx: headerRowIdx,
      matches155: matches155
    };
  }

  // Build clean rows by selecting the best row for each key
  var cleanRows = [];
  var seenKeys = {};
  for (var r2 = 0; r2 < rows.length; r2++) {
    var rawId2 = String(rows[r2][idColIdx] || '').trim();
    var cleanId2 = rawId2 ? rawId2.replace(/^[#bBsS\-_]+/, '').trim().toLowerCase() : ('__blank_' + r2);
    if (seenKeys[cleanId2]) continue;
    seenKeys[cleanId2] = true;

    var candidates = groupMap[cleanId2];
    if (candidates.length === 1) {
      cleanRows.push(candidates[0].row);
    } else {
      // Pick candidate with highest score
      candidates.sort(function(a, b) { return b.score - a.score; });
      cleanRows.push(candidates[0].row);
    }
  }

  var fullGrid = [headers].concat(cleanRows);
  var targetWriteStart = headerRowIdx + 1; // 1-based start row in sheet

  // Write clean grid back to sheet
  sheet.getRange(targetWriteStart, 1, fullGrid.length, lastCol).setValues(fullGrid);

  // Clear trailing rows if any were removed
  var newTotalRows = targetWriteStart + fullGrid.length - 1;
  if (lastRow > newTotalRows) {
    sheet.getRange(newTotalRows + 1, 1, lastRow - newTotalRows, lastCol).clearContent();
    sheet.getRange(newTotalRows + 1, 1, lastRow - newTotalRows, lastCol).clearDataValidations();
  }

  SpreadsheetApp.flush();
  Logger.log('deduplicateInventorySheet: ' + sheetName + ' removed ' + duplicateCount + ' duplicate row(s). Rows now: ' + newTotalRows);
  if (typeof logEvent === 'function') {
    logEvent('Deduplicated ' + sheetName + ': removed ' + duplicateCount + ' duplicate row(s)', 'INFO');
  }

  return {
    success: true,
    sheet: sheetName,
    duplicatesRemoved: duplicateCount,
    totalRows: newTotalRows,
    idColHeader: headers[idColIdx],
    headerRowIdx: headerRowIdx
  };
}

/**
 * Deduplicates all equipment inventory sheets across the spreadsheet.
 */
function deduplicateAllInventorySheets() {
  var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return { success: false, error: 'No active spreadsheet' };

  var targetSheets = [
    typeof SHEET_GLOVES !== 'undefined' ? SHEET_GLOVES : 'Gloves',
    typeof SHEET_SLEEVES !== 'undefined' ? SHEET_SLEEVES : 'Sleeves',
    typeof SHEET_BLANKETS !== 'undefined' ? SHEET_BLANKETS : 'Blankets',
    typeof SHEET_MACKS !== 'undefined' ? SHEET_MACKS : 'MACKs',
    typeof SHEET_HV_TESTERS !== 'undefined' ? SHEET_HV_TESTERS : 'HV Testers',
    typeof SHEET_PHASING_SETS !== 'undefined' ? SHEET_PHASING_SETS : 'Phasing Sets',
    typeof SHEET_AED !== 'undefined' ? SHEET_AED : 'AED',
    typeof SHEET_GROUNDS !== 'undefined' ? SHEET_GROUNDS : 'Grounds',
    typeof SHEET_HOT_STICKS !== 'undefined' ? SHEET_HOT_STICKS : 'Hot Sticks'
  ];

  var results = [];
  var totalRemoved = 0;

  for (var i = 0; i < targetSheets.length; i++) {
    var sName = targetSheets[i];
    if (ss.getSheetByName(sName)) {
      try {
        var r = deduplicateInventorySheet(sName);
        if (r && r.duplicatesRemoved > 0) {
          totalRemoved += r.duplicatesRemoved;
          results.push(sName + ': ' + r.duplicatesRemoved + ' removed');
        }
      } catch (err) {
        Logger.log('deduplicateAllInventorySheets error on ' + sName + ': ' + err);
      }
    }
  }

  return {
    success: true,
    totalDuplicatesRemoved: totalRemoved,
    summary: results.length > 0 ? results.join(', ') : 'All inventory sheets clean (0 duplicates found)'
  };
}

/**
 * Scans Gmail for cert renewal photos and documents sent/received with subjects like:
 * "Emery Dewitt DL", "Josh Miller MEC", "1st Aid CPR", "Crane Evaluation", etc.
 *
 * @param {Object} [options] - { daysBack: number, maxThreads: number, folder: 'ALL'|'SENT'|'INBOX', query: string }
 * @return {Object} { success: boolean, count: number, certs: Array }
 */
function scanCertRenewalEmails(options) {
  try {
    options = options || {};
    var ss = typeof getActiveSpreadsheetSafe === 'function' ? getActiveSpreadsheetSafe() : SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return { success: false, error: 'Active spreadsheet not accessible' };

    var daysBack = parseInt(options.daysBack !== undefined ? options.daysBack : '60', 10);
    var maxThreads = parseInt(options.maxThreads || '0', 10);
    if (isNaN(maxThreads) || maxThreads <= 0) {
      if (daysBack >= 365 || daysBack === 0) {
        maxThreads = 500;
      } else if (daysBack >= 180) {
        maxThreads = 350;
      } else {
        maxThreads = 200;
      }
    }
    var maxResults = parseInt(options.maxResults || '40', 10);
    var scope = options.folder || 'ALL';

    // 1. Build list of CURRENTLY EMPLOYED workers (excluding previous/terminated employees)
    var knownEmployees = [];
    var previousEmployeesSet = {};
    var altNameToCanonical = {};

    // Ingest previousEmployees from options if provided
    if (Array.isArray(options.previousEmployees)) {
      for (var pi = 0; pi < options.previousEmployees.length; pi++) {
        var pn = String(options.previousEmployees[pi] || '').toLowerCase().trim();
        if (pn) previousEmployeesSet[pn] = true;
      }
    }

    // Check Previous Employees sheet if present
    try {
      var prevSheet = ss.getSheetByName('Previous Employees');
      if (prevSheet && prevSheet.getLastRow() > 1) {
        var prevData = prevSheet.getDataRange().getValues();
        for (var p = 1; p < prevData.length; p++) {
          var pName = String(prevData[p][0] || '').toLowerCase().trim();
          if (pName) previousEmployeesSet[pName] = true;
        }
      }
    } catch (prevErr) {
      Logger.log('Previous Employees sheet check note: ' + prevErr);
    }

    var activeEmployeesFromSheet = [];
    // Read Employees sheet for alternate names and previous status
    try {
      var empSheetRef = ss.getSheetByName(typeof SHEET_EMPLOYEES !== 'undefined' ? SHEET_EMPLOYEES : 'Employees');
      if (empSheetRef && empSheetRef.getLastRow() > 1) {
        var empGrid = empSheetRef.getDataRange().getValues();
        var nameColIdx = (typeof COLS !== 'undefined' && COLS.EMPLOYEES && COLS.EMPLOYEES.NAME) ? (COLS.EMPLOYEES.NAME - 1) : 0;
        var locColIdx = (typeof COLS !== 'undefined' && COLS.EMPLOYEES && COLS.EMPLOYEES.LOCATION) ? (COLS.EMPLOYEES.LOCATION - 1) : 2;
        var jobColIdx = (typeof COLS !== 'undefined' && COLS.EMPLOYEES && COLS.EMPLOYEES.JOB_NUMBER) ? (COLS.EMPLOYEES.JOB_NUMBER - 1) : 3;
        var lastDayColIdx = (typeof COLS !== 'undefined' && COLS.EMPLOYEES && COLS.EMPLOYEES.LAST_DAY) ? (COLS.EMPLOYEES.LAST_DAY - 1) : 11;
        var statColIdx = (typeof COLS !== 'undefined' && COLS.EMPLOYEES && COLS.EMPLOYEES.STATUS) ? (COLS.EMPLOYEES.STATUS - 1) : 17;
        var altColIdx = (typeof COLS !== 'undefined' && COLS.EMPLOYEES && COLS.EMPLOYEES.ALTERNATE_NAMES) ? (COLS.EMPLOYEES.ALTERNATE_NAMES - 1) : 16;

        var nowTime = new Date().getTime();
        for (var er = 1; er < empGrid.length; er++) {
          var eName = String(empGrid[er][nameColIdx] || '').trim();
          if (!eName || eName === '—' || eName.toLowerCase().indexOf('former') !== -1 || eName.toLowerCase().indexOf('vacant') !== -1) {
            continue;
          }
          var eLoc = String(empGrid[er][locColIdx] || '').toLowerCase().trim();
          var eStat = String(empGrid[er][statColIdx] || '').toLowerCase().trim();
          var eJob = String(empGrid[er][jobColIdx] || '').toLowerCase().trim();
          var eLastDay = empGrid[er][lastDayColIdx];

          var isPrev = (
            eLoc === 'previous employee' || eLoc.indexOf('previous') !== -1 ||
            eStat === 'previous employee' || eStat.indexOf('inactive') !== -1 || eStat.indexOf('terminated') !== -1 ||
            eJob.indexOf('previous') !== -1 || (eJob.indexOf('002-') === 0 && (eName.toLowerCase().indexOf('lost') !== -1 || eName.toLowerCase().indexOf('destroyed') !== -1)) ||
            previousEmployeesSet[eName.toLowerCase()]
          );

          if (eLastDay) {
            var lDate = new Date(eLastDay);
            if (!isNaN(lDate.getTime()) && lDate.getTime() <= nowTime) {
              isPrev = true;
            }
          }

          if (isPrev) {
            previousEmployeesSet[eName.toLowerCase()] = true;
          } else {
            activeEmployeesFromSheet.push(eName);
            var eAlt = String(empGrid[er][altColIdx] || '').trim();
            if (eAlt) {
              var altParts = eAlt.split(/[,;\/|]+/);
              for (var ap = 0; ap < altParts.length; ap++) {
                var apTrim = altParts[ap].trim();
                if (apTrim.length >= 3) {
                  altNameToCanonical[apTrim.toLowerCase()] = eName;
                }
              }
            }
          }
        }
      }
    } catch (empErr) {
      Logger.log('Employees sheet scan note: ' + empErr);
    }

    if (Array.isArray(options.activeEmployees) && options.activeEmployees.length > 0) {
      for (var aIdx = 0; aIdx < options.activeEmployees.length; aIdx++) {
        var actN = String(options.activeEmployees[aIdx] || '').trim();
        if (actN) knownEmployees.push(actN);
      }
    } else if (activeEmployeesFromSheet.length > 0) {
      knownEmployees = activeEmployeesFromSheet;
    }

    // Check Employee History sheet for departed employees (skip anyone who is active)
    try {
      if (ss) {
        var histSheetRef = ss.getSheetByName(typeof SHEET_EMPLOYEE_HISTORY !== 'undefined' ? SHEET_EMPLOYEE_HISTORY : 'Employee History');
        if (histSheetRef && histSheetRef.getLastRow() > 1) {
          var histGrid = histSheetRef.getDataRange().getValues();
          var hNameIdx = 1;
          var hEvIdx = -1;
          var hNotesIdx = -1;
          var hLocIdx = -1;
          for (var hc = 0; hc < histGrid[0].length; hc++) {
            var colHdr = String(histGrid[0][hc] || '').toLowerCase();
            if (colHdr.indexOf('name') !== -1) hNameIdx = hc;
            if (colHdr.indexOf('event') !== -1) hEvIdx = hc;
            if (colHdr.indexOf('note') !== -1 || colHdr.indexOf('detail') !== -1) hNotesIdx = hc;
            if (colHdr.indexOf('location') !== -1) hLocIdx = hc;
          }
          var activeEmpMap = {};
          for (var ka = 0; ka < knownEmployees.length; ka++) {
            activeEmpMap[knownEmployees[ka].toLowerCase()] = true;
          }
          for (var hr = 1; hr < histGrid.length; hr++) {
            var hn = String(histGrid[hr][hNameIdx] || '').toLowerCase().trim();
            if (hn && hn.length >= 3 && !/^\d{2}\/\d{2}\/\d{4}$/.test(hn)) {
              if (activeEmpMap[hn]) continue; // Never mark currently active employee as previous employee
              var ev = hEvIdx !== -1 ? String(histGrid[hr][hEvIdx] || '').toLowerCase() : '';
              var notes = hNotesIdx !== -1 ? String(histGrid[hr][hNotesIdx] || '').toLowerCase() : '';
              var loc = hLocIdx !== -1 ? String(histGrid[hr][hLocIdx] || '').toLowerCase() : '';
              if (
                ev.indexOf('depart') !== -1 || ev.indexOf('terminat') !== -1 || ev.indexOf('quit') !== -1 || ev.indexOf('fired') !== -1 || ev.indexOf('resign') !== -1 ||
                loc.indexOf('previous') !== -1 ||
                notes.indexOf('quit') !== -1 || notes.indexOf('terminated') !== -1 || notes.indexOf('departure') !== -1 || notes.indexOf('previous employee') !== -1
              ) {
                previousEmployeesSet[hn] = true;
              }
            }
          }
        }
      }
    } catch (histErr) {
      Logger.log('Employee History sheet scan note: ' + histErr);
    }

    // Ensure currently active employees are never treated as previous employees
    for (var ke = 0; ke < knownEmployees.length; ke++) {
      delete previousEmployeesSet[knownEmployees[ke].toLowerCase()];
    }

    // Sort employees by name length descending so longer full names match first
    knownEmployees.sort(function(a, b) { return b.length - a.length; });
    var knownEmployeesLower = knownEmployees.map(function(e) { return e.toLowerCase(); });

    // Exclusion filter for automated reports, newsletters, invoices, webinars, etc.
    var exclusionFilter = '-subject:("Job Hazard" OR "Safety Meeting" OR "Weekly Repairs" OR "Weekly Report" OR "Incident Report" OR "Safety Checklist" OR "Inspection Report" OR "Checklist Report" OR "Training Opportunities" OR "Newsletter" OR "Invoice" OR "Statement" OR "Receipt" OR "Payroll")';

    var baseQuery = 'has:attachment';
    if (options.query && String(options.query).trim()) {
      var customQ = String(options.query).trim();
      baseQuery += ' (' + customQ + ') ' + exclusionFilter;
    } else {
      // Default targeted subject query: matches cert renewal subject patterns and new hire cert emails
      var certKeywords = 'subject:(DL OR CDL OR MEC OR "Med Card" OR "Medical Card" OR "DOT Card" OR "1st Aid" OR CPR OR "First Aid" OR Crane OR Forklift OR "Pole Top" OR "Dig Safe" OR Rigging OR "new hire certs" OR "new hire cert" OR "new hire" OR "cert card" OR "cert cards" OR "cert photo" OR "cert proof")';
      baseQuery += ' ' + certKeywords + ' ' + exclusionFilter;
    }

    if (daysBack > 0) {
      baseQuery += ' newer_than:' + daysBack + 'd';
    }
    if (scope === 'SENT') {
      baseQuery = 'from:me ' + baseQuery;
    } else if (scope === 'INBOX') {
      baseQuery = 'to:me ' + baseQuery;
    }

    var threads = [];
    try {
      var pageSize = 100;
      var startIdx = 0;
      while (threads.length < maxThreads) {
        var toFetch = Math.min(pageSize, maxThreads - threads.length);
        var page = GmailApp.search(baseQuery, startIdx, toFetch);
        if (!page || page.length === 0) break;
        threads = threads.concat(page);
        if (page.length < toFetch) break;
        startIdx += page.length;
      }
    } catch (sErr) {
      Logger.log('scanCertRenewalEmails search error: ' + sErr);
      return { success: false, error: 'Gmail search failed: ' + (sErr.message || sErr) };
    }

    var results = [];
    var seenAttachmentHashes = {};
    var startTime = new Date().getTime();

    // Blacklist non-person entities from ever being treated as an employee name
    var nonPersonTerms = [
      'montana', 'outreach', 'state fund', 'safety wallet', 'referrals',
      'harassment', 'training', 'app errors', 'incident', 'report',
      'meeting', 'checklist', 'opportunity', 'opportunities', 'webinar',
      'newsletter', 'invoice', 'statement', 'receipt', 'payroll',
      'inspection', 'audit', 'renewal', 'update', 'safety assistant',
      'american red cross', 'red cross', 'osha in the news', 'safety tips',
      'pdf', 'jpg', 'jpeg', 'png', 'doc', 'docx', 'scanned', 'documents',
      'document', 'paperwork', 'packet', 'oregon', 'idaho', 'washington',
      'wyoming', 'new hire', 'hire certs', 'hire paperwork'
    ];

    function isNonPersonTerm(str) {
      var lower = String(str || '').toLowerCase();
      if (/\.(pdf|jpe?g|png|docx?)$/i.test(lower)) return true;
      for (var k = 0; k < nonPersonTerms.length; k++) {
        if (lower.indexOf(nonPersonTerms[k]) !== -1) return true;
      }
      return false;
    }

    function levenshteinDist(a, b) {
      if (a === b) return 0;
      if (!a.length) return b.length;
      if (!b.length) return a.length;
      var row = [];
      for (var i = 0; i <= b.length; i++) row[i] = i;
      for (var i = 1; i <= a.length; i++) {
        var prev = i;
        for (var j = 1; j <= b.length; j++) {
          var val = (b.charAt(j - 1) === a.charAt(i - 1)) ? row[j - 1] : Math.min(row[j - 1], prev, row[j]) + 1;
          row[j - 1] = prev;
          prev = val;
        }
        row[b.length] = prev;
      }
      return row[b.length];
    }

    // Match employee name
    function detectEmployeeName(text) {
      if (!text) return '';
      var clean = String(text)
        .replace(/^(fwd|re|fw):\s*/ig, '')
        .replace(/^(fwd|re|fw):\s*/ig, '')
        .trim();

      // 0. Dedicated New Hire format: "(Employee Name) New Hire Certs", "Employee Name New Hire Certs", "New Hire Certs - Employee Name", etc.
      var mNewHire1 = clean.match(/^(?:[([{]\s*)?([A-Za-z\s'.-]+?)(?:\s*[)}\]])?\s*(?:[-–—:]\s*)?new\s*hire\s*(?:certs?|certifications?|cards?|paperwork|docs?|documents?)/i);
      var mNewHire2 = !mNewHire1 ? clean.match(/new\s*hire\s*(?:certs?|certifications?|cards?|paperwork|docs?|documents?)\s*(?:[-–—:]\s*)?(?:[([{]\s*)?([A-Za-z\s'.-]+?)(?:\s*[)}\]])?$/i) : null;
      var newHireCand = mNewHire1 ? mNewHire1[1] : (mNewHire2 ? mNewHire2[1] : '');
      if (newHireCand) {
        var nhClean = newHireCand.replace(/[-–—:_()[\]{}#@!?,.]/g, ' ').replace(/\s+/g, ' ').trim();
        if (nhClean.length >= 3 && !isNonPersonTerm(nhClean)) {
          var nhWords = nhClean.split(' ');
          if (nhWords.length >= 2 && nhWords.length <= 4) {
            var nhFormatted = nhWords.map(function(w) { return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); }).join(' ');
            // Check if matches a known employee (exact or fuzzy/token-pair)
            for (var nke = 0; nke < knownEmployees.length; nke++) {
              var nEmp = knownEmployees[nke];
              if (previousEmployeesSet[nEmp.toLowerCase()]) continue;
              if (nEmp.toLowerCase() === nhFormatted.toLowerCase()) return nEmp;
              var nParts = nEmp.replace(/\s+(jr|sr|ii|iii|iv)\.?$/i, '').split(/\s+/);
              if (nParts.length >= 2) {
                var nFn = nParts[0].toLowerCase();
                var nLn = nParts[nParts.length - 1].toLowerCase();
                var cFn = nhWords[0].toLowerCase();
                var cLn = nhWords[nhWords.length - 1].toLowerCase();
                if ((cFn === nFn || levenshteinDist(cFn, nFn) <= 1) && (cLn === nLn || levenshteinDist(cLn, nLn) <= 1)) {
                  return nEmp;
                }
              }
            }
            if (!previousEmployeesSet[nhFormatted.toLowerCase()]) {
              return nhFormatted;
            }
          }
        }
      }

      // 1. Direct match on known active employees
      for (var i = 0; i < knownEmployees.length; i++) {
        var emp = knownEmployees[i];
        if (previousEmployeesSet[emp.toLowerCase()]) continue;
        var re = new RegExp('\\b' + emp.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&') + '\\b', 'i');
        if (re.test(clean)) {
          return emp;
        }
      }

      // 2. Check Alternate Names map
      for (var altKey in altNameToCanonical) {
        var altRe = new RegExp('\\b' + altKey.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&') + '\\b', 'i');
        if (altRe.test(clean)) {
          var canon = altNameToCanonical[altKey];
          if (!previousEmployeesSet[canon.toLowerCase()]) {
            return canon;
          }
        }
      }

      // 2.5 Inverted Full Name: Last, First or Last First or First Middle Last
      for (var invIdx = 0; invIdx < knownEmployees.length; invIdx++) {
        var kEmp = knownEmployees[invIdx];
        if (previousEmployeesSet[kEmp.toLowerCase()]) continue;
        var kParts = kEmp.replace(/\s+(jr|sr|ii|iii|iv)\.?$/i, '').split(/\s+/);
        if (kParts.length >= 2) {
          var kFn = kParts[0].replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
          var kLn = kParts[kParts.length - 1].replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
          var kInv1 = new RegExp('\\b' + kLn + '\\s*,\\s*' + kFn + '\\b', 'i');
          var kInv2 = new RegExp('\\b' + kLn + '\\s+' + kFn + '\\b', 'i');
          var kMid = new RegExp('\\b' + kFn + '\\s+[A-Za-z\'\\.-]+\\s+' + kLn + '\\b', 'i');
          if (kInv1.test(clean) || kInv2.test(clean) || kMid.test(clean)) {
            return kEmp;
          }
        }
      }

      // 2.6 Unique Last Name + Fuzzy First Name or Cert Keyword (handles typos, e.g. "Rile Cremer" -> "Riley Cremer")
      var cleanWords = clean.replace(/[^a-zA-Z0-9\s'-]/g, ' ').split(/\s+/);
      var wordsList = [];
      for (var cw = 0; cw < cleanWords.length; cw++) {
        if (cleanWords[cw].length >= 2) wordsList.push(cleanWords[cw]);
      }

      var hasCertKw = /\b(1st\s*aid|first\s*aid|cpr|dl|cdl|mec|medical\s*card|med\s*card|dot\s*card|crane|forklift|osha|msha|bnsf|pole\s*top|dig\s*safe|trench|rigging|cert|renewal|card)\b/i.test(clean);

      for (var w = 0; w < wordsList.length; w++) {
        var wordLow = wordsList[w].toLowerCase();
        if (wordLow === 'cert' || wordLow === 'card' || wordLow === 'license' || wordLow === 'renewal' || wordLow === 'medical' || wordLow === 'photo' || wordLow === 'scan' || wordLow === 'front' || wordLow === 'back') continue;

        var matchingEmps = [];
        for (var ke = 0; ke < knownEmployees.length; ke++) {
          var kn = knownEmployees[ke];
          if (previousEmployeesSet[kn.toLowerCase()]) continue;
          var p = kn.replace(/\s+(jr|sr|ii|iii|iv)\.?$/i, '').split(/\s+/);
          if (p.length >= 2 && p[p.length - 1].toLowerCase() === wordLow) {
            matchingEmps.push(kn);
          }
        }

        if (matchingEmps.length === 1) {
          var matchedEmp = matchingEmps[0];
          var mParts = matchedEmp.replace(/\s+(jr|sr|ii|iii|iv)\.?$/i, '').split(/\s+/);
          var mFn = mParts[0].toLowerCase();

          var fnFound = false;
          for (var ow = 0; ow < wordsList.length; ow++) {
            if (ow === w) continue;
            var oLow = wordsList[ow].toLowerCase();
            if (
              (oLow.length >= 3 && mFn.indexOf(oLow) === 0) ||
              (mFn.length >= 3 && oLow.indexOf(mFn) === 0) ||
              levenshteinDist(oLow, mFn) <= 1
            ) {
              fnFound = true;
              break;
            }
          }

          if (fnFound || (hasCertKw && wordLow.length >= 4)) {
            return matchedEmp;
          }
        } else if (matchingEmps.length > 1) {
          for (var me = 0; me < matchingEmps.length; me++) {
            var mCandidate = matchingEmps[me];
            var mcParts = mCandidate.replace(/\s+(jr|sr|ii|iii|iv)\.?$/i, '').split(/\s+/);
            var mcFn = mcParts[0].toLowerCase();
            for (var ow2 = 0; ow2 < wordsList.length; ow2++) {
              if (ow2 === w) continue;
              var oLow2 = wordsList[ow2].toLowerCase();
              if (
                (oLow2.length >= 3 && mcFn.indexOf(oLow2) === 0) ||
                levenshteinDist(oLow2, mcFn) <= 1
              ) {
                return mCandidate;
              }
            }
          }
        }
      }

      // 2.7 Token Pair Matching: First Name + Last Name co-occurrence with typo tolerance (e.g. "Gavin Rudd" -> "Gavin Ruud")
      var bestBackendCandidate = null;
      var bestBackendScore = -1;

      for (var fke = 0; fke < knownEmployees.length; fke++) {
        var fkn = knownEmployees[fke];
        if (previousEmployeesSet[fkn.toLowerCase()]) continue;
        var fParts = fkn.replace(/\s+(jr|sr|ii|iii|iv)\.?$/i, '').split(/\s+/);
        if (fParts.length < 2) continue;
        var fFn = fParts[0].toLowerCase();
        var fLn = fParts[fParts.length - 1].toLowerCase();

        for (var wi = 0; wi < wordsList.length; wi++) {
          var w1 = wordsList[wi].toLowerCase();
          for (var wj = 0; wj < wordsList.length; wj++) {
            if (wi === wj) continue;
            var w2 = wordsList[wj].toLowerCase();

            var fnD = levenshteinDist(w1, fFn);
            var lnD = levenshteinDist(w2, fLn);
            var maxLnD = fLn.length <= 4 ? 1 : 2;
            var maxFnD = fFn.length <= 4 ? 1 : 2;

            var tScore = -1;
            if (w1 === fFn && w2 === fLn) {
              tScore = 100;
            } else if (w1 === fFn && lnD <= maxLnD) {
              tScore = 90 - lnD * 10;
            } else if (w2 === fLn && fnD <= maxFnD) {
              tScore = 90 - fnD * 10;
            }

            if (tScore > bestBackendScore) {
              bestBackendScore = tScore;
              bestBackendCandidate = fkn;
            }
          }
        }
      }

      if (bestBackendCandidate && bestBackendScore >= 70) {
        return bestBackendCandidate;
      }

      // 3. Fallback heuristic: extract name from subject if subject matches "<First> <Last> <CertType>"
      var stripped = clean
        .replace(/\b(1st\s*aid|first\s*aid|fa|cpr|dl|cdl|driver'?s?\s*license|mec|medical\s*card|med\s*card|dot\s*card|crane|forklift|osha|msha|bnsf|pole\s*top|dig\s*safe|trench|rigging|signalperson|spotter|evaluation|eval|cards?|certs?|certification|new\s*hire|new|hire|hires|hiring|paperwork|packet|documents?|scanned|renewal|update|proof|photo|image|picture|scan|temp|updated)\b/ig, '')
        .replace(/[-–—:_()[\]{}#@!?,.]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (isNonPersonTerm(stripped)) return '';

      var words = stripped.split(' ');
      if (words.length >= 2 && words.length <= 3) {
        var candidate = words.map(function(w) {
          return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
        }).join(' ');
        if (/^[a-zA-Z\s'-]+$/.test(candidate) && words[0].length >= 2 && words[1].length >= 2) {
          if (!isNonPersonTerm(candidate) && !previousEmployeesSet[candidate.toLowerCase()]) {
            return candidate;
          }
        }
      }

      return '';
    }

    // Specialized per-attachment cert detector
    function detectAttachmentCert(subject, attFileName, attIdx, totalCount) {
      var s = String(subject || '').toLowerCase();
      var f = String(attFileName || '').toLowerCase();
      var combined = s + ' ' + f;

      var subHasCpr = /\bcpr\b/i.test(s);
      var subHas1stAid = /\b(1st\s*aid|first\s*aid|fa)\b/i.test(s);
      var fileHasCpr = /\bcpr\b/i.test(f);
      var fileHas1stAid = /\b(1st\s*aid|first\s*aid|fa)\b/i.test(f);

      var subHasDl = /\b(dl|cdl|driver'?s?\s*license)\b/i.test(s);
      var fileHasDl = /\b(dl|cdl|driver'?s?\s*license)\b/i.test(f);
      var isFront = /\b(front|face)\b/i.test(f) || /\bfront\b/i.test(s);
      var isBack = /\b(back|rear|reverse)\b/i.test(f) || /\bback\b/i.test(s);

      // DL Front / Back handling
      if (subHasDl || fileHasDl) {
        if (isBack) return 'DL (Back)';
        if (isFront) return 'DL (Front)';
        if (totalCount === 2) {
          return attIdx === 0 ? 'DL (Front)' : 'DL (Back)';
        }
        return 'DL';
      }

      // 1st Aid vs CPR handling
      if (subHasCpr && subHas1stAid) {
        if (fileHasCpr && !fileHas1stAid) return 'CPR';
        if (fileHas1stAid && !fileHasCpr) return '1st Aid';
        if (totalCount === 2) {
          return attIdx === 0 ? '1st Aid' : 'CPR';
        }
        return '1st Aid & CPR';
      }

      if (fileHasCpr || (subHasCpr && !subHas1stAid)) return 'CPR';
      if (fileHas1stAid || (subHas1stAid && !subHasCpr)) return '1st Aid';

      // Other standard certifications
      if (/\b(mec|medical\s*card|med\s*card|dot\s*card)\b/i.test(combined)) return 'MEC Expiration';
      if (/\b(crane\s*eval(uation)?)\b/i.test(combined)) return 'Crane Evaluation';
      if (/\bcrane\b/i.test(combined)) {
        if (/\b(checklist|inspection|pre-op|daily|repair)\b/i.test(combined)) {
          return 'Other Cert';
        }
        return 'Crane Cert';
      }
      if (/\b(rigging|signal(person)?|spotter)\b/i.test(combined)) return 'Rigging & Signaling/Signalperson & Spotter Cert';
      if (/\bforklift\b/i.test(combined)) return 'Forklift';
      if (/\b(pole\s*top|ptr)\b/i.test(combined)) return 'Pole Top Rescue';
      if (/\btrench\b/i.test(combined)) return 'OSHA Trench Comp Person';
      if (/\bosha\b/i.test(combined)) return 'OSHA 1910';
      if (/\bmsha\b/i.test(combined)) return 'MSHA';
      if (/\bbnsf\b/i.test(combined)) return 'BNSF';
      if (/\bdig\s*safe\b/i.test(combined)) return 'Dig Safe';

      return 'Other Cert';
    }

    for (var t = 0; t < threads.length; t++) {
      // 25-second circuit breaker to prevent Web App gateway timeout
      if (new Date().getTime() - startTime > 25000) {
        Logger.log('scanCertRenewalEmails: Web App timeout limit approached (25s). Halting loop and returning ' + results.length + ' certs.');
        break;
      }

      var thread = threads[t];
      var msgs = thread.getMessages();
      var threadHasCert = false;

      for (var m = 0; m < msgs.length; m++) {
        // If the thread already produced cert attachments from an earlier message, skip reply messages
        if (threadHasCert) break;

        var msg = msgs[m];
        var subject = String(msg.getSubject() || '').trim();
        var subLower = subject.toLowerCase();
        var isNewHireEmail = /\bnew\s*hire\b/i.test(subject);

        // 1. Fast blacklist check: exclude newsletters, automated reports, invoices, etc.
        if (
          subLower.indexOf('job hazard report') !== -1 ||
          subLower.indexOf('safety meeting report') !== -1 ||
          subLower.indexOf('weekly safety repairs') !== -1 ||
          subLower.indexOf('safety assistant weekly report') !== -1 ||
          subLower.indexOf('weekly report') !== -1 ||
          subLower.indexOf('incident report') !== -1 ||
          subLower.indexOf('safety checklist') !== -1 ||
          subLower.indexOf('checklist report') !== -1 ||
          subLower.indexOf('inspection report') !== -1 ||
          subLower.indexOf('vehicle inspection') !== -1 ||
          subLower.indexOf('equipment inspection') !== -1 ||
          subLower.indexOf('daily accomplishment') !== -1 ||
          subLower.indexOf('trip log') !== -1 ||
          subLower.indexOf('fuel receipt') !== -1 ||
          subLower.indexOf('mileage') !== -1 ||
          subLower.indexOf('montana state fund') !== -1 ||
          subLower.indexOf('training opportunities') !== -1 ||
          subLower.indexOf('training opportunity') !== -1 ||
          subLower.indexOf('newsletter') !== -1 ||
          subLower.indexOf('webinar') !== -1 ||
          subLower.indexOf('invoice') !== -1 ||
          subLower.indexOf('statement') !== -1 ||
          subLower.indexOf('receipt') !== -1 ||
          subLower.indexOf('billing') !== -1 ||
          subLower.indexOf('payroll') !== -1 ||
          subLower.indexOf('timecard') !== -1 ||
          subLower.indexOf('time card') !== -1 ||
          subLower.indexOf('expense report') !== -1
        ) {
          continue;
        }

        var rawAttachments = msg.getAttachments();
        if (!rawAttachments || rawAttachments.length === 0) continue;

        // 2. Filter valid image & PDF attachments and ignore tiny signature logos/QR codes/Outlook icons
        var validAttachments = [];
        for (var vi = 0; vi < rawAttachments.length; vi++) {
          var rAtt = rawAttachments[vi];
          var rType = String(rAtt.getContentType() || '').toLowerCase();
          var rName = String(rAtt.getName() || '').toLowerCase();
          var isHeic = rType.indexOf('heic') !== -1 || rType.indexOf('heif') !== -1 || rName.endsWith('.heic') || rName.endsWith('.heif');
          var isImg = rType.indexOf('image/') !== -1 || isHeic;
          var isPdf = rType.indexOf('application/pdf') !== -1 || rName.endsWith('.pdf');

          if (isImg || isPdf) {
            // Ignore checklists, inspection reports, timecards, receipts by filename
            if (/(checklist|inspection|pre-trip|post-trip|timecard|timesheet|fuel_receipt|receipt|invoice|statement)/i.test(rName)) {
              continue;
            }
            var attSize = rAtt.getSize();
            // Skip huge non-cert files > 25MB
            if (attSize > 25 * 1024 * 1024) continue;
            if (isImg) {
              // Ignore small signature logos, social icons, tracking pixels, and Outlook inline icons
              if (attSize > 0 && attSize < 12000) continue;
              if (!isNewHireEmail) {
                if (attSize > 0 && attSize < 25000) continue;
                if (/^image00\d\.(png|jpg|jpeg)$/i.test(rName) && attSize < 60000) continue;
              }
              if (/(logo|icon|banner|signature|social|avatar|linkedin|facebook|twitter)/i.test(rName)) continue;
            }
            validAttachments.push({
              att: rAtt,
              name: rAtt.getName() || '',
              contentType: isHeic ? 'image/heic' : (isPdf ? 'application/pdf' : rType),
              isHeic: isHeic,
              isPdf: isPdf,
              size: attSize,
              attIdx: vi
            });
          }
        }

        if (validAttachments.length === 0) continue;

        // 3. Employee detection: check subject, sender (from), body snippet, and fallback extraction
        var subjectEmp = detectEmployeeName(subject);
        if (subjectEmp && previousEmployeesSet[subjectEmp.toLowerCase()]) {
          continue; // Discard emails for departed employees
        }

        // Discard if subject or sender mentions ANY previous employee directly (skip blanket check for new hire emails)
        var subLowCheck = subject.toLowerCase();
        var isDepartedSubj = false;
        if (!isNewHireEmail) {
          for (var pEmpName in previousEmployeesSet) {
            if (pEmpName.length < 3) continue;
            var pRe = new RegExp('\\b' + pEmpName.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&') + '\\b', 'i');
            if (pRe.test(subLowCheck)) {
              isDepartedSubj = true;
              break;
            }
            var pParts = pEmpName.split(/\s+/);
            if (pParts.length >= 2 && pParts[0].length >= 3 && pParts[pParts.length - 1].length >= 3) {
              var fnRe = new RegExp('\\b' + pParts[0].replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&') + '\\b', 'i');
              var lnRe = new RegExp('\\b' + pParts[pParts.length - 1].replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&') + '\\b', 'i');
              if (fnRe.test(subLowCheck) && lnRe.test(subLowCheck)) {
                isDepartedSubj = true;
                break;
              }
            }
          }
        }
        if (isDepartedSubj) continue;

        var detectedEmp = subjectEmp;
        if (!detectedEmp) {
          var sender = String(msg.getFrom() || '');
          detectedEmp = detectEmployeeName(sender);
        }
        if (!detectedEmp) {
          try {
            var bodySnip = String(msg.getPlainBody() || '').substring(0, 300);
            detectedEmp = detectEmployeeName(bodySnip);
          } catch (bErr) {}
        }

        for (var a = 0; a < validAttachments.length; a++) {
          var vItem = validAttachments[a];
          var detectedCert = detectAttachmentCert(subject, vItem.name, a, validAttachments.length);

          // Discard if attachment filename mentions any previous employee
          var fLowCheck = String(vItem.name || '').toLowerCase();
          var isDepartedFile = false;
          if (!isNewHireEmail) {
            for (var pFileEmp in previousEmployeesSet) {
              if (pFileEmp.length < 3) continue;
              var pfRe = new RegExp('\\b' + pFileEmp.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&') + '\\b', 'i');
              if (pfRe.test(fLowCheck)) {
                isDepartedFile = true;
                break;
              }
            }
          }
          if (isDepartedFile) continue;

          // Check if attachment filename itself names the employee
          var attEmp = detectEmployeeName(vItem.name);
          var finalEmp = detectedEmp;
          if (!finalEmp || (attEmp && knownEmployeesLower.indexOf(attEmp.toLowerCase()) !== -1)) {
            finalEmp = attEmp || detectedEmp;
          }

          // Never return items for previous employees
          if (finalEmp && previousEmployeesSet[finalEmp.toLowerCase()]) {
            continue;
          }

          // If there are many attachments (e.g. > 2) and neither the subject nor the filename named a specific employee,
          // don't blindly assign the first body-snip employee to every attachment
          if (!attEmp && !subjectEmp && validAttachments.length > 2) {
            finalEmp = ''; // Let reviewer choose the employee from dropdown
          }

          // CRITICAL: Reject if NEITHER an employee nor a known certification was identified,
          // unless this is an explicit new hire certs email where pictures will be identified via OCR in the desktop app.
          var isNewHireEmail = /\bnew\s*hire\b/i.test(subject);
          if (!isNewHireEmail) {
            if (!finalEmp && detectedCert === 'Other Cert') {
              continue;
            }
            // If detectedCert is 'Other Cert', finalEmp MUST be a verified employee in knownEmployees
            if (detectedCert === 'Other Cert' && knownEmployees.length > 0 && finalEmp && knownEmployeesLower.indexOf(finalEmp.toLowerCase()) === -1) {
              continue;
            }
          }
          if (finalEmp && isNonPersonTerm(finalEmp)) {
            continue;
          }

          // Deduplicate by name and size if already seen in same scan
          var hashKey = vItem.name + '_' + vItem.size;
          if (seenAttachmentHashes[hashKey]) continue;
          seenAttachmentHashes[hashKey] = true;

          var msgDate = msg.getDate();
          var dateStr = '';
          if (msgDate instanceof Date && !isNaN(msgDate.getTime())) {
            var mo = msgDate.getMonth() + 1;
            var dy = msgDate.getDate();
            var yr = msgDate.getFullYear();
            dateStr = (mo < 10 ? '0' + mo : mo) + '/' + (dy < 10 ? '0' + dy : dy) + '/' + yr;
          }

          results.push({
            id: msg.getId() + '_' + vItem.attIdx,
            messageId: msg.getId(),
            attIdx: vItem.attIdx,
            date: dateStr,
            from: msg.getFrom(),
            to: msg.getTo(),
            subject: subject,
            employeeName: finalEmp,
            certType: detectedCert,
            fileName: vItem.name || ('cert_attachment_' + Date.now() + (vItem.isPdf ? '.pdf' : (vItem.isHeic ? '.heic' : '.jpg'))),
            contentType: vItem.contentType,
            isHeic: vItem.isHeic,
            isPdf: vItem.isPdf,
            fileSize: vItem.size,
            base64Data: '' // Ultra-fast metadata return; full image loaded asynchronously on demand!
          });

          threadHasCert = true;
          if (results.length >= maxResults) break;
        }

        if (results.length >= maxResults) break;
      }

      if (results.length >= maxResults) break;
    }

    Logger.log('scanCertRenewalEmails finished in ' + ((new Date().getTime() - startTime)/1000).toFixed(1) + 's with ' + results.length + ' certs found.');
    return {
      success: true,
      count: results.length,
      daysBack: daysBack,
      scope: scope,
      certs: results
    };
  } catch (err) {
    Logger.log('scanCertRenewalEmails fatal error: ' + err);
    return { success: false, error: err.toString() };
  }
}

/**
 * Retrieves the full base64 image or PDF data for a single cert email attachment on demand.
 * This guarantees lightning-fast scans without hitting Google Web App execution timeouts.
 *
 * @param {string} messageId - The Gmail message ID
 * @param {number|string} attIdx - The attachment index on the message
 * @return {Object} { success: boolean, base64Data: string, contentType: string, fileName: string }
 */
function getCertEmailAttachment(messageId, attIdx) {
  try {
    if (!messageId) return { success: false, error: 'Missing messageId' };
    var msg = GmailApp.getMessageById(messageId);
    if (!msg) return { success: false, error: 'Message not found: ' + messageId };
    var atts = msg.getAttachments();
    var idx = parseInt(attIdx || '0', 10);
    if (!atts || idx >= atts.length) return { success: false, error: 'Attachment index out of bounds' };
    var att = atts[idx];
    var bytes = att.getBytes();
    if (bytes.length > 20 * 1024 * 1024) {
      return { success: false, isTooLarge: true, fileSize: bytes.length, error: 'Document is too large (' + (bytes.length / 1024 / 1024).toFixed(1) + ' MB)' };
    }
    var rType = String(att.getContentType() || '').toLowerCase();
    var rName = String(att.getName() || '').toLowerCase();
    var isHeic = rType.indexOf('heic') !== -1 || rType.indexOf('heif') !== -1 || rName.endsWith('.heic') || rName.endsWith('.heif');
    var isPdf = rType.indexOf('application/pdf') !== -1 || rName.endsWith('.pdf');
    var contentType = isHeic ? 'image/heic' : (isPdf ? 'application/pdf' : rType);
    var b64 = Utilities.base64Encode(bytes);
    return {
      success: true,
      contentType: contentType,
      isHeic: isHeic,
      isPdf: isPdf,
      fileName: att.getName(),
      base64Data: 'data:' + contentType + ';base64,' + b64,
      fileSize: bytes.length
    };
  } catch (err) {
    Logger.log('getCertEmailAttachment error: ' + err);
    return { success: false, error: err.toString() };
  }
}



