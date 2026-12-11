// Módulo Finanzas — helpers server-side.
//
// Modelo de caja de SIM (simplificado):
// - Todo es SIM (sin ámbitos). Cuentas/fuentes: solo Efectivo y Transferencia (tipo interno mercado_pago).
// - Saldo inicial GENERAL por mes (no por cuenta).
// - "Mi sueldo": monto mensual asignado; los gastos personales son egresos
//   clasificados como sueldo_personal que salen de la caja del stand.
// - Sin "retiros" como concepto.
//
// IMPORTANTE: este módulo es satélite. Sobre las tablas operativas existentes
// (turnos_stand, reservas, gift_cards, campeonato_inscripciones) solo se hacen
// LECTURAS. turnos_historicos NO es fuente. Escritura solo en tablas fin_*.

import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getReembolsosReservasMes } from "@/lib/reservasReembolsos";
import {
  calcularComisionesPagos, claveComision, METODOS_CON_COMISION,
  type ComisionConfig,
} from "@/lib/finanzasComisiones";
import { diasEnMes as diasEnMesPuro, rangoMes as rangoMesPuro, rangoMesAr } from "@/lib/finanzasMes";
import { minutosComercialesStand } from "@/lib/metricasStand";
import type { OcupacionStandV2 } from "@/lib/finanzasOcupacion";
import { nombreFuente } from "@/lib/finanzasFuentes";

// ── Tipos ────────────────────────────────────────────────────────────────────

export type CuentaTipo = "efectivo" | "mercado_pago";

export type FinCuenta = {
  id: string;
  nombre: string;
  ambito: "sim" | "personal" | "compartida";
  tipo: "efectivo" | "mercado_pago" | "banco" | "otro";
  activa: boolean;
  orden: number;
};

export type FinCategoria = {
  id: string;
  nombre: string;
  ambito: "sim" | "personal" | "ambos";
  tipo: "ingreso" | "costo" | "gasto" | "inversion" | "sueldo_personal" | "ajuste" | "retiro";
  activa: boolean;
  orden: number;
  color: string | null;
  descripcion: string | null;
  protegida: boolean;
};

export type FinMovimiento = {
  id: string;
  fecha: string;
  mes_contable: string;
  ambito: "sim" | "personal";
  tipo: "ingreso" | "egreso" | "transferencia" | "ajuste";
  clasificacion: string;
  cuenta_origen_id: string | null;
  cuenta_destino_id: string | null;
  categoria_id: string | null;
  subcategoria: string | null;
  descripcion: string;
  monto: number;
  observaciones: string | null;
  origen: string;
  referencia_externa: string | null;
  creado_por: string | null;
  created_at: string;
};

export type FinConfiguracion = {
  cantidad_simuladores: number; // default por día
  horas_operativas_dia: number; // default por día
  valor_activos: number;
  inversion_inicial: number;
  meta_facturacion: number;
  meta_margen_operativo: number;
  meta_ocupacion: number;
  mes_inicio: string;
};

export type FinExcepcion = {
  id: string;
  fecha: string;
  cerrado: boolean;
  horas: number | null;
  simuladores: number | null;
  motivo: string | null;
};

// Mes cero operativo de Finanzas si la config no puede leerse.
export const MES_INICIO_DEFAULT = "2026-07";
export const DURACION_BASE_MIN = 15;

export type IngresoAutomatico = {
  fuente: string;
  fuenteLabel: string;
  categoria: string;
  metodo: string;
  cuentaTipo: CuentaTipo;
  total: number;
  cantidad: number;
};

// ── Constantes ───────────────────────────────────────────────────────────────

export const MES_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

export const TIPOS_MOVIMIENTO = ["ingreso", "egreso", "transferencia", "ajuste"] as const;
// "retiro" queda por compatibilidad de datos viejos, pero no se usa en el flujo.
export const CLASIFICACIONES = [
  "ingreso", "costo", "gasto", "inversion", "sueldo_personal", "ajuste", "otro", "retiro",
  "financiamiento", "pago_deuda",
] as const;
export const TIPOS_CATEGORIA = [
  "ingreso", "costo", "gasto", "inversion", "sueldo_personal", "ajuste",
] as const;

// Fuentes de ingreso automático de SIM. La recaudación del colectivo se administra
// por separado y NO forma parte de Finanzas SIM: ninguna consulta financiera debe
// incluir tablas colectivo_* ni fuentes del colectivo.
export const FUENTES_LABEL: Record<string, string> = {
  turnero: "Turnero del stand",
  reservas_online: "Reservas online",
  gift_cards: "Gift cards",
  campeonatos: "Campeonatos",
  mensualidades: "Mensualidades",
  manuales: "Ingresos manuales",
};

// ── Utilidades de mes/fecha ──────────────────────────────────────────────────

export function mesValido(mes: string): boolean {
  return MES_RE.test(mes);
}

export function mesActual(): string {
  const ar = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
  return ar.slice(0, 7);
}

