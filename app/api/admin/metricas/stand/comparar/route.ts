import { NextResponse } from "next/server";
import { requireStaffOrAdmin } from "@/lib/adminGuards";
import { failResponse } from "@/lib/apiError";
import { compararPeriodos } from "@/lib/metricasStandServer";

// GET /api/admin/metricas/stand/comparar — comparación personalizada de 2 o 3
// períodos (pa, pb, pc; avance=1) con los filtros del tablero. Devuelve cada
// período ya agregado (totales, días, desgloses y serie diaria con su estado de
// cobertura), no las operaciones. La referencia y el modo de lectura (total o
// por día) se resuelven en el navegador sin volver a consultar. Staff y admin.
// Solo lectura.

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await requireStaffOrAdmin();
  if (!auth.ok) return auth.response;
  try {
    const r = await compararPeriodos(new URL(req.url).searchParams, new Date());
    if (!r.ok) {
      const errores = typeof r.errores === "string" ? [{ id: null, mensaje: r.errores }] : r.errores;
      return NextResponse.json({ error: errores.map((e) => e.mensaje).join(" "), errores }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json(r.datos, {
      headers: {
        "Cache-Control": "no-store",
        "Server-Timing": `lectura;dur=${r.tiempos.lecturaMs}, calculo;dur=${r.tiempos.calculoMs}`,
      },
    });
  } catch (error) {
    return failResponse(500, "No se pudo calcular la comparación del Stand", { logContext: "metricas-stand-comparar", error });
  }
}
