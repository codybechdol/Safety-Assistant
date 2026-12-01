/**
 * inventory.js - Unified Item Creation & Inventory Management Engine for Desktop App
 * Handles item creation across all 9 equipment categories, change-out date calculations,
 * status transitions, and local database mutations.
 */

class InventoryManager {
  constructor(db) {
    this._db = db;
    this.modalEl = null;
  }

  get db() {
    return this._db || window.localDB;
  }

  set db(val) {
    this._db = val;
  }

  init() {
    this.createModalHtml();
    this.bindEvents();
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      window.requestIdleCallback(() => {
        this.syncInventoryLocations(true);
      }, { timeout: 6000 });
    } else {
      setTimeout(() => {
        this.syncInventoryLocations(true);
      }, 4000);
    }
  }

  /**
   * Cleans an employee or inventory location string by stripping parenthetical status
   * annotations (e.g., 'Butte (Medical)' -> 'Butte'), mapping docks to cities,
   * and falling back to 'Helena' for pure employee statuses.
   * Matches canonical logic from 01-Utilities.gs.
   */
  getPhysicalLocation(location) {
    if (!location) return '';
    let locStr = String(location).trim();
    const parenIdx = locStr.indexOf('(');
    if (parenIdx !== -1) {
      locStr = locStr.substring(0, parenIdx).trim();
    }
    const dockMap = {
      'three rivers dock': 'Three Rivers',
      'three rivers': 'Three Rivers',
      'helena dock': 'Helena',
      'belgrade dock': 'Belgrade',
      'bozeman dock': 'Bozeman',
      'great falls dock': 'Great Falls',
      'billings dock': 'Billings',
      'butte dock': 'Butte',
      'missoula dock': 'Missoula',
      'kalispell dock': 'Kalispell',
      'rattlesnake sub': 'Helena',
      'gold creek trans dock': 'Gold Creek',
      'texas dock': 'Texas'
    };
    const mapped = dockMap[locStr.toLowerCase()];
    if (mapped) return mapped;

    const statusLocations = ['vacation', 'light duty', 'weeds', 'leave', 'previous employee', 'medical', "worker's comp", 'unknown'];
    if (statusLocations.includes(locStr.toLowerCase())) {
      return 'Helena';
    }
    return locStr;
  }

  /**
   * Calculates the Change Out Date based on equipment rules
   *
   * GLOVES:
   * - On Shelf = +12 months
   * - Northern Lights = +6 months
   * - In Testing / Packed For Delivery / Packed For Testing = +3 months
   * - Employee assigned = +3 months
   * - Lost / Failed Rubber / Destroyed / Previous Employee = N/A
   *
   * SLEEVES:
   * - +12 months (all)
   * - Lost / Failed Rubber / Destroyed / Previous Employee = N/A
   *
   * BLANKETS:
   * - Test Date + 12 months
   *
   * MACKS:
   * - Test Date + 12 months
   *
   * HV TESTERS & PHASING SETS:
   * - Calibration Date + 10 years
   *
   * AED:
   * - Min of Pad Expiration Date and Battery Expiration Date
   *
   * GROUNDS:
   * - Test Date + 12 months (1-year cycle)
   *
   * HOT STICKS:
   * - Test Date + 24 months (2-year cycle per OSHA 1910.269 / ASTM F711)
   */
  isMissingTestDate(val) {
    const s = String(val || '').trim().toLowerCase();
    return s === 'none' || s === 'no sticker' || s === 'no date' || s === 'missing' || s === 'unknown';
  }

  calculateChangeOutDate(dateAssigned, location, assignedTo, itemType, extra = {}) {
    const sAssigned = String(assignedTo || '').trim().toLowerCase();
    const sLoc = String(location || '').trim().toLowerCase();
    const sType = String(itemType || '').trim().toLowerCase();

    // End of life / excluded states get N/A
    if (
      sAssigned === 'lost' ||
      sAssigned === 'failed rubber' ||
      sAssigned === 'not repairable' ||
      sAssigned === 'destroyed' ||
      sLoc === 'previous employee' ||
      sLoc === 'destroyed' ||
      sLoc === 'lost'
    ) {
      return 'N/A';
    }

    // Missing Test Date or Calibration Date ("None" / no sticker) is ALWAYS out of date and requires changeout
    const isCalType = (sType === 'hv_testers' || sType === 'hv testers' || sType === 'phasing_sets' || sType === 'phasing sets');
    if (isCalType && this.isMissingTestDate(extra.calibrationDate)) {
      return 'OVERDUE';
    }
    if (!isCalType && sType !== 'aed' && this.isMissingTestDate(extra.testDate)) {
      return 'OVERDUE';
    }

    const parseToDate = (val) => {
      if (!val || val === 'N/A' || this.isMissingTestDate(val)) return null;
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
    };

    const formatDateStr = (d) => {
      if (!d || !(d instanceof Date) || isNaN(d.getTime())) return '';
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const yyyy = d.getFullYear();
      return `${mm}/${dd}/${yyyy}`;
    };

    // 1. AED
    if (sType === 'aed') {
      const padDate = parseToDate(extra.padExpiration || dateAssigned);
      const batDate = parseToDate(extra.batteryExpiration);
      if (padDate && batDate) {
        return formatDateStr(padDate < batDate ? padDate : batDate);
      }
      if (padDate) return formatDateStr(padDate);
      if (batDate) return formatDateStr(batDate);
      return '';
    }

    // 2. HV Testers & Phasing Sets (+10 years)
    if (sType === 'hv_testers' || sType === 'hv testers' || sType === 'phasing_sets' || sType === 'phasing sets') {
      const calDate = parseToDate(extra.calibrationDate || dateAssigned);
      if (!calDate) return '';
      const d = new Date(calDate);
      d.setFullYear(d.getFullYear() + 10);
      return formatDateStr(d);
    }

    // 3. Hot Sticks (+24 months)
    if (sType === 'hot_sticks' || sType === 'hot sticks') {
      const tDate = parseToDate(extra.testDate || dateAssigned);
      if (!tDate) return '';
      const d = new Date(tDate);
      d.setMonth(d.getMonth() + 24);
      return formatDateStr(d);
    }

    // 4. Blankets, MACKs, Grounds, Fire Extinguishers (+12 months from Test Date)
    if (
      sType === 'blankets' ||
      sType === 'blanket' ||
      sType === 'macks' ||
      sType === 'mack' ||
      sType === 'grounds' ||
      sType === 'ground' ||
      sType === 'fire_extinguishers' ||
      sType === 'fire extinguishers' ||
      sType === 'fire extinguisher'
    ) {
      const tDate = parseToDate(extra.testDate || dateAssigned);
      if (!tDate) return '';
      const d = new Date(tDate);
      d.setMonth(d.getMonth() + 12);
      return formatDateStr(d);
    }

    // 4b. First Aid Kits (no annual test cycle)
    if (sType === 'first_aid_kits' || sType === 'first aid kits' || sType === 'first aid kit') {
      return '';
    }

    // 5. Sleeves (+12 months)
    if (sType === 'sleeves' || sType === 'sleeve') {
      const aDate = parseToDate(dateAssigned);
      if (!aDate) return '';
      const d = new Date(aDate);
      d.setMonth(d.getMonth() + 12);
      return formatDateStr(d);
    }

    // 6. Gloves
    let baseDate = dateAssigned;
    if (sAssigned === 'on shelf' && extra.testDate) {
      baseDate = extra.testDate;
    }
    const aDate = parseToDate(baseDate);
    if (!aDate) return '';
    const d = new Date(aDate);

    let months = 3; // Default employee assigned (+3 months from Date Assigned)
    if (sAssigned === 'on shelf') {
      months = 12; // On shelf: 1 year from Test Date (or Date Assigned)
    } else if (sLoc === 'northern lights' || sLoc.includes('northern lights')) {
      months = 6;
    } else if (
      sAssigned === 'packed for delivery' ||
      sAssigned === 'packed for testing' ||
      sAssigned === 'in testing'
    ) {
      months = 3;
    }

    d.setMonth(d.getMonth() + months);
    return formatDateStr(d);
  }

  createModalHtml() {
    if (document.getElementById('new-item-modal')) return;

    const modal = document.createElement('div');
    modal.id = 'new-item-modal';
    modal.className = 'modal-backdrop';
    modal.style.display = 'none';

    modal.innerHTML = `
      <div class="modal-dialog" style="max-width: 620px; max-height: 90vh; overflow-y: auto;">
        <div class="modal-header">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 20px;" id="new-item-modal-icon">📦</span>
            <h3 style="margin: 0; font-size: 17px;" id="new-item-modal-title">Add New Equipment Item</h3>
          </div>
          <button type="button" class="modal-close-btn" onclick="window.inventoryManager.closeModal()">&times;</button>
        </div>

        <div class="modal-body" style="padding: 16px 20px;">
          <!-- Category & Origin Reason Selectors -->
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 14px;">
            <div class="form-group" style="margin-bottom: 0;">
              <label style="display: block; font-size: 11.5px; font-weight: 700; color: var(--text-muted); margin-bottom: 5px;">EQUIPMENT CATEGORY</label>
              <select id="new-item-category" class="form-control" style="width: 100%; padding: 8px 10px; border-radius: 6px; background: var(--bg-secondary); color: var(--text-main); border: 1px solid var(--border-color); font-size: 13px; font-weight: 600;" onchange="window.inventoryManager.onCategoryChanged()">
                <option value="gloves">🧤 Gloves (Rubber Gloves)</option>
                <option value="sleeves">🦺 Sleeves (Rubber Sleeves)</option>
                <option value="blankets">🧱 Blankets (Insulating Blankets)</option>
                <option value="macks">🧱 MACKs (Mechanical Jumpers)</option>
                <option value="hv_testers">⚡ HV Testers (High Voltage Testers)</option>
                <option value="phasing_sets">⚡ Phasing Sets (Voltage Phasing Sets)</option>
                <option value="aed">🏥 AED (Automated External Defibrillator)</option>
                <option value="grounds">⚡ Grounds (Overhead / Underground Grounds)</option>
                <option value="hot_sticks">🔴 Hot Sticks (Live-Line Tools)</option>
                <option value="fire_extinguishers">🧯 Fire Extinguishers (Truck / Job Shack)</option>
                <option value="first_aid_kits">🩹 First Aid Kits (Truck / Job Shack)</option>
              </select>
            </div>

            <div class="form-group" style="margin-bottom: 0;">
              <label style="display: block; font-size: 11.5px; font-weight: 700; color: var(--text-muted); margin-bottom: 5px;">ADDITION REASON / ORIGIN *</label>
              <select id="new-item-origin-reason" class="form-control" style="width: 100%; padding: 8px 10px; border-radius: 6px; background: var(--bg-secondary); color: var(--text-main); border: 1px solid var(--border-color); font-size: 13px; font-weight: 600;" onchange="window.inventoryManager.onOriginReasonChanged()">
                <option value="New Purchase">✨ New Purchase</option>
                <option value="Not New">🔄 Not New</option>
                <option value="Made From Failed Pairs" id="opt-failed-pairs">🧤 Made From Failed Pairs</option>
                <option value="Lost Item Found">🔍 Lost Item Found</option>
              </select>
            </div>
          </div>

          <!-- Dynamic Form Fields Container -->
          <div id="new-item-fields-container"></div>

          <!-- Live Calculated Preview -->
          <div style="margin-top: 14px; padding: 12px 14px; background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 8px;">
            <div style="font-size: 11px; font-weight: 700; color: #60a5fa; text-transform: uppercase; margin-bottom: 4px;">Calculated Due Date Preview</div>
            <div style="display: flex; align-items: center; justify-content: space-between;">
              <span style="font-size: 13px; color: var(--text-main);">Change Out / Recertification Date:</span>
              <span id="new-item-preview-change-out" style="font-size: 14px; font-weight: 700; color: #38bdf8;">—</span>
            </div>
          </div>
        </div>

        <div class="modal-footer" style="padding: 12px 20px; display: flex; justify-content: flex-end; gap: 10px; border-top: 1px solid var(--border-color);">
          <button type="button" class="btn btn-secondary" onclick="window.inventoryManager.closeModal()">Cancel</button>
          <button type="button" class="btn" id="new-item-submit-btn" style="background: #2563eb; color: white;" onclick="window.inventoryManager.submitNewItem()">
            💾 Save Item to Inventory
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    this.modalEl = modal;
  }

  bindEvents() {
    // Escape key closes modal
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.modalEl && this.modalEl.style.display !== 'none') {
        this.closeModal();
      }
    });
  }

  showNewItemModal(defaultCategory = null) {
    if (!this.modalEl) this.createModalHtml();

    const categorySelect = document.getElementById('new-item-category');
    const originSelect = document.getElementById('new-item-origin-reason');
    if (originSelect) originSelect.value = 'New Purchase';

    if (defaultCategory) {
      // Map sheet keys to category values
      const valid = ['gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'aed', 'grounds', 'hot_sticks'];
      const normalized = defaultCategory.toLowerCase().replace(/[\s-]/g, '_');
      if (valid.includes(normalized)) {
        categorySelect.value = normalized;
      } else if (normalized.includes('glove')) categorySelect.value = 'gloves';
      else if (normalized.includes('sleeve')) categorySelect.value = 'sleeves';
      else if (normalized.includes('blanket')) categorySelect.value = 'blankets';
      else if (normalized.includes('mack')) categorySelect.value = 'macks';
      else if (normalized.includes('hv')) categorySelect.value = 'hv_testers';
      else if (normalized.includes('phas')) categorySelect.value = 'phasing_sets';
      else if (normalized.includes('aed')) categorySelect.value = 'aed';
      else if (normalized.includes('ground')) categorySelect.value = 'grounds';
      else if (normalized.includes('stick') || normalized.includes('hot')) categorySelect.value = 'hot_sticks';
    }

    this.onCategoryChanged();
    this.modalEl.style.display = 'flex';
  }

  closeModal() {
    if (this.modalEl) {
      this.modalEl.style.display = 'none';
    }
  }

  onCategoryChanged() {
    const cat = document.getElementById('new-item-category').value;
    const originSelect = document.getElementById('new-item-origin-reason');
    const optFailedPairs = document.getElementById('opt-failed-pairs');
    const container = document.getElementById('new-item-fields-container');
    const titleEl = document.getElementById('new-item-modal-title');
    const iconEl = document.getElementById('new-item-modal-icon');

    // Toggle Made From Failed Pairs option (only allowed on Gloves & Sleeves)
    const isGlovesOrSleeves = (cat === 'gloves' || cat === 'sleeves');
    if (optFailedPairs) {
      optFailedPairs.style.display = isGlovesOrSleeves ? 'block' : 'none';
      optFailedPairs.disabled = !isGlovesOrSleeves;
      if (!isGlovesOrSleeves && originSelect && originSelect.value === 'Made From Failed Pairs') {
        originSelect.value = 'New Purchase';
      }
    }

    // Get today in YYYY-MM-DD for date defaults
    const today = new Date();
    const todayIso = today.toISOString().split('T')[0];

    // Build employees list for assignment dropdown / datalist
    const empTable = this.db.getTable('employees');
    const employees = (empTable && empTable.rows) ? empTable.rows : [];
    const empOptions = employees
      .map(e => {
        const name = String(e['Name'] || e['Employee Name'] || '').trim();
        const loc = String(e['Location'] || '').trim();
        const crew = String(e['Job Number'] || e['Job #'] || '').trim();
        return name ? `<option value="${name}">${name} (${loc || 'No Loc'}${crew ? ' • ' + crew : ''})</option>` : '';
      })
      .filter(Boolean)
      .join('');

    const empDatalistHtml = `<datalist id="new-item-employees-datalist">${empOptions}</datalist>`;

    let fieldsHtml = '';

    if (cat === 'gloves' || cat === 'sleeves') {
      const isGlove = cat === 'gloves';
      iconEl.textContent = isGlove ? '🧤' : '🦺';
      titleEl.textContent = isGlove ? 'Add New Rubber Glove' : 'Add New Rubber Sleeve';

      const sizes = isGlove
        ? ['8', '8.5', '9', '9.5', '10', '10.5', '11', '12']
        : ['18', '20', '22', '24', '26'];

      fieldsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ITEM # *</label>
            <input type="text" id="f-item-num" class="form-control" placeholder="e.g., 2045, S-1102" required oninput="window.inventoryManager.onItemNumChanged()">
            <div id="f-item-num-feedback" style="font-size: 11px; margin-top: 3px; min-height: 14px;"></div>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ESL ID (BARCODE)</label>
            <input type="text" id="f-esl-id" class="form-control" placeholder="e.g., ESL-889421" oninput="window.inventoryManager.onItemNumChanged()">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">SIZE *</label>
            <select id="f-size" class="form-control" onchange="window.inventoryManager.updatePreview()">
              ${sizes.map(s => `<option value="${s}">${s}</option>`).join('')}
            </select>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">CLASS *</label>
            <select id="f-class" class="form-control" onchange="window.inventoryManager.updatePreview()">
              ${isGlove ? '<option value="0">Class 0</option>' : ''}
              <option value="2" selected>Class 2</option>
              <option value="3">Class 3</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">TEST DATE</label>
            <input type="date" id="f-test-date" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
            <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: #fca5a5; margin-top: 4px; cursor: pointer;">
              <input type="checkbox" id="f-date-none" onchange="window.inventoryManager.onNoDateToggled('f-test-date')"> None (No Sticker — Overdue)
            </label>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">DATE ASSIGNED</label>
            <input type="date" id="f-date-assigned" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STATUS</label>
            <select id="f-status" class="form-control" onchange="window.inventoryManager.onStatusChanged()">
              <option value="On Shelf" selected>On Shelf (Helena Stock)</option>
              <option value="Assigned">Assigned (To Employee)</option>
              <option value="Ready For Delivery">Ready For Delivery (On Truck)</option>
              <option value="Ready For Test">Ready For Test (Packed)</option>
              <option value="In Testing">In Testing (At Lab)</option>
            </select>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LOCATION</label>
            <input type="text" id="f-location" class="form-control" value="Helena" oninput="window.inventoryManager.updatePreview()">
          </div>
        </div>

        <div style="margin-bottom: 12px;" id="assigned-to-group">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ASSIGNED TO</label>
          <div id="assigned-to-control-wrapper">
            <input type="text" id="f-assigned-to" list="new-item-employees-datalist" class="form-control" value="On Shelf" oninput="window.inventoryManager.onAssignedToChanged()">
          </div>
        </div>

        <div style="margin-bottom: 12px; display: none; background: rgba(14, 165, 233, 0.08); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 6px; padding: 10px 12px;" id="picked-for-group">
          <label style="display: block; font-size: 11.5px; font-weight: 700; color: #7dd3fc; margin-bottom: 4px;">🚚 PICKED FOR EMPLOYEE</label>
          <input type="text" id="f-picked-for" list="new-item-employees-datalist" class="form-control" placeholder="Select employee this item is packed for (auto-syncs to Swaps & Trip Planner)...">
          <div style="font-size: 10.5px; color: #94a3b8; margin-top: 4px;">
            Automatically formats <code>&lt;Employee&gt; Picked On YYYY-MM-DD</code>, adds to Swaps &amp; Trip Planner Picked Swaps, and logs today's Helena shop pick note.
          </div>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">NOTES</label>
          <input type="text" id="f-notes" class="form-control" placeholder="Optional notes...">
        </div>
      `;
    } else if (cat === 'blankets') {
      iconEl.textContent = '🧱';
      titleEl.textContent = 'Add New Insulating Blanket';
      fieldsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">BLANKET ITEM # *</label>
            <input type="text" id="f-item-num" class="form-control" placeholder="e.g., B104, S208" required oninput="window.inventoryManager.onItemNumChanged()">
            <div id="f-item-num-feedback" style="font-size: 11px; margin-top: 3px; min-height: 14px;"></div>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">TYPE *</label>
            <select id="f-type" class="form-control">
              <option value="Regular">Regular Blanket</option>
              <option value="Split">Split Blanket</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">CLASS *</label>
            <select id="f-class" class="form-control">
              <option value="2">Class 2</option>
              <option value="4" selected>Class 4</option>
            </select>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">TEST DATE *</label>
            <input type="date" id="f-test-date" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
            <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: #fca5a5; margin-top: 4px; cursor: pointer;">
              <input type="checkbox" id="f-date-none" onchange="window.inventoryManager.onNoDateToggled('f-test-date')"> None (No Sticker — Overdue)
            </label>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STATUS</label>
            <select id="f-status" class="form-control" onchange="window.inventoryManager.onStatusChanged()">
              <option value="On Shelf" selected>On Shelf (Helena Stock)</option>
              <option value="Assigned">Assigned (To Crew)</option>
              <option value="In Testing">In Testing</option>
            </select>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LOCATION</label>
            <input type="text" id="f-location" class="form-control" value="Helena" oninput="window.inventoryManager.updatePreview()">
          </div>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ASSIGNED TO / CREW LEAD</label>
          <input type="text" id="f-assigned-to" list="new-item-employees-datalist" class="form-control" value="On Shelf" oninput="window.inventoryManager.onAssignedToChanged()">
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">NOTES</label>
          <input type="text" id="f-notes" class="form-control" placeholder="Optional notes...">
        </div>
      `;
    } else if (cat === 'macks') {
      iconEl.textContent = '🧱';
      titleEl.textContent = 'Add New MACK (Mechanical Jumper)';
      fieldsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">MACK ITEM # (ESL ID) *</label>
            <input type="text" id="f-item-num" class="form-control" placeholder="e.g., 64977789" required oninput="window.inventoryManager.onItemNumChanged()">
            <div id="f-item-num-feedback" style="font-size: 11px; margin-top: 3px; min-height: 14px;"></div>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">KV RATING</label>
            <input type="text" id="f-kv" class="form-control" placeholder="e.g., 15KV, 25KV, 35KV" value="15KV">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">SIZE / CONDUCTOR</label>
            <input type="text" id="f-size" class="form-control" placeholder="e.g., #2, 1/0, 2/0, 4/0" value="1/0">
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LENGTH</label>
            <input type="text" id="f-length" class="form-control" placeholder="e.g., 6 ft, 8 ft, 12 ft" value="8 ft">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">TEST DATE *</label>
            <input type="date" id="f-test-date" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
            <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: #fca5a5; margin-top: 4px; cursor: pointer;">
              <input type="checkbox" id="f-date-none" onchange="window.inventoryManager.onNoDateToggled('f-test-date')"> None (No Sticker — Overdue)
            </label>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STATUS</label>
            <select id="f-status" class="form-control" onchange="window.inventoryManager.onStatusChanged()">
              <option value="On Shelf" selected>On Shelf (Helena Stock)</option>
              <option value="Assigned">Assigned (To Crew)</option>
              <option value="In Testing">In Testing</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LOCATION</label>
            <input type="text" id="f-location" class="form-control" value="Helena" oninput="window.inventoryManager.updatePreview()">
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ASSIGNED TO / CREW LEAD</label>
            <input type="text" id="f-assigned-to" list="new-item-employees-datalist" class="form-control" value="On Shelf" oninput="window.inventoryManager.onAssignedToChanged()">
          </div>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">NOTES</label>
          <input type="text" id="f-notes" class="form-control" placeholder="Optional notes...">
        </div>
      `;
    } else if (cat === 'hv_testers' || cat === 'phasing_sets') {
      const isHV = cat === 'hv_testers';
      iconEl.textContent = '⚡';
      titleEl.textContent = isHV ? 'Add New HV Tester' : 'Add New Phasing Set';

      fieldsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ITEM # *</label>
            <input type="text" id="f-item-num" class="form-control" placeholder="e.g., HVT-04, PS-12" required oninput="window.inventoryManager.onItemNumChanged()">
            <div id="f-item-num-feedback" style="font-size: 11px; margin-top: 3px; min-height: 14px;"></div>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">MODEL</label>
            <select id="f-model" class="form-control">
              <option value="Chance">Chance</option>
              <option value="HD Electric">HD Electric</option>
              <option value="Megger">Megger</option>
              <option value="Other">Other</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">KV RATING</label>
            <input type="text" id="f-kv" class="form-control" placeholder="e.g., 69, 138, 230" value="69">
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">SERIAL #</label>
            <input type="text" id="f-serial-num" class="form-control" placeholder="Enter serial number">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">CALIBRATION DATE *</label>
            <input type="date" id="f-cal-date" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
            <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: #fca5a5; margin-top: 4px; cursor: pointer;">
              <input type="checkbox" id="f-date-none" onchange="window.inventoryManager.onNoDateToggled('f-cal-date')"> None (No Sticker — Overdue)
            </label>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STATUS</label>
            <select id="f-status" class="form-control" onchange="window.inventoryManager.onStatusChanged()">
              <option value="On Shelf" selected>On Shelf (Helena Stock)</option>
              <option value="Assigned">Assigned (To Crew)</option>
              <option value="In Testing">In Testing</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LOCATION</label>
            <input type="text" id="f-location" class="form-control" value="Helena" oninput="window.inventoryManager.updatePreview()">
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ASSIGNED TO / CREW LEAD</label>
            <input type="text" id="f-assigned-to" list="new-item-employees-datalist" class="form-control" value="On Shelf" oninput="window.inventoryManager.onAssignedToChanged()">
          </div>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">NOTES</label>
          <input type="text" id="f-notes" class="form-control" placeholder="Optional notes...">
        </div>
      `;
    } else if (cat === 'aed') {
      iconEl.textContent = '🏥';
      titleEl.textContent = 'Add New AED Unit';
      fieldsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">AED ITEM # *</label>
            <input type="text" id="f-item-num" class="form-control" placeholder="e.g., AED-01, TRUCK-5" required oninput="window.inventoryManager.onItemNumChanged()">
            <div id="f-item-num-feedback" style="font-size: 11px; margin-top: 3px; min-height: 14px;"></div>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">MODEL</label>
            <input type="text" id="f-model" class="form-control" placeholder="e.g., Zoll AED Plus, Philips" value="Zoll AED Plus">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">PAD EXPIRATION DATE *</label>
            <input type="date" id="f-pad-exp" class="form-control" onchange="window.inventoryManager.updatePreview()">
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">BATTERY EXPIRATION DATE</label>
            <input type="date" id="f-bat-exp" class="form-control" onchange="window.inventoryManager.updatePreview()">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STATUS</label>
            <select id="f-status" class="form-control" onchange="window.inventoryManager.onStatusChanged()">
              <option value="On Shelf" selected>On Shelf (Helena Stock)</option>
              <option value="Assigned">Assigned (To Crew)</option>
            </select>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LOCATION</label>
            <input type="text" id="f-location" class="form-control" value="Helena" oninput="window.inventoryManager.updatePreview()">
          </div>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ASSIGNED TO / CREW LEAD</label>
          <input type="text" id="f-assigned-to" list="new-item-employees-datalist" class="form-control" value="On Shelf" oninput="window.inventoryManager.onAssignedToChanged()">
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">NOTES</label>
          <input type="text" id="f-notes" class="form-control" placeholder="Optional notes...">
        </div>
      `;
    } else if (cat === 'grounds') {
      iconEl.textContent = '⚡';
      titleEl.textContent = 'Add New Electrical Ground Set';
      fieldsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">SERIAL # / ITEM # *</label>
            <input type="text" id="f-item-num" class="form-control" placeholder="e.g., GND-552, 98401" required oninput="window.inventoryManager.onItemNumChanged()">
            <div id="f-item-num-feedback" style="font-size: 11px; margin-top: 3px; min-height: 14px;"></div>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">TYPE *</label>
            <select id="f-type" class="form-control" onchange="window.inventoryManager.onGroundTypeChanged()">
              <option value="OH" selected>OH (Overhead)</option>
              <option value="UG">UG (Underground)</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div id="group-ground-size">
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">SIZE / CONDUCTOR (OH)</label>
            <select id="f-size" class="form-control">
              <option value="4/0" selected>4/0</option>
              <option value="2/0">2/0</option>
            </select>
          </div>
          <div id="group-ground-kv" style="display: none;">
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">VOLTAGE RATING (UG)</label>
            <select id="f-kv" class="form-control">
              <option value="15KV" selected>15KV</option>
              <option value="25KV">25KV</option>
            </select>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LENGTH</label>
            <input type="text" id="f-length" class="form-control" placeholder="e.g., 6 ft, 8 ft" value="6 ft">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">TEST DATE * (1-YR CYCLE)</label>
            <input type="date" id="f-test-date" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
            <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: #fca5a5; margin-top: 4px; cursor: pointer;">
              <input type="checkbox" id="f-date-none" onchange="window.inventoryManager.onNoDateToggled('f-test-date')"> None (No Sticker — Overdue)
            </label>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">DATE ASSIGNED</label>
            <input type="date" id="f-date-assigned" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STATUS</label>
            <select id="f-status" class="form-control" onchange="window.inventoryManager.onStatusChanged()">
              <option value="On Shelf" selected>On Shelf (Helena Stock)</option>
              <option value="Assigned">Assigned (To Crew)</option>
              <option value="In Testing">In Testing</option>
            </select>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LOCATION</label>
            <input type="text" id="f-location" class="form-control" value="Helena" oninput="window.inventoryManager.updatePreview()">
          </div>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ASSIGNED TO / CREW LEAD</label>
          <input type="text" id="f-assigned-to" list="new-item-employees-datalist" class="form-control" value="On Shelf" oninput="window.inventoryManager.onAssignedToChanged()">
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">NOTES</label>
          <input type="text" id="f-notes" class="form-control" placeholder="Optional notes...">
        </div>
      `;
    } else if (cat === 'hot_sticks') {
      iconEl.textContent = '🔴';
      titleEl.textContent = 'Add New Hot Stick (Live-Line Tool)';
      fieldsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STICK ITEM # *</label>
            <input type="text" id="f-item-num" class="form-control" placeholder="e.g., HS-10, TEL-04" required oninput="window.inventoryManager.onItemNumChanged()">
            <div id="f-item-num-feedback" style="font-size: 11px; margin-top: 3px; min-height: 14px;"></div>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">TYPE *</label>
            <select id="f-type" class="form-control">
              <option value="Telescopic">Telescopic (Extendo)</option>
              <option value="Shotgun">Shotgun / Grip-All</option>
              <option value="Universal Stick">Universal Stick</option>
              <option value="Disconnect Stick">Disconnect Stick</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LENGTH</label>
            <input type="text" id="f-length" class="form-control" placeholder="e.g., 8 ft, 35 ft" value="8 ft">
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">TEST DATE * (2-YR CYCLE)</label>
            <input type="date" id="f-test-date" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
            <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: #fca5a5; margin-top: 4px; cursor: pointer;">
              <input type="checkbox" id="f-date-none" onchange="window.inventoryManager.onNoDateToggled('f-test-date')"> None (No Sticker — Overdue)
            </label>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">DATE ASSIGNED</label>
            <input type="date" id="f-date-assigned" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STATUS</label>
            <select id="f-status" class="form-control" onchange="window.inventoryManager.onStatusChanged()">
              <option value="On Shelf" selected>On Shelf (Helena Stock)</option>
              <option value="Assigned">Assigned (To Crew)</option>
              <option value="In Testing">In Testing</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LOCATION</label>
            <input type="text" id="f-location" class="form-control" value="Helena" oninput="window.inventoryManager.updatePreview()">
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ASSIGNED TO / CREW LEAD</label>
            <input type="text" id="f-assigned-to" list="new-item-employees-datalist" class="form-control" value="On Shelf" oninput="window.inventoryManager.onAssignedToChanged()">
          </div>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">NOTES</label>
          <input type="text" id="f-notes" class="form-control" placeholder="Optional notes...">
        </div>
      `;
    } else if (cat === 'fire_extinguishers') {
      iconEl.textContent = '🧯';
      titleEl.textContent = 'Add Fire Extinguisher (Vehicle / Job Shack)';
      fieldsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">VEHICLE / EQUIPMENT # *</label>
            <input type="text" id="f-item-num" class="form-control" placeholder="e.g., 2108, X104" required oninput="window.inventoryManager.onItemNumChanged()">
            <div id="f-item-num-feedback" style="font-size: 11px; margin-top: 3px; min-height: 14px;"></div>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">SIZE *</label>
            <select id="f-size" class="form-control">
              <option value="5 lb ABC">5 lb ABC</option>
              <option value="10 lb ABC" selected>10 lb ABC</option>
              <option value="20 lb ABC">20 lb ABC</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">TEST DATE * (1-YR CYCLE)</label>
            <input type="date" id="f-test-date" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
            <label style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: #fca5a5; margin-top: 4px; cursor: pointer;">
              <input type="checkbox" id="f-date-none" onchange="window.inventoryManager.onNoDateToggled('f-test-date')"> None (No Sticker — Overdue)
            </label>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">DATE VERIFIED</label>
            <input type="date" id="f-date-assigned" class="form-control" value="${todayIso}" onchange="window.inventoryManager.updatePreview()">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STATUS</label>
            <select id="f-status" class="form-control" onchange="window.inventoryManager.onStatusChanged()">
              <option value="In Service" selected>In Service (Good)</option>
              <option value="Needs Replacement">Needs Replacement</option>
              <option value="Missing">Missing</option>
              <option value="On Shelf">On Shelf (Helena Stock)</option>
            </select>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LOCATION</label>
            <input type="text" id="f-location" class="form-control" value="Helena" oninput="window.inventoryManager.updatePreview()">
          </div>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ASSIGNED TO / LAST REPORTED FOREMAN</label>
          <input type="text" id="f-assigned-to" list="new-item-employees-datalist" class="form-control" value="" placeholder="Foreman name or On Shelf" oninput="window.inventoryManager.onAssignedToChanged()">
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">NOTES</label>
          <input type="text" id="f-notes" class="form-control" placeholder="Optional notes...">
        </div>
      `;
    } else if (cat === 'first_aid_kits') {
      iconEl.textContent = '🩹';
      titleEl.textContent = 'Add First Aid Kit (Vehicle / Job Shack)';
      fieldsHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">VEHICLE / EQUIPMENT # *</label>
            <input type="text" id="f-item-num" class="form-control" placeholder="e.g., 2108, X104" required oninput="window.inventoryManager.onItemNumChanged()">
            <div id="f-item-num-feedback" style="font-size: 11px; margin-top: 3px; min-height: 14px;"></div>
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">STATUS</label>
            <select id="f-status" class="form-control">
              <option value="Stocked / OK" selected>Stocked / OK</option>
              <option value="Needs Restock">Needs Restock</option>
              <option value="Needs Replacement">Needs Replacement</option>
              <option value="Missing">Missing</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">DATE VERIFIED</label>
            <input type="date" id="f-date-assigned" class="form-control" value="${todayIso}">
          </div>
          <div>
            <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">LOCATION</label>
            <input type="text" id="f-location" class="form-control" value="Helena">
          </div>
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">ASSIGNED TO / LAST REPORTED FOREMAN</label>
          <input type="text" id="f-assigned-to" list="new-item-employees-datalist" class="form-control" value="" placeholder="Foreman name" oninput="window.inventoryManager.onAssignedToChanged()">
        </div>

        <div style="margin-bottom: 12px;">
          <label style="display: block; font-size: 11.5px; font-weight: 700; margin-bottom: 4px;">NOTES</label>
          <input type="text" id="f-notes" class="form-control" placeholder="Optional notes...">
        </div>
      `;
    }

    container.innerHTML = fieldsHtml + empDatalistHtml;
    this.updatePreview();
  }

  normalizeEquipmentIdentifier(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .trim()
      .toUpperCase()
      .replace(/[\s\u00A0]+/g, '')
      .replace(/[–—]/g, '-');
  }

  checkDuplicate(cat, itemNum, eslId = '', excludeRowIdx = null) {
    const table = this.db.getTable(cat);
    if (!table || !table.rows || !itemNum) return null;

    const normNum = this.normalizeEquipmentIdentifier(itemNum);
    const normEsl = this.normalizeEquipmentIdentifier(eslId);
    const isNumOnly = /^\d+$/.test(normNum);
    const parsedCleanNum = isNumOnly ? parseInt(normNum, 10) : null;

    const firstHeader = (table.headers && table.headers[0]) || 'Item #';

    for (const r of table.rows) {
      if (excludeRowIdx && r._rowIdx === excludeRowIdx) continue;
      const rNumRaw = r[firstHeader] || r['Vehicle / Equipment #'] || r['Item #'] || r['HV Tester'] || r['HVT #'] || r['HVT'] || r['Phasing Set'] || r['PS #'] || r['AED'] || r['AED #'] || r['Glove'] || r['Sleeve'] || r['Blanket'] || r['MACK'] || r['Serial #'] || r['Hot Stick'] || r['Ground #'] || '';
      const normRNum = this.normalizeEquipmentIdentifier(rNumRaw);
      const rEsl = String(r['ESL ID'] || '').trim();

      const matchNum = normNum && normRNum && (normRNum === normNum || (isNumOnly && /^\d+$/.test(normRNum) && parseInt(normRNum, 10) === parsedCleanNum));
      if (matchNum) {
        return { field: 'itemNum', value: rNumRaw || itemNum, existingRow: r };
      }
      if (normEsl && rEsl && this.normalizeEquipmentIdentifier(rEsl) === normEsl) {
        return { field: 'eslId', value: rEsl, existingRow: r };
      }
    }
    return null;
  }

  onItemNumChanged() {
    const cat = document.getElementById('new-item-category')?.value;
    if (!cat) return;
    const itemNumInput = document.getElementById('f-item-num');
    const eslInput = document.getElementById('f-esl-id');
    const itemNum = (itemNumInput?.value || '').trim();
    const eslId = (eslInput?.value || '').trim();
    const feedback = document.getElementById('f-item-num-feedback');
    const submitBtn = document.getElementById('new-item-submit-btn');

    if (!itemNum) {
      if (feedback) feedback.innerHTML = '';
      if (itemNumInput) {
        itemNumInput.style.borderColor = 'var(--border-color)';
        itemNumInput.style.boxShadow = 'none';
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.style.opacity = '1';
        submitBtn.style.cursor = 'pointer';
        submitBtn.title = '';
      }
      this.updatePreview();
      return;
    }

    const dup = this.checkDuplicate(cat, itemNum, eslId);
    if (dup) {
      const assigned = dup.existingRow['Assigned To'] || 'Unassigned';
      const status = dup.existingRow['Status'] || 'In Inventory';
      const loc = dup.existingRow['Location'] || 'Helena';
      const existVal = dup.value || itemNum;
      if (feedback) {
        feedback.innerHTML = `
          <div style="background: rgba(239, 68, 68, 0.15); border: 1px solid #ef4444; border-radius: 6px; padding: 6px 10px; margin-top: 5px; color: #fca5a5; font-size: 11.5px; line-height: 1.45;">
            <div style="font-weight: 800; color: #f87171; display: flex; align-items: center; gap: 5px;">
              <span>⛔</span> IDENTIFYING NUMBER ALREADY IN USE
            </div>
            <div style="margin-top: 2px;">
              Item <strong>#${this.escapeHtml(existVal)}</strong> is already in inventory: <strong>${this.escapeHtml(status)}</strong> • <strong>${this.escapeHtml(assigned)}</strong> • 📍 ${this.escapeHtml(loc)}
            </div>
            <div style="color: #cbd5e1; font-size: 11px; margin-top: 2px;">
              Identifying numbers must be unique and can only be used once. Please enter a different number.
            </div>
          </div>
        `;
      }
      if (itemNumInput) {
        itemNumInput.style.borderColor = '#ef4444';
        itemNumInput.style.boxShadow = '0 0 0 3px rgba(239, 68, 68, 0.25)';
      }
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.style.opacity = '0.5';
        submitBtn.style.cursor = 'not-allowed';
        submitBtn.title = `Item #${itemNum} is already in use by ${assigned}`;
      }
    } else {
      if (feedback) {
        feedback.innerHTML = `<span style="color: #10b981; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; margin-top: 4px;">✓ Item #${this.escapeHtml(itemNum)} is available and unique</span>`;
      }
      if (itemNumInput) {
        itemNumInput.style.borderColor = '#10b981';
        itemNumInput.style.boxShadow = 'none';
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.style.opacity = '1';
        submitBtn.style.cursor = 'pointer';
        submitBtn.title = '';
      }
    }

    this.updatePreview();
  }

  onOriginReasonChanged() {
    const originVal = document.getElementById('new-item-origin-reason') ? document.getElementById('new-item-origin-reason').value : 'New Purchase';
    const notesInput = document.getElementById('f-notes');
    if (notesInput) {
      if (originVal === 'Made From Failed Pairs') {
        notesInput.placeholder = 'Optional details (e.g., Paired from glove #1024)...';
      } else if (originVal === 'Lost Item Found') {
        notesInput.placeholder = 'Optional details (e.g., Found in truck #4 / Bozeman dock)...';
      } else if (originVal === 'Not New') {
        notesInput.placeholder = 'Optional details (e.g., Existing ground set, transferred, re-entered)...';
      } else {
        notesInput.placeholder = 'Optional notes (e.g., PO #, Visual)... "New" is automatically included';
      }
    }
    this.updatePreview();
  }

  onGroundTypeChanged() {
    const typeVal = document.getElementById('f-type') ? document.getElementById('f-type').value : 'OH';
    const sizeGroup = document.getElementById('group-ground-size');
    const kvGroup = document.getElementById('group-ground-kv');
    const lengthInput = document.getElementById('f-length');
    if (typeVal === 'OH') {
      if (sizeGroup) sizeGroup.style.display = 'block';
      if (kvGroup) kvGroup.style.display = 'none';
      if (lengthInput && lengthInput.value === "6'") lengthInput.value = "6 ft";
    } else if (typeVal === 'UG') {
      if (sizeGroup) sizeGroup.style.display = 'none';
      if (kvGroup) kvGroup.style.display = 'block';
      if (lengthInput) lengthInput.value = "6 ft";
    }
    this.updatePreview();
  }

  onStatusChanged() {
    const statusVal = (document.getElementById('f-status').value || '').trim();
    const locInput = document.getElementById('f-location');
    const assignedInput = document.getElementById('f-assigned-to');

    if (!locInput || !assignedInput) return;

    if (statusVal === 'On Shelf' || statusVal === 'In Stock') {
      locInput.value = 'Helena';
      assignedInput.value = 'On Shelf';
    } else if (statusVal === 'Ready For Delivery') {
      locInput.value = "Cody's Truck";
      assignedInput.value = 'Packed For Delivery';
    } else if (statusVal === 'Ready For Test') {
      locInput.value = "Cody's Truck";
      assignedInput.value = 'Packed For Testing';
    } else if (statusVal === 'In Testing') {
      locInput.value = 'Arnett / JM Test';
      assignedInput.value = 'In Testing';
    } else if (statusVal === 'Assigned') {
      if (assignedInput.value === 'On Shelf' || assignedInput.value === 'Packed For Delivery' || assignedInput.value === 'In Testing') {
        assignedInput.value = '';
      }
    }
    const pickedForGroup = document.getElementById('picked-for-group');
    if (pickedForGroup) {
      pickedForGroup.style.display = (statusVal === 'Ready For Delivery') ? 'block' : 'none';
    }
    this.updatePreview();
  }

  onAssignedToChanged() {
    const assignedInput = document.getElementById('f-assigned-to');
    const assignedVal = (assignedInput ? assignedInput.value : '').trim();
    const locInput = document.getElementById('f-location');
    const statusSelect = document.getElementById('f-status');

    if (!assignedVal || assignedVal.toLowerCase() === 'on shelf' || assignedVal.toLowerCase() === 'in stock') {
      if (locInput) locInput.value = 'Helena';
      if (statusSelect) statusSelect.value = 'On Shelf';
    } else if (assignedVal.toLowerCase() === 'in testing') {
      if (locInput) locInput.value = 'Arnett / JM Test';
      if (statusSelect) statusSelect.value = 'In Testing';
    } else if (assignedVal.toLowerCase() === 'packed for delivery') {
      if (locInput) locInput.value = "Cody's Truck";
      if (statusSelect) statusSelect.value = 'Ready For Delivery';
    } else {
      // An employee name was selected or typed
      const empTable = this.db.getTable('employees');
      if (empTable && empTable.rows) {
        const match = empTable.rows.find(r => {
          const name = String(r['Name'] || r['Employee'] || r['Employee Name'] || Object.values(r)[0] || '').trim().toLowerCase();
          return name === assignedVal.toLowerCase();
        });
        if (match) {
          const rawLoc = String(match['Location'] || '').trim();
          const cleanLoc = rawLoc.replace(/\s*\([^)]*\)/g, '').trim();
          if (locInput && cleanLoc) {
            locInput.value = cleanLoc;
          }
        }
      }
      if (statusSelect && (statusSelect.value === 'On Shelf' || !statusSelect.value)) {
        statusSelect.value = 'Assigned';
      }
    }
    const pickedForGroup = document.getElementById('picked-for-group');
    if (pickedForGroup) {
      const isPacked = assignedVal.toLowerCase() === 'packed for delivery' || (statusSelect && statusSelect.value === 'Ready For Delivery');
      pickedForGroup.style.display = isPacked ? 'block' : 'none';
    }
    this.updatePreview();
  }

  onNoDateToggled(inputId) {
    const cb = document.getElementById('f-date-none');
    const inp = document.getElementById(inputId);
    if (cb && inp) {
      if (cb.checked) {
        inp.value = '';
        inp.disabled = true;
        inp.style.opacity = '0.5';
      } else {
        inp.disabled = false;
        inp.style.opacity = '1';
      }
    }
    this.updatePreview();
  }

  updatePreview() {
    const cat = document.getElementById('new-item-category') ? document.getElementById('new-item-category').value : 'gloves';
    const previewEl = document.getElementById('new-item-preview-change-out');
    if (!previewEl) return;

    const assignedTo = document.getElementById('f-assigned-to') ? document.getElementById('f-assigned-to').value : '';
    const location = document.getElementById('f-location') ? document.getElementById('f-location').value : '';
    const dateAssigned = document.getElementById('f-date-assigned') ? document.getElementById('f-date-assigned').value : '';
    const isNoDate = Boolean(document.getElementById('f-date-none')?.checked);
    const isCalCat = (cat === 'hv_testers' || cat === 'phasing_sets');
    const testDate = (!isCalCat && isNoDate) ? 'None' : (document.getElementById('f-test-date') ? document.getElementById('f-test-date').value : '');
    const calDate = (isCalCat && isNoDate) ? 'None' : (document.getElementById('f-cal-date') ? document.getElementById('f-cal-date').value : '');
    const padExp = document.getElementById('f-pad-exp') ? document.getElementById('f-pad-exp').value : '';
    const batExp = document.getElementById('f-bat-exp') ? document.getElementById('f-bat-exp').value : '';

    const chgOut = this.calculateChangeOutDate(dateAssigned, location, assignedTo, cat, {
      testDate: testDate,
      calibrationDate: calDate,
      padExpiration: padExp,
      batteryExpiration: batExp
    });

    previewEl.textContent = chgOut === 'OVERDUE' ? '⚠️ OVERDUE (No Test/Cal Sticker)' : (chgOut || '—');
  }

  async submitNewItem() {
    const cat = document.getElementById('new-item-category').value;
    const itemNumInput = document.getElementById('f-item-num');
    const itemNum = itemNumInput ? itemNumInput.value.trim() : '';

    if (!itemNum) {
      alert('Please enter an Item # or Serial #.');
      if (itemNumInput) itemNumInput.focus();
      return;
    }

    const table = this.db.getTable(cat);

    // Hard Fail-Safe: Strictly block duplicate item numbers
    const dup = this.checkDuplicate(cat, itemNum, document.getElementById('f-esl-id')?.value);
    if (dup) {
      const assigned = dup.existingRow['Assigned To'] || 'Unassigned';
      const status = dup.existingRow['Status'] || 'In Inventory';
      const loc = dup.existingRow['Location'] || 'Helena';
      alert(`⛔ Duplicate Error: Item #${itemNum} already exists in ${table ? table.name : cat}!\n\nCurrent Record:\n• Status: ${status}\n• Assigned To: ${assigned}\n• Location: ${loc}\n\nEquipment identifying numbers must be unique and can only be used once.`);
      if (itemNumInput) {
        itemNumInput.focus();
        itemNumInput.select();
      }
      return;
    }

    const assignedTo = document.getElementById('f-assigned-to') ? document.getElementById('f-assigned-to').value.trim() : 'On Shelf';
    let location = document.getElementById('f-location') ? document.getElementById('f-location').value.trim() : 'Helena';
    let status = document.getElementById('f-status') ? document.getElementById('f-status').value.trim() : 'On Shelf';
    
    // Auto-reconcile location and status if an employee was assigned
    const isSpecialAssigned = ['on shelf', 'in stock', 'in testing', 'packed for delivery', 'ready for delivery', ''].includes(assignedTo.toLowerCase());
    if (assignedTo && !isSpecialAssigned) {
      if (!status || status === 'On Shelf') {
        status = 'Assigned';
      }
      if (!location || location === 'Helena') {
        const empTable = this.db.getTable('employees');
        if (empTable && empTable.rows) {
          const match = empTable.rows.find(r => {
            const name = String(r['Name'] || r['Employee'] || r['Employee Name'] || Object.values(r)[0] || '').trim().toLowerCase();
            return name === assignedTo.toLowerCase();
          });
          if (match) {
            const cleanLoc = String(match['Location'] || '').replace(/\s*\([^)]*\)/g, '').trim();
            if (cleanLoc) location = cleanLoc;
          }
        }
      }
    }

    const isNoDate = Boolean(document.getElementById('f-date-none')?.checked);
    const isCalCat = (cat === 'hv_testers' || cat === 'phasing_sets');
    const rawTestDate = (!isCalCat && isNoDate) ? 'None' : (document.getElementById('f-test-date') ? document.getElementById('f-test-date').value : '');
    const rawDateAssigned = document.getElementById('f-date-assigned') ? document.getElementById('f-date-assigned').value : '';
    const rawCalDate = (isCalCat && isNoDate) ? 'None' : (document.getElementById('f-cal-date') ? document.getElementById('f-cal-date').value : '');
    const rawPadExp = document.getElementById('f-pad-exp') ? document.getElementById('f-pad-exp').value : '';
    const rawBatExp = document.getElementById('f-bat-exp') ? document.getElementById('f-bat-exp').value : '';

    // Process Origin Reason and Notes:
    // If Origin Reason is 'New Purchase', populate or prefix 'New' in Notes column.
    const originReason = document.getElementById('new-item-origin-reason') ? document.getElementById('new-item-origin-reason').value.trim() : 'New Purchase';
    const userNotes = document.getElementById('f-notes') ? document.getElementById('f-notes').value.trim() : '';
    let notes = userNotes;
    if (originReason === 'New Purchase') {
      if (!userNotes) {
        notes = 'New';
      } else if (!/\bnew\b/i.test(userNotes)) {
        notes = `New, ${userNotes}`;
      }
    }

    const formatToMdY = (dStr) => {
      if (!dStr) return '';
      if (this.isMissingTestDate(dStr)) return 'None';
      if (dStr.includes('/')) return dStr;
      const parts = dStr.split('-');
      if (parts.length === 3) return `${parts[1]}/${parts[2]}/${parts[0]}`;
      return dStr;
    };

    const testDate = formatToMdY(rawTestDate);
    const dateAssigned = formatToMdY(rawDateAssigned);
    const calDate = formatToMdY(rawCalDate);
    const padExp = formatToMdY(rawPadExp);
    const batExp = formatToMdY(rawBatExp);

    const changeOutDate = this.calculateChangeOutDate(rawDateAssigned || rawTestDate || rawCalDate || rawPadExp, location, assignedTo, cat, {
      testDate: rawTestDate,
      calibrationDate: rawCalDate,
      padExpiration: rawPadExp,
      batteryExpiration: rawBatExp
    });

    let newRow = {};

    let stagedPickedForSync = null;

    if (cat === 'gloves' || cat === 'sleeves') {
      const isGlove = cat === 'gloves';
      const itemHeader = isGlove ? 'Glove' : 'Sleeve';
      const eslId = document.getElementById('f-esl-id') ? document.getElementById('f-esl-id').value.trim() : '';
      const size = document.getElementById('f-size') ? document.getElementById('f-size').value : (isGlove ? '10' : '20');
      const itemClass = document.getElementById('f-class') ? document.getElementById('f-class').value : '2';

      let finalStatus = status;
      let finalAssignedTo = assignedTo;
      let finalLocation = location;
      let pickedForVal = '';

      const isReadyDelivery = finalStatus === 'Ready For Delivery' || finalAssignedTo.toLowerCase() === 'packed for delivery';
      const rawPickedInput = document.getElementById('f-picked-for') ? document.getElementById('f-picked-for').value.trim() : '';
      if (isReadyDelivery && rawPickedInput) {
        let canonicalEmp = rawPickedInput.replace(/\s+picked\s+on\s+.*$/i, '').trim();
        let destLoc = '';
        if (window.employeeResolver && typeof window.employeeResolver.resolve === 'function') {
          const res = window.employeeResolver.resolve(canonicalEmp);
          if (res && res.match && !res.isStatus && res.employeeName) {
            canonicalEmp = res.employeeName;
            if (res.location) destLoc = res.location;
          }
        }
        const empTable = this.db.getTable('employees');
        if (empTable && Array.isArray(empTable.rows)) {
          const empMatch = empTable.rows.find(e => {
            const n = String(e['Employee Name'] || e['Name'] || Object.values(e)[0] || '').trim();
            if (!n) return false;
            if (n.toLowerCase() === canonicalEmp.toLowerCase()) return true;
            return window.employeeResolver && typeof window.employeeResolver.areSameEmployee === 'function' && window.employeeResolver.areSameEmployee(n, canonicalEmp);
          });
          if (empMatch) {
            canonicalEmp = String(empMatch['Employee Name'] || empMatch['Name'] || canonicalEmp).trim();
            const rawLoc = String(empMatch['Location'] || '').trim();
            if (rawLoc) {
              destLoc = (window.getPhysicalLocation ? window.getPhysicalLocation(rawLoc) : rawLoc.replace(/\s*\([^)]*\)\s*/g, '').trim()) || destLoc;
            }
          }
        }
        if (!destLoc) destLoc = 'Helena';

        // Location rubber class compliance check
        if (window.ppeTrackingEngine && typeof window.ppeTrackingEngine.getLocationRubberClassApproval === 'function') {
          const locApproval = window.ppeTrackingEngine.getLocationRubberClassApproval(destLoc);
          if (!window.ppeTrackingEngine.isItemClassApprovedForLocation(itemClass, locApproval)) {
            const confirmMsg = `⚠️ LOCATION COMPLIANCE WARNING:\n\n` +
              `Location "${destLoc}" is approved for ${locApproval} rubber PPE.\n` +
              `Item #${itemNum} is Class ${itemClass}.\n\n` +
              `Packing this item for ${canonicalEmp} violates location rubber PPE approval standards.\n\n` +
              `Do you want to override and pack for delivery anyway?`;
            if (!confirm(confirmMsg)) {
              return;
            }
          }
        }

        const today = new Date();
        const pickDateIso = (rawDateAssigned && /^\d{4}-\d{2}-\d{2}$/.test(rawDateAssigned))
          ? rawDateAssigned
          : `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        pickedForVal = `${canonicalEmp} Picked On ${pickDateIso}`;
        finalStatus = 'Ready For Delivery';
        finalAssignedTo = 'Packed For Delivery';
        finalLocation = "Cody's Truck";
        stagedPickedForSync = {
          sheetKey: cat,
          itemIdentifier: itemNum,
          empName: canonicalEmp,
          dateIso: pickDateIso,
          empDestLoc: destLoc
        };
      }

      newRow = {
        [itemHeader]: itemNum,
        'Item #': itemNum,
        'ESL ID': eslId,
        'Size': size,
        'Class': itemClass,
        'Test Date': testDate,
        'Date Assigned': dateAssigned,
        'Location': finalLocation,
        'Status': finalStatus,
        'Assigned To': finalAssignedTo,
        'Change Out Date': changeOutDate,
        'Picked For': pickedForVal,
        'Notes': notes
      };
    } else if (cat === 'blankets') {
      const bType = document.getElementById('f-type') ? document.getElementById('f-type').value : 'Regular';
      const bClass = document.getElementById('f-class') ? document.getElementById('f-class').value : '4';

      newRow = {
        'Blanket': itemNum,
        'Item #': itemNum,
        'Type': bType,
        'Class': bClass,
        'Test Date': testDate,
        'Date Assigned': dateAssigned || testDate,
        'Location': location,
        'Status': status,
        'Assigned To': assignedTo,
        'Change Out Date': changeOutDate,
        'Picked For': '',
        'Notes': notes
      };
    } else if (cat === 'macks') {
      const kv = document.getElementById('f-kv') ? document.getElementById('f-kv').value.trim() : '15KV';
      const size = document.getElementById('f-size') ? document.getElementById('f-size').value.trim() : '1/0';
      const len = document.getElementById('f-length') ? document.getElementById('f-length').value.trim() : '8 ft';

      newRow = {
        'MACK': itemNum,
        'Item #': itemNum,
        'ESL ID': itemNum,
        'KV': kv,
        'Size': size,
        'Length': len,
        'Test Date': testDate,
        'Date Assigned': dateAssigned || testDate,
        'Location': location,
        'Status': status,
        'Assigned To': assignedTo,
        'Change Out Date': changeOutDate,
        'Picked For': '',
        'Notes': notes
      };
    } else if (cat === 'hv_testers' || cat === 'phasing_sets') {
      const isHV = cat === 'hv_testers';
      const model = document.getElementById('f-model') ? document.getElementById('f-model').value : 'Chance';
      const kv = document.getElementById('f-kv') ? document.getElementById('f-kv').value.trim() : '69';
      const serial = document.getElementById('f-serial-num') ? document.getElementById('f-serial-num').value.trim() : '';

      newRow = {
        [isHV ? 'HV Tester' : 'Phasing Set']: itemNum,
        'Item #': itemNum,
        [isHV ? 'HVT #' : 'PS #']: itemNum,
        [isHV ? 'HVT' : 'PS']: itemNum,
        'Model': model,
        'KV': kv,
        'Serial #': serial,
        'Calibration Date': calDate,
        'Date Assigned': dateAssigned || calDate,
        'Location': location,
        'Status': status,
        'Assigned To': assignedTo,
        'Change Out Date': changeOutDate,
        'Picked For': '',
        'Notes': notes
      };
    } else if (cat === 'aed') {
      const model = document.getElementById('f-model') ? document.getElementById('f-model').value.trim() : 'Zoll AED Plus';

      newRow = {
        'AED': itemNum,
        'AED #': itemNum,
        'Item #': itemNum,
        'Model': model,
        'Serial #': '',
        'Pad Expiration': padExp,
        'Date Assigned': dateAssigned,
        'Location': location,
        'Status': status,
        'Assigned To': assignedTo,
        'Battery Expiration': batExp,
        'Picked For': '',
        'Notes': notes
      };
    } else if (cat === 'grounds') {
      const gType = document.getElementById('f-type') ? document.getElementById('f-type').value : 'OH';
      const size = (gType === 'OH' && document.getElementById('f-size')) ? document.getElementById('f-size').value : '';
      const kv = (gType === 'UG' && document.getElementById('f-kv')) ? document.getElementById('f-kv').value : '';
      const len = document.getElementById('f-length') ? document.getElementById('f-length').value.trim() : '6 ft';

      newRow = {
        'Serial #': itemNum,
        'Ground #': itemNum,
        'Item #': itemNum,
        'Type': gType,
        'Type (OH/UG)': gType,
        'Size': size,
        'KV': kv,
        'Length': len,
        'Test Date': testDate,
        'Date Assigned': dateAssigned || testDate,
        'Location': location,
        'Status': status,
        'Assigned To': assignedTo,
        'Change Out Date': changeOutDate,
        'Picked For': '',
        'Notes': notes
      };
    } else if (cat === 'hot_sticks') {
      const hType = document.getElementById('f-type') ? document.getElementById('f-type').value : 'Telescopic';
      const len = document.getElementById('f-length') ? document.getElementById('f-length').value.trim() : '8 ft';

      newRow = {
        'Hot Stick': itemNum,
        'Hot Stick #': itemNum,
        'Item #': itemNum,
        'Type': hType,
        'Length': len,
        'Test Date': testDate,
        'Date Assigned': dateAssigned || testDate,
        'Location': location,
        'Status': status,
        'Assigned To': assignedTo,
        'Change Out Date': changeOutDate,
        'Picked For': '',
        'Notes': notes
      };
    } else if (cat === 'fire_extinguishers') {
      const fSize = document.getElementById('f-size') ? document.getElementById('f-size').value : '10 lb ABC';
      newRow = {
        'Vehicle / Equipment #': itemNum,
        'Item #': itemNum,
        'Size': fSize,
        'Test Date': testDate,
        'Date Verified': dateAssigned || testDate,
        'Location': location,
        'Status': status,
        'Assigned To': assignedTo,
        'Job #': '',
        'Change Out Date': changeOutDate,
        'Notes': notes
      };
    } else if (cat === 'first_aid_kits') {
      newRow = {
        'Vehicle / Equipment #': itemNum,
        'Item #': itemNum,
        'Status': status || 'Stocked / OK',
        'Date Verified': dateAssigned,
        'Location': location,
        'Assigned To': assignedTo,
        'Job #': '',
        'Notes': notes
      };
    }

    // Ensure table.headers[0] is explicitly populated on newRow so column 0 is never blank in rawGrid or view
    if (table && table.headers && table.headers.length > 0) {
      newRow[table.headers[0]] = itemNum;
    }

    // Add row to LocalDatabase with originReason for history tracking
    await this.db.addRow(cat, newRow, originReason);

    // If added as Ready For Delivery for an employee, sync to Swaps, Trip Planner Picked Swaps, Calendar & Accomplishments
    if (stagedPickedForSync && window.ppeTrackingEngine && typeof window.ppeTrackingEngine.syncStagedPackedForDeliveryItem === 'function') {
      try {
        await window.ppeTrackingEngine.syncStagedPackedForDeliveryItem({
          ...stagedPickedForSync,
          targetRow: newRow,
          skipToast: true
        });
      } catch (err) {
        console.warn('Add New Item Packed For Delivery sync note:', err);
      }
    }

    this.closeModal();

    // Switch to added sheet tab and refresh grid (clears filter so full list is visible with new item at the top)
    if (window.sheetNavigator) {
      window.sheetNavigator.currentSheetKey = cat;
      const searchInput = document.getElementById('sheet-search-input');
      if (searchInput) {
        searchInput.value = '';
        window.sheetNavigator.searchTerm = '';
      }
      window.sheetNavigator.renderTabsBar();
      window.sheetNavigator.renderCurrentSheet();
    }

    // Show toast
    if (stagedPickedForSync) {
      this.showToast(`🚚 Added Item #${itemNum} Packed For Delivery for ${stagedPickedForSync.empName} — synced to Swaps, Trip Planner & Accomplishments!`);
    } else {
      this.showToast(`✅ Successfully added Item #${itemNum} to ${table ? table.name : cat}!`);
    }
  }

  /**
   * Prompts user for confirmation and deletes an item from active inventory
   */
  async promptDeleteItem(itemNum, cat) {
    if (!itemNum || !cat) return;
    const table = this.db.getTable(cat);
    const sheetName = table ? table.name : cat;

    if (!confirm(`Are you sure you want to permanently delete Item #${itemNum} from ${sheetName}?\n\nThis will remove the item from the active inventory list.`)) {
      return;
    }

    const success = await this.db.deleteRow(cat, itemNum);
    if (success) {
      if (window.itemStatsEngine) window.itemStatsEngine.closeDossierModal();
      if (window.sheetNavigator) {
        window.sheetNavigator.renderCurrentSheet();
      }
      this.showToast(`🗑️ Permanently deleted Item #${itemNum} from ${sheetName}.`);
    } else {
      alert(`Could not find Item #${itemNum} in ${sheetName} to delete.`);
    }
  }

  showToast(msg) {
    const existing = document.getElementById('app-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'app-toast';
    toast.style.cssText = `
      position: fixed;
      bottom: 24px;
      right: 24px;
      background: #1e293b;
      color: #f8fafc;
      padding: 12px 20px;
      border-radius: 8px;
      border: 1px solid #38bdf8;
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5);
      font-size: 13.5px;
      font-weight: 600;
      z-index: 10000;
      animation: slideUp 0.25s ease-out;
    `;
    toast.textContent = msg;
    document.body.appendChild(toast);

    setTimeout(() => {
      if (toast) {
        if (typeof toast.remove === 'function') toast.remove();
        else if (toast.parentNode) toast.parentNode.removeChild(toast);
      }
    }, 4000);
  }

  /**
   * Recalculates all Change Out Dates in the specified equipment table
   */
  async recalculateAllChangeOutDates(tableKey = null) {
    const targetKeys = tableKey ? [tableKey] : ['gloves', 'sleeves', 'blankets', 'macks', 'hv_testers', 'phasing_sets', 'grounds', 'hot_sticks', 'fire_extinguishers'];
    let fixedCount = 0;

    targetKeys.forEach(tKey => {
      const table = this.db.getTable(tKey);
      if (!table || !table.rows) return;

      table.rows.forEach((row, rIdx) => {
        const dateAssigned = row['Date Assigned'] || row['Test Date'] || row['Calibration Date'];
        const location = row['Location'];
        const assignedTo = row['Assigned To'];
        const currentChangeOut = row['Change Out Date'] || row['Pad Expiration'];
        const hasMissingSticker = this.isMissingTestDate(row['Test Date']) || this.isMissingTestDate(row['Calibration Date']);

        if (!dateAssigned && !hasMissingSticker) return;

        const correct = this.calculateChangeOutDate(dateAssigned, location, assignedTo, tKey, {
          testDate: row['Test Date'],
          calibrationDate: row['Calibration Date'],
          padExpiration: row['Pad Expiration'],
          batteryExpiration: row['Battery Expiration']
        });

        if (correct && String(correct) !== String(currentChangeOut || '')) {
          row['Change Out Date'] = correct;
          fixedCount++;

          // Queue mutation
          const sheetRow = rIdx + 2;
          const colIdx = (table.headers || []).indexOf('Change Out Date') + 1;
          if (colIdx > 0) {
            this.db.queueMutation({
              action: 'UPDATE_CELL',
              sheetName: table.name,
              row: sheetRow,
              col: colIdx,
              header: 'Change Out Date',
              oldValue: currentChangeOut,
              value: correct
            });
          }
        }
      });
    });

    if (window.sheetNavigator) {
      window.sheetNavigator.renderCurrentSheet();
    }

    this.showToast(`Fixed ${fixedCount} Change Out Date(s) across inventory.`);
    return fixedCount;
  }

  /**
   * Reconciles active inventory sheets against their History tables.
   * Detects items whose latest history event shows they were returned, sent to testing, on shelf,
   * lost, or reassigned (with a newer date than the active row), and automatically fixes the active
   * inventory row to match true reality.
   */
  async reconcileInventoryWithHistory(tableKey = null, silent = false) {
    try {
      console.log('🔄 reconcileInventoryWithHistory started with tableKey:', tableKey);

      const categories = [
        { key: 'gloves', histKey: 'gloves_history', name: 'Gloves', label: 'Rubber Gloves' },
        { key: 'sleeves', histKey: 'sleeves_history', name: 'Sleeves', label: 'Rubber Sleeves' },
        { key: 'blankets', histKey: 'blankets_history', name: 'Blankets', label: 'Blankets' },
        { key: 'macks', histKey: 'macks_history', name: 'MACKs', label: 'MACKs' },
        { key: 'hv_testers', histKey: 'hv_testers_history', name: 'HV Testers', label: 'HV Testers' },
        { key: 'phasing_sets', histKey: 'phasing_sets_history', name: 'Phasing Sets', label: 'Phasing Sets' },
        { key: 'aed', histKey: 'aed_history', name: 'AED', label: 'AED Units' },
        { key: 'grounds', histKey: 'grounds_history', name: 'Grounds', label: 'Grounds' },
        { key: 'hot_sticks', histKey: 'hot_sticks_history', name: 'Hot Sticks', label: 'Hot Sticks' }
      ];

      // Normalize sheet/table key to match category
      let cleanKey = String(tableKey || '').toLowerCase().trim().replace(/_swaps?$/, '').replace(/_history$/, '');
      if (cleanKey === 'glove') cleanKey = 'gloves';
      if (cleanKey === 'sleeve') cleanKey = 'sleeves';
      if (cleanKey === 'blanket') cleanKey = 'blankets';
      if (cleanKey === 'mack') cleanKey = 'macks';
      if (cleanKey === 'ground') cleanKey = 'grounds';
      if (cleanKey === 'hot_stick' || cleanKey === 'stick' || cleanKey === 'hotsticks') cleanKey = 'hot_sticks';
      if (cleanKey === 'hv' || cleanKey === 'hv_tester') cleanKey = 'hv_testers';
      if (cleanKey === 'phasing' || cleanKey === 'phasing_set') cleanKey = 'phasing_sets';

      let targetCategories = cleanKey && cleanKey !== 'all' && cleanKey !== 'employees' && cleanKey !== 'job_tracking'
        ? categories.filter(c => c.key === cleanKey || c.name.toLowerCase() === cleanKey)
        : categories;

      if (!targetCategories || targetCategories.length === 0) {
        targetCategories = categories;
      }

      const reconciledItems = [];

      const getItemIdentifier = (r, headers) => {
        if (!r) return '';
        const keys = ['Item #', 'Item#', 'Item', 'Items', 'Glove', 'Glove #', 'Sleeve', 'Sleeve #', 'Blanket', 'Blanket #', 'MACK', 'MACK #', 'Serial #', 'Serial', 'Tag #', 'ESL ID', 'ESLID'];
        for (const k of keys) {
          if (r[k] !== undefined && r[k] !== null && String(r[k]).trim() !== '') {
            return String(r[k]).trim();
          }
        }
        for (const k in r) {
          if (/item|glove|sleeve|blanket|mack|serial|tag/i.test(k) && r[k] !== undefined && r[k] !== null && String(r[k]).trim() !== '') {
            return String(r[k]).trim();
          }
        }
        if (headers && headers.length > 1 && r[headers[1]] !== undefined && String(r[headers[1]]).trim() !== '') {
          return String(r[headers[1]]).trim();
        }
        if (headers && headers.length > 0 && r[headers[0]] !== undefined && String(r[headers[0]]).trim() !== '') {
          return String(r[headers[0]]).trim();
        }
        return '';
      };

      for (const cat of targetCategories) {
        const activeTable = this.db.getTable(cat.key);
        const histTable = this.db.getTable(cat.histKey);

        if (!activeTable || !activeTable.rows || activeTable.rows.length === 0) continue;
        if (!histTable || !histTable.rows || histTable.rows.length === 0) continue;

        const histHeaders = histTable.headers || [];
        const activeHeaders = activeTable.headers || [];

        // 1. Group history rows by item number and determine latest chronological event
        const historyMap = new Map(); // normItemNum -> latestEvent
        const histItemGroups = new Map(); // normItemNum -> [row1, row2, ...]

        histTable.rows.forEach(hr => {
          const itemNum = getItemIdentifier(hr, histHeaders);
          if (!itemNum || itemNum === 'N/A' || itemNum === '—' || itemNum === '-') return;
          const normKey = itemNum.toLowerCase().trim();
          if (!histItemGroups.has(normKey)) histItemGroups.set(normKey, []);
          histItemGroups.get(normKey).push(hr);
        });

        histItemGroups.forEach((rows, normKey) => {
          // Sort chronologically (oldest to newest)
          const sorted = [...rows].sort((a, b) => {
            const rawA = a['Date Assigned'] || a['Date'] || Object.values(a)[0] || '';
            const rawB = b['Date Assigned'] || b['Date'] || Object.values(b)[0] || '';
            const dtA = this.parseDate(rawA);
            const dtB = this.parseDate(rawB);
            const tA = dtA ? dtA.getTime() : 0;
            const tB = dtB ? dtB.getTime() : 0;
            if (tA !== tB) return tA - tB;

            // Same-day lifecycle progression tie-breaker:
            // Shelf / New Purchase (2) -> Packed for Delivery (3) -> Lineman Assignment (4) -> Packed for Test (5) -> Testing (6) -> Lost (7) -> Failed/Destroyed (8)
            const getRank = (row) => {
              const a = String(row['Assigned To'] || row['Employee Name'] || row['Employee'] || '').toLowerCase().trim();
              const n = String(row['Notes'] || row['Note'] || '').toLowerCase().trim();
              if (a.includes('fail') || a.includes('destroy')) return 8;
              if (a.includes('lost')) return 7;
              if (a.includes('test') && !a.includes('packed')) return 6;
              if (a.includes('packed') && a.includes('test')) return 5;
              if (a.includes('packed') && a.includes('deliv')) return 3;
              if (a.includes('shelf') || a.includes('stock') || a.includes('stor') || a.includes('new purchase') || a.includes('brand new') || a === 'new' || (!a && n.includes('new'))) return 2;
              return 4; // Field assignment to employee
            };

            return getRank(a) - getRank(b);
          });

          // Guard: ignore rows with dates far in the future (> 30 days ahead of today) when determining the latest historical state
          const maxFutureDate = Date.now() + (30 * 86400000);
          const validDateRows = sorted.filter(r => {
            const rawD = r['Date Assigned'] || r['Date'] || Object.values(r)[0] || '';
            const d = this.parseDate(rawD);
            return !d || d.getTime() <= maxFutureDate;
          });
          const latest = validDateRows.length > 0 ? validDateRows[validDateRows.length - 1] : sorted[sorted.length - 1];
          const rawDate = latest['Date Assigned'] || latest['Date'] || Object.values(latest)[0] || '';
          const dtObj = this.parseDate(rawDate);
          let assignedTo = String(latest['Assigned To'] || latest['Employee Name'] || latest['Employee'] || '').trim();
          let loc = String(latest['Location'] || '').trim();
          const notes = String(latest['Notes'] || latest['Note'] || '').trim();

          // If assignedTo is empty or 'New' or 'Assigned' but notes explicitly specifies 'Assigned to [Name]', extract it!
          if ((!assignedTo || assignedTo.toLowerCase() === 'new' || assignedTo.toLowerCase() === 'assigned') && notes) {
            const assignMatch = notes.match(/assigned\s+to\s+([^(\n]+)/i);
            if (assignMatch && assignMatch[1]) {
              const parsedName = assignMatch[1].trim();
              if (window.employeeResolver) {
                const r = window.employeeResolver.resolve(parsedName);
                if (r.match && !r.isStatus) {
                  assignedTo = r.employeeName;
                  loc = r.location || loc;
                } else if (parsedName) {
                  assignedTo = parsedName;
                }
              } else if (parsedName) {
                assignedTo = parsedName;
              }
            }
          }

          // Resolve employee name and location through resolver to prevent raw initials or mismatched cities
          if (window.employeeResolver) {
            const res = window.employeeResolver.resolve(assignedTo);
            if (res.match && !res.isStatus) {
              assignedTo = res.employeeName;
              loc = res.location || loc;
            }
          }

          historyMap.set(normKey, {
            itemNum: getItemIdentifier(latest, histHeaders),
            dateObj: dtObj,
            dateFormatted: dtObj ? this.formatDate(dtObj) : String(rawDate).trim(),
            assignedTo: assignedTo,
            location: loc,
            notes: notes,
            allRows: sorted
          });
        });

        // 2. Compare each active inventory row against latest history state
        for (let rIdx = 0; rIdx < activeTable.rows.length; rIdx++) {
          const row = activeTable.rows[rIdx];
          const itemNum = getItemIdentifier(row, activeHeaders);
          if (!itemNum) continue;
          const normKey = itemNum.toLowerCase().trim();
          const latestHist = historyMap.get(normKey);
          if (!latestHist) continue;

          const curAssignedTo = String(row['Assigned To'] || '').trim();
          const curStatus = String(row['Status'] || '').trim();
          const curLocation = String(row['Location'] || '').trim();
          const curDateAssigned = String(row['Date Assigned'] || row['Date'] || '').trim();
          const curDateObj = this.parseDate(curDateAssigned);
          const curChangeOut = String(row['Change Out Date'] || row['Pad Expiration'] || '').trim();
          const curPickedFor = String(row['Picked For'] || '').trim();

          const histAssignedLower = latestHist.assignedTo.toLowerCase();
          const histLocLower = latestHist.location.toLowerCase();
          const curAssignedLower = curAssignedTo.toLowerCase();

          // Check if history shows an active lineman assignment vs a special status (shelf, testing, lost, etc.)
          const isSpecialHistAssign = ['on shelf', 'shelf', 'in stock', 'storage', 'in testing', 'arnett', 'jm test', 'arnett / jm test', 'packed for testing', 'packed for delivery', 'ready for delivery', 'ready for test', 'lost', 'failed rubber', 'failed', 'destroyed', 'not repairable', 'unassigned', 'n/a', 'none', 'unknown', '—', '-', ''].includes(histAssignedLower) ||
            histAssignedLower.includes('shelf') ||
            histAssignedLower.includes('new purchase') ||
            histAssignedLower.includes('brand new');
          const isHistLineman = Boolean(latestHist.assignedTo) && !isSpecialHistAssign;

          const isHistPackedDelivery = !isHistLineman && (histAssignedLower.includes('packed') && histAssignedLower.includes('deliv'));
          const isHistPackedTesting = !isHistLineman && (histAssignedLower.includes('packed') && histAssignedLower.includes('test'));
          const isHistTesting = !isHistLineman && !isHistPackedTesting && (histAssignedLower.includes('test') || histLocLower.includes('test') || histLocLower.includes('arnett') || histLocLower.includes('jm test'));
          const isHistShelf = !isHistLineman && !isHistPackedDelivery && (histAssignedLower.includes('shelf') || histAssignedLower.includes('new purchase') || histAssignedLower.includes('brand new') || histAssignedLower === 'in stock' || histAssignedLower === 'storage' || histAssignedLower === 'unassigned' || !histAssignedLower);
          const isHistLost = !isHistLineman && (histAssignedLower.includes('lost') || histLocLower.includes('lost'));
          const isHistFailed = !isHistLineman && (histAssignedLower.includes('fail') || histAssignedLower === 'not repairable');
          const isHistRetired = !isHistLineman && (histAssignedLower.includes('retir') || histAssignedLower.includes('destroy') || histLocLower.includes('destroyed'));
          const isHistReturned = !isHistLineman && (isHistTesting || isHistShelf || isHistLost || isHistFailed || isHistRetired);
          const isCurActiveEmployee = curAssignedTo && !['on shelf', 'in testing', 'packed for testing', 'packed for delivery', 'ready for delivery', 'ready for test', 'lost', 'failed rubber', 'destroyed', 'unassigned', 'n/a', '—', '-'].includes(curAssignedLower);

          // Check if history employee is a known previous/inactive employee
          const isHistPreviousEmp = isHistLineman && (
            histLocLower === 'previous employee' ||
            histLocLower.includes('previous') ||
            (window.previousEmployeesEngine && window.previousEmployeesEngine.isPreviousEmployee && window.previousEmployeesEngine.isPreviousEmployee(latestHist.assignedTo)) ||
            (window.previousEmployeeManager && window.previousEmployeeManager.isPreviousEmployee && window.previousEmployeeManager.isPreviousEmployee(latestHist.assignedTo))
          );

          // Needs reconciliation if:
          // A. History shows an active Lineman assignment that differs from active sheet (e.g. active sheet was left On Shelf)
          // B. History shows item is Packed For Delivery / Packed For Testing
          // C. Active sheet has item assigned to an employee, but history shows it was returned / sent to testing / on shelf
          // D. Latest history date is newer than active sheet date assigned
          // E. Different employee is assigned in history than on active sheet
          let needsFix = false;
          let newStatus = curStatus;
          let newAssignedTo = curAssignedTo;
          let newLocation = curLocation;
          let newDateAssigned = curDateAssigned;

          if (isHistLineman && !isHistPreviousEmp) {
            if (curAssignedLower !== histAssignedLower || curStatus.toLowerCase() !== 'assigned') {
              needsFix = true;
            }
          } else if (isHistPackedDelivery) {
            if (curAssignedLower !== 'packed for delivery' || curStatus.toLowerCase() !== 'ready for delivery') {
              needsFix = true;
            }
          } else if (isHistPackedTesting) {
            if (curAssignedLower !== 'packed for testing' || curStatus.toLowerCase() !== 'ready for test') {
              needsFix = true;
            }
          } else if (isHistShelf) {
            if (curAssignedLower !== 'on shelf' || curStatus.toLowerCase() !== 'on shelf') {
              needsFix = true;
            }
          } else if (isCurActiveEmployee && isHistReturned) {
            needsFix = true;
          } else if (latestHist.dateObj && curDateObj && latestHist.dateObj.getTime() > curDateObj.getTime() && latestHist.dateObj.getTime() <= (Date.now() + 30 * 86400000)) {
            if (curAssignedLower !== histAssignedLower || curStatus.toLowerCase() !== histAssignedLower) {
              if (!isHistPreviousEmp || isCurActiveEmployee) {
                needsFix = true;
              }
            }
          } else if (latestHist.assignedTo && curAssignedLower !== histAssignedLower && !isHistPreviousEmp && isCurActiveEmployee) {
            needsFix = true;
          } else if (latestHist.dateObj && !curDateObj && !isHistPreviousEmp) {
            needsFix = true;
          }

          if (needsFix) {
            let newPickedFor = '';
            if (isHistLineman) {
              newStatus = 'Assigned';
              newAssignedTo = latestHist.assignedTo;
              newLocation = latestHist.location || curLocation || 'Helena';
              newPickedFor = '';
            } else if (isHistPackedDelivery) {
              newStatus = 'Ready For Delivery';
              newAssignedTo = 'Packed For Delivery';
              newLocation = latestHist.location || "Cody's Truck";
              const m = (latestHist.notes || '').match(/Packed For Delivery \(([^)]+)\)/i);
              if (m && m[1]) {
                newPickedFor = `${m[1].trim()} Picked On ${newDateAssigned}`;
              } else {
                newPickedFor = curPickedFor;
              }
            } else if (isHistPackedTesting) {
              newStatus = 'Ready For Test';
              newAssignedTo = 'Packed For Testing';
              newLocation = latestHist.location || "Cody's Truck";
              newPickedFor = '';
            } else if (isHistTesting) {
              newStatus = 'In Testing';
              newAssignedTo = 'In Testing';
              newLocation = latestHist.location || 'Arnett / JM Test';
              newPickedFor = '';
            } else if (isHistShelf) {
              newStatus = 'On Shelf';
              newAssignedTo = 'On Shelf';
              newLocation = latestHist.location || 'Helena';
              newPickedFor = '';
            } else if (isHistLost) {
              newStatus = 'Lost';
              newAssignedTo = 'Lost';
              newLocation = latestHist.location || 'Unknown';
              newPickedFor = '';
            } else if (isHistFailed) {
              newStatus = 'Failed Rubber';
              newAssignedTo = 'Failed Rubber';
              newLocation = latestHist.location || 'Helena';
              newPickedFor = '';
            } else if (isHistRetired) {
              newStatus = 'Destroyed';
              newAssignedTo = 'Destroyed';
              newLocation = latestHist.location || 'Helena';
              newPickedFor = '';
            }

            newDateAssigned = latestHist.dateFormatted || curDateAssigned;

            // Calculate correct new Change Out Date
            const newChangeOut = this.calculateChangeOutDate(newDateAssigned, newLocation, newAssignedTo, cat.key, {
              testDate: row['Test Date'],
              calibrationDate: row['Calibration Date'],
              padExpiration: row['Pad Expiration'],
              batteryExpiration: row['Battery Expiration']
            });

            // Note: curChangeOut and curPickedFor are captured at the start of the loop before row modification

            // Apply changes to local row object
            const oldAssignedSummary = `${curAssignedTo} (${curStatus})`;
            const newAssignedSummary = `${newAssignedTo} (${newStatus})`;

            row['Status'] = newStatus;
            row['Assigned To'] = newAssignedTo;
            row['Location'] = newLocation;
            row['Date Assigned'] = newDateAssigned;
            row['Change Out Date'] = newChangeOut;
            row['Picked For'] = newPickedFor;

            // Sync to rawGrid if table uses rawGrid array
            if (activeTable.rawGrid && activeTable.rawGrid[rIdx + 1]) {
              const gridRow = activeTable.rawGrid[rIdx + 1];
              activeHeaders.forEach((h, hIdx) => {
                if (row[h] !== undefined) {
                  gridRow[hIdx] = row[h];
                }
              });
            }

            // Queue database mutations for each updated column
            const sheetRow = row._rowIdx || (rIdx + 2);
            const queueColUpdate = async (headerName, oldVal, newVal) => {
              const colIdx = activeHeaders.indexOf(headerName) + 1;
              if (colIdx > 0 && String(oldVal || '') !== String(newVal || '')) {
                await this.db.addMutation({
                  action: 'UPDATE_CELL',
                  sheetName: cat.name,
                  row: sheetRow,
                  col: colIdx,
                  header: headerName,
                  itemIdentifier: itemNum,
                  oldValue: oldVal,
                  value: newVal
                });
              }
            };

            await queueColUpdate('Status', curStatus, newStatus);
            await queueColUpdate('Assigned To', curAssignedTo, newAssignedTo);
            await queueColUpdate('Location', curLocation, newLocation);
            await queueColUpdate('Date Assigned', curDateAssigned, newDateAssigned);
            if (curChangeOut !== newChangeOut) {
              await queueColUpdate('Change Out Date', curChangeOut, newChangeOut);
            }
            if (curPickedFor !== newPickedFor) {
              await queueColUpdate('Picked For', curPickedFor, newPickedFor);
            }

            if (row['Notes'] === 'Not New' || row['Notes'] === 'New Purchase') {
              const oldNotes = row['Notes'];
              row['Notes'] = '';
              await queueColUpdate('Notes', oldNotes, '');
            }

            reconciledItems.push({
              category: cat.label,
              itemNum: itemNum,
              from: oldAssignedSummary,
              to: newAssignedSummary,
              date: newDateAssigned,
              location: newLocation
            });
          }
        }
      }

      if (window.sheetNavigator) {
        window.sheetNavigator.renderActiveView();
      }

      if (window.syncEngine) {
        window.syncEngine.renderOutboxBadge();
      }

      // Persist snapshot to local storage
      if (this.db.snapshot) {
        await this.db.setSnapshot(this.db.snapshot);
      }

      // Show toast message
      if (reconciledItems.length > 0) {
        this.showToast(`🔄 Reconciled ${reconciledItems.length} item(s) with History!`);
      } else if (!silent) {
        this.showToast(`✅ All inventory items are 100% in sync with History.`);
      }

      // Show detailed reconciliation modal if not silent
      if (!silent) {
        this.showReconciliationSummaryModal(reconciledItems);
      }
      return reconciledItems;
    } catch (err) {
      console.error('❌ Error during reconcileInventoryWithHistory:', err);
      if (!silent) {
        alert('Error during reconciliation: ' + (err.message || err));
      }
      this.showToast('⚠️ Reconciliation error: ' + (err.message || err));
      return [];
    }
  }

  /**
   * Synchronizes all active assigned equipment locations with the employee directory.
   * Matches employees by canonical name and alternate names (aliases), updating the item's
   * location to the lineman's verified physical city (e.g. Ennis for Payton Johnson).
   */
  async syncInventoryLocations(silent = false) {
    try {
      console.log('📍 syncInventoryLocations starting...');
      if (!window.employeeResolver && typeof EmployeeNameResolver !== 'undefined') {
        window.employeeResolver = new EmployeeNameResolver(this.db);
      }
      if (!window.employeeResolver) return 0;

      const categories = [
        { key: 'gloves', sheetName: 'Gloves' },
        { key: 'sleeves', sheetName: 'Sleeves' },
        { key: 'blankets', sheetName: 'Blankets' },
        { key: 'macks', sheetName: 'MACKs' },
        { key: 'hv_testers', sheetName: 'HV Testers' },
        { key: 'phasing_sets', sheetName: 'Phasing Sets' },
        { key: 'aed', sheetName: 'AED' },
        { key: 'grounds', sheetName: 'Grounds' },
        { key: 'hot_sticks', sheetName: 'Hot Sticks' }
      ];

      let updateCount = 0;

      for (const cat of categories) {
        const table = this.db.getTable(cat.key);
        if (!table || !table.rows || !table.rows.length) continue;

        const headers = table.headers || [];
        const locCol = headers.find(h => /^location$/i.test(h));
        const assignCol = headers.find(h => /assigned\s*to|^assigned$|^holder$/i.test(h));
        const chgOutCol = headers.find(h => /change\s*out/i.test(h));
        const testDateCol = headers.find(h => /test\s*date|calibration/i.test(h));

        if (!locCol || !assignCol) continue;
        const locColIdx = headers.indexOf(locCol);

        for (let rIdx = 0; rIdx < table.rows.length; rIdx++) {
          const row = table.rows[rIdx];
          const assignedVal = String(row[assignCol] || '').trim();
          if (!assignedVal) continue;

          // Non-employee holders are skipped
          const nonEmpHolders = ['on shelf', 'in testing', 'packed for testing', 'packed for delivery', 'failed rubber', 'failed', 'lost', 'destroyed', 'new', 'unassigned', 'n/a', '—', '-'];
          if (nonEmpHolders.includes(assignedVal.toLowerCase())) continue;

          const res = window.employeeResolver.resolve(assignedVal);
          if (res.match && !res.isStatus && res.location) {
            const expectedLoc = res.location;
            const currentLoc = String(row[locCol] || '').trim();

            if (currentLoc.toLowerCase() !== expectedLoc.toLowerCase()) {
              console.log(`[syncInventoryLocations] Updating ${cat.sheetName} item #${row['Item #'] || row['Serial #'] || row['Glove'] || rIdx + 1}: ${currentLoc} -> ${expectedLoc} (${res.employeeName})`);
              row[locCol] = expectedLoc;

              // Also normalize assigned name if it was raw initials
              if (row[assignCol] !== res.employeeName && row[assignCol].includes('.')) {
                row[assignCol] = res.employeeName;
                const aIdx = headers.indexOf(assignCol);
                if (aIdx !== -1 && table.rawGrid && table.rawGrid[rIdx + 1]) {
                  table.rawGrid[rIdx + 1][aIdx] = res.employeeName;
                }
                await this.db.addMutation({
                  action: 'UPDATE_CELL',
                  sheetName: cat.sheetName,
                  row: rIdx + 2,
                  col: aIdx + 1,
                  header: assignCol,
                  value: res.employeeName
                });
              }

              if (locColIdx !== -1 && table.rawGrid && table.rawGrid[rIdx + 1]) {
                table.rawGrid[rIdx + 1][locColIdx] = expectedLoc;
              }

              // Recalculate Change Out Date if location changed
              if (chgOutCol && row[chgOutCol] && row[chgOutCol] !== 'N/A') {
                const curDateAssigned = row['Date Assigned'] || row['Date'] || '';
                const curTestDate = testDateCol ? row[testDateCol] : '';
                const newChgOut = this.calculateChangeOutDate(
                  curDateAssigned || curTestDate,
                  expectedLoc,
                  res.employeeName,
                  cat.key,
                  { testDate: curTestDate, calibrationDate: curTestDate }
                );
                if (newChgOut && newChgOut !== 'N/A' && newChgOut !== row[chgOutCol]) {
                  row[chgOutCol] = newChgOut;
                  const cIdx = headers.indexOf(chgOutCol);
                  if (cIdx !== -1 && table.rawGrid && table.rawGrid[rIdx + 1]) {
                    table.rawGrid[rIdx + 1][cIdx] = newChgOut;
                  }
                  await this.db.addMutation({
                    action: 'UPDATE_CELL',
                    sheetName: cat.sheetName,
                    row: rIdx + 2,
                    col: cIdx + 1,
                    header: chgOutCol,
                    value: newChgOut
                  });
                }
              }

              await this.db.addMutation({
                action: 'UPDATE_CELL',
                sheetName: cat.sheetName,
                row: rIdx + 2,
                col: locColIdx + 1,
                header: locCol,
                value: expectedLoc
              });

              updateCount++;
            }
          }
        }
      }

      if (updateCount > 0) {
        if (this.db.snapshot) {
          await this.db.setSnapshot(this.db.snapshot);
        }
        if (window.sheetNavigator) {
          window.sheetNavigator.renderCurrentSheet();
        }
        if (!silent) {
          this.showToast(`📍 Synced ${updateCount} equipment locations with Employees.`);
        }
      } else if (!silent) {
        this.showToast('✅ All equipment locations are already in sync with Employees.');
      }

      return updateCount;
    } catch (e) {
      console.error('Error in syncInventoryLocations:', e);
      return 0;
    }
  }

  /**
   * Helper to parse flexible date strings
   */
  parseDate(val) {
    if (!val || val === 'N/A' || val === '—' || val === '-') return null;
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

  /**
   * Helper to format Date object as MM/DD/YYYY
   */
  formatDate(d) {
    if (!d || !(d instanceof Date) || isNaN(d.getTime())) return '';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${mm}/${dd}/${yyyy}`;
  }

  /**
   * Displays modal summarizing reconciled items
   */
  showReconciliationSummaryModal(items) {
    let modal = document.getElementById('reconcile-summary-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'reconcile-summary-modal';
      modal.className = 'modal-overlay active';
      modal.style.cssText = 'display: flex; position: fixed; inset: 0; z-index: 10000; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.75); backdrop-filter: blur(4px);';
      modal.innerHTML = `
        <div class="modal-box" style="max-width: 680px; width: 92%; max-height: 88vh; display: flex; flex-direction: column; overflow: hidden; background: #0f172a; border: 1px solid #334155; border-radius: 12px; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.7);">
          <div class="modal-header" style="padding: 16px 20px; background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%); border-bottom: 1px solid #334155; display: flex; align-items: center; justify-content: space-between;">
            <h3 style="font-size: 16px; font-weight: 700; color: #f8fafc; margin: 0; display: flex; align-items: center; gap: 8px;">
              <span>🔄</span> Inventory History Reconciliation
            </h3>
            <button class="modal-close-btn" onclick="document.getElementById('reconcile-summary-modal').style.display = 'none'" style="background: none; border: none; font-size: 22px; color: #94a3b8; cursor: pointer; line-height: 1;">&times;</button>
          </div>
          <div id="reconcile-summary-body" style="padding: 20px; overflow-y: auto; flex: 1;"></div>
          <div class="modal-footer" style="padding: 14px 20px; background: #1e293b; border-top: 1px solid #334155; display: flex; justify-content: flex-end; gap: 10px;">
            <button class="btn btn-secondary" onclick="document.getElementById('reconcile-summary-modal').style.display = 'none'">Close</button>
            <button class="btn btn-primary" onclick="document.getElementById('reconcile-summary-modal').style.display = 'none'; window.syncEngine.syncAndSaveToCloud();">☁️ Sync & Save to Cloud</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
    } else {
      modal.style.display = 'flex';
    }

    const body = document.getElementById('reconcile-summary-body');
    if (body) {
      if (items.length === 0) {
        body.innerHTML = `
          <div style="text-align: center; padding: 30px 20px;">
            <div style="font-size: 40px; margin-bottom: 12px;">✅</div>
            <h4 style="font-size: 16px; font-weight: 700; color: #10b981; margin-bottom: 6px;">All Inventory is 100% In Sync!</h4>
            <p style="font-size: 13px; color: #94a3b8;">Every active equipment item matches its latest recorded History event.</p>
          </div>
        `;
      } else {
        const rowsHtml = items.map(it => `
          <tr style="border-bottom: 1px solid #1e293b; font-size: 12px;">
            <td style="padding: 8px 10px; font-weight: 700; color: #60a5fa;">${it.itemNum}</td>
            <td style="padding: 8px 10px; color: #cbd5e1;">${it.category}</td>
            <td style="padding: 8px 10px; color: #ef4444;"><del>${it.from}</del></td>
            <td style="padding: 8px 10px; color: #10b981; font-weight: 600;">➔ ${it.to}</td>
            <td style="padding: 8px 10px; color: #94a3b8;">${it.date}</td>
          </tr>
        `).join('');

        body.innerHTML = `
          <div style="margin-bottom: 14px;">
            <div style="background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 8px; padding: 12px 14px; margin-bottom: 16px;">
              <strong style="color: #10b981; font-size: 13px;">✅ Reconciled ${items.length} Out-of-Sync Item(s)</strong>
              <p style="font-size: 12px; color: #cbd5e1; margin: 4px 0 0 0;">
                The items below had newer return/testing/reassignment events in History that were not reflected in the active inventory sheets. They have now been updated in the local database and queued to sync with Google Sheets.
              </p>
            </div>
            <table style="width: 100%; border-collapse: collapse; text-align: left;">
              <thead>
                <tr style="border-bottom: 1px solid #334155; font-size: 11px; text-transform: uppercase; color: #94a3b8;">
                  <th style="padding: 6px 10px;">Item #</th>
                  <th style="padding: 6px 10px;">Category</th>
                  <th style="padding: 6px 10px;">Previous State</th>
                  <th style="padding: 6px 10px;">Reconciled State</th>
                  <th style="padding: 6px 10px;">Event Date</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
          </div>
        `;
      }
    }
  }

  /**
   * Opens the interactive modal to manually transfer crew equipment from one foreman to another.
   */
  openTransferEquipmentModal(preselectedForeman = '') {
    let modal = document.getElementById('transfer-equipment-modal');
    if (modal) modal.remove();

    modal = document.createElement('div');
    modal.id = 'transfer-equipment-modal';
    modal.className = 'modal-overlay active';
    modal.style.display = 'flex';
    modal.innerHTML = `
      <div class="modal-box" style="max-width: 650px; width: 92%; max-height: 90vh; display: flex; flex-direction: column;">
        <div class="modal-header" style="background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%); color: white;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 18px;">🔄</span>
            <span style="font-weight: 700; font-size: 15px;">Transfer Crew Equipment (Foreman Change)</span>
          </div>
          <button class="btn btn-secondary" style="padding: 2px 8px; font-size: 12px; background: rgba(0,0,0,0.2); border: none; color: white; cursor: pointer;" onclick="document.getElementById('transfer-equipment-modal').remove()">✕</button>
        </div>
        <div class="modal-body" style="max-height: 70vh; overflow-y: auto; padding: 20px;">
          <div style="background: rgba(59, 130, 246, 0.1); border-left: 4px solid #3b82f6; border-radius: 4px; padding: 10px 14px; margin-bottom: 16px; font-size: 12px; color: #cbd5e1; line-height: 1.5;">
            <strong style="color: #93c5fd;">💡 Crew Rig Equipment vs Personal PPE:</strong><br>
            • <strong>Crew Rig Tools</strong> (Blankets, MACKs, HV Testers, Phasing Sets, AED, Grounds, Hot Sticks) transfer to the new Foreman.<br>
            • <strong>Personal PPE</strong> (Gloves & Sleeves) remains with the outgoing employee and will appear under <em>Previous Employee</em> on swap reports for physical reclaim.
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
            <div>
              <label style="font-size: 12px; font-weight: 700; color: #94a3b8; display: block; margin-bottom: 6px;">
                Outgoing / Departed Foreman:
              </label>
              <select id="transfer-old-foreman" class="form-control" style="width: 100%; padding: 8px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary);" onchange="window.inventoryManager.updateTransferPreview()">
              </select>
            </div>
            <div>
              <label style="font-size: 12px; font-weight: 700; color: #94a3b8; display: block; margin-bottom: 6px;">
                New Incoming Foreman:
              </label>
              <select id="transfer-new-foreman" class="form-control" style="width: 100%; padding: 8px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary);">
              </select>
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 16px;">
            <div>
              <label style="font-size: 12px; font-weight: 700; color: #94a3b8; display: block; margin-bottom: 6px;">
                Job / Crew # (Optional):
              </label>
              <select id="transfer-job-num" class="form-control" style="width: 100%; padding: 8px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary);">
              </select>
            </div>
            <div>
              <label style="font-size: 12px; font-weight: 700; color: #94a3b8; display: block; margin-bottom: 6px;">
                Effective Transition Date:
              </label>
              <input type="date" id="transfer-date" class="form-control" style="width: 100%; padding: 8px 10px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px; color: var(--text-primary);">
            </div>
          </div>

          <!-- Live Equipment Preview Box -->
          <div id="transfer-equipment-preview" style="background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px;">
            <!-- Populated dynamically -->
          </div>
        </div>
        <div class="modal-footer" style="display: flex; justify-content: space-between; align-items: center; background: var(--bg-secondary); border-top: 1px solid var(--border-color); padding: 12px 20px;">
          <button class="btn btn-secondary" onclick="document.getElementById('transfer-equipment-modal').remove()">Cancel</button>
          <button class="btn btn-primary" id="btn-execute-equipment-transfer" style="background: #0284c7; border-color: #0284c7; font-weight: 700; display: inline-flex; align-items: center; gap: 6px;" onclick="window.inventoryManager.executeTransferEquipment()">
            <span>⚡</span> Transfer Equipment Now
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    // Populate dropdowns
    const empTable = this.db.getTable('employees');
    const empRows = empTable ? (empTable.rows || []) : [];
    const jtTable = this.db.getTable('job_tracking');
    const jtRows = jtTable ? (jtTable.rows || []) : [];

    // Collect all employee names
    const allNamesSet = new Set();
    empRows.forEach(e => {
      const n = String(e['Employee Name'] || e['Name'] || Object.values(e)[0] || '').trim();
      if (n) allNamesSet.add(n);
    });

    const histTable = this.db.getTable('employee_history');
    if (histTable && histTable.rows) {
      histTable.rows.forEach(h => {
        const n = String(h['Employee Name'] || h['Name'] || Object.values(h)[1] || '').trim();
        if (n) allNamesSet.add(n);
      });
    }

    const allNames = Array.from(allNamesSet).sort();
    const activeNames = empRows.map(e => String(e['Employee Name'] || e['Name'] || Object.values(e)[0] || '').trim()).filter(Boolean).sort();

    const oldSelect = document.getElementById('transfer-old-foreman');
    const newSelect = document.getElementById('transfer-new-foreman');
    const jobSelect = document.getElementById('transfer-job-num');
    const dateInput = document.getElementById('transfer-date');

    if (oldSelect) {
      oldSelect.innerHTML = `<option value="">-- Select Outgoing Foreman --</option>` +
        allNames.map(n => `<option value="${n}" ${n.toLowerCase() === preselectedForeman.toLowerCase() ? 'selected' : ''}>${n}</option>`).join('');
    }

    if (newSelect) {
      newSelect.innerHTML = `<option value="">-- Select Incoming Foreman --</option>` +
        activeNames.map(n => `<option value="${n}">${n}</option>`).join('');
    }

    if (jobSelect) {
      jobSelect.innerHTML = `<option value="">(Optional - None)</option>` +
        jtRows.map(j => {
          const jn = String(j['Job Number'] || j['Job #'] || Object.values(j)[0] || '').trim();
          const jLoc = String(j['Location'] || '').trim();
          return jn ? `<option value="${jn}">${jn} - ${jLoc}</option>` : '';
        }).filter(Boolean).join('');
    }

    if (dateInput) {
      dateInput.value = new Date().toISOString().split('T')[0];
    }

    this.updateTransferPreview();
  }

  updateTransferPreview() {
    const oldForemanSelect = document.getElementById('transfer-old-foreman');
    const previewContainer = document.getElementById('transfer-equipment-preview');
    if (!previewContainer) return;

    const oldForeman = oldForemanSelect ? oldForemanSelect.value.trim() : '';
    if (!oldForeman) {
      previewContainer.innerHTML = `
        <div style="text-align: center; color: var(--text-muted); font-size: 12px; padding: 10px;">
          Select an outgoing foreman above to preview their assigned equipment.
        </div>
      `;
      return;
    }

    const oldLower = oldForeman.toLowerCase();
    const crewDefs = [
      { key: 'blankets', label: 'Blankets', icon: '🟨' },
      { key: 'macks', label: 'MACKs', icon: '⚡' },
      { key: 'hv_testers', label: 'HV Testers', icon: '🔬' },
      { key: 'phasing_sets', label: 'Phasing Sets', icon: '⚡' },
      { key: 'aed', label: 'AED Units', icon: '🏥' },
      { key: 'grounds', label: 'Grounds', icon: '⚡' },
      { key: 'hot_sticks', label: 'Hot Sticks', icon: '🔴' }
    ];

    const ppeDefs = [
      { key: 'gloves', label: 'Gloves', icon: '🧤' },
      { key: 'sleeves', label: 'Sleeves', icon: '🧥' }
    ];

    const crewSummary = [];

    crewDefs.forEach(def => {
      const table = this.db.getTable(def.key);
      const rows = table ? (table.rows || []) : [];
      const matching = rows.filter(r => String(r['Assigned To'] || r['Assigned'] || '').toLowerCase().trim() === oldLower);
      if (matching.length > 0) {
        const itemsList = matching.map(m => {
          const keys = ['Item #', 'Item#', 'Blanket', 'MACK', 'Glove', 'Sleeve', 'Serial #', 'HVT #', 'Phasing Set #', 'AED #', 'ESL ID'];
          for (const k of keys) {
            if (m[k] !== undefined && m[k] !== null && String(m[k]).trim() !== '') return String(m[k]).trim();
          }
          if (table && table.headers && m[table.headers[0]]) return String(m[table.headers[0]]).trim();
          return '';
        }).filter(Boolean).slice(0, 8).join(', ');
        crewSummary.push(`
          <div style="display: flex; justify-content: space-between; align-items: center; padding: 5px 0; border-bottom: 1px dashed rgba(255,255,255,0.08); font-size: 12px;">
            <div>
              <span>${def.icon}</span> <strong>${def.label}:</strong> <span style="color: #93c5fd; font-weight: 700;">${matching.length} item(s)</span>
              <div style="font-size: 11px; color: var(--text-muted); font-family: monospace;">(${itemsList}${matching.length > 8 ? '...' : ''})</div>
            </div>
            <span class="badge" style="background: rgba(16, 185, 129, 0.15); color: #34d399; font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px;">WILL TRANSFER</span>
          </div>
        `);
      }
    });

    const ppeSummary = [];
    ppeDefs.forEach(def => {
      const table = this.db.getTable(def.key);
      const rows = table ? (table.rows || []) : [];
      const matching = rows.filter(r => String(r['Assigned To'] || r['Assigned'] || '').toLowerCase().trim() === oldLower);
      if (matching.length > 0) {
        ppeSummary.push(`
          <div style="display: flex; justify-content: space-between; align-items: center; padding: 5px 0; border-bottom: 1px dashed rgba(255,255,255,0.08); font-size: 12px;">
            <div>
              <span>${def.icon}</span> <strong>${def.label}:</strong> <span style="color: #cbd5e1;">${matching.length} item(s)</span>
            </div>
            <span class="badge" style="background: rgba(245, 158, 11, 0.15); color: #fbbf24; font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px;">REMAINS FOR RECLAIM</span>
          </div>
        `);
      }
    });

    previewContainer.innerHTML = `
      <div style="font-size: 12px; font-weight: 700; color: var(--text-primary); margin-bottom: 8px;">
        📦 Equipment Currently Assigned to <u>${oldForeman}</u>:
      </div>
      ${crewSummary.length > 0 ? crewSummary.join('') : '<div style="color: var(--text-muted); font-size: 12px; padding: 4px 0;">No crew equipment items currently found assigned to this person.</div>'}
      ${ppeSummary.length > 0 ? `
        <div style="margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--border-color);">
          <div style="font-size: 11px; font-weight: 700; color: #f59e0b; margin-bottom: 4px;">Personal PPE (Not Transferred):</div>
          ${ppeSummary.join('')}
        </div>
      ` : ''}
    `;
  }

  async executeTransferEquipment() {
    const oldSelect = document.getElementById('transfer-old-foreman');
    const newSelect = document.getElementById('transfer-new-foreman');
    const jobSelect = document.getElementById('transfer-job-num');
    const dateInput = document.getElementById('transfer-date');

    const oldForeman = oldSelect ? oldSelect.value.trim() : '';
    const newForeman = newSelect ? newSelect.value.trim() : '';
    const jobNum = jobSelect ? jobSelect.value.trim() : '';
    const dateStr = dateInput ? dateInput.value : new Date().toISOString().split('T')[0];

    if (!oldForeman) {
      alert('Please select the outgoing / departed Foreman.');
      return;
    }
    if (!newForeman) {
      alert('Please select the new incoming Foreman.');
      return;
    }
    if (oldForeman.toLowerCase() === newForeman.toLowerCase()) {
      alert('Outgoing and Incoming Foreman cannot be the same person.');
      return;
    }

    const btn = document.getElementById('btn-execute-equipment-transfer');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span>⏳</span> Transferring...';
    }

    try {
      let count = 0;
      if (window.crewImportEngine && typeof window.crewImportEngine.reassignCrewEquipment === 'function') {
        count = await window.crewImportEngine.reassignCrewEquipment(oldForeman, newForeman, jobNum, dateStr);
      }

      // Save database snapshot
      if (this.db && typeof this.db.persistSnapshot === 'function') {
        await this.db.persistSnapshot(this.db.snapshot);
        if (typeof this.db.notify === 'function') this.db.notify();
      } else if (this.db && typeof this.db.setSnapshot === 'function') {
        await this.db.setSnapshot(this.db.snapshot);
      }

      document.getElementById('transfer-equipment-modal')?.remove();

      alert(`✅ Successfully transferred ${count} crew equipment item(s) from ${oldForeman} to ${newForeman}!\n\nAll changes and history milestones are saved locally and queued for Google Sheets push.`);

      if (window.sheetNavigator) {
        window.sheetNavigator.renderCurrentSheet();
      }
    } catch (err) {
      alert(`❌ Error transferring equipment: ${err.message}`);
      console.error(err);
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<span>⚡</span> Transfer Equipment Now';
      }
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
      .replace(/"/g, '&quot;')
      .replace(/[\n\r]/g, ' ');
  }
  /**
   * UI workflow to scan active inventory and archive dead items to 'Retired Equipment'.
   */
  async archiveLostAndFailedItemsUI() {
    const isConfirmed = confirm(
      '🗄️ Archive Lost & Failed Items\n\n' +
      'Would you like to scan all active inventory tables (Gloves, Sleeves, Blankets, MACKs, etc.) ' +
      'and move all items marked "Lost", "Destroyed", or "Failed Rubber" to the "Retired Equipment" tab?\n\n' +
      'This will remove them from active inventory so they no longer cause false Overdue warnings in Fleet Readiness.'
    );

    if (!isConfirmed) return;

    try {
      if (this.db && typeof this.db.archiveLostAndFailedItemsLocal === 'function') {
        const count = await this.db.archiveLostAndFailedItemsLocal();
        if (count > 0) {
          alert(`✅ Successfully archived ${count} dead item(s) to "Retired Equipment"!\n\nActive inventory sheets are now clean and accurate. Click "Sync & Save" whenever you are ready to sync.`);
        } else {
          alert('ℹ️ No dead, lost, or failed items found in active inventory.');
        }
        if (window.sheetNavigator) {
          window.sheetNavigator.renderCurrentSheet();
        }
      }
    } catch (err) {
      console.error('Error archiving lost/failed items:', err);
      alert('❌ Failed to archive items: ' + (err.message || err));
    }
  }
}

window.inventoryManager = new InventoryManager(window.localDB);
window.getPhysicalLocation = (loc) => window.inventoryManager.getPhysicalLocation(loc);


