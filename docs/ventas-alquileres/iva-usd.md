# Ventas y alquileres — IVA, productos en dólares y cotización

**Estado (02/12/2026): PUBLICADO.**
- SQL migrado en SIM WEB el 01/12 (34 de 34, huella `5e512b4b…`).
- App en Producción desde `02c5c2d` (`7a1337b` más la documentación de publicación).
- Ya hay datos nuevos (dólares, IVA de compra, una venta con IVA): **la vuelta atrás al despliegue
  anterior está cerrada**. Ante un problema se corrige hacia adelante o se pausa el módulo
  («Recuperación», punto 2).

Registro y controles en [publicacion-iva-usd.md](publicacion-iva-usd.md).

Amplía la parte de **ventas**. Eventos de alquiler no cambia: sin IVA ni dólares. El módulo sigue
independiente de Finanzas.

## Qué cambia

| Dónde | Qué |
|---|---|
| Catálogo | Cada opción tiene moneda (ARS o USD), importe base en esa moneda y «Agregar IVA (+21 %)». Muestra base, IVA y costo total; en dólares, además, el equivalente en pesos y la cotización usada. Arriba, el dólar de referencia (DolarHoy, blue venta), que se actualiza solo y con «Actualizar cotización». |
| Presupuesto | Selección múltiple del catálogo (casillas, varias categorías, «Agregar seleccionados (N)», cantidad 1, a prueba de doble toque). Cada línea: moneda, base e IVA, editables sin tocar el catálogo. Un dólar común para las líneas en dólares, con «Actualizar dólar del presupuesto». «Agregar IVA a la venta (+21 %)» separa venta sin IVA, IVA y total al cliente. |
| Venta | Importe acordado SIN IVA y la casilla de IVA de venta (viene del presupuesto; queda fija con el primer cobro). Los cobros y el pendiente van contra el total con IVA. La ficha muestra venta sin IVA, IVA, total, total cobrado, cobrado sin IVA y el reparto calculado de cada cobro. |
| Listados y resúmenes | Venta sin IVA, IVA de venta, total al cliente, total cobrado (y sin IVA) y pendiente. Todo en pesos. |

## Reglas

**IVA de compra** (producto o línea):
- costo = base × 1,21 al centavo (mitades hacia arriba), o la base si no se marca;
- desmarcar vuelve a la base, que nunca cambia sola;
- integra el costo considerado para presupuestar y calcular la ganancia;
- se guarda desglosado (base e IVA), pero no se descuenta como crédito fiscal ni hay liquidación
  impositiva.

**Dólares a pesos:**
- cada unidad = costo en dólares (con su IVA) × cotización del presupuesto, al centavo;
- la línea = cantidad × unidad. Es la misma forma que antes: `va_calcular` sigue sumando
  cantidad × costo unitario en pesos;
- la parte de IVA de compra en pesos de una línea en dólares = costo en pesos − base × cotización
  (al centavo).

**Precio y margen:**
- C = costos de los componentes (con su IVA de compra) + traslado + instalación;
- precio objetivo SIN IVA = C / (1 − m/100), hacia arriba al peso entero (la regla existente);
- precio final (opcional) siempre SIN IVA;
- ganancia = precio sin IVA − C;
- margen = ganancia / precio sin IVA.

**IVA de venta:**
- 21 % del precio sin IVA, al centavo, una sola vez sobre todo el precio (traslado e instalación
  fijos incluidos);
- total al cliente = precio sin IVA + IVA;
- no aumenta la ganancia ni la base del porcentaje;
- se muestra como «IVA de venta», separado, sin presentarlo como un importe a pagar al Estado.

**Venta:**
- `importe_acordado` = venta SIN IVA. Es la base de la ganancia esperada y del resultado
  (acordado − costos);
- `total_cliente` = acordado + IVA de venta (columnas generadas en la base);
- cobros ≤ total al cliente; pendiente = total − cobrado.

**IVA fijo con cobros vigentes** (revisión final):
- con al menos un cobro vigente, «Agregar IVA a la venta» no se puede marcar ni desmarcar: los cobros
  se registraron contra ese total. La base lo rechaza con `iva_con_cobros` en
  `va_operacion_gestionar` y, aunque se escriba la tabla directo, en el trigger
  `va_operacion_bloqueo`. La verificación lo controla (T34);
