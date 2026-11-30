# Ventas y alquileres · B2 — Eventos de alquiler

Administración registra cada evento de alquiler con lo acordado, lo cobra y carga sus costos reales.
Lo finaliza cuando terminó, aunque quede saldo por cobrar, y compara el resultado con lo que esperaba
si cargó una estimación. Las piezas de operación (cifras, cobros y costos, estado y resumen) quedaron
compartidas para las ventas de B3.

**Estado (30/11/2026):** implementado y verificado en local; commit local `3c74414`, sin push, sin
migrar y sin publicar. B3 (ventas) reutiliza sus piezas: [b3-ventas.md](b3-ventas.md). Diseño y
fórmulas: [diseno.md](diseno.md); B1: [b1-catalogo-presupuestos.md](b1-catalogo-presupuestos.md).

## Qué hace

**Listado** (`/admin/ventas-alquileres/alquileres`, «Alquileres» en la navegación del módulo):

- **Filtros:**
  - período por **fecha del evento**: Todo, Este mes, Mes anterior, Este año (inicial), Año
    anterior o fechas elegidas;
  - estado: En curso, Finalizados o Anulados;
  - texto en nombre, cliente o lugar, sin tildes ni mayúsculas.
- **Qué se lista:** sin estado elegido, los vigentes (en curso y finalizados). Los anulados se ven
  solo eligiéndolos, con un aviso, y nunca suman.
- **Resumen:** suma exactamente las filas listadas, así tarjetas y listado cuadran.
  - Eventos (finalizados y en curso), importe acordado, cobrado, pendiente (con la parte de los
    finalizados) y costos reales.
  - Resultado final (finalizados, con su margen ponderado) y resultado provisional (en curso),
    siempre separados.
  - «Contra lo esperado»: ganancia esperada y resultado final sobre **el mismo conjunto**, los
    finalizados con estimación. Los en curso no se comparan, porque su resultado depende de los
    costos registrados hasta el momento; el texto dice cuántos con estimación se comparan al
    finalizar y cuántos no tienen estimación.
- **Período:** una nota en pantalla aclara que el período elige los eventos por su fecha. Lo cobrado
  y los costos son todo lo cargado en esos eventos, aunque los movimientos tengan otra fecha: no es
  la caja del período, que está en Finanzas.
- **Estados vacíos:** el resumen en cero y «No hay eventos con estos filtros». Con un rango de fechas
  inválido se ve el error y no se consulta.

**Ficha** (`/alquileres/nuevo` y `/alquileres/[id]`):

- **Datos:**
  - nombre, cliente (opcional), fecha (puede ser futura), lugar (opcional), simuladores (1 a 50),
    importe acordado y notas;
  - **costo estimado**: «Sin estimación» o «Con costo estimado». Una estimación de $ 0 se guarda y se
    compara; sin estimación no hay comparación.
- **Cifras:**
  - importe acordado, cobrado y **pendiente de cobro** (siempre visible, también finalizado);
  - costos reales, resultado y margen, rotulados **provisional** en curso («acordado − costos
    registrados hasta el momento») y **final** al finalizar;
  - en curso con estimación, «Lo esperado»: costo estimado y ganancia esperada, por separado del
    resultado provisional y **sin comparar**;
  - finalizado con estimación, «Contra lo esperado»: además, la diferencia (resultado final −
    ganancia esperada) y la diferencia por costos;
  - la regla es una sola (`vistaEsperado`) y la siguen la ficha, las filas del listado y el resumen.
- **Cobros y costos:**
  - registrar (fecha, concepto, importe). El calendario llega hasta **hoy en Argentina**
    (`hoyEnSim`, tomado al abrir el formulario) y la base vuelve a validar con `va_hoy()`;
  - **anular** con motivo;
  - **corregir**: anula el original con el motivo y carga el reemplazo, todo o nada;
  - los anulados se ven con «Ver anulados», tachados y con su motivo, y la corrección dice qué
    reemplaza;
  - un cobro no puede superar el pendiente.
