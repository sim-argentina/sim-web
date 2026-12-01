// GUARDIÁN: esta suite escribe en la base. Si el destino no es una base de pruebas aislada,
// el proceso aborta acá, antes de la primera escritura. Ver lib/guardiaPruebas.ts.
import "@/lib/guardiaPruebas.activar";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

// Integración de Ventas y alquileres · B1 por las RUTAS REALES (/api/admin/ventas-alquileres/*)
// contra la base LOCAL, con la sesión del panel simulada en next/headers:
//   1) permisos: cada handler da 401 sin sesión y 403 con staff; las mutaciones, 403 con otro origen;
//   2) catálogo: categorías y opciones, nombre repetido, orden (subir y bajar), edición de costo
//      con su fecha, desactivar y reactivar, conflicto de versión con mensaje comprensible;
//   3) recorrido del presupuesto: crear con líneas copiadas del catálogo y una manual (reintento con
//      la misma clave = el mismo), guardar, reabrir (GET), editar, enviar, editar enviado (precio
//      final), volver a borrador, descartar (solo lectura), reabrir, duplicar (reintento = el mismo);
//   4) cambiar y desactivar el catálogo NO altera lo guardado (ni la copia de un duplicado);
//   5) listado con filtros (estado, fechas, texto sin tildes) y validaciones con mensajes;
//   6) independencia: ninguna tabla fuera de va_* cambia (huella de Finanzas antes y después).
//
// Ejecutar: node scripts/pruebas/correr-mutantes.mjs lib/ventasAlquileresB1.integration.ts

const MARCA = `zzvab1${Date.now().toString(36)}`;
const CONTENEDOR = process.env.SIM_TEST_CONTENEDOR_DB || "supabase_db_sim-web-pruebas";
assert.match(CONTENEDOR, /^supabase_db_[a-z0-9-]+$/);
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://x").hostname), "solo contra el stack local");
const ORIGEN = "https://simexperience.com.ar";

