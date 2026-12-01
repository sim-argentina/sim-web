// Ventas y alquileres · B1 — piezas puras que comparten el servidor y las pantallas:
// formas de los datos (DTO), estados del presupuesto y qué se puede hacer en cada
// uno, mensajes comprensibles para cada código de error de la base y la conversión
// entre centavos y lo que se escribe en un campo. Sin base ni red.
// Definiciones: docs/ventas-alquileres/diseno.md.

import { MARGEN_INICIAL_BP, formatoPesos, type Centavos, type Moneda } from "@/lib/ventasAlquileres";
import type { CotizacionDto } from "@/lib/ventasAlquileresCotizacion";

// ── Formas de los datos (lo que devuelven las APIs, importes en centavos) ──
export type CategoriaDto = { id: string; nombre: string; orden: number; activa: boolean; version: number };
export type OpcionDto = {
  id: string; categoriaId: string; nombre: string;
  /** Moneda, importe base (sin el IVA agregado) y si se agrega el 21 % de IVA de compra. */
  moneda: Moneda; importeBase: Centavos; ivaCompra: boolean;
  /** Costo EN LA MONEDA de la opción: la base o base × 1,21. Las de dólares se pasan a pesos al presupuestar. */
  costo: Centavos;
  orden: number; activa: boolean;
  /** Cuándo cambió el precio del producto (no la cotización del dólar). */
  costoActualizadoEn: string; version: number;
};
export type CatalogoDto = { categorias: CategoriaDto[]; opciones: OpcionDto[] };

export type EstadoPresupuesto = "borrador" | "enviado" | "vendido" | "descartado";
export type ItemDto = {
  id: string; orden: number; categoria: string | null; opcionId: string | null; descripcion: string; cantidad: number;
  /** Copia en su moneda (no cambia aunque cambie el catálogo). */
  moneda: Moneda; importeBase: Centavos; ivaCompra: boolean;
  /** Costo unitario en PESOS con su IVA de compra (las de dólares, con la cotización del presupuesto). */
  costoUnitario: Centavos;
};
export type PresupuestoDto = {
  id: string; referencia: string; cliente: string | null; fecha: string; estado: EstadoPresupuesto; margenBp: number;
  traslado: { costo: Centavos; cobro: Centavos | null }; instalacion: { costo: Centavos; cobro: Centavos | null };
  /** Precio final SIN IVA (negociación, redondeo o ajuste). */
  precioFinal: Centavos | null; notas: string | null; duplicadoDe: string | null;
  /** costoTotal incluye el IVA de compra (ivaCompraTotal es esa parte). precioTotal es el precio de venta SIN IVA. */
  costoTotal: Centavos; precioObjetivo: Centavos; precioTotal: Centavos; ivaCompraTotal: Centavos;
  /** «Agregar IVA a la venta», su importe y el total al cliente. */
  ivaVenta: boolean; ivaVentaImporte: Centavos; totalCliente: Centavos;
  /** La cotización común de las líneas en dólares (null si nunca tuvo); «anterior» si se usó la última válida con confirmación. */
  cotizacion: CotizacionDto | null; cotizacionAnterior: boolean;
  version: number; creadoEn: string; actualizadoEn: string; enviadoEn: string | null; descartadoEn: string | null;
  items: ItemDto[];
  /** Solo en la lectura de un presupuesto (GET): sus ventas, la vigente y las anuladas (B3). */
  ventas?: Array<{ id: string; fecha: string; importeAcordado: Centavos; anulada: boolean }>;
};
export type PresupuestoFilaDto = Omit<PresupuestoDto, "items" | "traslado" | "instalacion" | "notas" | "duplicadoDe" | "precioFinal" | "margenBp" | "cotizacion" | "cotizacionAnterior" | "ivaCompraTotal"> & {
  margenBp: number; precioFinal: Centavos | null; lineas: number; enDolares: boolean;
};

/**
 * Las opciones elegidas del catálogo como líneas nuevas del presupuesto: en el orden del catálogo
 * (categoría y opción), una sola vez cada una (un doble toque no duplica), cantidad 1 y COPIANDO
 * nombre, categoría, moneda, base e IVA. Lo que ya no existe o está desactivado se ignora.
 */
