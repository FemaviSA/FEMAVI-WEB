import { useCallback, useEffect, useMemo, useState } from 'react';
import { NOMBRE_PROYECTO, PROYECTOS, type Proyecto } from '../../lib/proyectos';
import { Check, Download, Loader2, Plus, Printer, RefreshCw, Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AdminLayout } from '../../components/AdminLayout';
import { useProyectoAdmin } from '../../hooks/useProyectoAdmin';
import PedidoDetalle, { ChipEstado } from './PedidoDetalle';
import {
  type Pedido, type Vendedor, type Estado, ESTADOS, ETIQUETA_ESTADO,
  listarPedidos, listarVendedores, volumenDe, fmtNum, fmtPesos, fmtFecha, exportarCsv,
  diasHasta, fmtDia, paraImprimir, marcarImpreso,
} from '../../lib/adminOrders';

/**
 * El recuadro de cuándo sale un diferido: rojo si es hoy o ya pasó, amarillo
 * si falta una semana o menos, gris si falta más. Es para ver de un vistazo,
 * scrolleando la solapa, cuál hay que mandar.
 */
function SaleEl({ fecha }: { fecha: string }) {
  const dias = diasHasta(fecha);
  const tono = dias <= 0 ? 'bg-red-50 ring-red-300 text-red-800'
    : dias <= 7 ? 'bg-amber-50 ring-amber-300 text-amber-900'
      : 'bg-slate-50 ring-slate-200 text-slate-700';
  return (
    <div className={`inline-block rounded-lg ring-1 px-3 py-1.5 text-center min-w-[104px] ${tono}`}>
      <div className="text-sm font-bold whitespace-nowrap">{fmtDia(fecha)}</div>
      <div className="text-[11px] font-semibold">
        {dias === 0 ? 'sale hoy' : dias < 0 ? `se pasó ${-dias} día${dias === -1 ? '' : 's'}` : `faltan ${dias} día${dias === 1 ? '' : 's'}`}
      </div>
    </div>
  );
}

// "Para imprimir" no es un estado: son los aprobados que nadie marcó como impresos.
type Pestaña = Estado | 'todos' | 'imprimir';

// Día en hora argentina (AAAA-MM-DD). Con toISOString un pedido de las 22 hs
// caería en el día siguiente.
const diaAR = (d: Date | string) =>
  new Date(d).toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' });
const hoy = () => diaAR(new Date());

