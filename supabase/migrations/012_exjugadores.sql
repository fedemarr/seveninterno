-- Adult category requested by the organizer; retain stable existing category IDs.
insert into public.categories(name,min_age,max_age,minor,registration_fee)
values('Exjugadores',18,90,false,20000) on conflict(name) do nothing;
update public.competitions c set category_ids=array_append(c.category_ids,x.id),version=c.version+1
from public.categories x,public.events e
where x.name='Exjugadores' and e.id=c.event_id and e.active and c.name='Seven Interno' and not x.id=any(c.category_ids);

-- Reclassification at the same price must preserve confirmed payments.
create or replace function public.quote_registration_fee() returns trigger language plpgsql security definer set search_path=public as $$
declare next_amount numeric;
begin
 if TG_OP='INSERT' then
  select coalesce(c.registration_fee,e.amount) into new.quoted_amount from public.categories c cross join public.events e where c.id=new.category_id and e.id=new.event_id;
 elsif new.category_id<>old.category_id then
  select coalesce(c.registration_fee,e.amount) into next_amount from public.categories c cross join public.events e where c.id=new.category_id and e.id=new.event_id;
  if old.payment_status='PAGO_CONFIRMADO' or exists(select 1 from public.payment_records where registration_id=old.id and status='PAGO_CONFIRMADO') then
   if next_amount is distinct from old.quoted_amount then raise exception 'No se puede cambiar a una categoría de distinto importe después de confirmar un pago.';end if;
   new.quoted_amount:=old.quoted_amount;
  else new.quoted_amount:=next_amount;
  end if;
 else new.quoted_amount:=old.quoted_amount;
 end if;
 return new;
end$$;
revoke all on function public.quote_registration_fee() from public,anon,authenticated;
