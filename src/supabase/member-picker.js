import { esc } from './ui.mjs';

const searchKey = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/đ/g, 'd').trim();

export function renderMemberPicker({ accounts = false, inline = false } = {}) {
  const container = inline ? 'fieldset' : 'details';
  const title = inline ? 'legend' : 'summary';
  return `<${container} class="member-picker${accounts ? ' project-account-picker' : ''}">
    <${title}>${accounts ? 'Tài khoản cán bộ' : 'Cán bộ'} · <span data-picked-count aria-live="polite">0 đã chọn</span></${title}>
    <label>${accounts ? 'Tìm theo họ tên, mã cán bộ hoặc email' : 'Tìm theo tên hoặc mã cán bộ'}<input type="search" data-member-search></label>
    <div data-member-options class="member-picker-options" role="group" aria-label="Danh sách cán bộ"></div>
  </${container}><div class="account-actions member-picker-selection" data-member-selection></div>`;
}

export function bindMemberPicker(parent, people, initiallySelected = []) {
  const search = parent.querySelector('[data-member-search]');
  const results = parent.querySelector('[data-member-options]');
  const selected = new Set(initiallySelected.map(String));
  const chips = parent.querySelector('[data-member-selection]');
  function updateSelection() {
    parent.querySelector('[data-picked-count]').textContent = selected.size + ' đã chọn';
    chips.innerHTML = people.filter(person => selected.has(String(person.user_id))).map(person =>
      `<button type="button" data-remove="${esc(person.user_id)}" aria-label="Bỏ chọn ${esc(person.full_name)}">${esc(person.full_name)} ×</button>`).join('');
    for (const button of chips.querySelectorAll('button')) button.onclick = () => {
      selected.delete(button.dataset.remove);
      updateSelection();
      showResults();
      (parent.querySelector('.member-picker summary') ?? search).focus();
    };
  }
  function showResults() {
    const query = searchKey(search.value);
    results.innerHTML = people.filter(person =>
      searchKey([person.full_name, person.employee_code, person.email].join(' ')).includes(query)).map(person =>
      `<label><input type="checkbox" value="${esc(person.user_id)}" ${selected.has(String(person.user_id)) ? 'checked' : ''}>
        <span>${esc(person.full_name)} · ${esc(person.employee_code)}${person.email ? ' · ' + esc(person.email) : ''}${person.group_name ? ' · ' + esc(person.group_name) : ''}</span></label>`)
      .join('') || '<p>Không tìm thấy cán bộ phù hợp.</p>';
    for (const input of results.querySelectorAll('input')) input.onchange = () => {
      if (input.checked) selected.add(input.value);
      else selected.delete(input.value);
      updateSelection();
    };
  }
  search.oninput = showResults;
  search.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
  updateSelection();
  showResults();
  return { values: () => [...selected] };
}

export function bindProjectAccountPicker(form, state, { action, api, refresh, alive, notice }, { projectAdmin = false } = {}) {
  const { project, active } = form.elements;
  const assignments = projectAdmin ? state.projectAdmins : state.memberships;
  const rpc = projectAdmin ? 'ot_set_project_admin' : 'ot_set_member';
  const description = projectAdmin ? 'quyền quản trị dự án' : 'phân công';
  let picker;
  function updatePicker() {
    const assigned = new Set(assignments.filter(row => row.project_id === project.value && row.active).map(row => row.user_id));
    const adding = active.value === 'true';
    const people = state.profiles.filter(profile => project.value && (adding
      ? profile.status === 'active' && profile.employee_code && !profile.deleted_at && !assigned.has(profile.id)
      : assigned.has(profile.id)));
    people.sort((a, b) => a.full_name.localeCompare(b.full_name, 'vi'));
    const search = form.querySelector('[data-member-search]');
    search.value = '';
    search.disabled = !project.value;
    picker = bindMemberPicker(form, people.map(profile => ({ ...profile, user_id: profile.id })));
    if (!project.value) form.querySelector('[data-member-options]').textContent = 'Chọn dự án để xem danh sách tài khoản.';
  }
  project.onchange = active.onchange = updatePicker;
  updatePicker();
  form.onsubmit = event => {
    event.preventDefault();
    const users = picker.values();
    if (!users.length) return notice('Chọn ít nhất một cán bộ.', true);
    const scope = { p_project: project.value, p_active: active.value === 'true' };
    void action(async () => {
      if (!projectAdmin && state.approvalAccess) {
        await api.rpc('ot_set_members', { ...scope, p_users: users });
      } else {
        // Older membership schemas and project admin grants use per-account RPCs.
        let saved = 0;
        for (const user of users) {
          if (!alive()) return;
          try {
            await api.rpc(rpc, { ...scope, p_user: user });
            saved++;
          } catch (error) {
            if (!saved || error.status === 401) throw error;
            await refresh();
            if (alive()) notice(`Đã cập nhật ${description} cho ${saved}/${users.length} cán bộ. ${error.message} Chọn lại dự án để xem các tài khoản còn lại.`, true);
            return;
          }
        }
      }
      if (!alive()) return;
      await refresh();
      if (alive()) notice(`Đã cập nhật ${description} cho ${users.length} cán bộ.`);
    });
  };
}
