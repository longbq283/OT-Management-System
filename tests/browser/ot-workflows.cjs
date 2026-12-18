const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {existsSync,readFileSync} = require('node:fs');
const {chromium} = require('playwright');
const {XLSX} = require('../fixtures/workbooks.cjs');
const {routeRequest,login,admin,account,entries,calendars,periods,memberships,projectAdmins,
  calls,approvalRows,reportGroups,enableApprovals} = require('./supabase.cjs');

const port = process.env.OT_FLOW_PORT || '4192';
const url = 'http://127.0.0.1:' + port + '/kiem-tra-tai-khoan.html';
const review = '#duyet-ot?project=pr-b&group=12&year=2026&months=11';
const fits = async page => assert.ok(await page.evaluate(() =>
  document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('dialog[open]')]
    .every(d => d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth)));
const waitReady = page => page.locator('#report-csv:enabled').waitFor();

async function fullMonth(page, selector, count) {
  const sheet = page.locator(selector+' .month-scroll');
  assert.equal(await sheet.locator('thead th[data-day-type]').count(),count);
  for (const width of [701,768,1024,1279,1280,1366,1440,1500,1594,1680,1920]) {
    await page.setViewportSize({width,height:900});
    await fits(page);
    assert.ok(await sheet.evaluate(view => {
      const bounds = view.getBoundingClientRect();
      const cells = [...view.querySelectorAll('th,td')];
      const days = [...view.querySelectorAll('thead th[data-day-type]')];
      const lines = new Set(days.map(day => day.getBoundingClientRect().top));
      const horizontal = innerWidth >= 1024;
      const axis = horizontal ? 'left' : 'top';
      return lines.size === (horizontal ? 1 : days.length)
        && view.scrollWidth <= view.clientWidth + 1
        && (horizontal ? view.scrollHeight <= view.clientHeight + 1 : view.scrollHeight > view.clientHeight)
        && cells.every(cell => {
          const rect = cell.getBoundingClientRect();
          return rect.width >= 26 && rect.left >= bounds.left && rect.right <= bounds.right + 1
            && (!horizontal || (rect.bottom <= bounds.bottom + 1 && rect.top >= bounds.top));
        }) && [...view.querySelectorAll('tbody tr')].every(row => days.every((day,i) =>
          Math.abs(day.getBoundingClientRect()[axis] - row.cells[i+1].getBoundingClientRect()[axis])<1));
    }), selector + ' · ' + count + ' days at ' + width);
    if (count === 31) {
      const last = sheet.locator('input[name=limit]').last();
      assert.ok(await last.evaluate(input => {
        const previous = input.value;
        input.value = '12:30';
        const fits = input.scrollWidth <= input.clientWidth;
        input.value = previous;
        return fits;
      }), 'Time on day 31 at ' + width);
    }
  }
}

