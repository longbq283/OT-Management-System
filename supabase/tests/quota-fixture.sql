insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
select ('11000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,
  'cross-qa-'||n||'@bidv.com.vn',now(),
  jsonb_build_object('full_name','Cross project QA '||n,'employee_code',n::text)
from generate_series(1,10) n;

update public.ot_profiles
set status='active',employee_code=requested_employee_code,organization_unit='Ban QLPTCB';
update public.ot_profiles set role='admin' where employee_code='00000001';

insert into public.ot_projects(id,code,name) values
 ('22000000-0000-0000-0000-000000000001','QA-A','QA Project A'),
 ('22000000-0000-0000-0000-000000000002','QA-B','QA Project B');
insert into public.ot_project_members(project_id,user_id,active)
select project.id,person.id,true from public.ot_projects project cross join public.ot_profiles person
where project.code='QA-A' or person.employee_code<>'00000010';

insert into public.ot_periods(project_id,year,month,is_open,revision,data_revision)
select p.id, y.year, y.month,true,2,0
from public.ot_projects p cross join (values(2026,12),(2027,1)) y(year,month);
insert into public.ot_period_calendars(project_id,year,month,days,limit_minutes,changed_by)
select period.project_id,period.year,period.month,
  jsonb_agg(case when extract(isodow from d.day)>5 then 'NN' else 'NT' end order by d.day),
  jsonb_agg(case when extract(isodow from d.day)>5 then 480 else 120 end order by d.day),
  '11000000-0000-0000-0000-000000000001'
from public.ot_periods period
cross join lateral generate_series(make_date(period.year,period.month,1),
  make_date(period.year,period.month,1)+interval '1 month'-interval '1 day',interval '1 day') d(day)
group by period.project_id,period.year,period.month;

insert into public.ot_approval_groups(project_id,name,enabled,reviewer_id)
values('22000000-0000-0000-0000-000000000002','QA review',true,'11000000-0000-0000-0000-000000000001');
insert into public.ot_approval_members(project_id,user_id,group_id)
select project_id,'11000000-0000-0000-0000-000000000007',id from public.ot_approval_groups;

-- Fixture helpers execute as their caller, like the app's authenticated role.
create function public.qa_project(project integer) returns uuid language sql immutable set search_path='' as $$
  select ('22000000-0000-0000-0000-'||lpad(project::text,12,'0'))::uuid
$$;
create function public.qa_actor(person integer) returns text language sql volatile set search_path='' as $$
  select set_config('request.jwt.claim.sub','11000000-0000-0000-0000-'||lpad(person::text,12,'0'),false)
$$;
create function public.qa_row(person integer, day date, minutes integer) returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_object('employee_code',lpad(person::text,8,'0'),'unit','Ban QLPTCB','source','daily',
    'days',jsonb_build_array(jsonb_build_object('date',day,'type',case when extract(isodow from day)>5 then 'NN' else 'NT' end,
      'minutes',minutes)))
$$;
create function public.qa_save(project integer,person integer, day date, minutes integer) returns jsonb language sql volatile set search_path='' as $$
  select public.ot_save_my_entry(public.qa_project(project),extract(year from day)::integer,extract(month from day)::integer,2,
    public.ot_my_entry_period(public.qa_project(project),extract(year from day)::integer,extract(month from day)::integer)->'version',
    public.qa_row(person,day,minutes))
$$;
create function public.qa_require(result boolean) returns void language plpgsql set search_path='' as $$
begin
  if result is not true then raise exception 'QA assertion failed'; end if;
end;
$$;
insert into ot_private.daily_caps values('2026-12-05',480)
on conflict(work_day) do update set minutes=excluded.minutes;
