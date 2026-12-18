import { renderYearPicker } from '../ui/ot-year.mjs';
import { draftStore } from './drafts.mjs';
import { dailyQuota, draftPrompt, confirmOverlap } from './quota.js?v=3';
import { bindUnitPicker, renderUnitPicker } from '../ui/organization-units.mjs';
import { readExcel } from '../import/reader.mjs';
import { cellText, colName, detectPeriod, detectTemplate, FIELD_LABELS, previewSheet } from '../import/engine.mjs';
import { fromDatabase, periodKey, prepareRows } from './records.mjs';
import { defaultDays, defaultLimit, durationMinutes, durationValue, monthLegend, monthOptions, renderMonthGrid } from './month-grid.js?v=10';
import { buildOTReport } from '../domain/reports.mjs';
import { esc, hours, option, projectOptions, table } from './ui.mjs?v=2';

function periodFields(state, selection = state) {
  const selected = state.projects.filter(project => project.status === 'active');
  return `<div class="account-grid">
    <label>Dự án<select name="project" required>${option('', 'Chọn dự án', selection.project)}
      ${projectOptions(selected, selection.project)}</select></label>
    ${renderYearPicker(state.role === 'system' ? 'excel-year' : 'manual-year', selection.year)}
    <label>Tháng<select name="month">${monthOptions(selection.month)}</select></label>
  </div>`;
}

export function renderUpload(state, profile) {
  const admin = state.role === 'system';
  if (!admin && !profile.employee_code) return '';
  const excel = `<form id="excel-ot">${periodFields(state)}
    <label>File Excel<input name="file" type="file" accept=".xlsx,.xls" required></label>
    <button class="primary">Đọc file và kiểm tra ánh xạ</button>
  </form><div id="workbook-mapping"></div>`;
  return `<section class="account-card">
    <h2>${admin ? 'Nhập OT từ Excel' : 'Nhập giờ OT trực tiếp'}</h2>
    ${admin ? excel + '<div id="upload-preview" aria-live="polite"></div>'
      : `<form id="manual-scope">${periodFields(state, state.manualScope ?? state)}</form>
        <p id="manual-period-notice" class="manual-period-notice" role="status"></p>
        <div id="manual-sheet"></div>`}
  </section>`;
}

function dailyRecord(minutes, types, profile, { year, month }, unit) {
  const days = minutes.flatMap((value, index) => value ? [{
    date: year + '-' + String(month).padStart(2, '0') + '-' + String(index + 1).padStart(2, '0'),
    type: types[index], minutes: value
  }] : []);
  const ntMinutes = days.filter(day => day.type === 'NT').reduce((sum, day) => sum + day.minutes, 0);
  const nnMinutes = days.filter(day => day.type !== 'NT').reduce((sum, day) => sum + day.minutes, 0);
  return { employeeId: profile.employee_code, name: profile.full_name, unit, source: 'daily',
    days, ntMinutes, nnMinutes, totalMinutes: ntMinutes + nnMinutes };
}

function summaryMarkup(rows, alerts = []) {
  return table(['Mã cán bộ', 'Họ tên', 'Đơn vị (Ban/TT)', 'NT (giờ)', 'NN gồm L (giờ)', 'OT (giờ)'],
    rows.map(row => [row.employeeId, row.name, row.unit || '—',
      row.ntMinutes === null || row.unclassifiedMinutes ? '—' : hours(row.ntMinutes),
      row.nnMinutes === null || row.unclassifiedMinutes ? '—' : hours(row.nnMinutes),
      row.totalMinutes === null ? '—' : hours(row.totalMinutes)])) +
    (alerts.length ? '<ul>' + alerts.map(item => '<li>' + esc(item) + '</li>').join('') + '</ul>' : '');
}

