begin;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000001','system@bidv.com.vn',now(),'{"full_name":"System","employee_code":"1"}'),
 ('00000000-0000-0000-0000-000000000002','manager@bidv.com.vn',now(),'{"full_name":"Manager","employee_code":"2"}'),
 ('00000000-0000-0000-0000-000000000003','owner@bidv.com.vn',now(),'{"full_name":"Owner","employee_code":"3"}'),
 ('00000000-0000-0000-0000-000000000004','lead@bidv.com.vn',now(),'{"full_name":"Lead","employee_code":"4"}'),
 ('00000000-0000-0000-0000-000000000005','backup@bidv.com.vn',now(),'{"full_name":"Backup","employee_code":"5"}');
update public.ot_profiles set status = 'active', employee_code = requested_employee_code;
update public.ot_profiles set role = 'admin' where employee_code = '00000001';

insert into public.ot_projects(id,code,name) values
 ('10000000-0000-0000-0000-000000000001','A','Project A'),
 ('10000000-0000-0000-0000-000000000002','B','Project B');
insert into public.ot_project_admins(project_id,user_id,active,changed_by) values
 ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',true,'00000000-0000-0000-0000-000000000001');
insert into public.ot_project_members(project_id,user_id,active)
select p.id, u.id, true from public.ot_projects p cross join public.ot_profiles u;
insert into public.ot_periods(project_id,year,month)
select id, 2026, 11 from public.ot_projects;
insert into public.ot_period_calendars(project_id,year,month,days,limit_minutes,changed_by)
select id,2026,11,(select jsonb_agg('NT'::text) from generate_series(1,30)),
  (select jsonb_agg(120) from generate_series(1,30)),'00000000-0000-0000-0000-000000000001'
from public.ot_projects;
insert into public.ot_entries(project_id,user_id,year,month,employee_code,full_name,unit,nt_minutes,nn_minutes,
  unclassified_minutes,source,days,period_data_revision,created_by)
select p.id,u.id,2026,11,u.employee_code,u.full_name,'Unit',case when p.code='A' then 60 else 120 end,
  0,0,'daily',jsonb_build_array(jsonb_build_object('date',case when p.code='A' then '2026-11-02' else '2026-11-03' end,'type','NT',
  'minutes',case when p.code='A' then 60 else 120 end)),1,u.id
from public.ot_projects p cross join public.ot_profiles u where u.employee_code='00000003';
insert into public.ot_approval_groups(id,project_id,name,enabled,reviewer_id,backup_id) overriding system value values
 (1,'10000000-0000-0000-0000-000000000001','Group A',true,'00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000005'),
 (2,'10000000-0000-0000-0000-000000000002','Group B',true,'00000000-0000-0000-0000-000000000002',null);
insert into public.ot_approval_requests(id,group_id,project_id,year,month,user_id,row_data,calendar_days,state,submitted_by)
overriding system value
select r.id,g.id,g.project_id,r.year,r.month,u.id,'{}','[]',r.state,u.id
from (values (11,1,2026,11,'pending'), (12,1,2026,12,'pending'), (13,1,2025,11,'pending'),
             (14,1,2026,11,'approved'), (21,2,2026,11,'approved')) r(id,group_id,year,month,state)
join public.ot_approval_groups g on g.id = r.group_id
cross join public.ot_profiles u where u.employee_code = '00000003';

create function pg_temp.check_ok(value boolean) returns void language plpgsql as $$
begin
  if value is not true then raise exception 'Approval reminder assertion failed'; end if;
end;
$$;

create function pg_temp.expect_denied(statement text) returns void language plpgsql as $$
begin
  begin execute statement;
  exception when insufficient_privilege then return;
  end;
  raise exception 'Unexpected access: %',statement;
end;
$$;

select set_config('ot.test_a','10000000-0000-0000-0000-000000000001',true);
select set_config('ot.test_b','10000000-0000-0000-0000-000000000002',true);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select pg_temp.check_ok((select count(*)=2 and sum(total_minutes)=180 from public.ot_entries where active));
select pg_temp.check_ok(ot_report_approval_groups(array[current_setting('ot.test_a')::uuid,current_setting('ot.test_b')::uuid],
  2026,11,false) @> '[{"name":"Group A","reviewer":"Lead","backup":"Backup","pending":1},{"name":"Group B","backup":null,"pending":0}]');
