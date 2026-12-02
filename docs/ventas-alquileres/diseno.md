# Ventas y alquileres — diseño y Bloque 0

Módulo privado del admin para presupuestar la venta de simuladores, registrar ventas y eventos de
alquiler, y comparar lo esperado con lo real. Carga manual, solo administrador, independiente de
Finanzas y de los demás circuitos comerciales.

**Estado (01/12/2026): PUBLICADO.** SQL migrado en SIM WEB (25 de 25, huella `3151335…`) y app en
Producción desde `92417d5`. Registro: [publicacion.md](publicacion.md). Uso diario:
[guia-de-uso.md](guia-de-uso.md).

**IVA, productos en dólares y cotización (02/12/2026): PUBLICADO.** SQL migrado en SIM WEB (34 de
34, huella `5e512b4b…`) y app en Producción desde `02c5c2d`. La vuelta atrás al despliegue anterior
está cerrada porque ya hay datos nuevos. Ver [iva-usd.md](iva-usd.md) y el registro en
[publicacion-iva-usd.md](publicacion-iva-usd.md).

## Decisiones aprobadas

Diseño aprobado por el owner el 29/11/2026, con estas precisiones:

1. **Margen sobre el precio TOTAL de venta**, no recargo sobre el costo. Los importes fijos de
   traslado e instalación forman parte de ese total: no se suman encima.
2. **Importes tal como se cargan.** Cambió el 01/12/2026 con IVA y dólares (decisión 9): el único
   impuesto que se calcula es el 21 % de IVA donde se marca «Agregar IVA». La indicación única para
   formularios y fichas es `NOTA_IMPORTES` (`lib/ventasAlquileres.ts`): «Importes tal como los
   cargás. Solo se suma el 21 % de IVA donde marcás «Agregar IVA»: es una referencia para
   presupuestar y cobrar, no una liquidación de impuestos.»
3. **Finalizar** significa que la operación terminó y sus costos reales están completos. No exige
   saldo cero ni bajar el importe acordado.
   - El saldo pendiente se muestra siempre, también en una operación finalizada.
   - Los cobros se registran (y se anulan) sin reabrir.
   - Los costos y los datos de la operación se cambian solo reabriéndola.
   - Bajar el importe acordado representa un descuento o ajuste real y exige un motivo. Cada cambio
     queda en `va_importe_ajustes`; la suba se registra igual, con motivo opcional.
   - Resultado económico, cobrado y pendiente se mantienen separados.
4. **Ganancia esperada** = importe acordado − costos estimados. Se conserva además la comparación
   contra el presupuesto original.
5. **Nombres** (precisión del 29/11/2026, antes del commit de B0). Se usan en la base, la API y las
   pantallas (`ROTULOS` en `lib/ventasAlquileres.ts`):
   - el precio que da el margen objetivo es el **«Precio objetivo»** (`precio_objetivo`);
   - su ganancia es la **«Ganancia al margen objetivo»**;
   - importe acordado − precio objetivo es la **«Diferencia respecto del precio objetivo»**: puede
     incluir negociación, pero también redondeos o ajustes anteriores al envío;
   - el **precio final** guardado en el presupuesto y el **importe acordado** de la venta se
     conservan por separado;
   - no hay historial de versiones del presupuesto en esta etapa.
6. **Corregir un movimiento** (B2, para «anular y reemplazar cuando corresponda»): una sola RPC,
   `va_movimiento_corregir`, anula el original con su motivo y carga el reemplazo en la misma
   transacción. Si el reemplazo no es válido o falla, el original queda vigente. Sigue las reglas
   de anular: los cobros se corrigen también con la operación finalizada; los costos, solo en curso.
7. **En curso no se compara** (precisión del 30/11/2026, antes del commit de B2). En una operación
   en curso se muestran la ganancia esperada y el resultado provisional por separado, aclarando que
   el resultado depende de los costos registrados hasta el momento. «Contra lo esperado» (y, en
   ventas, «contra el margen objetivo») queda para las finalizadas con estimación. En los resúmenes,
   esperado y real se comparan sobre el mismo conjunto: las finalizadas con estimación. La regla es
   una sola (`vistaEsperado` en `lib/ventasAlquileresOperaciones.ts`).
