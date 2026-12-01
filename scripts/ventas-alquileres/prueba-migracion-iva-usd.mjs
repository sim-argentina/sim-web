// Prueba de la migración incremental db/ventas-alquileres-iva-usd.sql sobre datos existentes,
// en bases DESCARTABLES del contenedor local (nunca Producción, nunca la base de pruebas):
//
//   1. crea una base nueva y le aplica db/ventas-alquileres.sql (el esquema que hoy está en
//      Producción, sin IVA ni dólares);
//   2. carga datos con las RPC de ese esquema: catálogo (con una opción desactivada), presupuestos
//      en todos los estados (con fijos, precio final y un duplicado), ventas con cobros parciales,
//      finalizada con saldo, cobro posterior, una venta anulada cuyo presupuesto se reeditó y se
//      volvió a vender, y un evento de alquiler con ajuste, corrección y anulaciones;
//   3. guarda una foto de TODAS las filas va_* y de las cifras de cada operación;
//   4. aplica la migración en sus tramos (scripts/ventas-alquileres/partir-sql.mjs), cada uno en
//      una transacción, como en Producción;
//   5. exige: las mismas filas con los mismos valores (ids, importes, cobros, saldos, versiones,
//      fechas), las columnas nuevas en su valor neutro (pesos, sin IVA, sin cotización), las mismas
//      cifras, la verificación 34 de 34 y que la forma ANTERIOR de las RPC siga funcionando (la app
//      vieja convive con el SQL nuevo hasta el deploy);
//      Además, db/ventas-alquileres-iva-usd.datos.sql (el control de Producción) da lo mismo antes
//      y después de migrar;
//   6. vuelta atrás y pausa: con solo datos de la forma anterior, la consulta de vuelta atrás
//      (db/ventas-alquileres-iva-usd.vuelta-atras.sql) dice «segura»; con un dato nuevo (una opción
//      con IVA de compra), no. La pausa (db/ventas-alquileres.pausa.sql) le quita al servidor la
//      lectura y las RPC sin tocar una fila, y reanudar vuelve exactamente a la huella anterior;
//   7. reaplica el archivo entero (idempotencia: misma foto, misma huella) y compara la huella con
//      otra base nueva migrada de una vez, sin datos;
//   8. migración INTERRUMPIDA: sobre una copia de los datos sin migrar, para cada k aplica los
//      tramos 1..k y repite todo lo que hace la app publicada (la siembra, con la forma anterior de
//      todas sus RPC, y la edición del costo de una opción ya existente); exige que funcione y que
//      lo existente no cambie. Después completa los tramos restantes y exige 34 de 34, la misma
//      huella y «vuelta atrás segura». Cada k en una transacción que se deshace;
//   9. borra las bases descartables, también si algo falla.
//
//   node scripts/ventas-alquileres/prueba-migracion-iva-usd.mjs

import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strict as assert } from "node:assert";

const CONTENEDOR = process.env.SIM_TEST_CONTENEDOR_DB || "supabase_db_sim-web-pruebas";
assert.match(CONTENEDOR, /^supabase_db_[a-z0-9-]+$/, "solo el contenedor local");
const sufijo = Date.now().toString(36);
const BASES = { datos: `va_mig_datos_${sufijo}`, vacia: `va_mig_vacia_${sufijo}`, tramos: `va_mig_tramos_${sufijo}` };

