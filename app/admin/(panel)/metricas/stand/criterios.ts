// Textos legibles de un conjunto de criterios (chips de filtros y encabezado del
// detalle). Compartido por el tablero de un período y por el comparador.

import { DIAS_CORTOS, ETIQUETA_DURACION, type Criterios } from "@/lib/metricasStandDashboard";
import { fechaCorta, horaRango } from "./formato";

export function textosCriterios(c: Criterios): string[] {
  const out: string[] = [];
  if (c.duraciones?.length) out.push(`Duración: ${c.duraciones.map((d) => ETIQUETA_DURACION[d]).join(", ")}`);
  if (c.dias?.length) out.push(`Días: ${[...c.dias].sort().map((d) => DIAS_CORTOS[d]).join(", ")}`);
  if (c.horas?.length) out.push(`Venta: ${[...c.horas].sort((a, b) => a - b).map(horaRango).join(", ")}`);
  if (c.horasSubida?.length) out.push(`Subida: ${[...c.horasSubida].sort((a, b) => a - b).map(horaRango).join(", ")}`);
  if (c.tipo === "comerciales") out.push("Solo ventas comerciales");
  if (c.tipo === "cortesias") out.push("Solo cortesías");
  if (c.fecha) out.push(`Día ${fechaCorta(c.fecha)}`);
  if (c.fechaDesde && c.fechaHasta) out.push(`Del ${fechaCorta(c.fechaDesde)} al ${fechaCorta(c.fechaHasta)}`);
  if (c.grupo != null) out.push(c.grupo >= 4 ? "Grupos de 4 o más personas" : `Grupos de ${c.grupo} ${c.grupo === 1 ? "persona" : "personas"}`);
  if (c.medio) out.push(`Medio: ${c.medio === "GRATIS" ? "cortesía" : c.medio.toLowerCase()}`);
  if (c.conSubida === true) out.push("Con subida confirmada");
  if (c.conSubida === false) out.push("Sin subida registrada");
  if (c.esperaMin != null || c.esperaMax != null) {
    out.push(c.esperaMax != null ? `Espera de ${c.esperaMin ?? 0} a ${c.esperaMax} min` : `Espera ≥ ${c.esperaMin} min`);
  }
  if (c.id) out.push(`Operación ${c.id.startsWith("t:") ? "Turnero" : "Excel"} #${c.id.slice(2)}`);
  return out;
}
