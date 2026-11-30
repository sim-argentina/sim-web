// Ventas y alquileres · servidor: lecturas (service_role solo LEE las tablas va_*) y
// escrituras por las RPC de db/ventas-alquileres.sql. Convierte cada fila a centavos
// y cada error de la base a un estado HTTP con un mensaje comprensible.
// Solo lo importan las rutas /api/admin/ventas-alquileres/*, detrás de requireAdmin.
// No lee ni escribe ninguna tabla fuera de va_* (lo controla lib/ventasAlquileresB1.test.ts).

import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { aCentavos, type Centavos } from "@/lib/ventasAlquileres";
import {
  mensajeError, normalizar,
  type CatalogoDto, type CategoriaDto, type EstadoPresupuesto, type ItemDto, type OpcionDto, type PresupuestoDto, type PresupuestoFilaDto,
} from "@/lib/ventasAlquileresB1";

type Fila = Record<string, unknown>;
export type ErrorConocido = { status: number; codigo: string; error: string; campo?: string };
export type R<T> = { ok: true; valor: T } | { ok: false; e?: ErrorConocido; causa?: string };

// SQLSTATE de las RPC → estado HTTP (docs/ventas-alquileres/diseno.md, «Códigos de error»).
const ESTADO_POR_SQLSTATE: Record<string, number> = { "22023": 400, "22003": 400, P0002: 404, "40001": 409, "23505": 409, "55000": 409 };

/** Llama a una RPC y separa un error conocido (con código propio) de uno inesperado. */
export async function rpc<T = Fila>(fn: string, args: Record<string, unknown>): Promise<R<T>> {
  const { data, error } = await supabaseAdmin.rpc(fn, args);
  if (!error) return { ok: true, valor: data as T };
  const codigo = String(error.message ?? "");
  const status = ESTADO_POR_SQLSTATE[String(error.code ?? "")];
  if (status && /^[a-z_]+(:[a-z_0-9[\].]+)?$/.test(codigo)) {
    const campo = /^datos_invalidos:(.+)$/.exec(codigo)?.[1];
    return { ok: false, e: { status: codigo === "clave_reutilizada" ? 409 : status, codigo, error: mensajeError(codigo), ...(campo ? { campo } : {}) } };
  }
  return { ok: false, causa: `${fn}: ${error.code ?? "?"} ${codigo}`.slice(0, 300) };
}

const n = (v: unknown) => aCentavos(v as number | string | null);
const req = (v: unknown): Centavos => {
  const c = n(v);
  if (c === null) throw new Error("importe nulo inesperado");
  return c;
};
const bp = (v: unknown) => Math.round(Number(v) * 100);
const texto = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function aCategoria(f: Fila): CategoriaDto {
  return { id: String(f.id), nombre: String(f.nombre), orden: Number(f.orden), activa: Boolean(f.activa), version: Number(f.version) };
}
export function aOpcion(f: Fila): OpcionDto {
  return {
    id: String(f.id), categoriaId: String(f.categoria_id), nombre: String(f.nombre), costo: req(f.costo), orden: Number(f.orden),
    activa: Boolean(f.activa), costoActualizadoEn: String(f.costo_actualizado_en), version: Number(f.version),
  };
}
function aItem(f: Fila): ItemDto {
  return {
    id: String(f.id), orden: Number(f.orden), categoria: texto(f.categoria), opcionId: texto(f.opcion_id), descripcion: String(f.descripcion),
    cantidad: Number(f.cantidad), costoUnitario: req(f.costo_unitario),
  };
}
export function aPresupuesto(f: Fila): PresupuestoDto {
  const items = Array.isArray(f.items) ? (f.items as Fila[]).map(aItem).sort((a, b) => a.orden - b.orden) : [];
  return {
    id: String(f.id), referencia: String(f.referencia), cliente: texto(f.cliente), fecha: String(f.fecha), estado: f.estado as EstadoPresupuesto,
    margenBp: bp(f.margen_objetivo),
    traslado: { costo: req(f.traslado_costo), cobro: n(f.traslado_cobro) },
    instalacion: { costo: req(f.instalacion_costo), cobro: n(f.instalacion_cobro) },
    precioFinal: n(f.precio_final), notas: texto(f.notas), duplicadoDe: texto(f.duplicado_de),
    costoTotal: req(f.costo_total), precioObjetivo: req(f.precio_objetivo), precioTotal: req(f.precio_total),
    version: Number(f.version), creadoEn: String(f.creado_en), actualizadoEn: String(f.actualizado_en),
    enviadoEn: texto(f.enviado_en), descartadoEn: texto(f.descartado_en), items,
  };
}