8. **La venta copia su presupuesto** (B3). Además de los costos estimados y el precio objetivo,
   copia el **precio final** y el **margen objetivo**. Así, si la venta se anula y el presupuesto
   vuelve a editarse, la venta anulada conserva sus referencias; la nueva venta copia el presupuesto
   de ese momento. La «Diferencia respecto del precio objetivo» (acordado − precio objetivo) se
   conoce al vender y se muestra siempre; en los resúmenes se suma sobre todas las ventas listadas.
9. **IVA y dólares** (pedido del 01/12/2026, después de publicar). Detalle en [iva-usd.md](iva-usd.md).
   - **IVA de compra por producto:** «Agregar IVA (+21 %)» significa que el importe cargado no lo
     incluye. Integra el costo; no se descuenta como crédito fiscal.
   - **Productos en dólares:** se pasan a pesos con una cotización común por presupuesto (DolarHoy,
     blue venta), que no cambia sola.
   - **IVA de venta aparte:** precio sin IVA, IVA y total al cliente. La ganancia y el margen usan
     el precio sin IVA; los cobros y el pendiente, el total.
   - **Ventas:** `importe_acordado` es la venta sin IVA.
   - **IVA fijo con cobros** (revisión final): con cobros vigentes, el IVA de venta no se agrega
     ni se quita (`iva_con_cobros`, en la RPC y en el trigger). El importe acordado se sigue
     ajustando con sus reglas; el reparto de cada cobro entre venta e IVA se calcula, no se guarda.
   - **Datos anteriores:** quedan en pesos y sin IVA, con los mismos importes.

## Fórmulas

Una sola definición, escrita dos veces y atada por una prueba de contrato. La foto que se guarda la
calcula `public.va_calcular` (SQL); `lib/ventasAlquileres.ts` hace la vista previa y los resúmenes.
`lib/ventasAlquileres.integration.ts` exige que den lo mismo al centavo, con los mismos códigos de
error.

**Presupuesto**

| Cifra | Fórmula |
|---|---|
| Costos totales (C) | Σ(cantidad × costo unitario) + costo de traslado + costo de instalación. Cada costo una sola vez. |
| Precio objetivo | C / (1 − m/100), **hacia arriba al peso entero**. En enteros: pesos = ⌈C_centavos × 100 / (10000 − m_bp)⌉. Es el menor precio en pesos que alcanza el margen. |
| Ganancia al margen objetivo | precio objetivo − C |
| Precio total (P) | El precio final del presupuesto si se cargó (negociación, redondeo o ajuste); si no, el precio objetivo. |
| Cobros fijos (S) | Suma de los servicios con «importe fijo». «Incluido en el precio» vale 0 acá; 0 = sin cargo. |
| Equipos | P − S: lo que ve el cliente como resto. Si S > P, se rechaza (`servicios_superan_total`). |
| Ganancia esperada | P − C |
| Margen | (P − C) / P × 100, con un decimal; las mitades se alejan del cero. |

Con un precio final, los cobros fijos quedan como están y se ajusta la parte de equipos.

Avisos, que no bloquean:
- `bajo_objetivo`: el margen queda debajo del objetivo.
- `perdida`: P < C.
- `equipos_bajo_costo`: con cobros fijos, P − S queda debajo del costo de las líneas.
- `sin_costos`: todavía no hay costos.

**Operación (venta o evento)**, sumando solo los movimientos vigentes (no anulados):

| Cifra | Fórmula |
|---|---|
| Cobrado | Σ ingresos |
| Pendiente | acordado − cobrado. Siempre ≥ 0, porque lo cobrado nunca supera lo acordado. |
| Costos reales | Σ costos |
| Resultado | acordado − costos reales. **No depende de lo cobrado.** Es provisional mientras la operación está en curso. |
| Margen real | resultado / acordado |
| Ganancia esperada | acordado − costo estimado (solo con estimación; en alquileres es opcional) |
| Diferencia contra lo esperado | resultado − ganancia esperada. Por costos: estimado − real. |
| Precio objetivo (solo venta) | copia del **precio objetivo** del presupuesto al vender (`precio_objetivo`) |
| Ganancia al margen objetivo | precio objetivo − costo estimado |
| Diferencia respecto del precio objetivo | acordado − precio objetivo |

