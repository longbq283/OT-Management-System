import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

const authUrl = process.env.OT_LOAD_AUTH_URL ?? 'http://127.0.0.1:45431';
const restUrl = process.env.OT_LOAD_REST_URL ?? 'http://127.0.0.1:45432';
const password = process.env.OT_LOAD_PASSWORD ?? 'Local-QA-2026!';
const participants = 200;
const userId = i => '10000000-0000-0000-0000-' + String(i).padStart(12, '0');
const projectId = i => '20000000-0000-0000-0000-' + String(i).padStart(12, '0');
const assignedProject = i => projectId((i - 1) % 3 + 1);
const roster = Array.from({ length: participants }, (_, i) => i + 1);

async function request(base, path, token, body) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body !== undefined && { 'Content-Type': 'application/json' })
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000)
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(result.message ?? result.msg ?? path), { status: response.status, code: result.code ?? result.error_code });
  return result;
}

const rpc = (token, name, body = {}) => request(restUrl, '/rpc/' + name, token, body);
const rows = (token, name, filters) => request(restUrl, '/' + name + '?' + new URLSearchParams(filters), token);
const scope = (project, month) => ({ p_project: project, p_year: 2026, p_month: month });

async function login(i) {
  const { access_token: token, user } = await request(authUrl, '/token?grant_type=password', undefined,
    { email: 'synthetic-' + i + '@bidv.com.vn', password });
  assert.ok(token);
  assert.equal(user.id, userId(i), 'The account must match the synthetic test fixture');
  return token;
}

async function openMemberSheet(i, token) {
  const id = 'eq.' + userId(i);
  const own = { select: 'id,role,status,employee_code', id };
  const [profile] = await rows(token, 'ot_profiles', own);
  assert.equal(profile.status, 'active');
  assert.equal(await rpc(token, 'ot_needs_first_password'), false);
  await rows(token, 'ot_profiles', own);
  const grants = { select: 'project_id', user_id: id, active: 'eq.true' };
  const [memberships] = await Promise.all([
    rows(token, 'ot_project_members', grants), rows(token, 'ot_project_admins', grants), rpc(token, 'ot_approval_home')
  ]);
  const projects = 'in.(' + memberships.map(row => row.project_id).join(',') + ')';
  await Promise.all([
    rows(token, 'ot_projects', { id: projects, select: 'id,code,name,status' }),
    rows(token, 'ot_periods', { project_id: projects, select: 'project_id,year,month,is_open,revision,data_revision' })
  ]);
  const sheet = await rpc(token, 'ot_my_entry_period', scope(assignedProject(i), 12));
  assert.equal(sheet.period.is_open, true);
  assert.equal(sheet.calendar.days.length, 31);
  return sheet;
}

function saveSheet(i, token, args, sheet) {
  return rpc(token, 'ot_save_my_entry', { ...args, p_period_revision: sheet.period.revision,
    p_expected_version: sheet.version,
    p_entry: { employee_code: String(i).padStart(8, '0'), source: 'daily', unit: 'Fixture',
      days: [{ date: `2026-${String(args.p_month).padStart(2, '0')}-01`, type: 'NT', minutes: 60 }] }
  });
}

async function measure(label, work, spacingMs = 0) {
  const all = await Promise.all(roster.map(async i => {
    if (spacingMs) await delay((i - 1) * spacingMs);
    const start = performance.now();
    try {
      return { value: await work(i), ms: performance.now() - start };
    } catch (error) {
      return { error };
    }
  }));
  const times = all.filter(item => !item.error).map(item => item.ms).sort((a, b) => a - b);
  const errors = {};
  for (const { error } of all) if (error) {
    const key = [error.status, error.code ?? error.name, error.message].filter(Boolean).join(' ');
    errors[key] = (errors[key] ?? 0) + 1;
  }
  console.log(JSON.stringify({ label, total: all.length, success: times.length,
    p95Ms: times.length ? Math.round(times[Math.ceil(times.length * .95) - 1]) : null, errors }));
  return { all, errors };
}

const { all: initial, errors: loginErrors } = await measure('login_and_open_ramp_200_55s', async i => {
  const token = await login(i);
  await openMemberSheet(i, token);
  return token;
}, 275);
assert.deepEqual(loginErrors, {});
const tokens = initial.map(item => item.value);
const { all: opened, errors: openErrors } = await measure('open_200_at_once', i => openMemberSheet(i, tokens[i - 1]));
assert.deepEqual(openErrors, {});

const spread = await measure('save_200_three_projects', i =>
  saveSheet(i, tokens[i - 1], scope(assignedProject(i), 12), opened[i - 1].value));
assert.deepEqual(spread.errors, {});
const hotScope = scope(projectId(1), 11);
const { all: oneProject, errors: oneProjectErrors } = await measure('snapshot_200_one_project', i =>
  rpc(tokens[i - 1], 'ot_my_entry_period', hotScope));
assert.deepEqual(oneProjectErrors, {});
const hotSaves = await measure('save_200_one_project', i => saveSheet(i, tokens[i - 1], hotScope, oneProject[i - 1].value));
assert.deepEqual(hotSaves.errors, {});

await assert.rejects(saveSheet(1, tokens[0], hotScope, oneProject[0].value), /OT_PERSONAL_STALE/);
const system = await login(500);
const projectAdmin = await login(499);
const effective = { select: 'user_id,project_id,total_minutes', year: 'eq.2026', active: 'eq.true' };
const [systemRows, adminRows, limitedAdminRows, myRows] = await Promise.all([
  rows(system, 'ot_entries', { ...effective, month: 'eq.12' }),
  rows(projectAdmin, 'ot_entries', { ...effective, month: 'eq.11' }),
  rows(projectAdmin, 'ot_entries', { ...effective, month: 'eq.12' }),
  rows(tokens[0], 'ot_entries', { ...effective, month: 'eq.12' })
]);
for (const result of [systemRows, adminRows]) {
  assert.equal(result.length, participants);
  assert.equal(new Set(result.map(entry => entry.user_id)).size, participants);
  assert.equal(result.reduce((sum, entry) => sum + entry.total_minutes, 0), participants * 60);
}
assert.ok(adminRows.every(entry => entry.project_id === projectId(1)));
assert.equal(limitedAdminRows.length, roster.filter(i => assignedProject(i) === projectId(1)).length);
assert.ok(limitedAdminRows.every(entry => entry.project_id === projectId(1)));
assert.deepEqual(myRows.map(entry => entry.user_id), [userId(1)]);
console.log(JSON.stringify({ label: 'verified_reports_and_access', systemRows: systemRows.length,
  projectRows: adminRows.length, projectRowsAmongThreeProjects: limitedAdminRows.length,
  memberRows: myRows.length, duplicateTabRejected: true }));

// Measure a same-IP password burst independently of the authenticated load scenarios.
await measure('password_burst_200_same_ip', login);
