// Ventas y alquileres · servidor: lecturas (service_role solo LEE las tablas va_*) y
// escrituras por las RPC de db/ventas-alquileres.sql. Convierte cada fila a centavos
// y cada error de la base a un estado HTTP con un mensaje comprensible.
// Solo lo importan las rutas /api/admin/ventas-alquileres/*, detrás de requireAdmin.
// No lee ni escribe ninguna tabla fuera de va_* (lo controla lib/ventasAlquileresB1.test.ts).

import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { aCentavos, type Centavos, type EstadoOperacion, type Moneda, type TipoMovimiento, type TipoOperacion } from "@/lib/ventasAlquileres";
import { aCotizacion } from "@/lib/ventasAlquileresCotizacionServer";
import {
  mensajeError, normalizar,
  type CatalogoDto, type CategoriaDto, type EstadoPresupuesto, type ItemDto, type OpcionDto, type PresupuestoDto, type PresupuestoFilaDto,
} from "@/lib/ventasAlquileresB1";
import { cifrasDe, type AjusteDto, type FiltroEstado, type MovimientoDto, type OperacionDto, type OperacionFilaDto, type VentaRefDto } from "@/lib/ventasAlquileresOperaciones";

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
    id: String(f.id), categoriaId: String(f.categoria_id), nombre: String(f.nombre),
    moneda: (f.moneda ?? "ARS") as Moneda, importeBase: req(f.importe_base ?? f.costo), ivaCompra: Boolean(f.iva_compra), costo: req(f.costo), orden: Number(f.orden),
    activa: Boolean(f.activa), costoActualizadoEn: String(f.costo_actualizado_en), version: Number(f.version),
  };
}
function aItem(f: Fila): ItemDto {
  return {
    id: String(f.id), orden: Number(f.orden), categoria: texto(f.categoria), opcionId: texto(f.opcion_id), descripcion: String(f.descripcion),
    cantidad: Number(f.cantidad), moneda: (f.moneda ?? "ARS") as Moneda, importeBase: req(f.importe_base ?? f.costo_unitario), ivaCompra: Boolean(f.iva_compra),
    costoUnitario: req(f.costo_unitario),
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
    costoTotal: req(f.costo_total), precioObjetivo: req(f.precio_objetivo), precioTotal: req(f.precio_total), ivaCompraTotal: req(f.iva_compra_total ?? 0),
    ivaVenta: Boolean(f.iva_venta), ivaVentaImporte: req(f.iva_venta_importe ?? 0), totalCliente: req(f.total_cliente ?? f.precio_total),
    cotizacion: f.cotizacion && typeof f.cotizacion === "object" ? aCotizacion(f.cotizacion as Fila) : null, cotizacionAnterior: Boolean(f.cotizacion_anterior),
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
    todas((a, b) => supabaseAdmin.from("va_opciones").select("id, categoria_id, nombre, moneda, importe_base, iva_compra, costo, orden, activa, costo_actualizado_en, version")
      .order("orden").order("nombre").order("id").range(a, b), "opciones"),
  ]);
  return { categorias: categorias.map(aCategoria), opciones: opciones.map(aOpcion) };
}

export type FiltroPresupuestos = { estado?: EstadoPresupuesto; desde?: string; hasta?: string; q?: string };

export async function listarPresupuestos(f: FiltroPresupuestos): Promise<PresupuestoFilaDto[]> {
  const filas = await todas((a, b) => {
    let q = supabaseAdmin.from("va_presupuestos")
      .select("id, referencia, cliente, fecha, estado, margen_objetivo, precio_final, costo_total, precio_objetivo, precio_total, iva_venta, iva_venta_importe, total_cliente, version, creado_en, actualizado_en, enviado_en, descartado_en, lineas:va_presupuesto_items(moneda)");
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
      precioTotal: req(r.precio_total), ivaVenta: Boolean(r.iva_venta), ivaVentaImporte: req(r.iva_venta_importe), totalCliente: req(r.total_cliente),
      version: Number(r.version), creadoEn: String(r.creado_en), actualizadoEn: String(r.actualizado_en),
      enviadoEn: texto(r.enviado_en), descartadoEn: texto(r.descartado_en),
      lineas: ((r.lineas as Array<{ moneda: string }> | null) ?? []).length,
      enDolares: ((r.lineas as Array<{ moneda: string }> | null) ?? []).some((l) => l.moneda === "USD"),
    }));
}

