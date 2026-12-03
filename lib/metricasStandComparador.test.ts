import { strict as assert } from "node:assert";
import {
  catalogosDistintos,
  claveDatosComparador,
  clasesPresentes,
  comparadorInicial,
  diaCubierto,
  escribirComparador,
  escribirEspec,
  especDesdeFechas,
  fechasDeEspec,
  leerComparador,
  leerEspec,
  mediosPresentes,
  rangosComparador,
  resumirPeriodo,
  serieComparada,
  valorMetrica,
  variacionContra,
  type CoberturaFuentes,
  type ParametrosComparador,
  type ResumenPeriodo,
} from "./metricasStandComparador";
import {
  diaSemanaDe,
  enRango,
  filtrar,
  leerParametros,
  rangoComparacion,
  rangoDePreset,
  resumir,
  sumarDiasFecha,
  totalesDe,
  type ClaseDuracion,
  type OperacionStand,
} from "./metricasStandDashboard";

// npx tsx lib/metricasStandComparador.test.ts
//
// La fecha del corte de modalidad solo se escribe en su fuente única (guarda
// B0): el 1 de octubre se calcula.
const PRIMERO_OCT = sumarDiasFecha("2026-09-30", 1);
const HOY = "2026-12-03";
const MINUTO = 14 * 60 + 5;

const op = (id: number, fecha: string, x: Partial<OperacionStand> = {}): OperacionStand => {
  const importe = x.importe ?? 10000;
  const cortesia = x.cortesia ?? importe === 0;
  const minutos = x.minutosPorPersona === undefined ? 20 : x.minutosPorPersona;
  return {
    id: `t:${id}`,
    fuente: "turnero",
    idOrigen: id,
    fecha,
    diaSemana: diaSemanaDe(fecha),
    horaVenta: 15 * 60,
    horaSubida: 15 * 60 + 10,
    horaEstimada: null,
    personas: 1,
    minutosPorPersona: minutos,
    clase: (minutos == null ? "sin_dato" : [10, 15, 20, 30].includes(minutos) ? String(minutos) : "otra") as ClaseDuracion,
    modalidad: fecha >= PRIMERO_OCT ? "v2_10" : "legacy",
    importe,
    cortesia,
    pagos: [{ metodo: cortesia ? "GRATIS" : "EFECTIVO", monto: importe }],
    cliente: null,
    archivo: null,
    ...x,
  };
};

// ── Especificación de cada período ───────────────────────────────────────────
assert.deepEqual(leerEspec("2026-10"), { tipo: "mes", mes: "2026-10" });
assert.deepEqual(leerEspec("2026"), { tipo: "anio", anio: 2026 });
assert.deepEqual(leerEspec("2026-09-01..2026-09-15"), { tipo: "rango", desde: "2026-09-01", hasta: "2026-09-15" });
for (const malo of ["2026-13", "2026-00", "2026-09-15..2026-09-01", "2026-02-30..2026-03-02", "1999", "x", "", null]) {
  assert.equal(leerEspec(malo), null, `inválido: ${malo}`);
}
for (const s of ["2025-10", "2026", "2026-09-01..2026-09-15", "2025-12-29..2026-01-04"]) assert.equal(escribirEspec(leerEspec(s)!), s);

// Meses de 28, 29, 30 y 31 días.
assert.deepEqual(fechasDeEspec({ tipo: "mes", mes: "2026-02" }), { desde: "2026-02-01", hasta: "2026-02-28" });
assert.deepEqual(fechasDeEspec({ tipo: "mes", mes: "2028-02" }), { desde: "2028-02-01", hasta: "2028-02-29" }, "bisiesto");
assert.deepEqual(fechasDeEspec({ tipo: "mes", mes: "2026-04" }), { desde: "2026-04-01", hasta: "2026-04-30" });
assert.deepEqual(fechasDeEspec({ tipo: "mes", mes: "2025-10" }), { desde: "2025-10-01", hasta: "2025-10-31" });
assert.deepEqual(fechasDeEspec({ tipo: "anio", anio: 2025 }), { desde: "2025-01-01", hasta: "2025-12-31" });
assert.deepEqual(especDesdeFechas("2026-11-01", "2026-11-30"), { tipo: "mes", mes: "2026-11" });
assert.deepEqual(especDesdeFechas("2026-01-01", "2026-12-31"), { tipo: "anio", anio: 2026 });
assert.deepEqual(especDesdeFechas("2026-11-01", "2026-11-29"), { tipo: "rango", desde: "2026-11-01", hasta: "2026-11-29" });

