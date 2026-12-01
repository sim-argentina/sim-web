// GUARDIÁN: esta suite escribe en la base. Si el destino no es una base de pruebas aislada,
// el proceso aborta acá, antes de la primera escritura. Ver lib/guardiaPruebas.ts.
import "@/lib/guardiaPruebas.activar";
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";

// Integración de Ventas y alquileres · B2 (eventos de alquiler) por las RUTAS REALES contra la
// base LOCAL, con la sesión del panel simulada en next/headers:
//   1) permisos: 401 sin sesión o con cookie falsa, 403 con staff y con otro origen, en los 8 handlers;
//   2) evento FUTURO con anticipo y costos; reintentos con la misma clave; validaciones; cifras de la
//      ruta = va_operacion_cifras;
//   3) edición: conflicto de versión, baja del importe con motivo, por debajo de lo cobrado,
//      sin estimación ↔ estimación de $ 0;
//   4) finalizar CON SALDO; costos bloqueados (alta, anulación, corrección y edición) mientras está
//      finalizado; cobro y corrección de cobros sin reabrir; reabrir y volver a poder;
//   5) corrección atómica: si el reemplazo falla, el original queda vigente (también forzando la
//      falla en el INSERT, después del UPDATE); reintento; ya anulado; clave reutilizada;
//   6) dos correcciones simultáneas del mismo movimiento: una sola prospera (carrera REAL con la
//      espera entre escritura y commit, y dos pedidos en paralelo por las rutas), sin duplicados;
//   7) anulación del evento: con movimientos no; con motivo sí; después, nada;
//   8) listado y resumen: filtros, anulados aparte, totales = suma de lo listado = SQL;
//   9) defensa en profundidad del reemplazo; 10) independencia: Finanzas intacta, Catálogo y
//      Presupuestos responden, verificación 25/25.
//
// Ejecutar: node scripts/pruebas/correr-mutantes.mjs lib/ventasAlquileresB2.integration.ts