function mappingFields(sheet, mapping, dailyOnly) {
  return `<div class="account-grid">
    ${Object.entries(FIELD_LABELS).map(([key, label]) => `<label>${esc(label)}<select name="col-${key}">
      ${option('', 'Không ánh xạ')}${Array.from({ length: sheet.columns }, (_, i) =>
        option(i, colName(i) + ' · ' + (cellText(sheet.rows[mapping.headerRow]?.[i]) || '—'), mapping.columns[key])).join('')}
    </select></label>`).join('')}
    <label>Dòng bắt đầu<input type="number" name="start" min="1" max="${sheet.rows.length}" value="${mapping.startRow + 1}" required></label>
    <label>Dòng kết thúc<input type="number" name="end" min="1" max="${sheet.rows.length}" value="${mapping.endRow + 1}" required></label>
    ${dailyOnly ? '<p>Nguồn tính theo từng ngày trong lịch dự án.</p>' :
      `<label>Nguồn tính<select name="source">${option('auto', 'Tự động', mapping.source)}${option('daily', 'Theo ngày', mapping.source)}${option('summary', 'Tổng hợp', mapping.source)}</select></label>`}
    <label>Đơn vị số<select name="unit">${option('hours', 'Giờ thập phân', mapping.unit)}${option('duration', 'Thời lượng Excel', mapping.unit)}</select></label>
  </div>`;
}

function renderMapping(target, book, onReview, { year, month, calendar, batch, limits }) {
  const dailyOnly = Boolean(calendar && (!batch || limits));
  target.innerHTML = `<form id="excel-mapping">
    <label>Sheet<select name="sheet">${book.sheets.map((sheet, index) => option(index, sheet.name)).join('')}</select></label>
    <div id="mapping-hint"></div><div id="mapping-fields"></div>
    <button class="primary">Kiểm tra và xem trước</button>
  </form>`;
  const form = target.querySelector('form');
  let mapping;
  let detected;
  function detect() {
    const sheet = book.sheets[Number(form.elements.sheet.value)];
    mapping = detectTemplate(sheet).mapping;
    detected = detectPeriod(sheet, mapping.headerRow, book.filename);
    target.querySelector('#mapping-hint').textContent = 'Kỳ sẽ lưu: ' + month + '/' + year +
      '. Đã nhận diện ' + mapping.days.length + ' cột ngày. Hãy kiểm tra ánh xạ.';
    target.querySelector('#mapping-fields').innerHTML = mappingFields(sheet, mapping, dailyOnly);
  }
  form.elements.sheet.onchange = detect;
  detect();
  form.onsubmit = event => {
    event.preventDefault();
    onReview(() => {
      const fields = new FormData(form);
      const sheet = book.sheets[Number(fields.get('sheet'))];
      const columns = Object.fromEntries(Object.keys(FIELD_LABELS).filter(key => fields.get('col-' + key) !== '')
        .map(key => [key, Number(fields.get('col-' + key))]));
      if (dailyOnly && !mapping.days.length) throw Error('Excel cần có cột ghi số giờ của từng ngày.');
      const days = calendar ? mapping.days.map(day => ({ ...day, type: calendar[day.day - 1] ?? '' })) : mapping.days;
      const source = dailyOnly ? 'daily' : fields.get('source');
      const result = previewSheet(sheet, { ...mapping, columns, days, unit: fields.get('unit'), source,
        startRow: Number(fields.get('start')) - 1, endRow: Number(fields.get('end')) - 1 }, { year, month });
      if (result.errors.length) throw Error(result.errors.join(' '));
      const warnings = calendar && result.source === 'daily' ? ['Loại ngày trong Excel được lấy theo lịch đã lưu của dự án.'] : [];
      if (detected.conflict || (detected.year && detected.year !== year) || (detected.month && detected.month !== month)) {
        warnings.push('Kỳ nhận diện trong file khác hoặc mâu thuẫn. Dữ liệu sẽ lưu theo kỳ đã chọn.');
      }
      return { records: result.records, warnings };
    });
  };
}

