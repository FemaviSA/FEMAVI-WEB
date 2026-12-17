// Lectura de una factura del sistema viejo a partir del texto de su PDF.
// No depende del navegador: se prueba con node sobre los PDF reales.
//
// El PDF lo arma el sistema viejo siempre igual. Lo que se busca:
//   0003-00024811                      → número
//   Fecha: 4/11/2026
//   Sr(es): ROMERO JOSE LUIS 20629     → nombre y código del cliente
//   T.E. 3487-4999197
//   CUIT: 20-16092261-4                → el del cliente (el de FEMAVI va sin ":")
//   No pedido: 218137 ... Vendedor: 056
//   Condiciones de venta: 30 DIAS FECHA FACTURA
//   Vencimientos: 04/12/26 397,303.50  → puede haber varias cuotas
//   TOTAL 397,303.50

export interface ItemTexto { str: string; x: number; y: number }

export interface Vencimiento { fecha: string; importe: number }

export interface FacturaLeida {
  tipo: 'factura' | 'nota_credito' | 'nota_debito';
  letra: string;
  comprobante: string;
  fecha: string;            // AAAA-MM-DD
  cliente_codigo: string | null;
  cliente_nombre: string;
  cuit: string | null;
  telefono: string | null;
  domicilio: string | null;
  localidad: string | null;
  vendedor: string | null;
  pedido: string | null;
  condicion: string | null;
  vencimientos: Vencimiento[];
  total: number;
  cae: string | null;
  /** Lo que conviene revisar antes de guardar. */
  avisos: string[];
}

/** Junta los pedazos de texto en renglones, de arriba hacia abajo. */
export function renglones(items: ItemTexto[]): string[] {
  const ordenados = items
    .filter(i => i.str.trim())
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const out: { y: number; partes: ItemTexto[] }[] = [];
  for (const it of ordenados) {
    const r = out.find(l => Math.abs(l.y - it.y) <= 3);
    if (r) r.partes.push(it);
    else out.push({ y: it.y, partes: [it] });
  }
  return out
    .sort((a, b) => b.y - a.y)
    .map(l => l.partes.sort((a, b) => a.x - b.x).map(p => p.str.trim()).join(' ').replace(/\s+/g, ' '));
}

/** "397,303.50" o "-109,450.00" → número. */
const numero = (s: string) => Number(s.replace(/,/g, ''));

/** "4/11/2026" o "04/12/26" → "2026-11-04". */
function fechaISO(d: string, m: string, a: string): string {
  const anio = a.length === 2 ? `20${a}` : a;
  return `${anio}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

function fechaValida(iso: string): boolean {
  const d = new Date(iso + 'T12:00:00');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

export class FacturaIlegible extends Error {}

/**
 * Saca los datos de la factura. `nombreArchivo` aporta la letra
 * (20261104_FA_A000300024811.PDF → A), que el texto no trae.
 */
export function leerFactura(lineas: string[], nombreArchivo = ''): FacturaLeida {
  const texto = lineas.join('\n');
  const avisos: string[] = [];
  const buscar = (re: RegExp) => texto.match(re);

  const num = buscar(/\b(\d{4})-(\d{8})\b/);
  if (!num) throw new FacturaIlegible('No encontré el número de comprobante. ¿Es una factura del sistema?');
  const comprobante = `${num[1]}-${num[2]}`;

  const encabezado = lineas.slice(0, 6).join(' ').toUpperCase();
  const tipo: FacturaLeida['tipo'] =
    /NOTA DE CR[EÉ]DITO/.test(encabezado) ? 'nota_credito'
      : /NOTA DE D[EÉ]BITO/.test(encabezado) ? 'nota_debito'
        : 'factura';

  const letra = nombreArchivo.match(/_([ABCM])\d{12}\b/i)?.[1]?.toUpperCase() ?? '';

  const f = buscar(/Fecha:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!f) throw new FacturaIlegible('No encontré la fecha de la factura.');
  const fecha = fechaISO(f[1], f[2], f[3]);

  // Cliente: "Sr(es): NOMBRE 20629". El código va al final, si está.
  const iSr = lineas.findIndex(l => l.startsWith('Sr(es):'));
  if (iSr < 0) throw new FacturaIlegible('No encontré el cliente (Sr(es):).');
  const sr = lineas[iSr].replace(/^Sr\(es\):\s*/, '');
  const conCodigo = sr.match(/^(.*?)\s+(\d{4,5})$/);
  const cliente_nombre = (conCodigo ? conCodigo[1] : sr).trim();
  const cliente_codigo = conCodigo ? conCodigo[2].padStart(5, '0') : null;
  if (!cliente_codigo) avisos.push('No figura el código del cliente.');

  // Domicilio: los renglones entre "Sr(es)" y "T.E." (o "I.V.A.:").
  const iFin = lineas.findIndex((l, i) => i > iSr && (l.startsWith('T.E.') || l.startsWith('I.V.A.:')));
  const dom = iFin > iSr ? lineas.slice(iSr + 1, iFin) : [];
  const domicilio = dom[0] ?? null;
  const localidad = dom.length > 1 ? dom[dom.length - 1] : null;

  const telefono = buscar(/^T\.E\.\s*(.+)$/m)?.[1].trim() || null;
  const cuit = buscar(/CUIT:\s*(\d{2}-?\d{8}-?\d)/)?.[1] ?? null;
  const pedido = buscar(/No pedido:\s*(\d+)/)?.[1] ?? null;
  const vendedor = buscar(/Vendedor:\s*(\d+)/)?.[1] ?? null;
  const condicion = buscar(/Condiciones de venta:\s*(.+)$/m)?.[1].trim() || null;
  const cae = buscar(/CAE\s*:\s*(\d+)/)?.[1] ?? null;

  const t = buscar(/^TOTAL\s+(-?[\d,]+\.\d{2})\s*$/m);
  if (!t) throw new FacturaIlegible('No encontré el TOTAL.');
  const total = numero(t[1]);

  // Vencimientos: desde "Vencimientos:" hasta el encabezado de los renglones.
  const vencimientos: Vencimiento[] = [];
  const iV = texto.indexOf('Vencimientos:');
  if (iV >= 0) {
    const fin = texto.indexOf('CODIGO', iV);
    const tramo = texto.slice(iV, fin > iV ? fin : undefined);
    for (const m of tramo.matchAll(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s+(-?[\d,]+\.\d{2})/g)) {
      const iso = fechaISO(m[1], m[2], m[3]);
      if (fechaValida(iso)) vencimientos.push({ fecha: iso, importe: numero(m[4]) });
    }
  }
  if (vencimientos.length === 0) {
    vencimientos.push({ fecha, importe: total });
    avisos.push('No trae vencimientos: tomé la fecha de la factura.');
  } else {
    const suma = vencimientos.reduce((s, v) => s + v.importe, 0);
    if (Math.abs(suma - total) > 0.01) {
      avisos.push(`Los vencimientos suman ${suma.toFixed(2)} y el total es ${total.toFixed(2)}.`);
    }
  }

  if (!fechaValida(fecha)) throw new FacturaIlegible(`La fecha leída (${fecha}) no es válida.`);
  if (tipo !== 'factura') avisos.push('No es una factura: es una nota de crédito o débito.');

  return {
    tipo, letra, comprobante, fecha, cliente_codigo, cliente_nombre, cuit, telefono,
    domicilio, localidad, vendedor, pedido, condicion, vencimientos, total, cae, avisos,
  };
}
