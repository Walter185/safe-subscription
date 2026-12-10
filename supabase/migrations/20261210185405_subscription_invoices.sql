create table public.subscription_invoices (
  id uuid primary key default gen_random_uuid(),
  customer_key text not null check (customer_key ~ '^[a-f0-9]{56}$'),
  provider_key text not null check (provider_key ~ '^[a-f0-9]{56}$'),
  subscription_hash text not null check (subscription_hash ~ '^[a-f0-9]{64}$'),
  subscription_index integer not null check (subscription_index between 0 and 65535),
  billing_period integer not null check (billing_period >= 0),
  period_ends_at timestamptz not null,
  description text not null check (length(btrim(description)) between 1 and 120),
  amount_lovelace bigint not null check (amount_lovelace between 1 and 9007199254740991),
  issued_at timestamptz not null default now(),
  payment_hash text unique check (payment_hash ~ '^[a-f0-9]{64}$'),
  confirmed_at timestamptz,
  check (confirmed_at is null or payment_hash is not null),
  unique (subscription_hash, subscription_index, billing_period)
);

create index subscription_invoices_customer on public.subscription_invoices (customer_key, issued_at desc);
create index subscription_invoices_provider on public.subscription_invoices (provider_key, issued_at desc);

alter table public.subscription_invoices enable row level security;
revoke all on public.subscription_invoices from public, anon, authenticated, service_role;
grant select, insert on public.subscription_invoices to service_role;
grant update (payment_hash, confirmed_at) on public.subscription_invoices to service_role;
