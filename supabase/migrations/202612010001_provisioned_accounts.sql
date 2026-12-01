begin;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table ot_private.provisioned_accounts (
  reservation_id uuid not null default gen_random_uuid() unique,
  email text primary key,
  employee_code text not null unique,
  full_name text not null,
  organization_unit text,
  project_id uuid references public.ot_projects(id),
  created_by uuid not null references public.ot_profiles(id),
  user_id uuid unique references auth.users(id),
  temporary_hash text,
  initial_auth_hash text,
  failed_attempts integer not null default 0,
  last_attempt timestamptz,
  completed_at timestamptz
);
revoke all on ot_private.provisioned_accounts from public, anon, authenticated;

create function public.ot_reserve_provisioned_account(
  p_email text, p_name text, p_employee_code text, p_unit text, p_project uuid, p_password text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  email_address text := lower(btrim(p_email));
  reservation ot_private.provisioned_accounts%rowtype;
  existing_auth auth.users%rowtype;
begin
  if p_project is null then perform ot_private.require_admin();
  else
    perform ot_private.require_project_admin(p_project);
    perform 1 from public.ot_projects where id = p_project and status = 'active' for share;
    if not found then raise exception 'OT_PROJECT_INACTIVE'; end if;
  end if;
  if coalesce(email_address,'') !~ '^[^@[:space:]]+@bidv[.]com[.]vn$'
    or length(email_address)>254 or length(coalesce(btrim(p_name),'')) not between 1 and 200
    or coalesce(p_employee_code,'') !~ '^[0-9]{8}$'
    or length(coalesce(btrim(p_unit),''))>250
    or length(coalesce(p_password,''))<6 or octet_length(p_password)>72 then raise exception 'OT_INVALID'; end if;

  select * into reservation from ot_private.provisioned_accounts where email=email_address for update;
  select * into existing_auth from auth.users where lower(email)=email_address limit 1;
  if reservation.user_id is not null then raise exception 'OT_PROFILE_EXISTS'; end if;
  if reservation.reservation_id is not null and
    (reservation.created_by is distinct from auth.uid() or reservation.project_id is distinct from p_project)
    then raise exception 'OT_ACTIVATION_RESERVED'; end if;
  if existing_auth.id is not null and (existing_auth.raw_app_meta_data->>'ot_provisioning') is distinct from reservation.reservation_id::text
    then raise exception 'OT_PROFILE_EXISTS'; end if;
  if existing_auth.id is not null and reservation.reservation_id is null then raise exception 'OT_PROFILE_EXISTS'; end if;
  if exists(select from public.ot_user_invitations where email=email_address or employee_code=p_employee_code)
    then raise exception 'OT_ACTIVATION_RESERVED'; end if;
  if exists(select from public.ot_profiles p where p.employee_code=p_employee_code) then
    raise exception using errcode='23505',message='Duplicate employee code';
  end if;

  insert into ot_private.provisioned_accounts(email,employee_code,full_name,organization_unit,project_id,created_by,temporary_hash)
  values(email_address,p_employee_code,btrim(p_name),nullif(btrim(p_unit),''),p_project,auth.uid(),
    extensions.crypt(p_password,extensions.gen_salt('bf',10)))
  on conflict(email) do update set employee_code=excluded.employee_code,full_name=excluded.full_name,
    organization_unit=excluded.organization_unit,temporary_hash=excluded.temporary_hash
    where provisioned_accounts.user_id is null and provisioned_accounts.created_by=excluded.created_by
      and provisioned_accounts.project_id is not distinct from excluded.project_id
  returning * into reservation;
  if not found then raise exception 'OT_ACTIVATION_RESERVED'; end if;
  return jsonb_build_object('reservation_id',reservation.reservation_id,'user_id',existing_auth.id);
end;
$$;

create function public.ot_finalize_provisioned_account(p_reservation uuid,p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  reservation ot_private.provisioned_accounts%rowtype;
  auth_hash text;
begin
  select * into reservation from ot_private.provisioned_accounts
  where reservation_id=p_reservation and created_by=auth.uid() for update;
  if not found then raise exception using errcode='42501',message='Provisioning authority required'; end if;
  if reservation.project_id is null then perform ot_private.require_admin();
  else perform ot_private.require_project_admin(reservation.project_id); end if;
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
  if reservation.project_id is not null then perform public.ot_set_member(reservation.project_id,p_user,true); end if;
  perform ot_private.audit('account_provisioned',jsonb_build_object('user_id',p_user,'project_id',reservation.project_id));
end;
$$;

create function public.ot_check_temporary_password(p_email text,p_password text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  reservation ot_private.provisioned_accounts%rowtype;
  valid boolean;
begin
  if length(coalesce(p_password,''))<6 or octet_length(p_password)>72 then return false; end if;
  select a.* into reservation from ot_private.provisioned_accounts a join public.ot_profiles p on p.id=a.user_id
  where a.email=lower(btrim(p_email)) and a.completed_at is null and p.status='active' for update of a;
  if not found then return false; end if;
  if reservation.failed_attempts>=8 and reservation.last_attempt > now()-interval '5 minutes' then return false; end if;
  valid := extensions.crypt(p_password,reservation.temporary_hash)=reservation.temporary_hash;
  update ot_private.provisioned_accounts
    set failed_attempts=case when valid then 0 when last_attempt > now()-interval '5 minutes' then failed_attempts+1 else 1 end,
      last_attempt=now() where reservation_id=reservation.reservation_id;
  return coalesce(valid,false);
end;
$$;

create function public.ot_needs_first_password()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(
    select from ot_private.provisioned_accounts p join auth.users u on u.id=auth.uid()
    where (p.user_id=u.id or (p.user_id is null and u.raw_app_meta_data->>'ot_provisioning'=p.reservation_id::text
      and lower(u.email)=p.email)) and p.completed_at is null
  )
$$;

create function public.ot_validate_first_password(p_password text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  reservation ot_private.provisioned_accounts%rowtype;
begin
  select * into reservation from ot_private.provisioned_accounts where user_id=auth.uid() and completed_at is null;
  if not found then return false; end if;
  if not exists (select from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]'::jsonb)) method
    where method->>'method'='otp') then raise exception using errcode='42501',message='OTP authentication required'; end if;
  if length(coalesce(p_password,''))<6 or octet_length(p_password)>72 then raise exception 'OT_INVALID'; end if;
  if p_password='123456' or extensions.crypt(p_password,reservation.temporary_hash)=reservation.temporary_hash
    then raise exception 'OT_TEMP_PASSWORD_REUSE'; end if;
  return true;
end;
$$;

create function public.ot_finish_first_password(p_password text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  reservation ot_private.provisioned_accounts%rowtype;
  current_hash text;
begin
  select * into reservation from ot_private.provisioned_accounts where user_id=auth.uid() and completed_at is null for update;
  if not found then return false; end if;
  perform public.ot_validate_first_password(p_password);
  select encrypted_password into current_hash from auth.users where id=reservation.user_id for share;
  if current_hash is null or current_hash=reservation.initial_auth_hash or
    extensions.crypt(p_password,current_hash) is distinct from current_hash then raise exception 'OT_FIRST_PASSWORD_REQUIRED'; end if;
  update ot_private.provisioned_accounts set completed_at=clock_timestamp(),temporary_hash=null,initial_auth_hash=null
    where reservation_id=reservation.reservation_id;
  perform ot_private.audit('first_password_changed',jsonb_build_object('user_id',reservation.user_id));
  return true;
end;
$$;

create function ot_private.setup_allows_access()
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (
    select from ot_private.provisioned_accounts p join auth.users u on u.id=auth.uid()
    where (p.user_id=u.id or (p.user_id is null and u.raw_app_meta_data->>'ot_provisioning'=p.reservation_id::text
      and lower(u.email)=p.email)) and (p.completed_at is null or not exists (
        select from auth.sessions s where s.id=(auth.jwt()->>'session_id')::uuid
        and s.user_id=p.user_id and s.created_at>=p.completed_at
      ))
  )
$$;

-- Enrollment and project assignment remain possible in advance, while account access is gated.
create or replace function ot_private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select ot_private.setup_allows_access() and exists (
    select from public.ot_profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.role = 'admin' and p.status = 'active'
      and u.email_confirmed_at is not null and lower(u.email) ~ '^[^@[:space:]]+@bidv[.]com[.]vn$'
  );
$$;

create or replace function ot_private.is_member(p_project uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select ot_private.setup_allows_access() and exists (
    select from public.ot_profiles p join auth.users u on u.id = p.id
    join public.ot_project_members m on m.user_id = p.id
    where p.id = auth.uid() and p.status = 'active' and p.employee_code is not null
      and u.email_confirmed_at is not null and lower(u.email) ~ '^[^@[:space:]]+@bidv[.]com[.]vn$'
      and m.project_id = p_project and m.active
  );
$$;

create or replace function ot_private.is_project_admin(p_project uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select ot_private.setup_allows_access() and exists (
    select from public.ot_project_admins a
    join public.ot_profiles p on p.id = a.user_id
    join auth.users u on u.id = a.user_id
    where a.user_id = auth.uid() and a.project_id = p_project and a.active
      and p.status = 'active' and p.employee_code is not null
      and u.email_confirmed_at is not null and lower(u.email) ~ '^[^@[:space:]]+@bidv[.]com[.]vn$'
  );
$$;
revoke all on function ot_private.setup_allows_access() from public, anon, authenticated;
revoke all on function public.ot_reserve_provisioned_account(text,text,text,text,uuid,text),
  public.ot_finalize_provisioned_account(uuid,uuid), public.ot_needs_first_password(),
  public.ot_validate_first_password(text), public.ot_finish_first_password(text),
  public.ot_check_temporary_password(text,text) from public, anon, authenticated;
grant execute on function public.ot_reserve_provisioned_account(text,text,text,text,uuid,text),
  public.ot_finalize_provisioned_account(uuid,uuid), public.ot_needs_first_password(),
  public.ot_validate_first_password(text), public.ot_finish_first_password(text) to authenticated;
grant execute on function public.ot_check_temporary_password(text,text) to service_role;

notify pgrst, 'reload schema';
commit;
