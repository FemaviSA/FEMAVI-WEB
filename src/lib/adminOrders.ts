import { supabase } from './supabase';
import { NOMBRE_PROYECTO, type Proyecto } from './proyectos';
import type { OrderCreated, OrderInput } from './orders';

// Ingresado, facturado y entregado se sacaron el 01/10/2026: no se usan, y la
// base ya no los acepta. "A confirmar" se agregó el 27/10/2026: el pedido está
// bien cargado pero falta que el cliente lo confirme, así que todavía no le
// suma a la facturación del vendedor. "Diferido" se agregó el 10/12/2026: el
// pedido es para mandar más adelante; administración lo pasa a mano con la
// fecha en que sale, y recién al aprobarlo ese día suma y se le pone ciclo.
export const ESTADOS = ['recibido', 'a_confirmar', 'diferido', 'aprobado', 'rechazado'] as const;
export type Estado = (typeof ESTADOS)[number];
export type { Proyecto };

export const ETIQUETA_ESTADO: Record<Estado, string> = {
  recibido: 'Recibido',
  a_confirmar: 'A confirmar',
  diferido: 'Diferido',
  aprobado: 'Aprobado',
  rechazado: 'Rechazado',
};

/** El paso siguiente de cada estado, y cómo se llama el botón que lo da. */
export const SIGUIENTE: Partial<Record<Estado, { estado: Estado; accion: string }>> = {
  recibido: { estado: 'aprobado', accion: 'Aprobar' },
  a_confirmar: { estado: 'aprobado', accion: 'El cliente confirmó: aprobar' },
  diferido: { estado: 'aprobado', accion: 'Sale ahora: aprobar' },
};

export interface ItemPedido {
  product: string;
  presentation?: string | null;
  quantity: number;
  unit_price?: number | null;
}

export interface Pedido {
  id: number;
  /** FEMAVI o FemWay. Nunca se mezclan en pantalla ni en los totales. */
  proyecto: Proyecto;
  order_number: string | null;
  created_at: string;
  status: Estado;
  status_changed_at: string | null;
  rejection_reason: string | null;
  seller_code: string | null;
  account: string | null;
  sales_cycle: string | null;
  purchase_order: string | null;
  ship_date: string | null;
  /** Con quién salió en dupla. El pedido es entero de seller_code. */
  compartido_con: string | null;
  is_new_client: boolean;
  client_code: string | null;
  company: string | null;
  client_name: string | null;
  email: string | null;
  phone: string | null;
  bill_address: string | null;
  bill_city: string | null;
  tax_condition: string | null;
  cuit: string | null;
  payment_terms: string | null;
  delivery_address: string | null;
  ship_phone: string | null;
  ship_city: string | null;
  ship_contact: string | null;
  carrier: string | null;
  zone: string | null;
  items: ItemPedido[];
  total: number | null;
  notes: string | null;
  /** Cuándo salió la última planilla para imprimir y llamar al cliente. */
  confirmar_notificado_at?: string | null;
  /** Última vez que se tocó el pedido. Si es posterior al aviso de aprobado,
   *  lo que tiene ventas@ en la mano quedó viejo. */
  updated_at?: string | null;
  /** Cuándo salió el mail de aprobado a ventas@. */
  aprobado_notificado_at?: string | null;
  /** Diferido: el día en que sale (AAAA-MM-DD). Lo carga administración. */
  diferido_para?: string | null;
  /** Cuándo salió el aviso "DIFERIDO, no enviar" a ventas@. */
  diferido_notificado_at?: string | null;
  /** Cuándo se imprimió la planilla del aprobado. Si la planilla vuelve a
   *  salir (ACTUALIZADO), la base lo borra y vuelve a "Para imprimir". */
  impreso_at?: string | null;
  /** Quién lo marcó como impreso (lo pone la base). */
  impreso_por?: string | null;
}

/** Aprobado y sin imprimir: va a la solapa "Para imprimir". */
export const paraImprimir = (p: Pedido) => p.status === 'aprobado' && !p.impreso_at;

