import { parseMinutes } from '../import/engine.mjs';
import { esc, option } from './ui.mjs';

export const dayTypes = { NT: 'Ngày thường', NN: 'Ngày nghỉ', L: 'Ngày lễ' };
export const weekdays = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
const weekdayByDate = ['CN', ...weekdays.slice(0, 6)];
export const dateOf = (year, month, day) => new Date(Date.UTC(year, month - 1, day));

export function defaultDays(year, month) {
  const count = dateOf(year, month + 1, 0).getUTCDate();
  return Array.from({ length: count }, (_, i) => {
    const weekday = dateOf(year, month, i + 1).getUTCDay();
    return weekday === 0 || weekday === 6 ? 'NN' : 'NT';
  });
}

export const defaultLimit = type => type === 'NT' ? 120 : 240;

export function durationMinutes(value) {
  const result = parseMinutes({ v: value.trim() });
  return result.error || result.minutes > 1440 ? null : result.minutes;
}

export function durationValue(minutes) {
  return minutes % 60 ? Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') : String(minutes / 60);
}

export function monthOptions(selected) {
  return Array.from({ length: 12 }, (_, i) => option(i + 1, 'Tháng ' + (i + 1), selected)).join('');
}

export function monthLegend() {
  return `<ul class="month-legend">${Object.entries(dayTypes).map(([type, label]) =>
    `<li><span data-day-type="${type}">${type}</span> ${label}</li>`).join('')}</ul>`;
}

export function renderMonthGrid(year, month, days, { label, rows }) {
  const secondHalf = i => i >= Math.ceil(days.length / 2) ? ' class="later-days"' : '';
  const today = new Date();
  const currentDay = year === today.getFullYear() && month === today.getMonth() + 1 ? today.getDate() : 0;
  const ranges = days.filter((_, i) => i % 7 === 0).map((_, i) => {
    const start = i * 7 + 1;
    const end = Math.min(days.length, start + 6);
    return `<button type="button" data-jump="${start}" aria-label="Tới ngày ${start}">${start}–${end}</button>`;
  });
  return `<div class="month-jumps" role="group" aria-label="Chuyển nhanh đến ngày">
    <span>Đến ngày</span>${ranges.join('')}
    ${currentDay ? `<button type="button" data-jump="${currentDay}">Hôm nay</button>` : ''}
  </div>
  <div class="month-scroll" tabindex="0" role="region" aria-label="${esc(label)}">
    <table class="month-sheet" data-days="${days.length}">
      <thead><tr data-heading="Ngày"><th scope="col">Ngày</th>${days.map((type, i) => {
        const weekday = weekdayByDate[dateOf(year, month, i + 1).getUTCDay()];
        return `<th scope="col"${secondHalf(i)} ${currentDay === i+1 ? 'aria-current="date"' : ''} data-day-type="${esc(type)}"><strong>${i + 1}</strong><small>${weekday}</small></th>`;
      }).join('')}</tr></thead>
      <tbody>${rows.map(row => `<tr data-heading="${esc(row.label)}"><th scope="row">${esc(row.label)}</th>${days.map((type, i) =>
        `<td${secondHalf(i)} data-day-type="${esc(type)}">${row.cell(type, i + 1)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>
  </div>`;
}

// The first column on desktop becomes a sticky header on small screens.
// Scroll just this sheet, including when it is inside the pending OT dialog.
export function jumpToDay(event) {
  const button = event.target.closest('[data-jump]');
  if (!button) return;
  const viewport = button.closest('.month-jumps').nextElementSibling;
  const cells = viewport.querySelector('thead tr').cells;
  const target = cells[Number(button.dataset.jump)];
  viewport.querySelector('[data-jumped]')?.removeAttribute('data-jumped');
  target.setAttribute('data-jumped', '');
  const first = cells[1].getBoundingClientRect();
  const day = target.getBoundingClientRect();
  viewport.scrollTo({left:day.left - first.left, top:day.top - first.top});
  viewport.focus({ preventScroll:true });
}