select pg_temp.check_ok(ot_report_pending_requests(current_setting('ot.test_a')::uuid,1,2026,11,false)
  @> '[{"id":"11","state":"pending","month":11}]');
select pg_temp.check_ok(ot_remind_approval_group(current_setting('ot.test_a')::uuid,1,2026,11,false)=1);
select pg_temp.check_ok(ot_remind_approval_group(current_setting('ot.test_b')::uuid,2,2026,11,false)=0);
select pg_temp.expect_denied($q$select ot_report_approval_groups(array[current_setting('ot.test_b')::uuid],2026,11,true)$q$);

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select pg_temp.check_ok((select count(*)=1 and sum(total_minutes)=60 from public.ot_entries
  where project_id=current_setting('ot.test_a')::uuid and year=2026 and month=11 and active));
select pg_temp.check_ok((select count(*)=0 from public.ot_entries where project_id=current_setting('ot.test_b')::uuid));
select pg_temp.check_ok(ot_report_approval_groups(array[current_setting('ot.test_a')::uuid],2026,null,true)
  @> '[{"name":"Group A","pending":2}]');
select pg_temp.check_ok(ot_report_approval_groups(array[current_setting('ot.test_a')::uuid],2026,10,true)
  @> '[{"name":"Group A","pending":0}]');
select pg_temp.check_ok(ot_remind_approval_group(current_setting('ot.test_a')::uuid,1,2026,10,true)=0);
select pg_temp.check_ok(ot_remind_approval_group(current_setting('ot.test_a')::uuid,1,2026,11,true)=1);
select pg_temp.expect_denied($q$select ot_report_approval_groups(array[current_setting('ot.test_a')::uuid,
  current_setting('ot.test_b')::uuid],2026,11,true)$q$);
select pg_temp.expect_denied($q$select ot_remind_approval_group(current_setting('ot.test_b')::uuid,2,2026,11,true)$q$);
select pg_temp.expect_denied($q$select ot_remind_approval_group(current_setting('ot.test_b')::uuid,2,2026,11,false)$q$);
select pg_temp.check_ok(jsonb_array_length(ot_report_pending_requests(current_setting('ot.test_a')::uuid,1,2026,null,true))=2);
select pg_temp.expect_denied($q$select ot_report_pending_requests(current_setting('ot.test_b')::uuid,2,2026,11,true)$q$);
select pg_temp.expect_denied($q$select ot_approval_reminder_recipients(current_setting('ot.test_a')::uuid,1,2026,11)$q$);
select pg_temp.expect_denied($q$select * from public.ot_approval_reminders$q$);
select pg_temp.check_ok(ot_list_approval_requests(current_setting('ot.test_a')::uuid,2026,11)='[]');

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000003',true);
select pg_temp.expect_denied($q$select ot_report_approval_groups(array[current_setting('ot.test_a')::uuid],2026,11,true)$q$);
select pg_temp.check_ok(ot_list_approval_requests(current_setting('ot.test_a')::uuid,2026,11)='[]');

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',true);
select pg_temp.check_ok(ot_list_approval_requests(current_setting('ot.test_a')::uuid,2026,11)->0->>'reminded_at' is not null);
select pg_temp.check_ok(ot_list_approval_requests(current_setting('ot.test_a')::uuid,2026,12)->0->>'reminded_at' is null);
select pg_temp.check_ok(ot_list_approval_requests(current_setting('ot.test_b')::uuid,2026,11)='[]');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000005',true);
select pg_temp.check_ok(ot_list_approval_requests(current_setting('ot.test_a')::uuid,2026,11)->0->>'reminded_at' is not null);