La diferencia respecto del precio objetivo puede venir de una negociación, pero también de un
redondeo o un ajuste hecho antes de enviar el presupuesto. El precio final del presupuesto (copiado
en la venta al vender) y el importe acordado de la venta se conservan por separado.

**Rangos.**
- Cada importe va de $ 0 a $ 9.999.999.999,99 (`numeric(12,2)`). También el costo total, el
  precio objetivo y la suma de costos de una operación.
- Margen de 0 a 90 %, con dos decimales; 100 % dividiría por cero.
- Cantidad de 1 a 999, hasta 200 líneas, de 1 a 50 simuladores.
- En TypeScript toda multiplicación o suma intermedia va en BigInt: 200 líneas × 999 × máximo y
  ganancia × 10.000 superan 2^53. Un resumen de más de ~9.000 operaciones al máximo da
  `RangeError` en vez de un número corrido.

## Ejemplos que validan los cálculos

Los verifican, al centavo, `lib/ventasAlquileres.test.ts`, la verificación SQL y la integración.

**A. Precio y servicios.** C = $ 2.550.000: componentes $ 2.450.000 + traslado $ 60.000 +
instalación $ 40.000. m = 15 %.

| Caso | Total | Composición | Margen |
|---|---|---|---|
| Base (C = $ 850.000) | 1.000.000 | — | 15,0 % |
| Servicios incluidos | 3.000.000 | todo incluido | 15,0 % |
| Fijos 80.000 + 70.000 | 3.000.000 | equipos 2.850.000 + 80.000 + 70.000 | 15,0 % |
| Precio final 2.900.000 | 2.900.000 | equipos 2.750.000 + 80.000 + 70.000 | 12,1 % (aviso) |
| Fijos 500.000 + 400.000 | 3.000.000 | equipos 2.100.000 < costo 2.450.000 | 15,0 % (aviso) |
| Fijos 3.100.000 | — | — | rechazado |

- Redondeo: C $ 1.234.567 → 1.452.431,76 → **$ 1.452.432**.
- Extremos: m 0 % → P = C; m 90 % → P = 10 × C.

**B. Venta.** Precio objetivo $ 3.000.000, precio final del presupuesto $ 2.900.000, importe
acordado $ 2.900.000, costos estimados $ 2.550.000.
- Costos reales $ 2.620.000.
- Resultado $ 280.000 (9,7 %) contra $ 350.000 de ganancia esperada (12,1 %) y $ 450.000 de
  ganancia al margen objetivo (15 %).
- Diferencias: −2,4 puntos contra lo esperado; −100.000 respecto del precio objetivo; −70.000 por
  costos.
- Si se finaliza después del anticipo (sin cobrar el saldo): pendiente $ 1.450.000 y el resultado
  sigue siendo $ 280.000.

**C/D. Resúmenes de diciembre.**
- Ventas: 2 (1 finalizada, 1 en curso).
  - Acordado 4.900.000; cobrado 3.900.000; pendiente 1.000.000; costos 3.820.000.
  - Ganancia esperada 650.000.
  - Resultado final 280.000 (9,7 %) + provisional 800.000.
- Alquileres: Expo (finalizado) + Cumpleaños (en curso, sin estimación).
  - Esperada 850.000, en 1 de 2 eventos; real de ese evento 815.000 (−35.000).
  - Resultado final 815.000 + provisional 340.000.

## Modelo de datos (`db/ventas-alquileres.sql`)

| Tabla | Qué guarda |
|---|---|
| `va_categorias` | Categoría del catálogo: nombre único (sin distinguir mayúsculas), orden y activa. |
| `va_opciones` | Opción con su costo y `costo_actualizado_en`. Nada se borra: se desactiva. |
| `va_presupuestos` | Referencia, cliente, fecha, estado, margen objetivo, costo y cobro de traslado e instalación (cobro vacío = incluido), precio final, notas, `duplicado_de`. Más la **foto** que escribe la RPC: `costo_total`, `precio_objetivo` y `precio_total`. |
| `va_presupuesto_items` | **Copia** de cada línea: categoría, descripción, cantidad y costo unitario. `opcion_id` es solo una referencia; el catálogo nunca la cambia. |
| `va_operaciones` | Venta (desde un presupuesto: copia `costo_estimado`, `precio_objetivo`, `precio_final` y `margen_objetivo`, que no se editan) o alquiler (lugar, simuladores, costo estimado opcional). Guarda importe acordado, estado (`en_curso`/`finalizada`), anulación con motivo y `version`. Una sola venta vigente por presupuesto (índice único parcial). |
| `va_movimientos` | Ingresos y costos: fecha (hasta hoy en Argentina), concepto libre e importe > 0. No se editan: se anulan con motivo, o se **corrigen** (B2): la corrección anula el original y carga el reemplazo, que lo señala con `reemplaza_id` (único: un reemplazo por movimiento). |
| `va_importe_ajustes` | Cada cambio del importe acordado: anterior, nuevo y motivo (obligatorio si baja). |