- **Cambios del importe acordado:** cada uno con su motivo. Bajar el importe exige motivo (descuento
  o ajuste real); subirlo, opcional. No puede quedar por debajo de lo cobrado.
- **Estado:**
  - *Finalizar*: confirma, y si queda saldo lo dice y aclara que se cobra después sin reabrir.
  - *Reabrir*: vuelve a en curso y el resultado vuelve a ser provisional.
  - *Anular*: exige motivo y que no haya cobros ni costos vigentes; si los hay, dice cuántos.
  - Con cambios sin guardar en los datos, estas acciones quedan deshabilitadas.
- **Finalizado:**
  - los cobros se siguen registrando, anulando y corrigiendo;
  - costos y datos se bloquean, con «para agregar, anular o corregir costos, primero reabrilo»;
  - la base lo exige igual aunque otra pestaña muestre el evento en curso.
- **Anulado:** solo lectura, con fecha y motivo.
- **Conflictos y reintentos:**
  - La edición va con la versión que muestra el formulario. Si otra pestaña guardó antes: «Otra
    pestaña o dispositivo guardó cambios antes…» y «Recargar la última versión», que pide
    confirmación si hay cambios locales.
  - Las altas de eventos y de movimientos y las correcciones llevan una clave: ante un resultado
    incierto se reintenta con la misma y no se duplica.
  - Las acciones de estado, ante un resultado incierto, ofrecen recargar en lugar de reintentar.
- **Avisos:** los de éxito se van solos a los pocos segundos; los de error y los conflictos quedan.

La nota «Importes tal como los cargás…» está en el listado, la ficha y los formularios de movimientos.

## Cambio en la base (B2)

En `db/ventas-alquileres.sql`, sin migrar, se aplica igual que B0:

- `va_movimientos.reemplaza_id` (referencia a otro `va_movimientos`) con índice único: una corrección
  por movimiento.
- El trigger `va_movimiento_bloqueo`:
  - `reemplaza_id` no se edita;
  - un reemplazo nace vigente y solo puede apuntar a un movimiento **anulado** de la misma operación
    y tipo (`movimiento_reemplazo_invalido`).
- RPC nueva `va_movimiento_corregir(p_clave, p_id, p_datos)`:
  - es `SECURITY DEFINER`, con `search_path` vacío y EXECUTE solo para `service_role`;
  - valida todo (motivo, fecha, concepto, importe, sin cambio, pendiente) **antes** de anular;
  - bloquea la operación (`for update`); dos correcciones del mismo movimiento se ordenan y la
    segunda recibe `movimiento_anulado`.
- La verificación pasa a **25 controles**: 9 RPC, 30 funciones, y el control 25 (cada corrección
  reemplaza a un anulado de la misma operación y tipo).

## APIs

Todas solo admin: `soloAdmin` primero. Las escrituras pasan además por `cuerpoMutacion` (origen,
límite y tamaño). Las mutaciones devuelven la operación completa, leída de nuevo.

| Ruta | Método | Hace |
|---|---|---|
| `/api/admin/ventas-alquileres/alquileres` | GET | `?estado=en_curso\|finalizada\|anulada&desde=&hasta=&q=`: eventos con sus cifras. |
| | POST | `{ clave, datos }`: alta por `va_alquiler_crear`. |
| `/api/admin/ventas-alquileres/operaciones/[id]` | GET | La operación con movimientos, ajustes y cifras. Sirve también para las ventas de B3. |
| | PUT | `{ version, datos }`: editar. |
| `/api/admin/ventas-alquileres/operaciones/[id]/estado` | POST | `{ accion: finalizar\|reabrir, version }` o `{ accion: anular, version, motivo }`. |
| `/api/admin/ventas-alquileres/operaciones/[id]/movimientos` | POST | `{ clave, datos: { tipo, fecha, concepto, importe } }`. |
| `/api/admin/ventas-alquileres/movimientos/[id]` | POST | `{ accion: anular, motivo }` o `{ accion: corregir, clave, datos: { motivo, fecha, concepto, importe } }`. |

