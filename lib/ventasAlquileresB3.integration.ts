// GUARDIÁN: esta suite escribe en la base. Si el destino no es una base de pruebas aislada,
// el proceso aborta acá, antes de la primera escritura. Ver lib/guardiaPruebas.ts.
import "@/lib/guardiaPruebas.activar";
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";

// Integración de Ventas y alquileres · B3 (ventas de simuladores) por las RUTAS REALES contra la
// base LOCAL, con la sesión del panel simulada en next/headers:
//   1) permisos: 401 sin sesión o con cookie falsa, 403 con staff y con otro origen;
//   2) conversión completa: venta negociada con cobros y costos iniciales, en una transacción; las
//      copias del presupuesto (costos estimados, precio objetivo, precio final, margen); presupuesto
//      vendido y de solo lectura; cifras de la ruta = va_operacion_cifras;
//   3) rollback: un movimiento inicial inválido, cobros de más y una falla FORZADA en el alta de un
//      movimiento inicial dejan todo como estaba (sin venta, presupuesto enviado, misma versión);
//   4) reintentos y doble toque (misma clave, también en paralelo) = una venta; dos conversiones
//      con claves distintas a la vez (carrera REAL y pedidos en paralelo) = una sola venta vigente;
//   5) conservación: cambiar el catálogo no toca nada; anular la venta (con sus movimientos
//      anulados), editar el presupuesto y volver a venderlo no altera la venta anulada;
//   6) venta a pérdida con cobro parcial: cierre con saldo, cobro posterior, costos bloqueados,
//      reabrir para costos y volver a finalizar;
//   7) listado y resumen: anuladas aparte, presupuestos sin venta afuera, totales = SQL, objetivo
//      sobre conjuntos equivalentes; 8) independencia: Finanzas intacta, alquileres y presupuestos
//      responden, verificación 25/25.
//
// Ejecutar: node scripts/pruebas/correr-mutantes.mjs lib/ventasAlquileresB3.integration.ts