async function main() {
  enableApprovals();
  Object.assign(account,{status:'active',employee_code:'00000023'});
  projectAdmins.push({project_id:'pr-a',user_id:account.id,active:true});
  memberships.push({project_id:'pr-a',user_id:account.id,active:true});
  periods[0].is_open = true;
  calendars.push({...calendars[0],project_id:'pr-a'});
  for (const item of approvalRows) item.group_id = '12';
  for (const group of reportGroups) group.pending = 0;
  for (const [id,project_id,minutes] of [[1,'pr-a',60],[2,'pr-b',30]]) {
    entries.push({id,project_id,year:2026,month:11,user_id:account.id,employee_code:'00000023',full_name:'Cán bộ QA',
      unit:project_id,active:true,nt_minutes:minutes,nn_minutes:0,total_minutes:minutes,unclassified_minutes:0,
      source:'daily',days:[{date:'2026-11-01',minutes,type:'NT'}]});
  }
  const browser = await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE ||
    (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)});
  const server = spawn('python3',['-m','http.server',port,'--bind','127.0.0.1'],{stdio:'ignore'});
  try {
    for (let i=0;i<40;i++) {
      if (await fetch(url).then(r=>r.ok).catch(()=>false)) break;
      await new Promise(r=>setTimeout(r,100));
    }
    const context = await browser.newContext({viewport:{width:360,height:800},hasTouch:true});
    context.setDefaultTimeout(10000);
    const errors = [];
    context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
    let mail = {};
    let fail = false, slow = false, race = false, used = 60;
    await context.route('https://*.supabase.co/**',async route => {
      const endpoint = new URL(route.request().url()).pathname;
      const body = route.request().postDataJSON();
      const send = (json,status=200) => route.fulfill({json,status,headers:{'access-control-allow-origin':'*'}});
      if (endpoint.endsWith('ot_project_candidates')) {
        const people = Array.from({length:502},(_,i)=>({
          user_id:body.p_project+'-'+i, employee_code:String(10000000+i),
          full_name:i<2 ? 'Đặng Thị Ánh' : 'Thành viên '+i, assigned:i!==500,
          organization_unit:i===501?'Khác':'Ban QLPTCB'
        }));
        return send(people);
      }
      if (endpoint.endsWith('ot_report_approval_groups')) {
        if (fail) { fail = false; return send({code:'TEST'},500); }
        if (slow && body.p_projects.length===1) await new Promise(r=>setTimeout(r,body.p_projects[0]==='pr-a'?800:200));
      }
      if (endpoint.endsWith('ot-remind-approval')) return send({count:2,provider:'gmail',email:'attempted',recipients:1,...mail});
      if (endpoint.endsWith('ot_month_caps')) return send(Array(30).fill(120));
      if (endpoint.endsWith('ot_set_month_caps')) {
        assert.equal(body.p_minutes[0],480);
        assert.equal(body.p_expected[0],120);
        return send(null);
      }
      if (endpoint.endsWith('ot_review_periods')) return send([{month:11,pending:2,approved:0,returned:0},
        {month:12,pending:0,approved:1,returned:0}]);
      if (endpoint.endsWith('ot_my_entry_period') && body.p_project==='pr-b') {
        const entry = entries[1];
        return send({version:{entry_id:entry.id,last_entry_id:entry.id,request_id:null,request_state:null},
          period:periods[1],calendar:calendars[0],entries,caps:Array(30).fill(120),
          usage:[{project:'pr-a',day:1,saved:used,pending:30},{project:'pr-a',day:2,saved:120,pending:0}]});
      }
      if (race && endpoint.endsWith('ot_save_my_entry')) {
        race=false; used=120;
        return send({code:'PT409',message:'OT_SHARED_LIMIT',details:'{"date":"2026-11-01","employee":"00000023"}'},409);
      }
      return routeRequest(route);
    });

    const member = await context.newPage();
    await member.goto(url+'#nhap-ot');
    await fits(member);
    assert.deepEqual(await member.evaluate(async () => {
      const { reviewRoute } = await import('./src/supabase/approvals.js');
      return [2025,2026,2026.5,2100,2101].map(year =>
        reviewRoute('#duyet-ot?project=p&group=1&months=10&year=' + year)?.year ?? null);
    }), [null,2026,null,2100,null]);
    const password = member.locator('#login-password');
    await member.locator('#toggle-password').click();
    assert.equal(await password.getAttribute('type'),'text');
    assert.equal(await member.locator('[data-auth=register],#register').count(),0);
    await member.locator('[data-auth=set-password]').click();
    await fits(member);
    await member.locator('[data-auth=login]').click();
    assert.equal(await password.getAttribute('type'),'password');
    await login(member,account);
    await member.locator('#manual-scope [name=project]').selectOption('pr-b');
    const day = member.getByLabel('Giờ OT ngày 1',{exact:true});
    const save = member.locator('#manual-ot button[type=submit]');
    await member.locator('#quota-summary').getByText(/Hết hạn mức/).waitFor();
    await member.locator('#manual-unit').selectOption('Ban QLPTCB');
    await fullMonth(member,'#manual-sheet',30);
    // Jump on phones and rotate into full-month mode without losing the draft.
    const last = member.getByLabel('Giờ OT ngày 30',{exact:true});
    for (const [width,height] of [[320,640],[844,390],[1280,844],[390,844]]) {
      await member.setViewportSize({width,height});
      const jump = member.locator('#manual-sheet [data-jump="29"]');
      if (await jump.isVisible()) await jump.click();
      await fits(member);
      assert.ok(await last.evaluate(input => {
        const view = input.closest('.month-scroll');
        const area = view.getBoundingClientRect();
        const head = view.querySelector('th').getBoundingClientRect();
        const cell = input.getBoundingClientRect();
        return cell.right <= area.right && cell.left >= area.left && cell.bottom <= area.bottom
          && cell.top >= head.bottom && head.top >= area.top - 1
          && [...view.querySelectorAll('th:first-child')].every(th=>th.scrollWidth <= th.clientWidth + 1);
      }), 'Day 30 and sticky labels at ' + width);
      if (width === 320) await last.fill('0:15');
      assert.equal(await last.inputValue(),'0:15');
    }
    await last.fill('');
    await member.locator('#manual-sheet [data-jump="1"]').click();
    await member.setViewportSize({width:360,height:800});
    await day.fill('1:01');
    assert.equal(await day.getAttribute('aria-invalid'),'true');
    assert.ok(await save.isDisabled());
    await member.locator('#fix-day').tap();
    assert.ok(await day.evaluate(el=>document.activeElement===el));
    await day.fill('1');
    assert.ok(await member.locator('#fix-day').isHidden());
    await member.reload();
    await member.getByText('Có nháp chưa lưu').waitFor();
    assert.equal(await day.inputValue(),'0:30');
    await member.locator('#manual-scope [data-year-step="1"]').tap();
    await member.locator('#manual-ot').waitFor();
    assert.equal(await member.locator('#manual-year').inputValue(),'2027');
    assert.equal(await member.locator('#restore-draft').count(),0);
    await member.locator('#manual-scope [data-year-step="-1"]').tap();
    assert.equal(await member.locator('#manual-year').inputValue(),'2026');
    assert.ok(!calls.some(c=>c.endpoint.endsWith('ot_save_my_entry')));
    await member.locator('#restore-draft').click();
    assert.equal(await day.inputValue(),'1');
    assert.equal(await member.locator('#manual-unit').inputValue(),'Ban QLPTCB');
    if (process.env.OT_UI) await member.locator('#pane-entry').screenshot({path:process.env.OT_UI + '/entry.png'});
    await save.click();
    await fits(member);
    if (process.env.OT_UI) await member.screenshot({path:process.env.OT_UI + '/overlap.png'});
    assert.equal(await member.evaluate(()=>document.activeElement.textContent),'Quay lại');
    await member.keyboard.press('Escape');
    await member.locator('dialog[open]').waitFor({state:'hidden'});
    assert.ok(await save.evaluate(el=>document.activeElement===el));
    race=true;
    await save.click();
    await member.getByText('Xác nhận chấm tiếp',{exact:true}).click();
    await member.locator('#error').getByText(/2026-11-01/).waitFor();
    assert.equal(await day.inputValue(),'1');
    assert.ok(await save.isDisabled());
    entries[1].id=5;
    periods[1].is_open=false;
    await member.reload();
    await member.getByText(/Đối chiếu trước khi khôi phục/).waitFor();
    await member.locator('#discard-draft').click();
    await day.fill('0:20');
    assert.ok(await save.isDisabled());
    await member.locator('#logout').click();
    assert.equal(await member.evaluate(()=>Object.keys(sessionStorage).some(k=>k.includes(':draft:'))),false);
    console.log('PASS draft, conflict, locked, 1 min over, keyboard, race, logout');

    const page=await context.newPage();
    await page.goto(url);
    await login(page,admin);
    await page.locator('[data-role=system]').click();
    for (const [year,month,days] of [[2026,2,28],[2028,2,29],[2026,12,31],[2026,11,30]]) {
      await page.locator('#calendar-scope [name=year]').selectOption(String(year));
      await page.locator('#calendar-scope [name=month]').selectOption(String(month));
      await fullMonth(page,'#calendar-days',days);
    }
    await page.setViewportSize({width:360,height:800});
    await page.locator('#calendar-scope [name=year]').selectOption('2026');
    await page.locator('#calendar-scope [name=month]').selectOption('11');
    await page.getByText(/Trần OT chung của tất cả dự án/).click();
    await page.getByLabel('Trần chung ngày 1',{exact:true}).waitFor();
    await fullMonth(page,'.caps-content',30);
    await page.setViewportSize({width:360,height:800});
    await page.getByLabel('Trần chung ngày 1',{exact:true}).fill('8');
    await page.getByLabel(/Tôi xác nhận áp dụng trần này/).check();
    await page.getByText('Lưu trần chung',{exact:true}).click();
    await page.getByText(/Đã lưu trần OT chung/).waitFor();
    await page.locator('[data-pane=report]').click();
    const field=name=>page.locator('#report-form [name='+name+']');
    const years = await field('year').locator('option').evaluateAll(options => options.map(o => Number(o.value)));
    assert.equal(new Set(years).size,75);
    assert.equal(Math.min(...years),2026);
    assert.equal(Math.max(...years),2100);
    await field('year').selectOption('2026');
    const previous = page.locator('#report-form [data-year-step="-1"]');
    const next = page.locator('#report-form [data-year-step="1"]');
    assert.ok(await previous.isDisabled());
    await next.tap();
    assert.equal(await field('year').inputValue(),'2027');
    await waitReady(page);
    assert.match(await page.locator('#report-status').innerText(),/2027/);
    await field('year').selectOption('2100');
    assert.ok(await next.isDisabled());
    await field('year').selectOption('2027');
    await previous.tap();
    assert.equal(await field('year').inputValue(),'2026');
    await field('month').fill('');
    assert.ok(await page.locator('#report-csv').isDisabled());
    await field('month').fill('11');
    await waitReady(page);
    for(const width of [360,390,1280]) {
      await page.setViewportSize({width,height:844});
      slow=true;
      const a=page.waitForRequest(r=>r.url().endsWith('ot_report_approval_groups') && r.postDataJSON().p_projects[0]==='pr-a');
      await field('project').selectOption('pr-a');
      await a;
      await field('project').selectOption('pr-b');
      assert.equal(await page.locator('#report-form [id^=report-]:disabled').count(),3);
      await fits(page);
      assert.equal(await page.locator('#report-form').getAttribute('aria-busy'),'true');
      await waitReady(page);
      assert.equal(await page.locator('#report-form').getAttribute('aria-busy'),null);
      await page.waitForTimeout(850);
      slow=false;
      assert.match(await page.locator('#report-status').innerText(),/Dự án giả lập B · Tháng 11\/2026/);
      assert.doesNotMatch(await page.locator('#report-results').innerText(),/Nhóm A/);
      const [csv]=await Promise.all([page.waitForEvent('download'),page.locator('#report-csv').click()]);
      assert.match(readFileSync(await csv.path(),'utf8'),/"00000023","Cán bộ QA","0.5"/);
      await fits(page);
    }
    await field('query').pressSequentially('pr-a',{delay:25});
    await waitReady(page);
    assert.ok(await field('query').evaluate(el=>el===document.activeElement && el.selectionStart===4));
    assert.ok(await page.locator('#report-attendance').isDisabled());
    const [xlsx]=await Promise.all([page.waitForEvent('download'),page.locator('#report-xlsx').click()]);
    const sheet=XLSX.read(readFileSync(await xlsx.path()),{type:'buffer'}).Sheets['Tổng hợp OT'];
    assert.equal(sheet.A6,undefined);
    fail=true;
    await field('query').fill('');
    await page.locator('#report-retry').waitFor();
    assert.ok(await page.locator('#report-csv').isDisabled());
    reportGroups[1].pending=2;
    await page.locator('#report-retry').click();
    await waitReady(page);
    for (const width of [320,360,390,768,1280]) {
      await page.setViewportSize({width,height:844});
      if (process.env.OT_UI) await page.locator('#pane-report').screenshot({path:process.env.OT_UI + '/report-' + width + '.png'});
      assert.match(await page.locator('.has-pending').innerText(),/2 bảng/);
      assert.ok(await page.locator('#report-results > .data-list').first().evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      for (const target of ['report-staff-title','report-groups-title']) {
        await page.locator('[data-report-jump="'+target+'"]').tap();
        assert.equal(await page.evaluate(()=>document.activeElement.id),target);
      }
      const view = page.locator('#report-results > section [data-view-pending]');
      await view.click();
      await page.locator('#report-pending-detail[open]').waitFor();
      await fits(page);
      const picker = page.locator('#report-pending-picker');
      const search = picker.getByRole('combobox');
      await search.tap();
      await search.fill('can bo 2');
      await search.press('Enter');
      assert.match(await page.locator('#report-pending-content h3').first().innerText(), /Cán bộ 2/);
      if (width > 700) {
        const grid = page.locator('#report-pending-detail .month-scroll');
        assert.ok(await grid.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
      }
      if (width <= 390) {
        const dialog = page.locator('#report-pending-detail');
        await dialog.evaluate(el=>el.scrollTop=el.scrollHeight);
        const close = dialog.locator('.pending-heading button');
        assert.ok(await close.evaluate(el=>el.getBoundingClientRect().top>=el.closest('dialog').getBoundingClientRect().top));
        await close.tap();
      } else await page.keyboard.press('Escape');
      await page.waitForFunction(()=>document.activeElement.hasAttribute('data-view-pending'));
    }
    // The export warning and report share one detail dialog.
    for (let i=0;i<2;i++) {
      await page.locator('#report-csv').click();
      const warning = page.locator('#report-export-confirm');
      await warning.locator('[data-view-pending]').click();
      const detail = page.locator('#report-pending-detail[open]');
      await detail.waitFor();
      assert.equal(await detail.locator('.person-field').count(),1);
      assert.match(await detail.getByRole('combobox').inputValue(),/Cán bộ 1/);
      await detail.locator('.pending-heading button').click();
      await warning.locator('button[value=cancel]').click();
    }
    for (const [result,message] of [[{sent:1},'Gmail đã chấp nhận'],[{skipped:2},'Bỏ qua do trùng'],
      [{failed:1},'Gửi thất bại'],[{unknown:1},'Chưa rõ kết quả']]) {
      mail = result;
      await page.locator('#report-results > section [data-remind-group]').click();
      await page.locator('#report-results > section [data-delivery]').filter({hasText:message}).waitFor();
    }
    console.log('PASS filters, stale, error retry, focus, CSV, XLSX, pending detail 320/360/390/768/1280');

    for (const [role,width] of [['system',1440],['project',360]]) {
      await page.setViewportSize({width,height:844});
      if (role==='project') await page.locator('[data-role=project]').click();
      await page.locator('[data-pane=groups]').click();
      const form = page.locator('#approval-group-editor');
      const primary = form.locator('.person-field').first();
      const backup = form.locator('.person-field').last();
      const find = primary.getByRole('combobox');
      await find.tap();
      assert.equal(await primary.locator('input:visible').count(),1);
      assert.equal(await find.getAttribute('aria-expanded'),'true');
      await fits(page);
      assert.equal(await primary.getByRole('option').count(),500);
      await find.pressSequentially('dang thi anh');
      assert.equal(await primary.getByRole('option').count(),2);
      if (process.env.OT_UI) await page.screenshot({path:process.env.OT_UI+'/picker-'+width+'.png'});
      await find.press('ArrowDown');
      await find.press('Enter');
      assert.equal(await form.locator('[name=reviewer]').inputValue(),'pr-a-1');
      assert.match(await find.inputValue(),/Đặng Thị Ánh/);
      await find.tap();
      await find.fill('10000501');
      await primary.getByText('Không tìm thấy kết quả phù hợp.').waitFor();
      await find.press('Enter');
      await find.press('Escape');
      assert.match(await find.inputValue(),/Đặng Thị Ánh/);
      assert.equal(await find.getAttribute('aria-expanded'),'false');
      assert.equal(await form.locator('[name=reviewer]').inputValue(),'pr-a-1');
      await backup.getByRole('combobox').tap();
      await backup.getByRole('combobox').fill('10000499');
      await backup.getByRole('option').tap();
      assert.equal(await form.locator('[name=backup]').inputValue(),'pr-a-499');
      await backup.getByRole('combobox').tap();
      await backup.getByRole('option').first().tap();
      assert.equal(await form.locator('[name=backup]').inputValue(),'');
      if (role==='system') {
        await page.locator('#approval-group-project').selectOption('pr-b');
        await page.waitForFunction(()=>document.querySelector('[name=reviewer] option:last-child')?.value==='pr-b-499');
        assert.equal(await form.locator('[name=reviewer]').inputValue(),'');
      }
    }
    console.log('PASS system and project reviewer search, 500 eligible, duplicates, accent folding, escape, backup, scope reset');

    const reviewer=await context.newPage();
    await reviewer.goto(url+review+'&request=1');
    await login(reviewer,admin);
    await reviewer.locator('#approval-review-detail .month-sheet').waitFor();
    assert.equal(await reviewer.locator('#approval-review-project').inputValue(),'pr-b');
    assert.equal(await reviewer.locator('#approval-review-month').inputValue(),'11');
    assert.ok(await reviewer.locator('[data-review-state=pending][aria-current=true]').isVisible());
    await fits(reviewer);
    await reviewer.locator('[data-open-request]').last().click();
    assert.ok(await reviewer.locator('#approval-review-detail').evaluate(el => document.activeElement === el));
    await reviewer.locator('#approval-review-detail .logged-days li').first().waitFor();
    await reviewer.locator('#approval-review-detail [data-jump="22"]').click();
    await fits(reviewer);
    await reviewer.locator('#review-list').tap();
    assert.ok(await reviewer.locator('[data-open-request]').last().evaluate(el=>document.activeElement===el));
    await reviewer.goto(url+review+'%2C12');
    await reviewer.locator('[data-review-period="11"]').click();
    await reviewer.locator('#approval-review-detail .month-sheet').waitFor();
    for (const state of ['returned','approved']) {
      approvalRows[0].state=state;
      await reviewer.goto(url+review+'&request=1');
      await reviewer.locator('[data-review-state='+state+'][aria-current=true]').waitFor();
      assert.equal(await reviewer.locator('#approval-approve-one').count(),0);
      await reviewer.goto(url+review+'%2C12');
      await reviewer.locator('[data-review-period="11"]').waitFor();
    }
    await member.goto(url+review);
    await login(member,account);
    await member.getByText(/không có quyền duyệt dự án/).waitFor();
    assert.equal(await member.locator('#approval-review-detail').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS logged-out review link, multiple periods, returned, approved, outsider');
  } finally { await browser.close(); server.kill(); }
}
main().catch(e=>{ console.error(e); process.exitCode=1; });
