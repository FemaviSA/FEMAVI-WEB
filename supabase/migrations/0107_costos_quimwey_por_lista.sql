-- Los costos de Quimwey pasan a tener lista con fecha de vigencia.
--
-- Hasta ahora había un solo costo por artículo, sin fecha: al cargar la lista
-- nueva se recalculaba también octubre, que ya estaba cerrado. Ahora cada
-- lista vale desde su fecha hasta que llega la siguiente, y cada mes usa la
-- última que haya arrancado hasta el día 1 de ese mes.
--
-- Regla de Santiago (01/12/2026): cada lista REEMPLAZA ENTERA a la anterior.
-- Un artículo que no está en la lista nueva queda sin costo desde esa fecha,
-- aunque antes tuviera uno (también los cargados a mano). Así, si se vuelve a
-- vender, la factura avisa "sin costo" en vez de usar un costo viejo en
-- silencio. Los meses anteriores no cambian.

create table if not exists public.listas_quimwey (
  desde       date primary key check (desde = date_trunc('month', desde)::date),
  nombre      text not null,
  cargada_at  timestamptz not null default now(),
  cargada_por text
);
alter table public.listas_quimwey enable row level security;
revoke all on table public.listas_quimwey from public, anon, authenticated;

insert into public.listas_quimwey (desde, nombre, cargada_por) values
  ('2026-09-01', 'Quimwey 09-2026', 'santiago@femavi.com.ar'),
  ('2026-11-01', 'Quimwey 11-2026', 'santiago@femavi.com.ar')
on conflict (desde) do nothing;

-- Lo que había queda como la lista de septiembre (rige septiembre y octubre).
alter table public.costos_quimwey add column if not exists desde date;
update public.costos_quimwey set desde = '2026-09-01' where desde is null;
alter table public.costos_quimwey alter column desde set not null;
alter table public.costos_quimwey drop constraint if exists costos_quimwey_pkey;
alter table public.costos_quimwey add primary key (desde, articulo);
alter table public.costos_quimwey
  add constraint costos_quimwey_lista_fk foreign key (desde) references public.listas_quimwey (desde);

