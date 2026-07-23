alter table public.agent_test_scenarios
  add column sort_order integer;

with ranked as (
  select id,
    row_number() over (partition by institution_id, agent_id order by created_at, id)::integer as next_sort_order
  from public.agent_test_scenarios
)
update public.agent_test_scenarios as scenario
set sort_order = ranked.next_sort_order
from ranked
where ranked.id = scenario.id;

alter table public.agent_test_scenarios
  alter column sort_order set not null,
  alter column sort_order set default 0,
  add constraint agent_test_scenarios_sort_order_check check (sort_order between 0 and 10000);

create index agent_test_scenarios_agent_sort_idx
  on public.agent_test_scenarios (institution_id, agent_id, sort_order, id);
