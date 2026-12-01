# Ventas y alquileres · B3 — Venta de simuladores

Administración registra la venta desde su presupuesto, la sigue con las mismas piezas que los
eventos de alquiler (cobros, costos, corrección, cierre con saldo, reapertura) y la compara contra lo
que había presupuestado: los costos estimados y el precio objetivo.

**Estado (01/12/2026):** implementado y verificado en local; commit local `8c4fc0f`, sin push, sin
migrar y sin publicar. B4 (revisión, build y publicación preparada): [publicacion.md](publicacion.md).
- Diseño, fórmulas y decisiones (incluidas la 7 y la 8 de B3): [diseno.md](diseno.md).
- Piezas compartidas: [b2-alquileres.md](b2-alquileres.md).
- Presupuestos: [b1-catalogo-presupuestos.md](b1-catalogo-presupuestos.md).

## Qué hace

**Registrar la venta** (desde el presupuesto, en borrador o enviado y con costos cargados):

- Propone como importe acordado el **precio final** del presupuesto o, si no tiene, el **precio
  objetivo**.
- **Referencias del presupuesto:** costos estimados, precio objetivo con su margen objetivo,
  ganancia al margen objetivo y precio final.
- **Datos que se cargan:**
  - fecha de venta (el calendario llega hasta hoy en Argentina);
  - importe acordado y notas;
  - **cobros y costos iniciales** opcionales, cada uno con fecha, concepto e importe.
- **Vista previa:** la ganancia esperada (acordado − costos estimados) con su margen y la
  «Diferencia respecto del precio objetivo». Si el importe no cubre los costos estimados, el aviso
  «Venta a pérdida».
- **Validaciones antes de enviar:** fechas, conceptos, importes y que los cobros no superen el
  acordado.
- **Atomicidad:** la base guarda la venta, sus movimientos iniciales y el presupuesto en
  «vendido» en **una transacción**. Si algo falla (un movimiento inválido, cobros de más, cualquier
  error), no queda nada y el presupuesto sigue igual.
- **Doble toque y reintentos:**
  - el botón se bloquea mientras espera;
  - la clave es la misma en cada reintento, así que se obtiene la misma venta;
  - ante un resultado incierto, ofrece «Reintentar» sin duplicar.
- **Conversiones simultáneas:** la base bloquea el presupuesto, así que dos pestañas a la vez se
  ordenan y la segunda recibe «Ese presupuesto ya no se puede vender…» con «Recargar el
  presupuesto». Además hay **una sola venta vigente por presupuesto** (índice único).
- **Después de vender:** el presupuesto vendido queda de **solo lectura** («Su venta guardó una copia
  de los costos estimados, el precio objetivo y el precio final»), con el enlace «Ver la venta» y,
  si hubo, «Venta anulada».

**Referencias que guarda la venta** (copias al vender, que no se editan):

- costos estimados (`costo_estimado`);
- precio objetivo y margen objetivo (`precio_objetivo`, `margen_objetivo`): de ahí sale la ganancia
  al margen objetivo;
- precio final del presupuesto (`precio_final`), aparte del importe acordado de la venta.

Cambiar el catálogo no toca ni el presupuesto vendido (sus líneas son copias) ni la venta.

**Ficha de la venta** (`/admin/ventas-alquileres/ventas/[id]`):

- **Encabezado:** fecha de venta, cliente y «Presupuesto original» (enlace).
- **Cifras:**
  - importe acordado, cobrado y pendiente (siempre visible), costos reales, resultado y margen;
  - provisional en curso («costos registrados hasta el momento») y final al finalizar.
- **Lo esperado:**
  - costos estimados y ganancia esperada al vender;
  - en curso, sin comparar;
  - finalizada, «Contra lo esperado» (diferencia y por costos).
- **Contra el presupuesto (copiado al vender):**
  - precio objetivo y su margen, ganancia al margen objetivo, precio final del presupuesto e importe
    acordado;
  - **«Diferencia respecto del precio objetivo»**, con la aclaración de que puede venir de una
    negociación, pero también de un redondeo o de un ajuste anterior al envío (no se llama
    negociación a cualquier diferencia);
  - finalizada, además, «Contra el margen objetivo» (resultado final − ganancia al margen objetivo).
- **Acciones**, las mismas piezas de B2:
  - registrar, anular y corregir cobros y costos;
  - finalizar con saldo, cobrar y corregir cobros sin reabrir;
  - reabrir antes de tocar costos;
  - editar nombre, cliente, fecha de venta (hasta hoy), importe (bajarlo exige motivo) y notas.
- **Anular la venta:**
  - exige no tener cobros ni costos vigentes y un motivo;
  - conserva todo su historial (movimientos anulados, cambios del importe) y sus referencias;
  - el presupuesto vuelve a «enviado» (o a «borrador» si nunca se envió) y **se puede volver a
    vender**;
  - editar el presupuesto y venderlo de nuevo no altera la venta anulada.