-- Lista de Quimwey 11-2026, rige desde el 01/11/2026. Artículos que FemWay
-- vendió hasta noviembre y que están en la lista (hojas "lista femavi" y
-- "lista daurange"). Quedan SIN costo, a propósito: los cargados a mano que
-- no están en la lista (Top Wash, Ultra Skin pasta, Cold Fem Blue, Grasa
-- EP470 aluminica, Crema citrica C/A, Desinfectante AE, Dexssil Sinsil,
-- Dispenser de pared, Dosificador c/Ultra Skin, Antisol) y los aerosoles.
insert into public.costos_quimwey (desde, articulo, producto, costo, nota, actualizado_por)
select '2026-11-01', v.articulo, coalesce(a.descripcion, v.articulo), v.costo, v.nota, 'santiago@femavi.com.ar'
  from (values
    ('01155', 2900::numeric, 'BRIPEL ANTIADHERENTE / ANSOL'),
    ('01138', 23000, 'BARRICA 60 LTS C/ZUNCHO'),
    ('08049', 6220, 'BIDON 20 LTS, precio por bidón'),
    ('01061', 2500, null),
    ('05002', 16500, null),
    ('08036', 3180, 'lista daurange'),
    ('08091', 2400, 'CERISETTE Marina, lista daurange'),
    ('01006', 7950, null),
    ('01108', 6900, null),
    ('01199', 6900, null),
    ('04002', 8750, 'COLD FEM B.E.'),
    ('04003', 7250, null),
    ('04005', 5650, null),
    ('01083', 19200, null),
    ('09075', 3900, 'DESENGRASANTE P/ALUMINIO (POLVO)'),
    ('01311', 2750, null),
    ('01012', 5900, null),
    ('01013', 5900, 'es el DIEL FEM común de la lista'),
    ('01816', 11400, 'DIEL SEC / DIEL FEM E'),
    ('01015', 6000, null),
    ('01064', 700, null),
    ('02004', 2000, null),
    ('01016', 2100, 'EFE D JET (VERDE)'),
    ('01017', 2300, null),
    ('05100', 9400, 'E.F.214'),
    ('08534', 5400, 'lista daurange'),
    ('01018', 6530, null),
    ('01004', 9050, null),
    ('01022', 3750, 'FIN GRASS PLUS'),
    ('01026', 4750, 'FOS FEM 10 (Verde)'),
    ('01144', 4250, null),
    ('01053', 3450, null),
    ('01027', 5200, null),
    ('08011', 5000, 'lista daurange'),
    ('01180', 2000, 'igual que L-S-9 NF'),
    ('01181', 2000, null),
    ('08043', 4700, 'lista daurange'),
    ('01035', 3600, 'LINDESS FRAG. VARIAS'),
    ('01038', 3600, 'LINDESS FRAG. VARIAS'),
    ('03007', 7850, null),
    ('04012', 12700, 'LUBRI STAMP 1'),
    ('09068', 2750, 'lista daurange'),
    ('09067', 3350, 'lista daurange'),
    ('01746', 2900, 'PINTA FACIL (EX FOS FEM ALT)'),
    ('01063', 1500, null),
    ('01048', 4100, null),
    ('08070', 2850, 'lista daurange'),
    ('08053', 3850, 'lista daurange'),
    ('08500', 6000, 'REVIVIDOR INTERIOR NF, lista daurange'),
    ('01143', 7100, 'S E 10'),
    ('08022', 3300, 'lista daurange'),
    ('08574', 2250, 'SHAMPOO Para Autos E, lista daurange'),
    ('09060', 2700, 'SKIN PINT (CREMA LAVAMANOS CON ABRASIVO)'),
    ('01489', 2700, 'SKIN PINT (CREMA LAVAMANOS CON ABRASIVO)'),
    ('01056', 4100, null),
    ('01840', 2500, null),
    ('04007', 10500, null),
    ('01065', 5000, null),
    ('01599', 2850, null),
    ('03014', 14100, 'W U 20'),
    ('01691', 1700, 'ABSORB M (EN BARRICA)'),
    ('04097', 11200, 'ANTIESPUMANTE P/ ACEITE'),
    ('05020', 13200, 'LUBREX S/MoS2')
  ) as v(articulo, costo, nota)
  left join public.hist_articulos a on a.codigo = v.articulo
on conflict (desde, articulo) do nothing;

-- La lista que rige un mes.
create or replace function public.lista_quimwey_de(p_mes date)
returns date
language sql stable
set search_path to 'public', 'pg_temp'
as $$
  select max(desde) from public.listas_quimwey
   where desde <= date_trunc('month', p_mes)::date
$$;
revoke all on function public.lista_quimwey_de(date) from public, anon, authenticated;

