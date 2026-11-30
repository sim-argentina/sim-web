import { cuerpoMutacion, entero, esObjeto, esUuid, json, leer, noEncontrado, responderOperacion, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { leerOperacion, rpc } from "@/lib/ventasAlquileresServer";
import { mensajeError } from "@/lib/ventasAlquileresB1";
import { hoyEnSim } from "@/lib/agenda";

// Ventas y alquileres · una operación: evento de alquiler (B2) o venta (B3). Solo admin.
// GET → la operación con sus movimientos, los ajustes del importe acordado y sus cifras.
// PUT { version, datos } → editar por va_operacion_gestionar (solo en curso; bajar el
//   importe acordado exige motivo_ajuste).

type Contexto = { params: Promise<{ id: string }> };
const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);

export async function GET(_req: Request, { params }: Contexto) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const { id } = await params;
  if (!esUuid(id)) return noEncontrado(mensajeError("operacion_no_encontrada"));
  const r = await leer("va operacion GET", () => leerOperacion(id));
  if (!r.ok) return r.response;
  if (!r.valor) return noEncontrado(mensajeError("operacion_no_encontrada"));
  return json({ operacion: r.valor, hoy: hoyEnSim() });
}

export async function PUT(req: Request, { params }: Contexto) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { id } = await params;
  if (!esUuid(id)) return noEncontrado(mensajeError("operacion_no_encontrada"));
  const { version, datos } = c.cuerpo;
  if (entero(version) === null || !esObjeto(datos)) return invalida();
  const r = await rpc<Record<string, unknown>>("va_operacion_gestionar", { p_id: id, p_version: version, p_accion: "editar", p_datos: datos });
  return responderOperacion(r, "va operacion PUT", () => id);
}
