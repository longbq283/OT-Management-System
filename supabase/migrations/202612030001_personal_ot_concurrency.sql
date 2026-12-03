begin;

create index ot_entries_personal_history on public.ot_entries(project_id, user_id, year, month, id desc);
create index ot_entries_report_year on public.ot_entries(year, project_id, id desc);
create index ot_approval_personal_history on public.ot_approval_requests(project_id, user_id, year, month, id desc)
  where state <> 'superseded';

create function ot_private.personal_entry_version(p_project uuid, p_year integer, p_month integer, p_user uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'entry_id', current_entry.id::text,
    'last_entry_id', last_entry.id::text,
    'request_id', request.id::text,
    'request_state', request.state
  )
  from (values (1)) singleton(n)
  left join lateral (
    select e.id from public.ot_entries e where e.project_id = p_project and e.user_id = p_user
      and e.year = p_year and e.month = p_month and e.active
  ) current_entry on true
  left join lateral (
    select e.id from public.ot_entries e where e.project_id = p_project and e.user_id = p_user
      and e.year = p_year and e.month = p_month order by e.id desc limit 1
  ) last_entry on true
  left join lateral (
    select r.id, r.state from public.ot_approval_requests r where r.project_id = p_project and r.user_id = p_user
      and r.year = p_year and r.month = p_month and r.state <> 'superseded' order by r.id desc limit 1
  ) request on true
$$;

