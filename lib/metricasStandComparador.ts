// ============================================================================
// Comparador de períodos del Stand (Métricas → Stand → Comparación personalizada)
// ----------------------------------------------------------------------------
// Módulo PURO, hermano de lib/metricasStandDashboard.ts: no redefine ninguna
// métrica. Cada período se agrega con `resumir`/`totalesDe` de ese módulo, con
// los MISMOS filtros comerciales para todos; acá solo vive lo propio de comparar
// dos o tres períodos elegidos libremente:
//
//   · Período: un mes con su año, un año completo o un rango de fechas. Se
//     respetan las fechas elegidas: nunca se recorta un período para igualarlo a
//     otro. Pueden superponerse; cada uno se calcula por separado y jamás se
//     suman en un solo conjunto.
//   · "Comparar al mismo avance" es OPCIONAL y explícito: todos los períodos se
//     cortan en los primeros N días, con N = los días transcurridos del más
//     corto; si ese día N es hoy, los demás se cortan además en el mismo minuto.
//   · Cobertura: un día tiene "datos disponibles" si alguna fuente lo cubre
//     (un mes con su Excel importado, o el Turnero desde su primer registro).
//     Un día cubierto sin operaciones es "sin actividad" (un cero real); uno sin
//     fuente es "sin datos" y NO se convierte en cero.
//   · Promedio por día: total ÷ días calendario transcurridos con datos
//     disponibles. Incluye los días sin actividad (el stand pudo estar cerrado):
//     NO es un promedio por día abierto, porque no hay horarios de apertura
//     registrados. Hoy cuenta como un día aunque esté en curso; los días
//     futuros no cuentan.
//   · Variación: período − referencia; el % es esa diferencia ÷ la referencia.
//     Con referencia 0 o sin datos no hay % (se explica, no se inventa).
// ============================================================================

import {
  CLASES_DURACION,
  diasEntre,
  esFecha,
  resumir,
  sumarDiasFecha,
  type ClaseDuracion,
  type Criterios,
  type FilaDuracion,
  type FilaGrupo,
  type FilaPago,
  type OperacionStand,
  type Preset,
  type Rango,
  type Totales,
} from "@/lib/metricasStandDashboard";

// ── Períodos ─────────────────────────────────────────────────────────────────

export type IdPeriodo = "a" | "b" | "c";
export const IDS_PERIODO: readonly IdPeriodo[] = ["a", "b", "c"];
export const MAX_DIAS_PERIODO = 731;

export type EspecPeriodo =
  | { tipo: "mes"; mes: string } // "AAAA-MM"
  | { tipo: "anio"; anio: number }
  | { tipo: "rango"; desde: string; hasta: string };

export type PeriodoElegido = { id: IdPeriodo; espec: EspecPeriodo };

export type ModoValor = "total" | "diario";

export type ParametrosComparador = {
  /** 2 o 3 períodos, en el orden a, b, c. */
  periodos: PeriodoElegido[];
  referencia: IdPeriodo;
  avance: boolean;
  modo: ModoValor;
};

function ultimoDia(anio: number, mes: number) {
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
}

/** "2026-10" · "2026" · "2026-09-01..2026-09-15" → especificación, o null si no es válida. */
export function leerEspec(v: string | null | undefined): EspecPeriodo | null {
  const s = (v ?? "").trim();
  let m = /^(\d{4})-(\d{2})$/.exec(s);
  if (m) {
    const mes = Number(m[2]);
    return mes >= 1 && mes <= 12 && Number(m[1]) >= 2000 ? { tipo: "mes", mes: s } : null;
  }
  m = /^(\d{4})$/.exec(s);
  if (m) {
    const anio = Number(m[1]);
    return anio >= 2000 && anio <= 2100 ? { tipo: "anio", anio } : null;
  }
  m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(s);
  if (m && esFecha(m[1]) && esFecha(m[2]) && m[1] <= m[2] && Number(m[1].slice(0, 4)) >= 2000) {
    return { tipo: "rango", desde: m[1], hasta: m[2] };
  }
  return null;
}

export function escribirEspec(e: EspecPeriodo): string {
  if (e.tipo === "mes") return e.mes;
  if (e.tipo === "anio") return String(e.anio);
  return `${e.desde}..${e.hasta}`;
}

