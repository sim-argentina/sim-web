// Ventas y alquileres · operaciones (B2; lo reusan las ventas de B3): formas de los datos
// de un evento de alquiler o una venta, sus movimientos y ajustes de importe, qué se puede
// hacer en cada estado, mensajes según el tipo y los filtros del listado. Sin base ni red:
// las cifras salen de lib/ventasAlquileres.ts (cifrasOperacion y resumir), la misma
// definición que usa la base.

import {
  PRESETS_PERIODO, TEXTO_ESTADO, cifrasOperacion, desgloseCobros, esFechaValida, rangoPeriodo, resumir,
  type Centavos, type CifrasOperacion, type EstadoOperacion, type Periodo, type PresetPeriodo, type Resumen, type TipoMovimiento, type TipoOperacion,
} from "@/lib/ventasAlquileres";
import { mensajeError } from "@/lib/ventasAlquileresB1";
import type { CotizacionDto } from "@/lib/ventasAlquileresCotizacion";

// ── Formas de los datos (importes en centavos) ─────────────────────────────
export type MovimientoDto = {
  id: string; operacionId: string; tipo: TipoMovimiento; fecha: string; concepto: string; importe: Centavos;
  anuladoEn: string | null; anuladoMotivo: string | null;
  /** Si es la corrección de otro movimiento (anulado), su id. */
  reemplazaId: string | null;
  creadoEn: string;
};
export type AjusteDto = { id: string; anterior: Centavos; nuevo: Centavos; motivo: string | null; creadoEn: string };

type OperacionBase = {
  id: string; tipo: TipoOperacion; nombre: string; cliente: string | null; fecha: string;
  /** Venta: la venta SIN IVA. Alquiler: lo acordado. */
  importeAcordado: Centavos;
  /** Solo ventas: «Agregar IVA a la venta». Los cobros van contra el total con IVA (cifras.totalCliente). */
  ivaVenta: boolean;
  /** Venta: copia del presupuesto AL VENDER: el IVA de compra contenido en los costos estimados y la cotización usada (null sin dólares). */
  ivaCompraEstimado: Centavos; cotizacionUsd: Centavos | null;
  /** null = sin estimación (en alquileres es opcional); 0 = se estimó en $ 0. */
  costoEstimado: Centavos | null;
  presupuestoId: string | null;
  /** Venta: copias del presupuesto AL VENDER (no cambian aunque después cambie el catálogo o, anulada la venta, el presupuesto). */
  precioObjetivo: Centavos | null; precioFinal: Centavos | null; margenObjetivoBp: number | null;
  lugar: string | null; simuladores: number | null;
  estado: EstadoOperacion; finalizadaEn: string | null; anuladaEn: string | null; anuladaMotivo: string | null;
  version: number; creadoEn: string; actualizadoEn: string;
  /** Las cifras con la definición única (cifrasOperacion), calculadas en el servidor. */
  cifras: CifrasOperacion;
};
export type OperacionDto = OperacionBase & { notas: string | null; movimientos: MovimientoDto[]; ajustes: AjusteDto[]; cotizacion: CotizacionDto | null };
export type OperacionFilaDto = OperacionBase & { movimientosVigentes: number };

/** Una venta de un presupuesto (la vigente y las anuladas), para enlazar desde el editor. */
export type VentaRefDto = { id: string; fecha: string; importeAcordado: Centavos; anulada: boolean };

/** Cobro o costo que se carga junto con la venta (todo en la misma transacción). */
export type MovimientoInicial = { fecha: string; concepto: string; importe: Centavos };

/**
 * Lo que va a quedar al registrar la venta, antes de guardarla: las cifras de una venta en curso
 * sin movimientos (ganancia esperada contra los costos estimados y diferencia respecto del precio
 * objetivo), con la misma definición que la ficha.
 */
export function previaVenta(p: { costoTotal: Centavos; precioObjetivo: Centavos }, acordado: Centavos, ivaVenta = false): CifrasOperacion {
  return cifrasOperacion({ importeAcordado: acordado, ivaVenta, costoEstimado: p.costoTotal, precioObjetivo: p.precioObjetivo, estado: "en_curso", movimientos: [] });
}

