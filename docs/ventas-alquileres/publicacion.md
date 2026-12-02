# Ventas y alquileres — publicación

**Estado (01/12/2026): PUBLICADO.** SQL migrado en SIM WEB y app en Producción desde `92417d5`
(`dpl_FjxjUYuDNLsYpwEz2mVvSjDkwYfz`). El registro está en
[Publicación ejecutada](#publicación-ejecutada-01122026). Abajo quedan los pasos tal como se
prepararon.

## Publicación ejecutada (01/12/2026)

Con la autorización explícita del owner. Horas en Argentina.

| Paso | Resultado |
|---|---|
| `origin/main` | En `765b616`, contenido en la integración (`92417d5`): no hubo que rehacerla. |
| Respaldo (00:14–00:38) | `respaldo-semanal.mjs` terminó en `OK: respaldo semanal completo`: volcado completo `SIM-volcado-2026-12-01.simbak` (136 tablas, 25.191 filas, 148 migraciones), copia en `G:\Mi unidad\SIM-respaldos\2026-12-01` con el md5 de Google igual al local y restauración de prueba sin red (136/136 tablas idénticas a Producción). |
| Precontrol | Las 7 partes en 0, total `a0d854f5f6075c743f8a4cc76109b28e`; ningún objeto `va_*` en ningún esquema. Repetido justo antes de aplicar: 0. |
| Migración | Los 11 tramos (`ventas_alquileres_01` … `_11`) por `apply_migration`, en orden y sin errores. Cada tramo era idéntico al validado en local; el archivo tenía md5 `a07a65bc00e44cf63be7942bc994039f`. Migraciones registradas: de 148 a 159. |
| Verificación | `RESULTADO VA-B0 \| t \| 25 de 25` (T23 0 presupuestos, T24 0 operaciones, T25 0 correcciones). |
| Huella | Las 7 partes iguales a la tabla del paso 3 y total 230 `3151335349ce4aad8aa471f76a1e8080`. |
| App | `git push origin integracion/ventas-alquileres:main` a las 00:43: `765b616..92417d5`, avance rápido sin force. Deploy `dpl_FjxjUYuDNLsYpwEz2mVvSjDkwYfz`, READY a las 00:44. `get_deployment("simexperience.com.ar")` devuelve ese deploy y el commit `92417d5`. |

**Comprobaciones en el dominio (solo lectura, sin crear datos):**
- Sin sesión, las 10 páginas del módulo (listados, `nuevo` y fichas) redirigen (307) a
  `/admin/login`.
- Sin sesión, las 6 lecturas de la API (`GET`) y las 10 escrituras (`POST`/`PUT` sin cuerpo) dan
  **401** `{"error":"No autenticado"}`. Con una cookie inventada, lo mismo. Antes del deploy, la API
  daba 404.
- Home, `/admin/login` y `/reservas` siguen en 200.
- Con la sesión de administrador del owner, en el navegador:
  - «Ventas y alquileres» aparece en el menú, y `/admin/ventas-alquileres` lleva a Ventas;
  - navegación por clics entre Ventas, Presupuestos, Catálogo y Alquileres, ida y vuelta;
  - Ventas (0), Presupuestos («0 presupuestos»), Catálogo («Todavía no hay categorías») y Eventos de
    alquiler (0, $ 0) cargan, y `GET` de `ventas`, `presupuestos`, `catalogo` y `alquileres` dan 200;
  - sin errores en la consola; solo lecturas (no se tocó ningún botón de crear ni de guardar).
- Las 7 tablas `va_*` quedaron con 0 filas después de las comprobaciones.
- **Pendiente:** el bloqueo de staff en Producción, porque no había sesión de staff. En local está
  comprobado (las páginas redirigen a `/admin/calendario` y las APIs dan 403); en Producción lo
  aseguran el mismo `ADMIN_ONLY` del middleware, la guarda del layout y `soloAdmin` en cada API.

**Sin cambios en esta publicación (siguen como estaban):**
- `crmAuth.test` falla también en `origin/main` sin el módulo.
- `eslint` del repo: 10 errores y 13 avisos en archivos ajenos.
- El aviso de cookies tapa las barras fijas hasta responderlo.

## Qué se publica

| Pieza | Dónde |
|---|---|
| Esquema, cálculo y RPC (`va_*`) | `db/ventas-alquileres.sql` |
| App: panel, APIs, menú y middleware | Rama `integracion/ventas-alquileres` = `ventas-alquileres` + `origin/main` (`765b616`, sesión v2) |
| Controles de solo lectura | `db/ventas-alquileres.verificacion.sql` y `db/ventas-alquileres.huella.sql` |

**Configuración:** no hace falta ninguna variable nueva ni cambios en Vercel o Supabase.
- El acceso solo de administrador está en el código: `ADMIN_ONLY` en `middleware.ts`, la guarda del
  layout y `requireAdmin` en cada API.
- Usa las variables que ya existen: `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
  `ADMIN_SESSION_SECRET` y las contraseñas de los roles.
- No hay flag: al desplegar, el módulo queda visible para el administrador, vacío.

## Orden: la migración ANTES que la app

Un push a `main` despliega Producción solo. Si la app sale antes que el SQL, las pantallas del
módulo dan error (las tablas no existen). El SQL antes que la app es inofensivo: nadie lo usa hasta
el deploy.

## Pasos

Proyecto Supabase **SIM WEB**, ref `bcmoewwhsyxsiyvroarj`. Confirmarlo por el host de
`NEXT_PUBLIC_SUPABASE_URL`; nunca SIM TURNOS.

### 0. Antes de empezar

- Autorización explícita del owner para migrar y publicar.
- **Respaldo:** Supabase Free no tiene backups. Confirmar el respaldo diario de las 23:30 o correr el
  semanal manual antes de migrar. La migración solo agrega objetos `va_*`, pero es la red de
  seguridad.
- **`origin/main` sin cambios:** tiene que seguir en `765b616`. Si avanzó, rehacer la integración
  (merge de `origin/main` en `integracion/ventas-alquileres`) y volver a verificar.

### 1. Precontrol en Producción (solo lectura)

Por el MCP (`execute_sql`), el texto de `db/ventas-alquileres.huella.sql`.

- **Esperado:** todas las partes con **cantidad 0** y total `0`, es decir, no existe ningún objeto
  `va_*`.
- Si algo da distinto de 0, parar: hay restos de un intento anterior y hay que revisarlos antes de
  seguir.

### 2. Migración

Generar los tramos, todos desde el mismo archivo:

```bash
node scripts/ventas-alquileres/partir-sql.mjs <carpeta>
```

Imprime 11 tramos (`ventas_alquileres_01.sql` … `_11.sql`) y comprueba que, unidos, son el archivo
exacto.

Aplicar cada uno **en orden** por el MCP (`apply_migration`), con el nombre del archivo sin `.sql`:

| Tramo | Contenido |
|---|---|
| `ventas_alquileres_01` | encabezado y 1. Tablas (7, con índices) |
| `ventas_alquileres_02` | 2. Lectura estricta de datos (internas) |
| `ventas_alquileres_03` | 3. Cálculo |
| `ventas_alquileres_04` | 4. Integridad (triggers) |
| `ventas_alquileres_05` | 5. RPC: catálogo |
| `ventas_alquileres_06` | 6. RPC: presupuestos |
| `ventas_alquileres_07` | 7. RPC: venta |
| `ventas_alquileres_08` | 8. RPC: evento de alquiler |
| `ventas_alquileres_09` | 9. RPC: gestión de una operación |
| `ventas_alquileres_10` | 10. RPC: ingresos y costos (con la corrección) |
| `ventas_alquileres_11` | 11. Permisos (RLS, revoke y grant) |

Alternativa equivalente: pegar `db/ventas-alquileres.sql` entero en el SQL Editor de SIM WEB; corre
en una sola transacción.

- **Idempotente:** `create … if not exists`, `create or replace` y `drop trigger if exists`. Si un
  tramo falla, se corrige y se reaplica desde ese tramo; los anteriores no estorban.
- **Mensualidades:** este archivo no depende de ningún otro de `db/`. No hay que reaplicar la cadena
  (evita el problema conocido de M8C.1: `docs/pruebas-entorno-aislado.md`).

### 3. Poscontrol (solo lectura)

**a. Verificación:** `db/ventas-alquileres.verificacion.sql` tiene que terminar en:

```
RESULTADO VA-B0 | t | 25 de 25
```

Con la base recién migrada, T23 da `0 presupuestos`, T24 `0 operaciones` y T25 `0 correcciones`.

**b. Huella:** `db/ventas-alquileres.huella.sql` tiene que dar exactamente esto. Son los valores de
la base local migrada desde el estado previo, iguales aplicando el archivo entero o los 11 tramos y
estables al reaplicar:

| Parte | Cantidad | Huella |
|---|---:|---|
| 1 funciones | 30 | `49c3dc7d6619979d0c8975ff71fa4b82` |
| 2 columnas | 86 | `3e59e1d19b09523e08b059f4b61c069d` |
| 3 restricciones | 80 | `cea01394aa6bf4e103f577f3aa43fde1` |
| 4 índices | 19 | `1ad340c6e996fd7dba90634f1637365f` |
| 5 triggers | 8 | `99597920ff6432f17d4fcd7d4482fac6` |
| 6 tablas (RLS y permisos) | 7 | `8cceea4159c5dc3ef2bc5476eb5a0398` |
| 7 policies | 0 | `d41d8cd98f00b204e9800998ecf8427e` |
| **total** | **230** | `3151335349ce4aad8aa471f76a1e8080` |

- La huella ignora los CR y el rol que otorgó cada permiso.
- **Si difieren solo las partes 1 o 6** (permisos) y la verificación da 25 de 25, la diferencia
  está en roles propios de Producción y no en lo del módulo. Comparar el detalle antes de seguir.
  La verificación ya controla, rol por rol, que nadie más que `service_role` ejecute las RPC ni lea
  las tablas.
- **Cualquier otra diferencia:** no publicar la app.

### 4. Publicar la app

Desde la rama integrada:

```bash
git push origin integracion/ventas-alquileres:main
```

Avanza `main` de `765b616` a la integración sin reescribir nada. Si el push es rechazado porque
`main` avanzó, volver al paso 0.

### 5. Comprobar el deploy

- **Qué está sirviendo el dominio:** `get_deployment("simexperience.com.ar")` tiene que devolver el
  commit de la integración. `READY` no alcanza: los alias pueden tardar.
- **Sin sesión:**
  - `GET https://simexperience.com.ar/api/admin/ventas-alquileres/ventas` → **401** (antes del
    deploy, 404);
  - `/admin/ventas-alquileres` → redirige a `/admin/login`.
