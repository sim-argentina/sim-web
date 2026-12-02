# Ventas y alquileres — publicación de IVA y dólares

**Estado (02/12/2026): PUBLICADO.**
- SQL migrado en SIM WEB el 01/12 (11 tramos, 34 de 34, huella `5e512b4b…`).
- App en Producción desde `02c5c2d` (`dpl_3rewNNJ44FYixrjfq5L3ZvcgCtYL`).
- **La vuelta atrás al despliegue anterior está cerrada desde el 02/12 a las 00:08**, porque ya hay
  datos nuevos (ver [Después de publicar](#después-de-publicar-datos-reales-y-recuperación)).

El registro está en [Publicación ejecutada](#publicación-ejecutada-0102122026). Abajo quedan los
pasos tal como se prepararon. Reglas y diseño en [iva-usd.md](iva-usd.md).

## Publicación ejecutada (01–02/12/2026)

Con la autorización explícita del owner: «migración en SIM WEB y push normal a main». Horas en
Argentina; la publicación fue la noche del 01/12.

| Paso | Resultado |
|---|---|
| `origin/main` | En `64e5f98`, la base de la rama: no hizo falta integración. |
| Respaldo (22:41–22:53) | `respaldo-semanal.mjs` terminó bien. Volcado completo `SIM-volcado-2026-12-01-2241.simbak` (143 tablas, 25.271 filas, 159 migraciones), copiado a `G:\Mi unidad\SIM-respaldos\2026-12-01`. El md5 de Google es igual al local (`f4633f38…`). Restauración de prueba sin red: 143/143 tablas idénticas a Producción. |
| Precontrol (solo lectura) | Huella publicada, total 230 `3151335349ce4aad8aa471f76a1e8080`. Verificación de `64e5f98`: `25 de 25`. Control de datos guardado: 4 categorías y 15 opciones; presupuestos, operaciones, movimientos y ajustes en 0. |
| Tramos contra el candidato | `db/ventas-alquileres-iva-usd.sql` de `02c5c2d`, normalizado **solo** CRLF → LF: 73.665 bytes, md5 `43545fb023b9825318c18f90f51dc645`, sin CR sueltos. Es igual al de `7a1337b` y al árbol de trabajo. Los 11 tramos generados dieron los bytes y los md5 de la tabla del paso 2. |
| Migración (22:53:44–22:57:26) | Los 11 tramos `ventas_iva_usd_01` … `_11` por `apply_migration`, en orden y sin errores. Versiones `20261202015344` a `20261202015726`. |
| Poscontrol (solo lectura) | `RESULTADO VA-B0 \| t \| 34 de 34`. Las 7 huellas parciales iguales a la tabla del paso 3 y total 287 `5e512b4b5a4f4cd366e52926317a29d6`. Control de datos idéntico al precontrol, tabla por tabla. Vuelta atrás `t` («ningún dato nuevo»). `dpl_CtTK4fwg63CbimUE77BWGLje6ftS` (`64e5f98`) `READY`. |
| App | `git push origin ventas-iva-usd:main` a las 22:59: `64e5f98..02c5c2d`, avance rápido sin force. Deploy `dpl_3rewNNJ44FYixrjfq5L3ZvcgCtYL`, READY a las 23:01. `get_deployment("simexperience.com.ar")` devuelve ese deploy y el commit `02c5c2d`. |

**Comprobaciones sin sesión (en el dominio):**
- `GET` de `cotizacion`, `catalogo`, `ventas` y `presupuestos`, y `POST` de `cotizacion`: **401**. La
  ruta de cotización daba 404 antes del deploy.
- `/admin/ventas-alquileres` → 307 a `/admin/login`. Home en 200.
- Vercel: ningún error de ejecución en las 12 horas siguientes (consultado el 02/12).

**Comprobaciones con la sesión de administrador:** las hizo el owner en el navegador entre las 00:04
y las 00:20 del 02/12, y las dio por buenas. No hay capturas propias de esa revisión. Lo que
dejaron en la base (leído después, solo lectura) coincide:
- **Cotización real:** 4 consultas a DolarHoy guardadas en `va_cotizaciones`.
  - Fuente `dolarhoy_blue_venta` (`https://dolarhoy.com/cotizaciondolarblue`).
  - Venta $ 1.665 y compra $ 1.645.
  - Publicadas «02/12/26 12:03 AM» y «12:08 AM», y consultadas de 00:04 a 00:10.
- **Catálogo:**
  - 11 de las 15 opciones conservan su costo en pesos, sin IVA de compra, y todas siguen activas.
  - El owner pasó a dólares con IVA de compra las 4 de «Volantes/Pedales». Por ejemplo, Moza R3:
    USD 293,80 + IVA = USD 355,50.
  - Las 4 categorías no cambiaron (mismo md5).
- **Selección múltiple, IVA y venta:** el owner guardó un presupuesto con 5 líneas del catálogo (3 en
  dólares a $ 1.665) e IVA de venta, y registró la venta. También cargó un evento de alquiler. Son
  datos del owner, no de prueba; no se creó nada desde esta sesión.
- **Verificación con esos datos:** `34 de 34`, incluidas la foto del presupuesto (T23), cobrado ≤
  total (T24), las líneas en dólares (T30), el IVA (T31 y T32) y las cotizaciones (T33). En la venta:
  - el IVA es 21 % del acordado y el total cuadra;
  - el cobro de $ 3.841.750 lleva $ 666.750 de IVA (21/121 exacto);
  - el pendiente es $ 3.841.750.

**Pendiente:**
- **Bloqueo de staff en Producción:** no había sesión de staff. Lo aseguran el mismo `ADMIN_ONLY`
  del middleware, la guarda del layout y `soloAdmin` en cada API. En local está comprobado.
- **Revisión visual propia a 375 px:** no la hice; la revisión visual la hizo el owner.

**Observaciones para el owner (no son errores del módulo):**
- **IVA de compra en el presupuesto:** sus 3 líneas en dólares quedaron **sin** IVA de compra,
  aunque sus opciones del catálogo lo tienen marcado. El código copia la casilla del catálogo
  (`lineasDesdeCatalogo`) y la base guarda lo que llega, así que se desmarcó en el editor. Si
  correspondía, el costo estimado de la venta quedó $ 228.454,65 abajo. Los costos reales se
  cargan aparte.
- **Fechas de la venta:** está fechada el 02/12, pero su cobro y su costo están fechados el 06/11.
  Si la venta fue en noviembre, la fecha se corrige desde la ficha mientras siga en curso.

### Después de publicar: datos reales y recuperación

`vuelta-atras.sql` da `VUELTA ATRÁS SEGURA | f` desde el primer dato nuevo, el 02/12 a las 00:08.
Datos nuevos:
- 4 opciones en dólares con IVA de compra;
- 3 líneas en dólares;
- 1 presupuesto y 1 venta con IVA de venta y cotización.

**Ya no se vuelve al despliegue anterior** (`dpl_CtTK…`, `64e5f98`): mostraría esa venta sin su IVA
y las opciones en dólares como pesos. Ante un problema, se aplica la fila «`vuelta-atras.sql` da
`f`» de la tabla de [Recuperación](#recuperación):
- corregir hacia adelante;
- si hay que detener el módulo mientras tanto, `db/ventas-alquileres.pausa.sql`.

## Candidato

- **Código:** commit `7a1337b` de la rama `ventas-iva-usd`. Encima, el commit de este documento,
  que solo agrega documentación (el build es el mismo).
- **Sin integración necesaria:**
  - `origin/main` consultado el 01/12/2026: sigue en `64e5f98`, que es la base de la rama;
  - `git push origin ventas-iva-usd:main` avanza `main` sin merge ni reescritura.
- **Verificado desde una copia limpia del commit** (worktree aparte, sin archivos sin commitear):
  - build de producción OK (165 páginas);
  - suites puras 5/5;
  - suites de integración 5/5, incluida la regresión B0–B3;
  - prueba de migración OK, también con el checkout CRLF de Windows.
- **Configuración:** ninguna variable nueva ni cambios en Vercel o Supabase. La consulta a DolarHoy
  la hace el servidor, sin credenciales.

## Orden: el SQL antes que la app

Un push a `main` despliega Producción solo. Con el SQL nuevo, la app publicada (`64e5f98`) sigue
funcionando igual, también si la migración queda a medias en cualquier tramo: está probado. La app
nueva sin el SQL nuevo fallaría. Por eso la migración va primero y la app solo después de un
poscontrol correcto.

## Pasos

Proyecto Supabase **SIM WEB**, ref `bcmoewwhsyxsiyvroarj`; nunca SIM TURNOS.

### 0. Antes de empezar

- Autorización explícita del owner para migrar y publicar.
- **Respaldo:** Supabase Free no tiene backups. Confirmar el respaldo diario o correr el manual
  antes de migrar.
- **`origin/main` sin cambios:** tiene que seguir en `64e5f98`.
  - Si avanzó: integración aislada (rama nueva desde `origin/main` con merge de `ventas-iva-usd`);
  - repetir build, suites puras e integración y `prueba-migracion-iva-usd.mjs` sobre esa rama;
  - actualizar este documento antes de seguir.

### 1. Precontrol en Producción (solo lectura, `execute_sql`)

1. **Huella:** `db/ventas-alquileres.huella.sql` tiene que dar la publicada: total
   `3151335349ce4aad8aa471f76a1e8080`, 230 objetos. Si da otra cosa, parar.
2. **Verificación de la versión publicada:** `git show 64e5f98:db/ventas-alquileres.verificacion.sql`
   tiene que dar `25 de 25`. La del candidato (34 controles) necesita la migración.
3. **Control de datos:** correr `db/ventas-alquileres-iva-usd.datos.sql` y **guardar la salida**.
   Funciona antes y después de migrar. Da la cantidad y el md5 de cada tabla `va_*` con sus columnas
   de antes, y los importes vigentes. Una tabla sin filas da `0` y
   `d41d8cd98f00b204e9800998ecf8427e`.

### 2. Migración

Generar los tramos del archivo del commit:

```bash
node scripts/ventas-alquileres/partir-sql.mjs <carpeta> db/ventas-alquileres-iva-usd.sql ventas_iva_usd
```

Aplicar cada uno **en orden** por el MCP (`apply_migration`), con el nombre del archivo sin `.sql`.

| Tramo | Bytes | md5 (LF) | Contenido |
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

- **Archivo entero:** 73.665 bytes, md5 `43545fb023b9825318c18f90f51dc645`, con finales LF.
- **En un checkout de Windows** (`autocrlf=true`) los archivos tienen CRLF y los md5 cambian.
  - Sin los CR dan los de la tabla.
  - La huella de la base ignora los CR, así que da igual por los dos caminos.
  - Para comparar los md5 exactos, partir el contenido de git:
    `git show 7a1337b:db/ventas-alquileres-iva-usd.sql`.
- **Alternativa equivalente:** pegar el archivo entero en el SQL Editor de SIM WEB, que corre en una
  sola transacción.
- **Si un tramo falla:**
  - parar y no publicar la app;
  - la app publicada sigue funcionando con los tramos aplicados (probado tramo por tramo);
  - corregir y reaplicar desde ese tramo o el archivo entero, que es idempotente;
  - no deshacer nada.

### 3. Poscontrol (solo lectura)

1. `db/ventas-alquileres.verificacion.sql` → `RESULTADO VA-B0 | t | 34 de 34`.
2. `db/ventas-alquileres.huella.sql` → exactamente esto. Si solo difieren las partes 1 o 6 y la
   verificación da 34 de 34, comparar el detalle: pueden ser roles propios de Producción. Cualquier
   otra diferencia: no publicar la app.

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

3. **Los datos existentes conservan sus valores:**
   - `db/ventas-alquileres-iva-usd.datos.sql` da **exactamente** la salida guardada en el precontrol;
   - `db/ventas-alquileres-iva-usd.vuelta-atras.sql` da `VUELTA ATRÁS SEGURA | t | ningún dato
     nuevo`: lo existente quedó neutro (pesos, sin IVA, sin cotización);
   - la verificación (T23, T24 y T29–T33) controla la foto de cada presupuesto, cobrado ≤ total y
     la coherencia de bases, IVA, totales y cotizaciones.
4. **El despliegue anterior sigue disponible:** el que sirve `64e5f98`
   (`dpl_CtTK4fwg63CbimUE77BWGLje6ftS`) tiene que figurar `READY` en Vercel, como destino de
   *Instant Rollback*.

### 4. Publicar la app

```bash
git push origin ventas-iva-usd:main
```

Avanza `main` de `64e5f98` sin reescribir nada. Si el push es rechazado porque `main` avanzó,
volver al paso 0.

### 5. Comprobar el deploy, antes de cargar datos nuevos

- **Qué sirve el dominio:** `get_deployment("simexperience.com.ar")` tiene que devolver la punta de
  la rama. `READY` no alcanza: los alias pueden tardar.
- **Sin sesión:** `GET /api/admin/ventas-alquileres/cotizacion` → **401** (antes del deploy,
  **404**). `/admin/ventas-alquileres` → login.
- **Con el owner logueado como administrador:**
  - el catálogo muestra el dólar de DolarHoy con fuente y fechas. Eso guarda una fila en
    `va_cotizaciones`, que no afecta la vuelta atrás;
  - las ventas existentes muestran los mismos importes;
  - staff sigue sin acceso.
- **Punto de control:** antes del primer producto en dólares, con IVA o de la primera venta con
  IVA, correr otra vez `vuelta-atras.sql`. Tiene que dar `t`: hasta acá, volver al despliegue
  anterior es seguro. **Con el primer dato nuevo, esa vuelta atrás se cierra.**

## Recuperación

Regla: **no se borran ni se revierten datos para que encajen en la app anterior.** Detalle y
pruebas en [iva-usd.md](iva-usd.md), «Recuperación ante un problema de publicación».

| Situación | Qué hacer |
|---|---|
| Falla un tramo | No publicar la app. La publicada sigue andando. Corregir y reaplicar desde ese tramo (idempotente). |
| Poscontrol distinto de lo esperado | No publicar la app. Revisar la diferencia; la app publicada convive con el SQL. |
| Problema después del deploy y `vuelta-atras.sql` da `t` | *Instant Rollback* al despliegue anterior. La base queda como está. Corregir y volver a publicar. |
| Problema después del deploy y `vuelta-atras.sql` da `f` | No volver a la app anterior: corregir hacia adelante (commit nuevo; si hace falta SQL, una migración incremental). Si mientras tanto hay que detener el módulo: `db/ventas-alquileres.pausa.sql` (solo permisos; el módulo da error en lugar de cifras y nada se guarda). Al corregir: `db/ventas-alquileres.reanudar.sql`, huella de la tabla y 34 de 34. |
| Problema fuera del módulo con datos nuevos (hay que volver el sitio entero) | Primero la pausa del módulo; después el rollback del sitio. Al corregir, publicar la app nueva y reanudar. |

Nunca: borrar columnas o tablas `va_*`, borrar cotizaciones usadas, quitar el IVA o pasar a pesos
ventas o presupuestos guardados, ni reaplicar `db/ventas-alquileres.sql` sobre lo migrado para
«volver».
