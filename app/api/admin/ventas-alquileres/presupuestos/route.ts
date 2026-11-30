import { cuerpoMutacion, esObjeto, esUuid, json, leer, responder, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { aPresupuesto, listarPresupuestos, rpc, type FiltroPresupuestos } from "@/lib/ventasAlquileresServer";
import { ESTADOS_PRESUPUESTO, mensajeError, type EstadoPresupuesto } from "@/lib/ventasAlquileresB1";
import { esFechaValida } from "@/lib/ventasAlquileres";
import { hoyEnSim } from "@/lib/agenda";

// Ventas y alquileres · presupuestos (B1). Solo admin.
// GET ?estado=&desde=&hasta=&q=  → listado (por fecha del presupuesto, más nuevos primero).
// POST { clave, datos }          → alta por va_presupuesto_guardar (idempotente por clave).

const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);

export async function GET(req: Request) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const u = new URL(req.url).searchParams;
  const f: FiltroPresupuestos = {};
  const estado = u.get("estado");
  if (estado) {
    if (!ESTADOS_PRESUPUESTO.some((e) => e.valor === estado)) return invalida();
    f.estado = estado as EstadoPresupuesto;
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
  const r = await leer("va presupuestos GET", () => listarPresupuestos(f));
  if (!r.ok) return r.response;
  return json({ presupuestos: r.valor, hoy: hoyEnSim() });
}

export async function POST(req: Request) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { clave, datos } = c.cuerpo;
  if (!esUuid(clave) || !esObjeto(datos)) return invalida();
  const r = await rpc<Record<string, unknown>>("va_presupuesto_guardar", { p_clave: clave, p_id: null, p_version: null, p_datos: datos });
  return responder(r, "va presupuestos POST", (v) => ({ presupuesto: aPresupuesto(v), repetida: v.repetida === true }), 201);
}
