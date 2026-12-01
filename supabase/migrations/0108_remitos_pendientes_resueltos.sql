-- Remitos que el sistema viejo sigue teniendo como pendientes pero que ya
-- están resueltos: la factura interna no los muestra como "sin facturar".
--
-- INAER (pedido 218127): se facturó con la A-3-24789 el 28/10 y el remito
-- 138742 salió el 04/11. Como la factura es anterior al remito, el sistema
-- viejo nunca lo cerró. Su costo ya entra en noviembre por la factura.
-- Santiago lo dio por hecho el 01/12/2026.

create table if not exists public.remitos_resueltos (
  comprobante integer primary key,
  motivo      text not null,
  resuelto_at timestamptz not null default now(),
  resuelto_por text
);
alter table public.remitos_resueltos enable row level security;
revoke all on table public.remitos_resueltos from public, anon, authenticated;

insert into public.remitos_resueltos (comprobante, motivo, resuelto_por)
values (138742, 'INAER, pedido 218127: facturado con la A-3-24789 antes del remito', 'santiago@femavi.com.ar')
on conflict (comprobante) do nothing;

-- Mismo admin_factura_interna de la 0107, con el aviso de "sin facturar"
-- salteando los remitos resueltos.
do $$
declare
  v_def text := pg_get_functiondef('public.admin_factura_interna(date)'::regprocedure);
  v_viejo text := 'where rp.fecha between v_desde and v_hasta';
  v_nuevo text := 'where rp.fecha between v_desde and v_hasta
                        and not exists (select 1 from public.remitos_resueltos rr where rr.comprobante = rp.comprobante)';
begin
  if position('remitos_resueltos' in v_def) > 0 then return; end if;
  if position(v_viejo in v_def) = 0 then raise exception 'no encontré el filtro de sin_facturar'; end if;
  execute replace(v_def, v_viejo, v_nuevo);
end $$;