/** Primer y último día que eligió la persona (sin recortes). */
export function fechasDeEspec(e: EspecPeriodo): { desde: string; hasta: string } {
  if (e.tipo === "mes") {
    const [y, m] = e.mes.split("-").map(Number);
    return { desde: `${e.mes}-01`, hasta: `${e.mes}-${String(ultimoDia(y, m)).padStart(2, "0")}` };
  }
  if (e.tipo === "anio") return { desde: `${e.anio}-01-01`, hasta: `${e.anio}-12-31` };
  return { desde: e.desde, hasta: e.hasta };
}

/** Rango → la especificación más legible: mes completo, año completo o rango. */
export function especDesdeFechas(desde: string, hasta: string): EspecPeriodo {
  const [y1, m1, d1] = desde.split("-").map(Number);
  const [y2, m2, d2] = hasta.split("-").map(Number);
  if (y1 === y2 && m1 === m2 && d1 === 1 && d2 === ultimoDia(y2, m2)) return { tipo: "mes", mes: desde.slice(0, 7) };
  if (y1 === y2 && m1 === 1 && d1 === 1 && m2 === 12 && d2 === 31) return { tipo: "anio", anio: y1 };
  return { tipo: "rango", desde, hasta };
}

function mesAnterior(mes: string) {
  const [y, m] = mes.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/**
 * Configuración con la que arranca "Comparación personalizada", tomada del
 * tablero que se estaba viendo: un mes contra el mes anterior completo, un año
 * contra el anterior, cualquier otro rango contra su período de comparación (o
 * los mismos días inmediatamente anteriores). Referencia: el período más viejo.
 */
export function comparadorInicial(
  preset: Preset,
  actual: { desde: string; hasta: string },
  anterior: { desde: string; hasta: string } | null,
): ParametrosComparador {
  let a: EspecPeriodo;
  let b: EspecPeriodo;
  if (preset === "mes" || preset === "mes_anterior") {
    const mes = actual.desde.slice(0, 7);
    b = { tipo: "mes", mes };
    a = { tipo: "mes", mes: mesAnterior(mes) };
  } else if (preset === "anio") {
    const anio = Number(actual.desde.slice(0, 4));
    b = { tipo: "anio", anio };
    a = { tipo: "anio", anio: anio - 1 };
  } else {
    b = especDesdeFechas(actual.desde, actual.hasta);
    const n = diasEntre(actual.desde, actual.hasta);
    const prev = anterior ?? { desde: sumarDiasFecha(actual.desde, -n), hasta: sumarDiasFecha(actual.hasta, -n) };
    a = especDesdeFechas(prev.desde, prev.hasta);
  }
  return { periodos: [{ id: "a", espec: a }, { id: "b", espec: b }], referencia: "a", avance: false, modo: "total" };
}

// ── Parámetros de URL ────────────────────────────────────────────────────────
//   pa, pb, pc  períodos ("2026-10", "2026", "2026-09-01..2026-09-15")
//   ref         período de referencia (a | b | c)
//   avance=1    comparar al mismo avance
//   cmodo       total | diario (cómo se leen las cifras y sus variaciones)
// Los filtros son los del tablero (dur, dias, horas, horasSubida, tipo) y valen
// para todos los períodos. Se activa con cmp=personalizada.

const PARAM: Record<IdPeriodo, string> = { a: "pa", b: "pb", c: "pc" };

/** Configuración del comparador en la URL, o null si no hay al menos dos períodos válidos. */
export function leerComparador(sp: URLSearchParams): ParametrosComparador | null {
  const periodos: PeriodoElegido[] = [];
  for (const id of IDS_PERIODO) {
    const espec = leerEspec(sp.get(PARAM[id]));
    if (espec) periodos.push({ id, espec });
  }
  if (periodos.length < 2) return null;
  const ref = sp.get("ref");
  const referencia = periodos.find((p) => p.id === ref)?.id ?? periodos[0].id;
  return { periodos, referencia, avance: sp.get("avance") === "1", modo: sp.get("cmodo") === "diario" ? "diario" : "total" };
}

export function escribirComparador(c: ParametrosComparador | null, sp = new URLSearchParams()): URLSearchParams {
  for (const id of IDS_PERIODO) sp.delete(PARAM[id]);
  for (const k of ["ref", "avance", "cmodo"]) sp.delete(k);
  if (!c) return sp;
  for (const p of c.periodos) sp.set(PARAM[p.id], escribirEspec(p.espec));
  sp.set("ref", c.referencia);
  if (c.avance) sp.set("avance", "1");
  if (c.modo === "diario") sp.set("cmodo", "diario");
  return sp;
}

/**
 * Solo lo que cambia los DATOS (períodos y mismo avance). La referencia y el
 * modo de lectura se resuelven en el navegador: cambiarlos no vuelve a consultar.
 */
export function claveDatosComparador(c: ParametrosComparador): string {
  const sp = new URLSearchParams();
  for (const p of c.periodos) sp.set(PARAM[p.id], escribirEspec(p.espec));
  if (c.avance) sp.set("avance", "1");
  return sp.toString();
}

// ── Cobertura de las fuentes ─────────────────────────────────────────────────

export type CoberturaFuentes = {
  /** Primer día con registros del Turnero: desde ahí, cada día está cubierto. */
  turneroDesde: string | null;
  /** Meses ("AAAA-MM") con un Excel histórico importado: el mes entero está cubierto. */
  mesesExcel: string[];
};

export function diaCubierto(fecha: string, cob: CoberturaFuentes): boolean {
  return (cob.turneroDesde != null && fecha >= cob.turneroDesde) || cob.mesesExcel.includes(fecha.slice(0, 7));
}

// ── Resolución de los períodos (fechas efectivas, días, mismo avance) ───────

export type DiasPeriodo = {
  /** Días calendario elegidos. */
  elegidos: number;
  /** Días del rango efectivo (con "mismo avance", los primeros N). */
  efectivos: number;
  /** Días efectivos hasta hoy inclusive. */
  transcurridos: number;
  /** Días efectivos posteriores a hoy (todavía no ocurrieron). */
  futuros: number;
  /** Días transcurridos con alguna fuente cargada: denominador del promedio por día. */
  conDatos: number;
  /** Días transcurridos sin ninguna fuente cargada ("sin datos disponibles"). */
  sinDatos: number;
};

export type PeriodoResuelto = {
  id: IdPeriodo;
  espec: EspecPeriodo;
  elegido: { desde: string; hasta: string };
  /** Hasta dónde se cuenta (sin recortes, salvo "mismo avance"). */
  efectivo: { desde: string; hasta: string };
  /** Rango de LECTURA de datos: hasta hoy como máximo; con corte de minuto si corresponde. */
  rango: Rango;
  /** Recortado por "mismo avance". */
  recortado: boolean;
};

export type ErrorPeriodo = { id: IdPeriodo; mensaje: string };

export type Avance = {
  /** N: días que se comparan de cada período. */
  dias: number;
  /** Minuto en que se corta el último día de los períodos que no terminan hoy, o null. */
  corteMinuto: number | null;
};

export function rangosComparador(
  c: ParametrosComparador,
  hoy: string,
  minutoAhora: number,
): { periodos: PeriodoResuelto[]; avance: Avance | null; errores: ErrorPeriodo[] } {
  const errores: ErrorPeriodo[] = [];
  const base = c.periodos.map((p) => {
    const elegido = fechasDeEspec(p.espec);
    if (elegido.desde > hoy) errores.push({ id: p.id, mensaje: "Empieza después de hoy: todavía no hay datos para comparar." });
    else if (diasEntre(elegido.desde, elegido.hasta) > MAX_DIAS_PERIODO) errores.push({ id: p.id, mensaje: "Un período puede abarcar hasta 2 años." });
    return { ...p, elegido };
  });
  if (errores.length) return { periodos: [], avance: null, errores };

  let avance: Avance | null = null;
  if (c.avance) {
    const dias = Math.min(...base.map((p) => diasEntre(p.elegido.desde, p.elegido.hasta < hoy ? p.elegido.hasta : hoy)));
    const llegaAHoy = base.some((p) => sumarDiasFecha(p.elegido.desde, dias - 1) === hoy);
    avance = { dias, corteMinuto: llegaAHoy ? minutoAhora : null };
  }

  const periodos = base.map((p): PeriodoResuelto => {
    const hastaEf = avance ? sumarDiasFecha(p.elegido.desde, avance.dias - 1) : p.elegido.hasta;
    const lectura = hastaEf < hoy ? hastaEf : hoy;
    const incompleto = hastaEf >= hoy;
    const corte = avance && avance.corteMinuto != null && lectura !== hoy ? avance.corteMinuto : null;
    return {
      id: p.id,
      espec: p.espec,
      elegido: p.elegido,
      efectivo: { desde: p.elegido.desde, hasta: hastaEf },
      rango: { desde: p.elegido.desde, hasta: lectura, incompleto, corteMinuto: corte, minutoAhora: lectura === hoy ? minutoAhora : null },
      recortado: hastaEf !== p.elegido.hasta,
    };
  });
  return { periodos, avance, errores };
}

export function diasDePeriodo(p: PeriodoResuelto, cob: CoberturaFuentes): DiasPeriodo {
  const elegidos = diasEntre(p.elegido.desde, p.elegido.hasta);
  const efectivos = diasEntre(p.efectivo.desde, p.efectivo.hasta);
  const transcurridos = diasEntre(p.rango.desde, p.rango.hasta);
  let conDatos = 0;
  for (let f = p.rango.desde; f <= p.rango.hasta; f = sumarDiasFecha(f, 1)) if (diaCubierto(f, cob)) conDatos += 1;
  return { elegidos, efectivos, transcurridos, futuros: efectivos - transcurridos, conDatos, sinDatos: transcurridos - conDatos };
}

// ── Resumen de cada período ──────────────────────────────────────────────────

export type EstadoDia = "actividad" | "sin_actividad" | "sin_datos";

export type DiaComparado = {
  fecha: string;
  /** Día transcurrido desde el inicio del período (1 = primer día). */
  dia: number;
  estado: EstadoDia;
  facturacion: number;
  ventas: number;
  personas: number;
  operaciones: number;
  cortesias: number;
};

export type ResumenPeriodo = {
  id: IdPeriodo;
  espec: EspecPeriodo;
  elegido: { desde: string; hasta: string };
  efectivo: { desde: string; hasta: string };
  rango: Rango;
  recortado: boolean;
  dias: DiasPeriodo;
  totales: Totales;
  duraciones: FilaDuracion[];
  grupos: FilaGrupo[];
  pagos: FilaPago[];
  serie: DiaComparado[];
  modalidades: { legacy: number; v2_10: number };
  fuentes: { turnero: number; excel: number };
  /** Horas (0–23) con ventas en el período: alimentan el panel de filtros. */
  horasVenta: number[];
};

/** Respuesta de /api/admin/metricas/stand/comparar. */
export type RespuestaComparador = {
  generado: string;
  hoy: string;
  minuto: number;
  datosDesde: string | null;
  cobertura: CoberturaFuentes;
  filtros: Criterios;
  avance: Avance | null;
  periodos: ResumenPeriodo[];
};

/** `ops` ya pasaron por enRango(…, p.rango) y por los filtros del tablero. */
export function resumirPeriodo(ops: OperacionStand[], p: PeriodoResuelto, hoy: string, cob: CoberturaFuentes): ResumenPeriodo {
  const r = resumir(ops, p.rango, hoy);
  const serie = r.serie.map((d, i): DiaComparado => ({
    fecha: d.fecha,
    dia: i + 1,
    estado: d.operaciones > 0 ? "actividad" : diaCubierto(d.fecha, cob) ? "sin_actividad" : "sin_datos",
    facturacion: d.facturacion,
    ventas: d.ventas,
    personas: d.personas,
    operaciones: d.operaciones,
    cortesias: d.cortesias,
  }));
  return {
    id: p.id,
    espec: p.espec,
    elegido: p.elegido,
    efectivo: p.efectivo,
    rango: p.rango,
    recortado: p.recortado,
    dias: diasDePeriodo(p, cob),
    totales: r.totales,
    duraciones: r.duraciones,
    grupos: r.grupos,
    pagos: r.pagos,
    serie,
    modalidades: r.modalidades,
    fuentes: r.fuentes,
    horasVenta: r.horasVenta.map((h) => h.hora),
  };
}

// ── Indicadores comparables y variación contra la referencia ────────────────

export type MetricaComparable =
  | "facturacion"
  | "ventas"
  | "cortesias"
  | "personas"
  | "personasConSubida"
  | "coberturaSubida"
  | "ticketPromedio"
  | "ingresoPorPersona"
  | "personasPorOperacion"
  | "duracionPromedioPersona"
  | "minutosPersona";

export type DefinicionMetrica = {
  clave: MetricaComparable;
  /** Suma de operaciones: tiene total y promedio por día. Los cocientes no. */
  aditiva: boolean;
  formato: "pesos" | "entero" | "decimal2" | "porcentaje" | "minutos";
  /** Proporciones: la variación se lee en puntos porcentuales, sin %. */
  variacion: "relativa" | "puntos";
  mejorSiSube: boolean | null;
};

export const METRICAS_COMPARABLES: DefinicionMetrica[] = [
  { clave: "facturacion", aditiva: true, formato: "pesos", variacion: "relativa", mejorSiSube: true },
  { clave: "ventas", aditiva: true, formato: "entero", variacion: "relativa", mejorSiSube: true },
  { clave: "cortesias", aditiva: true, formato: "entero", variacion: "relativa", mejorSiSube: null },
  { clave: "personas", aditiva: true, formato: "entero", variacion: "relativa", mejorSiSube: true },
  { clave: "personasConSubida", aditiva: true, formato: "entero", variacion: "relativa", mejorSiSube: true },
  { clave: "coberturaSubida", aditiva: false, formato: "porcentaje", variacion: "puntos", mejorSiSube: null },
  { clave: "ticketPromedio", aditiva: false, formato: "pesos", variacion: "relativa", mejorSiSube: true },
  { clave: "ingresoPorPersona", aditiva: false, formato: "pesos", variacion: "relativa", mejorSiSube: true },
  { clave: "personasPorOperacion", aditiva: false, formato: "decimal2", variacion: "relativa", mejorSiSube: null },
  { clave: "duracionPromedioPersona", aditiva: false, formato: "minutos", variacion: "relativa", mejorSiSube: null },
  { clave: "minutosPersona", aditiva: true, formato: "entero", variacion: "relativa", mejorSiSube: true },
];

/** Por qué una celda no tiene valor: nunca se muestra como 0. */
export type MotivoSinValor = "sin_datos" | "sin_base_cociente" | "sin_duracion";

export type ValorMetrica = { valor: number | null; motivo: MotivoSinValor | null };

export function totalMetrica(t: Totales, m: MetricaComparable): number | null {
  switch (m) {
    case "coberturaSubida":
      return t.personas ? t.personasConSubida / t.personas : null;
    case "minutosPersona":
      return t.personasConDuracion ? t.minutosPersona : null;
    default:
      return t[m];
  }
}

export function valorMetrica(p: Pick<ResumenPeriodo, "totales" | "dias">, m: MetricaComparable, modo: ModoValor): ValorMetrica {
  if (p.dias.conDatos === 0) return { valor: null, motivo: "sin_datos" };
  const def = METRICAS_COMPARABLES.find((d) => d.clave === m)!;
  const total = totalMetrica(p.totales, m);
  if (total == null) return { valor: null, motivo: m === "minutosPersona" ? "sin_duracion" : "sin_base_cociente" };
  return { valor: def.aditiva && modo === "diario" ? total / p.dias.conDatos : total, motivo: null };
}

export type MotivoSinVariacion =
  | "es_referencia"
  | "periodo_sin_valor"
  | "referencia_sin_datos"
  | "referencia_sin_valor"
  | "referencia_cero";

export type VariacionContra = {
  valor: number | null;
  referencia: number | null;
  /** valor − referencia (en puntos porcentuales × 100 si la métrica es una proporción). */
  diferencia: number | null;
  /** diferencia ÷ referencia, o null (ver motivo). */
  porcentaje: number | null;
  motivo: MotivoSinVariacion | null;
};

export function variacionContra(
  p: Pick<ResumenPeriodo, "id" | "totales" | "dias">,
  ref: Pick<ResumenPeriodo, "id" | "totales" | "dias">,
  m: MetricaComparable,
  modo: ModoValor,
): VariacionContra {
  const v = valorMetrica(p, m, modo);
  const r = valorMetrica(ref, m, modo);
  const def = METRICAS_COMPARABLES.find((d) => d.clave === m)!;
  const sin = (motivo: MotivoSinVariacion): VariacionContra => ({ valor: v.valor, referencia: r.valor, diferencia: null, porcentaje: null, motivo });
  if (p.id === ref.id) return sin("es_referencia");
  if (v.valor == null) return sin("periodo_sin_valor");
  if (r.motivo === "sin_datos") return sin("referencia_sin_datos");
  if (r.valor == null) return sin("referencia_sin_valor");
  const bruta = v.valor - r.valor;
  if (def.variacion === "puntos") return { valor: v.valor, referencia: r.valor, diferencia: bruta * 100, porcentaje: null, motivo: null };
  if (r.valor === 0) return { valor: v.valor, referencia: 0, diferencia: bruta, porcentaje: null, motivo: "referencia_cero" };
  return { valor: v.valor, referencia: r.valor, diferencia: bruta, porcentaje: bruta / r.valor, motivo: null };
}

// ── Evolución alineada por día transcurrido ──────────────────────────────────

export type AgrupacionComparada = "dia" | "semana" | "mes";
export type MetricaSerie = "facturacion" | "ventas" | "personas";

export type PuntoComparado = {
  /** Posición desde el inicio del período (0 = primer día / bloque). */
  indice: number;
  desde: string;
  hasta: string;
  /** null = sin datos disponibles en todo el bloque: el gráfico no dibuja punto. */
  valor: number | null;
  operaciones: number;
  /** Días del bloque con datos disponibles / días del bloque. */
  diasConDatos: number;
  diasBloque: number;
};

/**
 * Serie de un período alineada por día transcurrido (día 1 contra día 1), o por
 * bloques de 7 días / mes calendario desde el inicio. Un bloque sin ningún día
 * con datos disponibles queda en null (sin punto), nunca en 0. Los días después
 * del final de un período más corto simplemente no existen. Acumulado: suma de
 * los días con datos; arranca en el primer bloque con datos.
 */
export function serieComparada(serie: DiaComparado[], metrica: MetricaSerie, agrupacion: AgrupacionComparada, acumulado = false): PuntoComparado[] {
  const out: PuntoComparado[] = [];
  if (!serie.length) return out;
  const mesBase = (() => {
    const [y, m] = serie[0].fecha.split("-").map(Number);
    return y * 12 + m;
  })();
  const indiceDe = (d: DiaComparado) => {
    if (agrupacion === "dia") return d.dia - 1;
    if (agrupacion === "semana") return Math.floor((d.dia - 1) / 7);
    const [y, m] = d.fecha.split("-").map(Number);
    return y * 12 + m - mesBase;
  };
  for (const d of serie) {
    const i = indiceDe(d);
    let p = out[out.length - 1];
    if (!p || p.indice !== i) {
      p = { indice: i, desde: d.fecha, hasta: d.fecha, valor: null, operaciones: 0, diasConDatos: 0, diasBloque: 0 };
      out.push(p);
    }
    p.hasta = d.fecha;
    p.diasBloque += 1;
    p.operaciones += d.operaciones;
    if (d.estado !== "sin_datos") {
      p.diasConDatos += 1;
      p.valor = (p.valor ?? 0) + d[metrica];
    }
  }
  if (acumulado) {
    let suma: number | null = null;
    for (const p of out) {
      if (p.valor != null) suma = (suma ?? 0) + p.valor;
      p.valor = p.valor == null ? null : suma;
    }
  }
  return out;
}

// ── Desgloses lado a lado ────────────────────────────────────────────────────

/** Clases de duración con operaciones en algún período, en el orden del catálogo. */
export function clasesPresentes(periodos: Array<Pick<ResumenPeriodo, "duraciones">>): ClaseDuracion[] {
  const con = new Set<ClaseDuracion>();
  for (const p of periodos) for (const d of p.duraciones) if (d.operaciones > 0) con.add(d.clase);
  return CLASES_DURACION.filter((c) => con.has(c));
}

/** Los períodos cruzan el cambio de catálogo (15/30 → 10/20/30 min). */
export function catalogosDistintos(periodos: Array<Pick<ResumenPeriodo, "modalidades" | "totales">>): boolean {
  const dominantes = new Set(
    periodos.filter((p) => p.totales.operaciones > 0).map((p) => (p.modalidades.v2_10 >= p.modalidades.legacy ? "v2_10" : "legacy")),
  );
  return dominantes.size > 1 || periodos.some((p) => p.modalidades.v2_10 > 0 && p.modalidades.legacy > 0);
}

/** Medios de pago presentes en algún período, ordenados por monto total. */
export function mediosPresentes(periodos: Array<Pick<ResumenPeriodo, "pagos">>): string[] {
  const monto = new Map<string, number>();
  for (const p of periodos) for (const x of p.pagos) monto.set(x.metodo, (monto.get(x.metodo) ?? 0) + x.monto);
  return [...monto.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([m]) => m);
}
