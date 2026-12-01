# Ventas y alquileres · B1 — Acceso, catálogo y presupuestos

Administración carga el catálogo con sus costos, arma presupuestos con componentes copiados del
catálogo y conceptos manuales, y los lleva por sus estados: borrador, enviado y descartado. Registrar
la venta llegó en B3 ([b3-ventas.md](b3-ventas.md)); los eventos de alquiler, en B2.

**Estado (29/11/2026):** implementado y verificado en local (base `sim-web-pruebas` y Next local).
Sin push, sin migrar y sin publicar. Diseño y fórmulas: [diseno.md](diseno.md).

## Acceso

Solo administrador, en tres capas, como el CRM:

- `middleware.ts`: `/admin/ventas-alquileres` está en `ADMIN_ONLY`. Sin sesión va al login; con
  staff, al calendario.
- `app/admin/(panel)/ventas-alquileres/layout.tsx`: vuelve a validar en el servidor
  (`getCurrentAdminRole() !== "admin"` → `/admin/calendario`). El segmento no tiene `loading.tsx`.
- Cada handler de `/api/admin/ventas-alquileres/*` empieza con `soloAdmin()` (`requireAdmin`): 401
  sin sesión y 403 con staff. Las escrituras pasan además por `cuerpoMutacion` (origen propio,
  límite de 120 por minuto por IP y hasta 128 KB).
- Menú: «Ventas y alquileres», con `roles: ["admin"]`, debajo de CRM.

## Pantallas

| Ruta | Qué hace |
|---|---|
| `/admin/ventas-alquileres` | Lleva a Ventas (desde B3; en B1 llevaba a Presupuestos). |
| `/admin/ventas-alquileres/presupuestos` | Listado con filtros. |
| `/admin/ventas-alquileres/presupuestos/nuevo` | Editor de un presupuesto nuevo; se crea como borrador al guardar. |
| `/admin/ventas-alquileres/presupuestos/[id]` | Editor: editable en borrador y enviado, solo lectura vendido o descartado. |
| `/admin/ventas-alquileres/catalogo` | Categorías y opciones. |

**Navegación.** Las secciones son Ventas · Presupuestos · Catálogo | Alquileres. Ventas y Alquileres
se veían como «próximamente» en B1; desde B2 y B3 están disponibles y ya no queda ninguno.

**Listado de presupuestos**
- Filtros: estado (Borrador, Enviado, Vendido, Descartado), período por fecha del presupuesto
  (Todo, Este mes, Mes anterior, Este año, Año anterior) y texto. El texto busca en la referencia o
  el cliente, sin tildes ni mayúsculas, y se resuelve en el servidor, no en la sintaxis de PostgREST.
- Cada tarjeta muestra referencia, cliente, fecha, líneas, estado, costos, precio (objetivo o final)
  y margen.

**Editor de presupuesto**
- *Datos:* referencia, cliente opcional y fecha (hoy en Argentina).
- *Componentes y conceptos:*
  - «Del catálogo» abre un panel con las categorías y opciones **activas**, su costo y la fecha en
    que se actualizó. Elegir una **copia** categoría, nombre y costo a una línea nueva.
  - «Concepto manual» agrega una línea vacía.
  - En cada línea se editan la descripción, la cantidad (1 a 999) y el costo unitario, y se ve el
    subtotal.
- *Traslado e instalación:* costo estimado y cobro «Incluido en el precio» o «Importe fijo» (0 = sin
  cargo).
- *Precio:*
  - margen objetivo (inicial 15 %) y precio final opcional, con «Usar el precio objetivo»;
  - costos totales, **Precio objetivo** con su **Ganancia al margen objetivo**, **Precio final** con
    la **Diferencia respecto del precio objetivo**, **Ganancia esperada** y **Margen resultante**;
  - avisos (bajo el objetivo, pérdida, equipos bajo su costo, sin costos);
  - la composición para el cliente cuando hay cobros fijos.
