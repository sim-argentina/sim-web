import { cuerpoMutacion, esObjeto, esUuid, json, noEncontrado, responderOperacion, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { rpc } from "@/lib/ventasAlquileresServer";
import { mensajeError } from "@/lib/ventasAlquileresB1";

// Ventas y alquileres · anular o corregir un cobro o un costo (B2; también B3). Solo admin.
// POST { accion: "anular", motivo } → va_movimiento_anular (repetir no falla).
// POST { accion: "corregir", clave, datos: { motivo, fecha, concepto, importe } }
//   → va_movimiento_corregir: anula el movimiento con su motivo y carga el reemplazo, todo o
//     nada; idempotente por clave. Un costo de una operación finalizada no se anula ni se
//     corrige: primero se reabre.
// Devuelve la operación completa.

type Contexto = { params: Promise<{ id: string }> };
const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);
const operacionDe = (v: Record<string, unknown>) => (esObjeto(v.operacion) ? v.operacion.id : null);

export async function POST(req: Request, { params }: Contexto) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { id } = await params;
  if (!esUuid(id)) return noEncontrado(mensajeError("movimiento_no_encontrado"));
  const { accion, motivo, clave, datos } = c.cuerpo;
  if (accion === "anular") {
    if (typeof motivo !== "string") return invalida();
    const r = await rpc<Record<string, unknown>>("va_movimiento_anular", { p_id: id, p_motivo: motivo });
    return responderOperacion(r, "va movimiento anular", operacionDe);
  }
  if (accion === "corregir") {
    if (!esUuid(clave) || !esObjeto(datos)) return invalida();
    const r = await rpc<Record<string, unknown>>("va_movimiento_corregir", { p_clave: clave, p_id: id, p_datos: datos });
    return responderOperacion(r, "va movimiento corregir", operacionDe, 201);
  }
  return invalida();
}