/** Marca (o desmarca) la planilla de un aprobado como impresa. */
export async function marcarImpreso(id: number, impreso: boolean): Promise<void> {
  const { data, error } = await supabase
    .from('orders')
    .update({ impreso_at: impreso ? new Date().toISOString() : null })
    .eq('id', id).eq('status', 'aprobado')
    .select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('El pedido ya no está aprobado. Actualizá la página.');
}

export interface Vendedor {
  code: string;
  name: string;
  active: boolean;
  /** FEMAVI o FemWay: cada código pertenece a uno solo. */
  proyecto: Proyecto;
  /**
   * Nos compra para revender. Su facturación se mira aparte: una cosa es lo
   * que vende el equipo y otra lo que compra un distribuidor.
   */
  es_distribuidor?: boolean;
}

export interface CambioEstado {
  id: number;
  from_status: string | null;
  to_status: string;
  changed_by: string | null;
  note: string | null;
  changed_at: string;
}

export async function listarPedidos(): Promise<Pedido[]> {
  const { data, error } = await supabase
    .from('orders').select('*')
    .order('created_at', { ascending: false })
    .limit(2000);
  if (error) throw error;
  return (data ?? []) as Pedido[];
}

export async function listarVendedores(): Promise<Vendedor[]> {
  const { data, error } = await supabase.from('sellers').select('code, name, active, proyecto, es_distribuidor');
  if (error) throw error;
  return ((data ?? []) as Vendedor[]).sort((a, b) => Number(a.code) - Number(b.code));
}

export async function historialDe(orderId: number): Promise<CambioEstado[]> {
  const { data, error } = await supabase
    .from('order_status_log').select('id, from_status, to_status, changed_by, note, changed_at')
    .eq('order_id', orderId).order('changed_at');
  if (error) throw error;
  return (data ?? []) as CambioEstado[];
}

export async function cambiarEstado(id: number, estado: Estado, motivo?: string): Promise<void> {
  const { error } = await supabase
    .from('orders')
    .update({ status: estado, rejection_reason: estado === 'rechazado' ? (motivo ?? null) : null })
    .eq('id', id);
  if (error) throw new Error(error.message);
}

/**
 * Un pedido aprobado vuelve a esperar al cliente: deja de sumarle al vendedor.
 * Se marca como tocado (updated_at) porque ventas@ ya recibió la planilla: al
 * aprobarlo otra vez, la función de mails solo la reenvía, como ACTUALIZADO,
 * si el pedido cambió después del aviso anterior.
 */
export async function volverAConfirmar(id: number): Promise<void> {
  const { data, error } = await supabase
    .from('orders')
    .update({ status: 'a_confirmar', updated_at: new Date().toISOString() })
    .eq('id', id).eq('status', 'aprobado')
    .select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('El pedido ya no está aprobado. Actualizá la página.');
}

/**
 * Pasa un pedido a diferido, con el día en que sale. Sirve desde recibido, a
 * confirmar o aprobado. El ciclo se borra: un diferido no es venta todavía, y
 * a qué ciclo pertenece se decide al aprobarlo el día que sale. Se marca como
 * tocado (updated_at) para que, si ventas@ ya tenía la planilla, al aprobarlo
 * de nuevo les vuelva a llegar.
 */
export async function diferir(id: number, desde: Estado, fecha: string): Promise<void> {
  const { data, error } = await supabase
    .from('orders')
    .update({
      status: 'diferido', diferido_para: fecha, sales_cycle: null,
      rejection_reason: null, updated_at: new Date().toISOString(),
    })
    .eq('id', id).eq('status', desde)
    .select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('El pedido cambió de estado mientras tanto. Actualizá la página.');
}

/** Corre la fecha de un diferido (el cliente la movió). */
export async function cambiarFechaDiferido(id: number, fecha: string): Promise<void> {
  const { data, error } = await supabase
    .from('orders').update({ diferido_para: fecha })
    .eq('id', id).eq('status', 'diferido')
    .select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('El pedido ya no está diferido. Actualizá la página.');
}

/**
 * Lo que escribió el vendedor en "fecha de envío" es texto libre. Si se
 * entiende como un día (15/1, 15/01/27, 2027-01-15), se propone esa fecha al
 * diferir; si no, el campo arranca vacío y la carga administración.
 */
