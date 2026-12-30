import { supabase } from './supabase';

// Factura interna FEMAVI -> FemWay: lo que salió para FemWay en el mes, a
// costo de la lista de Quimwey. Las reglas están en la migración 0083 y las del
// cierre de mes en la 0117.

export type ClaseComprobante = 'remito' | 'papelito' | 'nota_credito';

export interface RenglonInterno {
  articulo: string;
  producto: string;
  kg: number;
  costo: number | null;
  importe: number | null;
  sin_cargo: boolean;
}

export interface ComprobanteInterno {
  clase: ClaseComprobante;
  comprobante: number;
  pedido: number;
  fecha: string;
  cliente: string | null;
  vendedor: string | null;
  importe: number | null;
  renglones: RenglonInterno[];
}

/** Por qué algo de un mes ya cerrado se cobra o se descuenta en este. */
export type MotivoAjuste = 'devolucion' | 'tarde' | 'anulado' | 'corregido';

export interface AjusteInterno extends ComprobanteInterno {
  motivo: MotivoAjuste;
  /** El mes cerrado en el que se cobró, o en el que tendría que haber entrado. */
  mes_origen: string;
  fecha_entrega: string | null;
}

export interface ProductoInterno {
  articulo: string;
  producto: string;
  costo: number | null;
  salio: number;
  volvio: number;
  sin_cargo: number;
  importe: number | null;
}

export interface FacturaInterna {
  mes: string;
  nombre: string;
  desde: string;
  hasta: string;
  ultimo_comprobante: string | null;
  /** La lista de Quimwey que rige el mes: la última que arrancó hasta el día 1. */
  lista?: { desde: string; nombre: string } | null;
  totales: {
    /** Lo que se les facturó a los clientes en el mes (sistema viejo, precio de venta, menos NC). */
    facturado: number;
    facturado_notas_credito: number;
    costo: number;
    remitos: number;
    papelitos: number;
    notas_credito: number;
    /** Lo de meses ya cerrados que se cobra o descuenta en este. Está dentro de costo. */
    ajustes: number;
    /** Lo que el mes anterior dejó a favor de FemWay (0 o negativo). */
    saldo_anterior: number;
    /** costo + saldo_anterior. Si da negativo queda a favor de FemWay. */
    neto: number;
    a_facturar: number;
    sin_cargo: number;
    kg: number;
    comprobantes: number;
  };
  /** lista: la de Quimwey donde falta el costo (puede ser la de un mes cerrado). */
  sin_costo: { articulo: string; producto: string; kg: number; lista: string }[];
  /**
   * Remitos de este mes que todavía no se facturaron. La mercadería ya salió,
   * así que el mes no está cerrado hasta que no quede ninguno: cuando se
   * facturen van a entrar con la fecha del remito y van a mover el total.
   */
  sin_facturar?: {
    comprobante: number; fecha: string; pedido: number | null;
    vendedor: string | null; cliente: string | null;
  }[];
  /**
   * Comprobantes del mes que el sistema viejo tiene anulados. No suman en
   * ningún total —la mercadería no salió, o salió y se anuló— pero se muestran
   * para que no desaparezcan en silencio.
   */
  anulados?: {
    comprobante: number; fecha: string; pedido: number | null;
    vendedor: string | null; cliente: string | null;
    total: number | null; fecha_anulacion: string | null;
  }[];
  productos: ProductoInterno[];
  comprobantes: ComprobanteInterno[];
  ajustes: AjusteInterno[];
  /** null = abierto. Cerrado, todo lo de arriba es lo que se guardó al cerrar. */
  cierre: { cerrado_at: string; cerrado_por: string } | null;
  puede_cerrar: boolean;
  puede_reabrir: boolean;
}

/** Deja fijo el mes. neto es el número que se confirmó en la pantalla: si
 *  mientras tanto cambió, la base no cierra. */
export async function cerrarFacturaInterna(mes: string, neto: number): Promise<void> {
  const { error } = await supabase.rpc('admin_cerrar_factura_interna', { p_mes: mes, p_neto: neto });
  if (error) throw new Error(error.message);
}

export async function reabrirFacturaInterna(mes: string): Promise<void> {
  const { error } = await supabase.rpc('admin_reabrir_factura_interna', { p_mes: mes });
  if (error) throw new Error(error.message);
}

const ddmm = (iso: string) =>
  new Date(iso + 'T12:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' });

/** Título y explicación de un ajuste, iguales en la pantalla y en el PDF. */
export function textoAjuste(a: AjusteInterno): { titulo: string; detalle: string } {
  const mes = new Date(a.mes_origen + 'T12:00:00').toLocaleDateString('es-AR', { month: 'long' });
  const pedido = a.pedido ? ` · pedido ${a.pedido}` : '';
  const entregado = a.fecha_entrega ? ` · entregado el ${ddmm(a.fecha_entrega)}` : '';
  switch (a.motivo) {
    case 'devolucion':
      return { titulo: 'Devolución', detalle: `NC ${a.comprobante} del ${ddmm(a.fecha)}${entregado}${pedido} · al costo de ${mes}` };
    case 'tarde':
      return { titulo: 'Entró tarde', detalle: `Comprobante ${a.comprobante} del ${ddmm(a.fecha)}${pedido} · al costo de ${mes}` };
    case 'anulado':
      return { titulo: 'Anulado después del cierre', detalle: `Comprobante ${a.comprobante}${entregado}${pedido} · se había cobrado en ${mes}` };
    case 'corregido':
      return { titulo: 'Corregido después del cierre', detalle: `Comprobante ${a.comprobante}${entregado}${pedido} · diferencia con lo cobrado en ${mes}` };
  }
}

/** mes: AAAA-MM-01 */
export async function facturaInterna(mes: string): Promise<FacturaInterna> {
  const { data, error } = await supabase.rpc('admin_factura_interna', { p_mes: mes });
  if (error) throw new Error(error.message);
  return data as FacturaInterna;
}

/** Los meses que tienen factura (AAAA-MM-01), el más nuevo primero. Incluye
 *  los posteriores al de hoy si ya hay un comprobante con esa fecha. */
export async function mesesFacturaInterna(): Promise<string[]> {
  const { data, error } = await supabase.rpc('admin_factura_interna_meses');
  if (error) throw new Error(error.message);
  return data as string[];
}

/** El costo se guarda en la lista de Quimwey que rige `mes` (AAAA-MM-01), no
 *  en las anteriores: cada lista vale desde su fecha hasta la siguiente (0107). */
export async function guardarCostoQuimwey(articulo: string, costo: number | null, mes: string): Promise<void> {
  const { error } = await supabase.rpc('admin_guardar_costo_quimwey', { p_articulo: articulo, p_costo: costo, p_mes: mes });
  if (error) throw new Error(error.message);
}
