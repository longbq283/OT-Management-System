begin;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
 ('31000000-0000-0000-0000-000000000001','owner@bidv.com.vn',now(),'{"full_name":"Owner","employee_code":"1"}'),
 ('31000000-0000-0000-0000-000000000002','first@bidv.com.vn',now(),'{"full_name":"First","employee_code":"2"}'),
 ('31000000-0000-0000-0000-000000000003','second@bidv.com.vn',now(),'{"full_name":"Second","employee_code":"3"}'),
 ('31000000-0000-0000-0000-000000000004','outsider@bidv.com.vn',now(),'{"full_name":"Outsider","employee_code":"4"}');
update public.ot_profiles set role='admin', status='active', employee_code='00000001' where email='owner@bidv.com.vn';

create function pg_temp.expect_personal(value boolean) returns void language plpgsql as $$
begin
  if value is not true then raise exception 'Personal OT assertion failed'; end if;
end;
$$;
create function pg_temp.reject_personal(statement text, expected text) returns void language plpgsql as $$
begin
  begin execute statement;
  exception when others then
    if sqlstate=expected or sqlerrm=expected then return; end if;
    raise;
  end;
  raise exception 'Unexpected success: %', statement;
end;
$$;
create function pg_temp.personal_row(code text, minutes integer) returns jsonb language sql as $$
  select jsonb_build_object('employee_code', code, 'source', 'daily', 'unit', 'Fixture',
    'days', jsonb_build_array(jsonb_build_object('date','2026-12-01','type','NT','minutes',minutes)))
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000001',true);
select ot_manage_user('31000000-0000-0000-0000-000000000002','First','00000002',true);
select ot_manage_user('31000000-0000-0000-0000-000000000003','Second','00000003',true);
select ot_manage_user('31000000-0000-0000-0000-000000000004','Outsider','00000004',true);
select set_config('ot.personal_project',ot_save_project(null,'PC','Personal concurrency','',true)::text,true);
select ot_set_members(current_setting('ot.personal_project')::uuid,
  '{31000000-0000-0000-0000-000000000001,31000000-0000-0000-0000-000000000002,31000000-0000-0000-0000-000000000003}',true);
select ot_set_calendar_with_limits(current_setting('ot.personal_project')::uuid,2026,12,0,
  (select jsonb_agg('NT'::text) from generate_series(1,31)),(select jsonb_agg(120) from generate_series(1,31)));
select ot_set_period(current_setting('ot.personal_project')::uuid,2026,12,true,1);

select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000002',true);
select set_config('ot.first_version',(ot_my_entry_period(current_setting('ot.personal_project')::uuid,2026,12)->'version')::text,true);
select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000003',true);
select set_config('ot.second_version',(ot_my_entry_period(current_setting('ot.personal_project')::uuid,2026,12)->'version')::text,true);
select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000002',true);
select pg_temp.expect_personal((ot_save_my_entry(current_setting('ot.personal_project')::uuid,2026,12,2,
  current_setting('ot.first_version')::jsonb,pg_temp.personal_row('00000002',75))#>>'{entries,0,total_minutes}')='75');
select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000003',true);
select pg_temp.expect_personal((ot_save_my_entry(current_setting('ot.personal_project')::uuid,2026,12,2,
  current_setting('ot.second_version')::jsonb,pg_temp.personal_row('00000003',45))#>>'{entries,0,total_minutes}')='45');
select pg_temp.expect_personal((select count(*)=1 from public.ot_entries));
select pg_temp.reject_personal($q$select ot_save_my_entry(current_setting('ot.personal_project')::uuid,2026,12,2,
  current_setting('ot.second_version')::jsonb,pg_temp.personal_row('00000003',60))$q$,'OT_PERSONAL_STALE');

select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000004',true);
select pg_temp.reject_personal($q$select ot_my_entry_period(current_setting('ot.personal_project')::uuid,2026,12)$q$,'42501');
select pg_temp.reject_personal($q$select ot_save_my_entry(current_setting('ot.personal_project')::uuid,2026,12,2,
  current_setting('ot.second_version')::jsonb,pg_temp.personal_row('00000004',60))$q$,'42501');

select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000001',true);
select pg_temp.expect_personal((select count(*)=2 and sum(total_minutes)=120 from public.ot_entries where active));
select pg_temp.reject_personal($q$select ot_submit_entries(current_setting('ot.personal_project')::uuid,2026,12,2,0,true,true,
  jsonb_build_array(pg_temp.personal_row('00000002',60)))$q$,'40001');
select ot_admin_account('31000000-0000-0000-0000-000000000002','edit','First','00000002','Ban QLPTCB');
select ot_admin_account('31000000-0000-0000-0000-000000000003','edit','Second','00000003','Ban QLPTCB');
select ot_save_approval_group(current_setting('ot.personal_project')::uuid,null,'Fixture review',true,
  '31000000-0000-0000-0000-000000000003',null,'{31000000-0000-0000-0000-000000000002}',false);
select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000002',true);
select set_config('ot.saved_version',(ot_my_entry_period(current_setting('ot.personal_project')::uuid,2026,12)->'version')::text,true);
select pg_temp.expect_personal((ot_save_my_entry(current_setting('ot.personal_project')::uuid,2026,12,2,
  current_setting('ot.saved_version')::jsonb,pg_temp.personal_row('00000002',90))#>>'{approval,state}')='pending');
select pg_temp.expect_personal((select total_minutes=75 from public.ot_entries where active));
select pg_temp.reject_personal($q$select ot_save_my_entry(current_setting('ot.personal_project')::uuid,2026,12,2,
  current_setting('ot.saved_version')::jsonb,pg_temp.personal_row('00000002',100))$q$,'OT_PERSONAL_STALE');
select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000001',true);
select ot_set_period(current_setting('ot.personal_project')::uuid,2026,12,false,2);
select set_config('request.jwt.claim.sub','31000000-0000-0000-0000-000000000002',true);
select pg_temp.reject_personal($q$select ot_save_my_entry(current_setting('ot.personal_project')::uuid,2026,12,2,
  ot_my_entry_period(current_setting('ot.personal_project')::uuid,2026,12)->'version',
  pg_temp.personal_row('00000002',90))$q$,'OT_CLOSED');

rollback;