export function fechaDeTexto(texto: string | null | undefined): string {
  const t = (texto ?? '').trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?/);
  if (!m) return '';
  const dia = Number(m[1]), mes = Number(m[2]);
  if (dia < 1 || dia > 31 || mes < 1 || mes > 12) return '';
  const hoy = new Date();
  let anio = m[3] ? Number(m[3].length === 2 ? '20' + m[3] : m[3]) : hoy.getFullYear();
  // Sin año: si el día ya pasó este año, es el año que viene.
  if (!m[3] && new Date(anio, mes - 1, dia) < new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate())) anio++;
  return `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

/** Cuántos días faltan para un día AAAA-MM-DD, contado en hora argentina. Negativo si ya pasó. */
export function diasHasta(fecha: string): number {
  const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' });
  const [a, b] = [hoy, fecha].map(d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)));
  return Math.round((b - a) / 86400000);
}

/** Un día AAAA-MM-DD como "vie 15/01/27", sin pasar por zonas horarias. */
export function fmtDia(fecha: string): string {
  const d = new Date(Date.UTC(+fecha.slice(0, 4), +fecha.slice(5, 7) - 1, +fecha.slice(8, 10)));
  return d.toLocaleDateString('es-AR', { weekday: 'short', day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'UTC' });
}

/** Datos que completa administración: ciclo de ventas y número del cliente nuevo. */
export async function completarDatos(
  id: number,
  datos: {
    sales_cycle?: string | null; client_code?: string | null; tax_condition?: string | null;
    /** Vino como cliente nuevo y ya existía: se corrige desde los controles. */
    is_new_client?: boolean;
  },
): Promise<void> {
  const { error } = await supabase.from('orders').update(datos).eq('id', id);
  if (error) throw new Error(error.message);
}

// ---------------------------------------------------------------------------
// Cuentas. La cantidad es el total en litros o kilos, y 1 L = 1 kg: se suma
// todo como un solo volumen, sin mirar el catálogo, así cualquier producto
// que escriban cuenta. Un renglón negativo es una bonificación y resta.
// ---------------------------------------------------------------------------

export interface Volumen { volumen: number; bonificado: number }

export function volumenDe(items: ItemPedido[]): Volumen {
  const v: Volumen = { volumen: 0, bonificado: 0 };
  for (const it of items ?? []) {
    const q = Number(it.quantity) || 0;
    v.volumen += q;
    if (q < 0) v.bonificado += -q;
  }
  return v;
}

const numero = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });
export const fmtNum = (n: number) => numero.format(n);
export const fmtPesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
export const fmtFecha = (iso: string) =>
  new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' });

/** CSV con punto y coma: es lo que el Excel en español abre directo en columnas. */
export function exportarCsv(pedidos: Pedido[], nombreVendedor: (code: string | null) => string): void {
  const campo = (v: unknown) => {
    const s = String(v ?? '');
    return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const cabecera = ['Pedido', 'Fecha', 'Proyecto', 'Estado', 'Vendedor', 'Comparte con', 'Cuenta', 'N° cliente', 'Cliente nuevo', 'Razón social',
    'Ciudad', 'Zona', 'Transporte', 'Volumen L/kg', 'Bonificado L/kg', 'Total $', 'Motivo rechazo'];
  const filas = pedidos.map(p => {
    const v = volumenDe(p.items);
    return [p.order_number, fmtFecha(p.created_at), NOMBRE_PROYECTO[p.proyecto] ?? p.proyecto, ETIQUETA_ESTADO[p.status] ?? p.status,
      nombreVendedor(p.seller_code), p.compartido_con ? nombreVendedor(p.compartido_con) : '', p.account, p.client_code, p.is_new_client ? 'sí' : '', p.company,
      p.bill_city, p.zone, p.carrier,
      String(v.volumen).replace('.', ','), String(v.bonificado).replace('.', ','), String(p.total ?? 0).replace('.', ','), p.rejection_reason];
  });
  const csv = '\uFEFF' + [cabecera, ...filas].map(f => f.map(campo).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'pedidos-' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
  URL.revokeObjectURL(url);
}

// ── Controles al autorizar ──
// Avisos para mirar antes de aprobar: no bloquean nada.

/** Un cliente del sistema viejo que tiene el mismo CUIT que el del pedido. */
export interface ClienteDelSistema {
  codigo: string; razon_social: string | null; cuit: string | null; localidad: string | null;
  vendedor: string | null; vendedor_nombre: string | null; ultima_compra: string | null;
  /** Si le compró a FEMAVI en los últimos 12 meses. */
  compro_ultimo_anio: boolean;
  /** El cliente figura con un vendedor distinto del que cargó el pedido. */
  otro_vendedor: boolean;
  coincide_por: 'cuit' | 'nombre'; parecido: number | null;
}

export interface ControlesPedido {
  pedido: {
    id: number; numero: string | null; proyecto: Proyecto; cliente_nuevo: boolean; estado: Estado;
    vendedor: string | null; vendedor_nombre: string | null;
  };
  cuit: {
    estado: 'ok' | 'invalido' | 'falta';
    digitos?: string; formateado?: string; tipo?: string; mensaje?: string;
  };
  duplicados_sistema: ClienteDelSistema[];
  duplicados_web: {
    id: number; numero: string | null; fecha: string; proyecto: Proyecto;
    company: string | null; cuit: string | null; vendedor: string | null; estado: Estado;
  }[];
  /** Cuántos de los encontrados le compraron a FEMAVI en el último año. */
  duplicados_vivos: number;
  /**
   * Es el primer pedido de este cliente en este proyecto. Los avisos de "ya es
   * cliente" solo sirven acá: a partir del segundo el cliente ya es conocido y
   * repetirlos es ruido.
   */
  primera_vez: boolean;
  /**
   * El cliente ya existe en el sistema viejo y figura con otro vendedor, no con
   * el que cargó el pedido. Hay que mirarlo antes de aprobar.
   */
  cliente_de_otro_vendedor: ClienteDelSistema | null;
  /**
   * El cliente está registrado como un pase de FEMAVI a FemWay: que aparezca en
   * los dos lados es a propósito, no un error.
   */
  pase_femway: {
    codigo: string; razon_social: string; vendedor: string | null; pasado_el: string | null;
  } | null;
  /** Un cliente "nuevo" de FemWay que además sigue comprando en FEMAVI, sin pase registrado. */
  duplicado_grave: boolean;
  precio: {
    estado: 'ok' | 'alerta' | 'sin_lista';
    mensaje?: string;
    /** Mes de la lista cargada, por ejemplo 09-26. */
    vigencia?: string;
    alertas?: number;
    /** Hasta cuánto por debajo de la lista se tolera, en %. El general es 20. */
    tolerancia?: number;
    /** El cliente tiene su propio descuento acordado (un distribuidor). */
    tolerancia_propia?: boolean;
    renglones?: {
      producto: string; envase: string | null; cantidad: number; precio: number;
      producto_lista: string | null; precio_lista: number | null;
      parecido: number | null; descuento_pct: number | null;
      alerta: boolean; sin_referencia: boolean;
    }[];
  };
}

export async function controlesDePedido(orderId: number): Promise<ControlesPedido | null> {
  const { data, error } = await supabase.rpc('admin_controles_pedido', { p_order_id: orderId });
  if (error) throw new Error(error.message);
  return (data as ControlesPedido) ?? null;
}

/**
 * Carga un pedido desde el admin, a nombre de un vendedor. El proyecto sale de
 * la ficha del vendedor, igual que cuando lo carga él: no se elige acá.
 */
export async function obtenerPedido(id: number): Promise<Pedido | null> {
  const { data, error } = await supabase.from('orders').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as Pedido) ?? null;
}

/**
 * Administración edita un pedido ya cargado, aunque esté aprobado. No cambia
 * el número ni el estado; el total lo recalcula la base y la edición queda en
 * el historial del pedido. No vuelve a mandar el mail.
 */
export async function editarPedidoAdmin(id: number, input: OrderInput, vendedor: string): Promise<OrderCreated> {
  const items = input.items.filter(i => i.product.trim());
  const total = items.reduce((acc, i) => acc + (i.quantity || 0) * (i.unit_price || 0), 0);

  const { data, error } = await supabase.rpc('admin_editar_pedido', {
    p_id: id,
    p: {
      ...input,
      items: items.map(i => ({ ...i, line_total: (i.quantity || 0) * (i.unit_price || 0) })),
      total,
    },
    p_vendedor: vendedor,
  });
  if (error || !data) {
    const m = error?.message ?? '';
    throw new Error(
      m.includes('vendedor_de_otro_proyecto') ? 'El vendedor tiene que ser uno activo del mismo proyecto del pedido.'
        : m.includes('compartido_invalido') ? 'El de "Comparto con" tiene que ser otro vendedor activo del mismo proyecto.'
          : m.includes('ciclo') ? m
            : m.includes('no autorizado') ? 'No tenés permiso para editar este pedido.'
              : 'No se pudieron guardar los cambios. Probá de nuevo.',
    );
  }
  return data as OrderCreated;
}

export async function crearPedidoAdmin(input: OrderInput, vendedor: string): Promise<OrderCreated> {
  const items = input.items.filter(i => i.product.trim());
  const total = items.reduce((acc, i) => acc + (i.quantity || 0) * (i.unit_price || 0), 0);

  const { data, error } = await supabase.rpc('admin_crear_pedido', {
    p: {
      ...input,
      items: items.map(i => ({ ...i, line_total: (i.quantity || 0) * (i.unit_price || 0) })),
      total,
    },
    p_vendedor: vendedor,
  });
  if (error || !data) {
    throw new Error(error?.message?.includes('vendedor_inexistente')
      ? 'Ese vendedor no existe o está dado de baja.'
      : error?.message?.includes('compartido_invalido')
        ? 'El de "Comparto con" tiene que ser otro vendedor activo del mismo proyecto.'
        : error?.message?.includes('condicion_pago_invalida')
          ? 'Elegí la condición de pago de la lista.'
          : 'No se pudo guardar el pedido. Probá de nuevo.');
  }
  return data as OrderCreated;
}

// ── Facturación ──
// Lo que factura un proyecto en un período: el total, mes a mes, y abierto por
// vendedor, por producto y por cliente. Cuenta solo lo aprobado; lo que está
// esperando se devuelve aparte para no confundirlo con facturación.

export type CanalVentas = 'vendedores' | 'distribucion' | 'todo';

export interface Facturacion {
  proyecto: Proyecto;
  canal: CanalVentas;
  /** FEMAVI cuenta por ciclo (el que tiene escrito cada pedido); FemWay por fecha. */
  por_ciclo: boolean;
  desde: string;
  hasta: string;
  totales: { pedidos: number; clientes: number; pesos: number; volumen: number; bonificado: number };
  /** Recibidos y a confirmar: todavía no es facturación. */
  esperando: { pedidos: number; pesos: number; a_confirmar: number };
  meses: { mes: string; nombre: string; pedidos: number; pesos: number; volumen: number }[];
  vendedores: {
    code: string; name: string; es_distribuidor: boolean;
    pedidos: number; clientes: number; pesos: number; volumen: number;
  }[];
  productos: { producto: string; vendido: number; bonificado: number; pesos: number }[];
  clientes: {
    cliente: string | null; codigo: string | null; vendedor: string | null;
    pedidos: number; pesos: number; ultimo: string;
  }[];
}

/** Ciclo en curso de FEMAVI (AAAA-MM-01): el del vendedor si se eligió uno solo, si no el del equipo. */
export async function cicloActual(vendedores: string[] = []): Promise<string> {
  const { data, error } = await supabase.rpc('admin_ciclo_actual', {
    p_vendedores: vendedores.length ? vendedores : null,
  });
  if (error || !data) throw new Error(error?.message ?? 'No se pudo leer el ciclo en curso.');
  return data as string;
}

export async function facturacion(
  proyecto: Proyecto, desde: string, hasta: string,
  vendedores: string[] = [], canal: CanalVentas = 'vendedores',
): Promise<Facturacion> {
  const { data, error } = await supabase.rpc('admin_facturacion', {
    p_proyecto: proyecto, p_desde: desde, p_hasta: hasta,
    p_vendedores: vendedores.length ? vendedores : null, p_canal: canal,
  });
  if (error) throw new Error(error.message);
  return data as Facturacion;
}