Reglas de integridad, que también cubren triggers por si una RPC futura las olvida:
- Un presupuesto vendido o descartado no cambia (ni sus líneas).
- Las transiciones de estado válidas son las únicas posibles.
- «Vendido» ⇔ hay una venta vigente.
- Lo cobrado vigente ≤ acordado.
- No hay costos en una operación finalizada.
- Movimientos inmutables.
- Una operación anulada no cambia más, y no se anula con movimientos vigentes.

### Estados

| Presupuesto | Se puede |
|---|---|
| borrador | guardar, enviar, vender, descartar, duplicar |
| enviado | guardar (el precio final de una negociación se carga acá), volver a borrador, vender, descartar, duplicar |
| vendido | solo duplicar. Vuelve a enviado (o a borrador si nunca se envió) si se anula su venta. |
| descartado | reabrir (a borrador), duplicar |

Para enviar o vender, el costo total tiene que ser mayor que 0. Duplicar crea un borrador con fecha
de hoy y «Copia de …». Copia los costos **tal cual** (no los del catálogo vigente) y no copia el
precio final.

| Operación | Se puede |
|---|---|
| en curso | editar datos e importe, cargar, anular y corregir ingresos y costos, finalizar, anular (sin movimientos vigentes) |
| finalizada | cargar, anular y corregir **ingresos**, reabrir, anular (sin movimientos vigentes). Los costos y los datos, solo reabriendo. |
| anulada | nada |

## RPC

Todas son `SECURITY DEFINER` con `search_path` vacío. Las ejecuta solo `service_role`, que usarán
las APIs del panel detrás de `requireAdmin` (B1). Las altas son idempotentes por `p_clave`: un
reintento devuelve lo mismo con `repetida: true`. Las ediciones llevan `p_version`.

| RPC | Hace |
|---|---|
| `va_catalogo_gestionar(accion, id, version, datos)` | crear, editar, desactivar y reactivar categorías y opciones |
| `va_presupuesto_guardar(clave, id, version, datos)` | alta (`id` nulo) o guardado completo con sus líneas; recalcula la foto |
| `va_presupuesto_estado(id, version, accion, clave)` | enviar, volver_borrador, descartar, reabrir, duplicar (con `clave`) |
| `va_venta_registrar(clave, presupuesto, version, datos)` | registra la venta en una transacción: fecha, acordado, ingresos[], costos[], notas, finalizar (el panel no lo usa). Bloquea el presupuesto: dos conversiones se ordenan y la segunda recibe `presupuesto_no_vendible`. Copia las referencias y deja el presupuesto en vendido. |
| `va_alquiler_crear(clave, datos)` | alta del evento |
| `va_operacion_gestionar(id, version, accion, datos)` | editar (con `motivo_ajuste` si baja el importe), finalizar, reabrir, anular (con `motivo`) |
| `va_movimiento_registrar(clave, operacion, datos)` | un ingreso o un costo |
| `va_movimiento_anular(id, motivo)` | anula un movimiento (repetir no falla) |
| `va_movimiento_corregir(clave, id, datos)` | B2: anula el movimiento con `datos.motivo` y carga el reemplazo (mismo tipo; fecha, concepto, importe), **todo o nada**. Idempotente por la clave del reemplazo. Valida todo antes de anular; con un costo, exige la operación en curso. |

Códigos de error, para mapear en B1:

