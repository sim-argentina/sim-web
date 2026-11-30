import { cuerpoMutacion, entero, esUuid, json, noEncontrado, responderOperacion, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { rpc } from "@/lib/ventasAlquileresServer";
import { mensajeError } from "@/lib/ventasAlquileresB1";
import { ACCIONES_OPERACION, type AccionOperacion } from "@/lib/ventasAlquileresOperaciones";

// Ventas y alquileres · estado de una operación (B2; también las ventas de B3). Solo admin.
// POST { accion: "finalizar" | "reabrir", version }
// POST { accion: "anular", version, motivo } (solo sin cobros ni costos vigentes)
// Finalizar no exige saldo cero: el pendiente se sigue viendo y cobrando.

type Contexto = { params: Promise<{ id: string }> };
const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);

export async function POST(req: Request, { params }: Contexto) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { id } = await params;
  if (!esUuid(id)) return noEncontrado(mensajeError("operacion_no_encontrada"));
  const { accion, version, motivo } = c.cuerpo;
  if (typeof accion !== "string" || !ACCIONES_OPERACION.includes(accion as AccionOperacion) || entero(version) === null) return invalida();
  if (accion === "anular" ? motivo !== undefined && typeof motivo !== "string" : motivo !== undefined) return invalida();
  const r = await rpc<Record<string, unknown>>("va_operacion_gestionar", {
    p_id: id, p_version: version, p_accion: accion, p_datos: accion === "anular" ? { motivo: motivo ?? null } : {},
  });
  return responderOperacion(r, `va operacion ${accion}`, () => id);
}
