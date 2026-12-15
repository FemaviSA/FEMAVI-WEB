import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Plus, Trash2, Copy, Gift } from 'lucide-react';
import { useProducts } from '../hooks/useProducts';
import { sendOrderNotification, CONDICIONES_PAGO, CONDICIONES_IVA, type OrderCreated, type OrderInput } from '../lib/orders';
import type { ClienteSugerido, CuitExistente, DatosCliente } from '../lib/historial';
import type { PersonaArca } from '../lib/arca';

// La planilla de pedido: la misma para el vendedor, que carga los suyos, y para
// administración, que carga los que llegan por mail y elige a qué vendedor van.
// No sabe de pases ni de permisos: la página le pasa de dónde salen los datos
// del cliente y con qué función de la base se guarda.

export const C = {
  bg: '#f6f8fa', white: '#FFFFFF', accent: '#0067ac',
  accentMuted: 'rgba(0,103,172,0.07)', dark: '#003058',
  text: '#1a2b3c', textMuted: '#5a6f80', textLight: '#8899a8',
  borderLight: '#e2e8ee', border: 'rgba(0,103,172,0.15)', ok: '#10b981',
};

export const money = new Intl.NumberFormat('es-AR', {
  style: 'currency', currency: 'ARS', minimumFractionDigits: 2,
});





// --- Estilos de la planilla ----------------------------------------------
// Replican el formulario en papel: recuadros, rótulo chico arriba y el dato
// escrito adentro de la celda, sin aspecto de formulario web.

const BORDE = '1px solid #9fb0c0';
const VERDE_BONIF = '#047857';

const celda: React.CSSProperties = {
  borderRight: BORDE, borderBottom: BORDE, padding: '5px 8px', minWidth: 0,
};

const rotulo: React.CSSProperties = {
  fontSize: 9, fontWeight: 700, color: C.textMuted,
  textTransform: 'uppercase', letterSpacing: '0.04em',
  display: 'block', marginBottom: 2, whiteSpace: 'nowrap',
  overflow: 'hidden', textOverflow: 'ellipsis',
};

export const campo: React.CSSProperties = {
  width: '100%', border: 'none', outline: 'none', background: 'transparent',
  fontSize: 13, fontFamily: "'DM Sans', sans-serif", color: C.text,
  padding: '1px 0', boxSizing: 'border-box', minWidth: 0,
};

const rotuloLateral: React.CSSProperties = {
  ...celda, background: '#eef3f8', display: 'flex', alignItems: 'center',
  justifyContent: 'center', fontSize: 10, fontWeight: 800, color: C.dark,
  textAlign: 'center', letterSpacing: '0.05em', lineHeight: 1.2,
};

const thP: React.CSSProperties = {
  borderRight: BORDE, borderBottom: BORDE, background: '#eef3f8',
  padding: '6px 8px', textAlign: 'left', fontSize: 10, fontWeight: 800,
  color: C.dark, textTransform: 'uppercase', letterSpacing: '0.04em',
  whiteSpace: 'nowrap',
};

const tdP: React.CSSProperties = {
  borderRight: BORDE, borderBottom: BORDE, padding: '4px 8px',
  fontSize: 13, verticalAlign: 'middle',
};
/** Una celda de la planilla: rótulo chico arriba, dato adentro. */
export function Casilla({ rot, span = 1, children }: { rot?: string; span?: number; children: React.ReactNode }) {
  return (
    <div className="casilla" style={{ ...celda, gridColumn: `span ${span}` }}>
      {rot && <span style={rotulo}>{rot}</span>}
      {children}
    </div>
  );
}




interface Renglon {
  id: number;
  product: string;
  /** Cómo se compone la cantidad: "2x200" son dos envases de 200. */
  presentation: string;
  /** Cantidad total en litros o kilos: la que se multiplica por el precio. */
  quantity: string;
  /** Precio por litro o por kilo, no por envase. */
  unitPrice: string;
  /** true si la cantidad salió del envase y no la tipeó el vendedor. */
  qtyAuto: boolean;
  /**
   * true si el precio lo copió la bonificación del producto bonificado. Si
   * después se cambia el producto, se vuelve a copiar; lo tipeado no se pisa.
   */
  precioAuto?: boolean;
}

const mismoProducto = (a: string, b: string) =>
  a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * El renglón que bonifica el renglón i. Si ya dice qué producto, es el
 * renglón comprado de ese producto, esté donde esté: al editar un pedido los
 * renglones libres quedan abajo de todo, y "el de arriba" puede ser cualquier
 * otro (pasó con el 218470: el -5 de TOP WASH tomaba el LIMPIAVIDRIOS a $0).
 * Si no dice, el último producto comprado de más arriba.
 */
function bonificadoDe(rs: Renglon[], i: number, producto: string): Renglon | undefined {
  const comprados = rs.filter((r, j) => j !== i && r.product.trim()
    && (parseFloat(r.quantity.replace(',', '.')) || 0) >= 0);
  if (producto.trim()) {
    const iguales = comprados.filter(r => mismoProducto(r.product, producto));
    const arriba = iguales.filter(r => rs.indexOf(r) < i);
    return arriba[arriba.length - 1] ?? iguales[0];
  }
  return comprados.filter(r => rs.indexOf(r) < i).pop();
}

type CampoTexto = 'product' | 'presentation' | 'quantity' | 'unitPrice';

const renglonVacio = (id: number): Renglon => ({
  id, product: '', presentation: '', quantity: '', unitPrice: '', qtyAuto: false,
});

// "2x200", "2 x 200", "2X200", "4x2,5". Sin barras invertidas a propósito:
// ya se perdió una al generar este archivo y el campo borraba todos los números.
const RE_ENVASE = /^[ ]*([0-9]+(?:[.,][0-9]+)?)[ ]*[xX×*][ ]*([0-9]+(?:[.,][0-9]+)?)/;

function formatearCantidad(v: number): string {
  const redondeado = Math.round(v * 1000) / 1000;
  return String(redondeado).replace('.', ',');
}

/**
 * Deja escribir el signo menos, pero solo al principio: una cantidad negativa
 * es una bonificación sobre el renglón de arriba, no un número cualquiera.
 */
function limpiarCantidad(valor: string): string {
  const negativo = valor.trimStart().startsWith('-');
  return (negativo ? '-' : '') + valor.replace(/[^0-9.,]/g, '');
}

export interface FuentesDeCliente {
  /** Datos para autocompletar la planilla; null si no lo encuentra. */
  datos: (codigo: string) => Promise<DatosCliente | null>;
  /** Clientes cuyo nombre o CUIT se parece a lo escrito. */
  buscar: (q: string) => Promise<ClienteSugerido[]>;
}

