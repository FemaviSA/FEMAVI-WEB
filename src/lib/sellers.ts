import { supabase } from './supabase';
import { PROYECTO_POR_DEFECTO, esProyecto, type Proyecto } from './proyectos';

/** Lo que venga de la base o de una sesión vieja se limpia acá. */
const unProyecto = (v: unknown): Proyecto => (esProyecto(v) ? v : PROYECTO_POR_DEFECTO);

export interface Seller {
  code: string;
  name: string;
  /**
   * Pase de sesión que entrega la base al validar el PIN. Es lo que prueba que
   * el pedido lo carga este vendedor: la base saca el vendedor del pase, no de
   * lo que diga el formulario.
   */
  token: string;
  /** A qué proyecto pertenece este código: FEMAVI o FemWay. */
  proyecto: Proyecto;
}

export type PinResult =
  | { ok: true; seller: Seller }
  | { ok: false; reason: 'invalid' }
  | { ok: false; reason: 'locked'; until: string };

/**
 * El PIN nunca se compara acá: viaja a Postgres y se verifica contra el hash
 * del lado del servidor. Si lo validáramos en el navegador, cualquiera que
 * abriera el código del sitio vería los PIN de todos los vendedores.
 */
export async function verifySellerPin(code: string, pin: string): Promise<PinResult> {
  const { data, error } = await supabase.rpc('verify_seller_pin', {
    p_code: code,
    p_pin: pin,
  });

  if (error) {
    console.warn('[sellers] verify error:', error.message);
    // El detalle técnico va al final: sin él no hay forma de saber, a la
    // distancia, por qué falló en el celular de un vendedor.
    const detalle = [error.code, error.message].filter(Boolean).join(' ').slice(0, 160);
    throw new Error(
      'No pudimos validar el PIN. Revisá la conexión e intentá de nuevo.' +
      (detalle ? ` (Detalle: ${detalle})` : ''),
    );
  }

  if (data?.ok && data?.token) {
    const seller: Seller = {
      code: String(data.code), name: String(data.name), token: String(data.token),
      proyecto: unProyecto(data.proyecto),
    };
    remember(seller);
    return { ok: true, seller };
  }

  if (data?.reason === 'locked') {
    return { ok: false, reason: 'locked', until: String(data.until) };
  }

  return { ok: false, reason: 'invalid' };
}

// ---------------------------------------------------------------------------
// Sesión en el navegador del vendedor.
//
// Guarda el pase — nunca el PIN — para que no tenga que tipearlo en cada
// pedido. El pase vence a los 30 días del lado de la base; si administración
// da de baja al vendedor, deja de servir en el acto.
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'femavi_vendedor';

interface StoredSession {
  code: string;
  name: string;
  proyecto?: Proyecto;
  token: string;
}

function remember(seller: Seller): void {
  try {
    const payload: StoredSession = {
      code: seller.code, name: seller.name, token: seller.token, proyecto: seller.proyecto,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Navegación privada o almacenamiento bloqueado: seguimos sin recordar,
    // el vendedor va a tener que poner el PIN cada vez pero el pedido funciona.
  }
}

export function rememberedSeller(code: string): Seller | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<StoredSession>;
    // Sesiones guardadas antes de que existiera el pase no sirven: se pide el PIN.
    if (s.code !== code || !s.token || !s.name) return null;
    // Las sesiones guardadas antes de que existiera FemWay no traen proyecto:
    // se asume FEMAVI y se corrige al consultar el perfil.
    return { code: s.code, name: s.name, token: s.token, proyecto: unProyecto(s.proyecto) };
  } catch {
    return null;
  }
}

/** Cierra la sesión acá y en la base, para que el pase no sirva más. */
export function forgetSeller(token?: string): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Si no se puede borrar, el pase igual se invalida en la base abajo.
  }
  if (token) {
    void supabase.rpc('end_seller_session', { p_token: token }).then(({ error }) => {
      if (error) console.warn('[sellers] no se pudo cerrar la sesión:', error.message);
    });
  }
}

// ---------------------------------------------------------------------------
// Resumen de ventas del vendedor.
//
// Se pide con el pase, nunca con un código: la base saca de ahí de quién es el
// resumen, así que no hay forma de pedir el de otro vendedor.
// ---------------------------------------------------------------------------

/** Los períodos con los que miden los vendedores: por ciclo, no por mes. */
export type PeriodoVentas = 'ciclo' | 'ciclo_pasado' | 'ultimos3' | 'anio';

export interface ResumenVentas {
  /** Los ciclos que entran en el período elegido. */
  ciclos: { nombre: string; desde: string; hasta: string }[];
  totales: {
    pedidos: number; clientes: number; pesos: number;
    /** Litros y kilos juntos (1 L = 1 kg), neto de bonificaciones. */
    volumen: number;
    bonificado: number;
  };
  /** De qué está hecho el volumen: producto por producto. */
  productos: { producto: string; vendido: number; bonificado: number }[];
  pedidos: {
    numero: string | null; fecha: string; cliente: string | null; cuenta: string | null;
    total: number | null;
  }[];
  /**
   * Sus pedidos diferidos: para mandar más adelante. No suman a la
   * facturación ni tienen ciclo hasta que administración los aprueba.
   */
  diferidos?: {
    numero: string | null; fecha: string; cliente: string | null; cuenta: string | null;
    total: number | null; sale: string;
  }[];
}

export class PaseVencidoError extends Error {
  constructor() {
    super('Tu sesión venció. Volvé a ingresar tu PIN.');
    this.name = 'PaseVencidoError';
  }
}

