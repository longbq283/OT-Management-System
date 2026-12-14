const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { XLSX, bookFrom, binary } = require('../fixtures/workbooks.cjs');

const port = 4191;
const base = 'http://127.0.0.1:' + port;
const origin = 'https://zlvukgylpcuwpvmkuxgm.supabase.co';
const account = { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', email: 'fixture-user@bidv.com.vn',
  full_name: 'Cán bộ giả lập', requested_employee_code: '00000023', employee_code: null, role: 'user', status: 'pending' };
const admin = { id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', email: 'fixture-admin@bidv.com.vn',
  full_name: 'Quản trị giả lập', requested_employee_code: '00000001', employee_code: '00000001', role: 'admin', status: 'active' };
const missing = { id: 'cccccccc-cccc-cccc-cccc-cccccccccccc', email: 'fixture-missing@bidv.com.vn' };
const invited = { id: 'dddddddd-dddd-dddd-dddd-dddddddddddd', email: 'fixture-project-new@bidv.com.vn',
  full_name: 'Cán bộ mới', requested_employee_code: '00000457', employee_code: null, role: 'user', status: 'pending' };
const activationHash = 'fixture-activation-hash-457';
const provisioned = { id:'ffffffff-ffff-ffff-ffff-ffffffffffff', email:'fixture-new@bidv.com.vn',
  full_name:'Cán bộ tạo sẵn', employee_code:'00000456', role:'user', status:'active' };
const provisionCalls = [];
let firstPasswordPending = true;
let allowPasswordGrantBeforeSetup = false;
let permanentPassword;
let recoveryEmail;
const projects = [{ id: 'pr-a', code: 'A', name: 'Dự án giả lập A', status: 'active' },
  { id: 'pr-b', code: 'B', name: 'Dự án giả lập B', status: 'active' }];
const periods = projects.map(project => ({ project_id: project.id, year: 2026, month: 11,
  is_open: project.code === 'B', revision: 1, data_revision: 0 }));
const entries = [];
const invitations = [];
const projectAdmins = [{ project_id: 'pr-a', user_id: admin.id, active: true }];
const memberships = [{ project_id: 'pr-b', user_id: account.id, active: true },
  { project_id: 'pr-b', user_id: admin.id, active: true }];
const calendars = [{ project_id: 'pr-b', year: 2026, month: 11, days: Array(30).fill('NT'), limit_minutes: [720, 780, ...Array(28).fill(120)] }];
const calls = [];
const passwordSetupToken = 'fixture-password-setup';
let networkError = false;
let duplicate = false;
let signupFailure;
let recoveryFailure;
let verifyCurrentFixture = false;
let managedFixture = false;
let rejectProjectAdminFor;
const joined = { id:'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', email:'fixture-join@bidv.com.vn',
  full_name:'Nguyễn Minh Châu', requested_employee_code:'00000458', employee_code:null, role:'user', status:'pending' };
const approvalRows = [1,2].map(id => ({id,state:'pending',group:'Nhóm giả lập',days:Array(30).fill('NT'),
  limits:Array(30).fill(120),row:{employee_code:'00000023',full_name:'Cán bộ ' + id,unit:'Ban QLPTCB',
  nt_minutes:60,nn_minutes:0,days:[{date:'2026-11-02',type:'NT',minutes:60}]}}));
const reportGroups = [
  { id:'11', project_id:'pr-a', name:'Nhóm A', reviewer:'Trưởng nhóm A', backup:'Người duyệt thay A', pending:0 },
  { id:'12', project_id:'pr-b', name:'Nhóm B', reviewer:'Trưởng nhóm B', backup:null, pending:2 }
];
let reportGroupsEnabled = false;

