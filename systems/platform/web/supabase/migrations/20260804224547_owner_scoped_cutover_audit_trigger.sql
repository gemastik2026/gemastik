-- The global Knowledge migration installs the service-role-aware audit trigger,
-- but leaves the older publication-era trigger in place. That older trigger
-- rejects every delete with IMMUTABLE_ROW, including the controlled cutover
-- audit purge. Remove only the superseded trigger before the purge runs.
drop trigger if exists audit_events_reject_mutation on public.audit_events;
