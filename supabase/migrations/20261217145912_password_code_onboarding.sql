begin;

alter table ot_private.provisioned_accounts alter column employee_code drop not null;
alter table public.ot_profiles alter column requested_employee_code drop not null;

-- Only server-side app_metadata can identify an administrator's reservation.
-- Preserve existing administrator invitations with an Auth-managed invited_at.
create or replace function public.ot_handle_auth_user() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  address text := lower(btrim(new.email));
  person text;
  code text;
begin
  if coalesce(address,'') !~ '^[^@[:space:]]+@bidv[.]com[.]vn$' then raise exception 'OT_INVALID'; end if;
  if tg_op='INSERT' then
    select a.full_name, a.employee_code into person,code from ot_private.provisioned_accounts a
    where a.email=address and a.user_id is null;
    if not found and new.invited_at is not null then
      select i.full_name, i.employee_code into person,code from public.ot_user_invitations i where i.email=address;
    end if;
    if person is null then raise exception using errcode='42501', message='OT_ADMIN_CREATION_ONLY'; end if;
    insert into public.ot_profiles(id,email,full_name,requested_employee_code,role,status)
      values(new.id,address,person,code,'user','pending');
  else
    update public.ot_profiles set email=address,updated_at=now() where id=new.id;
  end if;
  return new;
end;
$$;

-- GoTrue may write app_metadata after INSERT, within the same transaction.
-- Re-read the final row at commit. A matching email alone never authorizes signup.
create function ot_private.verify_admin_creation() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not exists (
    select from auth.users u where u.id=new.id and (
      exists(select from ot_private.provisioned_accounts a
        where a.email=lower(u.email) and a.reservation_id::text=u.raw_app_meta_data->>'ot_provisioning')
      or (u.invited_at is not null and exists(select from public.ot_user_invitations i where i.email=lower(u.email)))
    )
  ) then raise exception using errcode='42501',message='OT_ADMIN_CREATION_ONLY'; end if;
  return null;
end;
$$;
revoke all on function ot_private.verify_admin_creation() from public,anon,authenticated;
create constraint trigger ot_admin_creation_check after insert on auth.users
  deferrable initially deferred for each row execute function ot_private.verify_admin_creation();

