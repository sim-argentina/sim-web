import { filtroOperaciones, json, leer, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { listarOperaciones } from "@/lib/ventasAlquileresServer";
import { hoyEnSim } from "@/lib/agenda";

// Ventas y alquileres · ventas de simuladores (B3). Solo admin.
// GET ?estado=en_curso|finalizada|anulada&desde=&hasta=&q=
//   → listado por FECHA DE VENTA (más nuevas primero), cada una con sus cifras y las copias de su
//     presupuesto. Sin estado, las vigentes; las anuladas, solo pidiéndolas. Un presupuesto sin
//     venta no aparece acá. La venta se registra desde su presupuesto: presupuestos/[id]/venta.

export async function GET(req: Request) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const f = filtroOperaciones(req, "venta");
  if (!f.ok) return f.response;
  const r = await leer("va ventas GET", () => listarOperaciones(f.filtro));
  if (!r.ok) return r.response;
  return json({ ventas: r.valor, hoy: hoyEnSim() });
}
