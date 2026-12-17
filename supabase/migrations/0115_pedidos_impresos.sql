-- Pedidos aprobados: quién imprimió la planilla y cuándo (17/12/2026).
--
-- Se perdían pedidos para imprimir entre tantos mails (dos de Uraguchi, de
-- Luján, el 14/12). Ahora el panel tiene la solapa "Para imprimir": los
-- aprobados que nadie marcó como impresos. Imprimen ventas@ y Santiago.
--
-- Si la planilla vuelve a salir (el mail de ACTUALIZADO, o de un diferido que
-- ya sale), aprobado_notificado_at cambia y el pedido vuelve a la solapa: la
-- copia que tenían en la mano quedó vieja.

alter table public.orders
  add column if not exists impreso_at timestamptz,
  add column if not exists impreso_por text;

create or replace function public.pedido_impreso()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.aprobado_notificado_at is not null
     and new.aprobado_notificado_at is distinct from old.aprobado_notificado_at then
    new.impreso_at := null;
    new.impreso_por := null;
  elsif new.impreso_at is distinct from old.impreso_at then
    -- Quién lo marcó lo pone la base, no el navegador.
    new.impreso_por := case when new.impreso_at is null then null
                            else coalesce(auth.jwt() ->> 'email', new.impreso_por) end;
  end if;
  return new;
end;
$$;

revoke all on function public.pedido_impreso() from public, anon, authenticated;

drop trigger if exists pedido_impreso on public.orders;
create trigger pedido_impreso
  before update on public.orders
  for each row execute function public.pedido_impreso();

-- Lo aprobado antes de hoy se da por impreso: arranca con los de hoy.
update public.orders
   set impreso_at = coalesce(aprobado_notificado_at, status_changed_at, created_at),
       impreso_por = 'antes del control'
 where status = 'aprobado'
   and impreso_at is null
   and (aprobado_notificado_at is null
        or aprobado_notificado_at < '2026-12-17 00:00:00-03');

create index if not exists orders_para_imprimir
  on public.orders (aprobado_notificado_at)
  where status = 'aprobado' and impreso_at is null;
