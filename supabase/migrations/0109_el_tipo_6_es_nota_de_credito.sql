-- El comprobante tipo 6 del sistema viejo es una NOTA DE CRÉDITO (Santiago,
-- 01/12/2026): en la cuenta corriente figuran como NC el 15825 (pedido
-- 218209, DITANO) y el 15823 (pedido 218289, LORENFABI), los dos del 27/11.
-- Usan la serie 158xx, como las NC de C2. En la factura interna restan, igual
-- que las tipo 7 y 3. Antes de noviembre no había ninguno de FemWay.
do $$
declare
  f text;
  v_def text;
begin
  foreach f in array array['public.admin_factura_interna(date)', 'public.admin_factura_interna_meses()'] loop
    v_def := pg_get_functiondef(f::regprocedure);
    if position($q$tipo in ('9','7','3','6')$q$ in v_def) > 0 then continue; end if;
    if position($q$tipo in ('9','7','3')$q$ in v_def) = 0 then raise exception 'no encontré el filtro de tipos en %', f; end if;
    execute replace(v_def, $q$tipo in ('9','7','3')$q$, $q$tipo in ('9','7','3','6')$q$);
  end loop;
end $$;
