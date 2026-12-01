begin;

-- NULL preserves reservations created by the single-project API.
alter table ot_private.provisioned_accounts add column project_ids uuid[];

create function ot_private.require_provisioning_projects(p_projects uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  project uuid;
begin
  if p_projects is null or array_position(p_projects,null::uuid) is not null then raise exception 'OT_INVALID'; end if;
  if cardinality(p_projects)=0 then
    perform ot_private.require_admin();
    return;
  end if;
  for project in select distinct id from unnest(p_projects) id order by id loop
    perform ot_private.require_project_admin(project);
    perform 1 from public.ot_projects where id=project and status='active' for share;
    if not found then raise exception 'OT_PROJECT_INACTIVE'; end if;
  end loop;
end;
$$;

alter function public.ot_reserve_provisioned_account(text,text,text,text,uuid,text) set schema ot_private;
revoke all on function ot_private.ot_reserve_provisioned_account(text,text,text,text,uuid,text)
from public, anon, authenticated;

create function public.ot_reserve_provisioned_account(
  p_email text,p_name text,p_employee_code text,p_unit text,p_project uuid,p_password text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  reservation jsonb;
begin
  reservation := ot_private.ot_reserve_provisioned_account(p_email,p_name,p_employee_code,p_unit,p_project,p_password);
  if exists(select from ot_private.provisioned_accounts
    where reservation_id=(reservation->>'reservation_id')::uuid and project_ids is not null
      and project_ids<>array_remove(array[p_project],null)) then raise exception 'OT_ACTIVATION_RESERVED'; end if;
  return reservation;
end;
$$;

create function public.ot_reserve_provisioned_account_many(
  p_email text,p_name text,p_employee_code text,p_unit text,p_projects uuid[],p_password text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  projects uuid[];
  reservation jsonb;
begin
  perform ot_private.require_provisioning_projects(p_projects);
  select coalesce(array_agg(distinct id order by id),'{}'::uuid[]) into projects from unnest(p_projects) id;
  reservation := ot_private.ot_reserve_provisioned_account(p_email,p_name,p_employee_code,p_unit,projects[1],p_password);
  update ot_private.provisioned_accounts set project_ids=projects
  where reservation_id=(reservation->>'reservation_id')::uuid and (project_ids is null or project_ids=projects);
  if not found then raise exception 'OT_ACTIVATION_RESERVED'; end if;
  return reservation;
end;
$$;

create or replace function public.ot_finalize_provisioned_account(p_reservation uuid,p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  reservation ot_private.provisioned_accounts%rowtype;
  projects uuid[];
  project uuid;
  auth_hash text;
begin
  select * into reservation from ot_private.provisioned_accounts
  where reservation_id=p_reservation and created_by=auth.uid() for update;
  if not found then raise exception using errcode='42501',message='Provisioning authority required'; end if;
  projects := coalesce(reservation.project_ids,array_remove(array[reservation.project_id],null));
  perform ot_private.require_provisioning_projects(projects);
  if reservation.user_id = p_user then return; end if;
  if reservation.user_id is not null then raise exception 'OT_PROFILE_EXISTS'; end if;
  select u.encrypted_password into auth_hash from auth.users u
    where u.id=p_user and lower(u.email)=reservation.email and u.email_confirmed_at is not null
    and u.raw_app_meta_data->>'ot_provisioning'=reservation.reservation_id::text;
  if coalesce(auth_hash,'')='' then raise exception 'OT_ACTIVATION_SETUP'; end if;
  update ot_private.provisioned_accounts set user_id=p_user,initial_auth_hash=auth_hash where reservation_id=p_reservation;
  update public.ot_profiles set employee_code=reservation.employee_code,requested_employee_code=reservation.employee_code,
    full_name=reservation.full_name,organization_unit=reservation.organization_unit,status='active',updated_at=now()
    where id=p_user and role='user' and status in ('pending','active') and lower(email)=reservation.email;
  if not found then raise exception 'OT_ACTIVATION_SETUP'; end if;
  foreach project in array projects loop
    perform public.ot_set_member(project,p_user,true);
  end loop;
  perform ot_private.audit('account_provisioned',
    jsonb_build_object('user_id',p_user,'project_id',reservation.project_id,'project_ids',projects));
end;
$$;

revoke all on function ot_private.require_provisioning_projects(uuid[]) from public, anon, authenticated;
revoke all on function public.ot_reserve_provisioned_account(text,text,text,text,uuid,text),
  public.ot_reserve_provisioned_account_many(text,text,text,text,uuid[],text) from public, anon, authenticated;
grant execute on function public.ot_reserve_provisioned_account(text,text,text,text,uuid,text),
  public.ot_reserve_provisioned_account_many(text,text,text,text,uuid[],text) to authenticated;

notify pgrst, 'reload schema';
commit;