export function bindUpload(root, state, profile, { action, findPeriod, findCalendar, findLimits, api, alive, refresh, notice,
  readEntries, readCalendars, uploadSignal }) {
  const preview = root.querySelector('#upload-preview');

  function excelContext(fields) {
    const year = Number(fields.year);
    const month = Number(fields.month);
    const project = fields.project;
    const period = findPeriod(project, year, month);
    if (!period?.is_open) throw Error('Kỳ chưa mở. Liên hệ quản trị viên để mở kỳ nhập.');
    const calendar = findCalendar(project, year, month);
    if (state.calendars !== null && !calendar) throw Error('Kỳ chưa có lịch làm việc. Liên hệ quản trị viên.');
    return { year, month, project, period, batch: true, calendar, limits: findLimits(project, year, month) };
  }

  function buildPreview(scope, records, warnings = []) {
    if (!records.length) throw Error('Không tìm thấy dòng OT cho phạm vi đã chọn.');
    const seenErrors = records.flatMap(record => record.errors ?? []);
    if (seenErrors.length) throw Error([...new Set(seenErrors)].slice(0, 10).join(' '));
    const rows = prepareRows(records, scope);
    if (scope.limits) {
      for (const row of rows) {
        for (const day of row.days) {
          const limit = scope.limits[Number(day.date.slice(-2)) - 1];
          if (day.minutes > limit) throw Error('Ngày ' + day.date.slice(-2) + ' vượt giới hạn ' + hours(limit) + ' giờ OT.');
        }
      }
    }
    const previous = row => row.status === 'active' && row.projectId === scope.project && row.year === scope.year &&
      row.month === scope.month && (scope.batch || row.employeeId === profile.employee_code);
    const replace = scope.entries.some(previous);
    const work = rows.map(row => fromDatabase({ ...row, project_id: scope.project, year: scope.year, month: scope.month,
      active: true, total_minutes: row.nt_minutes + row.nn_minutes + row.unclassified_minutes }));
    const report = buildOTReport({ records: [...scope.entries.filter(row => !previous(row)), ...work],
      year: scope.year, month: scope.month, projectId: scope.project });
    const included = new Set(rows.map(row => row.employee_code));
    const alerts = [
      ...warnings,
      ...new Set(records.flatMap(record => record.warnings ?? [])),
      ...report.warnings.filter(item => included.has(item.employeeId)).map(item =>
        item.employeeId + ' vượt ' + (item.type === 'year' ? 'hạn mức năm' : 'hạn mức tháng') + ' ' + hours(item.excessMinutes) + ' giờ.'),
      ...report.dayWarnings.filter(item => scope.batch && included.has(item.employeeId)).map(item => item.employeeId + ' trùng ngày ' + item.date + '.')
    ];
    return { rows, work, alerts, replace };
  }

  async function save(scope, rows, replace, onSaved) {
    await api.rpc('ot_submit_entries', {
      p_project: scope.project, p_year: scope.year, p_month: scope.month,
      p_period_revision: scope.period.revision, p_data_revision: scope.period.data_revision,
      p_replace: replace, p_batch: scope.batch, p_rows: rows
    });
    if (!alive()) return;
    onSaved?.();
    await refresh();
    const queued = !scope.batch && state.approvalAccess?.submit_projects.includes(scope.project);
    if (alive()) notice(queued ? 'Đã gửi phiếu OT để duyệt.' : scope.batch && state.approvalAccess
      ? 'Đã xử lý OT cho ' + rows.length + ' cán bộ. Phiếu thuộc nhóm cần duyệt đã được chuyển đến người duyệt.'
      : 'Đã lưu OT cho ' + rows.length + ' cán bộ.');
  }

  function showExcelPreview(scope, records, warnings) {
    const { rows, work, alerts, replace } = buildPreview(scope, records, warnings);
    const project = state.projects.find(item => item.id === scope.project);
    preview.innerHTML = `<form id="commit-ot">
      <h3>Xác nhận nhập OT · ${esc(project.code)} · ${scope.month}/${scope.year}</h3>
      ${summaryMarkup(work, alerts)}
      <label><input type="checkbox" required> ${replace
        ? 'Tôi xác nhận thay thế toàn bộ dữ liệu hiện hành của dự án trong kỳ này, kể cả dòng vắng trong file.'
        : 'Tôi xác nhận kỳ và dữ liệu sẽ lưu.'}</label>
      <div class="account-actions"><button class="primary">Xác nhận lưu OT</button><button type="button" id="cancel-ot">Hủy xem trước</button></div>
    </form>`;
    preview.querySelector('#cancel-ot').onclick = () => preview.replaceChildren();
    preview.querySelector('form').onsubmit = event => {
      event.preventDefault();
      action(() => save(scope, rows, replace, () => preview.replaceChildren()));
    };
  }

  const picker = root.querySelector('#manual-scope');
  if (picker) {
    const sheet = root.querySelector('#manual-sheet');
    const periodNotice = root.querySelector('#manual-period-notice');
    const drafts = draftStore(profile.id);
    let requestId = 0;
    const periodArgs = ({ project, year, month }) => ({ p_project: project, p_year: year, p_month: month });
    function showPeriodNotice({ year, month }, period) {
      periodNotice.textContent = period?.is_open ? '' :
        `Kỳ OT tháng ${month}/${year} hiện đang khóa. Vui lòng liên hệ quản trị dự án để mở kỳ và cập nhật OT.`;
    }
    async function loadPersonalPeriod(selection) {
      const args = periodArgs(selection);
      if (state.personalPeriodAvailable !== false) {
        try {
          const result = await api.rpc('ot_my_entry_period', args);
          state.personalPeriodAvailable = true;
          return result;
        } catch (error) {
          if (error.code !== 'PGRST202' && !(error.status === 404 && !error.code)) throw error;
          state.personalPeriodAvailable = false;
        }
      }
      // Continue to support sites whose database migration has not been applied yet.
      const { project, year, month } = selection;
      const [entries, { calendars, limitsEnabled }, approval] = await Promise.all([
        readEntries({ year: 'eq.' + year }),
        readCalendars({ project_id: 'eq.' + project, year: 'eq.' + year, month: 'eq.' + month }),
        state.approvalAccess ? api.rpc('ot_my_approval_request', args) : null
      ]);
      return { period: findPeriod(project, year, month), calendar: calendars?.[0], entries, limitsEnabled, approval };
    }

    function buildSheet(selection, snapshot, restore = false) {
      const { project, year, month } = selection;
      if (!project) {
        periodNotice.textContent = '';
        sheet.innerHTML = '<p class="account-muted">Chọn dự án để hiện bảng ngày trong tháng.</p>';
        return;
      }
      const period = snapshot.period;
      showPeriodNotice(selection, period);
      const saved = snapshot.calendar?.days;
      const types = saved ?? defaultDays(year, month);
      const limits = snapshot.calendar?.limit_minutes ?? ((snapshot.version || snapshot.limitsEnabled) && saved ? saved.map(defaultLimit) : undefined);
      const editable = Boolean(period?.is_open && saved);
      const entries = snapshot.entries.map(fromDatabase);
      const scope = { project, year, month, period, limits, entries, batch: false };
      const projectCode = state.projects.find(item => item.id === project)?.code;
      const current = entries.find(entry => entry.status === 'active' && entry.projectId === project &&
        entry.year === year && entry.month === month && entry.employeeId === profile.employee_code);
      const byDay = new Map(current?.days.map(day => [Number(day.date.slice(-2)), day.minutes]));
      const key = periodKey(project, year, month);
      const quota = dailyQuota(snapshot, scope, state.projects, types.length);
      const version = JSON.stringify(snapshot.version ?? [current?.id, snapshot.approval]);
      const stored = drafts.read(key, types.length);
      const draft = restore ? stored : null;
      const choosing = stored && !restore;
      const requiresApproval = state.approvalAccess?.submit_projects.includes(project);
      const previousUnit = snapshot.previous_unit ?? entries.filter(entry => entry.status === 'active' && entry.unit &&
        entry.employeeId === profile.employee_code && (entry.year < year || (entry.year === year && entry.month <= month)))
        .sort((a, b) => b.year - a.year || b.month - a.month)[0]?.unit;
      sheet.innerHTML = `${choosing ? draftPrompt(stored, version, current, quota, requiresApproval) : ''}
        <form id="manual-ot" ${choosing ? 'inert' : ''}>
        <p id="draft-status" role="status" class="account-muted"></p>
        <div class="manual-guide">
          ${renderUnitPicker({
            id: 'manual-unit', scope: profile.id, label: 'Đơn vị (Ban/TT)', required: true,
            selected: draft?.unit ?? (current?.unit || previousUnit || ''),
            history: snapshot.units ?? entries.filter(entry => entry.employeeId === profile.employee_code).map(entry => entry.unit)
          })}
          ${monthLegend()}
          <p class="account-muted">${editable ? 'Nhập số giờ, ví dụ 1,5 hoặc 1:30. Ô trống tính 0 giờ.'
            : saved ? 'Bạn có thể nhập nháp trong phiên này và lưu khi kỳ mở.'
              : 'Kỳ chưa có lịch đã lưu. Bạn có thể nhập nháp trong phiên này và lưu sau khi quản trị viên lưu lịch và mở kỳ.'}</p>
        </div>
        ${current?.source === 'summary' ? '<p class="account-muted">Kỳ này đã có bản tổng hợp. Nếu lưu bảng ngày mới, bản tổng hợp sẽ được thay thế.</p>' : ''}
        ${renderMonthGrid(year, month, types, {
          label: 'Giờ OT tháng ' + month + '/' + year,
          rows: [
            { label: 'Loại ngày', cell: type => esc(type) },
            ...(limits ? [{ label: 'Giới hạn (giờ)', cell: (_, day) => hours(limits[day - 1]) }] : []),
            ...(snapshot.caps ? [{ label: 'Có thể chấm (giờ)', cell: (_, day) =>
              quota[day-1].limit ? durationValue(quota[day-1].limit) : '<span class="limit-full">Hết</span>' }] : []),
            { label: 'Số giờ OT', cell: (_, day) => `<input name="duration" inputmode="decimal" autocomplete="off"
              aria-label="Giờ OT ngày ${day}" value="${esc(draft?.values[day - 1] ?? (byDay.has(day) ? durationValue(byDay.get(day)) : ''))}">` }
          ]
        })}
        <div id="quota-summary" aria-live="polite"></div>
        ${state.approvalAccess ? '<p class="account-muted" id="manual-approval-status" role="status"></p>' : ''}
        <div class="month-actions entry-total">
          <output aria-live="polite" id="manual-total"></output>
          <button type="button" id="fix-day" hidden>Đến ô cần sửa</button>
        </div>
        <section class="manual-review" aria-labelledby="manual-review-title">
          <h3 id="manual-review-title">Dự kiến lưu OT · ${esc(projectCode)} · ${month}/${year}</h3>
          <div id="manual-summary"></div>
          <p class="account-muted" id="manual-unit-required" hidden>Chọn đơn vị (Ban/TT) để xác nhận lưu.</p>
          <label><input type="checkbox" name="confirmed" required disabled> ${current
            ? 'Tôi xác nhận thay thế bản OT của mình trong kỳ này.'
            : 'Tôi xác nhận kỳ và dữ liệu sẽ lưu.'}</label>
          <button type="submit" class="primary" disabled>${requiresApproval ? 'Gửi duyệt OT' : 'Xác nhận lưu OT'}</button>
        </section>
      </form>`;
      const form = sheet.querySelector('form');
      if (choosing) {
        sheet.querySelector('#restore-draft').onclick = () => {
          buildSheet(selection,snapshot,true);
          sheet.querySelector('[name=duration]').focus();
        };
        sheet.querySelector('#discard-draft').onclick = () => {
          drafts.delete(key);
          buildSheet(selection,snapshot);
          sheet.querySelector('#manual-unit').focus();
        };
      }
      const draftStatus = form.querySelector('#draft-status');
      const inputs = [...form.querySelectorAll('input[name=duration]')];
      const approvalStatus = form.querySelector('#manual-approval-status');
      if (approvalStatus) {
        const item = snapshot.approval;
        approvalStatus.textContent = item?.state === 'pending' ? 'Phiếu OT của bạn đang chờ duyệt.'
          : item?.state === 'returned' ? 'Phiếu OT đã được trả lại: ' + item.reason
          : item?.state === 'approved' ? 'Phiếu OT của kỳ này đã được duyệt.' : '';
      }
      const unitPicker = bindUnitPicker(form.querySelector('#manual-unit'), { scope: profile.id, onInput: editDraft });
      function keepDraft() {
        const persisted = drafts.write(key, { selection, version, time:Date.now(), unit:unitPicker.value(), values:inputs.map(input => input.value) });
        draftStatus.textContent = persisted ? 'Đã lưu nháp trên tab này · Chưa lưu OT.'
          : 'Trình duyệt không lưu được nháp. Tải lại trang sẽ mất thay đổi.';
      }
      function editDraft() {
        notice();
        keepDraft();
        updateDraft();
      }
      const confirmed = form.elements.confirmed;
      const saveButton = form.querySelector('button[type=submit]');
      let prepared;
      let overlaps = [];
      if (draft) keepDraft();
      function updateDraft() {
        confirmed.checked = false;
        const minutes = inputs.map(input => durationMinutes(input.value));
        const issues = minutes.map((value, index) => {
          if (value === null) return 'Ngày ' + (index + 1) + ' cần số giờ từ 0 đến 24.';
          if (quota[index].used && value > quota[index].limit) return 'Ngày ' + (index+1) + ' chỉ còn ' + hours(quota[index].limit) + ' giờ cho dự án này.';
          if (limits && value > limits[index]) return 'Ngày ' + (index + 1) + ' vượt giới hạn ' + hours(limits[index]) + ' giờ OT.';
          if (value > quota[index].limit) return 'Ngày ' + (index+1) + ' vượt trần chung ' + hours(quota[index].limit) + ' giờ.';
          return '';
        });
        overlaps = [];
        form.querySelector('#quota-summary').innerHTML = quota.map((q,i) => {
          const value = minutes[i];
          if (q.used && value > 0) overlaps.push({ ...q, value, day:i+1 });
          if (!issues[i] && !q.used && !q.own?.pending && q.limit) return '';
          const own = q.own?.pending ? ' · Kỳ này đang chờ duyệt ' + hours(q.own.pending) + ' giờ' +
            (q.own.saved ? ', đã lưu ' + hours(q.own.saved) + ' giờ' : '') : '';
          const balance = q.cap == null ? '' : ' · Dự án khác đã dùng ' + hours(q.used) + '/' + hours(q.cap) + ' giờ';
          return `<p class="ot-alert" id="quota-${i}"><strong>Ngày ${i+1}/${month}</strong>${q.used ? ' · ' + esc(q.detail) + balance : ''}${own}
            ${q.limit ? '<br>Có thể chấm ở ' + esc(projectCode) + ' tối đa ' + hours(q.limit) + ' giờ'
              : '<br>Hết hạn mức. Hãy kiểm tra lịch hoặc giảm giờ ở dự án khác.'}
            ${issues[i] ? '<br><strong>' + esc(issues[i]) + '</strong>' : ''}</p>`;
        }).join('');
        inputs.forEach((input, index) => {
          if (form.querySelector('#quota-' + index)) input.setAttribute('aria-describedby','quota-' + index);
          else input.removeAttribute('aria-describedby');
          if (issues[index]) input.setAttribute('aria-invalid', 'true');
          else input.removeAttribute('aria-invalid');
        });
        const error = issues.find(Boolean);
        const unit = unitPicker.value();
        const record = dailyRecord(minutes, types, profile, selection, unit);
        const canSave = !choosing && editable && !error && Boolean(unit) && record.totalMinutes > 0;
        prepared = canSave ? buildPreview(scope, [record]) : null;
        const summary = error ? { ...record, ntMinutes: null, nnMinutes: null, totalMinutes: null } : record;
        form.querySelector('#manual-summary').innerHTML = summaryMarkup([summary], prepared?.alerts);
        form.querySelector('#manual-unit-required').hidden = !editable || Boolean(unit) || !record.totalMinutes;
        const total = form.querySelector('#manual-total');
        total.textContent = error || 'Tổng OT ' + hours(record.totalMinutes) + ' giờ';
        form.querySelector('#fix-day').hidden = !error;
        confirmed.parentElement.hidden = overlaps.length > 0;
        confirmed.disabled = !canSave || overlaps.length > 0;
        saveButton.disabled = !canSave || !overlaps.length;
      }
      updateDraft();
      for (const [index,input] of inputs.entries()) {
        input.oninput = editDraft;
        input.onfocus = () => {
          const summary = form.querySelector('#quota-summary');
          const alert = form.querySelector('#quota-' + index);
          if (alert) summary.scrollTop += alert.getBoundingClientRect().top - summary.getBoundingClientRect().top;
        };
      }
      form.querySelector('#fix-day').onclick = () => {
        const invalid = inputs.find(input => input.getAttribute('aria-invalid') === 'true');
        if (!invalid) return;
        invalid.scrollIntoView({block:'center',inline:'center'});
        invalid.focus({ preventScroll:true });
        invalid.select();
      };
      confirmed.onchange = () => { saveButton.disabled = !prepared || !confirmed.checked; };
      form.onpaste = event => {
        const first = inputs.indexOf(event.target);
        const text = event.clipboardData?.getData('text/plain').replace(/\r?\n$/, '');
        if (first < 0 || !text?.includes('\t') || /[\r\n]/.test(text)) return;
        event.preventDefault();
        const cells = text.split('\t');
        if (first + cells.length > inputs.length) {
          notice('Dãy giờ dán vượt quá số ngày còn lại trong tháng.', true);
          return;
        }
        cells.forEach((value, offset) => { inputs[first + offset].value = value; });
        keepDraft();
        updateDraft();
      };
      form.onsubmit = async event => {
        event.preventDefault();
        if (!prepared || !picker.reportValidity()) return;
        const candidate = prepared;
        if (overlaps.length && !await confirmOverlap(form,overlaps,projectCode,month,prepared.replace)) return;
        if (!form.isConnected || candidate !== prepared) return;
        action(async () => {
          unitPicker.finish();
          if (!prepared || (!overlaps.length && !confirmed.checked)) return;
          const { rows, replace } = prepared;
          const controls = [...picker.querySelectorAll('input, select'), ...inputs, ...unitPicker.controls, confirmed];
          const enabled = controls.filter(control => !control.disabled);
          enabled.forEach(control => { control.disabled = true; });
          try {
            draftStatus.textContent = requiresApproval ? 'Đang gửi duyệt…' : 'Đang lưu OT…';
            if (snapshot.version) {
              const updated = await api.rpc('ot_save_my_entry', { ...periodArgs(selection), p_period_revision: period.revision,
                p_expected_version: snapshot.version, p_entry: rows[0] });
              if (!alive()) return;
              drafts.delete(key);
              buildSheet(selection, updated);
              notice(updated.approval?.state === 'pending' ? 'Đã gửi phiếu OT để duyệt.' : 'Đã lưu OT cho 1 cán bộ.');
            } else {
              await save(scope, rows, replace, () => drafts.delete(key));
            }
          } catch (error) {
            draftStatus.textContent = 'Chưa lưu OT. Nháp vẫn được giữ trên tab này.';
            if (error.code === 'PT409') {
              const latest = await loadPersonalPeriod(selection);
              if (alive() && form.isConnected) buildSheet(selection, latest,
                error.key === 'OT_SHARED_LIMIT' && version === JSON.stringify(latest.version));
            }
            throw error;
          } finally {
            enabled.forEach(control => { control.disabled = false; });
          }
        });
      };
    }
    async function selectPeriod() {
      if (picker.elements.project.value && !picker.checkValidity()) {
        requestId++;
        sheet.replaceChildren();
        periodNotice.textContent = 'Chọn năm OT từ 2026 đến 2100.';
        return;
      }
      const fields = new FormData(picker);
      const project = fields.get('project');
      const year = Number(fields.get('year'));
      const month = Number(fields.get('month'));
      if (sheet.firstElementChild && state.manualScope?.project === project &&
        state.manualScope.year === year && state.manualScope.month === month) return;
      const selection = { project, year, month };
      state.manualScope = selection;
      const id = ++requestId;
      if (!project) {
        buildSheet(selection);
        return;
      }
      showPeriodNotice(selection, findPeriod(project, year, month));
      sheet.innerHTML = '<p class="account-muted" role="status">Đang tải bảng OT…</p>';
      try {
        const snapshot = await loadPersonalPeriod(selection);
        if (alive() && sheet.isConnected && id === requestId) buildSheet(selection, snapshot);
      } catch (error) {
        if (!alive() || !sheet.isConnected || id !== requestId) return;
        sheet.replaceChildren();
        notice(error.message, true);
      }
    }
    picker.onchange = selectPeriod;
    picker.onsubmit = event => event.preventDefault();
    return selectPeriod;
  }
  const excel = root.querySelector('#excel-ot');
  const mapping = root.querySelector('#workbook-mapping');
  excel.onchange = () => { mapping.replaceChildren(); preview.replaceChildren(); };
  excel.onsubmit = event => {
    event.preventDefault();
    action(async () => {
      preview.replaceChildren();
      mapping.replaceChildren();
      const fields = Object.fromEntries(new FormData(excel));
      const scope = excelContext(fields);
      const rows = await readEntries({ year: 'eq.' + scope.year, active: 'eq.true' });
      scope.entries = rows.map(fromDatabase);
      const book = await readExcel(fields.file, { signal: uploadSignal });
      if (!alive()) return;
      renderMapping(mapping, book, review => action(async () => {
        preview.replaceChildren();
        const { records, warnings } = review();
        showExcelPreview(scope, records, warnings);
      }), scope);
    });
  };
}