/** Cifras de una operación a partir de sus movimientos (los anulados no suman). */
export function cifrasDe(op: { importeAcordado: Centavos; ivaVenta?: boolean; costoEstimado: Centavos | null; precioObjetivo: Centavos | null; estado: EstadoOperacion },
  movimientos: ReadonlyArray<{ tipo: TipoMovimiento; importe: Centavos; anuladoEn: string | null }>): CifrasOperacion {
  return cifrasOperacion({
    importeAcordado: op.importeAcordado, ivaVenta: op.ivaVenta ?? false, costoEstimado: op.costoEstimado, precioObjetivo: op.precioObjetivo, estado: op.estado,
    movimientos: movimientos.map((m) => ({ tipo: m.tipo, importe: m.importe, anulado: m.anuladoEn !== null })),
  });
}

/**
 * Cada cobro VIGENTE con su parte de venta sin IVA y de IVA, en el orden en que se cobró (fecha y
 * alta). La parte de IVA es proporcional y se redondea sobre lo acumulado: la suma da cifras.cobradoIva
 * y, con todo cobrado, exactamente el IVA de venta. Sin IVA, todo es venta.
 * No es un registro histórico: se calcula con el total ACTUAL de la venta, así que un ajuste del
 * importe acordado lo recalcula (los importes cobrados no cambian; el IVA de venta no puede cambiar
 * con cobros vigentes).
 */
export function desgloseDeCobros(op: { movimientos: ReadonlyArray<MovimientoDto>; cifras: Pick<CifrasOperacion, "totalCliente" | "ivaVenta"> }) {
  const vigentes = op.movimientos.filter((m) => m.tipo === "ingreso" && !m.anuladoEn)
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.creadoEn.localeCompare(b.creadoEn) || a.id.localeCompare(b.id));
  return desgloseCobros(vigentes, op.cifras.totalCliente, op.cifras.ivaVenta);
}

/**
 * Qué se muestra de lo esperado, igual en fichas, filas y resúmenes:
 * - «sin_estimacion»: sin costo estimado (null), no hay nada que comparar;
 * - «solo_esperado»: en curso, se muestran la ganancia esperada y el resultado provisional por
 *   separado, sin comparar: el resultado depende de los costos registrados hasta el momento;
 * - «comparacion»: finalizada con estimación, «Contra lo esperado» (resultado − ganancia esperada).
 */
export type VistaEsperado = "sin_estimacion" | "solo_esperado" | "comparacion";
export function vistaEsperado(c: Pick<CifrasOperacion, "esperado" | "provisional">): VistaEsperado {
  if (!c.esperado) return "sin_estimacion";
  return c.provisional ? "solo_esperado" : "comparacion";
}

// ── Estados ────────────────────────────────────────────────────────────────
export type EstadoVisible = EstadoOperacion | "anulada";
export const estadoVisible = (op: { estado: EstadoOperacion; anuladaEn: string | null }): EstadoVisible => (op.anuladaEn ? "anulada" : op.estado);
const ANULADA: Record<TipoOperacion, string> = { venta: "Anulada", alquiler: "Anulado" };
export const textoEstadoOperacion = (tipo: TipoOperacion, e: EstadoVisible) => (e === "anulada" ? ANULADA[tipo] : TEXTO_ESTADO[tipo][e]);
export const tonoEstadoOperacion = (e: EstadoVisible): "ambar" | "verde" | "rojo" => (e === "anulada" ? "rojo" : e === "finalizada" ? "verde" : "ambar");

export type Permisos = {
  /** Datos e importe acordado. */
  editar: boolean;
  /** Registrar, anular y corregir cobros: también finalizada. */
  cobros: boolean;
  /** Registrar, anular y corregir costos: solo en curso. */
  costos: boolean;
  finalizar: boolean;
  reabrir: boolean;
  /** Anular la operación: sin cobros ni costos vigentes. */
  anular: boolean;
};
/** Qué se puede hacer en cada estado (las mismas reglas que las RPC y los triggers de la base). */
export function permisosOperacion(op: { estado: EstadoOperacion; anuladaEn: string | null }, movimientosVigentes: number): Permisos {
  if (op.anuladaEn) return { editar: false, cobros: false, costos: false, finalizar: false, reabrir: false, anular: false };
  const enCurso = op.estado === "en_curso";
  return { editar: enCurso, cobros: true, costos: enCurso, finalizar: enCurso, reabrir: !enCurso, anular: movimientosVigentes === 0 };
}