- la ficha deja la casilla fija y explica por qué y qué hacer: si el IVA quedó mal, anular los
  cobros (quedan en el historial), cambiar el IVA y volver a registrarlos;
- registrar, corregir y anular cobros funcionan igual que antes; los costos no fijan el IVA; sin
  cobros vigentes (todos anulados) se puede volver a cambiar;
- **la alícuota** no es un dato de la venta: es el 21 % de la definición de las columnas generadas
  (`iva_venta_importe`, `total_cliente`). Nadie la cambia desde la app. Cambiarla exigiría una
  migración con una columna de alícuota por venta: cambiar la expresión de esas columnas
  recalcularía todas las ventas guardadas.

**Ajustes del importe acordado con el mismo IVA:** siguen sus validaciones (motivo obligatorio para
bajar, nunca por debajo de lo cobrado) y quedan en «Cambios del importe acordado». Los importes
cobrados no cambian (las filas de cobros no se tocan); IVA, total y pendiente se recalculan con la
regla (IVA = 21 % del acordado, total = acordado + IVA, pendiente = total − cobrado).

**Cobros:**
- parte de IVA de lo cobrado = IVA × cobrado / total, redondeada **sobre lo acumulado**
  (`va_cobro_iva`, `cobroIva`);
- cada cobro vigente lleva la diferencia entre lo acumulado con él y sin él (`desgloseCobros`). Así
  la suma da exactamente el IVA al completar el pago, también con anulaciones y correcciones en el
  medio;
- **ese reparto no es histórico ni se guarda:** es una distribución calculada con las condiciones
  actuales de la venta. Como el IVA es fijo con cobros, la proporción es siempre 21/121 de lo
  cobrado. Con el acordado en pesos enteros, un ajuste no cambia el reparto. Con centavos, el
  redondeo del IVA puede moverlo como mucho un centavo en lo acumulado. Ejemplo probado: cobros
  de $ 300.000,34, $ 200.000 y $ 104.999,66 llevan $ 52.066,17, $ 34.710,75 y $ 18.223,08 de IVA
  con un acordado de $ 1.000.000 o $ 1.100.000, y $ 52.066,18, $ 34.710,74 y $ 18.223,08 con
  $ 1.149.689,61. La ficha lo rotula «reparto actual» y lo aclara bajo los cobros.

**Ejemplo obligatorio** (pruebas puras, integración y pantalla):
- costos $ 850.000, margen 15 %;
- venta sin IVA $ 1.000.000, IVA de venta $ 210.000, total $ 1.210.000;
- ganancia $ 150.000;
- con un anticipo de $ 605.000, pendiente $ 605.000 (el anticipo lleva $ 500.000 de venta y
  $ 105.000 de IVA).

Todo se calcula igual en SQL y en TypeScript, en enteros o BigInt, y una prueba de contrato lo exige
al centavo.

## Cotización del dólar

