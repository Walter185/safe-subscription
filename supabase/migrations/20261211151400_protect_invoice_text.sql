grant update (description, details) on public.subscription_invoices to service_role;

create or replace function public.guard_subscription_invoice_text()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.description, new.details) is distinct from (old.description, old.details)
    and (old.payment_hash is not null or old.confirmed_at is not null
      or new.payment_hash is not null or new.confirmed_at is not null
      or old.period_ends_at <= clock_timestamp())
  then
    raise exception 'Only open invoices can be edited';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_subscription_invoice_text() from public;
drop trigger if exists guard_subscription_invoice_text on public.subscription_invoices;
create trigger guard_subscription_invoice_text
before update of description, details on public.subscription_invoices
for each row execute function public.guard_subscription_invoice_text();
