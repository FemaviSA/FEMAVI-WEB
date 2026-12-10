-- Pedidos diferidos (10/12/2026). El vendedor pasa un pedido que es para
-- mandar más adelante: lo dice en "fecha de envío" o en observaciones.
-- Administración lo lee y lo pasa a mano a "Diferido", con la fecha en que
-- sale. Nada lo mueve solo.
--
--   recibido / a confirmar / aprobado  ->  diferido  ->  aprobado (el día que sale)
--
-- Un diferido no es venta: no suma a la facturación del vendedor ni a la del
-- admin, y no tiene ciclo. El ciclo se elige recién al aprobarlo, igual que
-- cualquier pedido. Como todas las cuentas miran solo 'aprobado', alcanza con
-- que el estado sea otro.

alter table public.orders drop constraint orders_status_valido;
alter table public.orders add constraint orders_status_valido
  check (status in ('recibido', 'a_confirmar', 'aprobado', 'diferido', 'rechazado'));

-- Cuándo sale. La carga administración: el vendedor a veces la escribe en
-- "fecha de envío" (texto libre) y a veces en observaciones. Queda guardada
-- después de aprobarlo, para saber que era diferido y para la planilla.
alter table public.orders add column if not exists diferido_para date;

-- Cuándo salió el aviso a ventas@ de que un pedido ya aprobado se difirió.
alter table public.orders add column if not exists diferido_notificado_at timestamptz;

alter table public.orders drop constraint if exists orders_diferido_con_fecha;
alter table public.orders add constraint orders_diferido_con_fecha
  check (status <> 'diferido' or diferido_para is not null);

create index if not exists orders_diferido_para_idx
  on public.orders (diferido_para) where status = 'diferido';

-- Mis ventas (seller_resumen): el vendedor ve sus diferidos con el día en que
-- salen. Van aparte de las ventas y sin mirar el período elegido: no suman
-- nada ni tienen ciclo hasta que se aprueban.
create or replace function public.seller_resumen(p_token text, p_periodo text default 'ciclo'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_seller  public.sellers%rowtype;
  v_nombres text[];
  v_ciclos  jsonb;
  v_desde   date;
  v_hasta   date;
  v_res     jsonb;
  v_mes     date;
begin
  select v.* into v_seller
    from public.seller_sessions s
    join public.sellers v on v.code = s.seller_code and v.active
   where s.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
     and s.expires_at > now();
  if not found then
    raise exception 'sesion_vencida' using errcode = 'P0001';
  end if;

  -- En FEMAVI el ciclo va adelante del almanaque: cierra el 20 y pico, así
  -- que el ciclo en curso es el más adelantado que ya tenga pedidos. FemWay se
  -- mide por mes calendario.
  v_mes := case when v_seller.proyecto = 'femavi'
                then public.ciclo_femavi_actual(v_seller.code)
                else date_trunc('month', current_date)::date end;

  if p_periodo in ('ultimos3', 'anio') and not v_seller.es_gerente then
    raise exception 'periodo_no_permitido' using errcode = 'P0001';
  end if;

  -- Qué meses entran, para los dos proyectos por igual.
  if p_periodo = 'ciclo_pasado' then
    v_desde := (v_mes - interval '1 month')::date;
    v_hasta := v_desde;
  elsif p_periodo = 'ultimos3' then
    v_desde := (v_mes - interval '2 months')::date;
    v_hasta := v_mes;
  elsif p_periodo = 'anio' then
    v_desde := date_trunc('year', current_date)::date;
    v_hasta := (date_trunc('year', current_date) + interval '11 months')::date;
  else
    v_desde := v_mes;
    v_hasta := v_mes;
  end if;

  select array_agg(public.nombre_de_mes(m::date) order by m),
         coalesce(jsonb_agg(jsonb_build_object(
           'nombre', public.nombre_de_mes(m::date),
           'desde', m::date,
           'hasta', (m + interval '1 month' - interval '1 day')::date) order by m), '[]'::jsonb)
    into v_nombres, v_ciclos
    from generate_series(v_desde, v_hasta, interval '1 month') m;
  v_nombres := coalesce(v_nombres, '{}');

  with ped as (
    select * from public.orders o
     where o.seller_code = v_seller.code
       and o.status = 'aprobado'
       and (
         (v_seller.proyecto = 'femway'
          and public.nombre_de_mes((o.created_at at time zone 'America/Argentina/Buenos_Aires')::date)
              = any(v_nombres))
         or
         (v_seller.proyecto <> 'femway'
          and btrim(coalesce(o.sales_cycle, '')) = any(v_nombres))
       )
  ),
  renglones as (
    select nullif(btrim(i->>'product'), '') as producto,
           coalesce((i->>'quantity')::numeric, 0) as q
      from ped, jsonb_array_elements(ped.items) i
  )
  select jsonb_build_object(
    'vendedor', jsonb_build_object('code', v_seller.code, 'name', v_seller.name,
                                   'proyecto', v_seller.proyecto),
    'proyecto', v_seller.proyecto,
    'periodo', p_periodo,
    'ciclos', v_ciclos,
    'totales', jsonb_build_object(
      'pedidos',    (select count(*) from ped),
      'clientes',   (select count(distinct coalesce(client_code, lower(company))) from ped),
      'pesos',      (select coalesce(sum(total), 0) from ped),
      'volumen',    (select coalesce(sum(q), 0) from renglones),
      'bonificado', (select coalesce(-sum(q), 0) from renglones where q < 0)
    ),
    -- De qué está hecho el volumen: lo vendido y lo bonificado, producto
    -- por producto. Las bonificaciones vienen con cantidad negativa.
    'productos', (select coalesce(jsonb_agg(jsonb_build_object(
                     'producto', producto,
                     'vendido', vendido,
                     'bonificado', bonificado) order by vendido desc), '[]'::jsonb)
                    from (
                      select producto,
                             coalesce(sum(q) filter (where q > 0), 0)  as vendido,
                             coalesce(-sum(q) filter (where q < 0), 0) as bonificado
                        from renglones where producto is not null
                       group by producto
                    ) pr),
    'por_estado', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb)
                     from (select status, count(*) as n from ped group by status) x),
    'pedidos', (select coalesce(jsonb_agg(jsonb_build_object(
                    'numero', order_number, 'fecha', created_at, 'cliente', company,
                    'cuenta', account, 'total', total, 'estado', status,
                    'ciclo', sales_cycle, 'motivo', rejection_reason) order by created_at desc), '[]'::jsonb)
                  from (select * from ped order by created_at desc limit 300) z),
    -- Sus diferidos, el que sale antes primero. No suman: solo avisan.
    'diferidos', (select coalesce(jsonb_agg(jsonb_build_object(
                    'numero', o.order_number, 'fecha', o.created_at, 'cliente', o.company,
                    'cuenta', o.account, 'total', o.total, 'sale', o.diferido_para)
                    order by o.diferido_para, o.created_at), '[]'::jsonb)
                  from public.orders o
                 where o.seller_code = v_seller.code and o.status = 'diferido')
  ) into v_res;

  return v_res;
end;
$function$;
