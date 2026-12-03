/**
 * SMS Dialog Engine for Safety Assistant Desktop
 * Matches Google Sheets DashboardSMSDialogV2 with full interactive templates for 1st Aid/CPR and specific certs
 */

class SMSDialogEngine {
  constructor(db) {
    this.db = db;
    this.currentContext = null;
  }

  init() {
    console.log('SMSDialogEngine initialized');
  }

  /**
   * Returns true specifically for Crane Certification (excludes Crane Evaluation).
   */
  isCraneCertType(certType) {
    const ct = String(certType || '').toLowerCase().trim();
    return ct.includes('crane') && !ct.includes('eval');
  }

  /**
   * Parses the Expiring Certs "SMS" column into independent SMS Notification
   * and Crane Class Enrollment states (e.g. "Sent 11/30/2026 | Enrolled 12/01/2026").
   */
  parseCertSmsStatus(rawVal) {
    const raw = String(rawVal || '').trim();
    const result = {
      raw,
      hasSmsNotif: false,
      smsKind: null,
      smsDate: '',
      smsSegment: '',
      isEnrolled: false,
      enrolledDate: '',
      enrolledSegment: ''
    };
    if (!raw) return result;

    const segments = raw.split('|').map(s => s.trim()).filter(Boolean);
    segments.forEach(seg => {
      const segLower = seg.toLowerCase();
      if (segLower.includes('send sms') || segLower === 'no phone') {
        return;
      }
      if (segLower.includes('enrolled')) {
        result.isEnrolled = true;
        result.enrolledSegment = seg;
        result.enrolledDate = seg
          .replace(/^(?:🏗️\s*|🎓\s*|✅\s*)?/u, '')
          .replace(/^(?:crane\s*)?(?:class\s*)?enrolled\s*:?\s*/i, '')
          .trim();
        return;
      }
      if (
        segLower.includes('sent') ||
        segLower.includes('notified') ||
        segLower.includes('instruction') ||
        segLower.includes('registered')
      ) {
        result.hasSmsNotif = true;
        result.smsSegment = seg;
        if (segLower.includes('instruction') || segLower.includes('registered')) {
          result.smsKind = 'instructions';
        } else if (segLower.includes('notified')) {
          result.smsKind = 'notified';
        } else {
          result.smsKind = 'sent';
        }
        result.smsDate = seg
          .replace(/^(?:💬\s*|📱\s*|✅\s*|📋\s*)?/u, '')
          .replace(/^instructions?\s*sent\s*:?\s*/i, '')
          .replace(/^sent\s*:?\s*/i, '')
          .replace(/^notified\s*:?\s*/i, '')
          .replace(/^registered\s*:?\s*/i, '')
          .replace(/^sms\s*:?\s*/i, '')
          .trim();
      }
    });

    return result;
  }

  /**
   * Composes SMS Notification + optional Crane Class Enrollment into one clean
   * cell value stored in the Expiring Certs "SMS" column.
   */
  composeCertSmsStatus(smsSegment, enrolledSegment) {
    const parts = [];
    const s = String(smsSegment || '').trim();
    const e = String(enrolledSegment || '').trim();
    if (s) parts.push(s);
    if (e) parts.push(e);
    return parts.join(' | ');
  }

  /**
   * Finds the matching Expiring Certs row reliably by row index (verified) or
   * employee name + certification type (distinguishing Crane Cert vs Crane Evaluation).
   */
  findExpiringCertRow(certsTable, employeeName, certType, rowIdx = null) {
    if (!certsTable || !Array.isArray(certsTable.rows)) return null;
    const empNorm = String(employeeName || '').toLowerCase().trim();
    const certNorm = String(certType || '').toLowerCase().trim();
    const targetIsEval = certNorm.includes('eval');

    const matchesRow = (r, strict = true) => {
      const rEmp = String(r['Employee Name'] || r['Employee'] || r['Name'] || Object.values(r)[0] || '').toLowerCase().trim();
      const rType = String(r['Item Type'] || r['Cert Type'] || r['Certification'] || r['Type'] || '').toLowerCase().trim();
      if (!rEmp || !rType) return false;
      const empOk = strict
        ? rEmp === empNorm
        : (rEmp === empNorm || rEmp.includes(empNorm) || empNorm.includes(rEmp));
      if (!empOk) return false;
      if (certNorm.includes('crane') && rType.includes('crane') && (rType.includes('eval') !== targetIsEval)) {
        return false;
      }
      return strict
        ? rType === certNorm
        : (rType === certNorm || rType.includes(certNorm) || certNorm.includes(rType));
    };

    if (rowIdx !== null && rowIdx !== undefined) {
      const byIdx = certsTable.rows.find(r => r._rowIdx === rowIdx) ||
        (typeof rowIdx === 'number' && rowIdx >= 2 ? certsTable.rows[rowIdx - 2] : null);
      if (byIdx && (!empNorm || !certNorm || matchesRow(byIdx, false))) {
        return byIdx;
      }
    }

    if (empNorm && certNorm) {
      return certsTable.rows.find(r => matchesRow(r, true)) ||
        certsTable.rows.find(r => matchesRow(r, false)) ||
        null;
    }

    return null;
  }

  /**
   * Toggles (or sets) Crane Class enrollment confirmation on an employee's Crane Cert
   * while preserving any existing SMS Notification confirmation in the same SMS column.
   */
  async toggleCraneClassEnrolled(employeeName, certType, rowIdx = null, explicitState = null) {
    if (window.currentRoleMode === 'view_only') return;

    const snap = (this.db && typeof this.db.getSnapshot === 'function')
      ? this.db.getSnapshot()
      : (this.db ? this.db.snapshot : null);
    const certsTable = snap && snap.tables ? (snap.tables['expiring_certs'] || snap.tables['Expiring Certs']) : null;
    if (!certsTable || !certsTable.rows) return;

    const headers = certsTable.headers || [];
    let colIdx = headers.findIndex(h => /^sms/i.test(String(h || '').trim())) + 1;
    if (colIdx <= 0) colIdx = 9;

    const matchedRow = this.findExpiringCertRow(certsTable, employeeName, certType, rowIdx);
    if (!matchedRow) {
      if (typeof window.showToast === 'function') {
        window.showToast(`Could not find ${certType || 'Crane Cert'} record for ${employeeName}.`, 'error');
      }
      return;
    }

    let targetRowIdx = matchedRow._rowIdx;
    if (!targetRowIdx) {
      const idxInRows = certsTable.rows.indexOf(matchedRow);
      if (idxInRows !== -1) {
        targetRowIdx = idxInRows + 2;
        matchedRow._rowIdx = targetRowIdx;
      } else {
        targetRowIdx = rowIdx;
      }
    }

    const oldSmsVal = String(matchedRow['SMS'] || '').trim();
    const parsed = this.parseCertSmsStatus(oldSmsVal);
    const nextEnrolled = explicitState !== null ? Boolean(explicitState) : !parsed.isEnrolled;

    const todayStr = new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
    const nextEnrolledSegment = nextEnrolled ? `Enrolled ${todayStr}` : '';
    const newSmsVal = this.composeCertSmsStatus(parsed.smsSegment, nextEnrolledSegment);

    const rowEmpName = String(matchedRow['Employee Name'] || matchedRow['Employee'] || matchedRow['Name'] || employeeName || '').trim();
    const rowCertType = String(matchedRow['Item Type'] || matchedRow['Cert Type'] || matchedRow['Certification'] || certType || 'Crane Cert').trim();

    matchedRow['SMS'] = newSmsVal;
    if (certsTable.rawGrid && targetRowIdx && certsTable.rawGrid[targetRowIdx - 1]) {
      certsTable.rawGrid[targetRowIdx - 1][colIdx - 1] = newSmsVal;
    }

    if (this.db && typeof this.db.addMutation === 'function') {
      await this.db.addMutation({
        action: 'UPDATE_CELL',
        sheetName: certsTable.name || 'Expiring Certs',
        tableKey: 'expiring_certs',
        row: targetRowIdx,
        col: colIdx,
        header: headers[colIdx - 1] || 'SMS',
        itemIdentifier: `${rowEmpName} | ${rowCertType}`,
        employeeName: rowEmpName,
        certName: rowCertType,
        itemType: rowCertType,
        oldValue: oldSmsVal,
        value: newSmsVal
      });
    }

    if (this.db && typeof this.db.saveLocalSnapshot === 'function') {
      await this.db.saveLocalSnapshot();
    } else if (this.db && typeof this.db.persistSnapshot === 'function') {
      await this.db.persistSnapshot(snap);
    }

    // Refresh Expiring Certs view and active sheet view
    if (window.sheetNavigator) {
      if (
        typeof window.sheetNavigator.renderExpiringCerts === 'function' &&
        (window.sheetNavigator.currentSheetKey === 'expiring_certs' ||
          document.getElementById('expiring-certs-view')?.classList.contains('active'))
      ) {
        window.sheetNavigator.renderExpiringCerts();
      } else if (typeof window.sheetNavigator.renderActiveView === 'function') {
        window.sheetNavigator.renderActiveView();
      } else if (typeof window.sheetNavigator.renderCurrentSheet === 'function') {
        window.sheetNavigator.renderCurrentSheet();
      }
    }

    // Refresh Employee Profile modal if currently open for this employee
    if (window.employeeProfileEngine && window.employeeProfileEngine.currentEmployeeData) {
      const profileEmp = String(window.employeeProfileEngine.currentEmployeeData.displayName || '').toLowerCase().trim();
      if (profileEmp === rowEmpName.toLowerCase() || profileEmp.includes(rowEmpName.toLowerCase()) || rowEmpName.toLowerCase().includes(profileEmp)) {
        const match = (window.employeeProfileEngine.currentEmployeeData.certifications || []).find(c => {
          const ct = String(c.certType || '').toLowerCase().trim();
          const targetCt = rowCertType.toLowerCase();
          if (ct.includes('crane') && targetCt.includes('crane') && (ct.includes('eval') !== targetCt.includes('eval'))) {
            return false;
          }
          return ct === targetCt || ct.includes(targetCt) || targetCt.includes(ct);
        });
        if (match) {
          match.smsStatus = newSmsVal;
          const modalBody = document.getElementById('employee-profile-modal-body');
          if (modalBody) window.employeeProfileEngine.renderModalContent(modalBody);
        }
      }
    }

    // Update Crane status bar inside SMS modal if it's currently open on this cert
    if (
      this.currentContext &&
      this.currentContext.type === 'cert' &&
      this.currentContext.isCraneCert &&
      String(this.currentContext.employeeName || '').toLowerCase().trim() === rowEmpName.toLowerCase()
    ) {
      this.currentContext.existingSmsRaw = newSmsVal;
      const statusBox = document.getElementById('dt-sms-crane-enrollment-status');
      if (statusBox) {
        statusBox.innerHTML = this._buildCraneModalStatusInnerHtml(this.currentContext);
      }
    }

    if (typeof window.showToast === 'function') {
      if (nextEnrolled) {
        window.showToast(`🏗️ Marked ${rowEmpName} as enrolled in Crane Class (${todayStr})`, 'success');
      } else {
        window.showToast(`↩️ Unmarked Crane Class enrollment for ${rowEmpName}`, 'info');
      }
    }
  }

  /**
   * Builds the live Crane Cert tracking status strip inside the SMS modal
   */
  _buildCraneModalStatusInnerHtml(ctx) {
    const parsed = this.parseCertSmsStatus(ctx.existingSmsRaw || '');
    const isReadOnly = window.currentRoleMode === 'view_only';
    const smsBadgeHtml = parsed.hasSmsNotif
      ? `<span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.45); font-size: 11px; padding: 3px 8px; border-radius: 5px; font-weight: 700; display: inline-flex; align-items: center; gap: 4px;">
           ${parsed.smsKind === 'notified' ? '✅ Notified' : '📱 SMS Sent'}${parsed.smsDate ? `: ${this.escapeHtml(parsed.smsDate)}` : ''}
         </span>`
      : `<span style="font-size: 11.5px; color: var(--text-muted); font-weight: 600;">⏳ SMS not logged yet</span>`;

    return `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          <span style="font-size: 11.5px; font-weight: 700; color: var(--text-secondary);">Tracking:</span>
          ${smsBadgeHtml}
          ${parsed.isEnrolled ? `
            <span class="badge" style="background: rgba(14, 165, 233, 0.2); color: #38bdf8; border: 1px solid rgba(14, 165, 233, 0.5); font-size: 11px; padding: 3px 8px; border-radius: 5px; font-weight: 700; display: inline-flex; align-items: center; gap: 4px;">
              🏗️ Class Enrolled${parsed.enrolledDate ? `: ${this.escapeHtml(parsed.enrolledDate)}` : ''}
            </span>
          ` : ''}
        </div>
        ${!isReadOnly ? `
          <label style="display: inline-flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 700; color: ${parsed.isEnrolled ? '#38bdf8' : '#e2e8f0'}; cursor: pointer; user-select: none; padding: 4px 10px; border-radius: 6px; background: ${parsed.isEnrolled ? 'rgba(14, 165, 233, 0.16)' : 'rgba(255,255,255,0.04)'}; border: 1px solid ${parsed.isEnrolled ? 'rgba(56, 189, 248, 0.5)' : 'rgba(148, 163, 184, 0.35)'};">
            <input type="checkbox" ${parsed.isEnrolled ? 'checked' : ''} onchange="window.smsDialogEngine.toggleCraneClassEnrolled('${this.escapeJs(ctx.employeeName)}', '${this.escapeJs(ctx.certType)}', ${ctx.rowIdx !== null && ctx.rowIdx !== undefined ? ctx.rowIdx : 'null'}, this.checked)" style="accent-color: #0ea5e9; width: 15px; height: 15px; cursor: pointer;">
            <span>🏗️ Enrolled in Crane Class</span>
          </label>
        ` : ''}
      </div>
    `;
  }

