-- El vendedor tilda "cliente nuevo" y pone un CUIT que ya es de un cliente del
-- sistema (pasó el 14/12/2026: Damián cargó a Cataldi como nuevo y ya era el
-- 18707). Con esto la planilla se da cuenta mientras escribe.
--
-- Devuelve:
--   * propios: los clientes del vendedor con ese CUIT (código, razón social,
--     localidad), para ofrecerle usar ese código;
--   * de_otro: true si el CUIT es de un cliente de otro vendedor. De ese no se
--     dice ni el nombre ni el código: el vendedor no ve la cartera de los
--     demás, y lo resuelve administración.
-- null si el CUIT no es de nadie o no tiene 11 dígitos.
--
-- En FemWay el cliente de otro vendedor ya lo frena seller_cuit_de_otro, así
-- que acá solo se informan los propios.

create or replace function public.seller_cuit_ya_existe(p_token text, p_cuit text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_code    text := public.seller_de_token(p_token);
  v_proy    text;
  v_dig     text := nullif(regexp_replace(coalesce(p_cuit, ''), '\D', '', 'g'), '');
  v_propios jsonb;
  v_de_otro boolean := false;
begin
  if v_dig is null or length(v_dig) <> 11 then return null; end if;
  select proyecto into v_proy from public.sellers where code = v_code;

  if v_proy = 'femway' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'codigo', c.codigo, 'razon_social', c.razon_social,
             'localidad', public.localidad_con_provincia(c.localidad, c.provincia))
           order by c.codigo), '[]'::jsonb)
      into v_propios
      from public.femway_clientes c
     where regexp_replace(coalesce(c.cuit, ''), '\D', '', 'g') = v_dig
       and c.vendedor = v_code;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'codigo', c.codigo, 'razon_social', c.razon_social,
             'localidad', public.localidad_con_provincia(c.localidad, c.provincia))
           order by c.codigo), '[]'::jsonb)
      into v_propios
      from public.hist_clientes c
     where c.cuit = v_dig
       and c.vendedor = lpad(v_code, 3, '0');

    select exists (
      select 1 from public.hist_clientes c
       where c.cuit = v_dig
         and c.vendedor is distinct from lpad(v_code, 3, '0')
    ) into v_de_otro;
  end if;

  if jsonb_array_length(v_propios) = 0 and not v_de_otro then return null; end if;
  return jsonb_build_object('propios', v_propios, 'de_otro', v_de_otro);
end;
$function$;

revoke all on function public.seller_cuit_ya_existe(text, text) from public, anon, authenticated;
grant execute on function public.seller_cuit_ya_existe(text, text) to anon, authenticated;