function psql(base, sql, { unaTransaccion = false } = {}) {
  const args = ["exec", "-i", CONTENEDOR, "psql", "-U", "postgres", "-d", base, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"];
  if (unaTransaccion) args.push("-1");
  args.push("-f", "-");
  return execFileSync("docker", args, { input: sql, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}
const json = (base, sql) => JSON.parse(psql(base, sql) || "null");

/** Lo que hace la app publicada, con la forma anterior de TODAS sus RPC; `s` distingue los nombres. */
const sembrar = (s = "") => `
do $sembrar$
declare
  hoy date := public.va_hoy();
  c1 jsonb; c2 jsonb; o1 jsonb; o2 jsonb; o3 jsonb;
  pa jsonb; pb jsonb; pc jsonb; pd jsonb; pe jsonb;
  vb jsonb; vc jsonb; vc2 jsonb; ev jsonb; x jsonb;
  ver integer;
begin
  c1 := public.va_catalogo_gestionar('crear_categoria', null, null, '{"nombre":"Estructura${s}"}');
  c2 := public.va_catalogo_gestionar('crear_categoria', null, null, '{"nombre":"PC${s}"}');
  o1 := public.va_catalogo_gestionar('crear_opcion', null, null, jsonb_build_object('categoria_id', c1->>'id', 'nombre', 'Cockpit aluminio', 'costo', '400000'));
  o2 := public.va_catalogo_gestionar('crear_opcion', null, null, jsonb_build_object('categoria_id', c2->>'id', 'nombre', 'PC gamer', 'costo', '950000.50'));
  o3 := public.va_catalogo_gestionar('crear_opcion', null, null, jsonb_build_object('categoria_id', c1->>'id', 'nombre', 'Butaca vieja', 'costo', '120000'));
  x := public.va_catalogo_gestionar('desactivar_opcion', (o3->>'id')::uuid, 1, '{}');
  x := public.va_catalogo_gestionar('editar_opcion', (o1->>'id')::uuid, 1, '{"costo":"410000"}');

  -- A: borrador con catálogo, concepto manual, traslado fijo e instalación incluida.
  pa := public.va_presupuesto_guardar(gen_random_uuid(), null, null, jsonb_build_object('referencia', 'A borrador', 'cliente', 'Cliente A', 'fecha', hoy,
    'items', jsonb_build_array(
      jsonb_build_object('categoria', 'Estructura', 'opcion_id', o1->>'id', 'descripcion', 'Cockpit aluminio', 'cantidad', 2, 'costo_unitario', '410000.00'),
      jsonb_build_object('categoria', null, 'opcion_id', null, 'descripcion', 'Volante', 'cantidad', 1, 'costo_unitario', '333333.33')),
    'traslado_costo', '60000.00', 'traslado_cobro', '80000.00', 'instalacion_costo', '40000.00', 'instalacion_cobro', null,
    'margen_objetivo', '17.50', 'precio_final', null));

  -- B: enviado, vendido con anticipo y costo, otro costo, finalizada CON SALDO y un cobro posterior.
  pb := public.va_presupuesto_guardar(gen_random_uuid(), null, null, jsonb_build_object('referencia', 'B vendido', 'cliente', null, 'fecha', hoy,
    'items', jsonb_build_array(jsonb_build_object('categoria', 'PC', 'opcion_id', o2->>'id', 'descripcion', 'PC gamer', 'cantidad', 1, 'costo_unitario', '950000.50')),
    'traslado_costo', '0', 'traslado_cobro', null, 'instalacion_costo', '0', 'instalacion_cobro', null, 'margen_objetivo', '15', 'precio_final', '1150000'));
  pb := public.va_presupuesto_estado((pb->>'id')::uuid, (pb->>'version')::int, 'enviar', null);
  vb := public.va_venta_registrar(gen_random_uuid(), (pb->>'id')::uuid, (pb->>'version')::int, jsonb_build_object('fecha', hoy, 'importe_acordado', '1100000',
    'ingresos', jsonb_build_array(jsonb_build_object('fecha', hoy, 'concepto', 'Anticipo', 'importe', '500000')),
    'costos', jsonb_build_array(jsonb_build_object('fecha', hoy, 'concepto', 'PC', 'importe', '960000'))));
  x := public.va_movimiento_registrar(gen_random_uuid(), (vb->>'id')::uuid, jsonb_build_object('tipo', 'costo', 'fecha', hoy, 'concepto', 'Flete', 'importe', '55000.55'));
  select version into ver from public.va_operaciones where id = (vb->>'id')::uuid;
  x := public.va_operacion_gestionar((vb->>'id')::uuid, ver, 'finalizar', '{}');
  x := public.va_movimiento_registrar(gen_random_uuid(), (vb->>'id')::uuid, jsonb_build_object('tipo', 'ingreso', 'fecha', hoy, 'concepto', 'Cuota', 'importe', '300000'));

  -- C: vendida y anulada; el presupuesto vuelve, se reedita (precio final) y se vende otra vez.
  pc := public.va_presupuesto_guardar(gen_random_uuid(), null, null, jsonb_build_object('referencia', 'C revendido', 'cliente', 'Cliente C', 'fecha', hoy,
    'items', jsonb_build_array(jsonb_build_object('categoria', null, 'opcion_id', null, 'descripcion', 'Simulador completo', 'cantidad', 1, 'costo_unitario', '2000000')),
    'traslado_costo', '70000', 'traslado_cobro', '90000', 'instalacion_costo', '30000', 'instalacion_cobro', '0', 'margen_objetivo', '20', 'precio_final', null));
  vc := public.va_venta_registrar(gen_random_uuid(), (pc->>'id')::uuid, (pc->>'version')::int, jsonb_build_object('fecha', hoy, 'importe_acordado', '2600000'));
  x := public.va_operacion_gestionar((vc->>'id')::uuid, (vc->>'version')::int, 'anular', '{"motivo":"El cliente cambió el pedido"}');
  select version into ver from public.va_presupuestos where id = (pc->>'id')::uuid;
  pc := public.va_presupuesto_guardar(null, (pc->>'id')::uuid, ver, jsonb_build_object('referencia', 'C revendido', 'cliente', 'Cliente C', 'fecha', hoy,
    'items', jsonb_build_array(jsonb_build_object('categoria', null, 'opcion_id', null, 'descripcion', 'Simulador completo', 'cantidad', 1, 'costo_unitario', '2100000')),
    'traslado_costo', '70000', 'traslado_cobro', '90000', 'instalacion_costo', '30000', 'instalacion_cobro', '0', 'margen_objetivo', '20', 'precio_final', '2750000'));
  vc2 := public.va_venta_registrar(gen_random_uuid(), (pc->>'id')::uuid, (pc->>'version')::int, jsonb_build_object('fecha', hoy, 'importe_acordado', '2750000',
    'ingresos', jsonb_build_array(jsonb_build_object('fecha', hoy, 'concepto', 'Seña', 'importe', '1000000.01'))));
  x := public.va_movimiento_registrar(gen_random_uuid(), (vc2->>'id')::uuid, jsonb_build_object('tipo', 'ingreso', 'fecha', hoy, 'concepto', 'Transferencia', 'importe', '250000'));
  x := public.va_movimiento_corregir(gen_random_uuid(), (x->'movimiento'->>'id')::uuid, jsonb_build_object('motivo', 'Era otro importe', 'fecha', hoy, 'concepto', 'Transferencia', 'importe', '240000'));
  select version into ver from public.va_operaciones where id = (vc2->>'id')::uuid;
  x := public.va_operacion_gestionar((vc2->>'id')::uuid, ver, 'editar', '{"importe_acordado":"2700000","motivo_ajuste":"Descuento por pago"}');

  -- D descartado y E duplicado de A.
  pd := public.va_presupuesto_guardar(gen_random_uuid(), null, null, jsonb_build_object('referencia', 'D descartado', 'cliente', null, 'fecha', hoy,
    'items', jsonb_build_array(jsonb_build_object('categoria', null, 'opcion_id', null, 'descripcion', 'Prueba', 'cantidad', 3, 'costo_unitario', '0.01')),
    'traslado_costo', '0', 'traslado_cobro', null, 'instalacion_costo', '0', 'instalacion_cobro', null, 'margen_objetivo', '33.33', 'precio_final', null));
  pd := public.va_presupuesto_estado((pd->>'id')::uuid, (pd->>'version')::int, 'descartar', null);
  pe := public.va_presupuesto_estado((pa->>'id')::uuid, null, 'duplicar', gen_random_uuid());

  -- Evento de alquiler: cobros, un costo, ajuste en baja con motivo, corrección, anulación y fin.
  ev := public.va_alquiler_crear(gen_random_uuid(), jsonb_build_object('nombre', 'Expo Córdoba', 'cliente', 'Feria', 'fecha', hoy + 10, 'lugar', 'Predio',
    'simuladores', 3, 'importe_acordado', '900000', 'costo_estimado', '400000', 'notas', null));
  x := public.va_movimiento_registrar(gen_random_uuid(), (ev->>'id')::uuid, jsonb_build_object('tipo', 'ingreso', 'fecha', hoy, 'concepto', 'Seña', 'importe', '300000'));
  x := public.va_movimiento_registrar(gen_random_uuid(), (ev->>'id')::uuid, jsonb_build_object('tipo', 'costo', 'fecha', hoy, 'concepto', 'Personal', 'importe', '150000'));
  x := public.va_movimiento_anular((x->'movimiento'->>'id')::uuid, 'Cargado dos veces');
  x := public.va_movimiento_registrar(gen_random_uuid(), (ev->>'id')::uuid, jsonb_build_object('tipo', 'costo', 'fecha', hoy, 'concepto', 'Personal', 'importe', '160000'));
  select version into ver from public.va_operaciones where id = (ev->>'id')::uuid;
  x := public.va_operacion_gestionar((ev->>'id')::uuid, ver, 'editar', '{"importe_acordado":"850000","motivo_ajuste":"Un simulador menos"}');
  select version into ver from public.va_operaciones where id = (ev->>'id')::uuid;
  x := public.va_operacion_gestionar((ev->>'id')::uuid, ver, 'finalizar', '{}');
end
$sembrar$;`;
const SEMBRAR = sembrar();

const TABLAS = ["va_categorias", "va_opciones", "va_presupuestos", "va_presupuesto_items", "va_operaciones", "va_movimientos", "va_importe_ajustes"];
const FOTO_SQL = `select jsonb_build_object(${TABLAS.map((t) => `'${t}', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]'::jsonb) from public.${t} x)`).join(", ")})::text;`;
const foto = (base) => json(base, FOTO_SQL);
const cifras = (base) => json(base, "select coalesce(jsonb_object_agg(id, public.va_operacion_cifras(id)), '{}'::jsonb)::text from public.va_operaciones;");
const HUELLA_SQL = readFileSync("db/ventas-alquileres.huella.sql", "utf8");
const VERIFICACION_SQL = readFileSync("db/ventas-alquileres.verificacion.sql", "utf8");
const VUELTA_SQL = readFileSync("db/ventas-alquileres-iva-usd.vuelta-atras.sql", "utf8");
const DATOS_SQL = readFileSync("db/ventas-alquileres-iva-usd.datos.sql", "utf8");
const lineas = (s) => s.split("\n").map((l) => l.trim()).filter(Boolean);
const huella = (base) => lineas(psql(base, HUELLA_SQL));
const verificacion = (base) => lineas(psql(base, VERIFICACION_SQL));
const vueltaAtras = (base) => lineas(psql(base, VUELTA_SQL));
/** Un error esperado: su texto (o "sin error"). */
function errorDe(fn) {
  try {
    fn();
    return "sin error";
  } catch (e) {
    return String(e.stderr ?? e);
  }
}
/** Las filas que ya estaban siguen con los mismos valores en sus columnas de antes. */
function mismasFilas(antes, ahora, donde) {
  for (const t of TABLAS) {
    const porId = new Map(ahora[t].map((f) => [f.id, f]));
    for (const previa of antes[t]) {
      const fila = porId.get(previa.id);
      assert.ok(fila, `${donde} · ${t} ${previa.id}: sigue estando`);
      for (const [col, valor] of Object.entries(previa)) assert.deepEqual(fila[col], valor, `${donde} · ${t} ${previa.id} · ${col}: sin cambios`);
    }
  }
}

/** Los tramos tal como se aplican por el MCP (scripts/ventas-alquileres/partir-sql.mjs). */
function leerTramos() {
  const dir = mkdtempSync(join(tmpdir(), "va-iva-usd-"));
  try {
    execFileSync("node", ["scripts/ventas-alquileres/partir-sql.mjs", dir, "db/ventas-alquileres-iva-usd.sql", "ventas_iva_usd"], { encoding: "utf8" });
    const tramos = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(join(dir, f), "utf8"));
    assert.ok(tramos.length >= 8, "tramos de la migración");
    return tramos;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const TRAMOS = leerTramos();
/** Las copias del paso 8 (se borran al final, también si algo falla). */
const COPIAS = [];

function main() {
  for (const b of [BASES.datos, BASES.vacia]) psql("postgres", `create database ${b};`);
  // 1-2. Esquema actual de Producción y datos cargados con sus RPC.
  psql(BASES.datos, readFileSync("db/ventas-alquileres.sql", "utf8"), { unaTransaccion: true });
  psql(BASES.datos, SEMBRAR, { unaTransaccion: true });
  const antes = foto(BASES.datos);
  const cifrasAntes = cifras(BASES.datos);
  // El control de datos que se corre en Producción antes y después de migrar.
  const datosAntes = lineas(psql(BASES.datos, DATOS_SQL));
  const filas = Object.fromEntries(TABLAS.map((t) => [t, antes[t].length]));
  assert.ok(filas.va_opciones === 3 && filas.va_presupuestos === 5 && filas.va_operaciones === 4 && filas.va_movimientos >= 8, `datos sembrados: ${JSON.stringify(filas)}`);
  // Una copia SIN migrar para la migración interrumpida (paso 8).
  psql("postgres", `create database ${BASES.tramos} template ${BASES.datos};`);
  console.log(`OK — esquema anterior con datos: ${JSON.stringify(filas)}.`);

  // 4. Migración en tramos, uno por transacción.
  for (const t of TRAMOS) psql(BASES.datos, t, { unaTransaccion: true });
  console.log(`OK — migración aplicada en ${TRAMOS.length} tramos sin errores.`);

  // 5. Las mismas filas, los mismos valores; lo nuevo, neutro.
  const despues = foto(BASES.datos);
  for (const t of TABLAS) {
    assert.equal(despues[t].length, antes[t].length, `${t}: misma cantidad de filas`);
    despues[t].forEach((fila, k) => {
      const previa = antes[t][k];
      for (const [col, valor] of Object.entries(previa)) assert.deepEqual(fila[col], valor, `${t} ${previa.id} · ${col}: sin cambios`);
    });
  }
  for (const o of despues.va_opciones) assert.deepEqual([o.moneda, o.importe_base, o.iva_compra], ["ARS", o.costo, false], `opción ${o.nombre}: pesos, base = costo, sin IVA agregado`);
  for (const i of despues.va_presupuesto_items) assert.deepEqual([i.moneda, i.importe_base, i.iva_compra], ["ARS", i.costo_unitario, false], `línea ${i.descripcion}: pesos, base = costo`);
  for (const p of despues.va_presupuestos) {
    assert.deepEqual([p.iva_venta, p.iva_venta_importe, p.total_cliente, p.iva_compra_total, p.cotizacion_id, p.cotizacion_usd, p.cotizacion_anterior],
      [false, 0, p.precio_total, 0, null, null, false], `presupuesto ${p.referencia}: sin IVA ni cotización, total = precio`);
  }
  for (const o of despues.va_operaciones) {
    assert.deepEqual([o.iva_venta, o.iva_venta_importe, o.total_cliente, o.iva_compra_estimado, o.cotizacion_id, o.cotizacion_usd],
      [false, 0, o.importe_acordado, 0, null, null], `operación ${o.nombre}: sin IVA ni cotización, total = acordado`);
  }
  const cifrasDespues = cifras(BASES.datos);
  for (const [id, c] of Object.entries(cifrasAntes)) {
    const d = cifrasDespues[id];
    for (const k of ["cobrado", "costos_reales", "pendiente", "resultado"]) assert.deepEqual(d[k], c[k], `cifras ${id} · ${k}: iguales`);
    const op = despues.va_operaciones.find((o) => o.id === id);
    assert.deepEqual([d.iva_venta, d.cobrado_iva, d.cobrado_sin_iva, d.total_cliente], [0, 0, c.cobrado, op.importe_acordado], `cifras ${id}: sin IVA`);
  }
  const datosDespues = lineas(psql(BASES.datos, DATOS_SQL));
  assert.deepEqual(datosDespues, datosAntes, "db/ventas-alquileres-iva-usd.datos.sql da lo mismo antes y después");
  assert.equal(datosAntes.length, 8);
  console.log("OK — mismas filas y valores (ids, importes, cobros, saldos, versiones y fechas); columnas nuevas neutras; mismas cifras; el control de datos da lo mismo antes y después:");
  for (const l of datosDespues) console.log(`   ${l}`);

  const ver = verificacion(BASES.datos);
  assert.equal(ver.at(-1), "RESULTADO VA-B0|t|34 de 34", ver.filter((l) => /\|f\|/.test(l)).join("\n"));
  console.log("OK — verificación 34 de 34 con los datos migrados.");

  // La forma ANTERIOR de las RPC sigue andando (la app publicada convive con el SQL nuevo hasta el deploy).
  const viejo = json(BASES.datos, `select (public.va_presupuesto_guardar(gen_random_uuid(), null, null, jsonb_build_object('referencia', 'F forma anterior', 'cliente', null,
    'fecha', public.va_hoy(), 'items', jsonb_build_array(jsonb_build_object('categoria', null, 'opcion_id', null, 'descripcion', 'Algo', 'cantidad', 2, 'costo_unitario', '1000')),
    'traslado_costo', '0', 'traslado_cobro', null, 'instalacion_costo', '0', 'instalacion_cobro', null, 'margen_objetivo', '15', 'precio_final', null)))::text;`);
  assert.deepEqual([viejo.costo_total, viejo.precio_total, viejo.total_cliente, viejo.items[0].moneda, viejo.items[0].importe_base], [2000, 2353, 2353, "ARS", 1000]);
  const opcion = json(BASES.datos, `select public.va_catalogo_gestionar('crear_opcion', null, null, jsonb_build_object('categoria_id', (select id from public.va_categorias order by orden limit 1), 'nombre', 'Forma anterior', 'costo', '5000'))::text;`);
  assert.deepEqual([opcion.moneda, opcion.importe_base, opcion.iva_compra, opcion.costo], ["ARS", 5000, false, 5000]);
  const venta = json(BASES.datos, `select public.va_venta_registrar(gen_random_uuid(), '${viejo.id}', ${viejo.version}, jsonb_build_object('fecha', public.va_hoy(), 'importe_acordado', '2353',
    'ingresos', jsonb_build_array(jsonb_build_object('fecha', public.va_hoy(), 'concepto', 'Todo', 'importe', '2353'))))::text;`);
  assert.deepEqual([venta.iva_venta, venta.total_cliente, venta.cifras.pendiente], [false, 2353, 0]);
  console.log("OK — la forma anterior de las RPC (catálogo con «costo», líneas con «costo_unitario», venta sin IVA) sigue funcionando.");

  // 6. Vuelta atrás: segura con solo datos de la forma anterior (y cotizaciones, que no cuentan);
  //    con un dato que solo entiende la app nueva, ya no.
  psql(BASES.datos, "insert into public.va_cotizaciones (fuente, url, venta, compra) values ('dolarhoy_blue_venta', 'https://dolarhoy.com/cotizaciondolarblue', 1665, 1645);");
  let vuelta = vueltaAtras(BASES.datos);
  assert.equal(vuelta.at(-1), "VUELTA ATRÁS SEGURA|t|ningún dato nuevo", vuelta.join("\n"));
  json(BASES.datos, `select public.va_catalogo_gestionar('crear_opcion', null, null, jsonb_build_object('categoria_id', (select id from public.va_categorias order by orden limit 1),
    'nombre', 'Con IVA de compra', 'moneda', 'ARS', 'importe_base', '1000', 'iva_compra', true))::text;`);
  vuelta = vueltaAtras(BASES.datos);
  assert.equal(vuelta.at(-1), "VUELTA ATRÁS SEGURA|f|1 opciones en dólares o con IVA de compra", vuelta.join("\n"));
  console.log("OK — vuelta atrás: segura con datos de la forma anterior y cotizaciones; no segura con una opción con IVA de compra.");

  //    Pausa: el servidor no lee ni ejecuta nada del módulo; ninguna fila cambia; reanudar vuelve a
  //    la huella exacta.
  const comoServidor = (q) => psql(BASES.datos, `set role service_role;\n${q}`);
  const hPublicada = huella(BASES.datos);
  const fotoPublicada = foto(BASES.datos);
  assert.equal(comoServidor("select count(*) > 0 from public.va_operaciones;"), "t");
  psql(BASES.datos, readFileSync("db/ventas-alquileres.pausa.sql", "utf8"), { unaTransaccion: true });
  for (const t of [...TABLAS, "va_cotizaciones"]) {
    assert.match(errorDe(() => comoServidor(`select count(*) from public.${t};`)), /permission denied for table/, `pausa: ${t} sin lectura`);
  }
  assert.match(errorDe(() => comoServidor("select public.va_operacion_gestionar(gen_random_uuid(), 1, 'finalizar', '{}');")), /permission denied for function/);
  assert.match(errorDe(() => comoServidor("select public.va_cotizacion_registrar('{}');")), /permission denied for function/);
  assert.notDeepEqual(huella(BASES.datos), hPublicada, "la pausa cambia permisos");
  assert.deepEqual(foto(BASES.datos), fotoPublicada, "la pausa no toca datos");
  psql(BASES.datos, readFileSync("db/ventas-alquileres.reanudar.sql", "utf8"), { unaTransaccion: true });
  assert.deepEqual(huella(BASES.datos), hPublicada, "reanudar vuelve exactamente a la huella publicada");
  assert.deepEqual(foto(BASES.datos), fotoPublicada, "reanudar no toca datos");
  assert.equal(comoServidor("select count(*) > 0 from public.va_operaciones;"), "t");
  assert.equal(verificacion(BASES.datos).at(-1), "RESULTADO VA-B0|t|34 de 34");
  console.log("OK — pausa: sin lectura ni RPC para el servidor y sin tocar filas; reanudar vuelve a la misma huella y a 34 de 34.");

  // 7. Idempotencia y la misma huella por los dos caminos.
  const h1 = huella(BASES.datos);
  const fotoMigrada = foto(BASES.datos);
  psql(BASES.datos, readFileSync("db/ventas-alquileres-iva-usd.sql", "utf8"), { unaTransaccion: true });
  assert.deepEqual(huella(BASES.datos), h1, "reaplicar no cambia el esquema");
  assert.deepEqual(foto(BASES.datos), fotoMigrada, "reaplicar no cambia los datos");
  psql(BASES.vacia, readFileSync("db/ventas-alquileres.sql", "utf8"), { unaTransaccion: true });
  psql(BASES.vacia, readFileSync("db/ventas-alquileres-iva-usd.sql", "utf8"), { unaTransaccion: true });
  assert.deepEqual(huella(BASES.vacia), h1, "el archivo entero sobre una base nueva da la misma huella que los tramos sobre datos");
  assert.equal(verificacion(BASES.vacia).at(-1), "RESULTADO VA-B0|t|34 de 34");
  console.log("OK — reaplicar es idempotente y la huella es la misma por tramos con datos y de una vez sin datos:");
  for (const l of h1) console.log(`   ${l}`);

  // 8. Migración interrumpida después de cada tramo, con la app publicada en uso.
  const PREVIA = `do $previa$
declare c jsonb;
begin
  c := public.va_catalogo_gestionar('crear_categoria', null, null, '{"nombre":"Previa"}');
  perform public.va_catalogo_gestionar('crear_opcion', null, null, jsonb_build_object('categoria_id', c->>'id', 'nombre', 'Previa', 'costo', '1000'));
end
$previa$;`;
  const EDITAR_PREVIA = `do $editar$
declare o record;
begin
  select id, version into o from public.va_opciones where nombre = 'Previa';
  perform public.va_catalogo_gestionar('editar_opcion', o.id, o.version, '{"costo":"1500"}');
end
$editar$;`;
  // Como en Producción: cada tramo y cada llamada de la app, en su propia transacción; una copia
  // de los datos sin migrar para cada k.
  for (let k = 1; k <= TRAMOS.length; k++) {
    const b = `${BASES.tramos}_${k}`;
    COPIAS.push(b);
    psql("postgres", `create database ${b} template ${BASES.tramos};`);
    psql(b, PREVIA, { unaTransaccion: true });
    for (const t of TRAMOS.slice(0, k)) psql(b, t, { unaTransaccion: true });
    try {
      psql(b, EDITAR_PREVIA, { unaTransaccion: true });
      psql(b, sembrar(` t${k}`), { unaTransaccion: true });
    } catch (e) {
      throw new Error(`migración interrumpida después del tramo ${k}: la app publicada falla\n${String(e.stderr ?? e).slice(0, 3000)}`);
    }
    mismasFilas(antes, foto(b), `interrumpida en el tramo ${k}`);
    for (const t of TRAMOS.slice(k)) psql(b, t, { unaTransaccion: true });
    const v = verificacion(b);
    assert.equal(v.at(-1), "RESULTADO VA-B0|t|34 de 34", `tramo ${k}, completada: ${v.filter((l) => /\|f\|/.test(l)).join("\n")}`);
    assert.deepEqual(huella(b), h1, `tramo ${k}, completada: la misma huella`);
    assert.equal(vueltaAtras(b).at(-1), "VUELTA ATRÁS SEGURA|t|ningún dato nuevo", `tramo ${k}, completada: vuelta atrás segura`);
    assert.equal(psql(b, "select importe_base || '|' || costo from public.va_opciones where nombre = 'Previa';"), "1500.00|1500.00",
      `tramo ${k}: la opción editada con la RPC anterior queda con base = costo`);
    mismasFilas(antes, foto(b), `tramo ${k}, completada`);
    psql("postgres", `drop database ${b} with (force);`);
  }
  console.log(`OK — migración interrumpida después de cada uno de los ${TRAMOS.length} tramos: la app publicada (todas sus RPC, forma anterior) sigue funcionando y lo existente no cambia; completar da 34 de 34, la misma huella y vuelta atrás segura.`);
}

try {
  main();
  console.log("\nPRUEBA DE MIGRACIÓN OK");
} finally {
  for (const b of [...COPIAS, ...Object.values(BASES)]) {
    try {
      psql("postgres", `drop database if exists ${b} with (force);`);
    } catch (e) {
      console.error(`No se pudo borrar ${b}: ${String(e).slice(0, 200)}`);
    }
  }
}