- *Notas.*
- *Barra fija abajo:* el precio y el margen, y «Guardar borrador» / «Guardar cambios» / «Guardado».
- *Estado:* las acciones de cada estado (enviar, volver a borrador, descartar con confirmación,
  reabrir, duplicar). Con cambios sin guardar, las acciones quedan deshabilitadas con un aviso.
  «Registrar venta» se habilitó en B3 (borrador y enviado, con costos cargados).
- *Conflictos:* si otra pestaña o dispositivo guardó antes, el mensaje lo dice y ofrece «Recargar la
  última versión», con confirmación si hay cambios locales.
- *Resultado incierto* (sin respuesta o 5xx): el alta y la duplicación se reintentan con la **misma**
  clave y no se duplican.
- *Salida con cambios sin guardar:* el navegador pide confirmación.

**Catálogo**
- Nueva categoría.
- Por categoría: subir y bajar (entre las activas), renombrar, desactivar y reactivar.
- Opciones: nombre, costo y «costo actualizado el …». Se pueden editar (nombre y costo), subir y
  bajar, desactivar y reactivar.
- Las desactivadas se ven con «Mostrar lo desactivado».
- Una nota recuerda que los cambios del catálogo no modifican los presupuestos guardados.

En todas las pantallas aparece la misma nota: «Importes tal como los cargás: no se calculan ni
discriminan impuestos. Usá el mismo criterio para costos y precios.» (`NOTA_IMPORTES`).

**Celular y escritorio.**
- Formularios de una columna.
- En cada línea, cantidad y costo van lado a lado en el celular.
- Objetivos táctiles de 44 px.
- Teclado numérico en importes y cantidades.
- Sin desborde horizontal a 375 px (verificado).

## APIs

| Ruta | Método | Hace |
|---|---|---|
| `/api/admin/ventas-alquileres/catalogo` | GET | Categorías y opciones, también las desactivadas. |
| | POST | `{ accion, id?, version?, datos? }` por `va_catalogo_gestionar`, o `{ accion: "mover", tipo, id, version, direccion }`. Devuelve el catálogo completo. |
| `/api/admin/ventas-alquileres/presupuestos` | GET | `?estado=&desde=&hasta=&q=` (fecha del presupuesto, más nuevos primero). |
| | POST | `{ clave, datos }`: alta idempotente por clave. |
| `/api/admin/ventas-alquileres/presupuestos/[id]` | GET | El presupuesto con sus líneas. |
| | PUT | `{ version, datos }`: guardado completo. |
| `/api/admin/ventas-alquileres/presupuestos/[id]/estado` | POST | `{ accion, version }`, o `{ accion: "duplicar", clave }`. |

**Datos y errores.**
- Importes: viajan a la base como texto (`"150000.50"`) y vuelven en centavos.
- Errores de la base: se traducen a HTTP (400, 404, 409) con un mensaje comprensible
  (`mensajeError` en `lib/ventasAlquileresB1.ts`) y, si corresponde, el campo. Los inesperados dan
  500 genérico y el detalle va al log.
- `clave` no sale nunca en las respuestas.

**Ordenar.** Mueve un lugar entre las del mismo estado y renumera de a 10 solo lo que cambió. Son
varias llamadas a la RPC, cada una con su versión: no es atómico. Si una falla, el orden puede quedar
a medias, sin pérdida de datos; se ve al recargar.

## Archivos

| Archivo | Qué es |
|---|---|
| `lib/ventasAlquileresB1.ts` | Puro y para el navegador: DTO, estados y acciones, mensajes de error, conversión campo ↔ centavos. |
| `lib/ventasAlquileresServer.ts` | Lecturas `va_*` (de a 1000 filas) y llamadas a las RPC. |
| `lib/ventasAlquileresHttp.ts` | `soloAdmin`, `cuerpoMutacion`, respuestas sin caché. |
| `app/api/admin/ventas-alquileres/**` | Las 4 rutas. |
| `app/admin/(panel)/ventas-alquileres/**` | Layout con guarda y páginas. |
| `components/ventas-alquileres/*` | `Nav`, `Catalogo`, `ListaPresupuestos`, `EditorPresupuesto`, `ui` y `api`. Las primitivas visuales vienen de `interacciones/ui`, como en el CRM. |
| `middleware.ts`, `components/AdminSidebar.tsx` | La ruta solo-admin y la entrada del menú. |