export function lineasDesdeCatalogo(cat: CatalogoDto, elegidas: Iterable<string>) {
  const ids = new Set(elegidas);
  const out: Array<{ categoria: string; opcionId: string; descripcion: string; cantidad: 1; moneda: Moneda; importeBase: Centavos; ivaCompra: boolean }> = [];
  for (const c of cat.categorias) {
    if (!c.activa) continue;
    for (const o of cat.opciones) {
      if (o.categoriaId !== c.id || !o.activa || !ids.has(o.id)) continue;
      out.push({ categoria: c.nombre, opcionId: o.id, descripcion: o.nombre, cantidad: 1, moneda: o.moneda, importeBase: o.importeBase, ivaCompra: o.ivaCompra });
    }
  }
  return out;
}

// ── Estados ────────────────────────────────────────────────────────────────
export const ESTADOS_PRESUPUESTO: ReadonlyArray<{ valor: EstadoPresupuesto; texto: string; tono: "neutro" | "verde" | "ambar" | "gris" | "rojo" }> = [
  { valor: "borrador", texto: "Borrador", tono: "gris" },
  { valor: "enviado", texto: "Enviado", tono: "ambar" },
  { valor: "vendido", texto: "Vendido", tono: "verde" },
  { valor: "descartado", texto: "Descartado", tono: "rojo" },
];
export const textoEstado = (e: EstadoPresupuesto) => ESTADOS_PRESUPUESTO.find((x) => x.valor === e)?.texto ?? e;
export const tonoEstado = (e: EstadoPresupuesto) => ESTADOS_PRESUPUESTO.find((x) => x.valor === e)?.tono ?? "neutro";

export type AccionEstado = "enviar" | "volver_borrador" | "descartar" | "reabrir" | "duplicar";
export const ACCIONES_ESTADO: ReadonlyArray<AccionEstado> = ["enviar", "volver_borrador", "descartar", "reabrir", "duplicar"];
export const TEXTO_ACCION: Record<AccionEstado, string> = {
  enviar: "Marcar como enviado",
  volver_borrador: "Volver a borrador",
  descartar: "Descartar",
  reabrir: "Reabrir",
  duplicar: "Duplicar",
};

/** Se puede registrar la venta en borrador y en enviado, con costos cargados (la base lo exige igual). */
export const puedeVender = (estado: EstadoPresupuesto) => estado === "borrador" || estado === "enviado";

/** Qué se puede hacer con un presupuesto en cada estado (registrar la venta: puedeVender, B3). */
export function accionesPermitidas(estado: EstadoPresupuesto): { editar: boolean; acciones: AccionEstado[] } {
  switch (estado) {
    case "borrador":
      return { editar: true, acciones: ["enviar", "descartar", "duplicar"] };
    case "enviado":
      return { editar: true, acciones: ["volver_borrador", "descartar", "duplicar"] };
    case "vendido":
      return { editar: false, acciones: ["duplicar"] };
    case "descartado":
      return { editar: false, acciones: ["reabrir", "duplicar"] };
  }
}

