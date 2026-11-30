import { cuerpoMutacion, entero, esObjeto, esUuid, json, leer, responder, soloAdmin } from "@/lib/ventasAlquileresHttp";
import { leerCatalogo, rpc } from "@/lib/ventasAlquileresServer";
import { mensajeError, type CatalogoDto } from "@/lib/ventasAlquileresB1";

// Ventas y alquileres · catálogo (B1). Solo admin.
// GET: categorías y opciones (también las desactivadas; la pantalla decide qué mostrar).
// POST: { accion, id?, version?, datos? } por va_catalogo_gestionar, o
//       { accion: "mover", tipo, id, version, direccion } para ordenar.
// Cada respuesta trae el catálogo completo actualizado.

const ACCIONES = [
  "crear_categoria", "editar_categoria", "desactivar_categoria", "reactivar_categoria",
  "crear_opcion", "editar_opcion", "desactivar_opcion", "reactivar_opcion",
] as const;
const invalida = () => json({ error: mensajeError("datos_invalidos:datos"), codigo: "datos_invalidos:datos" }, 400);

export async function GET() {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const r = await leer("va catalogo GET", leerCatalogo);
  if (!r.ok) return r.response;
  return json(r.valor);
}

export async function POST(req: Request) {
  const a = await soloAdmin();
  if (!a.ok) return a.response;
  const c = await cuerpoMutacion(req);
  if (!c.ok) return c.response;
  const { accion, id, version, datos } = c.cuerpo;
  if (accion === "mover") return mover(c.cuerpo);
  if (typeof accion !== "string" || !(ACCIONES as readonly string[]).includes(accion)) return invalida();
  const crear = accion.startsWith("crear_");
  if (!crear && (!esUuid(id) || entero(version) === null)) return invalida();
  if (datos !== undefined && !esObjeto(datos)) return invalida();
  const r = await rpc("va_catalogo_gestionar", { p_accion: accion, p_id: crear ? null : id, p_version: crear ? null : version, p_datos: datos ?? {} });
  if (!r.ok) return responder(r, `va catalogo ${accion}`, () => null);
  return conCatalogo(crear ? 201 : 200, (r.valor as { id?: string }).id ?? null);
}

async function conCatalogo(status: number, id: string | null) {
  const cat = await leer("va catalogo releer", leerCatalogo);
  if (!cat.ok) return cat.response;
  return json({ id, catalogo: cat.valor }, status);
}

// Ordenar: mueve un lugar dentro de su lista (categorías, u opciones de su categoría) y
// renumera de a 10 solo lo que cambió. Son varias llamadas a la RPC, cada una con su versión.
async function mover(cuerpo: Record<string, unknown>) {
  const { tipo, id, version, direccion } = cuerpo;
  if ((tipo !== "categoria" && tipo !== "opcion") || !esUuid(id) || entero(version) === null || (direccion !== "arriba" && direccion !== "abajo")) {
    return invalida();
  }
  const leido = await leer("va catalogo mover", leerCatalogo);
  if (!leido.ok) return leido.response;
  const cat: CatalogoDto = leido.valor;
  // Se ordena entre las del mismo estado (activas con activas): así una desactivada, que la
  // pantalla oculta, nunca "absorbe" el movimiento.
  const todas: Array<{ id: string; orden: number; version: number; activa: boolean; grupo: string }> = tipo === "categoria"
    ? cat.categorias.map((x) => ({ ...x, grupo: "" }))
    : cat.opciones.map((x) => ({ ...x, grupo: x.categoriaId }));
  const movida = todas.find((x) => x.id === id);
  const lista = movida ? todas.filter((x) => x.grupo === movida.grupo && x.activa === movida.activa) : [];
  const i = lista.findIndex((x) => x.id === id);
  if (i < 0) return json({ error: mensajeError(`${tipo}_no_encontrada`), codigo: `${tipo}_no_encontrada` }, 404);
  if (lista[i].version !== version) return json({ error: mensajeError("version_desactualizada"), codigo: "version_desactualizada" }, 409);
  const j = direccion === "arriba" ? i - 1 : i + 1;
  if (j < 0 || j >= lista.length) return json({ id, catalogo: cat });
  const nueva = [...lista];
  [nueva[i], nueva[j]] = [nueva[j], nueva[i]];
  for (const [k, x] of nueva.entries()) {
    const orden = Math.min(k * 10, 9999);
    if (x.orden === orden) continue;
    const r = await rpc("va_catalogo_gestionar", { p_accion: tipo === "categoria" ? "editar_categoria" : "editar_opcion", p_id: x.id, p_version: x.version, p_datos: { orden } });
    if (!r.ok) return responder(r, "va catalogo mover", () => null);
  }
  return conCatalogo(200, id);
}
