-- Apply before deploying the v2.0 refund history backend.
-- Existing records keep their legacy classification until verified again on-chain.
alter table public.subscription_cancellation_history
  add column if not exists closed_state text not null default 'Cancelled'
  check (closed_state in ('Completed', 'Expired', 'Cancelled'));
-- Verified server-side history sync can refresh existing records. RLS remains enabled.
grant update on public.subscription_cancellation_history to service_role;
