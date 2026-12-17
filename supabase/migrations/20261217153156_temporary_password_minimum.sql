begin;

-- The form supplies the temporary password. Never default an omitted secret
-- in the RPC or change the password of an already provisioned user.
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

revoke all on function ot_private.ot_reserve_provisioned_account(text,text,text,text,uuid,text)
  from public,anon,authenticated;

commit;
