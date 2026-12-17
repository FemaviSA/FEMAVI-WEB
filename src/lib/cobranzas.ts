import { supabase } from './supabase';
import { FacturaIlegible, leerFactura, renglones, type FacturaLeida, type ItemTexto } from './cobranzasLectura';

// Cobranzas de FemWay: facturas cargadas desde su PDF, con vencimientos,
// notas de cada llamado y pagos cargados a mano (migración 0114).

const BUCKET = 'cobranzas';

export interface VencimientoCuota { id: number; fecha: string; importe: number }
export interface Nota { id: number; texto: string; volver_a_llamar: string | null; creada_at: string; creada_por: string | null }
export interface Pago { id: number; fecha: string; importe: number; forma: string | null; nota: string | null; creado_at: string; creado_por: string | null }

export interface Factura {
  id: number;
  tipo: string;
  letra: string;
  comprobante: string;
  fecha: string;
  cliente_codigo: string | null;
  cliente_nombre: string;
  cuit: string | null;
  telefono: string | null;
  domicilio: string | null;
  localidad: string | null;
  vendedor: string | null;
  pedido: string | null;
  condicion: string | null;
  total: number;
  pdf_path: string | null;
  vencimientos: VencimientoCuota[];
  notas: Nota[];
  pagos: Pago[];
}

/** Hoy en Argentina, AAAA-MM-DD. */
export const hoyAR = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' });

export const sumarDias = (iso: string, dias: number) => {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + dias);
  return d.toLocaleDateString('sv-SE');
};

export const diasEntre = (desde: string, hasta: string) =>
  Math.round((new Date(hasta + 'T12:00:00').getTime() - new Date(desde + 'T12:00:00').getTime()) / 86_400_000);

export const cobrado = (f: Factura) => f.pagos.reduce((s, p) => s + Number(p.importe), 0);
export const saldo = (f: Factura) => Math.round((Number(f.total) - cobrado(f)) * 100) / 100;

export type EstadoCuota = 'cobrada' | 'vencida' | 'vence_pronto' | 'a_vencer';

/** Las cuotas se van cubriendo en orden con lo cobrado. */
export function cuotasConEstado(f: Factura, hoy: string): (VencimientoCuota & { estado: EstadoCuota; pendiente: number })[] {
  let resto = cobrado(f);
  return [...f.vencimientos]
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
    .map(v => {
      const cubre = Math.min(resto, Number(v.importe));
      resto -= cubre;
      const pendiente = Math.round((Number(v.importe) - cubre) * 100) / 100;
      const estado: EstadoCuota =
        pendiente <= 0.005 ? 'cobrada'
          : v.fecha < hoy ? 'vencida'
            : v.fecha <= sumarDias(hoy, 7) ? 'vence_pronto'
              : 'a_vencer';
      return { ...v, estado, pendiente };
    });
}

/** El estado de la factura: el de su primera cuota sin cobrar. */
export function estadoFactura(f: Factura, hoy: string): EstadoCuota {
  return cuotasConEstado(f, hoy).find(c => c.estado !== 'cobrada')?.estado ?? 'cobrada';
}

/** Próximo "volver a llamar": el de la última nota que lo tenga. */
export function proximoLlamado(f: Factura): string | null {
  const conFecha = [...f.notas].sort((a, b) => b.creada_at.localeCompare(a.creada_at)).find(n => n.volver_a_llamar);
  return conFecha?.volver_a_llamar ?? null;
}

const num = (v: unknown) => Number(v);

export async function listarFacturas(): Promise<Factura[]> {
  const { data, error } = await supabase
    .from('cobranzas_facturas')
    .select(`id, tipo, letra, comprobante, fecha, cliente_codigo, cliente_nombre, cuit, telefono,
             domicilio, localidad, vendedor, pedido, condicion, total, pdf_path,
             vencimientos:cobranzas_vencimientos(id, fecha, importe),
             notas:cobranzas_notas(id, texto, volver_a_llamar, creada_at, creada_por),
             pagos:cobranzas_pagos(id, fecha, importe, forma, nota, creado_at, creado_por)`)
    .order('fecha', { ascending: true });
  if (error) throw error;
  return (data ?? []).map(f => ({
    ...f,
    total: num(f.total),
    vencimientos: f.vencimientos.map(v => ({ ...v, importe: num(v.importe) })),
    pagos: f.pagos.map(p => ({ ...p, importe: num(p.importe) })),
  })) as Factura[];
}

// ── Lectura del PDF en el navegador ──