| Código | SQLSTATE | HTTP sugerido | Ejemplos |
|---|---|---|---|
| `datos_invalidos:<campo>` | 22023 | 400 | `datos_invalidos:items[2].cantidad`, `datos_invalidos:motivo_ajuste` |
| `fuera_de_rango:<campo>` | 22003 | 400 | `fuera_de_rango:precio_objetivo` |
| `*_no_encontrado/a` | P0002 | 404 | `presupuesto_no_encontrado` |
| `version_desactualizada` | 40001 | 409 | otra pestaña guardó antes |
| `nombre_repetido` | 23505 | 409 | categoría u opción con el mismo nombre |
| reglas de estado | 55000 | 409 | `presupuesto_no_editable`, `presupuesto_no_vendible`, `presupuesto_incompleto`, `transicion_invalida`, `operacion_finalizada`, `operacion_anulada`, `operacion_con_movimientos`, `cobro_supera_acordado`, `cobro_supera_pendiente`, `acordado_menor_que_cobrado`, `iva_con_cobros` (IVA de venta con cobros vigentes), `servicios_superan_total`, `categoria_no_disponible`, `sin_cambio`, `movimiento_anulado` (B2: ya anulado o corregido) |
| `clave_reutilizada` | 22023 | 409 | la misma clave para otra cosa |

## Resúmenes

- **Fecha:** ventas por fecha de venta; alquileres por fecha del evento. El presupuesto no cuenta.
- **Qué entra:** solo operaciones vigentes. Borradores, enviados y descartados no son ventas; las
  anuladas no entran.
- **Cobrado y costos:** todo lo cargado hasta hoy en las operaciones del período. No es caja por
  fecha de movimiento: eso es Finanzas.
- **Resultado:** final (finalizadas) y provisional (en curso), siempre separados.
- **Margen real:** solo de las finalizadas, ponderado (Σ resultado / Σ acordado).
- **Contra lo esperado:** ganancia esperada y resultado final sobre el mismo conjunto, las
  finalizadas con estimación. Las en curso no se comparan.
- **Ventas, contra el presupuesto:** la diferencia respecto del precio objetivo, sobre todas las
  ventas listadas (se conoce al vender); contra el margen objetivo, solo sobre las finalizadas.
- **Pendiente:** se informa también el que corresponde a operaciones finalizadas.
- **Períodos:** Este mes, Mes anterior, Este año (inicial), Año anterior y personalizado. Son meses y
  años completos según `hoyEnSim`.

## Independencia

- Ninguna clave foránea entra ni sale de `va_*`.
- Las funciones `va_*` solo nombran objetos `va_*`, y nada de otro módulo nombra `va_*`.
- No aparece en `fin_eventos_facturacion` ni en IA SIM.
- El SQL se aplica en una base **vacía**, sin ningún otro archivo de `db/`.
- La suite compara una huella de todas las tablas ajenas, con md5 completo de cada `fin_*`, antes y
  después.
- `lib/ventasAlquileres.ts` no importa nada (tampoco el CRM).

## Aplicar y verificar

Local, en el stack `sim-web-pruebas`:

```bash
docker exec -i supabase_db_sim-web-pruebas psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 -f - < db/ventas-alquileres.sql
docker exec -i supabase_db_sim-web-pruebas psql -U postgres -d postgres -X -f - < db/ventas-alquileres.verificacion.sql
npx tsx lib/ventasAlquileres.test.ts
node scripts/pruebas/correr-mutantes.mjs lib/ventasAlquileres.integration.ts
```

- `db/ventas-alquileres.verificacion.sql` es **una sola consulta SELECT de solo lectura**. Sirve
  también como poscontrol en Producción después de migrar; tiene que terminar en
  `RESULTADO VA-B0 | t | 25 de 25` (el control 25, las correcciones, llegó con B2).
- `db/orden.txt` lo incluye como 13m.
- Reaplicar toda la cadena sin `--reset` sobre una base existente falla en M8C.1 y deja Mensualidades
  rota. Mientras tanto, este archivo se aplica solo, como arriba. Detalle en
  [../pruebas-entorno-aislado.md](../pruebas-entorno-aislado.md), «Problema conocido: reaplicar M8C.1
  sin `--reset`».
- Publicar (solo con autorización del owner): SQL por MCP **antes** que la app, verificación en
  Producción y recién después merge y deploy de la app.

