import { MIN_UPLOAD_YEAR, MAX_UPLOAD_YEAR, uploadYears, validUploadYear } from '../import/periods.mjs';

export const currentOTYear = (date = new Date()) =>
  Math.min(MAX_UPLOAD_YEAR, Math.max(MIN_UPLOAD_YEAR, date.getFullYear()));

export function yearOptions(selected, current = currentOTYear()) {
  const near = [], other = [];
  for (const year of uploadYears()) {
    const group = Math.abs(year - current) <= 2 ? near : other;
    group.push(`<option value="${year}"${year === Number(selected) ? ' selected' : ''}>${year}</option>`);
  }
  return `<optgroup label="Năm gần hiện tại">${near.join('')}</optgroup>
    <optgroup label="Các năm khác">${other.join('')}</optgroup>`;
}

export function renderYearPicker(id, value) {
  const year = validUploadYear(value) ? Number(value) : currentOTYear();
  return `<div class="ot-year">
    <label for="${id}">Năm</label>
    <div class="year-controls">
      <button type="button" data-year-step="-1" aria-label="Năm trước" title="Năm trước"${year === MIN_UPLOAD_YEAR ? ' disabled' : ''}></button>
      <select id="${id}" name="year" required>${yearOptions(year)}</select>
      <button type="button" data-year-step="1" aria-label="Năm sau" title="Năm sau"${year === MAX_UPLOAD_YEAR ? ' disabled' : ''}></button>
    </div>
  </div>`;
}

// One change event keeps the arrows on the same path as a native selection,
// including the report's loading lock and the personal sheet's draft handling.
export function bindYearPickers(root, signal) {
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-year-step]');
    if (!button || button.disabled) return;
    const select = button.parentElement.querySelector('select');
    const next = Number(select.value) + Number(button.dataset.yearStep);
    if (select.disabled || !validUploadYear(next)) return;
    select.value = String(next);
    select.dispatchEvent(new Event('change', { bubbles:true }));
  }, { signal });
  root.addEventListener('change', event => {
    if (!event.target.matches('.year-controls select')) return;
    const select = event.target;
    for (const button of select.parentElement.querySelectorAll('[data-year-step]')) {
      button.disabled = !validUploadYear(Number(select.value) + Number(button.dataset.yearStep));
      button.dataset.locked = String(button.disabled);
    }
  }, { capture:true, signal });
}