const MARCA = `zzvab3${Date.now().toString(36)}`;
const CONTENEDOR = process.env.SIM_TEST_CONTENEDOR_DB || "supabase_db_sim-web-pruebas";
assert.match(CONTENEDOR, /^supabase_db_[a-z0-9-]+$/);
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://x").hostname), "solo contra el stack local");
const ORIGEN = "https://simexperience.com.ar";
const ARGS_PSQL = ["exec", "-i", CONTENEDOR, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"];

function sql(q: string): string {
  return execFileSync("docker", ARGS_PSQL, { input: q, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}
function limpiar() {
  sql(`set session_replication_role = replica;
    create temp table zz_p as select id from public.va_presupuestos where referencia like '%zzvab3%';
    create temp table zz_o as select id from public.va_operaciones where nombre like '%zzvab3%' or presupuesto_id in (select id from zz_p);
    delete from public.va_importe_ajustes where operacion_id in (select id from zz_o);
    delete from public.va_movimientos where operacion_id in (select id from zz_o);
    delete from public.va_operaciones where id in (select id from zz_o);
    delete from public.va_presupuesto_items where presupuesto_id in (select id from zz_p);
    delete from public.va_presupuestos where id in (select id from zz_p);
    delete from public.va_opciones where nombre like 'zzvab3%' or categoria_id in (select id from public.va_categorias where nombre like 'zzvab3%');
    delete from public.va_categorias where nombre like 'zzvab3%';`);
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
const ip = () => `10.79.${Math.floor(++n / 250)}.${n % 250}`;
const P = (pesos: number) => Math.round(pesos * 100);

async function main() {
  assert.equal(sql("select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'va_operaciones' and column_name in ('precio_final', 'margen_objetivo');"), "2",
    "falta aplicar db/ventas-alquileres.sql con las copias de B3");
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
    ventas: await import("@/app/api/admin/ventas-alquileres/ventas/route"),
    venta: await import("@/app/api/admin/ventas-alquileres/presupuestos/[id]/venta/route"),
    presupuestos: await import("@/app/api/admin/ventas-alquileres/presupuestos/route"),
    presupuesto: await import("@/app/api/admin/ventas-alquileres/presupuestos/[id]/route"),
    estadoP: await import("@/app/api/admin/ventas-alquileres/presupuestos/[id]/estado/route"),
    catalogo: await import("@/app/api/admin/ventas-alquileres/catalogo/route"),
    op: await import("@/app/api/admin/ventas-alquileres/operaciones/[id]/route"),
    estado: await import("@/app/api/admin/ventas-alquileres/operaciones/[id]/estado/route"),
    movs: await import("@/app/api/admin/ventas-alquileres/operaciones/[id]/movimientos/route"),
    mov: await import("@/app/api/admin/ventas-alquileres/movimientos/[id]/route"),
    alquileres: await import("@/app/api/admin/ventas-alquileres/alquileres/route"),
  };
  const comoAdmin = { [ADMIN_COOKIE]: await createSessionToken("admin") };
  const comoStaff = { [ADMIN_COOKIE]: await createSessionToken("staff") };
  const hoy = hoyEnSim();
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
  const verP = async (id: string) => ok(await http(R.presupuesto.GET, "GET", `/api/admin/ventas-alquileres/presupuestos/${id}`, { id })).presupuesto as J;
  const verOp = async (id: string) => ok(await http(R.op.GET, "GET", `/api/admin/ventas-alquileres/operaciones/${id}`, { id })).operacion as J;
  const vender = (pid: string, clave: string, version: number, datos: J) =>
    http(R.venta.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${pid}/venta`, { id: pid, body: { clave, version, datos } });
  const estadoP = (pid: string, body: J) => http(R.estadoP.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${pid}/estado`, { id: pid, body });
  const estadoOp = (id: string, body: J) => http(R.estado.POST, "POST", `/api/admin/ventas-alquileres/operaciones/${id}/estado`, { id, body });
  const registrar = (id: string, datos: J) => http(R.movs.POST, "POST", `/api/admin/ventas-alquileres/operaciones/${id}/movimientos`, { id, body: { clave: randomUUID(), datos } });
  const anularMov = (id: string, motivo: string) => http(R.mov.POST, "POST", `/api/admin/ventas-alquileres/movimientos/${id}`, { id, body: { accion: "anular", motivo } });
  const ventasDe = (pid: string) => sql(`select count(*) filter (where anulada_en is null) || '/' || count(*) from public.va_operaciones where presupuesto_id = '${pid}';`);
  const contrato = (op: J) => {
    const db = JSON.parse(sql(`select public.va_operacion_cifras('${op.id}')::text;`)) as J;
    const c = op.cifras as J;
    assert.deepEqual([c.cobrado, c.costosReales, c.pendiente, c.resultado], [V.aCentavos(db.cobrado), V.aCentavos(db.costos_reales), V.aCentavos(db.pendiente), V.aCentavos(db.resultado)],
      `cifras de ${op.nombre}: ruta = base`);
  };

  // Catálogo y presupuestos de la suite.
  const cat = (body: J) => http(R.catalogo.POST, "POST", "/api/admin/ventas-alquileres/catalogo", { body });
  ok(await cat({ accion: "crear_categoria", datos: { nombre: `${MARCA} PC` } }), 201);
  let catalogo = ok(await http(R.catalogo.GET, "GET", "/api/admin/ventas-alquileres/catalogo")) as J;
  const catPc = (catalogo.categorias as J[]).find((c) => c.nombre === `${MARCA} PC`)!;
  ok(await cat({ accion: "crear_opcion", datos: { categoria_id: catPc.id, nombre: `${MARCA} PC gamer`, costo: "950000" } }), 201);
  catalogo = ok(await http(R.catalogo.GET, "GET", "/api/admin/ventas-alquileres/catalogo")) as J;
  const pc = (catalogo.opciones as J[]).find((o) => o.nombre === `${MARCA} PC gamer`)!;
  const datosP = (ref: string, extra: J = {}): J => ({
    referencia: `${MARCA} ${ref}`, cliente: "Juan Pérez", fecha: hoy, notas: null,
    items: [
      { categoria: `${MARCA} PC`, opcion_id: pc.id, descripcion: `${MARCA} PC gamer`, cantidad: 1, costo_unitario: "950000.00" },
      { categoria: null, opcion_id: null, descripcion: "Butaca y estructura", cantidad: 1, costo_unitario: "400000.00" },
    ],
    traslado_costo: "60000.00", traslado_cobro: "80000.00", instalacion_costo: "40000.00", instalacion_cobro: "70000.00",
    margen_objetivo: "15.00", precio_final: null, ...extra,
  });
  const crearP = async (ref: string, extra: J = {}, enviar = true) => {
    let p = ok(await http(R.presupuestos.POST, "POST", "/api/admin/ventas-alquileres/presupuestos", { body: { clave: randomUUID(), datos: datosP(ref, extra) } }), 201).presupuesto as J;
    if (enviar) p = ok(await estadoP(p.id, { accion: "enviar", version: p.version })).presupuesto;
    return p;
  };

  // ── 1) Permisos ───────────────────────────────────────────────────────
  {
    const id = randomUUID();
    const casos: Array<[unknown, string, string, unknown]> = [
      [R.ventas.GET, "GET", "/api/admin/ventas-alquileres/ventas", undefined],
      [R.venta.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${id}/venta`, { clave: randomUUID(), version: 1, datos: { fecha: hoy, importe_acordado: "1" } }],
    ];
    for (const [h, m, url, body] of casos) {
      assert.equal((await http(h, m, url, { cookies: {}, body, id })).status, 401, `${m} ${url} sin sesión`);
      assert.equal((await http(h, m, url, { cookies: { [ADMIN_COOKIE]: "falsa" }, body, id })).status, 401, `${m} ${url} cookie falsa`);
      assert.equal((await http(h, m, url, { cookies: comoStaff, body, id })).status, 403, `${m} ${url} staff`);
      if (m !== "GET") assert.equal((await http(h, m, url, { body, id, origen: "https://otro.example" })).status, 403, `${m} ${url} otro origen`);
    }
    falla(await vender(id, randomUUID(), 1, { fecha: hoy, importe_acordado: "1" }), 404, "presupuesto_no_encontrado");
    const noUuid = await http(R.venta.POST, "POST", "/api/admin/ventas-alquileres/presupuestos/x/venta", { id: "x", body: {} });
    assert.equal(noUuid.status, 404);
    falla(await http(R.venta.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${id}/venta`, { id, body: { clave: randomUUID(), version: 1, datos: { fecha: hoy, importe_acordado: "1", finalizar: true } } }), 400, "datos_invalidos:datos");
    assert.equal(sql(`select count(*) from public.va_operaciones where nombre like '${MARCA}%';`), "0", "nada se creó sin permiso");
    console.log("OK — (1) permisos: 401 sin sesión o con cookie falsa, 403 con staff y con otro origen; 404 y 400 con mensaje.");
  }

  // ── 2) Conversión completa: venta negociada con movimientos iniciales ──
  let gt = await crearP("Simulador GT");
  gt = ok(await http(R.presupuesto.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${gt.id}`, { id: gt.id, body: { version: gt.version, datos: datosP("Simulador GT", { precio_final: "1650000.00" }) } })).presupuesto;
  assert.deepEqual([gt.estado, gt.costoTotal, gt.precioFinal, gt.precioTotal], ["enviado", P(1_450_000), P(1_650_000), P(1_650_000)]);
  const objetivoGt = gt.precioObjetivo as number;
  assert.equal(objetivoGt, Number(V.precioObjetivo(P(1_450_000), 1500)), "precio objetivo = cálculo único");
  let venta: J;
  {
    const sinCostos = await crearP("Sin costos", { items: [], traslado_costo: "0.00", traslado_cobro: null, instalacion_costo: "0.00", instalacion_cobro: null }, false);
    falla(await vender(sinCostos.id, randomUUID(), sinCostos.version, { fecha: hoy, importe_acordado: "1000" }), 409, "presupuesto_incompleto");
    for (const [datos, status, codigo] of [
      [{ fecha: manana, importe_acordado: "1600000" }, 400, "datos_invalidos:fecha"],
      [{ fecha: hoy, importe_acordado: "0" }, 400, "datos_invalidos:importe_acordado"],
      [{ fecha: hoy, importe_acordado: "1600000", lugar: "x" }, 400, "datos_invalidos:lugar"],
    ] as Array<[J, number, string]>) falla(await vender(gt.id, randomUUID(), gt.version, datos), status, codigo);
    falla(await vender(gt.id, randomUUID(), gt.version - 1, { fecha: hoy, importe_acordado: "1600000" }), 409, "version_desactualizada");

    const r = ok(await vender(gt.id, randomUUID(), gt.version, {
      fecha: hoy, importe_acordado: "1600000", notas: "Entrega el viernes",
      ingresos: [{ fecha: hoy, concepto: "Anticipo", importe: "800000" }],
      costos: [{ fecha: hoy, concepto: "Compra de la PC", importe: "950000" }],
    }), 201);
    venta = r.operacion;
    assert.equal(r.repetida, false);
    // Las referencias, guardadas y separadas.
    assert.deepEqual([venta.tipo, venta.estado, venta.presupuestoId, venta.nombre, venta.cliente, venta.importeAcordado],
      ["venta", "en_curso", gt.id, `${MARCA} Simulador GT`, "Juan Pérez", P(1_600_000)]);
    assert.deepEqual([venta.costoEstimado, venta.precioObjetivo, venta.precioFinal, venta.margenObjetivoBp], [P(1_450_000), objetivoGt, P(1_650_000), 1500],
      "copias: costos estimados, precio objetivo, precio final y margen objetivo");
    const c = venta.cifras;
    assert.deepEqual([c.cobrado, c.pendiente, c.costosReales, c.resultado, c.provisional], [P(800_000), P(800_000), P(950_000), P(650_000), true]);
    assert.deepEqual([c.esperado.ganancia, c.objetivo.precio, c.objetivo.ganancia, c.objetivo.diferenciaPrecio],
      [P(150_000), objetivoGt, objetivoGt - P(1_450_000), P(1_600_000) - objetivoGt], "ganancia esperada al vender y diferencia respecto del precio objetivo");
    assert.equal(O.vistaEsperado(c), "solo_esperado", "en curso: sin «contra lo esperado»");
    contrato(venta);
    // El presupuesto, vendido y de solo lectura (salvo duplicar).
    const pv = await verP(gt.id);
    assert.deepEqual([pv.estado, pv.ventas.length, pv.ventas[0].id, pv.ventas[0].anulada], ["vendido", 1, venta.id, false]);
    falla(await http(R.presupuesto.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${gt.id}`, { id: gt.id, body: { version: pv.version, datos: datosP("Otro") } }), 409, "presupuesto_no_editable");
    for (const accion of ["enviar", "volver_borrador", "descartar"]) falla(await estadoP(gt.id, { accion, version: pv.version }), 409, "transicion_invalida");
    falla(await vender(gt.id, randomUUID(), pv.version, { fecha: hoy, importe_acordado: "1" }), 409, "presupuesto_no_vendible");
    console.log("OK — (2) conversión completa: venta negociada con anticipo y costo inicial, copias guardadas, presupuesto vendido y de solo lectura.");
  }

  // ── 3) Rollback ───────────────────────────────────────────────────────
  {
    const p = await crearP("Rollback");
    const intacto = () => sql(`select estado || '/' || version || '/' || (select count(*) from public.va_operaciones where presupuesto_id = '${p.id}') from public.va_presupuestos where id = '${p.id}';`);
    const antes = intacto();
    assert.equal(antes, `enviado/${p.version}/0`);
    const mal = falla(await vender(p.id, randomUUID(), p.version, {
      fecha: hoy, importe_acordado: "1700000",
      ingresos: [{ fecha: hoy, concepto: "Anticipo", importe: "500000" }, { fecha: manana, concepto: "Saldo", importe: "100" }],
    }), 400, "datos_invalidos:ingresos[2].fecha");
    assert.equal(mal.error, "Cobro 2: la fecha tiene que ser de hoy o anterior.");
    falla(await vender(p.id, randomUUID(), p.version, { fecha: hoy, importe_acordado: "1700000", costos: [{ fecha: hoy, concepto: "", importe: "1" }] }), 400, "datos_invalidos:costos[1].concepto");
    falla(await vender(p.id, randomUUID(), p.version, { fecha: hoy, importe_acordado: "1000", ingresos: [{ fecha: hoy, concepto: "Todo", importe: "1000.01" }] }), 409, "cobro_supera_acordado");
    assert.equal(intacto(), antes, "nada quedó: sin venta, enviado y la misma versión");
    // Falla forzada en el alta de un movimiento inicial, DESPUÉS de crear la venta: todo vuelve atrás.
    const forzada = sql(`begin;
      create function pg_temp.zz_falla() returns trigger language plpgsql as $$ begin raise exception 'zz_falla_forzada'; end $$;
      create trigger zz_falla_mov before insert on public.va_movimientos for each row when (new.concepto = 'Falla') execute function pg_temp.zz_falla();
      do $$ begin
        perform public.va_venta_registrar(gen_random_uuid(), '${p.id}', ${p.version},
          '{"fecha":"${hoy}","importe_acordado":"1700000","ingresos":[{"fecha":"${hoy}","concepto":"Anticipo","importe":"1"}],"costos":[{"fecha":"${hoy}","concepto":"Falla","importe":"1"}]}');
        raise exception 'no falló';
      exception when others then
        if sqlerrm <> 'zz_falla_forzada' then raise; end if;
      end $$;
      select 'estado=' || estado || ' ventas=' || (select count(*) from public.va_operaciones where presupuesto_id = '${p.id}') from public.va_presupuestos where id = '${p.id}';
      rollback;`);
    assert.equal(forzada.split("\n").filter(Boolean).pop(), "estado=enviado ventas=0", "la venta y el anticipo, ya insertados, se deshicieron");
    assert.equal(sql("select count(*) from pg_trigger where tgname = 'zz_falla_mov';"), "0");
    assert.equal(intacto(), antes);
    console.log("OK — (3) rollback: movimiento inicial inválido, cobros de más y falla forzada en el alta: sin venta, presupuesto enviado y misma versión.");
  }

  // ── 4) Reintentos, doble toque y conversiones simultáneas ─────────────
  {
    // Reintento y doble toque: la misma clave.
    const p = await crearP("Doble toque");
    const clave = randomUUID();
    const datos = { fecha: hoy, importe_acordado: "1705883", ingresos: [{ fecha: hoy, concepto: "Seña", importe: "100000" }] };
    const par = await Promise.all([vender(p.id, clave, p.version, datos), vender(p.id, clave, p.version, datos)]);
    assert.deepEqual(par.map((r) => r.status), [201, 201]);
    assert.equal(par[0].json.operacion.id, par[1].json.operacion.id, "doble toque: la misma venta");
    assert.deepEqual(par.map((r) => r.json.repetida).sort(), [false, true]);
    const otra = ok(await vender(p.id, clave, p.version, datos), 201);
    assert.deepEqual([otra.operacion.id, otra.repetida], [par[0].json.operacion.id, true], "reintento: la misma");
    assert.equal(ventasDe(p.id), "1/1");
    assert.equal(sql(`select count(*) || '/' || sum(importe) from public.va_movimientos where operacion_id = '${otra.operacion.id}';`), "1/100000.00", "un solo anticipo");
    falla(await vender(gt.id, clave, 99, datos), 409, "clave_reutilizada");

    // Dos conversiones con claves distintas, en paralelo por las rutas.
    const q = await crearP("Paralelo");
    const dos = await Promise.all([
      vender(q.id, randomUUID(), q.version, { fecha: hoy, importe_acordado: "1700000" }),
      vender(q.id, randomUUID(), q.version, { fecha: hoy, importe_acordado: "1650000" }),
    ]);
    assert.deepEqual(dos.map((r) => r.status).sort(), [201, 409]);
    assert.equal(dos.find((r) => r.status === 409)!.json.codigo, "presupuesto_no_vendible");
    assert.equal(ventasDe(q.id), "1/1", "una sola venta vigente");

    // Carrera REAL: la sesión A vende y espera 2 s ANTES del commit, con el presupuesto bloqueado.
    const r = await crearP("Carrera");
    const sesionA = spawn("docker", ARGS_PSQL, { stdio: ["pipe", "pipe", "pipe"] });
    let salidaA = "";
    sesionA.stdout.on("data", (d) => (salidaA += d));
    sesionA.stderr.on("data", (d) => (salidaA += d));
    const finA = new Promise<number>((res) => sesionA.on("close", (code) => res(code ?? -1)));
    sesionA.stdin.end(`begin;
      select public.va_venta_registrar(gen_random_uuid(), '${r.id}', ${r.version}, '{"fecha":"${hoy}","importe_acordado":"1700000"}') is not null;
      select pg_sleep(2) /* va_carrera_b3 */;
      commit;`);
    for (let i = 0; ; i++) {
      if (sql(`select count(*) from pg_stat_activity where pid <> pg_backend_pid() and state = 'active' and query like '%va\\_carrera\\_b3%';`) === "1") break;
      assert.ok(i < 100, "la sesión A no llegó a la espera");
      await new Promise((res) => setTimeout(res, 100));
    }
    const t0 = Date.now();
    const b = await vender(r.id, randomUUID(), r.version, { fecha: hoy, importe_acordado: "1600000", ingresos: [{ fecha: hoy, concepto: "Seña", importe: "1" }] });
    const esperoB = Date.now() - t0;
    assert.equal(await finA, 0, salidaA);
    falla(b, 409, "presupuesto_no_vendible");
    assert.ok(esperoB >= 900, `B esperó el commit de A (${esperoB} ms)`);
    assert.equal(ventasDe(r.id), "1/1");
    assert.equal(sql(`select count(*) from public.va_movimientos m join public.va_operaciones o on o.id = m.operacion_id where o.presupuesto_id = '${r.id}';`), "0", "la seña de B no quedó");
    // Control: sin la sesión A, la venta entra enseguida.
    const libre = await crearP("Control");
    const t1 = Date.now();
    ok(await vender(libre.id, randomUUID(), libre.version, { fecha: hoy, importe_acordado: "1700000" }), 201);
    assert.ok(Date.now() - t1 < esperoB, "la espera de B vino del bloqueo de A");
    // La base garantiza una sola vigente por presupuesto aunque se esquive la RPC.
    assert.match(sql(`select indexdef from pg_indexes where indexname = 'va_operaciones_presupuesto_uq';`), /UNIQUE .*\(presupuesto_id\) WHERE \(anulada_en IS NULL\)/);
    console.log(`OK — (4) doble toque y reintentos = una venta; en paralelo una sola prospera; carrera real: B esperó ${esperoB} ms y se rechazó, sin su seña.`);
  }

  // ── 5) Conservación: catálogo, anulación, nueva edición y nueva venta ─
  {
    // Cambiar el costo del catálogo y desactivarlo no toca ni el presupuesto vendido ni la venta.
    const antesVenta = JSON.stringify(await verOp(venta.id));
    const antesP = JSON.stringify(await verP(gt.id));
    ok(await cat({ accion: "editar_opcion", id: pc.id, version: pc.version, datos: { nombre: pc.nombre, costo: "1100000" } }));
    catalogo = ok(await http(R.catalogo.GET, "GET", "/api/admin/ventas-alquileres/catalogo")) as J;
    const pc2 = (catalogo.opciones as J[]).find((o) => o.id === pc.id)!;
    ok(await cat({ accion: "desactivar_opcion", id: pc.id, version: pc2.version }));
    assert.equal(JSON.stringify(await verOp(venta.id)), antesVenta, "la venta no cambió");
    assert.equal(JSON.stringify(await verP(gt.id)), antesP, "el presupuesto vendido no cambió");

    // Anular la venta: primero sus movimientos (quedan a la vista), después la venta.
    falla(await estadoOp(venta.id, { accion: "anular", version: venta.version, motivo: "El cliente desistió" }), 409, "operacion_con_movimientos");
    for (const m of (await verOp(venta.id)).movimientos as J[]) ok(await anularMov(m.id, "Devolución"));
    venta = ok(await estadoOp(venta.id, { accion: "anular", version: venta.version, motivo: "El cliente desistió" })).operacion;
    assert.deepEqual([O.estadoVisible(venta as Parameters<typeof O.estadoVisible>[0]), venta.anuladaMotivo, venta.movimientos.length, venta.movimientos.every((m: J) => m.anuladoEn)],
      ["anulada", "El cliente desistió", 2, true], "conserva sus registros");
    const copias = (v: J) => [v.costoEstimado, v.precioObjetivo, v.precioFinal, v.margenObjetivoBp, v.importeAcordado, v.fecha, v.nombre];
    const copiasAnulada = copias(venta);
    let pv = await verP(gt.id);
    assert.deepEqual([pv.estado, pv.ventas.map((v: J) => v.anulada)], ["enviado", [true]], "el presupuesto vuelve a enviado y enlaza la anulada");

    // Editar el presupuesto (otro margen, otro precio final, otras líneas) y volver a venderlo.
    pv = ok(await http(R.presupuesto.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${gt.id}`, { id: gt.id, body: {
      version: pv.version, datos: datosP("Simulador GT v2", { margen_objetivo: "20.00", precio_final: "1900000.00",
        items: [{ categoria: null, opcion_id: null, descripcion: "PC nueva", cantidad: 1, costo_unitario: "1100000.00" }, { categoria: null, opcion_id: null, descripcion: "Butaca", cantidad: 1, costo_unitario: "400000.00" }] }),
    } })).presupuesto;
    assert.deepEqual([pv.costoTotal, pv.margenBp, pv.precioFinal], [P(1_600_000), 2000, P(1_900_000)]);
    assert.deepEqual(copias(await verOp(venta.id)), copiasAnulada, "la venta anulada conserva sus referencias");
    const nueva = ok(await vender(gt.id, randomUUID(), pv.version, { fecha: hoy, importe_acordado: "1900000" }), 201).operacion;
    assert.deepEqual([nueva.nombre, nueva.costoEstimado, nueva.precioObjetivo, nueva.precioFinal, nueva.margenObjetivoBp],
      [`${MARCA} Simulador GT v2`, P(1_600_000), pv.precioObjetivo, P(1_900_000), 2000], "la nueva venta copia el presupuesto de hoy");
    assert.deepEqual(copias(await verOp(venta.id)), copiasAnulada, "y la anulada sigue igual");
    assert.equal(ventasDe(gt.id), "1/2");
    const ventasP = (await verP(gt.id)).ventas as J[];
    assert.deepEqual(ventasP.map((v) => [v.id, v.anulada]), [[nueva.id, false], [venta.id, true]]);
    contrato(nueva);
    // La verificación revisa las copias de las ventas vigentes (la anulada ya no coincide con el presupuesto, a propósito).
    assert.equal(sql(`select count(*) from public.va_operaciones o join public.va_presupuestos p on p.id = o.presupuesto_id
      where o.id = '${venta.id}' and (o.costo_estimado <> p.costo_total or o.precio_final is distinct from p.precio_final);`), "1");
    console.log("OK — (5) conservación: el catálogo no toca nada; anulada con sus registros; el presupuesto se edita y se vende de nuevo sin alterar la anulada.");
  }

  // ── 6) Venta a pérdida con cobro parcial; cierre con saldo; reabrir ───
  let perdida: J;
  {
    const p = await crearP("Liquidación");
    perdida = ok(await vender(p.id, randomUUID(), p.version, {
      fecha: hoy, importe_acordado: "1300000", ingresos: [{ fecha: hoy, concepto: "Seña", importe: "300000" }],
    }), 201).operacion;
    assert.deepEqual([perdida.cifras.esperado.ganancia, perdida.cifras.objetivo.diferenciaPrecio < 0], [-P(150_000), true], "a pérdida contra los costos estimados");
    perdida = ok(await registrar(perdida.id, { tipo: "costo", fecha: hoy, concepto: "Compra", importe: "1380000" }), 201).operacion;
    perdida = ok(await estadoOp(perdida.id, { accion: "finalizar", version: perdida.version })).operacion;
    const c = perdida.cifras;
    assert.deepEqual([perdida.estado, c.provisional, c.cobrado, c.pendiente, c.resultado, O.vistaEsperado(c)],
      ["finalizada", false, P(300_000), P(1_000_000), -P(80_000), "comparacion"], "finalizada con saldo y resultado negativo");
    assert.deepEqual([c.esperado.diferencia, c.objetivo.diferencia], [-P(80_000) + P(150_000), -P(80_000) - c.objetivo.ganancia]);
    falla(await registrar(perdida.id, { tipo: "costo", fecha: hoy, concepto: "Flete", importe: "50000" }), 409, "operacion_finalizada");
    perdida = ok(await registrar(perdida.id, { tipo: "ingreso", fecha: hoy, concepto: "Saldo", importe: "1000000" }), 201).operacion;
    assert.deepEqual([perdida.estado, perdida.cifras.pendiente], ["finalizada", 0], "cobro posterior sin reabrir");
    perdida = ok(await estadoOp(perdida.id, { accion: "reabrir", version: perdida.version })).operacion;
    perdida = ok(await registrar(perdida.id, { tipo: "costo", fecha: hoy, concepto: "Flete", importe: "50000" }), 201).operacion;
    perdida = ok(await estadoOp(perdida.id, { accion: "finalizar", version: perdida.version })).operacion;
    assert.equal(perdida.cifras.resultado, -P(130_000));
    // Editar la venta: bajar el importe exige motivo; no debajo de lo cobrado.
    perdida = ok(await estadoOp(perdida.id, { accion: "reabrir", version: perdida.version })).operacion;
    falla(await http(R.op.PUT, "PUT", `/api/admin/ventas-alquileres/operaciones/${perdida.id}`, { id: perdida.id, body: { version: perdida.version, datos: { importe_acordado: "1200000" } } }), 409, "acordado_menor_que_cobrado");
    falla(await http(R.op.PUT, "PUT", `/api/admin/ventas-alquileres/operaciones/${perdida.id}`, { id: perdida.id, body: { version: perdida.version, datos: { fecha: manana } } }), 400, "datos_invalidos:fecha");
    falla(await http(R.op.PUT, "PUT", `/api/admin/ventas-alquileres/operaciones/${perdida.id}`, { id: perdida.id, body: { version: perdida.version, datos: { costo_estimado: "1" } } }), 400, "datos_invalidos:costo_estimado");
    perdida = ok(await estadoOp(perdida.id, { accion: "finalizar", version: perdida.version })).operacion;
    contrato(perdida);
    console.log("OK — (6) a pérdida con cobro parcial: cierre con saldo, costos bloqueados, cobro posterior, reabrir para costos; edición con las reglas de la base.");
  }

  // ── 7) Listado y resumen de ventas ────────────────────────────────────
  {
    const listar = async (q: string) => ok(await http(R.ventas.GET, "GET", `/api/admin/ventas-alquileres/ventas?${q}`)).ventas as J[];
    const marca = `q=${encodeURIComponent(MARCA)}`;
    const vigentes = await listar(marca);
    const nombres = (fs: J[]) => fs.map((f) => String(f.nombre).replace(`${MARCA} `, "")).sort();
    assert.deepEqual(nombres(vigentes), ["Carrera", "Control", "Doble toque", "Liquidación", "Paralelo", "Simulador GT v2"],
      "las vigentes; ni la anulada ni los presupuestos sin venta (Rollback, Sin costos)");
    assert.deepEqual(nombres(await listar(`${marca}&estado=anulada`)), ["Simulador GT"]);
    assert.deepEqual(nombres(await listar(`${marca}&estado=finalizada`)), ["Liquidación"]);
    assert.ok(vigentes.every((f) => f.tipo === "venta"));
    assert.deepEqual(nombres(await listar(`q=${encodeURIComponent(`${MARCA} LIQUIDACION`)}`)), ["Liquidación"], "sin tildes ni mayúsculas");
    assert.deepEqual(nombres(await listar(`${marca}&desde=${sumarDias(hoy, 1)}`)), [], "por fecha de venta");
    for (const q of ["estado=todas", "desde=2026-02-30", `q=${"x".repeat(101)}`]) falla(await http(R.ventas.GET, "GET", `/api/admin/ventas-alquileres/ventas?${q}`), 400, "datos_invalidos:datos");
    // Resumen de lo listado = SQL sobre las mismas ventas; el objetivo, sobre conjuntos equivalentes.
    const r = O.resumenListado(vigentes as never, O.PERIODO_COMPLETO);
    const ids = vigentes.map((f) => `'${f.id}'`).join(",");
    const [acordado, cobrado, costos, resFinal, resProv, difPrecio, finOps, finRes, finGanObj] = sql(`select sum(o.importe_acordado), sum(m.cob), sum(m.cos),
        coalesce(sum(o.importe_acordado - m.cos) filter (where o.estado = 'finalizada'), 0), coalesce(sum(o.importe_acordado - m.cos) filter (where o.estado = 'en_curso'), 0),
        sum(o.importe_acordado - o.precio_objetivo), count(*) filter (where o.estado = 'finalizada'),
        coalesce(sum(o.importe_acordado - m.cos) filter (where o.estado = 'finalizada'), 0),
        coalesce(sum(o.precio_objetivo - o.costo_estimado) filter (where o.estado = 'finalizada'), 0)
      from public.va_operaciones o cross join lateral (select coalesce(sum(importe) filter (where tipo = 'ingreso'), 0) cob, coalesce(sum(importe) filter (where tipo = 'costo'), 0) cos
        from public.va_movimientos where operacion_id = o.id and anulado_en is null) m where o.id in (${ids});`).split("|");
    assert.deepEqual([r.acordado, r.cobrado, r.costosReales, r.resultadoFinal, r.resultadoProvisional, r.objetivo.diferenciaPrecio],
      [acordado, cobrado, costos, resFinal, resProv, difPrecio].map((x) => V.aCentavos(x)), "resumen = SQL");
    assert.deepEqual([r.cantidad, r.objetivo.operaciones, r.esperado.operaciones], [6, 6, 6], "todas las ventas tienen estimación y precio objetivo");
    assert.deepEqual([r.objetivo.finalizadas.operaciones, r.objetivo.finalizadas.resultado, r.objetivo.finalizadas.ganancia],
      [Number(finOps), V.aCentavos(finRes), V.aCentavos(finGanObj)], "contra el margen objetivo, solo las finalizadas");
    assert.deepEqual([r.esperado.finalizadas.operaciones, r.esperado.finalizadas.resultado], [Number(finOps), V.aCentavos(finRes)], "contra lo esperado, el mismo conjunto");
    assert.equal(O.resumenListado((await listar(`${marca}&estado=anulada`)) as never, O.PERIODO_COMPLETO).cantidad, 0, "las anuladas no suman");
    console.log("OK — (7) listado de ventas: vigentes, anuladas aparte, sin presupuestos sin venta; resumen = SQL y objetivo sobre conjuntos equivalentes.");
  }

  // ── 8) Independencia ──────────────────────────────────────────────────
  {
    assert.equal(huellaAjena(), huellaAntes, "ninguna tabla fuera de va_* cambió (Finanzas, con md5 de cada fin_*)");
    ok(await http(R.alquileres.GET, "GET", "/api/admin/ventas-alquileres/alquileres"));
    ok(await http(R.presupuestos.GET, "GET", "/api/admin/ventas-alquileres/presupuestos"));
    const verificacion = sql(readFileSync("db/ventas-alquileres.verificacion.sql", "utf8")).split("\n").find((l) => l.startsWith("RESULTADO VA-B0"));
    assert.ok(verificacion && /\|t\|34 de 34$/.test(verificacion), `verificación con los datos de B3: ${verificacion}`);
    console.log("OK — (8) independencia: Finanzas y el resto intactos; alquileres y presupuestos responden; verificación 25/25 con ventas vigentes y anuladas.");
  }

  limpiar();
  assert.equal(sql(`select count(*) from public.va_presupuestos where referencia like '%zzvab3%';`), "0");
  console.log("OK — ventasAlquileres B3 por las rutas reales: permisos, conversión atómica, rollback, doble toque, carrera, conservación, pérdida, listado e independencia.");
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