create or replace function ot_private.ot_reserve_provisioned_account(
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
    or length(email_address)>254 or length(coalesce(btrim(p_name),'')) not between 2 and 200
    or (p_employee_code is not null and p_employee_code !~ '^[0-9]{8}$')
    or length(coalesce(btrim(p_unit),''))>250
    or length(coalesce(p_password,''))<12 or p_password !~ '[A-Za-z]' or p_password !~ '[0-9]' or octet_length(p_password)>72 then raise exception 'OT_INVALID'; end if;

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

create or replace function public.ot_finalize_provisioned_account(p_reservation uuid,p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  reservation ot_private.provisioned_accounts%rowtype;
  projects uuid[];
  project uuid;
  auth_hash text;
  initial_status public.ot_profiles.status%type;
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
  initial_status := case when reservation.employee_code is null then 'pending' else 'active' end;
  update public.ot_profiles set employee_code=reservation.employee_code,requested_employee_code=reservation.employee_code,
    full_name=reservation.full_name,organization_unit=reservation.organization_unit,status=initial_status,updated_at=now()
    where id=p_user and role='user' and status in ('pending','active') and lower(email)=reservation.email;
  if not found then raise exception 'OT_ACTIVATION_SETUP'; end if;
  foreach project in array projects loop
    insert into public.ot_project_members(project_id,user_id,active) values(project,p_user,true)
      on conflict(project_id,user_id) do update set active=true,updated_at=now();
  end loop;
  perform ot_private.audit('account_provisioned',
    jsonb_build_object('user_id',p_user,'project_id',reservation.project_id,'project_ids',projects));
end;
$$;

create or replace function public.ot_check_temporary_password(p_email text,p_password text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  reservation ot_private.provisioned_accounts%rowtype;
  valid boolean;
begin
  if length(coalesce(p_password,''))<6 or octet_length(p_password)>72 then return false; end if;
  select a.* into reservation from ot_private.provisioned_accounts a join public.ot_profiles p on p.id=a.user_id
  where a.email=lower(btrim(p_email)) and a.completed_at is null and p.status in ('pending','active') and p.deleted_at is null for update of a;
  if not found then return false; end if;
  if reservation.failed_attempts>=8 and reservation.last_attempt > now()-interval '5 minutes' then return false; end if;
  valid := extensions.crypt(p_password,reservation.temporary_hash)=reservation.temporary_hash;
  update ot_private.provisioned_accounts
    set failed_attempts=case when valid then 0 when last_attempt > now()-interval '5 minutes' then failed_attempts+1 else 1 end,
      last_attempt=now() where reservation_id=reservation.reservation_id;
  return coalesce(valid,false);
end;
$$;

-- A failed verification must commit its counter, so return a code instead of raising.
create table ot_private.password_attempts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  failures int not null default 0,
  attempted_at timestamptz
);
revoke all on ot_private.password_attempts from public,anon,authenticated,service_role;

-- Supabase Auth's generic PUT /user must not bypass the current-password/code policy.
create function ot_private.guard_password() returns trigger language plpgsql set search_path='' as $$
begin
  if new.encrypted_password is distinct from old.encrypted_password
    and current_setting('ot.password_change_user',true) is distinct from old.id::text then
    raise exception using errcode='42501',message='OT_PASSWORD_FLOW_REQUIRED';
  end if;
  return new;
end;
$$;
revoke all on function ot_private.guard_password() from public,anon,authenticated;
create trigger ot_password_guard before update of encrypted_password on auth.users
  for each row execute function ot_private.guard_password();

-- One transaction includes the old credential check, code ownership, password and
-- session invalidation. Supabase Auth and pgcrypto use compatible bcrypt ($2a$).
create function ot_private.change_password(
  target uuid, mode text, current_secret text, new_secret text, code text
) returns text language plpgsql security definer set search_path='' as $$
declare
  u auth.users%rowtype;
  profile public.ot_profiles%rowtype;
  account ot_private.provisioned_accounts%rowtype;
  attempts ot_private.password_attempts%rowtype;
  first_login boolean;
  expected_code text;
  old_hash text;
  verified boolean;
begin
  if mode is null or mode not in ('first','change','recovery') or
    length(coalesce(new_secret,''))<6 or octet_length(new_secret)>72 then return 'weak_password'; end if;
  select * into u from auth.users where id=target and email_confirmed_at is not null
    and (banned_until is null or banned_until<=now()) for update;
  if not found then return 'OT_BAD_CREDENTIALS'; end if;
  select * into profile from public.ot_profiles where id=target and status in ('pending','active')
    and deleted_at is null and lower(email)=lower(u.email) for update;
  if not found then return 'OT_BAD_CREDENTIALS'; end if;
  select * into account from ot_private.provisioned_accounts where user_id=target for update;
  first_login := account.user_id is not null and account.completed_at is null;
  if u.raw_app_meta_data->>'ot_provisioning' is not null and
    account.reservation_id::text is distinct from u.raw_app_meta_data->>'ot_provisioning'
    then return 'OT_BAD_CREDENTIALS'; end if;
  if mode='first' and (not first_login or account.email<>lower(u.email)) then return 'OT_BAD_CREDENTIALS'; end if;
  if mode<>'first' then
    if target is distinct from auth.uid() or not exists (
      select from auth.sessions s where s.user_id=target and s.id=(auth.jwt()->>'session_id')::uuid
      and (mode<>'recovery' or s.created_at>now()-interval '10 minutes')
    ) then return 'OT_PASSWORD_SESSION'; end if;
    if mode='recovery' and u.recovery_sent_at is null and
      not (u.invited_at is not null and profile.status='pending' and account.user_id is null)
      then return 'OT_PASSWORD_SESSION'; end if;
    if mode='recovery' and not exists (
      select from jsonb_array_elements(auth.jwt()->'amr') m where m->>'method'='otp'
    ) then return 'OT_PASSWORD_SESSION'; end if;
    if mode='change' and (first_login or profile.status<>'active') then return 'OT_FIRST_PASSWORD_REQUIRED'; end if;
  end if;
  expected_code := coalesce(profile.employee_code,account.employee_code,profile.requested_employee_code);
  if mode='recovery' and expected_code is not null then code:=expected_code; end if;
  if coalesce(code,'') !~ '^[0-9]{8}$' then return 'OT_CODE_REQUIRED'; end if;
  if mode<>'recovery' then
    insert into ot_private.password_attempts(user_id) values(target) on conflict do nothing;
    select * into attempts from ot_private.password_attempts where user_id=target for update;
    if attempts.failures>=8 and attempts.attempted_at>now()-interval '5 minutes' then return 'OT_PASSWORD_LIMIT'; end if;
    old_hash := case when first_login then account.temporary_hash else u.encrypted_password end;
    verified := length(coalesce(current_secret,'')) between 1 and 72 and octet_length(current_secret)<=72
      and extensions.crypt(current_secret,old_hash)=old_hash;
    if verified is not true or (expected_code is not null and expected_code<>code) then
      update ot_private.password_attempts set attempted_at=now(),
        failures=case when attempted_at>now()-interval '5 minutes' then failures+1 else 1 end where user_id=target;
      return 'OT_BAD_CREDENTIALS';
    end if;
  end if;
  if new_secret='123456' or (first_login and extensions.crypt(new_secret,account.temporary_hash)=account.temporary_hash)
    then return 'OT_TEMP_PASSWORD_REUSE'; end if;
  if coalesce(u.encrypted_password,'')<>'' and extensions.crypt(new_secret,u.encrypted_password)=u.encrypted_password
    then return 'same_password'; end if;
  if first_login then
    if exists(select from public.ot_user_invitations where employee_code=code and email<>lower(u.email))
      or exists(select from ot_private.provisioned_accounts where employee_code=code and user_id is distinct from target and completed_at is null)
      then return 'OT_CODE_TAKEN'; end if;
    update public.ot_profiles set employee_code=code,requested_employee_code=code,status='active',updated_at=now() where id=target;
    update ot_private.provisioned_accounts set completed_at=clock_timestamp(),temporary_hash=null,
      initial_auth_hash=null,failed_attempts=0,last_attempt=null where user_id=target;
  end if;
  perform set_config('ot.password_change_user',target::text,true);
  update auth.users set encrypted_password=extensions.crypt(new_secret,extensions.gen_salt('bf',10)),
    recovery_token='',recovery_sent_at=null,updated_at=now() where id=target;
  perform set_config('ot.password_change_user','',true);
  delete from auth.one_time_tokens where user_id=target and token_type='recovery_token';
  delete from auth.sessions where user_id=target;
  delete from ot_private.password_attempts where user_id=target;
  insert into public.ot_audit_events(actor_id,action,detail)
    values(target,case when first_login then 'first_password_changed' else 'password_changed' end,jsonb_build_object('mode',mode));
  return 'ok';
exception when unique_violation then return 'OT_CODE_TAKEN';
end;
$$;
revoke all on function ot_private.change_password(uuid,text,text,text,text) from public,anon,authenticated,service_role;

create function public.ot_complete_setup(p_email text,p_current text,p_password text,p_code text)
returns text language sql security definer set search_path='' as $$
  select ot_private.change_password((select user_id from ot_private.provisioned_accounts
    where email=lower(btrim(p_email)) and completed_at is null),'first',p_current,p_password,p_code);
$$;
revoke all on function public.ot_complete_setup(text,text,text,text) from public,anon,authenticated;
grant execute on function public.ot_complete_setup(text,text,text,text) to service_role;

create function public.ot_change_password(p_current text,p_password text,p_code text,p_recovery boolean)
returns text language sql security definer set search_path='' as $$
  select ot_private.change_password(auth.uid(),case when p_recovery then 'recovery' else 'change' end,p_current,p_password,p_code);
$$;
revoke all on function public.ot_change_password(text,text,text,boolean) from public,anon;
grant execute on function public.ot_change_password(text,text,text,boolean) to authenticated;
revoke execute on function public.ot_finish_first_password(text), public.ot_validate_first_password(text) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