**Listado y resumen** (`/admin/ventas-alquileres/ventas`; la entrada del módulo lleva acá):

- **Filtros:** período por **fecha de venta**, estado (En curso, Finalizadas, Anuladas) y texto
  (referencia o cliente, sin tildes).
- **Qué se lista:** las anuladas solo eligiéndolas, sin sumar; los presupuestos sin venta no están.
- **Tarjetas** (suman exactamente lo listado, con el mismo componente que los alquileres):
  - ventas, importe acordado, cobrado, pendiente y costos reales;
  - resultado final y provisional, separados;
  - «Contra lo esperado», sobre las finalizadas con estimación.
- **Solo ventas:**
  - «Diferencia respecto del precio objetivo», sobre **todas** las ventas listadas;
  - «Contra el margen objetivo», solo sobre las **finalizadas**.
- **Cada fila:** acordado, cobrado, pendiente, costos y resultado; ganancia esperada («se compara al
  finalizar» o la diferencia) y la diferencia respecto del precio objetivo.

## Cambios en la base (B3)

En `db/ventas-alquileres.sql`, sin migrar:

- `va_operaciones.precio_final` y `va_operaciones.margen_objetivo`:
  - copias que hace `va_venta_registrar`;
  - la restricción por tipo las exige (margen) en ventas y las prohíbe en alquileres;
  - el trigger `va_operacion_bloqueo` impide editarlas.
- Verificación T24: compara las copias (costos, precio objetivo, precio final y margen) solo de las
  ventas **vigentes**. Una anulada conserva las de cuando se vendió, aunque el presupuesto cambie
  después. Sigue en **25 de 25**.

## APIs

| Ruta | Método | Hace |
|---|---|---|
| `/api/admin/ventas-alquileres/presupuestos/[id]/venta` | POST | `{ clave, version, datos: { fecha, importe_acordado, notas?, ingresos?, costos? } }` → `va_venta_registrar`. Devuelve la venta completa (201; `repetida` en un reintento). `finalizar` no se acepta desde el panel. |
| `/api/admin/ventas-alquileres/ventas` | GET | `?estado=&desde=&hasta=&q=`: ventas con sus cifras y copias (filtro común con alquileres: `filtroOperaciones`). |
| `/api/admin/ventas-alquileres/presupuestos/[id]` | GET | Ahora también `ventas`: la vigente y las anuladas, para enlazarlas. |
| `operaciones/[id]`, `/estado`, `/movimientos`, `movimientos/[id]` | — | Las de B2, sin cambios: sirven igual para las ventas. |

## Archivos

| Archivo | Qué es |
|---|---|
| `components/ventas-alquileres/RegistrarVenta.tsx` | El panel para vender, con vista previa y movimientos iniciales. |
| `components/ventas-alquileres/FichaVenta.tsx` | La ficha, con las piezas de B2. |
| `components/ventas-alquileres/ListaOperaciones.tsx` | El listado de eventos (B2) y de ventas, el mismo componente (antes `ListaAlquileres`). |
| `components/ventas-alquileres/CifrasOperacion.tsx` | Más el bloque «Contra el presupuesto». |
| `components/ventas-alquileres/ResumenOperaciones.tsx` | Más «Contra el presupuesto» para ventas. |
| `components/ventas-alquileres/EditorPresupuesto.tsx` | «Registrar venta» (`puedeVender`) y los enlaces a sus ventas. |
| `components/ventas-alquileres/EstadoOperacion.tsx` | Texto de la anulación de una venta. |
| `components/ventas-alquileres/Nav.tsx` | «Ventas» habilitado. |
| `lib/ventasAlquileres.ts` | `resumir` suma el objetivo sobre conjuntos equivalentes (`objetivo.precio`, `acordado`, `diferenciaPrecio`, `finalizadas`). |
| `lib/ventasAlquileresOperaciones.ts` | `previaVenta`, `VentaRefDto`, `MovimientoInicial` y las copias en el DTO. |
| `lib/ventasAlquileresB1.ts` | `puedeVender` y los mensajes de los movimientos iniciales («Cobro 2: …»). |
| `lib/ventasAlquileresServer.ts`, `lib/ventasAlquileresHttp.ts` | Las copias en las lecturas, las ventas del presupuesto y `filtroOperaciones`. |
| `app/api/admin/ventas-alquileres/{ventas,presupuestos/[id]/venta}/**`, `app/admin/(panel)/ventas-alquileres/ventas/**` | Rutas y páginas. |

## Validaciones (30/11/2026)

