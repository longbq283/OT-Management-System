import { icon } from './icons.mjs';
import { buildOTReport } from '../domain/reports.mjs';
import { createOTWorkbook, loadSheetJS } from '../reports/excel-export.mjs';
import { createAttendanceFile } from '../reports/attendance.mjs';
import { download, esc, hours, option, projectOptions, table } from './ui.mjs?v=2';

export function renderReport(state) {
  return `<section class="account-card">
    <h2>Báo cáo và tra cứu OT</h2>
    <form id="report-form">
      <div class="account-grid">
        <label>Năm<input name="year" type="number" min="2000" max="2100" required value="${state.year}"></label>
        <label>Tháng<input name="month" type="number" min="1" max="12" required value="${state.month}"></label>
        <label>Dự án<select name="project">${option('all', 'Tất cả dự án', state.project)}${projectOptions(state.projects, state.project)}</select></label>
        <label>Loại báo cáo<select name="mode">${option('monthly', 'Báo cáo tháng', state.reportMode)}${option('yearly', 'Báo cáo năm', state.reportMode)}</select></label>
        <label>Tìm mã, họ tên hoặc đơn vị<input type="search" name="query" value="${esc(state.query)}"></label>
      </div>
      <div class="report-status"><strong id="report-status" role="status"></strong>
        <button type="button" id="report-retry" hidden>Tải lại</button></div>
      <div class="account-actions">
        <button type="button" id="report-xlsx" class="primary" disabled>${icon("backup")}Xuất Excel</button>
        <button type="button" id="report-csv" disabled>${icon("backup")}Xuất CSV</button>
        ${state.role !== 'member' ? `<button type="button" id="report-attendance" aria-describedby="report-attendance-scope"
          disabled>${icon("review")}Xuất bảng trình ký</button>` : ''}
      </div>
      ${state.role !== 'member' ? '<p class="account-muted" id="report-attendance-scope" aria-live="polite"></p>' : ''}
    </form>
    <div id="report-results"></div>
  </section>`;
}

export function reportResults(state, report, groups) {
  const project = id => state.projects.find(item => item.id === id)?.code || id;
  const annual = state.reportMode === 'yearly';
  const matches = new Set(report.rows.map(row => row.employeeId));
  const pending = groups?.reduce((sum, group) => sum + group.pending, 0);
  return `<div class="report-metrics">
      <p>${icon('time')}Tổng OT theo bộ lọc: <strong>${hours(report.totalMinutes)} giờ</strong></p>
      <button type="button" data-report-jump="report-staff-title">${icon('groups')}Theo bộ lọc<strong>${report.employeeCount} cán bộ</strong></button>
      ${state.role !== 'member' && pending != null ? `<button type="button" data-report-jump="report-groups-title" class="${pending ? 'has-pending' : ''}">${icon('review')}Chờ duyệt cả kỳ<strong>${pending} bảng</strong></button>` : ''}
    </div>
    ${state.role !== 'member' ? `<section aria-labelledby="report-groups-title">
      <h3 id="report-groups-title" tabindex="-1">Nhóm duyệt OT · ${annual ? 'Năm ' + state.year : 'Tháng ' + state.month + '/' + state.year}</h3>
      ${state.query ? '<p class="account-muted">Tìm kiếm lọc danh sách cán bộ và tệp xuất. Số bảng chờ và lời nhắc áp dụng cho cả nhóm trong kỳ.</p>' : ''}
      ${groups === null ? '<p>Cần áp dụng migration nhắc duyệt trong Supabase để xem nhóm và kiểm tra bảng chờ duyệt.</p>'
        : renderReportGroups(state.projects, groups)}
    </section>
    <dialog id="report-pending-detail" aria-labelledby="report-pending-title">
      <div class="pending-heading">
        <h3 id="report-pending-title">Bảng OT chờ duyệt</h3>
        <form method="dialog"><button autofocus>Đóng</button></form>
      </div>
      <label id="report-pending-picker">Bảng chấm<select aria-label="Bảng OT chờ duyệt"></select></label>
      <div id="report-pending-content"></div>
    </dialog>
    <dialog id="report-export-confirm" aria-labelledby="report-export-title">
      <h3 id="report-export-title">Còn bảng OT chờ duyệt</h3>
      <p id="report-export-warning"></p>
      <div id="report-export-groups"></div>
      <p id="report-export-feedback" role="status"></p>
      <form method="dialog" class="account-actions">
        <button value="cancel" autofocus>Quay lại</button><button value="export">Tiếp tục xuất</button>
      </form>
    </dialog>` : ''}
    <h3 id="report-staff-title" tabindex="-1">Chi tiết theo cán bộ</h3>
    ${table(['Mã cán bộ', 'Họ tên', 'Đơn vị (Ban/TT)', 'NT (giờ)', 'NN gồm L (giờ)', 'OT bộ lọc (giờ)', 'OT mọi dự án (giờ)', 'Còn hạn mức năm (giờ)'],
      report.rows.map(row => [row.employeeId, row.name, row.unit, row.unclassifiedMinutes ? '—' : hours(row.ntMinutes),
        row.unclassifiedMinutes ? '—' : hours(row.nnMinutes), hours(row.totalMinutes), hours(row.globalPeriodMinutes),
        hours(row.remainingYearMinutes)]))}
    ${annual ? table(['Mã cán bộ', ...Array.from({ length: 12 }, (_, month) => 'T' + (month + 1))],
      report.rows.map(row => [row.employeeId, ...row.months.map(item => hours(item.selectedMinutes))])) : ''}
    <details${report.warnings.length || report.dayWarnings.length ? ' open' : ''}><summary>Cảnh báo hạn mức và trùng ngày</summary>
      <ul>${report.warnings.map(warning => `<li>${esc(warning.employeeId)} · ${warning.type === 'year' ? 'Năm ' + report.year : 'Tháng ' + warning.month} · vượt ${hours(warning.excessMinutes)} giờ</li>`).join('')}
      ${report.dayWarnings.map(warning => `<li>${esc(warning.employeeId)} · trùng ngày ${esc(warning.date)} · ${esc(warning.projects.map(project).join(', '))}</li>`).join('')}
      ${report.warnings.length || report.dayWarnings.length ? '' : '<li>Chưa có cảnh báo trong phạm vi lọc.</li>'}</ul>
    </details>
    <details><summary>Chi tiết OT theo dự án</summary>${table(['Mã cán bộ', 'Dự án', 'Kỳ', 'OT (giờ)', 'Chi tiết ngày'],
      report.selected.map(row => [row.employeeId, project(row.projectId), row.month + '/' + row.year, hours(row.totalMinutes),
        row.days.map(day => day.date + ' · ' + day.type + ' · ' + hours(day.minutes) + 'h').join('; ') || 'Dữ liệu tổng hợp']))}</details>
    <details><summary>Lịch sử phiên bản</summary>${table(['Mã cán bộ', 'Dự án', 'Kỳ', 'Phiên bản', 'OT (giờ)', 'Trạng thái'],
      state.entries.filter(row => matches.has(row.employeeId) && row.year === state.year && (annual || row.month === state.month)
        && (state.project === 'all' || row.projectId === state.project)).map(row => [
        row.employeeId, project(row.projectId), row.month + '/' + row.year, row.importId,
        hours(row.totalMinutes), row.status === 'active' ? 'Hiện hành' : 'Đã thay thế'
      ]))}</details>
  `;
}

