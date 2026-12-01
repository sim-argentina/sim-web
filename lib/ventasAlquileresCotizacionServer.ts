// Ventas y alquileres · cotización del dólar blue VENTA (DolarHoy), del lado del servidor.
//
// - Caché de 5 minutos en la base (va_cotizaciones): si la última consulta válida tiene menos de 5
//   minutos, se usa esa sin ir a DolarHoy. «Actualizar cotización» fuerza una consulta, salvo que la
//   última tenga menos de 30 segundos (evita consultas seguidas por doble toque).
// - Una sola consulta a la vez por instancia; tiempo máximo 8 segundos; página de hasta 2 MB; tiene
//   que terminar en la misma dirección (sin redirecciones a otra página).
// - Cada lectura VALIDADA (leerDolarHoy) se guarda con va_cotizacion_registrar, que vuelve a validar
//   el rango. Si DolarHoy falla, NO hay otra fuente ni un valor de reemplazo: se informa el problema
//   y se ofrece la última cotización válida guardada, como tal (estado «anterior»), o ninguna.
// - No manda nada del usuario a DolarHoy: un pedido GET con un agente genérico.

import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { aCentavos, textoImporte } from "@/lib/ventasAlquileres";
import {
  DOLARHOY_URL, FUENTE_COTIZACION, estadoDe, leerDolarHoy, type CotizacionDto, type RespuestaCotizacion,
} from "@/lib/ventasAlquileresCotizacion";

export const CACHE_MS = 5 * 60_000;
const FORZAR_MINIMO_MS = 30_000;
const TIEMPO_MAXIMO_MS = 8_000;
const BYTES_MAXIMOS = 2_000_000;

type Fila = Record<string, unknown>;

export function aCotizacion(f: Fila): CotizacionDto {
  const venta = aCentavos(f.venta as number | string);
  if (venta === null) throw new Error("cotización sin valor de venta");
  return {
    id: String(f.id), venta, compra: aCentavos(f.compra as number | string | null), fuente: FUENTE_COTIZACION, url: String(f.url),
    publicadaTexto: f.publicada_texto === null || f.publicada_texto === undefined ? null : String(f.publicada_texto),
    publicadaEn: f.publicada_en === null || f.publicada_en === undefined ? null : String(f.publicada_en),
    consultadaEn: String(f.consultada_en),
  };
}

/** La última cotización válida guardada (o null). */
export async function ultimaCotizacion(): Promise<CotizacionDto | null> {
  const { data, error } = await supabaseAdmin.from("va_cotizaciones").select("*").order("consultada_en", { ascending: false }).order("id").limit(1).maybeSingle();
  if (error) throw new Error(`cotizaciones: ${error.message}`);
  return data ? aCotizacion(data as Fila) : null;
}

/** Lo que devuelve la consulta a la página (inyectable en las pruebas: nunca se consulta la red real ahí). */
export type Consulta = (url: string) => Promise<{ status: number; url: string; texto: string }>;

const consultaReal: Consulta = async (url) => {
  const res = await fetch(url, {
    method: "GET", redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; cotizacion-simuladores/1.0)", Accept: "text/html" },
  });
  const largo = Number(res.headers.get("content-length") ?? 0);
  if (largo > BYTES_MAXIMOS) throw new Error("respuesta demasiado grande");
  const texto = await res.text();
  return { status: res.status, url: res.url || url, texto: texto.length > BYTES_MAXIMOS ? "" : texto };
};

/** Consulta DolarHoy, valida y guarda. Devuelve la cotización nueva o el motivo del problema. */
async function consultarYGuardar(consulta: Consulta): Promise<{ ok: true; cotizacion: CotizacionDto } | { ok: false; error: string }> {
  let r: Awaited<ReturnType<Consulta>>;
  try {
    r = await consulta(DOLARHOY_URL);
  } catch {
    return { ok: false, error: "DolarHoy no respondió (sin conexión o tardó demasiado)." };
  }
  if (r.status !== 200) return { ok: false, error: `DolarHoy respondió con un error (${r.status}).` };
  const final = (() => {
    try {
      const u = new URL(r.url);
      return `${u.origin}${u.pathname.replace(/\/$/, "")}`;
    } catch {
      return "";
    }
  })();
  if (final !== DOLARHOY_URL) return { ok: false, error: "DolarHoy redirigió a otra página: no se usa." };
  const lectura = leerDolarHoy(r.texto);
  if (!lectura.ok) return { ok: false, error: lectura.error };
  const { data, error } = await supabaseAdmin.rpc("va_cotizacion_registrar", {
    p_datos: {
      venta: textoImporte(lectura.valor.venta), compra: textoImporte(lectura.valor.compra),
      publicada_texto: lectura.valor.publicadaTexto, publicada_en: lectura.valor.publicadaEn,
    },
  });
  if (error || !data) return { ok: false, error: "La cotización leída no pasó la validación de la base: no se usa." };
  return { ok: true, cotizacion: aCotizacion(data as Fila) };
}

let enCurso: Promise<Awaited<ReturnType<typeof consultarYGuardar>>> | null = null;

/**
 * La cotización para usar ahora: la guardada si tiene menos de 5 minutos (o 30 segundos al forzar);
 * si no, una consulta nueva. Si la consulta falla, la última válida como «anterior» (o «vigente» si
 * todavía tiene 15 minutos o menos) junto con el problema; sin ninguna, «sin_cotizacion».
 */
export async function cotizacionActual(op: { forzar?: boolean; consulta?: Consulta; ahora?: () => Date } = {}): Promise<RespuestaCotizacion> {
  const ahora = op.ahora ?? (() => new Date());
  const ultima = await ultimaCotizacion();
  const edad = ultima ? ahora().getTime() - new Date(ultima.consultadaEn).getTime() : Infinity;
  if (ultima && edad < (op.forzar ? FORZAR_MINIMO_MS : CACHE_MS)) {
    return { estado: estadoDe(ultima, ahora()), cotizacion: ultima, error: null, ahora: ahora().toISOString() };
  }
  // Sin consulta inyectada, una sola a la vez por instancia (las demás esperan la misma).
  const r = op.consulta
    ? await consultarYGuardar(op.consulta)
    : await (enCurso ??= consultarYGuardar(consultaReal).finally(() => {
      enCurso = null;
    }));
  if (r.ok) return { estado: "vigente", cotizacion: r.cotizacion, error: null, ahora: ahora().toISOString() };
  return { estado: estadoDe(ultima, ahora()), cotizacion: ultima, error: r.error, ahora: ahora().toISOString() };
}