interface Props {
  /** Las dos casillas del agente: fijas para el vendedor, un desplegable para el admin. */
  casillasAgente: React.ReactNode;
  /** De dónde salen los datos del cliente. Sin esto no hay autocompletado. */
  cliente?: FuentesDeCliente;
  /** Guarda el pedido con la función de la base que corresponda. */
  guardar: (input: OrderInput) => Promise<OrderCreated>;
  /** El pedido quedó guardado y el mail salió. */
  alGuardar: (pedido: OrderCreated) => void;
  /** Lo que la página exige además de lo de siempre (el admin, el vendedor). */
  validar?: () => string[];
  /** Devuelve true si el error ya lo resolvió la página y no hay que mostrarlo. */
  alFallar?: (e: unknown) => boolean;
  /** Se autocompletó con este cliente. */
  alEncontrarCliente?: (c: DatosCliente) => void;
  /** Se eligió este de la lista de razones sociales. */
  alElegirSugerencia?: (c: ClienteSugerido) => void;
  /**
   * Revisa si el CUIT ya es de otro vendedor. Devuelve el cliente ocupado o
   * null. Sin esto no se revisa nada: es cosa de FemWay.
   */
  revisarCuit?: (cuit: string) => Promise<{ razon_social: string } | null>;
  /**
   * Con "cliente nuevo" tildado, revisa si el CUIT ya es de un cliente del
   * sistema. Sin esto no se revisa: lo controla igual el panel al aprobar.
   */
  cuitYaExiste?: (cuit: string) => Promise<CuitExistente | null>;
  /** Un cartel arriba del formulario. */
  aviso?: React.ReactNode;
  /**
   * Con quién puede compartir el pedido (duplas): los otros vendedores del
   * proyecto. Es solo un dato para la liquidación; el pedido, la facturación
   * y el cliente quedan enteros de quien lo carga.
   */
  companeros?: { code: string; name: string }[];
  /**
   * Para editar un pedido ya cargado (solo admin): la planilla arranca con sus
   * datos. Sin esto arranca en blanco.
   */
  inicial?: PedidoInicial;
  /** El texto del botón. Por defecto, "Enviar pedido". */
  textoBoton?: string;
  /** Mandar el mail a administración al guardar. Al editar, no. */
  avisar?: boolean;
  /**
   * Cliente nuevo: con el CUIT se trae de ARCA la razón social, el domicilio
   * fiscal y la condición de IVA. Sin esto no se consulta.
   */
  consultarArca?: (cuit: string) => Promise<PersonaArca>;
  /**
   * La condición de IVA la pone ARCA y no se puede tocar: es la planilla del
   * vendedor. Si ARCA no la informa, el pedido entra igual con el campo vacío
   * y administración la completa desde el panel. Antes se elegía de una lista
   * y entraba cualquier cosa, que para facturar es peor que nada (01/12/2026).
   */
  ivaSoloDeArca?: boolean;
  /**
   * La zona de reparto que corresponde a la ciudad (y, si hace falta, la
   * dirección) de entrega, o null si no se reconoce. Con esto la zona se
   * completa sola al escribir la ciudad. Es cosa de FemWay.
   */
  zonaDe?: (ciudad: string, direccion: string) => Promise<string | null>;
}

/** El dígito verificador del CUIT: sin esto no se le pregunta a ARCA. */
function cuitValido(cuit: string): boolean {
  const d = cuit.replace(/[^0-9]/g, '');
  if (d.length !== 11) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesos.reduce((s, p, i) => s + p * Number(d[i]), 0);
  const resto = 11 - (suma % 11);
  const verificador = resto === 11 ? 0 : resto === 10 ? 9 : resto;
  return verificador === Number(d[10]);
}

/** De lo que dice ARCA a las opciones de la planilla; null si no encaja. */
function ivaDeArca(condicion: string | null): string | null {
  if (!condicion) return null;
  if (/monotributo/i.test(condicion)) return 'Monotributo';
  if (/responsable inscripto/i.test(condicion)) return 'Responsable Inscripto';
  if (/exento/i.test(condicion)) return 'Exento';
  return null;
}

/** Los datos de un pedido ya cargado, con los nombres de la base. */
export interface PedidoInicial {
  account?: string | null; sales_cycle?: string | null; purchase_order?: string | null;
  ship_date?: string | null; compartido_con?: string | null; is_new_client?: boolean;
  company?: string | null; client_code?: string | null; bill_address?: string | null;
  bill_city?: string | null; phone?: string | null; client_name?: string | null;
  email?: string | null; tax_condition?: string | null; cuit?: string | null;
  payment_terms?: string | null; delivery_address?: string | null; ship_city?: string | null;
  ship_phone?: string | null; ship_contact?: string | null; carrier?: string | null;
  zone?: string | null; notes?: string | null;
  items: { product: string; presentation?: string | null; quantity: number; unit_price?: number | null }[];
}