export async function resumenDeVentas(token: string, periodo: PeriodoVentas): Promise<ResumenVentas> {
  const { data, error } = await supabase.rpc('seller_resumen', { p_token: token, p_periodo: periodo });
  if (error?.message?.includes('sesion_vencida')) throw new PaseVencidoError();
  if (error || !data) throw new Error('No se pudo cargar el resumen. Revisá la conexión.');
  return data as ResumenVentas;
}

/**
 * Vuelve a preguntar a qué proyecto pertenece el código. Hace falta para las
 * sesiones abiertas antes de que existiera FemWay, y para que un cambio se note
 * sin tener que volver a poner el PIN.
 */
export async function perfilDeVendedor(token: string): Promise<{ name: string; proyecto: Proyecto; esGerente: boolean } | null> {
  const { data, error } = await supabase.rpc('seller_perfil', { p_token: token });
  if (error?.message?.includes('sesion_vencida')) throw new PaseVencidoError();
  if (error || !data) return null;
  return { name: String(data.name), proyecto: unProyecto(data.proyecto), esGerente: data.es_gerente === true };
}

/**
 * Con quién puede compartir un pedido: los otros vendedores activos de su
 * proyecto. Si falla, la lista queda vacía y el pedido sale igual sin dupla.
 */
export async function companerosDe(token: string): Promise<{ code: string; name: string }[]> {
  const { data, error } = await supabase.rpc('seller_companeros', { p_token: token });
  if (error?.message?.includes('sesion_vencida')) throw new PaseVencidoError();
  if (error || !Array.isArray(data)) return [];
  return data as { code: string; name: string }[];
}

// ---------------------------------------------------------------------------
// Resumen del equipo, para el gerente del proyecto.
//
// Igual que "Mis ventas" pero de todos los vendedores de su proyecto. La base
// decide si es gerente mirando el pase: si no lo es, no devuelve nada.
// ---------------------------------------------------------------------------

export interface ResumenEquipo {
  ciclos: ResumenVentas['ciclos'];
  totales: ResumenVentas['totales'];
  productos: ResumenVentas['productos'];
  /** Qué canal se pidió: vendedores, distribución o los dos juntos. */
  canal?: 'vendedores' | 'distribucion' | 'todo';
  /** Todos los vendedores del canal, también los que están en cero. */
  vendedores: {
    code: string; name: string; pedidos: number; clientes: number;
    pesos: number; volumen: number;
  }[];
  clientes: {
    cliente: string | null; codigo: string | null; vendedor: string;
    pedidos: number; pesos: number; ultimo: string;
  }[];
  /** Solo los aprobados: al vendedor, aunque sea gerente, no le llega nada pendiente. */
  pedidos: {
    numero: string | null; fecha: string; vendedor: string; cliente: string | null;
    codigo: string | null; total: number | null;
  }[];
}

/**
 * Qué se está mirando: el equipo de vendedores, los distribuidores (los que
 * nos compran para revender) o la suma de los dos. Son negocios distintos y
 * por eso no se mezclan salvo que se pidan juntos.
 */
export type CanalVentas = 'vendedores' | 'distribucion' | 'todo';

export async function resumenDelEquipo(
  token: string, periodo: PeriodoVentas, canal: CanalVentas = 'vendedores',
): Promise<ResumenEquipo> {
  const { data, error } = await supabase.rpc('seller_equipo', {
    p_token: token, p_periodo: periodo, p_canal: canal,
  });
  if (error?.message?.includes('sesion_vencida')) throw new PaseVencidoError();
  if (error?.message?.includes('no_es_gerente')) throw new Error('Esta vista es solo para el gerente del proyecto.');
  if (error || !data) throw new Error('No se pudo cargar el resumen del equipo. Revisá la conexión.');
  return data as ResumenEquipo;
}

// ---------------------------------------------------------------------------
// Pedidos a confirmar, para el gerente del proyecto.
//
// Son los que el vendedor cargó pero todavía tiene que confirmar con el
// cliente: no suman facturación hasta que administración los aprueba. El
// gerente los ve para seguirlos, no para cambiarlos.
// ---------------------------------------------------------------------------

export interface RenglonPedido {
  product?: string;
  quantity?: number;
  presentation?: string;
  unit_price?: number;
  line_total?: number;
}

export interface PedidoAConfirmar {
  numero: string | null;
  fecha: string;
  /** Días que lleva esperando, contados en hora argentina. */
  dias: number;
  vendedor: string;
  vendedor_code: string;
  comparte_con: string | null;
  cliente: string | null;
  codigo: string | null;
  cuenta: string | null;
  total: number | null;
  /** Cuándo pidió el vendedor que salga, tal como lo escribió. */
  entrega: string | null;
  /** La nota del vendedor: acá suele estar el "llamar el 23/10". */
  notas: string | null;
  items: RenglonPedido[];
}

export async function pedidosAConfirmar(token: string): Promise<PedidoAConfirmar[]> {
  const { data, error } = await supabase.rpc('seller_pedidos_a_confirmar', { p_token: token });
  if (error?.message?.includes('sesion_vencida')) throw new PaseVencidoError();
  if (error?.message?.includes('no_es_gerente')) throw new Error('Esta vista es solo para el gerente del proyecto.');
  if (error || !Array.isArray(data)) throw new Error('No se pudieron cargar los pedidos a confirmar. Revisá la conexión.');
  return data as PedidoAConfirmar[];
}
