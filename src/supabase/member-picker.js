import { esc } from './ui.mjs';

const searchKey = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/đ/g, 'd').trim();

let nextPicker = 0;

function renderPicker(label, withEmail, multiple = false) {
  const id = 'person-' + ++nextPicker;
  const hint = withEmail ? 'Gõ tên, mã cán bộ hoặc email' : 'Gõ tên hoặc mã cán bộ';
  return `<div class="person-picker ${multiple ? 'member-picker' : 'person-field'}">
    <div class="person-heading"><label for="${id}">${esc(label)}</label>
      ${multiple ? '<span data-picked-count aria-live="polite"></span>' : ''}
    </div>
    <div class="person-control">
      <input id="${id}" type="text" role="combobox" placeholder="${hint}" autocomplete="off" spellcheck="false"
        aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list" ${multiple ? 'data-member-search' : ''}>
    </div>
    <div class="person-panel" hidden>
      <div id="${id}-list" class="person-options" role="listbox" aria-label="${esc(label)}"
        ${multiple ? 'aria-multiselectable="true"' : ''}></div>
      <small role="status"></small>
      ${multiple ? '<button type="button" tabindex="-1">Xong</button>' : ''}
    </div>
  </div>`;
}

// The text box has no form name. Only an explicit choice changes the saved ID(s).
function bindPicker(field, { options, current, choose }) {
  const search = field.querySelector('input');
  const panel = field.querySelector('.person-panel');
  const list = field.querySelector('[role=listbox]');
  const status = field.querySelector('small');
  const done = panel.querySelector('button');
  const hint = search.placeholder;
  let items = [];
  let matches = [];
  let cursor = -1;
  function close() {
    panel.hidden = true;
    search.setAttribute('aria-expanded','false');
    search.removeAttribute('aria-activedescendant');
    search.placeholder = hint;
    search.title = search.value = current();
    list.replaceChildren();
    items = matches = [];
    if (document.activeElement === search) search.select();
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
    matches = items.filter(item => words.every(word => item.key.includes(word)));
    // Prefer a complete name over unrelated digits in an employee code or period.
    if (words.length > 1) matches.sort((a,b) => Number(b.key.includes(query)) - Number(a.key.includes(query)));
    list.innerHTML = matches.map(({ text, selected }, index) => {
      const [name,...details] = text.split(' · ');
      return `<div role="option" id="${search.id}-${index}" data-index="${index}" aria-selected="${selected}">
        <span>${esc(name)}${details.length ? '<small>' + esc(details.join(' · ')) + '</small>' : ''}</span></div>`;
    }).join('');
    status.textContent = matches.length ? '' : 'Không tìm thấy kết quả phù hợp.';
    list.scrollTop = 0;
    highlight(query || done ? 0 : Math.max(0, matches.findIndex(item => item.selected)));
  }
  function open(typing = false) {
    if (!panel.hidden || search.disabled) return;
    items = options().map(item => ({ ...item, key:searchKey(item.text) }));
    if (!typing) search.value = '';
    search.placeholder = current() || hint;
    panel.hidden = false;
    search.setAttribute('aria-expanded','true');
    filter();
    panel.scrollIntoView({block:'nearest'});
  }
  function pick(index, pointer = false) {
    const item = matches[index];
    if (!item) return;
    choose(item.value);
    if (done) {
      item.selected = !item.selected;
      list.children[index].setAttribute('aria-selected',String(item.selected));
      highlight(index);
      search.select();
    } else {
      close();
      if (pointer) search.blur();
    }
  }
  search.onfocus = search.onclick = () => open();
  search.onblur = close;
  search.oninput = () => panel.hidden ? open(true) : filter();
  search.onkeydown = event => {
    if (event.isComposing || !['ArrowDown','ArrowUp','Enter','Escape'].includes(event.key)) return;
    if (panel.hidden && event.key === 'Escape') return;
    event.preventDefault();
    if (panel.hidden) open();
    else if (event.key === 'Escape') { event.stopPropagation(); close(); }
    else if (event.key === 'Enter') pick(cursor);
    else highlight(Math.max(0, Math.min(list.childElementCount - 1, cursor + (event.key === 'ArrowDown' ? 1 : -1))));
  };
  panel.onmousedown = event => event.preventDefault();
  list.onclick = event => {
    const row = event.target.closest('[role=option]');
    if (row) pick(Number(row.dataset.index),true);
  };
  if (done) done.onclick = () => search.blur();
  close();
  return { close, open };
}

export function bindAccountSearch(select, label, withEmail = false) {
  select.insertAdjacentHTML('beforebegin',renderPicker(label,withEmail));
  select.hidden = true;
  const field = select.previousElementSibling;
  const search = field.querySelector('input');
  search.setAttribute('aria-required',String(select.required));
  const picker = bindPicker(field, {
    // Re-read the scoped options on open, including when reusing the pending OT dialog.
    options: () => Array.from(select.options)
      .filter(option => !option.disabled && (option.value || (!select.required && select.value)))
      .map(option => ({ text:option.text, value:option.index, selected:option.selected })),
    current: () => select.value ? select.selectedOptions[0].text : '',
    choose(index) {
      if (index === select.selectedIndex) return;
      select.selectedIndex = index;
      select.dispatchEvent(new Event('change',{bubbles:true}));
    }
  });
  select.addEventListener('change',picker.close);
  select.oninvalid = event => { event.preventDefault(); search.focus(); picker.open(); };
}

export function renderMemberPicker({ accounts = false } = {}) {
  return renderPicker(accounts ? 'Chọn tài khoản' : 'Chọn cán bộ', accounts, true) +
    '<div class="account-actions member-picker-selection" data-member-selection></div>';
}

export function bindMemberPicker(parent, people, initiallySelected = []) {
  const field = parent.querySelector('.member-picker');
  const search = field.querySelector('input');
  const selected = new Set(initiallySelected.map(String));
  const chips = parent.querySelector('[data-member-selection]');
  function updateSelection() {
    field.querySelector('[data-picked-count]').textContent = selected.size + ' đã chọn';
    chips.innerHTML = people.filter(person => selected.has(String(person.user_id))).map(person =>
      `<button type="button" data-remove="${esc(person.user_id)}" aria-label="Bỏ chọn ${esc(person.full_name)}">${esc(person.full_name)} · ${esc(person.employee_code)} ×</button>`).join('');
    for (const button of chips.querySelectorAll('button')) button.onclick = () => {
      selected.delete(button.dataset.remove);
      updateSelection();
      search.focus();
    };
  }
  bindPicker(field, {
    options: () => people.map(person => ({
      text:[person.full_name,person.employee_code,person.email,person.group_name].filter(Boolean).join(' · '),
      value:String(person.user_id), selected:selected.has(String(person.user_id))
    })),
    current: () => '',
    choose(id) {
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      updateSelection();
    }
  });
  updateSelection();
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
    search.placeholder = project.value ? 'Gõ tên, mã cán bộ hoặc email' : 'Chọn dự án trước';
    picker = bindMemberPicker(form, people.map(profile => ({ ...profile, user_id: profile.id })));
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
