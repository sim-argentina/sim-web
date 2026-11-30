import { cuerpoMutacion, entero, esObjeto, esUuid, json, leer, noEncontrado, responder, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { aPresupuesto, leerPresupuesto, rpc } from "@/lib/ventasAlquileresServer";
import { mensajeError } from "@/lib/ventasAlquileresB1";

// Ventas y alquileres · un presupuesto (B1). Solo admin.
// GET → el presupuesto con sus líneas copiadas.
// PUT { version, datos } → guardado completo por va_presupuesto_guardar (solo borrador o enviado).

type Contexto = { params: Promise<{ id: string }> };
const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);

export async function GET(_req: Request, { params }: Contexto) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const { id } = await params;
  if (!esUuid(id)) return noEncontrado(mensajeError("presupuesto_no_encontrado"));
  const r = await leer("va presupuesto GET", () => leerPresupuesto(id));
  if (!r.ok) return r.response;
  if (!r.valor) return noEncontrado(mensajeError("presupuesto_no_encontrado"));
  return json({ presupuesto: r.valor });
}

export async function PUT(req: Request, { params }: Contexto) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { id } = await params;
  if (!esUuid(id)) return noEncontrado(mensajeError("presupuesto_no_encontrado"));
  const { version, datos } = c.cuerpo;
  if (entero(version) === null || !esObjeto(datos)) return invalida();
  const r = await rpc<Record<string, unknown>>("va_presupuesto_guardar", { p_clave: null, p_id: id, p_version: version, p_datos: datos });
  return responder(r, "va presupuesto PUT", (v) => ({ presupuesto: aPresupuesto(v) }));
}
