// GUARDIÁN: esta suite escribe en la base. Si el destino no es una base de pruebas aislada,
// el proceso aborta acá, antes de la primera escritura. Ver lib/guardiaPruebas.ts.
import "@/lib/guardiaPruebas.activar";
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import * as V from "@/lib/ventasAlquileres";
import { hoyEnSim, sumarDias } from "@/lib/agenda";

// Integración de Ventas y alquileres · B0 contra la base LOCAL (db/ventas-alquileres.sql aplicado):
//   1) contrato de cálculo: public.va_calcular y calcularPresupuesto dan lo mismo al centavo
//      (ejemplos, 600 casos al azar en todo el rango y los errores con su código);
//   2) permisos por la API real (PostgREST) y por rol de la base: anon y authenticated no
//      ejecutan ni leen nada; service_role ejecuta solo las 10 RPC (las 9 de B0–B3 y la de la
//      cotización) y no escribe tablas;
//   3) recorrido de la venta (§3): catálogo → presupuesto (copia) → enviado → negociado →
//      venta con anticipo → costos → FINALIZAR CON SALDO → cobro posterior sin reabrir →
//      costos bloqueados hasta reabrir; cifras de la base = cifras de TypeScript;
//   4) recorrido del alquiler (§4), ajuste del importe acordado (la baja exige motivo),
//      anulaciones, venta anulada que devuelve su presupuesto, duplicar;
//   5) reintentos (misma clave, en paralelo) y una carrera REAL de cobros: la espera va entre
//      la escritura y el commit de la primera sesión;
//   6) fechas de negocio en Argentina con la zona de sesión corrida;
//   7) defensa en profundidad: los triggers frenan escrituras directas que esquiven las RPC;
//   8) independencia: ninguna tabla fuera de va_* cambia (huella de Finanzas antes y después)
//      y la verificación de solo lectura da todo OK con los datos de la suite.
//
// Ejecutar: node scripts/pruebas/correr-mutantes.mjs lib/ventasAlquileres.integration.ts

const MARCA = `zzvab0${Date.now().toString(36)}`;
const CONTENEDOR = process.env.SIM_TEST_CONTENEDOR_DB || "supabase_db_sim-web-pruebas";
assert.match(CONTENEDOR, /^supabase_db_[a-z0-9-]+$/);
const URL_API = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(URL_API).hostname), "solo contra el stack local");
const svc = createClient(URL_API, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
const anon = createClient(URL_API, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });

