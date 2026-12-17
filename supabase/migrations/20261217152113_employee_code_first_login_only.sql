begin;

create or replace function ot_private.change_password(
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
  -- Only enrollment may assign a staff code. Older clients may still send a
  -- value when changing a regular password. Ignore it, including for writes.
  if first_login then
    expected_code := coalesce(profile.employee_code,account.employee_code,profile.requested_employee_code);
    if mode='recovery' and expected_code is not null then code:=expected_code; end if;
    if coalesce(code,'') !~ '^[0-9]{1,8}$' then return 'OT_CODE_REQUIRED'; end if;
    code := lpad(code,8,'0');
  end if;
  if mode<>'recovery' then
    insert into ot_private.password_attempts(user_id) values(target) on conflict do nothing;
    select * into attempts from ot_private.password_attempts where user_id=target for update;
    if attempts.failures>=8 and attempts.attempted_at>now()-interval '5 minutes' then return 'OT_PASSWORD_LIMIT'; end if;
    old_hash := case when first_login then account.temporary_hash else u.encrypted_password end;
    verified := length(coalesce(current_secret,'')) between 1 and 72 and octet_length(current_secret)<=72
      and extensions.crypt(current_secret,old_hash)=old_hash;
    if verified is not true or (mode='first' and expected_code is not null and expected_code<>code) then
      update ot_private.password_attempts set attempted_at=now(),
        failures=case when attempted_at>now()-interval '5 minutes' then failures+1 else 1 end where user_id=target;
      -- Report mismatched staff codes only after a valid temporary password.
      if verified is true then return 'OT_CODE_MISMATCH'; end if;
      if mode='first' then return 'OT_TEMP_PASSWORD_INVALID'; end if;
      return 'OT_CURRENT_PASSWORD_INVALID';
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

commit;