const outcomes = { gmail_sent:'Gmail đã chấp nhận', sent:'Email đã được chấp nhận', failed:'Gửi thất bại', skipped:'Bỏ qua do trùng',
  unknown:'Chưa rõ kết quả gửi', sending:'Đang gửi email…' };

export function renderReportGroups(projects, groups) {
  if (!groups.length) return '<p class="account-muted">Chưa cấu hình nhóm duyệt trong phạm vi này.</p>';
  const pending = groups.reduce((total, group) => total + group.pending, 0);
  return `<p>${pending ? `<strong>${pending} bảng OT đang chờ duyệt.</strong>` : 'Không có bảng OT chờ duyệt.'}</p>
    <div class="table-wrap group-list"><table><thead><tr>
      <th scope="col">Dự án</th><th scope="col">Nhóm</th><th scope="col">Người duyệt chính</th>
      <th scope="col">Người duyệt thay</th><th scope="col">Chờ duyệt</th><th scope="col">Nhắc duyệt</th>
    </tr></thead><tbody>${[...groups].sort((a,b) => b.pending - a.pending).map(group => `<tr>
      <td data-label="Dự án">${esc(projects.find(project => project.id === group.project_id)?.code)}</td>
      <td data-label="Nhóm">${esc(group.name)}</td><td data-label="Duyệt chính">${esc(group.reviewer || '—')}</td><td data-label="Duyệt thay">${esc(group.backup || '—')}</td>
      <td data-label="Chờ duyệt"><span class="period-status" data-open="${!group.pending}">${group.pending}</span></td>
      <td>${group.pending ? `<button type="button" data-remind-group="${esc(group.id)}"
        aria-label="Nhắc duyệt nhóm ${esc(group.name)}">Nhắc duyệt</button>
        <button type="button" data-view-pending="${esc(group.id)}"
          aria-label="Xem bảng chờ duyệt nhóm ${esc(group.name)}">Xem bảng OT</button>` : '—'}
        <output class="delivery" data-delivery="${esc(group.id)}" aria-live="polite">${group.reminded_at
          ? 'Nhắc gần nhất · ' + esc(new Date(group.reminded_at).toLocaleString('vi-VN')) + ' · ' +
            (group.delivery ?? []).map(key => outcomes[key]).filter(Boolean).join(' · ') : ''}</output></td>
    </tr>`).join('')}</tbody></table></div>`;
}

export function getReport(state) {
  return buildOTReport({
    records: state.entries, projects: state.projects, year: state.year,
    month: state.reportMode === 'yearly' ? 0 : state.month, projectId: state.project, query: state.query
  });
}

export async function exportXlsx(state, alive) {
  const XLSX = await loadSheetJS();
  if (!alive()) return;
  const employees = getReport(state).rows;
  const book = createOTWorkbook({
    employees, records: state.entries, projects: state.projects, year: state.year, month: state.month,
    report: state.reportMode, projectId: state.project, query: state.query
  }, XLSX);
  XLSX.writeFile(book, 'bao-cao-ot-' + state.year + '.xlsx');
}

export async function exportAttendance({ project, year, month, calendar, entries }, alive) {
  const XLSX = await loadSheetJS();
  if (!alive()) return;
  const content = createAttendanceFile({ project, year, month, calendar, entries }, XLSX);
  const code = project.code.replace(/[^0-9A-Za-z_-]/g, '-');
  download('Cham-cong-OT-' + code + '-' + year + '-' + String(month).padStart(2, '0') + '.xlsx',
    new Uint8Array(content), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

export function exportCsv(report) {
  const cell = value => {
    const text = String(value);
    return '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
  };
  const data = [['Mã cán bộ', 'Họ tên', 'Tổng OT theo bộ lọc (giờ)', 'Tổng OT mọi dự án (giờ)'],
    ...report.rows.map(row => [row.employeeId, row.name, row.totalMinutes / 60, row.globalPeriodMinutes / 60])];
  download('bao-cao-ot-' + report.year + '.csv', '\ufeff' + data.map(row => row.map(cell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
}