const ARGS_PSQL = ["exec", "-i", CONTENEDOR, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"];
function sql(q: string): string {
  return execFileSync("docker", ARGS_PSQL, { input: q, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}
/** Corre SQL que DEBE fallar y devuelve el mensaje de error de Postgres. */
function sqlError(q: string): string {
  try {
    const out = sql(q);
    return `sin error: ${out}`;
  } catch (e) {
    const m = /ERROR:\s+([^\n]+)/.exec(String((e as { stderr?: string }).stderr ?? ""));
    return m ? m[1].trim() : String(e);
  }
}
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
async function rpc(fn: string, args: J): Promise<J> {
  const { data, error } = await svc.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as J;
}
async function rpcError(fn: string, args: J, cliente = svc): Promise<string> {
  const { data, error } = await cliente.rpc(fn, args);
  assert.ok(error, `${fn} debía fallar y devolvió ${JSON.stringify(data)?.slice(0, 200)}`);
  return error!.message;
}
const c = (v: unknown) => V.aCentavos(v as number | string | null);
const P = (pesos: number) => Math.round(pesos * 100);
const T = (centavos: number) => V.textoImporte(centavos);

function limpiar() {
  sql(`set session_replication_role = replica;
    create temp table zz_p as select id from public.va_presupuestos where referencia like '%zzvab0%';
    create temp table zz_o as select id from public.va_operaciones where nombre like '%zzvab0%' or presupuesto_id in (select id from zz_p);
    delete from public.va_importe_ajustes where operacion_id in (select id from zz_o);
    delete from public.va_movimientos where operacion_id in (select id from zz_o);
    delete from public.va_operaciones where id in (select id from zz_o);
    delete from public.va_presupuesto_items where presupuesto_id in (select id from zz_p);
    delete from public.va_presupuestos where id in (select id from zz_p);
    delete from public.va_opciones where nombre like 'zzvab0%' or categoria_id in (select id from public.va_categorias where nombre like 'zzvab0%');
    delete from public.va_categorias where nombre like 'zzvab0%';`);
}

/** Huella de todo lo que no es va_*: cantidad de filas por tabla y md5 completo de las fin_*. */
function huellaAjena(): string {
  return sql(`select string_agg(t.tablename || '=' || (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', t.tablename), false, true, '')))[1]::text
      || case when t.tablename like 'fin\\_%' then ':' || (xpath('/row/h/text()', query_to_xml(format('select md5(coalesce(string_agg(x::text, ''|'' order by x::text), '''')) as h from public.%I x', t.tablename), false, true, '')))[1]::text else '' end,
      ',' order by t.tablename)
    from pg_tables t where t.schemaname = 'public' and t.tablename not like 'va\\_%';`);
}

async function main() {
  assert.equal(sql("select to_regclass('public.va_operaciones') is not null;"), "t", "falta aplicar db/ventas-alquileres.sql (npm run pruebas:esquema)");
  limpiar();
  const huellaAntes = huellaAjena();
  assert.ok(/fin_movimientos=/.test(huellaAntes), "la base local tiene las tablas de Finanzas para comparar");
  const hoy = hoyEnSim();
  const manana = sumarDias(hoy, 1);

  // ── 1) Contrato de cálculo ────────────────────────────────────────────
  {
    type Caso = { e: V.EntradaPresupuesto } | { json: J; esperado: string };
    const casos: Caso[] = [];
    const ent = (lineas: Array<[number, number]>, o: Partial<V.EntradaPresupuesto> = {}): V.EntradaPresupuesto => ({
      lineas: lineas.map(([cantidad, costoUnitario]) => ({ cantidad, costoUnitario })),
      traslado: { costo: 0, cobro: null }, instalacion: { costo: 0, cobro: null }, margenBp: 1500, precioFinal: null, ...o,
    });
    const COMP: Array<[number, number]> = [[1, P(400_000)], [1, P(180_000)], [1, P(950_000)], [1, P(300_000)], [1, P(570_000)], [1, P(50_000)]];
    casos.push({ e: ent([[1, P(850_000)]]) });
    casos.push({ e: ent(COMP, { traslado: { costo: P(60_000), cobro: null }, instalacion: { costo: P(40_000), cobro: null } }) });
    casos.push({ e: ent(COMP, { traslado: { costo: P(60_000), cobro: P(80_000) }, instalacion: { costo: P(40_000), cobro: P(70_000) } }) });
    casos.push({ e: ent(COMP, { traslado: { costo: P(60_000), cobro: P(80_000) }, instalacion: { costo: P(40_000), cobro: P(70_000) }, precioFinal: P(2_900_000) }) });
    casos.push({ e: ent([[1, P(1_234_567)]]) });
    casos.push({ e: ent([[3, 1]], { margenBp: 3333 }) });
    casos.push({ e: ent([[999, P(10_010_010)]], { traslado: { costo: P(9), cobro: null }, margenBp: 0 }) });
    casos.push({ e: ent([], { margenBp: 9000 }) });
    casos.push({ e: ent([[1, V.IMPORTE_MAXIMO]], { margenBp: 0 }) }); // fuera_de_rango:precio_objetivo
    casos.push({ e: ent([[999, V.IMPORTE_MAXIMO], [999, V.IMPORTE_MAXIMO]]) }); // fuera_de_rango:costo_total
    casos.push({ e: ent(COMP, { traslado: { costo: P(60_000), cobro: P(3_100_000) }, instalacion: { costo: P(40_000), cobro: 0 } }) }); // servicios_superan_total
    casos.push({ e: ent([[1, 1]], { margenBp: 9000, precioFinal: V.IMPORTE_MAXIMO }) });
    // Al azar, en todo el rango (semilla fija para poder repetirlo).
    let s = 20261129;
    const r = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
    for (let i = 0; i < 600; i++) {
      const escala = [P(1_000), P(1_000_000), P(100_000_000), V.IMPORTE_MAXIMO / 1000, V.IMPORTE_MAXIMO][i % 5];
      const nl = Math.floor(r() * 6);
      const lineas: Array<[number, number]> = Array.from({ length: nl }, () => [1 + Math.floor(r() * (i % 7 === 0 ? 999 : 5)), Math.floor(r() * escala)]);
      const fijo = () => (r() < 0.5 ? null : Math.floor(r() * escala));
      casos.push({ e: ent(lineas, {
        traslado: { costo: Math.floor(r() * escala), cobro: fijo() }, instalacion: { costo: Math.floor(r() * escala), cobro: fijo() },
        margenBp: Math.floor(r() * 9001), precioFinal: r() < 0.3 ? 1 + Math.floor(r() * escala) : null,
      }) });
    }
    // Entradas inválidas escritas a mano (lo que podría llegar a la RPC): mismo código en los dos lados.
    const base = { traslado_costo: "0", instalacion_costo: "0", margen_objetivo: "15" };
    casos.push({ json: { ...base, items: [{ cantidad: 1.5, costo_unitario: "1" }] }, esperado: "datos_invalidos:items[1].cantidad" });
    casos.push({ json: { ...base, items: [{ cantidad: 1, costo_unitario: "1.234" }] }, esperado: "datos_invalidos:items[1].costo_unitario" });
    casos.push({ json: { ...base, items: [{ cantidad: 1, costo_unitario: 0.30000000000000004 }] }, esperado: "datos_invalidos:items[1].costo_unitario" });
    casos.push({ json: { ...base, items: [{ cantidad: 1, costo_unitario: "-5" }] }, esperado: "datos_invalidos:items[1].costo_unitario" });
    casos.push({ json: { ...base, items: [{ cantidad: 1, costo_unitario: "10000000000" }] }, esperado: "datos_invalidos:items[1].costo_unitario" });
    casos.push({ json: { ...base, margen_objetivo: "100" }, esperado: "datos_invalidos:margen_objetivo" });
    casos.push({ json: { ...base, margen_objetivo: "90.01" }, esperado: "datos_invalidos:margen_objetivo" });
    casos.push({ json: { ...base, margen_objetivo: "15.555" }, esperado: "datos_invalidos:margen_objetivo" });
    casos.push({ json: { ...base, precio_final: "0" }, esperado: "datos_invalidos:precio_final" });
    casos.push({ json: { ...base, items: "no" }, esperado: "datos_invalidos:items" });
    casos.push({ json: { ...base, items: Array.from({ length: 201 }, () => ({ cantidad: 1, costo_unitario: "1" })) }, esperado: "datos_invalidos:items" });

    const filas = casos.map((k, i) => `(${i}, ${lit(JSON.stringify("e" in k ? V.datosCalculoParaRpc(k.e) : k.json))}::jsonb)`).join(",\n");
    const salida = sql(`create or replace function pg_temp.calc(p jsonb) returns jsonb language plpgsql as $f$
      begin return public.va_calcular(p); exception when others then return jsonb_build_object('error', sqlerrm); end $f$;
      select i || '|' || pg_temp.calc(d)::text from (values ${filas}) v(i, d) order by i;`);
    const porCaso = new Map(salida.split("\n").map((l) => { const k = l.indexOf("|"); return [Number(l.slice(0, k)), JSON.parse(l.slice(k + 1)) as J]; }));
    assert.equal(porCaso.size, casos.length);
    let comparados = 0, errores = 0;
    for (const [i, k] of casos.entries()) {
      const db = porCaso.get(i)!;
      if ("json" in k) {
        assert.equal(db.error, k.esperado, `SQL, caso inválido ${i}`);
        errores++;
        continue;
      }
      const ts = V.calcularPresupuesto(k.e);
      if (!ts.ok) {
        assert.equal(db.error, ts.error, `caso ${i}: el error de la base y el de TypeScript coinciden`);
        errores++;
        continue;
      }
      assert.equal(db.error, undefined, `caso ${i}: la base no debía fallar (${db.error})`);
      const v = ts.valor;
      assert.deepEqual(
        [c(db.costo_lineas), c(db.costo_servicios), c(db.costo_total), c(db.precio_objetivo), c(db.precio_total), c(db.cobro_servicios_fijos), c(db.precio_equipos)],
        [v.costoLineas, v.costoServicios, v.costoTotal, v.precioObjetivo, v.precioTotal, v.cobroServiciosFijos, v.precioEquipos],
        `caso ${i}: mismos importes al centavo`);
      comparados++;
    }
    // Los inválidos escritos a mano, también en TypeScript (lo que la UI puede llegar a armar).
    const tsErr = (e: V.EntradaPresupuesto) => { const x = V.calcularPresupuesto(e); return x.ok ? "ok" : x.error; };
    assert.equal(tsErr(ent([[1.5, 1]])), "datos_invalidos:items[1].cantidad");
    assert.equal(tsErr(ent([[1, 0.5]])), "datos_invalidos:items[1].costo_unitario");
    assert.equal(tsErr(ent([], { margenBp: 10_000 })), "datos_invalidos:margen_objetivo");
    assert.equal(tsErr(ent([], { precioFinal: 0 })), "datos_invalidos:precio_final");
    assert.ok(comparados >= 300 && errores >= 14, `${comparados} comparados, ${errores} errores`);
    console.log(`OK — (1) contrato SQL↔TS: ${comparados} cálculos iguales al centavo y ${errores} errores con el mismo código.`);
  }

  // ── 2) Permisos ───────────────────────────────────────────────────────
  {
    const datosAlquiler = { nombre: `${MARCA} permisos`, fecha: hoy, simuladores: 1, importe_acordado: "1000.00" };
    const eAnon = await rpcError("va_alquiler_crear", { p_clave: randomUUID(), p_datos: datosAlquiler }, anon);
    assert.match(eAnon, /permission denied/i, `anon no ejecuta las RPC (${eAnon})`);
    const lecturaAnon = await anon.from("va_operaciones").select("id").limit(1);
    assert.ok(lecturaAnon.error && /permission denied/i.test(lecturaAnon.error.message), "anon no lee las tablas");
    assert.match(await rpcError("va_calcular", { p: {} }, anon), /permission denied|could not find/i);

    assert.match(await rpcError("va_calcular", { p: {} }), /permission denied/i, "service_role no ejecuta las internas");
    assert.match(await rpcError("va_precio_objetivo", { p_costo: 1, p_margen: 1 }), /permission denied/i);
    const ins = await svc.from("va_operaciones").insert({ clave: randomUUID(), tipo: "alquiler", nombre: `${MARCA} directo`, fecha: hoy, importe_acordado: 1, simuladores: 1 });
    assert.ok(ins.error && /permission denied/i.test(ins.error.message), "service_role no inserta en las tablas");
    const upd = await svc.from("va_presupuestos").update({ referencia: "x" }).eq("referencia", "nunca");
    assert.ok(upd.error && /permission denied/i.test(upd.error.message), "service_role no actualiza");
    const del = await svc.from("va_movimientos").delete().eq("concepto", "nunca");
    assert.ok(del.error && /permission denied/i.test(del.error.message), "service_role no borra");
    const lectura = await svc.from("va_operaciones").select("id").limit(1);
    assert.equal(lectura.error, null, "service_role lee");

    // Por rol de la base, también authenticated (sin JWT de usuario a mano).
    for (const rol of ["anon", "authenticated"]) {
      const e1 = sqlError(`set role ${rol}; select public.va_alquiler_crear(gen_random_uuid(), '{}'::jsonb);`);
      assert.match(e1, /permission denied for function va_alquiler_crear/, `${rol}: ${e1}`);
      const e2 = sqlError(`set role ${rol}; select count(*) from public.va_presupuestos;`);
      assert.match(e2, /permission denied for table va_presupuestos/, `${rol}: ${e2}`);
    }
    // PUBLIC: un rol nuevo sin grants tampoco ejecuta.
    const e3 = sqlError(`begin; create role zz_va_sin_permisos nologin; grant zz_va_sin_permisos to current_user;
      grant usage on schema public to zz_va_sin_permisos; set local role zz_va_sin_permisos;
      select public.va_movimiento_anular(gen_random_uuid(), 'x');`);
    assert.match(e3, /permission denied for function va_movimiento_anular/, `PUBLIC: ${e3}`);
    assert.equal(sql("select count(*) from pg_roles where rolname = 'zz_va_sin_permisos';"), "0", "el rol de prueba no quedó");
    // search_path vacío y SECURITY DEFINER solo en las RPC (lo mismo que la verificación, desde la suite).
    assert.equal(sql(`select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname like 'va\\_%' and proconfig is distinct from array['search_path=""'];`), "0");
    assert.equal(sql(`select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname like 'va\\_%' and prosecdef;`), "10", "las 9 RPC de B0–B3 y va_cotizacion_registrar");
    assert.equal(sql(`select count(*) from public.va_operaciones where nombre like '${MARCA}%';`), "0", "nada se creó por los caminos prohibidos");
    console.log("OK — (2) permisos: anon/authenticated/PUBLIC sin acceso; service_role solo lee tablas y ejecuta solo las 10 RPC; search_path vacío.");
  }

  // ── 3) Recorrido de la venta ──────────────────────────────────────────
  let presupuestoVendido = "";
  {
    const cat = async (nombre: string) => (await rpc("va_catalogo_gestionar", { p_accion: "crear_categoria", p_id: null, p_version: null, p_datos: { nombre } })).id as string;
    const opcion = async (categoria: string, nombre: string, pesos: number) =>
      rpc("va_catalogo_gestionar", { p_accion: "crear_opcion", p_id: null, p_version: null, p_datos: { categoria_id: categoria, nombre, costo: T(P(pesos)) } });
    const cEstructura = await cat(`${MARCA} Estructura`);
    const cButaca = await cat(`${MARCA} Butaca`);
    const cPc = await cat(`${MARCA} PC`);
    const cPantalla = await cat(`${MARCA} Pantalla`);
    const cVolante = await cat(`${MARCA} Volante/base/pedales`);
    const opciones = [
      [await opcion(cEstructura, `${MARCA} Cockpit aluminio`, 400_000), `${MARCA} Estructura`],
      [await opcion(cButaca, `${MARCA} Butaca GT`, 180_000), `${MARCA} Butaca`],
      [await opcion(cPc, `${MARCA} PC SIM`, 950_000), `${MARCA} PC`],
      [await opcion(cPantalla, `${MARCA} Pantalla 50"`, 300_000), `${MARCA} Pantalla`],
      [await opcion(cVolante, `${MARCA} Base y pedales`, 570_000), `${MARCA} Volante/base/pedales`],
    ] as Array<[J, string]>;
    assert.match(await rpcError("va_catalogo_gestionar", { p_accion: "crear_categoria", p_id: null, p_version: null, p_datos: { nombre: `${MARCA} estructura` } }), /nombre_repetido/);
    assert.match(await rpcError("va_catalogo_gestionar", { p_accion: "editar_opcion", p_id: opciones[2][0].id, p_version: 99, p_datos: { costo: "1" } }), /version_desactualizada/);

    // Presupuesto: las líneas COPIAN nombre, categoría y costo del catálogo.
    const items = [
      ...opciones.map(([o, categoria]) => ({ categoria, opcion_id: o.id, descripcion: o.nombre, cantidad: 1, costo_unitario: T(c(o.costo)!) })),
      { descripcion: `${MARCA} Soporte de monitor y cableado`, cantidad: 1, costo_unitario: "50000.00" },
    ];
    const datos = {
      referencia: `${MARCA} Simulador GT`, cliente: "Juan P.", fecha: hoy, margen_objetivo: "15.00",
      traslado_costo: "60000.00", traslado_cobro: "80000.00", instalacion_costo: "40000.00", instalacion_cobro: "70000.00",
      precio_final: null, notas: "Entrega en Córdoba.", items,
    };
    const claveP = randomUUID();
    const [pA, pB] = await Promise.all([
      rpc("va_presupuesto_guardar", { p_clave: claveP, p_id: null, p_version: null, p_datos: datos }),
      rpc("va_presupuesto_guardar", { p_clave: claveP, p_id: null, p_version: null, p_datos: datos }),
    ]);
    assert.equal(pA.id, pB.id, "el doble toque no crea dos presupuestos");
    assert.equal([pA.repetida, pB.repetida].filter(Boolean).length, 1);
    let pres = pA.repetida ? pB : pA;
    assert.deepEqual([c(pres.costo_total), c(pres.precio_objetivo), c(pres.precio_total), pres.estado, pres.version], [P(2_550_000), P(3_000_000), P(3_000_000), "borrador", 1]);
    assert.equal(pres.items.length, 6);
    assert.equal(pres.clave, undefined, "la clave de idempotencia no sale en las respuestas");

    // La foto de la base = el cálculo de TypeScript sobre las líneas guardadas.
    const entradaDe = (p: J): V.EntradaPresupuesto => ({
      lineas: (p.items as J[]).map((i) => ({ cantidad: i.cantidad, costoUnitario: c(i.costo_unitario)! })),
      traslado: { costo: c(p.traslado_costo)!, cobro: c(p.traslado_cobro) }, instalacion: { costo: c(p.instalacion_costo)!, cobro: c(p.instalacion_cobro) },
      margenBp: Math.round(Number(p.margen_objetivo) * 100), precioFinal: c(p.precio_final),
    });
    const ts = V.calcularPresupuesto(entradaDe(pres));
    assert.ok(ts.ok && ts.valor.costoTotal === c(pres.costo_total) && ts.valor.precioTotal === c(pres.precio_total) && ts.valor.precioEquipos === P(2_850_000));

    // Actualizar el catálogo NO cambia el presupuesto.
    const pc = opciones[2][0];
    const pcNuevo = await rpc("va_catalogo_gestionar", { p_accion: "editar_opcion", p_id: pc.id, p_version: pc.version, p_datos: { costo: "1100000.00" } });
    assert.equal(c(pcNuevo.costo), P(1_100_000));
    assert.notEqual(pcNuevo.costo_actualizado_en, pc.costo_actualizado_en, "se registra cuándo cambió el costo");
    await rpc("va_catalogo_gestionar", { p_accion: "desactivar_opcion", p_id: opciones[0][0].id, p_version: opciones[0][0].version, p_datos: {} });
    const releido = (await svc.from("va_presupuesto_items").select("descripcion, costo_unitario, opcion_id").eq("presupuesto_id", pres.id).order("orden")).data!;
    assert.equal(c(releido[2].costo_unitario), P(950_000), "la línea conserva su costo copiado");
    assert.equal(sql(`select costo_total from public.va_presupuestos where id = '${pres.id}';`), "2550000.00");

    // Enviado y negociado (se edita estando enviado).
    pres = await rpc("va_presupuesto_estado", { p_id: pres.id, p_version: pres.version, p_accion: "enviar", p_clave: null });
    assert.equal(pres.estado, "enviado");
    pres = await rpc("va_presupuesto_guardar", { p_clave: null, p_id: pres.id, p_version: pres.version, p_datos: { ...datos, precio_final: "2900000.00" } });
    assert.deepEqual([pres.estado, c(pres.precio_objetivo), c(pres.precio_total)], ["enviado", P(3_000_000), P(2_900_000)]);
    assert.match(await rpcError("va_presupuesto_guardar", { p_clave: null, p_id: pres.id, p_version: pres.version - 1, p_datos: datos }), /version_desactualizada/);
    assert.match(await rpcError("va_presupuesto_guardar", { p_clave: null, p_id: pres.id, p_version: pres.version,
      p_datos: { ...datos, traslado_cobro: "3000000.00" } }), /servicios_superan_total/);

    // Venta con anticipo, en una sola operación. Doble toque con la misma clave → una sola venta.
    assert.match(await rpcError("va_venta_registrar", { p_clave: randomUUID(), p_presupuesto: pres.id, p_version: pres.version,
      p_datos: { fecha: manana, importe_acordado: "2900000.00" } }), /datos_invalidos:fecha/, "la fecha de venta no puede ser futura");
    assert.match(await rpcError("va_venta_registrar", { p_clave: randomUUID(), p_presupuesto: pres.id, p_version: pres.version,
      p_datos: { fecha: hoy, importe_acordado: "2900000.00", ingresos: [{ fecha: hoy, concepto: "Anticipo", importe: "3000000.00" }] } }), /cobro_supera_acordado/);
    assert.match(await rpcError("va_venta_registrar", { p_clave: randomUUID(), p_presupuesto: pres.id, p_version: pres.version,
      p_datos: { fecha: hoy, importe_acordado: "2900000.00", ingresos: [{ fecha: manana, concepto: "Anticipo", importe: "1" }] } }), /datos_invalidos:ingresos\[1\]\.fecha/);
    const claveV = randomUUID();
    const datosVenta = { fecha: hoy, importe_acordado: "2900000.00", notas: "Cerrado por teléfono.", finalizar: false,
      ingresos: [{ fecha: hoy, concepto: "Anticipo", importe: "1450000.00" }] };
    const [vA, vB] = await Promise.all([
      rpc("va_venta_registrar", { p_clave: claveV, p_presupuesto: pres.id, p_version: pres.version, p_datos: datosVenta }),
      rpc("va_venta_registrar", { p_clave: claveV, p_presupuesto: pres.id, p_version: pres.version, p_datos: datosVenta }),
    ]);
    assert.equal(vA.id, vB.id);
    assert.equal([vA.repetida, vB.repetida].filter(Boolean).length, 1);
    let venta = vA.repetida ? vB : vA;
    assert.deepEqual([venta.tipo, venta.estado, c(venta.importe_acordado), c(venta.costo_estimado), c(venta.precio_objetivo)],
      ["venta", "en_curso", P(2_900_000), P(2_550_000), P(3_000_000)], "la venta copia el costo y el precio al margen objetivo");
    assert.deepEqual([c(venta.cifras.cobrado), c(venta.cifras.pendiente)], [P(1_450_000), P(1_450_000)]);
    assert.equal(sql(`select count(*) from public.va_operaciones where presupuesto_id = '${pres.id}';`), "1");
    presupuestoVendido = pres.id;

    // Vendido: congelado.
    const vendido = (await svc.from("va_presupuestos").select("estado, version").eq("id", pres.id).single()).data!;
    assert.equal(vendido.estado, "vendido");
    assert.match(await rpcError("va_presupuesto_guardar", { p_clave: null, p_id: pres.id, p_version: vendido.version, p_datos: datos }), /presupuesto_no_editable/);
    assert.match(await rpcError("va_presupuesto_estado", { p_id: pres.id, p_version: vendido.version, p_accion: "descartar", p_clave: null }), /transicion_invalida/);
    assert.match(await rpcError("va_venta_registrar", { p_clave: randomUUID(), p_presupuesto: pres.id, p_version: vendido.version,
      p_datos: datosVenta }), /presupuesto_no_vendible/);

    const mov = async (tipo: "ingreso" | "costo", concepto: string, pesos: number, fecha = hoy) =>
      rpc("va_movimiento_registrar", { p_clave: randomUUID(), p_operacion: venta.id, p_datos: { tipo, fecha, concepto, importe: T(P(pesos)) } });
    let r = await mov("costo", "Compra de componentes", 2_480_000);
    assert.equal(c(r.operacion.cifras.resultado), P(420_000), "resultado provisional");
    await mov("costo", "Flete", 75_000);
    await mov("costo", "Técnico", 40_000);
    r = await mov("costo", "Viáticos", 25_000);
    venta = r.operacion;

    // FINALIZAR CON SALDO PENDIENTE: no exige saldo cero ni bajar el importe.
    venta = await rpc("va_operacion_gestionar", { p_id: venta.id, p_version: venta.version, p_accion: "finalizar", p_datos: {} });
    assert.equal(venta.estado, "finalizada");
    assert.deepEqual([c(venta.cifras.cobrado), c(venta.cifras.pendiente), c(venta.cifras.costos_reales), c(venta.cifras.resultado)],
      [P(1_450_000), P(1_450_000), P(2_620_000), P(280_000)], "finalizada con el saldo a la vista");
    assert.equal(c(venta.importe_acordado), P(2_900_000), "el acordado no se tocó");

    // Costos y datos: bloqueados hasta reabrir.
    assert.match(await rpcError("va_movimiento_registrar", { p_clave: randomUUID(), p_operacion: venta.id,
      p_datos: { tipo: "costo", fecha: hoy, concepto: "Tarde", importe: "1.00" } }), /operacion_finalizada/);
    const unCosto = (await svc.from("va_movimientos").select("id").eq("operacion_id", venta.id).eq("tipo", "costo").limit(1).single()).data!;
    assert.match(await rpcError("va_movimiento_anular", { p_id: unCosto.id, p_motivo: "error" }), /operacion_finalizada/);
    assert.match(await rpcError("va_operacion_gestionar", { p_id: venta.id, p_version: venta.version, p_accion: "editar", p_datos: { notas: "x" } }), /operacion_finalizada/);

    // Cobro posterior SIN reabrir.
    r = await mov("ingreso", "Saldo", 1_450_000);
    assert.equal(r.operacion.estado, "finalizada", "cobrar no reabre");
    assert.deepEqual([c(r.operacion.cifras.cobrado), c(r.operacion.cifras.pendiente), c(r.operacion.cifras.resultado)], [P(2_900_000), 0, P(280_000)]);
    assert.match(await rpcError("va_movimiento_registrar", { p_clave: randomUUID(), p_operacion: venta.id,
      p_datos: { tipo: "ingreso", fecha: hoy, concepto: "De más", importe: "0.01" } }), /cobro_supera_pendiente/);
    // Un cobro mal cargado se anula también con la operación finalizada.
    const saldo = r.movimiento;
    r = await rpc("va_movimiento_anular", { p_id: saldo.id, p_motivo: "Cargado dos veces" });
    assert.equal(c(r.operacion.cifras.pendiente), P(1_450_000));
    const r2 = await rpc("va_movimiento_anular", { p_id: saldo.id, p_motivo: "otra vez" });
    assert.equal(r2.repetida, true, "anular dos veces no falla ni duplica");
    await mov("ingreso", "Saldo", 1_450_000);

    // Reabrir para corregir costos y volver a finalizar.
    venta = (await svc.from("va_operaciones").select("*").eq("id", venta.id).single()).data!;
    venta = await rpc("va_operacion_gestionar", { p_id: venta.id, p_version: venta.version, p_accion: "reabrir", p_datos: {} });
    const tarde = await mov("costo", "Repuesto", 10_000);
    await rpc("va_movimiento_anular", { p_id: tarde.movimiento.id, p_motivo: "Lo pagó el cliente" });
    assert.match(await rpcError("va_operacion_gestionar", { p_id: venta.id, p_version: venta.version, p_accion: "editar",
      p_datos: { importe_acordado: "2800000.00", motivo_ajuste: "Descuento" } }), /acordado_menor_que_cobrado/);
    venta = await rpc("va_operacion_gestionar", { p_id: venta.id, p_version: venta.version, p_accion: "finalizar", p_datos: {} });

    // Cifras de la base = cifras de TypeScript sobre las filas leídas.
    const movs = (await svc.from("va_movimientos").select("tipo, importe, anulado_en").eq("operacion_id", venta.id)).data!;
    const cifras = V.cifrasOperacion({
      importeAcordado: c(venta.importe_acordado)!, costoEstimado: c(venta.costo_estimado), precioObjetivo: c(venta.precio_objetivo),
      estado: venta.estado, movimientos: movs.map((m) => ({ tipo: m.tipo, importe: c(m.importe)!, anulado: m.anulado_en !== null })),
    });
    assert.deepEqual([cifras.cobrado, cifras.pendiente, cifras.costosReales, cifras.resultado],
      [c(venta.cifras.cobrado), c(venta.cifras.pendiente), c(venta.cifras.costos_reales), c(venta.cifras.resultado)], "misma cuenta en SQL y en TypeScript");
    assert.deepEqual([cifras.resultado, cifras.margenRealDecimas, cifras.provisional, cifras.esperado!.diferencia, cifras.objetivo!.diferencia],
      [P(280_000), 97, false, -P(70_000), -P(170_000)]);
    console.log("OK — (3) venta: copia del catálogo, negociación, venta en una operación, finalizada con saldo, cobro posterior, costos solo reabriendo.");
  }

  // ── 4) Alquiler, ajustes, anulaciones y duplicar ──────────────────────
  {
    const evento = sumarDias(hoy, 14);
    const claveA = randomUUID();
    const datos = { nombre: `${MARCA} Expo Autos`, cliente: "Agencia", fecha: evento, lugar: "Predio ferial, Córdoba", simuladores: 3,
      importe_acordado: "1200000.00", costo_estimado: "350000.00" };
    const [aA, aB] = await Promise.all([
      rpc("va_alquiler_crear", { p_clave: claveA, p_datos: datos }),
      rpc("va_alquiler_crear", { p_clave: claveA, p_datos: datos }),
    ]);
    assert.equal(aA.id, aB.id);
    let expo = aA.repetida ? aB : aA;
    assert.deepEqual([expo.tipo, expo.fecha, expo.simuladores, c(expo.costo_estimado), expo.estado], ["alquiler", evento, 3, P(350_000), "en_curso"]);
    const mov = async (op: string, tipo: "ingreso" | "costo", concepto: string, pesos: number) =>
      rpc("va_movimiento_registrar", { p_clave: randomUUID(), p_operacion: op, p_datos: { tipo, fecha: hoy, concepto, importe: T(P(pesos)) } });
    await mov(expo.id, "ingreso", "Anticipo", 600_000);
    let r = await mov(expo.id, "costo", "Flete ida y vuelta", 180_000);
    assert.equal(c(r.operacion.cifras.resultado), P(1_020_000));
    await mov(expo.id, "costo", "Operadores", 160_000);
    r = await mov(expo.id, "costo", "Viáticos", 45_000);
    expo = await rpc("va_operacion_gestionar", { p_id: expo.id, p_version: r.operacion.version, p_accion: "finalizar", p_datos: {} });
    assert.deepEqual([expo.estado, c(expo.cifras.pendiente), c(expo.cifras.resultado)], ["finalizada", P(600_000), P(815_000)]);
    r = await mov(expo.id, "ingreso", "Saldo", 600_000);
    assert.deepEqual([r.operacion.estado, c(r.operacion.cifras.pendiente)], ["finalizada", 0]);

    // Importe acordado: la baja exige motivo y queda registrada; la suba no exige motivo.
    let cumple = await rpc("va_alquiler_crear", { p_clave: randomUUID(), p_datos: { nombre: `${MARCA} Cumpleaños corporativo`, fecha: hoy, simuladores: 1, importe_acordado: "400000.00" } });
    assert.equal(cumple.costo_estimado, null);
    await mov(cumple.id, "ingreso", "Anticipo", 200_000);
    assert.match(await rpcError("va_operacion_gestionar", { p_id: cumple.id, p_version: cumple.version, p_accion: "editar",
      p_datos: { importe_acordado: "350000.00" } }), /datos_invalidos:motivo_ajuste/);
    cumple = await rpc("va_operacion_gestionar", { p_id: cumple.id, p_version: cumple.version, p_accion: "editar",
      p_datos: { importe_acordado: "350000.00", motivo_ajuste: "Descuento por pago anticipado" } });
    assert.equal(c(cumple.importe_acordado), P(350_000));
    assert.match(await rpcError("va_operacion_gestionar", { p_id: cumple.id, p_version: cumple.version, p_accion: "editar",
      p_datos: { importe_acordado: "150000.00", motivo_ajuste: "x" } }), /acordado_menor_que_cobrado/);
    cumple = await rpc("va_operacion_gestionar", { p_id: cumple.id, p_version: cumple.version, p_accion: "editar", p_datos: { importe_acordado: "380000.00" } });
    const ajustes = (await svc.from("va_importe_ajustes").select("importe_anterior, importe_nuevo, motivo").eq("operacion_id", cumple.id).order("creado_en")).data!;
    assert.deepEqual(ajustes.map((a) => [c(a.importe_anterior), c(a.importe_nuevo), a.motivo]),
      [[P(400_000), P(350_000), "Descuento por pago anticipado"], [P(350_000), P(380_000), null]]);
    cumple = (await svc.from("va_operaciones").select("*").eq("id", cumple.id).single()).data!;
    assert.match(await rpcError("va_operacion_gestionar", { p_id: cumple.id, p_version: cumple.version, p_accion: "editar", p_datos: {} }), /sin_cambio/);
    cumple = await rpc("va_operacion_gestionar", { p_id: cumple.id, p_version: cumple.version, p_accion: "finalizar", p_datos: {} });
    assert.deepEqual([cumple.estado, c(cumple.cifras.pendiente)], ["finalizada", P(180_000)], "finalizado con saldo");

    // Anular: con movimientos vigentes no; sin movimientos sí, y la operación queda inmutable.
    assert.match(await rpcError("va_operacion_gestionar", { p_id: expo.id, p_version: r.operacion.version, p_accion: "anular", p_datos: { motivo: "x" } }), /operacion_con_movimientos/);
    let erronea = await rpc("va_alquiler_crear", { p_clave: randomUUID(), p_datos: { nombre: `${MARCA} Cargado por error`, fecha: hoy, simuladores: 2, importe_acordado: "1.00" } });
    assert.match(await rpcError("va_operacion_gestionar", { p_id: erronea.id, p_version: erronea.version, p_accion: "anular", p_datos: {} }), /datos_invalidos:motivo/);
    erronea = await rpc("va_operacion_gestionar", { p_id: erronea.id, p_version: erronea.version, p_accion: "anular", p_datos: { motivo: "Duplicado" } });
    assert.ok(erronea.anulada_en);
    assert.match(await rpcError("va_operacion_gestionar", { p_id: erronea.id, p_version: erronea.version, p_accion: "finalizar", p_datos: {} }), /operacion_anulada/);
    assert.match(await rpcError("va_movimiento_registrar", { p_clave: randomUUID(), p_operacion: erronea.id,
      p_datos: { tipo: "ingreso", fecha: hoy, concepto: "x", importe: "1" } }), /operacion_anulada/);

    // Venta anulada (sin movimientos): el presupuesto vuelve a borrador si nunca se envió, y se puede vender de nuevo.
    let p2 = await rpc("va_presupuesto_guardar", { p_clave: randomUUID(), p_id: null, p_version: null, p_datos: {
      referencia: `${MARCA} Simulador F1`, fecha: hoy, margen_objetivo: "15", traslado_costo: "0", instalacion_costo: "0",
      items: [{ descripcion: "Simulador F1 completo", cantidad: 1, costo_unitario: "1700000" }] } });
    assert.equal(c(p2.precio_total), P(2_000_000));
    const v2 = await rpc("va_venta_registrar", { p_clave: randomUUID(), p_presupuesto: p2.id, p_version: p2.version, p_datos: { fecha: hoy, importe_acordado: "2000000" } });
    const v2Anulada = await rpc("va_operacion_gestionar", { p_id: v2.id, p_version: v2.version, p_accion: "anular", p_datos: { motivo: "El cliente desistió antes de pagar" } });
    assert.ok(v2Anulada.anulada_en);
    p2 = (await svc.from("va_presupuestos").select("*").eq("id", p2.id).single()).data!;
    assert.equal(p2.estado, "borrador");
    const v3 = await rpc("va_venta_registrar", { p_clave: randomUUID(), p_presupuesto: p2.id, p_version: p2.version, p_datos: { fecha: hoy, importe_acordado: "2000000", finalizar: true,
      costos: [{ fecha: hoy, concepto: "Simulador", importe: "1700000" }] } });
    assert.deepEqual([v3.estado, c(v3.cifras.resultado), c(v3.cifras.pendiente)], ["finalizada", P(300_000), P(2_000_000)], "vendida y finalizada en la misma carga, con todo el saldo pendiente");
    assert.equal(sql(`select count(*) from public.va_operaciones where presupuesto_id = '${p2.id}' and anulada_en is null;`), "1");

    // Duplicar: copia tal cual (costos copiados, no los del catálogo), sin precio final, borrador y fecha de hoy.
    const claveD = randomUUID();
    const d1 = await rpc("va_presupuesto_estado", { p_id: presupuestoVendido, p_version: null, p_accion: "duplicar", p_clave: claveD });
    const d2 = await rpc("va_presupuesto_estado", { p_id: presupuestoVendido, p_version: null, p_accion: "duplicar", p_clave: claveD });
    assert.equal(d1.id, d2.id);
    assert.equal(d2.repetida, true);
    assert.deepEqual([d1.estado, d1.fecha, d1.precio_final, d1.duplicado_de, d1.referencia.startsWith("Copia de "), d1.items.length],
      ["borrador", hoy, null, presupuestoVendido, true, 6]);
    assert.equal(c(d1.items[2].costo_unitario), P(950_000), "el costo copiado, aunque el catálogo hoy diga 1.100.000");
    assert.deepEqual([c(d1.costo_total), c(d1.precio_total)], [P(2_550_000), P(3_000_000)], "sin el precio final vuelve al precio objetivo");
    console.log("OK — (4) alquiler finalizado con saldo y cobrado después, ajustes con motivo, anulaciones, venta anulada y duplicar.");
  }

  // ── 5) Carrera real de cobros ─────────────────────────────────────────
  {
    const op = await rpc("va_alquiler_crear", { p_clave: randomUUID(), p_datos: { nombre: `${MARCA} Carrera`, fecha: hoy, simuladores: 1, importe_acordado: "1000.00" } });
    // Sesión A: registra 700 y espera 2 s ANTES del commit, con la fila de la operación bloqueada.
    const a = spawn("docker", ARGS_PSQL, { stdio: ["pipe", "pipe", "pipe"] });
    let salidaA = "";
    a.stdout.on("data", (d) => (salidaA += d));
    a.stderr.on("data", (d) => (salidaA += d));
    const finA = new Promise<number>((res) => a.on("close", (code) => res(code ?? -1)));
    a.stdin.end(`begin;
      select (public.va_movimiento_registrar(gen_random_uuid(), '${op.id}', '{"tipo":"ingreso","fecha":"${hoy}","concepto":"A","importe":"700"}') -> 'movimiento' ->> 'importe');
      select pg_sleep(2) /* va_carrera */;
      commit;`);
    // B sale recién cuando A ya escribió y está durmiendo con el bloqueo tomado.
    for (let i = 0; ; i++) {
      const n = sql(`select count(*) from pg_stat_activity where pid <> pg_backend_pid() and state = 'active' and query like '%va\\_carrera%';`);
      if (n === "1") break;
      assert.ok(i < 100, "la sesión A no llegó a la espera");
      await new Promise((res) => setTimeout(res, 100));
    }
    // Sesión B (por la API real): 400 más superaría el acordado. Tiene que esperar a A y rechazarse.
    const t0 = Date.now();
    const eB = await rpcError("va_movimiento_registrar", { p_clave: randomUUID(), p_operacion: op.id, p_datos: { tipo: "ingreso", fecha: hoy, concepto: "B", importe: "400" } });
    const esperoB = Date.now() - t0;
    assert.equal(await finA, 0, salidaA);
    assert.match(eB, /cobro_supera_pendiente/);
    assert.ok(esperoB >= 900, `B esperó el commit de A (${esperoB} ms)`);
    assert.equal(sql(`select sum(importe) from public.va_movimientos where operacion_id = '${op.id}' and anulado_en is null;`), "700.00");
    // Control: sin la sesión A, el mismo cobro de 400 entra enseguida.
    const libre = await rpc("va_alquiler_crear", { p_clave: randomUUID(), p_datos: { nombre: `${MARCA} Control`, fecha: hoy, simuladores: 1, importe_acordado: "1000.00" } });
    const t1 = Date.now();
    await rpc("va_movimiento_registrar", { p_clave: randomUUID(), p_operacion: libre.id, p_datos: { tipo: "ingreso", fecha: hoy, concepto: "B", importe: "400" } });
    assert.ok(Date.now() - t1 < esperoB, "la espera de B vino del bloqueo de A");
    console.log(`OK — (5) carrera real: B esperó ${esperoB} ms el commit de A y se rechazó; lo cobrado quedó en 700 de 1.000.`);
  }

  // ── 6) Fecha de negocio en Argentina ──────────────────────────────────
  {
    for (const zona of ["Etc/GMT+12", "Etc/GMT-14", "UTC"]) {
      const d = sql(`begin; select set_config('timezone', '${zona}', true);
        select public.va_hoy()::text; rollback;`).split("\n").filter(Boolean).pop();
      assert.equal(d, hoyEnSim(), `va_hoy con la sesión en ${zona}`);
    }
    console.log("OK — (6) va_hoy = hoyEnSim con la zona de sesión en −12, +14 y UTC.");
  }

  // ── 7) Defensa en profundidad (escrituras directas que esquivan las RPC) ─
  {
    const vendido = sql(`select id from public.va_presupuestos where id = '${presupuestoVendido}';`);
    const op = sql(`select id from public.va_operaciones where presupuesto_id = '${vendido}' and anulada_en is null;`);
    const enCurso = sql(`select id from public.va_operaciones where nombre = '${MARCA} Control';`);
    const casos: Array<[string, RegExp]> = [
      [`update public.va_presupuesto_items set costo_unitario = 1 where presupuesto_id = '${vendido}';`, /items_inmutables/],
      [`delete from public.va_presupuesto_items where presupuesto_id = '${vendido}';`, /presupuesto_no_editable/],
      [`update public.va_presupuestos set referencia = 'otra' where id = '${vendido}';`, /presupuesto_no_editable/],
      [`update public.va_presupuestos set estado = 'descartado', descartado_en = now() where id = '${vendido}';`, /transicion_invalida/],
      [`insert into public.va_movimientos (clave, operacion_id, tipo, fecha, concepto, importe) values (gen_random_uuid(), '${op}', 'costo', current_date, 'x', 1);`, /operacion_finalizada/],
      [`update public.va_movimientos set importe = 1 where operacion_id = '${op}';`, /movimiento_inmutable/],
      [`update public.va_operaciones set costo_estimado = 1 where id = '${op}';`, /operacion_inmutable/],
      [`update public.va_operaciones set importe_acordado = 1 where id = '${op}';`, /operacion_finalizada/],
      [`begin; insert into public.va_movimientos (clave, operacion_id, tipo, fecha, concepto, importe) values (gen_random_uuid(), '${enCurso}', 'ingreso', current_date, 'x', 999999); commit;`, /integridad:cobrado_supera_acordado/],
      [`begin; update public.va_operaciones set anulada_en = now(), anulada_motivo = 'x' where id = '${op}'; commit;`, /operacion_con_movimientos/],
    ];
    for (const [q, re] of casos) assert.match(sqlError(q), re, q);
    // Marcar vendido un presupuesto sin venta: lo frena el trigger diferido al confirmar.
    const borrador = sql(`select id from public.va_presupuestos where referencia like 'Copia de ${MARCA}%' limit 1;`);
    assert.match(sqlError(`begin; update public.va_presupuestos set estado = 'vendido' where id = '${borrador}'; commit;`), /integridad:vendido/);
    console.log(`OK — (7) defensa en profundidad: ${casos.length + 1} escrituras directas frenadas por los triggers.`);
  }

  // ── 8) Independencia ──────────────────────────────────────────────────
  {
    const verificacion = sql(readFileSync("db/ventas-alquileres.verificacion.sql", "utf8"));
    const resultado = verificacion.split("\n").find((l) => l.startsWith("RESULTADO VA-B0"));
    // 33 controles desde db/ventas-alquileres-iva-usd.sql (T26–T33: IVA, dólares y cotización).
    assert.ok(resultado && /\|t\|34 de 34$/.test(resultado), `verificación con los datos de la suite: ${resultado}\n${verificacion}`);
    const huellaDespues = huellaAjena();
    assert.equal(huellaDespues, huellaAntes, "ninguna tabla fuera de va_* cambió (Finanzas, con md5 de cada fin_*)");
    console.log("OK — (8) independencia: Finanzas y el resto de las tablas idénticas; verificación 25/25 sobre los datos de la suite.");
  }

  limpiar();
  assert.equal(sql(`select count(*) from public.va_presupuestos where referencia like '%zzvab0%';`), "0");
  console.log("OK — ventasAlquileres integración: contrato, permisos, recorridos, finalizar con saldo, carrera real, fechas, triggers e independencia.");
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
