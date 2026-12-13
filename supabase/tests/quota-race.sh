#!/usr/bin/env bash
# Disposable PostgreSQL only. Load fixture.sql, all migrations, then quota-fixture.sql first.
# Pass a psql database URL or connection options as positional arguments.
set -euo pipefail
db=("${PSQL:-psql}" -XqAt -v ON_ERROR_STOP=1 "$@")
log=$(mktemp)
# Use a committed fixture for the two mail claimants.
"${db[@]}" <<'SQL'
set role authenticated;
select qa_actor(7);
select qa_require(qa_save(2,7,'2026-12-01',60)#>>'{approval,state}'='pending');
SQL
"${db[@]}" >"$log" <<'SQL' &
begin;
set local role authenticated;
select qa_actor(6);
select qa_require(qa_save(1,6,'2026-12-01',120) is not null);
reset role;
select qa_require(ot_reserve_delivery(qa_project(2),(select id from ot_approval_groups where project_id=qa_project(2)),2026,12,'11000000-0000-0000-0000-000000000001') @> '{"claimed":1}');
\echo held
select pg_sleep(3);
commit;
SQL
writer=$!
for i in {1..100}; do
  if grep -q '^held$' "$log"; then break; fi
  sleep .05
done
grep -q '^held$' "$log"
kill -0 "$writer"
"${db[@]}" <<'SQL' &
set role authenticated;
select qa_actor(6);
do $$
begin
  perform qa_save(2,6,'2026-12-01',120);
  raise exception 'Concurrent writer exceeded shared quota';
exception when sqlstate 'PT409' then
  if sqlerrm <> 'OT_SHARED_LIMIT' then raise; end if;
end;
$$;
SQL
second=$!
"${db[@]}" <<'SQL'
select qa_require(ot_reserve_delivery(qa_project(2),(select id from ot_approval_groups where project_id=qa_project(2)),2026,null,'11000000-0000-0000-0000-000000000001') @> '{"claimed":0,"skipped":1}');
SQL
wait "$writer"
wait "$second"
"${db[@]}" <<'SQL'
select qa_require((select sum(total_minutes)=120 from public.ot_entries where active and employee_code='00000006'));
select qa_require((select count(*)=1 from ot_private.approval_delivery));
SQL
echo 'PASS parallel quota writes and overlapping monthly/annual delivery claims'