export default function Pedidos() {
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [vendedores, setVendedores] = useState<Vendedor[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Arranca en "Recibidos": lo primero que hay que mirar es lo que espera aprobación.
  const [pestaña, setPestaña] = useState<Pestaña>('recibido');
  // FEMAVI y FemWay se miran por separado, nunca juntos: es el corte de más arriba.
  const [proyectoElegido, setProyecto] = useState<Proyecto>('femavi');
  // El admin limitado a un proyecto (la secretaria de FemWay) no elige: ve el suyo.
  const { proyecto: proyectoFijo } = useProyectoAdmin();
  const proyecto = proyectoFijo ?? proyectoElegido;
  // Equipo de vendedores o distribuidores: nunca juntos, igual que los proyectos.
  const [canal, setCanal] = useState<'vendedores' | 'distribucion' | 'todo'>('vendedores');
  const [vendedor, setVendedor] = useState('');
  const [cuenta, setCuenta] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [abierto, setAbierto] = useState<number | null>(null);

  const cargar = useCallback(async () => {
    setError(null);
    try {
      const [p, v] = await Promise.all([listarPedidos(), listarVendedores()]);
      setPedidos(p);
      setVendedores(v);
    } catch (e: any) {
      setError(e?.message ?? 'No se pudieron cargar los pedidos.');
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const nombreVendedor = useCallback((code: string | null) => {
    if (!code) return 'Web (cliente)';
    const v = vendedores.find(x => x.code === code);
    return v ? `${v.name} (${code})` : `Agente ${code}`;
  }, [vendedores]);

  // Un distribuidor nos compra para revender: su facturación no es la del
  // equipo y se mira aparte. Hoy solo Sposito (61) en FemWay.
  const distribuidores = useMemo(
    () => new Set(vendedores.filter(v => v.es_distribuidor).map(v => v.code)),
    [vendedores],
  );
  const hayDistribuidores = useMemo(
    () => vendedores.some(v => v.es_distribuidor && v.proyecto === proyecto),
    [vendedores, proyecto],
  );
  const esDeDistribuidor = (p: Pedido) => distribuidores.has(p.seller_code ?? '');

  // Todo menos el estado: sobre esto se cuentan las pestañas.
  const filtradosSinEstado = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return pedidos.filter(p => {
      if (p.proyecto !== proyecto) return false;
      if (canal !== 'todo' && esDeDistribuidor(p) !== (canal === 'distribucion')) return false;
      if (vendedor && (p.seller_code ?? '') !== vendedor) return false;
      if (cuenta && p.account !== cuenta) return false;
      const dia = diaAR(p.created_at);
      if (desde && dia < desde) return false;
      if (hasta && dia > hasta) return false;
      if (q) {
        const texto = [p.order_number, p.company, p.client_code, p.bill_city, p.cuit].join(' ').toLowerCase();
        if (!texto.includes(q)) return false;
      }
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pedidos, proyecto, canal, distribuidores, vendedor, cuenta, desde, hasta, busqueda]);

  const conteo = useMemo(() => {
    const c: Record<string, number> = { todos: filtradosSinEstado.length };
    for (const e of ESTADOS) c[e] = 0;
    c.imprimir = 0;
    for (const p of filtradosSinEstado) {
      c[p.status] = (c[p.status] ?? 0) + 1;
      if (paraImprimir(p)) c.imprimir++;
    }
    return c;
  }, [filtradosSinEstado]);

  const visibles = useMemo(() => {
    const lista = pestaña === 'todos' ? filtradosSinEstado
      : pestaña === 'imprimir' ? filtradosSinEstado.filter(paraImprimir)
        : filtradosSinEstado.filter(p => p.status === pestaña);
    // Para imprimir: el que se aprobó primero arriba, que es el que más espera.
    if (pestaña === 'imprimir') {
      return [...lista].sort((a, b) => (a.aprobado_notificado_at ?? a.status_changed_at ?? '')
        .localeCompare(b.aprobado_notificado_at ?? b.status_changed_at ?? ''));
    }
    // Diferidos: por el día en que salen, el más cercano arriba.
    if (pestaña === 'diferido') {
      return [...lista].sort((a, b) => (a.diferido_para ?? '9999').localeCompare(b.diferido_para ?? '9999'));
    }
    return lista;
  }, [filtradosSinEstado, pestaña]);
  const verSale = pestaña === 'diferido';
  const verImprimir = pestaña === 'imprimir';
  const [marcando, setMarcando] = useState<number | null>(null);
  const yaImpreso = async (id: number) => {
    setMarcando(id);
    try {
      await marcarImpreso(id, true);
      await cargar();
    } catch (e: any) {
      setError(e?.message ?? 'No se pudo marcar.');
    } finally {
      setMarcando(null);
    }
  };

  // Los rechazados no suman, salvo que se esté mirando justamente esa pestaña.
  const totales = useMemo(() => {
    const t = { pesos: 0, volumen: 0, bonificado: 0 };
    for (const p of visibles) {
      if (p.status === 'rechazado' && pestaña !== 'rechazado') continue;
      const v = volumenDe(p.items);
      t.pesos += Number(p.total) || 0;
      t.volumen += v.volumen; t.bonificado += v.bonificado;
    }
    return t;
  }, [visibles, pestaña]);

  const pedidoAbierto = pedidos.find(p => p.id === abierto) ?? null;
  const hayFiltros = vendedor || cuenta || desde || hasta || busqueda;

  const campo = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700';

  return (
    <AdminLayout
      crumbs={[{ label: 'Pedidos' }]}
      actions={
        <div className="flex gap-2">
          {/* Los pedidos que llegan por mail se cargan a mano desde acá. */}
          <Link to="/admin/pedidos/nuevo"
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm text-slate-700 hover:bg-slate-50">
            <Plus className="w-4 h-4" /> Cargar pedido
          </Link>
          <button onClick={() => { setCargando(true); cargar(); }}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm text-slate-700 hover:bg-slate-50">
            <RefreshCw className="w-4 h-4" /> Actualizar
          </button>
          <button onClick={() => exportarCsv(visibles, nombreVendedor)} disabled={!visibles.length}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-40">
            <Download className="w-4 h-4" /> Exportar a Excel
          </button>
        </div>
      }
    >
      {/* Proyecto: el corte principal. Lo de cada uno se mide aparte. */}
      <div className="flex gap-2 mb-4">
        {(proyectoFijo ? [] : PROYECTOS).map(k => {
          const nuevos = pedidos.filter(p => p.proyecto === k && p.status === 'recibido').length;
          const sinImprimir = pedidos.filter(p => p.proyecto === k && paraImprimir(p)).length;
          const activo = proyecto === k;
          return (
            <button key={k} onClick={() => setProyecto(k)}
              className={`px-4 py-2 rounded-lg text-sm font-bold transition ring-1 ${activo
                ? (k === 'femway' ? 'bg-violet-600 text-white ring-violet-600' : 'bg-sky-600 text-white ring-sky-600')
                : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'}`}>
              {NOMBRE_PROYECTO[k]}
              {nuevos > 0 && (
                <span className={`ml-2 px-1.5 py-0.5 rounded-full text-[10px] ${activo ? 'bg-white/20' : 'bg-amber-500 text-white'}`}>
                  {nuevos}
                </span>
              )}
              {sinImprimir > 0 && (
                <span title="Aprobados sin imprimir"
                  className="ml-1 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] bg-red-600 text-white">
                  <Printer className="w-2.5 h-2.5" />{sinImprimir}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Equipo o distribución: lo que vende el equipo no se mezcla con lo que
          nos compra un distribuidor para revender. */}
      {hayDistribuidores && (
        <div className="inline-flex gap-1 p-1 mb-4 rounded-lg bg-slate-100">
          {([
            ['vendedores', 'Vendedores'],
            ['distribucion', `Distribución ${NOMBRE_PROYECTO[proyecto]}`],
            ['todo', 'Todo junto'],
          ] as const).map(([k, rot]) => (
            <button key={k} onClick={() => { setCanal(k); setVendedor(''); }}
              className={`px-3 py-1.5 rounded-md text-sm font-semibold transition ${canal === k
                ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}>
              {rot}
            </button>
          ))}
        </div>
      )}

      {/* Pestañas por estado */}
      <div className="flex gap-1 overflow-x-auto pb-1 mb-4">
        {/* Lo aprobado que nadie imprimió: en rojo mientras haya alguno. */}
        <button onClick={() => setPestaña('imprimir')}
          className={`whitespace-nowrap inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold transition ${
            pestaña === 'imprimir' ? 'bg-red-600 text-white'
              : conteo.imprimir ? 'bg-red-50 text-red-700 ring-1 ring-red-200 hover:bg-red-100'
                : 'text-slate-600 hover:bg-slate-100'}`}>
          <Printer className="w-4 h-4" /> Para imprimir
          <span className={`ml-1 text-xs ${pestaña === 'imprimir' ? 'text-red-100' : conteo.imprimir ? 'text-red-600 font-bold' : 'text-slate-400'}`}>{conteo.imprimir ?? 0}</span>
        </button>
        <span className="w-px bg-slate-200 mx-1" />
        {(['recibido', 'a_confirmar', 'diferido', 'aprobado', 'rechazado', 'todos'] as const).map(e => (
          <button key={e} onClick={() => setPestaña(e)}
            className={`whitespace-nowrap px-3 py-2 rounded-lg text-sm font-medium transition ${
              pestaña === e ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
            {e === 'todos' ? 'Todos' : ETIQUETA_ESTADO[e]}
            <span className={`ml-2 text-xs ${pestaña === e ? 'text-slate-300' : 'text-slate-400'}`}>{conteo[e] ?? 0}</span>
          </button>
        ))}
      </div>

      {/* Filtros */}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="N°, cliente, CUIT, ciudad…"
            className={campo + ' pl-9 w-56'} />
        </div>
        <select value={vendedor} onChange={e => setVendedor(e.target.value)} className={campo}>
          <option value="">
            {canal === 'distribucion' ? 'Todos los distribuidores'
              : canal === 'todo' ? 'Todos' : 'Todos los vendedores'}
          </option>
          {/* Solo los del proyecto y del canal que se está mirando. */}
          {vendedores
            .filter(v => v.proyecto === proyecto
              && (canal === 'todo' || !!v.es_distribuidor === (canal === 'distribucion')))
            .map(v => <option key={v.code} value={v.code}>{v.name} ({v.code})</option>)}
        </select>
        <select value={cuenta} onChange={e => setCuenta(e.target.value)} className={campo}>
          <option value="">C1 y C2</option>
          <option value="C1">C1</option>
          <option value="C2">C2</option>
        </select>
        <input type="date" value={desde} max={hasta || hoy()} onChange={e => setDesde(e.target.value)} className={campo} title="Desde" />
        <input type="date" value={hasta} min={desde} onChange={e => setHasta(e.target.value)} className={campo} title="Hasta" />
        {hayFiltros && (
          <button onClick={() => { setVendedor(''); setCuenta(''); setDesde(''); setHasta(''); setBusqueda(''); }}
            className="text-sm text-slate-500 underline px-2">Limpiar</button>
        )}
      </div>

      {/* Totales de lo que se está viendo */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        {[
          { r: 'Pedidos', v: fmtNum(visibles.length) },
          { r: 'Facturación', v: fmtPesos.format(totales.pesos) },
          { r: 'Volumen L/kg', v: fmtNum(totales.volumen) },
          { r: 'Bonificado L/kg', v: fmtNum(totales.bonificado) },
        ].map(t => (
          <div key={t.r} className="rounded-xl bg-white border border-slate-200 px-4 py-3">
            <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">{t.r}</div>
            <div className="text-xl font-bold text-slate-900">{t.v}</div>
          </div>
        ))}
      </div>

      {error && <div className="mb-4 rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>}

      {/* Lista */}
      <div className="rounded-xl bg-white border border-slate-200 overflow-x-auto">
        {cargando ? (
          <div className="flex items-center gap-2 p-8 text-slate-500 text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Cargando…</div>
        ) : visibles.length === 0 ? (
          <div className="p-8 text-center text-slate-500 text-sm">
            {pedidos.length === 0 ? 'Todavía no entró ningún pedido.'
              : verImprimir && !hayFiltros ? 'Está todo impreso.' : 'No hay pedidos con estos filtros.'}
          </div>
        ) : (
          <table className="w-full text-sm min-w-[820px]">
            <thead className="bg-slate-50 text-[11px] text-slate-500 uppercase tracking-wide">
              <tr>
                {verSale && <th className="text-left px-4 py-3">Sale</th>}
                <th className="text-left px-4 py-3">N°</th>
                <th className="text-left px-4 py-3">Fecha</th>
                <th className="text-left px-4 py-3">Vendedor</th>
                <th className="text-left px-4 py-3">Cliente</th>
                <th className="text-left px-4 py-3">Cta.</th>
                <th className="text-right px-4 py-3">Volumen</th>
                <th className="text-right px-4 py-3">Total</th>
                <th className="text-left px-4 py-3">{verImprimir ? 'Aprobado' : 'Estado'}</th>
                {verImprimir && <th className="px-4 py-3" />}
              </tr>
            </thead>
            <tbody>
              {visibles.map(p => {
                const v = volumenDe(p.items);
                return (
                  <tr key={p.id} onClick={() => setAbierto(p.id)} className="border-t border-slate-100 hover:bg-slate-50 cursor-pointer">
                    {verSale && (
                      <td className="px-4 py-3">{p.diferido_para ? <SaleEl fecha={p.diferido_para} /> : '—'}</td>
                    )}
                    <td className="px-4 py-3 font-semibold text-slate-900">{p.order_number ?? '—'}</td>
                    <td className="px-4 py-3 text-slate-500 whitespace-nowrap">{fmtFecha(p.created_at)}</td>
                    <td className="px-4 py-3 text-slate-700">
                      {nombreVendedor(p.seller_code)}
                      {p.compartido_con && (
                        <span className="block text-[11px] font-semibold text-violet-700">con {nombreVendedor(p.compartido_con)}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-900">
                      {p.company ?? '—'}
                      {p.is_new_client
                        ? <span className="ml-2 text-[10px] font-bold text-amber-700 bg-amber-50 ring-1 ring-amber-200 px-1.5 py-0.5 rounded">NUEVO</span>
                        : p.client_code && <span className="ml-2 text-xs text-slate-400">#{p.client_code}</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-500 font-semibold">{p.account ?? '—'}</td>
                    <td className="px-4 py-3 text-right text-slate-600 whitespace-nowrap">
                      {v.volumen ? `${fmtNum(v.volumen)} L/kg` : '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-slate-900 whitespace-nowrap">{fmtPesos.format(Number(p.total) || 0)}</td>
                    {verImprimir ? (
                      <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                        {p.aprobado_notificado_at ? fmtFecha(p.aprobado_notificado_at) : 'sin mail'}
                      </td>
                    ) : (
                    <td className="px-4 py-3">
                      <ChipEstado estado={p.status} />
                      {/* En las otras solapas, el diferido dice igual cuándo sale. */}
                      {!verSale && p.status === 'diferido' && p.diferido_para && (
                        <span className="block mt-1 text-[11px] font-semibold text-orange-700 whitespace-nowrap">sale {fmtDia(p.diferido_para)}</span>
                      )}
                      {/* ARCA no informó la condición de IVA y el vendedor ya
                          no la elige: hay que completarla desde el pedido.
                          Solo en el cliente nuevo: de uno que ya existe, la
                          condición la tiene su ficha del sistema viejo. */}
                      {!p.tax_condition && p.is_new_client && p.status !== 'rechazado' && (
                        <span className="block mt-1 text-[10px] font-bold text-amber-700 bg-amber-50 ring-1 ring-amber-200 px-1.5 py-0.5 rounded w-fit">
                          FALTA IVA
                        </span>
                      )}
                    </td>
                    )}
                    {verImprimir && (
                      <td className="px-4 py-3 text-right">
                        <button disabled={marcando === p.id}
                          onClick={e => { e.stopPropagation(); yaImpreso(p.id); }}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50">
                          {marcando === p.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                          Ya lo imprimí
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {pedidoAbierto && (
        <PedidoDetalle
          pedido={pedidoAbierto}
          vendedor={nombreVendedor(pedidoAbierto.seller_code)}
          compartidoCon={pedidoAbierto.compartido_con ? nombreVendedor(pedidoAbierto.compartido_con) : null}
          onCerrar={() => setAbierto(null)}
          onCambio={cargar}
        />
      )}
    </AdminLayout>
  );
}
