import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { X, Loader2, Check, Ban, History, ShieldCheck, Pencil, PhoneCall, Printer, CalendarClock } from 'lucide-react';
import ControlesPedido from '../../components/ControlesPedido';
import ConsultaArca from '../../components/ConsultaArca';
import {
  type Pedido, type CambioEstado, type Estado, ETIQUETA_ESTADO, SIGUIENTE,
  cambiarEstado, volverAConfirmar, completarDatos, historialDe, volumenDe, fmtNum, fmtPesos,
  diferir, cambiarFechaDiferido, fechaDeTexto, diasHasta, fmtDia, marcarImpreso, fmtFecha,
} from '../../lib/adminOrders';
import { sendOrderNotification, CONDICIONES_IVA } from '../../lib/orders';

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio',
  'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

const COLOR_ESTADO: Record<Estado, string> = {
  recibido: 'bg-amber-50 text-amber-700 ring-amber-200',
  a_confirmar: 'bg-violet-50 text-violet-700 ring-violet-200',
  diferido: 'bg-orange-50 text-orange-700 ring-orange-200',
  aprobado: 'bg-sky-50 text-sky-700 ring-sky-200',
  rechazado: 'bg-red-50 text-red-700 ring-red-200',
};

export function ChipEstado({ estado }: { estado: Estado }) {
  return (
    <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ring-1 ${COLOR_ESTADO[estado]}`}>
      {ETIQUETA_ESTADO[estado] ?? estado}
    </span>
  );
}

function Dato({ rotulo, valor }: { rotulo: string; valor: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">{rotulo}</div>
      <div className="text-sm text-slate-800">{valor || '—'}</div>
    </div>
  );
}

export default function PedidoDetalle({
  pedido, vendedor, compartidoCon, onCerrar, onCambio,
}: {
  pedido: Pedido;
  vendedor: string;
  /** Con quién salió en dupla, ya con nombre. Solo para la liquidación. */
  compartidoCon?: string | null;
  onCerrar: () => void;
  onCambio: () => void;
}) {
  const [historial, setHistorial] = useState<CambioEstado[]>([]);
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rechazando, setRechazando] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [ciclo, setCiclo] = useState(pedido.sales_cycle ?? '');
  const [nroCliente, setNroCliente] = useState(pedido.client_code ?? '');
  // Si el código cambia desde otro lado (los controles corrigen un "cliente
  // nuevo" que ya existía), la casilla lo toma: si no, al aprobar se volvería
  // a guardar el número viejo encima del corregido.
  useEffect(() => { setNroCliente(pedido.client_code ?? ''); }, [pedido.client_code]);
  // Diferir: se elige a mano el día en que sale. Si el vendedor escribió una
  // fecha que se entiende en "fecha de envío", arranca puesta.
  const [difiriendo, setDifiriendo] = useState(false);
  const [fechaDif, setFechaDif] = useState(() => fechaDeTexto(pedido.ship_date));
  const [nuevaFecha, setNuevaFecha] = useState(pedido.diferido_para ?? '');
  useEffect(() => { setNuevaFecha(pedido.diferido_para ?? ''); }, [pedido.diferido_para]);

  useEffect(() => {
    historialDe(pedido.id).then(setHistorial).catch(() => setHistorial([]));
  }, [pedido.id, pedido.status]);

  const v = volumenDe(pedido.items);
  const siguiente = SIGUIENTE[pedido.status];
  /** Todavía no está aprobado: recibido, esperando al cliente o diferido. */
  const sinAprobar = pedido.status === 'recibido' || pedido.status === 'a_confirmar'
    || pedido.status === 'diferido';
  const puedeDiferir = pedido.status === 'recibido' || pedido.status === 'a_confirmar'
    || pedido.status === 'aprobado';
  /**
   * El pedido se editó después de que la planilla saliera a ventas@: lo que
   * tienen en la mano quedó viejo y hay que mandarles la corregida.
   */
  const editadoDespuesDelMail = pedido.status === 'aprobado'
    && !!pedido.aprobado_notificado_at && !!pedido.updated_at
    && new Date(pedido.updated_at).getTime() > new Date(pedido.aprobado_notificado_at).getTime();
  const [reenviado, setReenviado] = useState(false);
  /**
   * El vendedor ya no elige la condición de IVA: la pone ARCA con el CUIT, y
   * cuando ARCA no la informa el pedido entra sin ella y la completamos acá.
   * Sale solo en el cliente nuevo: de uno que ya existe, la condición la tiene
   * su ficha del sistema viejo, así que el campo vacío no molesta a nadie (y
   * así era en los 224 pedidos anteriores al cambio). Sale también después de
   * aprobado, porque es al facturar donde hace falta.
   */
  const [iva, setIva] = useState('');
  const faltaIva = !pedido.tax_condition && pedido.is_new_client && pedido.status !== 'rechazado';

  const hacer = async (fn: () => Promise<void>) => {
    setError(null);
    setTrabajando(true);
    try {
      await fn();
      onCambio();
    } catch (e: any) {
      setError(e?.message ?? 'No se pudo guardar.');
    } finally {
      setTrabajando(false);
    }
  };

  const datosCambiados = ciclo !== (pedido.sales_cycle ?? '') || nroCliente !== (pedido.client_code ?? '');
  // El ciclo es de FEMAVI: son mensuales pero el corte va variando, así que se
  // cargan a mano y hay que decir a cuál pertenece el pedido. FemWay se mide por
  // mes calendario y no necesita nada.
  const usaCiclos = pedido.proyecto === 'femavi';
  // Del mes del pedido a diciembre del año siguiente: el ciclo de FEMAVI es un
  // mes y va adelante del almanaque, así que en diciembre ya hace falta enero y
  // febrero del año que viene; los meses anteriores al pedido no se usan.
  // Cuál le toca lo decide administración porque el corte va variando.
  const mesesDelPedido = useMemo(() => {
    const fecha = new Date(pedido.created_at);
    const anio = fecha.getFullYear();
    const meses: string[] = [];
    for (let i = fecha.getMonth(); i < 24; i++) {
      meses.push(MESES[i % 12] + ' ' + (anio + Math.floor(i / 12)));
    }
    return meses;
  }, [pedido.created_at]);
  const faltaCiclo = usaCiclos && !!siguiente && !ciclo.trim();

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-slate-900/40" onClick={onCerrar} />
      <aside className="relative w-full max-w-2xl h-full bg-white shadow-2xl overflow-y-auto">
        <header className="sticky top-0 z-10 bg-white border-b border-slate-200 px-6 py-4 flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <h2 className="text-lg font-bold text-slate-900">Pedido {pedido.order_number ?? '—'}</h2>
              <ChipEstado estado={pedido.status} />
              {pedido.account && <span className="text-xs font-bold text-slate-500">{pedido.account}</span>}
            </div>
            <div className="text-sm text-slate-500">
              {vendedor}
              {compartidoCon && <span className="font-semibold text-violet-700"> · compartido con {compartidoCon}</span>}
              {' · '}{new Date(pedido.created_at).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}
            </div>
          </div>
          <div className="flex items-center gap-1">
            {/* Corregir el pedido, aunque esté aprobado. Solo administración llega acá. */}
            <Link to={`/admin/pedidos/${pedido.id}/editar`}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              <Pencil className="w-4 h-4" /> Editar pedido
            </Link>
            <button onClick={onCerrar} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500" aria-label="Cerrar">
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        <div className="p-6 space-y-6">
          {pedido.status === 'rechazado' && pedido.rejection_reason && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800">
              <strong>Motivo del rechazo:</strong> {pedido.rejection_reason}
            </div>
          )}
          {pedido.is_new_client && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
              <strong>Cliente nuevo.</strong> Cuando le asignen número, cargalo abajo: así sus próximos pedidos se reconocen como del mismo cliente.
            </div>
          )}

          {/* ARCA no informó la condición de IVA y el vendedor no la elige:
              se completa acá, que es el único lugar donde se puede. */}
          {faltaIva && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
              <strong>Falta la condición de IVA.</strong> ARCA no la informó para este CUIT, así que
              el vendedor cargó el pedido sin ella. Completala acá antes de facturar —abajo, en
              "Antes de aprobar", podés consultar el CUIT en ARCA para ver qué dice.
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select value={iva} onChange={e => setIva(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-amber-300 bg-white text-sm">
                  <option value="">Elegí una…</option>
                  {CONDICIONES_IVA.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                <button
                  disabled={trabajando || !iva}
                  onClick={() => hacer(() => completarDatos(pedido.id, { tax_condition: iva }))}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-sm font-semibold hover:bg-amber-700 disabled:opacity-50">
                  <Check className="w-4 h-4" /> Guardar
                </button>
              </div>
            </div>
          )}

          {/* Se editó después de que la planilla saliera a ventas@ */}
          {editadoDespuesDelMail && !reenviado && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
              <strong>Se editó después de avisarle a ventas@.</strong> La planilla que tienen es
              la del{' '}
              {new Date(pedido.aprobado_notificado_at!).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}
              {' '}y el pedido se tocó el{' '}
              {new Date(pedido.updated_at!).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}.
              <div className="mt-2">
                <button
                  disabled={trabajando}
                  onClick={() => hacer(async () => {
                    if (!(await sendOrderNotification(pedido.id, 'aprobado', true))) {
                      throw new Error('No se pudo reenviar el mail. Probá de nuevo en un minuto.');
                    }
                    setReenviado(true);
                  })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-sm font-semibold hover:bg-amber-700 disabled:opacity-50">
                  <Printer className="w-4 h-4" /> Reenviar a ventas@ con los cambios
                </button>
              </div>
            </div>
          )}
          {reenviado && (
            <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-900">
              <strong>Listo.</strong> Salió de nuevo a ventas@ y a santiago@, con el asunto
              empezando en "ACTUALIZADO" para que no lo confundan con el anterior.
            </div>
          )}

          {/* El pedido está esperando que el cliente lo confirme */}
          {pedido.status === 'a_confirmar' && (
            <div className="rounded-lg bg-violet-50 border border-violet-200 px-4 py-3 text-sm text-violet-900">
              <strong>Falta confirmarlo con el cliente.</strong> No le suma a la facturación del
              vendedor hasta que se apruebe.
              {pedido.confirmar_notificado_at && (
                <span className="block text-xs text-violet-700 mt-1">
                  La planilla salió por mail para imprimir el{' '}
                  {new Date(pedido.confirmar_notificado_at).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}.
                </span>
              )}
            </div>
          )}

          {/* Diferido: cuándo sale, y se puede correr si el cliente la mueve */}
          {pedido.status === 'diferido' && pedido.diferido_para && (() => {
            const dias = diasHasta(pedido.diferido_para);
            const tono = dias <= 0 ? 'bg-red-50 border-red-200 text-red-900'
              : dias <= 7 ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-orange-50 border-orange-200 text-orange-900';
            return (
              <div className={`rounded-lg border px-4 py-3 text-sm ${tono}`}>
                <strong>Diferido: sale el {fmtDia(pedido.diferido_para)}</strong>
                {' · '}{dias === 0 ? 'es hoy' : dias < 0 ? `se pasó hace ${-dias} día${dias === -1 ? '' : 's'}` : `faltan ${dias} día${dias === 1 ? '' : 's'}`}.
                <span className="block text-xs mt-1 opacity-80">
                  No le suma al vendedor ni tiene ciclo hasta que se apruebe. El día que sale, elegí el ciclo abajo y aprobalo.
                </span>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input type="date" value={nuevaFecha} onChange={e => setNuevaFecha(e.target.value)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-800" />
                  {nuevaFecha && nuevaFecha !== pedido.diferido_para && (
                    <button disabled={trabajando}
                      onClick={() => hacer(() => cambiarFechaDiferido(pedido.id, nuevaFecha))}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-sm font-semibold disabled:opacity-50">
                      <Check className="w-4 h-4" /> Cambiar la fecha
                    </button>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Controles: lo que hay que mirar antes de aprobar */}
          {sinAprobar && (
            <section className="rounded-xl border border-slate-200 p-4">
              <h3 className="flex items-center gap-2 text-sm font-bold text-slate-700 mb-3">
                <ShieldCheck className="w-4 h-4" /> Antes de aprobar
              </h3>
              <ControlesPedido orderId={pedido.id} recargar={pedido.status} alCorregir={onCambio} />
              <div className="mt-3">
                {/* La consulta sola es al recibirlo: en un pedido que ya está
                    esperando al cliente, ya se consultó. */}
                <ConsultaArca cuitInicial={pedido.cuit} orderId={pedido.id}
                  razonPedido={pedido.company} automatico={pedido.status === 'recibido'} />
              </div>
            </section>
          )}

          {/* Fuera del momento de aprobar, queda a mano pero sin consultar sola */}
          {!sinAprobar && (
            <ConsultaArca cuitInicial={pedido.cuit} orderId={pedido.id} razonPedido={pedido.company} />
          )}

          {/* La planilla del aprobado: si alguien la imprimió. Mientras no,
              el pedido está en la solapa "Para imprimir". */}
          {pedido.status === 'aprobado' && (
            pedido.impreso_at ? (
              <section className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 flex flex-wrap items-center gap-3 text-sm text-emerald-900">
                <Printer className="w-4 h-4" />
                <span>
                  <strong>Impreso</strong>
                  {pedido.impreso_por === 'antes del control'
                    ? ' (aprobado antes de que existiera el control)'
                    : <> el {fmtFecha(pedido.impreso_at)}{pedido.impreso_por ? <> por {pedido.impreso_por}</> : null}</>}
                </span>
                <button disabled={trabajando}
                  onClick={() => hacer(() => marcarImpreso(pedido.id, false))}
                  className="ml-auto text-xs text-emerald-800 underline disabled:opacity-50">
                  No, todavía no se imprimió
                </button>
              </section>
            ) : (
              <section className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 flex flex-wrap items-center gap-3 text-sm text-red-800">
                <Printer className="w-4 h-4" />
                <span>
                  <strong>Falta imprimir la planilla.</strong>
                  {pedido.aprobado_notificado_at
                    ? <> Salió por mail a ventas@ el {fmtFecha(pedido.aprobado_notificado_at)}.</>
                    : ' No salió el mail de aprobado.'}
                </span>
                <button disabled={trabajando}
                  onClick={() => hacer(() => marcarImpreso(pedido.id, true))}
                  className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50">
                  <Check className="w-3.5 h-3.5" /> Ya lo imprimí
                </button>
              </section>
            )
          )}

          {/* Acciones */}
          {pedido.status !== 'rechazado' && (
            <section className="rounded-xl border border-slate-200 p-4">
              {difiriendo ? (
                <div className="space-y-3">
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wide">
                    ¿Qué día sale?
                  </label>
                  {/* Lo que escribió el vendedor, para leer la fecha de ahí. */}
                  {(pedido.ship_date || pedido.notes) && (
                    <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-600 space-y-1">
                      {pedido.ship_date && <div><strong>Fecha de envío del vendedor:</strong> {pedido.ship_date}</div>}
                      {pedido.notes && <div><strong>Observaciones:</strong> {pedido.notes}</div>}
                    </div>
                  )}
                  <input type="date" autoFocus value={fechaDif} onChange={e => setFechaDif(e.target.value)}
                    className="rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                  <p className="text-xs text-slate-500">
                    Deja de sumarle al vendedor y se le borra el ciclo: se elige al aprobarlo el día que sale.
                    {pedido.status === 'aprobado' && pedido.aprobado_notificado_at
                      && ' Ventas ya tiene la planilla: le llega un mail de que no lo manden hasta esa fecha.'}
                  </p>
                  <div className="flex gap-2">
                    <button
                      disabled={trabajando || !fechaDif}
                      onClick={() => hacer(async () => {
                        const avisar = pedido.status === 'aprobado' && !!pedido.aprobado_notificado_at;
                        await diferir(pedido.id, pedido.status, fechaDif);
                        setDifiriendo(false);
                        if (avisar && !(await sendOrderNotification(pedido.id, 'diferido'))) {
                          setError('Quedó diferido, pero no salió el mail a ventas@. Avisales a mano que no lo manden.');
                        }
                      })}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-orange-600 text-white text-sm font-semibold hover:bg-orange-700 disabled:opacity-50"
                    >
                      {trabajando ? <Loader2 className="w-4 h-4 animate-spin" /> : <CalendarClock className="w-4 h-4" />}
                      Diferir
                    </button>
                    <button onClick={() => setDifiriendo(false)}
                      className="px-4 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100">Cancelar</button>
                  </div>
                </div>
              ) : !rechazando ? (
                <div className="flex flex-wrap gap-2">
                  {siguiente && (
                    <button
                      // Sin ciclo no se aprueba: la base lo rechaza igual, pero
                      // conviene que el botón lo diga antes de apretarlo.
                      disabled={trabajando || faltaCiclo}
                      title={faltaCiclo ? 'Elegí primero a qué ciclo pertenece el pedido' : undefined}
                      onClick={() => hacer(async () => {
                        // Si se eligió el ciclo y no se guardó, se guarda ahora.
                        if (datosCambiados) {
                          await completarDatos(pedido.id, {
                            sales_cycle: ciclo.trim() || null, client_code: nroCliente.trim() || null,
                          });
                        }
                        await cambiarEstado(pedido.id, siguiente.estado);
                        // Aprobado: le llega a ventas@ con la planilla, para
                        // imprimir y cargar en el sistema viejo. Si ya había
                        // estado aprobado, sale de nuevo como ACTUALIZADO.
                        if (siguiente.estado === 'aprobado'
                          && !(await sendOrderNotification(pedido.id, 'aprobado', !!pedido.aprobado_notificado_at))) {
                          setError('El pedido quedó aprobado, pero no salió el mail a ventas@. Avisales a mano.');
                        }
                      })}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-50"
                    >
                      {trabajando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                      {siguiente.accion}
                    </button>
                  )}
                  {/* El pedido está bien, pero hay que hablar con el cliente.
                      Queda en su solapa y sale la planilla para imprimir; no
                      le suma al vendedor hasta que se apruebe. */}
                  {pedido.status === 'recibido' && (
                    <button
                      disabled={trabajando}
                      onClick={() => hacer(async () => {
                        if (datosCambiados) {
                          await completarDatos(pedido.id, {
                            sales_cycle: ciclo.trim() || null, client_code: nroCliente.trim() || null,
                          });
                        }
                        await cambiarEstado(pedido.id, 'a_confirmar');
                        if (!(await sendOrderNotification(pedido.id, 'a_confirmar'))) {
                          setError('Quedó a confirmar, pero no salió el mail con la planilla. Volvé a pedirla desde el pedido.');
                        }
                      })}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-violet-300 bg-violet-50 text-violet-800 text-sm font-semibold hover:bg-violet-100 disabled:opacity-50"
                    >
                      {trabajando ? <Loader2 className="w-4 h-4 animate-spin" /> : <PhoneCall className="w-4 h-4" />}
                      Dejar a confirmar
                    </button>
                  )}
                  {/* Se aprobó, pero todavía había que hablar con el cliente. */}
                  {pedido.status === 'aprobado' && (
                    <button
                      disabled={trabajando}
                      onClick={() => {
                        if (!confirm(`¿Pasar el pedido ${pedido.order_number ?? ''} a "A confirmar"?\n\n`
                          + 'Deja de sumarle a la facturación del vendedor hasta que se apruebe de nuevo.'
                          + (pedido.aprobado_notificado_at
                            ? '\n\nVentas ya recibió la planilla y no se le avisa solo: deciles que no lo carguen ni lo facturen.'
                            : ''))) return;
                        hacer(async () => {
                          await volverAConfirmar(pedido.id);
                          if (!(await sendOrderNotification(pedido.id, 'a_confirmar'))) {
                            setError('Quedó a confirmar, pero no salió el mail con la planilla. Volvé a pedirla desde el pedido.');
                          }
                        });
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-violet-300 bg-violet-50 text-violet-800 text-sm font-semibold hover:bg-violet-100 disabled:opacity-50"
                    >
                      {trabajando ? <Loader2 className="w-4 h-4 animate-spin" /> : <PhoneCall className="w-4 h-4" />}
                      Pasar a "A confirmar"
                    </button>
                  )}
                  {/* Otra copia para imprimir, cuando se perdió la primera. */}
                  {pedido.status === 'a_confirmar' && (
                    <button
                      disabled={trabajando}
                      onClick={() => hacer(async () => {
                        // La copia va a santiago@ y a ventas@.
                        if (!(await sendOrderNotification(pedido.id, 'a_confirmar', true))) {
                          setError('No salió el mail. Si lo pediste recién, esperá un minuto y probá de nuevo.');
                        }
                      })}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Printer className="w-4 h-4" /> Mandar la planilla de nuevo (santiago@ y ventas@)
                    </button>
                  )}
                  {/* Es para mandar más adelante: queda en su solapa, ordenado por fecha. */}
                  {puedeDiferir && (
                    <button
                      disabled={trabajando}
                      onClick={() => setDifiriendo(true)}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-orange-300 bg-orange-50 text-orange-800 text-sm font-semibold hover:bg-orange-100 disabled:opacity-50"
                    >
                      <CalendarClock className="w-4 h-4" />
                      {pedido.status === 'recibido' ? 'Diferir' : 'Enviar a diferido'}
                    </button>
                  )}
                  {faltaCiclo && (
                    <span className="self-center text-xs text-amber-800">
                      Elegí abajo a qué ciclo pertenece el pedido.
                    </span>
                  )}
                  <button
                    disabled={trabajando}
                    onClick={() => setRechazando(true)}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-red-200 text-red-700 text-sm font-semibold hover:bg-red-50 disabled:opacity-50"
                  >
                    <Ban className="w-4 h-4" /> Rechazar
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wide">
                    Motivo del rechazo (lo ve el vendedor)
                  </label>
                  <textarea
                    autoFocus value={motivo} onChange={e => setMotivo(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm min-h-[70px]"
                    placeholder="Ej: cliente con deuda vencida, precio por debajo de lista…"
                  />
                  <div className="flex gap-2">
                    <button
                      disabled={trabajando || !motivo.trim()}
                      onClick={() => hacer(() => cambiarEstado(pedido.id, 'rechazado', motivo.trim()))}
                      className="px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-50"
                    >Confirmar rechazo</button>
                    <button onClick={() => { setRechazando(false); setMotivo(''); }}
                      className="px-4 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100">Cancelar</button>
                  </div>
                </div>
              )}
              {error && <div className="mt-3 text-sm text-red-700">{error}</div>}
            </section>
          )}

          {/* Datos que completa administración */}
          <section className="rounded-xl bg-slate-50 border border-slate-200 p-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">
                  Ciclo de ventas
                  {usaCiclos
                    ? sinAprobar && <span className="text-red-600"> · obligatorio para aprobar</span>
                    : <span className="text-slate-400"> · FemWay mide por mes</span>}
                </span>
                {/* Se elige de los meses: el corte del ciclo va variando, así que
                    a qué mes pertenece el pedido lo decide administración. */}
                <select value={ciclo} onChange={e => setCiclo(e.target.value)} disabled={!usaCiclos}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white disabled:bg-slate-100 disabled:text-slate-400">
                  <option value="">{usaCiclos ? '— elegir el ciclo —' : '— no aplica —'}</option>
                  {mesesDelPedido.map(m => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                  {/* Si el pedido quedó con un ciclo de otro año. */}
                  {ciclo && !mesesDelPedido.includes(ciclo) && <option value={ciclo}>{ciclo}</option>}
                </select>
              </label>
              <label className="block">
                <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">N° de cliente</span>
                <input value={nroCliente} onChange={e => setNroCliente(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white" />
              </label>
            </div>
            {datosCambiados && (
              <button
                disabled={trabajando}
                onClick={() => hacer(() => completarDatos(pedido.id, {
                  sales_cycle: ciclo.trim() || null, client_code: nroCliente.trim() || null,
                }))}
                className="mt-3 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold disabled:opacity-50"
              >Guardar</button>
            )}
          </section>

          {/* Productos */}
          <section>
            <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wide mb-2">Productos</h3>
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-[11px] text-slate-500 uppercase">
                  <tr>
                    <th className="text-left px-3 py-2">Cant.</th>
                    <th className="text-left px-3 py-2">Envase</th>
                    <th className="text-left px-3 py-2">Producto</th>
                    <th className="text-right px-3 py-2">Unitario</th>
                    <th className="text-right px-3 py-2">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {pedido.items.map((it, i) => {
                    const bonif = Number(it.quantity) < 0;
                    const importe = (Number(it.quantity) || 0) * (Number(it.unit_price) || 0);
                    return (
                      <tr key={i} className={`border-t border-slate-100 ${bonif ? 'bg-emerald-50 text-emerald-800' : ''}`}>
                        <td className="px-3 py-2 font-semibold whitespace-nowrap">{fmtNum(Number(it.quantity))}</td>
                        <td className="px-3 py-2">{it.presentation || '—'}</td>
                        <td className="px-3 py-2">{bonif && <span className="text-[10px] font-bold mr-1">BONIF.</span>}{it.product}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">{fmtPesos.format(Number(it.unit_price) || 0)}</td>
                        <td className="px-3 py-2 text-right font-semibold whitespace-nowrap">{fmtPesos.format(importe)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-50 border-t border-slate-200">
                  <tr>
                    <td colSpan={3} className="px-3 py-2 text-xs text-slate-500">
                      {fmtNum(v.volumen)} L/kg{v.bonificado ? ` · ${fmtNum(v.bonificado)} bonificados` : ''}
                    </td>
                    <td className="px-3 py-2 text-right text-xs font-bold text-slate-500">TOTAL</td>
                    <td className="px-3 py-2 text-right font-bold text-slate-900">{fmtPesos.format(Number(pedido.total) || 0)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          {/* Cliente */}
          <section className="grid sm:grid-cols-2 gap-6">
            <div className="space-y-3">
              <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wide">Facturar a</h3>
              <Dato rotulo="Razón social" valor={pedido.company} />
              <Dato rotulo="N° de cliente" valor={pedido.is_new_client ? 'Cliente nuevo' : pedido.client_code} />
              <Dato rotulo="Dirección fiscal" valor={[pedido.bill_address, pedido.bill_city].filter(Boolean).join(', ')} />
              <Dato rotulo="CUIT · IVA" valor={[pedido.cuit, pedido.tax_condition].filter(Boolean).join(' · ')} />
              <Dato rotulo="Condición de pago" valor={pedido.payment_terms} />
              <Dato rotulo="WhatsApp · E-mail" valor={[pedido.phone, pedido.email].filter(Boolean).join(' · ')} />
              <Dato rotulo="A cargo de" valor={pedido.client_name} />
            </div>
            <div className="space-y-3">
              <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wide">Entregar a</h3>
              <Dato rotulo="Dirección" valor={[pedido.delivery_address, pedido.ship_city].filter(Boolean).join(', ') || 'Donde siempre'} />
              <Dato rotulo="Transporte · Zona" valor={[pedido.carrier, pedido.zone].filter(Boolean).join(' · ')} />
              <Dato rotulo="WhatsApp · A cargo de" valor={[pedido.ship_phone, pedido.ship_contact].filter(Boolean).join(' · ')} />
              <Dato rotulo="Fecha de envío" valor={pedido.ship_date} />
              <Dato rotulo="Orden de compra" valor={pedido.purchase_order} />
            </div>
          </section>

          {pedido.notes && (
            <section className="rounded-lg bg-slate-50 border-l-4 border-slate-300 px-4 py-3 text-sm text-slate-700">
              <strong>Observaciones:</strong> {pedido.notes}
            </section>
          )}

          {/* Historial */}
          <section>
            <h3 className="flex items-center gap-2 text-xs font-bold text-slate-500 uppercase tracking-wide mb-2">
              <History className="w-3.5 h-3.5" /> Historial
            </h3>
            <ol className="space-y-2">
              {historial.map(h => (
                <li key={h.id} className="flex items-start gap-3 text-sm">
                  <span className="text-slate-400 whitespace-nowrap w-28 shrink-0">
                    {new Date(h.changed_at).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}
                  </span>
                  <span className="text-slate-700">
                    <ChipEstado estado={h.to_status as Estado} />
                    <span className="ml-2 text-slate-500">{h.changed_by ?? ''}</span>
                    {h.note && <span className="block text-slate-600 mt-0.5">“{h.note}”</span>}
                  </span>
                </li>
              ))}
              {historial.length === 0 && <li className="text-sm text-slate-400">Sin movimientos registrados.</li>}
            </ol>
          </section>
        </div>
      </aside>
    </div>
  );
}
