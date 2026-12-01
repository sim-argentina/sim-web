// GUARDIÁN: esta suite escribe en la base. Si el destino no es una base de pruebas aislada,
// el proceso aborta acá, antes de la primera escritura. Ver lib/guardiaPruebas.ts.
import "@/lib/guardiaPruebas.activar";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";

// Integración de IVA, productos en dólares y cotización (db/ventas-alquileres-iva-usd.sql) por las
// RUTAS REALES contra la base LOCAL, con la sesión del panel simulada en next/headers. Nunca se
// consulta DolarHoy: la red hacia dolarhoy.com queda bloqueada y la consulta se inyecta.
//   1) permisos de la cotización (401, 403 staff, 403 otro origen, 400) y de las tablas nuevas;
//   2) contrato SQL = TypeScript al centavo: IVA de compra, dólares a pesos, IVA de venta, parte de
//      IVA de los cobros y va_calcular con IVA (casos al azar y los bordes);
//   3) cotización: caché de 5 minutos, «Actualizar» con mínimo de 30 segundos, fuente caída o
//      inválida (sin inventar valores), última válida como «anterior», sin ninguna, rango y filas
//      inmutables;
//   4) catálogo en dólares y con IVA: costo = base × 1,21, desmarcar vuelve a la base, la forma
//      anterior no toca una opción en dólares;
//   5) presupuesto: sin cotización no hay líneas en dólares (los de pesos siguen), cotización
//      vencida solo con confirmación, la cotización fijada se usa para las líneas nuevas,
//      «Actualizar dólar del presupuesto» explícito, el catálogo y el dólar de hoy no tocan lo
//      guardado, duplicar conserva la cotización;
//   6) venta con IVA, el ejemplo obligatorio: costos 850.000 al 15 % → sin IVA 1.000.000, IVA
//      210.000, total 1.210.000, ganancia 150.000; anticipo 605.000 → pendiente 605.000; cobros
//      parciales, corrección, anulación y cierre exacto; finalizar con saldo y cobrar después;
//      ajustar el acordado con el mismo IVA no toca los cobros guardados y recalcula su reparto;
//   6b) con cobros vigentes el IVA de venta no se agrega ni se quita (RPC y trigger); corregir y
//      anular cobros siguen igual; sin cobros vigentes vuelve a poder cambiarse; los costos no lo fijan;
//   7) venta en dólares: copia la cotización y el IVA de compra; anulada, el presupuesto se
//      actualiza y se revende, y la anulada conserva sus referencias;
//   8) alquileres sin IVA ni dólar; listado y resumen = SQL; Finanzas intacta; verificación 34/34.
//
// Ejecutar: node scripts/pruebas/correr-mutantes.mjs lib/ventasAlquileresIvaUsd.integration.ts