export async function leerPresupuesto(id: string): Promise<PresupuestoDto | null> {
  const { data, error } = await supabaseAdmin.from("va_presupuestos")
    .select("*, items:va_presupuesto_items(id, orden, categoria, opcion_id, descripcion, cantidad, costo_unitario, moneda, importe_base, iva_compra), cotizacion:va_cotizaciones(*)")
    .eq("id", id).maybeSingle();
  if (error) throw new Error(`presupuesto: ${error.message}`);
  if (!data) return null;
  // Sus ventas (la vigente y las anuladas), solo para enlazarlas desde el editor.
  const v = await supabaseAdmin.from("va_operaciones").select("id, fecha, importe_acordado, anulada_en, creado_en")
    .eq("presupuesto_id", id).eq("tipo", "venta").order("creado_en", { ascending: false }).order("id");
  if (v.error) throw new Error(`ventas del presupuesto: ${v.error.message}`);
  const ventas: VentaRefDto[] = ((v.data ?? []) as Fila[]).map((f) => ({
    id: String(f.id), fecha: String(f.fecha), importeAcordado: req(f.importe_acordado), anulada: f.anulada_en !== null,
  }));
  return { ...aPresupuesto(data as Fila), ventas };
}

// ── Operaciones: eventos de alquiler (B2) y ventas (B3) ─────────────────────
// Las cifras se calculan acá con cifrasOperacion (la misma definición que
// va_operacion_cifras; la integración compara las dos). clave no se lee nunca.
const COLUMNAS_OPERACION =
  "id, tipo, nombre, cliente, fecha, importe_acordado, costo_estimado, presupuesto_id, precio_objetivo, precio_final, margen_objetivo, lugar, simuladores, estado, finalizada_en, anulada_en, anulada_motivo, version, creado_en, actualizado_en, iva_venta, iva_venta_importe, total_cliente, iva_compra_estimado, cotizacion_id, cotizacion_usd";
const COLUMNAS_MOVIMIENTO = "id, operacion_id, tipo, fecha, concepto, importe, anulado_en, anulado_motivo, reemplaza_id, creado_en";

export function aMovimiento(f: Fila): MovimientoDto {
  return {
    id: String(f.id), operacionId: String(f.operacion_id), tipo: f.tipo as TipoMovimiento, fecha: String(f.fecha), concepto: String(f.concepto),
    importe: req(f.importe), anuladoEn: texto(f.anulado_en), anuladoMotivo: texto(f.anulado_motivo), reemplazaId: texto(f.reemplaza_id),
    creadoEn: String(f.creado_en),
  };
}
function aAjuste(f: Fila): AjusteDto {
  return { id: String(f.id), anterior: req(f.importe_anterior), nuevo: req(f.importe_nuevo), motivo: texto(f.motivo), creadoEn: String(f.creado_en) };
}
const porCreacion = <T extends { creadoEn: string; id: string }>(a: T, b: T) => a.creadoEn.localeCompare(b.creadoEn) || a.id.localeCompare(b.id);