async function routeRequest(route) {
  const req = route.request();
  const url = new URL(req.url());
  const endpoint = url.pathname;
  const fields = req.postDataJSON();
  const token = req.headers().authorization?.slice('Bearer '.length);
  const actor = [account, admin, missing, invited, joined, provisioned].find(user => token === 'fixture-session-' + user.id);
  calls.push({ endpoint, fields, actor: actor?.id, userFilter: url.searchParams.get('user_id'),
    yearFilter: url.searchParams.get('year') });
  const send = (value, status = 200) => route.fulfill({ status, json: value,
    headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'sb-request-id',
      'sb-request-id': 'fixture-request-id' } });
  const session = user => ({ access_token: 'fixture-session-' + user.id, expires_in: 3600, user: { id: user.id } });
  if (endpoint.endsWith('/ot-provision-user')) {
    if (fields.operation === 'check') return send({ requiresChange:firstPasswordPending &&
      fields.email === provisioned.email && fields.password === '123456' });
    assert.equal(fields.operation,'create_with_projects');
    assert.ok(actor === admin || fields.projects.length && fields.projects.every(id =>
      projectAdmins.some(grant => grant.active && grant.user_id === actor?.id && grant.project_id === id)));
    if (fields.email === provisioned.email) for (const id of fields.projects) {
      memberships.push({project_id:id,user_id:provisioned.id,active:true});
    }
    provisionCalls.push(fields);
    return send({ created:true });
  }
  if (endpoint.endsWith('/ot_needs_first_password')) return send(actor === provisioned && firstPasswordPending);
  if (endpoint.endsWith('/ot_validate_first_password')) {
    assert.equal(token,passwordSetupToken);
    return send(recoveryEmail === provisioned.email && firstPasswordPending);
  }
  if (endpoint.endsWith('/ot_finish_first_password')) {
    assert.equal(token,passwordSetupToken);
    assert.equal(recoveryEmail,provisioned.email);
    assert.equal(fields.p_password,permanentPassword);
    firstPasswordPending = false;
    return send(true);
  }
  if (endpoint.endsWith('/recover')) return recoveryFailure
    ? send(recoveryFailure.body, recoveryFailure.status) : send({});
  if (endpoint.endsWith('/verify') && fields.type === 'invite') {
    assert.equal(fields.token_hash, activationHash);
    return send({ access_token: passwordSetupToken, user: { email: invited.email } });
  }
  if (endpoint.endsWith('/verify') && fields.type === 'recovery') {
    recoveryEmail = fields.email;
    const user = [invited, provisioned].find(person => person.email === recoveryEmail);
    return fields.token === '234567' ? send({ access_token: passwordSetupToken, user }) : send({ error_code: 'otp_expired' }, 403);
  }
  if (endpoint.endsWith('/auth/v1/user') && req.method() === 'PUT') {
    if (token === 'fixture-current-password-check') {
      assert.equal(fields.current_password,permanentPassword);
      permanentPassword = fields.password;
      return send({});
    }
    assert.equal(token, passwordSetupToken);
    if (recoveryEmail === provisioned.email) permanentPassword = fields.password;
    else assert.equal(fields.password, 'Fixture-new-password');
    return send({});
  }
  if (endpoint.endsWith('/signup')) {
    if (networkError) return route.abort();
    if (signupFailure) return send(signupFailure, 500);
    return send({ user: { id: account.id }, identities: duplicate ? [] : [{}] });
  }
  if (endpoint.endsWith('/resend')) return send({});
  if (endpoint.endsWith('/verify')) return fields.token === '123456' ? send(session(account)) : send({ error_code: 'otp_expired' }, 403);
  if (endpoint.endsWith('/token')) {
    if (fields.email === provisioned.email) {
      if (allowPasswordGrantBeforeSetup && firstPasswordPending && fields.password === '123456') return send(session(provisioned));
      if (fields.password !== permanentPassword) return send({error_code:'invalid_credentials'},400);
      const result = session(provisioned);
      if (verifyCurrentFixture) result.access_token = 'fixture-current-password-check';
      return send(result);
    }
    return send(session([admin,account,missing,invited,joined].find(user => user.email === fields.email)));
  }
  if (endpoint.endsWith('/logout')) return route.fulfill({ status: 204 });
  if (!actor) return send({}, 401);
  if (managedFixture && endpoint.endsWith('/ot_activate_verified_profile')) {
    assert.equal(actor,joined);
    joined.status = 'active';
    joined.employee_code = joined.requested_employee_code;
    return send(true);
  }
  if (managedFixture && endpoint.endsWith('/ot_approval_home')) {
    return send({ review_projects:actor === admin ? ['pr-b'] : [], submit_projects:[] });
  }
  if (reportGroupsEnabled && /(?:\/ot_(?:report_approval_groups|report_pending_requests)|\/ot-remind-approval)$/.test(endpoint)) {
    const ids = fields.p_projects ?? [fields.p_project];
    const allowed = fields.p_project_role
      ? ids.every(id => projectAdmins.some(grant => grant.active && grant.user_id === actor.id && grant.project_id === id))
      : actor === admin;
    if (!allowed) return send({ code:'42501', message:'Project administrator required' },403);
    const currentPeriod = fields.p_year === 2026 && (fields.p_month === 11 || fields.p_month === null);
    const groups = reportGroups.filter(group => ids.includes(group.project_id))
      .map(group => ({ ...group, pending:currentPeriod ? group.pending : 0 }));
    if (fields.p_projects) return send(groups);
    const group = groups.find(item => item.id === fields.p_group);
    if (endpoint.endsWith('/ot_report_pending_requests')) return send(currentPeriod
      ? approvalRows.slice(0,group.pending).map(item => ({ ...item, id:String(item.id), year:2026, month:11 })) : []);
    if (group.project_id === 'pr-b' && currentPeriod) {
      for (const request of approvalRows.filter(row => row.state === 'pending')) request.reminded_at = '2026-11-30T12:30:00Z';
    }
    return send({ count:group.pending, email:group.project_id === 'pr-a' ? 'unconfigured' : 'attempted', sent:1, recipients:1 });
  }
  if (managedFixture && endpoint.endsWith('/ot_list_approval_requests')) return send(approvalRows);
  if (managedFixture && endpoint.endsWith('/ot_decide_approval_requests')) {
    assert.equal(actor,admin);
    for (const item of approvalRows) if (fields.p_ids.includes(item.id)) item.state = fields.p_approve ? 'approved' : 'returned';
    return send(fields.p_ids.length);
  }
  if (managedFixture && endpoint.endsWith('/ot_list_approval_groups')) return send([]);
  if (managedFixture && endpoint.endsWith('/ot_project_candidates')) return send([admin,account,invited,joined]
    .filter(user => user.status === 'active').map(user => ({ ...user,user_id:user.id,organization_unit:'Ban QLPTCB',
      assigned:memberships.some(item => item.project_id === fields.p_project && item.user_id === user.id && item.active) })));
  if (managedFixture && endpoint.endsWith('/ot_set_members')) {
    for (const user of fields.p_users) memberships.push({project_id:fields.p_project,user_id:user,active:true});
    return send(null);
  }
  if (managedFixture && endpoint.endsWith('/ot_admin_account')) {
    assert.equal(actor,admin);
    assert.equal(fields.p_user,joined.id);
    Object.assign(joined,{full_name:fields.p_name,organization_unit:fields.p_unit});
    return send(null);
  }
  if (endpoint.endsWith('/ot_profiles')) {
    const id = url.searchParams.get('id');
    const people = [account, admin, ...(managedFixture ? [invited, joined] : [])];
    if (provisionCalls.some(call => call.email === provisioned.email)) people.push(provisioned);
    return send(id ? [account, admin, invited, joined, provisioned].filter(user => id === 'eq.' + user.id)
      : people);
  }
  const inScope = (field, value) => {
    const filter = url.searchParams.get(field);
    return !filter || (filter.startsWith('in.(') ? filter.slice(4, -1).split(',').includes(String(value)) : filter === 'eq.' + value);
  };
  function personalSnapshot() {
    const ownRows = entries.filter(row => row.user_id === actor.id);
    const matching = ownRows.filter(row => row.project_id === fields.p_project &&
      row.year === fields.p_year && row.month === fields.p_month);
    return {
      version: { entry_id: matching.find(row => row.active)?.id ?? null, last_entry_id: matching.at(-1)?.id ?? null,
        request_id: null, request_state: null },
      period: periods.find(row => row.project_id === fields.p_project && row.year === fields.p_year && row.month === fields.p_month),
      calendar: calendars.find(row => row.project_id === fields.p_project && row.year === fields.p_year && row.month === fields.p_month),
      units: [...new Set(ownRows.map(row => row.unit))],
      previous_unit: ownRows.filter(row => row.active && (row.year < fields.p_year ||
        (row.year === fields.p_year && row.month <= fields.p_month))).at(-1)?.unit,
      entries: ownRows.filter(row => row.active && row.year === fields.p_year).reverse()
    };
  }
  if (endpoint.endsWith('/ot_my_entry_period')) return send(personalSnapshot());
  if (endpoint.endsWith('/ot_projects')) return send(projects.filter(row => inScope('id', row.id)));
  if (endpoint.endsWith('/ot_periods')) return send(periods.filter(row => inScope('project_id', row.project_id)));
  if (endpoint.endsWith('/ot_period_calendars')) return send(calendars.filter(row => inScope('project_id', row.project_id) &&
    inScope('year', row.year) && inScope('month', row.month)));
  if (endpoint.endsWith('/ot_entries')) return send(entries.filter(row => inScope('project_id', row.project_id) &&
    inScope('user_id', row.user_id) && inScope('year', row.year) && inScope('month', row.month) && inScope('active', row.active)));
  if (endpoint.endsWith('/ot_project_members')) return send(memberships.filter(row => inScope('user_id', row.user_id)));
  if (endpoint.endsWith('/ot_audit_events')) return send([]);
  if (endpoint.endsWith('/ot_consume_user_invitation')) {
    if (actor !== invited) return send(false);
    const registration = invitations.find(item => item.email === invited.email);
    assert.equal(registration.project_id, 'pr-a');
    Object.assign(invited, { status: 'active', employee_code: registration.employee_code });
    memberships.push({ project_id: registration.project_id, user_id: invited.id, active: true });
    return send(true);
  }
  if (endpoint.endsWith('/ot_user_invitations')) {
    assert.equal(actor, admin);
    return send(invitations);
  }
  if (endpoint.endsWith('/ot_save_user_invitation')) {
    assert.equal(actor, admin);
    if (fields.p_active) invitations.push({ email: fields.p_email, full_name: fields.p_full_name, employee_code: fields.p_employee_code });
    else invitations.splice(invitations.findIndex(item => item.email === fields.p_email), 1);
    return send(null);
  }
  if (endpoint.endsWith('/ot_manage_user')) {
    assert.equal(actor, admin);
    account.status = fields.p_active ? 'active' : 'disabled';
    account.full_name = fields.p_full_name;
    if (fields.p_active) account.employee_code = fields.p_employee_code;
    return send(null);
  }
  const manages = project => actor === admin || projectAdmins.some(grant =>
    grant.project_id === project && grant.user_id === actor.id && grant.active);
  if (endpoint.endsWith('/ot_list_project_members')) {
    assert.ok(manages(fields.p_project));
    return send(memberships.filter(row => row.project_id === fields.p_project && row.active).map(row => {
      const person = [account, admin, invited, joined, provisioned].find(item => item.id === row.user_id);
      return { user_id: row.user_id, employee_code: person.employee_code, full_name: person.full_name, status: person.status };
    }));
  }
  if (endpoint.endsWith('/ot_set_member') || endpoint.endsWith('/ot_set_member_by_code')) {
    assert.ok(manages(fields.p_project));
    const user = fields.p_user ?? [account, admin].find(person => person.employee_code === fields.p_employee_code).id;
    const existing = memberships.find(member => member.project_id === fields.p_project && member.user_id === user);
    if (existing) existing.active = fields.p_active;
    else memberships.push({ project_id: fields.p_project, user_id: user, active: fields.p_active });
    return send(null);
  }
  if (endpoint.endsWith('/ot_project_admins')) {
    return send(projectAdmins.filter(grant => (actor === admin || (grant.user_id === actor.id && grant.active)) && inScope('user_id', grant.user_id)));
  }
  if (endpoint.endsWith('/ot_set_project_admin')) {
    assert.equal(actor, admin);
    if (fields.p_user === rejectProjectAdminFor) return send({ code: 'P0001', message: 'OT_INVALID' }, 400);
    const existing = projectAdmins.find(grant => grant.project_id === fields.p_project && grant.user_id === fields.p_user);
    if (existing) existing.active = fields.p_active;
    else projectAdmins.push({ project_id: fields.p_project, user_id: fields.p_user, active: fields.p_active });
    return send(null);
  }
  if (endpoint.endsWith('/ot_set_calendar_with_limits')) {
    assert.ok(actor === admin || projectAdmins.some(grant => grant.active &&
      grant.project_id === fields.p_project && grant.user_id === actor.id));
    const period = periods.find(row => row.project_id === fields.p_project);
    assert.equal(fields.p_expected_revision, period.revision);
    assert.equal(period.is_open, false);
    const existing = calendars.find(calendar => calendar.project_id === fields.p_project &&
      calendar.year === fields.p_year && calendar.month === fields.p_month);
    assert.equal(fields.p_limit_minutes.length, fields.p_days.length);
    if (existing) Object.assign(existing, { days: fields.p_days, limit_minutes: fields.p_limit_minutes });
    else calendars.push({ project_id: fields.p_project, year: fields.p_year, month: fields.p_month,
      days: fields.p_days, limit_minutes: fields.p_limit_minutes });
    return send(++period.revision);
  }
  if (endpoint.endsWith('/ot_set_period')) {
    assert.ok(actor === admin || projectAdmins.some(grant => grant.active &&
      grant.project_id === fields.p_project && grant.user_id === actor.id));
    const row = periods.find(item => item.project_id === fields.p_project);
    assert.equal(fields.p_expected_revision, row.revision);
    row.is_open = fields.p_open;
    return send(++row.revision);
  }
  if (endpoint.endsWith('/ot_submit_entries') || endpoint.endsWith('/ot_save_my_entry')) {
    const personal = endpoint.endsWith('/ot_save_my_entry');
    const period = periods.find(item => item.project_id === fields.p_project);
    assert.equal(fields.p_period_revision, period.revision);
    const batch = !personal && fields.p_batch;
    if (personal) {
      if (JSON.stringify(fields.p_expected_version) !== JSON.stringify(personalSnapshot().version)) {
        return send({ code: 'PT409', message: 'OT_PERSONAL_STALE' }, 409);
      }
    } else {
      assert.equal(fields.p_data_revision, period.data_revision);
      assert.equal(fields.p_batch, actor === admin);
    }
    assert.ok(period.is_open);
    const calendar = calendars.find(item => item.project_id === fields.p_project);
    const received = personal ? [fields.p_entry] : fields.p_rows;
    for (const row of received) for (const day of row.days) {
      const index = Number(day.date.slice(-2)) - 1;
      assert.equal(day.type, calendar.days[index]);
      assert.ok(day.minutes <= calendar.limit_minutes[index]);
    }
    if (fields.p_replace || (personal && fields.p_expected_version.entry_id !== null)) for (const row of entries) {
      if (row.project_id === fields.p_project && row.year === fields.p_year && row.month === fields.p_month &&
        (batch || row.user_id === actor.id)) row.active = false;
    }
    ++period.data_revision;
    for (const row of received) entries.push({ ...row, id: entries.length + 1, user_id: batch ? account.id : actor.id,
      project_id: fields.p_project, year: fields.p_year, month: fields.p_month, active: true,
      period_data_revision: period.data_revision,
      total_minutes: row.nt_minutes + row.nn_minutes + row.unclassified_minutes });
    return send(personal ? personalSnapshot() : period.data_revision);
  }
  return send({}, 404);
}