create function public.ot_my_entry_period(p_project uuid, p_year integer, p_month integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  sheet_version jsonb;
begin
  if actor is null or not ot_private.is_member(p_project) then
    raise exception using errcode = '42501', message = 'Active project membership required';
  end if;
  if p_year is null or p_year not between 2000 and 2100 or p_month is null or p_month not between 1 and 12 then
    raise exception 'OT_INVALID';
  end if;
  sheet_version := ot_private.personal_entry_version(p_project, p_year, p_month, actor);
  return jsonb_build_object(
    'period', (select jsonb_build_object('is_open', p.is_open, 'revision', p.revision)
      from public.ot_periods p where p.project_id = p_project and p.year = p_year and p.month = p_month),
    'calendar', (select jsonb_build_object('days', c.days, 'limit_minutes', c.limit_minutes)
      from public.ot_period_calendars c where c.project_id = p_project and c.year = p_year and c.month = p_month),
    'version', sheet_version,
    'approval', (select jsonb_build_object('state', r.state, 'reason', r.reason)
      from public.ot_approval_requests r where r.id = (sheet_version->>'request_id')::bigint),
    'previous_unit', (select e.unit from public.ot_entries e where e.user_id = actor and e.active and e.unit <> ''
      and (e.year, e.month) <= (p_year, p_month) and ot_private.is_member(e.project_id)
      order by e.year desc, e.month desc, e.id desc limit 1),
    'units', coalesce((select jsonb_agg(distinct e.unit) from public.ot_entries e
      where e.user_id = actor and e.unit <> '' and ot_private.is_member(e.project_id)), '[]'::jsonb),
    'entries', coalesce((select jsonb_agg(
      jsonb_build_object('id', e.id::text, 'project_id', e.project_id, 'year', e.year, 'month', e.month,
        'employee_code', e.employee_code, 'full_name', e.full_name, 'unit', e.unit, 'nt_minutes', e.nt_minutes,
        'nn_minutes', e.nn_minutes, 'unclassified_minutes', e.unclassified_minutes, 'total_minutes', e.total_minutes,
        'source', e.source, 'active', e.active, 'period_data_revision', e.period_data_revision,
        'days', case when e.month = p_month then e.days else '[]'::jsonb end) order by e.id desc)
      from public.ot_entries e
      where e.user_id = actor and e.year = p_year and e.active and ot_private.is_member(e.project_id)), '[]'::jsonb)
  );
end;
$$;

create function ot_private.submit_entries(
  p_project uuid, p_year integer, p_month integer, p_period_revision bigint, p_data_revision bigint,
  p_replace boolean, p_batch boolean, p_rows jsonb, p_expected_version jsonb
) returns bigint language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target_user uuid;
  target_name text;
  target_code text;
  current_period public.ot_periods%rowtype;
  row_data jsonb;
  day_data jsonb;
  date_text text;
  calendar_days jsonb;
  calendar_limits jsonb;
  canonical_days jsonb;
  approval_group public.ot_approval_groups%rowtype;
  previous_entry bigint;
  day_date date;
  day_minutes integer;
  seen_dates text[];
  seen_codes text[] := '{}';
  nt integer;
  nn integer;
  unknown_minutes integer;
  has_entries boolean;
  new_revision bigint;
begin
  if actor is null or p_batch is null or p_replace is null then
    raise exception using errcode = '42501', message = 'Authenticated account required';
  end if;
  if p_batch then
    perform ot_private.require_admin();
  else
    perform 1 from public.ot_profiles where id = actor and status = 'active' for share;
    if not found or not ot_private.is_member(p_project) then
      raise exception using errcode = '42501', message = 'Active project membership required';
    end if;
  end if;
  if p_year is null or p_year not between 2000 and 2100 or p_month is null or p_month not between 1 and 12
    or p_period_revision is null or (p_expected_version is null and p_data_revision is null)
    or (p_expected_version is not null and (p_batch or jsonb_typeof(p_expected_version) <> 'object'))
    or jsonb_typeof(p_rows) is distinct from 'array' or octet_length(p_rows::text) > 2000000 then
    raise exception 'OT_INVALID';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 1000 or (not p_batch and jsonb_array_length(p_rows) <> 1) then
    raise exception 'OT_INVALID';
  end if;

  -- The project, period and membership locks keep writes ordered with deactivation and closing.
  perform 1 from public.ot_projects where id = p_project and status = 'active' for share;
  if not found then raise exception 'OT_CLOSED'; end if;
  select * into current_period from public.ot_periods
    where project_id = p_project and year = p_year and month = p_month for update;
  if not found or current_period.is_open is not true then raise exception 'OT_CLOSED'; end if;
  if p_expected_version is null and (current_period.revision is distinct from p_period_revision
    or current_period.data_revision is distinct from p_data_revision) then
    raise exception using errcode = '40001', message = 'Stale period data';
  end if;
  if p_expected_version is not null then
    -- A rejected snapshot is an HTTP conflict, not a transaction the API should retry.
    if current_period.revision is distinct from p_period_revision then
      raise exception using errcode = 'PT409', message = 'OT_PERIOD_STALE';
    end if;
    if ot_private.personal_entry_version(p_project, p_year, p_month, actor) is distinct from p_expected_version then
      raise exception using errcode = 'PT409', message = 'OT_PERSONAL_STALE';
    end if;
  end if;

  select days, limit_minutes into calendar_days, calendar_limits from public.ot_period_calendars
  where project_id = p_project and year = p_year and month = p_month;
  if not found then raise exception 'OT_CALENDAR_REQUIRED'; end if;

  select exists (
    select from public.ot_entries where project_id = p_project and year = p_year
      and month = p_month and active and (p_batch or user_id = actor)
  ) into has_entries;
  if has_entries and not p_replace then raise exception 'OT_EXISTS'; end if;
  if not has_entries and p_replace then raise exception 'OT_MISSING'; end if;

  new_revision := current_period.data_revision + 1;
  update public.ot_entries set active = false, replaced_at = now()
  where project_id = p_project and year = p_year and month = p_month and active and (p_batch or user_id = actor)
  and not exists (select from public.ot_approval_members am join public.ot_approval_groups g on g.id=am.group_id
    join public.ot_profiles p on p.id=am.user_id
    where am.project_id=p_project and am.user_id=ot_entries.user_id and g.enabled and p.organization_unit='Ban QLPTCB');

  for row_data in select value from jsonb_array_elements(p_rows)
  loop
    target_code := row_data->>'employee_code';
    if jsonb_typeof(row_data->'employee_code') is distinct from 'string'
      or target_code is null or target_code !~ '^[0-9]{8}$' or target_code = any(seen_codes)
      or coalesce(row_data->>'source', '') not in ('daily', 'summary')
      or jsonb_typeof(row_data->'days') is distinct from 'array'
      or length(coalesce(row_data->>'unit', '')) > 250 then raise exception 'OT_INVALID'; end if;
    seen_codes := array_append(seen_codes, target_code);
    select profile.id, profile.full_name into target_user, target_name
    from public.ot_profiles profile join auth.users u on u.id = profile.id
    join public.ot_project_members member on member.user_id = profile.id and member.project_id = p_project
    where profile.employee_code = target_code and profile.status = 'active'
      and (p_batch or profile.id = actor) and member.active and u.email_confirmed_at is not null
      and lower(u.email) ~ '^[^@[:space:]]+@bidv[.]com[.]vn$'
    for share of profile, member;
    if not found then raise exception 'OT_EMPLOYEE'; end if;

    select g.* into approval_group from public.ot_approval_members m join public.ot_approval_groups g on g.id=m.group_id
    join public.ot_profiles p on p.id=m.user_id
    where m.project_id=p_project and m.user_id=target_user and g.enabled and p.organization_unit='Ban QLPTCB';
    if approval_group.id is not null and not exists (
      select from public.ot_project_members m join public.ot_profiles p on p.id=m.user_id
      join auth.users u on u.id=p.id
      where m.project_id=p_project and m.active and p.status='active' and p.employee_code is not null
        and u.email_confirmed_at is not null and lower(u.email) ~ '^[^@[:space:]]+@bidv[.]com[.]vn$'
        and m.user_id <> target_user and m.user_id in (approval_group.reviewer_id,approval_group.backup_id)
    ) then raise exception 'OT_APPROVAL_REVIEWER'; end if;

    nt := 0;
    nn := 0;
    unknown_minutes := 0;
    seen_dates := '{}';
    if (not p_batch or approval_group.id is not null) and row_data->>'source' <> 'daily' then raise exception 'OT_DAILY_REQUIRED'; end if;
    if row_data->>'source' = 'daily' then
      if jsonb_array_length(row_data->'days') > 31 then raise exception 'OT_INVALID'; end if;
      for day_data in select value from jsonb_array_elements(row_data->'days')
      loop
        date_text := day_data->>'date';
        if date_text is null or date_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          or jsonb_typeof(day_data->'minutes') is distinct from 'number'
          or coalesce(day_data->>'minutes', '') !~ '^[0-9]{1,4}$'
          or coalesce(day_data->>'type', '') not in ('NT', 'NN', 'L')
          or date_text = any(seen_dates) then raise exception 'OT_INVALID'; end if;
        begin
          day_date := date_text::date;
        exception when datetime_field_overflow or invalid_datetime_format then
          raise exception 'OT_INVALID';
        end;
        day_minutes := (day_data->>'minutes')::integer;
        if extract(year from day_date) <> p_year or extract(month from day_date) <> p_month
          or day_minutes not between 1 and 1440 then raise exception 'OT_INVALID'; end if;
        if day_data->>'type' is distinct from (calendar_days->>(extract(day from day_date)::integer - 1)) then
          raise exception 'OT_DAY_TYPE';
        end if;
        if day_minutes > coalesce((calendar_limits->>(extract(day from day_date)::integer - 1))::integer,
          case when day_data->>'type' = 'NT' then 120 else 240 end) then raise exception 'OT_DAILY_LIMIT'; end if;
        seen_dates := array_append(seen_dates, date_text);
        if day_data->>'type' = 'NT' then nt := nt + day_minutes;
        else nn := nn + day_minutes;
        end if;
      end loop;
    else
      if jsonb_array_length(row_data->'days') <> 0
        or jsonb_typeof(row_data->'nt_minutes') is distinct from 'number'
        or jsonb_typeof(row_data->'nn_minutes') is distinct from 'number'
        or jsonb_typeof(row_data->'unclassified_minutes') is distinct from 'number'
        or coalesce(row_data->>'nt_minutes', '') !~ '^[0-9]{1,6}$'
        or coalesce(row_data->>'nn_minutes', '') !~ '^[0-9]{1,6}$'
        or coalesce(row_data->>'unclassified_minutes', '') !~ '^[0-9]{1,6}$' then raise exception 'OT_INVALID'; end if;
      nt := (row_data->>'nt_minutes')::integer;
      nn := (row_data->>'nn_minutes')::integer;
      unknown_minutes := (row_data->>'unclassified_minutes')::integer;
    end if;
    if nt + nn + unknown_minutes > 1440 * extract(day from (make_date(p_year, p_month, 1) + interval '1 month - 1 day')) then
      raise exception 'OT_INVALID';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object('date', d->>'date', 'type', d->>'type', 'minutes', d->'minutes')
      order by d->>'date'), '[]'::jsonb) into canonical_days from jsonb_array_elements(row_data->'days') d;
    update public.ot_approval_requests set state='superseded'
    where project_id=p_project and year=p_year and month=p_month and user_id=target_user and state='pending';
    if approval_group.id is not null then
      select id into previous_entry from public.ot_entries
      where project_id=p_project and year=p_year and month=p_month and user_id=target_user and active;
      insert into public.ot_approval_requests(group_id,project_id,year,month,user_id,row_data,calendar_days,calendar_limits,entry_before,submitted_by)
      values (approval_group.id,p_project,p_year,p_month,target_user,
        jsonb_build_object('employee_code',target_code,'full_name',target_name,'unit',coalesce(row_data->>'unit',''),
          'nt_minutes',nt,'nn_minutes',nn,'unclassified_minutes',0,'days',canonical_days),
        calendar_days,calendar_limits,previous_entry,actor);
      perform ot_private.audit('ot_queued_for_approval',
        jsonb_build_object('project_id',p_project,'year',p_year,'month',p_month,'user_id',target_user,'group_id',approval_group.id));
    else
      insert into public.ot_entries(project_id,user_id,year,month,employee_code,full_name,unit,nt_minutes,nn_minutes,
        unclassified_minutes,source,days,period_data_revision,created_by)
      values (p_project,target_user,p_year,p_month,target_code,target_name,coalesce(row_data->>'unit',''),nt,nn,
        unknown_minutes,row_data->>'source',canonical_days,new_revision,actor);
    end if;
  end loop;

  update public.ot_periods set data_revision = new_revision
  where project_id = p_project and year = p_year and month = p_month;
  perform ot_private.audit(case when p_replace then 'entries_replaced' else 'entries_submitted' end,
    jsonb_build_object('project_id', p_project, 'year', p_year, 'month', p_month,
      'revision', new_revision, 'count', jsonb_array_length(p_rows), 'batch', p_batch));
  return new_revision;