// ── Errores: código de la base → mensaje para una persona ──────────────────
const CAMPOS: Record<string, string> = {
  referencia: "Falta la referencia o es demasiado larga (hasta 120 caracteres).",
  cliente: "El cliente admite hasta 120 caracteres.",
  fecha: "La fecha no es válida.",
  notas: "Las notas admiten hasta 2.000 caracteres.",
  margen_objetivo: "El margen objetivo va de 0 a 90 %, con hasta dos decimales.",
  traslado_costo: "El costo estimado del traslado no es válido.",
  traslado_cobro: "El cobro del traslado no es válido.",
  instalacion_costo: "El costo estimado de la instalación no es válido.",
  instalacion_cobro: "El cobro de la instalación no es válido.",
  precio_final: "El precio final (sin IVA) tiene que ser mayor que $ 0, o quedar vacío.",
  iva_venta: "La opción «Agregar IVA a la venta» no es válida. Recargá la página.",
  moneda: "Elegí la moneda: pesos o dólares.",
  importe_base: "El importe base no es válido (con su IVA no puede superar $ 9.999.999.999,99).",
  iva_compra: "La opción «Agregar IVA» no es válida. Recargá la página.",
  cotizacion_id: "La cotización elegida ya no existe. Actualizá la cotización y volvé a intentar.",
  items: "Un presupuesto admite hasta 200 líneas.",
  nombre: "Falta el nombre o es demasiado largo.",
  costo: "El costo no es válido.",
  orden: "El orden no es válido.",
  categoria_id: "Elegí una categoría.",
  // Operaciones y movimientos (B2; también las ventas de B3).
  importe_acordado: "El importe acordado tiene que ser mayor que $ 0.",
  costo_estimado: "El costo estimado no es válido: dejalo vacío (sin estimación) o cargá un importe, que puede ser $ 0.",
  lugar: "El lugar admite hasta 160 caracteres.",
  simuladores: "La cantidad de simuladores va de 1 a 50.",
  motivo: "Falta el motivo (hasta 300 caracteres).",
  motivo_ajuste: "Para bajar el importe acordado hace falta el motivo del descuento o ajuste (hasta 300 caracteres).",
  tipo: "Elegí si es un cobro o un costo.",
  concepto: "Falta el concepto (hasta 120 caracteres).",
  importe: "El importe tiene que ser mayor que $ 0.",
  ingresos: "Revisá los cobros cargados.",
  costos: "Revisá los costos cargados.",
};
const CAMPOS_LINEA: Record<string, string> = {
  cantidad: "la cantidad va de 1 a 999",
  costo_unitario: "el costo unitario no es válido",
  moneda: "elegí pesos o dólares",
  importe_base: "el importe base no es válido o, con su IVA o pasado a pesos, supera el máximo",
  iva_compra: "la opción «Agregar IVA» no es válida",
  descripcion: "falta la descripción (hasta 120 caracteres)",
  opcion_id: "la opción del catálogo ya no existe",
  categoria: "la categoría admite hasta 60 caracteres",
};
const CAMPOS_MOVIMIENTO: Record<string, string> = {
  fecha: "la fecha tiene que ser de hoy o anterior",
  concepto: "falta el concepto (hasta 120 caracteres)",
  importe: "el importe tiene que ser mayor que $ 0",
};
const CODIGOS: Record<string, string> = {
  "fuera_de_rango:costo_total": "Los costos superan el máximo admitido ($ 9.999.999.999,99).",
  "fuera_de_rango:precio_objetivo": "El precio objetivo supera el máximo admitido. Revisá los costos o bajá el margen.",
  "fuera_de_rango:total_cliente": "El total con IVA supera el máximo admitido ($ 9.999.999.999,99).",
  cotizacion_requerida: "Hay productos en dólares y no hay una cotización utilizable: actualizá la cotización o dejá solo productos en pesos.",
  cotizacion_no_vigente: "La cotización del dólar no está actualizada: confirmá que querés usar la última válida o actualizala.",
  cotizacion_inmutable: "Las cotizaciones guardadas no se modifican.",
  servicios_superan_total: "Los cobros fijos de traslado e instalación superan el precio total.",
  version_desactualizada: "Otra pestaña o dispositivo guardó cambios antes. Recargá la última versión para seguir.",
  presupuesto_no_editable: "Este presupuesto ya no se puede editar: está vendido o descartado.",
  presupuesto_incompleto: "Para enviarlo o venderlo hace falta cargar al menos un costo.",
  transicion_invalida: "Ese cambio no es posible desde el estado actual. Recargá la página.",
  presupuesto_no_encontrado: "El presupuesto no existe.",
  nombre_repetido: "Ya existe uno con ese nombre.",
  categoria_no_disponible: "La categoría está desactivada: reactivala primero.",
  categoria_no_encontrada: "La categoría ya no existe. Recargá la página.",
  opcion_no_encontrada: "La opción ya no existe. Recargá la página.",
  sin_cambio: "No hay cambios para guardar.",
  clave_reutilizada: "La operación no coincide con un intento anterior. Recargá la página.",
  // Operaciones y movimientos (texto neutro; cada pantalla lo dice con su sustantivo, ver mensajeOperacion).
  operacion_no_encontrada: "La operación no existe.",
  operacion_finalizada: "La operación está finalizada: para cambiar sus datos o sus costos, primero reabrila.",
  operacion_anulada: "La operación está anulada: ya no admite cambios.",
  operacion_con_movimientos: "Para anular la operación, primero anulá sus cobros y costos vigentes.",
  cobro_supera_pendiente: "El cobro supera el saldo pendiente.",
  cobro_supera_acordado: "Los cobros superan el total a cobrar (el importe acordado más su IVA, si lleva).",
  acordado_menor_que_cobrado: "El total a cobrar (importe acordado más su IVA, si lleva) no puede quedar por debajo de lo ya cobrado. Anulá o corregí antes algún cobro.",
  iva_con_cobros: "La venta ya tiene cobros: el IVA de venta no se puede agregar ni quitar, porque los cobros se registraron contra ese total. Si el IVA está mal, anulá los cobros (quedan en el historial), cambiá el IVA y volvé a registrarlos.",
  movimiento_no_encontrado: "El movimiento ya no existe. Recargá la página.",
  movimiento_anulado: "Ese movimiento ya fue anulado o corregido, quizás desde otra pestaña. Recargá la página.",
  presupuesto_no_vendible: "Ese presupuesto ya no se puede vender: está vendido o descartado (quizás desde otra pestaña). Recargá la página.",
  "fuera_de_rango:costos": "Los costos superan el máximo admitido ($ 9.999.999.999,99).",
  "datos_invalidos:accion": "La solicitud no es válida. Recargá la página.",
  "datos_invalidos:clave": "La solicitud no es válida. Recargá la página.",
  "datos_invalidos:datos": "La solicitud no es válida. Recargá la página.",
};