export type AccionOperacion = "finalizar" | "reabrir" | "anular";
export const ACCIONES_OPERACION: ReadonlyArray<AccionOperacion> = ["finalizar", "reabrir", "anular"];

// ── Mensajes según el tipo ─────────────────────────────────────────────────
// El servidor responde con el texto neutro de mensajeError; la pantalla de cada tipo
// lo dice con su sustantivo («el evento», «la venta»).
const SUSTANTIVO: Record<TipoOperacion, { el: string; o: string }> = { alquiler: { el: "El evento", o: "o" }, venta: { el: "La venta", o: "a" } };
export function mensajeOperacion(codigo: string | undefined | null, tipo: TipoOperacion): string {
  const { el, o } = SUSTANTIVO[tipo];
  const lo = o === "o" ? "lo" : "la";
  switch (codigo) {
    case "operacion_no_encontrada":
      return `${el} no existe.`;
    case "operacion_finalizada":
      return `${el} está finalizad${o}: para cambiar sus datos o sus costos, primero reabri${lo}.`;
    case "operacion_anulada":
      return `${el} está anulad${o}: ya no admite cambios.`;
    case "operacion_con_movimientos":
      return `Para anular ${el.toLowerCase()}, primero anulá sus cobros y costos vigentes.`;
    case "transicion_invalida":
      return `${el} ya cambió de estado (quizás desde otra pestaña). Recargá la página.`;
    default:
      return mensajeError(codigo);
  }
}

// ── Filtros del listado ────────────────────────────────────────────────────
/** Sin estado elegido se listan las vigentes (en curso y finalizadas); las anuladas, solo pidiéndolas. */
export type FiltroEstado = EstadoOperacion | "anulada";
export const ESTADOS_FILTRO: Record<TipoOperacion, ReadonlyArray<{ valor: FiltroEstado; texto: string }>> = {
  alquiler: [{ valor: "en_curso", texto: "En curso" }, { valor: "finalizada", texto: "Finalizados" }, { valor: "anulada", texto: "Anulados" }],
  venta: [{ valor: "en_curso", texto: "En curso" }, { valor: "finalizada", texto: "Finalizadas" }, { valor: "anulada", texto: "Anuladas" }],
};
export const esFiltroEstado = (v: unknown): v is FiltroEstado => v === "en_curso" || v === "finalizada" || v === "anulada";

export type PeriodoElegido = PresetPeriodo | "todo" | "personalizado";
export const PERIODOS_LISTADO: ReadonlyArray<{ valor: PeriodoElegido; texto: string }> = [
  { valor: "todo", texto: "Todo" }, ...PRESETS_PERIODO, { valor: "personalizado", texto: "Elegir fechas" },
];
/** Todas las fechas que admite la base (va_fecha: años 2000 a 2100). */
export const PERIODO_COMPLETO: Periodo = { desde: "2000-01-01", hasta: "2100-12-31" };

/** El rango que pide el listado; null si las fechas elegidas no forman un período válido. */
export function rangoElegido(p: PeriodoElegido, hoy: string, desde: string, hasta: string): Periodo | null {
  if (p === "todo") return PERIODO_COMPLETO;
  if (p === "personalizado") {
    if (!esFechaValida(desde) || !esFechaValida(hasta) || desde > hasta) return null;
    if (desde < PERIODO_COMPLETO.desde || hasta > PERIODO_COMPLETO.hasta) return null;
    return { desde, hasta };
  }
  return rangoPeriodo(p, hoy);
}

/**
 * Resumen de lo que está listado: las mismas filas que se ven, así tarjetas y listado
 * cuadran. Las anuladas no suman (resumir las descarta).
 */
export function resumenListado(filas: ReadonlyArray<OperacionFilaDto>, periodo: Periodo): Resumen {
  return resumir(filas.map((f) => ({ fecha: f.fecha, anulada: f.anuladaEn !== null, cifras: f.cifras })), periodo);
}
