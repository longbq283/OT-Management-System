-- Disposable database after quota-fixture, quota-race, onboarding and employee_code_first_login_only.
begin;
create function pg_temp.check_ok(v boolean) returns void language plpgsql as $$
begin
  if v is not true then raise exception 'Unexpected password policy result'; end if;
end;
$$;
select pg_temp.check_ok(not has_function_privilege('anon','public.ot_change_password(text,text,text,boolean)','execute'));
select pg_temp.check_ok(not has_function_privilege('authenticated','public.ot_complete_setup(text,text,text,text)','execute'));
select pg_temp.check_ok(not has_function_privilege('authenticated','ot_private.change_password(uuid,text,text,text,text)','execute'));
select pg_temp.check_ok(not has_function_privilege('authenticated','public.ot_finish_first_password(text)','execute'));

set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-0000-0000-000000000001',true);
select ot_set_project_admin('22000000-0000-0000-0000-000000000001','11000000-0000-0000-0000-000000000002',true);
select set_config('test.res',ot_reserve_provisioned_account_many('new@bidv.com.vn','New user',null,null,
  array['22000000-0000-0000-0000-000000000001','22000000-0000-0000-0000-000000000002']::uuid[],
  'TestOnlyTemp01')->>'reservation_id',true);
select set_config('request.jwt.claim.sub','11000000-0000-0000-0000-000000000002',true);
do $$
begin
  perform ot_reserve_provisioned_account('outside@bidv.com.vn','Test User',null,null,
    '22000000-0000-0000-0000-000000000002','TestOnlyTemp02');
  raise exception 'Unexpected project access';
exception when insufficient_privilege then null;
end;
$$;
select pg_temp.check_ok(ot_reserve_provisioned_account('ok@bidv.com.vn','Project user',null,null,
    '22000000-0000-0000-0000-000000000001','TestOnlyTemp02') is not null);
reset role;
do $$
begin
  insert into auth.users(id,email,raw_user_meta_data) values(gen_random_uuid(),'new@bidv.com.vn',
    jsonb_build_object('ot_provisioning',current_setting('test.res')));
  set constraints all immediate;
  raise exception 'Self signup succeeded';
exception when insufficient_privilege then null;
end;
$$;
insert into auth.users(id,email,email_confirmed_at,encrypted_password)
  values('33000000-0000-0000-0000-000000000001','new@bidv.com.vn',now(),extensions.crypt('internal',extensions.gen_salt('bf',4)));
update auth.users set raw_app_meta_data=jsonb_build_object('ot_provisioning',current_setting('test.res')) where email='new@bidv.com.vn';
set constraints all immediate;
set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-0000-0000-000000000001',true);
select ot_finalize_provisioned_account(current_setting('test.res')::uuid,'33000000-0000-0000-0000-000000000001');
select pg_temp.check_ok((select count(*)=2 from ot_project_members where user_id='33000000-0000-0000-0000-000000000001' and active));
select set_config('request.jwt.claim.sub','33000000-0000-0000-0000-000000000001',true);
select pg_temp.check_ok(ot_needs_first_password() and not ot_private.is_member('22000000-0000-0000-0000-000000000001'));
set local role service_role;
select pg_temp.check_ok(ot_check_temporary_password('new@bidv.com.vn','TestOnlyTemp01'));
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','TestOnlyTemp01','New12345',null)='OT_CODE_REQUIRED');
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','wrong','New12345','9999')='OT_TEMP_PASSWORD_INVALID');
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','TestOnlyTemp01','New12345','100009999')='OT_CODE_REQUIRED');
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','TestOnlyTemp01','New12345','12AB')='OT_CODE_REQUIRED');
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','TestOnlyTemp01','New12345','00000001')='OT_CODE_TAKEN');
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','TestOnlyTemp01','TestOnlyTemp01','00009999')='OT_TEMP_PASSWORD_REUSE');
-- Simulate a pre-existing code assigned by an administrator at creation.
reset role;
update ot_private.provisioned_accounts set employee_code='00009999' where user_id=auth.uid();
set local role service_role;
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','TestOnlyTemp01','New12345','12345')='OT_CODE_MISMATCH');
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','wrong','New12345','12345')='OT_TEMP_PASSWORD_INVALID');
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','TestOnlyTemp01','New12345','9999')='ok');
select pg_temp.check_ok(ot_complete_setup('new@bidv.com.vn','TestOnlyTemp01','New123456','00009999')='OT_BAD_CREDENTIALS');
reset role;
insert into auth.sessions(id,user_id,created_at) values('44000000-0000-0000-0000-000000000001',auth.uid(),clock_timestamp());
do $$
begin
  update auth.users set encrypted_password='forbidden' where id=auth.uid();
  raise exception 'Direct password update succeeded';
exception when insufficient_privilege then null;
end;
$$;
set local role authenticated;
select set_config('request.jwt.claims','{"session_id":"44000000-0000-0000-0000-000000000001","amr":[{"method":"password"}]}',true);
select pg_temp.check_ok(not ot_needs_first_password() and ot_private.is_member('22000000-0000-0000-0000-000000000001'));
select pg_temp.check_ok(ot_change_password(null,'Other123',null,true)='OT_PASSWORD_SESSION');
select pg_temp.check_ok(ot_change_password('Wrong','Other123',null,false)='OT_CURRENT_PASSWORD_INVALID');
select pg_temp.check_ok(ot_change_password(null,'Other123',null,false)='OT_CURRENT_PASSWORD_INVALID');
select pg_temp.check_ok(ot_change_password('New12345','New12345',null,false)='same_password');
select pg_temp.check_ok(ot_change_password('New12345','Other123',null,false)='ok');
select pg_temp.check_ok(ot_change_password('Other123','Another123','00009999',false)='OT_PASSWORD_SESSION');
reset role;
insert into auth.sessions(id,user_id,created_at) values('44000000-0000-0000-0000-000000000002',auth.uid(),clock_timestamp());
update auth.users set recovery_sent_at=now() where id=auth.uid();
set local role authenticated;
select set_config('request.jwt.claims','{"session_id":"44000000-0000-0000-0000-000000000002","amr":[{"method":"otp"}]}',true);
select pg_temp.check_ok(ot_change_password(null,'Recovered1',null,true)='ok');
select pg_temp.check_ok(ot_change_password(null,'Recovered2',null,true)='OT_PASSWORD_SESSION');
reset role;
select pg_temp.check_ok((select extensions.crypt('Recovered1',encrypted_password)=encrypted_password from auth.users where id=auth.uid()));
select pg_temp.check_ok((select employee_code='00009999' and status='active' from ot_profiles where id=auth.uid()));
rollback;
