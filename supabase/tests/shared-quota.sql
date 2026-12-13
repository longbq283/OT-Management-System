-- Run on the disposable fixture, after quota-fixture.sql.
begin;
create function pg_temp.blocked(sql_text text,expected text default 'OT_SHARED_LIMIT')
returns void language plpgsql as $$
begin
  begin execute sql_text;
  exception when others then
    if sqlerrm=expected or sqlstate=expected then return; end if;
    raise;
  end;
  raise exception 'Unexpected success %',sql_text;
end;
$$;
set local role authenticated;
select qa_actor(2);
select pg_temp.blocked($q$select ot_set_month_caps(2026,12,'[]','[]')$q$,'42501');
select pg_temp.blocked($q$select ot_month_caps(2026,12)$q$,'42501');
select qa_require(qa_save(1,2,'2026-12-01',120)->'caps'->>0='120');
select pg_temp.blocked($q$select qa_save(2,2,'2026-12-01',1)$q$);
select pg_temp.blocked($q$select qa_save(1,2,'2026-12-01',121)$q$,'OT_DAILY_LIMIT');
select qa_actor(3);
select qa_require(qa_save(1,3,'2026-12-01',60) is not null);
select qa_require(qa_save(2,3,'2026-12-01',60) is not null);
select qa_require(qa_save(2,3,'2026-12-01',30) is not null);
select qa_require((select sum(total_minutes)=90 from public.ot_entries where active));
select qa_actor(4);
select qa_require(qa_save(1,4,'2026-12-05',180) is not null);
select qa_require(qa_save(2,4,'2026-12-05',300) is not null);
select pg_temp.blocked($q$select qa_save(2,4,'2026-12-05',301)$q$);
select qa_actor(5);
select qa_require(qa_save(1,5,'2026-12-05',480) is not null);
select pg_temp.blocked($q$select qa_save(2,5,'2026-12-05',1)$q$);
select qa_actor(10);
select pg_temp.blocked($q$select qa_save(2,10,'2026-12-01',1)$q$,'42501');

-- Pending, supersession, approved replacement, a pending decrease and return.
select qa_actor(7);
select qa_require(qa_save(1,7,'2026-12-01',120) is not null);
select pg_temp.blocked($q$select qa_save(2,7,'2026-12-01',1)$q$);
select qa_require(qa_save(1,7,'2026-12-01',30) is not null);
select qa_require(qa_save(2,7,'2026-12-01',90)#>>'{approval,state}'='pending');
select pg_temp.blocked($q$select qa_save(1,7,'2026-12-01',31)$q$);
select qa_require(qa_save(2,7,'2026-12-01',60)#>>'{approval,state}'='pending');
select qa_require(qa_save(1,7,'2026-12-01',60) is not null);
select qa_actor(1);
reset role;
insert into ot_private.daily_caps values('2026-12-01',119);
select qa_require((select count(*)=1 from ot_private.quota_review where employee_code='00000007'));
set local role authenticated;
select pg_temp.blocked($q$select ot_decide_approval_requests(qa_project(2),2026,12,
  array[(ot_list_approval_requests(qa_project(2),2026,12)->0->>'id')::bigint],true,null)$q$);
reset role;
update ot_private.daily_caps set minutes=120 where work_day='2026-12-01';
set local role authenticated;
select qa_require(ot_decide_approval_requests(qa_project(2),2026,12,
  array[(ot_list_approval_requests(qa_project(2),2026,12)->0->>'id')::bigint],true,null)=1);
select qa_actor(7);
select qa_require(qa_save(2,7,'2026-12-01',20)->'usage' @> '[{"saved":60,"pending":20}]');
select pg_temp.blocked($q$select qa_save(1,7,'2026-12-01',61)$q$);
select qa_require(qa_save(1,7,'2026-12-01',30) is not null);
select qa_require(qa_save(2,7,'2026-12-01',90) is not null);
select qa_actor(1);
select qa_require(ot_decide_approval_requests(qa_project(2),2026,12,
  array[(select (r->>'id')::bigint from jsonb_array_elements(ot_list_approval_requests(qa_project(2),2026,12)) r
    where r->>'state'='pending')],false,'Return')=1);
select qa_actor(7);
select qa_require(qa_save(1,7,'2026-12-01',60) is not null);

-- A former member still consumes quota but sees no project identifier.
reset role;
update public.ot_project_members set active=false where project_id=qa_project(2) and user_id=auth.uid();
set local role authenticated;
select qa_require(ot_my_entry_period(qa_project(1),2026,12)->'usage' @> '[{"project":null,"saved":60}]');
select pg_temp.blocked($q$select qa_save(1,7,'2026-12-01',61)$q$);
select qa_actor(1);
select qa_require(ot_submit_entries(qa_project(1),2027,1,2,0,false,true,jsonb_build_array(qa_row(8,'2027-01-04',120)))=1);
select pg_temp.blocked($q$select ot_submit_entries(qa_project(2),2027,1,2,0,false,true,
  jsonb_build_array(qa_row(9,'2027-01-04',60),qa_row(8,'2027-01-04',1)))$q$);
select qa_require(not exists(select from public.ot_entries where active and employee_code='00000009'));
reset role;
update public.ot_period_calendars set limit_minutes=jsonb_set(limit_minutes,'{0}','40')
 where project_id=qa_project(2) and year=2026;
set local role authenticated;
select qa_actor(9);
select pg_temp.blocked($q$select qa_save(2,9,'2026-12-01',41)$q$,'OT_DAILY_LIMIT');
select qa_require(qa_save(2,9,'2026-12-01',40) is not null);
select qa_require(qa_save(1,9,'2026-12-01',80) is not null);
select qa_actor(1);
select ot_set_month_caps(2026,12,ot_month_caps(2026,12),jsonb_set(ot_month_caps(2026,12),'{1}','95'));
select qa_require(ot_month_caps(2026,12)->>1='95');
select pg_temp.blocked($q$select ot_set_month_caps(2026,12,'[]',ot_month_caps(2026,12))$q$,'40001');
select pg_temp.blocked($q$select ot_set_month_caps(2026,12,ot_month_caps(2026,12),
  jsonb_set(ot_month_caps(2026,12),'{1}','1441'))$q$,'OT_LIMITS_INVALID');
rollback;