Las cifras se calculan en el servidor con `cifrasOperacion`, la misma definición que
`va_operacion_cifras`; la integración compara las dos.

## Archivos

| Archivo | Qué es |
|---|---|
| `lib/ventasAlquileresOperaciones.ts` | Puro y compartido con B3: DTO, cifras, estados y permisos, mensajes con sustantivo («el evento», «la venta»), filtros y resumen de lo listado. |
| `lib/ventasAlquileresServer.ts` | Más `listarOperaciones` y `leerOperacion`. |
| `lib/ventasAlquileresHttp.ts` | Más `responderOperacion`. |
| `lib/ventasAlquileresB1.ts` | `mensajeError` con los códigos de operaciones y movimientos. |
| `app/api/admin/ventas-alquileres/{alquileres,operaciones,movimientos}/**` | Las 5 rutas nuevas. |
| `app/admin/(panel)/ventas-alquileres/alquileres/**` | Listado, nuevo y ficha. |
| `components/ventas-alquileres/` | `ListaAlquileres` (en B3 pasó a `ListaOperaciones`, la misma para eventos y ventas) y `FichaAlquiler` (alquiler); compartidos con B3: `CifrasOperacion` (con `AjustesImporte`), `MovimientosOperacion`, `EstadoOperacion`, `ResumenOperaciones`. `Nav`: «Alquileres» habilitado. |
| `db/ventas-alquileres.sql`, `db/ventas-alquileres.verificacion.sql` | La corrección y el control 25. |

## Validaciones (29–30/11/2026)

| Qué | Resultado |
|---|---|
| `npx tsx lib/ventasAlquileresB2.test.ts` | OK, 7 secciones (abajo). |
| Integración de B2 por las rutas reales | OK, 10 secciones (abajo). |
| Regresión: integraciones de B0 y B1 con el SQL nuevo | OK. Se actualizaron a 9 RPC, 30 funciones y 25 controles. |
| Pruebas puras de B0 y B1 | OK. La de B1 ahora ve las llamadas con genérico (`rpc<…>(…)`) y exige exactamente las 8 RPC que usan las rutas. |
| SQL en una base vacía y descartable | 7 tablas, verificación 25 de 25. Se reaplicó sobre sí mismo sin errores. |
| `crmAuth.test`, `crmRegresionPanel.test`, `guardiaPruebas.test` | OK (miran middleware, menú y el guardián). |
| `tsc --noEmit` y lint del módulo | Limpios. |

**Prueba pura** (`lib/ventasAlquileresB2.test.ts`):

1. **Mensajes:** cada código que llega a una pantalla tiene uno propio, y los de la operación van con
   su sustantivo y género.
2. **Acciones según el estado:** coinciden con las RPC y los triggers (costos bloqueados al
   finalizar; cobros nunca). Finalizar no mira el saldo y corregir valida antes de anular.
3. **Cifras:** sin estimación ≠ $ 0, los anulados no suman, provisional y final.
4. **Resúmenes:** suman lo listado; final y provisional separados; lo esperado solo con estimación
   ($ 0 incluido) y comparado solo entre finalizados; anulados y fuera de período no suman; «Todo»
   incluye los futuros; ejemplo D del diseño.
5. **Filtros:** períodos y fechas elegidas inválidas.
6. **Cableado:** páginas, navegación, cada ruta con su RPC, pantallas sin código de servidor y con
   sus textos.
7. **Aislamiento.**

**Integración** (`lib/ventasAlquileresB2.integration.ts`):

1. **Permisos** en los 8 handlers:
   - 401 sin sesión o con cookie falsa;
   - 403 con staff y con otro origen;
   - 404 con mensaje.
