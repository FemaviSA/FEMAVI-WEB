-- Cierre de mes de la factura interna FEMAVI -> FemWay (Santiago, 30/12/2026).
--
-- El problema: una devolución entra muchas veces al mes siguiente, cuando a
-- FemWay ya se le pasó el número. Un mes cerrado no puede moverse.
--
-- Cómo funciona:
--  * Cerrar un mes guarda su total, su detalle y cada renglón cobrado.
--  * Lo que aparece después va al mes abierto, como "ajuste de meses
--    anteriores": la devolución de algo ya cobrado (en el mes de la NC), el
--    comprobante que entró tarde, el anulado o corregido después del cierre
--    (estos, en el mes abierto más viejo).
--  * La devolución se descuenta al costo con que se cobró, no al de la lista
--    que rija cuando vuelve.
--  * Se cierra en orden (el abierto más viejo) y se reabre solo el último
--    cerrado. Las dos cosas las hace solo Santiago y quedan en el registro.
--  * Si los ajustes superan lo que salió, el saldo a favor de FemWay pasa al
--    mes siguiente.
--
-- Mientras no haya ningún mes cerrado los números son los de antes: el control
-- del final cancela la migración si no es así.

create temp table fi_antes on commit drop as select null::date as mes, null::jsonb as datos where false;
select set_config('request.jwt.claims', '{"email":"santiago@femavi.com.ar"}', true);
insert into fi_antes
select m, public.admin_factura_interna(m) from unnest(public.admin_factura_interna_meses()) m;

-- ── Tablas ─────────────────────────────────────────────────────────────────

create table public.factura_interna_cierres (
  mes         date primary key check (mes = date_trunc('month', mes)::date),
  neto        numeric not null,          -- con ajustes y saldo; negativo = a favor de FemWay
  datos       jsonb not null,            -- la factura tal como se cerró
  cerrado_at  timestamptz not null default now(),
  cerrado_por text not null
);
create table public.factura_interna_cierre_comprobantes (
  mes     date not null references public.factura_interna_cierres (mes) on delete cascade,
  clave   text not null,
  pedido  integer,
  clase   text not null,
  fecha   date,
  primary key (mes, clave)
);
create index on public.factura_interna_cierre_comprobantes (clave);
create index on public.factura_interna_cierre_comprobantes (pedido);
create table public.factura_interna_cierre_renglones (
  id       bigint generated always as identity primary key,
  mes      date not null references public.factura_interna_cierres (mes) on delete cascade,
  clave    text not null,
  pedido   integer,
  articulo text not null,
  producto text,
  kg       numeric not null,             -- con signo
  costo    numeric not null
);
create index on public.factura_interna_cierre_renglones (clave);
create index on public.factura_interna_cierre_renglones (pedido, articulo);
create table public.factura_interna_registro (
  id     bigint generated always as identity primary key,
  mes    date not null,
  accion text not null check (accion in ('cerrar', 'reabrir')),
  neto   numeric not null,
  datos  jsonb not null,
  hecho_at  timestamptz not null default now(),
  hecho_por text not null
);

alter table public.factura_interna_cierres enable row level security;
alter table public.factura_interna_cierre_comprobantes enable row level security;
alter table public.factura_interna_cierre_renglones enable row level security;
alter table public.factura_interna_registro enable row level security;
revoke all on table public.factura_interna_cierres, public.factura_interna_cierre_comprobantes,
  public.factura_interna_cierre_renglones, public.factura_interna_registro from public, anon, authenticated;

-- ── Piezas internas ────────────────────────────────────────────────────────

-- El mes abierto más viejo: el que recibe lo que llega tarde.
create function public.factura_interna_mes_abierto()
returns date language sql stable set search_path to 'public', 'pg_temp'
as $$
  select coalesce((max(mes) + interval '1 month')::date, date '2026-10-01') from public.factura_interna_cierres
$$;

-- Todos los comprobantes de FemWay con su mes. Las reglas son las de siempre
-- (0094-0109). La fecha del remito pendiente manda solo sobre la venta: una
-- nota de crédito va por su propia fecha.
create function public.factura_interna_comprobantes()
returns table (clave text, comprobante integer, pedido integer, total numeric, anulado boolean,
               fecha_anulacion date, fecha date, mes date, clase text, signo integer,
               cliente text, seller_code text)
