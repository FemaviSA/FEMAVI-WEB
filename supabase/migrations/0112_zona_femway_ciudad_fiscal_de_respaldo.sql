-- Zonas de FemWay: si la ciudad de entrega viene vacía o sin letras, la zona
-- sale de la ciudad fiscal.
--
-- Pasó el 10/12/2026 con el pedido 218440 (UHARA S.A., cliente 50096): entrega
-- "Entrega Vendedor" con ciudad ".", y la fiscal en V. Ballester. Como la zona
-- salía solo de la ciudad de entrega, quedó vacía en el pedido y en la ficha.
--
-- Se usa la fiscal solo cuando la de entrega no tiene ni una letra ("." o "-"):
-- si tiene algo escrito, manda la de entrega como siempre.

create or replace function public.femway_zona_pedido()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v text;
  v_ciudad text := case when coalesce(new.ship_city, '') ~ '[A-Za-zÁÉÍÓÚÑáéíóúñ]' then new.ship_city else new.bill_city end;
begin
  if new.proyecto is distinct from 'femway' then return new; end if;
  if tg_op = 'INSERT'
     or new.ship_city is distinct from old.ship_city
     or new.bill_city is distinct from old.bill_city then
    v := public.femway_zona_de(v_ciudad);
    if v is not null then
      new.zone := v;
    elsif new.zone is not null and not exists (select 1 from public.femway_zonas where codigo = btrim(new.zone)) then
      new.zone := null;
    end if;
  end if;
  return new;
end;
$fn$;
revoke all on function public.femway_zona_pedido() from public, anon, authenticated;

drop trigger if exists femway_zona_pedido on public.orders;
create trigger femway_zona_pedido
  before insert or update of ship_city, bill_city on public.orders
  for each row execute function public.femway_zona_pedido();

create or replace function public.femway_zona_cliente()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v text;
  v_ciudad text := case when coalesce(new.entrega_localidad, '') ~ '[A-Za-zÁÉÍÓÚÑáéíóúñ]' then new.entrega_localidad else new.localidad end;
begin
  if tg_op = 'INSERT'
     or new.entrega_localidad is distinct from old.entrega_localidad
     or new.localidad is distinct from old.localidad then
    v := public.femway_zona_de(v_ciudad);
    if v is not null then
      new.zona := v;
    elsif new.zona is not null and not exists (select 1 from public.femway_zonas where codigo = btrim(new.zona)) then
      new.zona := null;
    end if;
  end if;
  return new;
end;
$fn$;
revoke all on function public.femway_zona_cliente() from public, anon, authenticated;

-- Lo ya cargado: solo los que hoy no tienen zona y la de entrega no tiene letras.
update public.orders
   set zone = public.femway_zona_de(bill_city)
 where proyecto = 'femway' and zone is null
   and coalesce(ship_city, '') !~ '[A-Za-zÁÉÍÓÚÑáéíóúñ]'
   and public.femway_zona_de(bill_city) is not null;

update public.femway_clientes
   set zona = public.femway_zona_de(localidad)
 where zona is null
   and coalesce(entrega_localidad, '') !~ '[A-Za-zÁÉÍÓÚÑáéíóúñ]'
   and public.femway_zona_de(localidad) is not null;
