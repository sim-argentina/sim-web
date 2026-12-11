import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { configPorClave, type ComisionConfig } from "@/lib/finanzasComisiones";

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
      .select("procesador, metodo_pago, porcentaje_base, aplica_iva, iva_porcentaje, activa")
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
