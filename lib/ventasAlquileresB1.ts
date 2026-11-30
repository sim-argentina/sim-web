// Ventas y alquileres · B1 — piezas puras que comparten el servidor y las pantallas:
// formas de los datos (DTO), estados del presupuesto y qué se puede hacer en cada
// uno, mensajes comprensibles para cada código de error de la base y la conversión
// entre centavos y lo que se escribe en un campo. Sin base ni red.
// Definiciones: docs/ventas-alquileres/diseno.md.

import { MARGEN_INICIAL_BP, formatoPesos, type Centavos } from "@/lib/ventasAlquileres";

// ── Formas de los datos (lo que devuelven las APIs, importes en centavos) ──
export type CategoriaDto = { id: string; nombre: string; orden: number; activa: boolean; version: number };
export type OpcionDto = {
  id: string; categoriaId: string; nombre: string; costo: Centavos; orden: number; activa: boolean;
  costoActualizadoEn: string; version: number;
};
export type CatalogoDto = { categorias: CategoriaDto[]; opciones: OpcionDto[] };

export type EstadoPresupuesto = "borrador" | "enviado" | "vendido" | "descartado";
export type ItemDto = {
  id: string; orden: number; categoria: string | null; opcionId: string | null; descripcion: string; cantidad: number; costoUnitario: Centavos;
};
export type PresupuestoDto = {
  id: string; referencia: string; cliente: string | null; fecha: string; estado: EstadoPresupuesto; margenBp: number;
  traslado: { costo: Centavos; cobro: Centavos | null }; instalacion: { costo: Centavos; cobro: Centavos | null };
  precioFinal: Centavos | null; notas: string | null; duplicadoDe: string | null;
  costoTotal: Centavos; precioObjetivo: Centavos; precioTotal: Centavos;
  version: number; creadoEn: string; actualizadoEn: string; enviadoEn: string | null; descartadoEn: string | null;
  items: ItemDto[];
};
export type PresupuestoFilaDto = Omit<PresupuestoDto, "items" | "traslado" | "instalacion" | "notas" | "duplicadoDe" | "precioFinal" | "margenBp"> & {
  margenBp: number; precioFinal: Centavos | null; lineas: number;
};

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

/** Qué se puede hacer con un presupuesto en cada estado (B1; registrar la venta llega en B3). */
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
  precio_final: "El precio final tiene que ser mayor que $ 0, o quedar vacío.",
  items: "Un presupuesto admite hasta 200 líneas.",
  nombre: "Falta el nombre o es demasiado largo.",
  costo: "El costo no es válido.",
  orden: "El orden no es válido.",
  categoria_id: "Elegí una categoría.",
};
const CAMPOS_LINEA: Record<string, string> = {
  cantidad: "la cantidad va de 1 a 999",
  costo_unitario: "el costo unitario no es válido",
  descripcion: "falta la descripción (hasta 120 caracteres)",
  opcion_id: "la opción del catálogo ya no existe",
  categoria: "la categoría admite hasta 60 caracteres",
};
const CODIGOS: Record<string, string> = {
  "fuera_de_rango:costo_total": "Los costos superan el máximo admitido ($ 9.999.999.999,99).",
  "fuera_de_rango:precio_objetivo": "El precio objetivo supera el máximo admitido. Revisá los costos o bajá el margen.",
  servicios_superan_total: "Los cobros fijos de traslado e instalación superan el precio total.",
  version_desactualizada: "Otra pestaña o dispositivo guardó cambios antes. Recargá la última versión para seguir.",
  presupuesto_no_editable: "Este presupuesto ya no se puede editar: está vendido o descartado.",
  presupuesto_incompleto: "Para enviarlo hace falta cargar al menos un costo.",
  transicion_invalida: "Ese cambio no es posible desde el estado actual. Recargá la página.",
  presupuesto_no_encontrado: "El presupuesto no existe.",
  nombre_repetido: "Ya existe uno con ese nombre.",
  categoria_no_disponible: "La categoría está desactivada: reactivala primero.",
  categoria_no_encontrada: "La categoría ya no existe. Recargá la página.",
  opcion_no_encontrada: "La opción ya no existe. Recargá la página.",
  sin_cambio: "No hay cambios para guardar.",
  clave_reutilizada: "La operación no coincide con un intento anterior. Recargá la página.",
  "datos_invalidos:accion": "La solicitud no es válida. Recargá la página.",
  "datos_invalidos:clave": "La solicitud no es válida. Recargá la página.",
  "datos_invalidos:datos": "La solicitud no es válida. Recargá la página.",
};

/** Mensaje comprensible para un código de error de la base (o de calcularPresupuesto). */
export function mensajeError(codigo: string | undefined | null): string {
  if (!codigo) return "No se pudo completar la acción.";
  if (CODIGOS[codigo]) return CODIGOS[codigo];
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

/** Búsqueda sin mayúsculas ni tildes. */
export const normalizar = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