| Qué | Resultado |
|---|---|
| `npx tsx lib/ventasAlquileresB3.test.ts` | OK, 6 secciones (abajo). |
| Integración de B3 por las rutas reales | OK, 8 secciones (abajo). |
| Regresión: integraciones de B0, B1 y B2 | OK. La de B1 actualizó un texto de mensaje («enviarlo o venderlo»). |
| Pruebas puras de B0, B1 y B2 | OK. La de B0 incorpora el objetivo sobre conjuntos equivalentes. B1 y B2 ajustaron el cableado (rutas, páginas y navegación de B3). |
| SQL en una base vacía, aplicado dos veces | Verificación 25 de 25. |
| `crmAuth.test`, `crmRegresionPanel.test`, `guardiaPruebas.test` | OK. |
| `tsc --noEmit` y lint del módulo | Limpios. |

**Prueba pura** (`lib/ventasAlquileresB3.test.ts`):

1. **Mensajes:** de cobros y costos iniciales por número, y de presupuesto no vendible o incompleto.
2. **Vista previa:** negociada, al objetivo, a pérdida y por encima del objetivo.
3. **Resúmenes de ventas:** esperado y objetivo contra lo real solo en finalizadas; la diferencia de
   precio sobre todas las vigentes; las anuladas no suman.
4. **Copias en el SQL:** qué se copia, que no se editan, el bloqueo del presupuesto, el orden de las
   validaciones, una vigente por presupuesto y la verificación solo de las vigentes.
5. **Cableado:** páginas y rutas de ventas, clave por intención, propuesta del precio, ficha con las
   piezas de B2 y rótulos acordados.
6. **Aislamiento.**

**Integración** (`lib/ventasAlquileresB3.integration.ts`):

1. **Permisos:** 401 sin sesión o con cookie falsa, 403 con staff y con otro origen; 404 y 400.
2. **Conversión completa:**
   - venta negociada (acordado $ 1.600.000, precio final $ 1.650.000, precio objetivo
     $ 1.705.883) con anticipo y costo iniciales;
   - copias guardadas;
   - cifras de la ruta = `va_operacion_cifras`;
   - presupuesto vendido de solo lectura y sin segunda venta;
   - sin costos, `presupuesto_incompleto`; validaciones y conflicto de versión.
3. **Rollback:** sin venta, presupuesto enviado y la misma versión en tres casos:
   - un cobro inicial con fecha futura («Cobro 2: …»);
   - un costo sin concepto, y cobros de más;
   - una **falla forzada en el alta de un movimiento inicial**: un trigger temporal, dentro de una
     transacción que se revierte, hace fallar el INSERT cuando la venta y el anticipo ya estaban
     insertados.
4. **Doble toque y conversiones simultáneas:**
   - doble toque en paralelo con la misma clave: una venta, una `repetida`, un solo anticipo;
   - reintento: la misma venta;
   - clave usada en otro presupuesto: 409;
   - dos conversiones en paralelo con claves distintas: una 201 y otra `presupuesto_no_vendible`;
   - **carrera real**: la sesión A vende y espera 2 s antes del commit; B, por la ruta, esperó unos
     1,6 s y se rechazó, sin dejar su seña;
   - corrida de control.
5. **Conservación:**
   - cambiar el costo del catálogo y desactivar la opción: venta y presupuesto idénticos;
   - anular la venta: primero hay que anular sus movimientos, y conserva sus registros;
   - el presupuesto vuelve a enviado, se edita (margen 20 %, precio final y líneas nuevas) y se
     vuelve a vender;
   - la anulada conserva sus referencias y la nueva copia las de ese momento.
6. **Venta a pérdida con cobro parcial:**
   - ganancia esperada −$ 150.000;
   - finalizada con saldo y resultado −$ 80.000;
   - costo bloqueado, cobro posterior sin reabrir;
   - reabrir para un costo y finalizar (−$ 130.000);
   - edición con las reglas de la base: no debajo de lo cobrado, fecha hasta hoy, sin costo
     estimado en ventas.
7. **Listado:** vigentes, anuladas aparte, sin presupuestos sin venta; filtros; resumen = SQL y
   objetivo sobre conjuntos equivalentes.
8. **Independencia:** huella de Finanzas y del resto idéntica; alquileres y presupuestos responden;
   verificación 25 de 25.

```bash
npx tsx lib/ventasAlquileresB3.test.ts
node scripts/pruebas/correr-mutantes.mjs lib/ventasAlquileres.integration.ts lib/ventasAlquileresB1.integration.ts lib/ventasAlquileresB2.integration.ts lib/ventasAlquileresB3.integration.ts
```

**Recorrido en el navegador.** Next local contra la base local (`interacciones-local`), sesión de
admin local. Catálogo y presupuestos se prepararon por las mismas rutas; la venta, desde la pantalla.

*Escritorio:*