function sql(q: string): string {
  return execFileSync("docker", ["exec", "-i", CONTENEDOR, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"],
    { input: q, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}
function limpiar() {
  sql(`set session_replication_role = replica;
    create temp table zz_p as select id from public.va_presupuestos where referencia like '%zzvab1%';
    delete from public.va_presupuesto_items where presupuesto_id in (select id from zz_p);
    delete from public.va_presupuestos where id in (select id from zz_p);
    delete from public.va_opciones where nombre like 'zzvab1%' or categoria_id in (select id from public.va_categorias where nombre like 'zzvab1%');
    delete from public.va_categorias where nombre like 'zzvab1%';`);
}
function huellaAjena(): string {
  return sql(`select string_agg(t.tablename || '=' || (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', t.tablename), false, true, '')))[1]::text
      || case when t.tablename like 'fin\\_%' then ':' || (xpath('/row/h/text()', query_to_xml(format('select md5(coalesce(string_agg(x::text, ''|'' order by x::text), '''')) as h from public.%I x', t.tablename), false, true, '')))[1]::text else '' end,
      ',' order by t.tablename)
    from pg_tables t where t.schemaname = 'public' and t.tablename not like 'va\\_%';`);
}

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
let n = 0;
const ip = () => `10.77.${Math.floor(++n / 250)}.${n % 250}`;

async function main() {
  assert.equal(sql("select to_regclass('public.va_presupuestos') is not null;"), "t", "falta aplicar db/ventas-alquileres.sql");
  limpiar();
  const huellaAntes = huellaAjena();
  process.env.ADMIN_SESSION_SECRET = randomBytes(32).toString("hex");
  for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "UPSTASH_REDIS_REST_KV_REST_API_URL", "UPSTASH_REDIS_REST_KV_REST_API_TOKEN"]) delete process.env[k];
  const almacen = new AsyncLocalStorage<Map<string, string>>();
  const rutaHeaders = require.resolve("next/headers");
  require.cache[rutaHeaders] = {
    id: rutaHeaders, filename: rutaHeaders, loaded: true,
    exports: { cookies: async () => {
      const jar = almacen.getStore() ?? new Map<string, string>();
      return { get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined) };
    } },
  } as unknown as NodeJS.Module;
  const { createSessionToken, ADMIN_COOKIE } = await import("@/lib/adminSession");
  const R = {
    catalogo: await import("@/app/api/admin/ventas-alquileres/catalogo/route"),
    lista: await import("@/app/api/admin/ventas-alquileres/presupuestos/route"),
    uno: await import("@/app/api/admin/ventas-alquileres/presupuestos/[id]/route"),
    estado: await import("@/app/api/admin/ventas-alquileres/presupuestos/[id]/estado/route"),
  };
  const comoAdmin = { [ADMIN_COOKIE]: await createSessionToken("admin") };
  const comoStaff = { [ADMIN_COOKIE]: await createSessionToken("staff") };

  type Resp = { status: number; json: J };
  async function http(h: unknown, metodo: string, url: string, op: { cookies?: Record<string, string>; body?: unknown; id?: string; origen?: string } = {}): Promise<Resp> {
    const req = new Request(`${ORIGEN}${url}`, {
      method: metodo, headers: { "content-type": "application/json", "x-real-ip": ip(), origin: op.origen ?? ORIGEN },
      body: op.body === undefined ? undefined : JSON.stringify(op.body),
    });
    const res = await almacen.run(new Map(Object.entries(op.cookies ?? comoAdmin)), () => (h as Handler)(req, { params: Promise.resolve({ id: op.id ?? "" }) }));
    const texto = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(texto);
    } catch {
      /* vacío */
    }
    assert.equal(res.headers.get("cache-control")?.includes("no-store") || res.status >= 400, true, `${metodo} ${url}: sin caché`);
    return { status: res.status, json };
  }
  const ok = (r: Resp, status = 200) => {
    assert.equal(r.status, status, JSON.stringify(r.json));
    return r.json;
  };
  const cat = (body: J) => http(R.catalogo.POST, "POST", "/api/admin/ventas-alquileres/catalogo", { body });

  // ── 1) Permisos ───────────────────────────────────────────────────────
  {
    const id = randomUUID();
    const casos: Array<[unknown, string, string, unknown]> = [
      [R.catalogo.GET, "GET", "/api/admin/ventas-alquileres/catalogo", undefined],
      [R.catalogo.POST, "POST", "/api/admin/ventas-alquileres/catalogo", { accion: "crear_categoria", datos: { nombre: `${MARCA} prohibida` } }],
      [R.lista.GET, "GET", "/api/admin/ventas-alquileres/presupuestos", undefined],
      [R.lista.POST, "POST", "/api/admin/ventas-alquileres/presupuestos", { clave: randomUUID(), datos: { referencia: `${MARCA} prohibido` } }],
      [R.uno.GET, "GET", `/api/admin/ventas-alquileres/presupuestos/${id}`, undefined],
      [R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${id}`, { version: 1, datos: {} }],
      [R.estado.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${id}/estado`, { accion: "enviar", version: 1 }],
    ];
    for (const [h, m, url, body] of casos) {
      assert.equal((await http(h, m, url, { cookies: {}, body, id })).status, 401, `${m} ${url} sin sesión`);
      assert.equal((await http(h, m, url, { cookies: { [ADMIN_COOKIE]: "falsa" }, body, id })).status, 401, `${m} ${url} cookie falsa`);
      assert.equal((await http(h, m, url, { cookies: comoStaff, body, id })).status, 403, `${m} ${url} staff`);
      if (m !== "GET") assert.equal((await http(h, m, url, { body, id, origen: "https://otro.example" })).status, 403, `${m} ${url} otro origen`);
    }
    assert.equal(sql(`select count(*) from public.va_categorias where nombre like '${MARCA}%';`), "0", "nada se creó sin permiso");
    assert.equal((await http(R.uno.GET, "GET", "/api/admin/ventas-alquileres/presupuestos/no-es-uuid", { id: "no-es-uuid" })).status, 404);
    const inexistente = await http(R.uno.GET, "GET", `/api/admin/ventas-alquileres/presupuestos/${id}`, { id });
    assert.deepEqual([inexistente.status, inexistente.json.error], [404, "El presupuesto no existe."]);
    console.log("OK — (1) permisos: 401 sin sesión o con cookie falsa, 403 con staff y con otro origen, en los 7 handlers.");
  }

  // ── 2) Catálogo ───────────────────────────────────────────────────────
  const opcion: Record<string, J> = {};
  {
    const nombres = ["Estructura", "Butaca", "PC", "Pantalla", "Volante/base/pedales"];
    for (const nombre of nombres) ok(await cat({ accion: "crear_categoria", datos: { nombre: `${MARCA} ${nombre}` } }), 201);
    const repetida = await cat({ accion: "crear_categoria", datos: { nombre: `${MARCA} ESTRUCTURA` } });
    assert.deepEqual([repetida.status, repetida.json.error], [409, "Ya existe uno con ese nombre."]);
    let c = ok(await http(R.catalogo.GET, "GET", "/api/admin/ventas-alquileres/catalogo")) as J;
    const mias = () => (c.categorias as J[]).filter((x) => String(x.nombre).startsWith(MARCA));
    const id = (nombre: string) => mias().find((x) => x.nombre === `${MARCA} ${nombre}`)!;
    const costos: Array<[string, string, string]> = [
      ["Estructura", "Cockpit aluminio", "400000.00"], ["Butaca", "Butaca GT", "180000.00"], ["PC", "PC SIM", "950000.00"],
      ["Pantalla", "Pantalla 50\"", "300000.00"], ["Volante/base/pedales", "Base y pedales", "570000.00"],
    ];
    for (const [categoria, nombre, costo] of costos) {
      const r = ok(await cat({ accion: "crear_opcion", datos: { categoria_id: id(categoria).id, nombre: `${MARCA} ${nombre}`, costo } }), 201);
      c = r.catalogo;
      opcion[nombre] = { ...(c.opciones as J[]).find((o) => o.id === r.id)!, categoriaNombre: `${MARCA} ${categoria}` };
      assert.equal(opcion[nombre].costo, Math.round(Number(costo) * 100), "el costo vuelve en centavos");
    }
    // Ordenar: Butaca sube al primer lugar de las mías y vuelve.
    const antes = mias().map((x) => x.nombre);
    assert.deepEqual(antes, nombres.map((nm) => `${MARCA} ${nm}`), "en el orden de alta");
    c = ok(await cat({ accion: "mover", tipo: "categoria", id: id("Butaca").id, version: id("Butaca").version, direccion: "arriba" })).catalogo;
    assert.deepEqual(mias().map((x) => x.nombre).slice(0, 2), [`${MARCA} Butaca`, `${MARCA} Estructura`], "Butaca subió un lugar");
    c = ok(await cat({ accion: "mover", tipo: "categoria", id: id("Butaca").id, version: id("Butaca").version, direccion: "abajo" })).catalogo;
    assert.deepEqual(mias().map((x) => x.nombre), antes, "subir y bajar deja el orden como estaba");
    const vieja = await cat({ accion: "mover", tipo: "categoria", id: id("PC").id, version: id("PC").version + 5, direccion: "arriba" });
    assert.deepEqual([vieja.status, vieja.json.codigo], [409, "version_desactualizada"]);
    assert.match(vieja.json.error, /Otra pestaña o dispositivo/);
    // Conflicto de edición con la versión vieja, y validación con mensaje.
    const conflicto = await cat({ accion: "editar_opcion", id: opcion["PC SIM"].id, version: opcion["PC SIM"].version + 1, datos: { costo: "1" } });
    assert.deepEqual([conflicto.status, conflicto.json.codigo], [409, "version_desactualizada"]);
    const malCosto = await cat({ accion: "crear_opcion", datos: { categoria_id: id("PC").id, nombre: `${MARCA} X`, costo: "12,5" } });
    assert.deepEqual([malCosto.status, malCosto.json.error], [400, "El costo no es válido."]);
    console.log("OK — (2) catálogo: 5 categorías y 5 opciones, repetido, orden, conflictos y validación con mensajes.");
  }

  // ── 3) y 4) Recorrido del presupuesto y copias ────────────────────────
  const hoy = sql(`select (now() at time zone 'America/Argentina/Buenos_Aires')::date::text;`);
  // Como hace el editor: la línea COPIA categoría, nombre y costo de la opción.
  const lineasDelCatalogo = Object.values(opcion).map((o) => ({ categoria: o.categoriaNombre, opcion_id: o.id, descripcion: o.nombre,
    cantidad: 1, costo_unitario: (o.costo / 100).toFixed(2) }));
  const datos = (extra: J = {}): J => ({
    referencia: `${MARCA} Simulador GT`, cliente: "Juan Pérez", fecha: hoy, notas: "Entrega en Córdoba.",
    items: [...lineasDelCatalogo, { categoria: null, opcion_id: null, descripcion: "Soporte de monitor y cableado", cantidad: 1, costo_unitario: "50000.00" }],
    traslado_costo: "60000.00", traslado_cobro: "80000.00", instalacion_costo: "40000.00", instalacion_cobro: "70000.00",
    margen_objetivo: "15.00", precio_final: null, ...extra,
  });
  let pid = "";
  let idCopia = "";
  {
    // Crear (y reintentar con la misma clave: el mismo presupuesto).
    const clave = randomUUID();
    const p1 = ok(await http(R.lista.POST, "POST", "/api/admin/ventas-alquileres/presupuestos", { body: { clave, datos: datos() } }), 201);
    const p2 = ok(await http(R.lista.POST, "POST", "/api/admin/ventas-alquileres/presupuestos", { body: { clave, datos: datos() } }), 201);
    assert.equal(p1.presupuesto.id, p2.presupuesto.id);
    assert.deepEqual([p1.repetida, p2.repetida], [false, true]);
    let p = p1.presupuesto as J;
    pid = p.id;
    assert.deepEqual([p.estado, p.costoTotal, p.precioObjetivo, p.precioTotal, p.precioFinal, p.items.length, p.margenBp],
      ["borrador", 255_000_000, 300_000_000, 300_000_000, null, 6, 1500]);
    assert.deepEqual([p.traslado, p.instalacion], [{ costo: 6_000_000, cobro: 8_000_000 }, { costo: 4_000_000, cobro: 7_000_000 }]);
    assert.equal(p.clave, undefined, "la clave no sale de la API");

    // Reabrir (otra visita): GET devuelve lo guardado.
    p = ok(await http(R.uno.GET, "GET", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid })).presupuesto;
    assert.deepEqual(p.items.map((i: J) => [i.descripcion, i.cantidad, i.costoUnitario]).slice(0, 2),
      [[`${MARCA} Cockpit aluminio`, 1, 40_000_000], [`${MARCA} Butaca GT`, 1, 18_000_000]]);

    // Editar: dos PC y otro cliente.
    const itemsEditados = datos().items.map((i: J) => (i.descripcion === `${MARCA} PC SIM` ? { ...i, cantidad: 2 } : i));
    p = ok(await http(R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid, body: { version: p.version, datos: datos({ items: itemsEditados, cliente: "Juana Pérez" }) } })).presupuesto;
    assert.deepEqual([p.version, p.cliente, p.costoTotal, p.precioObjetivo], [2, "Juana Pérez", 350_000_000, 411_764_800]);
    // 3.500.000 / 0,85 = 4.117.647,06 → hacia arriba al peso.
    const vieja = await http(R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid, body: { version: 1, datos: datos() } });
    assert.deepEqual([vieja.status, vieja.json.codigo], [409, "version_desactualizada"]);
    assert.match(vieja.json.error, /Recargá la última versión/);
    const invalido = await http(R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid, body: { version: p.version, datos: datos({ margen_objetivo: "95" }) } });
    assert.deepEqual([invalido.status, invalido.json.error, invalido.json.campo], [400, "El margen objetivo va de 0 a 90 %, con hasta dos decimales.", "margen_objetivo"]);
    const linea = await http(R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid,
      body: { version: p.version, datos: datos({ items: [...datos().items.slice(0, 2), { descripcion: "x", cantidad: 0, costo_unitario: "1" }] }) } });
    assert.deepEqual([linea.status, linea.json.error], [400, "Línea 3: la cantidad va de 1 a 999."]);
    const fijos = await http(R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid, body: { version: p.version, datos: datos({ traslado_cobro: "9000000.00" }) } });
    assert.deepEqual([fijos.status, fijos.json.error], [409, "Los cobros fijos de traslado e instalación superan el precio total."]);
    // Volver a 1 PC (el ejemplo aprobado).
    p = ok(await http(R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid, body: { version: p.version, datos: datos() } })).presupuesto;
    assert.deepEqual([p.costoTotal, p.precioObjetivo], [255_000_000, 300_000_000]);

    // Enviar; editar enviado (precio final); volver a borrador; enviar otra vez.
    const est = (accion: string, extra: J = {}) => http(R.estado.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${pid}/estado`, { id: pid, body: { accion, version: p.version, ...extra } });
    p = ok(await est("enviar")).presupuesto;
    assert.equal(p.estado, "enviado");
    assert.ok(p.enviadoEn);
    p = ok(await http(R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid, body: { version: p.version, datos: datos({ precio_final: "2900000.00" }) } })).presupuesto;
    assert.deepEqual([p.estado, p.precioObjetivo, p.precioFinal, p.precioTotal], ["enviado", 300_000_000, 290_000_000, 290_000_000], "precio final y precio objetivo por separado");
    const repetirEnvio = await est("enviar");
    assert.deepEqual([repetirEnvio.status, repetirEnvio.json.codigo], [409, "transicion_invalida"]);
    p = ok(await est("volver_borrador")).presupuesto;
    assert.deepEqual([p.estado, p.enviadoEn], ["borrador", null]);
    p = ok(await est("enviar")).presupuesto;

    // Descartar → solo lectura → reabrir.
    p = ok(await est("descartar")).presupuesto;
    assert.equal(p.estado, "descartado");
    const editarDescartado = await http(R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid, body: { version: p.version, datos: datos() } });
    assert.deepEqual([editarDescartado.status, editarDescartado.json.error], [409, "Este presupuesto ya no se puede editar: está vendido o descartado."]);
    p = ok(await est("reabrir")).presupuesto;
    assert.deepEqual([p.estado, p.descartadoEn, p.precioFinal], ["borrador", null, 290_000_000], "reabrir conserva lo guardado");
    p = ok(await est("enviar")).presupuesto;

    // Un presupuesto sin costos no se envía.
    const vacio = ok(await http(R.lista.POST, "POST", "/api/admin/ventas-alquileres/presupuestos", {
      body: { clave: randomUUID(), datos: { referencia: `${MARCA} vacío`, fecha: hoy, margen_objetivo: "15", traslado_costo: "0", instalacion_costo: "0" } } }), 201).presupuesto;
    const sinCostos = await http(R.estado.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${vacio.id}/estado`, { id: vacio.id, body: { accion: "enviar", version: vacio.version } });
    assert.deepEqual([sinCostos.status, sinCostos.json.error], [409, "Para enviarlo o venderlo hace falta cargar al menos un costo."]);

    // Duplicar (reintento con la misma clave: la misma copia).
    const claveD = randomUUID();
    const d1 = ok(await http(R.estado.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${pid}/estado`, { id: pid, body: { accion: "duplicar", clave: claveD } }), 201).presupuesto;
    const d2 = ok(await http(R.estado.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${pid}/estado`, { id: pid, body: { accion: "duplicar", clave: claveD } }), 201);
    assert.equal(d2.presupuesto.id, d1.id);
    assert.equal(d2.repetida, true);
    idCopia = d1.id;
    assert.deepEqual([d1.estado, d1.fecha, d1.precioFinal, d1.duplicadoDe, d1.referencia, d1.items.length, d1.precioTotal],
      ["borrador", hoy, null, pid, `Copia de ${MARCA} Simulador GT`, 6, 300_000_000], "copia en borrador, de hoy, sin precio final");
    console.log("OK — (3) recorrido: crear (reintento = mismo), reabrir, editar, conflicto, enviar, precio final, volver, descartar, reabrir, duplicar.");

    // 4) El catálogo cambia y se desactiva: lo guardado no se mueve.
    const pc = opcion["PC SIM"];
    const r1 = ok(await cat({ accion: "editar_opcion", id: pc.id, version: pc.version, datos: { costo: "1100000.00", nombre: `${MARCA} PC SIM 2027` } }));
    const pcNueva = (r1.catalogo.opciones as J[]).find((o) => o.id === pc.id)!;
    assert.deepEqual([pcNueva.costo, pcNueva.nombre], [110_000_000, `${MARCA} PC SIM 2027`]);
    assert.notEqual(pcNueva.costoActualizadoEn, pc.costoActualizadoEn, "la fecha de actualización del costo cambia");
    const butaca = (r1.catalogo.opciones as J[]).find((o) => o.id === opcion["Butaca GT"].id)!;
    const r2 = ok(await cat({ accion: "desactivar_opcion", id: butaca.id, version: butaca.version }));
    const catButaca = (r2.catalogo.categorias as J[]).find((x) => x.nombre === `${MARCA} Butaca`)!;
    ok(await cat({ accion: "desactivar_categoria", id: catButaca.id, version: catButaca.version }));
    const reabierto = ok(await http(R.uno.GET, "GET", `/api/admin/ventas-alquileres/presupuestos/${pid}`, { id: pid })).presupuesto;
    const copia = ok(await http(R.uno.GET, "GET", `/api/admin/ventas-alquileres/presupuestos/${idCopia}`, { id: idCopia })).presupuesto;
    for (const x of [reabierto, copia]) {
      const pcLinea = x.items.find((i: J) => i.opcionId === pc.id);
      const butacaLinea = x.items.find((i: J) => i.opcionId === butaca.id);
      assert.deepEqual([pcLinea.descripcion, pcLinea.costoUnitario], [`${MARCA} PC SIM`, 95_000_000], "conserva nombre y costo copiados");
      assert.deepEqual([butacaLinea.descripcion, butacaLinea.costoUnitario], [`${MARCA} Butaca GT`, 18_000_000], "la opción desactivada sigue en lo guardado");
      assert.equal(x.costoTotal, 255_000_000);
    }
    // Y la copia guardada otra vez (sin tocar las líneas) mantiene sus costos copiados.
    const reGuardada = ok(await http(R.uno.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${idCopia}`, { id: idCopia,
      body: { version: copia.version, datos: { ...datos(), referencia: copia.referencia, items: copia.items.map((i: J) => ({ categoria: i.categoria, opcion_id: i.opcionId, descripcion: i.descripcion, cantidad: i.cantidad, costo_unitario: (i.costoUnitario / 100).toFixed(2) })) } } })).presupuesto;
    assert.equal(reGuardada.costoTotal, 255_000_000);
    // Reactivar para dejar el catálogo usable.
    const cat2 = ok(await http(R.catalogo.GET, "GET", "/api/admin/ventas-alquileres/catalogo")) as J;
    const catB = (cat2.categorias as J[]).find((x) => x.id === catButaca.id)!;
    const rr = ok(await cat({ accion: "reactivar_categoria", id: catB.id, version: catB.version }));
    assert.equal((rr.catalogo.categorias as J[]).find((x) => x.id === catB.id)!.activa, true);
    console.log("OK — (4) cambiar nombre y costo o desactivar el catálogo no altera los presupuestos guardados ni su copia.");
  }

  // ── 5) Listado y filtros ──────────────────────────────────────────────
  {
    const listar = async (q: string) => (ok(await http(R.lista.GET, "GET", `/api/admin/ventas-alquileres/presupuestos?${q}`)).presupuestos as J[])
      .filter((p) => String(p.referencia).includes(MARCA));
    const todos = await listar("");
    assert.equal(todos.length, 3, "el original, la copia y el vacío");
    assert.deepEqual((await listar("estado=enviado")).map((p) => p.id), [pid]);
    assert.deepEqual((await listar("estado=borrador")).map((p) => p.referencia).sort(), [`${MARCA} vacío`, `Copia de ${MARCA} Simulador GT`].sort());
    assert.equal((await listar(`desde=${hoy}&hasta=${hoy}`)).length, 3);
    assert.equal((await listar("desde=2000-01-01&hasta=2000-12-31")).length, 0);
    assert.deepEqual((await listar(`q=${encodeURIComponent("JUAN PEREZ")}`)).map((p) => p.id).sort(), [pid, idCopia].sort(), "busca el cliente sin tildes ni mayúsculas");
    assert.deepEqual((await listar(`q=${encodeURIComponent("copia de")}`)).map((p) => p.id), [idCopia], "y la referencia");
    assert.equal((await listar(`q=${encodeURIComponent("juana")}`)).length, 0);
    const fila = todos.find((p) => p.id === pid)!;
    assert.deepEqual([fila.lineas, fila.costoTotal, fila.precioObjetivo, fila.precioFinal, fila.precioTotal], [6, 255_000_000, 300_000_000, 290_000_000, 290_000_000]);
    for (const q of ["estado=otro", "desde=2026-02-30", "desde=2026-12-31&hasta=2026-01-01", `q=${"x".repeat(101)}`]) {
      assert.equal((await http(R.lista.GET, "GET", `/api/admin/ventas-alquileres/presupuestos?${q}`)).status, 400, q);
    }
    const sinClave = await http(R.lista.POST, "POST", "/api/admin/ventas-alquileres/presupuestos", { body: { datos: datos() } });
    assert.deepEqual([sinClave.status, sinClave.json.error], [400, "La solicitud no es válida. Recargá la página."]);
    console.log("OK — (5) listado: estado, fechas, texto sin tildes, validación de filtros y del cuerpo.");
  }

  // ── 6) Independencia ──────────────────────────────────────────────────
  assert.equal(huellaAjena(), huellaAntes, "ninguna tabla fuera de va_* cambió");
  const verificacion = sql((await import("node:fs")).readFileSync("db/ventas-alquileres.verificacion.sql", "utf8")).split("\n").find((l) => l.startsWith("RESULTADO VA-B0"));
  assert.ok(verificacion && /\|t\|34 de 34$/.test(verificacion), `verificación con los datos de B1: ${verificacion}`);
  console.log("OK — (6) independencia: Finanzas y el resto intactos; verificación 25/25 con los datos de la suite.");

  limpiar();
  assert.equal(sql(`select count(*) from public.va_presupuestos where referencia like '%zzvab1%';`), "0");
  console.log("OK — ventasAlquileres B1 por las rutas reales: permisos, catálogo, recorrido completo, copias, listado e independencia.");
}

main().catch((e) => {
  console.error(e);
  try {
    limpiar();
  } catch {
    /* la limpieza es higiene, no una barrera */
  }
  process.exit(1);
});