export interface Lectura {
  archivo: File;
  factura: FacturaLeida | null;
  error: string | null;
}

export async function leerPdf(archivo: File): Promise<Lectura> {
  try {
    // Versión "legacy" de pdf.js: anda también en el Chrome 109 de la oficina.
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const tarea = pdfjs.getDocument({ data: new Uint8Array(await archivo.arrayBuffer()), verbosity: 0 });
    const doc = await tarea.promise;
    const items: ItemTexto[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const c = await (await doc.getPage(p)).getTextContent();
      for (const it of c.items) {
        if ('str' in it) items.push({ str: it.str, x: it.transform[4], y: it.transform[5] - (p - 1) * 10_000 });
      }
    }
    await tarea.destroy();
    return { archivo, factura: leerFactura(renglones(items), archivo.name), error: null };
  } catch (e) {
    const msg = e instanceof FacturaIlegible ? e.message : 'No se pudo leer el PDF.';
    return { archivo, factura: null, error: msg };
  }
}

/** Guarda la factura, sus vencimientos y el PDF. Si algo falla, no deja nada a medias. */
export async function guardarFactura(f: FacturaLeida, archivo: File): Promise<void> {
  if (f.tipo === 'nota_credito') throw new Error('Las notas de crédito no se cargan como factura.');
  const { data, error } = await supabase
    .from('cobranzas_facturas')
    .insert({
      tipo: f.tipo, letra: f.letra, comprobante: f.comprobante, fecha: f.fecha,
      cliente_codigo: f.cliente_codigo, cliente_nombre: f.cliente_nombre, cuit: f.cuit,
      telefono: f.telefono, domicilio: f.domicilio, localidad: f.localidad, vendedor: f.vendedor,
      pedido: f.pedido, condicion: f.condicion, total: f.total, cae: f.cae,
    })
    .select('id')
    .single();
  if (error) {
    if (error.code === '23505') throw new Error('Ya estaba cargada.');
    throw error;
  }
  const id = data.id as number;
  try {
    const { error: eV } = await supabase
      .from('cobranzas_vencimientos')
      .insert(f.vencimientos.map(v => ({ factura_id: id, fecha: v.fecha, importe: v.importe })));
    if (eV) throw eV;
    const ruta = `${f.letra || 'X'}-${f.comprobante}-${id}.pdf`;
    const { error: eS } = await supabase.storage.from(BUCKET).upload(ruta, archivo, { contentType: 'application/pdf' });
    if (eS) throw eS;
    const { error: eU } = await supabase.from('cobranzas_facturas').update({ pdf_path: ruta }).eq('id', id);
    if (eU) throw eU;
  } catch (e) {
    await supabase.from('cobranzas_facturas').delete().eq('id', id);
    throw e;
  }
}

/**
 * La ventana se abre en el mismo clic y después se le pone la dirección: si
 * se abre recién cuando llega el enlace, el navegador la puede bloquear.
 */
export async function abrirPdf(ruta: string): Promise<void> {
  const ventana = window.open('', '_blank');
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(ruta, 300);
  if (error || !data) { ventana?.close(); throw error ?? new Error('Sin enlace'); }
  if (ventana) { ventana.opener = null; ventana.location.href = data.signedUrl; }
  else window.location.href = data.signedUrl;
}

export async function borrarFactura(f: Factura): Promise<void> {
  const { error } = await supabase.from('cobranzas_facturas').delete().eq('id', f.id);
  if (error) throw error;
  if (f.pdf_path) await supabase.storage.from(BUCKET).remove([f.pdf_path]);
}

export async function agregarNota(facturaId: number, texto: string, volverALlamar: string | null): Promise<void> {
  const { error } = await supabase
    .from('cobranzas_notas')
    .insert({ factura_id: facturaId, texto: texto.trim(), volver_a_llamar: volverALlamar || null });
  if (error) throw error;
}

export async function borrarNota(id: number): Promise<void> {
  const { error } = await supabase.from('cobranzas_notas').delete().eq('id', id);
  if (error) throw error;
}

export async function agregarPago(facturaId: number, p: { fecha: string; importe: number; forma: string | null; nota: string | null }): Promise<void> {
  const { error } = await supabase.from('cobranzas_pagos').insert({ factura_id: facturaId, ...p });
  if (error) throw error;
}

export async function borrarPago(id: number): Promise<void> {
  const { error } = await supabase.from('cobranzas_pagos').delete().eq('id', id);
  if (error) throw error;
}