language sql stable set search_path to 'public', 'pg_temp'
as $$
  select x.clave, x.comprobante, x.pedido, x.total, x.anulado, x.fecha_anulacion, x.f,
         greatest(date_trunc('month', x.f)::date, date '2026-10-01'),
         x.clase, x.signo, x.cliente, x.seller_code
    from (
      select c.clave, c.comprobante, c.pedido, c.total, c.anulado, c.fecha_anulacion,
             coalesce(rp.fecha, c.fecha_comprobante, c.fecha) as f,
             case when c.tipo = '9' and c.comprobante >= 100000 then 'remito'
                  when c.tipo = '9' then 'papelito'
                  else 'nota_credito' end as clase,
             case when c.tipo = '9' then 1 else -1 end as signo,
             coalesce(h.razon_social, o.company) as cliente,
             coalesce(o.seller_code, ltrim(c.vendedor, '0')) as seller_code,
             o.id as oid, c.vendedor
        from public.hist_comprobantes c
        left join public.orders o on o.order_number = c.pedido::text and o.proyecto = 'femway'
        left join public.hist_clientes h on h.codigo = c.cliente
        left join lateral (
          select r.fecha from public.hist_remitos_pendientes r
           where r.pedido = c.pedido and c.tipo = '9'
           order by (r.comprobante = c.comprobante) desc, r.fecha limit 1) rp on true
       where c.tipo in ('9','7','3','6')
    ) x
   where x.f >= date '2000-01-01'
     and (x.oid is not null
          or (x.f >= date '2026-09-01'
              and exists (select 1 from public.sellers s
                           where s.proyecto = 'femway'
                             and lpad(s.code, 3, '0') = lpad(coalesce(x.vendedor, ''), 3, '0'))))
$$;

-- Los renglones que forman la factura de un mes ABIERTO. motivo null = del
-- mes; si no, es un ajuste. Un comprobante sin renglones viene con articulo null.
create function public.factura_interna_lineas(p_mes date)
returns table (clave text, comprobante integer, pedido integer, fecha date, cliente text,
               seller_code text, clase text, motivo text, mes_origen date, fecha_entrega date,
               venta numeric, linea integer, articulo text, producto text, sin_cargo boolean,
               kg numeric, costo numeric, importe numeric, lista date)
