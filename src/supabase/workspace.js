import { bindYearPickers, currentOTYear } from '../ui/ot-year.mjs';
import { validUploadYear } from '../import/periods.mjs';
import { bindAccountSearch } from './member-picker.js?v=5';
import { icon } from './icons.mjs';
import { draftStore } from './drafts.mjs';
import { approvalPane, groupPane, mountApproval, mountApprovalGroups, renderApprovalDetail, reviewRoute } from './approvals.js?v=9';
import { bindAdmin, bindPeriodAdmin, renderAdmin, renderPeriodAdmin, renderProjectPermissions } from './admin.js?v=15';
import { bindProjectMembers, bindUsers, renderProjectMembers, renderUsers } from './users.js?v=15';
import { renderCalendar, renderCalendarPeriod, bindCommonCaps } from './calendar.js?v=12';
import { defaultLimit, durationMinutes, durationValue, jumpToDay } from './month-grid.js?v=10';
import { bindMigration } from './migration.js?v=8';
import { fromDatabase, periodKey } from './records.mjs';
import { exportAttendance, exportCsv, exportXlsx, getReport, renderReport, reportResults, renderReportGroups } from './report.js?v=15';
import { bindUpload, renderUpload } from './upload.js?v=18';
import { download, option } from './ui.mjs';

const roleNames = { system: 'Quản trị hệ thống', project: 'Quản trị dự án', member: 'Thành viên' };
const roleActions = { system: 'Tài khoản, dự án và báo cáo', project: 'Lịch, nhóm duyệt và báo cáo dự án', member: 'Nhập giờ OT và xem báo cáo cá nhân' };
const shortPaneNames = { calendar:'Lịch OT', groups:'Nhóm duyệt', import:'Excel', members:'Thành viên', review:'Duyệt OT' };
const roleRoutes = new Map([['#nhap-ot', 'member'], ['#cau-hinh-du-an', 'project']]);
const noProjectRole = '<span class="account-muted project-role-state">Quản trị dự án · Chưa được cấp quyền</span>';
const optionalTable = promise => Promise.resolve(promise).catch(error => {
  if (error.status === 404 && error.code === 'PGRST205') return null;
  throw error;
});
const isMissingRpc = error => error.code === 'PGRST202' || (error.status === 404 && !error.code);