/** Mensaje comprensible para un código de error de la base (o de calcularPresupuesto). */
export function mensajeError(codigo: string | undefined | null): string {
  if (!codigo) return "No se pudo completar la acción.";
  if (CODIGOS[codigo]) return CODIGOS[codigo];
  const inicial = /^datos_invalidos:(ingresos|costos)\[(\d+)\](?:\.([a-z_]+))?$/.exec(codigo);
  if (inicial) return `${inicial[1] === "ingresos" ? "Cobro" : "Costo"} ${inicial[2]}: ${CAMPOS_MOVIMIENTO[inicial[3] ?? ""] ?? "revisá los datos"}.`;
  const linea = /^datos_invalidos:items\[(\d+)\](?:\.([a-z_]+))?$/.exec(codigo);
  if (linea) return `Línea ${linea[1]}: ${CAMPOS_LINEA[linea[2] ?? ""] ?? "revisá los datos"}.`;
  const campo = /^datos_invalidos:([a-z_]+)$/.exec(codigo);
  if (campo && CAMPOS[campo[1]]) return CAMPOS[campo[1]];
  if (campo) return "Hay un dato que no es válido. Revisá el formulario.";
  return "No se pudo completar la acción.";
}

/** Campo del formulario al que apunta un código (para marcarlo). */
export function campoDeError(codigo: string | undefined | null): string | null {
  const m = /^datos_invalidos:(.+)$/.exec(codigo ?? "");
  return m ? m[1] : null;
}

// ── Lo que se escribe en un campo ──────────────────────────────────────────
const F_EDITABLE = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2, minimumFractionDigits: 0, useGrouping: true });
const F_EDITABLE_CENTAVOS = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2, minimumFractionDigits: 2, useGrouping: true });
/** Centavos → "150.000" o "150.000,50", que leerImporte vuelve a leer igual. */
export function textoEditable(c: Centavos | null): string {
  if (c === null) return "";
  return (c % 100 === 0 ? F_EDITABLE : F_EDITABLE_CENTAVOS).format(c / 100).replace(/\s/g, "");
}
/** Puntos básicos → "15", "15,5", "15,25". */
export function margenEditable(bp: number): string {
  const entero = Math.trunc(bp / 100);
  const dec = bp % 100;
  if (dec === 0) return String(entero);
  return `${entero},${String(dec).padStart(2, "0").replace(/0$/, "")}`;
}
export const MARGEN_INICIAL_TEXTO = margenEditable(MARGEN_INICIAL_BP);

/** Para listados: "$ 150.000" o "—". */
export const pesos = (c: Centavos | null) => formatoPesos(c);

const F_DIA = new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" });
const F_DIA_SIM = new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Cordoba", day: "2-digit", month: "2-digit", year: "numeric" });
/** "YYYY-MM-DD" (día de negocio) → "05/12/2026". */
export const fechaDia = (d: string | null) => (d ? F_DIA.format(new Date(`${d}T12:00:00Z`)) : "—");
/** Instante (timestamptz) → día en Córdoba "05/12/2026". */
export const diaDeInstante = (iso: string | null) => (iso ? F_DIA_SIM.format(new Date(iso)) : "—");
const F_DIA_HORA_SIM = new Intl.DateTimeFormat("es-AR", {
  timeZone: "America/Argentina/Cordoba", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});
/** Instante → "05/12/2026 14:47" en Argentina. */
export const fechaHora = (iso: string | null) => (iso ? F_DIA_HORA_SIM.format(new Date(iso)).replace(",", "") : "—");

/** Búsqueda sin mayúsculas ni tildes. */
export const normalizar = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