2. **Evento futuro con anticipo y costos:**
   - validaciones con mensaje propio;
   - alta y anticipo reintentados con la misma clave, sin duplicar;
   - un cobro mayor que el pendiente, rechazado;
   - cifras de la ruta = `va_operacion_cifras`.
3. **Edición:**
   - conflicto de versión, que no pisa nada;
   - «sin cambios»;
   - baja del importe sin motivo (400), por debajo de lo cobrado (409) y con motivo (queda en los
     ajustes);
   - sin estimación ↔ estimación de $ 0 ↔ con estimación.
4. **Finalizar con saldo:**
   - $ 600.000 pendientes y resultado final;
   - alta, anulación y corrección de costos, y edición de datos: **409** mientras está finalizado,
     sin cambios en la base;
   - cobro y corrección de un cobro sin reabrir;
   - reabrir y volver a poder;
   - finalizar de nuevo.
5. **Corrección atómica:**
   - con un reemplazo inválido (supera el pendiente, fecha futura, sin motivo, sin cambio, campo de
     más), el original sigue vigente y sin reemplazo;
   - **falla forzada en el INSERT, después del UPDATE**: un trigger temporal, dentro de una
     transacción que se revierte, hace fallar el INSERT del reemplazo, y el original sigue vigente;
   - el reintento con la misma clave da uno solo;
   - un movimiento ya anulado da 409 y una clave ajena, 409.
6. **Correcciones simultáneas del mismo movimiento:**
   - carrera real: la sesión A corrige y espera 2 s antes del commit; B, por la ruta, esperó unos
     1,6 s y recibió `movimiento_anulado`;
   - dos pedidos en paralelo por las rutas: uno 201 y otro 409;
   - en los dos casos, un solo reemplazo y lo cobrado exacto;
   - corrida de control sin bloqueo.
7. **Anulación del evento:** con movimientos vigentes no; sin motivo no; después, nada se puede cambiar.
8. **Listado:**
   - estados, fechas del evento (el futuro aparte), texto sin tildes, lugar y orden;
   - filtros inválidos → 400;
   - resumen = suma de las filas = SQL;
   - anulados aparte.
9. **Defensa:** el trigger frena un reemplazo de un vigente o de otra operación, y la edición de
   `reemplaza_id`.
10. **Independencia:** huella de Finanzas (md5 de cada `fin_*`) y del resto idéntica; Catálogo y
    Presupuestos responden; verificación 25 de 25 con los datos de la suite.

```bash
npx tsx lib/ventasAlquileresB2.test.ts
node scripts/pruebas/correr-mutantes.mjs lib/ventasAlquileres.integration.ts lib/ventasAlquileresB1.integration.ts lib/ventasAlquileresB2.integration.ts
```

**Recorrido en el navegador.** Next local contra la base local (configuración
`interacciones-local`), sesión de admin local.

*Escritorio, evento «QA Expo Autos»:*

1. **Estado vacío del listado:** resumen en cero y «No hay eventos con estos filtros».
2. **Alta:**
   - sin datos, marca «Falta el nombre» y «Falta el importe acordado»;
   - evento del 20/12/2026: 3 simuladores, $ 1.200.000 acordados y $ 350.000 estimados.
3. **Cobros y costos:**
   - un cobro con fecha futura y mayor que el pendiente marca los dos errores;
   - anticipo de $ 600.000, flete de $ 180.000 y personal de $ 160.000;
   - resultado provisional $ 860.000, +$ 10.000 contra lo esperado.
4. **Edición:** bajar a $ 1.150.000 sin motivo pide el motivo y deshabilita las acciones de estado.
   Con motivo y otro lugar se guarda y aparece en «Cambios del importe acordado».
5. **Conflicto real entre dos pestañas:** mensaje, «Recargar la última versión» con confirmación y
   los datos de la otra pestaña.