language sql stable set search_path to 'public', 'pg_temp'
as $$
  with c as materialized (select * from public.factura_interna_comprobantes()),
  ya as materialized (
    select clave, max(mes) as mes from public.factura_interna_cierre_comprobantes group by clave
  ),
  -- Lo que todavía no se cobró nunca: lo del mes y, en el mes abierto más
  -- viejo, también lo que llegó tarde de un mes cerrado.
  nuevos as (
    select c.*, v.mes_cobrado, v.fecha_cobrada, w.mes_venta,
           case when c.clase = 'nota_credito' and v.mes_cobrado is not null then 'devolucion'
                when c.mes < p_mes and c.clase = 'nota_credito' then 'devolucion'
                when c.mes < p_mes then 'tarde' end as motivo
      from c
      -- La venta de ese pedido, si ya se cobró en un mes cerrado.
      left join lateral (
        select q.mes as mes_cobrado, q.fecha as fecha_cobrada
          from public.factura_interna_cierre_comprobantes q
         where c.clase = 'nota_credito' and q.pedido = c.pedido and q.clase <> 'nota_credito'
         order by q.mes desc limit 1) v on true
      left join lateral (
        select max(c2.mes) as mes_venta from c c2
         where c.clase = 'nota_credito' and c2.pedido = c.pedido
           and c2.clase <> 'nota_credito' and c2.mes <= c.mes) w on true
     where not c.anulado
       and not exists (select 1 from ya where ya.clave = c.clave)
       and (c.mes = p_mes or (c.mes < p_mes and p_mes = public.factura_interna_mes_abierto()))
  ),
  l_nuevos as (
    select n.clave, n.comprobante, n.pedido, n.fecha, n.cliente, n.seller_code, n.clase, n.motivo,
           case when n.motivo is not null then coalesce(n.mes_cobrado, n.mes) end as mes_origen,
           case when n.motivo is not null then n.fecha_cobrada end as fecha_entrega,
           n.signo * n.total as venta, r.linea, r.articulo,
           coalesce(k.producto, a.descripcion, r.articulo) as producto,
           r.precio = 0 as sin_cargo, n.signo * r.kilos as kg,
           -- La devolución va al costo con que se cobró; si esa venta no se
           -- cerró todavía, al de la lista del mes de la venta.
           coalesce(cob.costo, kv.costo, k.costo) as costo,
           public.lista_quimwey_de(n.mes) as lista
      from nuevos n
      left join public.hist_renglones r on r.clave = n.clave and r.kilos > 0
      left join public.hist_articulos a on a.codigo = r.articulo
      left join public.costos_quimwey k on k.desde = public.lista_quimwey_de(n.mes) and k.articulo = r.articulo
      left join public.costos_quimwey kv on kv.desde = public.lista_quimwey_de(n.mes_venta) and kv.articulo = r.articulo
      left join lateral (
        select q.costo from public.factura_interna_cierre_renglones q
         where n.clase = 'nota_credito' and q.pedido = n.pedido and q.articulo = r.articulo and q.kg > 0
         order by q.mes desc, q.id limit 1) cob on true
  ),
  -- Lo que ya se cobró y después cambió en el sistema viejo (se anuló o se
  -- corrigió): va la diferencia. Si el comprobante está sin renglones no se
  -- toca, puede ser una sincronización a medias.
  cobrado as (
    select q.clave, q.articulo, max(q.producto) as producto, sum(q.kg) as kg, max(q.costo) as costo
      from public.factura_interna_cierre_renglones q group by 1, 2
  ),
  actual as (
    select c.clave, r.articulo, sum(c.signo * r.kilos) as kg
      from c join ya on ya.clave = c.clave
      join public.hist_renglones r on r.clave = c.clave and r.kilos > 0
     where not c.anulado group by 1, 2
  ),
  dif as (
    select coalesce(b.clave, t.clave) as clave, coalesce(b.articulo, t.articulo) as articulo,
           b.producto, b.costo, coalesce(t.kg, 0) - coalesce(b.kg, 0) as kg
      from cobrado b full join actual t on t.clave = b.clave and t.articulo = b.articulo
  ),
  l_dif as (
    select c.clave, c.comprobante, c.pedido,
           case when c.anulado then coalesce(c.fecha_anulacion, c.fecha) else c.fecha end as fecha,
           c.cliente, c.seller_code, c.clase,
           case when c.anulado then 'anulado' else 'corregido' end as motivo,
           ya.mes as mes_origen, c.fecha as fecha_entrega,
           case when c.anulado then -c.signo * c.total else 0 end as venta,
           row_number() over (partition by c.clave order by d.articulo)::integer as linea,
           d.articulo, coalesce(d.producto, k.producto, a.descripcion, d.articulo) as producto,
           false as sin_cargo, d.kg, coalesce(d.costo, k.costo) as costo,
           public.lista_quimwey_de(c.mes) as lista
      from dif d
      join c on c.clave = d.clave
      join ya on ya.clave = d.clave
      left join public.hist_articulos a on a.codigo = d.articulo
      left join public.costos_quimwey k on k.desde = public.lista_quimwey_de(c.mes) and k.articulo = d.articulo
     where p_mes = public.factura_interna_mes_abierto() and d.kg <> 0
       and (c.anulado or exists (select 1 from actual t where t.clave = c.clave))
  )
  select t.clave, t.comprobante, t.pedido, t.fecha, t.cliente, t.seller_code, t.clase, t.motivo,
         t.mes_origen, t.fecha_entrega, t.venta, t.linea, t.articulo, t.producto, t.sin_cargo,
         t.kg, t.costo, t.kg * t.costo, t.lista
    from (select * from l_nuevos union all select * from l_dif) t
$$;

-- ── La factura ─────────────────────────────────────────────────────────────

