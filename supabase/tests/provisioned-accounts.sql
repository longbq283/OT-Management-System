begin;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000001','root@bidv.com.vn',now(),'{"full_name":"Root","employee_code":"1"}'),
 ('00000000-0000-0000-0000-000000000002','project@bidv.com.vn',now(),'{"full_name":"Project","employee_code":"2"}');
update public.ot_profiles set role='admin',status='active',employee_code='00000001' where email='root@bidv.com.vn';

create function pg_temp.expect_provision(value boolean) returns void language plpgsql as $$
begin
  if value is not true then raise exception 'Provisioning assertion failed'; end if;
end;
$$;
create function pg_temp.reject_provision(statement text,expected text) returns void language plpgsql as $$
begin
  begin execute statement;
  exception when others then
    if sqlstate=expected or sqlerrm=expected then return; end if;
    raise;
  end;
  raise exception 'Unexpected success: %',statement;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select ot_manage_user('00000000-0000-0000-0000-000000000002','Project','00000002',true);
select set_config('ot.project',ot_save_project(null,'PV','Provisioned project','',true)::text,true);
select set_config('ot.other',ot_save_project(null,'OP','Other project','',true)::text,true);
select ot_set_project_admin(current_setting('ot.project')::uuid,'00000000-0000-0000-0000-000000000002',true);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select pg_temp.reject_provision($q$select ot_reserve_provisioned_account('new@bidv.com.vn','Fixture','00000003',
 'Ban QLPTCB',null,'123456')$q$,'42501');
select pg_temp.reject_provision($q$select ot_reserve_provisioned_account('new@bidv.com.vn','Fixture','00000003',
 'Ban QLPTCB',current_setting('ot.other')::uuid,'123456')$q$,'42501');
select set_config('ot.reserve',ot_reserve_provisioned_account('new@bidv.com.vn','Fixture','00000003',
 'Ban QLPTCB',current_setting('ot.project')::uuid,'123456')->>'reservation_id',true);
reset role;
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data,encrypted_password)
values('00000000-0000-0000-0000-000000000003','new@bidv.com.vn',now(),
 '{"full_name":"Fixture","employee_code":"3"}',jsonb_build_object('ot_provisioning',current_setting('ot.reserve')),
 extensions.crypt('server-only-random',extensions.gen_salt('bf',4)));
set local role authenticated;
select pg_temp.expect_provision(ot_reserve_provisioned_account('new@bidv.com.vn','Fixture','00000003',
 'Ban QLPTCB',current_setting('ot.project')::uuid,'123456')->>'user_id'='00000000-0000-0000-0000-000000000003');
select ot_finalize_provisioned_account(current_setting('ot.reserve')::uuid,'00000000-0000-0000-0000-000000000003');
select pg_temp.expect_provision((select assigned and organization_unit='Ban QLPTCB'
 from ot_project_candidates(current_setting('ot.project')::uuid) where employee_code='00000003'));

reset role;
set local role service_role;
select pg_temp.expect_provision(not ot_check_temporary_password('new@bidv.com.vn','654321'));
select pg_temp.expect_provision(ot_check_temporary_password('new@bidv.com.vn','123456'));
reset role;
insert into auth.sessions(id,user_id,created_at) values
 ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000003',clock_timestamp()-interval '5 minutes');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000003',true);
select set_config('request.jwt.claims','{"amr":[{"method":"password"}],"session_id":"10000000-0000-0000-0000-000000000001"}',true);
select pg_temp.expect_provision(ot_needs_first_password());
select pg_temp.expect_provision((select count(*)=0 from public.ot_projects));
select pg_temp.reject_provision($q$select ot_finish_first_password('abc869')$q$,'42501');
select set_config('request.jwt.claims','{"amr":[{"method":"otp"}],"session_id":"10000000-0000-0000-0000-000000000001"}',true);
select pg_temp.reject_provision($q$select ot_validate_first_password('123456')$q$,'OT_TEMP_PASSWORD_REUSE');
select pg_temp.expect_provision(ot_validate_first_password('abc869'));
select pg_temp.reject_provision($q$select ot_finish_first_password('abc869')$q$,'OT_FIRST_PASSWORD_REQUIRED');
reset role;
update auth.users set encrypted_password=extensions.crypt('abc869',extensions.gen_salt('bf',4)) where email='new@bidv.com.vn';
set local role authenticated;
select pg_temp.expect_provision(ot_finish_first_password('abc869'));
select pg_temp.expect_provision(not ot_needs_first_password());
select pg_temp.expect_provision((select count(*)=0 from public.ot_projects));
reset role;
insert into auth.sessions(id,user_id,created_at) values
 ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003',clock_timestamp());
set local role authenticated;
select set_config('request.jwt.claims','{"amr":[{"method":"password"}],"session_id":"10000000-0000-0000-0000-000000000002"}',true);
select pg_temp.expect_provision((select count(*)=1 from public.ot_projects));
reset role;
set local role service_role;
select pg_temp.expect_provision(not ot_check_temporary_password('new@bidv.com.vn','123456'));
rollback;