select pg_temp.check_ok(jsonb_array_length(ot_review_periods(current_setting('ot.test_a')::uuid,1,2026))=2);
select pg_temp.expect_denied($q$select ot_reserve_delivery(current_setting('ot.test_a')::uuid,1,2026,11,auth.uid())$q$);
select pg_temp.expect_denied($q$select ot_finish_delivery(auth.uid(),'failed')$q$);
set local role service_role;
do $$
declare
  project uuid:=current_setting('ot.test_a')::uuid;
  lead uuid:='00000000-0000-0000-0000-000000000004';
  deputy uuid:='00000000-0000-0000-0000-000000000005';
  batch jsonb;
  retry jsonb;
begin
  batch:=ot_reserve_delivery(project,1,2026,12,lead);
  perform pg_temp.check_ok(batch @> '{"months":[12],"claimed":1,"skipped":0,"request":"12"}');
  perform ot_finish_delivery((batch->>'attempt')::uuid,'gmail_sent');
  batch:=ot_reserve_delivery(project,1,2026,null,lead);
  perform pg_temp.check_ok(batch @> '{"months":[11],"claimed":1,"skipped":1}');
  perform ot_finish_delivery((batch->>'attempt')::uuid,'unknown');
  perform pg_temp.check_ok(ot_reserve_delivery(project,1,2026,null,lead) @> '{"claimed":0,"skipped":2}');
  batch:=ot_reserve_delivery(project,1,2026,null,deputy);
  perform pg_temp.check_ok(batch @> '{"claimed":2,"skipped":0}');
  perform ot_finish_delivery((batch->>'attempt')::uuid,'failed');
  retry:=ot_reserve_delivery(project,1,2026,11,deputy);
  perform pg_temp.check_ok(retry @> '{"claimed":1,"skipped":0}');
  perform ot_finish_delivery((batch->>'attempt')::uuid,'failed');
  perform pg_temp.check_ok(ot_reserve_delivery(project,1,2026,11,deputy) @> '{"skipped":1}');
end;
$$;
reset role;
update ot_private.approval_delivery set held_until=now()-interval '1 second' where request_id=12;
set local role service_role;
select pg_temp.check_ok(ot_reserve_delivery(current_setting('ot.test_a')::uuid,1,2026,12,
  '00000000-0000-0000-0000-000000000004') @> '{"claimed":1}');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select pg_temp.check_ok(ot_review_periods(current_setting('ot.test_a')::uuid,1,2026)='[]');
select pg_temp.check_ok(ot_report_approval_groups(array[current_setting('ot.test_a')::uuid],2026,11,true)
  @> '[{"delivery":["skipped"]}]');

reset role;
select pg_temp.check_ok((select count(*)=1 and min(request_id)=11 from public.ot_approval_reminders));
select pg_temp.check_ok((select state='pending' and decided_at is null from public.ot_approval_requests where id=11));
select pg_temp.check_ok((select count(*)=2 and sum(total_minutes)=180 from public.ot_entries where active));
update public.ot_approval_requests set state = 'returned' where id=11;
set local role authenticated;
select pg_temp.check_ok(ot_list_approval_requests(current_setting('ot.test_a')::uuid,2026,11)->0->>'reminded_at' is null);
select set_config('ot.test_email_key',
  'ot-10000000-0000-0000-0000-000000000001-1-2026-12-00000000-0000-0000-0000-000000000004-1',true);
select pg_temp.expect_denied($q$select ot_claim_approval_email(current_setting('ot.test_email_key'))$q$);
set local role service_role;
select pg_temp.check_ok(ot_claim_approval_email(current_setting('ot.test_email_key')));
select pg_temp.check_ok(not ot_claim_approval_email(current_setting('ot.test_email_key')));
select pg_temp.check_ok(ot_claim_approval_email(current_setting('ot.test_email_key'),true));
select pg_temp.check_ok(ot_claim_approval_email(current_setting('ot.test_email_key')));
select pg_temp.check_ok((select count(*)=2 from ot_approval_reminder_recipients(current_setting('ot.test_a')::uuid,1,2026,12)));
select pg_temp.check_ok((select count(*)=0 from ot_approval_reminder_recipients(current_setting('ot.test_a')::uuid,1,2026,11)));
set local role anon;
select pg_temp.expect_denied($q$select ot_report_approval_groups(array[current_setting('ot.test_a')::uuid],2026,11,true)$q$);
rollback;