// ── URL: ida y vuelta, compatibilidad ────────────────────────────────────────
const triple: ParametrosComparador = {
  periodos: [
    { id: "a", espec: { tipo: "mes", mes: "2025-10" } },
    { id: "b", espec: { tipo: "mes", mes: "2026-10" } },
    { id: "c", espec: { tipo: "mes", mes: "2026-11" } },
  ],
  referencia: "b",
  avance: true,
  modo: "diario",
};
const url = escribirComparador(triple, new URLSearchParams("vista=stand&cmp=personalizada&dur=20&tipo=comerciales"));
assert.deepEqual(leerComparador(url), triple, "la configuración vuelve igual de la URL");
assert.equal(url.get("vista"), "stand", "no pisa otros parámetros");
assert.deepEqual(leerParametros(url).filtros, { duraciones: ["20"], tipo: "comerciales" }, "los filtros del tablero conviven");
assert.equal(leerParametros(url).comparar, "personalizada");
assert.equal(claveDatosComparador(triple), "pa=2025-10&pb=2026-10&pc=2026-11&avance=1", "referencia y modo no cambian los datos");
assert.equal(
  claveDatosComparador({ ...triple, referencia: "c", modo: "total" }),
  claveDatosComparador(triple),
  "cambiar la referencia o el modo no vuelve a consultar",
);
assert.equal(leerComparador(new URLSearchParams("pa=2026-10")), null, "un solo período no es una comparación");
assert.equal(leerComparador(new URLSearchParams("pa=2026-10&pb=2026-13")), null);
assert.deepEqual(
  leerComparador(new URLSearchParams("pa=2026-10&pc=2026-11&ref=b")),
  { periodos: [{ id: "a", espec: { tipo: "mes", mes: "2026-10" } }, { id: "c", espec: { tipo: "mes", mes: "2026-11" } }], referencia: "a", avance: false, modo: "total" },
  "referencia inexistente → el primer período; los ids se conservan",
);
const limpia = escribirComparador(null, new URLSearchParams(url.toString()));
assert.ok(!["pa", "pb", "pc", "ref", "avance", "cmodo"].some((k) => limpia.has(k)), "salir del comparador limpia sus parámetros");
// Los enlaces de antes siguen iguales.
assert.equal(leerParametros(new URLSearchParams("p=mes&cmp=anio")).comparar, "anio");
assert.equal(leerParametros(new URLSearchParams("p=mes")).comparar, "anterior");
const mesActual = rangoDePreset("mes", HOY, MINUTO);
assert.equal(rangoComparacion(mesActual, "mes", "personalizada"), null, "el resumen de un período no compara en modo personalizado");
assert.ok(rangoComparacion(mesActual, "mes", "anterior"), "“vs. anterior” sigue igual");

// Configuración inicial desde el tablero.
assert.deepEqual(comparadorInicial("mes", { desde: "2026-12-01", hasta: HOY }, null).periodos.map((p) => escribirEspec(p.espec)), ["2026-11", "2026-12"]);
assert.deepEqual(comparadorInicial("mes", { desde: "2026-01-01", hasta: "2026-01-31" }, null).periodos.map((p) => escribirEspec(p.espec)), ["2025-12", "2026-01"]);
assert.deepEqual(comparadorInicial("anio", { desde: "2026-01-01", hasta: HOY }, null).periodos.map((p) => escribirEspec(p.espec)), ["2025", "2026"]);
assert.deepEqual(
  comparadorInicial("7d", { desde: "2026-11-27", hasta: HOY }, { desde: "2026-11-20", hasta: "2026-11-26" }).periodos.map((p) => escribirEspec(p.espec)),
  ["2026-11-20..2026-11-26", "2026-11-27..2026-12-03"],
);

// ── Rangos: fechas respetadas, en curso, futuros, mismo avance ───────────────
const conf = (specs: string[], extra: Partial<ParametrosComparador> = {}): ParametrosComparador => ({
  periodos: specs.map((s, i) => ({ id: (["a", "b", "c"] as const)[i], espec: leerEspec(s)! })),
  referencia: "a",
  avance: false,
  modo: "total",
  ...extra,
});