create or replace function public.admin_factura_interna(p_mes date)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_mes     date := greatest(date_trunc('month', coalesce(p_mes, current_date))::date, date '2026-10-01');
  v_desde   date;
  v_hasta   date;
  v_res     jsonb;
  v_lista   date;
  v_abierto date := public.factura_interna_mes_abierto();
  v_santi   boolean := lower(coalesce(auth.jwt() ->> 'email', '')) = 'santiago@femavi.com.ar';
  v_saldo   numeric;
  v_neto    numeric;
begin
  if not public.is_admin() or coalesce(public.admin_proyecto(), 'femway') <> 'femway' then
    raise exception 'no autorizado';
  end if;

  -- Un mes cerrado sale siempre de lo que se guardó al cerrarlo.
  select c.datos || jsonb_build_object(
           'cierre', jsonb_build_object('cerrado_at', c.cerrado_at,
              'cerrado_por', coalesce((select a.nombre from public.admin_emails a where lower(a.email) = c.cerrado_por), c.cerrado_por)),
           'puede_cerrar', false,
           'puede_reabrir', v_santi and v_mes = (v_abierto - interval '1 month')::date)
    into v_res from public.factura_interna_cierres c where c.mes = v_mes;
  if found then return v_res; end if;

  v_desde := case when v_mes = date '2026-10-01' then date '2000-01-01' else v_mes end;
  v_hasta := (v_mes + interval '1 month - 1 day')::date;
  -- La lista de Quimwey que rige el mes (0107).
  v_lista := public.lista_quimwey_de(v_mes);
  -- Si el mes anterior cerró a favor de FemWay, ese saldo se descuenta acá.
  v_saldo := coalesce((select least(neto, 0) from public.factura_interna_cierres
                        where mes = (v_mes - interval '1 month')::date), 0);

  with lin as materialized (select * from public.factura_interna_lineas(v_mes)),
  ren as (select * from lin where articulo is not null),
  comp as (select clave, max(fecha) as fecha, max(clase) as clase, max(motivo) as motivo, max(venta) as venta
             from lin group by clave)
  select jsonb_build_object(
    'mes', v_mes,
    'nombre', public.nombre_de_mes(v_mes),
    'desde', v_desde,
    'hasta', v_hasta,
    'lista', (select jsonb_build_object('desde', l.desde, 'nombre', l.nombre)
                from public.listas_quimwey l where l.desde = v_lista),
    'ultimo_comprobante', (select max(fecha) from comp where motivo is null),
    'anulados', (select coalesce(jsonb_agg(jsonb_build_object(
                    'comprobante', comprobante, 'fecha', fecha, 'pedido', pedido,
                    'vendedor', seller_code, 'cliente', cliente, 'total', total,
                    'fecha_anulacion', fecha_anulacion) order by fecha), '[]'::jsonb)
                   from public.factura_interna_comprobantes() where anulado and mes = v_mes),
    -- En el mes abierto más viejo se ven también los que quedaron pendientes
    -- de meses ya cerrados: cuando se facturen entran acá.
    'sin_facturar', (select coalesce(jsonb_agg(jsonb_build_object(
                        'comprobante', rp.comprobante, 'fecha', rp.fecha, 'pedido', rp.pedido,
                        'vendedor', ltrim(rp.vendedor, '0'),
                        'cliente', coalesce(h2.razon_social, o2.company))
                        order by rp.fecha), '[]'::jsonb)
                       from public.hist_remitos_pendientes rp
                       left join public.hist_clientes h2 on h2.codigo = rp.cliente
                       left join public.orders o2 on o2.order_number = rp.pedido::text and o2.proyecto = 'femway'
                      where (rp.fecha between v_desde and v_hasta
                             or (v_mes = v_abierto and rp.fecha < v_desde
                                 and not exists (select 1 from public.factura_interna_cierre_comprobantes q
                                                  where q.pedido = rp.pedido)))
                        and not exists (select 1 from public.remitos_resueltos rr where rr.comprobante = rp.comprobante)
                        and (o2.id is not null
                             or (rp.fecha >= date '2026-09-01' or v_mes = date '2026-10-01')
                             and exists (select 1 from public.sellers s2
                                          where s2.proyecto = 'femway'
                                            and lpad(s2.code, 3, '0') = lpad(coalesce(rp.vendedor, ''), 3, '0')))),
    'totales', jsonb_build_object(
      'facturado',    coalesce((select sum(venta) from comp), 0),
      'facturado_notas_credito', coalesce((select sum(venta) from comp where clase = 'nota_credito'), 0),
      'costo',        coalesce((select sum(importe) from ren), 0),
      'remitos',      coalesce((select sum(importe) from ren where motivo is null and clase = 'remito'), 0),
      'papelitos',    coalesce((select sum(importe) from ren where motivo is null and clase = 'papelito'), 0),
      'notas_credito',coalesce((select sum(importe) from ren where motivo is null and clase = 'nota_credito'), 0),
      'ajustes',      coalesce((select sum(importe) from ren where motivo is not null), 0),
      'sin_cargo',    coalesce((select sum(importe) from ren where motivo is null and sin_cargo), 0),
      'kg',           coalesce((select sum(kg) from ren), 0),
      'comprobantes', (select count(distinct clave) from ren)
    ),
    'sin_costo', (select coalesce(jsonb_agg(jsonb_build_object(
                     'articulo', articulo, 'producto', producto, 'kg', kg, 'lista', lista) order by kg desc), '[]'::jsonb)
                    from (select articulo, lista, max(producto) as producto, sum(kg) as kg
                            from ren where costo is null group by articulo, lista) s),
    'productos', (select coalesce(jsonb_agg(jsonb_build_object(
                     'articulo', articulo, 'producto', producto, 'costo', costo,
                     'salio', salio, 'volvio', volvio, 'sin_cargo', sin_cargo, 'importe', importe)
                     order by importe desc nulls first), '[]'::jsonb)
                    from (select articulo, max(producto) as producto, max(costo) as costo,
                                 coalesce(sum(kg) filter (where kg > 0), 0) as salio,
                                 coalesce(-sum(kg) filter (where kg < 0), 0) as volvio,
                                 coalesce(sum(kg) filter (where kg > 0 and sin_cargo), 0) as sin_cargo,
                                 sum(importe) as importe
                            from ren where motivo is null group by articulo) p),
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
                               from ren where motivo is null
                              group by clave, clase, comprobante, pedido, fecha, cliente, seller_code) c),
    'ajustes', (select coalesce(jsonb_agg(jsonb_build_object(
                        'motivo', motivo, 'clase', clase, 'comprobante', comprobante, 'pedido', pedido,
                        'fecha', fecha, 'cliente', cliente, 'vendedor', seller_code,
                        'mes_origen', mes_origen, 'fecha_entrega', fecha_entrega,
                        'importe', importe, 'renglones', renglones) order by fecha, comprobante), '[]'::jsonb)
                  from (select motivo, clase, comprobante, pedido, fecha, cliente, seller_code,
                               mes_origen, fecha_entrega, sum(importe) as importe,
                               jsonb_agg(jsonb_build_object(
                                 'articulo', articulo, 'producto', producto, 'kg', kg,
                                 'costo', costo, 'importe', importe, 'sin_cargo', sin_cargo)
                                 order by linea) as renglones
                          from ren where motivo is not null
                         group by clave, motivo, clase, comprobante, pedido, fecha, cliente, seller_code,
                                  mes_origen, fecha_entrega) j)
  ) into v_res;

  v_neto := (v_res -> 'totales' ->> 'costo')::numeric + v_saldo;
  v_res := jsonb_set(v_res, '{totales}', (v_res -> 'totales') || jsonb_build_object(
    'saldo_anterior', v_saldo, 'neto', v_neto, 'a_facturar', greatest(v_neto, 0)));

  return v_res || jsonb_build_object(
    'cierre', null,
    'puede_cerrar', v_santi and v_mes = v_abierto
      and v_mes <= date_trunc('month', now() at time zone 'America/Argentina/Buenos_Aires')::date,
    'puede_reabrir', false);
