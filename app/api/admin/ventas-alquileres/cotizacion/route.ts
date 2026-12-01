import { cuerpoMutacion, json, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { cotizacionActual } from "@/lib/ventasAlquileresCotizacionServer";
import { mensajeError } from "@/lib/ventasAlquileresB1";
import { failResponse } from "@/lib/apiError";

// Ventas y alquileres · cotización del dólar blue VENTA (DolarHoy). Solo admin.
// GET → la vigente (caché de 5 minutos en la base) o, si DolarHoy falla, la última válida como
//       «anterior» con el problema; sin ninguna, «sin_cotizacion». Nunca un valor inventado.
// POST { accion: "actualizar" } → consulta nueva (salvo que la última tenga menos de 30 segundos).

async function responder(forzar: boolean) {
  try {
    return json(await cotizacionActual({ forzar }));
  } catch (error) {
    return failResponse(500, "No se pudo leer la cotización guardada.", { logContext: "va cotizacion", error });
  }
}

export async function GET() {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  return responder(false);
}

export async function POST(req: Request) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  if (c.cuerpo.accion !== "actualizar" || Object.keys(c.cuerpo).length !== 1) {
    return json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);
  }
  return responder(true);
}