  /**
   * Returns default SMS template stock messages matching Google Sheets
   */
  getDefaultTemplates() {
    return {
      safety_missing_jha: 'Hi {firstName}, we did not receive a JHA for {dates} from your crew. This is just a reminder not to miss {itThem} this week. Was there an issue turning {itThem} in that you need help with?',
      safety_missing_weekly: 'Hi {firstName}, we did not receive a Weekly Safety Meeting for the week of {weekOf} from your crew. This is just a reminder not to miss it this week. Was there an issue turning it in that you need help with?',
      safety_late_submission: 'Hi {firstName}, the {reportType} for {dates} was received late. Be sure to submit it in the same week that it is due.',
      equipment_changeout: 'Hi {firstName}, your {itemType} for job {jobNum} is due for change-out on {changeOutDate}. Please coordinate with your foreman to return the current set and collect your new set.',
      certs_general: 'Hi {firstName}, your {certName} {expirationStatus}. Can you send me a picture of your new one?',
      'cert_1st aid': 'Hi {firstName}, your 1st Aid cert {expirationStatus}.',
      'cert_cpr': 'Hi {firstName}, your CPR cert {expirationStatus}.',
      'cert_dl': "Hi {firstName}, your Driver's License {expirationStatus}. Can you send me a picture (front and back) of your new one?",
      'cert_mec expiration': 'Hi {firstName}, your DOT Medical Card {expirationStatus} on {expirationDate}. Can you send me a picture of your new one?',
      'cert_harassment training': 'Hi {firstName}, your Harassment Training {expirationStatus}. Can you let me know when you get it done? This is required by the NJATC if you are going to be assigned apprentices and the Federal Govt in general. Go to SafetyWallet.org or the mobile app, sign in with your last name and phone number, upper left is a menu with Training and then On Line Training. Make sure you take the 65 minute class and not the 120 minute class. If you have trouble logging in call Safety Wallet at 424-342-7233 and they can get you straightened out.',
      'cert_crane cert': 'Hi {firstName}, your Crane Cert is expiring and needs to be renewed. There is a class at MSLCAT starting {startDate} and ending {endDate}. You will need to contact MSLCAT directly to register: Phone: (801) 562-2929 Email: office@mslcat.org Website: mslcat.org (Mon-Fri 7:30am-4pm MT). Have your Name, Email Address, and last 4 of your SSN ready when you call. Let me know when you get signed up!',
      'cert_crane evaluation': 'Hi {firstName}, your Crane Evaluation {expirationStatus}. Please let me know when you have scheduled your renewal evaluation.',
      'cert_pole top rescue': 'Hi {firstName}, your Pole Top Rescue certification {expirationStatus}. Please let me know when you have scheduled your annual re-evaluation.',
      'cert_forklift': 'Hi {firstName}, your Forklift Operator certification {expirationStatus}. Can you send me a copy of your new card when completed?',
      'cert_forklift operator safety training': 'Hi {firstName}, your Forklift Operator certification {expirationStatus}. Can you send me a copy of your new card when completed?',
      'cert_osha 1910': 'Hi {firstName}, your OSHA 1910 training {expirationStatus}. Can you send me a copy of your updated certificate?',
      'cert_bnsf': 'Hi {firstName}, your BNSF Railroad contractor qualification {expirationStatus}. Please verify your renewal status.',
      'cert_msha': 'Hi {firstName}, your MSHA Mining Safety certificate {expirationStatus}. Please send me your updated 5000-23 form.'
    };
  }

