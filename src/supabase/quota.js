import { durationValue } from './month-grid.js?v=10';
import { esc, hours, table } from './ui.mjs';

export function dailyQuota(snapshot, scope, projects, count) {
  const rows = snapshot.usage ?? scope.entries.filter(e => e.status === 'active' && e.month === scope.month && e.year === scope.year)
    .flatMap(e => e.days.map(day => ({ day:Number(day.date.slice(-2)), project:e.projectId, saved:day.minutes, pending:0 })));
  return Array.from({length:count}, (_, i) => {
    const day = rows.filter(row => row.day === i + 1);
    const other = day.filter(row => row.project !== scope.project);
    const own = day.find(row => row.project === scope.project);
    const used = other.reduce((sum,row) => sum + Math.max(row.saved, row.pending), 0);
    const cap = snapshot.caps?.[i];
    const limit = Math.min(scope.limits?.[i] ?? 1440, cap == null ? 1440 : Math.max(0,cap-used));
    const detail = other.map(row => {
      const project = projects.find(p => p.id === row.project)?.code ?? 'Dự án khác';
      return project + ' · ' + [row.saved && 'Đã lưu ' + hours(row.saved) + ' giờ',
        row.pending && 'Chờ duyệt ' + hours(row.pending) + ' giờ'].filter(Boolean).join(' · ');
    }).join(' / ');
    return { used, cap, limit, detail, own };
  });
}

export function draftPrompt(draft, version, current, quota, requiresApproval) {
  const conflict = draft.version !== version;
  const saved = new Map(current?.days.map(d => [Number(d.date.slice(-2)),durationValue(d.minutes)]));
  const diff = draft.values.flatMap((value,i) => {
    const active = saved.get(i+1) ?? '';
    const pending = quota[i].own?.pending;
    return active === value && !pending ? [] : [[i+1,active || '—',pending ? durationValue(pending) : '—',value || '—']];
  });
  return `<section class="ot-alert" id="draft-choice">
    <h3>Có nháp chưa lưu</h3>
    <p>${conflict ? 'Bảng OT hoặc phiếu trên Supabase đã thay đổi. Đối chiếu trước khi khôi phục.' :
      'Giờ trong nháp chỉ được lưu trên tab này.'}</p>
    <details ${conflict ? 'open' : ''}><summary>Đối chiếu giờ theo ngày</summary>
      <p>Đơn vị đã lưu · ${esc(current?.unit || '—')}<br>Đơn vị trong nháp · ${esc(draft.unit || '—')}</p>
      ${table(['Ngày','Đã lưu','Chờ duyệt','Nháp'],diff)}</details>
    <div class="account-actions"><button type="button" id="restore-draft" class="primary">Khôi phục nháp</button>
      <button type="button" id="discard-draft">Bỏ nháp</button></div>
    <small>Khôi phục chỉ điền lại biểu mẫu. Bạn cần kiểm tra rồi bấm ${requiresApproval ? 'Gửi duyệt OT' : 'Xác nhận lưu OT'}.</small>
  </section>`;
}

export function confirmOverlap(form, overlaps, project, month, replace) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ot-overlap';
  dialog.setAttribute('aria-labelledby','overlap-heading');
  dialog.innerHTML = `<h3 id="overlap-heading">Chấm OT ở nhiều dự án</h3>
    <p>Bạn có muốn chấm thêm ở ${esc(project)} không? ${replace ? 'Bảng mới sẽ thay thế bản của kỳ này khi có hiệu lực.' : ''}</p>
    ${overlaps.map(item => `<p class="ot-alert"><strong>Ngày ${item.day}/${month} · ${esc(item.detail)}</strong><br>
      Chấm ở ${esc(project)} · ${hours(item.value)} giờ. Tổng dự kiến ${hours(item.used + item.value)}${item.cap == null ? '' : '/' + hours(item.cap)} giờ.</p>`).join('')}
    <form method="dialog" class="account-actions"><button value="cancel" autofocus>Quay lại</button>
      <button value="continue" class="primary">Xác nhận chấm tiếp</button></form>`;
  form.after(dialog);
  dialog.showModal();
  return new Promise(resolve => {
    dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue === 'continue'); };
  });
}
