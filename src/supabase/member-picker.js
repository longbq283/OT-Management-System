import { esc } from './ui.mjs';

const searchKey = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/đ/g, 'd').trim();

let nextPicker = 0;

// Keep the scoped select as the source of truth. A query is never a form value.
export function bindAccountSearch(select, label, withEmail = false) {
  const id = 'person-' + ++nextPicker;
  const field = document.createElement('div');
  field.className = 'person-field';
  const hint = withEmail ? 'Tìm tên, mã cán bộ hoặc email' : 'Tìm tên hoặc mã cán bộ';
  field.innerHTML = `<label for="${id}">${esc(label)}</label>
    <button type="button" id="${id}" aria-expanded="false" aria-controls="${id}-panel"></button>
    <div id="${id}-panel" class="person-panel" hidden>
      <input type="search" role="combobox" aria-label="${esc(label)} · ${hint}" placeholder="${hint}"
        autocomplete="off" aria-autocomplete="list" aria-expanded="true" aria-controls="${id}-list">
      <div id="${id}-list" class="person-options" role="listbox" aria-label="${esc(label)}"></div>
      <small role="status"></small>
    </div>`;
  select.before(field);
  select.hidden = true;
  const trigger = field.querySelector('button');
  const panel = field.querySelector('.person-panel');
  const search = field.querySelector('input');
  const list = field.querySelector('[role=listbox]');
  const status = field.querySelector('small');
  let items = [];
  let cursor = -1;
  function sync() {
    const text = select.selectedOptions[0]?.textContent ?? '';
    trigger.textContent = text;
    trigger.title = text;
    trigger.setAttribute('aria-label', label + ' · ' + text);
    trigger.classList.toggle('empty', !select.value);
  }
  function close(focus = false) {
    panel.hidden = true;
    trigger.setAttribute('aria-expanded','false');
    search.removeAttribute('aria-activedescendant');
    list.replaceChildren();
    items = [];
    if (focus) trigger.focus({preventScroll:true});
  }
  function highlight(index) {
    list.children[cursor]?.classList.remove('highlighted');
    cursor = index;
    const active = list.children[index];
    if (!active) return search.removeAttribute('aria-activedescendant');
    active.classList.add('highlighted');
    search.setAttribute('aria-activedescendant',active.id);
    const row = active.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
  }
  function filter() {
    const query = searchKey(search.value).replace(/\s+/g, ' ');
    const words = query.split(' ');
    // Prefer a complete name over unrelated digits in an employee code or period.
    const matches = items.filter(item => words.every(word => item.key.includes(word)));
    if (words.length > 1) matches.sort((a,b) => Number(b.key.includes(query)) - Number(a.key.includes(query)));
    list.innerHTML = matches.map(({option}) =>
      `<div role="option" id="${id}-${option.index}" data-index="${option.index}" aria-selected="${option.selected}">${esc(option.text)}</div>`
    ).join('');
    status.textContent = matches.length ? '' : 'Không tìm thấy kết quả phù hợp.';
    list.scrollTop = 0;
    highlight(query ? 0 : Math.max(0, matches.findIndex(item => item.option.selected)));
  }
  function open() {
    if (!panel.hidden) return;
    const allowClear = !select.required && Boolean(select.value);
    items = Array.from(select.options).filter(option => !option.disabled && (option.value || allowClear))
      .map(option => ({ option, key:searchKey(option.text) }));
    search.value = '';
    panel.hidden = false;
    trigger.setAttribute('aria-expanded','true');
    filter();
    search.focus({preventScroll:true});
    panel.scrollIntoView({block:'nearest'});
  }
  function choose(row) {
    if (!row) return;
    const index = Number(row.dataset.index);
    close(true);
    if (index === select.selectedIndex) return;
    select.selectedIndex = index;
    select.dispatchEvent(new Event('change',{bubbles:true}));
  }
  trigger.onclick = () => panel.hidden ? open() : close(true);
  trigger.onkeydown = event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); open(); }
  };
  search.oninput = filter;
  search.onkeydown = event => {
    if (event.isComposing) return;
    if (!['ArrowDown','ArrowUp','Enter','Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') { event.stopPropagation(); close(true); }
    else if (event.key === 'Enter') choose(list.children[cursor]);
    else highlight(Math.max(0, Math.min(list.childElementCount - 1, cursor + (event.key === 'ArrowDown' ? 1 : -1))));
  };
  list.onmousedown = event => event.preventDefault();
  list.onclick = event => choose(event.target.closest('[role=option]'));
  field.onfocusout = event => {
    if (!field.contains(event.relatedTarget)) close();
  };
  select.addEventListener('change', sync);
  select.oninvalid = event => { event.preventDefault(); open(); };
  sync();
}

export function renderMemberPicker({ accounts = false } = {}) {
  return `<details class="member-picker${accounts ? ' project-account-picker' : ''}">
    <summary>${accounts ? 'Chọn tài khoản' : 'Chọn cán bộ'} <span data-picked-count aria-live="polite">0 đã chọn</span></summary>
    <label>${accounts ? 'Tìm theo họ tên, mã cán bộ hoặc email' : 'Tìm theo tên hoặc mã cán bộ'}<input type="search" autocomplete="off" placeholder="Nhập từ khóa để lọc" data-member-search></label>
    <div data-member-options class="member-picker-options" role="group" aria-label="Danh sách cán bộ"></div>
  </details><div class="account-actions member-picker-selection" data-member-selection></div>`;
}

export function bindMemberPicker(parent, people, initiallySelected = []) {
  const search = parent.querySelector('[data-member-search]');
  const results = parent.querySelector('[data-member-options]');
  const keys = new Map(people.map(person => [person,searchKey([person.full_name,person.employee_code,person.email].join(' '))]));
  const selected = new Set(initiallySelected.map(String));
  const chips = parent.querySelector('[data-member-selection]');
  function updateSelection() {
    parent.querySelector('[data-picked-count]').textContent = selected.size + ' đã chọn';
    chips.innerHTML = people.filter(person => selected.has(String(person.user_id))).map(person =>
      `<button type="button" data-remove="${esc(person.user_id)}" aria-label="Bỏ chọn ${esc(person.full_name)}">${esc(person.full_name)} · ${esc(person.employee_code)} ×</button>`).join('');
    for (const button of chips.querySelectorAll('button')) button.onclick = () => {
      selected.delete(button.dataset.remove);
      updateSelection();
      showResults();
      (search.closest('details').open ? search : parent.querySelector('.member-picker summary')).focus();
    };
  }
  function showResults() {
    const words = searchKey(search.value).split(/\s+/);
    results.innerHTML = people.filter(person => words.every(word => keys.get(person).includes(word))).map(person =>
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