async function login(page, user) {
  await page.locator('#login input[name=email]').fill(user.email);
  await page.locator('#login input[name=password]').fill('Fixture-test-password');
  await page.locator('#login button[type=submit]').click();
}

async function chooseAccount(form, query, expected) {
  const search = form.locator('.person-field').getByRole('combobox');
  await search.click();
  assert.equal(await form.locator('.person-field input:visible').count(),1);
  await search.fill(query);
  await form.getByRole('option').filter({hasText:expected}).click();
  assert.equal(await search.getAttribute('aria-expanded'),'false');
  assert.ok((await search.inputValue()).includes(expected));
}

async function fillPeriod(page, selector, project) {
  await page.locator(selector + ' [name=project]').selectOption(project);
  await page.locator(selector + ' [name=year]').selectOption('2026');
  const month = page.locator(selector + ' [name=month]');
  if (await month.evaluate(el => el.tagName === 'SELECT')) await month.selectOption('11');
  else await month.fill('11');
}

async function sleepUntilMessage(page, text) {
  await page.getByText(text, { exact: false }).first().waitFor();
}

async function run() {
  const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'],
    { cwd: path.resolve(__dirname, '../..'), stdio: 'ignore' });
  let browser;
  try {
    for (let i = 0; i < 50; i++) {
      if (await fetch(base).then(response => response.ok).catch(() => false)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE ||
      (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined), headless: true });
    const width = Number(process.env.OT_VIEWPORT || 390);
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    await context.route(origin + '/**', routeRequest);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/kiem-tra-tai-khoan.html');
    await page.getByRole('button', { name: 'Đăng ký', exact: true }).first().click();
    const register = page.locator('#register');
    await register.locator('[name=email]').fill('fixture-user@example.invalid');
    await register.locator('[name=fullName]').fill(account.full_name);
    await register.locator('[name=employeeCode]').fill('23');
    const registerButton = register.locator('#signup-submit');
    const otp = register.locator('[name=otp]');
    assert.equal(await otp.isVisible(), false);
    assert.equal(await page.locator('[data-auth="verify"]').count(), 0);
    async function submitRegistration() {
      await register.locator('[name=password]').fill('Fixture-test-password');
      await registerButton.click();
    }
    await submitRegistration();
    await sleepUntilMessage(page, 'Vui lòng dùng địa chỉ @bidv.com.vn.');
    assert.equal(calls.length, 0);
    await register.locator('[name=email]').fill(account.email);
    networkError = true;
    await submitRegistration();
    await sleepUntilMessage(page, 'Không kết nối được');
    networkError = false;
    signupFailure = { error_code: 'unexpected_failure', msg: 'Database error saving new user' };
    await submitRegistration();
    await sleepUntilMessage(page, 'Postgres Logs và trigger tạo hồ sơ OT');
    assert.match(await page.locator('#error').innerText(), /HTTP 500.*fixture-request-id/);
    assert.equal(await otp.isVisible(), false);
    assert.equal(await register.locator('[name=fullName]').inputValue(), account.full_name);
    assert.equal(await register.locator('[name=employeeCode]').inputValue(), '23');
    assert.equal(await register.locator('[name=password]').inputValue(), '');

    signupFailure = { error_code: 'unexpected_failure', msg: 'Error sending confirmation email' };
    await submitRegistration();
    await sleepUntilMessage(page, 'kiểm tra SMTP trong Auth Logs');
    signupFailure = { error_code: 'hook_timeout' };
    await submitRegistration();
    await sleepUntilMessage(page, 'kiểm tra Auth Hook và Auth Logs');
    signupFailure = { error_code: 'unexpected_failure', msg: 'Internal fixture-only detail' };
    await submitRegistration();
    await sleepUntilMessage(page, 'Auth Logs của yêu cầu POST /signup');
    assert.doesNotMatch(await page.locator('#error').innerText(), /fixture-only detail/);
    signupFailure = undefined;

    const requestsBeforeRecovery = calls.length;
    await register.locator('#open-otp').click();
    await otp.waitFor();
    assert.equal(calls.length, requestsBeforeRecovery);
    await register.locator('#edit-signup').click();
    assert.equal(await otp.isVisible(), false);
    assert.equal(await register.locator('[name=email]').isEditable(), true);

    duplicate = true;
    await submitRegistration();
    await sleepUntilMessage(page, 'Email đã đăng ký');
    duplicate = false;
    await submitRegistration();
    await otp.waitFor();
    assert.equal(await register.getByRole('heading', { name: 'Đăng ký', exact: true }).isVisible(), true);
    assert.equal(await page.locator('[data-auth="register"]').getAttribute('aria-current'), 'true');
    assert.equal(await register.locator('[name=email]').inputValue(), account.email);
    assert.equal(await register.locator('[name=email]').isEditable(), false);
    assert.equal(await register.locator('[name=employeeCode]').inputValue(), '23');
    assert.equal(await otp.evaluate(el => el === document.activeElement), true);
    assert.deepEqual(calls.find(call => call.endpoint.endsWith('/signup')).fields.data,
      { full_name: account.full_name, employee_code: '00000023' });
    await page.locator('#resend').click();
    await sleepUntilMessage(page, 'Đã yêu cầu gửi lại mã');
    assert.deepEqual(calls.find(call => call.endpoint.endsWith('/resend')).fields,
      { email: account.email, type: 'signup' });
    await otp.fill('654321');
    await otp.press('Enter');
    await sleepUntilMessage(page, 'Mã OTP không đúng hoặc đã hết hạn');
    await otp.fill('123456');
    await otp.press('Enter');
    await sleepUntilMessage(page, 'Chờ quản trị viên duyệt');
    assert.equal(calls.find(call => call.endpoint.endsWith('/verify')).fields.type, 'signup');
    assert.equal(await page.locator('#ot-workspace').isVisible(), false);
    await page.locator('#logout').click();
    await sleepUntilMessage(page, 'Đã đăng xuất');
    assert.equal(await page.locator('#profile').innerText(), '');
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    await login(page, missing);
    await sleepUntilMessage(page, 'Chưa tìm thấy hồ sơ');
    await page.locator('#logout').click();

    const operator = await context.newPage();
    await operator.goto(base + '/kiem-tra-tai-khoan.html');
    await login(operator, admin);
    await operator.getByRole('heading', { name: 'Chọn vai trò làm việc' }).waitFor();
    assert.equal(await operator.locator('[data-role]').count(), 3);
    const startMember = calls.length;
    await operator.locator('[data-role=member]').click();
    await operator.locator('#manual-scope').waitFor();
    await operator.locator('#manual-ot').waitFor();
    assert.equal(await operator.locator('#admin-profile').count(), 0);
    assert.deepEqual(await operator.locator('#manual-scope [name=project] option').evaluateAll(items =>
      items.map(item => item.value)), ['', 'pr-b']);
    assert.ok(calls.slice(startMember).some(call => call.actor === admin.id && call.endpoint.endsWith('/ot_my_entry_period')));
    assert.ok(!calls.slice(startMember).some(call => call.endpoint.endsWith('/ot_entries')));
    await operator.locator('[data-role=project]').click();
    await operator.getByRole('heading', { name: 'Lịch và kỳ nhập OT' }).waitFor();
    assert.equal(await operator.locator('#manual-ot').count(), 0);
    await operator.locator('[data-role=system]').click();
    await operator.locator('[data-pane=import]').click();
    await operator.locator('#excel-ot').waitFor();
    await operator.locator('[data-pane=management]').click();
    await operator.getByRole('heading', { name: 'Quản lý người dùng', exact: true }).waitFor();
    assert.deepEqual(await operator.locator('#pane-management > section > h2').allTextContents(),
      ['Dự án và nhật ký', 'Quản lý người dùng', 'Phân quyền quản trị dự án']);
    assert.equal(await operator.locator('[data-pane=users], [data-pane=permissions]').count(), 0);
    await chooseAccount(operator.locator('#admin-profile'),account.email,account.full_name);
    assert.equal(await operator.locator('#admin-profile [name=user]').inputValue(),account.id);
    await operator.getByRole('button', { name: 'Lưu và kích hoạt', exact: true }).click();
    await sleepUntilMessage(operator, 'Đã cập nhật duyệt tài khoản.');
    await operator.getByText('Thêm người dùng', { exact: true }).click();
    await operator.locator('#user-invitation [name=email]').fill('fixture-new@bidv.com.vn');
    await operator.locator('#user-invitation [name=fullName]').fill('Đăng ký trước giả lập');
    await operator.locator('#user-invitation [name=code]').fill('456');
    assert.equal(await operator.locator('#user-invitation [name=password]').inputValue(),'123456');
    assert.equal(await operator.locator('#user-invitation [name=password]').getAttribute('minlength'),'6');
    const provisionForm = operator.locator('#user-invitation');
    assert.equal(await provisionForm.locator('fieldset.provision-projects').isVisible(),true);
    const projectsAtCreation = provisionForm.locator('[name=projects]');
    const systemSelectAll = provisionForm.getByRole('checkbox',{name:'Chọn tất cả dự án'});
    assert.equal(await projectsAtCreation.count(),2);
    assert.equal(await systemSelectAll.isChecked(),false);
    await provisionForm.getByRole('checkbox',{name:'A · Dự án giả lập A',exact:true}).check();
    assert.equal(await systemSelectAll.evaluate(input => input.indeterminate),true);
    await provisionForm.getByRole('checkbox',{name:'B · Dự án giả lập B',exact:true}).check();
    assert.equal(await systemSelectAll.isChecked(),true);
    const mailBeforeProvision = calls.filter(call=>call.endpoint.endsWith('/recover')).length;
    await operator.locator('#user-invitation').getByRole('button', { name: 'Tạo tài khoản' }).click();
    await sleepUntilMessage(operator, 'Đã phân công vào 2 dự án.');
    assert.deepEqual(provisionCalls[0].projects,['pr-a','pr-b']);
    assert.ok(memberships.some(item => item.project_id === 'pr-b' && item.user_id === provisioned.id && item.active));
    assert.equal(provisionCalls[0].employeeCode,'00000456');
    assert.equal(provisionCalls[0].password,'123456');
    assert.equal(calls.filter(call=>call.endpoint.endsWith('/recover')).length,mailBeforeProvision);

    await operator.getByText('Phân công dự án', { exact: true }).click();
    const legacyAssignment = operator.locator('#admin-member');
    assert.ok(await legacyAssignment.locator('[data-member-search]').isDisabled());
    assert.equal(await legacyAssignment.locator('[data-member-search]').isVisible(), true);
    await legacyAssignment.locator('[name=project]').selectOption('pr-a');
    await legacyAssignment.locator('[data-member-search]').fill('can bo gia lap');
    await legacyAssignment.getByRole('option', { name: /Cán bộ giả lập/ }).click();
    await legacyAssignment.getByRole('button', { name: 'Xong' }).click();
    await legacyAssignment.getByRole('button', { name: 'Lưu phân công' }).click();
    await sleepUntilMessage(operator, 'Đã cập nhật phân công cho 1 cán bộ.');

    await page.goto(base + '/kiem-tra-tai-khoan.html#nhap-ot');
    await login(page, account);
    await page.getByRole('heading', { name: 'Nhập giờ OT trực tiếp', exact: true }).waitFor();
    assert.equal(await page.locator('#manual-scope [name=project]').inputValue(), 'pr-b');
    assert.equal(await page.getByLabel('Giờ OT ngày 1', { exact: true }).isEditable(), true);
    const session = await page.evaluate(() => {
      const data = JSON.parse(sessionStorage.getItem('ot-workspace:session'));
      return { id: data.id, remaining: data.expiresAt - Date.now(), hasRefreshToken: Boolean(data.refresh_token) };
    });
    assert.equal(session.id, account.id);
    assert.ok(session.remaining > 29 * 60 * 1000 && session.remaining <= 30 * 60 * 1000);
    assert.equal(session.hasRefreshToken, false);
    const tokensBeforeReload = calls.filter(call => call.endpoint.endsWith('/token')).length;
    await page.reload();
    await page.getByRole('heading', { name: 'Nhập giờ OT trực tiếp', exact: true }).waitFor();
    assert.equal(calls.filter(call => call.endpoint.endsWith('/token')).length, tokensBeforeReload);

    await fillPeriod(page, '#manual-scope', 'pr-a');
    await sleepUntilMessage(page, 'Kỳ chưa có lịch đã lưu');
    const periodNotice = page.locator('#manual-period-notice');
    assert.equal(await periodNotice.innerText(),
      'Kỳ OT tháng 11/2026 hiện đang khóa. Vui lòng liên hệ quản trị dự án để mở kỳ và cập nhật OT.');
    assert.equal(await page.locator('#manual-ot [name=duration]').count(), 30);
    const dayOne = page.getByLabel('Giờ OT ngày 1', { exact: true });
    const dayTwo = page.getByLabel('Giờ OT ngày 2', { exact: true });
    const unit = page.getByLabel('Đơn vị (Ban/TT)', { exact: true });
    assert.deepEqual(await unit.locator('option').allTextContents(), [
      'Chọn đơn vị', 'Ban QLPTCB', 'Trung tâm PTPM', 'Trung tâm CNTT', 'TTDVKH', 'Ban KDV&TT',
      'Trung tâm TNTTTM', 'Ban QLRRHĐ&TT', 'Trung tâm DL&PT', 'TTTT', 'Ban Sản phẩm Bán lẻ',
      'Ban Kế toán', 'Trung tâm VHNHBL', 'Khác'
    ]);
    async function addUnit(name) {
      await unit.selectOption({ label: 'Khác' });
      const other = page.getByLabel('Tên đơn vị khác', { exact: true });
      await other.fill(name);
      await other.blur();
      assert.equal(await unit.inputValue(), name.trim());
    }
    assert.equal(await dayOne.isEditable(), true);
    assert.equal(await page.locator('#manual-ot button[type=submit]').isDisabled(), true);
    assert.equal(await page.locator('#report-form').isVisible(), false);
    await addUnit('  Ban cũ giả lập  ');
    await dayOne.fill('1,5');

    await operator.locator('[data-pane=calendar]').click();
    await fillPeriod(operator, '#calendar-scope', 'pr-a');
    await operator.locator('#calendar-scope [name=year]').selectOption('2028');
    await operator.locator('#calendar-scope [name=year]').blur();
    await operator.locator('#calendar-scope [name=month]').selectOption('2');
    assert.equal(await operator.locator('#calendar-days select').count(), 29);
    await fillPeriod(operator, '#calendar-scope', 'pr-a');
    await operator.getByText('Xem đủ 12 tháng', { exact: true }).click();
    assert.equal(await operator.locator('.calendar-year section:visible').count(), 12);
    assert.equal(await operator.locator('#calendar-days select').count(), 30);
    assert.equal(await operator.getByLabel('Ngày 1', { exact: true }).inputValue(), 'NN');
    assert.equal(await operator.getByLabel('Giới hạn giờ ngày 1', { exact: true }).inputValue(), '4');
    assert.equal(await operator.getByLabel('Giới hạn giờ ngày 2', { exact: true }).inputValue(), '2');
    await operator.getByLabel('Ngày 1', { exact: true }).selectOption('NT');
    await operator.getByLabel('Ngày 2', { exact: true }).selectOption('L');
    assert.equal(await operator.getByLabel('Giới hạn giờ ngày 1', { exact: true }).inputValue(), '2');
    assert.equal(await operator.getByLabel('Giới hạn giờ ngày 2', { exact: true }).inputValue(), '4');
    await operator.getByLabel('Giới hạn giờ ngày 1', { exact: true }).fill('20');
    await operator.getByLabel('Giới hạn giờ ngày 2', { exact: true }).fill('5');
    assert.equal(await operator.getByRole('button', { name: 'Mở kỳ', exact: true }).count(), 0);
    await operator.getByRole('button', { name: 'Lưu lịch tháng' }).click();
    await sleepUntilMessage(operator, 'Đã lưu lịch làm việc tháng 11/2026.');
    await operator.getByRole('button', { name: 'Mở kỳ', exact: true }).click();
    await sleepUntilMessage(operator, 'Đã lưu trạng thái kỳ.');
    assert.equal(await operator.getByLabel('Ngày 1', { exact: true }).isDisabled(), true);

    await page.locator('#refresh-ot').click();
    await sleepUntilMessage(page, 'Đã tải dữ liệu mới nhất.');
    assert.equal(await periodNotice.innerText(), '');
    await page.locator('#manual-scope [name=month]').selectOption('10');
    assert.match(await periodNotice.innerText(), /Kỳ OT tháng 10\/2026 hiện đang khóa/);
    await page.locator('#manual-scope [name=month]').selectOption('11');
    assert.equal(await periodNotice.innerText(), '');
    await page.locator('#restore-draft').click();
    assert.equal(await dayOne.inputValue(), '1,5');
    assert.equal(await unit.inputValue(), 'Ban cũ giả lập');
    assert.equal(await page.locator('#manual-ot tr').nth(1).locator('td').nth(1).innerText(), 'L');
    const manual = page.locator('#manual-ot');
    const summary = manual.locator('#manual-summary');
    const confirm = manual.getByRole('checkbox');
    const saveButton = manual.getByRole('button', { name: 'Xác nhận lưu OT' });
    assert.equal(await page.locator('#excel-ot').count(), 0);
    assert.equal(await manual.getByRole('button', { name: 'Xem trước', exact: true }).count(), 0);
    assert.match(await summary.innerText(), /Ban cũ giả lập/);
    assert.equal(await saveButton.isDisabled(), true);
    await dayOne.fill('25');
    await sleepUntilMessage(page, 'Ngày 1 cần số giờ từ 0 đến 24');
    assert.equal(await confirm.isDisabled(), true);
    await dayOne.fill('21');
    assert.equal(await dayOne.getAttribute('aria-invalid'), 'true');
    await sleepUntilMessage(page, 'Ngày 1 vượt giới hạn 20 giờ OT');
    await dayOne.evaluate(input => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', '20\t5,0');
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    assert.equal(await dayTwo.inputValue(), '5,0');
    await sleepUntilMessage(page, 'Tổng OT 25 giờ');
    assert.equal(await summary.locator('tbody tr td').last().innerText(), '25');
    await page.locator('[data-pane=report]').click();
    assert.equal(await manual.isVisible(), false);
    await page.locator('[data-pane=entry]').click();
    assert.equal(await dayOne.inputValue(), '20');
    await confirm.check();
    assert.equal(await saveButton.isEnabled(), true);
    await dayTwo.fill('4');
    assert.equal(await confirm.isChecked(), false);
    assert.equal(await saveButton.isDisabled(), true);
    assert.equal(await summary.locator('tbody tr td').last().innerText(), '24');
    await dayTwo.fill('5,0');
    await confirm.check();
    await addUnit('Ban cũ giả lập đổi tên');
    assert.equal(await confirm.isChecked(), false);
    assert.match(await summary.innerText(), /Ban cũ giả lập đổi tên/);
    await unit.selectOption('Ban cũ giả lập');
    await confirm.check();
    await saveButton.click();
    await sleepUntilMessage(page, 'Đã lưu OT cho 1 cán bộ.');
    assert.equal(await dayTwo.inputValue(), '5');
    assert.equal(entries.find(row => row.project_id === 'pr-a').unit, 'Ban cũ giả lập');
    assert.match(await manual.getByRole('checkbox').evaluate(input => input.parentElement.textContent), /thay thế/);
    assert.equal(await saveButton.isDisabled(), true);

    await fillPeriod(page, '#manual-scope', 'pr-b');
    assert.equal(await unit.inputValue(), 'Ban cũ giả lập');
    assert.ok((await unit.locator('option').allTextContents()).includes('Ban cũ giả lập đổi tên'));
    await addUnit('Ban mới giả lập');
    await dayOne.fill('12');
    await dayTwo.fill('13');
    await sleepUntilMessage(page, 'vượt hạn mức tháng 10 giờ');
    const startSave = calls.length;
    await saveButton.click();
    await page.getByRole('button',{name:'Xác nhận chấm tiếp'}).click();
    await sleepUntilMessage(page, 'Đã lưu OT cho 1 cán bộ.');
    assert.deepEqual(calls.slice(startSave).map(call => call.endpoint), ['/rest/v1/rpc/ot_save_my_entry']);
    const startReport = calls.length;
    await page.locator('[data-pane=report]').click();
    const report = '#report-form';
    await page.locator(report + ' [name=year]').selectOption('2026');
    await page.locator(report + ' [name=month]').fill('11');
    await page.locator(report + ' [name=project]').selectOption('pr-a');

    await sleepUntilMessage(page, 'Tổng OT theo bộ lọc: 25 giờ');
    assert.ok(calls.slice(startReport).filter(call => call.endpoint.endsWith('/ot_entries'))
      .every(call => call.yearFilter === 'eq.2026' && call.userFilter === 'eq.' + account.id));
    const reportText = await page.locator('#report-form').locator('..').innerText();
    assert.match(reportText, /50/);
    assert.match(reportText, /Ban cũ giả lập/);
    assert.doesNotMatch(reportText, /Ban mới giả lập/);
    assert.equal(await page.locator('#report-attendance').count(), 0);
    assert.match(reportText, /vượt 10 giờ/);
    await page.locator('[data-pane=backup]').click();
    const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('#export-backup').click()]);
    assert.match(backup.suggestedFilename(), /ot-supabase-backup/);
    assert.equal(await page.locator('#admin-project').count(), 0);
    await operator.locator('#refresh-ot').click();
    await sleepUntilMessage(operator, 'Đã tải dữ liệu mới nhất.');
    await operator.locator('[data-pane=import]').click();
    await fillPeriod(operator, '#excel-ot', 'pr-b');
    const workbook = binary(bookFrom([['Họ tên', 'Mã cán bộ', 'Đơn vị', 1, 2],
      [account.full_name, '23', 'Ban mới giả lập', 12, 13]]));
    await operator.locator('#excel-ot [name=file]').setInputFiles({
      name: 'fixture.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: workbook
    });
    await operator.locator('#excel-ot button.primary').click();
    await operator.locator('#excel-mapping button').click();
    await operator.locator('#commit-ot input').check();
    await operator.locator('#commit-ot button.primary').click();
    await sleepUntilMessage(operator, 'Đã lưu OT cho 1 cán bộ.');
    assert.ok(calls.some(call => call.actor === admin.id && call.endpoint.endsWith('/ot_submit_entries') &&
      call.fields.p_batch === true && call.fields.p_project === 'pr-b' && call.fields.p_replace === true));

    await operator.locator('[data-pane=management]').click();
    const grantForm = operator.locator('#admin-project-role');
    await operator.getByRole('heading', { name: 'Phân quyền quản trị dự án', exact: true }).waitFor();
    await grantForm.locator('[name=project]').selectOption('pr-a');
    await grantForm.locator('[data-member-search]').click();
    const grantSearch = grantForm.locator('[data-member-search]');
    await grantSearch.fill(account.email);
    await grantForm.getByRole('option', { name: /Cán bộ giả lập/ }).click();
    await grantSearch.fill(provisioned.employee_code);
    await grantForm.getByRole('option', { name: /Cán bộ tạo sẵn/ }).click();
    assert.equal(await grantForm.locator('[data-picked-count]').innerText(), '2 đã chọn');
    await grantForm.getByRole('button', { name: 'Xong' }).click();
    await grantForm.getByRole('button', { name: 'Lưu quyền quản trị dự án' }).click();
    await sleepUntilMessage(operator, 'Đã cập nhật quyền quản trị dự án cho 2 cán bộ.');
    assert.ok(projectAdmins.some(grant => grant.project_id === 'pr-a' && grant.user_id === provisioned.id && grant.active));

    await page.locator('#logout').click();
    await sleepUntilMessage(page, 'Đã đăng xuất');
    await page.goto(base + '/kiem-tra-tai-khoan.html#cau-hinh-du-an');
    await login(page, account);
    await page.getByRole('heading', { name: 'Lịch và kỳ nhập OT', exact: true }).waitFor();
    assert.deepEqual(await page.locator('#calendar-scope [name=project] option').evaluateAll(items =>
      items.map(item => item.value)), ['pr-a']);
    assert.equal(await page.locator('#admin-project-role').count(), 0);
    assert.equal(await page.locator('#admin-profile').count(), 0);
    await fillPeriod(page, '#calendar-scope', 'pr-a');
    await page.getByRole('button', { name: 'Khóa kỳ', exact: true }).click();
    await sleepUntilMessage(page, 'Đã lưu trạng thái kỳ.');
    await page.getByLabel('Ngày 3', { exact: true }).selectOption('L');
    await page.getByLabel('Giới hạn giờ ngày 3', { exact: true }).fill('1:30');
    await page.getByRole('button', { name: 'Lưu lịch tháng' }).click();
    await sleepUntilMessage(page, 'Đã lưu lịch làm việc tháng 11/2026.');
    assert.ok(calls.some(call => call.actor === account.id && call.endpoint.endsWith('/ot_set_calendar_with_limits') &&
      call.fields.p_project === 'pr-a' && call.fields.p_days[2] === 'L' && call.fields.p_limit_minutes[2] === 90));
    await page.getByRole('button', { name: 'Mở kỳ', exact: true }).click();
    await sleepUntilMessage(page, 'Đã lưu trạng thái kỳ.');

    await page.locator('[data-pane=members]').click();
    await page.locator('#team-add').waitFor();
    assert.deepEqual(await page.locator('#team-project option').evaluateAll(items => items.map(item => item.value)), ['pr-a']);
    projectAdmins.push({project_id:'pr-b',user_id:account.id,active:true});
    await page.locator('#refresh-ot').click();
    await sleepUntilMessage(page, 'Đã tải dữ liệu mới nhất.');
    await page.locator('#team-add').waitFor();
    await page.getByText('Thêm người dùng',{exact:true}).click();
    const projectActivation = page.locator('#team-activation');
    await projectActivation.locator('[name=email]').fill('fixture-scoped@bidv.com.vn');
    await projectActivation.locator('[name=fullName]').fill('Tạo sẵn trong dự án');
    await projectActivation.locator('[name=code]').fill('459');
    await projectActivation.locator('[name=password]').fill('scoped');
    await projectActivation.locator('#team-activation-unit').selectOption('Ban QLPTCB');
    assert.equal(await projectActivation.locator('fieldset.provision-projects').isVisible(),true);
    const projectSelectAll = projectActivation.getByRole('checkbox',{name:'Chọn tất cả dự án'});
    assert.equal(await projectSelectAll.isChecked(),false);
    assert.equal(await projectActivation.locator('[name=projects]:checked').count(),0);
    await projectSelectAll.check();
    assert.equal(await projectActivation.locator('[name=projects]:checked').count(),2);
    await projectActivation.getByRole('button', { name: 'Tạo tài khoản' }).click();
    await sleepUntilMessage(page, 'Đã phân công vào 2 dự án.');
    assert.ok(provisionCalls.some(item => item.projects.join(',') === 'pr-a,pr-b' && item.password === 'scoped' && item.unit === 'Ban QLPTCB'));
    projectAdmins.find(item => item.project_id === 'pr-b' && item.user_id === account.id).active = false;
    invitations.push({email:invited.email,full_name:invited.full_name,employee_code:invited.requested_employee_code,project_id:'pr-a'});
    await page.locator('#team-add [name=code]').fill('1');
    await page.getByRole('button', { name: 'Thêm vào dự án', exact: true }).click();
    await sleepUntilMessage(page, 'Đã thêm thành viên vào dự án.');
    assert.ok(memberships.some(row => row.project_id === 'pr-a' && row.user_id === admin.id && row.active));
    await chooseAccount(page.locator('#team-remove'),'quan tri gia lap',admin.full_name);
    assert.equal(await page.locator('#team-remove [name=user]').inputValue(),admin.id);
    await page.getByRole('button', { name: 'Gỡ khỏi dự án', exact: true }).click();
    await sleepUntilMessage(page, 'Đã gỡ thành viên khỏi dự án.');
    assert.ok(memberships.some(row => row.project_id === 'pr-a' && row.user_id === admin.id && !row.active));

    reportGroupsEnabled = true;
    await page.locator('#refresh-ot').click();
    await sleepUntilMessage(page, 'Đã tải dữ liệu mới nhất.');
    await page.locator('[data-pane=report]').click();
    await page.getByText('Để xuất bảng trình ký, chọn một dự án cụ thể trong ô Dự án.').waitFor();
    assert.equal(await page.locator('#report-attendance').isDisabled(), true);
    assert.deepEqual(await page.locator('#report-form [name=project] option').evaluateAll(items =>
      items.map(item => item.value)), ['all', 'pr-a']);
    await fillPeriod(page, '#report-form', 'pr-a');
    await page.getByText('Không có bảng OT chờ duyệt.', { exact:true }).waitFor();
    const reportGroupsSection = page.locator('section[aria-labelledby=report-groups-title]');
    assert.match(await reportGroupsSection.innerText(), /Nhóm A\s+Trưởng nhóm A\s+Người duyệt thay A/);
    assert.doesNotMatch(await reportGroupsSection.innerText(), /Nhóm B/);
    // Another session changes the calendar after this workspace loaded it.
    calendars.find(row => row.project_id === 'pr-a' && row.year === 2026 && row.month === 11).days[3] = 'NN';
    const [attendance] = await Promise.all([page.waitForEvent('download'), page.locator('#report-attendance').click()]);
    assert.equal(attendance.suggestedFilename(), 'Cham-cong-OT-A-2026-11.xlsx');
    const signingSheet = XLSX.read(readFileSync(await attendance.path()), { type: 'buffer' }).Sheets['Chấm công OT'];
    assert.equal(signingSheet.B8.v, '00000023');
    assert.equal(signingSheet.C8.v, 'Ban cũ giả lập');
    assert.equal(signingSheet.D8.v, 20);
    assert.equal(signingSheet.E7.v, 'L');
    assert.equal(signingSheet.G7.v, 'NN');
    assert.equal(signingSheet.AJ8.v, 5);
    assert.equal(signingSheet.AK9.v, 25);
    assert.equal(signingSheet.C13.v, 'Lập bảng');

    reportGroups[0].pending = 1;
    await page.locator('[data-pane=report]').click();
    await reportGroupsSection.getByText('1 bảng OT đang chờ duyệt.').waitFor();
    await reportGroupsSection.getByRole('button', { name:'Xem bảng chờ duyệt nhóm Nhóm A' }).click();
    const pendingDetail = page.locator('#report-pending-detail');
    await pendingDetail.locator('.month-sheet').waitFor();
    assert.equal(await pendingDetail.getByRole('button', { name:'Duyệt phiếu này' }).count(),0);
    await pendingDetail.getByRole('button', { name:'Đóng' }).click();
    await reportGroupsSection.getByRole('button', { name:'Nhắc duyệt nhóm Nhóm A' }).click();
    await sleepUntilMessage(page,'Chưa cấu hình dịch vụ gửi email.');
    assert.ok(calls.some(call => call.actor === account.id && call.endpoint.endsWith('/ot-remind-approval')
      && call.fields.p_project === 'pr-a' && call.fields.p_project_role));
    const projectWarning = page.locator('#report-export-confirm');
    await page.locator('#report-attendance').click();
    await projectWarning.waitFor();
    await projectWarning.getByRole('button', { name:'Quay lại' }).click();
    await projectWarning.waitFor({state:'hidden'});
    await page.locator('#report-attendance').click();
    await projectWarning.waitFor();
    const [projectPendingFile] = await Promise.all([page.waitForEvent('download'),
      projectWarning.getByRole('button', { name:'Tiếp tục xuất' }).click()]);
    assert.equal(projectPendingFile.suggestedFilename(), attendance.suggestedFilename());

    const firstOutsideRequest = calls.length;
    await page.locator('#report-form [name=project]').evaluate(select => {
      select.add(new Option('Outside scope', 'pr-b', true, true));
      select.dispatchEvent(new Event('change'));
    });
    assert.equal(await page.locator('#report-attendance').isDisabled(), true);
    assert.equal(calls.length, firstOutsideRequest);
    assert.equal(await projectWarning.isVisible(), false);

    await operator.locator('[data-pane=report]').click();
    await operator.getByText('Để xuất bảng trình ký, chọn một dự án cụ thể trong ô Dự án.').waitFor();
    assert.equal(await operator.locator('#report-attendance').isDisabled(), true);
    await fillPeriod(operator, '#report-form', 'all');

    const systemGroups = operator.locator('section[aria-labelledby=report-groups-title]');
    await systemGroups.getByText('3 bảng OT đang chờ duyệt.').waitFor();
    assert.match(await systemGroups.innerText(), /Nhóm B/);
    await fillPeriod(operator, '#report-form', 'pr-b');
    await operator.locator('#report-attendance').click();
    const systemWarning = operator.locator('#report-export-confirm');
    await systemWarning.getByText('2 bảng OT đang chờ duyệt.').waitFor();
    assert.doesNotMatch(await systemWarning.innerText(), /Nhóm A/);
    await systemWarning.getByRole('button', { name:'Nhắc duyệt nhóm Nhóm B' }).click();
    await systemWarning.locator('#report-export-feedback').getByText('Dịch vụ email tiếp nhận 1/1 email.').waitFor();
    const [systemPendingFile] = await Promise.all([operator.waitForEvent('download'),
      systemWarning.getByRole('button', { name:'Tiếp tục xuất' }).click()]);
    assert.equal(systemPendingFile.suggestedFilename(), 'Cham-cong-OT-B-2026-11.xlsx');
    const systemBook = XLSX.read(readFileSync(await systemPendingFile.path()), { type:'buffer', cellNF:true, cellStyles:true });
    if (process.env.OT_SIGNING_CHECK) await systemPendingFile.saveAs(process.env.OT_SIGNING_CHECK);
    const systemSheet = systemBook.Sheets['Chấm công OT'];
    assert.match(systemSheet.A1.v, /DỰ ÁN B /);
    assert.equal(systemSheet.A3.v, 'CHẤM LÀM THÊM GIỜ THÁNG 11/2026');
    assert.equal(systemSheet.B8.v, '00000023');
    assert.equal(systemSheet.B8.t, 's');
    assert.equal(systemSheet.C8.v, 'Ban mới giả lập');
    assert.equal(systemSheet.D8.v, 12);
    assert.equal(systemSheet.AK8.f, 'SUM(D8:AH8)');
    assert.equal(systemSheet.AK8.v, 25);
    assert.equal(systemSheet['!merges'].length, 5);
    assert.ok(systemBook.Workbook.Names.some(name => name.Name === '_xlnm.Print_Area'));
    reportGroups[1].pending = 0;
    const [systemFile] = await Promise.all([operator.waitForEvent('download'), operator.locator('#report-attendance').click()]);
    assert.equal(systemFile.suggestedFilename(), systemPendingFile.suggestedFilename());
    assert.equal(await systemWarning.isVisible(), false);
    await operator.locator('#report-form [name=project]').selectOption('all');
    await operator.locator('#report-form [name=mode]').selectOption('yearly');

    await operator.getByRole('heading', { name:'Nhóm duyệt OT · Năm 2026' }).waitFor();
    await operator.locator('#report-csv').click();
    await systemWarning.getByText('1 bảng OT đang chờ duyệt.').waitFor();
    await systemWarning.getByRole('button', { name:'Quay lại' }).click();
    assert.ok(calls.some(call => call.actor === admin.id && call.endpoint.endsWith('/ot_report_approval_groups')
      && call.fields.p_projects.length === 2 && call.fields.p_month === null && !call.fields.p_project_role));
    await operator.locator('[data-pane=management]').click();

    await grantForm.locator('[name=project]').selectOption('pr-a');
    await grantForm.locator('[name=active]').selectOption('false');
    await grantForm.locator('[data-member-search]').click();
    await grantForm.getByRole('option', { name: /Cán bộ giả lập/ }).click();
    await grantForm.getByRole('option', { name: /Cán bộ tạo sẵn/ }).click();
    rejectProjectAdminFor = provisioned.id;
    await grantForm.getByRole('button', { name: 'Xong' }).click();
    await grantForm.getByRole('button', { name: 'Lưu quyền quản trị dự án' }).click();
    await sleepUntilMessage(operator, 'Đã cập nhật quyền quản trị dự án cho 1/2 cán bộ.');
    rejectProjectAdminFor = undefined;
    await grantForm.locator('[name=project]').selectOption('pr-a');
    await grantForm.locator('[name=active]').selectOption('false');
    await grantForm.locator('[data-member-search]').click();
    assert.equal(await grantForm.getByRole('option', { name: /Cán bộ giả lập/ }).count(), 0);
    await grantForm.getByRole('option', { name: /Cán bộ tạo sẵn/ }).click();
    await grantForm.getByRole('button', { name: 'Xong' }).click();
    await grantForm.getByRole('button', { name: 'Lưu quyền quản trị dự án' }).click();
    await sleepUntilMessage(operator, 'Đã cập nhật quyền quản trị dự án cho 1 cán bộ.');
    assert.ok(projectAdmins.some(grant => grant.project_id === 'pr-a' && grant.user_id === provisioned.id && !grant.active));
    await page.locator('#refresh-ot').click();
    await page.locator('[data-role=project]').waitFor({ state: 'detached' });
    await page.getByText('Quản trị dự án · Chưa được cấp quyền', { exact: true }).waitFor();
    assert.equal(await page.locator('#calendar-scope').count(), 0);
    await page.reload();
    await sleepUntilMessage(page, 'Tài khoản chưa có quyền Quản trị dự án.');
    assert.equal(await page.locator('#calendar-scope').count(), 0);

    await page.locator('#logout').click();
    await sleepUntilMessage(page, 'Đã đăng xuất');
    assert.equal(await page.locator('#ot-workspace').innerText(), '');
    await login(page, account);
    await page.getByRole('heading', { name: 'Hồ sơ của tôi' }).waitFor();
    await page.evaluate(() => {
      const key = 'ot-workspace:session';
      const saved = JSON.parse(sessionStorage.getItem(key));
      sessionStorage.setItem(key, JSON.stringify({ ...saved, expiresAt: Date.now() - 1 }));
    });
    await page.reload();
    await page.getByRole('heading', { name: 'Đăng nhập', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('ot-workspace:session')), null);
    await page.goto(base + '/kiem-tra-tai-khoan.html#kich-hoat=' + activationHash);
    const activation = page.locator('#activate-account');
    await activation.waitFor();
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await page.getByRole('button', { name: /Thư mời/ }).count(), 0);
    assert.equal(calls.some(call => call.endpoint.endsWith('/verify') && call.fields.type === 'invite'), false);
    await activation.locator('[name=password]').fill('Fixture-new-password');
    await activation.getByRole('button', { name: 'Kích hoạt tài khoản' }).click();
    await sleepUntilMessage(page, 'Đang hoạt động');
    assert.ok(memberships.some(row => row.user_id === invited.id && row.project_id === 'pr-a' && row.active));
    await page.locator('#logout').click();
    await sleepUntilMessage(page, 'Đã đăng xuất');
    await page.getByRole('button', { name: 'Quên mật khẩu', exact: true }).click();
    const password = page.locator('#set-password');
    await password.locator('[name=email]').fill(invited.email);
    await password.getByRole('button', { name: 'Gửi mã đặt lại mật khẩu' }).click();
    await sleepUntilMessage(page, 'Supabase sẽ gửi mã đặt lại mật khẩu');
    await password.locator('[name=otp]').fill('234567');
    await password.locator('[name=password]').fill('Fixture-new-password');
    await password.getByRole('button', { name: 'Lưu mật khẩu' }).click();
    await sleepUntilMessage(page, 'Đã lưu mật khẩu.');
    assert.ok(calls.some(call => call.endpoint.endsWith('/verify') && call.fields.type === 'recovery'));
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    managedFixture = true;
    const newMember = await context.newPage();
    await newMember.goto(base + '/kiem-tra-tai-khoan.html');
    await login(newMember,joined);
    await newMember.getByText(/Nguyễn Minh Châu.*Đang hoạt động/).waitFor();
    await newMember.getByText(/Bạn chưa có dự án được phân công/).waitFor();
    const manager = await context.newPage();
    await manager.goto(base + '/kiem-tra-tai-khoan.html#nhap-ot');
    await login(manager,admin);
    assert.equal(await manager.locator('[data-pane=backup]').count(),0);
    await manager.locator('[data-pane=review]').click();
    await manager.locator('#approval-review-year').selectOption('2026');
    await manager.locator('#approval-review-month').selectOption('11');
    const details = manager.locator('#approval-review-detail .month-sheet');
    await details.waitFor();
    assert.equal(await manager.getByText('Đã nhắc', {exact:true}).count(), 2);
    assert.equal(await details.locator('thead th').count(),31);
    assert.equal(await details.locator('input').count(),0);
    await manager.getByRole('checkbox',{name:'Chọn tất cả phiếu chờ'}).check();
    await manager.getByRole('button',{name:'Duyệt đã chọn'}).click();
    await manager.getByRole('dialog').getByRole('button',{name:'Xác nhận duyệt',exact:true}).click();
    await sleepUntilMessage(manager,'Đã duyệt 2 phiếu OT.');
    assert.equal(await manager.getByText('Đã nhắc', {exact:true}).count(), 0);
    await manager.locator('[data-role=system]').click();
    await manager.locator('[data-pane=management]').click();
    await chooseAccount(manager.locator('#admin-account'),'chau nguyen',joined.employee_code);
    assert.equal(await manager.locator('#admin-account [name=user]').inputValue(),joined.id);
    await manager.locator('#account-organization-unit').selectOption('Ban QLPTCB');
    await manager.getByRole('button',{name:'Lưu chỉnh sửa'}).click();
    await sleepUntilMessage(manager,'Đã lưu hồ sơ tài khoản.');
    assert.equal(joined.organization_unit,'Ban QLPTCB');
    assert.equal(await manager.locator('[data-pane=backup]').count(),0);
    await manager.getByText('Phân công dự án',{exact:true}).click();
    const assignment = manager.locator('#admin-member');
    await assignment.locator('[name=project]').selectOption('pr-b');
    await assignment.locator('[data-member-search]').click();
    const memberSearch = assignment.locator('[data-member-search]');
    await memberSearch.fill('nguyen minh chau');
    const chau = assignment.getByRole('option',{name:/Nguyễn Minh Châu/});
    await memberSearch.press('Enter');
    assert.equal(await chau.getAttribute('aria-selected'),'true');
    await memberSearch.press('Escape');
    await assignment.getByRole('button',{name:'Bỏ chọn Nguyễn Minh Châu'}).click();
    assert.equal(await chau.getAttribute('aria-selected'),'false');
    assert.equal(await memberSearch.evaluate(input => input === document.activeElement),true);
    await chau.click();
    await memberSearch.fill('00000457');
    await assignment.getByRole('option',{name:/00000457/}).click();
    await memberSearch.press('Escape');
    await assignment.getByRole('button',{name:'Lưu phân công'}).click();
    await sleepUntilMessage(manager,'Đã cập nhật phân công cho 2 cán bộ.');
    assert.ok(memberships.some(item => item.project_id === 'pr-b' && item.user_id === joined.id));
    assert.ok(memberships.some(item => item.project_id === 'pr-b' && item.user_id === invited.id));
    const firstLogin = await context.newPage();
    await firstLogin.goto(base + '/kiem-tra-tai-khoan.html');
    const loginForm = firstLogin.locator('#login');
    const firstForm = firstLogin.locator('#set-password');
    async function signInForFirstPassword() {
      const start = calls.length;
      await loginForm.locator('[name=email]').fill(provisioned.email);
      await loginForm.locator('[name=password]').fill('123456');
      await loginForm.getByRole('button',{name:'Đăng nhập'}).click();
      await firstLogin.getByRole('heading',{name:'Đổi mật khẩu lần đầu',exact:true}).waitFor();
      await sleepUntilMessage(firstLogin,'Kiểm tra email BIDV để lấy OTP');
      assert.equal(await firstLogin.locator('#ot-workspace').isVisible(),false);
      assert.equal(await firstLogin.locator('#change-password').isVisible(),false);
      assert.equal(await firstLogin.locator('.account-nav').isVisible(),false);
      assert.equal(await firstForm.locator('[name=otp]').isVisible(),true);
      assert.equal(await firstLogin.evaluate(() => sessionStorage.getItem('ot-workspace:session')),null);
      assert.deepEqual(calls.slice(start).filter(call => call.endpoint.endsWith('/recover')).map(call => call.fields.email),[provisioned.email]);
    }
    allowPasswordGrantBeforeSetup = true;
    await signInForFirstPassword();
    await firstForm.getByRole('button',{name:'Quay lại đăng nhập'}).click();
    await loginForm.waitFor();
    allowPasswordGrantBeforeSetup = false;
    await signInForFirstPassword();
    await firstForm.locator('[name=otp]').fill('234567');
    await firstForm.locator('[name=password]').fill('abc869');
    await firstForm.getByRole('button',{name:'Lưu mật khẩu'}).click();
    await sleepUntilMessage(firstLogin,'Đã lưu mật khẩu.');
    assert.equal(firstPasswordPending,false);
    await loginForm.locator('[name=password]').fill('abc869');
    await loginForm.getByRole('button',{name:'Đăng nhập'}).click();
    const openChange = firstLogin.getByRole('button',{name:'Đổi mật khẩu',exact:true});
    await openChange.waitFor();
    const sessionBeforeChange = await firstLogin.evaluate(() => sessionStorage.getItem('ot-workspace:session'));
    const changeStart = calls.length;
    await openChange.click();
    const changeForm = firstLogin.locator('#change-account-password');
    const currentPassword = changeForm.getByLabel('Mật khẩu hiện tại');
    const newPassword = changeForm.getByLabel('Mật khẩu mới');
    const saveChange = changeForm.getByRole('button',{name:'Lưu mật khẩu'});
    assert.equal(await changeForm.getByLabel('Email BIDV').inputValue(),provisioned.email);
    assert.equal(await changeForm.getByLabel('Mã OTP').count(),0);
    await currentPassword.fill('wrong-password');
    await newPassword.fill('def987');
    await saveChange.click();
    await sleepUntilMessage(firstLogin,'Mật khẩu hiện tại không đúng.');
    assert.equal(await currentPassword.inputValue(),'');
    assert.equal(await newPassword.inputValue(),'');
    assert.equal(permanentPassword,'abc869');
    assert.equal(await firstLogin.evaluate(() => sessionStorage.getItem('ot-workspace:session')),sessionBeforeChange);
    verifyCurrentFixture = true;
    await currentPassword.fill('abc869');
    await newPassword.fill('def987');
    await saveChange.click();
    await sleepUntilMessage(firstLogin,'Đã lưu mật khẩu.');
    assert.equal(permanentPassword,'def987');
    assert.equal(await firstLogin.evaluate(() => sessionStorage.getItem('ot-workspace:session')),null);
    assert.equal(calls.slice(changeStart).some(call => /\/(recover|verify|reauthenticate)$/.test(call.endpoint)),false);
    verifyCurrentFixture = false;
    await loginForm.locator('[name=password]').fill('def987');
    await loginForm.getByRole('button',{name:'Đăng nhập'}).click();
    await openChange.click();
    await changeForm.getByRole('button',{name:'Quay lại workspace'}).click();
    await firstLogin.getByRole('heading',{name:'Hồ sơ của tôi'}).waitFor();
    assert.equal(await firstLogin.evaluate(() => document.documentElement.scrollWidth), width);
    console.log('PASS provisioning UI: default/custom temporary passwords, no mail on create, OTP and six-character password at first sign-in, and password change button.');
    console.log('PASS Supabase approval UI: auto activation, read-only month grid, bulk review, account editing and searchable multi-assignment.');
    console.log('PASS Supabase mocked: registration, OTP, activation links, password recovery, reload and expiry, user management, project membership, three selectable roles, live OT confirmation, monthly draft, unit history, signing XLSX, inline calendar and locked period, Excel OT, filter, warning and export.');
  } finally {
    await browser?.close();
    server.kill();
  }
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });

module.exports = { routeRequest, login, admin, account, projects, periods, calendars, entries, projectAdmins, memberships, calls,
  approvalRows, reportGroups, enableApprovals() { managedFixture = reportGroupsEnabled = true; } };
