import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, FileText, FolderSearch, Loader2, Phone, Trash2, Upload, X,
} from 'lucide-react';
import { toast } from 'sonner';
import { AdminLayout } from '../../components/AdminLayout';
import {
  abrirPdf, agregarNota, agregarPago, borrarFactura, borrarNota, borrarPago, cuotasConEstado, diasEntre,
  estadoFactura, guardarFactura, hoyAR, leerPdf, listarFacturas, proximoLlamado, saldo, sumarDias,
  type EstadoCuota, type Factura, type Lectura,
} from '../../lib/cobranzas';
import { carpetaRecordada, pdfsDeCarpeta, sePuedeLeerCarpeta } from '../../lib/carpetaLectura';

// La carpeta de la PC con una subcarpeta por vendedor. Lo ya cobrado se mueve a
// una carpeta "... Pagado": esa no se revisa.
const CLAVE_CARPETA = 'cobranzas-femway';
const esCarpetaDePagados = (nombre: string) => /pagad/i.test(nombre);

type Carga = { carpeta: string; archivos: File[]; salteadas: string[] } | 'vacia';

// Cobranzas de FemWay: un calendario con los vencimientos de las facturas
// pendientes, las notas de cada llamado y los pagos. Las facturas entran
// arrastrando su PDF; los pagos se cargan a mano.

// Con centavos: en cobranzas el importe tiene que coincidir con la factura.
const fmtCentavos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pesos = (n: number) => fmtCentavos.format(n);
const fechaCorta = (iso: string) =>
  new Date(iso + 'T12:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' });