function aOperacionBase(f: Fila, movimientos: MovimientoDto[]) {
  const base = {
    id: String(f.id), tipo: f.tipo as TipoOperacion, nombre: String(f.nombre), cliente: texto(f.cliente), fecha: String(f.fecha),
    importeAcordado: req(f.importe_acordado), ivaVenta: Boolean(f.iva_venta), costoEstimado: n(f.costo_estimado), presupuestoId: texto(f.presupuesto_id),
    ivaCompraEstimado: req(f.iva_compra_estimado ?? 0), cotizacionUsd: n(f.cotizacion_usd),
    precioObjetivo: n(f.precio_objetivo), precioFinal: n(f.precio_final),
    margenObjetivoBp: f.margen_objetivo === null || f.margen_objetivo === undefined ? null : bp(f.margen_objetivo), lugar: texto(f.lugar), simuladores: f.simuladores === null || f.simuladores === undefined ? null : Number(f.simuladores),
    estado: f.estado as EstadoOperacion, finalizadaEn: texto(f.finalizada_en), anuladaEn: texto(f.anulada_en), anuladaMotivo: texto(f.anulada_motivo),
    version: Number(f.version), creadoEn: String(f.creado_en), actualizadoEn: String(f.actualizado_en),
  };
  return { ...base, cifras: cifrasDe(base, movimientos) };
}

export type FiltroOperaciones = { tipo: TipoOperacion; estado?: FiltroEstado; desde?: string; hasta?: string; q?: string };

/** Listado por fecha de la operación (venta: de venta; alquiler: del evento), más nuevas primero. */
export async function listarOperaciones(f: FiltroOperaciones): Promise<OperacionFilaDto[]> {
  const filas = await todas((a, b) => {
    let q = supabaseAdmin.from("va_operaciones").select(`${COLUMNAS_OPERACION}, movimientos:va_movimientos(tipo, importe, anulado_en)`).eq("tipo", f.tipo);
    if (f.estado === "anulada") q = q.not("anulada_en", "is", null);
    else {
      q = q.is("anulada_en", null);
      if (f.estado) q = q.eq("estado", f.estado);
    }
    if (f.desde) q = q.gte("fecha", f.desde);
    if (f.hasta) q = q.lte("fecha", f.hasta);
    return q.order("fecha", { ascending: false }).order("creado_en", { ascending: false }).order("id").range(a, b);
  }, "operaciones");
  // Igual que en presupuestos: la búsqueda se resuelve acá, sin armar sintaxis de PostgREST con texto del usuario.
  const buscado = f.q ? normalizar(f.q) : "";
  return filas
    .filter((r) => !buscado || normalizar(`${r.nombre} ${r.cliente ?? ""} ${r.lugar ?? ""}`).includes(buscado))
    .map((r) => {
      const movs = ((r.movimientos as Fila[] | null) ?? []).map((m) => ({ tipo: m.tipo as TipoMovimiento, importe: req(m.importe), anuladoEn: texto(m.anulado_en) }));
      return { ...aOperacionBase(r, movs as MovimientoDto[]), movimientosVigentes: movs.filter((m) => m.anuladoEn === null).length };
    });
}

/** La operación con sus movimientos (más viejos primero) y los ajustes del importe acordado. */
export async function leerOperacion(id: string): Promise<OperacionDto | null> {
  const { data, error } = await supabaseAdmin.from("va_operaciones")
    .select(`${COLUMNAS_OPERACION}, notas, movimientos:va_movimientos(${COLUMNAS_MOVIMIENTO}), ajustes:va_importe_ajustes(id, importe_anterior, importe_nuevo, motivo, creado_en), cotizacion:va_cotizaciones(*)`)
    .eq("id", id).maybeSingle();
  if (error) throw new Error(`operacion: ${error.message}`);
  if (!data) return null;
  const f = data as Fila;
  const movimientos = ((f.movimientos as Fila[] | null) ?? []).map(aMovimiento).sort((a, b) => a.fecha.localeCompare(b.fecha) || porCreacion(a, b));
  const ajustes = ((f.ajustes as Fila[] | null) ?? []).map(aAjuste).sort(porCreacion);
  const cotizacion = f.cotizacion && typeof f.cotizacion === "object" ? aCotizacion(f.cotizacion as Fila) : null;
  return { ...aOperacionBase(f, movimientos), notas: texto(f.notas), movimientos, ajustes, cotizacion };
}
