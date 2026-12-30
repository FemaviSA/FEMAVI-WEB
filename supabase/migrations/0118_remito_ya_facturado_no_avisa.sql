-- La factura interna avisaba "remito sin facturar" por remitos ya facturados.
--
-- Cuando la factura sale con numeración propia (25019) y no con la del remito
-- (139116), el sistema viejo deja el remito en su lista de pendientes para
-- siempre. La venta ya está contada por la factura, así que el aviso sobraba
-- (pedido 218439 de Servicios Limsa, diciembre 2026).
--
-- Un remito pendiente se da por facturado si:
--   a) ya hay un comprobante con ese mismo número y ese pedido, o
--   b) su pedido tiene una factura con numeración propia. Esa factura cubre UN
--      remito, el mismo del que toma la fecha (factura_interna_comprobantes): si
--      el pedido tiene otro remito pendiente, ese se sigue avisando.
-- Un comprobante anulado no cubre nada. Solo cambia el aviso, ningún importe.
do $mig$
declare
  v_def    text := pg_get_functiondef('public.admin_factura_interna(date)'::regprocedure);
  v_ancla  text := 'and not exists (select 1 from public.remitos_resueltos rr where rr.comprobante = rp.comprobante)';
  v_nuevo  text := v_ancla || $txt$
                        -- Ya facturado, con el mismo número o con numeración propia (0118).
                        and not exists (select 1 from public.hist_comprobantes hc
                                         where hc.pedido = rp.pedido and hc.tipo = '9' and not hc.anulado
                                           and (hc.comprobante = rp.comprobante
                                                or (hc.comprobante between 1 and 99999
                                                    and rp.comprobante = (select r1.comprobante
                                                          from public.hist_remitos_pendientes r1
                                                         where r1.pedido = rp.pedido
                                                         order by r1.fecha, r1.comprobante limit 1))))$txt$;
  v_antes  jsonb;
  v_luego  jsonb;
begin
  if (length(v_def) - length(replace(v_def, v_ancla, ''))) / length(v_ancla) <> 1 then
    raise exception 'admin_factura_interna no es la que se esperaba: no se cambia nada';
  end if;
  perform set_config('request.jwt.claims', '{"email":"santiago@femavi.com.ar"}', true);
  v_antes := public.admin_factura_interna(public.factura_interna_mes_abierto()) - 'sin_facturar';
  execute replace(v_def, v_ancla, v_nuevo);
  v_luego := public.admin_factura_interna(public.factura_interna_mes_abierto()) - 'sin_facturar';
  if v_antes is distinct from v_luego then
    raise exception 'Cambió algo más que el aviso';
  end if;
end $mig$;
