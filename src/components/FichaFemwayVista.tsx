import { Fragment, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, Pencil, X } from 'lucide-react';
import { fmtNum, fmtPesos, type Vendedor } from '../lib/adminOrders';
import {
  guardarClienteFemway, traerClienteDeFemavi,
  type DatosClienteFemway, type DiferenciaFemavi, type FichaFemway,
} from '../lib/femway';

// La ficha de un cliente de FemWay, armada igual que la de FEMAVI: los datos
// del ABM y el historial de compras, nada más. La usan el admin y el vendedor;
// el vendedor la ve sin poder editar, igual que en FEMAVI.

const fecha = (iso: string | null) =>
  iso ? new Date(iso.length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';

function Dato({ rotulo, valor }: { rotulo: string; valor: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">{rotulo}</div>
      <div className="text-sm text-slate-800">{valor || '—'}</div>
    </div>
  );
}

interface Props {
  ficha: FichaFemway;
  nombreVendedor: (cod: string | null) => string;
  /**
   * Si el cliente también es de FEMAVI. Es cosa de administración: al vendedor
   * de FemWay no le aporta y lo confunde, así que solo se muestra en el admin.
   */
  mostrarFemavi?: boolean;
  /**
   * Deja al vendedor escribir la nota del cliente. Es lo único que puede tocar
   * de la ficha; el resto de los datos los maneja administración.
   */
  guardarNota?: (notas: string) => Promise<void>;
  /** Solo administración edita los datos del cliente. */
  vendedores?: Vendedor[];
  alGuardar?: () => void;
}

/** Montarla con key={codigo} para que el estado se reinicie al cambiar de cliente. */
export default function FichaFemwayVista({ ficha, nombreVendedor, mostrarFemavi, guardarNota, vendedores, alGuardar }: Props) {
  const [editando, setEditando] = useState(false);
  const [abiertos, setAbiertos] = useState<Set<number>>(new Set());
  const [anio, setAnio] = useState<number | 'todos'>('todos');

  const puedeEditar = !!vendedores && !!alGuardar;
  const c = ficha.cliente;
  const r = ficha.resumen;
  const anios = [...new Set((ficha.pedidos ?? []).map(p => (p.fecha ?? '').slice(0, 4)).filter(Boolean))].sort().reverse();
  const pedidos = (ficha.pedidos ?? []).filter(p => anio === 'todos' || (p.fecha ?? '').startsWith(String(anio)));
  const alternar = (id: number) =>
    setAbiertos(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <>
      <div className="mb-5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold text-slate-900">{c.razon_social}</h1>
          {mostrarFemavi && c.origen === 'femavi' && (
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ring-1 ${c.pasado_el
              ? 'bg-sky-50 text-sky-700 ring-sky-200'
              : 'bg-amber-50 text-amber-800 ring-amber-200'}`}>
              También en FEMAVI{c.pasado_el ? '' : ' · sin confirmar'}
            </span>
          )}
        </div>
        <div className="text-sm text-slate-500">
          Cód. {c.codigo} · CUIT {c.cuit ?? '—'} · {nombreVendedor(c.vendedor)} · Zona {c.zona ?? '—'}
        </div>
      </div>

      {/* La copia de FemWay no coincide con el sistema viejo */}
      {mostrarFemavi && (ficha.diferencias?.length ?? 0) > 0 && (
        <AvisoDiferencias
          codigo={c.codigo}
          diferencias={ficha.diferencias!}
          alTraer={puedeEditar ? alGuardar : undefined}
        />
      )}

      {/* Datos del cliente, el ABM */}
      <section className="rounded-xl bg-white border border-slate-200 p-4 mb-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-slate-700">Datos del cliente</h2>
          {puedeEditar && (
            <button onClick={() => setEditando(e => !e)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900">
              {editando ? <><X className="w-3.5 h-3.5" /> Cancelar</> : <><Pencil className="w-3.5 h-3.5" /> Editar</>}
            </button>
          )}
        </div>

        {editando && puedeEditar ? (
          <FormularioDatos
            cliente={c}
            vendedores={vendedores!.filter(v => v.proyecto === 'femway' && v.active)}
            onListo={() => { setEditando(false); alGuardar!(); }}
          />
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-3">
            <Dato rotulo="Domicilio" valor={c.domicilio} />
            <Dato rotulo="Localidad" valor={c.localidad} />
            <Dato rotulo="Teléfonos" valor={c.telefonos} />
            <Dato rotulo="Responsable de compras" valor={c.resp_compras} />
            <Dato rotulo="Cliente desde" valor={fecha(r?.primera_compra ?? c.pasado_el)} />
            <Dato rotulo="Última compra" valor={fecha(r?.ultima_compra ?? null)} />
            <Dato rotulo="Entrega" valor={[c.entrega_domicilio, c.entrega_localidad].filter(Boolean).join(', ')} />
            <Dato rotulo="Teléfono de entrega" valor={c.entrega_telefono} />
            <Dato rotulo="Zona" valor={c.zona} />
            {c.descuento_tolerado != null && (
              <Dato rotulo="Descuento acordado" valor={`${c.descuento_tolerado}% sobre la lista`} />
            )}
            {mostrarFemavi && c.origen === 'femavi' && <Dato rotulo="Código en FEMAVI" valor={c.cliente_femavi} />}
            {/* Con guardarNota la nota va aparte, para poder escribirla. */}
            {!guardarNota && <Dato rotulo="Notas" valor={c.notas} />}
          </div>
        )}

        {guardarNota && !editando && <Notas notas={c.notas} guardar={guardarNota} />}
      </section>

      {/* Historial de compras */}
      <section className="rounded-xl bg-white border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-sm font-bold text-slate-700">Historial de compras</h2>
          {anios.length > 1 && (
            <select value={anio} onChange={e => setAnio(e.target.value === 'todos' ? 'todos' : Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700">
              <option value="todos">Todos los años</option>
              {anios.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
          )}
        </div>

        {pedidos.length === 0 ? <p className="text-sm text-slate-400">Sin compras.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[620px]">
              <thead className="text-[11px] text-slate-500 uppercase">
                <tr>
                  <th className="w-6" />
                  <th className="text-left py-2">Fecha</th>
                  <th className="text-left py-2">Pedido</th>
                  <th className="text-right py-2">L/kg</th>
                  <th className="text-right py-2">Total</th>
                </tr>
              </thead>
              <tbody>
                {pedidos.map(p => {
                  const abierto = abiertos.has(p.id);
                  const kilos = (p.items ?? []).reduce((s, x) => s + (Number(x.quantity) || 0), 0);
                  return (
                    <Fragment key={p.id}>
                      <tr onClick={() => alternar(p.id)} className="border-t border-slate-100 cursor-pointer hover:bg-slate-50">
                        <td className="py-2 text-slate-400">{abierto ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}</td>
                        <td className="py-2 whitespace-nowrap">{fecha(p.fecha)}</td>
                        <td className="py-2">
                          {p.numero}
                          {/* Se cargó como cliente nuevo: se le atribuye por el CUIT. */}
                          {p.sin_codigo && <span className="ml-1.5 text-[10px] text-slate-400">por CUIT</span>}
                          {/* Solo lo ve administración: al vendedor no le llegan los sin aprobar. */}
                          {p.estado === 'recibido' && <span className="ml-1.5 text-[10px] font-semibold text-amber-700">Recibido</span>}
                          {p.estado === 'a_confirmar' && <span className="ml-1.5 text-[10px] font-semibold text-violet-700">A confirmar</span>}
                          {p.estado === 'diferido' && <span className="ml-1.5 text-[10px] font-semibold text-orange-700">Diferido</span>}
                        </td>
                        <td className="py-2 text-right font-semibold">{fmtNum(kilos)}</td>
                        <td className="py-2 text-right">{fmtPesos.format(Number(p.total) || 0)}</td>
                      </tr>
                      {abierto && (
                        <tr className="bg-slate-50">
                          <td />
                          <td colSpan={4} className="py-2">
                            <table className="w-full text-xs">
                              <thead className="text-slate-400 uppercase">
                                <tr>
                                  <th className="text-left py-1">Producto</th>
                                  <th className="text-right">Envase</th>
                                  <th className="text-right">L/kg</th>
                                  <th className="text-right">Precio</th>
                                  <th className="text-right">Importe</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(p.items ?? []).map((it, i) => {
                                  const bonif = Number(it.quantity) < 0;
                                  return (
                                    <tr key={i} className={`border-t border-slate-200 ${bonif ? 'text-emerald-700 font-semibold' : ''}`}>
                                      <td className="py-1">{bonif ? 'BONIFICACIÓN — ' : ''}{it.product}</td>
                                      <td className="text-right">{it.presentation || '—'}</td>
                                      <td className="text-right">{fmtNum(Number(it.quantity) || 0)}</td>
                                      <td className="text-right">{fmtPesos.format(Number(it.unit_price) || 0)}</td>
                                      <td className="text-right">{fmtPesos.format(Number(it.line_total) || 0)}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-slate-400 mt-3">
          Las bonificaciones van en verde y restan. Los pedidos rechazados no se cuentan.
        </p>
      </section>
    </>
  );
}

// ── Aviso de diferencias con el sistema viejo ──
// El cliente que vino de FEMAVI se copió una sola vez. Si después se corrigió
// en el sistema viejo, la ficha de FemWay quedó con el dato de antes y la
// planilla del vendedor se llena con ese. Pasó con TALOS S.R.L.: se facturó
// una dirección vieja. No se refresca solo porque acá se editan datos a mano.

function AvisoDiferencias({ codigo, diferencias, alTraer }: {
  codigo: string; diferencias: DiferenciaFemavi[]; alTraer?: () => void;
}) {
  const [trayendo, setTrayendo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const traer = async () => {
    setTrayendo(true);
    setError(null);
    try {
      await traerClienteDeFemavi(codigo);
      alTraer!();
    } catch (e) {
      setError((e as Error).message);
      setTrayendo(false);
    }
  };

  return (
    <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 mb-6">
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-amber-900">No coincide con el sistema viejo</h2>
          <p className="text-xs text-amber-800 mt-0.5">
            Estos datos son los que usa la planilla del vendedor. Si el bueno es el del sistema
            viejo, traelo; si el bueno es este, hay que corregir el cliente en el sistema viejo.
          </p>

          <table className="mt-3 text-sm">
            <thead className="text-[10px] text-amber-700 uppercase tracking-wide">
              <tr>
                <th className="text-left pr-6 pb-1">Dato</th>
                <th className="text-left pr-6 pb-1">En FemWay</th>
                <th className="text-left pb-1">En el sistema viejo</th>
              </tr>
            </thead>
            <tbody>
              {diferencias.map(d => (
                <tr key={d.campo} className="border-t border-amber-200/70">
                  <td className="pr-6 py-1 text-amber-900 font-semibold whitespace-nowrap">{d.campo}</td>
                  <td className="pr-6 py-1 text-amber-900">{d.femway || '—'}</td>
                  <td className="py-1 text-amber-900">{d.femavi || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {error && <div className="mt-3 text-sm text-red-700">{error}</div>}

          {alTraer && (
            <button onClick={traer} disabled={trayendo}
              className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-700 text-white text-sm font-semibold hover:bg-amber-800 disabled:opacity-40">
              {trayendo && <Loader2 className="w-4 h-4 animate-spin" />} Traer del sistema viejo
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Edición de los datos ──

function FormularioDatos({ cliente, vendedores, onListo }: {
  cliente: DatosClienteFemway; vendedores: Vendedor[]; onListo: () => void;
}) {
  const [f, setF] = useState({
    razon_social: cliente.razon_social ?? '', cuit: cliente.cuit ?? '',
    domicilio: cliente.domicilio ?? '', localidad: cliente.localidad ?? '',
    telefonos: cliente.telefonos ?? '', resp_compras: cliente.resp_compras ?? '',
    entrega_domicilio: cliente.entrega_domicilio ?? '', entrega_localidad: cliente.entrega_localidad ?? '',
    entrega_telefono: cliente.entrega_telefono ?? '', zona: cliente.zona ?? '',
    vendedor: cliente.vendedor ?? '', notas: cliente.notas ?? '',
    descuento_tolerado: cliente.descuento_tolerado != null ? String(cliente.descuento_tolerado) : '',
  });
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const campo = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 w-full mt-1';
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF(p => ({ ...p, [k]: e.target.value }));

  const guardar = async () => {
    setGuardando(true);
    setError(null);
    try {
      await guardarClienteFemway({ codigo: cliente.codigo, ...f });
      onListo();
    } catch (e) {
      setError((e as Error).message);
      setGuardando(false);
    }
  };

  const Campo = ({ rot, k }: { rot: string; k: keyof typeof f }) => (
    <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">
      {rot}
      <input value={f[k]} onChange={set(k)} className={campo} />
    </label>
  );

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-3">
        <Campo rot="Razón social" k="razon_social" />
        <Campo rot="CUIT" k="cuit" />
        <Campo rot="Domicilio" k="domicilio" />
        <Campo rot="Localidad" k="localidad" />
        <Campo rot="Teléfonos" k="telefonos" />
        <Campo rot="Responsable de compras" k="resp_compras" />
        <Campo rot="Domicilio de entrega" k="entrega_domicilio" />
        <Campo rot="Localidad de entrega" k="entrega_localidad" />
        <Campo rot="Teléfono de entrega" k="entrega_telefono" />
        <Campo rot="Zona" k="zona" />
        <label className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide">
          Vendedor
          <select value={f.vendedor} onChange={set('vendedor')} className={campo}>
            <option value="">—</option>
            {vendedores.map(v => <option key={v.code} value={v.code}>{v.name} ({v.code})</option>)}
          </select>
        </label>
        {/* Un distribuidor trabaja con su descuento: así no salta la alerta de
            precio en cada pedido suyo. Vacío = el 20% general. */}
        <Campo rot="Descuento acordado (%)" k="descuento_tolerado" />
        <Campo rot="Notas" k="notas" />
      </div>

      {error && <div className="mt-3 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">{error}</div>}

      <button onClick={guardar} disabled={!f.razon_social.trim() || guardando}
        className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-40">
        {guardando && <Loader2 className="w-4 h-4 animate-spin" />} Guardar
      </button>
    </>
  );
}

// ── Notas del vendedor ──
// Lo único que el vendedor puede escribir en la ficha. Es la misma nota que ve
// administración: si anota algo, del otro lado se lee.

function Notas({ notas, guardar }: { notas: string | null; guardar: (n: string) => Promise<void> }) {
  const [texto, setTexto] = useState(notas ?? '');
  const [guardando, setGuardando] = useState(false);
  const [guardado, setGuardado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cambiado = texto !== (notas ?? '');

  const alGuardar = async () => {
    setGuardando(true);
    setError(null);
    try {
      await guardar(texto);
      setGuardado(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="mt-4 pt-4 border-t border-slate-100">
      <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide mb-1">Notas</div>
      <textarea
        value={texto}
        onChange={e => { setTexto(e.target.value); setGuardado(false); }}
        rows={3}
        placeholder="Lo que quieras recordar de este cliente: con quién hablar, cuándo pasar, qué le interesa…"
        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
      />
      <div className="flex items-center gap-3 mt-2">
        <button onClick={alGuardar} disabled={!cambiado || guardando}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-40">
          {guardando && <Loader2 className="w-4 h-4 animate-spin" />} Guardar nota
        </button>
        {guardado && !cambiado && <span className="text-xs text-emerald-700 font-semibold">Guardada</span>}
        {error && <span className="text-xs text-red-700">{error}</span>}
      </div>
    </div>
  );
}
