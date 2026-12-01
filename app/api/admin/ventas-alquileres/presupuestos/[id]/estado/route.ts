import { cuerpoMutacion, entero, esUuid, json, noEncontrado, responder, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { aPresupuesto, rpc } from "@/lib/ventasAlquileresServer";
import { ACCIONES_ESTADO, mensajeError, type AccionEstado } from "@/lib/ventasAlquileresB1";

// Ventas y alquileres · cambio de estado de un presupuesto (B1). Solo admin.
// POST { accion, version } para enviar, volver_borrador, descartar o reabrir;
// POST { accion: "duplicar", clave } devuelve el presupuesto NUEVO (idempotente por clave).
// Registrar la venta no está acá: tiene su propia ruta, presupuestos/[id]/venta.

type Contexto = { params: Promise<{ id: string }> };
const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);

export async function POST(req: Request, { params }: Contexto) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { id } = await params;
  if (!esUuid(id)) return noEncontrado(mensajeError("presupuesto_no_encontrado"));
  const { accion, version, clave } = c.cuerpo;
  if (typeof accion !== "string" || !ACCIONES_ESTADO.includes(accion as AccionEstado)) return invalida();
  const duplicar = accion === "duplicar";
  if (duplicar ? !esUuid(clave) : entero(version) === null) return invalida();
  const r = await rpc<Record<string, unknown>>("va_presupuesto_estado", {
    p_id: id, p_version: duplicar ? null : version, p_accion: accion, p_clave: duplicar ? clave : null,
  });
  return responder(r, `va presupuesto ${accion}`, (v) => ({ presupuesto: aPresupuesto(v), repetida: v.repetida === true }), duplicar ? 201 : 200);
}