export function mountWorkspace(root, { api, profile, notice, expire }) {
  const today = new Date();
  const state = { year: currentOTYear(today), month: today.getMonth() + 1,
    project: 'all', reportMode: 'monthly', query: '', role: null,
    calendarYear: currentOTYear(today), calendarMonth: today.getMonth() + 1 };
  const uploads = new AbortController();
  let closed = false;
  let busy = false;
  let route = reviewRoute(location.hash);
  let requestedRole = route ? 'member' : roleRoutes.get(location.hash);
  function followLink() {
    route = reviewRoute(location.hash);
    if (!route || !alive()) return;
    requestedRole = 'member';
    void action(refresh);
  }
  window.addEventListener('hashchange', followLink);
  bindYearPickers(root, uploads.signal);
  root.addEventListener('click', jumpToDay, { signal: uploads.signal });
  const alive = () => !closed && api.userId === profile.id;
  const findPeriod = (project, year, month) => state.periodIndex.get(periodKey(project, year, month));
  const findCalendar = (project, year, month) => state.calendarIndex.get(periodKey(project, year, month))?.days;
  const findLimits = (project, year, month) => state.calendarIndex.get(periodKey(project, year, month))?.limit_minutes
    ?? (state.limitsEnabled ? findCalendar(project, year, month)?.map(defaultLimit) : undefined);
  const on = (selector, event, handler) => root.querySelector(selector).addEventListener(event, handler);

  function scoped(table, query, projects = state.projects.map(item => item.id)) {
    if (state.role === 'system') return api.list(table, query);
    if (!projects.length) return Promise.resolve([]);
    const field = table === 'ot_projects' ? 'id' : 'project_id';
    return api.list(table, { [field]: 'in.(' + projects.join(',') + ')', ...query });
  }

  function readEntries(query = {}) {
    return scoped('ot_entries', { select: '*', order: 'id.desc',
      ...(state.role === 'member' && { user_id: 'eq.' + profile.id }), ...query });
  }

  async function readCalendars(query = {}, projects) {
    const read = select => optionalTable(scoped('ot_period_calendars',
      { select, order: 'project_id.asc,year.asc,month.asc', ...query }, projects));
    const columns = 'project_id,year,month,days';
    try {
      const calendars = await read(columns + ',limit_minutes');
      return { calendars, limitsEnabled: calendars !== null };
    } catch (error) {
      if (error.code !== '42703' && error.code !== 'PGRST204') throw error;
      return { calendars: await read(columns), limitsEnabled: false };
    }
  }

  async function action(run) {
    if (busy || !alive()) return;
    busy = true;
    notice();
    const buttons = [...root.querySelectorAll('button')].filter(button => !button.disabled && !button.closest('dialog:not([open])'));
    buttons.forEach(button => { button.disabled = true; });
    try {
      await run();
    } catch (error) {
      if (alive()) {
        if (error.status === 401) expire(error);
        else notice(error.message, true);
      }
    } finally {
      busy = false;
      buttons.forEach(button => {
        button.disabled = button.dataset.locked === 'true';
      });
    }
  }

  function roleNavigation() {
    return `<nav class="account-actions" aria-label="Vai trò làm việc">${state.roles.map(role =>
      `<button type="button" data-role="${role}" aria-current="${state.role === role}">${icon(role)}${roleNames[role]}</button>`).join('')}
      ${state.roles.includes('project') ? '' : noProjectRole}
      <button type="button" id="refresh-ot" title="Tải lại dữ liệu" aria-label="Tải lại dữ liệu">${icon("refresh")}<span>Tải lại dữ liệu</span></button></nav>`;
  }

  function bindNavigation() {
    for (const button of root.querySelectorAll('[data-role]')) {
      button.onclick = () => action(async () => {
        const next = button.dataset.role;
        if (!state.roles.includes(next) || state.role === next) return;
        // Replace the previous workspace immediately, including any drafts and private report markup.
        root.innerHTML = '<p>Đang mở giao diện…</p>';
        Object.assign(state, { role: next, pane: null, project: 'all', query: '', reportMode: 'monthly', calendarProject: null, manualScope: null });
        await refresh();
      });
    }
    on('#refresh-ot', 'click', () => action(async () => {
      await refresh();
      if (alive()) notice('Đã tải dữ liệu mới nhất.');
    }));
  }

  function render() {
    const central = state.role === 'system';
    const member = state.role === 'member';
    const canManage = state.role === 'project' || central;
    const reviewer = member && state.approvalAccess?.review_projects.length;
    const open = new Set([...root.querySelectorAll('details[open] > summary')].map(summary => summary.textContent));
    const calendar = canManage && state.projects.length && state.calendars !== null;
    const upload = central || (member && state.projects.length);
    if (!state.role) {
      root.innerHTML = `<section class="account-card"><h2>Chọn vai trò làm việc</h2>
        <div class="workspace-role-options">${state.roles.map(role => `<button type="button" data-role="${role}">
          ${icon(role)}<strong>${roleNames[role]}</strong><span>${roleActions[role]}</span></button>`).join('')}</div>
        ${state.roles.includes('project') ? '' : '<p>' + noProjectRole + '. Quản trị hệ thống có thể cấp tại Quản lý → Phân quyền quản trị dự án.</p>'}
        <button type="button" id="refresh-ot">Tải lại quyền</button>
      </section>`;
      bindNavigation();
      return;
    }
    const panes = [
      ...(canManage ? [['calendar', 'Lịch & kỳ nhập', calendar ? '<div id="role-calendar"></div>' :
        `<section class="account-card"><h2>Lịch và kỳ nhập OT</h2><p>${state.calendars === null
          ? 'Cần áp dụng migration lịch làm việc trong Supabase.'
          : 'Chưa có dự án để cấu hình lịch.'}</p>
          ${state.calendars === null && !central ? renderPeriodAdmin(state, state.projects) : ''}</section>`]] : []),
      ...(member ? [['entry', 'Nhập OT', upload ? renderUpload(state, profile)
        : '<section class="account-card"><h2>Nhập OT cá nhân</h2><p>Bạn chưa có dự án được phân công. Quản trị hệ thống cần thêm bạn vào danh sách thành viên của dự án.</p></section>']] : []),
      ['report', 'Báo cáo', renderReport(state, null)],
      ...(central ? [['management', 'Quản lý', renderAdmin(state) + renderUsers(state) + renderProjectPermissions(state)],
        ['import', 'Nhập Excel', renderUpload(state, profile) + `<section class="account-card">
          <details><summary>Chuyển dữ liệu cũ</summary>
            <p>Chọn bản sao từ IndexedDB hoặc JSON dùng chung đã tải riêng.</p>
            <form id="legacy-migration">
              <label>JSON sao lưu cũ<input type="file" name="file" accept=".json,application/json" required></label>
              <button class="primary">Kiểm tra bản sao và đối chiếu</button>
            </form><div id="migration-preview"></div>
          </details></section>`]] : []),
      ...(state.role === 'project' ? [['members', 'Thành viên dự án', renderProjectMembers(state)]] : []),
      ...(canManage ? [['groups', 'Cấu hình nhóm duyệt', state.approvalAccess ? groupPane :
        '<section class="account-card"><h2>Cấu hình nhóm duyệt</h2><p>Cần chạy migration 202611270002_members_and_ot_approval.sql trên Supabase.</p></section>']] : []),
      ...(reviewer ? [['review', 'Duyệt bảng chấm OT', approvalPane]] : []),
      ...(member && !reviewer ? [['backup', 'Sao lưu', `<section class="account-card"><h2>Sao lưu dữ liệu</h2>
        <p>Bản JSON chứa dữ liệu trong phạm vi vai trò đang sử dụng.</p>
        <button type="button" id="export-backup">Tải JSON sao lưu</button>
      </section>`]] : [])
    ];
    if (!panes.some(([id]) => id === state.pane)) state.pane = panes[0][0];
    root.innerHTML = `<aside class="workspace-menu">${roleNavigation()}<nav class="workspace-panes" aria-label="Chức năng">
      ${panes.map(([id, label]) => `<button type="button" data-pane="${id}" aria-controls="pane-${id}"
        aria-label="${label}" aria-current="${state.pane === id ? 'page' : 'false'}">${icon(id)}
        <span class="pane-label">${label}</span><span class="pane-short">${shortPaneNames[id] ?? label}</span></button>`).join('')}
    </nav></aside>` + panes.map(([id, , content]) =>
      `<div id="pane-${id}" data-workspace-pane="${id}" ${state.pane === id ? '' : 'hidden'}>${content}</div>`).join('');
    bindNavigation();
    const loadProjectMembers = state.role === 'project' ? bindProjectMembers(root, state, { action, api, alive, notice, expire }) : null;
    const approvalOptions = { api,action,alive,notice,refresh };
    const loads = { groups:mountApprovalGroups(root.querySelector('#approval-groups'),state,approvalOptions),
      review:mountApproval(root.querySelector('#approval-requests'),state,approvalOptions), report: () => scheduleReport() };
    const options = { action, api, alive, findPeriod, findCalendar, findLimits, refresh, notice,
      readEntries, readCalendars, uploadSignal: uploads.signal };
    if (upload) loads.entry = bindUpload(root, state, profile, options);
    async function loadActivePane() {
      if (state.pane === 'members') await loadProjectMembers?.();
      else await loads[state.pane]?.();
    }
    for (const button of root.querySelectorAll('[data-pane]')) {
      button.onclick = () => {
        if (busy) return;
        state.pane = button.dataset.pane;
        notice();
        for (const item of root.querySelectorAll('[data-pane]')) {
          const current = item.dataset.pane === state.pane;
          item.setAttribute('aria-current', current ? 'page' : 'false');
          root.querySelector('#pane-' + item.dataset.pane).hidden = !current;
        }
        window.scrollTo({top:0});
        void action(loadActivePane);
      };
    }
    for (const summary of root.querySelectorAll('details > summary')) {
      if (open.has(summary.textContent)) summary.parentElement.open = true;
    }

    function approvalScope({ project, year, month, reportMode }) {
      return {
        p_projects: state.projects.filter(item => project === 'all' || item.id === project).map(item => item.id),
        p_year: year, p_month: reportMode === 'yearly' ? null : month, p_project_role: !central
      };
    }

    async function readApprovalGroups(scope) {
      if (member || !scope.p_projects.length) return [];
      try {
        return await api.rpc('ot_report_approval_groups', scope);
      } catch (error) {
        if (isMissingRpc(error)) return null;
        throw error;
      }
    }

    function bindApprovalActions(container, groups, scope, feedback) {
      const sendScope = group => ({
        p_project: group.project_id, p_group: group.id, p_year: scope.p_year,
        p_month: scope.p_month, p_project_role: scope.p_project_role
      });
      for (const button of container.querySelectorAll('[data-remind-group]')) {
        const group = groups.find(item => item.id === button.dataset.remindGroup);
        const showResult = message => {
          if (!button.isConnected) return;
          for (const output of root.querySelectorAll('[data-delivery]')) {
            if (output.dataset.delivery === group.id) output.textContent = message;
          }
        };
        button.onclick = () => action(async () => {
          try {
            showResult('Đang gửi nhắc duyệt…');
            const { count, email, sent, recipients, provider, failed, unknown, recordFailed, skipped = 0 } = await api.remindApproval(sendScope(group));
            if (!alive() || !button.isConnected) return;
            if (!count) {
              showResult('Không còn bảng OT chờ duyệt.');
              feedback('Không còn bảng OT chờ duyệt trong nhóm này.');
              return;
            }
            const prefix = 'Đã gửi nhắc duyệt trong ứng dụng cho ' + count + ' bảng OT.';
            const delivery = [];
            if (email === 'unconfigured') delivery.push('Chưa cấu hình dịch vụ gửi email.');
            else if (email === 'failed') delivery.push('Gửi thất bại.');
            else if (!recipients) delivery.push('Không có người nhận đủ điều kiện gửi email.');
            if (sent) delivery.push((provider === 'gmail' ? 'Gmail đã chấp nhận ' : 'Dịch vụ email tiếp nhận ') + sent + '/' + recipients + ' email.');
            if (skipped) delivery.push('Bỏ qua do trùng · ' + skipped + ' lượt trong 30 phút.');
            if (failed || email === 'gmail_auth_failed') delivery.push('Gửi thất bại · ' + (failed || 1) + ' email.' +
              (email === 'gmail_auth_failed' ? ' Gmail từ chối đăng nhập.' : ''));
            if (unknown) delivery.push('Chưa rõ kết quả · ' + unknown + ' email. Chờ 30 phút trước khi gửi lại.');
            if (recordFailed) delivery.push('Chưa ghi được kết quả gửi lên máy chủ.');
            showResult('Nhắc gần nhất · ' + new Date().toLocaleString('vi-VN') + ' · ' + delivery.join(' '));
            if (button.isConnected) feedback(prefix + ' ' + delivery.join(' '));
          } catch (error) {
            showResult(error.message);
            if (alive() && error.status !== 401) feedback(error.message, true);
            else throw error;
          }
        });
      }
      for (const button of container.querySelectorAll('[data-view-pending]')) {
        const group = groups.find(item => item.id === button.dataset.viewPending);
        button.onclick = () => action(async () => {
          try {
            const rows = await api.rpc('ot_report_pending_requests', sendScope(group));
            if (!alive() || !button.isConnected) return;
            const dialog = root.querySelector('#report-pending-detail');
            const picker = dialog.querySelector('#report-pending-picker');
            const select = picker.querySelector('select');
            const detail = dialog.querySelector('#report-pending-content');
            dialog.querySelector('h3').textContent = 'Bảng OT chờ duyệt · ' + group.name;
            picker.hidden = !rows.length;
            select.innerHTML = rows.map(item => option(item.id,
              item.row.full_name + ' · ' + item.row.employee_code + ' · ' + item.month + '/' + item.year)).join('');
            select.onchange = () => {
              const item = rows.find(request => request.id === select.value);
              if (item) detail.innerHTML = renderApprovalDetail(item, item.year, item.month);
            };
            detail.textContent = rows.length ? '' : 'Không còn bảng OT chờ duyệt trong nhóm này.';
            if (rows.length) select.dispatchEvent(new Event('change'));
            dialog.showModal();
            dialog.addEventListener('close', () => button.focus(), { once:true });
          } catch (error) {
            if (alive() && error.status !== 401) feedback(error.message, true);
            else throw error;
          }
        });
      }
    }

    async function confirmExport(scope, run, current, trigger) {
      const groups = await readApprovalGroups(scope);
      if (!current()) return;
      const pending = groups?.filter(group => group.pending > 0) ?? [];
      if (!pending.length) return run();
      const dialog = root.querySelector('#report-export-confirm');
      const groupPanel = dialog.querySelector('#report-export-groups');
      const feedback = dialog.querySelector('#report-export-feedback');
      const periodLabel = scope.p_month === null ? 'năm ' + scope.p_year : 'tháng ' + scope.p_month + '/' + scope.p_year;
      dialog.querySelector('#report-export-warning').textContent =
        'Tệp xuất cho ' + periodLabel + ' chỉ gồm giờ OT đã lưu. Bạn có thể gửi nhắc duyệt trước khi xuất.';
      groupPanel.innerHTML = renderReportGroups(state.projects, pending);
      feedback.textContent = '';
      bindApprovalActions(groupPanel, pending, scope, (message, error) => {
        feedback.textContent = message;
        if (error) notice(message, true);
      });
      dialog.returnValue = '';
      dialog.showModal();
      dialog.addEventListener('close', () => {
        if (current() && dialog.returnValue === 'export') void action(run).finally(() => trigger?.focus());
        else trigger?.focus();
      }, { once: true });
    }

    // Keep the controls mounted so typing, IME composition and focus survive a response.
    const form = root.querySelector('#report-form');
    const results = root.querySelector('#report-results');
    const status = form.querySelector('#report-status');
    const retry = form.querySelector('#report-retry');
    const hint = form.querySelector('#report-attendance-scope');
    // Keep report shortcuts local. Changing the hash here would lose the review link.
    results.addEventListener('click', event => {
      const shortcut = event.target.closest('[data-report-jump]');
      if (!shortcut) return;
      const heading = results.querySelector('#' + shortcut.dataset.reportJump);
      heading.focus({ preventScroll:true });
      heading.scrollIntoView({block:'start'});
    });
    let sequence = 0;
    let timer;
    function lockExports(loading, signing = false) {
      for (const button of form.querySelectorAll('#report-xlsx,#report-csv,#report-attendance')) {
        button.disabled = loading || (button.id === 'report-attendance' && !signing);
        button.dataset.locked = String(button.disabled);
      }
    }
    function scheduleReport(delay = 0) {
      const id = ++sequence;
      clearTimeout(timer);
      const fields = form.elements;
      const annual = fields.mode.value === 'yearly';
      fields.month.disabled = annual;
      const project = state.projects.find(p => p.id === fields.project.value);
      const filters = { project: fields.project.value, year: Number(fields.year.value),
        month: annual ? state.month : fields.month.valueAsNumber, reportMode: fields.mode.value, query: fields.query.value.trim() };
      const current = () => alive() && form.isConnected && id === sequence && state.pane === 'report';
      lockExports(true);
      retry.hidden = true;
      results.replaceChildren();
      form.removeAttribute('aria-busy');
      if (hint) hint.textContent = '';
      if (!form.checkValidity() || !validUploadYear(filters.year) || (!project && filters.project !== 'all')) {
        status.textContent = !project && filters.project !== 'all' ? 'Dự án ngoài phạm vi truy cập.'
          : 'Chọn năm từ 2026 đến 2100 và nhập tháng từ 1 đến 12.';
        return;
      }
      form.setAttribute('aria-busy', 'true');
      status.textContent = 'Đang tải báo cáo…';
      timer = setTimeout(async () => {
        if (!current()) return;
        try {
          const scope = approvalScope(filters);
          const [raw, groups] = await Promise.all([
            readEntries({ year: 'eq.' + filters.year,
              ...(!annual && { or: '(active.eq.true,month.eq.' + filters.month + ')' }) }),
            readApprovalGroups(scope)
          ]);
          if (!current()) return;
          const snapshot = { ...state, ...filters, entries: raw.map(fromDatabase) };
          const report = getReport(snapshot);
          form.removeAttribute('aria-busy');
          results.innerHTML = reportResults(snapshot, report, groups);
          Object.assign(state, filters, { entries: snapshot.entries });
          const period = annual ? 'Năm ' + filters.year : 'Tháng ' + filters.month + '/' + filters.year;
          status.textContent = 'Phạm vi xuất · ' + (project ? project.code + ' · ' + project.name : 'Tất cả dự án')
            + ' · ' + period + (filters.query ? ' · Tìm “' + filters.query + '”' : '');
          const signing = project && !annual && !filters.query;
          if (hint) hint.textContent = annual ? 'Để xuất bảng trình ký, chọn một dự án cụ thể và Báo cáo tháng.'
            : !project ? 'Để xuất bảng trình ký, chọn một dự án cụ thể trong ô Dự án.'
            : filters.query ? 'Xóa nội dung tìm kiếm để xuất bảng trình ký cho toàn bộ cán bộ trong kỳ.'
            : 'Bảng trình ký gồm toàn bộ giờ OT đã lưu của dự án trong tháng đã chọn.';
          const start = run => {
            const trigger = document.activeElement;
            if (current()) void action(() => member ? run() : confirmExport(scope, run, current, trigger));
          };
          form.querySelector('#report-xlsx').onclick = () => start(() => exportXlsx(snapshot, current));
          form.querySelector('#report-csv').onclick = () => start(() => exportCsv(report));
          if (!member) {
            bindAccountSearch(results.querySelector('#report-pending-picker select'),'Bảng chấm');
            bindApprovalActions(results, groups ?? [], scope, notice);
            form.querySelector('#report-attendance').onclick = () => signing && start(async () => {
              const { year, month } = filters;
              const { calendars } = await readCalendars({ project_id: 'eq.' + project.id, year: 'eq.' + year, month: 'eq.' + month });
              if (current()) await exportAttendance({ project, year, month, calendar: calendars?.[0]?.days, entries: report.selected }, current);
            });
          }
          lockExports(false, signing);
        } catch (error) {
          if (!current()) return;
          form.removeAttribute('aria-busy');
          if (error.status === 401) return expire(error);
          status.textContent = 'Không tải được báo cáo. ' + error.message;
          retry.hidden = false;
        }
      }, delay);
    }
    form.onsubmit = event => { event.preventDefault(); scheduleReport(); };
    form.oninput = event => { if (event.target.tagName === 'INPUT') scheduleReport(event.target.name === 'query' ? 300 : 0); };
    for (const select of form.querySelectorAll('select')) select.onchange = () => scheduleReport();
    retry.onclick = () => scheduleReport();
    if (root.querySelector('#export-backup')) on('#export-backup', 'click', () => action(async () => {
      const [entries, { calendars }] = await Promise.all([readEntries(), readCalendars()]);
      if (!alive()) return;
      const snapshot = { format: 'ot-management-supabase-export', schemaVersion: 1, exportedAt: new Date().toISOString(),
        projects: state.projects, entries, periods: state.periods, calendars };
      download('ot-supabase-backup.json', JSON.stringify(snapshot, null, 2), 'application/json');
    }));
    if (canManage) {
      const submit = (selector, rpc, payload, message) => on(selector, 'submit', event => {
        event.preventDefault();
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        action(async () => {
          await api.rpc(rpc, payload(fields));
          if (!alive()) return;
          await refresh();
          if (alive()) notice(message);
        });
      });
      if (state.calendars === null) bindPeriodAdmin(submit, findPeriod);
      if (central) {
        bindAdmin(root, state, { submit, action, api, refresh, alive, notice });
        bindUsers(root, state, { submit, action, api, refresh, alive, notice });
        bindMigration(root, state, options);
      }
    }
    if (calendar) renderCalendarEditor();
    return loadActivePane();
  }

  function renderCalendarEditor() {
    root.querySelector('#role-calendar').innerHTML = renderCalendar(state);
    const scope = root.querySelector('#calendar-scope');
    scope.onsubmit = event => event.preventDefault();
    function selectCalendarPeriod() {
      if (busy || !scope.checkValidity()) return;
      const fields = new FormData(scope);
      const project = fields.get('project');
      const year = Number(fields.get('year'));
      const month = Number(fields.get('month'));
      if (state.calendarProject === project && state.calendarYear === year && state.calendarMonth === month) return;
      Object.assign(state, { calendarProject: project, calendarYear: year, calendarMonth: month });
      renderCalendarContent();
    }
    scope.onchange = selectCalendarPeriod;
    renderCalendarContent();
  }

  function renderCalendarContent() {
    const content = root.querySelector('#calendar-content');
    const showYear = Boolean(content.querySelector('details[open]:has(.calendar-year)'));
    content.innerHTML = renderCalendarPeriod(state, findPeriod, findCalendar, findLimits);
    content.querySelector('details').open = showYear;
    bindCommonCaps(content,state,{action,api,alive,notice});
    const scope = root.querySelector('#calendar-scope');
    const periodButton = root.querySelector('#calendar-period');
    if (periodButton) periodButton.onclick = () => {
      if (!scope.reportValidity()) return;
      action(async () => {
        const { calendarProject: project, calendarYear: year, calendarMonth: month } = state;
        const period = findPeriod(project, year, month);
        await api.rpc('ot_set_period', { p_project: project, p_year: year, p_month: month,
          p_open: !period?.is_open, p_expected_revision: period?.revision ?? 0 });
        if (!alive()) return;
        await refresh();
        if (alive()) notice('Đã lưu trạng thái kỳ.');
      });
    };
    function markCalendarDraft() {
      root.querySelector('#calendar-draft').hidden = false;
      if (periodButton) periodButton.disabled = true;
    }
    const limits = [...root.querySelectorAll('#calendar-days input[name=limit]:not([readonly])')];
    for (const input of limits) input.oninput = markCalendarDraft;
    for (const select of root.querySelectorAll('#calendar-days select:not(:disabled)')) {
      select.onchange = () => {
        const cell = select.closest('td');
        const index = cell.cellIndex;
        const limit = limits[index - 1];
        if (limit && durationMinutes(limit.value) === defaultLimit(cell.dataset.dayType)) {
          limit.value = durationValue(defaultLimit(select.value));
        }
        for (const row of select.closest('table').rows) row.cells[index].dataset.dayType = select.value;
        markCalendarDraft();
      };
    }
    on('#calendar-days', 'submit', event => {
      event.preventDefault();
      if (!scope.reportValidity()) return;
      const fields = new FormData(event.currentTarget);
      const days = fields.getAll('day');
      if (!days.length) return;
      action(async () => {
        const { calendarProject: project, calendarYear: year, calendarMonth: month } = state;
        const payload = {
          p_project: project, p_year: year, p_month: month, p_days: days,
          p_expected_revision: findPeriod(project, year, month)?.revision ?? 0
        };
        if (state.limitsEnabled) {
          const values = fields.getAll('limit').map(durationMinutes);
          if (values.length !== days.length) throw Error('Cần nhập giới hạn cho từng ngày trong tháng.');
          const invalid = values.indexOf(null);
          if (invalid !== -1) throw Error('Giới hạn giờ ngày ' + (invalid + 1) + ' cần từ 0 đến 24 giờ.');
          await api.rpc('ot_set_calendar_with_limits', { ...payload, p_limit_minutes: values });
        } else {
          await api.rpc('ot_set_calendar', payload);
        }
        if (!alive()) return;
        await refresh();
        if (alive()) notice('Đã lưu lịch làm việc tháng ' + month + '/' + year + '.');
      });
    });
  }

  async function refresh() {
    if (!root.querySelector('button')) {
      root.innerHTML = '<p>Đang tải dữ liệu OT…</p><button type="button" id="retry-ot">Tải lại dữ liệu</button>';
      on('#retry-ot', 'click', () => action(refresh));
    }
    const [own] = await api.list('ot_profiles', { select: 'id,role,status,employee_code', id: 'eq.' + profile.id });
    if (!alive()) return;
    if (own?.status !== 'active' || own.role !== profile.role || own.employee_code !== profile.employee_code) {
      expire(Error('Quyền tài khoản đã thay đổi. Vui lòng đăng nhập lại.'));
      return;
    }
    const ownGrant = { user_id: 'eq.' + profile.id, active: 'eq.true', select: 'project_id', order: 'project_id.asc' };
    const [membership, grants, approvalAccess] = await Promise.all([
      api.list('ot_project_members', ownGrant), optionalTable(api.list('ot_project_admins', ownGrant)),
      api.rpc('ot_approval_home',{}).catch(error => {
        if (isMissingRpc(error)) return null;
        throw error;
      })
    ]);
    if (!alive()) return;
    state.approvalAccess = approvalAccess;
    state.roles = [
      ...(own.role === 'admin' ? ['system'] : []),
      ...(grants?.length ? ['project'] : []),
      ...(own.employee_code ? ['member'] : [])
    ];
    if (requestedRole) {
      if (state.roles.includes(requestedRole)) state.role = requestedRole;
      else notice('Tài khoản chưa có quyền ' + roleNames[requestedRole] + '.', true);
      requestedRole = null;
    }
    if (route) {
      if (state.role === 'member' && approvalAccess?.review_projects.includes(route.project) &&
        membership.some(grant => grant.project_id === route.project)) {
        Object.assign(state, { pane:'review', approvalProject:route.project, approvalYear:route.year,
          approvalMonth:route.months[0], approvalStatus:'pending', reviewLink:route });
      } else {
        state.pane = null;
        state.reviewLink = null;
        notice('Bạn không có quyền duyệt dự án trong lời nhắc. Hãy kiểm tra tài khoản đang đăng nhập.',true);
      }
      route = null;
    }
    if (!state.roles.includes(state.role)) state.role = state.roles.length === 1 ? state.roles[0] : null;
    if (!state.role) {
      render();
      return;
    }

    const central = state.role === 'system';
    const member = state.role === 'member';
    const scope = (member ? membership : grants ?? []).map(grant => grant.project_id);
    const [projects, periods, profiles, memberships, audit, projectAdmins, { calendars, limitsEnabled }, invitations] = await Promise.all([
      scoped('ot_projects', { select: 'id,code,name,description,status', order: 'code.asc,id.asc' }, scope),
      scoped('ot_periods', { select: 'project_id,year,month,is_open,revision,data_revision', order: 'project_id.asc,year.asc,month.asc' }, scope),
      central ? api.list('ot_profiles', { select: 'id,email,full_name,requested_employee_code,employee_code,role,status' + (approvalAccess ? ',organization_unit,deleted_at' : ''), order: 'id.asc' }) : [],
      central ? api.list('ot_project_members', { select: 'project_id,user_id,active', order: 'project_id.asc,user_id.asc' }) : [],
      central ? api.list('ot_audit_events', { select: '*', order: 'id.desc' }) : [],
      central && grants !== null ? api.list('ot_project_admins', { select: 'project_id,user_id,active', order: 'project_id.asc,user_id.asc' }) : null,
      member ? { calendars: null, limitsEnabled: false } : readCalendars({}, scope),
      central ? optionalTable(api.list('ot_user_invitations', { select: 'email,full_name,employee_code', order: 'email.asc' })) : null
    ]);
    if (!alive()) return;
    if (!projects.some(project => project.id === state.project)) state.project = 'all';
    if (!projects.some(project => project.id === state.calendarProject)) state.calendarProject = projects[0]?.id;
    const byPeriod = items => new Map(items.map(item => [periodKey(item.project_id, item.year, item.month), item]));
    const calendarIndex = byPeriod(calendars ?? []);
    if (member && !state.manualScope) {
      const active = projects.filter(project => project.status === 'active');
      const activeIds = new Set(active.map(project => project.id));
      const openPeriods = periods.filter(period => period.is_open && validUploadYear(period.year) && activeIds.has(period.project_id));
      const current = openPeriods.find(period => period.year === currentOTYear(today) && period.month === today.getMonth() + 1);
      const selected = current ?? openPeriods.sort((a, b) => b.year - a.year || b.month - a.month)[0];
      const last = draftStore(profile.id).last();
      if (last && activeIds.has(last.project) && Number.isInteger(last.month) && last.month >= 1 && last.month <= 12 &&
        Number.isInteger(last.year) && validUploadYear(last.year)) state.manualScope = last;
      else if (selected) {
        state.manualScope = { project: selected.project_id, year: selected.year, month: selected.month };
        Object.assign(state, { year: selected.year, month: selected.month });
      }
      else if (active.length === 1) state.manualScope = { project: active[0].id, year: state.year, month: state.month };
    }
    Object.assign(state, { projects, periods, entries: [], profiles, memberships, audit,
      projectAdmins, invitations, calendars, limitsEnabled, calendarIndex, periodIndex: byPeriod(periods) });
    await render();
  }

  root.innerHTML = '<section class="account-card"><p>Đang tải dữ liệu OT…</p><button type="button" id="retry-ot">Tải lại dữ liệu</button></section>';
  root.querySelector('#retry-ot').onclick = () => action(refresh);
  return {
    load: () => action(refresh),
    close() {
      window.removeEventListener('hashchange', followLink);
      closed = true;
      uploads.abort();
      root.replaceChildren();
    }
  };
}