-- Guardar un costo: va a la lista que rige el mes que se está mirando.
drop function if exists public.admin_guardar_costo_quimwey(text, numeric);
create or replace function public.admin_guardar_costo_quimwey(p_articulo text, p_costo numeric, p_mes date default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_lista date := public.lista_quimwey_de(coalesce(p_mes, current_date));
begin
  if not public.is_admin() or public.admin_proyecto() is not null then
    raise exception 'no autorizado';
  end if;
  if p_costo is not null and p_costo < 0 then raise exception 'costo invalido'; end if;
  if v_lista is null then raise exception 'no hay lista de Quimwey para ese mes'; end if;

  insert into public.costos_quimwey (desde, articulo, producto, costo, actualizado_at, actualizado_por)
  values (v_lista, p_articulo,
          coalesce((select descripcion from public.hist_articulos where codigo = p_articulo), p_articulo),
          p_costo, now(), auth.jwt() ->> 'email')
  on conflict (desde, articulo) do update
     set costo = excluded.costo, actualizado_at = now(), actualizado_por = excluded.actualizado_por;
end;
$function$;
revoke all on function public.admin_guardar_costo_quimwey(text, numeric, date) from public, anon, authenticated;
grant execute on function public.admin_guardar_costo_quimwey(text, numeric, date) to authenticated;

-- La factura interna toma el costo de la lista que rige el mes. El resto,
-- igual que en la 0102.
create or replace function public.admin_factura_interna(p_mes date)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_mes   date := date_trunc('month', coalesce(p_mes, current_date))::date;
  v_desde date;
  v_hasta date;
  v_res   jsonb;
  v_lista date;
begin
  if not public.is_admin() or coalesce(public.admin_proyecto(), 'femway') <> 'femway' then
    raise exception 'no autorizado';
  end if;

  v_desde := case when v_mes <= date '2026-10-01' then date '2000-01-01' else v_mes end;
  v_hasta := (v_mes + interval '1 month - 1 day')::date;
  -- La lista de Quimwey que rige el mes (0107).
  v_lista := public.lista_quimwey_de(v_mes);

  with todo as (
    select c.clave, c.comprobante, c.pedido, c.total, c.anulado, c.fecha_anulacion,
           coalesce(rp.fecha, c.fecha_comprobante, c.fecha) as fecha,
           case when c.tipo = '9' and c.comprobante >= 100000 then 'remito'
                when c.tipo = '9' then 'papelito'
                else 'nota_credito' end as clase,
           case when c.tipo = '9' then 1 else -1 end as signo,
           coalesce(h.razon_social, o.company) as cliente,
           coalesce(o.seller_code, ltrim(c.vendedor, '0')) as seller_code
      from public.hist_comprobantes c
      left join public.orders o on o.order_number = c.pedido::text and o.proyecto = 'femway'
      left join public.hist_clientes h on h.codigo = c.cliente
      -- El remito de ese pedido, si todavía no se facturó: su fecha manda.
      left join public.hist_remitos_pendientes rp on rp.pedido = c.pedido
     where c.tipo in ('9','7','3')
       -- De FemWay por el pedido de la web, o por el código de vendedor.
       and (o.id is not null
            or (coalesce(rp.fecha, c.fecha_comprobante, c.fecha) >= date '2026-09-01'
                and exists (select 1 from public.sellers s
                             where s.proyecto = 'femway'
                               and lpad(s.code, 3, '0') = lpad(coalesce(c.vendedor, ''), 3, '0'))))
       and coalesce(rp.fecha, c.fecha_comprobante, c.fecha) between v_desde and v_hasta
  ),
  -- Un comprobante anulado en el sistema viejo no es una venta: no entra en
  -- ningún total. Se muestra aparte para que no desaparezca en silencio.
  comp as (select * from todo where not anulado),
  ren as (
    select comp.*, r.linea, r.articulo,
           coalesce(k.producto, a.descripcion, r.articulo) as producto,
           r.kilos, r.precio = 0 as sin_cargo,
           k.costo,
           comp.signo * r.kilos as kg,
           comp.signo * r.kilos * k.costo as importe
      from comp
      join public.hist_renglones r on r.clave = comp.clave
      left join public.costos_quimwey k on k.desde = v_lista and k.articulo = r.articulo
      left join public.hist_articulos a on a.codigo = r.articulo
     where r.kilos > 0
  )
  select jsonb_build_object(
    'mes', v_mes,
    'nombre', public.nombre_de_mes(v_mes),
    'desde', v_desde,
    'hasta', v_hasta,
    'lista', (select jsonb_build_object('desde', l.desde, 'nombre', l.nombre)
                from public.listas_quimwey l where l.desde = v_lista),
    'ultimo_comprobante', (select max(fecha) from comp),
    'anulados', (select coalesce(jsonb_agg(jsonb_build_object(
                    'comprobante', comprobante, 'fecha', fecha, 'pedido', pedido,
                    'vendedor', seller_code, 'cliente', cliente, 'total', total,
                    'fecha_anulacion', fecha_anulacion) order by fecha), '[]'::jsonb)
                   from todo where anulado),
    'sin_facturar', (select coalesce(jsonb_agg(jsonb_build_object(
                        'comprobante', rp.comprobante, 'fecha', rp.fecha, 'pedido', rp.pedido,
                        'vendedor', ltrim(rp.vendedor, '0'),
                        'cliente', coalesce(h2.razon_social, o2.company))
                        order by rp.fecha), '[]'::jsonb)
                       from public.hist_remitos_pendientes rp
                       left join public.hist_clientes h2 on h2.codigo = rp.cliente
                       left join public.orders o2 on o2.order_number = rp.pedido::text and o2.proyecto = 'femway'
                      where rp.fecha between v_desde and v_hasta
                        and (o2.id is not null
                             or exists (select 1 from public.sellers s2
                                         where s2.proyecto = 'femway'
                                           and lpad(s2.code, 3, '0') = lpad(coalesce(rp.vendedor, ''), 3, '0')))),
    'totales', jsonb_build_object(
      'facturado',    coalesce((select sum(signo * total) from comp), 0),
      'facturado_notas_credito', coalesce((select sum(signo * total) from comp where clase = 'nota_credito'), 0),
      'costo',        coalesce((select sum(importe) from ren), 0),
      'remitos',      coalesce((select sum(importe) from ren where clase = 'remito'), 0),
      'papelitos',    coalesce((select sum(importe) from ren where clase = 'papelito'), 0),
      'notas_credito',coalesce((select sum(importe) from ren where clase = 'nota_credito'), 0),
      'sin_cargo',    coalesce((select sum(importe) from ren where sin_cargo), 0),
      'kg',           coalesce((select sum(kg) from ren), 0),
      'comprobantes', (select count(distinct clave) from ren)
    ),
    'sin_costo', (select coalesce(jsonb_agg(jsonb_build_object(
                     'articulo', articulo, 'producto', producto, 'kg', kg) order by kg desc), '[]'::jsonb)
                    from (select articulo, max(producto) as producto, sum(kg) as kg
                            from ren where costo is null group by articulo) s),
    'productos', (select coalesce(jsonb_agg(jsonb_build_object(
                     'articulo', articulo, 'producto', producto, 'costo', costo,
                     'salio', salio, 'volvio', volvio, 'sin_cargo', sin_cargo, 'importe', importe)
                     order by importe desc nulls first), '[]'::jsonb)
                    from (select articulo, max(producto) as producto, max(costo) as costo,
                                 coalesce(sum(kilos) filter (where signo > 0), 0) as salio,
                                 coalesce(sum(kilos) filter (where signo < 0), 0) as volvio,
                                 coalesce(sum(kilos) filter (where signo > 0 and sin_cargo), 0) as sin_cargo,
                                 sum(importe) as importe
                            from ren group by articulo) p),
    'comprobantes', (select coalesce(jsonb_agg(jsonb_build_object(
                        'clase', clase, 'comprobante', comprobante, 'pedido', pedido, 'fecha', fecha,
                        'cliente', cliente, 'vendedor', seller_code, 'importe', importe,
                        'renglones', renglones) order by fecha, comprobante), '[]'::jsonb)
                       from (select clase, comprobante, pedido, fecha, cliente, seller_code,
                                    sum(importe) as importe,
                                    jsonb_agg(jsonb_build_object(
                                      'articulo', articulo, 'producto', producto, 'kg', kg,
                                      'costo', costo, 'importe', importe, 'sin_cargo', sin_cargo)
                                      order by linea) as renglones
                               from ren group by clave, clase, comprobante, pedido, fecha, cliente, seller_code) c)
  ) into v_res;

  return v_res;
end;
$function$;
