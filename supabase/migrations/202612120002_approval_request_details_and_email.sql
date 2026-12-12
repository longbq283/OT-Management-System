begin;

create function public.ot_report_pending_requests(
  p_project uuid, p_group bigint, p_year integer, p_month integer, p_project_role boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform ot_private.require_approval_report_access(p_project,p_project_role);
  if p_year is null or p_year not between 2000 and 2100
    or (p_month is not null and p_month not between 1 and 12)
    or not exists (select 1 from public.ot_approval_groups where id=p_group and project_id=p_project)
  then raise exception 'OT_INVALID'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id',r.id::text,'year',r.year,'month',r.month,
      'row',r.row_data,'days',r.calendar_days,'limits',r.calendar_limits,'state',r.state)
      order by r.month,r.id)
    from public.ot_approval_requests r
    where r.project_id=p_project and r.group_id=p_group and r.year=p_year
      and (p_month is null or r.month=p_month) and r.state='pending'
  ),'[]'::jsonb);
end;
$$;

-- The Edge Function calls this after authorizing the action as the caller.
-- Recipient addresses never leave the server except for delivery to the configured mail provider.
create function public.ot_approval_reminder_recipients(p_project uuid,p_group bigint,p_year integer,p_month integer)
returns table(recipient_id uuid, email text, project_code text, group_name text)
language sql stable security definer set search_path = '' as $$
  select u.id, u.email::text, pr.code::text, g.name
  from public.ot_approval_groups g
  join public.ot_projects pr on pr.id=g.project_id
  join public.ot_project_members m on m.project_id=g.project_id and m.user_id in (g.reviewer_id,g.backup_id) and m.active
  join public.ot_profiles p on p.id=m.user_id and p.status='active' and p.employee_code is not null
  join auth.users u on u.id=p.id and u.email_confirmed_at is not null
    and (u.banned_until is null or u.banned_until <= now())
    and lower(u.email) ~ '^[^@[:space:]]+@bidv[.]com[.]vn$'
  where g.id=p_group and g.project_id=p_project and pr.status='active'
    and exists (select 1 from public.ot_approval_requests r
      where r.project_id=p_project and r.group_id=p_group and r.year=p_year
        and (p_month is null or r.month=p_month) and r.state='pending' and r.user_id<>u.id)
$$;

revoke all on function public.ot_report_pending_requests(uuid,bigint,integer,integer,boolean),
  public.ot_approval_reminder_recipients(uuid,bigint,integer,integer) from public,anon,authenticated;
grant execute on function public.ot_report_pending_requests(uuid,bigint,integer,integer,boolean) to authenticated;
grant execute on function public.ot_approval_reminder_recipients(uuid,bigint,integer,integer) to service_role;

notify pgrst, 'reload schema';
commit;
