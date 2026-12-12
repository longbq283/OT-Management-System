begin;

create table ot_private.approval_email_claims (
  delivery_key text primary key,
  expires_at timestamptz not null
);
alter table ot_private.approval_email_claims enable row level security;

create function public.ot_claim_approval_email(p_key text, p_release boolean default false)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_key is null or p_key !~ '^ot-[a-f0-9-]{36}-[0-9]+-[0-9]{4}-(year|[0-9]{1,2})-[a-f0-9-]{36}-[0-9]+$'
    or p_release is null then
    raise exception 'OT_INVALID';
  end if;

  if p_release then
    delete from ot_private.approval_email_claims where delivery_key=p_key;
    return found;
  end if;

  delete from ot_private.approval_email_claims where expires_at<=now();
  insert into ot_private.approval_email_claims(delivery_key,expires_at)
  values(p_key,now()+interval '1 hour')
  on conflict (delivery_key) do nothing;
  return found;
end;
$$;

revoke all on function public.ot_claim_approval_email(text,boolean) from public,anon,authenticated;
grant execute on function public.ot_claim_approval_email(text,boolean) to service_role;

notify pgrst, 'reload schema';
commit;