{
  const { periodos, avance, errores } = rangosComparador(conf(["2025-10", "2026-10", "2026-12"]), HOY, MINUTO);
  assert.deepEqual(errores, []);
  assert.equal(avance, null);
  const [a, b, c] = periodos;
  assert.deepEqual([a.rango.desde, a.rango.hasta, a.rango.incompleto], ["2025-10-01", "2025-10-31", false]);
  assert.deepEqual([b.rango.desde, b.rango.hasta, b.rango.incompleto], [PRIMERO_OCT, "2026-10-31", false]);
  assert.deepEqual([c.efectivo.hasta, c.rango.hasta, c.rango.incompleto, c.rango.minutoAhora], ["2026-12-31", HOY, true, MINUTO], "mes en curso: se lee hasta hoy, el período sigue siendo el mes");
  assert.ok(periodos.every((p) => !p.recortado && p.rango.corteMinuto == null), "sin “mismo avance” nada se recorta");
}
{
  // Mismo avance: los primeros 3 días de cada mes; hoy es el día 3 → corte en el mismo minuto.
  const { periodos, avance } = rangosComparador(conf(["2025-10", "2026-10", "2026-12"], { avance: true }), HOY, MINUTO);
  assert.deepEqual(avance, { dias: 3, corteMinuto: MINUTO });
  assert.deepEqual(periodos.map((p) => [p.efectivo.hasta, p.rango.corteMinuto, p.recortado]), [
    ["2025-10-03", MINUTO, true],
    ["2026-10-03", MINUTO, true],
    [HOY, null, true],
  ]);
}
{
  // Mismo avance sin período en curso: el más corto manda y no hay corte de minuto.
  const { periodos, avance } = rangosComparador(conf(["2026-09-01..2026-09-15", "2026-10", "2026-02"], { avance: true }), HOY, MINUTO);
  assert.deepEqual(avance, { dias: 15, corteMinuto: null });
  assert.deepEqual(periodos.map((p) => p.efectivo.hasta), ["2026-09-15", "2026-10-15", "2026-02-15"]);
}
{
  const r = rangosComparador(conf(["2026-12-10..2026-12-20", "2026-11"]), HOY, MINUTO);
  assert.deepEqual(r.errores.map((e) => e.id), ["a"], "un período que empieza después de hoy no se puede aplicar");
  assert.deepEqual(rangosComparador(conf(["2023-01-01..2026-01-01", "2026-11"]), HOY, MINUTO).errores.map((e) => e.id), ["a"], "más de 2 años");
}

// ── Cobertura: “sin actividad” no es “sin datos” ─────────────────────────────
const COB: CoberturaFuentes = { turneroDesde: "2026-07-01", mesesExcel: ["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"] };
assert.ok(diaCubierto("2025-10-01", COB), "mes con Excel: cubierto aunque ese día no tenga filas");
assert.ok(!diaCubierto("2025-09-30", COB), "antes del primer Excel: sin datos");
assert.ok(diaCubierto("2026-07-01", COB) && diaCubierto(HOY, COB));

// Datos de prueba: septiembre 2025 sin fuente; octubre 2025 con dos días de ventas;
// octubre 2026 y noviembre 2026; diciembre en curso; una cortesía y un día sin actividad.
const OPS: OperacionStand[] = [
  op(1, "2025-10-02", { importe: 10000 }),
  op(2, "2025-10-02", { importe: 20000, personas: 2, minutosPorPersona: 30, modalidad: "legacy", clase: "30" }),
  op(3, "2025-10-05", { importe: 15000, minutosPorPersona: 15, modalidad: "legacy", clase: "15" }),
  op(4, PRIMERO_OCT, { importe: 12000, minutosPorPersona: 10, clase: "10" }),
  op(5, "2026-10-02", { importe: 0 }),
  op(6, "2026-10-03", { importe: 24000, personas: 2 }),
  op(7, "2026-11-10", { importe: 30000, personas: 3 }),
  op(8, "2026-11-12", { importe: 18000, horaSubida: null }),
  op(9, "2026-12-02", { importe: 20000 }),
  op(10, HOY, { importe: 10000, horaVenta: 13 * 60 }),
  op(11, HOY, { importe: 5000, horaVenta: 16 * 60 }),
];
const enCfg = (specs: string[], extra: Partial<ParametrosComparador> = {}) => {
  const { periodos } = rangosComparador(conf(specs, extra), HOY, MINUTO);
  return periodos.map((p) => resumirPeriodo(filtrar(enRango(OPS, p.rango), {}), p, HOY, COB));
};