const MARCA = `zzvab2${Date.now().toString(36)}`;
const CONTENEDOR = process.env.SIM_TEST_CONTENEDOR_DB || "supabase_db_sim-web-pruebas";
assert.match(CONTENEDOR, /^supabase_db_[a-z0-9-]+$/);
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://x").hostname), "solo contra el stack local");
const ORIGEN = "https://simexperience.com.ar";
const ARGS_PSQL = ["exec", "-i", CONTENEDOR, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"];

function sql(q: string): string {
  return execFileSync("docker", ARGS_PSQL, { input: q, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}
function sqlError(q: string): string {
  try {
    return `sin error: ${sql(q)}`;
  } catch (e) {
    const m = /ERROR:\s+([^\n]+)/.exec(String((e as { stderr?: string }).stderr ?? ""));
    return m ? m[1].trim() : String(e);
  }
}
function limpiar() {
  sql(`set session_replication_role = replica;
    create temp table zz_o as select id from public.va_operaciones where nombre like '%zzvab2%';
    delete from public.va_importe_ajustes where operacion_id in (select id from zz_o);
    delete from public.va_movimientos where operacion_id in (select id from zz_o);
    delete from public.va_operaciones where id in (select id from zz_o);`);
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
const ip = () => `10.78.${Math.floor(++n / 250)}.${n % 250}`;
const P = (pesos: number) => Math.round(pesos * 100);

async function main() {
  assert.equal(sql("select to_regclass('public.va_operaciones') is not null and to_regprocedure('public.va_movimiento_corregir(uuid, uuid, jsonb)') is not null;"), "t",
    "falta aplicar db/ventas-alquileres.sql con la corrección de B2");
  limpiar();
  const huellaAntes = huellaAjena();
  assert.ok(/fin_movimientos=/.test(huellaAntes), "la base local tiene las tablas de Finanzas para comparar");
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
  const { hoyEnSim, sumarDias } = await import("@/lib/agenda");
  const O = await import("@/lib/ventasAlquileresOperaciones");
  const V = await import("@/lib/ventasAlquileres");
  const R = {
    lista: await import("@/app/api/admin/ventas-alquileres/alquileres/route"),
    op: await import("@/app/api/admin/ventas-alquileres/operaciones/[id]/route"),
    estado: await import("@/app/api/admin/ventas-alquileres/operaciones/[id]/estado/route"),
    movs: await import("@/app/api/admin/ventas-alquileres/operaciones/[id]/movimientos/route"),
    mov: await import("@/app/api/admin/ventas-alquileres/movimientos/[id]/route"),
    catalogo: await import("@/app/api/admin/ventas-alquileres/catalogo/route"),
    presupuestos: await import("@/app/api/admin/ventas-alquileres/presupuestos/route"),
  };
  const comoAdmin = { [ADMIN_COOKIE]: await createSessionToken("admin") };
  const comoStaff = { [ADMIN_COOKIE]: await createSessionToken("staff") };
  const hoy = hoyEnSim();
  const futuro = sumarDias(hoy, 40);
  const manana = sumarDias(hoy, 1);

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
    assert.ok(!texto.includes('"clave"'), `${metodo} ${url}: la clave no sale nunca`);
    return { status: res.status, json };
  }
  const ok = (r: Resp, status = 200) => {
    assert.equal(r.status, status, JSON.stringify(r.json));
    return r.json;
  };
  const falla = (r: Resp, status: number, codigo: string) => {
    assert.deepEqual([r.status, r.json.codigo], [status, codigo], JSON.stringify(r.json));
    return r.json;
  };
  // Atajos por ruta.
  const crear = (clave: string, datos: J) => http(R.lista.POST, "POST", "/api/admin/ventas-alquileres/alquileres", { body: { clave, datos } });
  const ver = async (id: string) => ok(await http(R.op.GET, "GET", `/api/admin/ventas-alquileres/operaciones/${id}`, { id })).operacion as J;
  const editar = (id: string, version: number, datos: J) => http(R.op.PUT, "PUT", `/api/admin/ventas-alquileres/operaciones/${id}`, { id, body: { version, datos } });
  const estado = (id: string, body: J) => http(R.estado.POST, "POST", `/api/admin/ventas-alquileres/operaciones/${id}/estado`, { id, body });
  const registrar = (id: string, clave: string, datos: J) => http(R.movs.POST, "POST", `/api/admin/ventas-alquileres/operaciones/${id}/movimientos`, { id, body: { clave, datos } });
  const anularMov = (id: string, motivo: unknown) => http(R.mov.POST, "POST", `/api/admin/ventas-alquileres/movimientos/${id}`, { id, body: { accion: "anular", motivo } });
  const corregir = (id: string, clave: string, datos: J) => http(R.mov.POST, "POST", `/api/admin/ventas-alquileres/movimientos/${id}`, { id, body: { accion: "corregir", clave, datos } });
  const movDe = (op: J, concepto: string, vigente = true) => (op.movimientos as J[]).find((m) => m.concepto === concepto && (m.anuladoEn === null) === vigente)!;
  const vigentesSql = (opId: string, tipo: string) => sql(`select coalesce(sum(importe), 0) || '/' || count(*) from public.va_movimientos where operacion_id = '${opId}' and tipo = '${tipo}' and anulado_en is null;`);
  /** Las cifras que devuelve la ruta (cifrasOperacion) = las de la base (va_operacion_cifras). */
  const contrato = (op: J) => {
    const db = JSON.parse(sql(`select public.va_operacion_cifras('${op.id}')::text;`)) as J;
    const c = op.cifras as J;
    assert.deepEqual([c.cobrado, c.costosReales, c.pendiente, c.resultado], [V.aCentavos(db.cobrado), V.aCentavos(db.costos_reales), V.aCentavos(db.pendiente), V.aCentavos(db.resultado)],
      `cifras de ${op.nombre}: ruta = base`);
  };
  const datosEvento = (nombre: string, extra: J = {}) => ({
    nombre: `${MARCA} ${nombre}`, fecha: futuro, lugar: "Predio Ferial", simuladores: 3, importe_acordado: "1200000", costo_estimado: "350000", ...extra,
  });

  // ── 1) Permisos ───────────────────────────────────────────────────────
  {
    const id = randomUUID();
    const casos: Array<[unknown, string, string, unknown]> = [
      [R.lista.GET, "GET", "/api/admin/ventas-alquileres/alquileres", undefined],
      [R.lista.POST, "POST", "/api/admin/ventas-alquileres/alquileres", { clave: randomUUID(), datos: datosEvento("prohibido") }],
      [R.op.GET, "GET", `/api/admin/ventas-alquileres/operaciones/${id}`, undefined],
      [R.op.PUT, "PUT", `/api/admin/ventas-alquileres/operaciones/${id}`, { version: 1, datos: { nombre: "x" } }],
      [R.estado.POST, "POST", `/api/admin/ventas-alquileres/operaciones/${id}/estado`, { accion: "finalizar", version: 1 }],
      [R.movs.POST, "POST", `/api/admin/ventas-alquileres/operaciones/${id}/movimientos`, { clave: randomUUID(), datos: { tipo: "ingreso", fecha: hoy, concepto: "x", importe: "1" } }],
      [R.mov.POST, "POST", `/api/admin/ventas-alquileres/movimientos/${id}`, { accion: "anular", motivo: "x" }],
      [R.mov.POST, "POST", `/api/admin/ventas-alquileres/movimientos/${id}`, { accion: "corregir", clave: randomUUID(), datos: { motivo: "x", fecha: hoy, concepto: "x", importe: "1" } }],
    ];
    for (const [h, m, url, body] of casos) {
      assert.equal((await http(h, m, url, { cookies: {}, body, id })).status, 401, `${m} ${url} sin sesión`);
      assert.equal((await http(h, m, url, { cookies: { [ADMIN_COOKIE]: "falsa" }, body, id })).status, 401, `${m} ${url} cookie falsa`);
      assert.equal((await http(h, m, url, { cookies: comoStaff, body, id })).status, 403, `${m} ${url} staff`);
      if (m !== "GET") assert.equal((await http(h, m, url, { body, id, origen: "https://otro.example" })).status, 403, `${m} ${url} otro origen`);
    }
    assert.equal(sql(`select count(*) from public.va_operaciones where nombre like '${MARCA}%';`), "0", "nada se creó sin permiso");
    const noUuid = await http(R.op.GET, "GET", "/api/admin/ventas-alquileres/operaciones/no-es-uuid", { id: "no-es-uuid" });
    assert.deepEqual([noUuid.status, noUuid.json.error], [404, "La operación no existe."]);
    assert.equal((await http(R.op.GET, "GET", `/api/admin/ventas-alquileres/operaciones/${id}`, { id })).status, 404);
    falla(await anularMov(id, "x"), 404, "movimiento_no_encontrado");
    console.log("OK — (1) permisos: 401 sin sesión o con cookie falsa, 403 con staff y con otro origen, en los 8 handlers; 404 con mensaje.");
  }

  // ── 2) Evento futuro con anticipo y costos ────────────────────────────
  const claveExpo = randomUUID();
  let expo: J;
  {
    for (const [datos, codigo] of [
      [{ ...datosEvento("x"), nombre: "" }, "datos_invalidos:nombre"],
      [{ ...datosEvento("x"), fecha: "2026-02-30" }, "datos_invalidos:fecha"],
      [{ ...datosEvento("x"), simuladores: 51 }, "datos_invalidos:simuladores"],
      [{ ...datosEvento("x"), importe_acordado: "0" }, "datos_invalidos:importe_acordado"],
      [{ ...datosEvento("x"), costo_estimado: "-1" }, "datos_invalidos:costo_estimado"],
      [{ ...datosEvento("x"), motivo_ajuste: "no va en el alta" }, "datos_invalidos:motivo_ajuste"],
    ] as Array<[J, string]>) {
      const r = falla(await crear(randomUUID(), datos), 400, codigo);
      assert.ok(r.error && !/Hay un dato que no es válido/.test(r.error), `mensaje propio para ${codigo}: ${r.error}`);
    }
    falla(await http(R.lista.POST, "POST", "/api/admin/ventas-alquileres/alquileres", { body: { datos: datosEvento("x") } }), 400, "datos_invalidos:datos");
    expo = ok(await crear(claveExpo, { ...datosEvento("Exposición"), cliente: "Concesionaria Norte", notas: "Armado el día anterior" }), 201).operacion;
    assert.deepEqual([expo.tipo, expo.estado, expo.fecha, expo.simuladores, expo.importeAcordado, expo.costoEstimado, expo.version, expo.movimientos.length],
      ["alquiler", "en_curso", futuro, 3, P(1_200_000), P(350_000), 1, 0], "evento futuro creado en curso");
    assert.ok(expo.fecha > hoy, "la fecha del evento es futura");
    const repetido = ok(await crear(claveExpo, datosEvento("Otro nombre")), 201);
    assert.deepEqual([repetido.operacion.id, repetido.operacion.nombre, repetido.repetida], [expo.id, `${MARCA} Exposición`, true], "reintento con la misma clave = el mismo");
    assert.equal(sql(`select count(*) from public.va_operaciones where nombre like '${MARCA}%';`), "1");

    // Movimientos: validaciones.
    for (const [datos, status, codigo] of [
      [{ tipo: "ingreso", fecha: manana, concepto: "Anticipo", importe: "100" }, 400, "datos_invalidos:fecha"],
      [{ tipo: "ingreso", fecha: hoy, concepto: "", importe: "100" }, 400, "datos_invalidos:concepto"],
      [{ tipo: "ingreso", fecha: hoy, concepto: "Anticipo", importe: "0" }, 400, "datos_invalidos:importe"],
      [{ tipo: "regalo", fecha: hoy, concepto: "Anticipo", importe: "100" }, 400, "datos_invalidos:tipo"],
      [{ tipo: "ingreso", fecha: hoy, concepto: "Anticipo", importe: "1200000.01" }, 409, "cobro_supera_pendiente"],
    ] as Array<[J, number, string]>) {
      falla(await registrar(expo.id, randomUUID(), datos), status, codigo);
    }
    // Anticipo (con reintento) y dos costos.
    const claveAnticipo = randomUUID();
    expo = ok(await registrar(expo.id, claveAnticipo, { tipo: "ingreso", fecha: hoy, concepto: "Anticipo", importe: "600000" }), 201).operacion;
    const otra = ok(await registrar(expo.id, claveAnticipo, { tipo: "ingreso", fecha: hoy, concepto: "Anticipo", importe: "600000" }), 201);
    assert.equal(otra.repetida, true, "reintento del anticipo: el mismo");
    assert.equal(vigentesSql(expo.id, "ingreso"), "600000.00/1", "un solo anticipo");
    falla(await registrar(randomUUID(), claveAnticipo, { tipo: "ingreso", fecha: hoy, concepto: "x", importe: "1" }), 404, "operacion_no_encontrada");
    expo = ok(await registrar(expo.id, randomUUID(), { tipo: "costo", fecha: hoy, concepto: "Flete", importe: "180000" }), 201).operacion;
    expo = ok(await registrar(expo.id, randomUUID(), { tipo: "costo", fecha: hoy, concepto: "Personal", importe: "160000" }), 201).operacion;
    const c = expo.cifras;
    assert.deepEqual([c.cobrado, c.pendiente, c.costosReales, c.resultado, c.provisional, c.esperado.ganancia, c.esperado.diferencia],
      [P(600_000), P(600_000), P(340_000), P(860_000), true, P(850_000), P(10_000)], "anticipo y costos, resultado provisional");
    assert.equal(expo.version, 1, "los movimientos no cambian la versión de los datos");
    contrato(expo);
    console.log("OK — (2) evento futuro: alta con reintento, validaciones con mensaje, anticipo sin duplicar, costos y cifras = base.");
  }

  // ── 3) Edición: conflicto, ajustes del importe, estimación ────────────
  {
    const v1 = expo.version;
    expo = ok(await editar(expo.id, v1, { lugar: "Predio Ferial · Pabellón B", notas: null })).operacion;
    assert.deepEqual([expo.version, expo.lugar, expo.notas], [v1 + 1, "Predio Ferial · Pabellón B", null]);
    const viejo = falla(await editar(expo.id, v1, { lugar: "pisado" }), 409, "version_desactualizada");
    assert.match(viejo.error, /Otra pestaña o dispositivo guardó cambios antes/);
    assert.equal((await ver(expo.id)).lugar, "Predio Ferial · Pabellón B", "el conflicto no pisó nada");
    falla(await editar(expo.id, expo.version, { lugar: "Predio Ferial · Pabellón B" }), 409, "sin_cambio");
    falla(await editar(expo.id, expo.version, { importe_acordado: "1100000" }), 400, "datos_invalidos:motivo_ajuste");
    falla(await editar(expo.id, expo.version, { importe_acordado: "599999.99", motivo_ajuste: "x" }), 409, "acordado_menor_que_cobrado");
    expo = ok(await editar(expo.id, expo.version, { importe_acordado: "1150000", motivo_ajuste: "Descuento por pago anticipado" })).operacion;
    expo = ok(await editar(expo.id, expo.version, { importe_acordado: "1200000" })).operacion;
    assert.deepEqual(expo.ajustes.map((a: J) => [a.anterior, a.nuevo, a.motivo]),
      [[P(1_200_000), P(1_150_000), "Descuento por pago anticipado"], [P(1_150_000), P(1_200_000), null]], "cada cambio queda con su motivo (la suba, opcional)");
    // Sin estimación ≠ estimación de $ 0.
    expo = ok(await editar(expo.id, expo.version, { costo_estimado: null })).operacion;
    assert.deepEqual([expo.costoEstimado, expo.cifras.esperado], [null, null], "sin estimación: no hay comparación");
    expo = ok(await editar(expo.id, expo.version, { costo_estimado: "0" })).operacion;
    assert.deepEqual([expo.costoEstimado, expo.cifras.esperado.costoEstimado, expo.cifras.esperado.ganancia], [0, 0, P(1_200_000)], "estimación de $ 0");
    assert.equal(sql(`select coalesce(costo_estimado::text, 'NULL') from public.va_operaciones where id = '${expo.id}';`), "0.00");
    expo = ok(await editar(expo.id, expo.version, { costo_estimado: "350000" })).operacion;
    falla(await editar(expo.id, expo.version, { precio_objetivo: "1" }), 400, "datos_invalidos:precio_objetivo");
    contrato(expo);
    console.log("OK — (3) edición: conflicto de versión sin pisar, sin cambios, baja con motivo, no debajo de lo cobrado, sin estimación ≠ $ 0.");
  }

  // ── 4) Finalizar con saldo; costos bloqueados; cobros sin reabrir ─────
  {
    falla(await estado(expo.id, { accion: "finalizar", version: expo.version - 1 }), 409, "version_desactualizada");
    expo = ok(await estado(expo.id, { accion: "finalizar", version: expo.version })).operacion;
    assert.deepEqual([expo.estado, expo.cifras.provisional, expo.cifras.pendiente, expo.cifras.conSaldoPendiente, expo.cifras.resultado],
      ["finalizada", false, P(600_000), true, P(860_000)], "finalizado con saldo: resultado final, pendiente visible");
    falla(await estado(expo.id, { accion: "finalizar", version: expo.version }), 409, "transicion_invalida");
    // Costos bloqueados mientras está finalizado: alta, anulación, corrección y edición de datos.
    const flete = movDe(expo, "Flete");
    const antes = vigentesSql(expo.id, "costo");
    falla(await registrar(expo.id, randomUUID(), { tipo: "costo", fecha: hoy, concepto: "Viáticos", importe: "45000" }), 409, "operacion_finalizada");
    falla(await anularMov(flete.id, "error"), 409, "operacion_finalizada");
    falla(await corregir(flete.id, randomUUID(), { motivo: "era otro", fecha: hoy, concepto: "Flete", importe: "185000" }), 409, "operacion_finalizada");
    const bloqueado = falla(await editar(expo.id, expo.version, { lugar: "otro" }), 409, "operacion_finalizada");
    assert.match(bloqueado.error, /finalizada: para cambiar sus datos o sus costos, primero reabrila/);
    assert.equal(vigentesSql(expo.id, "costo"), antes, "los costos no cambiaron");
    assert.equal(sql(`select anulado_en is null from public.va_movimientos where id = '${flete.id}';`), "t");
    // Cobro posterior y corrección de un cobro, SIN reabrir.
    expo = ok(await registrar(expo.id, randomUUID(), { tipo: "ingreso", fecha: hoy, concepto: "Saldo", importe: "500000" }), 201).operacion;
    assert.deepEqual([expo.estado, expo.cifras.cobrado, expo.cifras.pendiente], ["finalizada", P(1_100_000), P(100_000)]);
    expo = ok(await corregir(movDe(expo, "Saldo").id, randomUUID(), { motivo: "Transfirió el total", fecha: hoy, concepto: "Saldo", importe: "600000" }), 201).operacion;
    assert.deepEqual([expo.estado, expo.cifras.cobrado, expo.cifras.pendiente, expo.cifras.conSaldoPendiente], ["finalizada", P(1_200_000), 0, false], "cobro corregido sin reabrir");
    const saldoViejo = movDe(expo, "Saldo", false);
    assert.equal(saldoViejo.anuladoMotivo, "Transfirió el total");
    assert.equal(movDe(expo, "Saldo").reemplazaId, saldoViejo.id, "el reemplazo apunta al original");
    falla(await registrar(expo.id, randomUUID(), { tipo: "ingreso", fecha: hoy, concepto: "Extra", importe: "1" }), 409, "cobro_supera_pendiente");
    // Reabrir: vuelven a poder cambiarse costos y datos.
    expo = ok(await estado(expo.id, { accion: "reabrir", version: expo.version })).operacion;
    assert.deepEqual([expo.estado, expo.cifras.provisional], ["en_curso", true]);
    expo = ok(await registrar(expo.id, randomUUID(), { tipo: "costo", fecha: hoy, concepto: "Viáticos", importe: "45000" }), 201).operacion;
    expo = ok(await corregir(movDe(expo, "Personal").id, randomUUID(), { motivo: "Faltaba una hora", fecha: hoy, concepto: "Personal", importe: "165000" }), 201).operacion;
    const cafe = ok(await registrar(expo.id, randomUUID(), { tipo: "costo", fecha: hoy, concepto: "Café", importe: "9000" }), 201).operacion;
    const anulado = ok(await anularMov(movDe(cafe, "Café").id, "Lo pagó el cliente")).operacion;
    const otraVez = ok(await anularMov(movDe(cafe, "Café").id, "otra vez"));
    assert.equal(otraVez.repetida, true, "anular dos veces no falla ni cambia el motivo");
    assert.equal(movDe(anulado, "Café", false).anuladoMotivo, "Lo pagó el cliente");
    expo = anulado;
    assert.deepEqual([expo.cifras.costosReales, expo.cifras.resultado, expo.cifras.esperado.diferencia], [P(390_000), P(810_000), -P(40_000)]);
    expo = ok(await estado(expo.id, { accion: "finalizar", version: expo.version })).operacion;
    assert.deepEqual([expo.estado, expo.cifras.resultado], ["finalizada", P(810_000)]);
    contrato(expo);
    console.log("OK — (4) finalizado con saldo; costos bloqueados (alta, anular, corregir, editar); cobro y corrección sin reabrir; reabrir y volver a poder.");
  }

  // ── 5) Corrección atómica ─────────────────────────────────────────────
  let feria: J;
  {
    feria = ok(await crear(randomUUID(), datosEvento("Feria", { fecha: hoy, importe_acordado: "300000", costo_estimado: "0", simuladores: 1 })), 201).operacion;
    feria = ok(await registrar(feria.id, randomUUID(), { tipo: "ingreso", fecha: hoy, concepto: "Seña", importe: "100000" }), 201).operacion;
    feria = ok(await registrar(feria.id, randomUUID(), { tipo: "costo", fecha: hoy, concepto: "Combustible", importe: "20000" }), 201).operacion;
    const sena = movDe(feria, "Seña");
    const estadoSena = () => sql(`select (anulado_en is null) || '/' || (select count(*) from public.va_movimientos where reemplaza_id = '${sena.id}') from public.va_movimientos where id = '${sena.id}';`);
    // Si el reemplazo no es válido, nada cambia.
    falla(await corregir(sena.id, randomUUID(), { motivo: "x", fecha: hoy, concepto: "Seña", importe: "300000.01" }), 409, "cobro_supera_pendiente");
    falla(await corregir(sena.id, randomUUID(), { motivo: "x", fecha: manana, concepto: "Seña", importe: "90000" }), 400, "datos_invalidos:fecha");
    falla(await corregir(sena.id, randomUUID(), { motivo: "", fecha: hoy, concepto: "Seña", importe: "90000" }), 400, "datos_invalidos:motivo");
    falla(await corregir(sena.id, randomUUID(), { motivo: "x", fecha: hoy, concepto: "Seña", importe: "100000" }), 409, "sin_cambio");
    falla(await corregir(sena.id, randomUUID(), { motivo: "x", fecha: hoy, concepto: "Seña", importe: "90000", tipo: "costo" }), 400, "datos_invalidos:tipo");
    assert.equal(estadoSena(), "true/0", "tras cada falla, el original sigue vigente y sin reemplazo");
    // La falla más tardía posible: el INSERT del reemplazo, DESPUÉS del UPDATE que anula.
    // Un trigger temporal (en la misma transacción, que se revierte) hace fallar ese INSERT.
    const forzada = sql(`begin;
      create function pg_temp.zz_falla() returns trigger language plpgsql as $$ begin raise exception 'zz_falla_forzada'; end $$;
      create trigger zz_falla_reemplazo before insert on public.va_movimientos for each row when (new.reemplaza_id is not null) execute function pg_temp.zz_falla();
      savepoint s;
      do $$ begin
        perform public.va_movimiento_corregir(gen_random_uuid(), '${sena.id}', '{"motivo":"x","fecha":"${hoy}","concepto":"Seña","importe":"90000"}');
        raise exception 'no falló';
      exception when others then
        if sqlerrm <> 'zz_falla_forzada' then raise; end if;
      end $$;
      select 'vigente=' || (anulado_en is null) from public.va_movimientos where id = '${sena.id}';
      rollback;`);
    assert.equal(forzada.split("\n").filter(Boolean).pop(), "vigente=true", "el INSERT falló después del UPDATE y el original quedó vigente");
    assert.equal(sql("select count(*) from pg_trigger where tgname = 'zz_falla_reemplazo';"), "0", "el trigger de prueba no quedó");
    assert.equal(estadoSena(), "true/0");
    // Reintento con la misma clave: un solo reemplazo.
    const clave = randomUUID();
    feria = ok(await corregir(sena.id, clave, { motivo: "Eran 90.000", fecha: hoy, concepto: "Seña", importe: "90000" }), 201).operacion;
    const otra = ok(await corregir(sena.id, clave, { motivo: "Eran 90.000", fecha: hoy, concepto: "Seña", importe: "90000" }), 201);
    assert.equal(otra.repetida, true);
    assert.equal(estadoSena(), "false/1", "anulado una vez, un solo reemplazo");
    assert.equal(vigentesSql(feria.id, "ingreso"), "90000.00/1");
    // Ya anulado: no se corrige otra vez con otra clave. Y una clave usada no sirve para otro movimiento.
    const aviso = falla(await corregir(sena.id, randomUUID(), { motivo: "x", fecha: hoy, concepto: "Seña", importe: "80000" }), 409, "movimiento_anulado");
    assert.match(aviso.error, /ya fue anulado o corregido/);
    falla(await corregir(movDe(feria, "Combustible").id, clave, { motivo: "x", fecha: hoy, concepto: "Combustible", importe: "21000" }), 409, "clave_reutilizada");
    falla(await anularMov(sena.id, 123), 400, "datos_invalidos:datos");
    falla(await http(R.mov.POST, "POST", `/api/admin/ventas-alquileres/movimientos/${sena.id}`, { id: sena.id, body: { accion: "editar" } }), 400, "datos_invalidos:datos");
    contrato(feria);
    console.log("OK — (5) corrección atómica: con el reemplazo inválido o forzando la falla del INSERT, el original queda vigente; reintento = uno; ya anulado; clave ajena.");
  }

  // ── 6) Dos correcciones simultáneas del mismo movimiento ──────────────
  {
    let carrera = ok(await crear(randomUUID(), datosEvento("Carrera", { fecha: hoy, importe_acordado: "1000000", costo_estimado: null })), 201).operacion;
    carrera = ok(await registrar(carrera.id, randomUUID(), { tipo: "ingreso", fecha: hoy, concepto: "Cobro A", importe: "400000" }), 201).operacion;
    carrera = ok(await registrar(carrera.id, randomUUID(), { tipo: "ingreso", fecha: hoy, concepto: "Cobro B", importe: "300000" }), 201).operacion;
    const a = movDe(carrera, "Cobro A");
    // a) Carrera REAL: la sesión A corrige y espera 2 s ANTES del commit, con la operación bloqueada.
    const sesionA = spawn("docker", ARGS_PSQL, { stdio: ["pipe", "pipe", "pipe"] });
    let salidaA = "";
    sesionA.stdout.on("data", (d) => (salidaA += d));
    sesionA.stderr.on("data", (d) => (salidaA += d));
    const finA = new Promise<number>((res) => sesionA.on("close", (code) => res(code ?? -1)));
    sesionA.stdin.end(`begin;
      select public.va_movimiento_corregir(gen_random_uuid(), '${a.id}', '{"motivo":"A primero","fecha":"${hoy}","concepto":"Cobro A","importe":"450000"}') is not null;
      select pg_sleep(2) /* va_carrera_b2 */;
      commit;`);
    for (let i = 0; ; i++) {
      if (sql(`select count(*) from pg_stat_activity where pid <> pg_backend_pid() and state = 'active' and query like '%va\\_carrera\\_b2%';`) === "1") break;
      assert.ok(i < 100, "la sesión A no llegó a la espera");
      await new Promise((res) => setTimeout(res, 100));
    }
    const t0 = Date.now();
    const b = await corregir(a.id, randomUUID(), { motivo: "B segundo", fecha: hoy, concepto: "Cobro A", importe: "350000" });
    const esperoB = Date.now() - t0;
    assert.equal(await finA, 0, salidaA);
    falla(b, 409, "movimiento_anulado");
    assert.ok(esperoB >= 900, `B esperó el commit de A (${esperoB} ms)`);
    assert.equal(sql(`select count(*) from public.va_movimientos where reemplaza_id = '${a.id}';`), "1", "un solo reemplazo");
    assert.equal(vigentesSql(carrera.id, "ingreso"), "750000.00/2", "A (450.000) + B (300.000): sin duplicar ni perder importes");
    // b) Dos pedidos en paralelo por las rutas, sobre el otro cobro.
    const bMov = movDe(await ver(carrera.id), "Cobro B");
    const t1 = Date.now();
    const par = await Promise.all([
      corregir(bMov.id, randomUUID(), { motivo: "uno", fecha: hoy, concepto: "Cobro B", importe: "310000" }),
      corregir(bMov.id, randomUUID(), { motivo: "dos", fecha: hoy, concepto: "Cobro B", importe: "320000" }),
    ]);
    const tParalelo = Date.now() - t1;
    assert.deepEqual(par.map((r) => r.status).sort(), [201, 409], `una prospera y la otra no: ${par.map((r) => JSON.stringify(r.json.codigo ?? "ok")).join(", ")}`);
    const perdedora = par.find((r) => r.status === 409)!;
    assert.equal(perdedora.json.codigo, "movimiento_anulado");
    const ganadora = par.find((r) => r.status === 201)!.json.operacion;
    const importeGanador = movDe(ganadora, "Cobro B").importe;
    assert.ok([P(310_000), P(320_000)].includes(importeGanador));
    assert.equal(sql(`select count(*) from public.va_movimientos where reemplaza_id = '${bMov.id}';`), "1");
    assert.equal(vigentesSql(carrera.id, "ingreso"), `${V.textoImporte(P(450_000) + importeGanador)}/2`);
    // Control: sin la sesión A, una corrección entra enseguida.
    const libre = movDe(await ver(carrera.id), "Cobro A");
    const t2 = Date.now();
    ok(await corregir(libre.id, randomUUID(), { motivo: "control", fecha: hoy, concepto: "Cobro A", importe: "440000" }), 201);
    assert.ok(Date.now() - t2 < esperoB, "la espera de B vino del bloqueo de A");
    contrato(await ver(carrera.id));
    console.log(`OK — (6) correcciones simultáneas: B esperó ${esperoB} ms a A y se rechazó; en paralelo (${tParalelo} ms) una sola prosperó; sin duplicados ni importes perdidos.`);
  }

  // ── 7) Anulación del evento ───────────────────────────────────────────
  let cumple: J;
  let cancelado: J;
  {
    cumple = ok(await crear(randomUUID(), datosEvento("Cumpleaños", { fecha: hoy, importe_acordado: "400000", costo_estimado: null, lugar: null })), 201).operacion;
    cumple = ok(await registrar(cumple.id, randomUUID(), { tipo: "ingreso", fecha: hoy, concepto: "Seña", importe: "200000" }), 201).operacion;
    cumple = ok(await registrar(cumple.id, randomUUID(), { tipo: "costo", fecha: hoy, concepto: "Flete", importe: "60000" }), 201).operacion;
    const conMovs = falla(await estado(cumple.id, { accion: "anular", version: cumple.version, motivo: "x" }), 409, "operacion_con_movimientos");
    assert.match(conMovs.error, /primero anulá sus cobros y costos vigentes/);
    cancelado = ok(await crear(randomUUID(), datosEvento("Cancelado", { fecha: hoy, importe_acordado: "250000" })), 201).operacion;
    falla(await estado(cancelado.id, { accion: "anular", version: cancelado.version }), 400, "datos_invalidos:motivo");
    falla(await estado(cancelado.id, { accion: "finalizar", version: cancelado.version, motivo: "no va" }), 400, "datos_invalidos:datos");
    falla(await estado(cancelado.id, { accion: "borrar", version: cancelado.version }), 400, "datos_invalidos:datos");
    cancelado = ok(await estado(cancelado.id, { accion: "anular", version: cancelado.version, motivo: "El cliente canceló" })).operacion;
    assert.deepEqual([cancelado.anuladaMotivo, O.estadoVisible(cancelado as Parameters<typeof O.estadoVisible>[0])], ["El cliente canceló", "anulada"]);
    falla(await editar(cancelado.id, cancelado.version, { lugar: "x" }), 409, "operacion_anulada");
    falla(await registrar(cancelado.id, randomUUID(), { tipo: "ingreso", fecha: hoy, concepto: "x", importe: "1" }), 409, "operacion_anulada");
    falla(await estado(cancelado.id, { accion: "finalizar", version: cancelado.version }), 409, "operacion_anulada");
    console.log("OK — (7) anulación: con movimientos vigentes no; sin motivo no; con motivo sí, y después no admite cambios.");
  }

  // ── 8) Listado y resumen ──────────────────────────────────────────────
  {
    const listar = async (q: string) => ok(await http(R.lista.GET, "GET", `/api/admin/ventas-alquileres/alquileres?${q}`)).alquileres as J[];
    const marca = `q=${encodeURIComponent(MARCA)}`;
    const vigentes = await listar(marca);
    const nombres = (fs: J[]) => fs.map((f) => String(f.nombre).replace(`${MARCA} `, "")).sort();
    assert.deepEqual(nombres(vigentes), ["Carrera", "Cumpleaños", "Exposición", "Feria"], "sin estado: en curso y finalizados, sin el anulado");
    assert.deepEqual(nombres(await listar(`${marca}&estado=anulada`)), ["Cancelado"]);
    assert.deepEqual(nombres(await listar(`${marca}&estado=finalizada`)), ["Exposición"]);
    assert.deepEqual(nombres(await listar(`${marca}&estado=en_curso`)), ["Carrera", "Cumpleaños", "Feria"]);
    assert.deepEqual(nombres(await listar(`${marca}&desde=${hoy}&hasta=${hoy}`)), ["Carrera", "Cumpleaños", "Feria"], "por fecha del evento: la Expo es futura");
    assert.deepEqual(nombres(await listar(`${marca}&desde=${futuro}&hasta=${futuro}`)), ["Exposición"]);
    assert.deepEqual(nombres(await listar(`q=${encodeURIComponent(`${MARCA} EXPOSICION`)}`)), ["Exposición"], "texto sin tildes ni mayúsculas");
    assert.deepEqual(nombres(await listar(`q=${encodeURIComponent("Pabellón B")}`).then((fs) => fs.filter((f) => String(f.nombre).startsWith(MARCA)))), ["Exposición"], "busca también en el lugar");
    assert.ok(vigentes.every((f, i) => i === 0 || vigentes[i - 1].fecha >= f.fecha), "más nuevos primero");
    for (const q of ["estado=todos", "desde=2026-02-30", `desde=${futuro}&hasta=${hoy}`, `q=${"x".repeat(101)}`]) {
      falla(await http(R.lista.GET, "GET", `/api/admin/ventas-alquileres/alquileres?${q}`), 400, "datos_invalidos:datos");
    }
    // Totales: resumen de lo listado = suma de las filas = SQL sobre los mismos eventos.
    const r = O.resumenListado(vigentes as never, O.PERIODO_COMPLETO);
    const ids = vigentes.map((f) => `'${f.id}'`).join(",");
    const [acordado, cobrado, costos, resFinal, resProv, conEst, finConEst] = sql(`select sum(o.importe_acordado), sum(m.cob), sum(m.cos),
        coalesce(sum(o.importe_acordado - m.cos) filter (where o.estado = 'finalizada'), 0), coalesce(sum(o.importe_acordado - m.cos) filter (where o.estado = 'en_curso'), 0),
        count(*) filter (where o.costo_estimado is not null), count(*) filter (where o.costo_estimado is not null and o.estado = 'finalizada')
      from public.va_operaciones o cross join lateral (select coalesce(sum(importe) filter (where tipo = 'ingreso'), 0) cob, coalesce(sum(importe) filter (where tipo = 'costo'), 0) cos
        from public.va_movimientos where operacion_id = o.id and anulado_en is null) m where o.id in (${ids});`).split("|");
    assert.deepEqual([r.acordado, r.cobrado, r.costosReales, r.resultadoFinal, r.resultadoProvisional],
      [acordado, cobrado, costos, resFinal, resProv].map((x) => V.aCentavos(x)), "resumen = SQL");
    assert.deepEqual([r.esperado.operaciones, r.esperado.finalizadas.operaciones], [Number(conEst), Number(finConEst)]);
    assert.deepEqual([r.cantidad, r.finalizadas, r.enCurso, r.esperado.operaciones], [4, 1, 3, 2], "Expo y Feria ($ 0) con estimación; Carrera y Cumpleaños sin");
    assert.equal(r.pendiente, vigentes.reduce((s, f) => s + f.cifras.pendiente, 0), "pendiente = suma de las filas");
    assert.equal(O.resumenListado((await listar(`${marca}&estado=anulada`)) as never, O.PERIODO_COMPLETO).cantidad, 0, "los anulados no suman");
    for (const f of vigentes) assert.equal(f.movimientosVigentes, Number(sql(`select count(*) from public.va_movimientos where operacion_id = '${f.id}' and anulado_en is null;`)));
    console.log("OK — (8) listado: estados, fechas del evento, texto sin tildes y lugar, validación; resumen = suma de lo listado = SQL; anulados aparte.");
  }

  // ── 9) Defensa en profundidad del reemplazo ───────────────────────────
  {
    const vigente = movDe(await ver(cumple.id), "Seña");
    const anuladoAjeno = movDe(await ver(feria.id), "Seña", false);
    const insertar = (reemplaza: string, tipo = "ingreso") => sqlError(`begin; insert into public.va_movimientos (clave, operacion_id, tipo, fecha, concepto, importe, reemplaza_id)
      values (gen_random_uuid(), '${cumple.id}', '${tipo}', '${hoy}', 'directo', 1, '${reemplaza}'); commit;`);
    assert.match(insertar(vigente.id), /movimiento_reemplazo_invalido/, "no reemplaza a uno vigente");
    assert.match(insertar(anuladoAjeno.id), /movimiento_reemplazo_invalido/, "ni a uno de otra operación");
    assert.match(sqlError(`begin; update public.va_movimientos set reemplaza_id = null where id = '${movDe(await ver(feria.id), "Seña").id}'; commit;`), /movimiento_inmutable/);
    console.log("OK — (9) defensa: el trigger frena reemplazos de un vigente o de otra operación, y reemplaza_id no se edita.");
  }

  // ── 10) Independencia ─────────────────────────────────────────────────
  {
    assert.equal(huellaAjena(), huellaAntes, "ninguna tabla fuera de va_* cambió (Finanzas, con md5 de cada fin_*)");
    ok(await http(R.catalogo.GET, "GET", "/api/admin/ventas-alquileres/catalogo"));
    ok(await http(R.presupuestos.GET, "GET", "/api/admin/ventas-alquileres/presupuestos"));
    const verificacion = sql(readFileSync("db/ventas-alquileres.verificacion.sql", "utf8")).split("\n").find((l) => l.startsWith("RESULTADO VA-B0"));
    assert.ok(verificacion && /\|t\|34 de 34$/.test(verificacion), `verificación con los datos de B2: ${verificacion}`);
    console.log("OK — (10) independencia: Finanzas y el resto intactos; Catálogo y Presupuestos responden; verificación 25/25 con los datos de la suite.");
  }

  limpiar();
  assert.equal(sql(`select count(*) from public.va_operaciones where nombre like '%zzvab2%';`), "0");
  console.log("OK — ventasAlquileres B2 por las rutas reales: permisos, evento futuro, finalizar con saldo, costos bloqueados, corrección atómica, carrera, anulación, listado e independencia.");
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
