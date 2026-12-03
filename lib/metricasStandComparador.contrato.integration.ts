import { strict as assert } from "node:assert";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { hoyEnSim } from "@/lib/agenda";
import { combinar, enRango, filtrar, leerParametros, minutoEnSim, paginaDetalle, rangoDePreset, resumir, sumarDiasFecha, type Criterios } from "@/lib/metricasStandDashboard";
import { leerComparador, rangosComparador, valorMetrica } from "@/lib/metricasStandComparador";
import { compararPeriodos, operacionesEntre } from "@/lib/metricasStandServer";

// Contrato de SOLO LECTURA del comparador de períodos contra los datos reales.
// Cada columna debe coincidir con:
//   1. la suma directa de turnos_stand / turnos_historicos en sus fechas;
//   2. Finanzas (fuente `turnero`) cuando el período es del Turnero;
//   3. el tablero de un solo período con el mismo rango (rangoDePreset personalizado);
//   4. el contexto del detalle paginado de ese período (lo que abre la cifra).
//
//   npx tsx --env-file=.env.local lib/metricasStandComparador.contrato.integration.ts

const suma = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

type Fila = { total: number | string | null; estado?: string | null; cantidad_personas?: number | null; cantidad_simuladores?: number | null };

/** Todas las filas (PostgREST corta en 1000 por pedido). */
async function filas(tabla: "turnos_stand" | "turnos_historicos", cols: string, desde: string, hasta: string): Promise<Fila[]> {
  const out: Fila[] = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await supabaseAdmin.from(tabla).select(cols).gte("fecha", desde).lte("fecha", hasta).order("id").range(i, i + 999);
    if (error) throw error;
    out.push(...((data ?? []) as unknown as Fila[]));
    if (!data || data.length < 1000) return out;
  }
}

async function directa(desde: string, hasta: string) {
  const [tur, xls] = await Promise.all([
    filas("turnos_stand", "total, estado, cantidad_personas", desde, hasta),
    filas("turnos_historicos", "total, cantidad_simuladores", desde, hasta),
  ]);
  const vigentes = tur.filter((f) => !["anulado", "cancelado"].includes(String(f.estado ?? "").toLowerCase()));
  return {
    operaciones: vigentes.length + xls.length,
    facturacion: suma(vigentes, (f) => Number(f.total || 0)) + suma(xls, (f) => Number(f.total || 0)),
    personas: suma(vigentes, (f) => Number(f.cantidad_personas || 1)) + suma(xls, (f) => Number(f.cantidad_simuladores || 1)),
  };
}

async function finanzasTurnero(desde: string, hasta: string) {
  const { data, error } = await supabaseAdmin.rpc("fin_eventos_facturacion", { p_desde: desde, p_hasta: hasta });
  if (error) throw error;
  return suma((data ?? []).filter((e: { fuente: string }) => e.fuente === "turnero"), (e: { monto: number | string }) => Number(e.monto));
}

async function comparar(qs: string) {
  const r = await compararPeriodos(new URLSearchParams(qs), new Date());
  if (!r.ok) throw new Error(`comparación rechazada: ${JSON.stringify(r.errores)}`);
  return r;
}

const fmt = (n: number) => n.toLocaleString("es-AR");