- **Fuente única:**
  - [DolarHoy, dólar blue](https://dolarhoy.com/cotizaciondolarblue), valor de **venta**;
  - la consulta la hace el servidor (`lib/ventasAlquileresCotizacionServer.ts`): un GET con un
    agente genérico, sin datos del usuario, hasta 8 s y 2 MB;
  - no hay otro proveedor de respaldo.
- **Validación** (`leerDolarHoy`, pura):
  - la página es la del dólar blue (título y encabezado del bloque);
  - el bloque se llama «Dólar Libre» o «Dólar Blue»;
  - hay exactamente un «Compra» y un «Venta», y se toma el de «Venta»;
  - el importe se entiende y está entre $ 100 y $ 100.000 por dólar;
  - la compra no supera la venta;
  - la página no redirige a otra.

  La base vuelve a validar el rango (`va_cotizacion_registrar`).
- **Fechas:** se guarda lo que publica DolarHoy («Actualizado por última vez…», leído como hora
  argentina) y la hora de consulta. Las dos son distintas de la fecha del precio del producto.
- **Caché:**
  - 5 minutos, en la base (`va_cotizaciones`, filas inmutables);
  - «Actualizar cotización» fuerza una consulta, salvo que la última tenga menos de 30 segundos;
  - una sola consulta a la vez por instancia;
  - las pantallas piden la referencia cada 5 minutos mientras están a la vista.
- **Estados:**
  - **vigente:** consultada hace 15 minutos o menos;
  - **anterior:** la última válida, más vieja. Se muestra como tal y, para un presupuesto, hay que
    confirmarla;
  - **sin cotización:** no se usa cero, uno ni otro valor, las líneas en dólares no se calculan y
    los presupuestos solo en pesos siguen funcionando.

**Cotización de cada presupuesto:**
- **Al guardar** un presupuesto con líneas en dólares:
  - fija UNA cotización para todas: la vigente o, con `confirmar_cotizacion_anterior`, la última
    válida, que queda marcada;
  - guarda moneda, base, IVA, cotización (id y valor copiado), fuente, fechas e importes en pesos.
- **Después** no cambia sola:
  - las líneas nuevas en dólares usan la ya fijada;
  - «Actualizar dólar del presupuesto» muestra el efecto y, al guardar, la aplica a todas las líneas
    en dólares;
  - las de pesos no cambian.
- **Al duplicar:** la copia conserva la cotización (no toma la de hoy).
- **Al vender:**
  - la venta copia la cotización y el IVA de compra estimado;
  - una venta anulada los conserva, aunque después el presupuesto se reedite y se vuelva a vender.

## Modelo de datos (`db/ventas-alquileres-iva-usd.sql`)

| Tabla | Columnas nuevas |
|---|---|
| `va_cotizaciones` (nueva) | `fuente`, `url`, `venta`, `compra`, `publicada_texto`, `publicada_en`, `consultada_en`. Inmutable (trigger). |
| `va_opciones` | `moneda`, `importe_base`, `iva_compra`. `costo` pasa a ser el costo EN LA MONEDA de la opción (check: costo = base × 1,21 o base). |
| `va_presupuesto_items` | `moneda`, `importe_base`, `iva_compra`. `costo_unitario` sigue en pesos. |
| `va_presupuestos` | `iva_venta`, `iva_venta_importe` y `total_cliente` (generadas), `iva_compra_total`, `cotizacion_id`, `cotizacion_usd`, `cotizacion_anterior`. |
| `va_operaciones` | `iva_venta`, `iva_venta_importe` y `total_cliente` (generadas), `iva_compra_estimado`, `cotizacion_id`, `cotizacion_usd`. Alquiler: sin IVA ni cotización (check). |

- **RPC:**
  - nueva: `va_cotizacion_registrar`;
  - reemplazadas, con la MISMA firma: catálogo, presupuesto (guardar y estado), venta, gestión,
    registrar y corregir movimientos;
  - internas nuevas: `va_moneda`, `va_con_iva_compra`, `va_a_pesos`, `va_iva_venta`,
    `va_cobro_iva`.
- **Permisos:** como el resto del módulo (RLS sin policies, `service_role` solo lee y escribe por
  RPC).

## Migración

- **Archivo:** `db/ventas-alquileres-iva-usd.sql` (73.665 bytes con finales LF, como está en git;
  md5 `43545fb023b9825318c18f90f51dc645`).
  - Requiere `db/ventas-alquileres.sql`. Es incremental e idempotente.
  - Por el MCP, en **11 tramos** `ventas_iva_usd_01` … `_11`, en orden, uno por sección:
    `node scripts/ventas-alquileres/partir-sql.mjs <carpeta> db/ventas-alquileres-iva-usd.sql ventas_iva_usd`.

    | Tramo | Bytes | md5 | Contenido |
    |---|---:|---|---|
    | `ventas_iva_usd_01` | 7.747 | `c68525a92db4875185178b1d5f376b55` | encabezado y 1. Tablas (columnas nuevas, sin obligatorios) |
    | `ventas_iva_usd_02` | 7.739 | `05a0bccc128bb85be70f78048abe4650` | 2. Cálculo |
    | `ventas_iva_usd_03` | 5.454 | `750c9e5a59e975936a6e965b17b45cdc` | 3. Integridad (triggers) |
    | `ventas_iva_usd_04` | 2.057 | `1df1e8b0f5178b4880afd40894dfebf2` | 4. RPC: cotización |
    | `ventas_iva_usd_05` | 9.011 | `52f0bdb776cc9ba381276d5958caf1eb` | 5. RPC: catálogo |
    | `ventas_iva_usd_06` | 16.726 | `ad709eb4982929c627216f30450008c9` | 6. RPC: presupuestos |
    | `ventas_iva_usd_07` | 4.116 | `0df48936e162cb6b99b653d955b212cc` | 7. RPC: venta |
    | `ventas_iva_usd_08` | 7.654 | `57d17da4e48464286e75a60080a2ee55` | 8. RPC: gestión de una operación |
    | `ventas_iva_usd_09` | 6.340 | `a01d76d269acc23880f46d08ee47f648` | 9. RPC: ingresos y costos |
    | `ventas_iva_usd_10` | 3.614 | `a5e18c8ee89503d5bd7180660d1ba741` | 10. Permisos |
    | `ventas_iva_usd_11` | 3.197 | `122913dc7bd21b9fa90cee03de83efe5` | 11. Obligatorios y restricciones |

- **Datos existentes:**
  - se conservan ids, importes, cobros, saldos, versiones y fechas;
  - opciones y líneas quedan en pesos, sin IVA agregado y con base = su costo. No se infiere ni se
    extrae IVA. Para copiar la base de las líneas se apaga `va_items_bloqueo` solo dentro de esa
    transacción;
  - presupuestos y ventas quedan sin IVA de venta, con total = precio y sin cotización;
  - nada se recalcula con el dólar actual.
- **Orden:** el SQL antes que la app.
  - Las RPC reemplazadas siguen aceptando la forma anterior: la app publicada funciona igual con el
    SQL nuevo y no puede crear líneas en dólares ni IVA.
  - **Lo obligatorio va al final** (tramo 11, revisión final): `importe_base` obligatorio y las
    restricciones nuevas se agregan después de reemplazar todas las RPC. Antes, el tramo 1 ya lo
    hacía obligatorio: si la migración se interrumpía entre el tramo 1 y el 5, la app publicada no
    podía crear opciones ni guardar presupuestos. Comprobado: la RPC anterior falla con
    `null value in column "importe_base"`. El tramo 11 rellena lo que la app publicada haya
    guardado mientras tanto y realinea la base de una opción en pesos sin IVA cuyo costo cambió con
    la RPC anterior.
  - Probado: interrumpida después de **cualquiera** de los 11 tramos, la app publicada funciona con
    todas sus RPC y no cambia nada existente. Completar los tramos restantes da 34 de 34 y la misma
    huella.
- **Antes de migrar,** en Producción:
  - la huella tiene que dar la publicada: total `3151335349ce4aad8aa471f76a1e8080`;
  - con la verificación anterior, 25 de 25;
  - **control de datos:** guardar la salida de `db/ventas-alquileres-iva-usd.datos.sql` (cantidad y
    md5 de cada tabla con sus columnas de antes, e importes vigentes). Después de migrar tiene que
    dar **exactamente lo mismo**;
  - respaldo como siempre.
- **Después de migrar:** `db/ventas-alquileres.verificacion.sql` da `RESULTADO VA-B0 | t | 34 de 34`
  y `db/ventas-alquileres.huella.sql`, esto (igual en local por tramos con datos, de una vez sin
  datos, al reaplicar y al completar una migración interrumpida):

  | Parte | Cantidad | Huella |
  |---|---:|---|
  | 1 funciones | 37 | `119c7f3509b15ffda19e3e0374c86f05` |
  | 2 columnas | 113 | `1385c24c34a4f4fd115c1d0be4ae2f1b` |
  | 3 restricciones | 99 | `2237fbf3a672886bf316378d0b69af00` |
  | 4 índices | 21 | `e6b98ac5664b6469c7f49a2e571274b4` |
  | 5 triggers | 9 | `36ba7808e9a8640814f9cf8e3e63b456` |
  | 6 tablas (RLS y permisos) | 8 | `3a9179c2a2dcef7dd4d8852dac04a8c7` |
  | 7 policies | 0 | `d41d8cd98f00b204e9800998ecf8427e` |
  | **total** | **287** | `5e512b4b5a4f4cd366e52926317a29d6` |

  Solo cambió la parte 1 respecto de la versión anterior de este documento (`70a21625…`,
  total `0c3bf34a…`), por la regla del IVA fijo con cobros.

## Recuperación ante un problema de publicación

La regla: **nunca se borran ni se revierten datos para que encajen en la app anterior**, y no se
vuelve a una versión que interprete mal datos ya guardados.

**1. Mientras no haya datos nuevos, el despliegue anterior sirve.** La app anterior funciona con
el SQL nuevo, completo o a medias, mientras no haya datos que solo entiende la app nueva:
- opciones o líneas en dólares o con IVA de compra;
- presupuestos o ventas con IVA de venta, IVA de compra o cotización.

`db/ventas-alquileres-iva-usd.vuelta-atras.sql` (solo lectura) los cuenta y termina en
`VUELTA ATRÁS SEGURA | t` o `| f`. Las cotizaciones guardadas no cuentan: la app anterior no las
lee. Antes del primer dato nuevo en Producción se comprueba:
- que el despliegue anterior (el que sirve `64e5f98` hoy) sigue listo para volver a él;
- que la consulta da `t`.

Si da `t`, volver a ese despliegue es seguro y no hace falta tocar la base. Si la migración se
interrumpe, también da `t`: se completa reaplicando desde el tramo que falló, o el archivo entero,
porque es idempotente. Nada se deshace.

**2. Con datos nuevos, no se vuelve atrás.** Con la consulta en `f`, la app anterior mostraría una
venta con IVA como si el acordado fuera el total, y su pendiente sin el IVA. Una opción en dólares
la vería como pesos. Al reeditar un presupuesto, le quitaría el IVA de venta y pasaría sus líneas
en dólares a pesos. Entonces:
- **corregir hacia adelante:** un commit nuevo sobre la versión publicada, con el mismo esquema (o
  una migración incremental nueva, nunca una que quite columnas o recalcule lo guardado);
- **si mientras tanto hay que detener el módulo:** `db/ventas-alquileres.pausa.sql` le quita al
  servidor la lectura de las tablas `va_*` y la ejecución de sus RPC.
  - Con cualquier versión de la app, las pantallas y la API del módulo dan error en lugar de cifras,
    y nada se guarda.
  - No toca ninguna fila: solo permisos. El resto del sitio no usa estas tablas.
  - `db/ventas-alquileres.reanudar.sql` devuelve exactamente los permisos: la huella vuelve a la
    publicada y la verificación da 34 de 34.
- **si el problema no es del módulo y hubiera que volver el sitio entero al despliegue anterior:**
  primero la pausa, para que la app anterior no muestre ni guarde mal los datos nuevos. Después de
  corregir, reanudar con la app nueva.

**3. Probado en local** (`scripts/ventas-alquileres/prueba-migracion-iva-usd.mjs`):
- la consulta de vuelta atrás da `t` con datos de la forma anterior y cotizaciones, y `f` con una
  opción con IVA de compra;
- con la pausa, el servidor no lee ninguna de las 8 tablas ni ejecuta las RPC, y las filas quedan
  idénticas;
- reanudar vuelve a la huella exacta y a 34 de 34;
- la migración interrumpida después de cada tramo deja funcionando la app publicada.

## Pruebas y resultados (local)

| Qué | Resultado |
|---|---|
| `node scripts/ventas-alquileres/prueba-migracion-iva-usd.mjs` (bases descartables) | OK. El control de datos (`db/ventas-alquileres-iva-usd.datos.sql`) da lo mismo antes y después de migrar. Datos cargados con las RPC actuales (catálogo con opción desactivada, presupuestos en los 4 estados y un duplicado, ventas con cobros parciales, finalizada con saldo, cobro posterior, anulada y revendida, alquiler con ajuste, corrección y anulación). Después de migrar por tramos: mismas filas y valores, columnas nuevas neutras, mismas cifras, 34/34, la forma anterior de las RPC sigue andando. Vuelta atrás `t` con esos datos y `f` con una opción con IVA de compra. Pausa sin lectura ni RPC y sin tocar filas; reanudar, misma huella. Reaplicar es idempotente; la huella es la misma por los dos caminos. **Migración interrumpida después de cada uno de los 11 tramos**: la app publicada repite toda la siembra y edita una opción existente sin errores, lo existente no cambia y completar da 34/34, la misma huella y vuelta atrás segura. |
| Base local `sim-web-pruebas` migrada | 34/34; huella de la tabla; vuelta atrás segura (sin datos del módulo). |
| `npx tsx lib/ventasAlquileresIvaUsd.test.ts` | 8 bloques OK: IVA de compra; dólares y cantidades; errores en el orden de la base; IVA de venta con márgenes de 0 a 90 %, negociación, fijos y redondeo; cobros (400 secuencias al azar cierran exacto, con anulaciones; ajustar el acordado con el mismo IVA no toca los cobros y su reparto se mueve a lo sumo un centavo, 3.000 casos al azar); resúmenes; lector de DolarHoy y vigencia; selección múltiple sin duplicar; mensaje de `iva_con_cobros`. |
| `lib/ventasAlquileresIvaUsd.integration.ts` (rutas reales, base local, red a DolarHoy bloqueada) | OK, 9 secciones: permisos, contrato SQL = TS (600 + 150 casos), cotización, catálogo, presupuesto con dólares, venta con IVA (ejemplo obligatorio; ajustes del acordado con el mismo IVA: cobros guardados idénticos, IVA, total y pendiente coherentes, reparto igual en pesos enteros y un centavo movido con centavos, baja sin motivo rechazada, debajo de lo cobrado rechazada), **6b IVA fijo** (agregar y quitar rechazados con cobros vigentes, también escribiendo la tabla directo; corregir y anular cobros siguen; sin cobros vigentes se puede; los costos no lo fijan; finalizada no cambia), venta en dólares, alquileres, resumen = SQL, Finanzas intacta, 34/34. |
| Regresión: B0, B1, B2, B3 (puras e integración) | OK. Pasan con la forma anterior de las RPC. Por el esquema nuevo se actualizaron controles concretos, no reglas: la verificación da 34/34; hay 10 RPC (antes 9); la nota de importes cambió; la ruta de cotización entra en la lista de rutas; operaciones importa el tipo de la cotización; y el mensaje de cobros de más ahora dice «total a cobrar». |
| `tsc --noEmit`, `eslint` de lo modificado, `next build` | Limpios / OK. |
| Navegador (build local) | Primera etapa, en escritorio y a 375 px: catálogo con la cotización real de DolarHoy; alta de opción USD + IVA y desmarcar el IVA; selección múltiple con doble clic real (2 líneas, no 4); presupuesto con IVA de venta; «Actualizar dólar del presupuesto»; registrar la venta del ejemplo y su ficha; listado y resumen; alquileres sin IVA; staff y sin sesión bloqueados. Revisión final: venta con anticipo, casilla de IVA fija con su explicación; subir el acordado a $ 1.100.000 desde la ficha da IVA $ 231.000, total $ 1.331.000, cobrado $ 605.000 sin cambios, pendiente $ 726.000 y el ajuste registrado; venta sin cobros con la casilla habilitada; 375 px sin desborde ni errores de consola. |

## Limitaciones concretas

- **DolarHoy es la única fuente** (decisión).
  - Si cambia la página, la lectura se rechaza (no se usa un valor dudoso) y queda la última válida.
    Hay que ajustar `leerDolarHoy`.
  - El rango aceptado es de $ 100 a $ 100.000 por dólar (TypeScript y SQL): si el dólar lo supera,
    hay que ampliarlo.
- **La fecha publicada** es la que muestra DolarHoy, leída como hora argentina. Si cambia su formato,
  se guarda solo el texto.
- **El total con IVA no se carga directo:** el precio editable es siempre SIN IVA. Como el IVA se
  redondea al centavo, algunos totales exactos no se pueden obtener (difieren en un centavo).
- **Conversión por unidad:** con muchas unidades, el total puede diferir en centavos de convertir la
  línea entera de una vez.
- **Solo 21 %, fijo en el esquema:** no hay 10,5 % ni otras alícuotas, ni alícuota por venta. No
  hay crédito fiscal, liquidación ni comprobante.
- **El reparto de los cobros es una distribución calculada, no un registro fiscal ni histórico:**
  se recalcula con el total actual. Con el IVA fijo por los cobros, un ajuste del acordado lo mueve
  como mucho un centavo en lo acumulado.
- **Agregar o quitar el IVA de una venta** solo se puede sin cobros vigentes y no queda en «Cambios
  del importe acordado», porque la venta sin IVA no cambia. Para corregirlo con cobros hay que
  anularlos (con motivo, quedan en el historial) y volver a registrarlos.
- **Productos que ya existen en Producción** quedan en pesos y sin IVA agregado. Si alguno era en
  dólares o sin IVA incluido, hay que editarlo a mano: no se infiere.
- **`va_cotizaciones` crece:** una fila por consulta válida, como mucho unas 12 por hora mientras
  alguien usa las pantallas. Dos instancias pueden consultar casi a la vez y guardar dos filas, lo
  que no afecta los cálculos.
- **La prueba manual leyó DolarHoy de verdad** (una consulta). Las suites nunca usan la red.
