// Ventas y alquileres · piezas HTTP de las rutas /api/admin/ventas-alquileres/*:
// solo administrador (requireAdmin valida la sesión firmada en el servidor), cuerpo
// de las mutaciones (origen propio, límite por IP, tamaño acotado) y respuestas sin
// caché ni detalles internos.

import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminGuards";
import { isAllowedOrigin, forbiddenOrigin } from "@/lib/originCheck";
import { rateLimit, clientIp, tooManyResponse } from "@/lib/rateLimit";
import { failResponse } from "@/lib/apiError";
import { UUID_RE, mensajeError } from "@/lib/ventasAlquileresB1";
import { leerOperacion, type FiltroOperaciones, type R } from "@/lib/ventasAlquileresServer";
import { esFiltroEstado } from "@/lib/ventasAlquileresOperaciones";
import { esFechaValida, type TipoOperacion } from "@/lib/ventasAlquileres";

export const SIN_CACHE = { "Cache-Control": "no-store, max-age=0" } as const;
type Fallo = { ok: false; response: NextResponse };

export function json(cuerpo: unknown, status = 200): NextResponse {
  return NextResponse.json(cuerpo, { status, headers: SIN_CACHE });
}

/** Solo admin: sin sesión 401, staff 403. Va primero en cada ruta. */
export async function soloAdmin(): Promise<{ ok: true } | Fallo> {
  const a = await requireAdmin();
  return a.ok ? { ok: true } : a;
}

/** Cuerpo JSON de una mutación: origen propio, límite por IP y tamaño acotado. */
export async function cuerpoMutacion(req: Request, maxBytes = 131_072): Promise<{ ok: true; cuerpo: Record<string, unknown> } | Fallo> {
  if (!isAllowedOrigin(req)) return { ok: false, response: forbiddenOrigin() };
  if (!(await rateLimit(`va-escritura:${clientIp(req)}`, 120, 60_000))) return { ok: false, response: tooManyResponse() };
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) return { ok: false, response: json({ error: "La solicitud es demasiado grande." }, 413) };
  const texto = await req.text().catch(() => "");
  if (texto.length > maxBytes) return { ok: false, response: json({ error: "La solicitud es demasiado grande." }, 413) };
  let cuerpo: unknown = null;
  try {
    cuerpo = JSON.parse(texto);
  } catch {
    cuerpo = null;
  }
  if (!cuerpo || typeof cuerpo !== "object" || Array.isArray(cuerpo)) return { ok: false, response: json({ error: "La solicitud no es válida." }, 400) };
  return { ok: true, cuerpo: cuerpo as Record<string, unknown> };
}

/** Respuesta de una RPC: error conocido con su código y mensaje; inesperado, 500 genérico (el detalle va al log). */
export function responder<T>(r: R<T>, contexto: string, ok: (v: T) => unknown, status = 200): NextResponse {
  if (r.ok) return json(ok(r.valor), status);
  if (r.e) return json({ error: r.e.error, codigo: r.e.codigo, ...(r.e.campo ? { campo: r.e.campo } : {}) }, r.e.status);
  return failResponse(500, "No se pudo completar la operación.", { logContext: `${contexto} ${r.causa ?? ""}` });
}

/** Lectura: si la base falla, 500 genérico (el detalle va al log). */
export async function leer<T>(contexto: string, f: () => Promise<T>): Promise<{ ok: true; valor: T } | Fallo> {
  try {
    return { ok: true, valor: await f() };
  } catch (error) {
    return { ok: false, response: failResponse(500, "No se pudieron cargar los datos.", { logContext: contexto, error }) };
  }
}

export const noEncontrado = (que = "No existe.") => json({ error: que }, 404);
export const esUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
export const entero = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
export const esObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Operaciones (B2/B3): si la escritura salió bien, devuelve la operación completa (con
 * movimientos, ajustes y cifras) leída de nuevo. Si esa lectura falla, 500: la pantalla lo
 * trata como incierto y, en las altas, reintenta con la misma clave.
 */
export async function responderOperacion(r: R<Record<string, unknown>>, contexto: string, idDe: (v: Record<string, unknown>) => unknown, status = 200): Promise<NextResponse> {
  if (!r.ok) return responder(r, contexto, () => null);
  const id = idDe(r.valor);
  if (!esUuid(id)) return failResponse(500, "No se pudo completar la operación.", { logContext: `${contexto}: respuesta sin id` });
  const op = await leer(`${contexto} (lectura)`, () => leerOperacion(id));
  if (!op.ok) return op.response;
  if (!op.valor) return noEncontrado(mensajeError("operacion_no_encontrada"));
  return json({ operacion: op.valor, repetida: r.valor.repetida === true }, status);
}

/**
 * Filtros del listado de operaciones (eventos en B2, ventas en B3): ?estado=en_curso|finalizada|anulada,
 * ?desde=&hasta= (fecha de la operación) y ?q= (hasta 100 caracteres). Si algo no es válido, 400.
 */
export function filtroOperaciones(req: Request, tipo: TipoOperacion): { ok: true; filtro: FiltroOperaciones } | Fallo {
  const invalida = { ok: false as const, response: json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400) };
  const u = new URL(req.url).searchParams;
  const f: FiltroOperaciones = { tipo };
  const estado = u.get("estado");
  if (estado) {
    if (!esFiltroEstado(estado)) return invalida;
    f.estado = estado;
  }
  for (const k of ["desde", "hasta"] as const) {
    const v = u.get(k);
    if (v) {
      if (!esFechaValida(v)) return invalida;
      f[k] = v;
    }
  }
  if (f.desde && f.hasta && f.desde > f.hasta) return invalida;
  const q = (u.get("q") ?? "").trim();
  if (q.length > 100) return invalida;
  if (q) f.q = q;
  return { ok: true, filtro: f };
}