const MARCA = `zzvaiu${Date.now().toString(36)}`;
const CONTENEDOR = process.env.SIM_TEST_CONTENEDOR_DB || "supabase_db_sim-web-pruebas";
assert.match(CONTENEDOR, /^supabase_db_[a-z0-9-]+$/);
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://x").hostname), "solo contra el stack local");
const ORIGEN = "https://simexperience.com.ar";
const ARGS_PSQL = ["exec", "-i", CONTENEDOR, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"];

// Nada sale hacia DolarHoy desde esta suite.
const fetchOriginal = globalThis.fetch;
globalThis.fetch = ((entrada: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
  if (/dolarhoy\.com/i.test(url)) return Promise.reject(new Error("red hacia DolarHoy bloqueada en las pruebas"));
  return fetchOriginal(entrada, init);
}) as typeof fetch;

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
    create temp table zz_p as select id from public.va_presupuestos where referencia like '%zzvaiu%';
    create temp table zz_o as select id from public.va_operaciones where nombre like '%zzvaiu%' or presupuesto_id in (select id from zz_p);
    delete from public.va_importe_ajustes where operacion_id in (select id from zz_o);
    delete from public.va_movimientos where operacion_id in (select id from zz_o);
    delete from public.va_operaciones where id in (select id from zz_o);
    delete from public.va_presupuesto_items where presupuesto_id in (select id from zz_p);
    delete from public.va_presupuestos where id in (select id from zz_p);
    delete from public.va_opciones where nombre like 'zzvaiu%' or categoria_id in (select id from public.va_categorias where nombre like 'zzvaiu%');
    delete from public.va_categorias where nombre like 'zzvaiu%';
    -- La base local es de pruebas: las cotizaciones que nadie referencia son de las suites.
    delete from public.va_cotizaciones c where not exists (select 1 from public.va_presupuestos p where p.cotizacion_id = c.id)
      and not exists (select 1 from public.va_operaciones o where o.cotizacion_id = c.id);`);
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
const ip = () => `10.81.${Math.floor(++n / 250)}.${n % 250}`;
const P = (pesos: number) => Math.round(pesos * 100);

/** Una página con la forma de la de DolarHoy (la suite no usa la red). */
const paginaBlue = (venta: string, compra: string, actualizado = "Actualizado por última vez: 01/12/26 02:47 PM", titulo = "Dólar Blue, Cotización del dólar Blue | Dolarhoy.com") =>
  `<!doctype html><html><head><title>${titulo}</title></head><body><div class="cotizacion_moneda"><div class="bloque_titulo"><div class="titulo_divider"><h1>Dólar Blue, Cotización del dólar Blue.</h1></div></div>` +
  `<div class="tile is-ancestor is-vertical"><div class="tile cotizacion_value"><div class="tile is-parent is-4"><div class="tile is-child title">Dólar Libre</div></div><div class="tile is-parent is-8">` +
  `<div class="tile is-child"><div class="topic">Compra</div><div class="value">${compra}</div></div><div class="tile is-child"><div class="topic">Venta</div><div class="value">${venta}</div></div></div></div>` +
  `<div class="tile update"><div class="tile is-parent"><div class="tile is-child"><span>${actualizado}</span></div></div></div></div></div></body></html>`;

async function main() {
  assert.equal(sql("select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'va_cotizaciones';"), "1",
    "falta aplicar db/ventas-alquileres-iva-usd.sql en la base local");
  limpiar();
  assert.equal(sql("select count(*) from public.va_cotizaciones;"), "0",
    "la base local tiene cotizaciones usadas por presupuestos o ventas que no son de esta suite (¿una prueba manual?): borrá esos datos va_* de la base local para correrla");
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
  const { hoyEnSim } = await import("@/lib/agenda");
  const V = await import("@/lib/ventasAlquileres");
  const O = await import("@/lib/ventasAlquileresOperaciones");
  const CS = await import("@/lib/ventasAlquileresCotizacionServer");
  const { createClient } = await import("@supabase/supabase-js");
  const R = {
    cotizacion: await import("@/app/api/admin/ventas-alquileres/cotizacion/route"),
    catalogo: await import("@/app/api/admin/ventas-alquileres/catalogo/route"),
    presupuestos: await import("@/app/api/admin/ventas-alquileres/presupuestos/route"),
    presupuesto: await import("@/app/api/admin/ventas-alquileres/presupuestos/[id]/route"),
    estadoP: await import("@/app/api/admin/ventas-alquileres/presupuestos/[id]/estado/route"),
    venta: await import("@/app/api/admin/ventas-alquileres/presupuestos/[id]/venta/route"),
    ventas: await import("@/app/api/admin/ventas-alquileres/ventas/route"),
    op: await import("@/app/api/admin/ventas-alquileres/operaciones/[id]/route"),
    estado: await import("@/app/api/admin/ventas-alquileres/operaciones/[id]/estado/route"),
    movs: await import("@/app/api/admin/ventas-alquileres/operaciones/[id]/movimientos/route"),
    mov: await import("@/app/api/admin/ventas-alquileres/movimientos/[id]/route"),
    alquileres: await import("@/app/api/admin/ventas-alquileres/alquileres/route"),
  };
  const comoAdmin = { [ADMIN_COOKIE]: await createSessionToken("admin") };
  const comoStaff = { [ADMIN_COOKIE]: await createSessionToken("staff") };
  const hoy = hoyEnSim();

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
  const cat = (body: J) => http(R.catalogo.POST, "POST", "/api/admin/ventas-alquileres/catalogo", { body });
  const crearP = (datos: J) => http(R.presupuestos.POST, "POST", "/api/admin/ventas-alquileres/presupuestos", { body: { clave: randomUUID(), datos } });
  const guardarP = (p: J, datos: J) => http(R.presupuesto.PUT, "PUT", `/api/admin/ventas-alquileres/presupuestos/${p.id}`, { id: p.id, body: { version: p.version, datos } });
  const verP = async (id: string) => ok(await http(R.presupuesto.GET, "GET", `/api/admin/ventas-alquileres/presupuestos/${id}`, { id })).presupuesto as J;
  const verOp = async (id: string) => ok(await http(R.op.GET, "GET", `/api/admin/ventas-alquileres/operaciones/${id}`, { id })).operacion as J;
  const vender = (p: J, datos: J, clave = randomUUID()) =>
    http(R.venta.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${p.id}/venta`, { id: p.id, body: { clave, version: p.version, datos } });
  const estadoOp = (id: string, body: J) => http(R.estado.POST, "POST", `/api/admin/ventas-alquileres/operaciones/${id}/estado`, { id, body });
  const registrar = (id: string, datos: J) => http(R.movs.POST, "POST", `/api/admin/ventas-alquileres/operaciones/${id}/movimientos`, { id, body: { clave: randomUUID(), datos } });
  const corregir = (id: string, datos: J) => http(R.mov.POST, "POST", `/api/admin/ventas-alquileres/movimientos/${id}`, { id, body: { accion: "corregir", clave: randomUUID(), datos } });
  const anularMov = (id: string, motivo: string) => http(R.mov.POST, "POST", `/api/admin/ventas-alquileres/movimientos/${id}`, { id, body: { accion: "anular", motivo } });
  const contrato = (op: J) => {
    const db = JSON.parse(sql(`select public.va_operacion_cifras('${op.id}')::text;`)) as J;
    const c = op.cifras as J;
    assert.deepEqual(
      [c.cobrado, c.cobradoIva, c.cobradoSinIva, c.costosReales, c.pendiente, c.resultado, c.ivaVenta, c.totalCliente],
      ["cobrado", "cobrado_iva", "cobrado_sin_iva", "costos_reales", "pendiente", "resultado", "iva_venta", "total_cliente"].map((k) => V.aCentavos(db[k])),
      `cifras de ${op.nombre}: ruta = base`);
  };
  const editarOp = (op: J, datos: J) => http(R.op.PUT, "PUT", `/api/admin/ventas-alquileres/operaciones/${op.id}`, { id: op.id, body: { version: op.version, datos } });
  /** Los movimientos tal como están guardados (id, importe y anulación). */
  const movimientosGuardados = (id: string) => sql(`select string_agg(id || ':' || tipo || ':' || importe || ':' || coalesce(anulado_en::text, '-'), ',' order by id)
    from public.va_movimientos where operacion_id = '${id}';`);
  /** Venta coherente: IVA = 21 % del acordado, total = acordado + IVA, pendiente = total − cobrado, reparto que suma. */
  const coherente = (op: J, acordado: number) => {
    const c = op.cifras as J;
    const iva = op.ivaVenta ? V.ivaDeVenta(acordado) : 0;
    assert.deepEqual([c.acordado, c.ivaVenta, c.totalCliente, c.pendiente, c.cobradoIva + c.cobradoSinIva, c.cobradoIva],
      [acordado, iva, acordado + iva, acordado + iva - c.cobrado, c.cobrado, V.cobroIva(c.cobrado, acordado + iva, iva)], `${op.nombre}: coherente`);
    const reparto = O.desgloseDeCobros(op as never);
    assert.equal(reparto.reduce((s, d) => s + d.iva, 0), c.cobradoIva, "el reparto suma el IVA cobrado");
    assert.ok(reparto.every((d) => d.base + d.iva === d.importe), "cada cobro conserva su importe");
    contrato(op);
  };
  const cotizacionFresca = async (venta = "1665.00", compra = "1645.00") => {
    const { data, error } = await createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
      .rpc("va_cotizacion_registrar", { p_datos: { venta, compra, publicada_texto: `${MARCA} fresca`, publicada_en: null } });
    assert.ok(!error && data, error?.message);
    return data as J;
  };
  const cotizacionVieja = (venta: string, horas: number) =>
    sql(`insert into public.va_cotizaciones (fuente, url, venta, compra, publicada_texto, consultada_en)
      values ('dolarhoy_blue_venta', 'https://dolarhoy.com/cotizaciondolarblue', ${venta}, ${venta} - 20, '${MARCA} vieja', now() - interval '${horas} hours') returning id;`);

  // ── 1) Permisos ───────────────────────────────────────────────────────
  {
    for (const [m, h, body] of [["GET", R.cotizacion.GET, undefined], ["POST", R.cotizacion.POST, { accion: "actualizar" }]] as const) {
      assert.equal((await http(h, m, "/api/admin/ventas-alquileres/cotizacion", { cookies: {}, body })).status, 401, `${m} cotización sin sesión`);
      assert.equal((await http(h, m, "/api/admin/ventas-alquileres/cotizacion", { cookies: { [ADMIN_COOKIE]: "falsa" }, body })).status, 401, `${m} cookie falsa`);
      assert.equal((await http(h, m, "/api/admin/ventas-alquileres/cotizacion", { cookies: comoStaff, body })).status, 403, `${m} staff`);
    }
    assert.equal((await http(R.cotizacion.POST, "POST", "/api/admin/ventas-alquileres/cotizacion", { body: { accion: "actualizar" }, origen: "https://otro.example" })).status, 403, "otro origen");
    falla(await http(R.cotizacion.POST, "POST", "/api/admin/ventas-alquileres/cotizacion", { body: { accion: "borrar" } }), 400, "datos_invalidos:datos");
    falla(await http(R.cotizacion.POST, "POST", "/api/admin/ventas-alquileres/cotizacion", { body: { accion: "actualizar", venta: "1" } }), 400, "datos_invalidos:datos");
    // La API de la base: anon y authenticated no ven ni ejecutan nada nuevo; service_role solo lee la tabla.
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    const svc = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
    assert.ok((await anon.from("va_cotizaciones").select("id")).error, "anon no lee cotizaciones");
    assert.ok((await anon.rpc("va_cotizacion_registrar", { p_datos: { venta: "1500" } })).error, "anon no registra cotizaciones");
    assert.ok((await svc.from("va_cotizaciones").insert({ fuente: "dolarhoy_blue_venta", url: "https://dolarhoy.com/cotizaciondolarblue", venta: 1 })).error, "service_role no escribe la tabla");
    for (const f of ["va_con_iva_compra", "va_a_pesos", "va_iva_venta", "va_cobro_iva", "va_moneda"]) {
      assert.ok((await svc.rpc(f, {})).error, `${f} es interna`);
    }
    console.log("OK — (1) permisos: cotización 401/403/400; tabla y funciones nuevas cerradas a la API (service_role solo lee y registra por RPC).");
  }

  // ── 2) Contrato SQL = TypeScript ──────────────────────────────────────
  {
    let semilla = 977;
    const azar = (k: number) => {
      semilla = (semilla * 1103515245 + 12345) % 2147483648;
      return semilla % k;
    };
    const casos: Array<{ base: number; iva: boolean; cot: number; cobrado: number; total: number; ivaV: number }> = [];
    for (let i = 0; i < 600; i++) {
      const base = [0, 1, 4, 5, 50, 99, 100][i] ?? azar(2_000_000_000);
      const total = 1 + azar(1_200_000_000);
      const ivaV = azar(total + 1);
      casos.push({ base, iva: azar(2) === 1, cot: 10_000 + azar(9_990_001), cobrado: azar(total + 1), total, ivaV });
    }
    const filas = sql(`select public.va_con_iva_compra(b / 100.0, i) || '|' || public.va_a_pesos(b / 100.0, c / 100.0) || '|' || public.va_iva_venta(b / 100.0) || '|' || public.va_cobro_iva(k / 100.0, t / 100.0, v / 100.0)
      from (values ${casos.map((x) => `(${x.base}::numeric, ${x.iva}, ${x.cot}::numeric, ${x.cobrado}::numeric, ${x.total}::numeric, ${x.ivaV}::numeric, ${casos.indexOf(x)})`).join(", ")}) as t(b, i, c, k, t, v, o) order by o;`).split("\n");
    casos.forEach((x, i) => {
      const [con, pesos, ivaV, parte] = filas[i].split("|").map((s) => V.aCentavos(s));
      assert.deepEqual([con, pesos, ivaV, parte], [V.conIvaCompra(x.base, x.iva), V.aPesos(x.base, x.cot), V.ivaDeVenta(x.base), V.cobroIva(x.cobrado, x.total, x.ivaV)],
        `caso ${i}: ${JSON.stringify(x)}`);
    });
    // va_calcular con IVA de venta = calcularPresupuesto, incluidos los errores.
    for (let i = 0; i < 150; i++) {
      const lineas = Array.from({ length: azar(4) }, () => ({ cantidad: 1 + azar(50), costoUnitario: azar(50_000_000_00) }));
      const e: Parameters<typeof V.calcularPresupuesto>[0] = {
        lineas, traslado: { costo: azar(1_000_000_00), cobro: azar(3) === 0 ? azar(500_000_00) : null }, instalacion: { costo: azar(1_000_000_00), cobro: null },
        margenBp: azar(9001), precioFinal: azar(4) === 0 ? 1 + azar(3_000_000_000_00) : null, ivaVenta: azar(2) === 1,
      };
      const ts = V.calcularPresupuesto(e);
      let db: J | null = null;
      let codigo: string | null = null;
      try {
        db = JSON.parse(sql(`select public.va_calcular('${JSON.stringify(V.datosCalculoParaRpc(e)).replace(/'/g, "''")}'::jsonb)::text;`));
      } catch (err) {
        codigo = /ERROR:\s+([^\n]+)/.exec(String((err as { stderr?: string }).stderr ?? ""))?.[1]?.trim() ?? "?";
      }
      if (ts.ok) {
        assert.ok(db, `caso ${i}: la base falló con ${codigo}`);
        assert.deepEqual([ts.valor.precioTotal, ts.valor.ivaVenta, ts.valor.totalCliente, ts.valor.costoTotal],
          [V.aCentavos(db.precio_total), V.aCentavos(db.iva_venta), V.aCentavos(db.total_cliente), V.aCentavos(db.costo_total)], `caso ${i}`);
      } else assert.equal(codigo, ts.error, `caso ${i}: mismo error`);
    }
    assert.match(sqlError(`select public.va_calcular('{"items":[],"traslado_costo":"0","instalacion_costo":"0","margen_objetivo":"15","iva_venta":"si"}');`), /datos_invalidos:iva_venta/);
    console.log("OK — (2) contrato SQL = TypeScript: 600 casos de IVA de compra, dólares, IVA de venta y cobros; 150 presupuestos con IVA (también los errores).");
  }

  // ── 3) Cotización: caché, fuente caída o inválida, última válida, sin ninguna ──
  let cotizacionId: string;
  {
    let consultas = 0;
    const responde = (texto: string, status = 200, url = "https://dolarhoy.com/cotizaciondolarblue") => async () => {
      consultas += 1;
      return { status, url, texto };
    };
    const caida = async () => {
      consultas += 1;
      throw new Error("sin conexión");
    };
    // Sin ninguna guardada y con la fuente caída: sin cotización, con el motivo, sin inventar nada.
    let r = await CS.cotizacionActual({ consulta: caida });
    assert.deepEqual([r.estado, r.cotizacion, typeof r.error], ["sin_cotizacion", null, "string"]);
    for (const [pagina, status, url] of [
      [paginaBlue("$1.665,00", "$1.645,00"), 503, undefined],
      [paginaBlue("$1.665,00", "$1.645,00"), 200, "https://dolarhoy.com/cotizaciondolaroficial"],
      [paginaBlue("$1.665,00", "$1.645,00", undefined, "Dólar Oficial | Dolarhoy.com"), 200, undefined],
      [paginaBlue("$1.645,00", "$1.665,00"), 200, undefined],
      [paginaBlue("$1,00", "$0,90"), 200, undefined],
      [paginaBlue("$0,00", "$0,00"), 200, undefined],
      ["<html><head><title>Error</title></head><body>…</body></html>", 200, undefined],
    ] as const) {
      r = await CS.cotizacionActual({ consulta: responde(pagina, status, url) });
      assert.deepEqual([r.estado, r.cotizacion], ["sin_cotizacion", null], `${status} ${url ?? ""}: no se usa`);
      assert.ok(r.error && r.error.length > 10, "con el motivo");
    }
    assert.equal(sql("select count(*) from public.va_cotizaciones;"), "0", "nada inválido se guardó");
    // Válida: se guarda y queda vigente; la segunda pedida usa la caché.
    consultas = 0;
    r = await CS.cotizacionActual({ consulta: responde(paginaBlue("$1.665,00", "$1.645,00")) });
    assert.deepEqual([r.estado, r.cotizacion?.venta, r.cotizacion?.compra, r.cotizacion?.publicadaTexto, r.error], ["vigente", P(1665), P(1645), "01/12/26 02:47 PM", null]);
    cotizacionId = r.cotizacion!.id;
    r = await CS.cotizacionActual({ consulta: responde(paginaBlue("$9.999,00", "$9.000,00")) });
    assert.deepEqual([r.cotizacion?.id, consultas], [cotizacionId, 1], "dentro de los 5 minutos: caché, sin consultar");
    r = await CS.cotizacionActual({ forzar: true, consulta: responde(paginaBlue("$9.999,00", "$9.000,00")) });
    assert.deepEqual([r.cotizacion?.id, consultas], [cotizacionId, 1], "«Actualizar» dentro de los 30 segundos: la misma");
    // Pasados 6 minutos con la fuente caída: sigue vigente (≤ 15) y avisa; a los 20, «anterior».
    const mas = (min: number) => () => new Date(Date.now() + min * 60_000);
    r = await CS.cotizacionActual({ consulta: caida, ahora: mas(6) });
    assert.deepEqual([r.estado, r.cotizacion?.id, typeof r.error, consultas], ["vigente", cotizacionId, "string", 2]);
    r = await CS.cotizacionActual({ consulta: caida, ahora: mas(20) });
    assert.deepEqual([r.estado, r.cotizacion?.id, typeof r.error], ["anterior", cotizacionId, "string"], "la última válida, como tal");
    r = await CS.cotizacionActual({ consulta: responde(paginaBlue("$1.700,00", "$1.680,00")), ahora: mas(6) });
    assert.deepEqual([r.estado, r.cotizacion?.venta], ["vigente", P(1700)], "pasada la caché, consulta de nuevo");
    // La ruta (dentro de la caché, sin red): GET y «Actualizar».
    const g = ok(await http(R.cotizacion.GET, "GET", "/api/admin/ventas-alquileres/cotizacion"));
    assert.deepEqual([g.estado, g.cotizacion.venta, g.error], ["vigente", P(1700), null]);
    await cotizacionFresca("1710.00", "1690.00");
    const a = ok(await http(R.cotizacion.POST, "POST", "/api/admin/ventas-alquileres/cotizacion", { body: { accion: "actualizar" } }));
    assert.deepEqual([a.estado, a.cotizacion.venta], ["vigente", P(1710)]);
    // La base: rango, compra ≤ venta y filas inmutables.
    assert.match(sqlError(`select public.va_cotizacion_registrar('{"venta":"1"}');`), /datos_invalidos:venta/);
    assert.match(sqlError(`select public.va_cotizacion_registrar('{"venta":"100001"}');`), /datos_invalidos:venta/);
    assert.match(sqlError(`select public.va_cotizacion_registrar('{"venta":"1500","compra":"1600"}');`), /datos_invalidos:compra/);
    assert.match(sqlError(`update public.va_cotizaciones set venta = 1 where id = '${cotizacionId}';`), /cotizacion_inmutable/);
    assert.match(sqlError(`delete from public.va_cotizaciones where id = '${cotizacionId}';`), /cotizacion_inmutable/);
    console.log("OK — (3) cotización: caída o inválida no se usa ni se guarda; caché de 5 min y «Actualizar» con 30 s; vigente ≤ 15 min y después «anterior»; inmutable.");
  }

  // ── 4) Catálogo en dólares y con IVA ──────────────────────────────────
  let pcUsd: J;
  let butaca: J;
  {
    const c1 = ok(await cat({ accion: "crear_categoria", datos: { nombre: `${MARCA} PC` } }), 201);
    const catId = (c1.catalogo.categorias as J[]).find((c) => c.nombre === `${MARCA} PC`)!.id;
    let r = ok(await cat({ accion: "crear_opcion", datos: { categoria_id: catId, nombre: `${MARCA} PC importada`, moneda: "USD", importe_base: "1000.00", iva_compra: true } }), 201);
    pcUsd = (r.catalogo.opciones as J[]).find((o) => o.nombre === `${MARCA} PC importada`)!;
    assert.deepEqual([pcUsd.moneda, pcUsd.importeBase, pcUsd.ivaCompra, pcUsd.costo], ["USD", P(1000), true, P(1210)], "USD 1.000 + IVA = USD 1.210");
    r = ok(await cat({ accion: "crear_opcion", datos: { categoria_id: catId, nombre: `${MARCA} Butaca`, moneda: "ARS", importe_base: "100000", iva_compra: true } }), 201);
    butaca = (r.catalogo.opciones as J[]).find((o) => o.nombre === `${MARCA} Butaca`)!;
    assert.deepEqual([butaca.moneda, butaca.costo], ["ARS", P(121000)]);
    // Desmarcar el IVA vuelve a la base, que no cambia; la fecha del precio cambia, la de la cotización no existe acá.
    r = ok(await cat({ accion: "editar_opcion", id: pcUsd.id, version: pcUsd.version, datos: { moneda: "USD", importe_base: "1000.00", iva_compra: false } }));
    const sinIva = (r.catalogo.opciones as J[]).find((o) => o.id === pcUsd.id)!;
    assert.deepEqual([sinIva.importeBase, sinIva.costo, sinIva.ivaCompra], [P(1000), P(1000), false]);
    assert.ok(sinIva.costoActualizadoEn >= pcUsd.costoActualizadoEn);
    r = ok(await cat({ accion: "editar_opcion", id: pcUsd.id, version: sinIva.version, datos: { moneda: "USD", importe_base: "1000.00", iva_compra: true } }));
    pcUsd = (r.catalogo.opciones as J[]).find((o) => o.id === pcUsd.id)!;
    assert.equal(pcUsd.costo, P(1210));
    falla(await cat({ accion: "editar_opcion", id: pcUsd.id, version: pcUsd.version, datos: { costo: "5000" } }), 400, "datos_invalidos:costo");
    falla(await cat({ accion: "crear_opcion", datos: { categoria_id: catId, nombre: `${MARCA} X`, moneda: "EUR", importe_base: "1", iva_compra: false } }), 400, "datos_invalidos:moneda");
    falla(await cat({ accion: "crear_opcion", datos: { categoria_id: catId, nombre: `${MARCA} X`, moneda: "USD", importe_base: "1" } }), 400, "datos_invalidos:iva_compra");
    falla(await cat({ accion: "crear_opcion", datos: { categoria_id: catId, nombre: `${MARCA} X`, moneda: "ARS", importe_base: "9999999999.99", iva_compra: true } }), 400, "datos_invalidos:importe_base");
    falla(await cat({ accion: "crear_opcion", datos: { categoria_id: catId, nombre: `${MARCA} X`, costo: "1", moneda: "ARS" } }), 400, "datos_invalidos:costo");
    console.log("OK — (4) catálogo: USD 1.000 + IVA = USD 1.210, desmarcar vuelve a la base; la forma anterior no toca una opción en dólares; datos inválidos con su código.");
  }

  // ── 5) Presupuesto: cotización requerida, vencida, fijada, actualizada ──
  const lineaUsd = (cantidad = 1, base = "1000.00", iva = true) =>
    ({ categoria: `${MARCA} PC`, opcion_id: pcUsd.id, descripcion: `${MARCA} PC importada`, cantidad, moneda: "USD", importe_base: base, iva_compra: iva });
  const lineaArs = (cantidad = 1, base = "100000", iva = true) =>
    ({ categoria: `${MARCA} PC`, opcion_id: butaca.id, descripcion: `${MARCA} Butaca`, cantidad, moneda: "ARS", importe_base: base, iva_compra: iva });
  const datos = (ref: string, extra: J = {}): J => ({
    referencia: `${MARCA} ${ref}`, cliente: null, fecha: hoy, notas: null, items: [], traslado_costo: "0", traslado_cobro: null,
    instalacion_costo: "0", instalacion_cobro: null, margen_objetivo: "15", precio_final: null, ...extra,
  });
  let pUsd: J;
  let cotVigente: J;
  {
    falla(await crearP(datos("Sin cotización", { items: [lineaUsd()] })), 409, "cotizacion_requerida");
    const soloPesos = ok(await crearP(datos("Solo pesos", { items: [lineaArs(2)] })), 201).presupuesto;
    assert.deepEqual([soloPesos.costoTotal, soloPesos.ivaCompraTotal, soloPesos.cotizacion], [P(242000), P(42000), null], "en pesos funciona sin cotización");
    // Vencida: solo con confirmación explícita, y queda marcada.
    const vieja = cotizacionVieja("1500.00", 3);
    falla(await crearP(datos("Vencida", { items: [lineaUsd()], cotizacion_id: vieja })), 409, "cotizacion_no_vigente");
    const conVieja = ok(await crearP(datos("Vencida confirmada", { items: [lineaUsd()], cotizacion_id: vieja, confirmar_cotizacion_anterior: true })), 201).presupuesto;
    assert.deepEqual([conVieja.cotizacion.venta, conVieja.cotizacionAnterior, conVieja.items[0].costoUnitario], [P(1500), true, P(1815000)], "USD 1.210 a $ 1.500");
    falla(await crearP(datos("Inexistente", { items: [lineaUsd()], cotizacion_id: randomUUID() })), 400, "datos_invalidos:cotizacion_id");
    // Vigente: una cotización común para las líneas en dólares.
    cotVigente = await cotizacionFresca("1665.00", "1645.00");
    pUsd = ok(await crearP(datos("PC importada", { items: [lineaUsd(2), lineaArs(1)], cotizacion_id: cotVigente.id })), 201).presupuesto;
    assert.deepEqual(pUsd.items.map((i: J) => [i.moneda, i.importeBase, i.ivaCompra, i.costoUnitario]),
      [["USD", P(1000), true, P(2014650)], ["ARS", P(100000), true, P(121000)]]);
    assert.deepEqual([pUsd.costoTotal, pUsd.ivaCompraTotal, pUsd.cotizacion.venta, pUsd.cotizacionAnterior],
      [2 * P(2014650) + P(121000), 2 * (P(2014650) - P(1665000)) + P(21000), P(1665), false]);
    // Más líneas en dólares sin actualizar: la cotización fijada (aunque ya haya otra más nueva).
    await cotizacionFresca("1800.00", "1780.00");
    pUsd = ok(await guardarP(pUsd, datos("PC importada", { items: [lineaUsd(2), lineaArs(1), lineaUsd(1, "50.00", false)] }))).presupuesto;
    assert.deepEqual(pUsd.items.map((i: J) => i.costoUnitario), [P(2014650), P(121000), P(83250)], "USD 50 a la fijada ($ 1.665)");
    assert.equal(pUsd.cotizacion.id, cotVigente.id);
    // El catálogo cambia: el presupuesto no.
    ok(await cat({ accion: "editar_opcion", id: pcUsd.id, version: pcUsd.version, datos: { moneda: "USD", importe_base: "1100.00", iva_compra: true } }));
    assert.deepEqual((await verP(pUsd.id)).items.map((i: J) => [i.importeBase, i.costoUnitario]), [[P(1000), P(2014650)], [P(100000), P(121000)], [P(50), P(83250)]]);
    // «Actualizar dólar del presupuesto»: explícito, a todas las líneas en dólares; las de pesos no cambian.
    const nueva = await cotizacionFresca("1700.00", "1680.00");
    const antes = await verP(pUsd.id);
    pUsd = ok(await guardarP(antes, datos("PC importada", { items: [lineaUsd(2), lineaArs(1), lineaUsd(1, "50.00", false)], cotizacion_id: nueva.id }))).presupuesto;
    assert.deepEqual(pUsd.items.map((i: J) => i.costoUnitario), [P(2057000), P(121000), P(85000)], "USD 1.210 y USD 50 a $ 1.700; la butaca igual");
    assert.equal(pUsd.cotizacion.id, nueva.id);
    // Duplicar conserva la cotización (no toma la de hoy).
    await cotizacionFresca("1900.00", "1880.00");
    const copia = ok(await http(R.estadoP.POST, "POST", `/api/admin/ventas-alquileres/presupuestos/${pUsd.id}/estado`, { id: pUsd.id, body: { accion: "duplicar", clave: randomUUID() } }), 201).presupuesto;
    assert.deepEqual([copia.cotizacion.id, copia.costoTotal, copia.items.map((i: J) => i.costoUnitario)], [nueva.id, pUsd.costoTotal, pUsd.items.map((i: J) => i.costoUnitario)]);
    console.log("OK — (5) presupuesto: sin cotización no hay dólares; vencida solo confirmada; la fijada sirve para líneas nuevas; «Actualizar dólar» explícito; catálogo y duplicado no lo cambian.");
  }

  // ── 6) Venta con IVA: el ejemplo obligatorio ──────────────────────────
  {
    const p = ok(await crearP(datos("Ejemplo IVA", { items: [{ categoria: null, opcion_id: null, descripcion: "Simulador", cantidad: 1, moneda: "ARS", importe_base: "850000", iva_compra: false }], iva_venta: true })), 201).presupuesto;
    assert.deepEqual([p.costoTotal, p.precioObjetivo, p.precioTotal, p.ivaVenta, p.ivaVentaImporte, p.totalCliente], [P(850000), P(1000000), P(1000000), true, P(210000), P(1210000)]);
    falla(await vender(p, { fecha: hoy, importe_acordado: "1000000", ingresos: [{ fecha: hoy, concepto: "De más", importe: "1210000.01" }] }), 409, "cobro_supera_acordado");
    let v = ok(await vender(p, { fecha: hoy, importe_acordado: "1000000", ingresos: [{ fecha: hoy, concepto: "Anticipo", importe: "605000" }] }), 201).operacion;
    assert.deepEqual([v.ivaVenta, v.cifras.acordado, v.cifras.ivaVenta, v.cifras.totalCliente, v.cifras.cobrado, v.cifras.pendiente, v.cifras.cobradoIva, v.cifras.cobradoSinIva],
      [true, P(1000000), P(210000), P(1210000), P(605000), P(605000), P(105000), P(500000)], "anticipo 605.000: pendiente 605.000; IVA 105.000");
    assert.deepEqual([v.cifras.esperado.ganancia, v.cifras.esperado.margenDecimas], [P(150000), 150], "ganancia 150.000 (15 %) con la venta sin IVA");
    contrato(v);
    // Cobros parciales, corrección y anulación: el desglose acompaña y cierra exacto.
    v = ok(await registrar(v.id, { tipo: "ingreso", fecha: hoy, concepto: "Cuota 1", importe: "300000.33" }), 201).operacion;
    const cuota = (v.movimientos as J[]).find((m) => m.concepto === "Cuota 1")!;
    v = ok(await corregir(cuota.id, { motivo: "Era otro importe", fecha: hoy, concepto: "Cuota 1", importe: "300000.34" }), 201).operacion;
    contrato(v);
    falla(await registrar(v.id, { tipo: "ingreso", fecha: hoy, concepto: "De más", importe: "304999.67" }), 409, "cobro_supera_pendiente");
    // Con cobros vigentes el IVA de venta queda fijo, alcance o no el total sin IVA.
    v = ok(await registrar(v.id, { tipo: "ingreso", fecha: hoy, concepto: "Cuota 2", importe: "200000" }), 201).operacion;
    falla(await editarOp(v, { iva_venta: false }), 409, "iva_con_cobros");
    v = ok(await registrar(v.id, { tipo: "costo", fecha: hoy, concepto: "Compra", importe: "860000" }), 201).operacion;
    v = ok(await estadoOp(v.id, { accion: "finalizar", version: v.version })).operacion;
    assert.deepEqual([v.cifras.pendiente, v.cifras.resultado], [P(104999.66), P(140000)], "finalizada con saldo; el resultado usa la venta sin IVA");
    v = ok(await registrar(v.id, { tipo: "ingreso", fecha: hoy, concepto: "Saldo", importe: "104999.66" }), 201).operacion;
    assert.deepEqual([v.cifras.pendiente, v.cifras.cobradoIva, v.cifras.cobradoSinIva], [0, P(210000), P(1000000)], "todo cobrado: el IVA cierra exacto");
    const cobros = O.desgloseDeCobros(v);
    assert.equal(cobros.reduce((s, c) => s + c.iva, 0), P(210000), "la suma del IVA de cada cobro es el IVA");
    contrato(v);
    // Anular un cobro: la coherencia se mantiene (lo acumulado sin él).
    const anticipo = (v.movimientos as J[]).find((m) => m.concepto === "Anticipo")!;
    v = ok(await anularMov(anticipo.id, "Cargado mal")).operacion;
    assert.deepEqual([v.cifras.pendiente, v.cifras.cobradoIva], [P(605000), V.cobroIva(P(605000), P(1210000), P(210000))]);
    contrato(v);
    // Ajustar el acordado con el MISMO IVA (en curso): los cobros guardados no cambian; IVA, total y
    // pendiente siguen la regla. El reparto de los cobros se CALCULA con el total actual: cada cobro
    // lleva 21/121 de IVA, así que en pesos enteros no cambia y con centavos se mueve un centavo.
    v = ok(await estadoOp(v.id, { accion: "reabrir", version: v.version })).operacion;
    const movsAntes = movimientosGuardados(v.id);
    const repartoAntes = O.desgloseDeCobros(v).map((d) => d.iva);
    assert.deepEqual(repartoAntes, [P(52066.17), P(34710.75), P(18223.08)], "Cuota 1, Cuota 2 y Saldo");
    v = ok(await editarOp(v, { importe_acordado: "1100000", iva_venta: true })).operacion;
    assert.deepEqual([v.cifras.ivaVenta, v.cifras.totalCliente, v.cifras.pendiente], [P(231000), P(1331000), P(1331000) - P(605000)]);
    coherente(v, P(1100000));
    assert.deepEqual(O.desgloseDeCobros(v).map((d) => d.iva), repartoAntes, "en pesos enteros, el mismo reparto (21/121 de cada cobro)");
    v = ok(await editarOp(v, { importe_acordado: "1149689.61" })).operacion;
    coherente(v, P(1149689.61));
    assert.deepEqual(O.desgloseDeCobros(v).map((d) => d.iva), [P(52066.18), P(34710.74), P(18223.08)], "se recalcula: con centavos, un centavo pasa de un cobro a otro");
    falla(await editarOp(v, { importe_acordado: "1050000" }), 400, "datos_invalidos:motivo_ajuste");
    v = ok(await editarOp(v, { importe_acordado: "1050000", motivo_ajuste: "Descuento" })).operacion;
    coherente(v, P(1050000));
    falla(await editarOp(v, { importe_acordado: "400000", motivo_ajuste: "x" }), 409, "acordado_menor_que_cobrado");
    assert.equal(movimientosGuardados(v.id), movsAntes, "ningún ajuste tocó los cobros guardados");
    assert.deepEqual((v.ajustes as J[]).map((a) => [a.anterior, a.nuevo, a.motivo]),
      [[P(1000000), P(1100000), null], [P(1100000), P(1149689.61), null], [P(1149689.61), P(1050000), "Descuento"]]);
    falla(await editarOp(v, { iva_venta: "no" }), 400, "datos_invalidos:iva_venta");
    falla(await editarOp(v, { iva_venta: false }), 409, "iva_con_cobros");
    assert.match(sqlError(`begin; update public.va_operaciones set iva_venta = false where id = '${v.id}'; rollback;`), /iva_con_cobros/, "la base lo impide también sin la RPC");
    assert.equal((await verOp(v.id)).ivaVenta, true);
    console.log("OK — (6) venta con IVA: 850.000 al 15 % → 1.000.000 + 210.000 = 1.210.000, ganancia 150.000; anticipo 605.000 → pendiente 605.000; parciales, corrección, anulación y cierre exacto; ajustes del acordado con el mismo IVA.");
  }

  // ── 6b) IVA fijo con cobros vigentes; los costos no lo fijan ──────────
  {
    const p = ok(await crearP(datos("IVA fijo", { items: [{ categoria: null, opcion_id: null, descripcion: "Simulador", cantidad: 1, moneda: "ARS", importe_base: "100000", iva_compra: false }] })), 201).presupuesto;
    let v = ok(await vender(p, { fecha: hoy, importe_acordado: "120000" }), 201).operacion;
    v = ok(await registrar(v.id, { tipo: "costo", fecha: hoy, concepto: "Flete", importe: "5000" }), 201).operacion;
    v = ok(await editarOp(v, { iva_venta: true })).operacion;
    assert.deepEqual([v.ivaVenta, v.cifras.totalCliente, v.ajustes.length], [true, P(145200), 0], "sin cobros se agrega; no es un ajuste del acordado");
    v = ok(await editarOp(v, { iva_venta: false })).operacion;
    v = ok(await registrar(v.id, { tipo: "ingreso", fecha: hoy, concepto: "Seña", importe: "50000" }), 201).operacion;
    falla(await editarOp(v, { iva_venta: true }), 409, "iva_con_cobros");
    falla(await editarOp(v, { iva_venta: true, importe_acordado: "130000" }), 409, "iva_con_cobros");
    assert.match(sqlError(`begin; update public.va_operaciones set iva_venta = true where id = '${v.id}'; rollback;`), /iva_con_cobros/);
    // Corregir el cobro sigue igual; anulado (queda en el historial), el IVA vuelve a poder cambiarse.
    const sena = (v.movimientos as J[]).find((m) => m.concepto === "Seña")!;
    v = ok(await corregir(sena.id, { motivo: "Era otro importe", fecha: hoy, concepto: "Seña", importe: "60000" }), 201).operacion;
    falla(await editarOp(v, { iva_venta: true }), 409, "iva_con_cobros");
    const corregida = (v.movimientos as J[]).find((m) => m.concepto === "Seña" && !m.anuladoEn)!;
    v = ok(await anularMov(corregida.id, "Se registró sin IVA")).operacion;
    v = ok(await editarOp(v, { iva_venta: true })).operacion;
    assert.deepEqual([v.ivaVenta, v.cifras.totalCliente, v.cifras.cobrado, (v.movimientos as J[]).filter((m) => m.tipo === "ingreso").length], [true, P(145200), 0, 2],
      "con IVA; los cobros anulados siguen en el historial");
    v = ok(await registrar(v.id, { tipo: "ingreso", fecha: hoy, concepto: "Seña con IVA", importe: "72600" }), 201).operacion;
    assert.deepEqual([v.cifras.cobradoIva, v.cifras.pendiente], [P(12600), P(72600)]);
    coherente(v, P(120000));
    // Finalizada: el IVA tampoco cambia (como el resto de los datos).
    v = ok(await estadoOp(v.id, { accion: "finalizar", version: v.version })).operacion;
    falla(await editarOp(v, { iva_venta: false }), 409, "operacion_finalizada");
    console.log("OK — (6b) IVA fijo con cobros vigentes (RPC y trigger): ni agregar ni quitar; corregir y anular cobros siguen; sin cobros vigentes se puede; los costos no lo fijan.");
  }

  // ── 7) Venta en dólares: copias y conservación tras anular y revender ──
  {
    let p = await verP(pUsd.id);
    let v = ok(await vender(p, { fecha: hoy, importe_acordado: String(p.precioTotal / 100) }), 201).operacion;
    assert.deepEqual([v.cotizacionUsd, v.ivaCompraEstimado, v.costoEstimado, v.ivaVenta], [P(1700), p.ivaCompraTotal, p.costoTotal, false]);
    v = await verOp(v.id);
    assert.deepEqual([v.cotizacion.venta, v.cotizacion.publicadaTexto], [P(1700), `${MARCA} fresca`]);
    v = ok(await estadoOp(v.id, { accion: "anular", version: v.version, motivo: "Cambió el dólar" })).operacion;
    p = await verP(pUsd.id);
    const nueva = await cotizacionFresca("1750.00", "1730.00");
    p = ok(await guardarP(p, datos("PC importada", { items: [lineaUsd(2), lineaArs(1)], cotizacion_id: nueva.id, iva_venta: true }))).presupuesto;
    const v2 = ok(await vender(p, { fecha: hoy, importe_acordado: String(p.precioTotal / 100) }), 201).operacion;
    assert.deepEqual([v2.cotizacionUsd, v2.ivaVenta, v2.ivaCompraEstimado], [P(1750), true, p.ivaCompraTotal]);
    const anulada = await verOp(v.id);
    assert.deepEqual([anulada.cotizacionUsd, anulada.costoEstimado, anulada.cotizacion.venta], [P(1700), v.costoEstimado, P(1700)], "la anulada conserva sus referencias");
    // Un dólar nuevo no recalcula nada guardado.
    await cotizacionFresca("2500.00", "2480.00");
    const otraVez = await verP(pUsd.id);
    assert.deepEqual([otraVez.costoTotal, otraVez.cotizacion.venta], [p.costoTotal, P(1750)]);
    assert.equal((await verOp(v2.id)).cotizacionUsd, P(1750));
    contrato(await verOp(v2.id));
    console.log("OK — (7) venta en dólares: copia cotización e IVA de compra; anulada y revendida conserva lo suyo; el dólar de hoy no recalcula nada.");
  }

  // ── 8) Alquileres sin IVA, listado, Finanzas y verificación ──────────
  {
    const ev = ok(await http(R.alquileres.POST, "POST", "/api/admin/ventas-alquileres/alquileres", { body: { clave: randomUUID(), datos: {
      nombre: `${MARCA} Evento`, cliente: null, fecha: hoy, lugar: null, simuladores: 2, importe_acordado: "500000", costo_estimado: null, notas: null } } }), 201).operacion;
    assert.deepEqual([ev.ivaVenta, ev.cifras.totalCliente, ev.cifras.pendiente, ev.cotizacionUsd], [false, P(500000), P(500000), null]);
    falla(await http(R.op.PUT, "PUT", `/api/admin/ventas-alquileres/operaciones/${ev.id}`, { id: ev.id, body: { version: ev.version, datos: { iva_venta: true } } }), 400, "datos_invalidos:iva_venta");
    const lista = ok(await http(R.ventas.GET, "GET", `/api/admin/ventas-alquileres/ventas?q=${MARCA}`)).ventas as J[];
    const resumen = O.resumenListado(lista as never, O.PERIODO_COMPLETO);
    const db = sql(`select sum(importe_acordado) || '|' || sum(iva_venta_importe) || '|' || sum(total_cliente) from public.va_operaciones where nombre like '${MARCA}%' and tipo = 'venta' and anulada_en is null;`).split("|");
    assert.deepEqual([resumen.acordado, resumen.ivaVenta, resumen.totalCliente], db.map((x) => V.aCentavos(x)), "resumen = SQL");
    assert.equal(huellaAjena(), huellaAntes, "Finanzas y el resto del sistema, intactos");
    const ver = sql(readFileSync("db/ventas-alquileres.verificacion.sql", "utf8")).split("\n");
    assert.equal(ver.at(-1), "RESULTADO VA-B0|t|34 de 34", ver.filter((l) => /\|f\|/.test(l)).join("\n"));
    console.log("OK — (8) alquileres sin IVA ni dólar; resumen = SQL; Finanzas intacta; verificación 34 de 34 con los datos de la suite.");
  }
}

main()
  .then(() => {
    limpiar();
    console.log("OK — IVA, dólares y cotización: integración completa.");
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    try {
      limpiar();
    } catch {
      /* lo importante es el error original */
    }
    process.exit(1);
  });
