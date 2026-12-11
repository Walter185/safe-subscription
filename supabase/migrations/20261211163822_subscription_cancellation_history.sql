create table if not exists public.subscription_cancellation_history (
  tx_hash text primary key check (tx_hash ~ '^[a-f0-9]{64}$'),
  customer_key text not null check (customer_key ~ '^[a-f0-9]{56}$'),
  provider_key text not null check (provider_key ~ '^[a-f0-9]{56}$'),
  provider_address text not null,
  refund_lovelace bigint not null check (refund_lovelace > 0),
  cancelled_at timestamptz not null
);

create index if not exists subscription_cancellation_history_customer
  on public.subscription_cancellation_history (customer_key, cancelled_at desc);
create index if not exists subscription_cancellation_history_provider
  on public.subscription_cancellation_history (provider_key, cancelled_at desc);

alter table public.subscription_cancellation_history enable row level security;
revoke all on public.subscription_cancellation_history from public, anon, authenticated, service_role;
grant select, insert on public.subscription_cancellation_history to service_role;
