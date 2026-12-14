import test from 'node:test';
import assert from 'node:assert/strict';
import { currentOTYear, renderYearPicker, yearOptions } from '../../src/ui/ot-year.mjs';

test('OT years start at launch, keep later selections and move quick choices with the current year', () => {
  assert.equal(currentOTYear(new Date(2025, 1, 1)), 2026);
  for (const [current, expected] of [[2026,[2026,2027,2028]], [2030,[2028,2029,2030,2031,2032]], [2100,[2098,2099,2100]]]) {
    const html = yearOptions(2070, current);
    const values = markup => [...markup.matchAll(/value="(\d+)"/g)].map(match => Number(match[1]));
    assert.deepEqual(values(html.split('</optgroup>')[0]),expected);
    assert.deepEqual(values(html).sort((a,b) => a-b), Array.from({length:75},(_,i)=>2026+i));
    assert.match(html,/value="2070" selected/);
  }
});

test('Picker disables navigation before launch and after the last supported year', () => {
  const first = renderYearPicker('year',2026);
  const last = renderYearPicker('year',2100);
  assert.match(first,/data-year-step="-1"[^>]*disabled/);
  assert.doesNotMatch(first,/data-year-step="1"[^>]*disabled/);
  assert.match(last,/data-year-step="1"[^>]*disabled/);
  assert.doesNotMatch(last,/data-year-step="-1"[^>]*disabled/);
});
