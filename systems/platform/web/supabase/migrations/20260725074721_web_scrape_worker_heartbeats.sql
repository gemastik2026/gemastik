create table public.web_scrape_workers (
  worker_id text primary key check (char_length(worker_id) between 1 and 256),
  last_heartbeat_at timestamptz not null default now()
);

create index web_scrape_workers_latest_heartbeat_idx
  on public.web_scrape_workers (last_heartbeat_at desc);

alter table public.web_scrape_workers enable row level security;
revoke all on table public.web_scrape_workers from anon, authenticated;
grant select, insert, update on table public.web_scrape_workers to service_role;