end;
$function$;

-- ── Cerrar y reabrir ───────────────────────────────────────────────────────

-- p_neto es el número que se estaba viendo: si entre medio entró algo, no
-- cierra con otro distinto del que se confirmó.
create function public.admin_cerrar_factura_interna(p_mes date, p_neto numeric)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_datos jsonb;
  v_neto  numeric;
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if not public.is_admin() or v_email <> 'santiago@femavi.com.ar' then
    raise exception 'Solo Santiago puede cerrar un mes';
  end if;
  perform pg_advisory_xact_lock(hashtext('factura_interna_cierre'));
  if p_mes is distinct from public.factura_interna_mes_abierto() then
    raise exception 'Primero hay que cerrar %', public.nombre_de_mes(public.factura_interna_mes_abierto());
  end if;
  if p_mes > (now() at time zone 'America/Argentina/Buenos_Aires')::date then
    raise exception 'Ese mes todavía no empezó';
  end if;

  v_datos := public.admin_factura_interna(p_mes);
  if jsonb_array_length(v_datos -> 'sin_costo') > 0 then
    raise exception 'Hay artículos sin costo: cargalos antes de cerrar';
  end if;
  v_neto := (v_datos -> 'totales' ->> 'neto')::numeric;
  if p_neto is null or abs(v_neto - p_neto) >= 0.01 then
    raise exception 'El total cambió mientras lo mirabas: actualizá la pantalla y revisalo';
  end if;
  v_datos := v_datos - 'cierre' - 'puede_cerrar' - 'puede_reabrir';

  create temp table fi_cierre on commit drop as select * from public.factura_interna_lineas(p_mes);

  insert into public.factura_interna_cierres (mes, neto, datos, cerrado_por) values (p_mes, v_neto, v_datos, v_email);
  insert into public.factura_interna_cierre_comprobantes (mes, clave, pedido, clase, fecha)
  select p_mes, clave, max(pedido), max(clase), max(coalesce(case when motivo in ('anulado','corregido') then fecha_entrega end, fecha))
    from fi_cierre group by clave;
  insert into public.factura_interna_cierre_renglones (mes, clave, pedido, articulo, producto, kg, costo)
  select p_mes, clave, pedido, articulo, producto, kg, costo from fi_cierre where articulo is not null
   order by clave, linea;
  insert into public.factura_interna_registro (mes, accion, neto, datos, hecho_por)
  values (p_mes, 'cerrar', v_neto, v_datos, v_email);
  drop table fi_cierre;