1. **Estado vacío:** la entrada del módulo lleva a Ventas, con el resumen en cero y «No hay ventas».
2. **Registrar venta de «QA Simulador GT»** (costos $ 1.450.000, objetivo $ 1.705.883, precio
   final $ 1.650.000):
   - propuso $ 1.650.000;
   - con $ 1.600.000 y un anticipo de $ 2.000.000, «Los cobros superan el importe acordado»;
   - con $ 800.000 de anticipo y $ 950.000 de compra, un **doble clic** dio **un solo POST** y una
     sola venta.
3. **Ficha:** referencias copiadas, «Lo esperado» sin comparar y «Presupuesto original».
4. **Presupuesto vendido:** solo lectura, con el aviso y «Ver la venta».
5. **Edición y corrección:**
   - bajar el importe a $ 1.580.000 pidió motivo y quedó en los cambios del importe;
   - el precio final del presupuesto siguió en $ 1.650.000;
   - corrección del anticipo a $ 780.000.
6. **Finalizar con $ 800.000 pendientes:** resultado final $ 630.000 y aparecen «Contra lo esperado»
   y «Contra el margen objetivo».
7. **Cobro posterior de $ 800.000** sin reabrir; los costos quedaron sin acciones.
8. **Reabrir y finalizar de nuevo:** con un costo de $ 520.000 y finalizada otra vez, resultado final
   $ 110.000, −$ 20.000 contra lo esperado y −$ 145.883 contra el margen objetivo.
9. **«QA Liquidación de stock»** (sin precio final):
   - propuso el objetivo $ 1.705.883;
   - con $ 1.300.000 avisó «Venta a pérdida» (ganancia esperada −$ 150.000);
   - se anuló con motivo, y el diálogo explica que el presupuesto vuelve a quedar disponible;
   - el presupuesto volvió a enviado con «Venta anulada»; se le cargó un precio final de
     $ 1.550.000 y se vendió de nuevo;
   - la anulada conservó $ 1.300.000 y «sin precio final»; la nueva copió $ 1.550.000.
10. **Catálogo:** subir el costo de la PC a $ 1.200.000 no cambió ni la venta ni el presupuesto
    vendido (la línea siguió en $ 950.000).
11. **Listado:** 2 ventas.
    - Acordado $ 3.130.000, cobrado $ 1.580.000, pendiente $ 1.550.000 y costos $ 1.470.000.
    - Resultado final $ 110.000 y provisional $ 1.550.000.
    - Contra lo esperado −$ 20.000.
    - Diferencia respecto del precio objetivo −$ 281.766: la suma de las dos filas.
    - Contra el margen objetivo −$ 145.883, solo la finalizada.
    - Filtros: Anuladas, búsqueda «LIQUIDACION» y una búsqueda sin resultados.

*Celular (375 px):*

- **Venta desde borrador** de «QA Venta desde el celular», con seña inicial de $ 1.000.000.
- Costo, finalizar con $ 1.300.000 pendientes, cobro posterior y reabrir.
- Listado con 3 ventas.
- Sin desborde horizontal en el presupuesto, el panel de venta, la ficha ni el listado. El indicador
  de desarrollo de Next se ocultó, como en B2.

*Consola:* en esta sesión no hubo respuestas de error de la API (los pedidos de red fueron todos 2xx).
Solo los errores del websocket de recarga en caliente de `next dev` al reiniciarse. Los datos de
prueba se borraron de la base local y se restauró `tsconfig.json`.

## Limitaciones concretas

- **Al registrar, la venta no se puede finalizar:** la RPC lo admite (`finalizar`), pero la ruta lo
  rechaza. Se finaliza desde la ficha, con la confirmación del saldo.
- **El presupuesto de una venta anulada se puede editar y volver a vender.** La venta anulada guarda
  sus referencias, pero no hay historial de versiones del presupuesto (decisión de B1): lo que
  cambió entre una venta y otra se ve comparando las fichas de las dos ventas.
- **El nombre de la venta copia la referencia del presupuesto al vender** y después es
  independiente: renombrar el presupuesto no lo cambia.
- **La primera fecha de un movimiento inicial es la de hoy al abrir el panel:** si el panel queda
  abierto pasada la medianoche, el calendario no se corre (la base valida igual).
- **No se probó en el navegador con una sesión de staff:** el bloqueo está cubierto por el
  middleware real y por los 403 de la integración.
- **Indicador de desarrollo de Next en el celular:** en `next dev` tapa el botón izquierdo de las
  barras fijas. En producción no existe.
- **Limitaciones que siguen de B1 y B2:**
  - sin historial de versiones del presupuesto;
  - el orden del catálogo no es atómico;
  - los filtros ocupan alto en el celular;
  - sin auditoría por persona;
  - una operación anulada no se reactiva.