export function mesAnterior(mes: string): string {
  const [y, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function restarMeses(mes: string, n: number): string {
  const [y, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// Utilidades de mes puras: viven en @/lib/finanzasMes (módulo sin DB, para que la
// regresión corra sin credenciales) y se re-exportan para no cambiar ningún import.
export { diasEnMes, rangoMes, rangoMesAr, ultimoDiaMes } from "@/lib/finanzasMes";

// ── Mapeo método de pago → tipo de cuenta (solo efectivo / mercado_pago) ─────

export function metodoACuentaTipo(metodo: string): CuentaTipo {
  const m = metodo.toLowerCase().trim();
  if (m === "efectivo" || m === "cash") return "efectivo";
  // Todo lo no-efectivo (transferencia/banco/débito/crédito/qr/mp/…) va a la cuenta
  // Transferencia (tipo interno "mercado_pago"): agrupa Mercado Pago, Payway y Getnet.
  return "mercado_pago";
}

// ── Datos base ───────────────────────────────────────────────────────────────

export async function getCuentas(): Promise<FinCuenta[]> {
  const { data, error } = await supabaseAdmin
    .from("fin_cuentas")
    .select("*")
    .eq("activa", true)
    .order("orden", { ascending: true });
  if (error) throw error;
  return (data || []) as FinCuenta[];
}

export async function getCategorias(): Promise<FinCategoria[]> {
  const { data, error } = await supabaseAdmin
    .from("fin_categorias")
    .select("*")
    .order("tipo", { ascending: true })
    .order("orden", { ascending: true });
  if (error) throw error;
  return (data || []).map((c) => ({ ...c, protegida: Boolean(c.protegida) })) as FinCategoria[];
}

export async function getConfiguracion(): Promise<FinConfiguracion> {
  const { data, error } = await supabaseAdmin
    .from("fin_configuracion")
    .select("*")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw error;
  return {
    cantidad_simuladores: Number(data?.cantidad_simuladores ?? 4) || 4,
    horas_operativas_dia: Number(data?.horas_operativas_dia ?? 12) || 12,
    valor_activos: Number(data?.valor_activos ?? 0),
    inversion_inicial: Number(data?.inversion_inicial ?? 0),
    meta_facturacion: Number(data?.meta_facturacion ?? 0),
    meta_margen_operativo: Number(data?.meta_margen_operativo ?? 0),
    meta_ocupacion: Number(data?.meta_ocupacion ?? 0),
    mes_inicio: MES_RE.test(String(data?.mes_inicio || "")) ? String(data?.mes_inicio) : MES_INICIO_DEFAULT,
  };
}

export async function getMesInicio(): Promise<string> {
  return (await getConfiguracion()).mes_inicio;
}

export async function getSueldoMes(mes: string): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from("fin_sueldos")
    .select("monto")
    .eq("mes", mes)
    .maybeSingle();
  if (error) throw error;
  return Number(data?.monto ?? 0) || 0;
}

export async function getExcepcionesMes(mes: string): Promise<FinExcepcion[]> {
  const { desde, hastaExclusivo } = rangoMesPuro(mes);
  const { data, error } = await supabaseAdmin
    .from("fin_excepciones_operativas")
    .select("*")
    .gte("fecha", desde)
    .lt("fecha", hastaExclusivo)
    .order("fecha", { ascending: true });
  if (error) throw error;
  return (data || []).map((e) => ({
    id: e.id,
    fecha: e.fecha,
    cerrado: Boolean(e.cerrado),
    horas: e.horas === null ? null : Number(e.horas),
    simuladores: e.simuladores === null ? null : Number(e.simuladores),
    motivo: e.motivo ?? null,
  })) as FinExcepcion[];
}

// ── Duración promedio de turno (auto: 15 + demora promedio de subida) ────────

export async function getDuracionPromedioTurno(mes: string): Promise<number> {
  const { desde, hastaExclusivo } = rangoMesPuro(mes);
  const { data, error } = await supabaseAdmin
    .from("turnos_stand")
    .select("hora_estimada_subida, hora_subida, fecha, estado")
    .gte("fecha", desde)
    .lt("fecha", hastaExclusivo);
  if (error) throw error;

  const toMin = (h: unknown): number | null => {
    if (!h || typeof h !== "string") return null;
    const [hh, mm] = h.split(":").map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
    return hh * 60 + mm;
  };

  const demoras: number[] = [];
  for (const t of (data || []) as Array<Record<string, unknown>>) {
    if (t.estado === "cancelado") continue;
    const est = toMin(t.hora_estimada_subida);
    const sub = toMin(t.hora_subida);
    if (est === null || sub === null) continue;
    const d = sub - est;
    // Solo demoras "normales": descarta negativas y extraordinarias (>30 min).
    if (d >= 0 && d <= 30) demoras.push(d);
  }
  if (demoras.length === 0) return DURACION_BASE_MIN;
  const avg = demoras.reduce((a, b) => a + b, 0) / demoras.length;
  return Math.max(DURACION_BASE_MIN, Math.round(DURACION_BASE_MIN + avg));
}

// Capacidad teórica del mes (por día, respetando excepciones). (B8) Devuelve
// también los minutos-simulador disponibles, la base de la ocupación de las
// filas v2 (lib/finanzasOcupacion.ts).
export function capacidadYDiasOperativos(
  mes: string,
  config: FinConfiguracion,
  excepciones: FinExcepcion[],
  duracionTurnoMin: number
): { capacidad: number; diasOperativos: number; diasDelMes: number; diasCerrados: number; minutosDisponibles: number } {
  const total = diasEnMesPuro(mes);
  const excPorFecha: Record<string, FinExcepcion> = {};
  for (const e of excepciones) excPorFecha[e.fecha] = e;

  const dur = duracionTurnoMin > 0 ? duracionTurnoMin : DURACION_BASE_MIN;
  let capacidad = 0;
  let minutosDisponibles = 0;
  let diasCerrados = 0;

  for (let d = 1; d <= total; d++) {
    const fecha = `${mes}-${String(d).padStart(2, "0")}`;
    const exc = excPorFecha[fecha];
    if (exc?.cerrado) {
      diasCerrados++;
      continue;
    }
    const horas = exc?.horas ?? config.horas_operativas_dia;
    const sims = exc?.simuladores ?? config.cantidad_simuladores;
    const slots = Math.floor((horas * 60) / dur);
    capacidad += sims * slots;
    minutosDisponibles += sims * horas * 60;
  }

  return { capacidad, diasOperativos: total - diasCerrados, diasDelMes: total, diasCerrados, minutosDisponibles };
}

// (B8) Filas v2 del Turnero del mes, con el MISMO filtro que fin_ingresos_por_mes
// (fecha del mes y estado nulo o distinto de 'cancelado'): sus turnos (ya sumados
// en turnosDelMes) y sus minutos vendidos. Solo lectura.
export async function getStandV2DelMes(mes: string): Promise<OcupacionStandV2> {
  const { desde, hastaExclusivo } = rangoMesPuro(mes);
  const { data, error } = await supabaseAdmin
    .from("turnos_stand")
    .select("cantidad_turnos, cantidad_personas, cantidad_simuladores, cantidad_minutos, modalidad, estado")
    .eq("modalidad", "v2_10")
    .gte("fecha", desde)
    .lt("fecha", hastaExclusivo);
  if (error) throw error;
  let turnos = 0;
  let minutos = 0;
  for (const t of (data || []) as Array<Record<string, unknown>>) {
    if (t.estado === "cancelado") continue;
    turnos += Number(t.cantidad_turnos ?? 1) || 0;
    minutos += minutosComercialesStand(t as never);
  }
  return { turnos, minutos };
}

// ── Ingresos automáticos (read-only sobre tablas operativas) ────────────────

export async function getIngresosAutomaticos(mes: string): Promise<{
  items: IngresoAutomatico[];
  totalPorFuente: Record<string, number>;
  total: number;
  turnosDelMes: number;
}> {
  const [{ data, error }, clasif] = await Promise.all([
    supabaseAdmin.rpc("fin_ingresos_por_mes", { p_mes: mes }),
    supabaseAdmin
      .from("fin_clasificacion_ingresos")
      .select("fuente, activa, categoria:fin_categorias(nombre)")
      .eq("activa", true),
  ]);
  if (error) throw error;

  const catPorFuente: Record<string, string> = {};
  for (const r of clasif.data || []) {
    const cat = r.categoria as unknown as { nombre?: string } | null;
    if (r.fuente && cat?.nombre) catPorFuente[r.fuente] = cat.nombre;
  }

  const items: IngresoAutomatico[] = [];
  const totalPorFuente: Record<string, number> = {};
  let total = 0;
  const turnosPorFuente: Record<string, number> = {};

  for (const row of (data || []) as Array<{ fuente: string; metodo: string; total: unknown; cantidad: unknown }>) {
    const monto = Number(row.total) || 0;
    const fuente = row.fuente;
    const metodo = String(row.metodo || "desconocido");
    if (monto === 0 && !Number(row.cantidad)) continue;

    items.push({
      fuente,
      fuenteLabel: FUENTES_LABEL[fuente] || fuente,
      categoria: catPorFuente[fuente] || "Sin clasificar",
      metodo,
      cuentaTipo: metodoACuentaTipo(metodo),
      total: monto,
      cantidad: Number(row.cantidad) || 0,
    });
    totalPorFuente[fuente] = (totalPorFuente[fuente] || 0) + monto;
    total += monto;

    if (fuente === "turnero") {
      turnosPorFuente[fuente] = Math.max(turnosPorFuente[fuente] || 0, Number(row.cantidad) || 0);
    }
  }
  const turnosDelMes = Object.values(turnosPorFuente).reduce((a, b) => a + b, 0);

  return { items, totalPorFuente, total, turnosDelMes };
}

export async function getSerieIngresos(desde: string, hasta: string): Promise<
  Array<{ mes: string; fuente: string; total: number; turnos: number }>
> {
  const { data, error } = await supabaseAdmin.rpc("fin_serie_ingresos", { p_desde: desde, p_hasta: hasta });
  if (error) throw error;
  return ((data || []) as Array<{ mes: string; fuente: string; total: unknown; turnos: unknown }>).map((r) => ({
    mes: r.mes,
    fuente: r.fuente,
    total: Number(r.total) || 0,
    turnos: Number(r.turnos) || 0,
  }));
}

// ── Movimientos ──────────────────────────────────────────────────────────────

export async function getMovimientosMes(mes: string): Promise<FinMovimiento[]> {
  const out: FinMovimiento[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin
      .from("fin_movimientos")
      .select("*")
      .eq("mes_contable", mes)
      .order("fecha", { ascending: false })
      .order("created_at", { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data || []) as FinMovimiento[];
    out.push(...rows.map((r) => ({ ...r, monto: Number(r.monto) || 0 })));
    if (rows.length < PAGE) break;
  }
  return out;
}

// ── Saldo inicial GENERAL ─────────────────────────────────────────────────────

// Saldo inicial del mes DESGLOSADO por fuente (Efectivo / Mercado Pago). Es la
// fuente de verdad del arrastre entre meses:
// - Mes anterior cerrado CON desglose → arrastra su saldo real Efectivo/MP.
// - Mes anterior cerrado SIN desglose (cierre viejo) → arrastra el general a
//   Efectivo (compatibilidad; desglosado=false).
// - Mes no cerrado → fin_saldos_iniciales (monto_efectivo/monto_mercado_pago), o
//   el general en Efectivo si no hay desglose cargado.
export async function getSaldoInicialPorFuente(mes: string): Promise<{
  efectivo: number; mercado_pago: number; general: number; desglosado: boolean; arrastrado: boolean;
}> {
  const prev = mesAnterior(mes);
  const { data: cierrePrev, error: e1 } = await supabaseAdmin
    .from("fin_cierres_mensuales")
    .select("estado, saldo_real_general, saldo_real_efectivo, saldo_real_mp")
    .eq("mes", prev)
    .maybeSingle();
  if (e1) throw e1;

  if (cierrePrev && cierrePrev.estado !== "abierto") {
    const realGeneral = Number(cierrePrev.saldo_real_general) || 0;
    const realEf = Number(cierrePrev.saldo_real_efectivo) || 0;
    const realMp = Number(cierrePrev.saldo_real_mp) || 0;
    const tieneDesglose = realEf + realMp !== 0 || realGeneral === 0;
    if (tieneDesglose) {
      return { efectivo: realEf, mercado_pago: realMp, general: realEf + realMp, desglosado: true, arrastrado: true };
    }
    return { efectivo: realGeneral, mercado_pago: 0, general: realGeneral, desglosado: false, arrastrado: true };
  }

  const { data: ini, error: e2 } = await supabaseAdmin
    .from("fin_saldos_iniciales")
    .select("monto, monto_efectivo, monto_mercado_pago")
    .eq("mes", mes)
    .maybeSingle();
  if (e2) throw e2;
  const ef = Number(ini?.monto_efectivo ?? 0) || 0;
  const mp = Number(ini?.monto_mercado_pago ?? 0) || 0;
  const general = Number(ini?.monto ?? 0) || 0;
  if (ef + mp === 0) {
    return { efectivo: general, mercado_pago: 0, general, desglosado: false, arrastrado: false };
  }
  return { efectivo: ef, mercado_pago: mp, general: ef + mp, desglosado: true, arrastrado: false };
}

export async function getSaldoInicialGeneral(mes: string): Promise<number> {
  return (await getSaldoInicialPorFuente(mes)).general;
}

// ── Resumen mensual (general + por fuente) ───────────────────────────────────

export type ResumenPorFuente = {
  tipo: CuentaTipo;
  nombre: string;
  ingresos: number; // operativos
  financiamiento: number;
  costos: number;
  gastos: number;
  inversiones: number;
  gastosSueldo: number;
  otros: number;
  pagosDeuda: number;
  transferenciasEntrantes: number;
  transferenciasSalientes: number;
  comisiones: number; // comisiones totales imputadas a la fuente (stand + web)
  comisionesStand: number; // QR/Débito/Crédito con Mercado Pago, Payway o Getnet (registradas al cobrar o, sin foto, por config)
  comisionesWeb: number; // Checkout Pro (cargos REALES informados por Mercado Pago)
  reembolsos: number; // reembolsos de Reservas devueltos por la fuente (hoy solo Mercado Pago)
  egresos: number; // total egresos (costos+gastos+inversiones+sueldo+otros+pagosDeuda)
  neto: number;
  saldoInicial: number; // saldo inicial de la fuente (arrastre por fuente)
  saldoTeorico: number; // saldoInicial + neto
};

// Comisiones de cobro del stand (turnero) para un mes: se calculan por pago
// individual (qr/débito/crédito con procesador). Solo lectura; no toca el turnero.
export type ComisionDetalleFila = {
  fecha: string; turno_id: number | string; metodo_pago: string; procesador: string | null;
  monto: number; porcentaje_base: number; iva_porcentaje: number; porcentaje_total: number;
  comision_base: number; iva_comision: number; // comisión base y su IVA (21 % sobre la comisión)
  comision: number; neto: number; advertencia: string | null;
  // "registrada": la comisión que se guardó al cobrar (no se recalcula si cambia la
  // tasa). "configuracion_actual": pago sin foto (anterior a Getnet), tasa activa.
  origen: "registrada" | "configuracion_actual" | null;
  // Tarifa registrada en procesadores con bonificación (Getnet "Pago Inmediato").
  tarifa?: "promo_pago_inmediato" | "inmediato_normal" | "frontera_pendiente" | null;
};
export type ComisionAdvertencia = {
  fecha: string; turno_id: number | string; metodo_pago: string; monto: number;
  procesador: string | null; motivo: string;
};
export type ComisionesResumen = {
  brutoStand: number;
  comisionStand: number;
  netoStand: number;
  tasaEfectiva: number; // comision / bruto (0..1)
  porMetodo: Record<string, { bruto: number; comision: number }>;
  porProcesador: Record<string, { bruto: number; comision: number }>;
  detalle: ComisionDetalleFila[];
  advertencias: ComisionAdvertencia[];
  sinConfig: boolean;
};

// ── Comisiones web (Mercado Pago Checkout Pro) ───────────────────────────────
// A diferencia de las del stand, NO son estimadas: son los cargos reales que
// Mercado Pago informó por cada pago (fee_details / net_received_amount).
export type ComisionWebFila = {
  producto: string;
  paymentId: string;
  referencia: string | null;
  brutoOperacion: number; // lo que factura la operación (lo que ve el cliente)
  bruto: number | null;   // transaction_amount informado por MP
  cargos: number | null;
  neto: number | null;
  incompleto: boolean;
  conciliado: boolean;
  motivo: string | null;
  mpStatus: string | null;
  dateApproved: string | null;
  moneyReleaseStatus: string | null;
};

export type ComisionesWebResumen = {
  bruto: number;              // bruto de los pagos CON datos de comisión
  cargos: number;             // cargos reales de Checkout Pro
  neto: number;               // acreditado realmente
  brutoSinDatos: number;      // bruto de pagos sin comisión disponible
  cantidad: number;
  cantidadSinDatos: number;
  cantidadNoConciliados: number;
  tasaEfectiva: number;       // cargos / bruto (0..1)
  porProducto: Record<string, { bruto: number; cargos: number; neto: number; cantidad: number; brutoSinDatos: number; cantidadSinDatos: number }>;
  detalle: ComisionWebFila[];
  sinDatos: ComisionWebFila[]; // advertencias: NO se asume comisión 0
};

export type ResumenMes = {
  mes: string;
  ingresosAutomaticos: number;
  ingresosManuales: number;
  ingresosBruto: number; // bruto (auto + manuales), antes de comisiones
  reembolsosReservas: number; // reembolsos completos de Reservas web imputados a ESTE mes (fecha_reembolso). Salida de MP.
  ingresosDespuesReembolsos: number; // ingresosBruto − reembolsosReservas (antes de comisiones)
  comisionesCobro: number; // comisiones ESTIMADAS de cobro presencial (stand + gift cards manuales)
  comisionesWebTotal: number; // cargos REALES de Checkout Pro (cobros web)
  comisionesTotales: number; // comisionesCobro + comisionesWebTotal
  ingresos: number; // NETO operativo (bruto − comisiones), SIN financiamiento ni reembolsos
  comisiones: ComisionesResumen | null; // detalle informativo de comisiones del stand
  // Gift Cards emitidas a mano: mismo posnet y misma tasa que el stand, pero su
  // bruto entra por la fuente gift_cards, así que se lleva aparte para que
  // "Ingresos brutos del stand" siga significando exactamente lo de siempre.
  comisionesGiftCards: ComisionesResumen | null;
  comisionesWeb: ComisionesWebResumen | null; // detalle de cargos reales de Checkout Pro
  financiamiento: number; // préstamos / entradas de financiamiento (no es revenue)
  costos: number;
  gastos: number;
  inversiones: number;
  gastosSueldo: number;
  pagosDeuda: number;
  otros: number;
  ajustesNet: number;
  sueldoAsignado: number;
  sueldoDisponible: number;
  resultadoOperativo: number;
  saldoInicialGeneral: number;
  saldoInicialEfectivo: number;
  saldoInicialMp: number;
  saldoFinalTeoricoGeneral: number;
  saldoTeoricoEfectivo: number;
  saldoTeoricoMp: number;
  turnosDelMes: number;
  porFuente: ResumenPorFuente[];
  sueldoPorCategoria: Record<string, number>;
  sueldoPorFuente: Record<string, number>;
};

export function resumirMes(params: {
  mes: string;
  movimientos: FinMovimiento[];
  ingresosAuto: IngresoAutomatico[];
  ingresosAutoTotal: number;
  turnosDelMes: number;
  saldoInicialGeneral: number;
  saldoInicialEfectivo?: number;
  saldoInicialMp?: number;
  sueldoAsignado: number;
  cuentas: FinCuenta[];
  categorias: FinCategoria[];
  comisionesData?: ComisionesResumen | null;
  comisionesGiftCardsData?: ComisionesResumen | null;
  comisionesWebData?: ComisionesWebResumen | null;
  reembolsosReservas?: number;
}): ResumenMes {
  const { mes, movimientos, ingresosAuto, ingresosAutoTotal, turnosDelMes, saldoInicialGeneral, sueldoAsignado, cuentas, categorias } = params;
  // Reembolsos completos de Reservas web imputados a este mes (por fecha_reembolso).
  // Es dinero que SALE de Mercado Pago; una sola fuente de verdad (no se agrega un
  // movimiento manual que duplique el descuento).
  const reembolsosReservas = params.reembolsosReservas ?? 0;
  // Saldo inicial por fuente para el arrastre/teórico por fuente. Si no se provee,
  // se asume todo en Efectivo (compatibilidad) y el general no cambia.
  const saldoInicialEfectivo = params.saldoInicialEfectivo ?? saldoInicialGeneral;
  const saldoInicialMp = params.saldoInicialMp ?? 0;
  const round2Monto = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const comisionesData = params.comisionesData ?? null;
  const comisionesGiftCardsData = params.comisionesGiftCardsData ?? null;
  const comisionesWebData = params.comisionesWebData ?? null;
  // Comisiones de cobro presencial: reducen el revenue/caja (Mercado Pago). Nunca
  // se vuelven a restar como costo (evita doble descuento).
  //
  // Son dos orígenes con el MISMO posnet y la MISMA tasa: los turnos del stand y
  // las Gift Cards emitidas a mano. Se suman acá y no antes porque cada uno trae
  // su bruto por una fuente distinta (turnero / gift_cards); el ingreso de cada
  // uno sigue entrando UNA sola vez por su fuente.
  const comisionesCobro = round2Monto(
    (comisionesData ? comisionesData.comisionStand : 0) +
      (comisionesGiftCardsData ? comisionesGiftCardsData.comisionStand : 0),
  );
  // Cargos REALES de Checkout Pro sobre los cobros web. El ingreso automático se
  // suma en BRUTO (es lo que facturó SIM); acá se descuenta lo que Mercado Pago
  // se quedó antes de acreditar. Una sola estrategia: bruto − cargos, nunca
  // "sumar el neto" además, para no descontar dos veces.
  const comisionesWebTotal = comisionesWebData ? comisionesWebData.cargos : 0;
  const comisionesTotales = round2Monto(comisionesCobro + comisionesWebTotal);

  const catById: Record<string, FinCategoria> = {};
  for (const c of categorias) catById[c.id] = c;

  // Por fuente (solo cuentas activas: efectivo / mercado_pago)
  const porFuenteMap: Record<string, ResumenPorFuente> = {};
  const cuentaTipoById: Record<string, CuentaTipo> = {};
  for (const c of cuentas) {
    const tipo = (c.tipo === "efectivo" ? "efectivo" : "mercado_pago") as CuentaTipo;
    cuentaTipoById[c.id] = tipo;
    porFuenteMap[tipo] = porFuenteMap[tipo] || {
      tipo,
      nombre: nombreFuente(tipo),
      ingresos: 0,
      financiamiento: 0,
      costos: 0,
      gastos: 0,
      inversiones: 0,
      gastosSueldo: 0,
      otros: 0,
      pagosDeuda: 0,
      transferenciasEntrantes: 0,
      transferenciasSalientes: 0,
      comisiones: 0,
      comisionesStand: 0,
      comisionesWeb: 0,
      reembolsos: 0,
      egresos: 0,
      neto: 0,
      saldoInicial: 0,
      saldoTeorico: 0,
    };
  }

  let ingresosManuales = 0;
  let financiamiento = 0;
  let costos = 0;
  let gastos = 0;
  let inversiones = 0;
  let gastosSueldo = 0;
  let pagosDeuda = 0;
  let otros = 0;
  let ajustesNet = 0;
  const sueldoPorCategoria: Record<string, number> = {};
  const sueldoPorFuente: Record<string, number> = {};
  const fuenteDe = (id: string | null) => (id ? porFuenteMap[cuentaTipoById[id]] : undefined);

  for (const m of movimientos) {
    if (m.origen === "ajuste_inicial") continue; // saldo inicial general, no es movimiento operativo

    const f = fuenteDe(m.tipo === "transferencia" ? null : m.cuenta_origen_id);

    if (m.tipo === "ingreso") {
      if (m.clasificacion === "financiamiento") {
        financiamiento += m.monto;
        if (f) f.financiamiento += m.monto;
      } else {
        ingresosManuales += m.monto;
        if (f) f.ingresos += m.monto;
      }
    } else if (m.tipo === "egreso") {
      if (m.clasificacion === "costo") { costos += m.monto; if (f) f.costos += m.monto; }
      else if (m.clasificacion === "gasto") { gastos += m.monto; if (f) f.gastos += m.monto; }
      else if (m.clasificacion === "inversion") { inversiones += m.monto; if (f) f.inversiones += m.monto; }
      else if (m.clasificacion === "sueldo_personal" || m.clasificacion === "retiro") {
        gastosSueldo += m.monto;
        if (f) f.gastosSueldo += m.monto;
        const cat = m.categoria_id ? catById[m.categoria_id]?.nombre : null;
        sueldoPorCategoria[cat || "Sin categoría"] = (sueldoPorCategoria[cat || "Sin categoría"] || 0) + m.monto;
        const ft = m.cuenta_origen_id ? cuentaTipoById[m.cuenta_origen_id] : null;
        if (ft) sueldoPorFuente[ft] = (sueldoPorFuente[ft] || 0) + m.monto;
      } else if (m.clasificacion === "pago_deuda") { pagosDeuda += m.monto; if (f) f.pagosDeuda += m.monto; }
      else { otros += m.monto; if (f) f.otros += m.monto; }
    } else if (m.tipo === "transferencia") {
      const fo = fuenteDe(m.cuenta_origen_id);
      const fd = fuenteDe(m.cuenta_destino_id);
      if (fo) fo.transferenciasSalientes += m.monto;
      if (fd) fd.transferenciasEntrantes += m.monto;
    } else if (m.tipo === "ajuste") {
      ajustesNet += m.cuenta_destino_id ? m.monto : -m.monto;
      const fd = fuenteDe(m.cuenta_destino_id);
      const fo = fuenteDe(m.cuenta_origen_id);
      if (fd) fd.ingresos += m.monto;
      else if (fo) fo.otros += m.monto;
    }
  }

  // Ingresos automáticos → suman a la fuente (efectivo / mercado_pago) según método
  for (const item of ingresosAuto) {
    const f = porFuenteMap[item.cuentaTipo];
    if (f) f.ingresos += item.total;
  }

  const porFuente = Object.values(porFuenteMap).map((f) => {
    const egresos = f.costos + f.gastos + f.inversiones + f.gastosSueldo + f.otros + f.pagosDeuda;
    // La comisión de cobro solo afecta a Mercado Pago (qr/débito/crédito acreditan
    // neto). Se descuenta del neto de caja; `ingresos` de la fuente queda en bruto
    // (para "Ingresos por fuente").
    const comStandFuente = f.tipo === "mercado_pago" ? comisionesCobro : 0;
    // Los cobros web entran SIEMPRE por Mercado Pago, así que su cargo también.
    const comWebFuente = f.tipo === "mercado_pago" ? comisionesWebTotal : 0;
    const comFuente = round2Monto(comStandFuente + comWebFuente);
    // Los reembolsos de Reservas salen por Mercado Pago (se devolvieron por ese medio).
    const reembolsosFuente = f.tipo === "mercado_pago" ? reembolsosReservas : 0;
    const saldoInicialFuente = f.tipo === "efectivo" ? saldoInicialEfectivo : saldoInicialMp;
    const neto = f.ingresos + f.financiamiento - egresos + f.transferenciasEntrantes - f.transferenciasSalientes - comFuente - reembolsosFuente;
    return {
      ...f,
      comisiones: comFuente,
      comisionesStand: comStandFuente,
      comisionesWeb: comWebFuente,
      reembolsos: reembolsosFuente,
      egresos,
      neto,
      saldoInicial: saldoInicialFuente,
      saldoTeorico: saldoInicialFuente + neto,
    };
  });

  const saldoTeoricoEfectivo = porFuente.find((f) => f.tipo === "efectivo")?.saldoTeorico ?? saldoInicialEfectivo;
  const saldoTeoricoMp = porFuente.find((f) => f.tipo === "mercado_pago")?.saldoTeorico ?? saldoInicialMp;

  const ingresosBruto = ingresosAutoTotal + ingresosManuales; // bruto, sin financiamiento
  const ingresosDespuesReembolsos = ingresosBruto - reembolsosReservas; // antes de comisiones
  const ingresos = ingresosDespuesReembolsos - comisionesTotales; // NETO operativo (revenue real, ya neto de reembolsos)
  const egresosTotales = costos + gastos + inversiones + gastosSueldo + otros + pagosDeuda;
  const saldoFinalTeoricoGeneral = saldoInicialGeneral + ingresos + financiamiento - egresosTotales + ajustesNet;

  return {
    mes,
    ingresosAutomaticos: ingresosAutoTotal,
    ingresosManuales,
    ingresosBruto,
    reembolsosReservas,
    ingresosDespuesReembolsos,
    comisionesCobro,
    comisionesWebTotal,
    comisionesTotales,
    ingresos,
    comisiones: comisionesData,
    comisionesGiftCards: comisionesGiftCardsData,
    comisionesWeb: comisionesWebData,
    financiamiento,
    costos,
    gastos,
    inversiones,
    gastosSueldo,
    pagosDeuda,
    otros,
    ajustesNet,
    sueldoAsignado,
    sueldoDisponible: sueldoAsignado - gastosSueldo,
    resultadoOperativo: ingresos - costos - gastos,
    saldoInicialGeneral,
    saldoInicialEfectivo,
    saldoInicialMp,
    saldoFinalTeoricoGeneral,
    saldoTeoricoEfectivo,
    saldoTeoricoMp,
    turnosDelMes,
    porFuente,
    sueldoPorCategoria,
    sueldoPorFuente,
  };
}

// ── Comisiones de cobro del stand (turnero) ──────────────────────────────────

// Configuración de comisiones (para el endpoint admin). Solo service_role.
export async function getComisionesConfig(): Promise<ComisionConfig[]> {
  const { data, error } = await supabaseAdmin
    .from("fin_comisiones_cobro")
    .select("*")
    .order("procesador", { ascending: true })
    .order("metodo_pago", { ascending: true });
  if (error) throw error;
  return (data || []).map((c) => ({
    procesador: c.procesador, metodo_pago: c.metodo_pago,
    porcentaje_base: Number(c.porcentaje_base) || 0,
    aplica_iva: Boolean(c.aplica_iva), iva_porcentaje: Number(c.iva_porcentaje) || 0,
    activa: Boolean(c.activa),
  })) as ComisionConfig[];
}

// Mensaje único para la UI: explica por qué NO se muestra un saldo, en lugar de
// mostrar uno inflado. Lo usan todas las rutas que calculan el mes.
export const MSG_COMISIONES_NO_CALCULABLES =
  "No se pudieron calcular las comisiones de cobro del mes. El saldo no se muestra para no informar un número más alto que el real. Reintentá en unos segundos.";

// Las comisiones de cobro se RESTAN del saldo de Mercado Pago. Si la consulta
// falla y se devuelve 0, el panel informa un saldo MÁS ALTO que el real y nadie
// se entera: un fallo técnico nunca debe leerse como un resultado financiero.
// Por eso se propaga este error y las rutas lo traducen a un mensaje explícito.
export class ComisionesNoCalculablesError extends Error {
  readonly mes: string;
  readonly causa: unknown;
  constructor(mes: string, causa?: unknown) {
    const detalle =
      causa instanceof Error ? causa.message : (causa as { message?: string } | null)?.message ?? "";
    super(`No se pudieron calcular las comisiones de cobro de ${mes}${detalle ? `: ${detalle}` : ""}`);
    this.name = "ComisionesNoCalculablesError";
    this.mes = mes;
    this.causa = causa;
  }
}

// Comisiones del turnero del stand para el mes (por pago individual). Solo lectura;
// no modifica ni cómo se carga ni cómo se muestra el turnero.
export async function getComisionesStandMes(mes: string): Promise<ComisionesResumen> {
  const { desde, hastaExclusivo } = rangoMesPuro(mes);
  const [cfgRes, turnosRes] = await Promise.all([
    supabaseAdmin.from("fin_comisiones_cobro").select("*").eq("activa", true),
    supabaseAdmin
      .from("turnos_stand")
      .select("id, fecha, metodo_pago, total, posnet_pago, pagos_detalle")
      .gte("fecha", desde)
      .lt("fecha", hastaExclusivo)
      .or("estado.is.null,estado.neq.cancelado"),
  ]);

  if (cfgRes.error) throw new ComisionesNoCalculablesError(mes, cfgRes.error);
  if (turnosRes.error) throw new ComisionesNoCalculablesError(mes, turnosRes.error);
  const cfgRows = cfgRes.data;
  const turnos = turnosRes.data;

  const configByKey: Record<string, ComisionConfig> = {};
  for (const c of cfgRows || []) {
    configByKey[claveComision(c.procesador, c.metodo_pago)] = {
      procesador: c.procesador, metodo_pago: c.metodo_pago,
      porcentaje_base: Number(c.porcentaje_base) || 0,
      aplica_iva: Boolean(c.aplica_iva), iva_porcentaje: Number(c.iva_porcentaje) || 0,
      activa: Boolean(c.activa),
    };
  }

  let brutoStand = 0, comisionStand = 0, netoStand = 0;
  const porMetodo: Record<string, { bruto: number; comision: number }> = {};
  const porProcesador: Record<string, { bruto: number; comision: number }> = {};
  const detalle: ComisionDetalleFila[] = [];
  const advertencias: ComisionAdvertencia[] = [];

  for (const t of (turnos || []) as Array<{ id: number; fecha: string; metodo_pago: string | null; total: number | null; posnet_pago: string | null; pagos_detalle: unknown }>) {
    const raw = t.pagos_detalle;
    const pagos = Array.isArray(raw) && raw.length > 0
      ? raw
      : [{ metodo_pago: t.metodo_pago, monto: t.total, posnet_pago: t.posnet_pago }];
    const r = calcularComisionesPagos(pagos, configByKey);
    brutoStand += r.bruto; comisionStand += r.comision; netoStand += r.neto;
    for (const d of r.detalle) {
      detalle.push({ fecha: t.fecha, turno_id: t.id, ...d });
      if ((METODOS_CON_COMISION as readonly string[]).includes(d.metodo_pago)) {
        porMetodo[d.metodo_pago] = porMetodo[d.metodo_pago] || { bruto: 0, comision: 0 };
        porMetodo[d.metodo_pago].bruto += d.monto;
        porMetodo[d.metodo_pago].comision += d.comision;
        if (d.procesador) {
          porProcesador[d.procesador] = porProcesador[d.procesador] || { bruto: 0, comision: 0 };
          porProcesador[d.procesador].bruto += d.monto;
          porProcesador[d.procesador].comision += d.comision;
        }
      }
    }
    for (const a of r.advertencias) advertencias.push({ fecha: t.fecha, turno_id: t.id, ...a });
  }

  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  brutoStand = round2(brutoStand); comisionStand = round2(comisionStand); netoStand = round2(netoStand);
  return {
    brutoStand, comisionStand, netoStand,
    tasaEfectiva: brutoStand > 0 ? comisionStand / brutoStand : 0,
    porMetodo, porProcesador, detalle, advertencias,
    sinConfig: (cfgRows || []).length === 0,
  };
}

// ── Comisiones de cobro de las Gift Cards emitidas a mano ───────────────────
//
// Una Gift Card emitida desde el panel se cobró en el mostrador, con el mismo
// posnet que cualquier turno: si fue qr/débito/crédito, el procesador se queda
// con su comisión antes de acreditar. Sin esto, el bruto entraba a Finanzas y la
// comisión no salía nunca, y el neto quedaba más alto que el real.
//
// NO hay tasas propias de Gift Cards: se usa la MISMA configuración
// (fin_comisiones_cobro) y el MISMO cálculo (calcularComisionesPagos) que el
// turnero. Cada Gift Card se traduce a un pago con la forma que ese helper ya
// entiende, y de ahí en más el camino es idéntico.
//
// Tampoco se guarda la comisión en la fila: se calcula al leer, como el stand.
//
// El criterio de mes replica EXACTAMENTE el de fin_ingresos_por_mes (fecha_pago
// en hora argentina), así que la comisión cae siempre en el mes donde está su
// bruto: ningún cargo queda huérfano.
export async function getComisionesGiftCardsManualesMes(mes: string): Promise<ComisionesResumen> {
  const { desde, hastaExclusivo } = rangoMesAr(mes);
  const [cfgRes, gcRes] = await Promise.all([
    supabaseAdmin.from("fin_comisiones_cobro").select("*").eq("activa", true),
    supabaseAdmin
      .from("gift_cards")
      .select("id, codigo_unico, monto, medio_pago, procesador, fecha_pago")
      .eq("canal", "admin")
      .eq("estado_pago", "pagado")
      .not("fecha_pago", "is", null)
      .gte("fecha_pago", desde)
      .lt("fecha_pago", hastaExclusivo),
  ]);

  // Mismo criterio que el stand: un fallo técnico no puede leerse como $0.
  if (cfgRes.error) throw new ComisionesNoCalculablesError(mes, cfgRes.error);
  if (gcRes.error) throw new ComisionesNoCalculablesError(mes, gcRes.error);

  const configByKey: Record<string, ComisionConfig> = {};
  for (const c of cfgRes.data || []) {
    configByKey[claveComision(c.procesador, c.metodo_pago)] = {
      procesador: c.procesador, metodo_pago: c.metodo_pago,
      porcentaje_base: Number(c.porcentaje_base) || 0,
      aplica_iva: Boolean(c.aplica_iva), iva_porcentaje: Number(c.iva_porcentaje) || 0,
      activa: Boolean(c.activa),
    };
  }

  let bruto = 0, comision = 0, neto = 0;
  const porMetodo: Record<string, { bruto: number; comision: number }> = {};
  const porProcesador: Record<string, { bruto: number; comision: number }> = {};
  const detalle: ComisionDetalleFila[] = [];
  const advertencias: ComisionAdvertencia[] = [];

  type FilaGC = {
    id: string; codigo_unico: string; monto: number | null;
    medio_pago: string | null; procesador: string | null; fecha_pago: string;
  };
  for (const g of (gcRes.data || []) as FilaGC[]) {
    const fecha = String(g.fecha_pago).slice(0, 10);
    // El procesador ya viene canónico en la columna; mapProcesador (vía el
    // helper) lo reconoce igual que el "MP"/"PayWay" del turnero.
    const r = calcularComisionesPagos(
      [{ metodo_pago: g.medio_pago, monto: g.monto, posnet_pago: g.procesador }],
      configByKey,
    );
    bruto += r.bruto; comision += r.comision; neto += r.neto;
    for (const d of r.detalle) {
      detalle.push({ fecha, turno_id: g.codigo_unico, ...d });
      if ((METODOS_CON_COMISION as readonly string[]).includes(d.metodo_pago)) {
        porMetodo[d.metodo_pago] = porMetodo[d.metodo_pago] || { bruto: 0, comision: 0 };
        porMetodo[d.metodo_pago].bruto += d.monto;
        porMetodo[d.metodo_pago].comision += d.comision;
        if (d.procesador) {
          porProcesador[d.procesador] = porProcesador[d.procesador] || { bruto: 0, comision: 0 };
          porProcesador[d.procesador].bruto += d.monto;
          porProcesador[d.procesador].comision += d.comision;
        }
      }
    }
    for (const a of r.advertencias) advertencias.push({ fecha, turno_id: g.codigo_unico, ...a });
  }

  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  bruto = round2(bruto); comision = round2(comision); neto = round2(neto);
  return {
    brutoStand: bruto, comisionStand: comision, netoStand: neto,
    tasaEfectiva: bruto > 0 ? comision / bruto : 0,
    porMetodo, porProcesador, detalle, advertencias,
    sinConfig: (cfgRes.data || []).length === 0,
  };
}

// ── Comisiones web: cargos REALES de Mercado Pago Checkout Pro ───────────────
//
// Lee fin_pagos_web (lo que MP informó por cada pago) cruzado con los cobros web
// del mes. El criterio de mes lo pone la RPC y es el MISMO de fin_ingresos_por_mes,
// así que el cargo cae siempre en el mes donde está su bruto.
//
// Un pago sin datos de comisión NO se cuenta como comisión 0: suma a
// `brutoSinDatos` y sale listado en `sinDatos` como advertencia.
export async function getComisionesWebMes(mes: string): Promise<ComisionesWebResumen> {
  const { data, error } = await supabaseAdmin.rpc("fin_comisiones_web_por_mes", { p_mes: mes });
  // Mismo criterio que el stand: un fallo técnico no puede leerse como $0.
  if (error) throw new ComisionesNoCalculablesError(mes, error);

  const detalle: ComisionWebFila[] = [];
  const sinDatos: ComisionWebFila[] = [];
  const porProducto: ComisionesWebResumen["porProducto"] = {};
  let bruto = 0, cargos = 0, neto = 0, brutoSinDatos = 0;
  let cantidad = 0, cantidadSinDatos = 0, cantidadNoConciliados = 0;

  for (const r of (data || []) as Array<Record<string, unknown>>) {
    const producto = String(r.producto || "desconocido");
    const brutoOperacion = Number(r.bruto_operacion) || 0;
    const fila: ComisionWebFila = {
      producto,
      paymentId: String(r.payment_id || ""),
      referencia: r.referencia ? String(r.referencia) : null,
      brutoOperacion,
      bruto: r.bruto === null || r.bruto === undefined ? null : Number(r.bruto),
      cargos: r.cargos === null || r.cargos === undefined ? null : Number(r.cargos),
      neto: r.neto === null || r.neto === undefined ? null : Number(r.neto),
      incompleto: Boolean(r.incompleto),
      conciliado: Boolean(r.conciliado),
      motivo: r.motivo_incompleto ? String(r.motivo_incompleto) : null,
      mpStatus: r.mp_status ? String(r.mp_status) : null,
      dateApproved: r.date_approved ? String(r.date_approved) : null,
      moneyReleaseStatus: r.money_release_status ? String(r.money_release_status) : null,
    };
    detalle.push(fila);

    const p = (porProducto[producto] = porProducto[producto] || {
      bruto: 0, cargos: 0, neto: 0, cantidad: 0, brutoSinDatos: 0, cantidadSinDatos: 0,
    });

    if (fila.incompleto || fila.cargos === null || fila.neto === null) {
      sinDatos.push(fila);
      brutoSinDatos += brutoOperacion;
      cantidadSinDatos++;
      p.brutoSinDatos += brutoOperacion;
      p.cantidadSinDatos++;
      continue;
    }

    // Se usa el bruto que informó MP; si faltara, el de la operación.
    const brutoPago = fila.bruto ?? brutoOperacion;
    bruto += brutoPago;
    cargos += fila.cargos;
    neto += fila.neto;
    cantidad++;
    if (!fila.conciliado) cantidadNoConciliados++;
    p.bruto += brutoPago;
    p.cargos += fila.cargos;
    p.neto += fila.neto;
    p.cantidad++;
  }

  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  bruto = round2(bruto); cargos = round2(cargos); neto = round2(neto); brutoSinDatos = round2(brutoSinDatos);
  for (const p of Object.values(porProducto)) {
    p.bruto = round2(p.bruto); p.cargos = round2(p.cargos); p.neto = round2(p.neto); p.brutoSinDatos = round2(p.brutoSinDatos);
  }

  return {
    bruto, cargos, neto, brutoSinDatos,
    cantidad, cantidadSinDatos, cantidadNoConciliados,
    tasaEfectiva: bruto > 0 ? cargos / bruto : 0,
    porProducto, detalle, sinDatos,
  };
}

// Calcula todo lo necesario para resumen/cierre de un mes.
export async function calcularMes(mes: string): Promise<{
  resumen: ResumenMes;
  ingresosAuto: IngresoAutomatico[];
  movimientos: FinMovimiento[];
}> {
  const [cuentas, categorias, ingresosAutoData, movimientos, saldoInicialFuente, sueldo, comisiones, comisionesGiftCards, comisionesWeb, reembolsosReservas] = await Promise.all([
    getCuentas(),
    getCategorias(),
    getIngresosAutomaticos(mes),
    getMovimientosMes(mes),
    getSaldoInicialPorFuente(mes),
    getSueldoMes(mes),
    getComisionesStandMes(mes),
    getComisionesGiftCardsManualesMes(mes),
    getComisionesWebMes(mes),
    getReembolsosReservasMes(mes),
  ]);

  const resumen = resumirMes({
    mes,
    movimientos,
    ingresosAuto: ingresosAutoData.items,
    ingresosAutoTotal: ingresosAutoData.total,
    turnosDelMes: ingresosAutoData.turnosDelMes,
    saldoInicialGeneral: saldoInicialFuente.general,
    saldoInicialEfectivo: saldoInicialFuente.efectivo,
    saldoInicialMp: saldoInicialFuente.mercado_pago,
    sueldoAsignado: sueldo,
    cuentas,
    categorias,
    comisionesData: comisiones,
    comisionesGiftCardsData: comisionesGiftCards,
    comisionesWebData: comisionesWeb,
    reembolsosReservas,
  });

  return { resumen, ingresosAuto: ingresosAutoData.items, movimientos };
}

// ── Log básico de auditoría ──────────────────────────────────────────────────

export async function registrarFinLog(
  accion: string,
  entidad: string,
  entidadId: string | null,
  detalle: Record<string, unknown> = {},
  rol?: string
): Promise<void> {
  try {
    await supabaseAdmin.from("fin_logs").insert([{ accion, entidad, entidad_id: entidadId, detalle, rol: rol || null }]);
  } catch {
    // el log nunca debe romper la operación principal
  }
}

// ── Clasificador de texto libre (reglas simples, sin ámbito, sin IA) ─────────

export type ClasificacionSugerida = {
  tipo: "ingreso" | "egreso" | "transferencia" | "ajuste";
  clasificacion: string;
  cuenta_origen_id: string | null;
  cuenta_destino_id: string | null;
  categoria_id: string | null;
  categoria_nombre: string | null;
  monto: number | null;
  descripcion: string;
  confianza: number;
  requiere_confirmacion: boolean;
};

function normalizar(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function detectarMonto(texto: string): number | null {
  const matches = texto.match(/\$?\s*\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\$?\s*\d+(?:[.,]\d{1,2})?/g);
  if (!matches) return null;
  let best: number | null = null;
  for (const raw of matches) {
    const limpio = raw.replace(/[$\s]/g, "");
    let n: number;
    if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(limpio)) n = Number(limpio.replace(/\./g, "").replace(",", "."));
    else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(limpio)) n = Number(limpio.replace(/,/g, ""));
    else n = Number(limpio.replace(",", "."));
    if (Number.isFinite(n) && n > 0 && (best === null || n > best)) best = n;
  }
  return best;
}

function detectarCuenta(texto: string, cuentas: FinCuenta[]): FinCuenta | null {
  const t = normalizar(texto);
  const porTipo = (tipo: string) => cuentas.find((c) => c.tipo === tipo) || null;
  if (/\bmp\b|mercado\s*pago|mercadopago|transferenci|banco|debito|credito|tarjeta|qr/.test(t)) return porTipo("mercado_pago");
  if (/efectivo|cash|\bcont[ao]do\b/.test(t)) return porTipo("efectivo");
  return null;
}

export async function clasificarTexto(texto: string): Promise<ClasificacionSugerida> {
  const [cuentas, categorias, reglasRes] = await Promise.all([
    getCuentas(),
    getCategorias(),
    supabaseAdmin
      .from("fin_reglas_clasificacion")
      .select("*")
      .eq("activa", true)
      .order("prioridad", { ascending: true }),
  ]);
  if (reglasRes.error) throw reglasRes.error;
  const reglas = (reglasRes.data || []) as Array<{
    keyword: string;
    tipo_sugerido: string | null;
    clasificacion_sugerida: string | null;
    categoria_id: string | null;
    cuenta_id: string | null;
    prioridad: number;
  }>;

  const t = normalizar(texto);
  let confianza = 0.2;

  const monto = detectarMonto(texto);
  if (monto !== null) confianza += 0.3;

  let tipo: ClasificacionSugerida["tipo"] = "egreso";
  let tipoExplicito = false;
  if (/transferi|transfer[íi]|pas[eé]\s|\bmov[íi]\b/.test(t) && /\ba\b|→|->/.test(t)) {
    tipo = "transferencia";
    tipoExplicito = true;
    confianza += 0.15;
  } else if (/\bingreso\b|\bvend[íi]\b|\bventa\b|\bcobr/.test(t)) {
    tipo = "ingreso";
    tipoExplicito = true;
    confianza += 0.1;
  }

  let categoriaId: string | null = null;
  let categoriaNombre: string | null = null;
  let clasificacion: string = tipo === "ingreso" ? "ingreso" : "gasto";
  let cuentaRegla: string | null = null;

  // Para textos de "mi sueldo", las reglas se evalúan SIN el identificador
  // "mi sueldo" (que solo define el tipo), conservando el resto del texto. Para el
  // resto de los textos, tReglas === t (no hay nada que quitar).
  const tReglas = t.replace(/\bmi\s+sueldo\b/g, " ").replace(/\s+/g, " ").trim();

  for (const r of reglas) {
    if (!tReglas.includes(normalizar(r.keyword))) continue;
    if (tipoExplicito && r.tipo_sugerido && r.tipo_sugerido !== tipo) continue;
    if (r.tipo_sugerido && tipo !== "transferencia") tipo = r.tipo_sugerido as ClasificacionSugerida["tipo"];
    if (r.clasificacion_sugerida) clasificacion = r.clasificacion_sugerida;
    if (r.categoria_id) {
      categoriaId = r.categoria_id;
      categoriaNombre = categorias.find((c) => c.id === r.categoria_id)?.nombre || null;
    }
    if (r.cuenta_id) cuentaRegla = r.cuenta_id;
    confianza += 0.3;
    break;
  }

  // Gasto de "Mi sueldo": SOLO cuando el texto dice literalmente "mi sueldo"
  // (con espacio) es un egreso clasificado como sueldo_personal. "sueldo"/"sueldos"
  // solos (p. ej. "sueldo fede", "sueldos chicos", "adelanto sueldo") NO disparan
  // esto: son gasto/costo común del stand según su categoría.
  // "Mi sueldo" es el TIPO del movimiento, no una categoría: la categoría final es
  // la OTRA categoría detectada en el texto (F1TV, Comida, Nafta…); si no hay
  // ninguna, queda "Sin categoría" (nunca la categoría "Mi sueldo").
  if (/\bmi\s+sueldo\b/.test(t)) {
    tipo = "egreso";
    clasificacion = "sueldo_personal";
    confianza += 0.2;
    // Las reglas activas tienen prioridad: si el loop anterior ya asignó una
    // categoría por regla (ej. F1TV → Plataformas e IAs), se respeta. Solo si NO
    // hubo regla se busca la categoría por coincidencia de nombre; si tampoco hay,
    // queda "Sin categoría" (nunca la categoría "Mi sueldo").
    if (!categoriaId) {
      const sinMiSueldo = ` ${tReglas} `;
      const activas = categorias.filter((c) => c.activa);
      const esMiSueldo = (c: FinCategoria) => normalizar(c.nombre).trim() === "mi sueldo";
      let mejor: FinCategoria | null = null;
      let mejorLen = 0;
      for (const c of activas) {
        if (esMiSueldo(c)) continue;
        const nombreNorm = normalizar(c.nombre.split("/")[0].trim());
        if (nombreNorm.length < 3) continue;
        if (!sinMiSueldo.includes(nombreNorm)) continue;
        const mejorEsSueldo = mejor?.tipo === "sueldo_personal";
        const esSueldoCat = c.tipo === "sueldo_personal";
        if (nombreNorm.length > mejorLen || (nombreNorm.length === mejorLen && esSueldoCat && !mejorEsSueldo)) {
          mejor = c;
          mejorLen = nombreNorm.length;
        }
      }
      categoriaId = mejor ? mejor.id : null;
      categoriaNombre = mejor ? mejor.nombre : null;
    }
  }

  let cuentaOrigen: string | null = null;
  let cuentaDestino: string | null = null;
  if (tipo === "transferencia") {
    const partes = t.split(/\ba\b|→|->/);
    cuentaOrigen = detectarCuenta(partes[0] || "", cuentas)?.id || null;
    cuentaDestino = detectarCuenta(partes.slice(1).join(" ") || "", cuentas)?.id || null;
    if (cuentaOrigen && cuentaDestino) confianza += 0.2;
    clasificacion = "otro";
  } else {
    cuentaOrigen = detectarCuenta(texto, cuentas)?.id || cuentaRegla;
    if (cuentaOrigen) confianza += 0.15;
  }

  confianza = Math.min(1, Math.round(confianza * 100) / 100);

  return {
    tipo,
    clasificacion,
    cuenta_origen_id: cuentaOrigen,
    cuenta_destino_id: cuentaDestino,
    categoria_id: categoriaId,
    categoria_nombre: categoriaNombre,
    monto,
    descripcion: texto.trim().slice(0, 300),
    confianza,
    requiere_confirmacion: confianza < 0.8 || monto === null,
  };
}

// ── Cierre: helpers ──────────────────────────────────────────────────────────

export async function getCierreMes(mes: string) {
  const { data, error } = await supabaseAdmin
    .from("fin_cierres_mensuales")
    .select("*")
    .eq("mes", mes)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function mesEstaCerrado(mes: string): Promise<boolean> {
  const cierre = await getCierreMes(mes);
  return Boolean(cierre && cierre.estado !== "abierto");
}
