alter table public.subscription_invoices
  add column details text check (
    details is null or char_length(btrim(details)) between 1 and 500
  );