async function main() {
  const ahora = new Date();
  const hoy = hoyEnSim(ahora);
  const minuto = minutoEnSim(ahora);
  const mesActual = hoy.slice(0, 7);

  // 1–4. Comparación triple real: octubre 2025 (Excel), octubre 2026 y noviembre 2026 (Turnero).
  const triple = await comparar("pa=2025-10&pb=2026-10&pc=2026-11&ref=a");
  console.log(`Comparación triple: lectura ${triple.tiempos.lecturaMs} ms, cálculo ${triple.tiempos.calculoMs} ms`);
  for (const p of triple.datos.periodos) {
    const { desde, hasta } = p.rango;
    const d = await directa(desde, hasta);
    const t = p.totales;
    assert.equal(t.facturacion, d.facturacion, `${p.id}: facturación = Σ total`);
    assert.equal(t.operaciones, d.operaciones, `${p.id}: operaciones`);
    assert.equal(t.personas, d.personas, `${p.id}: personas = Σ personas`);
    if (desde >= "2026-07-01") assert.equal(t.facturacion, await finanzasTurnero(desde, hasta), `${p.id}: = Finanzas turnero`);
    const r1 = rangoDePreset("personalizado", hoy, minuto, { desde, hasta });
    const solo = resumir(enRango(await operacionesEntre(desde, hasta), r1), r1, hoy);
    assert.deepEqual(t, solo.totales, `${p.id}: = tablero de un período con el mismo rango`);
    assert.equal(p.dias.conDatos, p.dias.transcurridos, `${p.id}: período con cobertura completa`);
    console.log(
      `OK — ${p.id.toUpperCase()} ${desde}…${hasta}: ${fmt(t.operaciones)} operaciones (${fmt(t.ventas)} ventas, ${fmt(t.cortesias)} cortesías), ${fmt(t.personas)} personas, $ ${fmt(t.facturacion)}` +
        ` = Σ tablas${desde >= "2026-07-01" ? " = Finanzas" : ""} = tablero solo · ${p.dias.conDatos} días · $ ${fmt(Math.round(valorMetrica(p, "facturacion", "diario").valor ?? 0))}/día`,
    );

    // Detalle de la celda "Facturación comercial" de ese período (mismo camino que la API del detalle).
    const sp = new URLSearchParams(`pa=2025-10&pb=2026-10&pc=2026-11&periodo=${p.id}&s_tipo=comerciales`);
    const cfg = leerComparador(sp)!;
    const rango = rangosComparador(cfg, hoy, minuto).periodos.find((x) => x.id === p.id)!.rango;
    const det = paginaDetalle(filtrar(enRango(await operacionesEntre(rango.desde, rango.hasta), rango), combinar(leerParametros(sp).filtros, { tipo: "comerciales" })), "reciente", 1);
    assert.equal(det.contexto.facturacion, t.facturacion, `${p.id}: detalle = cifra`);
    assert.equal(det.total, t.ventas, `${p.id}: detalle = ventas comerciales`);
  }

  // Rangos superpuestos y de distinta longitud: cada uno por separado.
  const sup = await comparar("pa=2026-11-01..2026-11-15&pb=2026-11-10..2026-11-30&pc=2026-11");
  const [x, y, z] = sup.datos.periodos;
  for (const p of sup.datos.periodos) assert.equal(p.totales.facturacion, (await directa(p.rango.desde, p.rango.hasta)).facturacion, `superpuesto ${p.id}`);
  const solape = await directa("2026-11-10", "2026-11-15");
  assert.equal(x.totales.facturacion + y.totales.facturacion - solape.facturacion, z.totales.facturacion, "A + B − solape = noviembre: el solape cuenta en los dos, nunca se mezcla");
  console.log(`OK — superpuestos: 1–15 nov $ ${fmt(x.totales.facturacion)} y 10–30 nov $ ${fmt(y.totales.facturacion)}; solape 10–15 nov $ ${fmt(solape.facturacion)} contado en los dos`);

  // Mismo inicio de mes en tres meses (1 al 15).
  // (El 1 de octubre se calcula: la fecha del corte de modalidad solo se escribe en su fuente única.)
  const quincenas = await comparar(`pa=2026-09-01..2026-09-15&pb=${sumarDiasFecha("2026-09-30", 1)}..2026-10-15&pc=2026-11-01..2026-11-15`);
  for (const p of quincenas.datos.periodos) assert.equal(p.totales.facturacion, (await directa(p.rango.desde, p.rango.hasta)).facturacion);
  console.log(`OK — 1 al 15 de sep/oct/nov: ${quincenas.datos.periodos.map((p) => `$ ${fmt(p.totales.facturacion)}`).join(" · ")}`);

  // Período en curso, período sin datos y meses de 28/30/31 días.
  const mixto = await comparar(`pa=2025-09&pb=2026-02&pc=${mesActual}`);
  const [sinDatos, feb, enCurso] = mixto.datos.periodos;
  assert.equal(sinDatos.dias.conDatos, 0, "septiembre 2025: sin datos disponibles");
  assert.equal(valorMetrica(sinDatos, "facturacion", "total").motivo, "sin_datos");
  assert.equal(feb.dias.elegidos, 28);
  assert.equal(feb.dias.conDatos, 28);
  assert.equal(enCurso.dias.transcurridos, Number(hoy.slice(8, 10)), "mes en curso: días transcurridos = día de hoy");
  assert.equal(enCurso.dias.transcurridos + enCurso.dias.futuros, enCurso.dias.elegidos);
  assert.ok(enCurso.rango.incompleto && enCurso.rango.hasta === hoy);
  assert.equal(enCurso.totales.facturacion, (await directa(`${mesActual}-01`, hoy)).facturacion, "mes en curso = todo lo registrado hasta ahora");
  console.log(`OK — ${mesActual} en curso: ${enCurso.dias.transcurridos} de ${enCurso.dias.elegidos} días, $ ${fmt(enCurso.totales.facturacion)}; sep 2025 sin datos (no cero); feb 2026 = 28 días`);

  // Mismo avance: los primeros N días de cada uno, con el corte de minuto si el día N es hoy.
  const av = await comparar(`pa=2025-10&pb=2026-11&pc=${mesActual}&avance=1`);
  const n = Number(hoy.slice(8, 10));
  assert.equal(av.datos.avance?.dias, n);
  for (const p of av.datos.periodos) {
    assert.equal(p.efectivo.hasta, sumarDiasFecha(p.elegido.desde, n - 1));
    const ops = enRango(await operacionesEntre(p.rango.desde, p.rango.hasta), p.rango);
    assert.equal(p.totales.facturacion, suma(ops, (o) => (o.cortesia ? 0 : o.importe)));
  }
  console.log(`OK — mismo avance: ${n} días de cada período, corte ${av.datos.avance?.corteMinuto != null ? `a las ${Math.floor(av.datos.avance.corteMinuto / 60)}:${String(av.datos.avance.corteMinuto % 60).padStart(2, "0")}` : "sin minuto"}`);

  // Los filtros comerciales valen igual para todos los períodos.
  const filtro: Criterios = { duraciones: ["20"], tipo: "comerciales" };
  const fil = await comparar("pa=2026-10&pb=2026-11&dur=20&tipo=comerciales");
  for (const p of fil.datos.periodos) {
    const ops = filtrar(enRango(await operacionesEntre(p.rango.desde, p.rango.hasta), p.rango), filtro);
    assert.equal(p.totales.facturacion, suma(ops, (o) => o.importe));
    assert.equal(p.totales.cortesias, 0);
  }
  console.log(`OK — filtro 20 min + comerciales aplicado a los dos períodos: ${fil.datos.periodos.map((p) => `${p.totales.ventas} ventas`).join(" · ")}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
