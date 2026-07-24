create table if not exists gemastik_model_waiters (
  owner_id uuid primary key,
  workload text not null check (workload in ('query','ingestion','evaluation')),
  expires_at timestamptz not null
);

create table if not exists gemastik_model_leases (
  owner_id uuid primary key,
  workload text not null check (workload in ('query','ingestion','evaluation')),
  expires_at timestamptz not null
);

revoke all on gemastik_model_waiters, gemastik_model_leases from public;

create or replace function gemastik_try_claim_model_lease(
  p_owner_id uuid,
  p_workload text,
  p_ttl_seconds int default 30
) returns boolean as $$
declare
  v_now timestamptz := now();
begin
  perform pg_advisory_xact_lock(734221);

  delete from gemastik_model_waiters where expires_at <= v_now;
  delete from gemastik_model_leases where expires_at <= v_now;

  if p_workload in ('evaluation', 'ingestion') then
    if exists (select 1 from gemastik_model_waiters where workload = 'query')
      or exists (select 1 from gemastik_model_leases where workload in ('query', 'evaluation')) then
      return false;
    end if;
  elsif p_workload = 'query' then
    if exists (select 1 from gemastik_model_leases where workload = 'evaluation')
      and not exists (select 1 from gemastik_model_leases where workload = 'query' and owner_id = p_owner_id) then
      return false;
    end if;
    if (select count(*) from gemastik_model_leases where workload = 'query') >= 5 then
      return false;
    end if;
  end if;

  insert into gemastik_model_leases (owner_id, workload, expires_at)
  values (p_owner_id, p_workload, v_now + (p_ttl_seconds || ' seconds')::interval)
  on conflict (owner_id) do update set
    workload = excluded.workload,
    expires_at = excluded.expires_at;

  delete from gemastik_model_waiters where owner_id = p_owner_id;

  return true;
end;
$$ language plpgsql;

create or replace function gemastik_renew_model_lease(
  p_owner_id uuid,
  p_ttl_seconds int default 30
) returns boolean as $$
begin
  update gemastik_model_leases
  set expires_at = now() + (p_ttl_seconds || ' seconds')::interval
  where owner_id = p_owner_id;
  return found;
end;
$$ language plpgsql;
