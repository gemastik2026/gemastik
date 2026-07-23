alter table public.sandbox_runs
  drop constraint sandbox_runs_scenario_id_institution_id_fkey,
  add constraint sandbox_runs_scenario_id_institution_id_fkey
    foreign key (scenario_id, institution_id)
    references public.agent_test_scenarios(id, institution_id)
    on delete set null (scenario_id),
  add column pending_mutation jsonb,
  add column pending_input_ciphertext bytea,
  add column pending_input_iv bytea,
  add column pending_input_tag bytea,
  add constraint sandbox_runs_pending_payload_check check (
    (
      pending_mutation is null
      and pending_input_ciphertext is null
      and pending_input_iv is null
      and pending_input_tag is null
    )
    or
    (
      jsonb_typeof(pending_mutation) = 'object'
      and pending_input_ciphertext is not null
      and pending_input_iv is not null
      and pending_input_tag is not null
    )
  );

comment on column public.sandbox_runs.pending_mutation is
  'Non-secret server confirmation metadata; canonical tool arguments are AES-256-GCM ciphertext.';
