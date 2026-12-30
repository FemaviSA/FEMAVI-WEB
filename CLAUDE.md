# FEMAVI / FemWay — contexto para Claude

Claude lee este archivo solo al abrir el proyecto. Es el resumen corto; el
detalle está en **`TRASPASO.md`** (escrito el 30/09/2026 mirando la base). Si
algo de acá contradice lo que ves en la base, **gana la base**: avisá y corregí
este archivo.

Última revisión: 30/12/2026.

---

## Quién trabaja acá

- **Santiago Daurat** decide cómo funciona el negocio. Escribe corto y muchas
  veces dicta por voz, así que aparecen palabras raras: "Femboy", "femwey" o
  "fenway" = **FemWay**; "quit" = **CUIT**.
- **Su hermano** entró a FEMAVI y tiene su propia PC. Su primer proyecto es
  **cobranzas de los clientes de FemWay**, como una pantalla más dentro del
  **panel de admin** que ya existe (él ya lo usa para ventas). No es un programa
  aparte: mismo login, misma base, mismo código.

Cómo responder (lo que funcionó con Santiago y vale para los dos):

- En **castellano rioplatense**, corto y sin jerga técnica salvo que haga falta.
- Decir **qué se probó y con qué datos reales** ("lo probé con el cliente 03707
  y dio $X"), no "funciona".
- Avisar **antes** los efectos colaterales: números que cambian, pedidos que van
  a necesitar un dato nuevo.
- Si algo se rompió por culpa de uno, decirlo primero y sin adornos.
- Limpiar **siempre** lo que se usó para probar (pedidos, clientes, sesiones,
  contadores).

## Reglas de trabajo (no negociables)

1. **Mostrar antes de construir.** Para algo grande (una pantalla nueva, una
   tabla nueva, un estado nuevo, cualquier cosa que cambie números que alguien
   ya mira): primero un esquema corto con un ejemplo real, después las
   consecuencias, **esperar el OK de Santiago** y recién ahí tocar la base o las
   pantallas. Una vez se construyó todo de una (devoluciones y rentabilidad) y
   se revirtió entero.
2. **La base es la de producción.** No hay base de prueba. Una migración, un
   `update` o un `delete` pegan sobre datos reales al instante. Antes de cambiar
   o borrar datos: decir qué, cuántas filas y esperar el OK. Antes de borrar,
   guardar una copia (`to_jsonb(fila)` a un archivo).
3. **Push a `main` = publicado.** Vercel despliega solo al pushear a `main` y el
   sitio es https://www.femavi.com.ar, que usan los vendedores todos los días.
   Lo de cobranzas va en una **rama propia** (`cobranzas`); a `main` entra
   cuando Santiago lo vio. Las ramas generan una vista previa en Vercel.
4. **Dos personas en el mismo repo.** Santiago trabaja desde dos PCs más.
   `git pull` al empezar, commit + push al terminar. Si el repo está atrasado o
   hay cambios sin subir, avisar antes de seguir.
5. **Nunca crear ni borrar un pedido real sin OK explícito.** Crear uno consume
   un número y manda mails. "Escribir un pedido" puede ser armarlo para
   revisar, no cargarlo.
6. **Sin claves en el repo.** `.env` está en `.gitignore` y queda así. Las
   claves delicadas (la del sincronizador de la oficina, el certificado de
   ARCA, los secretos de Supabase) no hacen falta para trabajar en el admin.

## El negocio

**FEMAVI** es la empresa de siempre: productos químicos industriales,
~20.500 clientes en el sistema viejo, historial desde 1995.

**FemWay** es una unidad nueva adentro de FEMAVI desde **octubre de 2026**,
con lista de precios propia, comisiones propias, **cuenta de banco propia** y
clientes nuevos o dormidos recuperados.

**La regla de oro: FEMAVI y FemWay nunca se mezclan.** Cualquier pantalla de
ventas, estadística, comisiones o **cobranzas** corta por proyecto antes que
por cualquier otra cosa.

- El proyecto del pedido es `orders.proyecto` (`'femavi'` | `'femway'`), que
  sale del código del vendedor (`sellers.proyecto`).
- **Vendedores de FemWay:** 14 Alberto Nasser, 55 Victor Migueles,
  56 Guillermo Uraguchi, 57 Mariano Vega (gerente, ve al equipo entero),
  61 Jonatan Sposito (distribuidor), 62 Fernando Parsiale y 93 Damián Gómez.
  La lista al día está en la tabla `sellers`. El que trabaja en los dos
  proyectos tiene dos códigos (Damián es 92 en FEMAVI y 93 en FemWay). Ojo: 31
  es Culzoni y 21 es Poleri.
- **Distribuidores** (`sellers.es_distribuidor`): nos compran para revender;
  su facturación va aparte de la del equipo.
- **Clientes de FemWay:** tabla `femway_clientes`. Es una **copia** tomada del
  sistema viejo una sola vez; si después cambia el sistema viejo, la copia
  queda con el dato viejo. El mismo cliente lleva el mismo código en los dos
  lados; los que nacen en FemWay usan la serie desde 50001. Un cliente de
  FemWay es de **un solo vendedor**.
- **Estados del pedido:** recibido → a confirmar → aprobado, o rechazado;
  además "diferido" (manual, con fecha). **Solo `aprobado` cuenta** como venta.
- **Para imprimir** (desde el 17/12/2026): un aprobado sin `orders.impreso_at`
  está en la solapa "Para imprimir" del panel hasta que alguien toca "Ya lo
  imprimí". Si la planilla vuelve a salir por mail (ACTUALIZADO), la base
  borra la marca. De lunes a viernes a las 9 la función
  `recordatorio-imprimir` manda un mail a ventas@ y santiago@ con los que
  faltan (si no falta ninguno, no manda).
- **Períodos:** FemWay mide por **mes calendario**. FEMAVI mide por
  **ciclo**, que va adelantado al almanaque y cierra cada vendedor.
- **1 L = 1 kg:** el volumen es un solo número. Cantidad = total en L/kg,
  envase = `2x200`, precio = por L/kg. Cantidad negativa = bonificación.
- **Nada de lo administrativo se le muestra al vendedor.** Regla de Santiago:
  "no quiero avisos a los vendedores de nada administrativo". Antes de mostrarle
  algo nuevo a un vendedor (por ejemplo, la deuda de un cliente), preguntar.

## El sistema viejo (de ahí salen las facturas)

FEMAVI factura con un sistema **RM/COBOL** de hace décadas. La web **solo lo
lee**, nunca escribe en él. Una PC de la oficina corre
`scripts/sincronizador` cada 15 minutos y sube los cambios a tablas `hist_*`:

| Archivo viejo | Tabla | Qué es |
|---|---|---|
| MAECLI | `hist_clientes` | clientes (código de 5 dígitos, `cond_pago`, vendedor, expreso) |
| HISTPEDI | `hist_comprobantes` | comprobantes facturados (`total`, `fecha`, `fecha_comprobante`, `tipo`, `pedido`, `vendedor`, `anulado`) |
| HISDEPED | `hist_renglones` | renglones de cada comprobante |
| MAEART | `hist_articulos` | artículos |
| REMITOS | `hist_remitos_pendientes` | remitos emitidos todavía sin facturar |
| MAEEXPRE | `hist_expresos` | transportes |

Lo que hay que saber para leer comprobantes:

- **Tipo 9 = factura. Tipos 3, 6 y 7 = nota de crédito** (restan; la cantidad
  se guarda positiva y el signo lo da el tipo). El tipo 4 todavía no se sabe
  qué es.
- **`anulado = true` no es venta**: toda consulta lleva `and not anulado`.
- **La fecha que manda es `fecha_comprobante`** (la del remito o factura).
  `fecha` es el día que se cargó el pedido.
- **Cómo saber si un comprobante es de FemWay:** `pedido` coincide con el
  `order_number` de un pedido de FemWay, **o** `vendedor` es un código de
  FemWay, este último **solo desde el 01/09/2026** porque los códigos viejos se
  reciclan. Hacen falta los dos criterios. Ya está resuelto en
  `admin_factura_interna`: mirar cómo lo hace ahí.
- Se sincroniza **solo lo facturado**: un pedido ingresado en el sistema viejo
  no aparece hasta que se factura. Los números van unos días atrás a propósito.

### Factura interna FEMAVI → FemWay: cierre de mes (migración 0117)

- Un mes **cerrado no cambia más**: `admin_factura_interna` devuelve lo guardado
  en `factura_interna_cierres`. Cierra y reabre solo Santiago, en orden.
- Lo que aparece después de cerrar (devolución, comprobante tardío, anulado o
  corregido) va al mes abierto como **"ajuste de meses anteriores"**. La
  devolución entra en el mes de la NC, **al costo con que se cobró**.
- Un saldo negativo queda a favor de FemWay y se descuenta el mes siguiente.

### Cobranzas de FemWay (desde el 17/12/2026, rama `cobranzas`)

**No se sincronizan del sistema viejo** (decisión del 17/12/2026): las facturas
pendientes se cargan **arrastrando su PDF** en `/admin/cobranzas`, y los pagos
se cargan a mano. Pantalla `src/pages/admin/Cobranzas.tsx`, lector del PDF en
`src/lib/cobranzasLectura.ts` (probado con las 7 facturas de Uraguchi), datos
en `src/lib/cobranzas.ts`.

- Tablas (migración 0114): `cobranzas_facturas`, `cobranzas_vencimientos`
  (una o más cuotas), `cobranzas_notas` (cada llamado, con "volver a llamar")
  y `cobranzas_pagos`. El PDF va al bucket privado `cobranzas`.
- Permisos: `cobranzas_puede()` = admin que ve todo o admin de FemWay. Los
  vendedores no ven nada.
- El saldo es total − pagos; los pagos cubren las cuotas en orden.
- Las facturas traen las cuentas de banco de FEMAVI (Credicoop y Santander),
  no una de FemWay.

## Lo técnico

- **Stack:** React 19 + Vite + TypeScript, Tailwind 4 en el admin.
  `npm run dev` para levantarlo. Necesita un `.env` en la carpeta del proyecto
  con dos datos: `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`. Son públicos
  (viajan dentro del sitio a cada navegador; los datos los protegen los permisos
  de la base), pero el archivo igual no va en git: se lo pasa Santiago copiado.
- **Supabase**, proyecto `lhqawwjszwjzxxsonvwa`. Migraciones en
  `supabase/migrations/` numeradas (la última al 30/12/2026 es la 0118); la
  próxima sigue la numeración.
- **Admin:** `src/pages/admin/*`, layout en `src/components/AdminLayout.tsx`,
  rutas en `src/App.tsx` con `RequireAuth`. `is_admin()` compara el mail del
  login contra `admin_emails`. Si `admin_emails.proyecto = 'femway'`, ese admin
  ve solo FemWay: toda pantalla nueva respeta `useProyectoAdmin`.
- **Lógica de FemWay:** `src/lib/femway.ts`. Sistema viejo: `src/lib/historial.ts`.
  Pedidos: `src/lib/adminOrders.ts`.

Trampas que ya costaron caro:

- **Permisos de funciones nuevas:** toda función `security definer` lleva
  `revoke all on function f(...) from public, anon, authenticated;` y después
  el `grant` justo. Revocar solo a `public` dejó una vez una función abierta a
  internet. Verificar con `has_function_privilege('anon', 'public.f(args)', 'execute')`.
- **Triggers:** un trigger sin `security definer` corre como el usuario. Si
  llama a una función cerrada, el admin no puede guardar.
- **`sellers` se lee por columna:** una columna nueva necesita su
  `grant select (columna)` o el panel entero falla con
  "permission denied for table sellers".
- **Código de cliente:** `orders.client_code` va **sin ceros** ("1805");
  `hist_clientes.codigo` y `femway_clientes.codigo` van con 5 dígitos ("01805").
  Comparar con `ltrim(codigo, '0')`.
- **Las horas de la base son UTC.** Pasarlas a hora argentina antes de
  mostrarlas o informarlas (`at time zone 'America/Argentina/Buenos_Aires'`).
  Un pedido de las 22 UTC es del día anterior.
- **Edge functions:** lo desplegado en Supabase puede no estar en
  `supabase/functions/`. Comparar antes de tocar algo de mails.
- **Una PC de la oficina tiene Chrome 109:** no anda CSS moderno sin respaldo
  (colores `oklch`, `:has`, anidamiento). Hay respaldo hex en `src/index.css`.
- **Probar como admin en SQL:**
  `set local role authenticated; set local request.jwt.claims = '{"email":"santiago@femavi.com.ar"}';`
  dentro de un `begin; ... rollback;`.
