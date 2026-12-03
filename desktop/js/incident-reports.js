/**
 * Safety Assistant Desktop - Incident Reports Engine
 * 
 * Manages incident reports received from mptablets@mountainpower.com.
 * Organizes reports by yearly quarter (Q1: Jan-Mar, Q2: Apr-Jun, Q3: Jul-Sep, Q4: Oct-Dec),
 * splits incident types into filterable tags, cross-references foremen with Job Tracking,
 * and provides high-res photo gallery lightboxes & inline PDF viewing.
 */

class IncidentReportsEngine {
  constructor(db) {
    this.db = db;
    this.selectedYear = new Date().getFullYear().toString();
    this.selectedQuarter = 'all'; // 'all', 'Q1', 'Q2', 'Q3', 'Q4'
    this.selectedTag = 'all';
    this.searchQuery = '';
    this.isScanning = false;
    this.attachmentsCache = new Map(); // emailId -> { pdf, photos }
    this.lightboxState = {
      isOpen: false,
      photos: [],
      currentIndex: 0,
      incident: null
    };

    window.incidentReportsEngine = this;
  }

  init() {
    console.log('IncidentReportsEngine initialized');
  }

  /**
   * Helper to normalize date strings to Date object
   */
  parseDate(val) {
    if (!val || val === 'N/A' || val === '—') return null;
    if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
    const s = String(val).trim();
    if (s.includes('/')) {
      const parts = s.split(' ')[0].split('/');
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
      const parts = s.split(' ')[0].split('-');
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

  /**
   * Splits a comma or slash-separated incident type string into clean individual tags
   */
  splitIncidentTags(rawType) {
    if (!rawType || rawType === '—' || rawType === 'N/A') return ['General Incident'];
    const parts = String(rawType)
      .split(/[,;/+]+/)
      .map(t => t.trim())
      .filter(t => t.length > 0);
    return parts.length > 0 ? parts : ['General Incident'];
  }

  /**
   * Returns a representative emoji for an incident type tag
   */
  getTagIcon(tag) {
    const t = String(tag).toLowerCase();
    if (t.includes('vehicle') || t.includes('truck') || t.includes('trailer') || t.includes('car')) return '🚗';
    if (t.includes('property') || t.includes('building') || t.includes('fence')) return '💥';
    if (t.includes('utility') || t.includes('strike') || t.includes('power') || t.includes('electric') || t.includes('gas')) return '⚡';
    if (t.includes('injury') || t.includes('medical') || t.includes('first aid')) return '🩹';
    if (t.includes('near miss') || t.includes('hazard')) return '⚠️';
    if (t.includes('equipment') || t.includes('tool') || t.includes('rig') || t.includes('bucket')) return '🛠️';
    if (t.includes('spill') || t.includes('environmental') || t.includes('oil')) return '🛢️';
    return '📋';
  }

  /**
   * Returns visual styling for an incident type tag
   */
  getTagStyle(tag) {
    const t = String(tag).toLowerCase();
    if (t.includes('injury') || t.includes('medical')) {
      return { bg: 'rgba(239, 68, 68, 0.15)', text: '#fca5a5', border: 'rgba(239, 68, 68, 0.35)' };
    }
    if (t.includes('vehicle') || t.includes('property') || t.includes('trailer')) {
      return { bg: 'rgba(245, 158, 11, 0.15)', text: '#fcd34d', border: 'rgba(245, 158, 11, 0.35)' };
    }
    if (t.includes('utility') || t.includes('strike') || t.includes('electric')) {
      return { bg: 'rgba(168, 85, 247, 0.15)', text: '#d8b4fe', border: 'rgba(168, 85, 247, 0.35)' };
    }
    if (t.includes('near miss')) {
      return { bg: 'rgba(59, 130, 246, 0.15)', text: '#93c5fd', border: 'rgba(59, 130, 246, 0.35)' };
    }
    if (t.includes('equipment')) {
      return { bg: 'rgba(20, 184, 166, 0.15)', text: '#5eead4', border: 'rgba(20, 184, 166, 0.35)' };
    }
    return { bg: 'rgba(148, 163, 184, 0.15)', text: '#cbd5e1', border: 'rgba(148, 163, 184, 0.3)' };
  }

  /**
   * Formats raw time string cleanly, stripping out base 1899-12-30 serialization artifacts
   */
  formatDisplayTime(rawTime) {
    if (!rawTime) return '';
    const str = String(rawTime).trim();
    if (!str || str.toLowerCase() === 'undefined' || str.toLowerCase() === 'null') return '';

    // If it's a serial date with 1899 or ISO string
    if (str.includes('1899-12-30') || str.includes('T')) {
      const d = new Date(str);
      if (!isNaN(d.getTime())) {
        return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      }
    }

    // Clean up any ? from OCR e.g. "3:50?PM" -> "3:50 PM"
    return str.replace(/\?/g, ' ').replace(/\s+/g, ' ').trim();
  }

  /**
   * Formats raw date string into clean MM/DD/YYYY format
   */
  formatDisplayDate(rawDate) {
    if (!rawDate) return '';
    const str = String(rawDate).trim();
    if (!str || str.toLowerCase() === 'undefined') return '';

    // If ISO date string e.g. "2026-09-29T06:00:00.000Z"
    if (str.includes('T') || str.includes('-')) {
      const d = this.parseDate(str);
      if (d && !isNaN(d.getTime())) {
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        const yy = d.getFullYear();
        return `${mm}/${dd}/${yy}`;
      }
    }
    return str;
  }

  /**
   * Loads all incident reports from the local database snapshot
   */
  loadIncidents() {
    const snap = this.db?.getSnapshot?.();
    const table = snap?.tables?.['incident_reports'] || this.db?.getTable?.('incident_reports');
    const rows = table?.rows || [];

    // Build foreman and job city lookup maps from Job Tracking AND Safety Compliance (Job-#-first attribution)
    const jtTable = snap?.tables?.['job_tracking'] || this.db?.getTable?.('job_tracking');
    const jtRows = jtTable?.rows || [];
    const jobInfoMap = new Map();

    const stripBaseJob = (j) => {
      let s = String(j || '').trim().replace(/^job\s*#?\s*/i, '');
      s = s.replace(/\s*\([^)]*\)\s*$/g, '').trim();
      s = s.replace(/\s+-\s+.*$/g, '').trim();
      s = s.replace(/\.\d+.*$/, '').trim();
      return s;
    };

    jtRows.forEach(jr => {
      const jNum = stripBaseJob(jr['Job Number'] || jr['Job #'] || '');
      const fMan = String(jr['Foreman'] || jr['Crew Lead'] || jr['Lead'] || '').trim();
      const city = String(jr['Location'] || jr['Job Location'] || '').trim();
      const name = String(jr['Job Name'] || '').trim();
      if (jNum) {
        jobInfoMap.set(jNum, { foreman: fMan, location: city, jobName: name });
        const noZero = jNum.replace(/^0+/, '');
        if (noZero) jobInfoMap.set(noZero, { foreman: fMan, location: city, jobName: name });
      }
    });

    // Build Safety Compliance job+week -> foreman timeline so historical / migrated jobs
    // (e.g. 009-26, 018-26, 049-26, 052-26) resolve to the exact foreman running that job that week
    const scTable = snap?.tables?.['safety_compliance'] || this.db?.getTable?.('safety_compliance');
    const scRows = scTable?.rows || [];
    const scWeeksByJob = new Map(); // jobKey -> Array<{ weekStartMs, weekKey, foreman }>
    const fmtDateKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    scRows.forEach(sr => {
      const bj = stripBaseJob(sr['Job Number'] || sr['Crew'] || sr['Job #'] || '');
      const fm = String(sr['Foreman'] || sr['Crew Lead'] || sr['Lead'] || '').trim();
      const ws = this.parseDate(sr['Week Start'] || sr['Week']);
      if (!bj || !fm || !ws || isNaN(ws.getTime())) return;
      const entry = { weekStartMs: ws.getTime(), weekKey: fmtDateKey(ws), foreman: fm };
      [bj, bj.replace(/^0+/, '')].filter(Boolean).forEach(k => {
        if (!scWeeksByJob.has(k)) scWeeksByJob.set(k, []);
        scWeeksByJob.get(k).push(entry);
      });
    });

    const resolveCrewForemanByJob = (jobStr, incidentDateObj) => {
      const bj = stripBaseJob(jobStr);
      if (!bj) return '';
      const noZero = bj.replace(/^0+/, '');
      const wks = scWeeksByJob.get(bj) || scWeeksByJob.get(noZero);
      if (wks && wks.length > 0 && incidentDateObj && !isNaN(incidentDateObj.getTime())) {
        const sun = new Date(incidentDateObj.getFullYear(), incidentDateObj.getMonth(), incidentDateObj.getDate() - incidentDateObj.getDay(), 12, 0, 0);
        const targetKey = fmtDateKey(sun);
        const exact = wks.find(w => w.weekKey === targetKey);
        if (exact) return exact.foreman;

        let best = null;
        let bestDist = Infinity;
        wks.forEach(w => {
          const diff = incidentDateObj.getTime() - w.weekStartMs;
          const dist = Math.abs(diff);
          const weighted = diff >= 0 ? dist : dist + 86400000;
          if (weighted < bestDist) {
            bestDist = weighted;
            best = w;
          }
        });
        if (best) return best.foreman;
      }
      const jt = jobInfoMap.get(bj) || jobInfoMap.get(noZero);
      if (jt && jt.foreman) return jt.foreman;
      // Check FY-transitioned successor in Job Tracking (e.g. 009-26 -> 009-27)
      const fyM = bj.match(/^(\d+)-(\d{2})$/);
      if (fyM) {
        const nextJob = `${fyM[1]}-${String(parseInt(fyM[2], 10) + 1).padStart(2, '0')}`;
        const succ = jobInfoMap.get(nextJob) || jobInfoMap.get(nextJob.replace(/^0+/, ''));
        if (succ && succ.foreman) return succ.foreman;
      }
      return '';
    };

    const parsedRows = rows.map((row, idx) => {
      const rawDate = row['Date of Incident'] || row['Date'] || row['Date Received'] || '';
      const dObj = this.parseDate(rawDate) || new Date();
      const year = dObj.getFullYear().toString();
      const monthIdx = dObj.getMonth();
      const qNum = Math.floor(monthIdx / 3) + 1;
      const quarterKey = `Q${qNum}`; // 'Q1', 'Q2', 'Q3', 'Q4'
      const yearQuarter = `${year}-${quarterKey}`;

      const rawJob = String(row['Job #'] || row['Job Number'] || '').trim().replace(/^job\s*#?\s*/i, '');
      const baseJobClean = stripBaseJob(rawJob);
      let jtMatch = jobInfoMap.get(baseJobClean) || jobInfoMap.get(baseJobClean.replace(/^0+/, '')) || null;
      if (!jtMatch && baseJobClean) {
        const fyM = baseJobClean.match(/^(\d+)-(\d{2})$/);
        if (fyM) {
          const nextJob = `${fyM[1]}-${String(parseInt(fyM[2], 10) + 1).padStart(2, '0')}`;
          jtMatch = jobInfoMap.get(nextJob) || jobInfoMap.get(nextJob.replace(/^0+/, '')) || null;
        }
      }
      jtMatch = jtMatch || {};

      // Job-Number-First Foreman Resolution:
      // The PDF form asks for "Supervisor Name", where crews routinely list their Area Superintendent
      // (e.g. Sydney Wade, Cory Mahana, Joshua Roberts) or Safety Director instead of the crew foreman.
      // Prioritize the crew foreman assigned to that Job # on the incident date, while preserving
      // the supervisor listed on the form for visibility.
      const rawListedFormForeman = String(row['Foreman'] || '').trim();
      const cleanListed = (!rawListedFormForeman || rawListedFormForeman.toLowerCase() === 'n/a' || rawListedFormForeman === '—')
        ? ''
        : rawListedFormForeman;
      const jobCrewForeman = baseJobClean ? resolveCrewForemanByJob(baseJobClean, dObj) : '';
      const foreman = jobCrewForeman || cleanListed;
      const supervisorListed = (cleanListed && foreman && cleanListed.toLowerCase() !== foreman.toLowerCase())
        ? cleanListed
        : '';

      const rawType = String(row['Incident Type'] || 'General Incident').trim();
      const tags = this.splitIncidentTags(rawType);

      let unitNum = String(row['Unit #'] || '').trim();
      let ticketNum = String(row['Ticket #'] || '').trim();

      // Clean up legacy parsing artifact where Unit # was stored as "Ticket" or "Employee Name: ..."
      if (unitNum.toLowerCase() === 'ticket' || unitNum.toLowerCase().startsWith('employee name:')) {
        unitNum = '';
      }

      // If unitNum is empty and ticketNum has content (from the legacy sheet scan)
      if (!unitNum && ticketNum) {
        const twoParts = ticketNum.match(/^([A-Za-z0-9\-_]+(?:\s+[A-Za-z]+)?)\s+([A-Za-z0-9\-_]+(?:\s+[A-Za-z0-9\-_]+)*)$/);
        if (twoParts && !ticketNum.startsWith('547 LT')) {
          unitNum = twoParts[1].trim();
          ticketNum = twoParts[2].trim();
        } else if (!/^26\d{6,7}$/.test(ticketNum)) {
          unitNum = ticketNum;
          ticketNum = '';
        }
      }

      // If unitNum and ticketNum are identical, ticket is empty
      if (unitNum && ticketNum && unitNum === ticketNum) {
        ticketNum = '';
      }

      // Clean up leaked form field labels from explanation
      let explanation = String(row['Brief Explanation'] || row['Explanation'] || '').trim();
      explanation = explanation
        .replace(/Address of Incident\s*:\s*[^\n\r"']+/gi, '')
        .replace(/Incident Type\s*:\s*[^\n\r"']+/gi, '')
        .replace(/Date of Incident\s*:\s*[^\n\r"']+/gi, '')
        .replace(/Involved Employee\(s\)\s*Name\s*:\s*[^\n\r"']+/gi, '')
        .replace(/\s+/g, ' ')
        .trim();

      // Clean up leaked form field labels from involved employees
      let involvedEmployees = String(row['Involved Employee(s)'] || row['Involved Employees'] || '').trim();
      involvedEmployees = involvedEmployees.replace(/Incident Type\s*:\s*[^\n\r]+/gi, '').trim();

      // Parse revision metadata from notes if present
      const notes = String(row['Notes'] || '').trim();
      let embeddedRevisions = [];
      const revMatch = notes.match(/REVISIONS:(\[.*?\])/);
      if (revMatch) {
        try { embeddedRevisions = JSON.parse(revMatch[1]); } catch (e) {}
      }

      const modTagMatch = (notes + ' ' + (row['PDF Filename'] || '')).match(/\((Modified(?:-\d+)?)\)/i) ||
                          (notes + ' ' + (row['PDF Filename'] || '')).match(/(Modified-\d+|Modified)/i);
      const rowModTag = modTagMatch ? modTagMatch[1] : '';

      const displayTime = this.formatDisplayTime(row['Time']);
      const displayDate = this.formatDisplayDate(rawDate);

      return {
        id: row.id || `inc_${idx}_${row['Email ID'] || idx}`,
        rowIndex: row._rowIdx || idx + 2,
        emailId: String(row['Email ID'] || '').trim(),
        dateReceived: String(row['Date Received'] || '').trim(),
        dateOfIncident: rawDate,
        displayDate: displayDate,
        dateObj: dObj,
        time: String(row['Time'] || '').trim(),
        displayTime: displayTime,
        year: year,
        quarter: quarterKey,
        yearQuarter: yearQuarter,
        jobNumber: rawJob,
        jobLocation: jtMatch.location || String(row['Address / Location'] || '').trim(),
        jobName: jtMatch.jobName || '',
        foreman: foreman || 'Supervisor',
        supervisorListed: supervisorListed,
        involvedEmployees: involvedEmployees,
        incidentType: rawType,
        tags: tags,
        addressLocation: String(row['Address / Location'] || row['Location'] || '').trim(),
        unitNumber: unitNum,
        ticketNumber: ticketNum,
        explanation: explanation,
        avoidableActions: String(row['Avoidable / Prevention'] || row['Avoidable'] || '').trim(),
        photoCount: parseInt(row['Photo Count'] || 0, 10),
        pdfFilename: String(row['PDF Filename'] || 'Incident_Report.pdf').trim(),
        status: String(row['Status'] || 'Under Review').trim(),
        notes: notes,
        rowModTag: rowModTag,
        embeddedRevisions: embeddedRevisions
      };
    });

    // Group rows that represent the same incident (e.g. original and modified revisions)
    const groupedMap = new Map();

    parsedRows.forEach(inc => {
      const cleanJob = String(inc.jobNumber || '').trim().replace(/^0+/, '');
      const cleanDate = inc.displayDate || (inc.dateOfIncident ? String(inc.dateOfIncident).split('T')[0] : '');
      const cleanEmp = String(inc.involvedEmployees || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const empToks = cleanEmp.split(' ').filter(t => t.length > 2).slice(0, 3).sort().join('_');
      const matchKey = cleanJob && empToks ? `${cleanJob}__${cleanDate}__${empToks}` : (inc.id || inc.emailId);

      if (!groupedMap.has(matchKey)) {
        groupedMap.set(matchKey, []);
      }
      groupedMap.get(matchKey).push(inc);
    });

    const mergedIncidents = [];

    groupedMap.forEach((group) => {
      if (group.length === 1) {
        const item = group[0];
        if (item.embeddedRevisions && item.embeddedRevisions.length > 0) {
          item.revisions = item.embeddedRevisions;
          item.isModified = item.revisions.length > 1 || !!item.rowModTag;
          item.latestRevisionLabel = item.revisions[item.revisions.length - 1].label || item.rowModTag || 'Modified';
        } else {
          item.isModified = !!item.rowModTag;
          item.latestRevisionLabel = item.rowModTag || '';
          item.revisions = [{
            label: item.rowModTag || 'Original',
            revision: 0,
            emailId: item.emailId,
            pdfFilename: item.pdfFilename,
            dateReceived: item.dateReceived,
            isLatest: true
          }];
        }
        mergedIncidents.push(item);
      } else {
        // Multiple entries for same incident - sort chronologically
        group.sort((a, b) => (a.dateObj?.getTime() || 0) - (b.dateObj?.getTime() || 0));

        const base = group[0];
        const latest = group[group.length - 1];

        // Pick richest details from latest or best populated row
        const bestUnit = group.slice().reverse().find(g => g.unitNumber && !g.unitNumber.toLowerCase().includes('employee'))?.unitNumber || base.unitNumber;
        const bestTicket = group.slice().reverse().find(g => g.ticketNumber)?.ticketNumber || base.ticketNumber;
        const bestExp = group.slice().sort((a, b) => (b.explanation?.length || 0) - (a.explanation?.length || 0))[0]?.explanation || base.explanation;
        const bestAvoidable = group.slice().reverse().find(g => g.avoidableActions)?.avoidableActions || base.avoidableActions;
        const bestAddress = group.slice().reverse().find(g => g.addressLocation)?.addressLocation || base.addressLocation;

        const revisions = group.map((g, idx) => ({
          revision: idx,
          label: g.rowModTag || (idx === 0 ? 'Original' : `Modified-${idx}`),
          emailId: g.emailId,
          pdfFilename: g.pdfFilename,
          dateReceived: g.dateReceived,
          unitNumber: g.unitNumber,
          ticketNumber: g.ticketNumber,
          isLatest: idx === group.length - 1
        }));

        const merged = {
          ...base,
          id: base.id,
          emailId: latest.emailId || base.emailId,
          pdfFilename: latest.pdfFilename || base.pdfFilename,
          unitNumber: bestUnit,
          ticketNumber: bestTicket,
          explanation: bestExp,
          avoidableActions: bestAvoidable,
          addressLocation: bestAddress,
          isModified: true,
          latestRevisionLabel: latest.rowModTag || `Modified-${group.length - 1}`,
          revisions: revisions
        };
        mergedIncidents.push(merged);
      }
    });

    return mergedIncidents;
  }

  /**
   * Main render function that populates the Incident Reports view
   */
  render() {
    const container = document.getElementById('incident-reports-content');
    if (!container) return;

    const allIncidents = this.loadIncidents();

    // Auto-fetch from Google Sheets on initial load if local database has 0 reports
    if (allIncidents.length === 0 && !this._initialFetchAttempted) {
      this._initialFetchAttempted = true;
      setTimeout(() => this.refresh(true), 50);
    }

    // Collect available years
    const yearSet = new Set();
    allIncidents.forEach(inc => {
      if (inc.year) yearSet.add(inc.year);
    });
    if (!yearSet.has(new Date().getFullYear().toString())) {
      yearSet.add(new Date().getFullYear().toString());
    }
    const availableYears = Array.from(yearSet).sort((a, b) => b.localeCompare(a));
    if (this.selectedYear !== 'all' && !yearSet.has(this.selectedYear)) {
      this.selectedYear = availableYears[0] || 'all';
    }

    // Filter by Year
    let filtered = allIncidents;
    if (this.selectedYear !== 'all') {
      filtered = filtered.filter(i => i.year === this.selectedYear);
    }

    // Collect available tags across filtered year
    const tagCountMap = new Map();
    filtered.forEach(inc => {
      inc.tags.forEach(t => {
        tagCountMap.set(t, (tagCountMap.get(t) || 0) + 1);
      });
    });
    const availableTags = Array.from(tagCountMap.entries()).sort((a, b) => b[1] - a[1]);

    // Filter by Quarter
    if (this.selectedQuarter !== 'all') {
      filtered = filtered.filter(i => i.quarter === this.selectedQuarter);
    }

    // Filter by Tag
    if (this.selectedTag !== 'all') {
      filtered = filtered.filter(i => i.tags.includes(this.selectedTag));
    }

    // Filter by Search Query
    if (this.searchQuery) {
      const q = this.searchQuery.toLowerCase().trim();
      filtered = filtered.filter(i => {
        return (
          i.jobNumber.toLowerCase().includes(q) ||
          i.foreman.toLowerCase().includes(q) ||
          (i.supervisorListed || '').toLowerCase().includes(q) ||
          i.involvedEmployees.toLowerCase().includes(q) ||
          i.explanation.toLowerCase().includes(q) ||
          i.addressLocation.toLowerCase().includes(q) ||
          i.unitNumber.toLowerCase().includes(q) ||
          i.incidentType.toLowerCase().includes(q)
        );
      });
    }

    // Sort newest incident first
    filtered.sort((a, b) => b.dateObj.getTime() - a.dateObj.getTime());

    // Compute Quarter counts for badges
    const yearIncidents = (this.selectedYear === 'all') ? allIncidents : allIncidents.filter(i => i.year === this.selectedYear);
    const qCounts = {
      all: yearIncidents.length,
      Q1: yearIncidents.filter(i => i.quarter === 'Q1').length,
      Q2: yearIncidents.filter(i => i.quarter === 'Q2').length,
      Q3: yearIncidents.filter(i => i.quarter === 'Q3').length,
      Q4: yearIncidents.filter(i => i.quarter === 'Q4').length
    };

    // Update row count badge in toolbar
    const countBadge = document.getElementById('incident-reports-row-count');
    if (countBadge) {
      countBadge.textContent = `${filtered.length} report${filtered.length === 1 ? '' : 's'}`;
    }

    // Render HTML structure
    container.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 16px; padding: 18px 24px; max-width: 1500px; margin: 0 auto; width: 100%;">
        
        <!-- Top Stats / Metric Header -->
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px;">
          <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 16px;">
            <div style="font-size: 11px; text-transform: uppercase; font-weight: 700; color: #94a3b8;">⚠️ Total Incidents (${this.selectedYear})</div>
            <div style="font-size: 24px; font-weight: 800; color: #f87171; margin-top: 4px;">${qCounts.all}</div>
            <div style="font-size: 11px; color: #cbd5e1; margin-top: 2px;">Mountain Power Operations</div>
          </div>
          <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 16px;">
            <div style="font-size: 11px; text-transform: uppercase; font-weight: 700; color: #94a3b8;">🌸 Q1 (Jan – Mar)</div>
            <div style="font-size: 24px; font-weight: 800; color: #60a5fa; margin-top: 4px;">${qCounts.Q1}</div>
            <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">Winter / Early Spring</div>
          </div>
          <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 16px;">
            <div style="font-size: 11px; text-transform: uppercase; font-weight: 700; color: #94a3b8;">☀️ Q2 (Apr – Jun)</div>
            <div style="font-size: 24px; font-weight: 800; color: #34d399; margin-top: 4px;">${qCounts.Q2}</div>
            <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">Spring Construction</div>
          </div>
          <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 16px;">
            <div style="font-size: 11px; text-transform: uppercase; font-weight: 700; color: #94a3b8;">🍂 Q3 (Jul – Sep)</div>
            <div style="font-size: 24px; font-weight: 800; color: #f59e0b; margin-top: 4px;">${qCounts.Q3}</div>
            <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">Peak Summer Work</div>
          </div>
          <div style="background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 16px;">
            <div style="font-size: 11px; text-transform: uppercase; font-weight: 700; color: #94a3b8;">❄️ Q4 (Oct – Dec)</div>
            <div style="font-size: 24px; font-weight: 800; color: #c084fc; margin-top: 4px;">${qCounts.Q4}</div>
            <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">Fall / Early Winter</div>
          </div>
        </div>

        <!-- Quarter Navigation Tabs & Year Selector -->
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 14px;">
          
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            <button class="quarter-tab-btn ${this.selectedQuarter === 'all' ? 'active' : ''}" onclick="window.incidentReportsEngine.setQuarter('all')">
              <span>📅 All Quarters</span>
              <span class="q-badge">${qCounts.all}</span>
            </button>
            <button class="quarter-tab-btn ${this.selectedQuarter === 'Q1' ? 'active' : ''}" onclick="window.incidentReportsEngine.setQuarter('Q1')">
              <span>🌸 Q1: Jan – Mar</span>
              <span class="q-badge">${qCounts.Q1}</span>
            </button>
            <button class="quarter-tab-btn ${this.selectedQuarter === 'Q2' ? 'active' : ''}" onclick="window.incidentReportsEngine.setQuarter('Q2')">
              <span>☀️ Q2: Apr – Jun</span>
              <span class="q-badge">${qCounts.Q2}</span>
            </button>
            <button class="quarter-tab-btn ${this.selectedQuarter === 'Q3' ? 'active' : ''}" onclick="window.incidentReportsEngine.setQuarter('Q3')">
              <span>🍂 Q3: Jul – Sep</span>
              <span class="q-badge">${qCounts.Q3}</span>
            </button>
            <button class="quarter-tab-btn ${this.selectedQuarter === 'Q4' ? 'active' : ''}" onclick="window.incidentReportsEngine.setQuarter('Q4')">
              <span>❄️ Q4: Oct – Dec</span>
              <span class="q-badge">${qCounts.Q4}</span>
            </button>
          </div>

          <div style="display: flex; align-items: center; gap: 8px;">
            <label for="inc-year-select" style="font-size: 12px; font-weight: 700; color: #94a3b8;">Year:</label>
            <select id="inc-year-select" onchange="window.incidentReportsEngine.setYear(this.value)" style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; padding: 6px 12px; color: #60a5fa; font-size: 13px; font-weight: 700;">
              <option value="all" ${this.selectedYear === 'all' ? 'selected' : ''}>All Years</option>
              ${availableYears.map(yr => `<option value="${yr}" ${this.selectedYear === yr ? 'selected' : ''}>${yr}</option>`).join('')}
            </select>
          </div>

        </div>

        <!-- Incident Type Tag Filter Pills -->
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          <span style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Incident Types:</span>
          <button class="tag-pill-btn ${this.selectedTag === 'all' ? 'active' : ''}" onclick="window.incidentReportsEngine.setTag('all')">
            <span>✨ All Types</span>
            <span style="opacity: 0.8; font-size: 10px;">(${filtered.length})</span>
          </button>
          ${availableTags.map(([tag, count]) => {
            const icon = this.getTagIcon(tag);
            const style = this.getTagStyle(tag);
            const isSelected = this.selectedTag === tag;
            return `
              <button class="tag-pill-btn ${isSelected ? 'active' : ''}" onclick="window.incidentReportsEngine.setTag('${this.escapeJs(tag)}')" style="${isSelected ? `background: ${style.text}; color: #000; border-color: ${style.text};` : `background: ${style.bg}; color: ${style.text}; border-color: ${style.border};`}">
                <span>${icon} ${this.escapeHtml(tag)}</span>
                <span style="opacity: 0.8; font-size: 10px;">(${count})</span>
              </button>
            `;
          }).join('')}
        </div>

        <!-- Incident Cards Section -->
        <div id="incident-cards-container" style="display: flex; flex-direction: column; gap: 14px;">
          ${this.renderIncidentCards(filtered)}
        </div>

      </div>
    `;
  }

  /**
   * Renders the group of incident cards, grouped by Quarter then listed with full details
   */
  renderIncidentCards(incidents) {
    if (!incidents || incidents.length === 0) {
      return `
        <div style="background: var(--bg-primary); border: 1px dashed var(--border-color); border-radius: 12px; padding: 48px 24px; text-align: center; color: var(--text-muted); margin-top: 20px;">
          <div style="font-size: 42px; margin-bottom: 12px;">🛡️</div>
          <h3 style="font-size: 16px; font-weight: 700; color: #cbd5e1; margin-bottom: 6px;">No Incident Reports Found</h3>
          <p style="font-size: 13px; max-width: 480px; margin: 0 auto 16px auto; color: #94a3b8; line-height: 1.5;">
            ${this.searchQuery ? `No incident reports match "${this.escapeHtml(this.searchQuery)}".` : 'No incident reports logged for this quarter yet. Click "Scan Gmail" to search for new reports from mptablets@mountainpower.com.'}
          </p>
          <div style="display: flex; gap: 10px; justify-content: center; align-items: center; flex-wrap: wrap;">
            <button class="btn btn-primary" onclick="window.incidentReportsEngine.scanEmails()" style="font-weight: 700; background: linear-gradient(135deg, #ef4444 0%, #b91c1c 100%); border: none; padding: 8px 18px; border-radius: 6px; color: #fff; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;">
              <span>📬</span> Scan Gmail for Incidents
            </button>
            <button class="btn btn-secondary" onclick="window.incidentReportsEngine.openAddIncidentModal()" style="font-weight: 700; border-color: #f59e0b; color: #fcd34d; background: rgba(245, 158, 11, 0.1); padding: 8px 18px; border-radius: 6px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;">
              <span>➕</span> Log Incident Manually
            </button>
          </div>
        </div>
      `;
    }

    // Group incidents by Quarter if 'all' quarters is selected
    if (this.selectedQuarter === 'all') {
      const quarters = ['Q4', 'Q3', 'Q2', 'Q1'];
      const qLabels = {
        'Q1': '🌸 Quarter 1: January – March',
        'Q2': '☀️ Quarter 2: April – June',
        'Q3': '🍂 Quarter 3: July – September',
        'Q4': '❄️ Quarter 4: October – December'
      };

      return quarters.map(qKey => {
        const qIncidents = incidents.filter(i => i.quarter === qKey);
        if (qIncidents.length === 0) return '';

        return `
          <div style="margin-bottom: 24px;">
            <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid rgba(148, 163, 184, 0.2); padding-bottom: 8px; margin-bottom: 14px;">
              <div style="display: flex; align-items: center; gap: 10px;">
                <h3 style="font-size: 16px; font-weight: 800; color: #f8fafc; margin: 0;">${qLabels[qKey]}</h3>
                <span class="badge" style="background: rgba(96, 165, 250, 0.2); color: #93c5fd; border: 1px solid rgba(96, 165, 250, 0.4); font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 700;">
                  ${qIncidents.length} Incident${qIncidents.length === 1 ? '' : 's'}
                </span>
              </div>
            </div>
            <div style="display: grid; grid-template-columns: 1fr; gap: 14px;">
              ${qIncidents.map(inc => this.renderSingleIncidentCard(inc)).join('')}
            </div>
          </div>
        `;
      }).join('');
    }

    // Single quarter view
    return `
      <div style="display: grid; grid-template-columns: 1fr; gap: 14px;">
        ${incidents.map(inc => this.renderSingleIncidentCard(inc)).join('')}
      </div>
    `;
  }

  /**
   * Renders a single incident card with badges, explanation block, avoidable block, and actions
   */
  renderSingleIncidentCard(inc) {
    const primaryTag = inc.tags[0] || 'General';
    const tagStyle = this.getTagStyle(primaryTag);
    const tagIcon = this.getTagIcon(primaryTag);

    return `
      <div class="incident-card" style="background: var(--bg-primary); border: 1px solid var(--border-color); border-left: 4px solid ${tagStyle.text}; border-radius: 8px; padding: 16px 20px; transition: transform 0.15s ease, box-shadow 0.15s ease; box-shadow: 0 2px 8px rgba(0,0,0,0.25);">
        
        <!-- Card Header: Date, Job #, Foreman, Tags -->
        <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px;">
          
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <!-- Date & Time badge -->
            <span style="background: rgba(148, 163, 184, 0.12); color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.25); font-size: 12.5px; font-weight: 800; padding: 3px 10px; border-radius: 6px; display: inline-flex; align-items: center; gap: 5px;">
              <span>🗓️</span> ${this.escapeHtml(inc.displayDate || inc.dateOfIncident)} ${inc.displayTime ? `• ⏰ ${this.escapeHtml(inc.displayTime)}` : ''}
            </span>

            <!-- Job Number Badge -->
            <span style="background: rgba(37, 99, 235, 0.15); color: #60a5fa; border: 1px solid rgba(37, 99, 235, 0.35); font-size: 12px; font-weight: 800; padding: 3px 10px; border-radius: 6px; display: inline-flex; align-items: center; gap: 5px;">
              <span>📍</span> Job #${this.escapeHtml(inc.jobNumber || 'N/A')}
            </span>

            <!-- City / Location if available -->
            ${inc.jobLocation ? `
              <span style="font-size: 12px; color: #94a3b8; font-weight: 600;">
                (${this.escapeHtml(inc.jobLocation)})
              </span>
            ` : ''}

            <!-- Foreman Badge (Resolved by Job # + Incident Date) -->
            <span style="background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); font-size: 12px; font-weight: 700; padding: 3px 10px; border-radius: 6px; display: inline-flex; align-items: center; gap: 5px;">
              <span>👷 Foreman:</span> <strong>${this.escapeHtml(inc.foreman || 'Unassigned')}</strong>
            </span>

            ${inc.supervisorListed ? `
              <span style="background: rgba(148, 163, 184, 0.12); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.3); font-size: 11.5px; font-weight: 600; padding: 3px 9px; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px;" title="Supervisor written on the incident PDF form (assigned by Job # to crew foreman above)">
                <span>📝 Form Supervisor:</span> ${this.escapeHtml(inc.supervisorListed)}
              </span>
            ` : ''}

            <!-- Involved Employee(s) -->
            ${inc.involvedEmployees ? `
              <span style="background: rgba(245, 158, 11, 0.12); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.3); font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 6px; display: inline-flex; align-items: center; gap: 5px;">
                <span>👤</span> ${this.escapeHtml(inc.involvedEmployees)}
              </span>
            ` : ''}

            <!-- Modified / Revision Badge -->
            ${inc.isModified ? `
              <span style="background: rgba(245, 158, 11, 0.18); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.5); font-size: 12px; font-weight: 800; padding: 3px 10px; border-radius: 6px; display: inline-flex; align-items: center; gap: 5px; box-shadow: 0 0 10px rgba(245, 158, 11, 0.2);" title="Incident report has been revised/modified">
                <span>✏️</span> <strong>${this.escapeHtml(inc.latestRevisionLabel || 'Modified')}</strong>
              </span>
            ` : ''}
          </div>

          <!-- Incident Type Tag Pills (Split Tags) -->
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            ${inc.tags.map(t => {
              const st = this.getTagStyle(t);
              const ic = this.getTagIcon(t);
              return `
                <span style="background: ${st.bg}; color: ${st.text}; border: 1px solid ${st.border}; font-size: 11.5px; font-weight: 800; padding: 3px 9px; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px;">
                  <span>${ic}</span> ${this.escapeHtml(t)}
                </span>
              `;
            }).join('')}
          </div>

        </div>

        <!-- Optional Equipment / Unit / Ticket metadata bar -->
        ${(inc.unitNumber || inc.ticketNumber || inc.addressLocation) ? `
          <div style="display: flex; align-items: center; gap: 14px; flex-wrap: wrap; font-size: 12px; color: #94a3b8; background: rgba(15, 23, 42, 0.4); border: 1px solid rgba(148, 163, 184, 0.1); border-radius: 6px; padding: 6px 12px; margin-bottom: 12px;">
            ${inc.addressLocation ? `
              <div><strong>📍 Location:</strong> <span style="color: #e2e8f0;">${this.escapeHtml(inc.addressLocation)}</span></div>
            ` : ''}
            ${inc.unitNumber ? `
              <div><strong>🚛 Unit #:</strong> <span style="color: #60a5fa; font-weight: 700;">${this.escapeHtml(inc.unitNumber)}</span></div>
            ` : ''}
            ${inc.ticketNumber ? `
              <div><strong>${/^26\d{6,}/i.test(inc.ticketNumber) || (inc.incidentType && /dig|utility|excavat/i.test(inc.incidentType)) ? '🚧 811 Dig Ticket #:' : '📄 Ticket / Citation #:'}</strong> <span style="color: #f59e0b; font-weight: 700;">${this.escapeHtml(inc.ticketNumber)}</span></div>
            ` : ''}
          </div>
        ` : ''}

        <!-- Explain Incident (Narrative) -->
        <div style="margin-bottom: 12px;">
          <div style="font-size: 11px; text-transform: uppercase; font-weight: 700; color: #94a3b8; margin-bottom: 4px; display: flex; align-items: center; gap: 5px;">
            <span>📝</span> Explanation of Incident:
          </div>
          <div style="font-size: 13px; color: #f1f5f9; line-height: 1.55; background: rgba(30, 41, 59, 0.4); border-left: 3px solid #60a5fa; padding: 10px 14px; border-radius: 0 6px 6px 0;">
            ${this.escapeHtml(inc.explanation || 'No explanation provided.')}
          </div>
        </div>

        <!-- Could Be Avoided / Corrective Actions -->
        ${inc.avoidableActions ? `
          <div style="margin-bottom: 14px;">
            <div style="font-size: 11px; text-transform: uppercase; font-weight: 700; color: #94a3b8; margin-bottom: 4px; display: flex; align-items: center; gap: 5px;">
              <span>🛡️</span> Avoidable / Corrective Actions:
            </div>
            <div style="font-size: 12.5px; color: #cbd5e1; line-height: 1.5; background: rgba(30, 41, 59, 0.3); border-left: 3px solid #10b981; padding: 8px 12px; border-radius: 0 6px 6px 0;">
              ${this.escapeHtml(inc.avoidableActions)}
            </div>
          </div>
        ` : ''}

        <!-- Card Footer: Action Buttons (Photos Lightbox, PDF Viewer, Gmail) -->
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; border-top: 1px solid rgba(148, 163, 184, 0.15); padding-top: 10px;">
          
          <div style="display: flex; align-items: center; gap: 8px;">
            <!-- Photos Button -->
            <button class="btn btn-secondary" onclick="window.incidentReportsEngine.openPhotosLightbox('${this.escapeJs(inc.emailId)}', '${this.escapeJs(inc.id)}')" style="font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 6px; background: rgba(30, 41, 59, 0.6); color: #cbd5e1; border: 1px solid var(--border-color);">
              <span>📷</span> View Attached Photos ${inc.photoCount > 0 ? `<span class="badge" style="background: rgba(96, 165, 247, 0.2); color: #93c5fd; padding: 1px 6px; border-radius: 4px; font-size: 10.5px; margin-left: 4px;">${inc.photoCount}</span>` : ''}
            </button>

            <!-- PDF Viewer Buttons (Single or Multi-Revision) -->
            ${(inc.revisions && inc.revisions.length > 1) ? `
              <div style="display: inline-flex; align-items: center; gap: 6px;">
                <button class="btn btn-secondary" onclick="window.incidentReportsEngine.openPdfViewer('${this.escapeJs(inc.revisions[0].emailId)}', '${this.escapeJs(inc.revisions[0].pdfFilename || inc.pdfFilename)}', '${this.escapeJs(inc.id)}', 0)" style="font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; gap: 5px; padding: 6px 12px; border-radius: 6px; background: rgba(30, 41, 59, 0.8); color: #cbd5e1; border: 1px solid var(--border-color);" title="View Original PDF received ${this.escapeHtml(this.formatDisplayDate(inc.revisions[0].dateReceived))}">
                  <span>📄</span> Original PDF
                </button>
                <button class="btn btn-primary" onclick="window.incidentReportsEngine.openPdfViewer('${this.escapeJs(inc.revisions[inc.revisions.length - 1].emailId)}', '${this.escapeJs(inc.revisions[inc.revisions.length - 1].pdfFilename || inc.pdfFilename)}', '${this.escapeJs(inc.id)}', ${inc.revisions.length - 1})" style="font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; gap: 5px; padding: 6px 14px; border-radius: 6px; background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); color: #fff; border: none; box-shadow: 0 2px 6px rgba(245, 158, 11, 0.35);" title="View Modified PDF (${this.escapeHtml(inc.latestRevisionLabel || 'Modified')})">
                  <span>✏️</span> View Modified PDF (${this.escapeHtml(inc.latestRevisionLabel || 'Modified-1')})
                </button>
              </div>
            ` : `
              <button class="btn btn-primary" onclick="window.incidentReportsEngine.openPdfViewer('${this.escapeJs(inc.emailId)}', '${this.escapeJs(inc.pdfFilename)}', '${this.escapeJs(inc.id)}', 0)" style="font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px; border-radius: 6px; background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%); color: #fff; border: none; box-shadow: 0 2px 6px rgba(37, 99, 235, 0.3);">
                <span>📄</span> View Incident PDF
              </button>
            `}
          </div>

          <div style="display: flex; align-items: center; gap: 10px;">
            <!-- Status Badge -->
            <span style="font-size: 11.5px; font-weight: 700; color: #94a3b8;">
              Status: <span style="color: #60a5fa;">${this.escapeHtml(inc.status)}</span>
            </span>

            <!-- Gmail Deep Link -->
            ${inc.emailId ? `
              <button onclick="window.incidentReportsEngine.openEmailInGmail('${this.escapeJs(inc.emailId)}')" class="btn btn-secondary" style="font-size: 11.5px; font-weight: 600; padding: 5px 10px; display: inline-flex; align-items: center; gap: 4px;" title="Open original message in Gmail">
                <span>✉️</span> Gmail
              </button>
            ` : ''}
          </div>

        </div>

      </div>
    `;
  }

  /**
   * Filter controls handlers
   */
  setYear(yr) {
    this.selectedYear = yr;
    this.render();
  }

  setQuarter(q) {
    this.selectedQuarter = q;
    this.render();
  }

  setTag(tag) {
    this.selectedTag = tag;
    this.render();
  }

  onSearchInput(val) {
    this.searchQuery = val;
    this.render();
  }

  /**
   * Refreshes the incident reports table from the cloud database
   */
  async refresh(silent = false) {
    const btn = document.getElementById('btn-refresh-incidents');
    if (btn && !silent) {
      btn.disabled = true;
      btn.innerHTML = `<span>⏳</span> Refreshing...`;
    }

    try {
      const syncUrl = window.syncEngine ? window.syncEngine.getSyncUrl() : '';
      if (!syncUrl) {
        throw new Error('Sync URL not configured.');
      }

      let freshSnapshot = null;
      if (window.syncEngine && typeof window.syncEngine.executeNetworkRequest === 'function') {
        freshSnapshot = await window.syncEngine.executeNetworkRequest(`${syncUrl}?action=getSnapshot&tables=incident_reports`, 'GET', null, 30000);
      } else {
        const resp = await fetch(`${syncUrl}?action=getSnapshot&tables=incident_reports`);
        freshSnapshot = await resp.json();
      }

      if (freshSnapshot && freshSnapshot.tables && freshSnapshot.tables['incident_reports']) {
        if (!this.db.snapshot) this.db.snapshot = { tables: {} };
        if (!this.db.snapshot.tables) this.db.snapshot.tables = {};
        this.db.snapshot.tables['incident_reports'] = freshSnapshot.tables['incident_reports'];
        if (typeof this.db.markTableDirty === 'function') {
          this.db.markTableDirty('incident_reports');
        }
        if (typeof this.db.persistSnapshot === 'function') {
          await this.db.persistSnapshot(this.db.snapshot);
        }
        const rowCount = freshSnapshot.tables['incident_reports'].rowCount || (freshSnapshot.tables['incident_reports'].rows && freshSnapshot.tables['incident_reports'].rows.length) || 0;
        if (!silent && typeof window.showToast === 'function') {
          window.showToast(`Loaded ${rowCount} incident report${rowCount === 1 ? '' : 's'} from cloud database.`, 'success');
        }
      }
    } catch (err) {
      console.warn('IncidentReportsEngine refresh error:', err);
      if (!silent && typeof window.showToast === 'function') {
        window.showToast(`Refresh error: ${err.message}`, 'error');
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `<span>🔄</span> Refresh`;
      }
      this.render();
    }
  }

  /**
   * Scans Gmail for new incident reports from mptablets@mountainpower.com
   * Supports background mode with floating progress pill widget.
   */
  async scanEmails(forceFullRescan = false, options = {}) {
    const depth = (options && options._followUpDepth) || 0;
    const prevNew = (options && options._totalNew) || 0;
    const prevUpdated = (options && options._totalUpdated) || 0;
    const isRescanFlow = !!(forceFullRescan || (options && options._isRescanFlow));

    if (this.isScanning && depth === 0) {
      if (!options || !options.silent) {
        if (typeof window.showToast === 'function') {
          window.showToast('Incident reports scan is already running in the background.', 'info');
        }
      }
      return;
    }
    this.isScanning = true;

    const scanBtn = document.getElementById('btn-scan-incident-emails');
    if (scanBtn) {
      scanBtn.disabled = true;
      scanBtn.innerHTML = depth > 0
        ? `<span>⏳</span> Scanning Batch ${depth + 1}...`
        : `<span>⏳</span> Scanning Gmail...`;
    }

    const widget = document.getElementById('incident-emails-bg-widget');
    if (widget) widget.style.display = 'flex';

    this.updateBackgroundWidget({
      title: depth > 0 ? '🚨 Finishing Incident Reports' : '🚨 Scanning Incident Reports',
      sub: depth > 0
        ? `Parsing remaining PDF reports (pass ${depth + 1})...`
        : 'Connecting to Gmail (mptablets@mountainpower.com)...',
      pct: depth > 0 ? Math.min(82, 45 + depth * 12) : 12,
      status: 'scanning'
    });

    // Dynamic progress ticker while server query executes
    let progressPct = depth > 0 ? Math.min(82, 45 + depth * 12) : 12;
    const progressTimer = setInterval(() => {
      if (!this.isScanning) {
        clearInterval(progressTimer);
        return;
      }
      if (progressPct < 85) {
        progressPct += 15;
        let subText = 'Searching inbox for incident reports...';
        if (progressPct >= 40 && progressPct < 70) {
          subText = 'Parsing attached report forms & details...';
        } else if (progressPct >= 70) {
          subText = 'Finalizing incident logs & database...';
        }
        this.updateBackgroundWidget({
          pct: progressPct,
          sub: subText
        });
      }
    }, 1400);

    try {
      const syncUrl = window.syncEngine ? window.syncEngine.getSyncUrl() : '';
      if (!syncUrl) {
        throw new Error('Sync URL not configured.');
      }

      const payload = {
        action: 'scanIncidentEmails',
        daysBack: (options && options.daysBack) || 365,
        rescan: !!forceFullRescan && depth === 0,
        allHistory: !!(options && options.allHistory)
      };

      let result = null;
      if (window.syncEngine && typeof window.syncEngine.executeNetworkRequest === 'function') {
        result = await window.syncEngine.executeNetworkRequest(syncUrl, 'POST', payload, 60000);
      } else {
        const resp = await fetch(syncUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        result = await resp.json();
      }

      clearInterval(progressTimer);

      if (result && result.success) {
        const count = result.newCount || 0;
        const updated = result.updatedCount || 0;
        const totalNew = prevNew + count;
        const totalUpdated = prevUpdated + updated;
        const total = result.totalInSheet || 0;

        // Immediately update local database with the fresh table from Google Sheets
        if (result.table && result.table.rows) {
          if (!this.db.snapshot) this.db.snapshot = { tables: {} };
          if (!this.db.snapshot.tables) this.db.snapshot.tables = {};
          this.db.snapshot.tables['incident_reports'] = result.table;
          if (typeof this.db.markTableDirty === 'function') {
            this.db.markTableDirty('incident_reports');
          }
          if (typeof this.db.persistSnapshot === 'function') {
            await this.db.persistSnapshot(this.db.snapshot);
          }
        }

        // Auto-continue if backend hit its 20s circuit breaker and made progress (e.g. full rescan / large backfill)
        const maxFollowUps = isRescanFlow ? 6 : 3;
        if (result.hasMore && (count > 0 || updated > 0) && depth < maxFollowUps) {
          this.render();
          this.isScanning = false;
          return await this.scanEmails(false, {
            ...options,
            _followUpDepth: depth + 1,
            _totalNew: totalNew,
            _totalUpdated: totalUpdated,
            _isRescanFlow: isRescanFlow
          });
        }

        const modSuffix = totalUpdated > 0 ? ` • ${totalUpdated} revision${totalUpdated === 1 ? '' : 's'} linked` : '';
        const moreSuffix = result.hasMore ? ' • Click Scan again for older emails' : '';

        this.updateBackgroundWidget({
          title: totalNew > 0 ? `🚨 ${totalNew} New Incident${totalNew === 1 ? '' : 's'} Logged` : '✅ Incident Reports Up to Date',
          sub: totalNew > 0
            ? `${totalNew} new report${totalNew === 1 ? '' : 's'} logged${modSuffix} (${total} total) • Click to view`
            : `Scan complete. All ${total} incident reports up to date${modSuffix}${moreSuffix}.`,
          pct: 100,
          status: 'completed'
        });

        // Auto-dismiss completed widget after 12 seconds if not manually dismissed
        setTimeout(() => {
          const w = document.getElementById('incident-emails-bg-widget');
          if (w && w.classList.contains('completed')) {
            this.dismissBackgroundWidget();
          }
        }, 12000);

      } else {
        throw new Error((result && result.error) || 'Failed to scan incident emails.');
      }
    } catch (err) {
      clearInterval(progressTimer);
      console.error('scanEmails error:', err);
      const errMsg = err.message || 'Error scanning emails';
      if (!options.silent && typeof window.showToast === 'function') {
        window.showToast(`Error scanning emails: ${errMsg}`, 'error');
      }
      this.updateBackgroundWidget({
        title: '❌ Incident Scan Error',
        sub: errMsg.length > 50 ? errMsg.substring(0, 47) + '...' : errMsg,
        status: 'error'
      });
    } finally {
      this.isScanning = false;
      if (scanBtn) {
        scanBtn.disabled = false;
        scanBtn.innerHTML = `<span>📬</span> Scan Gmail for Incidents`;
      }
      this.render();
    }
  }

  dismissBackgroundWidget() {
    const widget = document.getElementById('incident-emails-bg-widget');
    if (widget) widget.style.display = 'none';
  }

  updateBackgroundWidget(opts = {}) {
    const widget = document.getElementById('incident-emails-bg-widget');
    if (!widget) return;

    if (opts.pct !== undefined) {
      const pctEl = document.getElementById('incident-bg-pct');
      if (pctEl) pctEl.textContent = `${opts.pct}%`;
      const barEl = document.getElementById('incident-bg-bar');
      if (barEl) barEl.style.width = `${Math.max(5, opts.pct)}%`;
    }

    if (opts.title) {
      const titleEl = document.getElementById('incident-bg-title-text');
      if (titleEl) titleEl.textContent = opts.title;
    }

    if (opts.sub) {
      const subEl = document.getElementById('incident-bg-sub');
      if (subEl) subEl.textContent = opts.sub;
    }

    if (opts.status === 'completed') {
      widget.classList.add('completed');
      widget.classList.remove('error');
      const spinner = document.getElementById('incident-bg-spinner');
      if (spinner) {
        spinner.style.animation = 'none';
        spinner.style.border = 'none';
        spinner.textContent = '✅';
        spinner.style.fontSize = '18px';
      }
      const dismissBtn = document.getElementById('incident-bg-dismiss-btn');
      if (dismissBtn) dismissBtn.style.display = 'flex';
    } else if (opts.status === 'error') {
      widget.classList.add('error');
      widget.classList.remove('completed');
      const spinner = document.getElementById('incident-bg-spinner');
      if (spinner) {
        spinner.style.animation = 'none';
        spinner.style.border = 'none';
        spinner.textContent = '❌';
        spinner.style.fontSize = '18px';
      }
      const dismissBtn = document.getElementById('incident-bg-dismiss-btn');
      if (dismissBtn) dismissBtn.style.display = 'flex';
    } else {
      widget.classList.remove('completed', 'error');
      const spinner = document.getElementById('incident-bg-spinner');
      if (spinner) {
        spinner.textContent = '';
        spinner.style.fontSize = '';
        spinner.style.border = '2.5px solid rgba(239, 68, 68, 0.25)';
        spinner.style.borderTopColor = '#f87171';
        spinner.style.animation = 'spin 0.85s linear infinite';
      }
      const dismissBtn = document.getElementById('incident-bg-dismiss-btn');
      if (dismissBtn) dismissBtn.style.display = 'none';
    }
  }

  openIncidentsViewFromWidget() {
    if (typeof window.navigateToView === 'function') {
      window.navigateToView('incident-reports-view');
    }
  }

  /**
   * Opens the attached PDF form in the Safety PDF modal
   * Supports toggling between Original and Modified PDF versions
   */
  async openPdfViewer(emailId, pdfFilename, incidentId = null, revisionIndex = null) {
    if (!emailId) {
      alert('Email ID missing for this incident report.');
      return;
    }

    const modal = document.getElementById('safety-pdf-modal');
    const titleEl = document.getElementById('safety-pdf-modal-title') || document.getElementById('safety-pdf-title');
    const subtitleEl = document.getElementById('safety-pdf-modal-subtitle') || document.getElementById('safety-pdf-subtitle');
    const body = document.getElementById('safety-pdf-modal-body') || document.getElementById('safety-pdf-body');

    if (!modal || !body) return;

    modal.classList.remove('hidden');
    modal.classList.add('active');
    modal.style.display = 'flex';
    if (window.windowManager && typeof window.windowManager.bringToFront === 'function') {
      window.windowManager.bringToFront(modal);
    }
    if (titleEl) titleEl.textContent = `Incident Report Form`;
    if (subtitleEl) subtitleEl.textContent = pdfFilename || 'Incident_Report.pdf';

    // Find the incident in memory
    const allIncidents = this.loadIncidents();
    let currentInc = allIncidents.find(i => (incidentId && i.id === incidentId) || i.emailId === emailId || (i.revisions && i.revisions.some(r => r.emailId === emailId)));

    let revisions = currentInc?.revisions ? [...currentInc.revisions] : [];
    if (revisions.length === 0) {
      revisions = [{
        label: 'Original',
        revision: 0,
        emailId: emailId,
        pdfFilename: pdfFilename,
        isLatest: true
      }];
    }

    let activeIdx = 0;
    if (revisionIndex !== null && revisionIndex !== undefined && revisions[revisionIndex]) {
      activeIdx = parseInt(revisionIndex, 10);
    } else {
      const matchIdx = revisions.findIndex(r => r.emailId === emailId);
      activeIdx = matchIdx !== -1 ? matchIdx : (revisions.length - 1);
    }

    this.currentPdfState = {
      incident: currentInc,
      revisions: revisions,
      activeIndex: activeIdx
    };

    // Render initial version switcher
    this.renderPdfVersionSelector(activeIdx);

    // Display active revision PDF
    await this.displayRevisionPdf(activeIdx);
  }

  /**
   * Renders the PDF version selector tabs in the modal header
   */
  renderPdfVersionSelector(activeIdx) {
    const container = document.getElementById('safety-pdf-version-selector');
    if (!container) return;

    const revisions = this.currentPdfState?.revisions || [];
    if (revisions.length <= 1) {
      container.style.display = 'none';
      container.innerHTML = '';
      return;
    }

    container.style.display = 'inline-flex';
    container.innerHTML = `
      <div style="display: flex; align-items: center; gap: 4px; background: rgba(15, 23, 42, 0.7); padding: 3px 6px; border-radius: 8px; border: 1px solid rgba(148, 163, 184, 0.25);">
        <span style="font-size: 11px; font-weight: 700; color: #94a3b8; margin-right: 4px; text-transform: uppercase;">Versions:</span>
        ${revisions.map((rev, idx) => {
          const isActive = idx === activeIdx;
          const isMod = rev.label.toLowerCase().includes('mod') || idx > 0;
          return `
            <button onclick="window.incidentReportsEngine.switchPdfVersion(${idx})" style="
              font-size: 11.5px; font-weight: 700; padding: 4px 10px; border-radius: 6px; cursor: pointer; transition: all 0.15s ease; display: inline-flex; align-items: center; gap: 4px; border: 1px solid transparent;
              ${isActive
                ? (isMod
                    ? 'background: rgba(245, 158, 11, 0.25); color: #fcd34d; border-color: #f59e0b; box-shadow: 0 0 10px rgba(245, 158, 11, 0.35);'
                    : 'background: rgba(59, 130, 246, 0.25); color: #93c5fd; border-color: #3b82f6; box-shadow: 0 0 10px rgba(59, 130, 246, 0.35);')
                : 'background: rgba(255, 255, 255, 0.06); color: #94a3b8; border-color: rgba(255, 255, 255, 0.12);'
              }
            " title="${rev.dateReceived ? `Received ${this.formatDisplayDate(rev.dateReceived)}` : ''}">
              <span>${isMod ? '✏️' : '📄'}</span> ${this.escapeHtml(rev.label)} ${rev.isLatest && revisions.length > 1 ? '<span style="font-size: 9.5px; opacity: 0.85; margin-left: 2px;">(Latest)</span>' : ''}
            </button>
          `;
        }).join('')}
      </div>
    `;
  }

  /**
   * Switches the active PDF version in the Safety PDF modal
   */
  async switchPdfVersion(idx) {
    if (!this.currentPdfState || !this.currentPdfState.revisions || !this.currentPdfState.revisions[idx]) return;
    await this.displayRevisionPdf(idx);
  }

  /**
   * Loads and displays the specific PDF revision
   */
  async displayRevisionPdf(idx) {
    if (!this.currentPdfState || !this.currentPdfState.revisions) return;
    const rev = this.currentPdfState.revisions[idx] || this.currentPdfState.revisions[0];
    if (!rev) return;

    const emailId = rev.emailId;
    const pdfFilename = rev.pdfFilename || 'Incident_Report.pdf';
    this.currentPdfState.activeIndex = idx;

    const subtitleEl = document.getElementById('safety-pdf-modal-subtitle') || document.getElementById('safety-pdf-subtitle');
    const body = document.getElementById('safety-pdf-modal-body') || document.getElementById('safety-pdf-body');
    const downloadBtn = document.getElementById('safety-pdf-btn-download') || document.getElementById('safety-pdf-download');
    const popoutBtn = document.getElementById('safety-pdf-btn-newtab') || document.getElementById('safety-pdf-popout');
    const gmailBtn = document.getElementById('safety-pdf-btn-gmail') || document.getElementById('safety-pdf-gmail');

    const revLabel = rev.label || (idx === 0 ? 'Original' : `Modified-${idx}`);
    if (subtitleEl) {
      const recDate = rev.dateReceived ? this.formatDisplayDate(rev.dateReceived) : '';
      subtitleEl.textContent = `${pdfFilename} • ${revLabel}${recDate ? ` (Received ${recDate})` : ''}`;
    }

    // Update version selector active pill
    this.renderPdfVersionSelector(idx);

    body.innerHTML = `
      <div style="padding: 40px; text-align: center; color: var(--text-secondary);">
        <div style="font-size: 32px; margin-bottom: 8px;">⏳</div>
        <div style="font-size: 14px; font-weight: 700; color: #f1f5f9;">Loading ${this.escapeHtml(revLabel)} PDF from Gmail...</div>
        <div style="font-size: 11px; color: #94a3b8; margin-top: 4px;">Contacting Google Apps Script backend</div>
      </div>
    `;

    try {
      const syncUrl = window.syncEngine ? window.syncEngine.getSyncUrl() : '';
      let pdfData = null;

      if (this.attachmentsCache.has(emailId) && this.attachmentsCache.get(emailId).pdf) {
        pdfData = this.attachmentsCache.get(emailId).pdf;
      } else {
        const payload = {
          action: 'getIncidentEmailAttachments',
          emailId: emailId,
          revisionEmailId: emailId
        };

        let resJson = null;
        if (window.syncEngine && typeof window.syncEngine.executeNetworkRequest === 'function') {
          resJson = await window.syncEngine.executeNetworkRequest(syncUrl, 'POST', payload, 60000);
        } else {
          const resp = await fetch(`${syncUrl}?action=getIncidentEmailAttachments&emailId=${encodeURIComponent(emailId)}`);
          resJson = await resp.json();
        }

        if (resJson && resJson.success && resJson.pdf) {
          pdfData = resJson.pdf;
          if (!this.attachmentsCache.has(emailId)) {
            this.attachmentsCache.set(emailId, {});
          }
          this.attachmentsCache.get(emailId).pdf = pdfData;
          if (resJson.photos) {
            this.attachmentsCache.get(emailId).photos = resJson.photos;
          }

          // If backend discovered more revisions across threads/messages, update revisions list!
          if (resJson.revisions && Array.isArray(resJson.revisions) && resJson.revisions.length > this.currentPdfState.revisions.length) {
            this.currentPdfState.revisions = resJson.revisions;
            if (this.currentPdfState.incident) {
              this.currentPdfState.incident.revisions = resJson.revisions;
              this.currentPdfState.incident.isModified = true;
              this.currentPdfState.incident.latestRevisionLabel = resJson.revisions[resJson.revisions.length - 1].label;
            }
            this.renderPdfVersionSelector(idx);
          }
        } else {
          throw new Error((resJson && resJson.error) || 'Failed to extract PDF attachment.');
        }
      }

      // Convert base64 to Blob URL
      const byteCharacters = atob(pdfData.base64);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: 'application/pdf' });
      const blobUrl = URL.createObjectURL(blob);

      if (downloadBtn) {
        downloadBtn.href = blobUrl;
        downloadBtn.download = pdfData.filename || pdfFilename;
        downloadBtn.onclick = async (e) => {
          if (window.desktopAPI && typeof window.desktopAPI.savePdfToFile === 'function') {
            e.preventDefault();
            await window.desktopAPI.savePdfToFile(pdfData.base64, pdfData.filename || pdfFilename);
          }
        };
      }

      if (popoutBtn) {
        popoutBtn.href = blobUrl;
        popoutBtn.onclick = async (e) => {
          if (window.desktopAPI && typeof window.desktopAPI.openPdfExternally === 'function') {
            e.preventDefault();
            await window.desktopAPI.openPdfExternally(pdfData.base64, pdfData.filename || pdfFilename);
          }
        };
      }

      if (gmailBtn) {
        const gmailUrl = `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(emailId)}`;
        gmailBtn.href = gmailUrl;
        gmailBtn.style.display = 'inline-flex';
        gmailBtn.onclick = (e) => {
          if (window.desktopAPI && typeof window.desktopAPI.openExternal === 'function') {
            e.preventDefault();
            window.desktopAPI.openExternal(gmailUrl);
          }
        };
      }

      body.innerHTML = `
        <object data="${blobUrl}#view=FitH&toolbar=1" type="application/pdf" style="width: 100%; height: 100%; border: none; background: #1e293b;">
          <iframe src="${blobUrl}#view=FitH" style="width: 100%; height: 100%; border: none; background: #1e293b;">
            <div style="padding: 30px; text-align: center; color: var(--text-secondary);">
              <p>Preview cannot be rendered inline in this view.</p>
              <button class="btn btn-primary" onclick="if (window.desktopAPI) window.desktopAPI.openPdfExternally('${pdfData.base64}', '${pdfData.filename || 'Incident_Report.pdf'}')">Open in System PDF Viewer</button>
            </div>
          </iframe>
        </object>
      `;
    } catch (err) {
      body.innerHTML = `
        <div style="padding: 30px; text-align: center; max-width: 500px; color: #f87171;">
          <div style="font-size: 32px; margin-bottom: 12px;">⚠️</div>
          <div style="font-size: 14px; font-weight: 700; margin-bottom: 6px;">Could not load ${this.escapeHtml(revLabel)} PDF</div>
          <div style="font-size: 12px; color: var(--text-secondary); margin-bottom: 20px; line-height: 1.5;">${this.escapeHtml(err.message || 'Unknown error')}</div>
          <button onclick="window.incidentReportsEngine.openEmailInGmail('${this.escapeJs(emailId)}')" class="btn btn-primary" style="font-weight: 700; background: #10b981; border: none; display: inline-flex; align-items: center; gap: 6px; padding: 8px 18px; cursor: pointer; color: white; border-radius: 6px;">
            <span>✉️</span> Open Email in Gmail
          </button>
        </div>
      `;
    }
  }

  /**
   * Closes the PDF viewer modal
   */
  closePdfModal() {
    const modal = document.getElementById('safety-pdf-modal');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('active');
      modal.classList.add('hidden');
      if (window.windowManager && typeof window.windowManager.syncBackdrop === 'function') {
        window.windowManager.syncBackdrop();
      }
    }
    const verSelector = document.getElementById('safety-pdf-version-selector');
    if (verSelector) {
      verSelector.style.display = 'none';
      verSelector.innerHTML = '';
    }
    this.currentPdfState = null;
  }

  /**
   * Opens high-resolution photos lightbox gallery
   */
  async openPhotosLightbox(emailId, incidentId) {
    if (!emailId) {
      alert('Email ID missing for this incident report.');
      return;
    }

    const modal = document.getElementById('incident-photos-lightbox-modal');
    if (!modal) return;

    window._activeLightboxEngine = this;
    modal.style.display = 'flex';
    this.lightboxState = {
      isOpen: true,
      emailId: emailId,
      incidentId: incidentId,
      photos: [],
      currentIndex: 0
    };

    // Bind keyboard navigation
    if (this._lightboxKeyHandler) {
      document.removeEventListener('keydown', this._lightboxKeyHandler);
    }
    this._lightboxKeyHandler = (e) => {
      if (!this.lightboxState || !this.lightboxState.isOpen) return;
      if (e.key === 'ArrowLeft') this.prevLightboxPhoto();
      else if (e.key === 'ArrowRight') this.nextLightboxPhoto();
      else if (e.key === 'Escape') this.closeLightbox();
    };
    document.addEventListener('keydown', this._lightboxKeyHandler);

    const titleEl = document.getElementById('incident-lightbox-title');
    const counterEl = document.getElementById('incident-lightbox-counter');
    const content = document.getElementById('incident-lightbox-content');
    const strip = document.getElementById('incident-lightbox-thumbnail-strip');

    if (titleEl) titleEl.textContent = 'Incident Photos';
    if (counterEl) counterEl.textContent = 'Inspecting email attachments...';
    if (strip) strip.innerHTML = '';
    if (content) {
      content.innerHTML = `
        <div style="padding: 60px; text-align: center; color: #94a3b8;">
          <div style="font-size: 36px; margin-bottom: 12px;">📷</div>
          <div style="font-size: 15px; font-weight: 700; color: #f1f5f9;">Loading photo attachments from Gmail...</div>
          <div style="font-size: 12px; color: #64748b; margin-top: 6px;">Contacting Google Apps Script backend</div>
        </div>
      `;
    }

    try {
      const syncUrl = window.syncEngine ? window.syncEngine.getSyncUrl() : '';
      let photos = [];

      // Check if we already inspected this email
      if (this.attachmentsCache.has(emailId) && Array.isArray(this.attachmentsCache.get(emailId).photos)) {
        photos = this.attachmentsCache.get(emailId).photos;
      } else {
        const payload = {
          action: 'getIncidentEmailAttachments',
          emailId: emailId,
          includePhotos: false,
          includePdf: false
        };

        let resJson = null;
        if (window.syncEngine && typeof window.syncEngine.executeNetworkRequest === 'function') {
          resJson = await window.syncEngine.executeNetworkRequest(syncUrl, 'POST', payload, 30000);
        } else {
          const resp = await fetch(`${syncUrl}?action=getIncidentEmailAttachments&emailId=${encodeURIComponent(emailId)}&includePhotos=false&includePdf=false`);
          resJson = await resp.json();
        }

        if (resJson && resJson.success && Array.isArray(resJson.photos)) {
          photos = resJson.photos;
          if (!this.attachmentsCache.has(emailId)) {
            this.attachmentsCache.set(emailId, {});
          }
          this.attachmentsCache.get(emailId).photos = photos;
        } else {
          throw new Error((resJson && resJson.error) || 'Failed to inspect email attachments.');
        }
      }

      if (!photos || photos.length === 0) {
        if (counterEl) counterEl.textContent = '0 Photos';
        if (content) {
          content.innerHTML = `
            <div style="padding: 60px; text-align: center; color: #94a3b8;">
              <div style="font-size: 36px; margin-bottom: 10px;">📷</div>
              <div style="font-size: 15px; font-weight: 700; color: #cbd5e1;">No Attached Photos Found</div>
              <p style="font-size: 13px; margin-top: 6px;">This incident report did not contain any attached camera pictures.</p>
            </div>
          `;
        }
        return;
      }

      this.lightboxState.photos = photos;
      this.renderLightboxThumbnailStrip();
      await this.loadAndDisplayPhoto(0);
    } catch (err) {
      if (counterEl) counterEl.textContent = 'Error';
      if (content) {
        content.innerHTML = `
          <div style="padding: 40px; text-align: center; color: #f87171;">
            <div style="font-size: 32px; margin-bottom: 10px;">⚠️</div>
            <div style="font-size: 15px; font-weight: 700; margin-bottom: 6px;">Could not load photos</div>
            <div style="font-size: 12px; color: #94a3b8; margin-bottom: 16px;">${this.escapeHtml(err.message || 'Unknown error')}</div>
            <button class="btn btn-secondary" onclick="window.incidentReportsEngine.openPhotosLightbox('${emailId}', '${incidentId || ''}')" style="font-size: 12px; padding: 6px 14px;">🔄 Retry</button>
          </div>
        `;
      }
    }
  }

  /**
   * Renders the thumbnail strip at the bottom of the lightbox
   */
  renderLightboxThumbnailStrip() {
    const strip = document.getElementById('incident-lightbox-thumbnail-strip');
    if (!strip || !this.lightboxState || !this.lightboxState.photos) return;

    const { photos, currentIndex } = this.lightboxState;
    strip.innerHTML = photos.map((p, idx) => {
      const isCur = idx === currentIndex;
      const hasLoaded = !!p.base64;
      return `
        <div id="lightbox-thumb-${idx}" onclick="window.incidentReportsEngine.setLightboxIndex(${idx})" style="
          width: 52px; height: 52px; border-radius: 6px; cursor: pointer; display: flex; align-items: center; justify-content: center;
          background: ${isCur ? '#1e293b' : '#090d16'};
          border: 2px solid ${isCur ? '#38bdf8' : 'rgba(255,255,255,0.18)'};
          box-shadow: ${isCur ? '0 0 12px rgba(56,189,248,0.5)' : 'none'};
          overflow: hidden; flex-shrink: 0; position: relative; user-select: none; transition: all 0.15s ease;
        " title="${this.escapeHtml(p.filename || ('Photo #' + (idx + 1)))}">
          ${hasLoaded
            ? `<img src="data:${p.contentType || 'image/jpeg'};base64,${p.base64}" style="width: 100%; height: 100%; object-fit: cover;" />`
            : `<span style="font-size: 12px; font-weight: 700; color: ${isCur ? '#38bdf8' : '#64748b'};">#${idx + 1}</span>`
          }
        </div>
      `;
    }).join('');
  }

  /**
   * Updates a single thumbnail element in the strip once its photo data has loaded
   */
  updateThumbnail(idx) {
    const thumbEl = document.getElementById(`lightbox-thumb-${idx}`);
    if (!thumbEl || !this.lightboxState || !this.lightboxState.photos) return;
    const p = this.lightboxState.photos[idx];
    if (p && p.base64) {
      thumbEl.innerHTML = `<img src="data:${p.contentType || 'image/jpeg'};base64,${p.base64}" style="width: 100%; height: 100%; object-fit: cover;" />`;
    }
  }

  /**
   * Loads and displays photo at the specified index
   */
  async loadAndDisplayPhoto(index) {
    if (!this.lightboxState || !this.lightboxState.photos || this.lightboxState.photos.length === 0) return;
    if (index < 0 || index >= this.lightboxState.photos.length) return;

    this.lightboxState.currentIndex = index;
    const { photos, emailId } = this.lightboxState;
    const curPhoto = photos[index];

    const content = document.getElementById('incident-lightbox-content');
    const counterEl = document.getElementById('incident-lightbox-counter');
    const titleEl = document.getElementById('incident-lightbox-title');

    if (counterEl) {
      counterEl.textContent = `Photo ${index + 1} of ${photos.length}`;
    }
    if (titleEl) {
      titleEl.textContent = curPhoto.filename || `Incident Photo #${index + 1}`;
    }

    // Highlight active thumbnail in strip
    photos.forEach((_, idx) => {
      const tEl = document.getElementById(`lightbox-thumb-${idx}`);
      if (tEl) {
        const isCur = idx === index;
        tEl.style.border = isCur ? '2px solid #38bdf8' : '2px solid rgba(255,255,255,0.18)';
        tEl.style.boxShadow = isCur ? '0 0 12px rgba(56,189,248,0.5)' : 'none';
        tEl.style.background = isCur ? '#1e293b' : '#090d16';
        if (isCur) {
          tEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        }
      }
    });

    // If already downloaded and cached, render immediately
    if (curPhoto.base64) {
      const srcUrl = `data:${curPhoto.contentType || 'image/jpeg'};base64,${curPhoto.base64}`;
      if (content) {
        content.innerHTML = `
          <div style="position: relative; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;">
            <img src="${srcUrl}" alt="Incident Photo" style="max-width: 100%; max-height: 75vh; object-fit: contain; border-radius: 6px; box-shadow: 0 4px 25px rgba(0,0,0,0.6);" />
          </div>
        `;
      }
      this.prefetchPhoto(index + 1);
      return;
    }

    // Display loading spinner for this specific photo
    const kbSize = curPhoto.sizeBytes ? Math.round(curPhoto.sizeBytes / 1024) + ' KB' : '';
    if (content) {
      content.innerHTML = `
        <div style="padding: 40px; text-align: center; color: #94a3b8;">
          <div style="width: 42px; height: 42px; border: 3px solid rgba(56,189,248,0.2); border-top-color: #38bdf8; border-radius: 50%; animation: spin 0.8s linear infinite; margin: 0 auto 16px;"></div>
          <div style="font-size: 15px; font-weight: 700; color: #f1f5f9;">Loading Photo ${index + 1} of ${photos.length}...</div>
          <div style="font-size: 12px; color: #64748b; margin-top: 6px;">${this.escapeHtml(curPhoto.filename || '')} ${kbSize ? '• ' + kbSize : ''}</div>
        </div>
      `;
    }

    try {
      const syncUrl = window.syncEngine ? window.syncEngine.getSyncUrl() : '';
      const payload = {
        action: 'getIncidentEmailAttachments',
        emailId: emailId,
        photoIndex: index
      };

      let resJson = null;
      if (window.syncEngine && typeof window.syncEngine.executeNetworkRequest === 'function') {
        resJson = await window.syncEngine.executeNetworkRequest(syncUrl, 'POST', payload, 45000);
      } else {
        const resp = await fetch(`${syncUrl}?action=getIncidentEmailAttachments&emailId=${encodeURIComponent(emailId)}&photoIndex=${index}`);
        resJson = await resp.json();
      }

      if (resJson && resJson.success && resJson.photo && resJson.photo.base64) {
        curPhoto.base64 = resJson.photo.base64;
        curPhoto.contentType = resJson.photo.contentType || 'image/jpeg';
        this.updateThumbnail(index);

        // Only render if user is still on this photo
        if (this.lightboxState && this.lightboxState.isOpen && this.lightboxState.currentIndex === index) {
          const srcUrl = `data:${curPhoto.contentType};base64,${curPhoto.base64}`;
          if (content) {
            content.innerHTML = `
              <div style="position: relative; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;">
                <img src="${srcUrl}" alt="Incident Photo" style="max-width: 100%; max-height: 75vh; object-fit: contain; border-radius: 6px; box-shadow: 0 4px 25px rgba(0,0,0,0.6);" />
              </div>
            `;
          }
        }

        // Prefetch next photo in background for instant viewing
        this.prefetchPhoto(index + 1);
      } else {
        throw new Error((resJson && resJson.error) || 'Failed to download photo from Gmail.');
      }
    } catch (err) {
      if (this.lightboxState && this.lightboxState.isOpen && this.lightboxState.currentIndex === index) {
        if (content) {
          content.innerHTML = `
            <div style="padding: 30px; text-align: center; color: #f87171;">
              <div style="font-size: 28px; margin-bottom: 8px;">⚠️</div>
              <div style="font-size: 14px; font-weight: 700; margin-bottom: 4px;">Failed to load photo #${index + 1}</div>
              <div style="font-size: 12px; color: #94a3b8; margin-bottom: 14px;">${this.escapeHtml(err.message || 'Unknown error')}</div>
              <button class="btn btn-secondary" onclick="window.incidentReportsEngine.loadAndDisplayPhoto(${index})" style="font-size: 12px; padding: 6px 14px;">🔄 Retry Photo</button>
            </div>
          `;
        }
      }
    }
  }

  /**
   * Prefetches the photo at target index silently in the background
   */
  prefetchPhoto(index) {
    if (!this.lightboxState || !this.lightboxState.photos) return;
    if (index < 0 || index >= this.lightboxState.photos.length) return;
    const target = this.lightboxState.photos[index];
    if (!target || target.base64 || target._isPrefetching) return;

    target._isPrefetching = true;
    const syncUrl = window.syncEngine ? window.syncEngine.getSyncUrl() : '';
    const payload = {
      action: 'getIncidentEmailAttachments',
      emailId: this.lightboxState.emailId,
      photoIndex: index
    };

    const reqPromise = (window.syncEngine && typeof window.syncEngine.executeNetworkRequest === 'function')
      ? window.syncEngine.executeNetworkRequest(syncUrl, 'POST', payload, 45000)
      : fetch(`${syncUrl}?action=getIncidentEmailAttachments&emailId=${encodeURIComponent(this.lightboxState.emailId)}&photoIndex=${index}`).then(r => r.json());

    reqPromise.then(res => {
      if (res && res.success && res.photo && res.photo.base64) {
        target.base64 = res.photo.base64;
        target.contentType = res.photo.contentType || 'image/jpeg';
        this.updateThumbnail(index);
      }
    }).catch(() => {}).finally(() => {
      target._isPrefetching = false;
    });
  }

  setLightboxIndex(newIdx) {
    if (!this.lightboxState.photos || this.lightboxState.photos.length === 0) return;
    if (newIdx < 0) newIdx = this.lightboxState.photos.length - 1;
    if (newIdx >= this.lightboxState.photos.length) newIdx = 0;
    this.loadAndDisplayPhoto(newIdx);
  }

  prevLightboxPhoto() {
    if (!this.lightboxState.photos) return;
    this.setLightboxIndex(this.lightboxState.currentIndex - 1);
  }

  nextLightboxPhoto() {
    if (!this.lightboxState.photos) return;
    this.setLightboxIndex(this.lightboxState.currentIndex + 1);
  }

  closeLightbox() {
    const modal = document.getElementById('incident-photos-lightbox-modal');
    if (modal) modal.style.display = 'none';
    if (this.lightboxState) this.lightboxState.isOpen = false;
    if (this._lightboxKeyHandler) {
      document.removeEventListener('keydown', this._lightboxKeyHandler);
      this._lightboxKeyHandler = null;
    }
  }

  /**
   * Downloads the currently viewed photo
   */
  downloadCurrentPhoto() {
    if (!this.lightboxState || !this.lightboxState.photos) return;
    const cur = this.lightboxState.photos[this.lightboxState.currentIndex];
    if (!cur || !cur.base64) {
      alert('Photo is still downloading or not available.');
      return;
    }
    const a = document.createElement('a');
    a.href = `data:${cur.contentType || 'image/jpeg'};base64,${cur.base64}`;
    a.download = cur.filename || `incident_photo_${this.lightboxState.currentIndex + 1}.jpg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  /**
   * Opens the currently viewed photo in a full-size tab or window
   */
  popoutCurrentPhoto() {
    if (!this.lightboxState || !this.lightboxState.photos) return;
    const cur = this.lightboxState.photos[this.lightboxState.currentIndex];
    if (!cur || !cur.base64) {
      alert('Photo is still downloading or not available.');
      return;
    }
    const dataUrl = `data:${cur.contentType || 'image/jpeg'};base64,${cur.base64}`;
    const win = window.open('');
    if (win) {
      win.document.write(`
        <!DOCTYPE html>
        <html>
        <head><title>${this.escapeHtml(cur.filename || 'Incident Photo')}</title></head>
        <body style="margin: 0; background: #0b0f19; display: flex; align-items: center; justify-content: center; height: 100vh;">
          <img src="${dataUrl}" style="max-width: 100%; max-height: 100%; object-fit: contain;" />
        </body>
        </html>
      `);
      win.document.close();
    }
  }

  /**
   * Opens the current photo's email in Gmail Web
   */
  openCurrentPhotoInGmail() {
    if (!this.lightboxState || !this.lightboxState.emailId) return;
    this.openEmailInGmail(this.lightboxState.emailId);
  }

  /**
   * Helper to open the email in Gmail Web
   */
  openEmailInGmail(emailId) {
    if (!emailId) return;
    const cleanId = String(emailId).trim().split('_')[0];
    const url = `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(cleanId)}`;
    if (window.desktopAPI && typeof window.desktopAPI.openExternal === 'function') {
      window.desktopAPI.openExternal(url);
    } else {
      window.open(url, '_blank');
    }
  }

  /**
   * Opens the Log/Add Incident Modal
   */
  openAddIncidentModal() {
    let modal = document.getElementById('add-incident-modal');
    if (!modal) {
      this.createAddIncidentModalDom();
      modal = document.getElementById('add-incident-modal');
    }
    if (!modal) return;

    // Prefill date with today
    const dateInput = document.getElementById('inc-add-date');
    if (dateInput) dateInput.value = new Date().toISOString().split('T')[0];

    const timeInput = document.getElementById('inc-add-time');
    if (timeInput) {
      const now = new Date();
      timeInput.value = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }

    modal.style.display = 'flex';
  }

  /**
   * Closes the Log/Add Incident Modal
   */
  closeAddIncidentModal() {
    const modal = document.getElementById('add-incident-modal');
    if (modal) modal.style.display = 'none';
  }

  /**
   * Auto-populates Job and Foreman when an employee is selected/typed
   */
  onAddModalEmployeeChange(empName) {
    if (!empName) return;
    const cleanName = empName.toLowerCase().trim();
    const snap = this.db?.snapshot;
    const empTable = snap?.tables?.['employees'] || this.db?.getTable?.('employees');
    const jtTable = snap?.tables?.['job_tracking'] || this.db?.getTable?.('job_tracking');

    if (empTable && empTable.rows) {
      const emp = empTable.rows.find(e => {
        const n = String(e['Name'] || e['Employee Name'] || Object.values(e)[0] || '').trim().toLowerCase();
        return n === cleanName || n.includes(cleanName);
      });
      if (emp) {
        const jobField = document.getElementById('inc-add-job');
        const locField = document.getElementById('inc-add-location');
        if (jobField && !jobField.value && emp['Job Number']) {
          jobField.value = emp['Job Number'].replace(/^job\s*#?\s*/i, '');
        }
        if (locField && !locField.value && emp['Location']) {
          locField.value = emp['Location'];
        }

        // Cross-reference Foreman from Job Tracking
        const fField = document.getElementById('inc-add-foreman');
        if (fField && !fField.value && jtTable && jtTable.rows) {
          const jNum = (emp['Job Number'] || '').replace(/^job\s*#?\s*/i, '').trim();
          const jt = jtTable.rows.find(j => {
            const jn = String(j['Job Number'] || j['Job #'] || Object.values(j)[0] || '').trim();
            return jn === jNum || jn === jNum.replace(/^0+/, '');
          });
          if (jt && (jt['Foreman'] || jt['Crew Lead'])) {
            fField.value = jt['Foreman'] || jt['Crew Lead'];
          } else if (emp['Crew Lead'] === 'Yes' || emp['Job Classification'] === 'F') {
            fField.value = emp['Name'] || emp['Employee Name'];
          }
        }
      }
    }
  }

  /**
   * Injects modal HTML into body if not already present
   */
  createAddIncidentModalDom() {
    if (document.getElementById('add-incident-modal')) return;

    const modal = document.createElement('div');
    modal.id = 'add-incident-modal';
    modal.className = 'modal-overlay';
    modal.style.zIndex = '1250';
    modal.style.display = 'none';

    modal.innerHTML = `
      <div class="modal-box" style="max-width: 640px; width: 92%; max-height: 90vh; display: flex; flex-direction: column; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.7); border: 1px solid rgba(245, 158, 11, 0.4);">
        <div class="modal-header" style="background: linear-gradient(135deg, #451a03 0%, #78350f 100%); color: white; padding: 14px 20px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(245, 158, 11, 0.3);">
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 22px;">⚠️</span>
            <div>
              <div style="font-weight: 800; font-size: 16px; letter-spacing: 0.3px;">Log Incident Report</div>
              <div style="font-size: 11.5px; color: #fde68a; margin-top: 1px;">Record an operational incident, utility strike, vehicle damage, or injury.</div>
            </div>
          </div>
          <button class="btn btn-secondary" style="padding: 2px 8px; font-size: 12px; background: rgba(0,0,0,0.25); border: none; color: white; cursor: pointer;" onclick="window.incidentReportsEngine.closeAddIncidentModal()">✕</button>
        </div>

        <div class="modal-body" style="padding: 20px; overflow-y: auto; max-height: 72vh; background: var(--bg-primary); display: flex; flex-direction: column; gap: 14px;">
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Date of Incident *</label>
              <input type="date" id="inc-add-date" class="form-control" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Time of Incident</label>
              <input type="text" id="inc-add-time" class="form-control" placeholder="e.g. 12:25 PM" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Involved Employee(s) *</label>
              <input type="text" id="inc-add-emp" class="form-control" placeholder="e.g. Darrell Swann" onchange="window.incidentReportsEngine.onAddModalEmployeeChange(this.value)" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Incident Type</label>
              <select id="inc-add-type" class="form-control" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
                <option value="General Incident">📋 General Incident</option>
                <option value="Dig-in">🚜 Dig-in / Utility Strike</option>
                <option value="Vehicle">🚗 Vehicle Damage / Incident</option>
                <option value="Property Damage">💥 Property Damage</option>
                <option value="Near Miss">⚠️ Near Miss</option>
                <option value="Employee Injury">🩹 Employee Injury</option>
                <option value="Circuit Interruption OH">⚡ Circuit Interruption OH</option>
                <option value="Other">📝 Other</option>
              </select>
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Job #</label>
              <input type="text" id="inc-add-job" class="form-control" placeholder="e.g. 013-27" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Foreman / Supervisor</label>
              <input type="text" id="inc-add-foreman" class="form-control" placeholder="e.g. Darrell Swann" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 12px;">
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Address / Highway Location</label>
              <input type="text" id="inc-add-location" class="form-control" placeholder="e.g. Belgrade, MT" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Unit # (Truck)</label>
              <input type="text" id="inc-add-unit" class="form-control" placeholder="e.g. 550" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Ticket # (811)</label>
              <input type="text" id="inc-add-ticket" class="form-control" placeholder="e.g. 26123456" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
          </div>

          <div>
            <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Brief Explanation / Summary</label>
            <textarea id="inc-add-explanation" rows="3" class="form-control" placeholder="Explain what happened during the incident..." style="width: 100%; box-sizing: border-box; padding: 8px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff; resize: vertical;"></textarea>
          </div>

          <div>
            <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Avoidable / Corrective Actions Taken</label>
            <textarea id="inc-add-avoidable" rows="2" class="form-control" placeholder="Could this incident have been avoided? Corrective actions..." style="width: 100%; box-sizing: border-box; padding: 8px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff; resize: vertical;"></textarea>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Attached PDF Filename</label>
              <input type="text" id="inc-add-pdfname" class="form-control" placeholder="e.g. Darrell Swann.pdf" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
            <div>
              <label style="font-size: 11.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase;">Photo Count</label>
              <input type="number" id="inc-add-photos" class="form-control" value="0" min="0" style="width: 100%; box-sizing: border-box; padding: 7px 10px; margin-top: 4px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; color: #fff;">
            </div>
          </div>
        </div>

        <div class="modal-footer" style="display: flex; justify-content: flex-end; gap: 10px; padding: 12px 20px; background: var(--bg-secondary); border-top: 1px solid var(--border-color);">
          <button class="btn btn-secondary" style="padding: 7px 16px; font-size: 13px;" onclick="window.incidentReportsEngine.closeAddIncidentModal()">Cancel</button>
          <button class="btn btn-primary" style="padding: 7px 20px; font-size: 13px; font-weight: 700; background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); border: none; color: #000;" onclick="window.incidentReportsEngine.saveIncidentModal()">Save Incident Report</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
  }

  /**
   * Saves a newly created incident report
   */
  async saveIncidentModal() {
    const dateVal = document.getElementById('inc-add-date')?.value?.trim();
    const timeVal = document.getElementById('inc-add-time')?.value?.trim() || '';
    const empVal = document.getElementById('inc-add-emp')?.value?.trim() || '';
    const jobVal = document.getElementById('inc-add-job')?.value?.trim() || '';
    const foremanVal = document.getElementById('inc-add-foreman')?.value?.trim() || '';
    const typeVal = document.getElementById('inc-add-type')?.value?.trim() || 'General Incident';
    const locVal = document.getElementById('inc-add-location')?.value?.trim() || '';
    const unitVal = document.getElementById('inc-add-unit')?.value?.trim() || '';
    const ticketVal = document.getElementById('inc-add-ticket')?.value?.trim() || '';
    const expVal = document.getElementById('inc-add-explanation')?.value?.trim() || '';
    const avoidableVal = document.getElementById('inc-add-avoidable')?.value?.trim() || '';
    const photosVal = parseInt(document.getElementById('inc-add-photos')?.value || '0', 10);
    const pdfName = document.getElementById('inc-add-pdfname')?.value?.trim() || '';

    if (!dateVal) {
      alert('Please enter a valid Date of Incident.');
      return;
    }
    if (!empVal && !jobVal) {
      alert('Please provide either an Involved Employee or Job Number.');
      return;
    }

    const dObj = this.parseDate(dateVal) || new Date();
    const yyyy = dObj.getFullYear();
    const qNum = Math.floor(dObj.getMonth() / 3) + 1;
    const quarterKey = `${yyyy}-Q${qNum}`;

    const snap = this.db?.snapshot;
    if (!snap) return;
    if (!snap.tables) snap.tables = {};
    if (!snap.tables['incident_reports']) {
      snap.tables['incident_reports'] = {
        name: 'Incident Reports',
        headers: ['Date Received', 'Date of Incident', 'Time', 'Quarter', 'Job #', 'Foreman', 'Involved Employee(s)', 'Incident Type', 'Address / Location', 'Unit #', 'Ticket #', 'Brief Explanation', 'Avoidable / Prevention', 'Photo Count', 'Email ID', 'PDF Filename', 'Status', 'Notes'],
        rows: []
      };
    }
    const table = snap.tables['incident_reports'];
    const newIdx = table.rows.length + 2;
    const emailId = `manual_${Date.now()}`;

    const newRecord = {
      _rowIdx: newIdx,
      'Date Received': new Date().toISOString(),
      'Date of Incident': dateVal,
      'Time': timeVal,
      'Quarter': quarterKey,
      'Job #': jobVal,
      'Foreman': foremanVal,
      'Involved Employee(s)': empVal,
      'Incident Type': typeVal,
      'Address / Location': locVal,
      'Unit #': unitVal,
      'Ticket #': ticketVal,
      'Brief Explanation': expVal,
      'Avoidable / Prevention': avoidableVal,
      'Photo Count': isNaN(photosVal) ? 0 : photosVal,
      'Email ID': emailId,
      'PDF Filename': pdfName,
      'Status': 'Under Review',
      'Notes': ''
    };

    table.rows.push(newRecord);

    if (table.rawGrid && table.headers) {
      table.rawGrid.push(table.headers.map(h => newRecord[h] !== undefined ? newRecord[h] : ''));
    }

    // Queue mutation for Google Sheets backend
    await this.db.addMutation({
      action: 'ADD_ROW',
      sheetName: 'Incident Reports',
      tableKey: 'incident_reports',
      row: newIdx,
      itemIdentifier: emailId,
      data: newRecord
    });

    // Save snapshot
    if (typeof this.db.persistSnapshot === 'function') {
      await this.db.persistSnapshot(snap);
    } else if (window.desktopAPI) {
      await window.desktopAPI.saveLocalSnapshot(snap);
    }

    if (window.showToast) {
      window.showToast(`✅ Logged incident report for ${empVal || jobVal}`, 'success');
    }

    this.closeAddIncidentModal();
    this.render();
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  escapeJs(str) {
    if (!str) return '';
    return String(str).replace(/'/g, "\\'").replace(/"/g, '\\"');
  }
}

window.IncidentReportsEngine = IncidentReportsEngine;