- **Con el owner logueado como administrador:**
  - «Ventas y alquileres» en el menú, Ventas vacío y navegación por las cuatro secciones;
  - staff no ve el menú y, si entra por la URL, termina en el calendario.
- Después, cargar el catálogo real y probar un presupuesto (se puede descartar).

## Volver a la versión anterior conservando los datos

> **Desde el 02/12/2026 esta sección no aplica tal cual.** Con IVA y dólares publicados y con datos
> nuevos, el deployment anterior de Producción (`64e5f98`) mostraría mal esos datos. No se vuelve a
> él ni a `92417d5`. Ante un problema: corregir hacia adelante o pausar el módulo con
> `db/ventas-alquileres.pausa.sql`, según la «Recuperación» de
> [publicacion-iva-usd.md](publicacion-iva-usd.md#recuperación).

**App:**
- En Vercel, *Instant Rollback* al deployment anterior de Producción;
- o `git revert -m 1 <commit de la integración>` y push a `main`.

La app anterior no conoce el módulo: no tiene rutas, menú ni consultas `va_*`.

**Base: no hacer nada.**
- Las tablas `va_*` quedan con sus datos, sin claves foráneas hacia ni desde otros módulos.
- Las lee solo `service_role` y sus RPC solo las ejecuta `service_role`, así que no interfieren con
  nada.
- **No borrar las tablas:** se perderían los datos cargados.

**Volver a publicar:** redeploy del mismo commit. El SQL no hace falta otra vez; si se reaplica, es
idempotente y no toca los datos.

**Frenar escrituras sin redeploy (opcional, reversible):** revocar `execute` a `service_role` sobre
las 9 RPC (`va_catalogo_gestionar`, `va_presupuesto_guardar`, `va_presupuesto_estado`,
`va_venta_registrar`, `va_alquiler_crear`, `va_operacion_gestionar`, `va_movimiento_registrar`,
`va_movimiento_anular`, `va_movimiento_corregir`). La app sigue leyendo y las escrituras dan error;
se revierte con el `grant` que está al final de `db/ventas-alquileres.sql`.

## Validación hecha (01/12/2026, base local)

- **Estado previo:** la base local con todo el esquema y sin ningún objeto `va_*`. Huella del módulo
  en 0 y huella del esquema ajeno registrada.
- **Migración:**
  - los 11 tramos, uno por transacción, sin errores;
  - verificación 25 de 25 y huella `3151335…`;
  - el archivo entero en una transacción, desde el estado previo, dio la misma huella;
  - reaplicado encima, también la misma.
- **Esquema ajeno** (funciones, columnas, restricciones, índices, triggers, policies y permisos de
  todo lo que no es `va_*`): idéntico antes y después.
- **Pruebas sobre esa base:** las integraciones de B0, B1, B2 y B3 pasan y dejan las tablas vacías.
- **Rama integrada (`integracion/ventas-alquileres`):**
  - tipos limpios;
  - pruebas puras de B0–B3 y de la sesión v2 (`adminSession.test`) en verde;
  - las 4 integraciones del módulo en verde y build de producción correcto.
  - `crmAuth.test` falla igual en `origin/main` sin el módulo: es un control de texto que la sesión
    v2 dejó desactualizado (ver el informe de B4).

## Revisión final, build y QA (B4)

**Correcciones** (solo problemas concretos; sin funciones nuevas):
- `010941f`: la navegación del módulo ya no tiene la rama «próximamente», porque las cuatro
  secciones están disponibles. Se actualizaron comentarios y la guía de B1, que decían «llega en
  B3».
- `6b7f76f`: a 375 px, en las filas de cobros y costos, el importe y «Corregir»/«Anular» aplastaban
  el concepto (se partía letra a letra). Ahora bajan a otra línea; en escritorio sigue en una.

**Revisión del diff** (`a6fae12..HEAD`):
- Fuera de `ventas-alquileres`/`ventasAlquileres*` solo cambian `middleware.ts` (`ADMIN_ONLY`), el
  menú (`AdminSidebar`, solo admin), `db/orden.txt` (13m) y la nota de M8C.1 en
  `docs/pruebas-entorno-aislado.md`.
- Acceso exclusivo de administrador: middleware, layout y `soloAdmin` primero en las 11 rutas.
- Independencia de Finanzas: ni imports ni tablas ajenas; el SQL solo nombra `va_*`.
- Precios, márgenes, copias guardadas y resultado final/provisional, con una sola definición en
  `lib/ventasAlquileres.ts` y `vistaEsperado`.

**Build de producción:**
- Con `scripts/pruebas/next-local.mjs build`: es `next build` contra la base local, sin cargar
  `.env.local`. Resultado OK con **Next 16.4.5**. Las 10 páginas y las 11 APIs del módulo son
  dinámicas.
- El primer intento falló por un `node_modules` local atrasado (Next 16.4.3, cuando `package.json`
  y el lock piden 16.4.5). `npm install` lo sincronizó, sin tocar `package.json` ni el lock.
- El único aviso es anterior: la convención `middleware` está en desuso a favor de `proxy`.

**Otras comprobaciones:**
- `tsc --noEmit`: limpio.
- `eslint` de todo el repo: 10 errores y 13 avisos, todos en archivos que la rama no toca
  (campeonatos, métricas, turnero, login, alquiler público, navbar, etc.). Los del módulo, limpios.

**QA en el build:**
- Escritorio:
  - navegación por clics entre Ventas, Presupuestos, Catálogo y Alquileres;
  - fichas de venta y evento, panel de venta y barras fijas.
- 375 px:
  - «Crear evento», con un clic real en la barra fija, creó el evento;
  - «Guardar borrador», «Guardar cambios»/«Descartar cambios», el pie del panel de venta y el del
    formulario de cobro: alcanzables y sin desborde.
  - En el build no existe el indicador de Next que tapaba esas barras en desarrollo.
- Staff en el navegador (sesión local de staff): las cinco páginas del módulo redirigen a
  `/admin/calendario`, el menú no muestra «Ventas y alquileres» y las APIs dan 403.

**Observación, no corregida:** el aviso de cookies del sitio (`z-[90]`, fijo abajo) tapa los botones
de las barras fijas (`z-40`) hasta que se acepta o se rechaza. Pasa una sola vez por navegador y es
del sitio entero, no del módulo. Con el aviso respondido, todo queda accesible.
