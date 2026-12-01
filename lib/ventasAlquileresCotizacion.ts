// Ventas y alquileres · cotización del dólar: piezas PURAS (sin red ni base) que comparten el
// servidor, las pantallas y las pruebas.
//
// Fuente única: DolarHoy, dólar blue, VENTA (https://dolarhoy.com/cotizaciondolarblue). No hay
// otra fuente de respaldo: si DolarHoy no responde o publica algo que no se puede validar, se
// informa y se ofrece la última cotización válida guardada (solo con confirmación explícita para
// un presupuesto), o ninguna. Nunca un valor fijo, cero ni uno.
//
// leerDolarHoy valida que lo leído sea el dólar blue VENTA:
//   · la página es la del dólar blue (título y encabezado del bloque de cotización);
//   · el bloque de cotización tiene exactamente un «Compra» y un «Venta» y se toma el de «Venta»;
//   · los dos importes se entienden, están en rango y la compra no supera la venta.

import { COTIZACION_MAXIMA, COTIZACION_MINIMA, VIGENCIA_COTIZACION_MINUTOS, leerImporte, type Centavos } from "@/lib/ventasAlquileres";

export const DOLARHOY_URL = "https://dolarhoy.com/cotizaciondolarblue";
export const FUENTE_COTIZACION = "dolarhoy_blue_venta";
export const TEXTO_FUENTE = "DolarHoy · dólar blue, venta";

/** Una cotización guardada (va_cotizaciones), importes en centavos de peso por dólar. */
export type CotizacionDto = {
  id: string;
  venta: Centavos;
  compra: Centavos | null;
  fuente: typeof FUENTE_COTIZACION;
  url: string;
  /** Lo que publicó DolarHoy («01/12/26 02:47 PM») y su lectura como instante, si se pudo. */
  publicadaTexto: string | null;
  publicadaEn: string | null;
  /** Cuándo la consultó el servidor. */
  consultadaEn: string;
};

/**
 * - «vigente»: consultada hace 15 minutos o menos (sirve para un presupuesto sin más);
 * - «anterior»: la última válida, más vieja (la fuente no respondió o no se pudo validar): para
 *   usarla en un presupuesto hace falta confirmarlo;
 * - «sin_cotizacion»: no hay ninguna válida: las líneas en dólares no se pueden calcular.
 */
export type EstadoCotizacion = "vigente" | "anterior" | "sin_cotizacion";
export type RespuestaCotizacion = { estado: EstadoCotizacion; cotizacion: CotizacionDto | null; error: string | null; ahora: string };

export function estadoDe(c: Pick<CotizacionDto, "consultadaEn"> | null, ahora: Date): EstadoCotizacion {
  if (!c) return "sin_cotizacion";
  const edad = ahora.getTime() - new Date(c.consultadaEn).getTime();
  return edad <= VIGENCIA_COTIZACION_MINUTOS * 60_000 ? "vigente" : "anterior";
}

// ── Lectura de la página ───────────────────────────────────────────────────
const ENTIDADES: Record<string, string> = {
  amp: "&", nbsp: " ", quot: '"', apos: "'", lt: "<", gt: ">",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ",
};
const decodificar = (s: string) =>
  s.replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z]+);/gi, (m, e: string) => ENTIDADES[e] ?? m);
/** Texto comparable: sin etiquetas, tildes ni mayúsculas, con espacios simples. */
const plano = (s: string) => decodificar(s.replace(/<[^>]*>/g, " ")).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export type LecturaDolarHoy = { venta: Centavos; compra: Centavos; publicadaTexto: string | null; publicadaEn: string | null };
export type ResultadoLectura = { ok: true; valor: LecturaDolarHoy } | { ok: false; error: string };

const FALLA = {
  pagina: "La página de DolarHoy no es la del dólar blue: no se usa.",
  bloque: "DolarHoy no muestra el bloque de cotización del dólar blue (quizás cambió la página).",
  valores: "DolarHoy no muestra un único valor de compra y de venta del dólar blue.",
  importe: "El valor de venta del dólar blue que muestra DolarHoy no se entiende.",
  rango: "El valor de venta del dólar blue que muestra DolarHoy está fuera de rango: no se usa.",
  compra: "La compra que muestra DolarHoy supera a la venta: la lectura no es confiable.",
};

