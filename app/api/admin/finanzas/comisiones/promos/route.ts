import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin } from "@/lib/adminGuards";
import { failResponse } from "@/lib/apiError";
import { registrarFinLog } from "@/lib/finanzas";
import { mapProcesador } from "@/lib/finanzasComisiones";

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

function fechaValida(s: string): boolean {
  if (!FECHA.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Vigencia y cupo de una bonificación de procesador (hoy: Getnet "Pago
// Inmediato"). Solo admin. Vale para los cobros que se registren desde el
// cambio: los ya registrados conservan su comisión.
//
// PATCH { procesador, desde?: "YYYY-MM-DD" | null, hasta?: "YYYY-MM-DD", tope_mensual?: number, activa?: boolean }
//
// La regla de la venta que cruza el cupo (regla_frontera) NO se cambia desde
// acá: es una decisión pendiente de confirmar con el procesador.
export async function PATCH(req: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const body = await req.json();
    const procesador = mapProcesador(String(body?.procesador ?? ""));
    if (!procesador) return NextResponse.json({ error: "Procesador inválido" }, { status: 400 });

    const { data: actual, error: errLectura } = await supabaseAdmin
      .from("fin_promos_procesador").select("id, desde, hasta").eq("procesador", procesador).maybeSingle();
    if (errLectura) return failResponse(500, "Error leyendo la bonificación", { logContext: "finanzas promos PATCH", error: errLectura });
    if (!actual) return NextResponse.json({ error: "Bonificación no encontrada" }, { status: 404 });

    const updates: Record<string, unknown> = {};
    if (body.desde !== undefined) {
      if (body.desde !== null && !fechaValida(String(body.desde))) return NextResponse.json({ error: "Fecha de inicio inválida" }, { status: 400 });
      updates.desde = body.desde;
    }
    if (body.hasta !== undefined) {
      if (!fechaValida(String(body.hasta))) return NextResponse.json({ error: "Fecha de fin inválida" }, { status: 400 });
      updates.hasta = body.hasta;
    }
    if (body.tope_mensual !== undefined) {
      const t = Number(body.tope_mensual);
      if (!Number.isFinite(t) || t <= 0 || t > 1_000_000_000) return NextResponse.json({ error: "Cupo mensual inválido" }, { status: 400 });
      updates.tope_mensual = Math.round(t * 100) / 100;
    }
    if (typeof body.activa === "boolean") updates.activa = body.activa;
    if (Object.keys(updates).length === 0) return NextResponse.json({ error: "Nada para cambiar" }, { status: 400 });

    const desde = (updates.desde !== undefined ? updates.desde : actual.desde) as string | null;
    const hasta = String(updates.hasta ?? actual.hasta);
    if (desde && desde > hasta) return NextResponse.json({ error: "La fecha de inicio es posterior a la de fin" }, { status: 400 });

    updates.updated_at = new Date().toISOString();
    const { error } = await supabaseAdmin.from("fin_promos_procesador").update(updates).eq("id", actual.id);
    if (error) return failResponse(500, "No se pudo actualizar la bonificación", { logContext: "finanzas promos PATCH", error });

    await registrarFinLog("editar_promo_procesador", "fin_promos_procesador", actual.id, updates, auth.role);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
