import { strict as assert } from "node:assert";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Ejecutar: npx tsx lib/ventasAlquileresB2.test.ts
// Ventas y alquileres · B2 (eventos de alquiler), puro (sin base):
//   1) mensajes: cada código de la base que puede llegar a una pantalla tiene uno propio, y los
//      de la operación se dicen con su sustantivo («el evento», «la venta»);
//   2) acciones permitidas según el estado = reglas de las RPC y los triggers del SQL;
//   3) cifras: «sin estimación» (null) ≠ estimación de $ 0; los anulados no suman; provisional
//      mientras está en curso;
//   4) resúmenes: suman exactamente lo listado, final y provisional separados, lo esperado solo
//      entre las que tienen estimación (y la comparación con lo real, solo entre las finalizadas);
//   5) filtros del listado: períodos, fechas elegidas y estados;
//   6) cableado de pantallas y rutas de B2; 7) aislamiento.

const leer = (p: string) => readFileSync(p, "utf8");
const walk = (d: string, out: string[] = []): string[] => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name).replace(/\\/g, "/");
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};
const P = (pesos: number) => Math.round(pesos * 100);

async function main() {
  const V = await import("@/lib/ventasAlquileres");
  const B = await import("@/lib/ventasAlquileresB1");
  const O = await import("@/lib/ventasAlquileresOperaciones");
  const sql = leer("db/ventas-alquileres.sql");

  // ── 1) Mensajes ───────────────────────────────────────────────────────
  {
    const codigos = new Set([...sql.matchAll(/raise exception '([a-z_]+(?::[a-z_]+)?)'/g)].map((m) => m[1]));
    assert.ok(codigos.has("movimiento_anulado") && codigos.has("operacion_con_movimientos"), "se leyeron los códigos del SQL");
    const genericos = ["No se pudo completar la acción.", "Hay un dato que no es válido. Revisá el formulario."];
    // Solo los triggers (defensa en profundidad) lanzan estos: las RPC validan antes y nunca llegan.
    const soloTriggers = /^integridad:|_inmutables?$|^movimiento_reemplazo_invalido$/;
    const sinMensaje = [...codigos].filter((c) => !soloTriggers.test(c) && genericos.includes(B.mensajeError(c)));
    assert.deepEqual(sinMensaje, [], `códigos sin mensaje propio: ${sinMensaje.join(", ")}`);
    for (const k of ["importe_acordado", "costo_estimado", "lugar", "simuladores", "motivo", "motivo_ajuste", "tipo", "concepto", "importe", "nombre", "fecha"]) {
      assert.ok(!genericos.includes(B.mensajeError(`datos_invalidos:${k}`)), `campo ${k} sin mensaje`);
    }
    assert.match(B.mensajeError("datos_invalidos:costo_estimado"), /vacío \(sin estimación\).*\$ 0/);
    assert.match(B.mensajeError("datos_invalidos:motivo_ajuste"), /bajar el importe acordado/);
    assert.match(B.mensajeError("movimiento_anulado"), /ya fue anulado o corregido/);
    assert.match(B.mensajeError("acordado_menor_que_cobrado"), /por debajo de lo ya cobrado/);
    // Con su sustantivo y su género.
    assert.equal(O.mensajeOperacion("operacion_finalizada", "alquiler"), "El evento está finalizado: para cambiar sus datos o sus costos, primero reabrilo.");
    assert.equal(O.mensajeOperacion("operacion_finalizada", "venta"), "La venta está finalizada: para cambiar sus datos o sus costos, primero reabrila.");
    assert.equal(O.mensajeOperacion("operacion_anulada", "alquiler"), "El evento está anulado: ya no admite cambios.");
    assert.equal(O.mensajeOperacion("operacion_con_movimientos", "alquiler"), "Para anular el evento, primero anulá sus cobros y costos vigentes.");
    assert.equal(O.mensajeOperacion("operacion_no_encontrada", "venta"), "La venta no existe.");
    assert.match(O.mensajeOperacion("transicion_invalida", "alquiler"), /^El evento ya cambió de estado/);
    // El resto, el mismo texto que da el servidor.
    for (const c of ["cobro_supera_pendiente", "version_desactualizada", "datos_invalidos:motivo", undefined]) {
      assert.equal(O.mensajeOperacion(c, "alquiler"), B.mensajeError(c));
    }
  }
  console.log("OK — (1) mensajes: cada código que llega a una pantalla tiene uno propio, y los de la operación van con su sustantivo.");

  // ── 2) Acciones permitidas según el estado ────────────────────────────
  {
    const enCurso = { estado: "en_curso" as const, anuladaEn: null };
    const fin = { estado: "finalizada" as const, anuladaEn: null };
    assert.deepEqual(O.permisosOperacion(enCurso, 0), { editar: true, cobros: true, costos: true, finalizar: true, reabrir: false, anular: true });
    assert.deepEqual(O.permisosOperacion(enCurso, 2), { editar: true, cobros: true, costos: true, finalizar: true, reabrir: false, anular: false });
    assert.deepEqual(O.permisosOperacion(fin, 1), { editar: false, cobros: true, costos: false, finalizar: false, reabrir: true, anular: false });
    assert.deepEqual(O.permisosOperacion(fin, 0), { editar: false, cobros: true, costos: false, finalizar: false, reabrir: true, anular: true });
    for (const e of [enCurso, fin]) {
      assert.deepEqual(Object.values(O.permisosOperacion({ ...e, anuladaEn: "2026-11-30T12:00:00Z" }, 0)), [false, false, false, false, false, false], "anulada: nada");
    }
    // Las mismas reglas en la base: costos bloqueados con la operación finalizada en registrar,
    // anular, corregir y en el trigger; editar y finalizar solo en curso; reabrir solo finalizada.
    const cuerpo = (fn: string) => new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]*?\\$fn\\$;`).exec(sql)?.[0] ?? "";
    assert.match(cuerpo("va_movimiento_registrar"), /if v_tipo = 'costo' and op\.estado = 'finalizada' then\s+raise exception 'operacion_finalizada'/);
    assert.match(cuerpo("va_movimiento_anular"), /if m\.tipo = 'costo' and op\.estado = 'finalizada' then\s+raise exception 'operacion_finalizada'/);
    assert.match(cuerpo("va_movimiento_corregir"), /if m\.tipo = 'costo' and op\.estado = 'finalizada' then\s+raise exception 'operacion_finalizada'/);
    assert.match(cuerpo("va_movimiento_bloqueo"), /if new\.tipo = 'costo' and v_estado = 'finalizada' then\s+raise exception 'operacion_finalizada'/);
    assert.ok(!/'ingreso' and [a-z_.]+ = 'finalizada'/.test(sql), "ningún bloqueo de cobros por estar finalizada");
    const gestionar = cuerpo("va_operacion_gestionar");
    assert.match(gestionar, /if p_accion = 'editar' then[\s\S]*?if op\.estado <> 'en_curso' then\s+raise exception 'operacion_finalizada'/);
    assert.match(gestionar, /elsif p_accion = 'finalizar' then[\s\S]*?if op\.estado <> 'en_curso' then\s+raise exception 'transicion_invalida'/);
    assert.match(gestionar, /elsif p_accion = 'reabrir' then[\s\S]*?if op\.estado <> 'finalizada' then\s+raise exception 'transicion_invalida'/);
    assert.match(gestionar, /movimientos where operacion_id = op\.id and anulado_en is null\) then\s+raise exception 'operacion_con_movimientos'/);
    assert.ok(!/saldo|pendiente/.test(gestionar.split("elsif p_accion = 'finalizar'")[1].split("elsif")[0]), "finalizar no mira el saldo");
    // Corregir: todo o nada (anula y carga en la misma función, después de validar).
    const corregir = cuerpo("va_movimiento_corregir");
    assert.ok(corregir.indexOf("update public.va_movimientos set anulado_en") > corregir.indexOf("raise exception 'cobro_supera_pendiente'"), "valida antes de anular");
    assert.ok(corregir.indexOf("insert into public.va_movimientos") > corregir.indexOf("update public.va_movimientos set anulado_en"), "anula y carga el reemplazo");
    assert.deepEqual([O.textoEstadoOperacion("alquiler", "finalizada"), O.textoEstadoOperacion("alquiler", "anulada"), O.textoEstadoOperacion("venta", "anulada")],
      ["Finalizado", "Anulado", "Anulada"]);
    assert.deepEqual(O.ACCIONES_OPERACION, ["finalizar", "reabrir", "anular"]);
  }
  console.log("OK — (2) acciones según el estado = reglas de las RPC y de los triggers (costos bloqueados finalizada; cobros nunca).");

  // ── 3) Cifras: estimación ausente vs $ 0, anulados, provisional ───────
  const mov = (tipo: "ingreso" | "costo", pesos: number, anulado = false) => ({ tipo, importe: P(pesos), anuladoEn: anulado ? "2026-11-30T12:00:00Z" : null });
  {
    const base = { importeAcordado: P(500_000), precioObjetivo: null, estado: "en_curso" as const };
    const movs = [mov("ingreso", 200_000), mov("ingreso", 50_000, true), mov("costo", 80_000), mov("costo", 999_999, true)];
    const sin = O.cifrasDe({ ...base, costoEstimado: null }, movs);
    const cero = O.cifrasDe({ ...base, costoEstimado: 0 }, movs);
    assert.equal(sin.esperado, null, "sin estimación: no hay comparación");
    assert.ok(cero.esperado, "estimación de $ 0: hay comparación");
    assert.deepEqual([cero.esperado!.costoEstimado, cero.esperado!.ganancia, cero.esperado!.diferencia, cero.esperado!.diferenciaCostos],
      [0, P(500_000), -P(80_000), -P(80_000)], "esperado = todo el acordado; se gastó 80.000 más");
    for (const c of [sin, cero]) {
      assert.deepEqual([c.cobrado, c.pendiente, c.costosReales, c.resultado, c.provisional, c.conSaldoPendiente],
        [P(200_000), P(300_000), P(80_000), P(420_000), true, true], "los anulados no suman; en curso = provisional");
    }
    const fin = O.cifrasDe({ ...base, estado: "finalizada", costoEstimado: P(100_000) }, movs);
    assert.deepEqual([fin.provisional, fin.pendiente, fin.resultado], [false, P(300_000), P(420_000)], "finalizada con saldo: resultado final, pendiente visible");
    // Qué se muestra de lo esperado: en curso, sin comparar; la comparación, solo finalizada con estimación.
    const finCero = O.cifrasDe({ ...base, estado: "finalizada", costoEstimado: 0 }, movs);
    const finSin = O.cifrasDe({ ...base, estado: "finalizada", costoEstimado: null }, movs);
    assert.deepEqual([O.vistaEsperado(sin), O.vistaEsperado(cero), O.vistaEsperado(fin), O.vistaEsperado(finCero), O.vistaEsperado(finSin)],
      ["sin_estimacion", "solo_esperado", "comparacion", "comparacion", "sin_estimacion"]);
  }
  console.log("OK — (3) cifras: sin estimación ≠ estimación de $ 0; anulados no suman; provisional en curso, final con saldo; «contra lo esperado» solo finalizada con estimación.");

  // ── 4) Resúmenes de lo listado ────────────────────────────────────────
  {
    let k = 0;
    const fila = (fecha: string, o: { acordado: number; estimado: number | null; estado: "en_curso" | "finalizada"; anulada?: boolean; movs: ReturnType<typeof mov>[] }) => {
      const base = { importeAcordado: P(o.acordado), costoEstimado: o.estimado === null ? null : P(o.estimado), precioObjetivo: null, estado: o.estado };
      return {
        id: `op${++k}`, tipo: "alquiler" as const, nombre: `Evento ${k}`, cliente: null, fecha, ...base, presupuestoId: null, precioFinal: null, margenObjetivoBp: null, lugar: null, simuladores: 2, ivaVenta: false, ivaCompraEstimado: 0, cotizacionUsd: null,
        finalizadaEn: o.estado === "finalizada" ? "2026-12-31T12:00:00Z" : null, anuladaEn: o.anulada ? "2026-11-30T12:00:00Z" : null,
        anuladaMotivo: o.anulada ? "canceló" : null, version: 1, creadoEn: "2026-11-30T12:00:00Z", actualizadoEn: "2026-11-30T12:00:00Z",
        cifras: O.cifrasDe(base, o.movs), movimientosVigentes: o.movs.filter((m) => !m.anuladoEn).length,
      };
    };
    const dic = { desde: "2026-12-01", hasta: "2026-12-31" };
    // D del diseño: Expo (finalizado, con estimación) y Cumpleaños (en curso, sin estimación).
    const expo = fila("2026-12-13", { acordado: 1_200_000, estimado: 350_000, estado: "finalizada",
      movs: [mov("ingreso", 600_000), mov("ingreso", 600_000), mov("costo", 180_000), mov("costo", 160_000), mov("costo", 45_000)] });
    const cumple = fila("2026-12-27", { acordado: 400_000, estimado: null, estado: "en_curso", movs: [mov("ingreso", 200_000), mov("costo", 60_000)] });
    const d = O.resumenListado([expo, cumple], dic);
    assert.deepEqual([d.cantidad, d.finalizadas, d.enCurso, d.resultadoFinal, d.resultadoProvisional], [2, 1, 1, P(815_000), P(340_000)]);
    assert.deepEqual([d.esperado.operaciones, d.esperado.ganancia, d.esperado.finalizadas.operaciones, d.esperado.finalizadas.resultado, d.esperado.finalizadas.diferencia],
      [1, P(850_000), 1, P(815_000), -P(35_000)], "esperado 850.000 en 1 de 2; real 815.000 (−35.000)");

    // Más casos: estimación $ 0 finalizada, en curso con estimación, anulado y uno futuro.
    const feria = fila("2026-12-05", { acordado: 300_000, estimado: 0, estado: "finalizada", movs: [mov("ingreso", 100_000), mov("costo", 20_000)] });
    const congreso = fila("2026-12-20", { acordado: 700_000, estimado: 200_000, estado: "en_curso", movs: [mov("costo", 250_000), mov("costo", 40_000, true)] });
    const anulado = fila("2026-12-10", { acordado: 9_000_000, estimado: 1, estado: "en_curso", anulada: true, movs: [] });
    const futuro = fila("2027-03-01", { acordado: 500_000, estimado: null, estado: "en_curso", movs: [mov("ingreso", 150_000)] });
    const filas = [expo, cumple, feria, congreso, anulado];
    const r = O.resumenListado(filas, dic);
    const vigentes = filas.filter((f) => !f.anuladaEn);
    const suma = (f: (x: (typeof filas)[number]) => number, de = vigentes) => de.reduce((s, x) => s + f(x), 0);
    // Tarjetas = suma de las filas listadas (sin la anulada).
    assert.deepEqual([r.cantidad, r.acordado, r.cobrado, r.pendiente, r.costosReales],
      [4, suma((x) => x.cifras.acordado), suma((x) => x.cifras.cobrado), suma((x) => x.cifras.pendiente), suma((x) => x.cifras.costosReales)]);
    assert.equal(r.resultadoFinal + r.resultadoProvisional, suma((x) => x.cifras.resultado), "final + provisional = suma de los resultados");
    assert.deepEqual([r.finalizadas, r.resultadoFinal, r.enCurso, r.resultadoProvisional],
      [2, P(815_000) + P(280_000), 2, P(340_000) + P(450_000)], "final y provisional, separados");
    assert.equal(r.pendienteEnFinalizadas, P(200_000), "el saldo de la feria finalizada se informa aparte");
    assert.equal(r.margenFinalDecimas, V.margenDecimas(P(1_095_000), P(1_500_000)), "margen ponderado solo de las finalizadas");
    assert.deepEqual([r.esperado.operaciones, r.esperado.costosEstimados, r.esperado.ganancia], [3, P(550_000), P(850_000) + P(300_000) + P(500_000)],
      "con estimación: Expo, Feria ($ 0 cuenta) y Congreso; Cumpleaños no");
    assert.deepEqual([r.esperado.finalizadas.operaciones, r.esperado.finalizadas.ganancia, r.esperado.finalizadas.resultado, r.esperado.finalizadas.diferencia],
      [2, P(1_150_000), P(1_095_000), -P(55_000)], "la comparación con lo real, solo entre finalizadas con estimación");
    assert.equal(O.resumenListado([anulado], dic).cantidad, 0, "las anuladas nunca suman");
    assert.equal(O.resumenListado([futuro], dic).cantidad, 0, "fuera del período");
    assert.equal(O.resumenListado([futuro, expo], O.PERIODO_COMPLETO).cantidad, 2, "«Todo» incluye los eventos futuros");
    const vacio = O.resumenListado([], dic);
    assert.deepEqual([vacio.cantidad, vacio.acordado, vacio.margenFinalDecimas, vacio.esperado.operaciones], [0, 0, null, 0], "listado vacío");
  }
  console.log("OK — (4) resúmenes: suman lo listado, final y provisional separados, esperado solo con estimación ($ 0 incluido) y comparado solo en finalizadas.");

  // ── 5) Filtros del listado ────────────────────────────────────────────
  {
    const hoy = "2026-11-30";
    assert.deepEqual(O.rangoElegido("todo", hoy, "", ""), { desde: "2000-01-01", hasta: "2100-12-31" });
    assert.deepEqual(O.rangoElegido("este_mes", hoy, "", ""), { desde: "2026-11-01", hasta: "2026-11-30" });
    assert.deepEqual(O.rangoElegido("este_anio", hoy, "", ""), { desde: "2026-01-01", hasta: "2026-12-31" }, "incluye lo que falta del año");
    assert.deepEqual(O.rangoElegido("personalizado", hoy, "2026-12-01", "2027-01-31"), { desde: "2026-12-01", hasta: "2027-01-31" });
    for (const [a, b] of [["2026-12-31", "2026-12-01"], ["2026-02-30", "2026-03-01"], ["1999-12-31", "2026-01-01"], ["2026-01-01", "2101-01-01"], ["", ""]]) {
      assert.equal(O.rangoElegido("personalizado", hoy, a, b), null, `${a}..${b} no es un período`);
    }
    assert.equal(V.PRESET_INICIAL, "este_anio");
    assert.deepEqual(O.PERIODOS_LISTADO.map((p) => p.valor), ["todo", "este_mes", "mes_anterior", "este_anio", "anio_anterior", "personalizado"]);
    assert.deepEqual(O.ESTADOS_FILTRO.alquiler.map((e) => e.valor), ["en_curso", "finalizada", "anulada"]);
    assert.ok(["en_curso", "finalizada", "anulada"].every(O.esFiltroEstado) && !O.esFiltroEstado("todos") && !O.esFiltroEstado(""));
  }
  console.log("OK — (5) filtros: períodos (también fechas elegidas y «Todo» con los futuros) y estados.");

  // ── 6) Cableado de B2 ─────────────────────────────────────────────────
  {
    const paginas = walk("app/admin/(panel)/ventas-alquileres").filter((p) => p.endsWith("page.tsx"));
    for (const p of ["alquileres/page.tsx", "alquileres/nuevo/page.tsx", "alquileres/[id]/page.tsx"]) {
      assert.ok(paginas.includes(`app/admin/(panel)/ventas-alquileres/${p}`), `página ${p}`);
    }
    assert.match(leer("app/admin/(panel)/ventas-alquileres/alquileres/[id]/page.tsx"), /const \{ id \} = await params;/, "params es una promesa (Next 16)");
    const nav = leer("components/ventas-alquileres/Nav.tsx");
    for (const s of ["Ventas", "Presupuestos", "Catálogo", "Alquileres"]) assert.match(nav, new RegExp(`texto: "${s}"`), `navegación: ${s}`);
    assert.ok(!/próximamente|disponible/i.test(nav), "todas las secciones disponibles, sin «próximamente»");
    const rutas: Record<string, string[]> = {
      "app/api/admin/ventas-alquileres/alquileres/route.ts": ["va_alquiler_crear"],
      "app/api/admin/ventas-alquileres/operaciones/[id]/route.ts": ["va_operacion_gestionar"],
      "app/api/admin/ventas-alquileres/operaciones/[id]/estado/route.ts": ["va_operacion_gestionar"],
      "app/api/admin/ventas-alquileres/operaciones/[id]/movimientos/route.ts": ["va_movimiento_registrar"],
      "app/api/admin/ventas-alquileres/movimientos/[id]/route.ts": ["va_movimiento_anular", "va_movimiento_corregir"],
    };
    for (const [p, fns] of Object.entries(rutas)) {
      const src = leer(p);
      assert.deepEqual([...src.matchAll(/rpc(?:<[^(]*>)?\("([a-z_]+)"/g)].map((m) => m[1]), fns, `${p}: RPC`);
      assert.ok(!/va_venta_registrar/.test(src), `${p}: no registra ventas (B3)`);
    }
    assert.match(leer("app/api/admin/ventas-alquileres/alquileres/route.ts"), /filtroOperaciones\(req, "alquiler"\)/, "el listado es solo de alquileres");
    // Pantallas.
    const pantallas = ["ListaOperaciones", "FichaAlquiler", "MovimientosOperacion", "CifrasOperacion", "EstadoOperacion", "ResumenOperaciones"]
      .map((n) => `components/ventas-alquileres/${n}.tsx`);
    for (const p of pantallas) {
      const src = leer(p);
      assert.ok(!/ventasAlquileresServer|ventasAlquileresHttp|supabaseAdmin|next\/headers/.test(src), `${p}: no importa código de servidor`);
      assert.ok(!/sugerid|presupuestad|negociad[oa] /i.test(src.replace(/\/\/.*$/gm, "")), `${p}: nombres acordados`);
    }
    for (const p of ["ListaOperaciones", "FichaAlquiler", "MovimientosOperacion"]) assert.match(leer(`components/ventas-alquileres/${p}.tsx`), /<NotaImportes/, `${p}: nota de importes`);
    const lista = leer("components/ventas-alquileres/ListaOperaciones.tsx");
    assert.match(lista, /El período elige los eventos por su fecha\. Lo cobrado y los costos son todo lo cargado en esos eventos, aunque los movimientos tengan otra fecha/,
      "explica qué elige el período");
    assert.match(lista, /resumenListado\(filas, rango\)/, "el resumen sale de las mismas filas");
    const cifras = leer("components/ventas-alquileres/CifrasOperacion.tsx");
    for (const t of ["Resultado provisional", "Resultado final", "Pendiente de cobro", "Sin estimación", "ROTULOS.importeAcordado", "ROTULOS.gananciaEsperada"]) {
      assert.ok(cifras.includes(t), `ficha: ${t}`);
    }
    // En curso: ganancia esperada y resultado provisional por separado; la comparación, al finalizar.
    assert.match(cifras, /const vista = vistaEsperado\(c\);/);
    assert.match(cifras, /\{vista === "comparacion" \? \(\s*<>\s*<Cifra etiqueta="Diferencia contra lo esperado"/, "la diferencia solo en la vista de comparación");
    assert.match(cifras, /costos registrados hasta el momento/, "aclara de qué depende el resultado provisional");
    const resumenSrc = leer("components/ventas-alquileres/ResumenOperaciones.tsx");
    assert.ok(!/pesos\(e\.ganancia\)/.test(resumenSrc), "el resumen no pone la ganancia esperada de todas al lado del resultado de algunas");
    assert.match(resumenSrc, /<Tarjeta titulo="Contra lo esperado" valor=\{f\.operaciones \? signo\(f\.diferencia\)/, "la tarjeta compara sobre las finalizadas con estimación");
    assert.match(lista, /switch \(vistaEsperado\(c\)\)/, "las filas siguen la misma regla");
    // Fechas de movimientos: calendario hasta hoy en Argentina; la base vuelve a validar.
    const movsSrc = leer("components/ventas-alquileres/MovimientosOperacion.tsx");
    assert.match(movsSrc, /const hoy = hoyEnSim\(\);/);
    assert.match(movsSrc, /desde="2000-01-01" hasta=\{hoy\}/);
    assert.match(leer("components/ventas-alquileres/ui.tsx"), /min=\{desde\} max=\{hasta\}/);
    for (const p of walk("components/ventas-alquileres")) assert.ok(!/toISOString\(\)/.test(leer(p)), `${p}: sin toISOString (fecha en UTC)`);
    const ficha = leer("components/ventas-alquileres/FichaAlquiler.tsx");
    assert.match(ficha, /Sin estimación/);
    assert.match(ficha, /Puede ser 0: es una estimación de \$ 0, distinta de no haber estimado\./);
    assert.match(ficha, /version: base!\.version/, "la edición va con la versión que muestra el formulario");
  }
  console.log("OK — (6) cableado: páginas y navegación de Alquileres, cada ruta con su RPC, pantallas sin código de servidor y con sus textos.");

  // ── 7) Aislamiento ────────────────────────────────────────────────────
  {
    const mod = leer("lib/ventasAlquileresOperaciones.ts");
    const imports = [...mod.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(imports)].sort(), ["@/lib/ventasAlquileres", "@/lib/ventasAlquileresB1", "@/lib/ventasAlquileresCotizacion"],
      "solo el cálculo, los mensajes y (por tipo) la cotización del módulo");
    assert.ok(existsSync("lib/ventasAlquileresB2.integration.ts"), "la integración de B2 existe");
  }
  console.log("OK — (7) aislamiento: el módulo de operaciones solo usa el cálculo y los mensajes de Ventas y alquileres.");

  console.log("OK — ventasAlquileres B2 puro: mensajes, estados, cifras, resúmenes, filtros, cableado y aislamiento.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