/** Lee y valida el dólar blue VENTA de la página de DolarHoy. */
export function leerDolarHoy(html: string): ResultadoLectura {
  const mal = (error: string): ResultadoLectura => ({ ok: false, error });
  if (typeof html !== "string" || html.length < 100) return mal(FALLA.pagina);
  const titulo = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  if (!plano(titulo).includes("dolar blue")) return mal(FALLA.pagina);

  const inicio = html.indexOf('class="cotizacion_moneda"');
  if (inicio < 0) return mal(FALLA.bloque);
  const bloque = html.slice(inicio, inicio + 6000);
  const encabezado = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(bloque)?.[1] ?? "";
  if (!plano(encabezado).includes("dolar blue")) return mal(FALLA.pagina);
  const valorIni = bloque.indexOf('class="tile cotizacion_value"');
  if (valorIni < 0) return mal(FALLA.bloque);
  const finValor = bloque.indexOf('class="tile update"', valorIni);
  const valores = bloque.slice(valorIni, finValor > valorIni ? finValor : valorIni + 2500);
  const nombre = plano(/class="tile is-child title"[^>]*>([\s\S]*?)<\/div>/i.exec(valores)?.[1] ?? "");
  if (nombre !== "dolar libre" && nombre !== "dolar blue") return mal(FALLA.pagina);

  const pares = [...valores.matchAll(/class="topic"[^>]*>([\s\S]*?)<\/div>\s*<div[^>]*class="value"[^>]*>([\s\S]*?)<\/div>/gi)]
    .map((m) => ({ tema: plano(m[1]), valor: plano(m[2]) }));
  const ventas = pares.filter((p) => p.tema === "venta");
  const compras = pares.filter((p) => p.tema === "compra");
  if (ventas.length !== 1 || compras.length !== 1 || pares.length !== 2) return mal(FALLA.valores);
  const venta = leerImporte(ventas[0].valor);
  const compra = leerImporte(compras[0].valor);
  if (venta === null || compra === null) return mal(FALLA.importe);
  if (venta < COTIZACION_MINIMA || venta > COTIZACION_MAXIMA || compra <= 0) return mal(FALLA.rango);
  if (compra > venta) return mal(FALLA.compra);

  const actualizado = finValor > 0 ? plano(bloque.slice(finValor, finValor + 600)) : "";
  const fecha = /actualizado por ultima vez:?\s*(\d{2})\/(\d{2})\/(\d{2}|\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)?/.exec(actualizado);
  let publicadaTexto: string | null = null;
  let publicadaEn: string | null = null;
  if (fecha) {
    const [, d, m, a, h, min, ampm] = fecha;
    publicadaTexto = `${d}/${m}/${a} ${h.padStart(2, "0")}:${min}${ampm ? ` ${ampm.toUpperCase()}` : ""}`;
    const anio = a.length === 2 ? 2000 + Number(a) : Number(a);
    let hora = Number(h);
    if (ampm === "pm" && hora < 12) hora += 12;
    if (ampm === "am" && hora === 12) hora = 0;
    const iso = `${anio}-${m}-${d}T${String(hora).padStart(2, "0")}:${min}:00-03:00`;
    const t = new Date(iso);
    // La hora de DolarHoy es la de Argentina (UTC−3). Si no forma una fecha real, solo se guarda el texto.
    if (!Number.isNaN(t.getTime()) && Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31 && hora < 24) publicadaEn = iso;
  }
  return { ok: true, valor: { venta, compra, publicadaTexto, publicadaEn } };
}

// ── Mensajes ───────────────────────────────────────────────────────────────
export const TEXTO_ESTADO_COTIZACION: Record<EstadoCotizacion, string> = {
  vigente: "Cotización vigente",
  anterior: "Última cotización válida (no actualizada)",
  sin_cotizacion: "Sin cotización disponible",
};
