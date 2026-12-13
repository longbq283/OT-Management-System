begin;
create table ot_private.approval_delivery (
  request_id bigint references public.ot_approval_requests(id) on delete cascade,
  recipient_id uuid not null,
  attempt uuid not null,
  held_until timestamptz not null,
  outcome text not null check(outcome in ('sending','sent','gmail_sent','failed','unknown')),
  last_event text not null,
  updated_at timestamptz not null,
  primary key(request_id,recipient_id)
);
alter table ot_private.approval_delivery enable row level security;
revoke all on ot_private.approval_delivery from public,anon,authenticated;

-- Lock requests in the same order as decisions and reminders. Recheck current
-- eligibility for each recipient and exclude their own sheets.
create function public.ot_reserve_delivery(p_project uuid,p_group bigint,p_year integer,p_month integer,p_recipient uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  batch uuid:=gen_random_uuid();
  item record;
  months integer[]:='{}';
  skipped integer:=0;
  claimed integer:=0;
  target_id bigint;
begin
  if not exists(select from public.ot_approval_reminder_recipients(p_project,p_group,p_year,p_month)
                where recipient_id=p_recipient) then raise exception 'OT_INVALID'; end if;
  for item in select id,month from public.ot_approval_requests
    where project_id=p_project and group_id=p_group and year=p_year and (p_month is null or month=p_month)
      and state='pending' and user_id<>p_recipient order by id for update
  loop
    insert into ot_private.approval_delivery as d
      values(item.id,p_recipient,batch,clock_timestamp()+interval '30 minutes','sending','sending',clock_timestamp())
    on conflict(request_id,recipient_id) do update set attempt=excluded.attempt,held_until=excluded.held_until,
      outcome='sending',last_event='sending',updated_at=excluded.updated_at
      where d.held_until<=clock_timestamp();
    if found then
      claimed:=claimed+1;
      target_id:=item.id;
      if not item.month=any(months) then months:=array_append(months,item.month); end if;
    else
      skipped:=skipped+1;
      update ot_private.approval_delivery set last_event='skipped',updated_at=clock_timestamp()
        where request_id=item.id and recipient_id=p_recipient;
    end if;
  end loop;
  return jsonb_build_object('attempt',batch,'request',case when claimed=1 then target_id::text end,'months',months,'claimed',claimed,'skipped',skipped);
end;
$$;

create index approval_delivery_attempt on ot_private.approval_delivery(attempt);
create function public.ot_finish_delivery(p_attempt uuid,p_outcome text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_outcome is null or p_outcome not in ('failed','sent','gmail_sent','unknown') then raise exception 'OT_INVALID'; end if;
  update ot_private.approval_delivery set outcome=p_outcome,last_event=p_outcome,updated_at=clock_timestamp(),
    held_until=clock_timestamp()+case when p_outcome='failed' then interval '0' else interval '30 minutes' end
    where attempt=p_attempt and outcome='sending';
end;
$$;
revoke all on function public.ot_reserve_delivery(uuid,bigint,integer,integer,uuid),
  public.ot_finish_delivery(uuid,text) from public,anon,authenticated;
grant execute on function public.ot_reserve_delivery(uuid,bigint,integer,integer,uuid),
  public.ot_finish_delivery(uuid,text) to service_role;

-- The existing report RPC checks each project and selected admin role.
alter function public.ot_report_approval_groups(uuid[],integer,integer,boolean) set schema ot_private;
revoke all on function ot_private.ot_report_approval_groups(uuid[],integer,integer,boolean) from public,anon,authenticated;
create function public.ot_report_approval_groups(p_projects uuid[],p_year integer,p_month integer,p_project_role boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  groups_json jsonb:=ot_private.ot_report_approval_groups(p_projects,p_year,p_month,p_project_role);
begin
  return coalesce((select jsonb_agg(g.item || jsonb_build_object('reminded_at',m.last_at,'delivery',m.events) order by g.n)
    from jsonb_array_elements(groups_json) with ordinality g(item,n)
    left join lateral (
      select max(a.sent_at) last_at,array_agg(distinct case when d.last_event='sending' and d.held_until<=now()
        then 'unknown' else d.last_event end) filter(where d.last_event is not null) events
      from public.ot_approval_requests r join public.ot_approval_reminders a on a.request_id=r.id
      left join ot_private.approval_delivery d on d.request_id=r.id
      where r.group_id=(g.item->>'id')::bigint and r.project_id=(g.item->>'project_id')::uuid
        and r.year=p_year and (p_month is null or r.month=p_month) and r.state='pending'
    ) m on true),'[]'::jsonb);
end;
$$;
revoke all on function public.ot_report_approval_groups(uuid[],integer,integer,boolean) from public,anon,authenticated;
grant execute on function public.ot_report_approval_groups(uuid[],integer,integer,boolean) to authenticated;

create or replace function public.ot_list_approval_requests(p_project uuid,p_year integer,p_month integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'row',r.row_data,'state',r.state,'reason',r.reason,
    'group_id',g.id::text,'group',g.name,'days',r.calendar_days,'limits',r.calendar_limits,
    'reminded_at',case when r.state = 'pending' then reminder.sent_at end) order by r.id),'[]'::jsonb)
  from public.ot_approval_requests r join public.ot_approval_groups g on g.id=r.group_id
  left join public.ot_approval_reminders reminder on reminder.request_id = r.id
  where r.project_id=p_project and r.year=p_year and r.month=p_month and r.state<>'superseded'
    and ot_private.can_review(r.group_id,r.user_id)
$$;
create function public.ot_review_periods(p_project uuid,p_group bigint,p_year integer)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(periods) order by month),'[]'::jsonb) from (
    select month,count(*) filter(where state='pending') pending,count(*) filter(where state='approved') approved,
      count(*) filter(where state='returned') returned
    from public.ot_approval_requests where project_id=p_project and group_id=p_group and year=p_year
      and state<>'superseded' and ot_private.can_review(group_id,user_id)
    group by month
  ) periods
$$;
revoke all on function public.ot_review_periods(uuid,bigint,integer) from public,anon,authenticated;
grant execute on function public.ot_review_periods(uuid,bigint,integer) to authenticated;

notify pgrst,'reload schema';
commit;
