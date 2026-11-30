import { cuerpoMutacion, esObjeto, esUuid, filtroOperaciones, json, leer, responderOperacion, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { listarOperaciones, rpc } from "@/lib/ventasAlquileresServer";
import { mensajeError } from "@/lib/ventasAlquileresB1";
import { hoyEnSim } from "@/lib/agenda";

// Ventas y alquileres · eventos de alquiler (B2). Solo admin.
// GET ?estado=en_curso|finalizada|anulada&desde=&hasta=&q=
//   → listado por FECHA DEL EVENTO (más nuevos primero), cada uno con sus cifras. Sin estado,
//     los vigentes (en curso y finalizados); los anulados, solo pidiéndolos.
// POST { clave, datos } → alta por va_alquiler_crear (idempotente por clave).

const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);

export async function GET(req: Request) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const f = filtroOperaciones(req, "alquiler");
  if (!f.ok) return f.response;
  const r = await leer("va alquileres GET", () => listarOperaciones(f.filtro));
  if (!r.ok) return r.response;
  return json({ alquileres: r.valor, hoy: hoyEnSim() });
}

export async function POST(req: Request) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { clave, datos } = c.cuerpo;
  if (!esUuid(clave) || !esObjeto(datos)) return invalida();
  const r = await rpc<Record<string, unknown>>("va_alquiler_crear", { p_clave: clave, p_datos: datos });
  return responderOperacion(r, "va alquiler POST", (v) => v.id, 201);
}