## Pruebas

| Archivo | Cubre |
|---|---|
| `lib/ventasAlquileres.test.ts` (puro) | lectura de importes y porcentajes; precio objetivo mínimo exacto en 20.000 casos al azar y en los bordes; tabla A; avisos; errores; rango completo sin desbordar; operaciones y resúmenes B, C y D; formatos; aislamiento estático |
| `db/ventas-alquileres.verificacion.sql` (solo lectura) | RLS sin policies; privilegios de tablas y funciones por rol y para PUBLIC; `SECURITY DEFINER` solo en las 9 RPC; `search_path` vacío en las 30 funciones; independencia; los ejemplos; la integridad de lo guardado; cada corrección reemplaza a un anulado de la misma operación y tipo |
| `lib/ventasAlquileres.integration.ts` (base local) | contrato SQL↔TS (401 cálculos y 222 errores); permisos por PostgREST con anon y service_role, y por rol de base con authenticated y PUBLIC; recorridos de venta y alquiler; finalizar con saldo y cobrar después; ajustes; anulaciones; duplicar; reintentos; carrera real de cobros; fecha argentina con la zona corrida; 11 escrituras directas frenadas; independencia |
| B1, B2 y B3 | Ver sus guías: [b1-catalogo-presupuestos.md](b1-catalogo-presupuestos.md), [b2-alquileres.md](b2-alquileres.md) y [b3-ventas.md](b3-ventas.md) (pruebas puras e integración por las rutas reales). |

## Bloques

| Bloque | Alcance | Estado |
|---|---|---|
| B0 | Base, cálculo y esta documentación | Implementado y verificado en local; commit local `477fda1`; sin migrar |
| B1 | Acceso (menú, `ADMIN_ONLY` del middleware, layout, APIs con `requireAdmin`), catálogo, presupuestos (editor, estados, duplicar). Guía: [b1-catalogo-presupuestos.md](b1-catalogo-presupuestos.md) | Commit local `63b7cc5`; sin push ni migrar |
| B2 | Eventos de alquiler: ficha, ingresos y costos (con corrección), finalizar, reabrir y anular, resumen y listado. Componentes compartidos para B3. Guía: [b2-alquileres.md](b2-alquileres.md) | Commit local `3c74414`; sin push ni migrar |
| B3 | Ventas: «Registrar venta», ficha con la comparación, resumen y listado. Guía: [b3-ventas.md](b3-ventas.md) | Commit local `8c4fc0f`; sin push ni migrar |
| B4 | Revisión final, build de producción, QA en escritorio y 375 px, integración con `origin/main`, migración validada, guía de uso y publicación ([publicacion.md](publicacion.md), [guia-de-uso.md](guia-de-uso.md)) | Publicado el 01/12/2026: `main` en `92417d5`, SQL migrado en SIM WEB ([publicacion.md](publicacion.md)) |
| IVA y USD | IVA de compra por producto, productos en dólares con la cotización de DolarHoy, selección múltiple del catálogo e IVA de venta, con migración incremental ([iva-usd.md](iva-usd.md)) | Publicado el 01/12/2026: `main` en `02c5c2d`, SQL migrado en SIM WEB ([publicacion-iva-usd.md](publicacion-iva-usd.md)) |

## Limitaciones conocidas

- **Sin historial de versiones (decisión de esta etapa).** Editar un presupuesto enviado pisa lo
  anterior. La referencia estable es el precio objetivo; la «Diferencia respecto del precio
  objetivo» junta negociación, redondeos y ajustes previos al envío, sin distinguirlos.
- **Los movimientos no se editan:** se anulan con motivo, o se corrigen (anular y cargar el reemplazo en una sola transacción).
- **Fechas:** venta y movimientos, hasta hoy (Argentina). Evento de alquiler, cualquier fecha entre
  2000 y 2100.
- **Un caso límite del precio objetivo:** si C es enorme, el precio objetivo puede pasarse del
  máximo aun con un precio final cargado, y se rechaza el guardado.
- **Sin auditoría por persona:** la administración usa la credencial compartida del panel, como en
  el CRM.
- **La carrera real está probada en los cobros.** La idempotencia de altas y ventas se prueba con
  reintentos en paralelo, que pueden llegar a correr en serie.