  /**
   * Looks up an employee's phone number from the Employees table
   */
  getEmployeePhone(employeeName) {
    const snap = this.db.getSnapshot();
    if (!snap || !snap.tables || !snap.tables.employees) return '';

    const empRows = snap.tables.employees.rows || [];
    const rawTarget = String(employeeName || '').toLowerCase().trim();
    if (!rawTarget) return '';

    const emp = empRows.find(r => {
      const name = String(r['Name'] || r['Employee Name'] || r['Employee'] || '').toLowerCase().trim();
      if (!name) return false;
      if (name === rawTarget) return true;
      const cleanName = name.replace(/\s*\([^)]*\)/g, '').trim();
      const cleanTarget = rawTarget.replace(/\s*\([^)]*\)/g, '').trim();
      return cleanName === cleanTarget;
    });

    if (emp) {
      return String(emp['Phone Number'] || emp['Phone'] || '').trim();
    }
    return '';
  }

  /**
   * Returns storage map for safety compliance SMS notifications
   */
  getSafetyComplianceSmsNotifiedMap() {
    try {
      const raw = localStorage.getItem('sa_compliance_sms_notified');
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  /**
   * Persists an SMS notification record for a crew and week
   */
  saveSafetyComplianceSmsNotified(jobNum, weekVal, dateStr) {
    try {
      const map = this.getSafetyComplianceSmsNotifiedMap();
      const cleanJob = String(jobNum || '').trim();
      const cleanWeek = String(weekVal || '').trim();
      const key = `${cleanJob}_${cleanWeek}`;
      map[key] = {
        jobNum: cleanJob,
        week: cleanWeek,
        date: dateStr,
        timestamp: Date.now()
      };
      localStorage.setItem('sa_compliance_sms_notified', JSON.stringify(map));
    } catch (e) {
      console.error('Error saving compliance sms notified:', e);
    }
  }

  /**
   * Retrieves notification date for a crew and week if previously notified
   */
  getSafetyComplianceSmsNotified(jobNum, weekVal) {
    try {
      const map = this.getSafetyComplianceSmsNotifiedMap();
      const cleanJob = String(jobNum || '').trim();
      const cleanWeek = String(weekVal || '').trim();
      const key = `${cleanJob}_${cleanWeek}`;
      if (map[key]) return map[key].date;
      const shortWeek = cleanWeek.replace(/\/20(\d\d)$/, '/$1');
      const longWeek = cleanWeek.replace(/\/(\d\d)$/, '/20$1');
      if (map[`${cleanJob}_${shortWeek}`]) return map[`${cleanJob}_${shortWeek}`].date;
      if (map[`${cleanJob}_${longWeek}`]) return map[`${cleanJob}_${longWeek}`].date;
      return null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Sets manual phone number if foreman does not have one on profile
   */
  setManualPhone(phoneStr) {
    if (!this.currentContext) return;
    const raw = String(phoneStr || '').trim();
    this.currentContext.phone = raw;
    let clean = raw.replace(/[^0-9]/g, '');
    if (clean.length === 10) clean = '1' + clean;
    this.currentContext.cleanPhone = clean;
  }

  /**
   * Returns storage map for JHA Quality Failure SMS notifications (tracked separately from Missing Reports
   * so Wednesday EcoOnline failures aren't hidden by Monday/Tuesday Missing Report texts)
   */
  getJhaFailSmsNotifiedMap() {
    try {
      const raw = localStorage.getItem('sa_compliance_jha_fail_sms_notified');
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  saveJhaFailSmsNotified(jobNum, weekVal, dateStr) {
    try {
      const map = this.getJhaFailSmsNotifiedMap();
      const cleanJob = String(jobNum || '').trim();
      const cleanWeek = String(weekVal || '').trim();
      const key = `${cleanJob}_${cleanWeek}`;
      map[key] = { jobNum: cleanJob, week: cleanWeek, date: dateStr, timestamp: Date.now() };
      localStorage.setItem('sa_compliance_jha_fail_sms_notified', JSON.stringify(map));
    } catch (e) {
      console.error('Error saving JHA fail sms notified:', e);
    }
  }

  getJhaFailSmsNotified(jobNum, weekVal) {
    try {
      const map = this.getJhaFailSmsNotifiedMap();
      const cleanJob = String(jobNum || '').trim();
      const cleanWeek = String(weekVal || '').trim();
      const key = `${cleanJob}_${cleanWeek}`;
      if (map[key]) return map[key].date;
      const shortWeek = cleanWeek.replace(/\/20(\d\d)$/, '/$1');
      const longWeek = cleanWeek.replace(/\/(\d\d)$/, '/20$1');
      if (map[`${cleanJob}_${shortWeek}`]) return map[`${cleanJob}_${shortWeek}`].date;
      if (map[`${cleanJob}_${longWeek}`]) return map[`${cleanJob}_${longWeek}`].date;
      return null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Builds the Safety Compliance SMS message dynamically based on Missing Reports + JHA Quality Fail toggles.
   * App always wins for missing reports; EcoOnline JHA fail text is strictly quality-only.
   */
  buildSafetyComplianceSmsMessage(ctx, { includeMissing = true, includeJhaFail = false } = {}) {
    const firstName = ctx.firstName || 'there';
    const shortWeek = ctx.cleanWeek || ctx.weekVal || '';
    const hasMissing = Boolean(includeMissing && ctx.hasMissing);
    const hasFail = Boolean(includeJhaFail && ctx.hasJhaFail && ctx.jhaFail && ctx.jhaFail.qualityComments);
    const failText = hasFail ? ctx.jhaFail.qualityComments : '';

    if (hasMissing && hasFail) {
      return `Hi ${firstName}, we did not receive the ${ctx.itemsStr} for the week of ${shortWeek} from your crew.

Did you send it and I just didn't get it?
Is it hung up in the app?
Did you not work that day?
Was there an issue turning it in that you need help with?

Also, there was a JHA Quality Fail for that week: ${failText}. Please make sure that is addressed on upcoming JHAs.

Please let me know so we can get this updated. Thanks!`;
    }

    if (hasFail) {
      return `Hi ${firstName}, thanks for getting your crew's JHAs turned in for the week of ${shortWeek}. Heads up — there was a JHA Quality Fail for that week:

• ${failText}

Please make sure this is addressed on upcoming JHAs, and let me know if you need any help with it. Thanks!`;
    }

    return `Hi ${firstName}, we did not receive the ${ctx.itemsStr} for the week of ${shortWeek} from your crew.

Did you send it and I just didn't get it?
Is it hung up in the app?
Did you not work that day?
Was there an issue turning it in that you need help with?

Please let me know so we can get this updated. Thanks!`;
  }

  /**
   * Updates Safety Compliance SMS preview when the user toggles Missing Reports or JHA Quality Fail checkboxes
   */
  toggleSafetySmsOptions() {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'safety_missing') return;
    const missCb = document.getElementById('dt-sms-include-missing');
    const failCb = document.getElementById('dt-sms-include-jha-fail');
    ctx.includeMissing = missCb ? missCb.checked : ctx.hasMissing;
    ctx.includeJhaFail = failCb ? failCb.checked : false;
    ctx.defaultMsg = this.buildSafetyComplianceSmsMessage(ctx, {
      includeMissing: ctx.includeMissing,
      includeJhaFail: ctx.includeJhaFail
    });
    const textarea = document.getElementById('dt-sms-message-text');
    if (textarea) textarea.value = ctx.defaultMsg;
  }

  /**
   * Resets safety missing SMS text message back to template
   */
  resetSafetyMissingMessage() {
    if (!this.currentContext || this.currentContext.type !== 'safety_missing') return;
    this.toggleSafetySmsOptions();
  }

  /**
   * Opens the SMS modal for missing safety compliance reports and/or EcoOnline JHA quality fails
   */
  openSafetyMissingSms(foreman, jobNum, weekVal, options = {}) {
    const modal = document.getElementById('sms-notification-modal');
    const body = document.getElementById('sms-notification-modal-body');
    const titleEl = document.getElementById('sms-notification-modal-title');
    if (!modal || !body) return;

    const cleanJob = String(jobNum || '').trim();
    const cleanWeek = String(weekVal || '').trim();

    // Look up crew row in safety_compliance table (App is ALWAYS source of truth for missing reports)
    const snap = (this.db && typeof this.db.getSnapshot === 'function') ? this.db.getSnapshot() : (this.db ? this.db.snapshot : null);
    const scTable = snap && snap.tables ? (snap.tables['safety_compliance'] || snap.tables['Safety Compliance']) : null;
    let crewRow = null;
    if (scTable && scTable.rows) {
      crewRow = scTable.rows.find(r => {
        const rJob = String(r['Job Number'] || r['Crew'] || '').trim();
        const rWeek = String(r['Week Start'] || r['Week'] || '').trim();
        return rJob.toLowerCase() === cleanJob.toLowerCase() &&
               (rWeek === cleanWeek || rWeek.startsWith(cleanWeek) || cleanWeek.startsWith(rWeek));
      });
    }

    const dayLabels = {
      'Sun': 'Sunday JHA',
      'Mon': 'Monday JHA',
      'Tue': 'Tuesday JHA',
      'Wed': 'Wednesday JHA',
      'Thu': 'Thursday JHA',
      'Fri': 'Friday JHA',
      'Sat': 'Saturday JHA'
    };

    const missingItems = [];
    const isUnexcusedMissing = (raw) => {
      const s = String(raw || '').trim();
      const up = s.toUpperCase();
      if (!s || up === 'DNW' || up === '❌W' || s.includes('❌W')) return false;
      return s.startsWith('❌');
    };
    if (crewRow) {
      ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].forEach(d => {
        if (isUnexcusedMissing(crewRow[d])) {
          missingItems.push(dayLabels[d]);
        }
      });
      if (isUnexcusedMissing(crewRow['Weekly Meeting'])) {
        missingItems.push('Weekly Safety Meeting');
      }
      if (isUnexcusedMissing(crewRow['Monthly Checklist'])) {
        missingItems.push('Monthly Checklist');
      }
    }

    const statusStr = crewRow ? String(crewRow['Status'] || '') : '';
    const hasMissing = missingItems.length > 0 || statusStr.includes('Missing');

    // Look up EcoOnline JHA Quality Fail (strictly quality issues; "No JHA <date>" already stripped)
    const jhaFail = (window.safetyComplianceEngine && typeof window.safetyComplianceEngine.getQualityJhaFailForCrewWeek === 'function')
      ? window.safetyComplianceEngine.getQualityJhaFailForCrewWeek(cleanJob, cleanWeek)
      : null;
    const hasJhaFail = Boolean(jhaFail && jhaFail.qualityComments);

    const displayMissing = missingItems.length > 0 ? missingItems : (hasMissing ? ['Safety Reports'] : []);

    let itemsStr = '';
    if (displayMissing.length === 1) {
      itemsStr = displayMissing[0];
    } else if (displayMissing.length === 2) {
      itemsStr = `${displayMissing[0]} and ${displayMissing[1]}`;
    } else if (displayMissing.length > 2) {
      itemsStr = `${displayMissing.slice(0, -1).join(', ')}, and ${displayMissing[displayMissing.length - 1]}`;
    } else {
      itemsStr = 'Safety Reports';
    }

    const includeMissing = hasMissing && !options.focusJhaFailOnly;
    const includeJhaFail = hasJhaFail;

    if (titleEl) {
      if (includeMissing && includeJhaFail) {
        titleEl.innerHTML = '<span style="font-size: 18px;">🛡️</span> <span style="font-weight: 700;">Missing Reports &amp; JHA Quality Fail SMS</span>';
      } else if (!includeMissing && includeJhaFail) {
        titleEl.innerHTML = '<span style="font-size: 18px;">⚠️</span> <span style="font-weight: 700;">JHA Quality Fail SMS</span>';
      } else {
        titleEl.innerHTML = '<span style="font-size: 18px;">🛡️</span> <span style="font-weight: 700;">Missing Safety Reports SMS Reminder</span>';
      }
    }
    const modalHeader = modal.querySelector('.modal-header');
    if (modalHeader) {
      modalHeader.style.background = (!includeMissing && includeJhaFail)
        ? 'linear-gradient(135deg, #d97706 0%, #b45309 100%)'
        : 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)';
    }
    const markBtn = modal.querySelector('.modal-footer .btn-success');
    if (markBtn) {
      markBtn.innerHTML = '<span>✅</span> Mark as Notified';
      markBtn.title = 'Mark foreman as notified for this week without opening messaging app';
    }

    const shortWeek = cleanWeek.replace(/\/20(\d\d)$/, '/$1');
    const firstName = String(foreman || '').trim().split(' ')[0] || 'there';

    const phone = this.getEmployeePhone(foreman);
    let cleanPhone = phone.replace(/[^0-9]/g, '');
    if (cleanPhone.length === 10) cleanPhone = '1' + cleanPhone;

    const ctx = {
      type: 'safety_missing',
      foreman: foreman || 'Foreman',
      firstName,
      jobNum: cleanJob,
      weekVal: cleanWeek,
      cleanWeek: shortWeek,
      missingItems: displayMissing,
      itemsStr,
      hasMissing,
      hasJhaFail,
      jhaFail,
      includeMissing,
      includeJhaFail,
      phone,
      cleanPhone,
      defaultMsg: ''
    };
    ctx.defaultMsg = this.buildSafetyComplianceSmsMessage(ctx, { includeMissing, includeJhaFail });

    this.currentContext = ctx;
    this.renderModalUI(body);
    modal.classList.add('active');
  }

  /**
   * Normalizes and formats a US/standard phone number string.
   */
  parsePhoneEntry(raw) {
    const str = String(raw || '').trim();
    if (!str) return { clean: '', display: '' };
    let digits = str.replace(/[^0-9]/g, '');
    if (digits.length === 10) {
      return {
        clean: '1' + digits,
        display: `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`
      };
    }
    if (digits.length === 11 && digits.startsWith('1')) {
      return {
        clean: digits,
        display: `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`
      };
    }
    if (digits.length >= 7) {
      return { clean: digits, display: str };
    }
    return { clean: '', display: str };
  }

  parsePhoneList(raw) {
    const tokens = String(raw || '').split(/[,;\n\r]+/).map(s => s.trim()).filter(Boolean);
    const seen = new Set();
    const valid = [];
    const invalid = [];
    tokens.forEach(tok => {
      const parsed = this.parsePhoneEntry(tok);
      if (parsed.clean) {
        if (!seen.has(parsed.clean)) {
          seen.add(parsed.clean);
          valid.push(parsed);
        }
      } else {
        invalid.push(tok);
      }
    });
    return { valid, invalid };
  }

  getActiveEmployeesWithPhones() {
    const snap = this.db ? this.db.getSnapshot() : null;
    if (!snap || !snap.tables || !snap.tables.employees) return [];
    const empRows = snap.tables.employees.rows || [];
    const seen = new Set();
    const out = [];
    empRows.forEach(r => {
      const st = String(r['Status'] || '').trim().toLowerCase();
      const loc = String(r['Location'] || '').trim().toLowerCase();
      if (st.includes('previous') || st.includes('terminated') || st.includes('inactive') || loc.includes('previous employee')) return;
      const name = String(r['Name'] || r['Employee Name'] || r['Employee'] || '').trim();
      const rawPhone = String(r['Phone Number'] || r['Phone'] || '').trim();
      if (!name || !rawPhone) return;
      const parsed = this.parsePhoneEntry(rawPhone);
      if (!parsed.clean) return;
      const key = name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        name,
        phone: parsed.display,
        clean: parsed.clean,
        jobNumber: String(r['Job Number'] || r['Job #'] || '').trim(),
        classification: String(r['Classification'] || r['Job Title'] || r['Role'] || '').trim()
      });
    });
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  /**
   * Opens the SMS modal to send a personalized Foreman Equipment Inventory Audit link
   */
  openEquipmentAuditSms(req, auditUrl, onSentCallback = null, onSavePhonesCallback = null) {
    const modal = document.getElementById('sms-notification-modal');
    const body = document.getElementById('sms-notification-modal-body');
    const titleEl = document.getElementById('sms-notification-modal-title');
    if (!modal || !body || !req) return;

    if (titleEl) {
      titleEl.innerHTML = '<span style="font-size: 18px;">📋</span> <span style="font-weight: 700;">Confirm &amp; Send Equipment Audit SMS</span>';
    }
    const modalHeader = modal.querySelector('.modal-header');
    if (modalHeader) {
      modalHeader.style.background = 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)';
    }
    const markBtn = modal.querySelector('.modal-footer .btn-success');
    if (markBtn) {
      markBtn.innerHTML = '<span>✅</span> Mark as Sent';
      markBtn.title = 'Mark this audit link as sent without launching SMS app';
    }

    const foreman = req.foreman_name || 'Foreman';
    const firstName = String(foreman).trim().split(' ')[0] || 'there';
    const allContacts = this.getActiveEmployeesWithPhones();
    const normName = (s) => String(s || '').toLowerCase().replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    const contactByNorm = new Map();
    const contactByCleanPhone = new Map();
    allContacts.forEach(c => {
      const nn = normName(c.name);
      if (nn && !contactByNorm.has(nn)) contactByNorm.set(nn, c);
      if (c.clean && !contactByCleanPhone.has(c.clean)) contactByCleanPhone.set(c.clean, c);
    });

    const crewContacts = [];
    const seenCrew = new Set();
    const pushCrewContact = (nm) => {
      const nn = normName(nm);
      if (!nn || seenCrew.has(nn)) return;
      seenCrew.add(nn);
      const match = contactByNorm.get(nn);
      if (match) crewContacts.push(match);
    };
    pushCrewContact(foreman);
    if (Array.isArray(req.crew_employees)) {
      req.crew_employees.forEach(nm => pushCrewContact(nm));
    }

    const savedPhones = this.parsePhoneList(req.foreman_phone || '').valid;
    const recipients = [];
    if (savedPhones.length > 0) {
      savedPhones.forEach((p, idx) => {
        const matched = contactByCleanPhone.get(p.clean);
        recipients.push({
          name: matched ? matched.name : (idx === 0 ? foreman : 'Saved'),
          phone: p.display,
          clean: p.clean,
          sent: false
        });
      });
    } else {
      const fallbackPhone = this.getEmployeePhone(foreman);
      const parsedFallback = this.parsePhoneEntry(fallbackPhone);
      if (parsedFallback.clean) {
        recipients.push({
          name: foreman,
          phone: parsedFallback.display,
          clean: parsedFallback.clean,
          sent: false
        });
      }
    }

    const primaryPhone = recipients[0] ? recipients[0].phone : '';
    const primaryClean = recipients[0] ? recipients[0].clean : '';

    const dueStr = req.expires_at ? new Date(req.expires_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
    const defaultMsg = `Hi ${firstName}, please complete your Crew Equipment Inventory Audit for Job ${req.job_number || 'your crew'} using this link:\n\n${auditUrl}\n\nNo app download or login needed — multiple crew members can open this same link at the same time and entries merge automatically. Open once in regular Safari or Chrome (not Private mode) while in service; after that it saves automatically and works offline.${dueStr ? ` Please submit by ${dueStr}.` : ''} Thanks!`;

    this.currentContext = {
      type: 'equipment_audit',
      requestId: req.id,
      foreman,
      firstName,
      jobNum: req.job_number || '',
      location: req.location || '',
      campaignName: req.campaign_name || 'Crew Equipment Inventory Audit',
      auditUrl,
      phone: primaryPhone,
      cleanPhone: primaryClean,
      recipients,
      crewContacts,
      allContacts,
      savePhonesToRequest: savedPhones.length === 0,
      hasMarkedSent: false,
      defaultMsg,
      editedMsg: defaultMsg,
      onSentCallback,
      onSavePhonesCallback
    };

    this.renderModalUI(body);
    modal.classList.add('active');
  }

  _syncAuditSmsDraftMessage() {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'equipment_audit') return;
    const textarea = document.getElementById('dt-sms-message-text');
    if (textarea) ctx.editedMsg = textarea.value;
    const saveChk = document.getElementById('dt-sms-save-phones-chk');
    if (saveChk) ctx.savePhonesToRequest = saveChk.checked;
  }

  _refreshAuditSmsPrimaryFields() {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'equipment_audit') return;
    const validRecs = (ctx.recipients || []).filter(r => r.clean);
    ctx.phone = validRecs.map(r => r.phone).join(', ');
    ctx.cleanPhone = validRecs[0] ? validRecs[0].clean : '';
  }

  updateAuditSmsRecipientPhone(idx, rawVal) {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'equipment_audit' || !ctx.recipients || !ctx.recipients[idx]) return;
    const parsed = this.parsePhoneEntry(rawVal);
    ctx.recipients[idx].phone = String(rawVal || '').trim();
    ctx.recipients[idx].clean = parsed.clean;
    ctx.savePhonesToRequest = true;
    const chk = document.getElementById('dt-sms-save-phones-chk');
    if (chk) chk.checked = true;
    this._refreshAuditSmsPrimaryFields();
  }

  removeAuditSmsRecipient(idx) {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'equipment_audit' || !ctx.recipients) return;
    this._syncAuditSmsDraftMessage();
    ctx.recipients.splice(idx, 1);
    ctx.savePhonesToRequest = true;
    this._refreshAuditSmsPrimaryFields();
    const body = document.getElementById('sms-notification-modal-body');
    if (body) this.renderModalUI(body);
  }

  addAuditSmsContact(phone, name) {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'equipment_audit') return;
    this._syncAuditSmsDraftMessage();
    const parsed = this.parsePhoneEntry(phone);
    if (!parsed.clean) return;
    if (!ctx.recipients.some(r => r.clean === parsed.clean)) {
      ctx.recipients.push({
        name: name || 'Added',
        phone: parsed.display,
        clean: parsed.clean,
        sent: false
      });
    }
    this._refreshAuditSmsPrimaryFields();
    const body = document.getElementById('sms-notification-modal-body');
    if (body) this.renderModalUI(body);
  }

  addAuditSmsFromPicker(selectEl) {
    if (!selectEl || !selectEl.value) return;
    const opt = selectEl.options[selectEl.selectedIndex];
    const name = opt ? (opt.getAttribute('data-name') || 'Employee') : 'Employee';
    this.addAuditSmsContact(selectEl.value, name);
  }

  addAuditSmsCustom() {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'equipment_audit') return;
    const phoneInput = document.getElementById('dt-sms-add-phone-input');
    const nameInput = document.getElementById('dt-sms-add-name-input');
    if (!phoneInput) return;
    this._syncAuditSmsDraftMessage();
    const raw = String(phoneInput.value || '').trim();
    const label = nameInput ? String(nameInput.value || '').trim() : '';
    if (!raw) return;
    const { valid, invalid } = this.parsePhoneList(raw);
    if (invalid.length > 0 && valid.length === 0) {
      if (typeof window.showToast === 'function') window.showToast(`⚠️ Enter a valid 10-digit phone number (${invalid.join(', ')})`, 'error');
      else alert(`Please enter a valid 10-digit phone number.`);
      return;
    }
    valid.forEach(p => {
      if (!ctx.recipients.some(r => r.clean === p.clean)) {
        ctx.recipients.push({
          name: label || 'Added',
          phone: p.display,
          clean: p.clean,
          sent: false
        });
      }
    });
    this._refreshAuditSmsPrimaryFields();
    const body = document.getElementById('sms-notification-modal-body');
    if (body) this.renderModalUI(body);
  }

  _collectAuditSmsRecipientsAndFlushInput() {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'equipment_audit') return [];
    this._syncAuditSmsDraftMessage();

    // Pick up any phone typed into the Add input even if user clicked Launch directly
    const pendingPhoneEl = document.getElementById('dt-sms-add-phone-input');
    const pendingNameEl = document.getElementById('dt-sms-add-name-input');
    if (pendingPhoneEl && String(pendingPhoneEl.value || '').trim()) {
      const { valid } = this.parsePhoneList(pendingPhoneEl.value);
      const label = pendingNameEl ? String(pendingNameEl.value || '').trim() : '';
      valid.forEach(p => {
        if (!ctx.recipients.some(r => r.clean === p.clean)) {
          ctx.recipients.push({
            name: label || 'Added',
            phone: p.display,
            clean: p.clean,
            sent: false
          });
        }
      });
      pendingPhoneEl.value = '';
      if (pendingNameEl) pendingNameEl.value = '';
    }

    // Re-normalize any edited recipient phone fields
    const validRecs = [];
    const seen = new Set();
    (ctx.recipients || []).forEach(r => {
      const parsed = this.parsePhoneEntry(r.phone);
      if (parsed.clean && !seen.has(parsed.clean)) {
        seen.add(parsed.clean);
        r.phone = parsed.display;
        r.clean = parsed.clean;
        validRecs.push(r);
      }
    });
    this._refreshAuditSmsPrimaryFields();
    return validRecs;
  }

  async _persistAuditSmsPhonesIfRequested() {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'equipment_audit') return;
    this._syncAuditSmsDraftMessage();
    if (!ctx.savePhonesToRequest || typeof ctx.onSavePhonesCallback !== 'function') return;
    const validRecs = (ctx.recipients || []).filter(r => r.clean);
    const savedStr = validRecs.map(r => this.parsePhoneEntry(r.phone).display || r.phone).filter(Boolean).join(', ');
    try {
      await ctx.onSavePhonesCallback(savedStr);
    } catch (err) {
      console.warn('Could not persist audit SMS phone(s):', err);
    }
  }

  async launchAuditSmsSingleRecipient(idx) {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'equipment_audit' || !ctx.recipients || !ctx.recipients[idx]) return;
    this._syncAuditSmsDraftMessage();
    const rec = ctx.recipients[idx];
    const parsed = this.parsePhoneEntry(rec.phone);
    if (!parsed.clean) {
      if (typeof window.showToast === 'function') window.showToast('⚠️ Enter a valid 10-digit phone number first.', 'error');
      return;
    }
    rec.phone = parsed.display;
    rec.clean = parsed.clean;

    const msg = ctx.editedMsg || ctx.defaultMsg;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(msg).catch(() => {});
    }
    window.location.href = `sms:${rec.clean}?body=${encodeURIComponent(msg)}`;
    rec.sent = true;

    await this._persistAuditSmsPhonesIfRequested();
    if (!ctx.hasMarkedSent && typeof ctx.onSentCallback === 'function') {
      ctx.hasMarkedSent = true;
      try { await ctx.onSentCallback(); } catch (err) { console.warn('onSentCallback warning:', err); }
    }

    const body = document.getElementById('sms-notification-modal-body');
    if (body) this.renderModalUI(body);

    const remaining = ctx.recipients.filter(r => r.clean && !r.sent).length;
    if (typeof window.showToast === 'function') {
      window.showToast(
        remaining > 0
          ? `📲 Opened SMS for ${rec.name} (${rec.phone}) — ${remaining} recipient${remaining === 1 ? '' : 's'} left.`
          : `✅ Opened SMS for all ${ctx.recipients.filter(r => r.clean).length} recipient(s)!`,
        'success'
      );
    }
  }

  /**
   * Opens the SMS modal to send a Foreman their complete multi-page Safety Report Card PDF link.
   */
  openForemanReportCardSms({
    foremanName,
    periodLabel,
    pageCount = 1,
    pageSummary = '',
    gradeLetter = '',
    gradeScore = null,
    jhaPct = null,
    qualityPct = null,
    weeklyPct = null,
    driveUrl = '',
    sharingWarning = '',
    phone = '',
    onSentCallback = null
  } = {}) {
    const modal = document.getElementById('sms-notification-modal');
    const body = document.getElementById('sms-notification-modal-body');
    const titleEl = document.getElementById('sms-notification-modal-title');
    if (!modal || !body || !foremanName) return;

    if (titleEl) {
      titleEl.innerHTML = `<span style="font-size: 18px;">📋</span> <span style="font-weight: 700;">SMS Foreman Report Card (${this.escapeHtml(periodLabel || 'Current')})</span>`;
    }
    const modalHeader = modal.querySelector('.modal-header');
    if (modalHeader) {
      modalHeader.style.background = 'linear-gradient(135deg, #0284c7 0%, #1d4ed8 100%)';
    }
    const markBtn = modal.querySelector('.modal-footer .btn-success');
    if (markBtn) {
      markBtn.innerHTML = '<span>✅</span> Mark as Sent';
      markBtn.title = 'Mark this report card SMS as sent without launching messaging app';
    }

    const foreman = String(foremanName).trim();
    const firstName = foreman.split(' ')[0] || 'there';
    const resolvedPhone = String(phone || '').trim() || this.getEmployeePhone(foreman);
    let cleanPhone = String(resolvedPhone || '').replace(/[^0-9]/g, '');
    if (cleanPhone.length === 10) cleanPhone = '1' + cleanPhone;

    const metricBits = [];
    if (gradeLetter && gradeLetter !== 'N/A' && gradeScore !== null) {
      metricBits.push(`Grade: ${gradeLetter} (${gradeScore}/100)`);
    }
    if (jhaPct !== null && jhaPct !== undefined) metricBits.push(`Daily JHA: ${jhaPct}%`);
    if (qualityPct !== null && qualityPct !== undefined) metricBits.push(`JHA Quality: ${qualityPct}% clean`);
    if (weeklyPct !== null && weeklyPct !== undefined) metricBits.push(`Weekly Mtg: ${weeklyPct}%`);

    const headlineStats = metricBits.length > 0 ? ` (${metricBits.join(' · ')})` : '';
    const pagesLabel = pageCount === 1 ? '1 page' : `all ${pageCount} pages`;
    const linkBlock = driveUrl
      ? `\n\nView ${pagesLabel} (PDF):\n${driveUrl}`
      : '';
    const defaultMsg = `Hi ${firstName}, here is your ${periodLabel || 'current'} Mountain Power Safety Report Card${headlineStats}.${linkBlock}\n\nPlease review and let me know if you have any questions!`;

    this.currentContext = {
      type: 'foreman_report_card',
      foreman,
      firstName,
      periodLabel: periodLabel || '',
      pageCount,
      pageSummary,
      gradeLetter,
      gradeScore,
      driveUrl,
      sharingWarning,
      phone: resolvedPhone,
      cleanPhone,
      defaultMsg,
      onSentCallback
    };

    this.renderModalUI(body);
    modal.classList.add('active');
  }

  /**
   * Opens the SMS modal for an expiring certification
   */
  openCertSms(employeeName, certType, expirationDate, rowIdx = null, colIdx = null, sheetName = 'Expiring Certs') {
    const modal = document.getElementById('sms-notification-modal');
    const body = document.getElementById('sms-notification-modal-body');
    if (!modal || !body) return;

    const phone = this.getEmployeePhone(employeeName);
    let cleanPhone = phone.replace(/[^0-9]/g, '');
    if (cleanPhone.length === 10) cleanPhone = '1' + cleanPhone;

    const firstName = String(employeeName || '').trim().split(' ')[0] || 'there';
    
    let dateStr = '';
    let isExpired = false;
    if (expirationDate && expirationDate !== 'N/A' && expirationDate !== '—') {
      dateStr = String(expirationDate).trim();
      const d = new Date(expirationDate);
      if (!isNaN(d.getTime())) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        isExpired = d < today;
      }
    }

    const certKey = 'cert_' + String(certType || '').toLowerCase().trim();
    const defaults = this.getDefaultTemplates();
    const expStatusStr = isExpired ? 'is expired' : (dateStr ? `expires on ${dateStr}` : 'is expiring');

    const vars = {
      firstName: firstName,
      certName: certType || 'Certification',
      expirationStatus: expStatusStr,
      expirationDate: dateStr || 'soon',
      startDate: 'soon',
      endDate: 'soon'
    };

    let defaultMsg = '';
    if (defaults[certKey]) {
      defaultMsg = defaults[certKey];
      Object.keys(vars).forEach(k => {
        defaultMsg = defaultMsg.split('{' + k + '}').join(vars[k]);
      });
    } else {
      defaultMsg = defaults['certs_general'];
      Object.keys(vars).forEach(k => {
        defaultMsg = defaultMsg.split('{' + k + '}').join(vars[k]);
      });
    }

    const certLower = String(certType || '').toLowerCase();
    const isFirstAidCpr = certLower.includes('cpr') || certLower.includes('1st aid') || certLower.includes('first aid');
    const isCraneCert = this.isCraneCertType(certType);

    let existingSmsRaw = '';
    const snap = (this.db && typeof this.db.getSnapshot === 'function') ? this.db.getSnapshot() : (this.db ? this.db.snapshot : null);
    const certsTable = snap && snap.tables ? (snap.tables['expiring_certs'] || snap.tables['Expiring Certs']) : null;
    if (certsTable) {
      const existingRow = this.findExpiringCertRow(certsTable, employeeName, certType, rowIdx);
      if (existingRow) {
        existingSmsRaw = String(existingRow['SMS'] || '').trim();
        if (rowIdx === null && existingRow._rowIdx) rowIdx = existingRow._rowIdx;
      }
    }

    this.currentContext = {
      type: 'cert',
      employeeName,
      firstName,
      certType,
      expirationDate: dateStr,
      isExpired,
      phone,
      cleanPhone,
      isFirstAidCpr,
      isCraneCert,
      existingSmsRaw,
      defaultMsg,
      rowIdx,
      colIdx,
      sheetName
    };

    this.renderModalUI(body);
    modal.classList.add('active');

    if (isFirstAidCpr || isCraneCert) {
      setTimeout(() => this.updateNotifyMessage(), 50);
    }
  }

  /**
   * Renders the SMS Notification modal content
   */
  renderModalUI(container) {
    const ctx = this.currentContext;
    if (!ctx) return;

    if (ctx.type === 'safety_missing') {
      const notifDate = this.getSafetyComplianceSmsNotified(ctx.jobNum, ctx.weekVal);
      let html = `
        <!-- Crew & Foreman Summary Card -->
        <div style="background-color: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px; margin-bottom: 16px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
          <div>
            <div style="font-size: 16px; font-weight: 800; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
              <span>👑</span> ${this.escapeHtml(ctx.foreman)}
              <span style="font-family: monospace; font-size: 12px; background: var(--bg-secondary); border: 1px solid var(--border-color); padding: 1px 6px; border-radius: 4px; color: #60a5fa;">
                ${this.escapeHtml(ctx.jobNum)}
              </span>
            </div>
            <div style="font-size: 13px; color: var(--text-secondary); margin-top: 4px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <span>📅 <strong>Week:</strong> ${this.escapeHtml(ctx.cleanWeek)}</span>
              ${notifDate ? `
                <span style="color: #34d399; font-weight: 700; background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35); padding: 1px 7px; border-radius: 4px; font-size: 11px;">
                  ✅ Notified on ${this.escapeHtml(notifDate)}
                </span>
              ` : `
                <span style="color: #f87171; font-weight: 700; background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.35); padding: 1px 7px; border-radius: 4px; font-size: 11px;">
                  ⚠️ Not Yet Contacted
                </span>
              `}
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            ${ctx.phone ? `
              <div style="font-size: 14px; font-weight: 700; color: #60a5fa; background: rgba(59, 130, 246, 0.15); padding: 4px 10px; border-radius: 6px; border: 1px solid rgba(59, 130, 246, 0.3); display: flex; align-items: center; gap: 6px;">
                <span>📞</span> ${this.escapeHtml(ctx.phone)}
              </div>
            ` : `
              <div style="display: flex; align-items: center; gap: 6px;">
                <input type="tel" id="dt-sms-manual-phone" placeholder="Enter Foreman Phone..." value="${this.escapeHtml(ctx.phone || '')}" oninput="window.smsDialogEngine.setManualPhone(this.value)" style="background: var(--bg-tertiary); border: 1px solid #ef4444; border-radius: 6px; color: var(--text-primary); padding: 5px 8px; font-size: 12px; width: 160px;" />
                <span style="font-size: 11px; color: #ef4444; font-weight: 600;">⚠️ No Phone</span>
              </div>
            `}
          </div>
        </div>

        <!-- Missing Reports List (App Source of Truth) -->
        ${ctx.hasMissing ? `
          <div style="background: var(--bg-secondary); border: 1px solid rgba(239, 68, 68, 0.3); border-radius: 8px; padding: 12px 14px; margin-bottom: 12px;">
            <div style="font-size: 12px; font-weight: 700; color: #f87171; margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
              <span style="display: inline-flex; align-items: center; gap: 6px;">
                <span>❌</span> Missing Report${(ctx.missingItems || []).length === 1 ? '' : 's'} for Week of ${this.escapeHtml(ctx.cleanWeek)}:
              </span>
              ${ctx.hasJhaFail ? `
                <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: #e2e8f0; cursor: pointer; user-select: none;">
                  <input type="checkbox" id="dt-sms-include-missing" ${ctx.includeMissing ? 'checked' : ''} onchange="window.smsDialogEngine.toggleSafetySmsOptions()" style="accent-color: #ef4444; width: 14px; height: 14px;">
                  <span>Include Missing Reports</span>
                </label>
              ` : ''}
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 6px;">
              ${(ctx.missingItems && ctx.missingItems.length > 0) ? ctx.missingItems.map(item => `
                <span style="background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.4); color: #fca5a5; font-size: 12px; font-weight: 700; padding: 3px 8px; border-radius: 5px;">
                  ❌ ${this.escapeHtml(item)}
                </span>
              `).join('') : `
                <span style="color: var(--text-muted); font-size: 12px;">No specific missing items recorded (status marked as missing)</span>
              `}
            </div>
          </div>
        ` : ''}

        <!-- JHA Quality Fail (Quality Only) -->
        ${ctx.hasJhaFail && ctx.jhaFail ? `
          <div style="background: rgba(245, 158, 11, 0.08); border: 1px solid rgba(245, 158, 11, 0.4); border-radius: 8px; padding: 12px 14px; margin-bottom: 14px;">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;">
              <label style="display: inline-flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 800; color: #fbbf24; cursor: pointer; user-select: none;">
                <input type="checkbox" id="dt-sms-include-jha-fail" ${ctx.includeJhaFail ? 'checked' : ''} onchange="window.smsDialogEngine.toggleSafetySmsOptions()" style="accent-color: #f59e0b; width: 15px; height: 15px;">
                <span>⚠️ Include JHA Quality Fail in SMS</span>
              </label>
              <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                ${(ctx.jhaFail.categories || []).map(cat => `
                  <span style="font-size: 10.5px; font-weight: 700; padding: 1px 6px; border-radius: 4px; background: rgba(245, 158, 11, 0.18); border: 1px solid rgba(245, 158, 11, 0.45); color: #fde68a;">
                    ${this.escapeHtml(cat)}
                  </span>
                `).join('')}
                ${ctx.jhaFail.ecoLink ? `
                  <a href="${this.escapeHtml(ctx.jhaFail.ecoLink)}" target="_blank" rel="noopener noreferrer" style="font-size: 10.5px; font-weight: 700; color: #60a5fa; text-decoration: underline;">
                    View Link ↗
                  </a>
                ` : ''}
              </div>
            </div>
            <div style="font-size: 12.5px; color: #fef3c7; line-height: 1.4; background: rgba(15, 23, 42, 0.45); border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 6px; padding: 7px 10px;">
              ${this.escapeHtml(ctx.jhaFail.qualityComments)}
            </div>
          </div>
        ` : ''}

        <!-- Message Editor Box -->
        <div style="margin-bottom: 16px;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
            <label style="font-size: 12px; font-weight: 700; color: var(--text-secondary);">💬 Text Message to Foreman</label>
            <button class="btn btn-secondary" style="font-size: 11px; padding: 2px 7px; color: var(--text-muted); cursor: pointer;" onclick="window.smsDialogEngine.resetSafetyMissingMessage()">
              ↺ Reset Template
            </button>
          </div>
          <textarea id="dt-sms-message-text" rows="7" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 10px; font-family: sans-serif; font-size: 13px; line-height: 1.4; resize: vertical;">${this.escapeHtml(ctx.defaultMsg)}</textarea>
        </div>

        <!-- Action Notice -->
        <div style="background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 6px; padding: 8px 12px; font-size: 12px; color: #93c5fd; display: flex; align-items: center; gap: 8px; margin-bottom: 8px;">
          <span>💡</span> Clicking <strong>Launch SMS App</strong> opens your messaging app with pre-filled recipient and text. You can also copy to clipboard or mark as notified.
        </div>
      `;
      container.innerHTML = html;
      return;
    }

    if (ctx.type === 'equipment_audit') {
      const recipients = Array.isArray(ctx.recipients) ? ctx.recipients : [];
      const activeCleanSet = new Set(recipients.map(r => r.clean).filter(Boolean));
      const availableCrewChips = (ctx.crewContacts || []).filter(c => c.clean && !activeCleanSet.has(c.clean));
      const availableAllContacts = (ctx.allContacts || []).filter(c => c.clean && !activeCleanSet.has(c.clean));
      const validRecCount = recipients.filter(r => r.clean).length;

      const html = `
        <div style="background-color: var(--bg-primary); border: 1px solid rgba(59, 130, 246, 0.4); border-radius: 8px; padding: 12px 14px; margin-bottom: 14px;">
          <div style="font-size: 15.5px; font-weight: 800; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
            <span>👷</span> ${this.escapeHtml(ctx.foreman)}
            <span style="font-size: 12px; font-weight: 600; color: var(--text-secondary);">· Job ${this.escapeHtml(ctx.jobNum || 'N/A')}${ctx.location ? ` · 📍 ${this.escapeHtml(ctx.location)}` : ''}</span>
          </div>
          <div style="font-size: 11.5px; color: #93c5fd; margin-top: 4px; word-break: break-all;">
            🔗 ${this.escapeHtml(ctx.auditUrl)}
          </div>
        </div>

        <div style="background: rgba(15, 23, 42, 0.55); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px; margin-bottom: 14px;">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap;">
            <label style="font-size: 12px; font-weight: 800; color: var(--text-primary);">📱 SMS Recipients (${recipients.length})</label>
            <span style="font-size: 11px; color: var(--text-muted);">Confirm, edit inline, or add extra phone numbers</span>
          </div>

          ${recipients.length === 0 ? `
            <div style="padding: 9px 11px; border-radius: 6px; background: rgba(245, 158, 11, 0.12); border: 1px dashed rgba(251, 191, 36, 0.5); color: #fde68a; font-size: 12px; margin-bottom: 8px;">
              ⚠️ No phone number on file for ${this.escapeHtml(ctx.foreman)}. Add one or more phone numbers below.
            </div>
          ` : `
            <div style="display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px;">
              ${recipients.map((rec, idx) => `
                <div style="display: flex; align-items: center; gap: 6px; background: var(--bg-primary); border: 1px solid ${rec.sent ? 'rgba(16, 185, 129, 0.55)' : (rec.clean ? 'rgba(59, 130, 246, 0.35)' : 'rgba(248, 113, 113, 0.65)')}; border-radius: 7px; padding: 5px 8px;">
                  <span style="font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 999px; background: rgba(59, 130, 246, 0.16); color: #93c5fd; white-space: nowrap; flex-shrink: 0;">
                    ${this.escapeHtml(rec.name || 'Recipient')}
                  </span>
                  <input type="tel" class="sheet-search" value="${this.escapeHtml(rec.phone)}"
                         placeholder="(406) 555-1234"
                         style="flex: 1; min-width: 120px; font-size: 12.5px; padding: 4px 8px;"
                         oninput="window.smsDialogEngine.updateAuditSmsRecipientPhone(${idx}, this.value)">
                  <button type="button" class="btn btn-secondary"
                          style="padding: 4px 9px; font-size: 11px; font-weight: 700; flex-shrink: 0; ${rec.sent ? 'background: rgba(16,185,129,0.18); border-color: rgba(52,211,153,0.5); color: #6ee7b7;' : 'background: rgba(245,158,11,0.16); border-color: rgba(251,191,36,0.45); color: #fde68a;'}"
                          title="Launch SMS app directly to ${this.escapeHtml(rec.name || rec.phone)}"
                          onclick="window.smsDialogEngine.launchAuditSmsSingleRecipient(${idx})">
                    ${rec.sent ? '✓ Opened' : '📲 Send'}
                  </button>
                  <button type="button" class="btn btn-secondary" style="padding: 3px 7px; font-size: 11.5px; color: #fca5a5; flex-shrink: 0;" title="Remove recipient" onclick="window.smsDialogEngine.removeAuditSmsRecipient(${idx})">✕</button>
                </div>
              `).join('')}
            </div>
          `}

          <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
            <input type="text" id="dt-sms-add-name-input" class="sheet-search" placeholder="Name (optional)" style="width: 130px; font-size: 12px; padding: 6px 8px;">
            <input type="tel" id="dt-sms-add-phone-input" class="sheet-search" placeholder="Add phone # (e.g. 406-555-1234)" style="flex: 1; min-width: 165px; font-size: 12px; padding: 6px 9px;"
                   onkeydown="if(event.key==='Enter'){event.preventDefault();window.smsDialogEngine.addAuditSmsCustom();}">
            <button type="button" class="btn btn-secondary" style="font-size: 12px; font-weight: 700; padding: 6px 11px; white-space: nowrap;" onclick="window.smsDialogEngine.addAuditSmsCustom()">+ Add</button>
          </div>

          ${availableCrewChips.length > 0 ? `
            <div style="margin-top: 8px;">
              <div style="font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px;">Quick-Add Crew Members:</div>
              <div style="display: flex; flex-wrap: wrap; gap: 5px;">
                ${availableCrewChips.map(c => `
                  <button type="button" class="btn btn-secondary"
                          style="font-size: 11px; padding: 3px 9px; border-color: rgba(56,189,248,0.35); color: #bae6fd; background: rgba(14,165,233,0.12);"
                          title="${this.escapeHtml(c.phone)}"
                          onclick="window.smsDialogEngine.addAuditSmsContact('${this.escapeJs(c.phone)}', '${this.escapeJs(c.name)}')">
                    + ${this.escapeHtml(c.name)} (${this.escapeHtml(c.phone)})
                  </button>
                `).join('')}
              </div>
            </div>
          ` : ''}

          ${availableAllContacts.length > 0 ? `
            <div style="margin-top: 8px;">
              <select class="sheet-search" style="width: 100%; font-size: 12px; padding: 5px 8px;" onchange="window.smsDialogEngine.addAuditSmsFromPicker(this)">
                <option value="">+ Add another employee (GF, SUP, Safety, etc.)...</option>
                ${availableAllContacts.map(c => `
                  <option value="${this.escapeHtml(c.phone)}" data-name="${this.escapeHtml(c.name)}">
                    ${this.escapeHtml(c.name)}${c.jobNumber ? ` (${this.escapeHtml(c.jobNumber)}${c.classification ? ` • ${this.escapeHtml(c.classification)}` : ''})` : ''} — ${this.escapeHtml(c.phone)}
                  </option>
                `).join('')}
              </select>
            </div>
          ` : ''}

          <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-secondary); cursor: pointer; margin-top: 8px;">
            <input type="checkbox" id="dt-sms-save-phones-chk" ${ctx.savePhonesToRequest ? 'checked' : ''} onchange="if(window.smsDialogEngine.currentContext) window.smsDialogEngine.currentContext.savePhonesToRequest = this.checked;" style="accent-color: #3b82f6;">
            <span>💾 Save phone number(s) on this audit link</span>
          </label>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 12px; font-weight: 700; color: var(--text-secondary); margin-bottom: 6px;">💬 Text Message (Editable)</label>
          <textarea id="dt-sms-message-text" rows="6" oninput="if(window.smsDialogEngine.currentContext) window.smsDialogEngine.currentContext.editedMsg = this.value;" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 10px; font-family: sans-serif; font-size: 13px; line-height: 1.45; resize: vertical;">${this.escapeHtml(ctx.editedMsg !== undefined ? ctx.editedMsg : ctx.defaultMsg)}</textarea>
        </div>

        <div style="background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 6px; padding: 8px 12px; font-size: 12px; color: #93c5fd; display: flex; align-items: center; gap: 8px;">
          <span>💡</span>
          <span>${validRecCount > 1
            ? `Sending to <strong>${validRecCount} recipients</strong>: use each person's <strong>📲 Send</strong> button above for reliable 1-by-1 texts in Windows Phone Link, or click <strong>Launch SMS App</strong> for a group text.`
            : `Clicking <strong>Launch SMS App</strong> opens your messaging app with the confirmed phone number and private audit link pre-filled (and marks this audit as Sent).`}</span>
        </div>
      `;
      container.innerHTML = html;
      return;
    }

    if (ctx.type === 'foreman_report_card') {
      const html = `
        <div style="background-color: var(--bg-primary); border: 1px solid rgba(59, 130, 246, 0.4); border-radius: 8px; padding: 14px; margin-bottom: 14px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
          <div>
            <div style="font-size: 16px; font-weight: 800; color: var(--text-primary); display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <span>👷</span> ${this.escapeHtml(ctx.foreman)}
              ${ctx.gradeLetter && ctx.gradeLetter !== 'N/A' ? `
                <span style="font-size: 12px; font-weight: 800; padding: 2px 8px; border-radius: 5px; background: rgba(59, 130, 246, 0.18); border: 1px solid rgba(96, 165, 250, 0.45); color: #93c5fd;">
                  Grade ${this.escapeHtml(ctx.gradeLetter)}${ctx.gradeScore !== null ? ` (${ctx.gradeScore})` : ''}
                </span>
              ` : ''}
            </div>
            <div style="font-size: 12px; color: var(--text-secondary); margin-top: 3px;">
              <strong>${this.escapeHtml(ctx.periodLabel || 'Current')} Report Card</strong> · All ${ctx.pageCount} page${ctx.pageCount === 1 ? '' : 's'} PDF${ctx.pageSummary ? ` (${this.escapeHtml(ctx.pageSummary)})` : ''}
            </div>
            ${ctx.driveUrl ? `
              <div style="font-size: 11.5px; color: #93c5fd; margin-top: 4px; word-break: break-all;">
                🔗 <a href="${this.escapeHtml(ctx.driveUrl)}" target="_blank" rel="noopener noreferrer" style="color: #60a5fa; text-decoration: underline;">${this.escapeHtml(ctx.driveUrl)}</a>
              </div>
            ` : `
              <div style="font-size: 11.5px; color: #fbbf24; margin-top: 4px;">
                ⚠️ PDF link could not be uploaded (offline or Sync URL unavailable) — summary text only.
              </div>
            `}
            ${ctx.sharingWarning ? `
              <div style="font-size: 11px; color: #fde68a; margin-top: 3px;">⚠️ ${this.escapeHtml(ctx.sharingWarning)}</div>
            ` : ''}
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            ${ctx.phone ? `
              <div style="font-size: 14px; font-weight: 700; color: #60a5fa; background: rgba(59, 130, 246, 0.15); padding: 4px 10px; border-radius: 6px; border: 1px solid rgba(59, 130, 246, 0.3);">
                📞 ${this.escapeHtml(ctx.phone)}
              </div>
            ` : `
              <div style="display: flex; align-items: center; gap: 6px;">
                <span style="font-size: 11.5px; color: #f87171;">No phone on file:</span>
                <input type="tel" class="sheet-search" style="width: 140px; font-size: 12px; padding: 4px 8px;" placeholder="(406) 555-1234" oninput="window.smsDialogEngine.setManualPhone(this.value)">
              </div>
            `}
          </div>
        </div>

        <div style="margin-bottom: 14px;">
          <label style="display: block; font-size: 12px; font-weight: 700; color: var(--text-secondary); margin-bottom: 6px;">💬 Text Message to Foreman (Editable)</label>
          <textarea id="dt-sms-message-text" rows="8" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 10px; font-family: sans-serif; font-size: 13px; line-height: 1.45; resize: vertical;">${this.escapeHtml(ctx.defaultMsg)}</textarea>
        </div>

        <div style="background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 6px; padding: 8px 12px; font-size: 12px; color: #93c5fd; display: flex; align-items: center; gap: 8px;">
          <span>💡</span> Clicking <strong>Launch SMS App</strong> opens your messaging app with their phone number and the clickable full-packet PDF link pre-filled.
        </div>
      `;
      container.innerHTML = html;
      return;
    }

    let html = `
      <!-- Employee Info Summary Card -->
      <div style="background-color: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px; margin-bottom: 16px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
        <div>
          <div style="font-size: 16px; font-weight: 800; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
            <span>👤</span> ${this.escapeHtml(ctx.employeeName)}
          </div>
          <div style="font-size: 13px; color: var(--text-secondary); margin-top: 2px;">
            <strong>${this.escapeHtml(ctx.certType)}</strong> &nbsp;·&nbsp; 
            <span style="color: ${ctx.isExpired ? '#ef4444' : '#f59e0b'}; font-weight: 700;">
              ${ctx.isExpired ? '⚠️ Expired: ' : '⏳ Expires: '} ${this.escapeHtml(ctx.expirationDate || 'N/A')}
            </span>
          </div>
        </div>
        <div style="display: flex; align-items: center; gap: 8px;">
          ${ctx.phone ? `
            <div style="font-size: 14px; font-weight: 700; color: #60a5fa; background: rgba(59, 130, 246, 0.15); padding: 4px 10px; border-radius: 6px; border: 1px solid rgba(59, 130, 246, 0.3);">
              📞 ${this.escapeHtml(ctx.phone)}
            </div>
          ` : `
            <div style="font-size: 12px; color: #ef4444; background: rgba(239, 68, 68, 0.15); padding: 4px 10px; border-radius: 6px; border: 1px solid rgba(239, 68, 68, 0.3);">
              ⚠️ No Phone on File
            </div>
          `}
          ${ctx.isFirstAidCpr ? `
            <button class="btn btn-secondary" style="font-size: 11px; padding: 4px 8px; display: inline-flex; align-items: center; gap: 4px; color: #34d399; border-color: rgba(16, 185, 129, 0.4); background: rgba(16, 185, 129, 0.15); cursor: pointer;" title="Switch to Class Instructions (Stage 2)" onclick="window.smsDialogEngine.openClassInstructionsSms('${this.escapeJs(ctx.employeeName)}', '${this.escapeJs(ctx.certType)}', '${this.escapeJs(ctx.expirationDate)}', ${ctx.rowIdx}, ${ctx.colIdx}, '${this.escapeJs(ctx.sheetName)}');">
              📅 Class Instructions
            </button>
          ` : ''}
        </div>
      </div>

      ${ctx.isCraneCert ? `
        <!-- Crane Class Enrollment & Notification Status Strip -->
        <div id="dt-sms-crane-enrollment-status" style="background: rgba(14, 165, 233, 0.08); border: 1px solid rgba(14, 165, 233, 0.32); border-radius: 8px; padding: 10px 14px; margin-bottom: 14px;">
          ${this._buildCraneModalStatusInnerHtml(ctx)}
        </div>

        <!-- Crane Class Interactive Dates Section -->
        <div style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px; margin-bottom: 16px;">
          <div style="font-size: 13px; font-weight: 700; color: #f59e0b; margin-bottom: 10px; display: flex; align-items: center; gap: 6px;">
            <span>🏗️</span> Upcoming MSLCAT Crane Class Dates:
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Class Start Date</label>
              <input type="date" id="dt-sms-crane-start" onchange="window.smsDialogEngine.updateNotifyMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Class End Date</label>
              <input type="date" id="dt-sms-crane-end" onchange="window.smsDialogEngine.updateNotifyMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
          </div>
          <div style="font-size: 11px; color: var(--text-muted); margin-top: 8px;">
            💡 Entering the class start & end dates automatically inserts them into the SMS template below.
          </div>
        </div>
      ` : ''}

      ${ctx.isFirstAidCpr ? `
        <!-- 1st Aid / CPR Interactive Options Section -->
        <div style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px; margin-bottom: 16px;">
          <div style="font-size: 13px; font-weight: 700; color: #93c5fd; margin-bottom: 10px; display: flex; align-items: center; gap: 6px;">
            <span>📋</span> Select Class Options to Offer:
          </div>

          <div style="display: flex; flex-direction: column; gap: 10px;">
            <!-- Online Class Option -->
            <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; user-select: none;">
              <input type="checkbox" id="dt-sms-opt-online" checked onchange="window.smsDialogEngine.updateNotifyMessage()" style="accent-color: var(--accent); width: 16px; height: 16px;">
              <span>💻 <strong>Online Class</strong> <span style="color: var(--text-muted); font-size: 12px;">(no date/time required)</span></span>
            </label>

            <!-- In Person with Me Option -->
            <div style="border: 1px solid var(--border-color); border-radius: 6px; padding: 8px 12px; background: var(--bg-primary);">
              <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; user-select: none;">
                <input type="checkbox" id="dt-sms-opt-inperson" onchange="window.smsDialogEngine.updateNotifyMessage()" style="accent-color: var(--accent); width: 16px; height: 16px;">
                <span>🧑‍🏫 <strong>In Person with Me</strong></span>
              </label>

              <div id="dt-sms-inperson-details" style="display: none; margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--border-color);">
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px;">
                  <div>
                    <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 2px;">Class Date</label>
                    <input type="date" id="dt-sms-ip-date" onchange="window.smsDialogEngine.updateNotifyMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary); padding: 4px 6px; font-size: 12px;">
                  </div>
                  <div>
                    <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 2px;">Start Time</label>
                    <input type="time" id="dt-sms-ip-start" onchange="window.smsDialogEngine.updateNotifyMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary); padding: 4px 6px; font-size: 12px;">
                  </div>
                  <div>
                    <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 2px;">End Time</label>
                    <input type="time" id="dt-sms-ip-end" onchange="window.smsDialogEngine.updateNotifyMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary); padding: 4px 6px; font-size: 12px;">
                  </div>
                  <div>
                    <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 2px;">Location</label>
                    <input type="text" id="dt-sms-ip-loc" placeholder="e.g. Helena Shop" onkeyup="window.smsDialogEngine.updateNotifyMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary); padding: 4px 6px; font-size: 12px;">
                  </div>
                </div>
              </div>
            </div>

            <!-- MSLCAT Helena Option -->
            <div style="border: 1px solid var(--border-color); border-radius: 6px; padding: 8px 12px; background: var(--bg-primary);">
              <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; user-select: none;">
                <input type="checkbox" id="dt-sms-opt-mslcat" onchange="window.smsDialogEngine.updateNotifyMessage()" style="accent-color: var(--accent); width: 16px; height: 16px;">
                <span>🏢 <strong>In Person at MSLCAT (Helena)</strong></span>
              </label>

              <div id="dt-sms-mslcat-details" style="display: none; margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--border-color);">
                <div style="max-width: 200px;">
                  <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 2px;">Class Date</label>
                  <input type="date" id="dt-sms-mslcat-date" onchange="window.smsDialogEngine.updateNotifyMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-primary); padding: 4px 6px; font-size: 12px;">
                </div>
              </div>
            </div>
          </div>
        </div>
      ` : ''}

      <!-- Message Editor / Preview Box -->
      <div style="margin-bottom: 16px;">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
          <label style="font-size: 12px; font-weight: 700; color: var(--text-secondary);">💬 Text Message Content</label>
          <label style="display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-muted); cursor: pointer;">
            <input type="checkbox" id="dt-sms-edit-toggle" onchange="window.smsDialogEngine.toggleEditMode()" style="accent-color: var(--accent);">
            <span>Edit message text manually</span>
          </label>
        </div>
        <textarea id="dt-sms-message-text" rows="5" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 10px; font-family: sans-serif; font-size: 13px; line-height: 1.4; resize: vertical;">${this.escapeHtml(ctx.defaultMsg)}</textarea>
      </div>

      <!-- Action notice -->
      <div style="background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 6px; padding: 8px 12px; font-size: 12px; color: #93c5fd; display: flex; align-items: center; gap: 8px; margin-bottom: 16px;">
        <span>💡</span> Clicking <strong>Launch SMS App</strong> opens your system messaging application with recipient and text pre-filled. You can also copy to clipboard.
      </div>
    `;

    container.innerHTML = html;
  }

  toggleEditMode() {
    const isEdit = document.getElementById('dt-sms-edit-toggle')?.checked;
    if (!isEdit) {
      this.updateNotifyMessage();
    }
  }

  /**
   * Dynamically formats 1st Aid / CPR / Crane Cert text message based on user option selections
   */
  updateNotifyMessage() {
    const ctx = this.currentContext;
    if (!ctx) return;

    // Skip regeneration if manual edit mode is turned on
    const isManualEdit = document.getElementById('dt-sms-edit-toggle')?.checked;
    if (isManualEdit) return;

    if (ctx.isCraneCert) {
      const rawStart = document.getElementById('dt-sms-crane-start')?.value;
      const rawEnd = document.getElementById('dt-sms-crane-end')?.value;
      const startStr = rawStart ? this.formatDateMMDDYYYY(rawStart) : '';
      const endStr = rawEnd ? this.formatDateMMDDYYYY(rawEnd) : '';

      let dateScheduleText = '';
      if (startStr && endStr) {
        dateScheduleText = `starting ${startStr} and ending ${endStr}`;
      } else if (startStr) {
        dateScheduleText = `starting ${startStr}`;
      } else if (endStr) {
        dateScheduleText = `ending ${endStr}`;
      } else {
        dateScheduleText = `starting soon and ending soon`;
      }

      let message = `Hi ${ctx.firstName}, your Crane Cert is expiring and needs to be renewed. There is a class at MSLCAT ${dateScheduleText}. You will need to contact MSLCAT directly to register: Phone: (801) 562-2929 Email: office@mslcat.org Website: mslcat.org (Mon-Fri 7:30am-4pm MT). Have your Name, Email Address, and last 4 of your SSN ready when you call. Let me know when you get signed up!`;

      const textarea = document.getElementById('dt-sms-message-text');
      if (textarea) textarea.value = message;
      return;
    }

    if (!ctx.isFirstAidCpr) return;

    const onlineChecked = document.getElementById('dt-sms-opt-online')?.checked;
    const inPersonChecked = document.getElementById('dt-sms-opt-inperson')?.checked;
    const mslcatChecked = document.getElementById('dt-sms-opt-mslcat')?.checked;

    const ipDetails = document.getElementById('dt-sms-inperson-details');
    if (ipDetails) ipDetails.style.display = inPersonChecked ? 'block' : 'none';

    const mslcatDetails = document.getElementById('dt-sms-mslcat-details');
    if (mslcatDetails) mslcatDetails.style.display = mslcatChecked ? 'block' : 'none';

    const expStatus = ctx.isExpired ? 'is expired' : (ctx.expirationDate ? `will expire on ${ctx.expirationDate}` : 'is expiring');
    let message = `Hi ${ctx.firstName}, your 1st Aid/CPR certification ${expStatus}. `;

    const options = [];

    if (onlineChecked) {
      options.push('get into my next Online Class');
    }

    if (inPersonChecked) {
      const ipDate = document.getElementById('dt-sms-ip-date')?.value;
      const ipStart = document.getElementById('dt-sms-ip-start')?.value;
      const ipEnd = document.getElementById('dt-sms-ip-end')?.value;
      const ipLoc = document.getElementById('dt-sms-ip-loc')?.value.trim();

      let inPersonText = 'take my next In Person class';
      if (ipDate) {
        inPersonText += ' on ' + this.formatDateMMDDYYYY(ipDate);
        if (ipStart) {
          inPersonText += ' from ' + this.formatTimeAMPM(ipStart);
          if (ipEnd) {
            inPersonText += ' - ' + this.formatTimeAMPM(ipEnd);
          }
        }
        if (ipLoc) {
          inPersonText += ' in ' + ipLoc;
        }
      }
      options.push(inPersonText);
    }

    if (mslcatChecked) {
      const mslcatDate = document.getElementById('dt-sms-mslcat-date')?.value;
      let mslcatText = 'let Tim know that you are taking the one in Helena at the MSLCAT Training Center';
      if (mslcatDate) {
        mslcatText += ' on ' + this.formatDateMMDDYYYY(mslcatDate);
      }
      options.push(mslcatText);
    }

    if (options.length === 0) {
      message += 'Please let me know your availability for a renewal class.';
    } else if (options.length === 1) {
      message += 'Would you like to ' + options[0] + '?';
    } else if (options.length === 2) {
      message += 'Would you like to ' + options[0] + ' or ' + options[1] + '?';
    } else if (options.length === 3) {
      message += 'Would you like to ' + options[0] + ', ' + options[1] + ', or ' + options[2] + '?';
    }

    const textarea = document.getElementById('dt-sms-message-text');
    if (textarea) textarea.value = message;
  }

  /**
   * Launches native SMS application with prefilled number and message
   */
  async launchSmsClient() {
    const ctx = this.currentContext;
    if (!ctx) return;

    const textarea = document.getElementById('dt-sms-message-text');
    const msg = textarea ? textarea.value : ctx.defaultMsg;

    if (ctx.type === 'equipment_audit') {
      const validRecs = this._collectAuditSmsRecipientsAndFlushInput();
      if (validRecs.length === 0) {
        if (typeof window.showToast === 'function') window.showToast('⚠️ Add at least one valid phone number first.', 'error');
        else alert('Please add at least one valid phone number first.');
        return;
      }

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(msg).catch(() => {});
      }

      await this._persistAuditSmsPhonesIfRequested();

      if (validRecs.length === 1) {
        window.location.href = `sms:${validRecs[0].clean}?body=${encodeURIComponent(msg)}`;
        validRecs[0].sent = true;
        await this.recordSmsNotification('sms');
        return;
      }

      // Multiple recipients: launch comma-separated group SMS AND keep modal open so user can also click individual Send buttons if Windows Phone Link only takes 1 number
      const groupTargets = validRecs.map(r => r.clean).join(',');
      window.location.href = `sms:${groupTargets}?body=${encodeURIComponent(msg)}`;
      if (!ctx.hasMarkedSent && typeof ctx.onSentCallback === 'function') {
        ctx.hasMarkedSent = true;
        try { await ctx.onSentCallback(); } catch (err) { console.warn('onSentCallback warning:', err); }
      }
      const body = document.getElementById('sms-notification-modal-body');
      if (body) this.renderModalUI(body);
      if (typeof window.showToast === 'function') {
        window.showToast(`📲 Launched group SMS for ${validRecs.length} recipients (message copied — you can also tap each person's Send button above).`, 'success');
      }
      return;
    }

    const cleanPhone = ctx.cleanPhone || '';
    const smsUrl = `sms:${cleanPhone}?body=${encodeURIComponent(msg)}`;

    // Copy message to clipboard automatically as a convenience
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(msg).catch(() => {});
    }

    // Launch default OS SMS handler (Windows Phone Link, Messages, etc.)
    window.location.href = smsUrl;

    // Record notification in local database
    this.recordSmsNotification('sms');
  }

  /**
   * Copies phone number and text message to clipboard
   */
  copyMessageToClipboard() {
    const ctx = this.currentContext;
    if (!ctx) return;

    const textarea = document.getElementById('dt-sms-message-text');
    const msg = textarea ? textarea.value : ctx.defaultMsg;
    let toLine = ctx.cleanPhone || ctx.phone || 'No phone';
    if (ctx.type === 'equipment_audit') {
      const validRecs = this._collectAuditSmsRecipientsAndFlushInput();
      if (validRecs.length > 0) {
        toLine = validRecs.map(r => `${r.name ? `${r.name} ` : ''}${r.phone}`).join(', ');
      }
    }

    const fullPayload = `To: ${toLine}\n\n${msg}`;

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(fullPayload).then(() => {
        alert('📋 Message & phone number(s) copied to clipboard!\n\nYou can now paste it directly into your messaging app.');
        this.recordSmsNotification('sms');
      }).catch(() => {
        alert('Could not copy automatically. Please copy the text from the preview box.');
      });
    }
  }

  /**
   * Records that SMS notification was sent in IndexedDB / local database mutations
   */
  async recordSmsNotification(actionType = 'sent') {
    if (window.currentRoleMode === 'view_only') return;
    const ctx = this.currentContext;
    if (!ctx) return;

    const todayStr = new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });

    if (ctx.type === 'equipment_audit') {
      this._collectAuditSmsRecipientsAndFlushInput();
      await this._persistAuditSmsPhonesIfRequested();
      if (!ctx.hasMarkedSent && typeof ctx.onSentCallback === 'function') {
        ctx.hasMarkedSent = true;
        try {
          await ctx.onSentCallback();
        } catch (err) {
          console.warn('equipment_audit onSentCallback warning:', err);
        }
      }
      if (typeof window.showToast === 'function') {
        window.showToast(`📱 Marked equipment audit SMS sent for ${ctx.foreman}`, 'success');
      }
      setTimeout(() => {
        this.closeSmsModal();
      }, 350);
      return;
    }

    if (ctx.type === 'foreman_report_card') {
      if (typeof ctx.onSentCallback === 'function') {
        try {
          await ctx.onSentCallback();
        } catch (err) {
          console.warn('foreman_report_card onSentCallback warning:', err);
        }
      }
      if (typeof window.showToast === 'function') {
        window.showToast(`💬 Recorded ${ctx.periodLabel || ''} Report Card SMS sent to ${ctx.foreman}`, 'success');
      }
      setTimeout(() => {
        this.closeSmsModal();
      }, 350);
      return;
    }

    if (ctx.type === 'safety_missing') {
      const missCb = document.getElementById('dt-sms-include-missing');
      const failCb = document.getElementById('dt-sms-include-jha-fail');
      const sentMissing = missCb ? missCb.checked : Boolean(ctx.includeMissing !== false && ctx.hasMissing);
      const sentJhaFail = failCb ? failCb.checked : Boolean(ctx.includeJhaFail && ctx.hasJhaFail);

      // 1. Save Missing Reports notification if included (or fallback if neither toggled)
      if (sentMissing || !sentJhaFail) {
        this.saveSafetyComplianceSmsNotified(ctx.jobNum, ctx.weekVal, todayStr);
      }
      // 1b. Save JHA Quality Fail notification separately so Wednesday fails track independently
      if (sentJhaFail) {
        this.saveJhaFailSmsNotified(ctx.jobNum, ctx.weekVal, todayStr);
      }

      // 2. Update snapshot table row if available (Missing Reports SMS Notified column)
      if (sentMissing || !sentJhaFail) {
        const snap = (this.db && typeof this.db.getSnapshot === 'function') ? this.db.getSnapshot() : (this.db ? this.db.snapshot : null);
        const scTable = snap && snap.tables ? (snap.tables['safety_compliance'] || snap.tables['Safety Compliance']) : null;
        if (scTable && scTable.rows) {
          const cleanJob = String(ctx.jobNum || '').trim();
          const cleanWeek = String(ctx.weekVal || '').trim();
          const matchedRow = scTable.rows.find(r => {
            const rJob = String(r['Job Number'] || r['Crew'] || '').trim();
            const rWeek = String(r['Week Start'] || r['Week'] || '').trim();
            return rJob.toLowerCase() === cleanJob.toLowerCase() &&
                   (rWeek === cleanWeek || rWeek.startsWith(cleanWeek) || cleanWeek.startsWith(rWeek));
          });
          if (matchedRow) {
            matchedRow['SMS Notified'] = todayStr;
          }
          if (this.db && typeof this.db.markTableDirty === 'function') {
            this.db.markTableDirty('safety_compliance');
          }
          if (this.db && typeof this.db.persistSnapshot === 'function') {
            try {
              await this.db.persistSnapshot(snap);
            } catch (err) {
              console.warn('Could not persist snapshot for safety SMS:', err);
            }
          }
        }
      }

      // 3. Refresh Safety Compliance UI
      if (window.sheetNavigator && typeof window.sheetNavigator.renderSafetyCompliance === 'function') {
        window.sheetNavigator.renderSafetyCompliance();
      }

      // 4. Toast notification
      if (typeof window.showToast === 'function') {
        const label = sentMissing && sentJhaFail
          ? 'Missing Reports + JHA Fail SMS'
          : (sentJhaFail ? 'JHA Quality Fail SMS' : 'SMS reminder');
        window.showToast(`💬 Recorded ${label} for Foreman ${ctx.foreman} (${ctx.jobNum})`, 'success');
      }

      setTimeout(() => {
        this.closeSmsModal();
      }, 400);
      return;
    }

    const isInstructions = ctx.type === 'instructions';
    let smsSegment = '';
    if (isInstructions) {
      smsSegment = `Instructions Sent ${todayStr}`;
    } else if (actionType === 'notified') {
      smsSegment = `Notified ${todayStr}`;
    } else {
      smsSegment = `Sent ${todayStr}`;
    }
    let notifStatus = smsSegment;

    const snap = (this.db && typeof this.db.getSnapshot === 'function') ? this.db.getSnapshot() : (this.db ? this.db.snapshot : null);
    const certsTable = snap && snap.tables ? (snap.tables['expiring_certs'] || snap.tables['Expiring Certs']) : null;

    if (certsTable && certsTable.rows) {
      const headers = certsTable.headers || [];
      let colIdx = headers.findIndex(h => /^sms/i.test(h)) + 1;
      if (colIdx <= 0) colIdx = 9;

      const matchedRow = this.findExpiringCertRow(certsTable, ctx.employeeName, ctx.certType, ctx.rowIdx);

      if (matchedRow) {
        let targetRowIdx = matchedRow._rowIdx;
        if (!targetRowIdx) {
          const idxInRows = certsTable.rows.indexOf(matchedRow);
          targetRowIdx = idxInRows !== -1 ? idxInRows + 2 : ctx.rowIdx;
          if (targetRowIdx) matchedRow._rowIdx = targetRowIdx;
        }
        const oldSmsVal = String(matchedRow['SMS'] || '').trim();
        const existingParsed = this.parseCertSmsStatus(oldSmsVal);
        // Preserve Crane Class enrollment confirmation if already recorded!
        notifStatus = this.composeCertSmsStatus(smsSegment, existingParsed.enrolledSegment);

        const rowEmpName = String(matchedRow['Employee Name'] || matchedRow['Employee'] || matchedRow['Name'] || ctx.employeeName || '').trim();
        const rowCertType = String(matchedRow['Item Type'] || matchedRow['Cert Type'] || matchedRow['Certification'] || ctx.certType || '').trim();

        matchedRow['SMS'] = notifStatus;
        if (certsTable.rawGrid && targetRowIdx && certsTable.rawGrid[targetRowIdx - 1]) {
          certsTable.rawGrid[targetRowIdx - 1][colIdx - 1] = notifStatus;
        }

        if (this.db && typeof this.db.addMutation === 'function') {
          await this.db.addMutation({
            action: 'UPDATE_CELL',
            sheetName: certsTable.name || 'Expiring Certs',
            tableKey: 'expiring_certs',
            row: targetRowIdx,
            col: colIdx,
            header: headers[colIdx - 1] || 'SMS',
            itemIdentifier: `${rowEmpName} | ${rowCertType}`,
            employeeName: rowEmpName,
            certName: rowCertType,
            itemType: rowCertType,
            oldValue: oldSmsVal,
            value: notifStatus
          });
        }

        if (this.db && typeof this.db.saveLocalSnapshot === 'function') {
          await this.db.saveLocalSnapshot();
        } else if (this.db && typeof this.db.persistSnapshot === 'function') {
          await this.db.persistSnapshot(snap);
        }
      }
    }

    // Refresh UI across active views and open modals
    if (window.sheetNavigator) {
      if (typeof window.sheetNavigator.renderExpiringCerts === 'function' &&
          (window.sheetNavigator.currentSheetKey === 'expiring_certs' || document.getElementById('expiring-certs-view')?.classList.contains('active'))) {
        window.sheetNavigator.renderExpiringCerts();
      }
      if (typeof window.sheetNavigator.renderActiveView === 'function') {
        window.sheetNavigator.renderActiveView();
      } else if (typeof window.sheetNavigator.renderCurrentSheet === 'function') {
        window.sheetNavigator.renderCurrentSheet();
      }
    }
    if (window.employeeProfileEngine && window.employeeProfileEngine.currentEmployeeData) {
      const match = (window.employeeProfileEngine.currentEmployeeData.certifications || []).find(c => {
        const ct = String(c.certType || '').toLowerCase().trim();
        const targetCt = String(ctx.certType || '').toLowerCase().trim();
        if (ct.includes('crane') && targetCt.includes('crane') && (ct.includes('eval') !== targetCt.includes('eval'))) {
          return false;
        }
        return ct === targetCt || ct.includes(targetCt) || targetCt.includes(ct);
      });
      if (match) {
        match.smsStatus = notifStatus;
        const modalBody = document.getElementById('employee-profile-modal-body');
        if (modalBody) window.employeeProfileEngine.renderModalContent(modalBody);
      }
    }

    if (typeof window.showToast === 'function') {
      const actionLabel = isInstructions ? 'class instructions' : (actionType === 'notified' ? 'marked as notified' : 'SMS notification');
      window.showToast(`✅ Recorded ${actionLabel} for ${ctx.employeeName} (${ctx.certType})`, 'success');
    }

    setTimeout(() => {
      this.closeSmsModal();
    }, 400);
  }

  closeSmsModal() {
    const modal = document.getElementById('sms-notification-modal');
    if (modal) modal.classList.remove('active');
    const titleEl = document.getElementById('sms-notification-modal-title');
    if (titleEl) titleEl.innerHTML = '<span style="font-weight: 700;">Send SMS Notification</span>';
    const modalHeader = modal ? modal.querySelector('.modal-header') : null;
    if (modalHeader) {
      modalHeader.style.background = 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)';
    }
    const markBtn = modal ? modal.querySelector('.modal-footer .btn-success') : null;
    if (markBtn) {
      markBtn.innerHTML = '<span>✅</span> Mark as Notified';
      markBtn.title = 'Mark this employee as notified without opening messaging app';
    }
    this.currentContext = null;
  }

  /**
   * Opens the Class Instructions / Registration SMS modal (Stage 2)
   */
  openClassInstructionsSms(employeeName, certType, expirationDate, rowIdx = null, colIdx = null, sheetName = 'Expiring Certs') {
    const modal = document.getElementById('sms-notification-modal');
    const body = document.getElementById('sms-notification-modal-body');
    const titleEl = document.getElementById('sms-notification-modal-title');
    if (!modal || !body) return;

    if (titleEl) {
      titleEl.innerHTML = '<span style="font-size: 18px;">📅</span> <span style="font-weight: 700;">Send Class Instructions & Registration</span>';
    }
    const modalHeader = modal.querySelector('.modal-header');
    if (modalHeader) {
      modalHeader.style.background = 'linear-gradient(135deg, #059669 0%, #047857 100%)';
    }
    const markBtn = modal.querySelector('.modal-footer .btn-success');
    if (markBtn) {
      markBtn.innerHTML = '<span>📋</span> Mark Instructions Sent';
      markBtn.title = 'Mark class instructions as sent without opening messaging app';
    }

    const phone = this.getEmployeePhone(employeeName);
    let cleanPhone = phone.replace(/[^0-9]/g, '');
    if (cleanPhone.length === 10) cleanPhone = '1' + cleanPhone;

    const firstName = String(employeeName || '').trim().split(' ')[0] || 'there';

    let dateStr = '';
    let isExpired = false;
    if (expirationDate && expirationDate !== 'N/A' && expirationDate !== '—') {
      dateStr = String(expirationDate).trim();
      const d = new Date(expirationDate);
      if (!isNaN(d.getTime())) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        isExpired = d < today;
      }
    }

    this.currentContext = {
      type: 'instructions',
      employeeName,
      firstName,
      certType: certType || 'CPR',
      expirationDate: dateStr,
      isExpired,
      phone,
      cleanPhone,
      rowIdx,
      colIdx,
      sheetName,
      classType: 'Online'
    };

    this.renderInstructionsModalUI(body);
    modal.classList.add('active');

    setTimeout(() => this.updateInstructionsMessage(), 50);
  }

  /**
   * Renders the Stage 2 Class Instructions modal content
   */
  renderInstructionsModalUI(container) {
    const ctx = this.currentContext;
    if (!ctx) return;

    let html = `
      <!-- Employee Info Summary Card -->
      <div style="background-color: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px; margin-bottom: 16px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
        <div>
          <div style="font-size: 16px; font-weight: 800; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
            <span>👤</span> ${this.escapeHtml(ctx.employeeName)}
          </div>
          <div style="font-size: 13px; color: var(--text-secondary); margin-top: 2px;">
            <strong>${this.escapeHtml(ctx.certType)}</strong> &nbsp;·&nbsp;
            <span style="color: ${ctx.isExpired ? '#ef4444' : '#f59e0b'}; font-weight: 700;">
              ${ctx.isExpired ? '⚠️ Expired: ' : '⏳ Expires: '} ${this.escapeHtml(ctx.expirationDate || 'N/A')}
            </span>
          </div>
        </div>
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          ${ctx.phone ? `
            <div style="font-size: 14px; font-weight: 700; color: #60a5fa; background: rgba(59, 130, 246, 0.15); padding: 4px 10px; border-radius: 6px; border: 1px solid rgba(59, 130, 246, 0.3);">
              📞 ${this.escapeHtml(ctx.phone)}
            </div>
          ` : `
            <div style="font-size: 12px; color: #ef4444; background: rgba(239, 68, 68, 0.15); padding: 4px 10px; border-radius: 6px; border: 1px solid rgba(239, 68, 68, 0.3);">
              ⚠️ No Phone on File
            </div>
          `}
          <button class="btn btn-secondary" style="font-size: 11px; padding: 4px 8px; display: inline-flex; align-items: center; gap: 4px; color: #f59e0b; border-color: rgba(245, 158, 11, 0.4); background: rgba(245, 158, 11, 0.15); cursor: pointer;" title="Switch back to initial notification (Stage 1)" onclick="window.smsDialogEngine.openCertSms('${this.escapeJs(ctx.employeeName)}', '${this.escapeJs(ctx.certType)}', '${this.escapeJs(ctx.expirationDate)}', ${ctx.rowIdx}, ${ctx.colIdx}, '${this.escapeJs(ctx.sheetName)}');">
            ↩️ Initial Notification
          </button>
        </div>
      </div>

      <!-- Class Type & Registration Details Card -->
      <div style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px; margin-bottom: 16px;">
        <div style="font-size: 13px; font-weight: 700; color: #34d399; margin-bottom: 10px; display: flex; align-items: center; gap: 6px;">
          <span>🎓</span> Select Class Type & Schedule Details:
        </div>

        <!-- Class Type Selection -->
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; margin-bottom: 14px;">
          <label style="border: 1px solid var(--border-color); border-radius: 6px; padding: 8px 12px; background: var(--bg-primary); display: flex; align-items: center; gap: 8px; cursor: pointer; user-select: none;">
            <input type="radio" name="dt-sms-inst-classtype" value="Online" checked onchange="window.smsDialogEngine.onInstructionsClassTypeChange()" style="accent-color: #10b981; width: 16px; height: 16px;">
            <span style="font-size: 12.5px; font-weight: 700;">💻 Online Class</span>
          </label>
          <label style="border: 1px solid var(--border-color); border-radius: 6px; padding: 8px 12px; background: var(--bg-primary); display: flex; align-items: center; gap: 8px; cursor: pointer; user-select: none;">
            <input type="radio" name="dt-sms-inst-classtype" value="InPersonMPC" onchange="window.smsDialogEngine.onInstructionsClassTypeChange()" style="accent-color: #10b981; width: 16px; height: 16px;">
            <span style="font-size: 12.5px; font-weight: 700;">🧑‍🏫 In Person with Me</span>
          </label>
          <label style="border: 1px solid var(--border-color); border-radius: 6px; padding: 8px 12px; background: var(--bg-primary); display: flex; align-items: center; gap: 8px; cursor: pointer; user-select: none;">
            <input type="radio" name="dt-sms-inst-classtype" value="InPersonMSLCAT" onchange="window.smsDialogEngine.onInstructionsClassTypeChange()" style="accent-color: #10b981; width: 16px; height: 16px;">
            <span style="font-size: 12.5px; font-weight: 700;">🏢 In Person MSLCAT</span>
          </label>
        </div>

        <!-- Inputs for Online Class -->
        <div id="dt-sms-inst-online-fields" style="display: block;">
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; margin-bottom: 8px;">
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Class Start Date *</label>
              <input type="date" id="dt-sms-inst-start" onchange="window.smsDialogEngine.updateInstructionsMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Last Day (End Date) *</label>
              <input type="date" id="dt-sms-inst-end" onchange="window.smsDialogEngine.updateInstructionsMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Other Classmates *</label>
              <input type="number" id="dt-sms-inst-size" min="1" value="1" onchange="window.smsDialogEngine.updateInstructionsMessage()" onkeyup="window.smsDialogEngine.updateInstructionsMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
          </div>
          <div style="font-size: 11.5px; color: #94a3b8; line-height: 1.4;">
            💡 <em>Red Cross online course reminder: Email invitation will come from <strong>"Sales Force"</strong>.</em>
          </div>
        </div>

        <!-- Inputs for In Person with Me -->
        <div id="dt-sms-inst-inperson-fields" style="display: none;">
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; margin-bottom: 8px;">
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Class Date *</label>
              <input type="date" id="dt-sms-inst-ip-date" onchange="window.smsDialogEngine.updateInstructionsMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Start Time</label>
              <input type="time" id="dt-sms-inst-ip-start" onchange="window.smsDialogEngine.updateInstructionsMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">End Time</label>
              <input type="time" id="dt-sms-inst-ip-end" onchange="window.smsDialogEngine.updateInstructionsMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Location</label>
              <input type="text" id="dt-sms-inst-ip-loc" placeholder="e.g. Helena Shop" onkeyup="window.smsDialogEngine.updateInstructionsMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
          </div>
        </div>

        <!-- Inputs for In Person MSLCAT -->
        <div id="dt-sms-inst-mslcat-fields" style="display: none;">
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 8px;">
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Class Start Date *</label>
              <input type="date" id="dt-sms-inst-mslcat-start" onchange="window.smsDialogEngine.updateInstructionsMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
            <div>
              <label style="font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; font-weight: 600;">Class End Date</label>
              <input type="date" id="dt-sms-inst-mslcat-end" onchange="window.smsDialogEngine.updateInstructionsMessage()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 7px 10px; font-size: 13px;">
            </div>
          </div>
          <div style="font-size: 11.5px; color: #94a3b8; line-height: 1.4;">
            💡 <em>MSLCAT Training Center located in Helena.</em>
          </div>
        </div>
      </div>

      <!-- Message Editor / Preview Box -->
      <div style="margin-bottom: 16px;">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <label style="font-size: 12px; font-weight: 700; color: var(--text-secondary); margin: 0;">💬 Text Message Content</label>
            <span id="dt-sms-inst-char-count" style="font-size: 11px; color: var(--text-muted);">(0 characters)</span>
          </div>
          <label style="display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-muted); cursor: pointer; margin: 0;">
            <input type="checkbox" id="dt-sms-inst-edit-toggle" onchange="window.smsDialogEngine.toggleInstructionsEditMode()" style="accent-color: #10b981;">
            <span>Edit message text manually</span>
          </label>
        </div>
        <textarea id="dt-sms-message-text" rows="6" onkeyup="window.smsDialogEngine.updateInstructionsCharCount()" style="width: 100%; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary); padding: 10px; font-family: sans-serif; font-size: 13px; line-height: 1.45; resize: vertical;"></textarea>
      </div>

      <!-- Action notice -->
      <div style="background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.25); border-radius: 6px; padding: 8px 12px; font-size: 12px; color: #a7f3d0; display: flex; align-items: center; gap: 8px; margin-bottom: 16px;">
        <span>💡</span> Clicking <strong>Launch SMS App</strong> opens your messaging application with recipient and text pre-filled. You can also copy to clipboard.
      </div>
    `;

    container.innerHTML = html;
  }

  onInstructionsClassTypeChange() {
    const selected = this.getSelectedInstructionsClassType();

    const onlineFields = document.getElementById('dt-sms-inst-online-fields');
    const ipFields = document.getElementById('dt-sms-inst-inperson-fields');
    const mslcatFields = document.getElementById('dt-sms-inst-mslcat-fields');

    if (onlineFields) onlineFields.style.display = selected === 'Online' ? 'block' : 'none';
    if (ipFields) ipFields.style.display = selected === 'InPersonMPC' ? 'block' : 'none';
    if (mslcatFields) mslcatFields.style.display = selected === 'InPersonMSLCAT' ? 'block' : 'none';

    this.updateInstructionsMessage();
  }

  getSelectedInstructionsClassType() {
    const radios = document.getElementsByName('dt-sms-inst-classtype');
    for (const r of radios) {
      if (r.checked) return r.value;
    }
    return 'Online';
  }

  toggleInstructionsEditMode() {
    const isEdit = document.getElementById('dt-sms-inst-edit-toggle')?.checked;
    const textarea = document.getElementById('dt-sms-message-text');
    if (textarea) textarea.readOnly = !isEdit;
    if (!isEdit) {
      this.updateInstructionsMessage();
    }
  }

  updateInstructionsCharCount() {
    const textarea = document.getElementById('dt-sms-message-text');
    const countEl = document.getElementById('dt-sms-inst-char-count');
    if (!textarea || !countEl) return;
    const len = textarea.value.length;
    countEl.textContent = `(${len} characters)`;
    if (len > 320) {
      countEl.style.color = '#ef4444';
      countEl.style.fontWeight = '700';
    } else if (len > 160) {
      countEl.style.color = '#f59e0b';
      countEl.style.fontWeight = '700';
    } else {
      countEl.style.color = 'var(--text-muted)';
      countEl.style.fontWeight = 'normal';
    }
  }

  updateInstructionsMessage() {
    const ctx = this.currentContext;
    if (!ctx || ctx.type !== 'instructions') return;

    const isManual = document.getElementById('dt-sms-inst-edit-toggle')?.checked;
    if (isManual) {
      this.updateInstructionsCharCount();
      return;
    }

    const classType = this.getSelectedInstructionsClassType();
    const firstName = ctx.firstName || 'there';
    let message = '';

    if (classType === 'Online') {
      const rawStart = document.getElementById('dt-sms-inst-start')?.value;
      const rawEnd = document.getElementById('dt-sms-inst-end')?.value;
      const startStr = rawStart ? this.formatDateMMDDYYYY(rawStart) : '';
      const endStr = rawEnd ? this.formatDateMMDDYYYY(rawEnd) : '';
      const rawSize = document.getElementById('dt-sms-inst-size')?.value;
      const classSize = parseInt(rawSize, 10) || 1;

      message = `Hi ${firstName}, I have you registered for the Online Class. `;
      if (startStr && endStr) {
        message += `Class starts on ${startStr} and the last day is ${endStr}. `;
      } else if (startStr) {
        message += `Class starts on ${startStr}. `;
      } else {
        message += `Class starts on (start date) and the last day is (end date). `;
      }
      const empText = classSize === 1 ? '1 other employee' : `${classSize} other employees`;
      message += `There will be ${empText} in the class with you and I cannot complete the class until everyone has finished with the online portion. `;
      message += `Don't be the guy that makes everyone else wait. `;
      message += `The class is through Red Cross but the invitation email will come from "Sales Force". `;
      message += `If you don't see it double check your spam folder. If you still don't see it, let me know.`;
    } else if (classType === 'InPersonMPC') {
      const rawDate = document.getElementById('dt-sms-inst-ip-date')?.value;
      const dateStr = rawDate ? this.formatDateMMDDYYYY(rawDate) : '';
      const start = document.getElementById('dt-sms-inst-ip-start')?.value;
      const end = document.getElementById('dt-sms-inst-ip-end')?.value;
      const loc = document.getElementById('dt-sms-inst-ip-loc')?.value.trim();

      message = `Hi ${firstName}, I have you scheduled for the In Person class with me. `;
      if (dateStr) {
        message += `Class is on ${dateStr}`;
        if (start) {
          message += ` from ${this.formatTimeAMPM(start)}`;
          if (end) message += ` - ${this.formatTimeAMPM(end)}`;
        }
        if (loc) message += ` in ${loc}`;
        message += `. `;
      } else {
        message += `Class is on (date). `;
      }
      message += `Let me know if you have any questions!`;
    } else if (classType === 'InPersonMSLCAT') {
      const rawStart = document.getElementById('dt-sms-inst-mslcat-start')?.value;
      const rawEnd = document.getElementById('dt-sms-inst-mslcat-end')?.value;
      const startStr = rawStart ? this.formatDateMMDDYYYY(rawStart) : '';
      const endStr = rawEnd ? this.formatDateMMDDYYYY(rawEnd) : '';

      message = `Hi ${firstName}, I have you registered for the In Person class at the MSLCAT Training Center in Helena. `;
      if (startStr && endStr) {
        message += `Class starts on ${startStr} and ends on ${endStr}. `;
      } else if (startStr) {
        message += `Class is on ${startStr}. `;
      } else {
        message += `Class is on (date). `;
      }
      message += `Let me know if you have any questions!`;
    }

    const textarea = document.getElementById('dt-sms-message-text');
    if (textarea) textarea.value = message;
    this.updateInstructionsCharCount();
  }

  formatDateMMDDYYYY(dateStr) {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      return `${parts[1]}/${parts[2]}/${parts[0]}`;
    }
    return dateStr;
  }

  formatTimeAMPM(timeStr) {
    if (!timeStr) return '';
    const parts = timeStr.split(':');
    let hours = parseInt(parts[0], 10);
    const minutes = parts[1];
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    return `${hours}:${minutes} ${ampm}`;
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

window.smsDialogEngine = new SMSDialogEngine(window.localDB);

