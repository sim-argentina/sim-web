import { cuerpoMutacion, esObjeto, esUuid, json, leer, responderOperacion, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { listarOperaciones, rpc, type FiltroOperaciones } from "@/lib/ventasAlquileresServer";
import { mensajeError } from "@/lib/ventasAlquileresB1";
import { esFiltroEstado } from "@/lib/ventasAlquileresOperaciones";
import { esFechaValida } from "@/lib/ventasAlquileres";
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
  const u = new URL(req.url).searchParams;
  const f: FiltroOperaciones = { tipo: "alquiler" };
  const estado = u.get("estado");
  if (estado) {
    if (!esFiltroEstado(estado)) return invalida();
    f.estado = estado;
  }
  for (const k of ["desde", "hasta"] as const) {
    const v = u.get(k);
    if (v) {
      if (!esFechaValida(v)) return invalida();
      f[k] = v;
    }
  }
  if (f.desde && f.hasta && f.desde > f.hasta) return invalida();
  const q = (u.get("q") ?? "").trim();
  if (q.length > 100) return invalida();
  if (q) f.q = q;
  const r = await leer("va alquileres GET", () => listarOperaciones(f));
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