{
  const [sep25, oct25, oct26] = enCfg(["2025-09", "2025-10", "2026-10"]);
  assert.deepEqual(sep25.dias, { elegidos: 30, efectivos: 30, transcurridos: 30, futuros: 0, conDatos: 0, sinDatos: 30 });
  assert.ok(sep25.serie.every((d) => d.estado === "sin_datos"));
  assert.deepEqual(valorMetrica(sep25, "facturacion", "total"), { valor: null, motivo: "sin_datos" }, "sin datos NO es cero");
  assert.equal(oct25.dias.conDatos, 31);
  assert.equal(oct25.serie[0].estado, "sin_actividad", "1/10/2025: cubierto por el Excel, sin ventas → cero real");
  assert.equal(oct25.serie[1].estado, "actividad");
  assert.deepEqual(valorMetrica(oct25, "facturacion", "total"), { valor: 45000, motivo: null });
  assert.equal(valorMetrica(oct25, "facturacion", "diario").valor, 45000 / 31, "promedio por día: ÷ días con datos (incluye los sin actividad)");
  assert.equal(valorMetrica(oct25, "ticketPromedio", "diario").valor, 15000, "los cocientes no se dividen por días");
  assert.equal(oct26.totales.cortesias, 1);
  assert.equal(valorMetrica(oct26, "ventas", "total").valor, 2, "la cortesía no es venta");
  assert.equal(valorMetrica(oct26, "personas", "total").valor, 4, "personas = Σ personas (incluye cortesías), no unidades de 10 min");

  // Variaciones contra la referencia y sus casos sin base.
  const v = variacionContra(oct26, oct25, "facturacion", "total");
  assert.deepEqual(v, { valor: 36000, referencia: 45000, diferencia: -9000, porcentaje: -0.2, motivo: null }, "período − referencia, ÷ referencia");
  assert.equal(variacionContra(oct25, oct25, "facturacion", "total").motivo, "es_referencia");
  assert.equal(variacionContra(oct25, sep25, "facturacion", "total").motivo, "referencia_sin_datos");
  assert.equal(variacionContra(sep25, oct25, "facturacion", "total").motivo, "periodo_sin_valor");
  const cero = variacionContra(oct26, oct25, "cortesias", "total");
  assert.deepEqual([cero.diferencia, cero.porcentaje, cero.motivo], [1, null, "referencia_cero"], "referencia 0: diferencia sí, porcentaje no");
  const cob = variacionContra(oct26, oct25, "coberturaSubida", "total");
  assert.equal(cob.porcentaje, null, "una proporción varía en puntos, sin %");
  assert.equal(cob.diferencia, 0);
}

{
  // Período en curso: días transcurridos y futuros; mismo avance con corte de minuto.
  const [nov, dic] = enCfg(["2026-11", "2026-12"]);
  assert.deepEqual(dic.dias, { elegidos: 31, efectivos: 31, transcurridos: 3, futuros: 28, conDatos: 3, sinDatos: 0 });
  assert.equal(dic.serie.length, 3, "los días futuros no tienen punto");
  assert.equal(dic.totales.facturacion, 35000, "el período en curso cuenta todo lo registrado hasta ahora");
  assert.equal(nov.dias.transcurridos, 30);
  const [novAv, dicAv] = enCfg(["2026-11", "2026-12"], { avance: true });
  assert.equal(novAv.efectivo.hasta, "2026-11-03");
  assert.equal(novAv.totales.operaciones, 0, "1–3 nov sin ventas en los datos de prueba");
  assert.equal(novAv.dias.conDatos, 3);
  assert.equal(dicAv.totales.facturacion, 35000);
  // El corte de minuto aplica al último día de los que no terminan hoy.
  const [oct25Av] = enCfg(["2025-10", "2026-12"], { avance: true });
  assert.equal(oct25Av.rango.corteMinuto, MINUTO);
}