const nombreMes = (iso: string) => {
  const s = new Date(iso + 'T12:00:00').toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const corto = (nombre: string) => (nombre.length > 22 ? nombre.slice(0, 21) + '…' : nombre);

const COLOR: Record<EstadoCuota, string> = {
  vencida: 'bg-red-50 text-red-800 ring-1 ring-red-200 hover:bg-red-100',
  vence_pronto: 'bg-amber-50 text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100',
  a_vencer: 'bg-slate-100 text-slate-700 ring-1 ring-slate-200 hover:bg-slate-200',
  cobrada: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100',
};
const ROTULO: Record<EstadoCuota, string> = {
  vencida: 'Vencida', vence_pronto: 'Vence en 7 días', a_vencer: 'A vencer', cobrada: 'Cobrada',
};

function Tarjeta({ rotulo, valor, pie, color }: { rotulo: string; valor: string; pie?: string; color: string }) {
  return (
    <div className={`rounded-xl border px-4 py-3 bg-white ${color}`}>
      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{rotulo}</div>
      <div className="text-xl font-bold text-slate-900">{valor}</div>
      {pie && <div className="text-[11px] mt-0.5 text-slate-500">{pie}</div>}
    </div>
  );
}

export default function Cobranzas() {
  const [facturas, setFacturas] = useState<Factura[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mes, setMes] = useState(() => hoyAR().slice(0, 7) + '-01');
  const [vendedor, setVendedor] = useState('');
  const [verCobradas, setVerCobradas] = useState(false);
  const [abierta, setAbierta] = useState<number | null>(null);
  const [carga, setCarga] = useState<Carga | null>(null);
  const [revisando, setRevisando] = useState(false);
  const [carpeta, setCarpeta] = useState<string | null>(null);
  useEffect(() => {
    let vigente = true;
    if (sePuedeLeerCarpeta()) void carpetaRecordada(CLAVE_CARPETA).then(c => { if (vigente) setCarpeta(c); });
    return () => { vigente = false; };
  }, []);

  const revisarCarpeta = async (otra = false) => {
    setRevisando(true);
    try {
      const r = await pdfsDeCarpeta(CLAVE_CARPETA, esCarpetaDePagados, otra);
      if ('cancelado' in r) return;
      setCarpeta(r.carpeta);
      if (r.archivos.length === 0) { toast.info(`No hay PDF en la carpeta ${r.carpeta}.`); return; }
      setCarga(r);
    } catch {
      toast.error('No se pudo leer la carpeta.');
    } finally {
      setRevisando(false);
    }
  };
  const hoy = hoyAR();

  const recargar = useCallback(async () => {
    try {
      setFacturas(await listarFacturas());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron traer las facturas.');
    }
  }, []);
  useEffect(() => {
    let vigente = true;
    listarFacturas()
      .then(d => { if (vigente) setFacturas(d); })
      .catch(e => { if (vigente) setError(e instanceof Error ? e.message : 'No se pudieron traer las facturas.'); });
    return () => { vigente = false; };
  }, []);

  const vendedores = useMemo(
    () => [...new Set((facturas ?? []).map(f => f.vendedor).filter((v): v is string => !!v))].sort(),
    [facturas],
  );
  const visibles = useMemo(
    () => (facturas ?? []).filter(f => !vendedor || f.vendedor === vendedor),
    [facturas, vendedor],
  );
  const pendientes = useMemo(() => visibles.filter(f => saldo(f) > 0.005), [visibles]);

  const resumen = useMemo(() => {
    const r = { vencida: 0, nVencida: 0, pronto: 0, nPronto: 0, aVencer: 0, llamar: 0 };
    for (const f of pendientes) {
      for (const c of cuotasConEstado(f, hoy)) {
        if (c.estado === 'vencida') { r.vencida += c.pendiente; r.nVencida++; }
        if (c.estado === 'vence_pronto') { r.pronto += c.pendiente; r.nPronto++; }
        if (c.estado === 'a_vencer') r.aVencer += c.pendiente;
      }
      const l = proximoLlamado(f);
      if (l && l <= hoy) r.llamar++;
    }
    return r;
  }, [pendientes, hoy]);

  // Lo de hoy: llamados que tocan (o se pasaron) y vencidas sin llamado agendado.
  const paraHoy = useMemo(() => {
    return pendientes
      .map(f => {
        const llamado = proximoLlamado(f);
        const est = estadoFactura(f, hoy);
        const primera = cuotasConEstado(f, hoy).find(c => c.estado !== 'cobrada');
        return { f, llamado, est, vence: primera?.fecha ?? f.fecha };
      })
      .filter(x => (x.llamado ? x.llamado <= hoy : x.est === 'vencida'))
      .sort((a, b) => (a.llamado ?? a.vence).localeCompare(b.llamado ?? b.vence));
  }, [pendientes, hoy]);

  const seleccionada = facturas?.find(f => f.id === abierta) ?? null;

  return (
    <AdminLayout
      crumbs={[{ label: 'Cobranzas FemWay' }]}
      actions={
        <>
          {sePuedeLeerCarpeta() && (
            <div className="flex flex-col items-end">
              <button
                onClick={() => void revisarCarpeta()}
                disabled={revisando}
                title={carpeta ? `Busca PDF nuevos en la carpeta ${carpeta} (no revisa la de pagados)` : 'Elegí la carpeta de cobranzas una vez y queda recordada'}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white ring-1 ring-slate-300 text-slate-800 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50"
              >
                {revisando ? <Loader2 className="w-4 h-4 animate-spin" /> : <FolderSearch className="w-4 h-4" />}
                Revisar carpeta
              </button>
              {carpeta && (
                <button onClick={() => void revisarCarpeta(true)} className="text-[10px] text-slate-400 hover:text-slate-700 mt-0.5">
                  {carpeta} · cambiar
                </button>
              )}
            </div>
          )}
          <button
            onClick={() => setCarga('vacia')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800"
          >
            <Upload className="w-4 h-4" /> Cargar facturas
          </button>
        </>
      }
    >
      {error && (
        <div className="mb-4 rounded-lg bg-red-50 text-red-700 text-sm px-4 py-3 ring-1 ring-red-200">{error}</div>
      )}
      {!facturas && !error && (
        <div className="flex items-center gap-2 text-slate-500 text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Cargando…</div>
      )}

      {facturas && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
            <Tarjeta rotulo="Vencido" valor={pesos(resumen.vencida)} pie={`${resumen.nVencida} factura(s)`} color="border-red-200" />
            <Tarjeta rotulo="Vence en 7 días" valor={pesos(resumen.pronto)} pie={`${resumen.nPronto} factura(s)`} color="border-amber-200" />
            <Tarjeta rotulo="A vencer después" valor={pesos(resumen.aVencer)} color="border-slate-200" />
            <Tarjeta rotulo="Para llamar hoy" valor={String(resumen.llamar)} pie="con fecha de volver a llamar" color="border-sky-200" />
          </div>

          {facturas.length === 0 ? (
            <div className="rounded-xl border-2 border-dashed border-slate-300 bg-white p-10 text-center">
              <p className="text-slate-700 font-semibold mb-1">Todavía no hay facturas cargadas.</p>
              <p className="text-slate-500 text-sm mb-4">Cargá los PDF de las facturas pendientes y aparecen en el calendario.</p>
              <button onClick={() => setCarga('vacia')} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold">
                <Upload className="w-4 h-4" /> Cargar facturas
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-5">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-3">
                  <button onClick={() => setMes(m => sumarMes(m, -1))} className="p-1.5 rounded-md hover:bg-slate-200" aria-label="Mes anterior"><ChevronLeft className="w-4 h-4" /></button>
                  <h2 className="text-lg font-bold text-slate-900 min-w-[160px] text-center">{nombreMes(mes)}</h2>
                  <button onClick={() => setMes(m => sumarMes(m, 1))} className="p-1.5 rounded-md hover:bg-slate-200" aria-label="Mes siguiente"><ChevronRight className="w-4 h-4" /></button>
                  <button onClick={() => setMes(hoy.slice(0, 7) + '-01')} className="ml-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-white ring-1 ring-slate-200 hover:bg-slate-50">Hoy</button>
                  <div className="flex-1" />
                  {vendedores.length > 1 && (
                    <select value={vendedor} onChange={e => setVendedor(e.target.value)} className="text-sm rounded-md border-slate-300 bg-white px-2 py-1 ring-1 ring-slate-200">
                      <option value="">Todos los vendedores</option>
                      {vendedores.map(v => <option key={v} value={v}>Vendedor {v}</option>)}
                    </select>
                  )}
                  <label className="flex items-center gap-1.5 text-xs text-slate-600">
                    <input type="checkbox" checked={verCobradas} onChange={e => setVerCobradas(e.target.checked)} />
                    Mostrar cobradas
                  </label>
                </div>
                <Calendario
                  mes={mes} hoy={hoy}
                  facturas={verCobradas ? visibles : pendientes}
                  alElegir={setAbierta}
                />
                <div className="flex flex-wrap gap-3 mt-3 text-[11px] text-slate-500">
                  {(['vencida', 'vence_pronto', 'a_vencer', 'cobrada'] as EstadoCuota[]).map(e => (
                    <span key={e} className="flex items-center gap-1.5"><span className={`inline-block w-3 h-3 rounded ${COLOR[e]}`} />{ROTULO[e]}</span>
                  ))}
                  <span className="flex items-center gap-1.5"><Phone className="w-3 h-3 text-sky-600" />Volver a llamar</span>
                </div>
              </div>

              <aside className="space-y-4">
                <section className="rounded-xl bg-white border border-slate-200">
                  <h3 className="px-4 py-3 border-b border-slate-100 text-sm font-bold text-slate-900 flex items-center gap-2">
                    <Phone className="w-4 h-4 text-sky-600" /> Para hoy
                  </h3>
                  {paraHoy.length === 0 ? (
                    <p className="px-4 py-4 text-sm text-slate-500">Nada pendiente para hoy.</p>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {paraHoy.map(({ f, llamado, vence }) => (
                        <li key={f.id}>
                          <button onClick={() => setAbierta(f.id)} className="w-full text-left px-4 py-2.5 hover:bg-slate-50">
                            <div className="text-sm font-semibold text-slate-900 truncate">{f.cliente_nombre}</div>
                            <div className="text-xs text-slate-500 flex justify-between gap-2">
                              <span>
                                {llamado
                                  ? (llamado < hoy ? `Llamar desde el ${fechaCorta(llamado)}` : 'Llamar hoy')
                                  : `Vencida hace ${diasEntre(vence, hoy)} días`}
                              </span>
                              <span className="font-semibold text-slate-700">{pesos(saldo(f))}</span>
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="rounded-xl bg-white border border-slate-200">
                  <h3 className="px-4 py-3 border-b border-slate-100 text-sm font-bold text-slate-900">Pendientes por vencimiento</h3>
                  <ul className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
                    {[...pendientes]
                      .map(f => ({ f, c: cuotasConEstado(f, hoy).find(c => c.estado !== 'cobrada')! }))
                      .sort((a, b) => a.c.fecha.localeCompare(b.c.fecha))
                      .map(({ f, c }) => (
                        <li key={f.id}>
                          <button onClick={() => setAbierta(f.id)} className="w-full text-left px-4 py-2 hover:bg-slate-50 flex items-center gap-3">
                            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${COLOR[c.estado]}`}>{fechaCorta(c.fecha)}</span>
                            <span className="flex-1 min-w-0 text-sm text-slate-800 truncate">{f.cliente_nombre}</span>
                            <span className="text-xs font-semibold text-slate-700">{pesos(saldo(f))}</span>
                          </button>
                        </li>
                      ))}
                  </ul>
                </section>
              </aside>
            </div>
          )}
        </>
      )}

      {seleccionada && (
        <Detalle
          factura={seleccionada}
          otras={(facturas ?? []).filter(f => f.id !== seleccionada.id && f.cliente_codigo && f.cliente_codigo === seleccionada.cliente_codigo && saldo(f) > 0.005)}
          hoy={hoy}
          alCerrar={() => setAbierta(null)}
          alCambiar={recargar}
          alElegir={setAbierta}
        />
      )}
      {carga && (
        <CargaDeFacturas
          iniciales={carga === 'vacia' ? null : carga}
          yaCargadas={new Set((facturas ?? []).map(f => `${f.tipo}|${f.letra}|${f.comprobante}`))}
          alCerrar={() => setCarga(null)}
          alGuardar={recargar}
        />
      )}
    </AdminLayout>
  );
}

function sumarMes(iso: string, n: number): string {
  const d = new Date(iso + 'T12:00:00');
  d.setMonth(d.getMonth() + n, 1);
  return d.toLocaleDateString('sv-SE').slice(0, 7) + '-01';
}

// ── Calendario ──

function Calendario({ mes, hoy, facturas, alElegir }: {
  mes: string; hoy: string; facturas: Factura[]; alElegir: (id: number) => void;
}) {
  // Semanas de lunes a domingo que cubren el mes.
  const dias = useMemo(() => {
    const primero = new Date(mes + 'T12:00:00');
    const corrimiento = (primero.getDay() + 6) % 7;
    const inicio = sumarDias(mes, -corrimiento);
    const ultimo = sumarDias(sumarMes(mes, 1), -1);
    const out: string[] = [];
    for (let d = inicio; d <= ultimo || out.length % 7 !== 0; d = sumarDias(d, 1)) out.push(d);
    return out;
  }, [mes]);

  const porDia = useMemo(() => {
    const m = new Map<string, { cuotas: { f: Factura; importe: number; estado: EstadoCuota }[]; llamados: Factura[] }>();
    const de = (d: string) => {
      if (!m.has(d)) m.set(d, { cuotas: [], llamados: [] });
      return m.get(d)!;
    };
    for (const f of facturas) {
      for (const c of cuotasConEstado(f, hoy)) {
        de(c.fecha).cuotas.push({ f, importe: c.estado === 'cobrada' ? c.importe : c.pendiente, estado: c.estado });
      }
      const l = proximoLlamado(f);
      if (l && saldo(f) > 0.005) de(l).llamados.push(f);
    }
    return m;
  }, [facturas, hoy]);

  return (
    <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
      <div className="grid grid-cols-7 bg-slate-50 border-b border-slate-200">
        {['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'].map(d => (
          <div key={d} className="px-2 py-1.5 text-[11px] font-semibold text-slate-500 uppercase">{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {dias.map(d => {
          const delMes = d.slice(0, 7) === mes.slice(0, 7);
          const items = porDia.get(d);
          return (
            <div key={d} className={`min-h-[96px] border-b border-r border-slate-100 p-1.5 ${delMes ? '' : 'bg-slate-50/70'}`}>
              <div className={`text-xs mb-1 ${d === hoy ? 'inline-flex items-center justify-center w-6 h-6 rounded-full bg-slate-900 text-white font-bold' : delMes ? 'text-slate-600 font-medium' : 'text-slate-300'}`}>
                {Number(d.slice(8))}
              </div>
              <div className="space-y-1">
                {items?.cuotas.map((c, i) => (
                  <button
                    key={`c${c.f.id}-${i}`}
                    onClick={() => alElegir(c.f.id)}
                    title={`${c.f.cliente_nombre} · ${c.f.comprobante} · ${pesos(c.importe)}`}
                    className={`block w-full text-left rounded px-1.5 py-0.5 text-[11px] leading-tight ${COLOR[c.estado]}`}
                  >
                    <div className="font-semibold truncate">{corto(c.f.cliente_nombre)}</div>
                    <div>{pesos(c.importe)}</div>
                  </button>
                ))}
                {items?.llamados.map(f => (
                  <button
                    key={`l${f.id}`}
                    onClick={() => alElegir(f.id)}
                    title={`Volver a llamar a ${f.cliente_nombre}`}
                    className="flex w-full items-center gap-1 text-left rounded px-1.5 py-0.5 text-[11px] bg-sky-50 text-sky-800 ring-1 ring-sky-200 hover:bg-sky-100"
                  >
                    <Phone className="w-3 h-3 flex-shrink-0" />
                    <span className="truncate">{corto(f.cliente_nombre)}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Detalle de una factura ──

function Detalle({ factura: f, otras, hoy, alCerrar, alCambiar, alElegir }: {
  factura: Factura; otras: Factura[]; hoy: string;
  alCerrar: () => void; alCambiar: () => Promise<void>; alElegir: (id: number) => void;
}) {
  const [texto, setTexto] = useState('');
  const [volver, setVolver] = useState('');
  const [pFecha, setPFecha] = useState(hoy);
  const [pImporte, setPImporte] = useState('');
  const [pForma, setPForma] = useState('transferencia');
  const [pNota, setPNota] = useState('');
  const [ocupado, setOcupado] = useState(false);

  const s = saldo(f);
  const cuotas = cuotasConEstado(f, hoy);
  const estado = estadoFactura(f, hoy);

  const hacer = async (accion: () => Promise<void>, ok?: string) => {
    setOcupado(true);
    try {
      await accion();
      await alCambiar();
      if (ok) toast.success(ok);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setOcupado(false);
    }
  };

  const guardarNota = () => {
    if (!texto.trim()) return;
    void hacer(async () => {
      await agregarNota(f.id, texto, volver || null);
      setTexto(''); setVolver('');
    }, 'Nota guardada');
  };

  const guardarPago = () => {
    const n = Number(pImporte.replace(/\./g, '').replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) { toast.error('El importe no es válido.'); return; }
    if (n > s + 0.005 && !confirm(`El pago (${pesos(n)}) es mayor que el saldo (${pesos(s)}). ¿Lo cargo igual?`)) return;
    void hacer(async () => {
      await agregarPago(f.id, { fecha: pFecha, importe: n, forma: pForma, nota: pNota.trim() || null });
      setPImporte(''); setPNota('');
    }, 'Pago cargado');
  };

  const notas = [...f.notas].sort((a, b) => b.creada_at.localeCompare(a.creada_at));
  const horaAR = (ts: string) =>
    new Date(ts).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40" onClick={alCerrar}>
      <div className="w-full max-w-xl h-full bg-white shadow-xl overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b border-slate-200 px-5 py-4 flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-xs text-slate-500">Factura {f.letra} {f.comprobante} · {fechaCorta(f.fecha)}</div>
            <h2 className="text-lg font-bold text-slate-900 truncate">{f.cliente_nombre}</h2>
            <div className="text-xs text-slate-500">
              {f.cliente_codigo && <>Cliente {f.cliente_codigo} · </>}
              {f.vendedor && <>Vendedor {f.vendedor} · </>}
              {f.pedido && <>Pedido {f.pedido}</>}
            </div>
          </div>
          <span className={`text-[11px] font-bold px-2 py-1 rounded ${COLOR[estado]}`}>{ROTULO[estado]}</span>
          <button onClick={alCerrar} className="p-1 text-slate-400 hover:text-slate-700" aria-label="Cerrar"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-5 space-y-6">
          <div className="grid grid-cols-3 gap-3">
            <Tarjeta rotulo="Total" valor={pesos(f.total)} color="border-slate-200" />
            <Tarjeta rotulo="Cobrado" valor={pesos(f.total - s)} color="border-emerald-200" />
            <Tarjeta rotulo="Saldo" valor={pesos(Math.max(s, 0))} color={s > 0.005 ? 'border-red-200' : 'border-emerald-200'} />
          </div>

          <div className="text-sm text-slate-700 space-y-1">
            {f.telefono && (
              <div className="flex items-center gap-2"><Phone className="w-4 h-4 text-slate-400" />
                <a href={`tel:${f.telefono.replace(/[^\d+]/g, '')}`} className="font-semibold text-sky-700 hover:underline">{f.telefono}</a>
              </div>
            )}
            {(f.domicilio || f.localidad) && <div className="text-slate-500">{[f.domicilio, f.localidad].filter(Boolean).join(' · ')}</div>}
            {f.cuit && <div className="text-slate-500">CUIT {f.cuit}</div>}
            {f.condicion && <div className="text-slate-500">{f.condicion}</div>}
            {f.pdf_path && (
              <button
                onClick={() => abrirPdf(f.pdf_path!).catch(() => toast.error('No se pudo abrir el PDF.'))}
                className="inline-flex items-center gap-1.5 mt-1 text-sky-700 font-semibold hover:underline"
              >
                <FileText className="w-4 h-4" /> Ver factura (PDF)
              </button>
            )}
          </div>

          <section>
            <h3 className="text-sm font-bold text-slate-900 mb-2 flex items-center gap-2"><CalendarDays className="w-4 h-4" /> Vencimientos</h3>
            <ul className="space-y-1">
              {cuotas.map(c => (
                <li key={c.id} className="flex items-center gap-3 text-sm">
                  <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${COLOR[c.estado]}`}>{fechaCorta(c.fecha)}</span>
                  <span className="flex-1 text-slate-700">{pesos(c.importe)}</span>
                  <span className="text-xs text-slate-500">
                    {c.estado === 'cobrada' ? 'Cobrada'
                      : c.estado === 'vencida' ? `Vencida hace ${diasEntre(c.fecha, hoy)} días`
                        : c.fecha === hoy ? 'Vence hoy' : `Vence en ${diasEntre(hoy, c.fecha)} días`}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="text-sm font-bold text-slate-900 mb-2">Llamados y notas</h3>
            <div className="rounded-lg ring-1 ring-slate-200 p-3 space-y-2 bg-slate-50">
              <textarea
                value={texto} onChange={e => setTexto(e.target.value)} rows={2}
                placeholder="Qué dijo el cliente (ej.: Atendió Luciano, paga el viernes por transferencia)"
                className="w-full text-sm rounded-md border border-slate-300 px-2.5 py-1.5"
              />
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs text-slate-600">Volver a llamar</label>
                <input type="date" value={volver} min={hoy} onChange={e => setVolver(e.target.value)} className="text-sm rounded-md border border-slate-300 px-2 py-1" />
                {[1, 3, 7].map(n => (
                  <button key={n} type="button" onClick={() => setVolver(sumarDias(hoy, n))} className="text-xs px-2 py-1 rounded bg-white ring-1 ring-slate-200 hover:bg-slate-100">
                    +{n} {n === 1 ? 'día' : 'días'}
                  </button>
                ))}
                <div className="flex-1" />
                <button onClick={guardarNota} disabled={ocupado || !texto.trim()} className="px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-semibold disabled:opacity-40">
                  Guardar nota
                </button>
              </div>
            </div>
            {notas.length > 0 && (
              <ul className="mt-3 space-y-2">
                {notas.map(n => (
                  <li key={n.id} className="text-sm border-l-2 border-slate-200 pl-3 group">
                    <div className="text-[11px] text-slate-400 flex items-center gap-2">
                      {horaAR(n.creada_at)}{n.creada_por && <> · {n.creada_por.split('@')[0]}</>}
                      {n.volver_a_llamar && <span className="text-sky-700 font-semibold">· volver a llamar {fechaCorta(n.volver_a_llamar)}</span>}
                      <button
                        onClick={() => confirm('¿Borrar esta nota?') && void hacer(() => borrarNota(n.id))}
                        className="ml-auto opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-600" aria-label="Borrar nota"
                      ><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                    <div className="text-slate-800 whitespace-pre-wrap">{n.texto}</div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h3 className="text-sm font-bold text-slate-900 mb-2">Pagos</h3>
            {f.pagos.length > 0 && (
              <ul className="mb-3 space-y-1">
                {[...f.pagos].sort((a, b) => a.fecha.localeCompare(b.fecha)).map(p => (
                  <li key={p.id} className="flex items-center gap-3 text-sm group">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span className="text-slate-500">{fechaCorta(p.fecha)}</span>
                    <span className="font-semibold text-slate-800">{pesos(p.importe)}</span>
                    <span className="text-xs text-slate-500 flex-1 truncate">{[p.forma, p.nota].filter(Boolean).join(' · ')}</span>
                    <button
                      onClick={() => confirm(`¿Borrar el pago de ${pesos(p.importe)}?`) && void hacer(() => borrarPago(p.id), 'Pago borrado')}
                      className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-600" aria-label="Borrar pago"
                    ><Trash2 className="w-3.5 h-3.5" /></button>
                  </li>
                ))}
              </ul>
            )}
            {s > 0.005 && (
              <div className="rounded-lg ring-1 ring-slate-200 p-3 bg-slate-50 grid grid-cols-2 gap-2">
                <label className="text-xs text-slate-600">Fecha
                  <input type="date" value={pFecha} onChange={e => setPFecha(e.target.value)} className="block w-full text-sm rounded-md border border-slate-300 px-2 py-1 mt-0.5" />
                </label>
                <label className="text-xs text-slate-600">Importe
                  <div className="flex gap-1 mt-0.5">
                    <input inputMode="decimal" value={pImporte} onChange={e => setPImporte(e.target.value)} placeholder="0" className="block w-full text-sm rounded-md border border-slate-300 px-2 py-1" />
                    <button type="button" onClick={() => setPImporte(String(s).replace('.', ','))} className="text-[11px] px-2 rounded bg-white ring-1 ring-slate-200 hover:bg-slate-100 whitespace-nowrap">Todo</button>
                  </div>
                </label>
                <label className="text-xs text-slate-600">Forma
                  <select value={pForma} onChange={e => setPForma(e.target.value)} className="block w-full text-sm rounded-md border border-slate-300 px-2 py-1 mt-0.5 bg-white">
                    <option value="transferencia">Transferencia</option>
                    <option value="cheque">Cheque</option>
                    <option value="efectivo">Efectivo</option>
                    <option value="otro">Otro</option>
                  </select>
                </label>
                <label className="text-xs text-slate-600">Nota
                  <input value={pNota} onChange={e => setPNota(e.target.value)} placeholder="Opcional" className="block w-full text-sm rounded-md border border-slate-300 px-2 py-1 mt-0.5" />
                </label>
                <div className="col-span-2 flex justify-end">
                  <button onClick={guardarPago} disabled={ocupado || !pImporte} className="px-3 py-1.5 rounded-md bg-emerald-600 text-white text-xs font-semibold disabled:opacity-40">
                    Cargar pago
                  </button>
                </div>
              </div>
            )}
          </section>

          {otras.length > 0 && (
            <section>
              <h3 className="text-sm font-bold text-slate-900 mb-2">Otras facturas pendientes de este cliente</h3>
              <ul className="space-y-1">
                {otras.map(o => (
                  <li key={o.id}>
                    <button onClick={() => alElegir(o.id)} className="text-sm text-sky-700 hover:underline">
                      {o.comprobante} · {fechaCorta(o.fecha)} · saldo {pesos(saldo(o))}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="pt-4 border-t border-slate-100">
            <button
              onClick={() => {
                if (!confirm(`¿Borrar la factura ${f.comprobante} de ${f.cliente_nombre}, con sus notas y pagos? No se puede deshacer.`)) return;
                void hacer(async () => { await borrarFactura(f); alCerrar(); }, 'Factura borrada');
              }}
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-red-600"
            >
              <Trash2 className="w-3.5 h-3.5" /> Borrar esta factura (si se cargó por error)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Carga de PDF ──

type Fila = Lectura & {
  estado: 'leyendo' | 'lista' | 'error' | 'repetida' | 'ya_cargada' | 'guardando' | 'guardada';
  motivo?: string;
};

const soloPdf = (archivos: FileList | File[]) =>
  [...archivos].filter(a => /\.pdf$/i.test(a.name) || a.type === 'application/pdf');
const leyendo = (a: File): Fila => ({ archivo: a, factura: null, error: null, estado: 'leyendo' });

function CargaDeFacturas({ iniciales, yaCargadas, alCerrar, alGuardar }: {
  /** Lo que trajo "Revisar carpeta". */
  iniciales: { carpeta: string; archivos: File[]; salteadas: string[] } | null;
  yaCargadas: Set<string>; alCerrar: () => void; alGuardar: () => Promise<void>;
}) {
  const [filas, setFilas] = useState<Fila[]>(() => (iniciales ? soloPdf(iniciales.archivos).map(leyendo) : []));
  const [encima, setEncima] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const leerTodos = async (pdfs: File[]) => {
    for (const a of pdfs) {
      const l = await leerPdf(a);
      setFilas(prev => {
        const clave = l.factura ? `${l.factura.tipo}|${l.factura.letra}|${l.factura.comprobante}` : '';
        const repetidaEnLista = !!clave && prev.some(p => p.archivo !== a && p.factura &&
          `${p.factura.tipo}|${p.factura.letra}|${p.factura.comprobante}` === clave);
        return prev.map(p => {
          if (p.archivo !== a) return p;
          if (l.error) return { ...l, estado: 'error', motivo: l.error };
          if (l.factura!.tipo === 'nota_credito') return { ...l, estado: 'error', motivo: 'Es una nota de crédito: no se carga como factura.' };
          if (yaCargadas.has(clave)) return { ...l, estado: 'ya_cargada', motivo: 'Ya estaba cargada.' };
          if (repetidaEnLista) return { ...l, estado: 'repetida', motivo: 'Está dos veces en esta carga.' };
          return { ...l, estado: 'lista' };
        });
      });
    }
  };

  const agregar = (archivos: FileList | File[]) => {
    const pdfs = soloPdf(archivos);
    if (pdfs.length === 0) return;
    setFilas(prev => [...prev, ...pdfs.map(leyendo)]);
    void leerTodos(pdfs);
  };

  // Lo que trajo la carpeta se lee al abrir.
  const primeraVez = useRef(true);
  useEffect(() => {
    if (!primeraVez.current || !iniciales) return;
    primeraVez.current = false;
    void leerTodos(soloPdf(iniciales.archivos));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  const listas = filas.filter(f => f.estado === 'lista');
  const hayLeyendo = filas.some(f => f.estado === 'leyendo');
  // Las que ya estaban cargadas no se listan: al revisar la carpeta son casi todas.
  const yaEstaban = filas.filter(f => f.estado === 'ya_cargada').length;
  const aMostrar = filas.filter(f => f.estado !== 'ya_cargada');

  const guardar = async () => {
    setGuardando(true);
    let ok = 0;
    for (const fila of listas) {
      setFilas(prev => prev.map(p => (p.archivo === fila.archivo ? { ...p, estado: 'guardando' } : p)));
      try {
        await guardarFactura(fila.factura!, fila.archivo);
        ok++;
        setFilas(prev => prev.map(p => (p.archivo === fila.archivo ? { ...p, estado: 'guardada' } : p)));
      } catch (e) {
        const motivo = e instanceof Error ? e.message : 'No se pudo guardar.';
        setFilas(prev => prev.map(p => (p.archivo === fila.archivo ? { ...p, estado: 'error', motivo } : p)));
      }
    }
    setGuardando(false);
    await alGuardar();
    if (ok) toast.success(`${ok} factura(s) cargada(s)`);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => !guardando && alCerrar()}>
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col bg-white rounded-xl shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-slate-200 flex items-center">
          <h2 className="text-lg font-bold text-slate-900 flex-1">Cargar facturas</h2>
          <button onClick={alCerrar} disabled={guardando} className="p-1 text-slate-400 hover:text-slate-700" aria-label="Cerrar"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-5 overflow-y-auto">
          {iniciales && (
            <div className="mb-4 rounded-lg bg-sky-50 ring-1 ring-sky-200 px-4 py-2.5 text-sm text-sky-900">
              Carpeta <b>{iniciales.carpeta}</b>: {iniciales.archivos.length} PDF
              {hayLeyendo ? ', leyendo…' : <>, {listas.length} nueva(s) y {yaEstaban} que ya estaban cargadas.</>}
              {iniciales.salteadas.length > 0 && (
                <div className="text-xs text-sky-700 mt-0.5">No se revisó: {iniciales.salteadas.join(', ')}.</div>
              )}
            </div>
          )}
          <div
            onDragOver={e => { e.preventDefault(); setEncima(true); }}
            onDragLeave={() => setEncima(false)}
            onDrop={e => { e.preventDefault(); setEncima(false); agregar(e.dataTransfer.files); }}
            onClick={() => input.current?.click()}
            className={`cursor-pointer rounded-xl border-2 border-dashed p-8 text-center transition ${encima ? 'border-sky-400 bg-sky-50' : 'border-slate-300 hover:bg-slate-50'}`}
          >
            <Upload className="w-6 h-6 mx-auto text-slate-400 mb-2" />
            <p className="text-sm text-slate-700 font-semibold">Arrastrá acá los PDF de las facturas</p>
            <p className="text-xs text-slate-500">o hacé clic para elegirlos (podés elegir varios juntos)</p>
            <input ref={input} type="file" accept="application/pdf,.pdf" multiple hidden onChange={e => { if (e.target.files) agregar(e.target.files); e.target.value = ''; }} />
          </div>

          {!iniciales && yaEstaban > 0 && (
            <p className="mt-3 text-xs text-slate-500">{yaEstaban} factura(s) ya estaban cargadas y no se vuelven a guardar.</p>
          )}
          {aMostrar.length > 0 && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase text-slate-400 border-b border-slate-200">
                    <th className="py-2 pr-2">Factura</th>
                    <th className="py-2 pr-2">Cliente</th>
                    <th className="py-2 pr-2">Vend.</th>
                    <th className="py-2 pr-2">Vencimiento</th>
                    <th className="py-2 pr-2 text-right">Total</th>
                    <th className="py-2">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {aMostrar.map((r, i) => {
                    const f = r.factura;
                    return (
                      <tr key={i} className="border-b border-slate-100 align-top">
                        <td className="py-2 pr-2">
                          {f ? <><div className="font-semibold">{f.letra} {f.comprobante}</div><div className="text-xs text-slate-500">{fechaCorta(f.fecha)}</div></>
                            : <span className="text-xs text-slate-500 break-all">{r.archivo.name}</span>}
                        </td>
                        <td className="py-2 pr-2">
                          {f && <><div>{f.cliente_nombre}</div><div className="text-xs text-slate-500">{f.cliente_codigo} · {f.telefono}</div></>}
                        </td>
                        <td className="py-2 pr-2">{f?.vendedor}</td>
                        <td className="py-2 pr-2">
                          {f?.vencimientos.map(v => <div key={v.fecha}>{fechaCorta(v.fecha)}{f.vencimientos.length > 1 && <span className="text-xs text-slate-500"> · {pesos(v.importe)}</span>}</div>)}
                          {f?.condicion && <div className="text-[11px] text-slate-400">{f.condicion}</div>}
                        </td>
                        <td className="py-2 pr-2 text-right font-semibold">{f && pesos(f.total)}</td>
                        <td className="py-2 text-xs">
                          {r.estado === 'leyendo' && <span className="flex items-center gap-1 text-slate-500"><Loader2 className="w-3 h-3 animate-spin" />Leyendo</span>}
                          {r.estado === 'lista' && <span className="text-sky-700 font-semibold">Lista</span>}
                          {r.estado === 'guardando' && <span className="flex items-center gap-1 text-slate-500"><Loader2 className="w-3 h-3 animate-spin" />Guardando</span>}
                          {r.estado === 'guardada' && <span className="text-emerald-700 font-semibold">Guardada</span>}
                          {r.estado === 'repetida' && <span className="text-slate-500">{r.motivo}</span>}
                          {r.estado === 'error' && <span className="text-red-700">{r.motivo}</span>}
                          {f?.avisos.map(a => <div key={a} className="flex gap-1 text-amber-700 mt-0.5"><AlertTriangle className="w-3 h-3 flex-shrink-0 mt-0.5" />{a}</div>)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 flex items-center gap-3">
          <p className="text-xs text-slate-500 flex-1">Revisá que los datos coincidan con la factura antes de guardar.</p>
          <button onClick={alCerrar} disabled={guardando} className="px-3 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100">Cerrar</button>
          <button
            onClick={() => void guardar()}
            disabled={guardando || hayLeyendo || listas.length === 0}
            className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold disabled:opacity-40"
          >
            {guardando ? 'Guardando…' : `Guardar ${listas.length} factura(s)`}
          </button>
        </div>
      </div>
    </div>
  );
}
