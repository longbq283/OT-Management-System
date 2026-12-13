begin;

-- One authoritative cap per civil date. Seed once so a project admin cannot
-- subsequently raise the organisation-wide ceiling by editing a calendar.
create table ot_private.daily_caps (
  work_day date primary key,
  minutes integer not null check (minutes between 0 and 1440)
);
insert into ot_private.daily_caps
select make_date(c.year,c.month,d.n::int),
  max(coalesce((c.limit_minutes->>(d.n::int-1))::int,case when d.kind='NT' then 120 else 240 end))
from public.ot_period_calendars c
cross join lateral jsonb_array_elements_text(c.days) with ordinality d(kind,n)
group by 1;

create function ot_private.day_cap(d date) returns integer language sql stable set search_path='' as $$
  select coalesce((select minutes from ot_private.daily_caps where work_day=d),
    case when extract(isodow from d)>5 then 240 else 120 end)
$$;

-- The write fence covers the entire sheet, including days removed by edits.
-- Under repeatable read a conflicting snapshot aborts instead of reusing quota.
create table ot_private.quota_fences (
  employee_code text, year integer, month integer, stamp bigint not null,
  primary key(employee_code,year,month)
);
revoke all on ot_private.daily_caps,ot_private.quota_fences from public,anon,authenticated;
create index ot_entries_quota on public.ot_entries(employee_code,year,month) where active;
create index ot_requests_quota on public.ot_approval_requests((row_data->>'employee_code'),year,month) where state='pending';

create view ot_private.day_usage with (security_invoker=true) as
select employee_code,year,month,project_id,(d->>'date')::date as work_day,
  coalesce(sum((d->>'minutes')::int) filter(where not pending),0)::int saved,
  coalesce(sum((d->>'minutes')::int) filter(where pending),0)::int requested
from (
  select employee_code,year,month,project_id,days,false pending from public.ot_entries where active
  union all
  select row_data->>'employee_code',year,month,project_id,row_data->'days',true
    from public.ot_approval_requests where state='pending'
) s cross join lateral jsonb_array_elements(s.days) d
group by 1,2,3,4,5;

create view ot_private.quota_review with (security_invoker=true) as
select employee_code,work_day,sum(saved) saved_minutes,sum(greatest(saved,requested)) reserved_minutes,
  ot_private.day_cap(work_day) cap_minutes
from ot_private.day_usage group by employee_code,work_day
having sum(greatest(saved,requested)) > ot_private.day_cap(work_day);
revoke all on ot_private.day_usage,ot_private.quota_review from public,anon,authenticated;

create function ot_private.check_shared_quota() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  code text;
  details jsonb;
  bad_day date;
begin
  if tg_table_name='ot_entries' then
    code:=new.employee_code;
    details:=new.days;
  else
    code:=new.row_data->>'employee_code';
    details:=new.row_data->'days';
  end if;
  if coalesce(jsonb_array_length(details),0)=0 then return new; end if;
  perform pg_advisory_xact_lock_shared(153860,new.year::int*100+new.month);
  insert into ot_private.quota_fences as f values(code,new.year,new.month,1)
    on conflict(employee_code,year,month) do update set stamp=f.stamp+1;
  -- Separate statement after the lock wait: read the committed winner.
  select work_day into bad_day from ot_private.day_usage
    where employee_code=code and year=new.year and month=new.month
      and work_day in (select (d->>'date')::date from jsonb_array_elements(details) d)
    group by work_day having sum(greatest(saved,requested))>ot_private.day_cap(work_day)
    order by work_day limit 1;
  if found then
    raise exception using errcode='PT409',message='OT_SHARED_LIMIT',
      detail=jsonb_build_object('date',bad_day,'employee',code)::text;
  end if;
  return new;
end;
$$;
create trigger ot_shared_entry after insert or update of active,days on public.ot_entries
  for each row when(new.active) execute function ot_private.check_shared_quota();
create trigger ot_shared_pending after insert or update of state,row_data on public.ot_approval_requests
  for each row when(new.state='pending') execute function ot_private.check_shared_quota();

-- Keep the original membership check, field selection and optimistic version.
alter function public.ot_my_entry_period(uuid,integer,integer) set schema ot_private;
revoke all on function ot_private.ot_my_entry_period(uuid,integer,integer) from public,anon,authenticated;
create function public.ot_my_entry_period(p_project uuid,p_year integer,p_month integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  snapshot jsonb:=ot_private.ot_my_entry_period(p_project,p_year,p_month);
  start_day date:=make_date(p_year,p_month,1);
begin
  return snapshot || jsonb_build_object(
    'caps',(select jsonb_agg(ot_private.day_cap(start_day+i) order by i)
      from generate_series(0,(start_day+interval '1 month')::date-start_day-1) i),
    'usage',coalesce((select jsonb_agg(jsonb_build_object('day',extract(day from work_day),
      'project',case when ot_private.is_member(project_id) then project_id end,
      'saved',saved,'pending',requested) order by work_day,project_id)
      from ot_private.day_usage where employee_code=(select employee_code from public.ot_profiles where id=auth.uid())
      and year=p_year and month=p_month),'[]'::jsonb));
end;
$$;
revoke all on function ot_private.day_cap(date),ot_private.check_shared_quota(),
  public.ot_my_entry_period(uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.ot_my_entry_period(uuid,integer,integer) to authenticated;
-- Only a system administrator may change the shared cap. A project administrator
-- can still set a lower project limit through the existing calendar RPC.
create function public.ot_month_caps(p_year integer,p_month integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  start_day date;
begin
  perform ot_private.require_admin();
  if p_year is null or p_year not between 2000 and 2100 or p_month is null or p_month not between 1 and 12
    then raise exception 'OT_INVALID'; end if;
  start_day:=make_date(p_year,p_month,1);
  return (select jsonb_agg(ot_private.day_cap(start_day+i) order by i)
    from generate_series(0,(start_day+interval '1 month')::date-start_day-1) i);
end;
$$;

create function public.ot_set_month_caps(p_year integer,p_month integer,p_expected jsonb,p_minutes jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  current_caps jsonb;
begin
  perform ot_private.require_admin();
  if p_year is null or p_year not between 2000 and 2100 or p_month is null or p_month not between 1 and 12
    then raise exception 'OT_INVALID'; end if;
  perform pg_advisory_xact_lock(153860,p_year*100+p_month);
  current_caps:=public.ot_month_caps(p_year,p_month);
  if p_expected is distinct from current_caps then raise exception using errcode='40001',message='Stale caps'; end if;
  if jsonb_typeof(p_minutes) is distinct from 'array' or jsonb_array_length(p_minutes)<>jsonb_array_length(current_caps)
    or exists(select from jsonb_array_elements(p_minutes) m where m::text !~ '^[0-9]{1,4}$' or m::int>1440)
    then raise exception 'OT_LIMITS_INVALID'; end if;
  insert into ot_private.daily_caps(work_day,minutes)
    select make_date(p_year,p_month,d.n::int),d.v::int from jsonb_array_elements(p_minutes) with ordinality d(v,n)
    on conflict (work_day) do update set minutes=excluded.minutes;
  perform ot_private.audit('daily_caps_saved',jsonb_build_object('year',p_year,'month',p_month,'before',current_caps,'after',p_minutes));
end;
$$;
revoke all on function public.ot_month_caps(integer,integer),public.ot_set_month_caps(integer,integer,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function public.ot_month_caps(integer,integer),public.ot_set_month_caps(integer,integer,jsonb,jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