end;
$$;

-- Old clients and batch imports continue using the version of the entire project period.
create or replace function public.ot_submit_entries(
  p_project uuid, p_year integer, p_month integer, p_period_revision bigint, p_data_revision bigint,
  p_replace boolean, p_batch boolean, p_rows jsonb
) returns bigint language sql security definer set search_path = '' as $$
  select ot_private.submit_entries(p_project, p_year, p_month, p_period_revision, p_data_revision,
    p_replace, p_batch, p_rows, null)
$$;

create function public.ot_save_my_entry(
  p_project uuid, p_year integer, p_month integer, p_period_revision bigint, p_expected_version jsonb, p_entry jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if p_expected_version is null then raise exception 'OT_INVALID'; end if;
  perform ot_private.submit_entries(p_project, p_year, p_month, p_period_revision, null,
    p_expected_version->>'entry_id' is not null, false, jsonb_build_array(p_entry), p_expected_version);
  return public.ot_my_entry_period(p_project, p_year, p_month);
end;
$$;

revoke all on function ot_private.personal_entry_version(uuid,integer,integer,uuid),
  ot_private.submit_entries(uuid,integer,integer,bigint,bigint,boolean,boolean,jsonb,jsonb),
  public.ot_my_entry_period(uuid,integer,integer), public.ot_save_my_entry(uuid,integer,integer,bigint,jsonb,jsonb)
  from public, anon, authenticated;
grant execute on function public.ot_my_entry_period(uuid,integer,integer),
  public.ot_save_my_entry(uuid,integer,integer,bigint,jsonb,jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