export default function PlanillaPedido({
  casillasAgente, cliente, guardar, alGuardar,
  validar, alFallar, alEncontrarCliente, alElegirSugerencia, revisarCuit, cuitYaExiste, aviso, companeros = [],
  inicial, textoBoton = 'Enviar pedido', avisar = true, consultarArca, ivaSoloDeArca = false, zonaDe,
}: Props) {
  const { products } = useProducts();

  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Los 5 renglones iniciales usan los id 0 a 4, así que los que se agregan
  // después arrancan del 5: si repitieran un id, React mezclaría las filas.
  const proximoId = useRef(Math.max(inicial?.items.length ?? 0, 5) - 1);
  // Traba contra el doble clic. No alcanza con el estado `enviando`: se aplica
  // en el siguiente refresco de pantalla, y con internet lento entran dos
  // clics antes de eso. Serían dos pedidos iguales con numeros distintos.
  const enviandoRef = useRef(false);
  // Renglones a medias que marcó el último intento de envío, para pintarlos
  // y que el vendedor no tenga que buscarlos a ojo entre todas las filas.
  const [renglonesMal, setRenglonesMal] = useState<number[]>([]);

  const [f, setF] = useState(() => {
    const vacio = {
      account: '', sales_cycle: '', purchase_order: '', ship_date: '', compartido_con: '', is_new_client: false,
      company: '', client_code: '', bill_address: '', bill_city: '',
      phone: '', client_name: '', email: '', tax_condition: '', cuit: '', payment_terms: '',
      delivery_address: '', ship_city: '', ship_phone: '', ship_contact: '',
      carrier: '', zone: '', notes: '',
    };
    if (!inicial) return vacio;
    // Al editar, cada campo arranca con lo que tiene el pedido.
    const lleno = { ...vacio, is_new_client: !!inicial.is_new_client };
    for (const k of Object.keys(vacio) as (keyof typeof vacio)[]) {
      const v = inicial[k as keyof PedidoInicial];
      if (k !== 'is_new_client' && typeof v === 'string') (lleno as Record<string, unknown>)[k] = v;
    }
    return lleno;
  });

  const [renglones, setRenglones] = useState<Renglon[]>(() => {
    const cargados = (inicial?.items ?? []).map((it, i): Renglon => ({
      id: i,
      product: it.product ?? '',
      presentation: it.presentation ?? '',
      quantity: formatearCantidad(Number(it.quantity) || 0),
      unitPrice: it.unit_price == null ? '' : String(it.unit_price).replace('.', ','),
      qtyAuto: false,
    }));
    // Siempre al menos 5 renglones, como la planilla en papel.
    for (let i = cargados.length; i < 5; i++) cargados.push(renglonVacio(i));
    return cargados;
  });

  const set = (k: keyof typeof f) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setF(p => ({ ...p, [k]: e.target.value }));

  // --- Autocompletado del cliente -----------------------------------------
  // Se escribe el código y la planilla se llena con lo que ya está cargado en
  // el sistema viejo. La condición de IVA y la de pago quedan a mano: en el
  // sistema viejo son números sin tabla que los explique.
  const [datos, setDatos] = useState<DatosCliente | null>(null);
  const [buscandoCliente, setBuscandoCliente] = useState(false);
  const [clienteNoEsta, setClienteNoEsta] = useState(false);
  // El último código que se completó, para no volver a pisar los campos si el
  // vendedor corrigió algo a mano y el código no cambió.
  // Al editar arranca con el código del pedido: así no se pisan sus datos con
  // los de la ficha, salvo que se cambie el código.
  const ultimoCompletado = useRef(inicial?.client_code?.trim() ?? '');
  // Lo que se completó solo. Si después se cambia el código y el nuevo no
  // existe, estos campos se vacían: un pedido con el código de un cliente y
  // los datos de otro es peor que un pedido en blanco. Lo que el vendedor
  // haya corregido a mano no se toca, porque ya no coincide con lo completado.
  const completadoPorNosotros = useRef<Partial<typeof f>>({});

  useEffect(() => {
    const codigo = f.client_code.trim();
    const olvidar = () => {
      // La copia es a propósito: React corre el actualizador más tarde, y para
      // entonces la referencia ya está vacía.
      const completado = completadoPorNosotros.current;
      completadoPorNosotros.current = {};
      ultimoCompletado.current = '';
      setF(p => {
        const limpio = { ...p };
        for (const [k, v] of Object.entries(completado)) {
          if (p[k as keyof typeof f] === v) (limpio as Record<string, unknown>)[k] = '';
        }
        return limpio;
      });
      setDatos(null);
    };

    if (!cliente || f.is_new_client || codigo.length < 2) {
      if (ultimoCompletado.current) olvidar();
      setClienteNoEsta(false);
      return;
    }
    if (codigo === ultimoCompletado.current) return;

    let vigente = true;
    setBuscandoCliente(true);
    const t = setTimeout(() => {
      cliente.datos(codigo)
        .then(d => {
          if (!vigente) return;
          setClienteNoEsta(d === null);
          if (!d) { olvidar(); return; }
          const completado = {
            company: d.company ?? '', cuit: d.cuit ?? '',
            bill_address: d.bill_address ?? '', bill_city: d.bill_city ?? '',
            phone: d.phone ?? '', client_name: d.client_name ?? '',
            delivery_address: d.delivery_address ?? '', ship_city: d.ship_city ?? '',
            ship_phone: d.ship_phone ?? '', zone: d.zone ?? '',
            // El transporte que el cliente tiene asignado en el sistema viejo.
            // Si no tiene ninguno, la casilla queda libre para escribirlo.
            carrier: d.carrier ?? '',
          };
          setDatos(d);
          alEncontrarCliente?.(d);
          ultimoCompletado.current = codigo;
          completadoPorNosotros.current = completado;
          setF(p => ({ ...p, ...completado }));
        })
        .catch(e => { if (vigente) alFallar?.(e); })
        .finally(() => { if (vigente) setBuscandoCliente(false); });
    }, 400);   // se espera a que termine de tipear el código

    return () => { vigente = false; clearTimeout(t); setBuscandoCliente(false); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.client_code, f.is_new_client, cliente]);

  // --- Zona de reparto -----------------------------------------------------
  // Sale de la ciudad de entrega, y si con la ciudad sola no alcanza (La
  // Matanza, Del Viso), de la dirección. Solo cuando alguna de las dos cambia:
  // al editar un pedido no se pisa la zona que ya tiene, y si no se reconoce
  // queda lo que esté escrito, para ponerla a mano.
  const ultimaEntrega = useRef(
    `${inicial?.ship_city?.trim() ?? ''}|${inicial?.delivery_address?.trim() ?? ''}`);
  useEffect(() => {
    const ciudad = f.ship_city.trim();
    const direccion = f.delivery_address.trim();
    const clave = `${ciudad}|${direccion}`;
    if (!zonaDe || !ciudad || clave === ultimaEntrega.current) return;
    let vigente = true;
    const t = setTimeout(() => {
      zonaDe(ciudad, direccion).then(z => {
        if (!vigente) return;
        ultimaEntrega.current = clave;
        if (z) setF(p => ({ ...p, zone: z }));
      });
    }, 600);
    return () => { vigente = false; clearTimeout(t); };
  }, [f.ship_city, f.delivery_address, zonaDe]);

  // --- La otra puerta: buscar por razón social -----------------------------
  // Si no se acuerda el código, se escribe el nombre y se elige de la lista.
  // Al elegir se completa el código y de ahí en más es el mismo camino.
  // Si el CUIT que se escribió ya es de otro vendedor: el pedido no sale.
  const [cuitOcupado, setCuitOcupado] = useState<{ razon_social: string } | null>(null);

  useEffect(() => {
    if (!revisarCuit || f.cuit.replace(/[^0-9]/g, '').length !== 11) { setCuitOcupado(null); return; }
    let vigente = true;
    const t = setTimeout(() => {
      revisarCuit(f.cuit).then(r => { if (vigente) setCuitOcupado(r); }).catch(() => {});
    }, 350);
    return () => { vigente = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.cuit, revisarCuit]);

  // --- Cliente "nuevo" que ya existe ---------------------------------------
  // Tildó cliente nuevo y el CUIT ya es de un cliente del sistema (Cataldi,
  // 14/12/2026: entró como nuevo y era el 18707). Si es suyo se le ofrece usar
  // ese código; si es de otro vendedor, solo se le dice que ya existe.
  const [yaExiste, setYaExiste] = useState<CuitExistente | null>(null);
  // Lo vio y quiere mandarlo igual como nuevo: el primer "Enviar" lo frena, el
  // segundo pasa. Vuelve a frenar si cambia el CUIT.
  const [nuevoIgual, setNuevoIgual] = useState(false);

  useEffect(() => {
    setNuevoIgual(false);
    if (!cuitYaExiste || !f.is_new_client || f.cuit.replace(/[^0-9]/g, '').length !== 11) {
      setYaExiste(null);
      return;
    }
    let vigente = true;
    const t = setTimeout(() => {
      cuitYaExiste(f.cuit)
        .then(r => { if (vigente) setYaExiste(r); })
        .catch(e => { if (vigente) { setYaExiste(null); alFallar?.(e); } });
    }, 350);
    return () => { vigente = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.cuit, f.is_new_client, cuitYaExiste]);

  /** Usar el cliente que ya existe: se destilda "nuevo" y la ficha completa el resto. */
  const usarClienteExistente = (codigo: string) => {
    setYaExiste(null);
    setError(null);
    setF(p => ({ ...p, is_new_client: false, client_code: String(Number(codigo)) }));
  };

  // --- Cliente nuevo: los datos fiscales salen de ARCA ----------------------
  // Con el CUIT se trae la razón social tal como figura (es la que se usa para
  // facturar), el domicilio fiscal y la condición de IVA. La razón social se
  // reemplaza siempre; lo demás, solo si está vacío, para no pisar lo que el
  // vendedor ya escribió.
  const [arca, setArca] = useState<
    { estado: 'buscando' } | { estado: 'ok'; datos: PersonaArca } | { estado: 'error'; mensaje: string } | null
  >(null);
  // Al editar arranca con el CUIT del pedido: no se vuelve a consultar ni se
  // pisa nada salvo que se cambie el CUIT.
  const ultimoCuitArca = useRef(inicial?.cuit?.replace(/[^0-9]/g, '') ?? '');

  useEffect(() => {
    const digitos = f.cuit.replace(/[^0-9]/g, '');
    // Con el cliente nuevo se consulta para traerle los datos. Cuando la
    // condición de IVA la pone ARCA, se consulta también por un cliente que ya
    // existe: es la única forma de que el campo salga lleno, porque la ficha
    // del sistema viejo no la trae.
    const puedeConsultar = !!consultarArca && (f.is_new_client || ivaSoloDeArca);
    if (!puedeConsultar || !cuitValido(digitos)) {
      setArca(digitos.length === 11 && !cuitValido(digitos) && f.is_new_client
        ? { estado: 'error', mensaje: 'Ese CUIT no es válido: revisá los números.' }
        : null);
      return;
    }
    if (digitos === ultimoCuitArca.current) return;

    let vigente = true;
    const t = setTimeout(() => {
      setArca({ estado: 'buscando' });
      consultarArca(digitos)
        .then(d => {
          if (!vigente) return;
          ultimoCuitArca.current = digitos;
          setArca({ estado: 'ok', datos: d });
          // "CHARLONE 6150, VILLA BALLESTER, BUENOS AIRES": la calle, y el resto
          // es la ciudad y la provincia.
          const partes = (d.domicilio ?? '').split(',').map(s => s.trim()).filter(Boolean);
          const direccion = partes[0] ?? '';
          const ciudad = partes.slice(1).join(', ');
          const iva = ivaDeArca(d.condicion);
          setF(p => ({
            ...p,
            // De un cliente que ya existe mandan sus datos los de su ficha:
            // de ARCA se toma solo la condición de IVA.
            ...(p.is_new_client ? {
              company: (d.razon_social ?? '').replace(/\s+/g, ' ').trim() || p.company,
              bill_address: p.bill_address.trim() || direccion,
              bill_city: p.bill_city.trim() || ciudad,
            } : {}),
            // Con el campo bloqueado manda ARCA y nada más: si no la informa
            // queda vacío a propósito, y lo completa administración.
            tax_condition: ivaSoloDeArca ? (iva ?? '') : (p.tax_condition || iva || ''),
          }));
        })
        .catch(e => {
          if (!vigente) return;
          if (alFallar?.(e)) return;
          setArca({ estado: 'error', mensaje: (e as Error)?.message || 'No se pudo consultar ARCA. Completá a mano.' });
        });
    }, 500);
    return () => { vigente = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.cuit, f.is_new_client, consultarArca, ivaSoloDeArca]);

  const [sugerencias, setSugerencias] = useState<ClienteSugerido[]>([]);
  // Lo tipeado en "Nombre / Razón social". Vive aparte del formulario para que
  // la lista aparezca solo cuando escribe el vendedor, no cuando completamos
  // ese campo nosotros.
  const [nombreTipeado, setNombreTipeado] = useState('');

  useEffect(() => {
    if (!cliente || f.is_new_client || nombreTipeado.trim().length < 3) {
      setSugerencias([]);
      return;
    }
    let vigente = true;
    const t = setTimeout(() => {
      cliente.buscar(nombreTipeado.trim())
        .then(r => { if (vigente) setSugerencias(r); })
        .catch(e => { if (vigente) alFallar?.(e); });
    }, 350);
    return () => { vigente = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nombreTipeado, f.is_new_client, cliente]);

  /** Se eligió uno de la lista: alcanza con poner el código, el resto se completa solo. */
  const elegirCliente = (c: ClienteSugerido) => {
    setSugerencias([]);
    setNombreTipeado('');
    // "00119" se muestra como 119, igual que lo escribiría a mano.
    setF(p => ({ ...p, client_code: String(Number(c.codigo)) }));
    alElegirSugerencia?.(c);
  };

  const setRenglon = (id: number, campo: CampoTexto, valor: string) => {
    setRenglonesMal([]);
    setRenglones(rs => {
      const i = rs.findIndex(r => r.id === id);
      if (i < 0) return rs;
      const siguiente = rs.map(r => (r.id === id ? { ...r, [campo]: valor } : r));

      // Envase "2x200" → cantidad 400: la cantidad es el total en litros o
      // kilos y el envase dice cómo se compone. Solo se completa si la
      // cantidad está vacía o la había calculado el envase; lo que el vendedor
      // tipeó a mano no se pisa.
      if (campo === 'presentation') {
        const actual = siguiente[i];
        const m = valor.match(RE_ENVASE);
        if (m && (actual.quantity.trim() === '' || actual.qtyAuto)) {
          siguiente[i] = { ...actual, quantity: formatearCantidad(num(m[1]) * num(m[2])), qtyAuto: true };
        } else if (!m && actual.qtyAuto) {
          siguiente[i] = { ...actual, quantity: '', qtyAuto: false };
        }
      }
      if (campo === 'quantity') siguiente[i] = { ...siguiente[i], qtyAuto: false };
      if (campo === 'unitPrice') siguiente[i] = { ...siguiente[i], precioAuto: false };

      // Bonificación: una cantidad en negativo descuenta parte de lo comprado,
      // así que el renglón se completa solo con ese mismo producto y precio.
      // Multiplicado por la cantidad negativa, el importe queda en negativo y
      // resta del total. Si se escribe (o se cambia) el producto de una
      // bonificación, el precio sale del renglón de ese producto.
      // Un renglón reusado que pasa a bonificación pierde el envase que tenía:
      // la bonificación no es un envase más que salga del depósito.
      if (campo === 'quantity' && valor.trimStart().startsWith('-')
        && !rs[i].quantity.trimStart().startsWith('-')) {
        siguiente[i] = { ...siguiente[i], presentation: '' };
      }
      const actual = siguiente[i];
      const esBonif = actual.quantity.trimStart().startsWith('-');
      if (esBonif && (campo === 'quantity' || campo === 'product')) {
        const origen = bonificadoDe(siguiente, i, actual.product);
        // Un precio 0 no bonifica nada: es el que quedó al reusar un renglón de
        // un producto sin cargo (pasó con el LIMPIAVIDRIOS del 218470), no uno
        // que alguien eligió. Se reemplaza igual que si estuviera vacío.
        const precioLibre = !actual.unitPrice.trim() || actual.precioAuto
          || (parseFloat(actual.unitPrice.replace(',', '.')) || 0) === 0;
        if (origen) {
          // El envase queda vacío a propósito: la bonificación descuenta sobre
          // lo comprado, no es un envase más que salga del depósito.
          siguiente[i] = {
            ...actual,
            product: actual.product.trim() || origen.product,
            ...(precioLibre ? { unitPrice: origen.unitPrice, precioAuto: true } : {}),
          };
        } else if (campo === 'product' && actual.precioAuto) {
          // Escribió un producto que no está comprado: el precio copiado ya
          // no corresponde.
          siguiente[i] = { ...actual, unitPrice: '', precioAuto: false };
        }
      }
      return siguiente;
    });
  };

  const agregarRenglon = () => {
    proximoId.current += 1;
    setRenglones(rs => [...rs, renglonVacio(proximoId.current)]);
  };

  /**
   * Agrega justo debajo de este renglón la bonificación de su producto, con el
   * precio ya puesto: falta solo la cantidad. Sirve sobre todo al editar,
   * cuando los renglones libres quedan lejos del producto.
   */
  const bonificarRenglon = (id: number) => {
    proximoId.current += 1;
    const nuevoId = proximoId.current;
    setRenglones(rs => {
      const i = rs.findIndex(r => r.id === id);
      if (i < 0) return rs;
      const bonif: Renglon = {
        ...renglonVacio(nuevoId), product: rs[i].product, unitPrice: rs[i].unitPrice,
        quantity: '-', precioAuto: true,
      };
      return [...rs.slice(0, i + 1), bonif, ...rs.slice(i + 1)];
    });
    // Que pueda escribir la cantidad sin buscar el renglón.
    setEnfocar(nuevoId);
  };
  // Se enfoca cuando el renglón ya está dibujado: antes no existe el campo.
  const [enfocar, setEnfocar] = useState<number | null>(null);
  useEffect(() => {
    if (enfocar === null) return;
    const campoCantidad = document.getElementById(`cantidad-${enfocar}`) as HTMLInputElement | null;
    if (campoCantidad) {
      campoCantidad.focus();
      // El cursor después del signo menos.
      campoCantidad.setSelectionRange(campoCantidad.value.length, campoCantidad.value.length);
    }
    setEnfocar(null);
  }, [enfocar, renglones]);

  const quitarRenglon = (id: number) =>
    setRenglones(rs => (rs.length === 1 ? [renglonVacio(id)] : rs.filter(r => r.id !== id)));

  // Presentaciones del producto elegido, para no tener que tipear el envase.
  const presentacionesDe = useMemo(() => {
    const mapa = new Map<string, string[]>();
    for (const p of products) mapa.set(p.name.toLowerCase(), p.presentations ?? []);
    return mapa;
  }, [products]);

  const num = (s: string) => parseFloat(s.replace(',', '.')) || 0;
  const totalDe = (r: Renglon) => num(r.quantity) * num(r.unitPrice);
  const total = renglones.reduce((acc, r) => acc + totalDe(r), 0);
  const conProducto = renglones.filter(r => r.product.trim());

  const copiarDireccion = () =>
    setF(p => ({
      ...p,
      delivery_address: p.bill_address,
      ship_city: p.bill_city,
      ship_phone: p.phone,
      ship_contact: p.client_name,
    }));

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(null);

    // Lo que administración no puede procesar si falta.
    const faltan: string[] = [...(validar?.() ?? [])];
    if (cuitOcupado) {
      setError(`Ese CUIT es de ${cuitOcupado.razon_social}, que es cliente de otro vendedor. `
        + 'Si te corresponde a vos, pedíselo a administración.');
      window.scrollTo(0, 0);
      return;
    }
    if (f.is_new_client && yaExiste && !nuevoIgual) {
      const [uno] = yaExiste.propios;
      setError(uno
        ? `Ese CUIT ya es tu cliente ${String(Number(uno.codigo))} (${uno.razon_social ?? 'sin nombre'}). `
          + 'Usá ese código. Si de verdad es un cliente nuevo, volvé a apretar Enviar.'
        : 'Ese CUIT ya es cliente de FEMAVI, de otro vendedor. Consultá con administración antes de cargarlo. '
          + 'Si igual querés mandarlo, volvé a apretar Enviar.');
      setNuevoIgual(true);
      window.scrollTo(0, 0);
      return;
    }
    if (!f.account) faltan.push('la cuenta (C1 o C2)');
    if (!f.company.trim()) faltan.push('la razón social');
    if (!f.bill_city.trim()) faltan.push('la ciudad y provincia');
    if (!f.client_code.trim() && !f.is_new_client) faltan.push('el código de cliente (o tildar que es cliente nuevo)');
    if (!f.payment_terms.trim()) faltan.push('la condición de pago');

    // De un cliente nuevo no hay ficha que consultar ni un "donde siempre" al
    // que despachar, así que el alta tiene que venir completa de una.
    if (f.is_new_client) {
      if (!f.bill_address.trim()) faltan.push('la dirección fiscal');
      if (!f.phone.trim()) faltan.push('el WhatsApp');
      if (!f.email.trim()) faltan.push('el e-mail');
      // La condición de IVA no se pide: la trae ARCA, y si no la informa el
      // pedido entra igual y la completa administración.
      if (!ivaSoloDeArca && !f.tax_condition) faltan.push('la condición de IVA');
      if (!f.cuit.trim()) faltan.push('el CUIT');
      if (!f.delivery_address.trim()) faltan.push('la dirección de entrega');
      if (!f.ship_city.trim()) faltan.push('la ciudad y provincia de entrega');
    }

    // Un renglón empezado y dejado por la mitad: sin envase o sin precio no se
    // puede facturar, y es más peligroso que un renglón vacío porque pasa
    // desapercibido.
    const aMedias = renglones.filter(r => {
      const algo = r.product.trim() || r.presentation.trim() || r.quantity.trim() || r.unitPrice.trim();
      if (!algo) return false;
      // En una bonificación el envase va vacío, así que ahí no se pide.
      const bonificacion = num(r.quantity) < 0;
      const todo = r.product.trim() && r.quantity.trim() && r.unitPrice.trim()
        && (bonificacion || r.presentation.trim());
      return !todo;
    });
    setRenglonesMal(aMedias.map(r => r.id));
    if (aMedias.length) {
      faltan.push(
        aMedias.length === 1
          ? 'cantidad, envase, producto y precio en el renglón que quedó a medias'
          : `cantidad, envase, producto y precio en ${aMedias.length} renglones que quedaron a medias`,
      );
    }

    if (conProducto.length === 0) faltan.push('al menos un producto');

    // Una bonificación a $0 no descuenta nada: casi seguro el precio quedó de
    // otro renglón. Se marca y no sale.
    const bonifSinPrecio = renglones.filter(r => num(r.quantity) < 0 && r.product.trim() && num(r.unitPrice) === 0);
    if (bonifSinPrecio.length) {
      setRenglonesMal(ms => [...ms, ...bonifSinPrecio.map(r => r.id)]);
      faltan.push('el precio de la bonificación (está en 0 y no descuenta nada)');
    }

    // Una bonificación mayor que lo comprado deja el pedido en negativo: sería
    // FEMAVI pagándole al cliente. Casi siempre es un signo de más o una
    // cantidad mal tipeada, así que no lo dejamos salir.
    if (conProducto.length > 0 && total < 0) {
      setError('El total del pedido da negativo. Revisá las cantidades bonificadas: no pueden superar lo que se compra.');
      window.scrollTo(0, 0);
      return;
    }

    if (faltan.length) {
      setError('Falta completar: ' + faltan.join('  ·  '));
      window.scrollTo(0, 0);
      return;
    }

    if (enviandoRef.current) return;
    enviandoRef.current = true;
    setEnviando(true);
    try {
      // order_number no se manda: lo asigna la base con un contador atómico,
      // así dos vendedores simultáneos nunca reciben el mismo número.
      const pedido = await guardar({
        account: f.account,
        sales_cycle: f.sales_cycle,
        purchase_order: f.purchase_order,
        ship_date: f.ship_date || null,
        // Si cambió el vendedor (admin) y el elegido ya no está en la lista, no va.
        compartido_con: companeros.some(c => c.code === f.compartido_con) ? f.compartido_con : null,
        is_new_client: f.is_new_client,

        client_name: f.client_name || f.company,
        client_code: f.client_code,
        company: f.company,
        email: f.email,
        phone: f.phone,
        bill_address: f.bill_address,
        bill_city: f.bill_city,
        tax_condition: f.tax_condition,
        cuit: f.cuit,
        payment_terms: f.payment_terms,

        delivery_address: f.delivery_address,
        ship_phone: f.ship_phone,
        ship_city: f.ship_city,
        ship_contact: f.ship_contact,
        carrier: f.carrier,
        zone: f.zone,

        items: conProducto.map(r => ({
          product: r.product.trim(),
          slug: products.find(p => p.name.toLowerCase() === r.product.trim().toLowerCase())?.slug ?? null,
          presentation: r.presentation.trim(),
          quantity: num(r.quantity),
          unit_price: num(r.unitPrice),
        })),
        total,
        notes: f.notes,
      });

      // Se espera el mail para que "administración ya lo recibió" sea cierto
      // cuando el vendedor lo lee. Si falla, no rompe: el pedido ya está guardado.
      if (avisar) await sendOrderNotification(pedido.id);

      alGuardar(pedido);
    } catch (err: any) {
      // Si la página ya se ocupó (el pase del vendedor vencido, por ejemplo),
      // no hace falta mostrar nada más.
      if (alFallar?.(err)) return;
      setError(err?.message ?? 'No se pudo enviar el pedido.');
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
    }
  };


  const hoy = new Date().toLocaleDateString('es-AR');

  // Un cliente nuevo no tiene ficha en el sistema: hay que darlo de alta
  // completo. Si ya existe, esos datos ya están y no se piden de nuevo.
  const obligNuevo = f.is_new_client ? ' *' : '';

  const botonCuenta = (valor: 'C1' | 'C2') => (
    <button
      key={valor} type="button"
      onClick={() => setF(p => ({ ...p, account: p.account === valor ? '' : valor }))}
      style={{
        flex: 1, padding: '4px 0', fontSize: 12, fontWeight: 800,
        fontFamily: "'DM Sans', sans-serif", cursor: 'pointer', borderRadius: 4,
        border: f.account === valor ? `1.5px solid ${C.accent}` : BORDE,
        background: f.account === valor ? C.accent : C.white,
        color: f.account === valor ? C.white : C.textMuted,
      }}
    >{valor}</button>
  );

  return (
    <>
        <form
          onSubmit={submit}
          // El pedido se manda solo con el botón. Enter no lo envía: se pasa de
          // campo en campo con Enter sin querer y se iba un pedido a medias.
          onKeyDown={e => {
            if (e.key !== 'Enter') return;
            const destino = e.target as HTMLElement;
            // En las observaciones Enter es un renglón nuevo, y en un botón
            // (el de agregar renglón, el de copiar dirección) es el clic.
            if (destino.tagName === 'TEXTAREA' || destino.tagName === 'BUTTON') return;
            e.preventDefault();
          }}
          style={{ maxWidth: 1000, margin: '0 auto', padding: '20px 16px 60px' }}
        >
          {aviso}
          {error && (
            <div style={{
              marginBottom: 14, padding: '12px 16px', background: '#fef2f2',
              border: '1px solid #fecaca', color: '#b91c1c', borderRadius: 8,
              fontSize: 14, fontWeight: 600,
            }}>{error}</div>
          )}

          <div style={{
            background: C.white, borderTop: BORDE, borderLeft: BORDE,
            boxShadow: '0 6px 20px rgba(0,67,112,0.06)',
          }}>
            {/* ---------- Cabecera ---------- */}
            <div className="planilla" style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)' }}>
              <div style={{ ...celda, gridColumn: 'span 5', display: 'flex', alignItems: 'center', gap: 10 }}>
                <img src="/logo-femavi.png" alt="FEMAVI" style={{ height: 30, width: 'auto' }} />
                <span style={{ fontSize: 14, fontWeight: 800, color: C.dark, letterSpacing: '0.03em' }}>
                  FEMAVI S.A.
                </span>
              </div>

              <Casilla rot="Cuenta *" span={3}>
                <div style={{ display: 'flex', gap: 6 }}>{botonCuenta('C1')}{botonCuenta('C2')}</div>
              </Casilla>

              <Casilla rot="Pedido N°" span={2}>
                <span style={{ ...campo, display: 'block', color: C.textLight, fontStyle: 'italic' }}>
                  al enviar
                </span>
              </Casilla>

              <Casilla rot="Fecha" span={2}>
                <span style={{ ...campo, display: 'block' }}>{hoy}</span>
              </Casilla>

              <div style={{ ...celda, gridColumn: 'span 4', fontSize: 11, color: C.textMuted, lineHeight: 1.45 }}>
                Ibarrola 7071 — CABA (CP 1408)<br />Cel: +54 9 11 6228 4649<br />ventas@femavi.com.ar
              </div>

              <Casilla rot="Ciclo de ventas" span={2}>
                <input style={campo} value={f.sales_cycle} onChange={set('sales_cycle')} placeholder="administración" />
              </Casilla>

              {casillasAgente}

              {/* Duplas: con quién salió. El pedido sigue siendo entero de quien lo carga. */}
              <Casilla rot="Comparto con" span={2}>
                <select
                  value={companeros.some(c => c.code === f.compartido_con) ? f.compartido_con : ''}
                  onChange={set('compartido_con')}
                  disabled={companeros.length === 0}
                  style={{ ...campo, cursor: companeros.length ? 'pointer' : 'default' }}
                >
                  <option value="">nadie</option>
                  {companeros.map(c => (
                    <option key={c.code} value={c.code}>{c.code} · {c.name}</option>
                  ))}
                </select>
              </Casilla>

              <Casilla rot="N° de cliente *" span={4}>
                <input style={campo} value={f.client_code} onChange={set('client_code')} placeholder="o tildá cliente nuevo" />
                {buscandoCliente && (
                  <span style={{ fontSize: 10, color: C.textLight }}>buscando…</span>
                )}
                {!buscandoCliente && datos && (
                  <span style={{ fontSize: 10, color: C.ok, fontWeight: 700 }}>
                    ✓ {datos.company}
                  </span>
                )}
                {!buscandoCliente && clienteNoEsta && (
                  <span style={{ fontSize: 10, color: C.textLight }}>
                    no está entre tus clientes; completá a mano
                  </span>
                )}
              </Casilla>

              <Casilla rot="N° de orden de compra" span={4}>
                <input style={campo} value={f.purchase_order} onChange={set('purchase_order')} />
              </Casilla>

              <Casilla rot="Fecha de envío" span={4}>
                {/* Texto libre: "N" (normal), "URG" (urgente) o una fecha si es diferido. */}
                <input style={campo} value={f.ship_date} onChange={set('ship_date')}
                  maxLength={60} placeholder="N, URG o fecha" />
              </Casilla>
            </div>

            {/* La observación que el cliente tiene cargada en el sistema viejo
                ("BAJA 9/2011", "NO VENDER"). Se muestra y nada más: no entra
                en el pedido, pero conviene leerla antes de cargarlo. */}
            {datos?.nota && (
              <div style={{
                padding: '7px 12px', background: '#fffbeb', borderBottom: BORDE,
                fontSize: 12, color: '#92400e',
              }}>
                <b>Observación del sistema:</b> {datos.nota}
              </div>
            )}

            {/* ---------- Facturar a ---------- */}
            <div className="planilla" style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)' }}>
              <div className="rotulo-lateral" style={{ ...rotuloLateral, gridColumn: 'span 2', gridRow: 'span 4' }}>
                FACTURAR A
              </div>

              <Casilla rot="Nombre / Razón social *" span={7}>
                <div style={{ position: 'relative' }}>
                  <input
                    style={campo} value={f.company}
                    onChange={e => { setF(p => ({ ...p, company: e.target.value })); setNombreTipeado(e.target.value); }}
                    // Se cierra al salir del campo, pero recién después del clic
                    // en la lista: si no, el clic no llega a registrarse.
                    onBlur={() => setTimeout(() => setSugerencias([]), 150)}
                    placeholder={consultarArca && f.is_new_client ? 'o poné el CUIT abajo y se completa solo' : undefined}
                  />
                  {arca?.estado === 'ok' && f.is_new_client && (
                    <span style={{ fontSize: 10, color: C.ok, fontWeight: 700 }}>✓ según ARCA</span>
                  )}
                  {cliente && sugerencias.length > 0 && (
                    <ul style={{
                      position: 'absolute', zIndex: 20, top: '100%', left: 0, minWidth: '100%',
                      margin: '2px 0 0', padding: 0, listStyle: 'none', background: C.white,
                      border: `1px solid ${C.borderLight}`, borderRadius: 8,
                      boxShadow: '0 8px 24px rgba(0,48,88,0.14)', maxHeight: 240, overflowY: 'auto',
                    }}>
                      {sugerencias.map(c => (
                        <li key={c.codigo}>
                          <button
                            type="button" onMouseDown={() => elegirCliente(c)}
                            style={{
                              display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer',
                              padding: '7px 10px', background: 'transparent', border: 'none',
                              fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: C.text,
                            }}
                          >
                            {c.razon_social}
                            <span style={{ display: 'block', fontSize: 11, color: C.textLight }}>
                              Cód. {String(Number(c.codigo))}{c.localidad ? ` · ${c.localidad}` : ''}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </Casilla>

              <div style={{ ...celda, gridColumn: 'span 3', display: 'flex', alignItems: 'center' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 11, fontWeight: 700, color: C.dark, cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  <input
                    type="checkbox" checked={f.is_new_client}
                    onChange={e => setF(p => ({ ...p, is_new_client: e.target.checked }))}
                    style={{ width: 15, height: 15, accentColor: C.accent, cursor: 'pointer' }}
                  />
                  Cliente nuevo
                </label>
              </div>

              <Casilla rot={`Dirección fiscal${obligNuevo}`} span={5}>
                <input style={campo} value={f.bill_address} onChange={set('bill_address')} />
              </Casilla>
              <Casilla rot="Ciudad y provincia *" span={3}>
                <input style={campo} value={f.bill_city} onChange={set('bill_city')} />
              </Casilla>
              <Casilla rot={`WhatsApp${obligNuevo}`} span={2}>
                <input style={campo} value={f.phone} onChange={set('phone')} />
              </Casilla>

              <Casilla rot="A cargo de Sr." span={4}>
                <input style={campo} value={f.client_name} onChange={set('client_name')} />
              </Casilla>
              <Casilla rot={`E-mail${obligNuevo}`} span={6}>
                <input type="email" style={campo} value={f.email} onChange={set('email')} />
              </Casilla>

              {/* La pone ARCA con el CUIT y no se toca: antes se elegía de una
                  lista y entraba cualquier cosa. Si ARCA no la informa, queda
                  vacía y la completa administración, pero el pedido sale. */}
              <Casilla rot={ivaSoloDeArca ? 'Condición IVA (la pone ARCA)' : `Condición IVA${obligNuevo}`} span={4}>
                {ivaSoloDeArca ? (
                  <>
                    <div style={{
                      ...campo, display: 'flex', alignItems: 'center',
                      background: C.bg, color: f.tax_condition ? C.text : C.textLight,
                      fontWeight: f.tax_condition ? 700 : 400,
                    }}>
                      {f.tax_condition || (arca?.estado === 'buscando' ? 'buscando…' : '—')}
                    </div>
                    {!f.tax_condition && arca?.estado !== 'buscando' && cuitValido(f.cuit.replace(/[^0-9]/g, '')) && (
                      <span style={{ fontSize: 10, color: '#b45309', fontWeight: 700, display: 'block' }}>
                        ARCA no la informa: la completa administración
                      </span>
                    )}
                  </>
                ) : (
                  <select style={{ ...campo, cursor: 'pointer' }} value={f.tax_condition} onChange={set('tax_condition')}>
                    <option value="">—</option>
                    {CONDICIONES_IVA.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                )}
              </Casilla>
              <Casilla rot={`CUIT${obligNuevo}`} span={3}>
                <input style={campo} value={f.cuit} onChange={set('cuit')} placeholder="30-12345678-9" />
                {/* Un cliente es de un solo vendedor: si es de otro, el pedido no sale. */}
                {cuitOcupado && (
                  <span style={{ fontSize: 10, color: '#b91c1c', fontWeight: 700, display: 'block' }}>
                    Es cliente de otro vendedor
                  </span>
                )}
                {/* Lo que dijo ARCA del cliente nuevo. */}
                {arca?.estado === 'buscando' && (
                  <span style={{ fontSize: 10, color: C.textLight, display: 'block' }}>buscando en ARCA…</span>
                )}
                {arca?.estado === 'ok' && (
                  <span style={{
                    fontSize: 10, fontWeight: 700, display: 'block',
                    color: arca.datos.estado && arca.datos.estado !== 'ACTIVO' ? '#b91c1c' : C.ok,
                  }}>
                    {arca.datos.estado && arca.datos.estado !== 'ACTIVO'
                      ? `ARCA: CUIT ${arca.datos.estado.toLowerCase()}`
                      : '✓ datos traídos de ARCA'}
                  </span>
                )}
                {arca?.estado === 'error' && (
                  <span style={{ fontSize: 10, color: '#b45309', fontWeight: 700, display: 'block' }}>{arca.mensaje}</span>
                )}
              </Casilla>
              <Casilla rot="Cond. de pago *" span={3}>
                {/* De una lista y obligatoria: antes escribían cualquier cosa. */}
                <select style={{ ...campo, cursor: 'pointer' }} value={f.payment_terms} onChange={set('payment_terms')}>
                  <option value="">elegir…</option>
                  {CONDICIONES_PAGO.map(c => <option key={c} value={c}>{c}</option>)}
                  {/* Un pedido viejo que se edita conserva la suya. */}
                  {f.payment_terms && !(CONDICIONES_PAGO as readonly string[]).includes(f.payment_terms) && (
                    <option value={f.payment_terms}>{f.payment_terms} (anterior)</option>
                  )}
                </select>
              </Casilla>

              {/* Tildó cliente nuevo, pero el CUIT ya es de un cliente. */}
              {f.is_new_client && yaExiste && (
                <div style={{
                  ...celda, gridColumn: '1 / -1', background: '#fffbeb',
                  color: '#92400e', fontSize: 13, lineHeight: 1.45,
                }}>
                  {yaExiste.propios.length > 0 ? (
                    <>
                      <b>Este CUIT ya es tu cliente: no es un cliente nuevo.</b>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                        {yaExiste.propios.map(c => (
                          <button
                            key={c.codigo} type="button" onClick={() => usarClienteExistente(c.codigo)}
                            style={{
                              padding: '7px 12px', borderRadius: 8, border: '1px solid #f59e0b',
                              background: C.white, color: '#92400e', fontWeight: 700, fontSize: 13, cursor: 'pointer',
                            }}
                          >
                            Usar el {String(Number(c.codigo))} · {c.razon_social ?? 'sin nombre'}
                            {c.localidad ? ` · ${c.localidad}` : ''}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <b>Este CUIT ya es cliente de FEMAVI, de otro vendedor. Consultá con administración antes de cargarlo.</b>
                  )}
                </div>
              )}
            </div>

            {/* ---------- Entregar a ---------- */}
            <div className="planilla" style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)' }}>
              <div className="rotulo-lateral" style={{ ...rotuloLateral, gridColumn: 'span 2', gridRow: 'span 3' }}>
                ENTREGAR A
              </div>

              <Casilla rot={`Dirección${obligNuevo}`} span={7}>
                <input style={campo} value={f.delivery_address} onChange={set('delivery_address')} />
              </Casilla>
              <Casilla rot="WhatsApp" span={3}>
                <input style={campo} value={f.ship_phone} onChange={set('ship_phone')} />
              </Casilla>

              <Casilla rot={`Ciudad y provincia${obligNuevo}`} span={6}>
                <input style={campo} value={f.ship_city} onChange={set('ship_city')} />
              </Casilla>
              <div style={{ ...celda, gridColumn: 'span 4', display: 'flex', alignItems: 'center' }}>
                <button
                  type="button" onClick={copiarDireccion}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 9px',
                    background: C.accentMuted, color: C.accent, border: `1px solid ${C.border}`,
                    borderRadius: 5, fontSize: 10, fontWeight: 700, cursor: 'pointer',
                    fontFamily: "'DM Sans', sans-serif", textTransform: 'uppercase', letterSpacing: '0.04em',
                  }}
                >
                  <Copy style={{ width: 11, height: 11 }} /> Igual a facturación
                </button>
              </div>

              <Casilla rot="A cargo de" span={4}>
                <input style={campo} value={f.ship_contact} onChange={set('ship_contact')} />
              </Casilla>
              <Casilla rot="Transporte" span={4}>
                <input style={campo} value={f.carrier} onChange={set('carrier')} />
              </Casilla>
              <Casilla rot="Zona" span={2}>
                <input style={campo} value={f.zone} onChange={set('zone')} />
              </Casilla>
            </div>

            {/* ---------- Productos ---------- */}
            <datalist id="lista-productos">
              {products.map(p => <option key={p.slug} value={p.name} />)}
            </datalist>

            <div style={{ overflowX: 'auto' }}>
              <table className="tabla-productos" style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={{ ...thP, width: 85 }}>Cantidad *</th>
                    <th style={{ ...thP, width: 115 }}>Envase *</th>
                    <th style={thP}>Descripción de productos *</th>
                    <th style={{ ...thP, width: 115 }}>Precio unitario *</th>
                    <th style={{ ...thP, width: 120, textAlign: 'right' }}>Total</th>
                    <th style={{ ...thP, width: 56, borderRight: BORDE }} />
                  </tr>
                </thead>
                <tbody>
                  {renglones.map(r => {
                    const presentaciones = presentacionesDe.get(r.product.trim().toLowerCase()) ?? [];
                    return (
                      <tr key={r.id} style={
                        renglonesMal.includes(r.id) ? { background: '#fef2f2' }
                          : totalDe(r) < 0 ? { background: '#f0fdf4' }
                          : undefined
                      }>
                        <td style={tdP} data-etiqueta="Cantidad">
                          <input
                            id={`cantidad-${r.id}`}
                            style={campo} inputMode="decimal" value={r.quantity}
                            onChange={e => setRenglon(r.id, 'quantity', limpiarCantidad(e.target.value))}
                          />
                        </td>
                        <td style={tdP} data-etiqueta="Envase">
                          <input
                            style={campo} value={r.presentation}
                            placeholder={num(r.quantity) < 0 ? '' : 'ej: 2x200'}
                            title={presentaciones.length ? 'Envases de este producto: ' + presentaciones.join(', ') : undefined}
                            onChange={e => setRenglon(r.id, 'presentation', e.target.value)}
                          />
                        </td>
                        <td style={tdP} data-etiqueta="Descripción">
                          <input
                            style={campo} list="lista-productos" value={r.product}
                            onChange={e => setRenglon(r.id, 'product', e.target.value)}
                          />
                        </td>
                        <td style={tdP} data-etiqueta="Precio unitario">
                          <input
                            style={campo} inputMode="decimal" value={r.unitPrice}
                            placeholder="$ x litro o kilo"
                            onChange={e => setRenglon(r.id, 'unitPrice', e.target.value.replace(/[^\d.,]/g, ''))}
                          />
                        </td>
                        <td data-etiqueta="Total" style={{
                          ...tdP, textAlign: 'right', fontWeight: 700,
                          color: totalDe(r) < 0 ? VERDE_BONIF : totalDe(r) ? C.dark : C.textLight,
                          whiteSpace: 'nowrap',
                        }}>
                          {totalDe(r) < 0 && (
                            <span style={{
                              display: 'block', fontSize: 8, fontWeight: 800,
                              letterSpacing: '0.06em', color: VERDE_BONIF,
                            }}>BONIFICACIÓN</span>
                          )}
                          {totalDe(r) ? money.format(totalDe(r)) : '—'}
                        </td>
                        <td style={{ ...tdP, borderRight: BORDE, textAlign: 'center', whiteSpace: 'nowrap' }}>
                          {/* Bonificar este producto: solo en lo comprado, con precio. */}
                          {r.product.trim() && r.unitPrice.trim() && num(r.quantity) > 0 && (
                            <button
                              type="button" onClick={() => bonificarRenglon(r.id)}
                              title="Bonificar este producto: agrega la bonificación abajo"
                              style={{
                                width: 22, height: 22, borderRadius: 4, background: 'transparent',
                                border: 'none', color: VERDE_BONIF, cursor: 'pointer',
                                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                              }}
                            >
                              <Gift style={{ width: 12, height: 12 }} />
                            </button>
                          )}
                          <button
                            type="button" onClick={() => quitarRenglon(r.id)} title="Limpiar renglón"
                            style={{
                              width: 22, height: 22, borderRadius: 4, background: 'transparent',
                              border: 'none', color: C.textLight, cursor: 'pointer',
                              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                            }}
                          >
                            <Trash2 style={{ width: 11, height: 11 }} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  <tr>
                    <td colSpan={4} style={{ ...tdP, textAlign: 'right', fontWeight: 800, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: C.dark, background: '#eef3f8' }}>
                      Total del pedido
                    </td>
                    <td style={{ ...tdP, textAlign: 'right', fontWeight: 800, fontSize: 16, color: C.dark, background: '#eef3f8', whiteSpace: 'nowrap' }}>
                      {money.format(total)}
                    </td>
                    <td style={{ ...tdP, borderRight: BORDE, background: '#eef3f8' }} />
                  </tr>
                </tbody>
              </table>
            </div>

            {/* ---------- Observaciones ---------- */}
            <div className="planilla" style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)' }}>
              <div className="rotulo-lateral" style={{ ...rotuloLateral, gridColumn: 'span 2' }}>
                OBSERVACIONES
              </div>
              <div style={{ ...celda, gridColumn: 'span 10' }}>
                <textarea
                  style={{ ...campo, minHeight: 54, resize: 'vertical' }}
                  value={f.notes} onChange={set('notes')}
                  placeholder="Horario de entrega, instrucciones especiales, cualquier aclaración…"
                />
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 12, flexWrap: 'wrap' }}>
            <button
              type="button" onClick={agregarRenglon}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px',
                background: C.white, color: C.accent, border: `1.5px solid ${C.border}`,
                borderRadius: 7, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                fontFamily: "'DM Sans', sans-serif",
              }}
            >
              <Plus style={{ width: 12, height: 12 }} /> Agregar renglón
            </button>
            <span style={{ fontSize: 11, color: C.textLight }}>* campos obligatorios</span>
          </div>

          <button type="button" onClick={() => void submit()} disabled={enviando} style={{
            width: '100%', marginTop: 16, padding: 15,
            background: enviando ? C.textLight : C.accent,
            color: C.white, fontSize: 15, fontWeight: 700, borderRadius: 9,
            border: 'none', cursor: enviando ? 'not-allowed' : 'pointer',
            fontFamily: "'DM Sans', sans-serif",
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8,
          }}>
            {enviando && <Loader2 style={{ width: 16, height: 16 }} className="spin" />}
            {enviando ? (avisar ? 'Enviando…' : 'Guardando…') : `${textoBoton} — ${money.format(total)}`}
          </button>
        </form>

      <style>{`
        @keyframes girar { to { transform: rotate(360deg); } }
        .spin { animation: girar 1s linear infinite; }

        /* Los campos no tienen recuadro propio — el recuadro es el de la
           planilla — así que el foco se marca pintando la celda. */
        .planilla input:focus, .planilla select:focus, .planilla textarea:focus,
        .tabla-productos input:focus { background: #eaf3fb !important; }

        .tabla-productos { min-width: 720px; }

        /* En celular la planilla se desarma en una sola columna y cada producto
           queda como ficha, para no tener que arrastrar la pantalla de costado. */
        @media (max-width: 760px) {
          .planilla { grid-template-columns: 1fr !important; }
          .planilla > * { grid-column: span 1 !important; grid-row: auto !important; }
          .rotulo-lateral {
            justify-content: flex-start !important;
            background: #dde7f2 !important; padding: 7px 8px !important;
          }
        }

        @media (max-width: 720px) {
          .tabla-productos { min-width: 0; }
          .tabla-productos thead { display: none; }
          .tabla-productos,
          .tabla-productos tbody,
          .tabla-productos tr,
          .tabla-productos td { display: block; width: 100%; }
          .tabla-productos tr { border-bottom: ${BORDE}; padding: 8px 10px; }
          .tabla-productos td {
            border: none !important; padding: 0 0 8px !important;
            text-align: left !important;
          }
          .tabla-productos td[data-etiqueta]::before {
            content: attr(data-etiqueta); display: block; font-size: 9px;
            font-weight: 700; color: ${C.textMuted}; text-transform: uppercase;
            letter-spacing: 0.05em; margin-bottom: 2px;
          }
          .tabla-productos td[data-etiqueta="Total"] { text-align: right !important; }
          .tabla-productos td[colspan] { text-align: right !important; }
        }
      `}</style>
    </>
  );
}