end;
$function$;

create function public.admin_reabrir_factura_interna(p_mes date)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if not public.is_admin() or v_email <> 'santiago@femavi.com.ar' then
    raise exception 'Solo Santiago puede reabrir un mes';
  end if;
  perform pg_advisory_xact_lock(hashtext('factura_interna_cierre'));
  if p_mes is distinct from (select max(mes) from public.factura_interna_cierres) then
    raise exception 'Solo se puede reabrir el último mes cerrado';
  end if;
  insert into public.factura_interna_registro (mes, accion, neto, datos, hecho_por)
  select mes, 'reabrir', neto, datos, v_email from public.factura_interna_cierres where mes = p_mes;
  delete from public.factura_interna_cierres where mes = p_mes;
end;
$function$;

revoke all on function public.factura_interna_mes_abierto() from public, anon, authenticated;
revoke all on function public.factura_interna_comprobantes() from public, anon, authenticated;
revoke all on function public.factura_interna_lineas(date) from public, anon, authenticated;
revoke all on function public.admin_cerrar_factura_interna(date, numeric) from public, anon, authenticated;
revoke all on function public.admin_reabrir_factura_interna(date) from public, anon, authenticated;
grant execute on function public.admin_cerrar_factura_interna(date, numeric) to authenticated;
grant execute on function public.admin_reabrir_factura_interna(date) to authenticated;

-- ── Control: sin meses cerrados, todo da igual que antes ───────────────────
do $$
declare
  r record;
  v jsonb;
begin
  for r in select * from fi_antes loop
    v := public.admin_factura_interna(r.mes);
    if not (v @> r.datos) then
      raise exception 'el mes % cambió: antes %, ahora %', r.mes, r.datos -> 'totales', v -> 'totales';
    end if;
  end loop;
end $$;