6. **Corrección del anticipo a $ 650.000:**
   - sin motivo, lo pide;
   - con los mismos valores, «No hay cambios para guardar»;
   - con motivo, se guarda y la línea dice «corrige Anticipo ($ 600.000)».
7. **Anulación:** un costo de $ 9.000 cargado para eso; sin motivo, lo pide; con motivo, se anula.
   «Ver anulados (2)».
8. **Finalizar con $ 500.000 pendientes:**
   - el diálogo lo advierte;
   - queda resultado final $ 810.000;
   - los costos quedan sin acciones;
   - desde la otra pestaña, todavía en curso, cargar un costo da «El evento está finalizado…» con
     «Recargar».
9. **Cobro posterior de $ 500.000 sin reabrir:** pendiente $ 0 y «Registrar cobro» deshabilitado.
10. **Reabrir y finalizar de nuevo:** se corrige el personal a $ 165.000; resultado final $ 805.000,
    +$ 5.000 contra lo esperado.
11. **Listado, con tres eventos más** creados por las mismas rutas: uno sin estimación, uno con
    estimación de $ 0 y uno anulado.

    | Tarjeta | Valor |
    |---|---|
    | Eventos | 3 (2 finalizados y 1 en curso) |
    | Acordado | $ 1.850.000 |
    | Cobrado | $ 1.450.000 |
    | Pendiente | $ 400.000 ($ 200.000 de finalizados) |
    | Costos reales | $ 425.000 |
    | Resultado final | $ 1.085.000 (74,8 %) |
    | Resultado provisional | $ 340.000 |
    | Contra lo esperado (2 finalizados con estimación) | −$ 15.000 (esperado $ 1.100.000, real $ 1.085.000) |

    Los filtros respondieron bien: Anulados, En curso, Este mes, Mes anterior (vacío), Todo, el
    texto «CUMPLEANOS» y «guemes», y las fechas elegidas (con el error si están invertidas).

*Celular (375 px), evento «QA Muestra escolar»:*

- Alta, edición (de 2 a 3 simuladores), cobro, costo, corrección del costo, finalizar con
  $ 150.000 pendientes, cobro posterior y reabrir.
- Los formularios de movimientos abren a pantalla completa.
- Sin desborde horizontal en el listado ni en la ficha.

*Antes del commit (30/11):* calendario de movimientos con `max` = hoy (verificado en el
navegador: min 2000-01-01, max 2026-11-30); en curso, «Lo esperado» sin diferencia y la aclaración
de los costos registrados hasta el momento; finalizado, «Contra lo esperado» con la diferencia; el
resumen comparó −$ 50.000 sobre el único finalizado con estimación y aclaró los demás.

*Al terminar:*

- Consola: solo los dos 409 provocados (conflicto y corrección sin cambios).
- Catálogo y Presupuestos cargan.
- Los datos de prueba se borraron de la base local y se restauró el `tsconfig.json` que reescribe
  `next dev`.

## Limitaciones concretas

- **No se probó en el navegador con una sesión de staff.** El bloqueo está cubierto por el
  middleware real (`ventasAlquileresB1.test.ts`) y por los 403 de la integración.
- **Indicador de desarrollo de Next en el celular:** en `next dev`, a 375 px, tapa el botón de la
  izquierda de la barra fija («Crear evento»). Para el recorrido se ocultó. En producción no existe.
- **Un evento anulado no se reactiva** (como en B0): se crea otro.
- **Período inicial «Este año»:** un evento del año próximo se ve con «Todo» o eligiendo fechas.
- **Búsqueda en el servidor:** trae todas las filas del período y filtra en TypeScript, como en
  presupuestos; con volúmenes muy grandes habría que pasarla a la base.
- **Sin auditoría por persona:** la credencial del panel es compartida, como en el CRM.
- **Limitaciones de B1 que siguen:**
  - sin historial de versiones del presupuesto;
  - el orden del catálogo no es atómico;
  - los filtros ocupan bastante alto en el celular (también en Alquileres).