{
  // Rangos superpuestos: cada uno se calcula por separado; no se suman.
  const [x, y] = enCfg(["2026-11-01..2026-11-11", "2026-11-10..2026-11-30"]);
  assert.equal(x.totales.facturacion, 30000);
  assert.equal(y.totales.facturacion, 48000, "la venta del 10/11 cuenta en los dos");
  const union = totalesDe(enRango(OPS, { desde: "2026-11-01", hasta: "2026-11-30", incompleto: false, corteMinuto: null, minutoAhora: null }));
  assert.equal(union.facturacion, 48000);
  // Rangos de distinta longitud y de años distintos: cada uno con sus días.
  const [corto, largo] = enCfg(["2025-10-02..2025-10-05", "2026-10"]);
  assert.deepEqual([corto.dias.elegidos, largo.dias.elegidos], [4, 31]);
  assert.equal(valorMetrica(corto, "facturacion", "diario").valor, 45000 / 4);
}

{
  // Cada columna = el mismo rango consultado solo (misma definición).
  const [p] = enCfg(["2026-10", "2026-11"]);
  const solo = resumir(enRango(OPS, rangoDePreset("personalizado", HOY, MINUTO, { desde: PRIMERO_OCT, hasta: "2026-10-31" })), rangoDePreset("personalizado", HOY, MINUTO, { desde: PRIMERO_OCT, hasta: "2026-10-31" }), HOY);
  assert.deepEqual(p.totales, solo.totales);
  // Los filtros comerciales se aplican igual a todos.
  const filtrados = rangosComparador(conf(["2025-10", "2026-10"]), HOY, MINUTO).periodos.map((q) => resumirPeriodo(filtrar(enRango(OPS, q.rango), { duraciones: ["20"] }), q, HOY, COB));
  assert.deepEqual(filtrados.map((q) => q.totales.operaciones), [1, 2]);
}

// ── Evolución alineada por día transcurrido ──────────────────────────────────
{
  const [sepOct, oct26] = enCfg(["2025-09-29..2025-10-03", "2026-10"]);
  const s = serieComparada(sepOct.serie, "facturacion", "dia");
  assert.deepEqual(s.map((p) => p.valor), [null, null, 0, 30000, 0], "sin datos → sin punto; sin actividad → 0");
  assert.equal(s[3].desde, "2025-10-02", "el punto conserva su fecha real");
  assert.equal(serieComparada(oct26.serie, "facturacion", "dia").length, 31, "el período más corto simplemente termina antes");
  assert.deepEqual(serieComparada(sepOct.serie, "facturacion", "dia", true).map((p) => p.valor), [null, null, 0, 30000, 30000], "acumulado desde el primer día con datos");
  const sem = serieComparada(oct26.serie, "ventas", "semana");
  assert.deepEqual(sem.map((p) => [p.desde, p.hasta, p.diasBloque]).slice(0, 2), [[PRIMERO_OCT, "2026-10-07", 7], ["2026-10-08", "2026-10-14", 7]]);
  assert.equal(sem.reduce((t, p) => t + (p.valor ?? 0), 0), oct26.totales.ventas);
  const [anio] = enCfg(["2025", "2026-10"]);
  const meses = serieComparada(anio.serie, "facturacion", "mes");
  assert.equal(meses.length, 12);
  assert.equal(meses[0].valor, null, "enero 2025: sin datos");
  assert.equal(meses[9].valor, 45000, "octubre 2025");
}

// ── Desgloses lado a lado ────────────────────────────────────────────────────
{
  const ps = enCfg(["2025-10", "2026-10"]);
  assert.deepEqual(clasesPresentes(ps), ["10", "15", "20", "30"], "15/30 y 10/20/30 quedan como categorías separadas");
  assert.ok(catalogosDistintos(ps), "cruzan el cambio de catálogo");
  assert.ok(!catalogosDistintos(enCfg(["2026-10", "2026-11"])));
  assert.deepEqual(mediosPresentes(ps), ["EFECTIVO", "GRATIS"]);
}

// Un período totalmente sin datos no hace fallar los desgloses.
{
  const [vacio] = enCfg(["2025-09", "2025-10"]) as ResumenPeriodo[];
  assert.equal(vacio.totales.operaciones, 0);
  assert.equal(valorMetrica(vacio, "ticketPromedio", "total").motivo, "sin_datos");
}

console.log("metricasStandComparador: OK");
