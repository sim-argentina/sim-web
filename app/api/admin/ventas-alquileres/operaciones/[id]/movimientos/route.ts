import { cuerpoMutacion, esObjeto, esUuid, json, noEncontrado, responderOperacion, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { rpc } from "@/lib/ventasAlquileresServer";
import { mensajeError } from "@/lib/ventasAlquileresB1";

// Ventas y alquileres · registrar un cobro o un costo en una operación (B2; también B3). Solo admin.
// POST { clave, datos: { tipo: "ingreso" | "costo", fecha, concepto, importe } }
//   → va_movimiento_registrar, idempotente por clave. Los cobros se registran también con la
//     operación finalizada; los costos, solo en curso (para eso se reabre).

type Contexto = { params: Promise<{ id: string }> };
const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);

export async function POST(req: Request, { params }: Contexto) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { id } = await params;
  if (!esUuid(id)) return noEncontrado(mensajeError("operacion_no_encontrada"));
  const { clave, datos } = c.cuerpo;
  if (!esUuid(clave) || !esObjeto(datos)) return invalida();
  const r = await rpc<Record<string, unknown>>("va_movimiento_registrar", { p_clave: clave, p_operacion: id, p_datos: datos });
  return responderOperacion(r, "va movimiento POST", () => id, 201);
}
