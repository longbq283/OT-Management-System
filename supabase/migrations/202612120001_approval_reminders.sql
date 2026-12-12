begin;

create table public.ot_approval_reminders (
  request_id bigint primary key references public.ot_approval_requests(id) on delete cascade,
  sent_by uuid not null references public.ot_profiles(id),
  sent_at timestamptz not null
);

alter table public.ot_approval_reminders enable row level security;
revoke all on public.ot_approval_reminders from public, anon, authenticated;

create function ot_private.require_approval_report_access(p_project uuid, p_project_role boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_project_role is false then
    perform ot_private.require_admin();
  elsif p_project_role is true then
    perform ot_private.require_project_admin(p_project);
    -- Even a system admin using the project role needs an active grant for this project.
    perform 1 from public.ot_project_admins
    where project_id = p_project and user_id = auth.uid() and active for share;
    if not found or not ot_private.is_project_admin(p_project) then
      raise exception using errcode = '42501', message = 'Project administrator required';
    end if;
  else
    raise exception 'OT_INVALID';
  end if;
end;
$$;

create function public.ot_report_approval_groups(
  p_projects uuid[], p_year integer, p_month integer, p_project_role boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  project uuid;
begin
  if p_year is null or p_year not between 2000 and 2100
    or (p_month is not null and p_month not between 1 and 12)
    or array_position(p_projects, null) is not null or p_projects is null
  then raise exception 'OT_INVALID'; end if;

  for project in select distinct unnest(p_projects) order by 1 loop
    perform ot_private.require_approval_report_access(project, p_project_role);
  end loop;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', g.id::text, 'project_id', g.project_id, 'name', g.name,
      'reviewer', lead.full_name, 'backup', deputy.full_name, 'pending', coalesce(pending.total, 0)
    ) order by g.project_id, g.name)
    from public.ot_approval_groups g
    left join public.ot_profiles lead on lead.id = g.reviewer_id
    left join public.ot_profiles deputy on deputy.id = g.backup_id
    left join (
      select r.group_id, count(*) as total from public.ot_approval_requests r
      where r.project_id = any(p_projects) and r.year = p_year
        and (p_month is null or r.month = p_month) and r.state = 'pending'
      group by r.group_id
    ) pending on pending.group_id = g.id
    where g.project_id = any(p_projects)
  ), '[]'::jsonb);
end;
$$;

create function public.ot_remind_approval_group(
  p_project uuid, p_group bigint, p_year integer, p_month integer, p_project_role boolean
)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  sent integer;
begin
  perform ot_private.require_approval_report_access(p_project, p_project_role);
  if p_year is null or p_year not between 2000 and 2100
    or (p_month is not null and p_month not between 1 and 12)
    or not exists (select from public.ot_approval_groups where id = p_group and project_id = p_project)
  then raise exception 'OT_INVALID'; end if;

  -- Lock pending rows so a concurrent decision or resubmission cannot invalidate the send.
  insert into public.ot_approval_reminders(request_id, sent_by, sent_at)
  select r.id, auth.uid(), clock_timestamp()
  from public.ot_approval_requests r
  where r.project_id = p_project and r.group_id = p_group and r.year = p_year
    and (p_month is null or r.month = p_month) and r.state = 'pending'
  order by r.id for update of r
  on conflict (request_id) do update set sent_by = excluded.sent_by, sent_at = excluded.sent_at;
  get diagnostics sent = row_count;
  return sent;
end;
$$;

create or replace function public.ot_list_approval_requests(p_project uuid,p_year integer,p_month integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'row',r.row_data,'state',r.state,'reason',r.reason,
    'group',g.name,'days',r.calendar_days,'limits',r.calendar_limits,
    'reminded_at',case when r.state = 'pending' then reminder.sent_at end) order by r.id),'[]'::jsonb)
  from public.ot_approval_requests r join public.ot_approval_groups g on g.id=r.group_id
  left join public.ot_approval_reminders reminder on reminder.request_id = r.id
  where r.project_id=p_project and r.year=p_year and r.month=p_month and r.state<>'superseded'
    and ot_private.can_review(r.group_id,r.user_id)
$$;

revoke all on function ot_private.require_approval_report_access(uuid,boolean),
  public.ot_report_approval_groups(uuid[],integer,integer,boolean),
  public.ot_remind_approval_group(uuid,bigint,integer,integer,boolean) from public, anon, authenticated;
grant execute on function public.ot_report_approval_groups(uuid[],integer,integer,boolean),
  public.ot_remind_approval_group(uuid,bigint,integer,integer,boolean) to authenticated;

commit;
