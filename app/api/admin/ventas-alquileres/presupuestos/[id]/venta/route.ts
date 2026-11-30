import { cuerpoMutacion, entero, esObjeto, esUuid, json, noEncontrado, responderOperacion, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { rpc } from "@/lib/ventasAlquileresServer";
import { mensajeError } from "@/lib/ventasAlquileresB1";

// Ventas y alquileres · registrar la venta de un presupuesto (B3). Solo admin.
// POST { clave, version, datos: { fecha, importe_acordado, notas?, ingresos?: [...], costos?: [...] } }
//   → va_venta_registrar, en UNA transacción: la venta (con las copias del presupuesto: costos
//     estimados, precio objetivo, precio final y margen objetivo), sus cobros y costos iniciales y
//     el presupuesto en «vendido». Si algo falla, no queda nada.
//   · Idempotente por clave: un doble toque o un reintento devuelve la misma venta (repetida).
//   · Lleva la versión del presupuesto: si otra pestaña lo cambió antes, 409.
//   · Dos conversiones a la vez: la base las ordena (bloqueo del presupuesto) y la segunda recibe
//     presupuesto_no_vendible; además hay una sola venta vigente por presupuesto (índice único).

type Contexto = { params: Promise<{ id: string }> };
const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);

export async function POST(req: Request, { params }: Contexto) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { id } = await params;
  if (!esUuid(id)) return noEncontrado(mensajeError("presupuesto_no_encontrado"));
  const { clave, version, datos } = c.cuerpo;
  if (!esUuid(clave) || entero(version) === null || !esObjeto(datos) || "finalizar" in datos) return invalida();
  const r = await rpc<Record<string, unknown>>("va_venta_registrar", { p_clave: clave, p_presupuesto: id, p_version: version, p_datos: datos });
  return responderOperacion(r, "va venta POST", (v) => v.id, 201);
}
