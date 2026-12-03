begin;

do $$
begin
  if exists (select from auth.users) or exists (select from public.ot_projects) then
    raise exception 'Use an empty test database for synthetic load fixtures';
  end if;
end;
$$;

with password as (select extensions.crypt('Local-QA-2026!', extensions.gen_salt('bf',10)) hash)
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,
  raw_user_meta_data,raw_app_meta_data,created_at,updated_at,confirmation_token,recovery_token,email_change_token_new,email_change)
select '00000000-0000-0000-0000-000000000000', ('10000000-0000-0000-0000-' || lpad(i::text,12,'0'))::uuid,
  'authenticated','authenticated','synthetic-' || i || '@bidv.com.vn',hash,now(),
  jsonb_build_object('full_name','Synthetic ' || i,'employee_code',i::text),
  '{"provider":"email","providers":["email"]}',now(),now(),'','','',''
from generate_series(1,500) as series(i) cross join password;

insert into auth.identities(provider_id,user_id,identity_data,provider,created_at,updated_at)
select id::text,id,jsonb_build_object('sub',id,'email',email,'email_verified',true),'email',now(),now() from auth.users;

update public.ot_profiles set status='active', employee_code=requested_employee_code;
update public.ot_profiles set role='admin' where employee_code='00000500';

insert into public.ot_projects(id,code,name)
select ('20000000-0000-0000-0000-' || lpad(i::text,12,'0'))::uuid, 'T' || i, 'Synthetic project ' || i
from generate_series(1,3) as series(i);

insert into public.ot_project_members(project_id,user_id,active)
select ('20000000-0000-0000-0000-' || lpad((((i - 1) % 3) + 1)::text,12,'0'))::uuid,
  ('10000000-0000-0000-0000-' || lpad(i::text,12,'0'))::uuid,true
from generate_series(1,500) as series(i);
insert into public.ot_project_members(project_id,user_id,active)
select '20000000-0000-0000-0000-000000000001',id,true from public.ot_profiles
where employee_code between '00000001' and '00000200' on conflict do nothing;

insert into public.ot_project_admins(project_id,user_id,active,changed_by)
values('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000499',
  true,'10000000-0000-0000-0000-000000000500');

insert into public.ot_periods(project_id,year,month,is_open,revision,data_revision)
select id,2026,12,true,2,0 from public.ot_projects
union all select '20000000-0000-0000-0000-000000000001'::uuid,2026,11,true,2,0;

insert into public.ot_period_calendars(project_id,year,month,days,limit_minutes,changed_by)
select p.project_id,p.year,p.month,c.days,c.limits,'10000000-0000-0000-0000-000000000500'
from public.ot_periods p cross join lateral (
  select jsonb_agg('NT'::text) as days,jsonb_agg(120) as limits
  from generate_series(1,extract(day from make_date(p.year,p.month,1) + interval '1 month - 1 day')::integer)
) c;

commit;
