begin;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000001','root@bidv.com.vn',now(),'{"full_name":"Root","employee_code":"1"}'),
 ('00000000-0000-0000-0000-000000000002','manager@bidv.com.vn',now(),'{"full_name":"Manager","employee_code":"2"}');
update public.ot_profiles set role='admin',status='active',employee_code='00000001' where email='root@bidv.com.vn';

create function pg_temp.expect_projects(value boolean) returns void language plpgsql as $$
begin
  if value is not true then raise exception 'Project provisioning assertion failed'; end if;
end;
$$;
create function pg_temp.reject_projects(statement text,expected text) returns void language plpgsql as $$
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
select ot_manage_user('00000000-0000-0000-0000-000000000002','Manager','00000002',true);
select set_config('ot.p1',ot_save_project(null,'P1','First','',true)::text,true);
select set_config('ot.p2',ot_save_project(null,'P2','Second','',true)::text,true);
select set_config('ot.p3',ot_save_project(null,'P3','Other','',true)::text,true);
select set_config('ot.inactive',ot_save_project(null,'OFF','Inactive','',false)::text,true);
select ot_set_project_admin(current_setting('ot.p1')::uuid,'00000000-0000-0000-0000-000000000002',true);
select ot_set_project_admin(current_setting('ot.p2')::uuid,'00000000-0000-0000-0000-000000000002',true);
select pg_temp.reject_projects($q$select ot_reserve_provisioned_account_many('new@bidv.com.vn','New','00000003','',
 array[current_setting('ot.p1')::uuid,current_setting('ot.inactive')::uuid],'123456')$q$,'OT_PROJECT_INACTIVE');
select pg_temp.expect_projects(ot_reserve_provisioned_account_many('no-project@bidv.com.vn','No project','00000004','',
 '{}'::uuid[],'123456')->>'reservation_id' is not null);

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select pg_temp.reject_projects($q$select ot_reserve_provisioned_account_many('new@bidv.com.vn','New','00000003','',
 '{}'::uuid[],'123456')$q$,'42501');
select pg_temp.reject_projects($q$select ot_reserve_provisioned_account_many('new@bidv.com.vn','New','00000003','',
 array[current_setting('ot.p1')::uuid,current_setting('ot.p3')::uuid],'123456')$q$,'42501');
select set_config('ot.reservation',ot_reserve_provisioned_account_many('new@bidv.com.vn','New','00000003','Ban QLPTCB',
 array[current_setting('ot.p2')::uuid,current_setting('ot.p1')::uuid,current_setting('ot.p1')::uuid],'123456')->>'reservation_id',true);
select pg_temp.expect_projects(ot_reserve_provisioned_account_many('new@bidv.com.vn','New','00000003','Ban QLPTCB',
 array[current_setting('ot.p1')::uuid,current_setting('ot.p2')::uuid],'123456')->>'reservation_id'=current_setting('ot.reservation'));
select pg_temp.reject_projects($q$select ot_reserve_provisioned_account_many('new@bidv.com.vn','New','00000003','',
 array[least(current_setting('ot.p1')::uuid,current_setting('ot.p2')::uuid)],'123456')$q$,'OT_ACTIVATION_RESERVED');
select pg_temp.reject_projects($q$select ot_reserve_provisioned_account('new@bidv.com.vn','New','00000003','',
 least(current_setting('ot.p1')::uuid,current_setting('ot.p2')::uuid),'123456')$q$,'OT_ACTIVATION_RESERVED');

reset role;
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data,encrypted_password)
values('00000000-0000-0000-0000-000000000003','new@bidv.com.vn',now(),
 '{"full_name":"New","employee_code":"3"}',jsonb_build_object('ot_provisioning',current_setting('ot.reservation')),
 extensions.crypt('server-only-random',extensions.gen_salt('bf',4)));

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select ot_set_project_admin(current_setting('ot.p2')::uuid,'00000000-0000-0000-0000-000000000002',false);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select pg_temp.reject_projects($q$select ot_finalize_provisioned_account(current_setting('ot.reservation')::uuid,
 '00000000-0000-0000-0000-000000000003')$q$,'42501');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select pg_temp.expect_projects((select count(*)=0 from public.ot_project_members where user_id='00000000-0000-0000-0000-000000000003'));
select ot_set_project_admin(current_setting('ot.p2')::uuid,'00000000-0000-0000-0000-000000000002',true);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select ot_finalize_provisioned_account(current_setting('ot.reservation')::uuid,'00000000-0000-0000-0000-000000000003');
select ot_finalize_provisioned_account(current_setting('ot.reservation')::uuid,'00000000-0000-0000-0000-000000000003');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select pg_temp.expect_projects((select count(*)=2 and bool_and(project_id in (current_setting('ot.p1')::uuid,current_setting('ot.p2')::uuid))
 from public.ot_project_members where user_id='00000000-0000-0000-0000-000000000003' and active));
rollback;