/** Todas las filas de una consulta, de a 1000 (el tope de PostgREST), con orden total. */
async function todas(consulta: (desde: number, hasta: number) => PromiseLike<{ data: unknown[] | null; error: { message?: string } | null }>, que: string): Promise<Fila[]> {
  const out: Fila[] = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await consulta(desde, desde + 999);
    if (error) throw new Error(`${que}: ${error.message ?? "error"}`);
    out.push(...((data ?? []) as Fila[]));
    if (!data || data.length < 1000) return out;
  }
}

export async function leerCatalogo(): Promise<CatalogoDto> {
  const [categorias, opciones] = await Promise.all([
    todas((a, b) => supabaseAdmin.from("va_categorias").select("id, nombre, orden, activa, version").order("orden").order("nombre").order("id").range(a, b), "categorias"),
    todas((a, b) => supabaseAdmin.from("va_opciones").select("id, categoria_id, nombre, costo, orden, activa, costo_actualizado_en, version")
      .order("orden").order("nombre").order("id").range(a, b), "opciones"),
  ]);
  return { categorias: categorias.map(aCategoria), opciones: opciones.map(aOpcion) };
}

export type FiltroPresupuestos = { estado?: EstadoPresupuesto; desde?: string; hasta?: string; q?: string };

export async function listarPresupuestos(f: FiltroPresupuestos): Promise<PresupuestoFilaDto[]> {
  const filas = await todas((a, b) => {
    let q = supabaseAdmin.from("va_presupuestos")
      .select("id, referencia, cliente, fecha, estado, margen_objetivo, precio_final, costo_total, precio_objetivo, precio_total, version, creado_en, actualizado_en, enviado_en, descartado_en, va_presupuesto_items(count)");
    if (f.estado) q = q.eq("estado", f.estado);
    if (f.desde) q = q.gte("fecha", f.desde);
    if (f.hasta) q = q.lte("fecha", f.hasta);
    return q.order("fecha", { ascending: false }).order("creado_en", { ascending: false }).order("id").range(a, b);
  }, "presupuestos");
  // La búsqueda se hace acá (sin tildes ni mayúsculas) y no en el filtro de PostgREST, para no armar su sintaxis con texto del usuario.
  const buscado = f.q ? normalizar(f.q) : "";
  return filas
    .filter((r) => !buscado || normalizar(`${r.referencia} ${r.cliente ?? ""}`).includes(buscado))
    .map((r) => ({
      id: String(r.id), referencia: String(r.referencia), cliente: texto(r.cliente), fecha: String(r.fecha), estado: r.estado as EstadoPresupuesto,
      margenBp: bp(r.margen_objetivo), precioFinal: n(r.precio_final), costoTotal: req(r.costo_total), precioObjetivo: req(r.precio_objetivo),
      precioTotal: req(r.precio_total), version: Number(r.version), creadoEn: String(r.creado_en), actualizadoEn: String(r.actualizado_en),
      enviadoEn: texto(r.enviado_en), descartadoEn: texto(r.descartado_en),
      lineas: Number(((r.va_presupuesto_items as Array<{ count: number }> | null)?.[0]?.count) ?? 0),
    }));
}

export async function leerPresupuesto(id: string): Promise<PresupuestoDto | null> {
  const { data, error } = await supabaseAdmin.from("va_presupuestos")
    .select("*, items:va_presupuesto_items(id, orden, categoria, opcion_id, descripcion, cantidad, costo_unitario)").eq("id", id).maybeSingle();
  if (error) throw new Error(`presupuesto: ${error.message}`);
  return data ? aPresupuesto(data as Fila) : null;
}
