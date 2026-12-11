import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  configPorClave,
  consumoPromoMes,
  esMetodoConComision,
  esPagoElegiblePromo,
  mapProcesador,
  promoDesdeFila,
  promoVigenteEn,
  type ComisionConfig,
  type OpcionesRegistro,
  type PagoTurnero,
  type PromoProcesador,
} from "@/lib/finanzasComisiones";
import { rangoMes } from "@/lib/finanzasMes";

// Tasas ACTIVAS de fin_comisiones_cobro (configuración admin de Finanzas), para
// registrar la comisión de un cobro del Turnero en el momento en que se hace.
//
// La decide siempre el servidor: el navegador solo elige medio, posnet y monto.
// Si la configuración no se puede leer, devuelve null y el cobro se guarda igual,
// sin foto de comisión: Finanzas lo calcula como siempre con la tasa activa. Una
// falla de lectura nunca bloquea una venta.
export async function tasasComisionActivas(): Promise<Record<string, ComisionConfig> | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from("fin_comisiones_cobro")
      .select("*") // con "*" sigue andando si porcentaje_base_promo todavía no existe
      .eq("activa", true);
    if (error) {
      console.error("[comisiones-cobro] no se pudieron leer las tasas activas:", error.message);
      return null;
    }
    return configPorClave(data as Array<Record<string, unknown>>);
  } catch (e) {
    console.error("[comisiones-cobro] no se pudieron leer las tasas activas:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Bonificaciones activas de fin_promos_procesador (hoy: Getnet "Pago Inmediato"). */
export async function promosActivas(): Promise<PromoProcesador[] | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from("fin_promos_procesador")
      .select("procesador, desde, hasta, tope_mensual, regla_frontera, activa")
      .eq("activa", true);
    if (error) {
      console.error("[comisiones-cobro] no se pudo leer la bonificación:", error.message);
      return null;
    }
    return (data ?? []).map((f) => promoDesdeFila(f as Record<string, unknown>)).filter((p): p is PromoProcesador => p !== null);
  } catch (e) {
    console.error("[comisiones-cobro] no se pudo leer la bonificación:", e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * Bruto elegible ya cobrado con el procesador en el mes de `fecha` (centavos),
 * reconstruido de los pagos guardados de turnos_stand (sin cancelados y sin el
 * turno que se está editando). null si no se pudo leer.
 */
export async function consumoPromoDelMes(promo: PromoProcesador, fecha: string, excluirTurnoId?: number | string | null): Promise<number | null> {
  const filas = await turnosDelMes(fecha.slice(0, 7));
  if (!filas) return null;
  return consumoPromoMes(filas, fecha.slice(0, 7), promo.procesador, excluirTurnoId);
}

type FilaTurnoMes = { id: number; fecha: string; estado: string | null; pagos_detalle: unknown };

/** Turnos no cancelados del mes (fecha comercial), solo con lo que el cupo necesita. */
async function turnosDelMes(mes: string): Promise<FilaTurnoMes[] | null> {
  const { desde, hastaExclusivo } = rangoMes(mes);
  const filas: FilaTurnoMes[] = [];
  const pagina = 1000;
  for (let i = 0; ; i += pagina) {
    const { data, error } = await supabaseAdmin
      .from("turnos_stand")
      .select("id, fecha, estado, pagos_detalle")
      .gte("fecha", desde)
      .lt("fecha", hastaExclusivo)
      .or("estado.is.null,estado.neq.cancelado")
      .order("id", { ascending: true })
      .range(i, i + pagina - 1);
    if (error) {
      console.error("[comisiones-cobro] no se pudo calcular el cupo del mes:", error.message);
      return null;
    }
    filas.push(...((data ?? []) as typeof filas));
    if ((data ?? []).length < pagina) break;
  }
  return filas;
}

export type ResumenPromoMes = {
  procesador: string;
  nombre: string;
  desde: string | null;
  hasta: string;
  tope_mensual: number;
  regla_frontera: "pendiente" | "A" | "B";
  activa: boolean;
  mes: string;
  vigente_hoy: boolean;
  consumido_mes: number | null; // pesos; null si no se pudo calcular
  disponible_mes: number | null;
  pagos_frontera_pendiente: number; // pagos del mes que cruzaron el cupo sin regla confirmada
};

/** Estado de cada bonificación en el mes de `hoy` (Finanzas → Comisiones). */
export async function resumenPromos(hoy: string): Promise<ResumenPromoMes[] | null> {
  const { data, error } = await supabaseAdmin
    .from("fin_promos_procesador")
    .select("procesador, nombre, desde, hasta, tope_mensual, regla_frontera, activa")
    .order("procesador", { ascending: true });
  if (error) return null;
  const mes = hoy.slice(0, 7);
  const filas = (data ?? []).length ? await turnosDelMes(mes) : [];
  return (data ?? []).flatMap((f) => {
    const promo = promoDesdeFila(f as Record<string, unknown>);
    if (!promo) return [];
    const consumidoC = filas ? consumoPromoMes(filas, mes, promo.procesador) : null;
    let pendientes = 0;
    for (const t of filas ?? []) {
      for (const p of Array.isArray(t.pagos_detalle) ? (t.pagos_detalle as Array<{ comision?: { tarifa?: string; procesador?: string } }>) : []) {
        if (p?.comision?.tarifa === "frontera_pendiente" && p.comision.procesador === promo.procesador) pendientes++;
      }
    }
    const tope = promo.tope_mensual_centavos;
    return [{
      procesador: promo.procesador,
      nombre: String((f as Record<string, unknown>).nombre ?? ""),
      desde: promo.desde,
      hasta: promo.hasta,
      tope_mensual: tope / 100,
      regla_frontera: promo.regla_frontera,
      activa: promo.activa,
      mes,
      vigente_hoy: promoVigenteEn(promo, hoy),
      consumido_mes: consumidoC === null ? null : consumidoC / 100,
      disponible_mes: consumidoC === null ? null : Math.max(0, tope - consumidoC) / 100,
      pagos_frontera_pendiente: pendientes,
    }];
  });
}

/**
 * Todo lo que el registro de comisiones necesita para un turno: tasas activas y,
 * si algún pago es elegible para una bonificación vigente en la fecha del turno,
 * la bonificación y el cupo ya consumido en ese mes.
 *
 * Si la bonificación o el cupo no se pueden leer, el pago se registra SIN
 * bonificación (tasa normal): nunca se subestima el costo por una falla técnica.
 */
export async function contextoComisiones(
  pagos: PagoTurnero[],
  fechaComercial: string,
  excluirTurnoId?: number | string | null,
): Promise<{ config: Record<string, ComisionConfig> | null; opciones: OpcionesRegistro }> {
  const config = await tasasComisionActivas();
  const opciones: OpcionesRegistro = { fechaComercial };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaComercial)) return { config, opciones };
  const usaProcesador = (p: PromoProcesador) => pagos.some((x) =>
    mapProcesador(x.posnet_pago) === p.procesador && esMetodoConComision(String(x.metodo_pago ?? "").trim().toLowerCase()));
  if (!pagos.some((x) => mapProcesador(x.posnet_pago))) return { config, opciones };
  const promo = ((await promosActivas()) ?? []).find(usaProcesador) ?? null;
  if (!promo) return { config, opciones };
  // Fuera de vigencia o sin débito/crédito del procesador: no hace falta el cupo
  // (la foto dirá "inmediato_normal", o la tarifa del QR).
  if (!promoVigenteEn(promo, fechaComercial) || !pagos.some((x) => esPagoElegiblePromo(x, promo.procesador))) {
    return { config, opciones: { ...opciones, promo } };
  }
  const consumido = await consumoPromoDelMes(promo, fechaComercial, excluirTurnoId);
  if (consumido === null) {
    // Sin el cupo no se puede decidir la bonificación: tasa normal.
    return { config, opciones: { ...opciones, promo: { ...promo, activa: false } } };
  }
  return { config, opciones: { ...opciones, promo, consumidoPrevioCentavos: consumido } };
}
