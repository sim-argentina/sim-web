import { NextResponse } from "next/server";
import { failResponse, logSecurityEvent } from "@/lib/apiError";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireStaffOrAdmin, requireAdmin } from "@/lib/adminGuards";
import { prepararEdicionTurnero } from "@/lib/turneroComercial";
import { modalidadDeFila } from "@/lib/minutosComerciales";
import { limpiarPagosTurnero, registrarComisionesPagos } from "@/lib/finanzasComisiones";
import { contextoComisiones } from "@/lib/comisionesCobroServidor";
import { hoyEnSim } from "@/lib/agenda";

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireStaffOrAdmin();
  if (!auth.ok) return auth.response;
  try {
    const { id } = await context.params;
    const body = await req.json();

    // (B8) La modalidad es la de la FILA y no cambia al editar: una v2 vuelve a
    // validar y recalcula sus turnos; una legacy se guarda como siempre.
    const { data: actual, error: errorLectura } = await supabaseAdmin
      .from("turnos_stand").select("modalidad, pagos_detalle").eq("id", id).maybeSingle();
    if (errorLectura) {
      return failResponse(500, "No se pudo completar la operación", { logContext: "turnos-stand/[id]", error: errorLectura });
    }
    if (!actual) return NextResponse.json({ error: "Turno no encontrado" }, { status: 404 });
    const edicion = prepararEdicionTurnero(body ?? {}, modalidadDeFila(actual.modalidad));
    if (!edicion.ok) return NextResponse.json({ error: edicion.error, codigo: edicion.codigo }, { status: edicion.status });

    // Del navegador solo se toman medio, monto y posnet. Un pago que ya estaba
    // (mismo medio, posnet y monto) conserva su comisión registrada; solo los
    // pagos nuevos o cambiados se calculan con la tasa vigente. Nada se duplica:
    // pagos_detalle se reemplaza entero, como siempre.
    // Bonificación con cupo (Getnet): la fecha comercial del turno decide la
    // vigencia y el mes; el cupo consumido se cuenta sin este mismo turno.
    const pagosLimpios = limpiarPagosTurnero(body.pagos_detalle || []);
    const fechaComercial = /^\d{4}-\d{2}-\d{2}$/.test(String(body.fecha ?? "")) ? String(body.fecha) : hoyEnSim();
    const comisiones = await contextoComisiones(pagosLimpios, fechaComercial, id);
    const pagosDetalle = registrarComisionesPagos(
      pagosLimpios,
      actual.pagos_detalle,
      comisiones.config,
      new Date().toISOString(),
      comisiones.opciones,
    );
    const totalPagos = pagosDetalle.reduce((acc, pago) => acc + pago.monto, 0);
    const posnets = pagosDetalle
      .map((pago) => pago.posnet_pago)
      .filter(Boolean)
      .join(" + ");

    const metodoPago =
      pagosDetalle.length > 1
        ? "mixto"
        : pagosDetalle[0]?.metodo_pago || body.metodo_pago || "qr";

    const total = totalPagos > 0 ? totalPagos : Number(body.total) || 0;

    const { data, error } = await supabaseAdmin
      .from("turnos_stand")
      .update({
        nombre: body.nombre,
        telefono: body.telefono,
        fecha: body.fecha,
        hora: body.hora,
        hora_estimada_subida: body.hora_estimada_subida || null,
        hora_subida: body.hora_subida || null,
        hora_bajada: body.hora_bajada || null,
        simuladores: body.simuladores || [],
        cantidad_simuladores: body.simuladores?.length || 0,
        cantidad_personas: edicion.campos.cantidad_personas,
        cantidad_minutos: edicion.campos.cantidad_minutos,
        cantidad_turnos: edicion.campos.cantidad_turnos,
        metodo_pago: metodoPago,
        turno_listo: Boolean(body.turno_listo),
        posnet_pago: posnets || body.posnet_pago || null,
        pagos_detalle: pagosDetalle,
        total,
        observaciones: body.observaciones,
      })
      .eq("id", id)
      .select()
      .single();

    if (error) {
      return failResponse(500, "No se pudo completar la operación", { logContext: "turnos-stand/[id]", error });
    }

    return NextResponse.json({ ok: true, turno: data });
  } catch {
    return NextResponse.json(
      { error: "Error actualizando turno" },
      { status: 500 },
    );
  }
}

// DELETE: eliminación física DEFINITIVA de un turno del Turnero SIM. SOLO admin.
// Los pagos viven en el JSON pagos_detalle de la propia fila. El único registro
// hijo es el vínculo de Interacciones (interaccion_turnos, ON DELETE CASCADE): se
// borra solo, la interacción vuelve a "pendiente" y queda el evento
// turno_eliminado con el ID y los datos mínimos del turno (sin nombre ni
// teléfono). Este borrado no cambia ni se bloquea por eso. Las métricas y
// resúmenes leen la tabla en vivo, por lo que el turno deja de contar apenas se
// elimina. El Turnero no conserva historial del turno borrado (es hard delete).
export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const turnoId = Number(id);
  if (!Number.isInteger(turnoId) || turnoId <= 0) {
    return NextResponse.json({ error: "Turno no encontrado" }, { status: 404 });
  }

  const { data, error } = await supabaseAdmin
    .from("turnos_stand")
    .delete()
    .eq("id", turnoId)
    .select("id")
    .maybeSingle();

  if (error) return failResponse(500, "No se pudo completar la operación", { logContext: "turnos-stand/[id] DELETE", error });
  if (!data) return NextResponse.json({ error: "Turno no encontrado" }, { status: 404 });
  logSecurityEvent("turno_stand_eliminado", { id: turnoId, role: auth.role });
  return NextResponse.json({ ok: true });
}
