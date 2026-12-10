create table public.wallet_provider_labels (
  owner_key text not null check (owner_key ~ '^[a-f0-9]{56}$'),
  provider_address text not null check (length(provider_address) between 20 and 120),
  label text not null check (length(btrim(label)) between 1 and 60),
  primary key (owner_key, provider_address)
);

create table public.wallet_label_challenges (
  nonce text primary key check (nonce ~ '^[a-f0-9]{48}$'),
  expires_at timestamptz not null
);

create index wallet_label_challenges_expiry on public.wallet_label_challenges (expires_at);

alter table public.wallet_provider_labels enable row level security;
alter table public.wallet_label_challenges enable row level security;
revoke all on public.wallet_provider_labels, public.wallet_label_challenges from public, anon, authenticated, service_role;
grant select, insert, update on public.wallet_provider_labels to service_role;
grant insert, delete on public.wallet_label_challenges to service_role;
grant select (expires_at) on public.wallet_label_challenges to service_role;