## Pruebas

| Archivo | Cubre |
|---|---|
| `lib/ventasAlquileresB1.test.ts` (puro) | Mensajes para cada código de la base que llega a B1; ida y vuelta campo ↔ centavos (5.000 casos y los bordes) y margen (0 a 90 %, todos); estados de la pantalla = transiciones del trigger; middleware real con cada rol; cableado (guarda primero en cada handler, origen y límite en las escrituras, sin `loading.tsx`, menú solo admin, ninguna ruta de venta todavía, rótulos acordados, nota de importes en cada pantalla); aislamiento (solo `va_*`, ni Finanzas ni CRM). |
| `lib/ventasAlquileresB1.integration.ts` (base local, rutas reales) | Permisos en los 7 handlers (sin sesión, cookie falsa, staff, otro origen); catálogo (alta, repetido, orden, conflictos, validación); recorrido crear → reintento → reabrir → editar → conflicto → enviar → precio final → volver → descartar → reabrir → duplicar → reintento; cambiar y desactivar el catálogo no altera lo guardado ni la copia; listado y filtros; huella de Finanzas intacta; verificación SQL 24/24 con los datos de la suite. |

```bash
npx tsx lib/ventasAlquileresB1.test.ts
node scripts/pruebas/correr-mutantes.mjs lib/ventasAlquileresB1.integration.ts
```

**Recorrido en el navegador** (Next local contra la base local, configuración
`interacciones-local`, escritorio y 375 px):
1. Catálogo con tres formatos de importe y orden.
2. Presupuesto con tres opciones y un concepto manual, cobros fijos (escenario A).
3. Guardar, reabrir y editar: pasar a 2 PC (escenario B).
4. Enviar y cargar el precio final de $3.000.000 sobre el escenario B (escenario C).
5. Duplicar.
6. Cambiar el costo del PC a $1.100.000 y desactivar la butaca: el original y la copia conservan
   $950.000 y la butaca.
7. Conflicto real entre dos pestañas.
8. Descartar y reabrir.

Consola: solo el 409 del conflicto provocado.

**Cifras del recorrido.** Son tres escenarios del mismo presupuesto, no uno solo.

- Líneas: butaca $400.000, PC $950.000 (×1 en A; ×2 en B y C), una tercera opción de $180.000 y un
  concepto manual de $50.000.
- Traslado: cuesta $60.000 y se cobra $80.000. Instalación: cuesta $40.000 y se cobra $70.000.
- Margen objetivo: 15 % en los tres.

| | A · 1 PC | B · 2 PC | C · 2 PC con precio final |
|---|---:|---:|---:|
| Costo total | $1.680.000 | $2.630.000 | $2.630.000 |
| Precio objetivo | $1.976.471 | $3.094.118 | $3.094.118 |
| Ganancia al margen objetivo | $296.471 | $464.118 | $464.118 |
| Precio final | — | — | $3.000.000 |
| Diferencia respecto del precio objetivo | $0 | $0 | −$94.118 |
| Ganancia esperada | $296.471 | $464.118 | $370.000 |
| Margen resultante | 15,0 % | 15,0 % | 12,3 % (aviso «bajo el objetivo») |
| Equipos en la composición (+ $80.000 + $70.000) | $1.826.471 | $2.944.118 | $2.850.000 |

El informe de B1 mezcló el precio objetivo de A con el precio final y la diferencia de C. Las cifras
se recalcularon el 29/11 con `calcularPresupuesto` y con `va_calcular` en la base local: coinciden en
los tres escenarios.

## Limitaciones de B1

- Sin historial de versiones del presupuesto (decisión de esta etapa).
- El orden del catálogo no es atómico (ver «Ordenar»).
- Los filtros del listado ocupan bastante alto en el celular; el listado queda debajo.
- (Resuelto) Registrar la venta y los eventos de alquiler llegaron en B3 y B2.
